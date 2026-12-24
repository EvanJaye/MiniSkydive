import ApplicationServices
import AVFoundation
import CoreGraphics
import Foundation
import MiniSkydiveKit
import MiniSkydiveCompanion
import ScreenCaptureKit

func helperLog(_ message: String) {
    if let data = "[MiniSkydiveHelper] \(message)\n".data(using: .utf8) {
        FileHandle.standardError.write(data)
    }
}

enum HelperPermissionKind: String, CaseIterable {
    case screen
    case mic
    case accessibility
}

// MARK: - control-v1 envelope validation (shared with the fixture contract tests)

struct ControlValidationFailure: Error {
    let code: String
    let message: String
}

enum ControlInbound {
    case request(id: String, name: String, data: [String: Any])
    case response(id: String, ok: Bool, data: [String: Any]?)
    case event(seq: Int, session: String?, name: String, data: [String: Any])
}

enum ControlEnvelopeValidator {
    static let maxLineBytes = 256 * 1024
    static let lockedRequests: Set<String> = [
        "session.open", "session.stop", "text.submit", "live.set", "task.activate",
        "task.dismiss", "state.get", "permissions.get", "permissions.request",
        "excludedPids.set", "preferences.updated", "shortcuts.set", "shutdown",
    ]
    static let lockedEvents: Set<String> = [
        "ready", "phase.changed", "connection.changed", "task.updated",
        "reply.received", "transcript.updated", "mic.level", "permissions.changed",
        "window.openRequested", "preferences.changeRequested",
    ]
    static let fixedErrorCodes: Set<String> = [
        "protocol_error", "unsupported_version", "not_ready", "session_not_open",
        "permission_denied", "invalid_params", "timeout", "conflict", "internal_error",
    ]
    static let companionHosts: Set<String> = ["swift", "electron", "none"]
    static let permissionKinds: Set<String> = ["screen", "mic", "accessibility"]

    private static func failure(_ code: String, _ message: String) -> ControlValidationFailure {
        ControlValidationFailure(code: code, message: message)
    }

    /// Integer JSON number (booleans and fractional numbers are rejected).
    static func jsonInt(_ value: Any?) -> Int? {
        guard let number = value as? NSNumber,
              CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
        let double = number.doubleValue
        guard double == floor(double), double >= Double(Int.min), double <= Double(Int.max) else { return nil }
        return number.intValue
    }

    private static func isNumber(_ value: Any?) -> Bool {
        guard let number = value as? NSNumber else { return false }
        return CFGetTypeID(number) != CFBooleanGetTypeID()
    }

    private static func numberArray(_ value: Any?) -> Bool {
        guard let array = value as? [Any] else { return false }
        return array.allSatisfy { isNumber($0) }
    }

    static func validate(line: Data) -> Result<ControlInbound, ControlValidationFailure> {
        guard line.count <= maxLineBytes else {
            return .failure(failure("protocol_error", "control line exceeds 256 KiB"))
        }
        guard let parsed = try? JSONSerialization.jsonObject(with: line) else {
            return .failure(failure("protocol_error", "invalid JSON"))
        }
        guard let object = parsed as? [String: Any] else {
            return .failure(failure("protocol_error", "envelope must be a JSON object"))
        }
        guard let versionValue = object["v"] else {
            return .failure(failure("protocol_error", "missing v"))
        }
        guard let version = jsonInt(versionValue) else {
            return .failure(failure("protocol_error", "v must be the integer 1"))
        }
        guard version == 1 else {
            return .failure(failure("unsupported_version", "unsupported protocol version \(version)"))
        }
        guard let kind = object["kind"] as? String,
              ["request", "response", "event"].contains(kind) else {
            return .failure(failure("protocol_error", "kind must be request|response|event"))
        }
        switch kind {
        case "request":
            guard let id = object["id"] as? String, !id.isEmpty else {
                return .failure(failure("protocol_error", "request requires a non-empty id"))
            }
            guard let name = object["name"] as? String, !name.isEmpty else {
                return .failure(failure("protocol_error", "request requires a name"))
            }
            guard lockedRequests.contains(name) || name.hasPrefix("spike.") else {
                return .failure(failure("protocol_error", "unknown request name: \(name)"))
            }
            var data: [String: Any] = [:]
            if let rawData = object["data"] {
                guard let dict = rawData as? [String: Any] else {
                    return .failure(failure("protocol_error", "data must be an object"))
                }
                data = dict
            }
            if let invalid = validateRequestData(name: name, data: data) {
                return .failure(invalid)
            }
            return .success(.request(id: id, name: name, data: data))

        case "response":
            guard let id = object["id"] as? String, !id.isEmpty else {
                return .failure(failure("protocol_error", "response requires id"))
            }
            guard let okValue = object["ok"], let ok = helperJSONBool(okValue) else {
                return .failure(failure("protocol_error", "response.ok must be a boolean"))
            }
            var data: [String: Any]?
            if let rawData = object["data"] {
                guard let dict = rawData as? [String: Any] else {
                    return .failure(failure("protocol_error", "data must be an object"))
                }
                data = dict
            }
            if !ok {
                guard let error = object["error"] as? [String: Any] else {
                    return .failure(failure("protocol_error", "ok=false requires error"))
                }
                guard let code = error["code"] as? String, fixedErrorCodes.contains(code) else {
                    return .failure(failure("protocol_error", "error.code must be a fixed error code"))
                }
                guard let retryable = error["retryable"], helperJSONBool(retryable) != nil else {
                    return .failure(failure("protocol_error", "error.retryable must be a boolean"))
                }
                guard let message = error["message"] as? String, !message.isEmpty else {
                    return .failure(failure("protocol_error", "error.message must be non-empty"))
                }
            }
            return .success(.response(id: id, ok: ok, data: data))

        case "event":
            guard let seqValue = object["seq"], let seq = jsonInt(seqValue), seq > 0 else {
                return .failure(failure("protocol_error", "event.seq must be a positive integer"))
            }
            guard let name = object["name"] as? String, !name.isEmpty else {
                return .failure(failure("protocol_error", "event requires name"))
            }
            guard lockedEvents.contains(name) else {
                return .failure(failure("protocol_error", "unknown event name: \(name)"))
            }
            guard let rawData = object["data"] else {
                return .failure(failure("protocol_error", "event requires data"))
            }
            guard let data = rawData as? [String: Any] else {
                return .failure(failure("protocol_error", "event.data must be an object"))
            }
            var session: String?
            if let rawSession = object["session"] {
                guard let s = rawSession as? String else {
                    return .failure(failure("protocol_error", "event.session must be a string"))
                }
                session = s
            }
            if name == "ready" {
                guard let pid = data["helperPid"], isNumber(pid) else {
                    return .failure(failure("protocol_error", "ready.helperPid must be a number"))
                }
                guard let host = data["companionHost"] as? String, companionHosts.contains(host) else {
                    return .failure(failure("invalid_params", "ready.companionHost invalid"))
                }
            }
            return .success(.event(seq: seq, session: session, name: name, data: data))
        default:
            return .failure(failure("protocol_error", "unknown envelope kind"))
        }
    }

    private static func validateRequestData(name: String, data: [String: Any]) -> ControlValidationFailure? {
        switch name {
        case "text.submit":
            guard let text = data["text"] as? String,
                  !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                return failure("invalid_params", "text.submit requires non-empty data.text")
            }
        case "session.open":
            guard let endpoint = data["endpoint"] as? String, !endpoint.isEmpty,
                  let mode = data["mode"] as? String, ["drive", "dry-run"].contains(mode),
                  helperJSONBool(data["live"]) != nil,
                  let companion = data["companionHost"] as? String,
                  companionHosts.contains(companion),
                  let pids = data["excludedPids"], numberArray(pids) else {
                return failure("invalid_params", "session.open data is incomplete or invalid")
            }
            if let token = data["authToken"], !(token is String) {
                return failure("invalid_params", "session.open.authToken must be a string")
            }
        case "permissions.get", "permissions.request":
            if let value = data["kind"] as? String {
                guard permissionKinds.contains(value) else {
                    return failure("invalid_params", "permissions kind must be screen|mic|accessibility")
                }
            } else if name == "permissions.request" || data["kind"] != nil {
                return failure("invalid_params", "permissions.request.kind must be screen|mic|accessibility")
            }
        case "shortcuts.set":
            guard let raw = data["bindings"] as? [String: Any],
                  raw.keys.allSatisfy({ !$0.isEmpty }),
                  raw.values.allSatisfy({ $0 is String }) else {
                return failure("invalid_params", "shortcuts.set.bindings must be Record<string,string>")
            }
        case "preferences.updated":
            guard SessionPreferences.parse(data) != nil else {
                return failure("invalid_params", "preferences.updated is missing locked preference fields")
            }
        case "excludedPids.set":
            guard let pids = data["pids"], numberArray(pids) else {
                return failure("invalid_params", "excludedPids.set.pids must be number[]")
            }
        case "task.activate", "task.dismiss":
            guard let taskId = data["taskId"] as? String, !taskId.isEmpty else {
                return failure("invalid_params", "task action requires taskId")
            }
        case "live.set":
            guard helperJSONBool(data["on"]) != nil else {
                return failure("invalid_params", "live.set.on must be a boolean")
            }
            if data["wakeMode"] != nil {
                guard helperJSONBool(data["wakeMode"]) != nil else {
                    return failure("invalid_params", "live.set.wakeMode must be a boolean")
                }
            }
        case "session.stop":
            if let reason = data["reason"], !(reason is String) {
                return failure("invalid_params", "session.stop.reason must be a string")
            }
        default:
            break
        }
        return nil
    }
}

/// Spike A control-v1 bridge.
///
/// Implemented requests: `permissions.get`, `permissions.request`, `shutdown`.
/// Emits: `ready` (seq 1) and `permissions.changed` after an async authorization
/// resolves. Exits when the parent closes stdin (pipe EOF).
@MainActor
final class ControlBridge {
    private var seq = 0
    private var stdinBuffer = Data()
    private var permissionTasks: [HelperPermissionKind: Task<Void, Never>] = [:]
    private let outputLock = NSLock()
    private var shuttingDown = false
    private var spikeBar: CompanionFloatingBar?
    private var probeEngine: ScreenCaptureEngine?
    let sessionHost: SessionHost
    /// Tests can capture stdout lines without a real pipe.
    var outputSink: ((Data) -> Void)?
    private var pendingPreferences: SessionPreferences?

    init(sessionHost: SessionHost) {
        self.sessionHost = sessionHost
        sessionHost.emit = { [weak self] name, data in
            self?.emitEvent(name: name, data: data, session: self?.sessionHost.sessionId)
        }
    }

    convenience init() {
        self.init(sessionHost: SessionHost())
    }

    func start() {
        emitEvent(name: "ready", data: [
            "platform": "macos",
            "helperPid": Int(ProcessInfo.processInfo.processIdentifier),
            "capabilities": [
                "permissions",
                "screen_probe",
                "mic_probe",
                "screen_capture",
                "input_injection",
                "overlay",
                "virtual_cursor",
                "global_hotkey",
            ],
            "companionHost": "none",
        ])
        FileHandle.standardInput.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            DispatchQueue.main.async {
                self?.receiveStdin(data)
            }
        }
        let bar = CompanionFloatingBar()
        bar.onSubmit = { [weak self] text in
            guard let self else { return }
            if self.sessionHost.hasOpenSession {
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    _ = await self.sessionHost.submit(text: text)
                }
            } else {
                self.emitEvent(name: "spike.companion.submitted", data: ["text": text])
            }
        }
        bar.onStop = { [weak self] in
            guard let self else { return }
            if self.sessionHost.hasOpenSession {
                self.sessionHost.stop(reason: "companion")
            }
            self.emitEvent(name: "spike.stop", data: ["source": "companion"])
        }
        bar.onEscape = { [weak self] isDouble in
            guard let self else { return }
            if self.sessionHost.hasOpenSession {
                self.sessionHost.stop(reason: isDouble ? "escape_double" : "escape")
            }
            self.emitEvent(name: "spike.stop", data: ["source": "escape", "double": isDouble])
        }
        spikeBar = bar
        if let prefs = pendingPreferences {
            sessionHost.applyPreferences(prefs)
        }
        sessionHost.attachUI()
    }

    // MARK: - stdin / stdout

    private func receiveStdin(_ data: Data) {
        if data.isEmpty {
            helperLog("stdin EOF (parent closed); exiting")
            exit(0)
        }
        stdinBuffer.append(data)
        while let newline = stdinBuffer.firstIndex(of: 0x0A) {
            let lineData = Data(stdinBuffer[stdinBuffer.startIndex..<newline])
            stdinBuffer = Data(stdinBuffer[(newline + 1)...])
            if lineData.count > 256 * 1024 {
                helperLog("dropping oversized control line (\(lineData.count) bytes)")
                continue
            }
            handleLine(lineData)
        }
        if stdinBuffer.count > 256 * 1024 {
            helperLog("dropping oversized control buffer")
            stdinBuffer.removeAll(keepingCapacity: false)
        }
    }

    /// Test hook: feed raw stdin bytes without attaching FileHandle.standardInput.
    func feedForTesting(_ data: Data) {
        receiveStdin(data)
    }

    private func writeLine(_ object: [String: Any]) {
        guard let encoded = try? JSONSerialization.data(withJSONObject: object, options: []) else {
            helperLog("failed to encode control message")
            return
        }
        var line = encoded
        line.append(0x0A)
        outputLock.lock()
        if let outputSink {
            outputSink(line)
        } else {
            FileHandle.standardOutput.write(line)
        }
        outputLock.unlock()
    }

    private func emitEvent(name: String, data: [String: Any], session: String? = nil) {
        seq += 1
        var message: [String: Any] = [
            "v": 1,
            "kind": "event",
            "seq": seq,
            "name": name,
            "data": data,
        ]
        if let session, !session.isEmpty { message["session"] = session }
        writeLine(message)
    }

    private func sendResponse(id: String, ok: Bool, data: [String: Any]? = nil, error: [String: Any]? = nil) {
        var message: [String: Any] = ["v": 1, "kind": "response", "id": id, "ok": ok]
        if let data { message["data"] = data }
        if let error { message["error"] = error }
        writeLine(message)
    }

    private func sendError(id: String, code: String, message: String, retryable: Bool = false) {
        sendResponse(
            id: id,
            ok: false,
            error: ["code": code, "message": message, "retryable": retryable]
        )
    }

    private func handleLine(_ lineData: Data) {
        switch ControlEnvelopeValidator.validate(line: lineData) {
        case .failure(let failure):
            helperLog("rejected control line: \(failure.message)")
            if let object = (try? JSONSerialization.jsonObject(with: lineData)) as? [String: Any],
               (object["kind"] as? String) == "request",
               let id = object["id"] as? String, !id.isEmpty {
                sendError(id: id, code: failure.code, message: failure.message)
            }
        case .success(.request(let id, let name, let data)):
            handleRequest(id: id, name: name, data: data)
        case .success(.response), .success(.event):
            helperLog("dropping non-request control message")
        }
    }

    private func handleRequest(id: String, name: String, data: [String: Any]) {
        switch name {
        case "session.open":
            handleSessionOpen(id: id, data: data)
        case "session.stop":
            sessionHost.stop(reason: data["reason"] as? String)
            sendResponse(id: id, ok: true, data: [:])
        case "text.submit":
            Task { @MainActor [weak self] in
                guard let self else { return }
                await self.handleTextSubmit(id: id, data: data)
            }
        case "live.set":
            let on = helperJSONBool(data["on"]) ?? false
            let wake = data["wakeMode"].flatMap { helperJSONBool($0) }
            guard sessionHost.setLive(on, wakeMode: wake) else {
                sendError(id: id, code: "session_not_open", message: "no active session")
                return
            }
            sendResponse(id: id, ok: true, data: [:])
        case "task.activate", "task.dismiss":
            let taskId = data["taskId"] as? String ?? ""
            guard sessionHost.taskAction(name, taskId: taskId) else {
                sendError(id: id, code: "invalid_params",
                          message: "task is not part of the current session")
                return
            }
            sendResponse(id: id, ok: true, data: [:])
        case "state.get":
            sendResponse(id: id, ok: true, data: sessionHost.snapshot())
        case "permissions.get":
            handlePermissionsGet(id: id, data: data)
        case "permissions.request":
            handlePermissionsRequest(id: id, data: data)
        case "excludedPids.set":
            let pids = (data["pids"] as? [NSNumber])?.map { $0.int32Value } ?? []
            sessionHost.setExcludedPIDs(pids)
            sendResponse(id: id, ok: true, data: [:])
        case "preferences.updated":
            guard let prefs = SessionPreferences.parse(data) else {
                sendError(id: id, code: "invalid_params", message: "invalid preferences")
                return
            }
            pendingPreferences = prefs
            sessionHost.applyPreferences(prefs)
            sendResponse(id: id, ok: true, data: [:])
        case "shortcuts.set":
            let bindings = data["bindings"] as? [String: String] ?? [:]
            let outcome = sessionHost.setShortcuts(bindings)
            if let invalid = outcome.invalid {
                sendError(id: id, code: "invalid_params", message: invalid)
                return
            }
            sendResponse(id: id, ok: true, data: [
                "accepted": outcome.accepted,
                "conflicts": outcome.conflicts,
            ])
        case "shutdown":
            handleShutdown(id: id)
        case "spike.companion.show":
            let levelTop = (data["levelTop"] as? Bool) ?? false
            spikeBar?.show(levelTop: levelTop)
            sendResponse(id: id, ok: true, data: [:])
        case "spike.companion.hide":
            spikeBar?.hide()
            sendResponse(id: id, ok: true, data: [:])
        case "spike.companion.level":
            let top = (data["top"] as? Bool) ?? false
            spikeBar?.setLevelTop(top)
            sendResponse(id: id, ok: true, data: [:])
        case "spike.capture.probe":
            Task { @MainActor [weak self] in
                guard let self else { return }
                await self.handleCaptureProbe(id: id, data: data)
            }
        case "spike.track.probe":
            handleTrackProbe(id: id, data: data)
        default:
            sendError(id: id, code: "invalid_params", message: "unsupported request: \(name)")
        }
    }

    // MARK: - session / text / live / task

    private func handleSessionOpen(id: String, data: [String: Any]) {
        guard let endpointString = data["endpoint"] as? String,
              let url = URL(string: endpointString),
              let scheme = url.scheme?.lowercased(), scheme == "ws" || scheme == "wss",
              let host = url.host, !host.isEmpty else {
            sendError(id: id, code: "invalid_params",
                      message: "session.open.endpoint must be a ws:// or wss:// URL")
            return
        }
        if sessionHost.hasOpenSession {
            sendError(id: id, code: "conflict", message: "a session is already open")
            return
        }
        let mode = data["mode"] as? String ?? "dry-run"
        let live = helperJSONBool(data["live"]) ?? false
        let pids = (data["excludedPids"] as? [NSNumber])?.map { $0.int32Value } ?? []
        let companion = data["companionHost"] as? String ?? "none"
        let authToken = data["authToken"] as? String
        Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                let session = try await self.sessionHost.open(
                    endpoint: url, mode: mode, live: live,
                    excludedPids: pids, companionHost: companion,
                    authToken: authToken
                )
                self.sendResponse(id: id, ok: true, data: ["session": session, "driveMode": self.sessionHost.driveEnabled])
            } catch SessionHostError.timeout {
                self.sessionHost.stop(reason: "open_timeout")
                self.sendError(id: id, code: "timeout",
                               message: "session.created timeout", retryable: true)
            } catch SessionHostError.conflict {
                self.sendError(id: id, code: "conflict",
                               message: "session.open already in progress")
            } catch {
                self.sendError(id: id, code: "not_ready",
                               message: "backend connection failed", retryable: true)
            }
        }
    }

    private func handleTextSubmit(id: String, data: [String: Any]) async {
        let text = data["text"] as? String ?? ""
        switch await sessionHost.submit(text: text) {
        case .accepted:
            sendResponse(id: id, ok: true, data: ["accepted": true])
        case .emptyText:
            sendError(id: id, code: "invalid_params", message: "text must not be empty")
        case .offline, .notConnected, .sessionNotReady:
            sendError(id: id, code: "session_not_open",
                      message: "no handshaken session", retryable: true)
        case .sendFailed:
            sendError(id: id, code: "internal_error",
                      message: "websocket send failed", retryable: true)
        case .encodingFailed:
            sendError(id: id, code: "internal_error", message: "could not encode text")
        }
    }

    // MARK: - permissions

    private func permissionStatus(_ kind: HelperPermissionKind) -> String {
        switch kind {
        case .screen:
            return CGPreflightScreenCaptureAccess() ? "granted" : "denied"
        case .mic:
            switch AVCaptureDevice.authorizationStatus(for: .audio) {
            case .authorized: return "granted"
            case .denied: return "denied"
            case .restricted: return "restricted"
            case .notDetermined: return "not_determined"
            @unknown default: return "unknown"
            }
        case .accessibility:
            return AXIsProcessTrusted() ? "granted" : "denied"
        }
    }

    private func allPermissionStatuses() -> [String: String] {
        var result: [String: String] = [:]
        for kind in HelperPermissionKind.allCases {
            result[kind.rawValue] = permissionStatus(kind)
        }
        return result
    }

    private func handlePermissionsGet(id: String, data: [String: Any]) {
        let kindValue = data["kind"] as? String
        let kind = kindValue.flatMap(HelperPermissionKind.init(rawValue:))
        if kindValue != nil && kind == nil {
            sendError(id: id, code: "invalid_params", message: "unknown permission kind")
            return
        }

        let wantsProbe = (data["probe"] as? Bool) == true
        if wantsProbe {
            guard let kind, kind == .screen || kind == .mic else {
                sendError(id: id, code: "invalid_params", message: "probe requires kind screen|mic")
                return
            }
            let status = permissionStatus(kind)
            if status != "granted" {
                sendResponse(id: id, ok: true, data: [
                    "permissions": allPermissionStatuses(),
                    "kind": kind.rawValue,
                    "status": status,
                    "probe": ["ok": false, "kind": kind.rawValue, "error": "permission_not_granted"],
                ])
                return
            }
            Task { @MainActor [weak self] in
                guard let self else { return }
                let result = kind == .screen ? await self.probeScreen() : await self.probeMic()
                self.sendResponse(id: id, ok: true, data: [
                    "permissions": self.allPermissionStatuses(),
                    "kind": kind.rawValue,
                    "status": self.permissionStatus(kind),
                    "probe": result,
                ])
            }
            return
        }

        var payload: [String: Any] = ["permissions": allPermissionStatuses()]
        if let kind {
            payload["kind"] = kind.rawValue
            payload["status"] = permissionStatus(kind)
        }
        sendResponse(id: id, ok: true, data: payload)
    }

    private func handlePermissionsRequest(id: String, data: [String: Any]) {
        guard let kindValue = data["kind"] as? String,
              let kind = HelperPermissionKind(rawValue: kindValue) else {
            sendError(
                id: id,
                code: "invalid_params",
                message: "permissions.request requires kind screen|mic|accessibility"
            )
            return
        }
        // Reply immediately with pending; the OS prompt result arrives via permissions.changed.
        sendResponse(id: id, ok: true, data: ["status": "pending"])
        DispatchQueue.main.async { [weak self] in
            self?.requestPermission(kind)
        }
    }

    private func requestPermission(_ kind: HelperPermissionKind) {
        switch kind {
        case .mic:
            if AVCaptureDevice.authorizationStatus(for: .audio) == .notDetermined {
                AVCaptureDevice.requestAccess(for: .audio) { [weak self] _ in
                    DispatchQueue.main.async { [weak self] in
                        self?.emitPermissionChanged(.mic)
                    }
                }
            } else {
                emitPermissionChanged(.mic)
            }
        case .screen:
            let before = permissionStatus(.screen)
            _ = CGRequestScreenCaptureAccess()
            pollPermission(.screen, initial: before, timeout: 180)
        case .accessibility:
            let before = permissionStatus(.accessibility)
            let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
            _ = AXIsProcessTrustedWithOptions(options)
            pollPermission(.accessibility, initial: before, timeout: 180)
        }
    }

    private func pollPermission(_ kind: HelperPermissionKind, initial: String, timeout: TimeInterval) {
        permissionTasks[kind]?.cancel()
        let deadline = Date().addingTimeInterval(timeout)
        permissionTasks[kind] = Task { @MainActor [weak self] in
            while !Task.isCancelled, Date() < deadline {
                try? await Task.sleep(for: .milliseconds(500))
                guard let self else { return }
                let current = self.permissionStatus(kind)
                if current != initial {
                    self.emitPermissionChanged(kind)
                    return
                }
            }
            guard let self, !Task.isCancelled else { return }
            self.emitPermissionChanged(kind)
        }
    }

    private func emitPermissionChanged(_ kind: HelperPermissionKind) {
        emitEvent(name: "permissions.changed", data: [
            "kind": kind.rawValue,
            "status": permissionStatus(kind),
        ])
    }

    // MARK: - synthetic probes

    private func probeScreen() async -> [String: Any] {
        do {
            let content = try await SCShareableContent.excludingDesktopWindows(
                false,
                onScreenWindowsOnly: true
            )
            guard let display = content.displays.first(where: { $0.displayID == CGMainDisplayID() })
                ?? content.displays.first else {
                return ["ok": false, "kind": "screen", "error": "no_display"]
            }
            let filter = SCContentFilter(display: display, excludingWindows: [])
            let config = SCStreamConfiguration()
            config.width = display.width
            config.height = display.height
            config.showsCursor = false
            let image = try await SCScreenshotManager.captureImage(
                contentFilter: filter,
                configuration: config
            )
            let markerPixels = countMarkerPixels(in: image)
            return [
                "ok": true,
                "kind": "screen",
                "width": image.width,
                "height": image.height,
                "markerPixels": markerPixels,
                "markerFound": markerPixels > 500,
            ]
        } catch {
            return ["ok": false, "kind": "screen", "error": error.localizedDescription]
        }
    }

    /// Count near-magenta pixels in a downscaled copy of the screenshot. The
    /// Electron page renders a large rgb(255, 0, 255) "SPIKE-A MARKER" block.
    private func countMarkerPixels(in image: CGImage) -> Int {
        let width = image.width
        let height = image.height
        guard width > 0, height > 0 else { return 0 }
        let scale = min(1.0, 1280.0 / Double(width))
        let scaledWidth = max(1, Int(Double(width) * scale))
        let scaledHeight = max(1, Int(Double(height) * scale))
        let bytesPerRow = scaledWidth * 4
        var pixels = [UInt8](repeating: 0, count: bytesPerRow * scaledHeight)
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        let bitmapInfo = CGImageAlphaInfo.premultipliedLast.rawValue
            | CGBitmapInfo.byteOrder32Big.rawValue
        return pixels.withUnsafeMutableBytes { raw -> Int in
            guard let base = raw.baseAddress,
                  let context = CGContext(
                      data: base,
                      width: scaledWidth,
                      height: scaledHeight,
                      bitsPerComponent: 8,
                      bytesPerRow: bytesPerRow,
                      space: colorSpace,
                      bitmapInfo: bitmapInfo
                  ) else { return 0 }
            context.interpolationQuality = .low
            context.draw(image, in: CGRect(x: 0, y: 0, width: scaledWidth, height: scaledHeight))
            let bytes = raw.bindMemory(to: UInt8.self)
            var count = 0
            var index = 0
            while index + 3 < bytes.count {
                let red = Int(bytes[index])
                let green = Int(bytes[index + 1])
                let blue = Int(bytes[index + 2])
                if red > 200 && green < 80 && blue > 200 { count += 1 }
                index += 4
            }
            return count
        }
    }

    private func probeMic() async -> [String: Any] {
        let status = permissionStatus(.mic)
        guard status == "granted" else {
            return ["ok": false, "kind": "mic", "error": "mic_permission_\(status)"]
        }
        let engine = AVAudioEngine()
        let input = engine.inputNode
        let format = input.inputFormat(forBus: 0)
        guard format.channelCount > 0, format.sampleRate > 0 else {
            return ["ok": false, "kind": "mic", "error": "no_input_device"]
        }

        final class LevelAccumulator {
            var sumSquares: Double = 0
            var sampleCount: Int = 0
        }
        let accumulator = LevelAccumulator()
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
            guard let channels = buffer.floatChannelData else { return }
            let frames = Int(buffer.frameLength)
            let channel = channels[0]
            var localSum = 0.0
            for index in 0..<frames {
                let sample = Double(channel[index])
                localSum += sample * sample
            }
            accumulator.sumSquares += localSum
            accumulator.sampleCount += frames
        }
        do {
            engine.prepare()
            try engine.start()
        } catch {
            input.removeTap(onBus: 0)
            return ["ok": false, "kind": "mic", "error": error.localizedDescription]
        }
        try? await Task.sleep(for: .milliseconds(500))
        engine.stop()
        input.removeTap(onBus: 0)
        let rms = accumulator.sampleCount > 0
            ? sqrt(accumulator.sumSquares / Double(accumulator.sampleCount))
            : 0
        return [
            "ok": true,
            "kind": "mic",
            "rms": rms,
            "samples": accumulator.sampleCount,
        ]
    }

    // MARK: - shutdown

    private func handleShutdown(id: String) {
        guard !shuttingDown else { return }
        shuttingDown = true
        for task in permissionTasks.values { task.cancel() }
        permissionTasks.removeAll()
        spikeBar?.hide()
        sessionHost.shutdown()
        sendResponse(id: id, ok: true, data: [:])
        helperLog("shutdown requested")
        DispatchQueue.main.async {
            exit(0)
        }
    }

    // MARK: - Spike B capture / tracking probes

    private func handleCaptureProbe(id: String, data: [String: Any]) async {
        let pids = (data["excludedPids"] as? [NSNumber])?.map { $0.int32Value } ?? []
        let includeOwn = (data["includeOwnWindows"] as? Bool) ?? false
        let displayOverride = (data["displayId"] as? NSNumber)?.uint32Value

        final class Collector {
            let lock = NSLock()
            var frames = 0
            var lastData: Data?
            var width = 0
            var height = 0
            var displayId = 0
            var lastError: String?
        }

        let collector = Collector()
        let engine = ScreenCaptureEngine()
        if displayOverride != nil {
            engine.followsFrontWindowDisplay = false
        }
        engine.updateCaptureQuality(maxEdge: 960, jpegQuality: 50)
        engine.setExcludedProcessIDs(Set(pids.map { pid_t($0) }))
        engine.onFrame = { jpeg, meta in
            collector.lock.withLock {
                collector.frames += 1
                collector.lastData = jpeg
                collector.width = meta.width
                collector.height = meta.height
                collector.displayId = meta.displayId
            }
        }
        engine.onError = { message in
            collector.lock.withLock { collector.lastError = message }
        }
        probeEngine = engine

        if let displayOverride, displayOverride != 0 {
            await engine.start(display: CGDirectDisplayID(displayOverride), includeOwnWindows: includeOwn)
        } else {
            await engine.start(includeOwnWindows: includeOwn)
        }
        try? await Task.sleep(for: .milliseconds(1400))
        await engine.stop()
        probeEngine = nil

        let snapshot = collector.lock.withLock { () -> (Int, Data?, Int, Int, Int, String?) in
            (collector.frames, collector.lastData, collector.width, collector.height,
             collector.displayId, collector.lastError)
        }
        let (frames, lastData, width, height, displayId, lastError) = snapshot

        var payload: [String: Any] = ["ok": frames > 0, "frames": frames]
        if width > 0 {
            payload["width"] = width
            payload["height"] = height
            payload["displayId"] = displayId
        }
        if let lastError {
            payload["error"] = lastError
        }
        if let lastData {
            let path = FileManager.default.temporaryDirectory
                .appendingPathComponent("miniskydive-spike-capture-\(UUID().uuidString).jpg")
            do {
                try lastData.write(to: path)
                payload["imagePath"] = path.path
            } catch {
                payload["error"] = "write_failed: \(error.localizedDescription)"
            }
        }
        sendResponse(id: id, ok: true, data: payload)
    }

    private func handleTrackProbe(id: String, data: [String: Any]) {
        let pids = (data["excludedPids"] as? [NSNumber])?.map { $0.int32Value } ?? []
        let engine = ScreenCaptureEngine()
        engine.setExcludedProcessIDs(Set(pids.map { pid_t($0) }))
        let display = engine.probeTrackedDisplay()
        sendResponse(id: id, ok: true, data: [
            "displayId": Int(display),
            "screenCount": NSScreen.screens.count,
        ])
    }
}

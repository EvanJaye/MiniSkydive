import AppKit
import Carbon.HIToolbox
import Foundation
import MiniSkydiveKit

// MARK: - preferences (Main is the single source of truth)

/// The ten locked preference fields from `preferences.updated`.
/// Helper only ever holds them in memory; Main persists and re-sends.
struct SessionPreferences: Equatable {
    var language: String = "zh-Hans"
    var driveMode: Bool = false
    var includeOwnWindows: Bool = false
    var routeRepliesToCaptions: Bool = true
    var virtualCursorEnabled: Bool = true
    var wakeWord: String = "你好贾维斯"
    var wakeModel: String = "int8"
    var readVoiceReplies: Bool = true
    var readTextReplies: Bool = false
    var speechEngine: String = "system"

    private enum Kind { case string, bool }

    private static let fields: [(String, Kind)] = [
        ("language", .string),
        ("driveMode", .bool),
        ("includeOwnWindows", .bool),
        ("routeRepliesToCaptions", .bool),
        ("virtualCursorEnabled", .bool),
        ("wakeWord", .string),
        ("wakeModel", .string),
        ("readVoiceReplies", .bool),
        ("readTextReplies", .bool),
        ("speechEngine", .string),
    ]

    /// Returns nil unless every locked field is present with the right type.
    static func parse(_ data: [String: Any]) -> SessionPreferences? {
        for (name, kind) in fields {
            guard let value = data[name], value is NSNull == false else { return nil }
            switch kind {
            case .string:
                if !(value is String) { return nil }
            case .bool:
                if helperJSONBool(value) == nil { return nil }
            }
        }
        var prefs = SessionPreferences()
        prefs.language = data["language"] as! String
        prefs.driveMode = helperJSONBool(data["driveMode"])!
        prefs.includeOwnWindows = helperJSONBool(data["includeOwnWindows"])!
        prefs.routeRepliesToCaptions = helperJSONBool(data["routeRepliesToCaptions"])!
        prefs.virtualCursorEnabled = helperJSONBool(data["virtualCursorEnabled"])!
        prefs.wakeWord = data["wakeWord"] as! String
        prefs.wakeModel = data["wakeModel"] as! String
        prefs.readVoiceReplies = helperJSONBool(data["readVoiceReplies"])!
        prefs.readTextReplies = helperJSONBool(data["readTextReplies"])!
        prefs.speechEngine = data["speechEngine"] as! String
        return prefs
    }

    var dictionary: [String: Any] {
        [
            "language": language,
            "driveMode": driveMode,
            "includeOwnWindows": includeOwnWindows,
            "routeRepliesToCaptions": routeRepliesToCaptions,
            "virtualCursorEnabled": virtualCursorEnabled,
            "wakeWord": wakeWord,
            "wakeModel": wakeModel,
            "readVoiceReplies": readVoiceReplies,
            "readTextReplies": readTextReplies,
            "speechEngine": speechEngine,
        ]
    }
}

/// JSON booleans only (NSNumber(1) is not a boolean).
func helperJSONBool(_ value: Any?) -> Bool? {
    guard let number = value as? NSNumber,
          CFGetTypeID(number) == CFBooleanGetTypeID() else { return nil }
    return number.boolValue
}

// MARK: - canonical shortcuts

/// A platform-neutral canonical shortcut string such as `"Command+Shift+M"`
/// translated to a Carbon key code and modifier mask.
struct CanonicalShortcut: Equatable {
    let keyCode: UInt32
    let modifiers: UInt32
    let label: String

    var identity: String { "\(keyCode):\(modifiers)" }

    static func parse(_ spec: String) -> CanonicalShortcut? {
        let parts = spec.split(separator: "+").map { $0.trimmingCharacters(in: .whitespaces) }
        guard parts.count >= 2, let key = parts.last, !key.isEmpty else { return nil }
        var mods: UInt32 = 0
        var labels: [String] = []
        for raw in parts.dropLast() {
            switch raw.lowercased() {
            case "command", "cmd", "⌘":
                mods |= UInt32(cmdKey); labels.append("Command")
            case "shift", "⇧":
                mods |= UInt32(shiftKey); labels.append("Shift")
            case "option", "alt", "⌥":
                mods |= UInt32(optionKey); labels.append("Option")
            case "control", "ctrl", "⌃":
                mods |= UInt32(controlKey); labels.append("Control")
            default:
                return nil
            }
        }
        // At least one "real" modifier (same rule as Shortcut).
        let required = UInt32(cmdKey | controlKey | optionKey)
        guard mods & required != 0 else { return nil }
        guard let code = keyCode(for: key) else { return nil }
        let label = (labels + [key]).joined(separator: "+")
        return CanonicalShortcut(keyCode: code, modifiers: mods, label: label)
    }

    static func keyCode(for token: String) -> UInt32? {
        let upper = token.uppercased()
        let letters: [String: Int] = [
            "A": kVK_ANSI_A, "B": kVK_ANSI_B, "C": kVK_ANSI_C, "D": kVK_ANSI_D,
            "E": kVK_ANSI_E, "F": kVK_ANSI_F, "G": kVK_ANSI_G, "H": kVK_ANSI_H,
            "I": kVK_ANSI_I, "J": kVK_ANSI_J, "K": kVK_ANSI_K, "L": kVK_ANSI_L,
            "M": kVK_ANSI_M, "N": kVK_ANSI_N, "O": kVK_ANSI_O, "P": kVK_ANSI_P,
            "Q": kVK_ANSI_Q, "R": kVK_ANSI_R, "S": kVK_ANSI_S, "T": kVK_ANSI_T,
            "U": kVK_ANSI_U, "V": kVK_ANSI_V, "W": kVK_ANSI_W, "X": kVK_ANSI_X,
            "Y": kVK_ANSI_Y, "Z": kVK_ANSI_Z,
        ]
        if let code = letters[upper] { return UInt32(code) }
        let digits: [String: Int] = [
            "0": kVK_ANSI_0, "1": kVK_ANSI_1, "2": kVK_ANSI_2, "3": kVK_ANSI_3,
            "4": kVK_ANSI_4, "5": kVK_ANSI_5, "6": kVK_ANSI_6, "7": kVK_ANSI_7,
            "8": kVK_ANSI_8, "9": kVK_ANSI_9,
        ]
        if let code = digits[token] { return UInt32(code) }
        let special: [String: Int] = [
            "SPACE": kVK_Space, "TAB": kVK_Tab, "RETURN": kVK_Return,
            "ENTER": kVK_Return, "ESCAPE": kVK_Escape, "ESC": kVK_Escape,
            "DELETE": kVK_Delete, "BACKSPACE": kVK_Delete,
            "LEFT": kVK_LeftArrow, "RIGHT": kVK_RightArrow,
            "UP": kVK_UpArrow, "DOWN": kVK_DownArrow,
            "HOME": kVK_Home, "END": kVK_End,
            "PAGEUP": kVK_PageUp, "PAGEDOWN": kVK_PageDown,
            "F1": kVK_F1, "F2": kVK_F2, "F3": kVK_F3, "F4": kVK_F4,
            "F5": kVK_F5, "F6": kVK_F6, "F7": kVK_F7, "F8": kVK_F8,
            "F9": kVK_F9, "F10": kVK_F10, "F11": kVK_F11, "F12": kVK_F12,
        ]
        return special[upper].map { UInt32($0) }
    }
}

// MARK: - SessionHost

// In-memory UserDefaults used only to satisfy GlobalHotkeyMonitor's storage
// parameter; Helper must never write the user's preferences domain.
final class MemoryDefaults: UserDefaults {
    private var storage: [String: Any] = [:]

    override func data(forKey defaultName: String) -> Data? {
        storage[defaultName] as? Data
    }

    override func set(_ value: Any?, forKey defaultName: String) {
        storage[defaultName] = value
    }
}


enum SessionHostError: Error {
    case timeout
    case conflict
    case notReady
    case invalidEndpoint
}

/// Owns one backend session for the Helper: the SkydiveSessionClient, its
/// overlay, native hotkeys, and the set of Electron window PIDs that must be
/// excluded from capture / display tracking. Never reads or writes UserDefaults
/// or credentials: Main is the single source of truth via `preferences.updated`.
@MainActor
final class SessionHost: NSObject {
    private let client: SkydiveSessionClient
    private var overlay: OverlayController?
    private var hotkeys: GlobalHotkeyMonitor?

    var emit: ((String, [String: Any]) -> Void)?
    var onSessionCreated: ((String) -> Void)?

    private(set) var sessionId: String = ""
    private(set) var connection: ConnectionStatus = .offline
    private(set) var phase: AgentPhase = .idle
    private(set) var liveOn = false
    private(set) var stopped = true
    private(set) var tasks: [String: TaskRecord] = [:]
    private(set) var excludedPIDs: [Int32] = []
    private(set) var preferences = SessionPreferences()
    private(set) var companionHost = "none"
    private(set) var shortcutBindings: [String: String] = [:]
    private(set) var shortcutConflicts: [String] = []

    var driveEnabled: Bool { client.isDriveModeEnabled }
    var hasOpenSession: Bool { connection == .connected && !stopped }
    private var pendingOpen: CheckedContinuation<String, Error>?
    private var openTimeoutTask: Task<Void, Never>?
    private static let shortcutSignature: OSType = 0x4D53_4B53 // 'MSKS'
    private var shortcutRefs: [EventHotKeyRef] = []
    private var shortcutIDs: [UInt32: String] = [:]
    private var shortcutHandler: EventHandlerRef?
    private var shortcutObserver: NSObjectProtocol?
    private var nextShortcutID: UInt32 = 1

    /// T4: production-only UI wiring (overlay + native hotkey monitor). Tests
    /// never call this, so they do not create windows or system hotkeys.
    func attachUI() {
        guard overlay == nil else { return }
        let ui = OverlayController()
        ui.model.routeRepliesToCaptions = preferences.routeRepliesToCaptions
        ui.virtualCursorEnabled = preferences.virtualCursorEnabled
        overlay = ui
        let monitor = GlobalHotkeyMonitor(defaults: SessionHost.memoryDefaults())
        monitor.onToggleVoiceMute = { [weak self] in
            Task { @MainActor in
                guard let self else { return }
                _ = self.setLive(!self.liveOn, wakeMode: nil)
            }
        }
        monitor.onToggleDrawMode = { [weak self] in
            Task { @MainActor in self?.overlay?.toggleDrawMode() }
        }
        monitor.onEscapePressed = { [weak self] isDouble in
            Task { @MainActor in
                self?.stop(reason: isDouble ? "escape_double" : "escape")
            }
        }
        // Main owns configurable global shortcuts (via Electron globalShortcut)
        // so Helper only monitors physical Esc / Esc×2 here.
        monitor.start(registerHotkeys: false)
        hotkeys = monitor
    }

    /// Ephemeral defaults: the Helper only ever reads Main-provided preferences
    /// and must never write UserDefaults.
    private static func memoryDefaults() -> UserDefaults {
        return MemoryDefaults()
    }

    init(client: SkydiveSessionClient = SkydiveSessionClient(),
         overlay: OverlayController? = nil,
         hotkeys: GlobalHotkeyMonitor? = nil) {
        self.client = client
        self.overlay = overlay
        self.hotkeys = hotkeys
        super.init()
        client.delegate = self
        // Main may have sent preferences before the session opened.
        client.wakeMode = preferences.wakeWord != ""
        client.wakeWord = preferences.wakeWord
        client.wakeModel = preferences.wakeModel
        installShortcutEventHandler()
    }

    deinit {
        // EventHotKeyRefs are released by unregisterShortcuts().
    }

    // MARK: open / stop

    func open(endpoint: URL, mode: String, live: Bool,
              excludedPids: [Int32], companionHost: String,
              authToken: String? = nil) async throws -> String {
        guard pendingOpen == nil else { throw SessionHostError.conflict }
        self.companionHost = companionHost
        self.excludedPIDs = excludedPids
        client.setAuthToken(authToken)
        client.screenCapture.setExcludedProcessIDs(Set(excludedPids.map { pid_t($0) }))
        client.updateEndpoint(endpoint)
        stopped = false
        sessionId = ""
        phase = .idle
        connection = .connecting
        client.setDriveMode(mode == "drive")
        client.setIncludeOwnWindows(preferences.includeOwnWindows)
        client.wakeMode = false
        client.wakeWord = preferences.wakeWord
        client.wakeModel = preferences.wakeModel

        openTimeoutTask?.cancel()
        openTimeoutTask = nil
        let id = try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<String, Error>) in
            pendingOpen = continuation
            openTimeoutTask = Task { @MainActor [weak self] in
                try? await Task.sleep(for: .seconds(15))
                guard let self, let pending = self.pendingOpen else { return }
                self.pendingOpen = nil
                self.openTimeoutTask = nil
                pending.resume(throwing: SessionHostError.timeout)
            }
            client.connect(liveOn: live, driveMode: mode == "drive",
                           includeOwnWindows: preferences.includeOwnWindows)
        }
        onSessionCreated?(id)
        return id
    }

    /// Local block first, then tell the backend. The socket stays open so state
    /// can still be queried; `text.submit` refuses until another session.open.
    func stop(reason: String?) {
        stopped = true
        liveOn = false
        client.setDriveMode(false)
        client.setLive(false)
        client.micCapture.stop()
        client.sendStop(scope: "user")
        overlay?.clearInk()
        overlay?.setDrawMode(false)
        phase = .paused
        if let pending = pendingOpen {
            pendingOpen = nil
            openTimeoutTask?.cancel()
            openTimeoutTask = nil
            pending.resume(throwing: SessionHostError.notReady)
        }
        var data: [String: Any] = ["phase": "paused", "label": "Stopped", "stopped": true, "live": false]
        if let reason, !reason.isEmpty { data["reason"] = reason }
        emit?("phase.changed", data)
    }

    /// Full teardown for Helper shutdown: stop active session, release hotkeys and observer.
    func shutdown() {
        stop(reason: "shutdown")
        unregisterShortcuts()
        if let observer = shortcutObserver {
            NotificationCenter.default.removeObserver(observer)
            shortcutObserver = nil
        }
        client.disconnect()
    }

    func submit(text: String) async -> TextSubmitResult {
        guard !stopped else { return .offline }
        return await client.submitText(text)
    }

    func setLive(_ on: Bool, wakeMode: Bool?) -> Bool {
        guard hasOpenSession else { return false }
        if let wakeMode { client.wakeMode = wakeMode }
        client.setLive(on)
        if !on { client.micCapture.stop() }
        liveOn = on
        return true
    }

    func taskAction(_ action: String, taskId: String) -> Bool {
        guard !stopped, tasks[taskId] != nil else { return false }
        client.sendTaskAction(action, taskId: taskId)
        return true
    }

    func setExcludedPIDs(_ pids: [Int32]) {
        excludedPIDs = pids
        client.screenCapture.setExcludedProcessIDs(Set(pids.map { pid_t($0) }))
    }

    func applyPreferences(_ prefs: SessionPreferences) {
        preferences = prefs
        client.wakeMode = false
        client.wakeWord = prefs.wakeWord
        client.wakeModel = prefs.wakeModel
        client.setIncludeOwnWindows(prefs.includeOwnWindows)
        overlay?.model.routeRepliesToCaptions = prefs.routeRepliesToCaptions
        overlay?.virtualCursorEnabled = prefs.virtualCursorEnabled
    }

    struct ShortcutSetOutcome {
        var accepted: [String]
        var conflicts: [String]
        var invalid: String?
    }

    /// Canonical strings are translated to Carbon key codes here. Any two
    /// actions that map to the same key/modifier combination conflict, as do
    /// keys the OS refuses to register.
    func setShortcuts(_ bindings: [String: String]) -> ShortcutSetOutcome {
        var parsed: [String: CanonicalShortcut] = [:]
        for (action, spec) in bindings {
            guard let shortcut = CanonicalShortcut.parse(spec) else {
                return ShortcutSetOutcome(accepted: [], conflicts: [], invalid: "invalid shortcut for \(action)")
            }
            parsed[action] = shortcut
        }
        var byIdentity: [String: String] = [:]
        var conflicts = Set<String>()
        for (action, sc) in parsed {
            if let other = byIdentity[sc.identity] {
                conflicts.insert(action)
                conflicts.insert(other)
            } else {
                byIdentity[sc.identity] = action
            }
        }
        unregisterShortcuts()
        shortcutIDs.removeAll()
        var accepted: [String] = []
        var regFailed = Set<String>()
        for action in parsed.keys.sorted() where !conflicts.contains(action) {
            guard let sc = parsed[action] else { continue }
            var ref: EventHotKeyRef?
            let hotkeyID = EventHotKeyID(signature: Self.shortcutSignature, id: nextShortcutID)
            let status = RegisterEventHotKey(sc.keyCode, sc.modifiers, hotkeyID,
                                             GetApplicationEventTarget(), 0, &ref)
            if status == noErr, let ref {
                shortcutRefs.append(ref)
                shortcutIDs[nextShortcutID] = action
                nextShortcutID += 1
                accepted.append(action)
            } else {
                regFailed.insert(action)
                conflicts.insert(action)
            }
        }
        shortcutBindings = bindings
        shortcutConflicts = conflicts.sorted()
        return ShortcutSetOutcome(accepted: accepted.sorted(), conflicts: shortcutConflicts, invalid: nil)
    }

    func unregisterShortcuts() {
        for ref in shortcutRefs { UnregisterEventHotKey(ref) }
        shortcutRefs.removeAll()
        shortcutIDs.removeAll()
        nextShortcutID = 1
    }

    private func installShortcutEventHandler() {
        shortcutObserver = NotificationCenter.default.addObserver(
            forName: Notification.Name("miniskydive.helper.hotkey"),
            object: nil, queue: .main
        ) { [weak self] note in
            guard let number = note.userInfo?["id"] as? NSNumber else { return }
            Task { @MainActor [weak self] in self?.handleHotkey(id: number.uint32Value) }
        }
        var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard),
                                 eventKind: UInt32(kEventHotKeyPressed))
        InstallEventHandler(GetApplicationEventTarget(), { _, event, _ -> OSStatus in
            var hotkey = EventHotKeyID()
            let err = GetEventParameter(event, EventParamName(kEventParamDirectObject),
                                        EventParamType(typeEventHotKeyID), nil,
                                        MemoryLayout<EventHotKeyID>.size, nil, &hotkey)
            guard err == noErr, hotkey.signature == SessionHost.shortcutSignature else {
                return OSStatus(eventNotHandledErr)
            }
            NotificationCenter.default.post(
                name: Notification.Name("miniskydive.helper.hotkey"),
                object: nil,
                userInfo: ["id": NSNumber(value: hotkey.id)]
            )
            return noErr
        }, 1, &spec, nil, &shortcutHandler)
    }

    private func handleHotkey(id: UInt32) {
        guard let action = shortcutIDs[id] else { return }
        switch action {
        case "toggleLive", "toggleVoice":
            _ = setLive(!liveOn, wakeMode: nil)
        case "toggleDraw":
            overlay?.toggleDrawMode()
        case "emergencyStop":
            stop(reason: "shortcut")
        default:
            break
        }
    }

    // MARK: snapshot

    func snapshot() -> [String: Any] {
        let taskRows: [[String: Any]] = tasks.values
            .sorted { $0.updatedAt > $1.updatedAt }
            .map { task in
                [
                    "taskId": task.id,
                    "title": task.title,
                    "state": task.state,
                    "notes": task.notes,
                ]
            }
        var data: [String: Any] = [
            "connection": connection.rawValue,
            "phase": phase.rawValue,
            "live": liveOn,
            "stopped": stopped,
            "tasks": taskRows,
            "excludedPids": excludedPIDs.map { Int($0) },
            "preferences": preferences.dictionary,
            "companionHost": companionHost,
            "shortcutConflicts": shortcutConflicts,
            "driveMode": client.isDriveModeEnabled,
        ]
        if !sessionId.isEmpty { data["session"] = sessionId }
        return data
    }

    // MARK: delegate hops

    private func handleConnection(_ status: ConnectionStatus, detail: String?) {
        connection = status
        var data: [String: Any] = ["status": status.rawValue]
        if let detail, !detail.isEmpty { data["detail"] = detail }
        emit?("connection.changed", data)
        if status == .unreachable || status == .offline {
            // T7: a dropped connection resets to stopped and drops any prior
            // drive permission. A reconnect handshake therefore goes out as
            // dry-run; Main must explicitly open a new session to drive again.
            if !stopped {
                stopped = true
                liveOn = false
                client.setDriveMode(false)
                client.setLive(false)
                emit?("phase.changed", ["phase": AgentPhase.paused.rawValue, "label": "Disconnected"])
            }
        }
        if status == .connected {
            sessionId = client.currentSessionId
            if let pending = pendingOpen {
                pendingOpen = nil
                openTimeoutTask?.cancel()
                openTimeoutTask = nil
                pending.resume(returning: sessionId)
            }
        } else if (status == .unreachable || status == .offline), let pending = pendingOpen {
            pendingOpen = nil
            openTimeoutTask?.cancel()
            openTimeoutTask = nil
            pending.resume(throwing: SessionHostError.notReady)
        }
    }
}

extension SessionHost: SkydiveSessionDelegate {
    nonisolated func sessionDidChangeConnection(_ status: ConnectionStatus, detail: String?) {
        Task { @MainActor [weak self] in self?.handleConnection(status, detail: detail) }
    }

    nonisolated func sessionDidUpdatePhase(_ phase: AgentPhase, label: String, detail: String?) {
        Task { @MainActor [weak self] in
            guard let self else { return }
            self.phase = phase
            var data: [String: Any] = ["phase": phase.rawValue, "label": label]
            if let detail, !detail.isEmpty { data["detail"] = detail }
            self.emit?("phase.changed", data)
        }
    }

    nonisolated func sessionDidChangeLiveState(_ on: Bool, provider: String?) {
        Task { @MainActor [weak self] in
            guard let self, !self.stopped else { return }
            self.liveOn = on
            if !on { self.client.micCapture.stop() }
            self.emit?("phase.changed", ["phase": self.phase.rawValue, "live": on])
        }
    }

    nonisolated func sessionDidUpdateVoiceActivity(speaking: Bool) {}

    nonisolated func sessionDidReceiveTranscript(_ text: String, final: Bool) {
        Task { @MainActor [weak self] in
            self?.emit?("transcript.updated", ["text": text, "final": final])
        }
    }

    nonisolated func sessionDidUpdateWakeWord(_ word: String?, model: String?, error: String?) {}

    nonisolated func sessionDidWake(_ text: String, token: String) {
        Task { @MainActor [weak self] in self?.client.wakeReady(token) }
    }

    nonisolated func sessionDidReceiveReplyPrefix(_ text: String, source: ReplySource) {}

    nonisolated func sessionDidReceiveReply(_ text: String, source: ReplySource) {
        Task { @MainActor [weak self] in
            self?.emit?("reply.received", ["text": text, "source": source.rawValue])
            if self?.preferences.routeRepliesToCaptions == true {
                self?.overlay?.showCaption(text, ttlMs: 8000, isTranscript: false)
            }
        }
    }

    nonisolated func sessionDidReceiveInk(_ instruction: InkDrawInstruction) {
        Task { @MainActor [weak self] in self?.overlay?.applyInk(instruction) }
    }

    nonisolated func sessionDidUpdateTask(_ task: TaskRecord) {
        Task { @MainActor [weak self] in
            guard let self else { return }
            self.tasks[task.id] = task
            self.emit?("task.updated", [
                "taskId": task.id,
                "title": task.title,
                "state": task.state,
                "notes": task.notes,
            ])
        }
    }

    nonisolated func sessionDidExecuteClick(atDisplayPoint point: CGPoint) {
        Task { @MainActor [weak self] in self?.overlay?.showClickRipple(atDisplayPoint: point) }
    }

    nonisolated func sessionDidMoveVirtualCursor(atDisplayPoint point: CGPoint, verb: String) {
        Task { @MainActor [weak self] in
            self?.overlay?.showVirtualCursor(atDisplayPoint: point, verb: verb)
        }
    }

    nonisolated func sessionDidUpdateMicLevel(_ level: Float) {
        Task { @MainActor [weak self] in self?.emit?("mic.level", ["level": Double(level)]) }
    }

    nonisolated func sessionDidReceiveError(code: String, message: String) {
        Task { @MainActor [weak self] in
            if code == "mic" || code == "wake" { _ = self?.setLive(false, wakeMode: nil) }
            self?.emit?("phase.changed", [
                "phase": AgentPhase.error.rawValue,
                "label": message,
                "code": code,
            ])
        }
    }
}

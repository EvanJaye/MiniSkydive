import AppKit
import CoreGraphics
import Foundation

public enum ReplySource: String {
    case voice, text, other

    public func shouldRead(voice: Bool, text: Bool, live: Bool) -> Bool {
        switch self {
        case .voice: return voice && live
        case .text: return text
        case .other: return false
        }
    }
}

/// Observable result of submitting text to the current v1 session.
public enum TextSubmitResult: Equatable, Sendable {
    /// The envelope was accepted for delivery on the open WebSocket.
    case accepted
    /// Text was empty after trimming whitespace.
    case emptyText
    /// No session is active (never connected, or `disconnect()` was called).
    case offline
    /// A session is connecting/reconnecting; the WebSocket is not open.
    case notConnected
    /// The WebSocket is open but `session.created` has not been confirmed yet.
    case sessionNotReady
    /// URLSession reported a send failure; the client schedules a reconnect.
    case sendFailed
    /// The outbound envelope could not be encoded locally.
    case encodingFailed
}

/// Callbacks delivered on the main queue from `SkydiveSessionClient`.
public protocol SkydiveSessionDelegate: AnyObject {
    func sessionDidChangeConnection(_ status: ConnectionStatus, detail: String?)
    func sessionDidUpdatePhase(_ phase: AgentPhase, label: String, detail: String?)
    func sessionDidChangeLiveState(_ on: Bool, provider: String?)
    func sessionDidUpdateVoiceActivity(speaking: Bool)
    func sessionDidReceiveTranscript(_ text: String, final: Bool)
    func sessionDidUpdateWakeWord(_ word: String?, model: String?, error: String?)
    func sessionDidWake(_ text: String, token: String)
    func sessionDidReceiveReplyPrefix(_ text: String, source: ReplySource)
    func sessionDidReceiveReply(_ text: String, source: ReplySource)
    func sessionDidReceiveInk(_ instruction: InkDrawInstruction)
    func sessionDidUpdateTask(_ task: TaskRecord)
    func sessionDidExecuteClick(atDisplayPoint point: CGPoint)
    func sessionDidMoveVirtualCursor(atDisplayPoint point: CGPoint, verb: String)
    func sessionDidUpdateMicLevel(_ level: Float)
    func sessionDidReceiveError(code: String, message: String)
}

public extension SkydiveSessionDelegate {
    func sessionDidReceiveReplyPrefix(_ text: String, source: ReplySource) {}
    func sessionDidUpdateWakeWord(_ word: String?, model: String?, error: String?) {}
    func sessionDidWake(_ text: String, token: String) {}
    func sessionDidMoveVirtualCursor(atDisplayPoint point: CGPoint, verb: String) {}
}

/// Clean-room WebSocket + HTTP client connecting MiniSkydive macOS UI, ScreenCaptureEngine,
/// MicCaptureEngine, and QuartzActionExecutor to the Python `skydive-agent` backend.
public final class SkydiveSessionClient: NSObject, URLSessionWebSocketDelegate {
    public weak var delegate: SkydiveSessionDelegate?

    public let screenCapture = ScreenCaptureEngine()
    public let micCapture = MicCaptureEngine()
    public let executor = QuartzActionExecutor()

    private var urlSession: URLSession!
    private let stateLock = NSLock()
    private var webSocket: URLSessionWebSocketTask?
    private var isSocketOpen: Bool = false
    private var wsURL: URL
    private var authToken: String = ""
    private var driveMode: Bool = true
    public var wakeMode = false
    public static let defaultWakeWord = "你好贾维斯"
    public var wakeWord = SkydiveSessionClient.defaultWakeWord
    public var wakeModel = "int8"
    private var selectableWakeModel = false
    private var editableWakeWord = false
    private var supportsWake = false
    private var wantLive: Bool = true
    private var includeOwnWindows: Bool = false
    private var isStopped: Bool = true
    private var reconnectAttempt: Int = 0
    private var reconnectTask: Task<Void, Never>?
    private var receiveTask: Task<Void, Never>?
    private var sessionId: String = ""
    private var sessionStartTime: CFAbsoluteTime = CFAbsoluteTimeGetCurrent()
    private var audioSeq: UInt32 = 0
    private var lastLevelReportTime: CFAbsoluteTime = 0

    public init(wsURL: URL = URL(string: MiniSkydiveConstants.defaultBrainWSURL)!) {
        self.wsURL = wsURL
        super.init()
        let config = URLSessionConfiguration.default
        config.waitsForConnectivity = false
        self.urlSession = URLSession(configuration: config, delegate: self, delegateQueue: nil)
        wireMediaCallbacks()
    }

    public func updateEndpoint(_ url: URL) {
        stateLock.withLock { wsURL = url }
    }

    /// T7: per-launch managed-mode token sent as the `X-Skydive-Token` header.
    public func setAuthToken(_ token: String?) {
        stateLock.withLock { authToken = token ?? "" }
    }

    /// Session id from the last `session.created` (empty before the handshake).
    /// T4: SessionHost waits for this before answering `session.open`.
    public var currentSessionId: String {
        stateLock.withLock { sessionId }
    }

    public func setDriveMode(_ enabled: Bool) {
        stateLock.withLock { driveMode = enabled }
    }

    public var isDriveModeEnabled: Bool {
        stateLock.withLock { driveMode }
    }

    public func setIncludeOwnWindows(_ include: Bool) {
        guard includeOwnWindows != include else { return }
        includeOwnWindows = include
        if !isStopped {
            Task { await screenCapture.start(includeOwnWindows: include) }
        }
    }

    public func connect(liveOn: Bool, driveMode: Bool, includeOwnWindows: Bool) {
        stateLock.withLock {
            self.wantLive = liveOn
            self.driveMode = driveMode
            self.includeOwnWindows = includeOwnWindows
            self.isStopped = false
            reconnectTask?.cancel()
            reconnectTask = nil
            self.reconnectAttempt = 0
        }
        openSocket()
    }

    public func disconnect() {
        let oldTask: URLSessionWebSocketTask? = stateLock.withLock {
            isStopped = true
            isSocketOpen = false
            reconnectTask?.cancel()
            reconnectTask = nil
            receiveTask?.cancel()
            receiveTask = nil
            let task = webSocket
            webSocket = nil
            return task
        }
        oldTask?.cancel(with: .goingAway, reason: nil)
        micCapture.stop()
        Task { await screenCapture.stop() }
        notifyMain { $0.sessionDidChangeConnection(.offline, detail: nil) }
    }

    public func setLive(_ enabled: Bool) {
        if enabled && wakeMode && !isStopped && (!supportsWake || (wakeModel != "int8" && !selectableWakeModel) || (!editableWakeWord && wakeWord != Self.defaultWakeWord)) {
            wantLive = false
            micCapture.isMuted = true
            sendJSON(type: "live.stop", data: [:])
            notifyMain { $0.sessionDidReceiveError(code: "wake", message: "当前后端不支持唤醒，请重启新版 Python 后端。") }
            return
        }
        wantLive = enabled
        micCapture.isMuted = !enabled
        if enabled && !isStopped {
            sendJSON(type: wakeMode ? "wake.start" : "live.start", data: wakeMode ? ["word": wakeWord, "model": wakeModel] : [:])
            micCapture.start()
        } else {
            sendJSON(type: "live.stop", data: [:])
        }
    }

    public func updateWakeWord(_ word: String, model: String) {
        guard editableWakeWord, model == "int8" || selectableWakeModel else {
            notifyMain { $0.sessionDidUpdateWakeWord(nil, model: nil, error: "请重启支持唤醒设置的新版后端。") }
            return
        }
        sendJSON(type: "wake.update", data: ["word": word, "model": model])
    }

    public func wakeReady(_ token: String) {
        guard wakeMode, wantLive else { return }
        sendJSON(type: "wake.ready", data: ["token": token])
    }

    @discardableResult
    public func sendText(_ text: String) -> TextSubmitResult {
        switch preparedTextSubmission(text) {
        case .rejected(let result):
            return result
        case .envelope(let ws, let message):
            ws.send(.string(message)) { [weak self] error in
                if let error {
                    self?.scheduleReconnect(for: ws, reason: error.localizedDescription)
                }
            }
            return .accepted
        }
    }

    /// Async text submission with an observable result.
    /// `.accepted` only means the envelope was handed to the WebSocket; task results arrive via delegate events.
    public func submitText(_ text: String) async -> TextSubmitResult {
        switch preparedTextSubmission(text) {
        case .rejected(let result):
            return result
        case .envelope(let ws, let message):
            if let hook = testTextSubmitHook {
                do {
                    try await hook(message)
                    return .accepted
                } catch {
                    scheduleReconnect(for: ws, reason: error.localizedDescription)
                    return .sendFailed
                }
            }
            do {
                try await ws.send(.string(message))
                return .accepted
            } catch {
                scheduleReconnect(for: ws, reason: error.localizedDescription)
                return .sendFailed
            }
        }
    }

    private enum PreparedTextSubmission {
        case envelope(URLSessionWebSocketTask, String)
        case rejected(TextSubmitResult)
    }

    /// Shared gating for both the legacy fire-and-forget `sendText` and the async `submitText`.
    private func preparedTextSubmission(_ text: String) -> PreparedTextSubmission {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return .rejected(.emptyText) }
        return stateLock.withLock {
            if isStopped { return .rejected(.offline) }
            guard isSocketOpen else { return .rejected(.notConnected) }
            guard !sessionId.isEmpty else { return .rejected(.sessionNotReady) }
            guard let ws = webSocket else { return .rejected(.notConnected) }
            let envelope: [String: Any] = [
                "type": "input.text.append",
                "id": "cli_\(UUID().uuidString.prefix(12))",
                "session": sessionId,
                "ts": max(0, CFAbsoluteTimeGetCurrent() - sessionStartTime),
                "data": ["text": trimmed],
            ]
            guard let encoded = try? JSONSerialization.data(withJSONObject: envelope),
                  let message = String(data: encoded, encoding: .utf8) else {
                return .rejected(.encodingFailed)
            }
            return .envelope(ws, message)
        }
    }

    // MARK: - Internal test hooks (used by MiniSkydiveTests)

    /// When set, `submitText` uses this closure instead of `URLSessionWebSocketTask.send`.
    var testTextSubmitHook: ((String) async throws -> Void)?

    /// Forces the connection flags so submit gating can be tested without a live socket.
    func testSetConnectionState(stopped: Bool, socketOpen: Bool, sessionId: String) {
        stateLock.withLock {
            isStopped = stopped
            isSocketOpen = socketOpen
            self.sessionId = sessionId
            if socketOpen && webSocket == nil {
                webSocket = urlSession.webSocketTask(with: wsURL)
            }
        }
    }

    public func sendStop(scope: String = "user") {
        sendJSON(type: "computer.input.nack", data: ["scope": scope])
    }

    public func sendTaskAction(_ type: String, taskId: String) {
        sendJSON(type: type, data: ["task_id": taskId])
    }

    // MARK: - HTTP Runtime Config (/v1/config)

    public static func httpBaseURL(from wsURL: URL) -> URL {
        var comps = URLComponents(url: wsURL, resolvingAgainstBaseURL: false) ?? URLComponents()
        comps.scheme = (comps.scheme == "wss") ? "https" : "http"
        comps.path = ""
        comps.query = nil
        return comps.url ?? URL(string: MiniSkydiveConstants.defaultBrainHTTPURL)!
    }

    public static func fetchRuntimeConfig(wsURL: URL) async -> BackendRuntimeConfig? {
        let url = httpBaseURL(from: wsURL).appendingPathComponent("v1/config")
        var req = URLRequest(url: url)
        req.timeoutInterval = 3.0
        do {
            let (data, resp) = try await URLSession.shared.data(for: req)
            guard let http = resp as? HTTPURLResponse, (200..<300).contains(http.statusCode),
                  let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                return nil
            }
            let llm = obj["llm"] as? [String: Any] ?? [:]
            let asr = obj["asr"] as? [String: Any] ?? [:]
            let cap = obj["capture"] as? [String: Any] ?? [:]
            return BackendRuntimeConfig(
                llmDialect: (llm["dialect"] as? String) ?? "deepseek",
                llmBaseURL: (llm["base_url"] as? String) ?? (obj["url"] as? String) ?? "",
                llmModel: (llm["model"] as? String) ?? (obj["model"] as? String) ?? "",
                llmHasToken: (llm["has_api_key"] as? Bool) ?? (obj["has_token"] as? Bool) ?? false,
                virtualCursor: (obj["virtual_cursor"] as? Bool) ?? true,
                asrMode: (asr["mode"] as? String) ?? "local",
                asrEndpoint: (asr["endpoint"] as? String) ?? "https://api.siliconflow.cn/v1/audio/transcriptions",
                asrModel: (asr["model"] as? String) ?? "FunAudioLLM/SenseVoiceSmall",
                asrHasToken: (asr["has_api_key"] as? Bool) ?? (obj["asr_has_token"] as? Bool) ?? false,
                captureMaxEdge: (cap["max_edge"] as? Int) ?? 1280,
                captureJpegQuality: (cap["jpeg_quality"] as? Int) ?? 58
            )
        } catch {
            return nil
        }
    }

    public static func postRuntimeConfig(
        wsURL: URL,
        llmDialect: String = "deepseek",
        llmBaseURL: String,
        llmModel: String,
        llmToken: String?,
        clearLLMToken: Bool,
        virtualCursor: Bool = true,
        asrMode: String,
        asrEndpoint: String,
        asrModel: String,
        asrToken: String?,
        clearASRToken: Bool
    ) async -> Result<BackendRuntimeConfig, Error> {
        let url = httpBaseURL(from: wsURL).appendingPathComponent("v1/config")
        var payload: [String: Any] = [
            "dialect": llmDialect.trimmingCharacters(in: .whitespacesAndNewlines),
            "url": llmBaseURL.trimmingCharacters(in: .whitespacesAndNewlines),
            "model": llmModel.trimmingCharacters(in: .whitespacesAndNewlines),
            "virtual_cursor": virtualCursor,
        ]
        if clearLLMToken {
            payload["token"] = ""
        } else if let tok = llmToken?.trimmingCharacters(in: .whitespacesAndNewlines), !tok.isEmpty {
            payload["token"] = tok
        }

        var asrPayload: [String: Any] = [
            "mode": asrMode,
            "endpoint": asrEndpoint.trimmingCharacters(in: .whitespacesAndNewlines),
            "model": asrModel.trimmingCharacters(in: .whitespacesAndNewlines),
        ]
        if clearASRToken {
            asrPayload["token"] = ""
        } else if let atok = asrToken?.trimmingCharacters(in: .whitespacesAndNewlines), !atok.isEmpty {
            asrPayload["token"] = atok
        }
        payload["asr"] = asrPayload

        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.timeoutInterval = 6.0
        do {
            req.httpBody = try JSONSerialization.data(withJSONObject: payload)
            let (data, resp) = try await URLSession.shared.data(for: req)
            guard let http = resp as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
                let msg = String(data: data, encoding: .utf8) ?? "HTTP error"
                return .failure(NSError(domain: "MiniSkydive", code: 10, userInfo: [NSLocalizedDescriptionKey: msg]))
            }
            if let fetched = await fetchRuntimeConfig(wsURL: wsURL) {
                return .success(fetched)
            }
            return .success(BackendRuntimeConfig(
                llmDialect: llmDialect,
                llmBaseURL: llmBaseURL,
                llmModel: llmModel,
                llmHasToken: !clearLLMToken && !(llmToken ?? "").isEmpty,
                virtualCursor: virtualCursor,
                asrMode: asrMode,
                asrEndpoint: asrEndpoint,
                asrModel: asrModel,
                asrHasToken: !clearASRToken && !(asrToken ?? "").isEmpty
            ))
        } catch {
            return .failure(error)
        }
    }

    // MARK: - Internal Socket Management

    private func openSocket() {
        let (shouldOpen, previousTask, url, token) = stateLock.withLock { () -> (Bool, URLSessionWebSocketTask?, URL, String) in
            guard !isStopped else { return (false, nil, wsURL, "") }
            receiveTask?.cancel()
            receiveTask = nil
            let prev = webSocket
            webSocket = nil
            isSocketOpen = false
            sessionStartTime = CFAbsoluteTimeGetCurrent()
            audioSeq = 0
            return (true, prev, wsURL, authToken)
        }
        guard shouldOpen else { return }
        previousTask?.cancel(with: .goingAway, reason: nil)

        notifyMain { $0.sessionDidChangeConnection(.connecting, detail: "Connecting to \(url.host ?? "127.0.0.1")") }

        var request = URLRequest(url: url)
        if !token.isEmpty {
            request.setValue(token, forHTTPHeaderField: "X-Skydive-Token")
        }
        let task = urlSession.webSocketTask(with: request)
        task.maximumMessageSize = 32 * 1024 * 1024
        let installed = stateLock.withLock { () -> Bool in
            guard !isStopped else { return false }
            webSocket = task
            isSocketOpen = false
            return true
        }
        if installed {
            task.resume()
        } else {
            task.cancel(with: .goingAway, reason: nil)
        }
    }

    public func urlSession(
        _ session: URLSession,
        webSocketTask: URLSessionWebSocketTask,
        didOpenWithProtocol protocol: String?
    ) {
        let accepted = stateLock.withLock { () -> Bool in
            guard !isStopped, webSocketTask === webSocket else { return false }
            isSocketOpen = true
            reconnectAttempt = 0
            return true
        }
        guard accepted else { return }
        sendHandshake()
        startReceiving(on: webSocketTask)
    }

    public func urlSession(
        _ session: URLSession,
        webSocketTask: URLSessionWebSocketTask,
        didCloseWith closeCode: URLSessionWebSocketTask.CloseCode,
        reason: Data?
    ) {
        scheduleReconnect(for: webSocketTask, reason: "Connection closed")
    }

    public func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let wsTask = task as? URLSessionWebSocketTask, let error else { return }
        scheduleReconnect(for: wsTask, reason: error.localizedDescription)
    }

    private func sendHandshake() {
        let displays = screenCapture.currentDisplays().map { d -> [String: Any] in
            ["id": d.id, "width": d.width, "height": d.height, "scale": d.scale]
        }
        sendJSON(type: "session.create", data: [
            "client": MiniSkydiveConstants.clientName,
            "live": wantLive && !wakeMode,
            "mode": driveMode ? "drive" : "dry-run",
            "modes": ["drive", "dry-run"],
            "displays": displays,
            "capabilities": ["fresh_frame", "virtual_cursor"],
        ])
    }

    private func startReceiving(on task: URLSessionWebSocketTask) {
        let receiveJob = Task { [weak self] in
            while let self, !Task.isCancelled, !self.stateLock.withLock({ self.isStopped }) {
                do {
                    let message = try await task.receive()
                    switch message {
                    case .string(let text):
                        self.handleIncomingJSON(text)
                    case .data(let data):
                        if let text = String(data: data, encoding: .utf8), text.first == "{" {
                            self.handleIncomingJSON(text)
                        }
                    @unknown default:
                        break
                    }
                } catch {
                    if !Task.isCancelled {
                        self.scheduleReconnect(for: task, reason: error.localizedDescription)
                    }
                    break
                }
            }
        }
        stateLock.withLock {
            receiveTask?.cancel()
            receiveTask = receiveJob
        }
    }

    private func scheduleReconnect(for task: URLSessionWebSocketTask, reason: String) {
        let delay: Double? = stateLock.withLock {
            guard !isStopped, task === webSocket else { return nil }
            webSocket = nil
            isSocketOpen = false
            receiveTask?.cancel()
            receiveTask = nil
            reconnectAttempt += 1
            return min(6.0, pow(1.5, Double(min(reconnectAttempt, 5))) * 0.5)
        }
        guard let delay else { return }

        micCapture.stop()
        Task { await screenCapture.stop() }

        NSLog("MiniSkydive session disconnected (%@); reconnecting in %.1fs", reason, delay)
        notifyMain { $0.sessionDidChangeConnection(.unreachable, detail: reason) }

        let retry = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
            guard let self, !Task.isCancelled, !self.stateLock.withLock({ self.isStopped }) else { return }
            self.openSocket()
        }
        stateLock.withLock {
            reconnectTask?.cancel()
            reconnectTask = retry
        }
    }

    private func wireMediaCallbacks() {
        screenCapture.onFrame = { [weak self] jpegData, meta in
            guard let self else { return }
            let startTime: CFAbsoluteTime? = self.stateLock.withLock {
                guard !self.isStopped, self.isSocketOpen else { return nil }
                return self.sessionStartTime
            }
            guard let startTime else { return }
            let ts = max(0, CFAbsoluteTimeGetCurrent() - startTime)
            let packet = MediaPacketCodec.encode(
                channel: .jpegFrame,
                timestamp: ts,
                sequence: meta.sequence,
                payload: jpegData
            )
            self.sendBinary(packet)
            self.sendJSON(type: "media.frame.meta", data: [
                "seq": Int(meta.sequence),
                "display": meta.displayId,
                "width": meta.width,
                "height": meta.height,
                "changed_rect": meta.changedRect,
                "change_ratio": meta.changeRatio,
            ])
        }

        micCapture.onPCMChunk = { [weak self] pcmData, level in
            guard let self else { return }
            guard !self.stateLock.withLock({ self.isStopped }) else { return }
            let now = CFAbsoluteTimeGetCurrent()
            if (now - self.lastLevelReportTime) >= 0.05 {
                self.lastLevelReportTime = now
                self.notifyMain { $0.sessionDidUpdateMicLevel(level) }
            }
            guard !pcmData.isEmpty else { return }
            let snapshot: (UInt32, CFAbsoluteTime)? = self.stateLock.withLock {
                guard !self.isStopped, self.isSocketOpen else { return nil }
                self.audioSeq &+= 1
                return (self.audioSeq, self.sessionStartTime)
            }
            guard let (seq, startTime) = snapshot else { return }
            let ts = max(0, now - startTime)
            let packet = MediaPacketCodec.encode(
                channel: .pcm24kMono,
                timestamp: ts,
                sequence: seq,
                payload: pcmData
            )
            self.sendBinary(packet)
        }

        micCapture.onError = { [weak self] msg in
            self?.notifyMain { $0.sessionDidReceiveError(code: "mic", message: msg) }
        }

        screenCapture.onError = { [weak self] msg in
            guard let self else { return }
            NSLog("MiniSkydive ScreenCaptureKit warning (%@)", msg)
            if self.screenCapture.permissionDenied {
                self.notifyMain { $0.sessionDidReceiveError(code: "screen", message: msg) }
            }
        }
    }

    public func retryScreenCaptureIfNeeded() async {
        guard !isStopped, !screenCapture.isCapturing else { return }
        await screenCapture.start(includeOwnWindows: includeOwnWindows)
    }

    // MARK: - Protocol Encoding & Decoding

    private func sendBinary(_ data: Data, completion: (() -> Void)? = nil) {
        let ws: URLSessionWebSocketTask? = stateLock.withLock {
            guard !isStopped, isSocketOpen else { return nil }
            return webSocket
        }
        guard let ws else { return }
        ws.send(.data(data)) { [weak self] error in
            if let error {
                self?.scheduleReconnect(for: ws, reason: error.localizedDescription)
                return
            }
            completion?()
        }
    }

    private func sendJSON(type: String, data: [String: Any]) {
        let snapshot: (URLSessionWebSocketTask, String, CFAbsoluteTime)? = stateLock.withLock {
            guard !isStopped, isSocketOpen, let ws = webSocket else { return nil }
            return (ws, sessionId, sessionStartTime)
        }
        guard let (ws, sid, startTime) = snapshot else { return }
        let envelope: [String: Any] = [
            "type": type,
            "id": "cli_\(UUID().uuidString.prefix(12))",
            "session": sid,
            "ts": max(0, CFAbsoluteTimeGetCurrent() - startTime),
            "data": data,
        ]
        guard let encoded = try? JSONSerialization.data(withJSONObject: envelope),
              let text = String(data: encoded, encoding: .utf8) else {
            return
        }
        ws.send(.string(text)) { [weak self] error in
            if let error {
                self?.scheduleReconnect(for: ws, reason: error.localizedDescription)
            }
        }
    }

    public static func parseInkInstruction(from data: [String: Any]) -> InkDrawInstruction? {
        guard let shape = data["shape"] as? String else { return nil }
        let params = data["params"] as? [String: Any] ?? [:]

        func parsePoints(_ raw: Any?) -> [[Double]] {
            guard let arr = raw as? [[Any]] else { return [] }
            return arr.compactMap { pair -> [Double]? in
                guard pair.count >= 2,
                      let x = toDouble(pair[0]),
                      let y = toDouble(pair[1]) else { return nil }
                return [x, y]
            }
        }

        return InkDrawInstruction(
            shape: shape.lowercased(),
            color: data["color"] as? String,
            ttlMs: (data["ttl_ms"] as? NSNumber)?.intValue,
            text: params["text"] as? String,
            points: parsePoints(params["points"]),
            normPoints: parsePoints(params["norm_points"]),
            frameWidth: toDouble(params["frame_w"]) ?? 0,
            frameHeight: toDouble(params["frame_h"]) ?? 0,
            width: toDouble(params["width"]),
            x: toDouble(params["x"]),
            y: toDouble(params["y"]),
            nx: toDouble(params["nx"]),
            ny: toDouble(params["ny"]),
            bg: (params["bg"] as? Bool) ?? true
        )
    }

    private static func toDouble(_ value: Any?) -> Double? {
        if let d = value as? Double { return d }
        if let i = value as? Int { return Double(i) }
        if let n = value as? NSNumber { return n.doubleValue }
        return nil
    }

    private func handleIncomingJSON(_ rawText: String) {
        guard let data = rawText.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = obj["type"] as? String else {
            return
        }
        let d = obj["data"] as? [String: Any] ?? [:]

        switch type {
        case "session.created":
            selectableWakeModel = d["selectable_wake_model"] as? Bool ?? false
            editableWakeWord = d["editable_wake_word"] as? Bool ?? false
            supportsWake = d["wake_supported"] as? Bool ?? false
            let sid = (d["session"] as? String) ?? ""
            let shouldStartLive = stateLock.withLock { () -> Bool in
                sessionId = sid
                if d["mode"] as? String == "dry-run" { driveMode = false }
                return !isStopped && wantLive
            }
            notifyMain { $0.sessionDidChangeConnection(.connected, detail: d["provider"] as? String) }
            Task { await screenCapture.start(includeOwnWindows: includeOwnWindows) }
            if shouldStartLive {
                DispatchQueue.main.async { [weak self] in
                    guard let self else { return }
                    let active = self.stateLock.withLock { !self.isStopped && self.wantLive }
                    guard active else { return }
                    self.setLive(true)
                }
            }

        case "computer.label.updated":
            let label = (d["label"] as? String) ?? "Idle"
            let detail = d["detail"] as? String
            let phase: AgentPhase = {
                switch label.lowercased() {
                case "listening": return .listening
                case "working", "thinking", "acting": return .working
                case "paused": return .paused
                case "error": return .error
                default: return .idle
                }
            }()
            notifyMain { $0.sessionDidUpdatePhase(phase, label: label, detail: detail) }

        case "live.state":
            let on = (d["on"] as? Bool) ?? false
            wantLive = on
            micCapture.isMuted = !on
            if on { micCapture.start() }
            notifyMain { $0.sessionDidChangeLiveState(on, provider: d["provider"] as? String) }

        case "live.activity":
            let speaking = (d["active"] as? Bool) ?? false
            notifyMain { $0.sessionDidUpdateVoiceActivity(speaking: speaking) }

        case "live.transcript":
            let text = (d["text"] as? String) ?? ""
            let isFinal = (d["final"] as? Bool) ?? true
            if !text.isEmpty {
                notifyMain { $0.sessionDidReceiveTranscript(text, final: isFinal) }
            }

        case "wake.updated":
            let word = d["word"] as? String
            let error = d["error"] as? String
            let model = d["model"] as? String ?? "int8"
            notifyMain { $0.sessionDidUpdateWakeWord(word, model: model, error: error) }

        case "wake.prompt":
            guard wakeMode, wantLive, let token = d["token"] as? String else { return }
            notifyMain { $0.sessionDidWake("我在", token: token) }

        case "say.prefix":
            let text = d["text"] as? String ?? ""
            let source = ReplySource(rawValue: d["input_source"] as? String ?? "") ?? .other
            notifyMain { $0.sessionDidReceiveReplyPrefix(text, source: source) }

        case "say":
            let text = (d["text"] as? String) ?? ""
            if !text.isEmpty {
                let source = ReplySource(rawValue: d["input_source"] as? String ?? "") ?? .other
                notifyMain { $0.sessionDidReceiveReply(text, source: source) }
            }

        case "ink.draw":
            if let instruction = Self.parseInkInstruction(from: d) {
                notifyMain { $0.sessionDidReceiveInk(instruction) }
            }

        case "cursor.move":
            if let nx = (d["nx"] as? NSNumber)?.doubleValue,
               let ny = (d["ny"] as? NSNumber)?.doubleValue {
                let dispId = (d["display"] as? NSNumber).map { CGDirectDisplayID($0.intValue) } ?? screenCapture.activeDisplayId
                let bounds = CGDisplayBounds(dispId)
                let pt = CGPoint(
                    x: bounds.origin.x + CGFloat(min(max(0.0, nx), 1.0)) * bounds.width,
                    y: bounds.origin.y + CGFloat(min(max(0.0, ny), 1.0)) * bounds.height
                )
                let verb = (d["verb"] as? String) ?? "move"
                notifyMain { $0.sessionDidMoveVirtualCursor(atDisplayPoint: pt, verb: verb) }
            }

        case "display.follow_front":
            DispatchQueue.main.async { [weak self] in
                self?.screenCapture.tracker.didAct(now: ProcessInfo.processInfo.systemUptime)
            }

        case "task.updated":
            guard let tid = d["task_id"] as? String else { return }
            let record = TaskRecord(
                id: tid,
                title: (d["title"] as? String) ?? "Task",
                state: (d["state"] as? String) ?? "active",
                notes: (d["notes"] as? [String]) ?? []
            )
            DispatchQueue.main.async { [weak self] in
                self?.screenCapture.tracker.updateTask(tid, active: record.state == "active")
            }
            notifyMain { $0.sessionDidUpdateTask(record) }

        case "media.frame.request":
            let requestId = (d["request_id"] as? String) ?? ""
            Task { [weak self] in
                guard let self else { return }
                guard let (data, meta) = await self.screenCapture.captureFreshFrame() else {
                    self.sendJSON(type: "media.frame.result", data: ["request_id": requestId, "ok": false])
                    return
                }
                let ts = max(0, CFAbsoluteTimeGetCurrent() - self.sessionStartTime)
                let packet = MediaPacketCodec.encode(
                    channel: .jpegFrame,
                    timestamp: ts,
                    sequence: meta.sequence,
                    payload: data
                )
                self.sendBinary(packet) { [weak self] in
                    self?.sendJSON(type: "media.frame.result", data: [
                        "request_id": requestId,
                        "ok": true,
                        "seq": Int(meta.sequence),
                        "display": meta.displayId,
                    ])
                }
            }

        case "computer.commands":
            let cmdsRaw = d["cmds"] as? [[String: Any]] ?? []
            let cmds: [IncomingCommand] = cmdsRaw.compactMap { item in
                guard let cmdId = item["cmd_id"] as? String,
                      let line = item["line"] as? String else { return nil }
                let seq = UInt32((item["frame_seq"] as? NSNumber)?.intValue ?? 0)
                let mode = (item["mode"] as? String) ?? (driveMode ? "drive" : "dry-run")
                let target = item["target"] as? [String: Any]
                let disp = (target?["display"] as? NSNumber)?.intValue
                return IncomingCommand(cmdId: cmdId, line: line, frameSeq: seq, mode: mode, displayId: disp)
            }
            guard !cmds.isEmpty else { return }
            Task { [weak self] in
                guard let self else { return }
                var results: [[String: Any]] = []
                for cmd in cmds {
                    if cmd.mode == "drive" && !self.isDriveModeEnabled {
                        results.append(["cmd_id": cmd.cmdId, "ok": false, "error": "drive_disabled"])
                        continue
                    }
                    let frameSz = self.screenCapture.latestFrameSize
                    let dispId = self.screenCapture.activeDisplayId
                    if let display = cmd.displayId, display != Int(dispId) || !self.screenCapture.isCapturing {
                        results.append(["cmd_id": cmd.cmdId, "ok": false, "error": "display_changed"])
                        continue
                    }
                    if let parsed = QuartzActionExecutor.parse(line: cmd.line) {
                        let bounds = CGDisplayBounds(cmd.displayId.map { CGDirectDisplayID($0) } ?? dispId)
                        let pointerInfo: (pt: CGPoint, isClick: Bool, verb: String)? = {
                            switch parsed {
                            case .move(let x, let y):
                                return (QuartzActionExecutor.mapToDisplayPoint(x: x, y: y, frameSize: frameSz, displayBounds: bounds), false, "move")
                            case .click(let x, let y, _, _):
                                return (QuartzActionExecutor.mapToDisplayPoint(x: x, y: y, frameSize: frameSz, displayBounds: bounds), true, "click")
                            case .drag(let x1, let y1, _, _):
                                return (QuartzActionExecutor.mapToDisplayPoint(x: x1, y: y1, frameSize: frameSz, displayBounds: bounds), true, "drag")
                            case .scroll(let x, let y, _, _):
                                return (QuartzActionExecutor.mapToDisplayPoint(x: x, y: y, frameSize: frameSz, displayBounds: bounds), false, "scroll")
                            default:
                                return nil
                            }
                        }()
                        if let info = pointerInfo {
                            self.notifyMain {
                                $0.sessionDidMoveVirtualCursor(atDisplayPoint: info.pt, verb: info.verb)
                                if info.isClick {
                                    $0.sessionDidExecuteClick(atDisplayPoint: info.pt)
                                }
                            }
                        }
                    }
                    if cmd.mode == "drive", !cmd.line.hasPrefix("move "), !cmd.line.hasPrefix("scroll ") {
                        await MainActor.run { self.screenCapture.tracker.didAct(now: ProcessInfo.processInfo.systemUptime) }
                    }
                    let outcome = await self.executor.execute(
                        command: cmd,
                        frameSize: frameSz,
                        displayId: dispId
                    )
                    var entry: [String: Any] = ["cmd_id": outcome.cmdId, "ok": outcome.ok]
                    if let err = outcome.error { entry["error"] = err }
                    results.append(entry)
                }
                self.sendJSON(type: "computer.command.results", data: ["results": results])
            }

        case "error":
            let code = (d["code"] as? String) ?? "runtime"
            let message = (d["message"] as? String) ?? "Unknown error"
            notifyMain { $0.sessionDidReceiveError(code: code, message: message) }

        default:
            break
        }
    }

    private func notifyMain(_ block: @escaping (SkydiveSessionDelegate) -> Void) {
        DispatchQueue.main.async { [weak self] in
            guard let delegate = self?.delegate else { return }
            block(delegate)
        }
    }
}

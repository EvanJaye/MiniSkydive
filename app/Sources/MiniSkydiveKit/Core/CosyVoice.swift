import AVFoundation
import Foundation

@MainActor
public struct CosyVoice {
    public let model: String
    public let voice: String
    public let pitch: Double
    public let rate: Double
    nonisolated private static let sampleRate = 22050

    public init(model: String = "cosyvoice-v3-flash", voice: String = "longanyang", pitch: Double = 1, rate: Double = 1) {
        self.model = model
        self.voice = voice
        self.rate = min(2, max(0.5, rate))
        self.pitch = min(2, max(0.5, pitch))
    }

    // AVAudioPlayerNode stays "playing" even when its scheduled audio has run out.
    @MainActor
    final class PlaybackBuffer {
        private let bytesPerSecond: Int
        let isPrompt: Bool
        private let bounds: ClosedRange<Int>
        private(set) var targetMS: Int
        private var expectedNext: TimeInterval?
        private var stableBytes = 0
        private var pending = Data()
        private var scheduled = 0

        init(sampleRate: Int, isPrompt: Bool, initialMS: Int = 400, rate: Double = 1) {
            self.isPrompt = isPrompt
            bytesPerSecond = Int(Double(sampleRate * MemoryLayout<Int16>.size) * rate)
            bounds = isPrompt ? 100...200 : 200...1200
            targetMS = isPrompt ? 100 : initialMS
        }

        func push(_ packet: Data, now: TimeInterval = ProcessInfo.processInfo.systemUptime) -> Data? {
            // Measure excess delay over the previous packet's audio duration.
            if let expectedNext {
                let lateMS = Int((now - expectedNext) * 1000)
                if scheduled == 0 && pending.isEmpty {
                    // The renderer drained before this packet arrived.
                    targetMS = min(bounds.upperBound, targetMS + max(200, lateMS))
                    stableBytes = 0
                } else if lateMS > 50 {
                    targetMS = min(bounds.upperBound, max(targetMS, lateMS + 200))
                    stableBytes = 0
                } else {
                    stableBytes += packet.count
                    if stableBytes >= bytesPerSecond {
                        targetMS = max(bounds.lowerBound, targetMS - 100)
                        stableBytes = 0
                    }
                }
            }
            expectedNext = now + Double(packet.count) / Double(bytesPerSecond)
            let threshold = bytesPerSecond * targetMS / 1000
            pending.append(packet)
            guard scheduled > 0 || pending.count >= threshold else { return nil }
            return flush()
        }

        func flush() -> Data? {
            guard !pending.isEmpty else { return nil }
            scheduled += 1
            defer { pending = Data() }
            return pending
        }

        func rendered() { scheduled -= 1 }
    }

    @MainActor
    public final class Output {
        let engine = AVAudioEngine()
        let player = AVAudioPlayerNode()
        let timePitch: AVAudioUnitTimePitch?
        let format: AVAudioFormat
        private(set) var current: PlaybackBuffer?
        private var replyTargetMS = 400
        private var idlePause: Task<Void, Never>?

        public init(sampleRate: Int = 22050) {
            format = AVAudioFormat(standardFormatWithSampleRate: Double(sampleRate), channels: 1)!
            timePitch = sampleRate == 24000 ? AVAudioUnitTimePitch() : nil
            engine.attach(player)
            if let timePitch {
                replyTargetMS = 120
                timePitch.bypass = true
                engine.attach(timePitch)
                engine.connect(player, to: timePitch, format: format)
                engine.connect(timePitch, to: engine.mainMixerNode, format: format)
            } else {
                engine.connect(player, to: engine.mainMixerNode, format: format)
            }
        }

        func begin(isPrompt: Bool, pitch: Double = 1, rate: Double = 1) -> PlaybackBuffer {
            idlePause?.cancel()
            if current != nil { player.stop() }
            // Cloud speech already has pitch and speed applied by the provider.
            if let timePitch {
                timePitch.pitch = Float(1200 * log2(pitch))
                timePitch.rate = Float(rate)
                timePitch.bypass = pitch == 1 && rate == 1
            }
            let next = PlaybackBuffer(sampleRate: Int(format.sampleRate), isPrompt: isPrompt,
                                      initialMS: replyTargetMS, rate: timePitch == nil ? 1 : rate)
            current = next
            return next
        }

        public func stop() {
            if let current { finish(current) }
        }

        func finish(_ playback: PlaybackBuffer) {
            guard current === playback else { return }
            player.stop()
            timePitch?.reset()
            current = nil
            if !playback.isPrompt { replyTargetMS = playback.targetMS }
            idlePause = Task { [weak self] in
                try? await Task.sleep(for: .seconds(10))
                guard !Task.isCancelled, let self, self.current == nil else { return }
                self.engine.pause()
            }
        }
    }

    nonisolated static func decode(_ data: Data, sampleRate: Int = 22050) async throws -> sending AVAudioPCMBuffer {
        try Task.checkCancellation()
        let count = data.count / 2
        let format = AVAudioFormat(standardFormatWithSampleRate: Double(sampleRate), channels: 1)!
        guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(count)),
              let samples = buffer.floatChannelData?[0] else { throw URLError(.cannotDecodeContentData) }
        buffer.frameLength = buffer.frameCapacity
        data.withUnsafeBytes { bytes in
            for i in 0..<count {
                samples[i] = Float(bytes.loadUnaligned(fromByteOffset: i * 2, as: Int16.self)) / 32768
            }
        }
        return buffer
    }

    public func play(_ text: String, key: String, workspace: String, isPrompt: Bool,
                     output: Output? = nil, onPlayback: @escaping () -> Void = {}) async throws {
        try Task.checkCancellation()
        var request = URLRequest(url: URL(string: "wss://dashscope.aliyuncs.com/api-ws/v1/inference")!)
        request.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
        if !workspace.isEmpty {
            request.setValue(workspace, forHTTPHeaderField: "X-DashScope-WorkSpace")
        }
        try await stream(URLSession.shared.webSocketTask(with: request), output: output ?? Output(),
                         isPrompt: isPrompt, timeoutSeconds: 60, onPlayback: onPlayback) { socket, audio in
            try await exchange(text, send: { try await socket.send(.string($0)) },
                               receive: { try await socket.receive() }, audio: audio)
        }
    }

    public func playLocal(_ input: AsyncStream<String>, base: URL, model: String, isPrompt: Bool,
                          output: Output, onPlayback: @escaping () -> Void) async throws {
        guard var url = URLComponents(url: base, resolvingAgainstBaseURL: false),
              ["127.0.0.1", "localhost", "[::1]"].contains(url.host) else {
            throw URLError(.cannotConnectToHost)
        }
        url.scheme = base.scheme == "https" ? "wss" : "ws"
        url.path = "/v1/local-speech"
        url.queryItems = [URLQueryItem(name: "model", value: model), URLQueryItem(name: "voice", value: voice)]
        guard let endpoint = url.url else { throw URLError(.badURL) }
        let socket = URLSession.shared.webSocketTask(with: endpoint)
        try await stream(socket, output: output, isPrompt: isPrompt, timeoutSeconds: 900,
                         onPlayback: onPlayback) { socket, audio in
            let sender = Task {
                do {
                    for await text in input {
                        try Task.checkCancellation()
                        let data = try JSONEncoder().encode(["type": "append", "text": text])
                        try await socket.send(.string(String(decoding: data, as: UTF8.self)))
                    }
                    try Task.checkCancellation()
                    try await socket.send(.string(#"{"type":"finish"}"#))
                } catch { socket.cancel() }
            }
            defer { sender.cancel() }
            while true {
                switch try await socket.receive() {
                case .data(let pcm):
                    guard !pcm.isEmpty, pcm.count.isMultiple(of: 2) else { throw URLError(.cannotDecodeContentData) }
                    try await audio(pcm)
                case .string(let message):
                    let event = try JSONDecoder().decode([String: String].self, from: Data(message.utf8))
                    guard event["type"] == "done" else { throw URLError(.badServerResponse) }
                    return
                @unknown default: throw URLError(.badServerResponse)
                }
            }
        }
    }

    private func stream(_ socket: URLSessionWebSocketTask, output: Output, isPrompt: Bool,
                        timeoutSeconds: Int, onPlayback: @escaping () -> Void,
                        exchange: (URLSessionWebSocketTask, (Data) async throws -> Void) async throws -> Void) async throws {
        try Task.checkCancellation()
        socket.resume()
        // Leave time for system fallback before the wake prompt expires.
        let timeout = Task {
            try await Task.sleep(for: .seconds(isPrompt ? 5 : timeoutSeconds))
            socket.cancel()
        }
        let playback = output.begin(isPrompt: isPrompt, pitch: pitch, rate: rate)
        let engine = output.engine
        let player = output.player
        var completedCleanly = false
        defer {
            timeout.cancel()
            if completedCleanly {
                // Server closes `/v1/local-speech` right after sending `done`; avoid racing a hard
                // cancel against the peer's close frame, which logs `Socket is not connected` writes.
                if socket.state == .running {
                    Task {
                        try? await Task.sleep(for: .seconds(1))
                        if socket.state == .running {
                            socket.cancel(with: .normalClosure, reason: nil)
                        }
                    }
                }
            } else {
                socket.cancel(with: .goingAway, reason: nil)
            }
            output.finish(playback)
        }
        func schedule(_ data: Data) async throws {
            let buffer = try await Self.decode(data, sampleRate: Int(output.format.sampleRate))
            try Task.checkCancellation()
            guard output.current === playback else { throw CancellationError() }
            if !engine.isRunning { try engine.start() }
            player.scheduleBuffer(buffer, completionCallbackType: .dataRendered) { _ in
                Task { @MainActor in playback.rendered() }
            }
            if !player.isPlaying {
                onPlayback()
                player.play()
            }
        }

        try await withTaskCancellationHandler {
            try await exchange(socket) { data in
                if let ready = playback.push(data) { try await schedule(ready) }
            }
            completedCleanly = true
        } onCancel: {
            socket.cancel(with: .goingAway, reason: nil)
        }
        timeout.cancel()
        try Task.checkCancellation()
        if let tail = playback.flush() { try await schedule(tail) }
        guard output.current === playback else { throw CancellationError() }
        // A silent final frame fences all queued samples before wake.ready.
        let end = AVAudioPCMBuffer(pcmFormat: output.format, frameCapacity: 1)!
        end.frameLength = 1
        end.floatChannelData![0][0] = 0
        let (finished, signal) = AsyncStream<Void>.makeStream()
        player.scheduleBuffer(end, completionCallbackType: .dataPlayedBack) { _ in signal.finish() }
        for await _ in finished {}
    }

    func exchange(_ text: String, send: (String) async throws -> Void,
                  receive: () async throws -> URLSessionWebSocketTask.Message,
                  audio: (Data) async throws -> Void) async throws {
        let id = UUID().uuidString.replacingOccurrences(of: "-", with: "")
        func submit(_ action: String, _ payload: [String: Any]) async throws {
            let header = ["action": action, "task_id": id, "streaming": "duplex"]
            let data = try JSONSerialization.data(withJSONObject: ["header": header, "payload": payload])
            try await send(String(decoding: data, as: UTF8.self))
        }
        let parameters: [String: Any] = [
            "text_type": "PlainText", "voice": voice, "format": "pcm",
            "sample_rate": Self.sampleRate, "volume": 50, "rate": rate, "pitch": pitch
        ]
        try await submit("run-task", [
            "task_group": "audio", "task": "tts", "function": "SpeechSynthesizer",
            "model": model, "parameters": parameters, "input": [:]
        ])
        var started = false
        var received = false
        while true {
            try Task.checkCancellation()
            switch try await receive() {
            case .data(let data):
                guard started, data.count.isMultiple(of: 2) else { throw URLError(.cannotDecodeContentData) }
                if !data.isEmpty {
                    try await audio(data)
                    received = true
                }
            case .string(let json):
                let root = try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any]
                guard let header = root?["header"] as? [String: Any] else { throw URLError(.badServerResponse) }
                switch header["event"] as? String {
                case "task-started" where !started:
                    started = true
                    try await submit("continue-task", ["input": ["text": text]])
                    try await submit("finish-task", ["input": [:]])
                case "task-finished" where received: return
                case "result-generated": continue
                case "task-failed":
                    let code = header["error_code"] as? String ?? "task-failed"
                    throw NSError(domain: "CosyVoice", code: 1, userInfo: [NSLocalizedDescriptionKey: code])
                default: throw URLError(.badServerResponse)
                }
            @unknown default: throw URLError(.badServerResponse)
            }
        }
    }
}

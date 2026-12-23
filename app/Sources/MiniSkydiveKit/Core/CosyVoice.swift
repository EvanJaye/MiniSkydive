import AVFoundation
import Foundation

@MainActor
public struct CosyVoice {
    public let model: String
    public let voice: String
    private let sampleRate = 22050

    public init(model: String = "cosyvoice-v3-flash", voice: String = "longanyang") {
        self.model = model
        self.voice = voice
    }

    // AVAudioPlayerNode stays "playing" even when its scheduled audio has run out.
    @MainActor
    final class PlaybackBuffer {
        private let threshold: Int
        private var pending = Data()
        private var scheduled = 0

        init(sampleRate: Int, isPrompt: Bool) {
            // Mono PCM16. Keep the wake acknowledgement responsive.
            threshold = sampleRate * MemoryLayout<Int16>.size * (isPrompt ? 100 : 400) / 1000
        }

        func push(_ packet: Data) -> Data? {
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

    public func play(_ text: String, key: String, workspace: String, isPrompt: Bool, onPlayback: () -> Void = {}) async throws {
        var request = URLRequest(url: URL(string: "wss://dashscope.aliyuncs.com/api-ws/v1/inference")!)
        request.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
        if !workspace.isEmpty {
            request.setValue(workspace, forHTTPHeaderField: "X-DashScope-WorkSpace")
        }
        let socket = URLSession.shared.webSocketTask(with: request)
        socket.resume()
        // The wake server expires the prompt after 8 seconds. Leave time for local fallback.
        let timeout = Task {
            try await Task.sleep(for: .seconds(isPrompt ? 5 : 60))
            socket.cancel()
        }
        let engine = AVAudioEngine()
        let player = AVAudioPlayerNode()
        let format = AVAudioFormat(standardFormatWithSampleRate: Double(sampleRate), channels: 1)!
        engine.attach(player)
        engine.connect(player, to: engine.mainMixerNode, format: format)
        defer {
            timeout.cancel()
            socket.cancel()
            player.stop()
            engine.stop()
        }
        let playback = PlaybackBuffer(sampleRate: sampleRate, isPrompt: isPrompt)
        func schedule(_ data: Data) throws {
            try Task.checkCancellation()
            let count = data.count / 2
            guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(count)),
                  let samples = buffer.floatChannelData?[0] else { throw URLError(.cannotDecodeContentData) }
            buffer.frameLength = buffer.frameCapacity
            data.withUnsafeBytes { bytes in
                for i in 0..<count {
                    samples[i] = Float(bytes.loadUnaligned(fromByteOffset: i * 2, as: Int16.self)) / 32768
                }
            }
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
            try await exchange(text, send: { try await socket.send(.string($0)) },
                               receive: { try await socket.receive() }) { data in
                if let ready = playback.push(data) { try schedule(ready) }
            }
        } onCancel: {
            socket.cancel()
        }
        timeout.cancel()
        try Task.checkCancellation()
        if let tail = playback.flush() { try schedule(tail) }
        // A silent final frame fences all queued samples before wake.ready.
        let end = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 1)!
        end.frameLength = 1
        end.floatChannelData![0][0] = 0
        let (finished, signal) = AsyncStream<Void>.makeStream()
        player.scheduleBuffer(end, completionCallbackType: .dataPlayedBack) { _ in signal.finish() }
        for await _ in finished {}
    }

    func exchange(_ text: String, send: (String) async throws -> Void,
                  receive: () async throws -> URLSessionWebSocketTask.Message,
                  audio: (Data) throws -> Void) async throws {
        let id = UUID().uuidString.replacingOccurrences(of: "-", with: "")
        func submit(_ action: String, _ payload: [String: Any]) async throws {
            let header = ["action": action, "task_id": id, "streaming": "duplex"]
            let data = try JSONSerialization.data(withJSONObject: ["header": header, "payload": payload])
            try await send(String(decoding: data, as: UTF8.self))
        }
        let parameters: [String: Any] = [
            "text_type": "PlainText", "voice": voice, "format": "pcm",
            "sample_rate": sampleRate, "volume": 50, "rate": 1, "pitch": 1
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
                    try audio(data)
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

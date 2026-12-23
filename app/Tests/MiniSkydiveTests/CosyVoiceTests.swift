import Foundation
import Testing
@testable import MiniSkydiveKit

@MainActor
struct CosyVoiceTests {
    @Test func buffersByAudioDurationAndRecoversAfterStarvation() {
        let buffer = CosyVoice.PlaybackBuffer(sampleRate: 22050, isPrompt: false)
        let packet = Data(repeating: 1, count: 4410) // 100 ms of mono PCM16
        for _ in 0..<3 { #expect(buffer.push(packet) == nil) }
        #expect(buffer.push(packet)?.count == 4 * packet.count)
        #expect(buffer.push(packet) == packet)
        buffer.rendered()
        buffer.rendered()
        #expect(buffer.push(packet) == nil)
        #expect(buffer.flush() == packet)
        #expect(buffer.flush() == nil)
    }

    @Test func shortPromptAndShortReplyDoNotWaitForMorePackets() {
        let packet = Data(repeating: 2, count: 4410)
        let prompt = CosyVoice.PlaybackBuffer(sampleRate: 22050, isPrompt: true)
        #expect(prompt.push(packet) == packet)
        let reply = CosyVoice.PlaybackBuffer(sampleRate: 22050, isPrompt: false)
        #expect(reply.push(packet) == nil)
        #expect(reply.flush() == packet)
    }

    @Test func duplexHandshakeAndAudio() async throws {
        let voice = CosyVoice()
        var actions = [String]()
        var ids = Set<String>()
        var audio = Data()
        var messages: [URLSessionWebSocketTask.Message] = [
            .string(#"{"header":{"event":"task-started"}}"#),
            .data(Data([1, 2])), .data(Data([3, 4])),
            .string(#"{"header":{"event":"task-finished"}}"#)
        ]
        try await voice.exchange("我在", send: { json in
            let root = try #require(JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
            let header = try #require(root["header"] as? [String: String])
            ids.insert(try #require(header["task_id"]))
            #expect(header["streaming"] == "duplex")
            actions.append(header["action"] ?? "")
            let payload = try #require(root["payload"] as? [String: Any])
            if actions.count == 1 {
                #expect(payload["model"] as? String == "cosyvoice-v3-flash")
                let params = try #require(payload["parameters"] as? [String: Any])
                #expect(params["voice"] as? String == "longanyang")
                #expect(params["format"] as? String == "pcm")
            } else if actions.count == 2 {
                #expect((payload["input"] as? [String: String])?["text"] == "我在")
            }
        }, receive: {
            if messages.count == 4 { #expect(actions == ["run-task"]) }
            if messages.count == 1 { #expect(audio.count == 4) }
            return messages.removeFirst()
        }, audio: { audio.append($0) })
        #expect(actions == ["run-task", "continue-task", "finish-task"])
        #expect(ids.count == 1)
        #expect(audio == Data([1, 2, 3, 4]))
    }

    @Test func rejectsFailureAndEmptyAudio() async {
        for event in ["task-failed", "task-finished"] {
            do {
                try await CosyVoice().exchange("测试", send: { _ in }, receive: {
                    .string("{\"header\":{\"event\":\"\(event)\"}}")
                }, audio: { _ in })
                Issue.record("Expected failure")
            } catch {}
        }
    }
}

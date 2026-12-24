import Foundation
import Testing
@testable import MiniSkydiveKit

@MainActor
struct CosyVoiceTests {
    @Test func localPitchAndRateAreIndependentAndResetBetweenReplies() throws {
        let output = CosyVoice.Output(sampleRate: 24000)
        let effect = try #require(output.timePitch)
        let first = output.begin(isPrompt: false, pitch: 0.5, rate: 1.5)
        #expect(effect.pitch == -1200 && effect.rate == 1.5 && !effect.bypass)
        let packet = Data(repeating: 0, count: 7680)
        #expect(first.push(packet) == nil) // 160 ms at 1.5× is below the 120 ms target.
        #expect(first.push(packet)?.count == 15360)
        output.stop()
        _ = output.begin(isPrompt: false)
        #expect(effect.bypass && effect.pitch == 0 && effect.rate == 1)
        output.stop()
        #expect(CosyVoice.Output().timePitch == nil)
    }

    @Test func localAudioUsesNativeRateAndStopsWithoutDraining() async throws {
        let output = CosyVoice.Output(sampleRate: 24000)
        let first = output.begin(isPrompt: false)
        let packet = Data(repeating: 0, count: 7680) // 160 ms of mono PCM16
        #expect(first.push(packet) == packet)
        let buffer = try await CosyVoice.decode(packet, sampleRate: Int(output.format.sampleRate))
        #expect(buffer.format.sampleRate == 24000 && buffer.frameLength == 3840)
        output.stop()
        #expect(output.current == nil)
        let next = output.begin(isPrompt: true)
        output.finish(first)
        #expect(output.current === next)
        output.stop()
    }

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

    @Test func jitterRaisesTargetAndStableDeliveryLowersIt() {
        let buffer = CosyVoice.PlaybackBuffer(sampleRate: 22050, isPrompt: false)
        let packet = Data(repeating: 1, count: 4410)
        _ = buffer.push(packet, now: 0)
        _ = buffer.push(packet, now: 0.7)
        #expect(buffer.targetMS > 400)
        _ = buffer.push(packet, now: 4)
        #expect(buffer.targetMS == 1200)
        for i in 1...100 { _ = buffer.push(packet, now: 4 + Double(i) * 0.09) }
        #expect(buffer.targetMS == 200)
    }

    @Test func repliesRememberJitterButPromptsHaveIndependentLimits() {
        let output = CosyVoice.Output()
        let reply = output.begin(isPrompt: false)
        let packet = Data(repeating: 1, count: 4410)
        _ = reply.push(packet, now: 0)
        _ = reply.push(packet, now: 0.8)
        output.finish(reply)
        let prompt = output.begin(isPrompt: true)
        #expect(prompt.targetMS == 100)
        _ = prompt.push(packet, now: 0)
        _ = prompt.push(packet, now: 1)
        #expect(prompt.targetMS == 200)
        output.finish(prompt)
        let next = output.begin(isPrompt: false)
        #expect(next.targetMS == reply.targetMS && next.targetMS > 400)
        output.finish(next)
    }

    @Test func outputReusedAndStaleStopCannotCancelNextReply() {
        let output = CosyVoice.Output()
        let first = output.begin(isPrompt: false)
        let engine = output.engine
        let second = output.begin(isPrompt: true)
        output.finish(first)
        #expect(output.current === second)
        #expect(output.engine === engine)
        output.finish(second)
        #expect(output.current == nil)
    }

    @Test func pcmConversionPreservesSignedSamples() async throws {
        let pcm = try await CosyVoice.decode(Data([0, 128, 0, 0, 0, 64, 255, 127]))
        let samples = try #require(pcm.floatChannelData?[0])
        #expect(pcm.frameLength == 4)
        #expect(samples[0] == -1 && samples[1] == 0 && samples[2] == 0.5)
        #expect(samples[3] == Float(32767) / 32768)
    }

    @Test(arguments: [1.0, 0.85, 1.25])
    func duplexHandshakeAndAudio(pitch: Double) async throws {
        let rate = pitch == 1 ? 1.0 : (pitch < 1 ? 2.0 : 0.5)
        let voice = pitch == 1 ? CosyVoice() : CosyVoice(voice: "longshu_v3", pitch: pitch, rate: rate)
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
                #expect(params["voice"] as? String == (pitch == 1 ? "longanyang" : "longshu_v3"))
                #expect(params["rate"] as? Double == rate)
                #expect(params["pitch"] as? Double == pitch)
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

    @Test func consecutiveRepliesKeepOutputAndAdaptiveTarget() {
        let output = CosyVoice.Output()
        let packet = Data(repeating: 1, count: 4410)
        var lastReplyTarget = 400
        for _ in 0..<3 {
            let reply = output.begin(isPrompt: false)
            #expect(reply.targetMS == lastReplyTarget)
            _ = reply.push(packet, now: 0)
            _ = reply.push(packet, now: 0.8)
            #expect(reply.targetMS >= lastReplyTarget)
            lastReplyTarget = reply.targetMS
            output.finish(reply)
            #expect(output.current == nil)

            let prompt = output.begin(isPrompt: true)
            #expect(prompt.targetMS == 100)
            _ = prompt.push(packet, now: 0)
            output.finish(prompt)
            #expect(output.current == nil)
        }
        let final = output.begin(isPrompt: false)
        #expect(final.targetMS == lastReplyTarget)
        output.finish(final)
    }

    @Test func rapidStopAndRestartIgnoresStaleCompletions() {
        let output = CosyVoice.Output()
        for _ in 0..<10 {
            let first = output.begin(isPrompt: false)
            output.stop()
            #expect(output.current == nil)

            let second = output.begin(isPrompt: false)
            // A late completion for the stopped playback must not clear the new one.
            output.finish(first)
            #expect(output.current === second)

            output.stop()
            #expect(output.current == nil)
            // Stopping an already stopped playback is idempotent.
            output.finish(second)
            #expect(output.current == nil)
        }
    }

    @Test func simulatedBackendDisconnectAbortsExchangeAndNextAttemptSucceeds() async throws {
        let voice = CosyVoice()
        var sendCount = 0
        do {
            try await voice.exchange("测试", send: { _ in sendCount += 1 }, receive: {
                if sendCount == 1 {
                    return .string(#"{"header":{"event":"task-started"}}"#)
                }
                throw URLError(.networkConnectionLost)
            }, audio: { _ in })
            Issue.record("Expected the simulated disconnect to throw")
        } catch is URLError {
            // Expected: the backend disconnected after task-started.
        }
        #expect(sendCount == 3)

        var messages: [URLSessionWebSocketTask.Message] = [
            .string(#"{"header":{"event":"task-started"}}"#),
            .data(Data([1, 2])),
            .string(#"{"header":{"event":"task-finished"}}"#),
        ]
        var actions: [String] = []
        var audio = Data()
        try await voice.exchange("测试", send: { json in
            let root = try #require(JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
            let header = try #require(root["header"] as? [String: String])
            actions.append(header["action"] ?? "")
        }, receive: {
            messages.removeFirst()
        }, audio: { audio.append($0) })
        #expect(actions == ["run-task", "continue-task", "finish-task"])
        #expect(audio == Data([1, 2]))
    }
}

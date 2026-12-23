import Testing
@testable import MiniSkydiveKit

struct VoiceOutputTests {
    @Test func independentReplyPreferences() {
        for voice in [true, false] {
            for text in [true, false] {
                for live in [true, false] {
                    #expect(ReplySource.voice.shouldRead(voice: voice, text: text, live: live) == (voice && live))
                    #expect(ReplySource.text.shouldRead(voice: voice, text: text, live: live) == text)
                    #expect(!ReplySource.other.shouldRead(voice: voice, text: text, live: live))
                }
            }
        }
    }

    @Test func rawMicrophoneBlocksPlaybackAndTail() async throws {
        let mic = MicCaptureEngine()
        #expect(!mic.suppressPlaybackEcho)
        mic.setSpeechPlaying(true)
        #expect(mic.suppressPlaybackEcho)
        mic.setSpeechPlaying(false)
        #expect(mic.suppressPlaybackEcho)
        try await Task.sleep(for: .milliseconds(300))
        #expect(!mic.suppressPlaybackEcho)
    }
}

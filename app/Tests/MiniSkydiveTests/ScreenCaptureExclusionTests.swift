import Foundation
import Testing
@testable import MiniSkydiveKit

@MainActor
struct ScreenCaptureExclusionTests {
    @Test func excludedProcessIDsDefaultToSelf() {
        let engine = ScreenCaptureEngine()
        #expect(engine.excludedProcessIDs.contains(ProcessInfo.processInfo.processIdentifier))
    }

    @Test func captureExclusionHonorsIncludeOwnWindows() {
        let own: pid_t = 4242
        #expect(
            ScreenCaptureEngine.effectiveExcludedProcessIDs(
                configured: [own, 99], includeOwnWindows: false, ownPID: own
            ) == [own, 99]
        )
        #expect(
            ScreenCaptureEngine.effectiveExcludedProcessIDs(
                configured: [own, 99], includeOwnWindows: true, ownPID: own
            ) == []
        )
        #expect(
            ScreenCaptureEngine.effectiveExcludedProcessIDs(
                configured: [], includeOwnWindows: false, ownPID: own
            ) == [own]
        )
        #expect(
            ScreenCaptureEngine.effectiveExcludedProcessIDs(
                configured: [], includeOwnWindows: true, ownPID: own
            ) == []
        )
    }

    @Test func settingExcludedProcessIDsAlsoUpdatesDisplayTracker() {
        let engine = ScreenCaptureEngine()
        engine.setExcludedProcessIDs([99, 100])
        #expect(engine.excludedProcessIDs == [99, 100])
        #expect(
            engine.tracker.excludedProcessIDs
                == [99, 100, ProcessInfo.processInfo.processIdentifier]
        )
    }

    @Test func stopPreservesExcludedProcessIDs() async {
        let engine = ScreenCaptureEngine()
        engine.setExcludedProcessIDs([99])
        await engine.stop()
        #expect(engine.tracker.excludedProcessIDs.contains(99))
        #expect(engine.tracker.excludedProcessIDs.contains(ProcessInfo.processInfo.processIdentifier))
    }
}

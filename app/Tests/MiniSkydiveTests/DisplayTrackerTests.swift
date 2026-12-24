import CoreGraphics
import Foundation
import Testing
@testable import MiniSkydiveKit

struct DisplayTrackerTests {
    let main = CGRect(x: 0, y: 0, width: 1440, height: 900)
    let above = CGRect(x: -300, y: -1080, width: 1920, height: 1080)

    @Test func followsLaunchAndReleasesTarget() {
        var tracker = DisplayTracker()
        let windows = [DisplayTracker.Window(id: 10, pid: 30, bounds: main),
                       DisplayTracker.Window(id: 11, pid: 40, bounds: above)]
        func select(_ pid: Int32, _ time: Double) -> CGDirectDisplayID {
            tracker.select(windows: windows, frontPID: pid, displays: [1: main, 2: above], fallback: 1, now: time)
        }
        tracker.updateTask("a", active: true)
        #expect(select(30, 1) == 1)
        tracker.didAct(now: 2)
        #expect(select(40, 3) == 2)
        tracker.updateTask("a", active: true)
        tracker.updateTask("old", active: false)
        #expect(select(30, 10) == 2)
        tracker.updateTask("a", active: false)
        #expect(select(30, 11) == 1)
        #expect(select(40, 12) == 2)
    }

    @Test func tracksMovementAndHandlesDisconnect() {
        var tracker = DisplayTracker()
        tracker.updateTask("a", active: true)
        var displays: [CGDirectDisplayID: CGRect] = [1: main, 2: above]
        func select(_ bounds: CGRect?) -> CGDirectDisplayID {
            let windows = bounds.map { [DisplayTracker.Window(id: 1, pid: 2, bounds: $0)] } ?? []
            return tracker.select(windows: windows, frontPID: 2, displays: displays, fallback: 1, now: 1)
        }
        #expect(select(main) == 1)
        #expect(select(CGRect(x: 50, y: -500, width: 800, height: 600)) == 2)
        #expect(select(nil) == 2)
        displays[2] = nil
        #expect(select(nil) == 1)
    }

    @Test func excludedExternalFrontWindowDoesNotStealDisplay() {
        var tracker = DisplayTracker()
        let externalPID: pid_t = 99
        tracker.excludedProcessIDs.insert(externalPID)
        tracker.updateTask("a", active: true)
        let windows = [
            DisplayTracker.Window(id: 10, pid: 30, bounds: main),
            DisplayTracker.Window(id: 20, pid: externalPID, bounds: above),
        ]
        let displays: [CGDirectDisplayID: CGRect] = [1: main, 2: above]

        #expect(tracker.select(windows: windows, frontPID: 30, displays: displays, fallback: 1, now: 1) == 1)
        tracker.didAct(now: 2)
        // The excluded external window becomes frontmost on display B: do not switch displays.
        #expect(tracker.select(windows: windows, frontPID: externalPID, displays: displays, fallback: 1, now: 3) == 1)
        // With the target window gone, the only remaining window is excluded: stay on the last display.
        #expect(tracker.select(windows: [windows[1]], frontPID: externalPID, displays: displays, fallback: 1, now: 4) == 1)
        // If the last display disappears, fall back to the supplied fallback, never to the excluded window.
        #expect(tracker.select(windows: [windows[1]], frontPID: externalPID, displays: [2: above], fallback: 1, now: 5) == 1)
    }

    @Test func excludedProcessIDsDefaultToSelfAndSurviveTaskReset() {
        var tracker = DisplayTracker()
        #expect(tracker.excludedProcessIDs.contains(ProcessInfo.processInfo.processIdentifier))
        tracker.excludedProcessIDs.insert(99)
        tracker.updateTask("a", active: true)
        #expect(tracker.excludedProcessIDs.contains(99))
        #expect(tracker.excludedProcessIDs.contains(ProcessInfo.processInfo.processIdentifier))
    }
}

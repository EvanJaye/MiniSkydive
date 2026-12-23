import CoreGraphics
import Foundation
import Testing
@testable import MiniSkydiveKit

struct FloatingBarPlacementTests {
    let size = CGSize(width: 596, height: 86)
    let visible = CGRect(x: 0, y: 0, width: 1440, height: 880)

    @Test func defaultOriginIsBottomCentered() {
        let origin = FloatingBarPlacement.defaultOrigin(size: size, visible: visible)
        #expect(origin.x == visible.midX - size.width / 2)
        #expect(origin.y == visible.minY + 18)
    }

    @Test func clampedKeepsWindowInsideVisibleFrame() {
        let below = FloatingBarPlacement.clamped(origin: CGPoint(x: -300, y: -50), size: size, visible: visible)
        #expect(below == CGPoint(x: 0, y: 0))
        let above = FloatingBarPlacement.clamped(origin: CGPoint(x: 5000, y: 5000), size: size, visible: visible)
        #expect(above == CGPoint(x: visible.maxX - size.width, y: visible.maxY - size.height))
    }

    @Test func clampedHandlesWindowLargerThanScreen() {
        let tiny = CGRect(x: 100, y: 100, width: 320, height: 200)
        let origin = FloatingBarPlacement.clamped(origin: CGPoint(x: 400, y: 400), size: size, visible: tiny)
        #expect(origin == CGPoint(x: tiny.minX, y: tiny.maxY - size.height))
    }

    @Test func hostingFramePicksLargestOverlapOrNearestScreen() {
        let left = CGRect(x: 0, y: 0, width: 1440, height: 880)
        let right = CGRect(x: 1440, y: 0, width: 1920, height: 1040)
        let mostlyRight = CGRect(x: 1300, y: 100, width: 596, height: 86)
        #expect(FloatingBarPlacement.hostingVisibleFrame(for: mostlyRight, among: [left, right]) == right)
        let offscreen = CGRect(x: 5000, y: 5000, width: 596, height: 86)
        #expect(FloatingBarPlacement.hostingVisibleFrame(for: offscreen, among: [left, right]) == right)
        #expect(FloatingBarPlacement.hostingVisibleFrame(for: mostlyRight, among: []) == nil)
    }

    @Test func originRoundTripsThroughDefaults() {
        let suite = "FloatingBarPlacementTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        #expect(FloatingBarPlacement.loadOrigin(from: defaults) == nil)
        FloatingBarPlacement.saveOrigin(CGPoint(x: 12.5, y: 34.25), to: defaults)
        #expect(FloatingBarPlacement.loadOrigin(from: defaults) == CGPoint(x: 12.5, y: 34.25))
    }
}

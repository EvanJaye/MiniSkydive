import CoreGraphics
import Foundation

/// Geometry and persistence helpers for the macOS floating companion bar.
/// Pure functions so the placement rules can be unit-tested without a window.
public enum FloatingBarPlacement {
    public static let originXKey = "ms.floatingBar.origin.x"
    public static let originYKey = "ms.floatingBar.origin.y"

    /// Default launch position: horizontally centred, just above the bottom of `visible`.
    public static func defaultOrigin(size: CGSize, visible: CGRect) -> CGPoint {
        CGPoint(x: visible.midX - size.width / 2, y: visible.minY + 18)
    }

    /// Clamp `origin` so a window of `size` stays completely inside `visible`.
    public static func clamped(origin: CGPoint, size: CGSize, visible: CGRect) -> CGPoint {
        let maxX = max(visible.minX, visible.maxX - size.width)
        let maxY = max(visible.minY, visible.maxY - size.height)
        return CGPoint(x: min(max(origin.x, visible.minX), maxX),
                       y: min(max(origin.y, visible.minY), maxY))
    }

    /// The visible frame that should host a window with `frame`: the screen it
    /// overlaps most, or the nearest screen when it is completely off-screen.
    public static func hostingVisibleFrame(for frame: CGRect, among visibleFrames: [CGRect]) -> CGRect? {
        guard let first = visibleFrames.first else { return nil }
        var best = first
        var bestOverlap: CGFloat = 0
        for visible in visibleFrames {
            let overlap = intersectionArea(frame, visible)
            if overlap > bestOverlap {
                best = visible
                bestOverlap = overlap
            }
        }
        if bestOverlap > 0 { return best }
        return visibleFrames.min { gapSquared(frame, $0) < gapSquared(frame, $1) }
    }

    public static func loadOrigin(from defaults: UserDefaults) -> CGPoint? {
        guard defaults.object(forKey: originXKey) != nil,
              defaults.object(forKey: originYKey) != nil else { return nil }
        return CGPoint(x: defaults.double(forKey: originXKey), y: defaults.double(forKey: originYKey))
    }

    public static func saveOrigin(_ origin: CGPoint, to defaults: UserDefaults) {
        defaults.set(Double(origin.x), forKey: originXKey)
        defaults.set(Double(origin.y), forKey: originYKey)
    }

    private static func intersectionArea(_ a: CGRect, _ b: CGRect) -> CGFloat {
        let overlap = a.intersection(b)
        guard !overlap.isNull, !overlap.isEmpty else { return 0 }
        return overlap.width * overlap.height
    }

    private static func gapSquared(_ a: CGRect, _ b: CGRect) -> CGFloat {
        let dx = max(0, max(a.minX - b.maxX, b.minX - a.maxX))
        let dy = max(0, max(a.minY - b.maxY, b.minY - a.maxY))
        return dx * dx + dy * dy
    }
}

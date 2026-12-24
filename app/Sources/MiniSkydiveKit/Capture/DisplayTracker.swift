import AppKit

struct DisplayTracker {
    struct Window {
        let id: CGWindowID
        let pid: pid_t
        let bounds: CGRect
    }

    /// PIDs whose windows are ignored when following the frontmost window.
    /// Defaults to this process so existing call sites keep the old behavior.
    var excludedProcessIDs: Set<pid_t> = [ProcessInfo.processInfo.processIdentifier]

    private var task: String?
    private var target: CGWindowID?
    private var lastDisplay: CGDirectDisplayID?
    private var followUntil: TimeInterval = 0

    mutating func updateTask(_ id: String, active: Bool) {
        guard active ? task != id : task == id else { return }
        reset()
        if active { task = id }
    }

    /// Clears task/target/follow state while keeping the configured PID exclusions.
    mutating func reset() {
        let excluded = excludedProcessIDs
        self = DisplayTracker()
        excludedProcessIDs = excluded
    }

    mutating func didAct(now: TimeInterval) {
        // Allow for applications that appear asynchronously after launch.
        if task != nil { followUntil = now + 4 }
    }

    mutating func select(windows: [Window], frontPID: pid_t?, displays: [CGDirectDisplayID: CGRect],
                         fallback: CGDirectDisplayID, now: TimeInterval) -> CGDirectDisplayID {
        let candidates = windows.filter { !excludedProcessIDs.contains($0.pid) }
        let front = candidates.first { $0.pid == frontPID }
        let tracked = candidates.first { $0.id == target }
        let window = now < followUntil ? front ?? tracked : tracked ?? front
        if let window {
            let areas = displays.mapValues { rect in
                let overlap = rect.intersection(window.bounds)
                return overlap.isNull ? 0 : overlap.width * overlap.height
            }
            if let largest = areas.values.max(), largest > 0 {
                let best = areas.filter { $0.value == largest }.keys
                let id = lastDisplay.flatMap { best.contains($0) ? $0 : nil } ?? best.min()!
                if task != nil {
                    if target != nil, target != window.id { followUntil = 0 }
                    target = window.id
                    lastDisplay = id
                }
                return id
            }
        }
        if let lastDisplay, displays[lastDisplay] != nil { return lastDisplay }
        return fallback
    }

    @MainActor
    mutating func currentDisplay() -> CGDirectDisplayID {
        let fallback = ScreenCaptureEngine.preferredActiveDisplayID()
        guard NSScreen.screens.count > 1 else { return fallback }
        var displays: [CGDirectDisplayID: CGRect] = [:]
        for screen in NSScreen.screens {
            if let id = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber {
                displays[id.uint32Value] = CGDisplayBounds(id.uint32Value)
            }
        }
        // WindowServer returns visible windows front to back in Quartz coordinates.
        let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
            as? [[String: Any]] ?? []
        let windows = rows.compactMap { row -> Window? in
            guard row[kCGWindowLayer as String] as? Int == 0,
                  let pid = row[kCGWindowOwnerPID as String] as? pid_t,
                  !excludedProcessIDs.contains(pid),
                  let id = row[kCGWindowNumber as String] as? CGWindowID,
                  let raw = row[kCGWindowBounds as String] as? NSDictionary,
                  let bounds = CGRect(dictionaryRepresentation: raw),
                  !bounds.isEmpty else { return nil }
            return Window(id: id, pid: pid, bounds: bounds)
        }
        return select(windows: windows, frontPID: NSWorkspace.shared.frontmostApplication?.processIdentifier,
                      displays: displays, fallback: fallback, now: ProcessInfo.processInfo.systemUptime)
    }
}

import AppKit
import Combine
import MiniSkydiveKit
import SwiftUI

/// Borderless, draggable, non-activating floating NSPanel hosting the MiniSkydive Companion Bar.
final class FloatingBarPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    init(contentRect: NSRect) {
        super.init(
            contentRect: contentRect,
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        level = .floating
        sharingType = .readOnly
        isOpaque = false
        // A fully clear backing leaves holes in WindowServer hit testing under SwiftUI materials.
        backgroundColor = NSColor.black.withAlphaComponent(1.0 / 255.0)
        hasShadow = false
        isMovableByWindowBackground = false
        hidesOnDeactivate = false
        isReleasedWhenClosed = false
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
    }
}

@MainActor
final class MiniSkydiveAppDelegate: NSObject, NSApplicationDelegate {
    private let vm = MiniSkydiveViewModel()
    private var statusItem: NSStatusItem?
    private var statusMenu: NSMenu?
    private var floatingPanel: FloatingBarPanel?
    private var settingsWindow: NSWindow?
    private var historyWindow: NSWindow?
    private var editKeyMonitor: Any?
    private var cancellables = Set<AnyCancellable>()

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        setupMainMenu()
        installEditShortcutMonitor()
        setupMenuBar()
        setupFloatingPanel()

        vm.overlay.floatingBarWindow = floatingPanel
        vm.onToggleBarRequested = { [weak self] in
            self?.toggleFloatingPanel(focus: true)
        }

        // If displays are unplugged / rearranged, keep the dragged bar reachable.
        NotificationCenter.default
            .publisher(for: NSApplication.didChangeScreenParametersNotification)
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _ in
                self?.keepFloatingPanelOnScreen()
            }
            .store(in: &cancellables)

        // Keep the Floating Bar clickable above the full-screen Metal ink canvas during Draw mode
        vm.overlay.model.$drawModeActive
            .receive(on: DispatchQueue.main)
            .sink { [weak self] drawing in
                self?.floatingPanel?.level = drawing
                    ? NSWindow.Level(rawValue: NSWindow.Level.screenSaver.rawValue + 1)
                    : .floating
            }
            .store(in: &cancellables)

        // Reflect active/idle state on menu bar accessibility label
        vm.$phase
            .receive(on: DispatchQueue.main)
            .sink { [weak self] phase in
                self?.statusItem?.button?.setAccessibilityLabel(
                    phase == .idle ? "MiniSkydive" : "MiniSkydive, \(phase.displayTitle)"
                )
            }
            .store(in: &cancellables)

        vm.startApp()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        showFloatingPanel(focus: true)
        return true
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        false
    }

    func applicationWillTerminate(_ notification: Notification) {
        if let monitor = editKeyMonitor {
            NSEvent.removeMonitor(monitor)
            editKeyMonitor = nil
        }
        vm.shutdown()
    }

    /// Standard application & Edit menu so Cmd+C / Cmd+V / Cmd+X / Cmd+A / Cmd+Z work in all windows.
    private func setupMainMenu() {
        let mainMenu = NSMenu()

        let appMenuItem = NSMenuItem()
        mainMenu.addItem(appMenuItem)
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "Settings…", action: #selector(menuOpenSettings), keyEquivalent: ",")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Quit MiniSkydive", action: #selector(menuQuit), keyEquivalent: "q")
        appMenuItem.submenu = appMenu

        let editMenuItem = NSMenuItem()
        mainMenu.addItem(editMenuItem)
        let editMenu = NSMenu(title: "Edit")
        editMenu.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        let redo = NSMenuItem(title: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
        redo.keyEquivalentModifierMask = [.command, .shift]
        editMenu.addItem(redo)
        editMenu.addItem(.separator())
        editMenu.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenuItem.submenu = editMenu

        NSApp.mainMenu = mainMenu
    }

    /// Route Cmd+V/C/X/A/Z directly to the focused text field even inside a `.nonactivatingPanel`
    /// (where `NSApp.isActive` is false and menu-bar key equivalents would otherwise be ignored).
    private func installEditShortcutMonitor() {
        editKeyMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak vm] event in
            guard vm?.hotkeys.recording == nil else { return event }
            let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
            guard flags.contains(.command), !flags.contains(.control), !flags.contains(.option) else {
                return event
            }
            guard let key = event.charactersIgnoringModifiers?.lowercased() else {
                return event
            }
            if flags == [.command, .shift], key == "z" {
                if NSApp.sendAction(Selector(("redo:")), to: nil, from: nil) { return nil }
                return event
            }
            guard flags == [.command] else { return event }
            let action: Selector?
            switch key {
            case "v": action = #selector(NSText.paste(_:))
            case "c": action = #selector(NSText.copy(_:))
            case "x": action = #selector(NSText.cut(_:))
            case "a": action = #selector(NSText.selectAll(_:))
            case "z": action = Selector(("undo:"))
            default: action = nil
            }
            if let action, NSApp.sendAction(action, to: nil, from: nil) {
                return nil
            }
            return event
        }
    }

    private func setupMenuBar() {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        if let btn = item.button {
            if let img = loadBrandMenuIcon() {
                btn.image = img
            } else {
                btn.image = NSImage(systemSymbolName: "waveform.circle.fill", accessibilityDescription: "MiniSkydive")
            }
            btn.target = self
            btn.action = #selector(statusItemClicked(_:))
            btn.sendAction(on: [.leftMouseUp, .rightMouseUp])
            btn.setAccessibilityLabel("MiniSkydive")
        }

        let menu = NSMenu()
        let toggleBar = NSMenuItem(title: "", action: #selector(menuToggleBar), keyEquivalent: "")
        toggleBar.target = self
        menu.addItem(toggleBar)

        let toggleLive = NSMenuItem(title: "", action: #selector(menuToggleLive), keyEquivalent: "")
        toggleLive.target = self
        menu.addItem(toggleLive)

        let toggleDraw = NSMenuItem(title: "", action: #selector(menuToggleDraw), keyEquivalent: "")
        toggleDraw.target = self
        menu.addItem(toggleDraw)
        vm.hotkeys.$bindings.sink { [weak vm] _ in
            vm?.objectWillChange.send()
        }.store(in: &cancellables)
        vm.hotkeys.$bindings.receive(on: DispatchQueue.main).sink { [weak vm] _ in
            guard let keys = vm?.hotkeys else { return }
            toggleBar.title = "Show / Hide Floating Bar (\(keys.label(.toggleBar)))"
            toggleLive.title = "Toggle Live Voice (\(keys.label(.toggleVoice)))"
            toggleDraw.title = "Draw on Screen (\(keys.label(.toggleDraw)))"
        }.store(in: &cancellables)

        menu.addItem(.separator())

        let settingsItem = NSMenuItem(title: "Settings & API…", action: #selector(menuOpenSettings), keyEquivalent: ",")
        settingsItem.target = self
        menu.addItem(settingsItem)

        let historyItem = NSMenuItem(title: "Task History…", action: #selector(menuOpenHistory), keyEquivalent: "")
        historyItem.target = self
        menu.addItem(historyItem)

        menu.addItem(.separator())

        let quitItem = NSMenuItem(title: "Quit MiniSkydive", action: #selector(menuQuit), keyEquivalent: "q")
        quitItem.target = self
        menu.addItem(quitItem)

        self.statusMenu = menu
        self.statusItem = item
    }

    @objc private func statusItemClicked(_ sender: NSStatusBarButton) {
        let event = NSApp.currentEvent
        let isRightClick = (event?.type == .rightMouseUp) || (event?.modifierFlags.contains(.control) == true)
        if isRightClick, let menu = statusMenu, let item = statusItem {
            item.menu = menu
            item.button?.performClick(nil)
            item.menu = nil
        } else {
            toggleFloatingPanel(focus: true)
        }
    }

    private func loadBrandMenuIcon() -> NSImage? {
        if let url = Bundle.main.url(forResource: "BrandMark", withExtension: "png"),
           let img = NSImage(contentsOf: url) {
            img.size = NSSize(width: 18, height: 18)
            return img
        }
        return nil
    }

    private func setupFloatingPanel() {
        let screen = NSScreen.main ?? NSScreen.screens.first
        let visible = screen?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let width: CGFloat = 596
        let height: CGFloat = 86
        let size = NSSize(width: width, height: height)
        let origin = initialFloatingOrigin(size: size, fallbackVisible: visible)
        let rect = NSRect(origin: origin, size: size)
        let panel = FloatingBarPanel(contentRect: rect)

        let contentView = FloatingCompanionView(
            vm: vm,
            openSettings: { [weak self] in self?.openSettingsWindow() },
            openHistory: { [weak self] in self?.openHistoryWindow() },
            onHeightChange: { [weak self] newHeight in
                self?.scheduleFloatingResize(newHeight)
            },
            onBarDragEnded: { [weak self] in self?.floatingBarDragEnded() }
        )
        let hostView = NSHostingView(rootView: contentView)
        hostView.frame = NSRect(origin: .zero, size: rect.size)
        hostView.autoresizingMask = [.width, .height]
        hostView.wantsLayer = true
        hostView.layer?.backgroundColor = NSColor.clear.cgColor
        // Without this NSHostingView auto-sizes the window to its fitting height,
        // top-anchoring the resize and drifting the restored position on every launch.
        hostView.sizingOptions = []
        panel.contentView = hostView
        panel.setFrame(rect, display: true)
        panel.orderFrontRegardless()
        self.floatingPanel = panel
    }

    /// Restore the last dragged position (clamped to a connected screen) or fall back
    /// to the original bottom-centre launch spot.
    private func initialFloatingOrigin(size: CGSize, fallbackVisible: CGRect) -> CGPoint {
        let visibleFrames = NSScreen.screens.map(\.visibleFrame)
        guard let saved = FloatingBarPlacement.loadOrigin(from: .standard),
              let visible = FloatingBarPlacement.hostingVisibleFrame(
                  for: CGRect(origin: saved, size: size), among: visibleFrames) else {
            return FloatingBarPlacement.defaultOrigin(size: size, visible: fallbackVisible)
        }
        return FloatingBarPlacement.clamped(origin: saved, size: size, visible: visible)
    }

    /// Called when a drag on the bar's blank area finishes: keep the bar reachable and
    /// remember where the user put it.
    private func floatingBarDragEnded() {
        keepFloatingPanelOnScreen()
        if let panel = floatingPanel {
            FloatingBarPlacement.saveOrigin(panel.frame.origin, to: .standard)
        }
    }

    /// Clamp the panel into the screen it overlaps most (or the nearest screen after
    /// a display change) so it can never be dragged somewhere unreachable.
    private func keepFloatingPanelOnScreen() {
        guard let panel = floatingPanel else { return }
        let frame = panel.frame
        let visibleFrames = NSScreen.screens.map(\.visibleFrame)
        guard let visible = FloatingBarPlacement.hostingVisibleFrame(for: frame, among: visibleFrames) else { return }
        let origin = FloatingBarPlacement.clamped(origin: frame.origin, size: frame.size, visible: visible)
        guard origin != frame.origin else { return }
        panel.setFrameOrigin(origin)
        FloatingBarPlacement.saveOrigin(origin, to: .standard)
    }

    private var pendingPanelHeight: CGFloat?

    private func scheduleFloatingResize(_ height: CGFloat) {
        // GeometryReader can report several heights during a single AppKit layout pass.
        let scheduled = pendingPanelHeight != nil
        pendingPanelHeight = height
        guard !scheduled else { return }
        DispatchQueue.main.async { [weak self] in
            guard let self, let height = self.pendingPanelHeight else { return }
            self.pendingPanelHeight = nil
            self.resizeFloatingPanel(toHeight: height)
        }
    }

    private func resizeFloatingPanel(toHeight targetHeight: CGFloat) {
        guard let panel = floatingPanel else { return }
        let clamped = max(82, min(680, ceil(targetHeight)))
        var frame = panel.frame
        let widthChanged = abs(frame.size.width - 596) > 1
        guard widthChanged || abs(frame.size.height - clamped) > 1 else { return }
        let visible = FloatingBarPlacement.hostingVisibleFrame(
            for: frame, among: NSScreen.screens.map(\.visibleFrame))
        // Keep bottom edge anchored so drawers & reply cards grow upward
        frame.size.width = 596
        frame.size.height = clamped
        if let visible {
            // Near the top of the screen the expanded drawer would be cut off, so slide
            // the whole panel back into the visible frame temporarily without overwriting
            // the user's saved drag position.
            frame.origin = FloatingBarPlacement.clamped(origin: frame.origin, size: frame.size, visible: visible)
        }
        panel.setFrame(frame, display: true, animate: false)
    }

    func showFloatingPanel(focus: Bool = false) {
        guard let panel = floatingPanel else { return }
        panel.orderFrontRegardless()
        if focus {
            panel.makeKey()
        }
    }

    func toggleFloatingPanel(focus: Bool = false) {
        guard let panel = floatingPanel else { return }
        if panel.isVisible {
            panel.orderOut(nil)
        } else {
            showFloatingPanel(focus: focus)
        }
    }

    func openSettingsWindow() {
        if let win = settingsWindow {
            win.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
            return
        }
        let win = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 680, height: 500),
            styleMask: [.titled, .closable, .miniaturizable],
            backing: .buffered,
            defer: false
        )
        win.title = AppLocalizer.current.text("MiniSkydive Settings")
        win.isReleasedWhenClosed = false
        win.center()
        win.contentView = NSHostingView(rootView: SettingsWindowView(vm: vm))
        win.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        self.settingsWindow = win
    }

    func openHistoryWindow() {
        if let win = historyWindow {
            win.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
            return
        }
        let win = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 540, height: 480),
            styleMask: [.titled, .closable, .resizable],
            backing: .buffered,
            defer: false
        )
        win.title = "MiniSkydive Task History"
        win.isReleasedWhenClosed = false
        win.center()
        win.contentView = NSHostingView(rootView: HistoryWindowView(vm: vm))
        win.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        self.historyWindow = win
    }

    @objc private func menuToggleBar() { toggleFloatingPanel(focus: true) }
    @objc private func menuToggleLive() { vm.toggleLive() }
    @objc private func menuToggleDraw() { vm.overlay.toggleDrawMode() }
    @objc private func menuOpenSettings() { openSettingsWindow() }
    @objc private func menuOpenHistory() { openHistoryWindow() }
    @objc private func menuQuit() { NSApp.terminate(nil) }
}

@main
struct MiniSkydiveEntrypoint {
    static func main() {
        let app = NSApplication.shared
        let delegate = MiniSkydiveAppDelegate()
        app.delegate = delegate
        app.run()
    }
}

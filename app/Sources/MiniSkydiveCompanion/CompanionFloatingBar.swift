import AppKit
import Foundation
import MiniSkydiveKit

/// MiniSkydiveCompanion: shared Swift floating companion (D group).
///
/// Deliberately not the 905-line `FloatingCompanionView`: just an input field,
/// two buttons (提交 / 停止), cross-screen dragging, and a floating <->
/// screenSaver+1 level switch. ESC / ESC×2 is monitored natively so it works
/// while the Electron renderer is frozen.
@MainActor
public final class CompanionFloatingBar: NSObject {
    public var onSubmit: ((String) -> Void)?
    public var onStop: (() -> Void)?
    public var onEscape: ((Bool) -> Void)?

    private final class CompanionPanel: NSPanel {
        override var canBecomeKey: Bool { true }
        override var canBecomeMain: Bool { false }
    }

    private final class BarRootView: NSView {
        var onDragEnded: (() -> Void)?
        private var dragStartMouse: NSPoint?
        private var dragStartOrigin: NSPoint?
        private var didMove = false

        override var mouseDownCanMoveWindow: Bool { false }
        override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

        override func resetCursorRects() {
            super.resetCursorRects()
            addCursorRect(bounds, cursor: .openHand)
        }

        override func mouseDown(with event: NSEvent) {
            guard let window else { return }
            dragStartMouse = window.convertPoint(toScreen: event.locationInWindow)
            dragStartOrigin = window.frame.origin
            didMove = false
        }

        override func mouseDragged(with event: NSEvent) {
            guard let window,
                  let startMouse = dragStartMouse,
                  let startOrigin = dragStartOrigin else { return }
            let current = window.convertPoint(toScreen: event.locationInWindow)
            let newOrigin = NSPoint(
                x: startOrigin.x + (current.x - startMouse.x),
                y: startOrigin.y + (current.y - startMouse.y)
            )
            if newOrigin != window.frame.origin {
                didMove = true
                window.setFrameOrigin(newOrigin)
            }
        }

        override func mouseUp(with event: NSEvent) {
            let moved = didMove
            dragStartMouse = nil
            dragStartOrigin = nil
            didMove = false
            if moved { onDragEnded?() }
        }
    }

    private let panel: CompanionPanel
    private let textField = NSTextField()
    private var escapeMonitors: [Any] = []
    private var lastEscapeTime: TimeInterval = 0
    private var positioned = false

    public override init() {
        panel = CompanionPanel(
            contentRect: NSRect(x: 0, y: 0, width: 560, height: 64),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        super.init()
        configurePanel()
        configureContent()
        installEscapeMonitors()
    }

    deinit {
        for monitor in escapeMonitors {
            NSEvent.removeMonitor(monitor)
        }
    }

    private func configurePanel() {
        panel.level = .floating
        panel.isOpaque = false
        panel.backgroundColor = NSColor.black.withAlphaComponent(1.0 / 255.0)
        panel.hasShadow = false
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.isMovableByWindowBackground = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
    }

    private func configureContent() {
        let root = BarRootView(frame: NSRect(x: 0, y: 0, width: 560, height: 64))
        root.wantsLayer = true
        root.layer?.backgroundColor = NSColor(calibratedWhite: 0.08, alpha: 0.94).cgColor
        root.layer?.cornerRadius = 14
        root.onDragEnded = { [weak self] in self?.clampToVisibleFrame() }

        let handle = NSTextField(labelWithString: "⋮⋮")
        handle.frame = NSRect(x: 12, y: 20, width: 22, height: 24)
        handle.textColor = NSColor(calibratedWhite: 0.55, alpha: 1)
        handle.font = .systemFont(ofSize: 15)
        handle.isSelectable = false
        root.addSubview(handle)

        textField.frame = NSRect(x: 38, y: 18, width: 344, height: 28)
        textField.placeholderString = "Ask MiniSkydive…"
        textField.font = .systemFont(ofSize: 13)
        textField.bezelStyle = .roundedBezel
        textField.target = self
        textField.action = #selector(submitAction)
        root.addSubview(textField)

        let submit = NSButton(title: "提交", target: self, action: #selector(submitAction))
        submit.frame = NSRect(x: 390, y: 15, width: 74, height: 34)
        submit.bezelStyle = .rounded
        root.addSubview(submit)

        let stop = NSButton(title: "停止", target: self, action: #selector(stopAction))
        stop.frame = NSRect(x: 470, y: 15, width: 74, height: 34)
        stop.bezelStyle = .rounded
        root.addSubview(stop)

        panel.contentView = root
    }

    // MARK: - visibility / level

    public func show(levelTop: Bool) {
        setLevelTop(levelTop)
        if !positioned {
            positionInitially()
            positioned = true
        }
        panel.orderFrontRegardless()
    }

    public func hide() {
        panel.orderOut(nil)
    }

    public func setLevelTop(_ top: Bool) {
        panel.level = top
            ? NSWindow.Level(rawValue: NSWindow.Level.screenSaver.rawValue + 1)
            : .floating
    }

    private func positionInitially() {
        let screen = NSScreen.main ?? NSScreen.screens.first
        let visible = screen?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let origin = FloatingBarPlacement.defaultOrigin(size: panel.frame.size, visible: visible)
        panel.setFrameOrigin(origin)
    }

    private func clampToVisibleFrame() {
        let visibleFrames = NSScreen.screens.map(\.visibleFrame)
        guard let host = FloatingBarPlacement.hostingVisibleFrame(
            for: panel.frame,
            among: visibleFrames
        ) else { return }
        let origin = FloatingBarPlacement.clamped(
            origin: panel.frame.origin,
            size: panel.frame.size,
            visible: host
        )
        if origin != panel.frame.origin {
            panel.setFrameOrigin(origin)
        }
    }

    // MARK: - actions

    @objc private func submitAction() {
        let text = textField.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        textField.stringValue = ""
        onSubmit?(text)
    }

    @objc private func stopAction() {
        onStop?()
    }

    // MARK: - native ESC / ESC×2 monitoring

    private func installEscapeMonitors() {
        if let global = NSEvent.addGlobalMonitorForEvents(matching: .keyDown, handler: { [weak self] event in
            DispatchQueue.main.async { self?.handleKeyDown(event) }
        }) {
            escapeMonitors.append(global)
        }
        if let local = NSEvent.addLocalMonitorForEvents(matching: .keyDown, handler: { [weak self] event in
            DispatchQueue.main.async { self?.handleKeyDown(event) }
            return event
        }) {
            escapeMonitors.append(local)
        }
    }

    private func handleKeyDown(_ event: NSEvent) {
        guard event.keyCode == MiniSkydiveConstants.escapeKeyCode, !event.isARepeat else { return }
        if event.cgEvent?.getIntegerValueField(.eventSourceUserData)
            == MiniSkydiveConstants.syntheticEventTag { return }
        let now = ProcessInfo.processInfo.systemUptime
        let isDouble = (now - lastEscapeTime) <= 0.45
        lastEscapeTime = isDouble ? 0 : now
        onEscape?(isDouble)
    }
}

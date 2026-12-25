import AppKit
import Carbon.HIToolbox
import Foundation
import Combine

/// Configurable global Carbon shortcuts
/// plus physical `Esc` / `Esc×2` safety stop detector.
public final class GlobalHotkeyMonitor: ObservableObject {
    public var onToggleVoiceMute: (() -> Void)?
    public var onToggleFloatingBar: (() -> Void)?
    public var onToggleDrawMode: (() -> Void)?
    public var onEscapePressed: ((Bool) -> Void)? // isDoubleEscape

    private var eventHandlerRef: EventHandlerRef?
    private var hotKeyRefs: [EventHotKeyRef] = []
    private var keyMonitors: [Any] = []
    private var lastEscapeTime: TimeInterval = 0

    private static let signature: OSType = 0x4D53_4B59 // 'MSKY'
    private let defaults: UserDefaults
    private static let preference = "globalShortcuts"
    @Published public private(set) var bindings: [HotkeyAction: Shortcut]
    @Published public private(set) var recording: HotkeyAction?
    @Published public private(set) var message: String?

    public init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        bindings = defaults.data(forKey: Self.preference).flatMap {
            try? JSONDecoder().decode([HotkeyAction: Shortcut].self, from: $0)
        } ?? [:]
    }

    public func label(_ action: HotkeyAction) -> String {
        (bindings[action] ?? action.standard).label
    }

    public func beginRecording(_ action: HotkeyAction) {
        unregisterKeys()
        message = nil
        recording = action
    }

    public func cancelRecording() {
        guard recording != nil else { return }
        recording = nil
        message = nil
        registerKeys()
    }

    private func capture(_ event: NSEvent, for action: HotkeyAction) {
        guard !event.isARepeat else { return }
        if event.keyCode == kVK_Escape {
            cancelRecording()
            return
        }
        guard let key = Shortcut(code: Int(event.keyCode), flags: event.modifierFlags,
                                 characters: event.characters(byApplyingModifiers: []) ?? event.charactersIgnoringModifiers ?? "") else {
            message = "Include ⌃ Control, ⌥ Option or ⌘ Command with a key."
            return
        }
        _ = assign(action, key: key)
    }

    func assign(_ action: HotkeyAction, key: Shortcut) -> Bool {
        if HotkeyAction.allCases.contains(where: { $0 != action && (bindings[$0] ?? $0.standard) == key }) {
            message = "That shortcut is already assigned. Try another combination."
            return false
        }
        var next = bindings
        next[action] = key
        return apply(next, changing: action)
    }

    public func restoreDefaults() {
        _ = apply([:])
    }

    private func apply(_ next: [HotkeyAction: Shortcut], changing: HotkeyAction? = nil) -> Bool {
        recording = nil
        message = nil
        unregisterKeys()
        if eventHandlerRef != nil {
            for action in HotkeyAction.allCases {
                let key = next[action] ?? action.standard
                if !registerOne(action, key) {
                    if let changing, changing != action {
                        message = key.label + " is unavailable. Choose another shortcut."
                        continue
                    }
                    unregisterKeys()
                    message = "Cannot register " + key.label + ". Previous shortcuts kept."
                    registerKeys()
                    return false
                }
            }
        }
        bindings = next
        defaults.set(try? JSONEncoder().encode(next), forKey: Self.preference)
        return true
    }

    private func unregisterKeys() {
        for ref in hotKeyRefs {
            UnregisterEventHotKey(ref)
        }
        hotKeyRefs.removeAll()
    }

    private func registerKeys() {
        guard eventHandlerRef != nil else { return }
        for action in HotkeyAction.allCases {
            if !registerOne(action, bindings[action] ?? action.standard) {
                message = label(action) + " is unavailable. Choose another shortcut."
            }
        }
    }

    deinit {
        stop()
    }

    public func start(registerHotkeys: Bool = true) {
        if registerHotkeys {
            registerCarbonHotkeys()
        }
        installEscapeMonitors()
    }

    public func stop() {
        unregisterKeys()
        if let handler = eventHandlerRef {
            RemoveEventHandler(handler)
            eventHandlerRef = nil
        }
        for mon in keyMonitors {
            NSEvent.removeMonitor(mon)
        }
        keyMonitors.removeAll()
    }

    private func registerCarbonHotkeys() {
        var eventSpec = EventTypeSpec(
            eventClass: OSType(kEventClassKeyboard),
            eventKind: UInt32(kEventHotKeyPressed)
        )
        let selfPtr = Unmanaged.passUnretained(self).toOpaque()
        let status = InstallEventHandler(
            GetApplicationEventTarget(),
            { _, event, userData -> OSStatus in
                guard let userData, let event else { return noErr }
                let monitor = Unmanaged<GlobalHotkeyMonitor>.fromOpaque(userData).takeUnretainedValue()
                var hotKeyID = EventHotKeyID()
                let err = GetEventParameter(
                    event,
                    EventParamName(kEventParamDirectObject),
                    EventParamType(typeEventHotKeyID),
                    nil,
                    MemoryLayout<EventHotKeyID>.size,
                    nil,
                    &hotKeyID
                )
                guard err == noErr else { return OSStatus(eventNotHandledErr) }
                guard hotKeyID.signature == GlobalHotkeyMonitor.signature else {
                    return OSStatus(eventNotHandledErr)
                }
                DispatchQueue.main.async {
                    guard monitor.recording == nil else { return }
                    switch HotkeyAction(rawValue: hotKeyID.id) {
                    case .toggleVoice: monitor.onToggleVoiceMute?()
                    case .toggleBar: monitor.onToggleFloatingBar?()
                    case .toggleDraw: monitor.onToggleDrawMode?()
                    case .none: break
                    }
                }
                return noErr
            },
            1,
            &eventSpec,
            selfPtr,
            &eventHandlerRef
        )
        guard status == noErr else {
            message = "Could not start global shortcuts."
            return
        }

        registerKeys()
    }

    private func registerOne(_ action: HotkeyAction, _ key: Shortcut) -> Bool {
        var ref: EventHotKeyRef?
        let id = EventHotKeyID(signature: Self.signature, id: action.rawValue)
        guard RegisterEventHotKey(UInt32(key.code), key.modifiers, id, GetApplicationEventTarget(), 0, &ref) == noErr,
              let ref else { return false }
        hotKeyRefs.append(ref)
        return true
    }

    private func installEscapeMonitors() {
        if let global = NSEvent.addGlobalMonitorForEvents(matching: .keyDown, handler: { [weak self] ev in
            self?.handleKeyDown(ev)
        }) {
            keyMonitors.append(global)
        }
        if let local = NSEvent.addLocalMonitorForEvents(matching: .keyDown, handler: { [weak self] ev in
            if let action = self?.recording {
                self?.capture(ev, for: action)
                return nil
            }
            self?.handleKeyDown(ev)
            return ev
        }) {
            keyMonitors.append(local)
        }
    }

    private func handleKeyDown(_ event: NSEvent) {
        guard event.keyCode == MiniSkydiveConstants.escapeKeyCode, !event.isARepeat else { return }
        if event.cgEvent?.getIntegerValueField(.eventSourceUserData) == MiniSkydiveConstants.syntheticEventTag {
            return
        }
        let now = ProcessInfo.processInfo.systemUptime
        let isDouble = (now - lastEscapeTime) <= 0.45
        lastEscapeTime = isDouble ? 0 : now
        DispatchQueue.main.async { [weak self] in
            self?.onEscapePressed?(isDouble)
        }
    }
}

import Carbon.HIToolbox
import Foundation
import Testing
@testable import MiniSkydiveKit

@Test func shortcutValidation() throws {
    #expect(Shortcut(code: kVK_ANSI_D, flags: [], characters: "d") == nil)
    #expect(Shortcut(code: kVK_ANSI_D, flags: [.shift], characters: "D") == nil)
    #expect(Shortcut(code: kVK_Escape, flags: [.command], characters: "x") == nil)
    let key = try #require(Shortcut(code: kVK_ANSI_K, flags: [.command, .shift, .capsLock], characters: "K"))
    #expect(key.label == "⇧⌘K")
    #expect(key.modifiers == UInt32(cmdKey | shiftKey))
}

@Test func shortcutPreferences() throws {
    let suite = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let monitor = GlobalHotkeyMonitor(defaults: defaults)
    #expect(monitor.label(.toggleBar) == "⌥Space")
    #expect(!monitor.assign(.toggleBar, key: HotkeyAction.toggleVoice.standard))
    #expect(monitor.label(.toggleBar) == "⌥Space")
    let key = try #require(Shortcut(code: kVK_ANSI_K, flags: [.option], characters: "k"))
    #expect(monitor.assign(.toggleBar, key: key))
    #expect(GlobalHotkeyMonitor(defaults: defaults).label(.toggleBar) == "⌥K")
    monitor.restoreDefaults()
    #expect(GlobalHotkeyMonitor(defaults: defaults).label(.toggleBar) == "⌥Space")
}

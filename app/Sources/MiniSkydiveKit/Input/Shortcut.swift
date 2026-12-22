import AppKit
import Carbon.HIToolbox

public enum HotkeyAction: UInt32, CaseIterable, Codable {
    case toggleVoice = 1, toggleBar, toggleDraw

    var standard: Shortcut {
        switch self {
        case .toggleVoice: return Shortcut(code: kVK_Space, flags: .control, characters: " ")!
        case .toggleBar: return Shortcut(code: kVK_Space, flags: .option, characters: " ")!
        case .toggleDraw: return Shortcut(code: kVK_ANSI_D, flags: .option, characters: "d")!
        }
    }
}

public struct Shortcut: Codable, Equatable {
    let code: Int
    let modifiers: UInt32
    public let label: String

    init?(code: Int, flags: NSEvent.ModifierFlags, characters: String) {
        guard !flags.intersection([.command, .control, .option]).isEmpty,
              code != kVK_Escape else { return nil }
        let names = [kVK_Space: "Space", kVK_Return: "↩", kVK_Delete: "⌫", kVK_Tab: "⇥",
                     kVK_LeftArrow: "←", kVK_RightArrow: "→", kVK_UpArrow: "↑", kVK_DownArrow: "↓"]
        let name: String
        if let special = names[code] {
            name = special
        } else if let scalar = characters.unicodeScalars.first, characters.count == 1,
                  (0xF704...0xF717).contains(scalar.value) {
            name = "F\(scalar.value - 0xF704 + 1)"
        } else {
            guard characters.count == 1, let char = characters.first,
                  char.isLetter || char.isNumber || char.isPunctuation || char.isSymbol else { return nil }
            name = characters.uppercased()
        }
        let parts: [(NSEvent.ModifierFlags, Int, String)] = [
            (.control, controlKey, "⌃"), (.option, optionKey, "⌥"),
            (.shift, shiftKey, "⇧"), (.command, cmdKey, "⌘")
        ]
        let active = parts.filter { flags.contains($0.0) }
        self.code = code
        modifiers = active.reduce(0) { $0 | UInt32($1.1) }
        label = active.map { $0.2 }.joined() + name
    }

    public static func == (lhs: Shortcut, rhs: Shortcut) -> Bool {
        lhs.code == rhs.code && lhs.modifiers == rhs.modifiers
    }
}

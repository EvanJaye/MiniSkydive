import Foundation

/// Interface language for MiniSkydive's macOS settings window.
///
/// The chosen value is persisted in `UserDefaults` so the choice survives relaunches.
public enum AppLanguage: String, CaseIterable, Identifiable, Hashable, Sendable {
    /// Follow the system's preferred language (Simplified Chinese or English).
    case system
    case english = "en"
    case simplifiedChinese = "zh-Hans"

    public var id: String { rawValue }

    /// `UserDefaults` key that stores the selected language's raw value.
    public static let defaultsKey = "ms.appLanguage"

    /// Read the stored selection; missing or unknown values fall back to `.system`.
    public static func stored(in defaults: UserDefaults = .standard) -> AppLanguage {
        guard let raw = defaults.string(forKey: defaultsKey),
              let language = AppLanguage(rawValue: raw) else { return .system }
        return language
    }

    /// Persist the selection.
    public static func save(_ language: AppLanguage, in defaults: UserDefaults = .standard) {
        defaults.set(language.rawValue, forKey: defaultsKey)
    }

    /// Resolve `.system` against the preferred languages. An explicit choice always wins.
    /// For the system option, the first supported (`zh*` / `en*`) preferred language wins;
    /// if none matches, English is used as the fallback.
    public static func resolved(_ selection: AppLanguage,
                                preferredLanguages: [String] = Locale.preferredLanguages) -> AppLanguage {
        switch selection {
        case .english, .simplifiedChinese:
            return selection
        case .system:
            for language in preferredLanguages {
                let lowercased = language.lowercased()
                if lowercased.hasPrefix("zh") { return .simplifiedChinese }
                if lowercased.hasPrefix("en") { return .english }
            }
            return .english
        }
    }
}

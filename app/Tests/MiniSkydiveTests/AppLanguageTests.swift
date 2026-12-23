import Foundation
import Testing
@testable import MiniSkydiveKit

struct AppLanguageTests {
    private func makeDefaults() -> (UserDefaults, String) {
        let suite = "AppLanguageTests.\(UUID().uuidString)"
        return (UserDefaults(suiteName: suite)!, suite)
    }

    @Test func defaultsToSystemWhenNothingStored() {
        let (defaults, suite) = makeDefaults()
        defer { defaults.removePersistentDomain(forName: suite) }
        #expect(AppLanguage.stored(in: defaults) == .system)
    }

    @Test func selectionRoundTripsThroughDefaults() {
        let (defaults, suite) = makeDefaults()
        defer { defaults.removePersistentDomain(forName: suite) }
        AppLanguage.save(.simplifiedChinese, in: defaults)
        #expect(AppLanguage.stored(in: defaults) == .simplifiedChinese)
        AppLanguage.save(.english, in: defaults)
        #expect(AppLanguage.stored(in: defaults) == .english)
        AppLanguage.save(.system, in: defaults)
        #expect(AppLanguage.stored(in: defaults) == .system)
    }

    @Test func unknownStoredValueFallsBackToSystem() {
        let (defaults, suite) = makeDefaults()
        defer { defaults.removePersistentDomain(forName: suite) }
        defaults.set("klingon", forKey: AppLanguage.defaultsKey)
        #expect(AppLanguage.stored(in: defaults) == .system)
    }

    @Test func explicitSelectionWinsOverSystem() {
        #expect(AppLanguage.resolved(.english, preferredLanguages: ["zh-Hans-CN"]) == .english)
        #expect(AppLanguage.resolved(.simplifiedChinese, preferredLanguages: ["en-US"]) == .simplifiedChinese)
    }

    @Test func systemResolvesToFirstSupportedPreferredLanguage() {
        #expect(AppLanguage.resolved(.system, preferredLanguages: ["zh-Hans-CN", "en-US"]) == .simplifiedChinese)
        #expect(AppLanguage.resolved(.system, preferredLanguages: ["en-US", "zh-Hans"]) == .english)
        #expect(AppLanguage.resolved(.system, preferredLanguages: ["fr-FR", "zh-Hant-TW"]) == .simplifiedChinese)
        #expect(AppLanguage.resolved(.system, preferredLanguages: ["fr-FR"]) == .english)
        #expect(AppLanguage.resolved(.system, preferredLanguages: []) == .english)
    }
}

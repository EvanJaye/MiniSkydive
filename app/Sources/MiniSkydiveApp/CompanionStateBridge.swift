import Foundation
import MiniSkydiveCompanion
import MiniSkydiveKit

/// T8c: the App's existing view model exposes a pure companion snapshot so a
/// shared `MiniSkydiveCompanion` UI never needs to import the view model.
@MainActor
extension MiniSkydiveViewModel: CompanionStateSource {
    func companionSnapshot() -> CompanionSnapshot {
        CompanionSnapshot(
            connection: connection.rawValue,
            phase: phase.rawValue,
            live: liveEnabled,
            lastReply: bubble?.text
        )
    }
}

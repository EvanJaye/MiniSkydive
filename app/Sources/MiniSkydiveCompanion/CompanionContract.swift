import Foundation

/// Pure, view-model independent snapshot rendered by the Swift floating
/// companion. Both the App and the Helper can provide one via
/// `CompanionStateSource` without depending on `MiniSkydiveViewModel`.
public struct CompanionSnapshot: Equatable, Sendable {
    public var connection: String
    public var phase: String
    public var live: Bool
    public var lastReply: String?

    public init(connection: String = "offline", phase: String = "idle",
                live: Bool = false, lastReply: String? = nil) {
        self.connection = connection
        self.phase = phase
        self.live = live
        self.lastReply = lastReply
    }
}

/// Read-only protocol state source for the companion UI.
@MainActor
public protocol CompanionStateSource: AnyObject {
    func companionSnapshot() -> CompanionSnapshot
}

/// Companion-originated intents; each host decides how to route them.
@MainActor
public protocol CompanionActionSink: AnyObject {
    func companionSubmit(_ text: String)
    func companionStop()
    func companionOpenWindow(_ target: String)
    func companionPreferenceChange(_ patch: [String: Any])
    func companionEscape(_ isDouble: Bool)
}

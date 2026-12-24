import Foundation
import Testing
@testable import MiniSkydiveKit

struct SkydiveSessionClientSubmitTests {
    private func makeClient() -> SkydiveSessionClient {
        SkydiveSessionClient(wsURL: URL(string: "ws://127.0.0.1:1/v1/session")!)
    }

    @Test func offlineSubmitIsRejected() async {
        let client = makeClient()
        #expect(await client.submitText("你好") == .offline)
        #expect(client.sendText("你好") == .offline)
    }

    @Test func blankTextIsRejectedBeforeAnySocketCheck() async {
        let client = makeClient()
        #expect(await client.submitText("  \n\t ") == .emptyText)
        #expect(client.sendText("   ") == .emptyText)
    }

    @Test func socketOpenBeforeSessionCreatedIsRejected() async {
        let client = makeClient()
        client.testSetConnectionState(stopped: false, socketOpen: true, sessionId: "")
        #expect(await client.submitText("你好") == .sessionNotReady)
        #expect(client.sendText("你好") == .sessionNotReady)
        client.disconnect()
    }

    @Test func submitDuringReconnectIsRejected() async {
        let client = makeClient()
        client.testSetConnectionState(stopped: false, socketOpen: false, sessionId: "")
        #expect(await client.submitText("你好") == .notConnected)
        #expect(client.sendText("你好") == .notConnected)
        client.disconnect()
    }

    @Test func sendFailureIsReported() async {
        let client = makeClient()
        client.testSetConnectionState(stopped: false, socketOpen: true, sessionId: "s_test")
        client.testTextSubmitHook = { _ in throw URLError(.networkConnectionLost) }
        #expect(await client.submitText("你好") == .sendFailed)
        // A failed send clears the socket-open flag and schedules a reconnect.
        #expect(await client.submitText("你好") == .notConnected)
        client.disconnect()
    }

    @Test func acceptedSubmitCarriesSessionAndTrimmedText() async throws {
        let client = makeClient()
        client.testSetConnectionState(stopped: false, socketOpen: true, sessionId: "s_test")
        var sent: [String] = []
        client.testTextSubmitHook = { message in sent.append(message) }

        #expect(await client.submitText("  你好  ") == .accepted)
        #expect(sent.count == 1)
        let object = try #require(
            JSONSerialization.jsonObject(with: Data(sent[0].utf8)) as? [String: Any]
        )
        #expect(object["type"] as? String == "input.text.append")
        #expect(object["session"] as? String == "s_test")
        #expect((object["id"] as? String)?.hasPrefix("cli_") == true)
        #expect((object["data"] as? [String: Any])?["text"] as? String == "你好")
        client.disconnect()
    }
}

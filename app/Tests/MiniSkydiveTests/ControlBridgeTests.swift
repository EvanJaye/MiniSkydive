import Carbon.HIToolbox
import Foundation
import Testing
@testable import MiniSkydiveHelper
@testable import MiniSkydiveKit

private let repoRoot = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()

private let fixtureDirectory = repoRoot.appendingPathComponent("protocol/desktop/fixtures")

private func fixtureLines(_ name: String) throws -> [Data] {
    let data = try Data(contentsOf: fixtureDirectory.appendingPathComponent(name))
    return data.split(separator: UInt8(ascii: "\n"), omittingEmptySubsequences: true).map { Data($0) }
}

// MARK: - control-v1 fixtures

struct ControlBridgeFixtureTests {
    @Test func validFixtureLinesValidate() throws {
        let lines = try fixtureLines("control_v1_valid.jsonl")
        #expect(lines.count == 56)
        for (index, line) in lines.enumerated() {
            switch ControlEnvelopeValidator.validate(line: line) {
            case .success:
                break
            case .failure(let failure):
                Issue.record("valid line \(index + 1) rejected: \(failure.message)")
            }
        }
    }

    @Test func invalidFixtureLinesRejectWithManifestCode() throws {
        let lines = try fixtureLines("control_v1_invalid.jsonl")
        #expect(lines.count == 34)
        let manifestData = try Data(contentsOf: fixtureDirectory.appendingPathComponent("control_v1_invalid_manifest.json"))
        let manifest = try #require(try JSONSerialization.jsonObject(with: manifestData) as? [String: Any])
        let cases = try #require(manifest["cases"] as? [[String: Any]])
        #expect(cases.count == 34)
        for testCase in cases {
            let lineNumber = try #require(testCase["line"] as? Int)
            let expectedCode = try #require(testCase["expectedCode"] as? String)
            switch ControlEnvelopeValidator.validate(line: lines[lineNumber - 1]) {
            case .success:
                Issue.record("invalid line \(lineNumber) unexpectedly validated")
            case .failure(let failure):
                #expect(failure.code == expectedCode,
                        "line \(lineNumber): expected \(expectedCode) got \(failure.code) \(failure.message)")
            }
        }
    }

    @Test func invalidRequestWithIdGetsErrorResponse() async throws {
        let lines = try fixtureLines("control_v1_invalid.jsonl")
        // Line 19 is text.submit with missing data.text; id is "bad-8".
        let harness = await MainActor.run { BridgeHarness() }
        await MainActor.run { harness.bridge.feedForTesting(lines[18] + Data([0x0A])) }
        let response = await harness.response("bad-8")
        #expect(response?["ok"] as? Bool == false)
        #expect(((response?["error"] as? [String: Any])?["code"] as? String) == "invalid_params")
    }

    @Test func canonicalShortcutParsesCarbonKeyCodes() {
        let shortcut = CanonicalShortcut.parse("Command+Shift+M")
        #expect(shortcut?.keyCode == UInt32(kVK_ANSI_M))
        #expect((shortcut?.modifiers ?? 0) & UInt32(cmdKey) != 0)
        #expect((shortcut?.modifiers ?? 0) & UInt32(shiftKey) != 0)
        #expect(CanonicalShortcut.parse("Command+Escape")?.keyCode == UInt32(kVK_Escape))
        #expect(CanonicalShortcut.parse("Control+Option+Space")?.keyCode == UInt32(kVK_Space))
        #expect(CanonicalShortcut.parse("M") == nil)
        #expect(CanonicalShortcut.parse("Shift+M") == nil)
        #expect(CanonicalShortcut.parse("Command+NotAKey") == nil)
    }
}

// MARK: - harness

@MainActor
private final class BridgeHarness {
    let host: SessionHost
    let bridge: ControlBridge
    private(set) var lines: [[String: Any]] = []
    private var nextID = 0

    init() {
        host = SessionHost()
        bridge = ControlBridge(sessionHost: host)
        bridge.outputSink = { [weak self] data in
            guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
            self?.lines.append(object)
        }
    }

    @discardableResult
    func send(_ name: String, _ data: [String: Any] = [:]) -> String {
        nextID += 1
        let id = "t-\(nextID)"
        let request: [String: Any] = [
            "v": 1, "kind": "request", "id": id, "name": name, "data": data,
        ]
        let encoded = try! JSONSerialization.data(withJSONObject: request)
        bridge.feedForTesting(encoded + Data([0x0A]))
        return id
    }

    func response(_ id: String, timeout: TimeInterval = 5) async -> [String: Any]? {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if let found = lines.first(where: {
                ($0["kind"] as? String) == "response" && ($0["id"] as? String) == id
            }) {
                return found
            }
            try? await Task.sleep(for: .milliseconds(10))
        }
        return nil
    }

    func event(_ name: String, timeout: TimeInterval = 5,
               where predicate: (([String: Any]) -> Bool)? = nil) async -> [String: Any]? {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if let found = lines.first(where: { line in
                guard (line["kind"] as? String) == "event", (line["name"] as? String) == name else { return false }
                return predicate?(line) ?? true
            }) {
                return found
            }
            try? await Task.sleep(for: .milliseconds(10))
        }
        return nil
    }

    func events(_ name: String) -> [[String: Any]] {
        lines.filter { ($0["kind"] as? String) == "event" && ($0["name"] as? String) == name }
    }
}

@MainActor
struct ControlBridgeSessionTests {
    @Test func stateGetBeforeOpenReportsOffline() async {
        let harness = BridgeHarness()
        let state = await harness.response(harness.send("state.get"))
        #expect(state?["ok"] as? Bool == true)
        let data = state?["data"] as? [String: Any]
        #expect(data?["connection"] as? String == "offline")
        #expect(data?["stopped"] as? Bool == true)
    }

    @Test func textBeforeOpenIsRejected() async {
        let harness = BridgeHarness()
        let response = await harness.response(harness.send("text.submit", ["text": "你好"]))
        #expect(response?["ok"] as? Bool == false)
        #expect(((response?["error"] as? [String: Any])?["code"] as? String) == "session_not_open")
    }

    @Test func preferencesRoundTripAndNoUserDefaultsWrite() async {
        let standard = UserDefaults.standard
        let before = standard.data(forKey: "globalShortcuts")
        let harness = BridgeHarness()
        let prefs: [String: Any] = [
            "language": "zh-Hans", "driveMode": false, "includeOwnWindows": false,
            "routeRepliesToCaptions": true, "virtualCursorEnabled": true,
            "wakeWord": "你好贾维斯", "wakeModel": "int8",
            "readVoiceReplies": true, "readTextReplies": false, "speechEngine": "system",
        ]
        let updated = await harness.response(harness.send("preferences.updated", prefs))
        #expect(updated?["ok"] as? Bool == true)
        let state = await harness.response(harness.send("state.get"))
        let stored = (state?["data"] as? [String: Any])?["preferences"] as? [String: Any]
        #expect(stored?["wakeWord"] as? String == "你好贾维斯")
        #expect(stored?["speechEngine"] as? String == "system")
        // Partial payload must not be accepted.
        let bad = await harness.response(harness.send("preferences.updated", ["language": "zh-Hans"]))
        #expect(bad?["ok"] as? Bool == false)
        #expect(((bad?["error"] as? [String: Any])?["code"] as? String) == "invalid_params")
        // Helper must never write UserDefaults.
        #expect(standard.data(forKey: "globalShortcuts") == before)
    }

    @Test func excludedPidsRoundTrip() async {
        let harness = BridgeHarness()
        let set = await harness.response(harness.send("excludedPids.set", ["pids": [4243, 4244]]))
        #expect(set?["ok"] as? Bool == true)
        let state = await harness.response(harness.send("state.get"))
        let pids = (state?["data"] as? [String: Any])?["excludedPids"] as? [Int]
        #expect(pids == [4243, 4244])
    }

    @Test func shortcutsConflictsAndInvalidStrings() async {
        let harness = BridgeHarness()
        let conflictID = harness.send("shortcuts.set", ["bindings": [
            "toggleLive": "Command+Shift+M", "toggleDraw": "Command+Shift+M",
        ]])
        let conflictResponse = await harness.response(conflictID)
        #expect(conflictResponse?["ok"] as? Bool == true)
        let conflictData = conflictResponse?["data"] as? [String: Any]
        #expect((conflictData?["accepted"] as? [String])?.isEmpty == true)
        #expect(conflictData?["conflicts"] as? [String] == ["toggleDraw", "toggleLive"])

        let goodID = harness.send("shortcuts.set", ["bindings": [
            "toggleLive": "Command+Shift+M", "emergencyStop": "Command+Escape",
        ]])
        let good = await harness.response(goodID)
        let goodData = good?["data"] as? [String: Any]
        #expect((goodData?["accepted"] as? [String])?.contains("toggleLive") == true)
        #expect((goodData?["conflicts"] as? [String])?.isEmpty == true)

        let invalid = await harness.response(harness.send("shortcuts.set", ["bindings": ["toggleLive": "M"]]))
        #expect(invalid?["ok"] as? Bool == false)
        #expect(((invalid?["error"] as? [String: Any])?["code"] as? String) == "invalid_params")
        harness.host.unregisterShortcuts()
    }

    @Test func invalidVersionAndOversizedLineDoNotCrash() async {
        let harness = BridgeHarness()
        harness.bridge.feedForTesting(Data("{\"v\":2,\"kind\":\"event\",\"seq\":1,\"name\":\"ready\",\"data\":{}}\n".utf8))
        let big = Data(repeating: UInt8(ascii: "a"), count: 262_145) + Data([0x0A])
        harness.bridge.feedForTesting(big)
        // Still responsive afterwards.
        let state = await harness.response(harness.send("state.get"))
        #expect(state?["ok"] as? Bool == true)
    }
}

// MARK: - fake WebSocket server

private let fakeServerScript = #"""
import asyncio
import json
import pathlib
import sys

import websockets

log_path = pathlib.Path(sys.argv[1])
port_path = pathlib.Path(sys.argv[2])
server_ref = {"server": None}


def log(obj):
    with log_path.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(obj, ensure_ascii=False) + "\n")


async def handler(ws):
    try:
        async for raw in ws:
            try:
                obj = json.loads(raw)
            except Exception:
                continue
            log(obj)
            kind = obj.get("type")
            if kind == "session.create":
                sid = "s_test0001"
                await ws.send(json.dumps({
                    "type": "session.created", "id": obj.get("id"), "session": sid, "ts": 0,
                    "data": {
                        "session": sid, "provider": "fake", "wake_supported": False,
                        "selectable_wake_model": False, "editable_wake_word": False,
                    },
                }))
                await ws.send(json.dumps({
                    "type": "task.updated", "session": sid, "ts": 0,
                    "data": {"task_id": "task-1", "title": "合成任务", "state": "active", "notes": []},
                }))
                await ws.send(json.dumps({
                    "type": "say", "session": sid, "ts": 0,
                    "data": {"text": "合成回复", "input_source": "text"},
                }))
            elif kind == "input.text.append":
                # Close after the first submit, and stop accepting new connections:
                # the client ends up disconnected (reconnect attempts fail).
                await ws.close()
                srv = server_ref["server"]
                if srv is not None:
                    srv.close()
                break
    except Exception as exc:  # pragma: no cover - diagnostics only
        log({"server_error": str(exc)})


async def main():
    server = await websockets.serve(handler, "127.0.0.1", 0)
    server_ref["server"] = server
    port = server.sockets[0].getsockname()[1]
    port_path.write_text(str(port))
    await asyncio.Future()


asyncio.run(main())
"""#

private final class FakeWebSocketServer {
    let process: Process
    let port: Int
    let logURL: URL
    let directory: URL
    private var stderrHandle: FileHandle?

    init(process: Process, port: Int, logURL: URL, directory: URL, stderrHandle: FileHandle?) {
        self.process = process
        self.port = port
        self.logURL = logURL
        self.directory = directory
        self.stderrHandle = stderrHandle
    }

    static func start() async throws -> FakeWebSocketServer {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("miniskydive-fake-ws-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let scriptURL = directory.appendingPathComponent("fake_ws_server.py")
        try fakeServerScript.write(to: scriptURL, atomically: true, encoding: .utf8)
        let logURL = directory.appendingPathComponent("received.jsonl")
        let portURL = directory.appendingPathComponent("port.txt")
        let stderrURL = directory.appendingPathComponent("stderr.txt")
        FileManager.default.createFile(atPath: stderrURL.path, contents: nil)
        let stderrHandle = try FileHandle(forWritingTo: stderrURL)

        let process = Process()
        process.executableURL = repoRoot.appendingPathComponent(".venv/bin/python")
        process.arguments = [scriptURL.path, logURL.path, portURL.path]
        process.standardOutput = FileHandle.nullDevice
        process.standardError = stderrHandle
        try process.run()

        let deadline = Date().addingTimeInterval(10)
        while Date() < deadline {
            if let text = try? String(contentsOf: portURL, encoding: .utf8),
               let port = Int(text.trimmingCharacters(in: .whitespacesAndNewlines)) {
                return FakeWebSocketServer(process: process, port: port, logURL: logURL,
                                           directory: directory, stderrHandle: stderrHandle)
            }
            if !process.isRunning { break }
            try await Task.sleep(for: .milliseconds(25))
        }
        let stderr = (try? String(contentsOf: stderrURL, encoding: .utf8)) ?? ""
        process.terminate()
        throw NSError(domain: "FakeWebSocketServer", code: 1,
                      userInfo: [NSLocalizedDescriptionKey: "python fake server did not start: \(stderr)"])
    }

    func logged() -> [[String: Any]] {
        guard let text = try? String(contentsOf: logURL, encoding: .utf8) else { return [] }
        return text.split(separator: "\n").compactMap {
            (try? JSONSerialization.jsonObject(with: Data($0.utf8))) as? [String: Any]
        }
    }

    func waitForLogged(type: String, timeout: TimeInterval = 5) async -> [String: Any]? {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if let found = logged().first(where: { ($0["type"] as? String) == type }) { return found }
            try? await Task.sleep(for: .milliseconds(10))
        }
        return nil
    }

    func stop() {
        if process.isRunning { process.terminate() }
        process.waitUntilExit()
        try? stderrHandle?.close()
    }
}

@MainActor
struct ControlBridgeSessionIntegrationTests {
    @Test func fakeServerHandshakeSubmitDisconnectAndStop() async throws {
        let server = try await FakeWebSocketServer.start()
        defer { server.stop() }

        let harness = BridgeHarness()
        let openID = harness.send("session.open", [
            "endpoint": "ws://127.0.0.1:\(server.port)/v1/session",
            "mode": "drive",
            "live": false,
            "excludedPids": [4243],
            "companionHost": "none",
        ])
        let opened = await harness.response(openID, timeout: 10)
        #expect(opened?["ok"] as? Bool == true, "session.open response: \(String(describing: opened))")
        #expect((opened?["data"] as? [String: Any])?["session"] as? String == "s_test0001")
        #expect((opened?["data"] as? [String: Any])?["driveMode"] as? Bool == true)
        let muted = await harness.response(harness.send("live.set", ["on": false]))
        #expect(muted?["ok"] as? Bool == true)
        let initial = await harness.response(harness.send("state.get"))
        #expect((initial?["data"] as? [String: Any])?["stopped"] as? Bool == false)
        #expect((initial?["data"] as? [String: Any])?["driveMode"] as? Bool == true)

        // Server pushes task.updated and say after session.created.
        let taskEvent = await harness.event("task.updated")
        #expect((taskEvent?["data"] as? [String: Any])?["taskId"] as? String == "task-1")
        #expect(taskEvent?["session"] as? String == "s_test0001")
        let reply = await harness.event("reply.received")
        #expect((reply?["data"] as? [String: Any])?["text"] as? String == "合成回复")

        let activate = await harness.response(harness.send("task.activate", ["taskId": "task-1"]))
        #expect(activate?["ok"] as? Bool == true)
        let badActivate = await harness.response(harness.send("task.activate", ["taskId": "missing"]))
        #expect(badActivate?["ok"] as? Bool == false)

        let submitID = harness.send("text.submit", ["text": "合成文本"])
        let submit = await harness.response(submitID)
        #expect(submit?["ok"] as? Bool == true)
        #expect((submit?["data"] as? [String: Any])?["accepted"] as? Bool == true)
        let sent = await server.waitForLogged(type: "input.text.append")
        #expect((sent?["data"] as? [String: Any])?["text"] as? String == "合成文本")

        // The server closes after answering -> connection.changed unreachable.
        let unreachable = await harness.event("connection.changed", timeout: 5) { line in
            (line["data"] as? [String: Any])?["status"] as? String == "unreachable"
        }
        #expect(unreachable != nil)

        // T7: a dropped connection resets to stopped and drops drive permission.
        let afterBreak = await harness.response(harness.send("state.get"))
        #expect((afterBreak?["data"] as? [String: Any])?["stopped"] as? Bool == true)
        #expect((afterBreak?["data"] as? [String: Any])?["driveMode"] as? Bool == false)

        let afterDisconnect = await harness.response(harness.send("text.submit", ["text": "断连后"]))
        #expect(afterDisconnect?["ok"] as? Bool == false)
        #expect(((afterDisconnect?["error"] as? [String: Any])?["code"] as? String) == "session_not_open")

        let stopped = await harness.response(harness.send("session.stop", ["reason": "user_stop"]))
        #expect(stopped?["ok"] as? Bool == true)
        let state = await harness.response(harness.send("state.get"))
        #expect((state?["data"] as? [String: Any])?["stopped"] as? Bool == true)
    }
}

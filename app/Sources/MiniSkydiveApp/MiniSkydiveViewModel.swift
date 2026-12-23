import AppKit
import ApplicationServices
import AVFoundation
import Combine
import CoreGraphics
import Foundation
import MiniSkydiveKit
import SwiftUI

/// Central `@MainActor` state store driving the Floating Bar, Menu Bar, Settings, History,
/// OverlayController, BrainLauncher, and SkydiveSessionClient.
@MainActor
final class MiniSkydiveViewModel: ObservableObject {
    private let defaults = UserDefaults.standard
    private let llmKeyAccount = "vision_llm_api_key"
    private let asrKeyAccount = "remote_asr_api_key"

    let brainLauncher = BrainLauncher()
    let session: SkydiveSessionClient
    let overlay = OverlayController()
    let hotkeys = GlobalHotkeyMonitor()

    // Connection & live runtime state
    @Published var connection: ConnectionStatus = .offline
    @Published var connectionNote: String? = nil
    @Published var phase: AgentPhase = .idle
    @Published var phaseLabel: String = "Listening"
    @Published var phaseDetail: String? = nil
    let speech = WakeSpeech()
    @Published private(set) var wakeWord = UserDefaults.standard.string(forKey: "ms.wakeWord") ?? SkydiveSessionClient.defaultWakeWord
    @Published private(set) var wakeModel = UserDefaults.standard.string(forKey: "ms.wakeModel") ?? "int8"
    @Published var wakeModelDraft = "int8"
    @Published var wakeWordDraft = ""
    @Published private(set) var savingWakeWord = false
    @Published var wakeWordError: String?

    func saveWakeWord() {
        guard !savingWakeWord, connection == .connected else { return }
        let word = wakeWordDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard word.range(of: "^[一-鿿]{2,12}$", options: .regularExpression) != nil else {
            wakeWordError = "Enter 2–12 Chinese characters with no spaces or punctuation."
            return
        }
        wakeWordError = nil
        savingWakeWord = true
        session.updateWakeWord(word, model: wakeModelDraft)
    }

    @Published var readVoiceReplies = UserDefaults.standard.object(forKey: "ms.readVoiceReplies") as? Bool ?? true {
        didSet { defaults.set(readVoiceReplies, forKey: "ms.readVoiceReplies") }
    }
    @Published var readTextReplies = UserDefaults.standard.bool(forKey: "ms.readTextReplies") {
        didSet { defaults.set(readTextReplies, forKey: "ms.readTextReplies") }
    }

    @Published var wakeMode = UserDefaults.standard.bool(forKey: "ms.wakeMode") {
        didSet {
            defaults.set(wakeMode, forKey: "ms.wakeMode")
            speech.stop()
            session.wakeMode = wakeMode
            isSpeaking = false
            if liveEnabled && connection == .connected { session.setLive(true) }
        }
    }
    @Published var liveEnabled: Bool = true
    @Published var isSpeaking: Bool = false
    @Published var micLevel: Float = 0
    @Published var draftText: String = ""
    @Published var bubble: LiveBubble? = nil
    @Published var tasks: [TaskRecord] = []
    @Published var activeTask: TaskRecord? = nil

    // Persisted configuration
    @Published var brainWSURL: String {
        didSet { defaults.set(brainWSURL, forKey: "ms.brainWSURL") }
    }
    @Published var driveMode: Bool {
        didSet {
            defaults.set(driveMode, forKey: "ms.driveMode")
            session.setDriveMode(driveMode)
            refreshPermissions()
        }
    }
    @Published var letModelSeeOwnWindow: Bool {
        didSet {
            defaults.set(letModelSeeOwnWindow, forKey: "ms.seeOwnWindow")
            session.setIncludeOwnWindows(letModelSeeOwnWindow)
            overlay.setVisibleToCapture(letModelSeeOwnWindow)
        }
    }
    @Published var routeRepliesToCaptions: Bool {
        didSet {
            defaults.set(routeRepliesToCaptions, forKey: "ms.routeCaptions")
            overlay.model.routeRepliesToCaptions = routeRepliesToCaptions
        }
    }
    @Published var virtualCursorEnabled: Bool {
        didSet {
            defaults.set(virtualCursorEnabled, forKey: "ms.virtualCursor")
            overlay.virtualCursorEnabled = virtualCursorEnabled
            if !virtualCursorEnabled {
                overlay.hideVirtualCursor()
            }
        }
    }

    // Vision LLM / Realtime API + ASR API config
    @Published var llmDialect: String = "deepseek" // "deepseek" (HTTP VLM) | "openai_realtime" | "gemini_live"
    @Published var llmBaseURL: String = ""
    @Published var llmModel: String = ""
    @Published var llmTokenInput: String = ""
    @Published var hasSavedLLMToken: Bool = false

    @Published var localASRModel = "FunAudioLLM/SenseVoiceSmall"
    @Published var asrMode: String = "local" // "local" | "http"
    @Published var asrEndpoint: String = "https://api.siliconflow.cn/v1/audio/transcriptions"
    @Published var asrModel: String = "FunAudioLLM/SenseVoiceSmall"
    @Published var asrTokenInput: String = ""
    @Published var hasSavedASRToken: Bool = false

    @Published var configBanner: String? = nil
    @Published var isSavingConfig: Bool = false

    // Multi-device target (macOS Desktop vs Android Phone via ADB)
    @Published var deviceTarget: String = "auto"
    @Published var adbSerial: String = ""
    @Published var adbDevices: [String] = []

    // macOS Permissions snapshot
    @Published var hasScreenPermission: Bool = false
    @Published var hasAccessibilityPermission: Bool = false
    @Published var hasMicPermission: Bool = false
    @Published var micAuthStatus: AVAuthorizationStatus = .notDetermined
    @Published var screenCaptureBlocked: Bool = false
    @Published var micCaptureBlocked: Bool = false
    @Published var micSilentWarning: Bool = false
    @Published var accessibilityBlocked: Bool = false
    @Published var permissionBannerDismissed: Bool = false

    private var bubbleDismissWork: DispatchWorkItem?
    private var permissionTimer: Timer?
    private var lastScreenRetryAt: Date = .distantPast
    private var cancellables = Set<AnyCancellable>()
    var onToggleBarRequested: (() -> Void)?

    init() {
        let savedWS = defaults.string(forKey: "ms.brainWSURL") ?? MiniSkydiveConstants.defaultBrainWSURL
        self.brainWSURL = savedWS
        self.driveMode = defaults.object(forKey: "ms.driveMode") == nil ? true : defaults.bool(forKey: "ms.driveMode")
        self.letModelSeeOwnWindow = defaults.bool(forKey: "ms.seeOwnWindow")
        self.routeRepliesToCaptions = defaults.bool(forKey: "ms.routeCaptions")
        self.virtualCursorEnabled = defaults.object(forKey: "ms.virtualCursor") == nil ? true : defaults.bool(forKey: "ms.virtualCursor")
        self.llmDialect = defaults.string(forKey: "ms.saved.llmDialect") ?? "deepseek"
        self.llmBaseURL = defaults.string(forKey: "ms.saved.llmBaseURL") ?? ""
        self.llmModel = defaults.string(forKey: "ms.saved.llmModel") ?? ""
        self.asrMode = defaults.string(forKey: "ms.saved.asrMode") ?? "local"
        self.asrEndpoint = defaults.string(forKey: "ms.saved.asrEndpoint") ?? "https://api.siliconflow.cn/v1/audio/transcriptions"
        self.asrModel = defaults.string(forKey: "ms.saved.asrModel") ?? "FunAudioLLM/SenseVoiceSmall"
        self.hasSavedLLMToken = KeychainStore.load(account: llmKeyAccount) != nil
        self.hasSavedASRToken = KeychainStore.load(account: asrKeyAccount) != nil

        let url = URL(string: savedWS) ?? URL(string: MiniSkydiveConstants.defaultBrainWSURL)!
        self.session = SkydiveSessionClient(wsURL: url)
        localASRModel = defaults.string(forKey: "ms.saved.localASRModel") ?? localASRModel
        if asrMode == "local" {
            if asrModel == "Qwen/Qwen3-ASR-0.6B" { localASRModel = asrModel }
            asrModel = defaults.string(forKey: "ms.saved.remoteASRModel") ?? asrModel
        }
        self.session.delegate = self
        speech.backendURL = { [weak self] in self?.backendHTTPBase }
        speech.playbackChanged = { [weak mic = session.micCapture] playing in
            mic?.setSpeechPlaying(playing)
        }
        self.session.wakeMode = wakeMode
        self.session.wakeModel = wakeModel
        self.wakeModelDraft = wakeModel
        self.session.wakeWord = wakeWord
        self.wakeWordDraft = wakeWord

        overlay.model.routeRepliesToCaptions = routeRepliesToCaptions
        overlay.virtualCursorEnabled = virtualCursorEnabled
        overlay.model.objectWillChange
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _ in self?.objectWillChange.send() }
            .store(in: &cancellables)

        NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)
            .merge(with: NotificationCenter.default.publisher(for: NSWindow.didBecomeKeyNotification))
            .sink { [weak self] _ in
                Task { @MainActor [weak self] in
                    self?.pollPermissionsAndRecover()
                }
            }
            .store(in: &cancellables)

        wireHotkeys()
        refreshPermissions()
    }

    var parsedWSURL: URL {
        URL(string: brainWSURL.trimmingCharacters(in: .whitespacesAndNewlines))
            ?? URL(string: MiniSkydiveConstants.defaultBrainWSURL)!
    }

    func startApp() {
        overlay.install()
        overlay.setVisibleToCapture(letModelSeeOwnWindow)
        hotkeys.start()
        refreshPermissions()
        proactivelyRequestMicIfNeeded()
        proactivelyRequestAccessibilityIfNeeded()
        startPermissionWatchdog()
        bootAndConnect()
    }

    private func proactivelyRequestAccessibilityIfNeeded() {
        guard driveMode, !AXIsProcessTrusted(), !defaults.bool(forKey: "ms.promptedAccessibilityOnce") else { return }
        defaults.set(true, forKey: "ms.promptedAccessibilityOnce")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.9) { [weak self] in
            guard let self, self.driveMode, !AXIsProcessTrusted() else { return }
            let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
            _ = AXIsProcessTrustedWithOptions(opts)
            self.refreshPermissions()
        }
    }

    /// On fresh macOS installs (`LSUIElement = true`), proactively activate and trigger the native
    /// Microphone TCC prompt immediately instead of waiting for backend WebSocket handshake.
    private func proactivelyRequestMicIfNeeded() {
        guard liveEnabled, AVCaptureDevice.authorizationStatus(for: .audio) == .notDetermined else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { [weak self] in
            guard let self else { return }
            guard AVCaptureDevice.authorizationStatus(for: .audio) == .notDetermined else {
                self.refreshPermissions()
                return
            }
            NSApp.activate(ignoringOtherApps: true)
            AVCaptureDevice.requestAccess(for: .audio) { [weak self] granted in
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    self.refreshPermissions()
                    if granted && self.liveEnabled && self.connection == .connected && !self.session.micCapture.isRunning {
                        self.session.micCapture.start()
                    }
                }
            }
        }
    }

    func shutdown() {
        permissionTimer?.invalidate()
        permissionTimer = nil
        hotkeys.stop()
        session.disconnect()
        brainLauncher.stopIfOwned()
    }

    func bootAndConnect() {
        let wsURL = parsedWSURL
        session.updateEndpoint(wsURL)
        connection = .connecting
        connectionNote = "Starting local runtime..."

        var env: [String: String] = [:]
        if let savedDialect = defaults.string(forKey: "ms.saved.llmDialect"), !savedDialect.isEmpty {
            env["SKYDIVE_DS_DIALECT"] = savedDialect
        }
        if let savedURL = defaults.string(forKey: "ms.saved.llmBaseURL"), !savedURL.isEmpty {
            env["SKYDIVE_API_BASE_URL"] = savedURL
        }
        if let savedModel = defaults.string(forKey: "ms.saved.llmModel"), !savedModel.isEmpty {
            env["SKYDIVE_MODEL"] = savedModel
        }
        if let savedASRMode = defaults.string(forKey: "ms.saved.asrMode"), !savedASRMode.isEmpty {
            env["SKYDIVE_ASR_MODE"] = savedASRMode
        }
        if let savedASREndpoint = defaults.string(forKey: "ms.saved.asrEndpoint"), !savedASREndpoint.isEmpty {
            env["SKYDIVE_ASR_URL"] = savedASREndpoint
        }
        if let savedASRModel = defaults.string(forKey: "ms.saved.asrModel"), !savedASRModel.isEmpty {
            env["SKYDIVE_ASR_MODEL"] = savedASRModel
        }
        if let llmTok = KeychainStore.load(account: llmKeyAccount) {
            let cleanTok = Self.sanitizeASCIIIdentifier(llmTok)
            if !cleanTok.isEmpty {
                env["SKYDIVE_API_TOKEN"] = cleanTok
            }
        }
        if let asrTok = KeychainStore.load(account: asrKeyAccount) {
            let cleanAsrTok = Self.sanitizeASCIIIdentifier(asrTok)
            if !cleanAsrTok.isEmpty {
                env["SKYDIVE_ASR_TOKEN"] = cleanAsrTok
            }
        }

        Task {
            let outcome = await brainLauncher.ensureRunning(
                wsURL: wsURL,
                extraEnv: env,
                onProgress: { [weak self] msg in
                    Task { @MainActor in self?.connectionNote = msg }
                }
            )
            switch outcome {
            case .alreadyRunning, .started:
                self.connectionNote = nil
                await self.syncConfigFromBackend()
                self.session.connect(
                    liveOn: self.liveEnabled,
                    driveMode: self.driveMode,
                    includeOwnWindows: self.letModelSeeOwnWindow
                )
            case .failed(let msg):
                self.connection = .unreachable
                self.connectionNote = msg
            }
        }
    }

    func syncConfigFromBackend() async {
        Task { await syncDeviceFromBackend(scanADB: false) }
        guard let cfg = await SkydiveSessionClient.fetchRuntimeConfig(wsURL: parsedWSURL) else { return }
        llmDialect = cfg.llmDialect
        llmBaseURL = cfg.llmBaseURL
        llmModel = cfg.llmModel
        hasSavedLLMToken = cfg.llmHasToken || (KeychainStore.load(account: llmKeyAccount) != nil)
        virtualCursorEnabled = cfg.virtualCursor
        asrMode = cfg.asrMode
        asrEndpoint = cfg.asrEndpoint
        if asrMode == "local" {
            localASRModel = cfg.asrModel == "Qwen/Qwen3-ASR-0.6B" ? cfg.asrModel : "FunAudioLLM/SenseVoiceSmall"
        } else {
            asrModel = cfg.asrModel
        }
        hasSavedASRToken = cfg.asrHasToken || (KeychainStore.load(account: asrKeyAccount) != nil)
        session.screenCapture.updateCaptureQuality(maxEdge: cfg.captureMaxEdge, jpegQuality: cfg.captureJpegQuality)
    }

    private var backendHTTPBase: URL {
        var comps = URLComponents(url: parsedWSURL, resolvingAgainstBaseURL: false) ?? URLComponents()
        comps.scheme = (comps.scheme == "wss") ? "https" : "http"
        comps.path = ""
        comps.query = nil
        return comps.url ?? URL(string: "http://127.0.0.1:8790")!
    }

    func syncDeviceFromBackend(scanADB: Bool = false) async {
        var comps = URLComponents(url: backendHTTPBase.appendingPathComponent("v1/device"), resolvingAgainstBaseURL: false)
        if scanADB {
            comps?.queryItems = [URLQueryItem(name: "scan_adb", value: "1")]
        }
        guard let url = comps?.url,
              let (data, resp) = try? await URLSession.shared.data(from: url),
              (resp as? HTTPURLResponse)?.statusCode == 200,
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return }
        let rawTarget = (obj["configured_target"] as? String) ?? "auto"
        self.deviceTarget = (rawTarget == "android") ? "android" : "auto"
        self.adbSerial = (obj["adb_serial"] as? String) ?? ""
        if let devs = obj["adb_devices"] as? [[String: Any]] {
            self.adbDevices = devs.compactMap { $0["serial"] as? String }
        }
    }

    func applyDeviceTarget(target: String? = nil, serial: String? = nil) {
        let chosenTarget = target ?? deviceTarget
        let chosenSerial = serial ?? adbSerial
        deviceTarget = chosenTarget
        adbSerial = chosenSerial
        let url = backendHTTPBase.appendingPathComponent("v1/device")
        Task {
            var req = URLRequest(url: url)
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            let body: [String: Any] = ["device_target": chosenTarget, "adb_serial": chosenSerial]
            req.httpBody = try? JSONSerialization.data(withJSONObject: body)
            _ = try? await URLSession.shared.data(for: req)
            await syncDeviceFromBackend(scanADB: chosenTarget == "android")
        }
    }

    func openPhoneConsole() {
        let url = backendHTTPBase.appendingPathComponent("console")
        NSWorkspace.shared.open(url)
    }

    private static func sanitizeASCIIIdentifier(_ raw: String) -> String {
        let dashChars: Set<Character> = ["\u{2010}", "\u{2011}", "\u{2012}", "\u{2013}", "\u{2014}", "\u{2015}", "\u{2212}", "\u{FE58}", "\u{FE63}", "\u{FF0D}"]
        var normalized = String(raw.map { dashChars.contains($0) ? "-" : $0 })
        normalized = normalized.replacingOccurrences(of: "：", with: ":").replacingOccurrences(of: "／", with: "/")
        // Strip whitespace, zero-width chars, and stray macOS Option-key characters (e.g. Option+S -> 'ß' \xdf)
        let scalars = normalized.unicodeScalars.filter { $0.value >= 0x21 && $0.value <= 0x7E }
        return String(String.UnicodeScalarView(scalars))
    }

    func applyConfig(clearLLMToken: Bool = false, clearASRToken: Bool = false) {
        llmBaseURL = Self.sanitizeASCIIIdentifier(llmBaseURL)
        llmModel = Self.sanitizeASCIIIdentifier(llmModel)
        asrEndpoint = Self.sanitizeASCIIIdentifier(asrEndpoint)
        asrModel = Self.sanitizeASCIIIdentifier(asrModel)
        let newLLMTok = Self.sanitizeASCIIIdentifier(llmTokenInput)
        let newASRTok = Self.sanitizeASCIIIdentifier(asrTokenInput)

        if clearLLMToken {
            KeychainStore.delete(account: llmKeyAccount)
            llmTokenInput = ""
            hasSavedLLMToken = false
        } else if !newLLMTok.isEmpty {
            KeychainStore.save(account: llmKeyAccount, secret: newLLMTok)
            llmTokenInput = ""
            hasSavedLLMToken = true
        }

        if clearASRToken {
            KeychainStore.delete(account: asrKeyAccount)
            asrTokenInput = ""
            hasSavedASRToken = false
        } else if !newASRTok.isEmpty {
            KeychainStore.save(account: asrKeyAccount, secret: newASRTok)
            asrTokenInput = ""
            hasSavedASRToken = true
        }

        isSavingConfig = true
        configBanner = nil

        let effectiveLLMTok: String? = clearLLMToken ? nil : (newLLMTok.isEmpty ? nil : newLLMTok)
        let effectiveASRTok: String? = clearASRToken ? nil : (newASRTok.isEmpty ? nil : newASRTok)

        Task {
            let result = await SkydiveSessionClient.postRuntimeConfig(
                wsURL: parsedWSURL,
                llmDialect: llmDialect,
                llmBaseURL: llmBaseURL,
                llmModel: llmModel,
                llmToken: effectiveLLMTok,
                clearLLMToken: clearLLMToken,
                virtualCursor: virtualCursorEnabled,
                asrMode: asrMode,
                asrEndpoint: asrEndpoint,
                asrModel: asrMode == "local" ? localASRModel : asrModel,
                asrToken: effectiveASRTok,
                clearASRToken: clearASRToken
            )
            self.isSavingConfig = false
            switch result {
            case .success(let updated):
                self.llmDialect = updated.llmDialect
                self.llmBaseURL = updated.llmBaseURL
                self.llmModel = updated.llmModel
                self.virtualCursorEnabled = updated.virtualCursor
                self.asrMode = updated.asrMode
                self.asrEndpoint = updated.asrEndpoint
                if updated.asrMode != "local" { self.asrModel = updated.asrModel }
                self.defaults.set(self.localASRModel, forKey: "ms.saved.localASRModel")
                self.defaults.set(self.asrModel, forKey: "ms.saved.remoteASRModel")
                self.hasSavedLLMToken = updated.llmHasToken
                self.hasSavedASRToken = updated.asrHasToken
                self.defaults.set(updated.llmDialect, forKey: "ms.saved.llmDialect")
                self.defaults.set(updated.llmBaseURL, forKey: "ms.saved.llmBaseURL")
                self.defaults.set(updated.llmModel, forKey: "ms.saved.llmModel")
                self.defaults.set(updated.asrMode, forKey: "ms.saved.asrMode")
                self.defaults.set(updated.asrEndpoint, forKey: "ms.saved.asrEndpoint")
                self.defaults.set(updated.asrModel, forKey: "ms.saved.asrModel")
                self.configBanner = "Saved & applied"
            case .failure(let err):
                self.configBanner = "Backend save failed: \(err.localizedDescription)"
            }
        }
    }

    func toggleLive() {
        setLive(!liveEnabled)
    }

    func setLive(_ enabled: Bool) {
        liveEnabled = enabled
        session.setLive(enabled)
        if !enabled {
            speech.stop()
            isSpeaking = false
            micLevel = 0
        }
    }

    func submitDraft() {
        let text = draftText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        draftText = ""
        speech.stop()
        session.sendText(text)
    }

    func stopCurrentTask(scope: String = "user") {
        speech.stop()
        session.sendStop(scope: scope)
        if scope == "escape" {
            liveEnabled = false
            isSpeaking = false
        }
    }

    func dismissBubble() {
        bubbleDismissWork?.cancel()
        bubble = nil
    }

    func rerunTask(_ task: TaskRecord) {
        speech.stop()
        session.sendTaskAction("task.activate", taskId: task.id)
    }

    func dismissTask(_ task: TaskRecord) {
        session.sendTaskAction("task.dismiss", taskId: task.id)
        if activeTask?.id == task.id {
            activeTask = nil
        }
    }

    func clearCompletedTasks() {
        tasks.removeAll { !$0.isActive }
    }

    func refreshPermissions() {
        hasScreenPermission = CGPreflightScreenCaptureAccess()
        hasAccessibilityPermission = AXIsProcessTrusted()
        micAuthStatus = AVCaptureDevice.authorizationStatus(for: .audio)
        hasMicPermission = (micAuthStatus == .authorized)
        screenCaptureBlocked = !hasScreenPermission || session.screenCapture.permissionDenied
        micCaptureBlocked = liveEnabled && !hasMicPermission
        micSilentWarning = liveEnabled && hasMicPermission && session.micCapture.isDeliveringZeroSilence
        accessibilityBlocked = driveMode && !hasAccessibilityPermission
        if !screenCaptureBlocked && !micCaptureBlocked && !micSilentWarning && !accessibilityBlocked {
            permissionBannerDismissed = false
        }
    }

    func dismissPermissionBanner() {
        permissionBannerDismissed = true
    }

    func retryMicCapture() {
        session.micCapture.stop()
        if liveEnabled && hasMicPermission {
            session.micCapture.start()
        }
        refreshPermissions()
    }

    private func startPermissionWatchdog() {
        permissionTimer?.invalidate()
        permissionTimer = Timer.scheduledTimer(withTimeInterval: 2.5, repeats: true) { [weak self] _ in
            Task { @MainActor in
                self?.pollPermissionsAndRecover()
            }
        }
    }

    private func pollPermissionsAndRecover() {
        refreshPermissions()
        guard connection == .connected else { return }

        // Only auto-start ScreenCaptureKit when preflight says authorized AND it did not already fail with TCC -3801,
        // so macOS never repeatedly pops the system Screen Recording modal while the user is opening System Settings.
        if hasScreenPermission && !session.screenCapture.permissionDenied && !session.screenCapture.isCapturing &&
            Date().timeIntervalSince(lastScreenRetryAt) >= 4.0 {
            lastScreenRetryAt = Date()
            Task {
                await session.retryScreenCaptureIfNeeded()
                await MainActor.run { self.refreshPermissions() }
            }
        }
        if liveEnabled && hasMicPermission && !session.micCapture.isRunning && !session.micCapture.isRestarting {
            session.micCapture.start()
        }
    }

    func relaunchApp() {
        let bundlePath = Bundle.main.bundleURL.path
        shutdown()
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/bin/sh")
        proc.arguments = ["-c", "sleep 0.65 && /usr/bin/open -n \"$1\"", "--", bundlePath]
        try? proc.run()
        NSApp.terminate(nil)
    }

    func requestScreenPermission() {
        CGRequestScreenCaptureAccess()
        openPrivacyPane("Privacy_ScreenCapture")
    }

    func requestAccessibilityPermission() {
        let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
        _ = AXIsProcessTrustedWithOptions(opts)
        openPrivacyPane("Privacy_Accessibility")
    }

    func requestMicPermission() {
        let status = AVCaptureDevice.authorizationStatus(for: .audio)
        switch status {
        case .notDetermined:
            // Activate first so macOS presents the native TCC prompt cleanly without System Settings covering it.
            NSApp.activate(ignoringOtherApps: true)
            AVCaptureDevice.requestAccess(for: .audio) { [weak self] granted in
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    self.refreshPermissions()
                    if granted && self.liveEnabled && self.connection == .connected {
                        self.session.micCapture.start()
                    } else if !granted {
                        self.openPrivacyPane("Privacy_Microphone")
                    }
                }
            }
        case .denied, .restricted:
            openPrivacyPane("Privacy_Microphone")
        case .authorized:
            retryMicCapture()
        @unknown default:
            openPrivacyPane("Privacy_Microphone")
        }
    }

    func openSoundInputSettings() {
        if let url = URL(string: "x-apple.systempreferences:com.apple.Sound-Settings.extension") {
            NSWorkspace.shared.open(url)
        }
    }

    private func openPrivacyPane(_ anchor: String) {
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?\(anchor)") {
            NSWorkspace.shared.open(url)
        }
    }

    private func wireHotkeys() {
        hotkeys.onToggleVoiceMute = { [weak self] in
            Task { @MainActor in self?.toggleLive() }
        }
        hotkeys.onToggleFloatingBar = { [weak self] in
            Task { @MainActor in self?.onToggleBarRequested?() }
        }
        hotkeys.onToggleDrawMode = { [weak self] in
            Task { @MainActor in self?.overlay.toggleDrawMode() }
        }
        hotkeys.onEscapePressed = { [weak self] isDouble in
            Task { @MainActor in
                guard let self else { return }
                if self.overlay.handlesEscape && !isDouble {
                    self.overlay.clearInk()
                }
                if self.activeTask != nil || self.phase == .working || isDouble {
                    self.stopCurrentTask(scope: isDouble ? "escape" : "user")
                }
            }
        }
    }

    private func presentBubble(_ newBubble: LiveBubble, autoDismissAfter seconds: Double?) {
        bubbleDismissWork?.cancel()
        bubble = newBubble
        if let seconds {
            let work = DispatchWorkItem { [weak self] in
                if self?.bubble?.id == newBubble.id {
                    self?.bubble = nil
                }
            }
            bubbleDismissWork = work
            DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: work)
        }
    }
}

// MARK: - SkydiveSessionDelegate

extension MiniSkydiveViewModel: SkydiveSessionDelegate {
    nonisolated func sessionDidChangeConnection(_ status: ConnectionStatus, detail: String?) {
        Task { @MainActor in
            self.connection = status
            if status != .connected {
                self.speech.stop()
                self.speech.resetPrefix()
                self.savingWakeWord = false
            }
            self.connectionNote = (status == .connected) ? nil : detail
            if status == .connected {
                await self.syncConfigFromBackend()
            }
        }
    }

    nonisolated func sessionDidUpdatePhase(_ phase: AgentPhase, label: String, detail: String?) {
        Task { @MainActor in
            self.phase = phase
            self.phaseLabel = detail?.isEmpty == false ? detail! : label
            self.phaseDetail = detail
        }
    }

    nonisolated func sessionDidChangeLiveState(_ on: Bool, provider: String?) {
        Task { @MainActor in
            self.liveEnabled = on
            if !on {
                self.speech.stop()
                self.isSpeaking = false
                self.micLevel = 0
            }
        }
    }

    nonisolated func sessionDidUpdateVoiceActivity(speaking: Bool) {
        Task { @MainActor in
            self.isSpeaking = speaking
            if speaking && self.speech.busy { self.speech.stop() }
        }
    }

    nonisolated func sessionDidReceiveTranscript(_ text: String, final: Bool) {
        Task { @MainActor in
            // Some realtime providers only report transcripts, without a speech-start event.
            if self.speech.busy { self.speech.stop() }
            let useCaption = self.routeRepliesToCaptions && text.count <= 140
            if useCaption {
                self.overlay.showCaption(text, ttlMs: final ? 4500 : nil, isTranscript: true)
            }
            self.presentBubble(
                LiveBubble(text: text, isTranscript: true, isFinal: final, usesScreenCaption: useCaption),
                autoDismissAfter: final ? 5.0 : nil
            )
        }
    }

    nonisolated func sessionDidUpdateWakeWord(_ word: String?, model: String?, error: String?) {
        Task { @MainActor in
            self.savingWakeWord = false
            self.wakeWordError = error
            guard let word, let model, error == nil else { return }
            self.defaults.set(model, forKey: "ms.wakeModel")
            self.session.wakeModel = model
            self.wakeModel = model
            self.wakeModelDraft = model
            self.defaults.set(word, forKey: "ms.wakeWord")
            self.session.wakeWord = word
            self.wakeWord = word
            self.wakeWordDraft = word
        }
    }

    nonisolated func sessionDidWake(_ text: String, token: String) {
        Task { @MainActor in
            guard self.wakeMode, self.liveEnabled else { return }
            self.presentBubble(LiveBubble(text: text, isTranscript: false, isFinal: true, usesScreenCaption: false),
                               autoDismissAfter: 1.5)
            self.speech.stop()
            self.speech.speak(text) { [weak session = self.session] in session?.wakeReady(token) }
        }
    }

    nonisolated func sessionDidReceiveReplyPrefix(_ text: String, source: ReplySource) {
        Task { @MainActor in
            if text.isEmpty {
                self.speech.resetPrefix()
            } else if !self.isSpeaking && source.shouldRead(voice: self.readVoiceReplies,
                                                             text: self.readTextReplies, live: self.liveEnabled) {
                self.speech.appendPrefix(text)
            }
        }
    }

    nonisolated func sessionDidReceiveReply(_ text: String, source: ReplySource) {
        Task { @MainActor in
            if !self.isSpeaking && source.shouldRead(voice: self.readVoiceReplies,
                                                     text: self.readTextReplies, live: self.liveEnabled) {
                self.speech.completeReply(text)
            }
            let useCaption = self.routeRepliesToCaptions && text.count <= 180
            if useCaption {
                self.overlay.showCaption(text, ttlMs: 8000, isTranscript: false)
            }
            self.presentBubble(
                LiveBubble(text: text, isTranscript: false, isFinal: true, usesScreenCaption: useCaption),
                autoDismissAfter: text.count > 160 ? nil : 12.0
            )
        }
    }

    nonisolated func sessionDidReceiveInk(_ instruction: InkDrawInstruction) {
        Task { @MainActor in
            self.overlay.applyInk(instruction)
        }
    }

    nonisolated func sessionDidUpdateTask(_ task: TaskRecord) {
        Task { @MainActor in
            if let idx = self.tasks.firstIndex(where: { $0.id == task.id }) {
                self.tasks[idx] = task
            } else {
                self.tasks.insert(task, at: 0)
                if self.tasks.count > 60 {
                    self.tasks.removeLast(self.tasks.count - 60)
                }
            }
            if task.isActive {
                self.activeTask = task
            } else if self.activeTask?.id == task.id {
                self.activeTask = nil
            }
        }
    }

    nonisolated func sessionDidExecuteClick(atDisplayPoint point: CGPoint) {
        Task { @MainActor in
            self.overlay.showClickRipple(atDisplayPoint: point)
        }
    }

    nonisolated func sessionDidMoveVirtualCursor(atDisplayPoint point: CGPoint, verb: String) {
        Task { @MainActor in
            self.overlay.showVirtualCursor(atDisplayPoint: point, verb: verb)
        }
    }

    nonisolated func sessionDidUpdateMicLevel(_ level: Float) {
        Task { @MainActor in
            self.micLevel = level
        }
    }

    nonisolated func sessionDidReceiveError(code: String, message: String) {
        Task { @MainActor in
            self.refreshPermissions()
            if code == "screen" || code == "mic" {
                // Keep the compact permission strip visible rather than spamming transient toast bubbles
                return
            }
            let cleanMsg = message.trimmingCharacters(in: .whitespacesAndNewlines)
            self.presentBubble(
                LiveBubble(text: cleanMsg.isEmpty ? "Request failed" : cleanMsg, isTranscript: false, isFinal: true, usesScreenCaption: false),
                autoDismissAfter: 9.0
            )
        }
    }
}

/// Only open the command window after the matching wake prompt finishes.
@MainActor
final class WakeSpeech: NSObject, ObservableObject, AVSpeechSynthesizerDelegate {
    private static let keyAccount = "cosyvoice_api_key"
    private static var savedEngine: String {
        UserDefaults.standard.string(forKey: "ms.speech.engine")
            ?? (UserDefaults.standard.bool(forKey: "ms.cosy.enabled") ? "cloud" : "system")
    }
    @Published var engine = WakeSpeech.savedEngine
    var backendURL: (() -> URL?)?
    private lazy var localOutput = CosyVoice.Output(sampleRate: 24000)
    private weak var activeOutput: CosyVoice.Output?
    private var prefix = ""
    private var input: AsyncStream<String>.Continuation?

    func appendPrefix(_ text: String) {
        guard text.hasPrefix(prefix) else { return }
        if prefix.isEmpty {
            guard !busy, ["kokoro", "qwen3-tts"].contains(Self.savedEngine) else { return }
            let (stream, continuation) = AsyncStream<String>.makeStream()
            input = continuation
            queue.append((text, nil))
            playNext(stream: stream)
        }
        input?.yield(String(text.dropFirst(prefix.count)))
        prefix = text
    }

    func completeReply(_ text: String) {
        guard !prefix.isEmpty, text.hasPrefix(prefix) else {
            resetPrefix()
            speak(text)
            return
        }
        // An interrupted prefix consumes its final event without restarting speech.
        input?.yield(String(text.dropFirst(prefix.count)))
        input?.finish()
        if input != nil && !queue.isEmpty { queue[0].text = text }
        input = nil
        prefix = ""
    }

    func resetPrefix() {
        if input != nil { stop() }
        prefix = ""
    }
    @Published var model = UserDefaults.standard.string(forKey: "ms.cosy.model") ?? CosyVoice().model
    @Published var voice = UserDefaults.standard.string(forKey: "ms.cosy.voice") ?? CosyVoice().voice
    struct LocalSettings: Codable {
        var voice: String
        var pitch = 1.0
        var rate = 1.0

        static func saved(_ engine: String) -> Self {
            if let data = UserDefaults.standard.data(forKey: "ms.speech." + engine),
               let settings = try? JSONDecoder().decode(Self.self, from: data) {
                return settings
            }
            return Self(voice: engine == "kokoro" ? "47" : "Vivian")
        }
    }

    @Published var kokoro = LocalSettings.saved("kokoro")
    @Published var qwen = LocalSettings.saved("qwen3-tts")
    @Published var localVoice = UserDefaults.standard.string(forKey: "ms.speech.localVoice") ?? ""
    @Published var pitch = UserDefaults.standard.object(forKey: "ms.speech.pitch") as? Double ?? 1.0
    @Published var rate = UserDefaults.standard.object(forKey: "ms.speech.rate") as? Double ?? 1.0
    let localVoices = AVSpeechSynthesisVoice.speechVoices()
        .filter { $0.language.hasPrefix("zh") }
        .sorted { $0.name < $1.name }
    @Published var workspace = UserDefaults.standard.string(forKey: "ms.cosy.workspace") ?? ""
    @Published var keyInput = ""
    @Published private(set) var hasSavedKey = KeychainStore.load(account: WakeSpeech.keyAccount) != nil

    func applySettings() {
        let defaults = UserDefaults.standard
        defaults.set(try? JSONEncoder().encode(kokoro), forKey: "ms.speech.kokoro")
        defaults.set(try? JSONEncoder().encode(qwen), forKey: "ms.speech.qwen3-tts")
        defaults.set(localVoice, forKey: "ms.speech.localVoice")
        defaults.set(pitch, forKey: "ms.speech.pitch")
        defaults.set(rate, forKey: "ms.speech.rate")
        defaults.set(engine, forKey: "ms.speech.engine")
        defaults.set(model, forKey: "ms.cosy.model")
        defaults.set(voice, forKey: "ms.cosy.voice")
        defaults.set(workspace, forKey: "ms.cosy.workspace")
        if !keyInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            KeychainStore.save(account: Self.keyAccount, secret: keyInput)
            hasSavedKey = KeychainStore.load(account: Self.keyAccount) != nil
        }
        keyInput = ""
        error = nil
    }

    func clearKey() {
        KeychainStore.delete(account: Self.keyAccount)
        hasSavedKey = false
        keyInput = ""
        error = nil
    }

    func preview() {
        guard !busy else { return }
        queue.append(("你好，我是 MiniSkydive，很高兴为你服务。", nil))
        playNext(preview: true)
    }

    @Published private(set) var error: String?
    var playbackChanged: ((Bool) -> Void)?
    private var playing = false {
        didSet { if oldValue != playing { playbackChanged?(playing) } }
    }
    @Published private(set) var busy = false
    private lazy var cloudOutput = CosyVoice.Output()
    private let synth = AVSpeechSynthesizer()
    private var current: AVSpeechUtterance?
    private var task: Task<Void, Never>?
    private var queue: [(text: String, completion: (() -> Void)?)] = []

    func speak(_ text: String, completion: (() -> Void)? = nil) {
        queue.append((text, completion))
        if !busy { playNext() }
    }

    private func playNext(preview: Bool = false, stream: AsyncStream<String>? = nil) {
        guard let item = queue.first else { busy = false; return }
        busy = true
        error = nil
        let defaults = UserDefaults.standard
        let engine = preview ? self.engine : Self.savedEngine
        let pitch = preview ? self.pitch : defaults.object(forKey: "ms.speech.pitch") as? Double ?? 1.0
        let rate = preview ? self.rate : defaults.object(forKey: "ms.speech.rate") as? Double ?? 1.0
        let localVoice = preview ? self.localVoice : defaults.string(forKey: "ms.speech.localVoice") ?? ""
        if engine == "kokoro" || engine == "qwen3-tts" {
            let settings = preview ? (engine == "kokoro" ? kokoro : qwen) : LocalSettings.saved(engine)
            let channel = CosyVoice(voice: settings.voice, pitch: settings.pitch, rate: settings.rate)
            activeOutput = localOutput
            let chunks = stream ?? AsyncStream { continuation in
                continuation.yield(item.text)
                continuation.finish()
            }
            task = Task {
                do {
                    guard let url = backendURL?() else { throw URLError(.cannotConnectToHost) }
                    try await channel.playLocal(chunks, base: url, model: engine,
                                                   isPrompt: item.completion != nil, output: localOutput) {
                        self.playing = true
                    }
                    guard !Task.isCancelled else { return }
                    finish()
                } catch {
                    guard !Task.isCancelled else { return }
                    self.error = "Local synthesis failed. Check the backend and model download."
                    if playing {
                        // Do not replay the beginning after a mid-stream failure.
                        input?.finish()
                        input = nil
                        finish()
                    } else if input != nil {
                        // Wait for the final say event before falling back.
                        input?.finish()
                        input = nil
                        prefix = ""
                        finish()
                    } else {
                        playLocal(queue.first?.text ?? item.text, voice: localVoice, pitch: pitch, rate: rate)
                    }
                }
            }
            return
        }
        guard engine == "cloud" else { playLocal(item.text, voice: localVoice, pitch: pitch, rate: rate); return }
        let env = ProcessInfo.processInfo.environment
        let secret = [preview ? keyInput : nil, KeychainStore.load(account: Self.keyAccount), env["COSYVOICE_API_KEY"], env["DASHSCOPE_API_KEY"]]
            .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .first { !$0.isEmpty }
        guard let secret else {
            error = "Missing Bailian API key — using system speech instead."
            playLocal(item.text, voice: localVoice, pitch: pitch, rate: rate)
            return
        }
        let model = preview ? self.model : defaults.string(forKey: "ms.cosy.model") ?? CosyVoice().model
        let voice = preview ? self.voice : defaults.string(forKey: "ms.cosy.voice") ?? CosyVoice().voice
        let workspace = preview ? self.workspace : defaults.string(forKey: "ms.cosy.workspace") ?? ""
        let channel = CosyVoice(model: model.trimmingCharacters(in: .whitespacesAndNewlines),
                                voice: voice.trimmingCharacters(in: .whitespacesAndNewlines), pitch: pitch, rate: rate)
        activeOutput = cloudOutput
        let space = workspace.isEmpty ? env["DASHSCOPE_WORKSPACE"] ?? "" : workspace
        task = Task {
            do {
                try await channel.play(item.text, key: secret, workspace: space,
                                       isPrompt: item.completion != nil, output: cloudOutput) {
                    self.playing = true
                }
                guard !Task.isCancelled else { return }
                finish()
            } catch {
                guard !Task.isCancelled else { return }
                self.error = "CosyVoice: \(error.localizedDescription) — using system speech instead."
                playLocal(item.text, voice: localVoice, pitch: pitch, rate: rate)
            }
        }
    }

    private func playLocal(_ text: String, voice: String, pitch: Double, rate: Double) {
        let utterance = AVSpeechUtterance(string: text)
        utterance.voice = localVoices.first { $0.identifier == voice } ?? AVSpeechSynthesisVoice(language: "zh-CN")
        utterance.rate = min(AVSpeechUtteranceMaximumSpeechRate, AVSpeechUtteranceDefaultSpeechRate * Float(rate))
        utterance.pitchMultiplier = Float(pitch)
        current = utterance
        synth.delegate = self
        playing = true
        synth.speak(utterance)
    }

    private func finish() {
        activeOutput = nil
        playing = false
        current = nil
        task = nil
        let item = queue.removeFirst()
        item.completion?()
        playNext()
    }

    func stop() {
        task?.cancel()
        task = nil
        queue.removeAll()
        busy = false
        current = nil
        input?.finish()
        input = nil
        activeOutput?.stop()
        activeOutput = nil
        synth.stopSpeaking(at: .immediate)
        playing = false
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
        // Release the raw-mic gate after system audio interruptions too.
        Task { @MainActor in
            guard self.current === utterance else { return }
            self.finish()
        }
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        Task { @MainActor in
            guard self.current === utterance else { return }
            self.finish()
        }
    }
}

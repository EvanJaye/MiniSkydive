import AppKit
import MiniSkydiveKit
import SwiftUI

struct SettingsWindowView: View {
    @ObservedObject var vm: MiniSkydiveViewModel
    @AppStorage(AppLanguage.defaultsKey) private var appLanguageRaw = AppLanguage.system.rawValue

    enum SectionTab: String, CaseIterable, Identifiable {
        case api, general, permissions, shortcuts

        var id: String { rawValue }

        var title: String {
            switch self {
            case .api: return "API & Model"
            case .general: return "General"
            case .permissions: return "Permissions"
            case .shortcuts: return "Shortcuts"
            }
        }

        var icon: (String, Color) {
            switch self {
            case .api: return ("key.horizontal.fill", MSDesign.sky)
            case .general: return ("gearshape.fill", .gray)
            case .permissions: return ("lock.fill", MSDesign.emerald)
            case .shortcuts: return ("command", .gray)
            }
        }
    }

    @State private var selectedTab: SectionTab? = .api

    private var localizer: AppLocalizer {
        AppLocalizer(language: AppLanguage.resolved(AppLanguage(rawValue: appLanguageRaw) ?? .system))
    }

    private var languageSelection: Binding<AppLanguage> {
        Binding(
            get: { AppLanguage(rawValue: appLanguageRaw) ?? .system },
            set: { appLanguageRaw = $0.rawValue }
        )
    }

    var body: some View {
        let l10n = localizer
        NavigationSplitView {
            List(SectionTab.allCases, selection: $selectedTab) { tab in
                Label {
                    Text(l10n.text(tab.title)).font(.system(size: 13))
                } icon: {
                    Image(systemName: tab.icon.0)
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(.white)
                        .frame(width: 20, height: 20)
                        .background(RoundedRectangle(cornerRadius: 5).fill(tab.icon.1.opacity(0.85)))
                }
                .tag(tab)
            }
            .navigationSplitViewColumnWidth(170)
        } detail: {
            Group {
                switch selectedTab ?? .api {
                case .api: apiTab
                case .general: generalTab
                case .permissions: permissionsTab
                case .shortcuts: ShortcutSettings(monitor: vm.hotkeys)
                }
            }
            .formStyle(.grouped)
            .toggleStyle(IndigoSwitchStyle())
        }
        .tint(MSDesign.indigo)
        .frame(width: 680, height: 500)
        .environment(\.appLocalizer, l10n)
        .background(WindowTitleSetter(title: l10n.text("MiniSkydive Settings")))
        .onAppear {
            vm.refreshPermissions()
            Task { await vm.syncConfigFromBackend() }
        }
    }

    private var apiTab: some View {
        let l10n = localizer
        return Form {
            Section(l10n.text("Vision Reasoning LLM & Realtime API")) {
                let isHTTP = ["deepseek", "dashscope", "openai", "qwen4"].contains(vm.llmDialect)
                Picker(l10n.text("Protocol"), selection: $vm.llmDialect) {
                    Text("HTTP VLM").tag("deepseek")
                    Text("DashScope").tag("dashscope")
                    Text("OpenAI Realtime").tag("openai_realtime")
                    Text("Gemini Live").tag("gemini_live")
                }
                .pickerStyle(.segmented)
                TextField(isHTTP ? l10n.text("API Base URL") : l10n.text("Realtime WebSocket URL (optional)"), text: $vm.llmBaseURL)
                    .font(.system(.body, design: .monospaced))
                TextField(isHTTP ? l10n.text("Vision Model") : l10n.text("Realtime Model ID"), text: $vm.llmModel)
                    .font(.system(.body, design: .monospaced))
                HStack {
                    SecureField(
                        vm.hasSavedLLMToken ? l10n.text("Saved (enter to replace)") : l10n.text("API Key (sk-...)"),
                        text: $vm.llmTokenInput
                    )
                    .font(.system(.body, design: .monospaced))
                    if vm.hasSavedLLMToken {
                        Button(l10n.text("Clear")) { vm.applyConfig(clearLLMToken: true) }
                    }
                }
            }

            Section(l10n.text("Speech Recognition")) {
                Picker(l10n.text("Engine"), selection: $vm.asrMode) {
                    Text(l10n.text("Local")).tag("local")
                    Text(l10n.text("Custom API")).tag("http")
                }
                .pickerStyle(.segmented)

                if vm.asrMode == "local" {
                    Picker(l10n.text("ASR Model"), selection: $vm.localASRModel) {
                        Text("SenseVoice-Small INT8").tag("FunAudioLLM/SenseVoiceSmall")
                        Text("Qwen3-ASR 0.6B INT8").tag("Qwen/Qwen3-ASR-0.6B")
                    }
                    Text(l10n.text(vm.localASRModel == "Qwen/Qwen3-ASR-0.6B"
                        ? "Downloads on first use. Works offline once cached."
                        : "On-device speech recognition — works offline with no API key required."))
                        .font(.callout)
                        .foregroundStyle(.secondary)
                } else {
                    TextField(l10n.text("ASR Endpoint"), text: $vm.asrEndpoint)
                        .font(.system(.body, design: .monospaced))
                    TextField(l10n.text("ASR Model"), text: $vm.asrModel)
                        .font(.system(.body, design: .monospaced))
                    HStack {
                        SecureField(
                            vm.hasSavedASRToken ? l10n.text("Saved (enter to replace)") : l10n.text("API Key"),
                            text: $vm.asrTokenInput
                        )
                        .font(.system(.body, design: .monospaced))
                        if vm.hasSavedASRToken {
                            Button(l10n.text("Clear")) { vm.applyConfig(clearASRToken: true) }
                        }
                    }
                }
            }

            SpeechSettings(speech: vm.speech)

            Section {
                HStack {
                    if let banner = vm.configBanner {
                        Text(l10n.configBanner(banner))
                            .foregroundStyle(banner.hasPrefix("Saved") ? .green : .red)
                    }
                    Spacer()
                    Button(vm.isSavingConfig ? l10n.text("Applying…") : l10n.text("Save & Apply")) {
                        vm.speech.applySettings()
                        vm.applyConfig()
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(vm.isSavingConfig)
                }
            }
        }
    }

    private var generalTab: some View {
        let l10n = localizer
        return Form {
            Section(l10n.text("Language")) {
                Picker(l10n.text("Interface language"), selection: languageSelection) {
                    Text(l10n.text("System")).tag(AppLanguage.system)
                    Text("简体中文").tag(AppLanguage.simplifiedChinese)
                    Text("English").tag(AppLanguage.english)
                }
                .pickerStyle(.segmented)
                Text(l10n.text("Changes take effect immediately."))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            Section(l10n.text("Voice interaction")) {
                Picker(l10n.text("Voice mode"), selection: $vm.wakeMode) {
                    Text(l10n.text("Live")).tag(false)
                    Text(l10n.text("Wake")).tag(true)
                }
                .pickerStyle(.segmented)
                if vm.wakeMode {
                    Picker(l10n.text("Wake model"), selection: $vm.wakeModelDraft) {
                        Text("Zipformer INT8").tag("int8")
                        Text("Zipformer FP32").tag("fp32")
                    }
                    .pickerStyle(.segmented)
                    .disabled(vm.savingWakeWord)
                    .onChange(of: vm.wakeModelDraft) { _, _ in vm.wakeWordError = nil }
                    HStack {
                        TextField(l10n.text("Wake word"), text: $vm.wakeWordDraft, prompt: Text(l10n.text("2–12 Chinese characters")))
                            .onSubmit { vm.saveWakeWord() }
                            .onChange(of: vm.wakeWordDraft) { _, _ in vm.wakeWordError = nil }
                        Button(l10n.text("Restore Default")) { vm.wakeWordDraft = SkydiveSessionClient.defaultWakeWord }
                            .disabled(vm.wakeWordDraft == SkydiveSessionClient.defaultWakeWord)
                        Button(vm.savingWakeWord ? l10n.text("Saving…") : l10n.text("Save")) { vm.saveWakeWord() }
                            .disabled((vm.wakeWordDraft == vm.wakeWord && vm.wakeModelDraft == vm.wakeModel) || vm.connection != .connected)
                    }
                    .disabled(vm.savingWakeWord)
                    if let error = vm.wakeWordError {
                        Text(l10n.serverMessage(error)).font(.caption).foregroundStyle(.red)
                    } else if vm.connection != .connected {
                        Text(l10n.text("Connect to the backend to save wake settings.")).font(.caption).foregroundStyle(.secondary)
                    }
                    Text(l10n.format("Current wake word: “%@”. With HTTP VLM, say your command after hearing “我在” (I'm here). When woken again you can say “停止” (stop) or “继续” (continue).", vm.wakeWord))
                        .font(.caption).foregroundStyle(.secondary)
                } else {
                    Text(l10n.text("Listen continuously for voice commands and screen changes."))
                        .font(.caption).foregroundStyle(.secondary)
                }
            }
            Section(l10n.text("Voice Output")) {
                Toggle(l10n.text("Read replies to voice input"), isOn: $vm.readVoiceReplies)
                Toggle(l10n.text("Read replies to typed input"), isOn: $vm.readTextReplies)
            }
            Section(l10n.text("Runtime Connection")) {
                TextField(l10n.text("Backend WebSocket URL"), text: $vm.brainWSURL)
                    .font(.system(.body, design: .monospaced))
                HStack {
                    Text(l10n.format("Status: %@", l10n.connectionStatus(vm.connection)))
                        .foregroundStyle(.secondary)
                    Spacer()
                    Button(l10n.text("Reconnect")) { vm.bootAndConnect() }
                }
            }

            Section(l10n.text("Control Target (Desktop & Phone)")) {
                Picker(l10n.text("Target Device"), selection: Binding(
                    get: { vm.deviceTarget },
                    set: { vm.applyDeviceTarget(target: $0) }
                )) {
                    Text(l10n.text("macOS Desktop")).tag("auto")
                    Text(l10n.text("Android Phone (ADB)")).tag("android")
                }
                .pickerStyle(.segmented)

                if vm.deviceTarget == "android" {
                    HStack {
                        TextField(l10n.text("ADB Serial (blank = auto first USB/Wi-Fi phone)"), text: $vm.adbSerial)
                            .font(.system(.body, design: .monospaced))
                            .onSubmit { vm.applyDeviceTarget() }
                        Button(l10n.text("Refresh ADB")) {
                            Task { await vm.syncDeviceFromBackend(scanADB: true) }
                        }
                        Button(l10n.text("Open Live Phone Mirror")) {
                            vm.openPhoneConsole()
                        }
                        .buttonStyle(.borderedProminent)
                    }
                    if !vm.adbDevices.isEmpty {
                        Text(l10n.format("Detected ADB devices: %@", vm.adbDevices.joined(separator: ", ")))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    } else {
                        Text(l10n.text("Connect an Android phone with USB Debugging enabled (or `adb connect <ip>:5555`). Speak into your Mac mic to control the phone."))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
            }

            Section(l10n.text("Behavior")) {
                Toggle(l10n.text("Allow desktop control (Drive mode)"), isOn: $vm.driveMode)
                Toggle(l10n.text("Show virtual AI cursor overlay"), isOn: $vm.virtualCursorEnabled)
                Toggle(l10n.text("Route short replies & transcripts to bottom captions"), isOn: $vm.routeRepliesToCaptions)
                Toggle(l10n.text("Let model see MiniSkydive's own windows"), isOn: $vm.letModelSeeOwnWindow)
            }
        }
    }

    private var permissionsTab: some View {
        let l10n = localizer
        return Form {
            Section(l10n.text("macOS Privacy & Security")) {
                permissionRow(
                    title: l10n.text("Screen Recording"),
                    detail: l10n.text("Required for live vision context and proactive screen watch."),
                    granted: vm.hasScreenPermission,
                    action: { vm.requestScreenPermission() }
                )
                permissionRow(
                    title: l10n.text("Accessibility"),
                    detail: l10n.text("Required to click, type, scroll, and execute shortcuts on macOS."),
                    granted: vm.hasAccessibilityPermission,
                    action: { vm.requestAccessibilityPermission() }
                )
                permissionRow(
                    title: l10n.text("Microphone"),
                    detail: l10n.text("Required for 7×24 real-time streaming voice input."),
                    granted: vm.hasMicPermission,
                    action: { vm.requestMicPermission() }
                )
            }

            Section {
                HStack(spacing: 12) {
                    Button(l10n.text("Refresh Status")) {
                        vm.refreshPermissions()
                    }
                    Button(l10n.text("Relaunch App")) {
                        vm.relaunchApp()
                    }
                }
                Text(l10n.text("Tip: After replacing MiniSkydive with a newer build, if a switch in System Settings already shows ON but isn't recognized, select MiniSkydive, click '−' to remove it, then '+' to re-add it."))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
    }

    private func permissionRow(title: String, detail: String, granted: Bool, action: @escaping () -> Void) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.headline)
                Text(detail).font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            if granted {
                Label(localizer.text("Granted"), systemImage: "checkmark.circle.fill")
                    .foregroundStyle(.green)
            } else {
                Button(localizer.text("Grant…"), action: action)
                    .buttonStyle(.borderedProminent)
            }
        }
    }
}

/// Keeps the hosting window's title in sync when the interface language changes.
private struct WindowTitleSetter: NSViewRepresentable {
    let title: String

    func makeNSView(context: Context) -> NSView {
        let view = NSView()
        DispatchQueue.main.async { view.window?.title = title }
        return view
    }

    func updateNSView(_ nsView: NSView, context: Context) {
        guard nsView.window?.title != title else { return }
        DispatchQueue.main.async {
            if nsView.window?.title != title {
                nsView.window?.title = title
            }
        }
    }
}

private struct ShortcutSettings: View {
    @ObservedObject var monitor: GlobalHotkeyMonitor
    @Environment(\.appLocalizer) private var l10n

    var body: some View {
        Form {
            Section {
                row(.toggleBar, l10n.text("Floating bar"), "menubar.rectangle")
                row(.toggleVoice, l10n.text("Live voice"), "mic")
                row(.toggleDraw, l10n.text("Draw on screen"), "pencil.tip")
            } header: {
                HStack {
                    Text(l10n.text("Global Shortcuts"))
                    Spacer()
                    Button(l10n.text("Restore Defaults")) { monitor.restoreDefaults() }
                        .buttonStyle(.link)
                }
            } footer: {
                if let message = monitor.message {
                    Label(l10n.hotkeyMessage(message), systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
                } else {
                    Text(monitor.recording == nil
                         ? l10n.text("Click a shortcut to change it. Changes apply immediately.")
                         : l10n.text("Press a key with ⌃ Control, ⌥ Option or ⌘ Command. Esc cancels."))
                }
            }
            Section(l10n.text("Safety Controls · Fixed")) {
                LabeledContent(l10n.text("Clear ink or stop the task"), value: "Esc")
                LabeledContent(l10n.text("Pause voice and screen watch"), value: "Esc × 2")
            }
        }
        .onDisappear { monitor.cancelRecording() }
        .onReceive(NotificationCenter.default.publisher(for: NSWindow.didResignKeyNotification)) { _ in
            monitor.cancelRecording()
        }
    }

    private func row(_ action: HotkeyAction, _ title: String, _ icon: String) -> some View {
        let active = monitor.recording == action
        return HStack {
            Image(systemName: icon)
                .foregroundStyle(MSDesign.indigo)
                .frame(width: 22)
            Text(title)
            Spacer()
            Button {
                if active { monitor.cancelRecording() }
                else { monitor.beginRecording(action) }
            } label: {
                Text(active ? l10n.text("Press keys…") : monitor.label(action))
                    .font(.system(.body, design: .monospaced).weight(.medium))
                    .frame(minWidth: 100)
                    .padding(.vertical, 5)
                    .foregroundStyle(active ? .white : .primary)
                    .background(active ? MSDesign.indigo : Color.primary.opacity(0.07),
                                in: RoundedRectangle(cornerRadius: 6))
            }
            .buttonStyle(.plain)
            .accessibilityLabel(l10n.format("Change %@ shortcut", title))
            .accessibilityValue(monitor.label(action))
        }
        .padding(.vertical, 3)
    }
}

private struct SpeechSettings: View {
    @ObservedObject var speech: WakeSpeech
    @Environment(\.appLocalizer) private var l10n

    // Speaker IDs follow the voices.bin order in the pinned Kokoro snapshot.
    private static let kokoroVoices = [
        "af_alloy", "af_aoede", "af_bella", "af_heart", "af_jessica", "af_kore", "af_nicole",
        "af_nova", "af_river", "af_sarah", "af_sky", "am_adam", "am_echo", "am_eric", "am_fenrir",
        "am_liam", "am_michael", "am_onyx", "am_puck", "am_santa", "bf_alice", "bf_emma",
        "bf_isabella", "bf_lily", "bm_daniel", "bm_fable", "bm_george", "bm_lewis", "ef_dora",
        "em_alex", "ff_siwis", "hf_alpha", "hf_beta", "hm_omega", "hm_psi", "if_sara", "im_nicola",
        "jf_alpha", "jf_gongitsune", "jf_nezumi", "jf_tebukuro", "jm_kumo", "pf_dora", "pm_alex",
        "pm_santa", "zf_xiaobei", "zf_xiaoni", "zf_xiaoxiao", "zf_xiaoyi", "zm_yunjian", "zm_yunxi",
        "zm_yunxia", "zm_yunyang", "em_santa"
    ]
    private static let qwenVoices = ["Vivian", "Serena", "Uncle_Fu", "Ryan", "Aiden", "Ono_Anna", "Sohee", "Eric", "Dylan"]

    private func speechSlider(_ title: String, value: Binding<Double>) -> some View {
        HStack {
            Slider(value: value, in: 0.5...2, step: 0.05) {
                Text(title)
            }
            Text(String(format: "%.2f×", value.wrappedValue)).monospacedDigit()
            Button(l10n.text("Restore Default")) { value.wrappedValue = 1 }
                .disabled(value.wrappedValue == 1)
        }
    }

    var body: some View {
        Section(l10n.text("Speech Synthesis")) {
            Picker(l10n.text("Engine"), selection: $speech.engine) {
                Text("macOS").tag("system")
                Text("Kokoro-82M · " + l10n.text("Local")).tag("kokoro")
                Text("Qwen3-TTS 0.6B · " + l10n.text("Local")).tag("qwen3-tts")
                Text(l10n.text("Aliyun CosyVoice")).tag("cloud")
            }

            if speech.engine == "cloud" {
                TextField(l10n.text("TTS Model"), text: $speech.model)
                    .font(.system(.body, design: .monospaced))
                HStack {
                    TextField(l10n.text("Voice ID"), text: $speech.voice)
                        .font(.system(.body, design: .monospaced))
                    if speech.model.trimmingCharacters(in: .whitespacesAndNewlines) == "cosyvoice-v3-flash" {
                        Menu(l10n.text("Voice presets")) {
                            Button("龙安洋 · longanyang") { speech.voice = "longanyang" }
                            Button("龙安欢 · longanhuan_v3") { speech.voice = "longanhuan_v3" }
                            Button("龙安燃 · longanran_v3") { speech.voice = "longanran_v3" }
                            Button("龙书 · longshu_v3") { speech.voice = "longshu_v3" }
                            Button("龙硕 · longshuo_v3") { speech.voice = "longshuo_v3" }
                            Button("Bella · loongbella_v3") { speech.voice = "loongbella_v3" }
                        }
                        .fixedSize()
                    }
                }
                TextField(l10n.text("Workspace ID (optional)"), text: $speech.workspace)
                    .font(.system(.body, design: .monospaced))
                HStack {
                    SecureField(speech.hasSavedKey ? l10n.text("Saved (enter to replace)") : l10n.text("API Key"),
                                text: $speech.keyInput)
                        .font(.system(.body, design: .monospaced))
                    if speech.hasSavedKey {
                        Button(l10n.text("Clear")) { speech.clearKey() }
                    }
                }
                Text(l10n.text("Preview text, wake prompts and spoken replies are sent to Aliyun (Beijing) for duplex streaming."))
                    .font(.callout).foregroundStyle(.secondary)
                if let error = speech.error {
                    Text(l10n.speechError(error)).font(.caption).foregroundStyle(.red)
                }
            } else if speech.engine == "system" {
                Picker(l10n.text("Voice"), selection: $speech.localVoice) {
                    Text(l10n.text("System")).tag("")
                    ForEach(speech.localVoices, id: \.identifier) { voice in
                        Text("\(voice.name) · \(voice.language)").tag(voice.identifier)
                    }
                }
                Text(l10n.text("On-device speech synthesis — works offline with no API key required."))
                    .font(.callout).foregroundStyle(.secondary)
            } else {
                let settings = speech.engine == "kokoro" ? $speech.kokoro : $speech.qwen
                Picker(l10n.text("Voice"), selection: settings.voice) {
                    if speech.engine == "kokoro" {
                        ForEach(45...52, id: \.self) { i in
                            Text(Self.kokoroVoices[i]).tag(String(i))
                        }
                        Divider()
                        ForEach(Array(0...44) + [53], id: \.self) { i in
                            Text(Self.kokoroVoices[i]).tag(String(i))
                        }
                    } else {
                        ForEach(Self.qwenVoices, id: \.self) { name in
                            Text(name.replacingOccurrences(of: "_", with: " ")).tag(name)
                        }
                    }
                }
                speechSlider(l10n.text("Pitch"), value: settings.pitch)
                speechSlider(l10n.text("Speech rate"), value: settings.rate)
                Text(l10n.text("Downloads on first use. Works offline once cached."))
                    .font(.callout).foregroundStyle(.secondary)
                if let error = speech.error {
                    Text(l10n.text(error)).font(.caption).foregroundStyle(.red)
                }
            }
            if speech.engine == "system" || speech.engine == "cloud" {
                speechSlider(l10n.text("Pitch"), value: $speech.pitch)
                speechSlider(l10n.text("Speech rate"), value: $speech.rate)
            }
            Button(l10n.text("Preview")) { speech.preview() }
                .disabled(speech.busy)
        }
    }
}

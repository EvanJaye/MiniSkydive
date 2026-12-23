import AppKit
import MiniSkydiveKit
import SwiftUI

struct SettingsWindowView: View {
    @ObservedObject var vm: MiniSkydiveViewModel

    enum SectionTab: String, CaseIterable, Identifiable {
        case api = "API & Model"
        case general = "General"
        case permissions = "Permissions"
        case shortcuts = "Shortcuts"

        var id: String { rawValue }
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

    var body: some View {
        NavigationSplitView {
            List(SectionTab.allCases, selection: $selectedTab) { tab in
                Label {
                    Text(tab.rawValue).font(.system(size: 13))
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
        .onAppear {
            vm.refreshPermissions()
            Task { await vm.syncConfigFromBackend() }
        }
    }

    private var apiTab: some View {
        Form {
            Section("Vision Reasoning LLM & Realtime API") {
                let isHTTP = ["deepseek", "dashscope", "openai", "qwen4"].contains(vm.llmDialect)
                Picker("Protocol", selection: $vm.llmDialect) {
                    Text("HTTP VLM").tag("deepseek")
                    Text("DashScope").tag("dashscope")
                    Text("OpenAI Realtime").tag("openai_realtime")
                    Text("Gemini Live").tag("gemini_live")
                }
                .pickerStyle(.segmented)
                TextField(isHTTP ? "API Base URL" : "Realtime WebSocket URL (optional)", text: $vm.llmBaseURL)
                    .font(.system(.body, design: .monospaced))
                TextField(isHTTP ? "Vision Model" : "Realtime Model ID", text: $vm.llmModel)
                    .font(.system(.body, design: .monospaced))
                HStack {
                    SecureField(
                        vm.hasSavedLLMToken ? "Saved (enter to replace)" : "API Key (sk-...)",
                        text: $vm.llmTokenInput
                    )
                    .font(.system(.body, design: .monospaced))
                    if vm.hasSavedLLMToken {
                        Button("Clear") { vm.applyConfig(clearLLMToken: true) }
                    }
                }
            }

            Section("Speech Recognition") {
                Picker("Engine", selection: $vm.asrMode) {
                    Text("Local").tag("local")
                    Text("Custom API").tag("http")
                }
                .pickerStyle(.segmented)

                if vm.asrMode == "local" {
                    Text("On-device speech recognition — works offline with no API key required.")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                } else {
                    TextField("ASR Endpoint", text: $vm.asrEndpoint)
                        .font(.system(.body, design: .monospaced))
                    TextField("ASR Model", text: $vm.asrModel)
                        .font(.system(.body, design: .monospaced))
                    HStack {
                        SecureField(
                            vm.hasSavedASRToken ? "Saved (enter to replace)" : "API Key",
                            text: $vm.asrTokenInput
                        )
                        .font(.system(.body, design: .monospaced))
                        if vm.hasSavedASRToken {
                            Button("Clear") { vm.applyConfig(clearASRToken: true) }
                        }
                    }
                }
            }

            SpeechSettings(speech: vm.speech)

            Section {
                HStack {
                    if let banner = vm.configBanner {
                        Text(banner)
                            .foregroundStyle(banner.hasPrefix("Saved") ? .green : .red)
                    }
                    Spacer()
                    Button(vm.isSavingConfig ? "Applying…" : "Save & Apply") {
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
        Form {
            Section("Voice interaction") {
                Picker("Voice mode", selection: $vm.wakeMode) {
                    Text("Live").tag(false)
                    Text("Wake").tag(true)
                }
                .pickerStyle(.segmented)
                if vm.wakeMode {
                    HStack {
                        TextField("唤醒词", text: $vm.wakeWordDraft, prompt: Text("2～12 个汉字"))
                            .onSubmit { vm.saveWakeWord() }
                            .onChange(of: vm.wakeWordDraft) { _, _ in vm.wakeWordError = nil }
                        Button("恢复默认") { vm.wakeWordDraft = SkydiveSessionClient.defaultWakeWord }
                            .disabled(vm.wakeWordDraft == SkydiveSessionClient.defaultWakeWord)
                        Button(vm.savingWakeWord ? "保存中…" : "保存") { vm.saveWakeWord() }
                            .disabled(vm.wakeWordDraft == vm.wakeWord || vm.connection != .connected)
                    }
                    .disabled(vm.savingWakeWord)
                    if let error = vm.wakeWordError {
                        Text(error).font(.caption).foregroundStyle(.red)
                    } else if vm.connection != .connected {
                        Text("连接后端后可保存唤醒词。").font(.caption).foregroundStyle(.secondary)
                    }
                    Text("当前唤醒词「\(vm.wakeWord)」。使用 HTTP VLM，听到「我在」后说出指令。再次唤醒可说「停止」或「继续」。")
                        .font(.caption).foregroundStyle(.secondary)
                } else {
                    Text("Listen continuously for voice commands and screen changes.")
                        .font(.caption).foregroundStyle(.secondary)
                }
            }
            Section("Runtime Connection") {
                TextField("Backend WebSocket URL", text: $vm.brainWSURL)
                    .font(.system(.body, design: .monospaced))
                HStack {
                    Text("Status: \(vm.connection.rawValue.capitalized)")
                        .foregroundStyle(.secondary)
                    Spacer()
                    Button("Reconnect") { vm.bootAndConnect() }
                }
            }

            Section("Control Target (Desktop & Phone)") {
                Picker("Target Device", selection: Binding(
                    get: { vm.deviceTarget },
                    set: { vm.applyDeviceTarget(target: $0) }
                )) {
                    Text("macOS Desktop").tag("auto")
                    Text("Android Phone (ADB)").tag("android")
                }
                .pickerStyle(.segmented)

                if vm.deviceTarget == "android" {
                    HStack {
                        TextField("ADB Serial (blank = auto first USB/Wi-Fi phone)", text: $vm.adbSerial)
                            .font(.system(.body, design: .monospaced))
                            .onSubmit { vm.applyDeviceTarget() }
                        Button("Refresh ADB") {
                            Task { await vm.syncDeviceFromBackend(scanADB: true) }
                        }
                        Button("Open Live Phone Mirror") {
                            vm.openPhoneConsole()
                        }
                        .buttonStyle(.borderedProminent)
                    }
                    if !vm.adbDevices.isEmpty {
                        Text("Detected ADB devices: \(vm.adbDevices.joined(separator: ", "))")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    } else {
                        Text("Connect an Android phone with USB Debugging enabled (or `adb connect <ip>:5555`). Speak into your Mac mic to control the phone.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
            }

            Section("Behavior") {
                Toggle("Allow desktop control (Drive mode)", isOn: $vm.driveMode)
                Toggle("Show virtual AI cursor overlay", isOn: $vm.virtualCursorEnabled)
                Toggle("Route short replies & transcripts to bottom captions", isOn: $vm.routeRepliesToCaptions)
                Toggle("Let model see MiniSkydive's own windows", isOn: $vm.letModelSeeOwnWindow)
            }
        }
    }

    private var permissionsTab: some View {
        Form {
            Section("macOS Privacy & Security") {
                permissionRow(
                    title: "Screen Recording",
                    detail: "Required for live vision context and proactive screen watch.",
                    granted: vm.hasScreenPermission,
                    action: { vm.requestScreenPermission() }
                )
                permissionRow(
                    title: "Accessibility",
                    detail: "Required to click, type, scroll, and execute shortcuts on macOS.",
                    granted: vm.hasAccessibilityPermission,
                    action: { vm.requestAccessibilityPermission() }
                )
                permissionRow(
                    title: "Microphone",
                    detail: "Required for 7×24 real-time streaming voice input.",
                    granted: vm.hasMicPermission,
                    action: { vm.requestMicPermission() }
                )
            }

            Section {
                HStack(spacing: 12) {
                    Button("Refresh Status") {
                        vm.refreshPermissions()
                    }
                    Button("Relaunch App") {
                        vm.relaunchApp()
                    }
                }
                Text("Tip: After replacing MiniSkydive with a newer build, if a switch in System Settings already shows ON but isn't recognized, select MiniSkydive, click '−' to remove it, then '+' to re-add it.")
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
                Label("Granted", systemImage: "checkmark.circle.fill")
                    .foregroundStyle(.green)
            } else {
                Button("Grant…", action: action)
                    .buttonStyle(.borderedProminent)
            }
        }
    }
}

private struct ShortcutSettings: View {
    @ObservedObject var monitor: GlobalHotkeyMonitor

    var body: some View {
        Form {
            Section {
                row(.toggleBar, "Floating bar", "menubar.rectangle")
                row(.toggleVoice, "Live voice", "mic")
                row(.toggleDraw, "Draw on screen", "pencil.tip")
            } header: {
                HStack {
                    Text("Global Shortcuts")
                    Spacer()
                    Button("Restore Defaults") { monitor.restoreDefaults() }
                        .buttonStyle(.link)
                }
            } footer: {
                if let message = monitor.message {
                    Label(message, systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
                } else {
                    Text(monitor.recording == nil
                         ? "Click a shortcut to change it. Changes apply immediately."
                         : "Press a key with ⌃ Control, ⌥ Option or ⌘ Command. Esc cancels.")
                }
            }
            Section("Safety Controls · Fixed") {
                LabeledContent("Clear ink or stop the task", value: "Esc")
                LabeledContent("Pause voice and screen watch", value: "Esc × 2")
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
                Text(active ? "Press keys…" : monitor.label(action))
                    .font(.system(.body, design: .monospaced).weight(.medium))
                    .frame(minWidth: 100)
                    .padding(.vertical, 5)
                    .foregroundStyle(active ? .white : .primary)
                    .background(active ? MSDesign.indigo : Color.primary.opacity(0.07),
                                in: RoundedRectangle(cornerRadius: 6))
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Change " + title + " shortcut")
            .accessibilityValue(monitor.label(action))
        }
        .padding(.vertical, 3)
    }
}

private struct SpeechSettings: View {
    @ObservedObject var speech: WakeSpeech

    var body: some View {
        Section("Speech Synthesis (Wake)") {
            Picker("Engine", selection: $speech.cloud) {
                Text("macOS").tag(false)
                Text("Aliyun CosyVoice").tag(true)
            }
            .pickerStyle(.segmented)

            if speech.cloud {
                TextField("TTS Model", text: $speech.model)
                    .font(.system(.body, design: .monospaced))
                TextField("Voice ID", text: $speech.voice)
                    .font(.system(.body, design: .monospaced))
                TextField("Workspace ID (optional)", text: $speech.workspace)
                    .font(.system(.body, design: .monospaced))
                HStack {
                    SecureField(speech.hasSavedKey ? "Saved (enter to replace)" : "API Key",
                                text: $speech.keyInput)
                        .font(.system(.body, design: .monospaced))
                    if speech.hasSavedKey {
                        Button("Clear") { speech.clearKey() }
                    }
                }
                Text("Preview and Wake text are sent to Aliyun (Beijing) for duplex streaming.")
                    .font(.callout).foregroundStyle(.secondary)
                if let error = speech.error {
                    Text(error).font(.caption).foregroundStyle(.red)
                }
            } else {
                Text("On-device speech synthesis — works offline with no API key required.")
                    .font(.callout).foregroundStyle(.secondary)
            }
            Button("Preview") { speech.preview() }
                .disabled(speech.busy)
        }
    }
}

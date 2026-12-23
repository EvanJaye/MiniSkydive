import Foundation
import MiniSkydiveKit
import SwiftUI

/// Lightweight in-app copy table for the macOS Settings window.
///
/// English strings double as lookup keys; every Simplified Chinese translation
/// lives in `chinese`. Anything missing falls back to English rather than an
/// empty label.
struct AppLocalizer: Equatable {
    let language: AppLanguage

    init(language: AppLanguage) {
        self.language = language
    }

    /// Localizer for the language currently stored in UserDefaults.
    static var current: AppLocalizer {
        AppLocalizer(language: AppLanguage.resolved(AppLanguage.stored(in: .standard)))
    }

    var isChinese: Bool { language == .simplifiedChinese }

    /// Translate a canonical English string.
    func text(_ english: String) -> String {
        guard isChinese else { return english }
        return Self.chinese[english] ?? english
    }

    /// Translate a format template and fill in its arguments.
    func format(_ english: String, _ arguments: CVarArg...) -> String {
        String(format: text(english), arguments: arguments)
    }

    /// Localized name of the backend connection state shown in General.
    func connectionStatus(_ status: ConnectionStatus) -> String {
        switch status {
        case .offline: return text("Offline")
        case .connecting: return text("Connecting")
        case .connected: return text("Connected")
        case .unreachable: return text("Unreachable")
        }
    }

    /// The save banner is produced by the view model; the fixed parts are localized
    /// while the backend detail after the prefix is kept verbatim.
    func configBanner(_ banner: String) -> String {
        guard isChinese else { return banner }
        if let direct = Self.chinese[banner] { return direct }
        let prefix = "Backend save failed: "
        if banner.hasPrefix(prefix) {
            return "后端保存失败：" + String(banner.dropFirst(prefix.count))
        }
        return banner
    }

    /// `GlobalHotkeyMonitor` reports English diagnostic strings. Translate the fixed
    /// texts and the two templates that embed a key label.
    func hotkeyMessage(_ message: String) -> String {
        guard isChinese else { return message }
        if let direct = Self.chinese[message] { return direct }
        let unavailable = " is unavailable. Choose another shortcut."
        if message.hasSuffix(unavailable) {
            let subject = message.dropLast(unavailable.count)
            return "\(subject) 不可用，请选择其他快捷键。"
        }
        let cannot = "Cannot register "
        let kept = ". Previous shortcuts kept."
        if message.hasPrefix(cannot), message.hasSuffix(kept) {
            let subject = message.dropFirst(cannot.count).dropLast(kept.count)
            return "无法注册 \(subject)，已保留原快捷键。"
        }
        return message
    }

    /// `WakeSpeech` reports English diagnostic strings, one of them with a dynamic reason.
    func speechError(_ message: String) -> String {
        guard isChinese else { return message }
        if let direct = Self.chinese[message] { return direct }
        let prefix = "CosyVoice: "
        let suffix = " — using system speech instead."
        if message.hasPrefix(prefix), message.hasSuffix(suffix) {
            let detail = message.dropFirst(prefix.count).dropLast(suffix.count)
            return "CosyVoice：\(detail)。已使用系统语音。"
        }
        return message
    }

    /// Messages that may come from the backend in Chinese even when the UI is English.
    func serverMessage(_ message: String) -> String {
        if isChinese {
            // The local validation message is keyed in English; server text stays as-is.
            return Self.chinese[message] ?? message
        }
        return Self.englishFromChinese[message] ?? message
    }

    static let chinese: [String: String] = [
        // Tabs
        "API & Model": "API 与模型",
        "General": "通用",
        "Permissions": "权限",
        "Shortcuts": "快捷键",
        "MiniSkydive Settings": "MiniSkydive 设置",

        // API & Model
        "Vision Reasoning LLM & Realtime API": "视觉推理 LLM 与实时 API",
        "Protocol": "协议",
        "API Base URL": "API 基础 URL",
        "Realtime WebSocket URL (optional)": "实时 WebSocket URL（可选）",
        "Vision Model": "视觉模型",
        "Realtime Model ID": "实时模型 ID",
        "Saved (enter to replace)": "已保存（输入可替换）",
        "API Key (sk-...)": "API Key（sk-...）",
        "Clear": "清除",
        "Speech Recognition": "语音识别",
        "Engine": "引擎",
        "Local": "本地",
        "Custom API": "自定义 API",
        "Downloads on first use. Works offline once cached.": "首次使用需联网下载模型，缓存后可离线使用。",
        "Local synthesis failed. Check the backend and model download.": "本地合成失败，请检查后端和模型下载状态。",
        "On-device speech recognition — works offline with no API key required.": "设备端语音识别 — 可离线使用，无需 API Key。",
        "ASR Endpoint": "ASR 端点",
        "ASR Model": "ASR 模型",
        "API Key": "API Key",
        "Applying…": "正在应用…",
        "Save & Apply": "保存并应用",
        "Saved & applied": "已保存并应用",

        // General
        "Language": "语言",
        "Interface language": "界面语言",
        "System": "跟随系统",
        "Changes take effect immediately.": "更改立即生效。",
        "Voice Output": "语音输出",
        "Read replies to voice input": "自动朗读语音交互回复",
        "Read replies to typed input": "自动朗读文本交互回复",
        "Voice interaction": "语音交互",
        "Voice mode": "语音模式",
        "Live": "实时",
        "Wake": "唤醒",
        "Wake model": "唤醒模型",
        "Wake word": "唤醒词",
        "2–12 Chinese characters": "2～12 个汉字",
        "Restore Default": "恢复默认",
        "Saving…": "保存中…",
        "Save": "保存",
        "Connect to the backend to save wake settings.": "连接后端后可保存唤醒设置。",
        "Current wake word: “%@”. With HTTP VLM, say your command after hearing “我在” (I'm here). When woken again you can say “停止” (stop) or “继续” (continue).": "当前唤醒词「%@」。使用 HTTP VLM，听到「我在」后说出指令。再次唤醒可说「停止」或「继续」。",
        "Listen continuously for voice commands and screen changes.": "持续监听语音指令和屏幕变化。",
        "Runtime Connection": "运行时连接",
        "Backend WebSocket URL": "后端 WebSocket URL",
        "Status: %@": "状态：%@",
        "Offline": "离线",
        "Connecting": "连接中",
        "Connected": "已连接",
        "Unreachable": "无法连接",
        "Reconnect": "重新连接",
        "Control Target (Desktop & Phone)": "控制目标（桌面与手机）",
        "Target Device": "目标设备",
        "macOS Desktop": "macOS 桌面",
        "Android Phone (ADB)": "Android 手机（ADB）",
        "ADB Serial (blank = auto first USB/Wi-Fi phone)": "ADB 序列号（留空 = 自动选择第一台 USB/Wi-Fi 手机）",
        "Refresh ADB": "刷新 ADB",
        "Open Live Phone Mirror": "打开手机实时镜像",
        "Detected ADB devices: %@": "检测到的 ADB 设备：%@",
        "Connect an Android phone with USB Debugging enabled (or `adb connect <ip>:5555`). Speak into your Mac mic to control the phone.": "连接一台已开启 USB 调试的 Android 手机（或执行 `adb connect <ip>:5555`）。对着 Mac 麦克风说话即可控制手机。",
        "Behavior": "行为",
        "Allow desktop control (Drive mode)": "允许桌面控制（驾驶模式）",
        "Show virtual AI cursor overlay": "显示虚拟 AI 光标",
        "Route short replies & transcripts to bottom captions": "将简短回复与转写发送到底部字幕",
        "Let model see MiniSkydive's own windows": "允许模型查看 MiniSkydive 自己的窗口",

        // Permissions
        "macOS Privacy & Security": "macOS 隐私与安全",
        "Screen Recording": "屏幕录制",
        "Required for live vision context and proactive screen watch.": "实时视觉上下文和主动屏幕监视所必需。",
        "Accessibility": "辅助功能",
        "Required to click, type, scroll, and execute shortcuts on macOS.": "在 macOS 上点击、输入、滚动和执行快捷键所必需。",
        "Microphone": "麦克风",
        "Required for 7×24 real-time streaming voice input.": "7×24 实时流式语音输入所必需。",
        "Refresh Status": "刷新状态",
        "Relaunch App": "重新启动 App",
        "Tip: After replacing MiniSkydive with a newer build, if a switch in System Settings already shows ON but isn't recognized, select MiniSkydive, click '−' to remove it, then '+' to re-add it.": "提示：用新构建替换 MiniSkydive 后，如果系统设置中的开关已打开但仍未被识别，请选中 MiniSkydive，点「−」移除，再点「+」重新添加。",
        "Granted": "已授权",
        "Grant…": "授权…",

        // Shortcuts
        "Floating bar": "悬浮条",
        "Live voice": "实时语音",
        "Draw on screen": "屏幕画笔",
        "Global Shortcuts": "全局快捷键",
        "Restore Defaults": "恢复默认",
        "Click a shortcut to change it. Changes apply immediately.": "点击快捷键即可修改，修改立即生效。",
        "Press a key with ⌃ Control, ⌥ Option or ⌘ Command. Esc cancels.": "请按下包含 ⌃ Control、⌥ Option 或 ⌘ Command 的组合键。Esc 取消。",
        "Safety Controls · Fixed": "安全控制 · 固定",
        "Clear ink or stop the task": "清除笔迹或停止当前任务",
        "Pause voice and screen watch": "暂停语音与屏幕监视",
        "Press keys…": "请按键…",
        "Change %@ shortcut": "更改%@快捷键",
        "Include ⌃ Control, ⌥ Option or ⌘ Command with a key.": "按键时需包含 ⌃ Control、⌥ Option 或 ⌘ Command。",
        "That shortcut is already assigned. Try another combination.": "该快捷键已被占用，请换一个组合。",
        "Could not start global shortcuts.": "无法启动全局快捷键。",
        "%@ is unavailable. Choose another shortcut.": "%@ 不可用，请选择其他快捷键。",
        "Cannot register %@. Previous shortcuts kept.": "无法注册 %@，已保留原快捷键。",

        // Speech Synthesis
        "Speech Synthesis": "语音合成",
        "Aliyun CosyVoice": "阿里云 CosyVoice",
        "TTS Model": "TTS 模型",
        "Voice": "音色",
        "Voice presets": "预设音色",
        "Pitch": "音调",
        "Speech rate": "语速",
        "Voice ID": "音色 ID",
        "Workspace ID (optional)": "Workspace ID（可选）",
        "Preview text, wake prompts and spoken replies are sent to Aliyun (Beijing) for duplex streaming.": "试听文本、唤醒提示和朗读的回复会发送到阿里云（北京）进行双向流式合成。",
        "On-device speech synthesis — works offline with no API key required.": "设备端语音合成 — 可离线使用，无需 API Key。",
        "Preview": "试听",
        "Enter 2–12 Chinese characters with no spaces or punctuation.": "请输入 2～12 个汉字，不含空格或标点。",
        "Missing Bailian API key — using system speech instead.": "缺少百炼 API Key，已使用系统语音。",
    ]

    /// Chinese diagnostics that originate from the backend rather than this client.
    static let englishFromChinese: [String: String] = [
        "请等待当前唤醒交互结束后再保存。": "Wait for the current wake interaction to finish, then save again.",
    ]
}

private struct AppLocalizerKey: EnvironmentKey {
    static let defaultValue = AppLocalizer(language: .english)
}

extension EnvironmentValues {
    var appLocalizer: AppLocalizer {
        get { self[AppLocalizerKey.self] }
        set { self[AppLocalizerKey.self] = newValue }
    }
}

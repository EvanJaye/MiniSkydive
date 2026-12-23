<div align="center">
  <a href="https://miniskydive.github.io"><img src="assets/banner.png" width="100%" alt="MiniSkydive — 对 OpenAI Skydive 的开源探索" /></a>
  <p><strong>You Speak, I Act</strong> — 开源的 Skydive 风格桌面 Agent</p>
  <p><strong>macOS · Windows · Linux · Android Phone · MCP/Skill</strong></p>
  <p>
    <a href="https://github.com/MiG-NJU/MiniSkydive/releases/latest/download/MiniSkydive-macOS-arm64.dmg"><img src="https://img.shields.io/badge/macOS-14%2B%20(.dmg)-0ea5e9?style=flat-square&logo=apple&logoColor=white" alt="macOS App (.dmg)" /></a>
    <a href="docs/windows.zh-CN.md"><img src="https://img.shields.io/badge/Windows-10%2F11%20x64%20(.exe)-0078d4?style=flat-square&logo=windows11&logoColor=white" alt="Windows App (.exe)" /></a>
    <a href="docs/linux.zh-CN.md"><img src="https://img.shields.io/badge/Linux-x86__64%20(.run)-f59e0b?style=flat-square&logo=linux&logoColor=white" alt="Linux App (.run)" /></a>
    <a href="https://github.com/MiG-NJU/MiniSkydive/releases/latest/download/MiniSkydive-Android.apk"><img src="https://img.shields.io/badge/Phone-Android%20(.apk%20%2F%20ADB)-65a30d?style=flat-square&logo=android&logoColor=white" alt="Android Phone" /></a>
    <br />
    <a href="plugin/skydive-computer-use"><img src="https://img.shields.io/badge/Plugin%20%26%20Skill-MCP%20%2F%20SKILL.md-7c3aed?style=flat-square" alt="MCP Plugin & Skill" /></a>
    <a href="skydive-arena/README.zh-CN.md"><img src="https://img.shields.io/badge/Benchmark-Skydive--Arena%20(13%20Tasks)-ea580c?style=flat-square" alt="Skydive-Arena 评测基准" /></a>
    <a href="#开放模型配置url--model--token"><img src="https://img.shields.io/badge/API-HTTP%20VLM%20%C2%B7%20OpenAI%20Realtime%20%C2%B7%20Gemini%20Live-334155?style=flat-square" alt="HTTP VLM & Realtime API" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache%202.0-475569?style=flat-square" alt="Apache-2.0 License" /></a>
    <a href="#交流群"><img src="https://img.shields.io/badge/WeChat-%E4%BA%A4%E6%B5%81%E7%BE%A4-07c160?style=flat-square&logo=wechat&logoColor=white" alt="加入 MiniSkydive 微信交流群" /></a>
  </p>

  <p>
    <a href="README.md">English</a> &nbsp;|&nbsp; <strong>简体中文</strong>
  </p>
</div>

<p align="center">
  [<a href="https://miniskydive.github.io">🌐 项目主页</a>] &nbsp;|&nbsp; [<a href="skydive-arena/README.zh-CN.md">🏟️ Skydive-Arena 评测基准</a>] &nbsp;|&nbsp; [<a href="https://youtu.be/d3icdHYXgNI">📽️ 演示视频（中文）</a>] &nbsp;|&nbsp; [<a href="https://youtu.be/8TUHeB0NAtU">📽️ Demo Video (English)</a>]
</p>
<p align="center">
  
https://github.com/user-attachments/assets/1f8a1316-9ca6-4552-9b19-08eb231611d2

</p>

<p align="center">
  <b>🔊 请开启声音，以享受完整体验!</b>
</p>

<br />

<p align="center">
  <img src="assets/framework.zh-CN.svg" alt="MiniSkydive 核心能力" width="100%" />
</p>

<br />

## 方法架构

<p align="center">
  <img src="assets/method.zh-CN.svg" alt="MiniSkydive 方法架构图" width="100%" />
</p>

- **实时流式交互（话未说完先动手）**：持续监听语音与屏幕变化——话没说完即可提前开始动作，屏幕出现新状态自动触发响应，随时开口就能打断。
- **快执行 + 慢思考**：快模式跳过思维链，直接执行桌面操作与实时回复；慢思考模式负责检查任务是否真正完成、回溯历史画面与调用命令行工具，且思考期间后台持续记录屏幕变化，不漏掉动态画面。
- **Computer Memory（跨软件长程记忆）**：**记忆的边界，在于电脑的边界**——打破软件壁垒，电脑上访问过的网页、本地文件、文档、聊天、终端与 IDE 内容都能按时间段随时回溯。

<br />

## Skydive-Arena 实时交互基准

<p align="center">
  <a href="skydive-arena/README.zh-CN.md"><img src="assets/skydive-arena-overview.png" alt="Skydive-Arena 概览图" width="100%" /></a>
</p>

传统离线桌面基准在模型思考时冻结环境状态，而流式语音基准则不包含鼠标键盘 GUI 操控。为填补这一评测空白，我们构建了 [**Skydive-Arena**](skydive-arena/README.zh-CN.md) —— 涵盖 **5 大诊断能力维度**（**A: 动态视觉**、**B: 音视频协同**、**C: 实时协作**、**D: 长程记忆**、**E: 综合挑战**）、共 **13 项实时交互任务** 的受控桌面评测基准。每项任务均由**非阻塞世界时钟（Non-Blocking World Clock）**驱动连续视觉物理运动与预合成中英双语音频流，采用统一黑盒「屏幕+音频输入 / 鼠标+键盘输出」接口、人工校准多级难度阶梯与**千分制客观程序化判分**。

- **本地体验与标准化评测**：全部 13 款交互环境（含 WebGL 2 + MuJoCo 三维物理引擎与 Univer 电子表格）支持浏览器 **100% 离线直接打开运行**（`open skydive-arena/index.html`），内置标准化模型提示词生成与千分制 JSON 结算导出（详见 [**`skydive-arena/`**](skydive-arena/README.zh-CN.md)）。

<br />

## 实验定量对比

我们围绕实时人机桌面协作所需的三大核心能力对 **MiniSkydive** 进行了系统评测：复杂桌面任务执行（**OSWorld-Verified**）、实时交互控制（[**Skydive-Arena**](skydive-arena/README.zh-CN.md)）与主动流式交互（**OmniInteract**）。为公平隔离系统架构与基座模型能力，MiniSkydive、Baseline CUA（标准多轮动作前慢思考基线）、Freefall 与 Open-Skydive 统一共享 **DeepSeek-V4.1-Flash** 基座。

### 1. 复杂桌面任务执行（`OSWorld-Verified`）

| 方法 | 类型 | Avg (%) ↑ | SR (%) ↑ | Avg Steps ↓ |
| :--- | :--- | :---: | :---: | :---: |
| Baseline CUA | System-2 慢思考 CUA | 47.2 | 46.7 | 20.6 |
| GUI-Owl-1.5-32B | System-2 慢思考 CUA | 39.2 | 38.6 | 28.2 |
| OpenCUA-72B | System-2 慢思考 CUA | 30.1 | 29.4 | **16.8** |
| Freefall | 实时 CUA | 19.4 | 19.2 | 26.4 |
| Open-Skydive | 实时 CUA | 14.4 | 14.2 | 27.3 |
| Qwen3-Omni-30B | 全双工 / 全模态模型 | 5.0 | 5.0 | 28.7 |
| MiniCPM-o 4.5 | 全双工 / 全模态模型 | 0.3 | 0.3 | 29.8 |
| **MiniSkydive (Ours)** | **免训练全双工桌面智能体** | **47.5** | **47.2** | **16.8** |

### 2. 实时交互控制（[`Skydive-Arena`](skydive-arena/README.zh-CN.md)）

*每项任务千分制程序化判分；加粗表示开源方法最优成绩（全部 13 项逐题得分详见 [`skydive-arena/README.zh-CN.md`](skydive-arena/README.zh-CN.md)）。*

| 方法 | 平均分 ↑ | A: 动态视觉 | B: 音视频协同 | C: 实时协作 | D: 长程记忆 | E: 综合挑战 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| *Skydive（闭源专有系统）* | *814.7* | *742.0* | *787.3* | *955.0* | *991.0* | *713.2* |
| Baseline CUA | 342.8 | 316.5 | 47.7 | 594.0 | 589.5 | 328.2 |
| GUI-Owl-1.5-32B | 61.9 | 97.5 | 61.3 | 28.5 | 85.0 | 49.8 |
| OpenCUA-72B | 33.2 | 65.5 | 42.3 | 34.0 | 16.0 | 18.2 |
| Freefall | 200.4 | 202.0 | 3.3 | 538.5 | 208.5 | 174.2 |
| Open-Skydive | 226.8 | 214.0 | 95.3 | 524.0 | 173.5 | 209.8 |
| Qwen3-Omni-30B | 45.8 | 57.5 | 43.3 | 111.0 | 29.5 | 17.5 |
| MiniCPM-o 4.5 | 12.3 | 19.5 | 0.0 | 35.5 | 0.0 | 12.5 |
| **MiniSkydive (Ours)** | **453.0** | **335.5** | **158.3** | **784.5** | **740.0** | **423.5** |

### 3. 主动流式多模态交互（`OmniInteract`）

*`†` 表示 OmniInteract 论文公布的官方参考指标。*

| 方法 | Global ↑ | 1Q1A | Proactive | Nested | Multi-Turn | Realtime | NCCS | Latency (ms) ↓ |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| Baseline CUA | 0.4158 | 0.5187 | 0.3450 | 0.5191 | 0.5186 | **0.5733** | 0.0790 | 1,786 |
| Freefall | 0.4023 | 0.5025 | 0.3238 | 0.5254 | 0.4953 | 0.5450 | 0.0802 | 977 |
| Open-Skydive | 0.4911 | 0.6129 | 0.7894 | 0.5736 | 0.6252 | 0.5706 | 0.1107 | 1,001 |
| Qwen3.5-Omni Flash Realtime† | 0.3230 | 0.4010 | 0.1080 | 0.3790 | – | 0.5240 | 0.0120 | – |
| Gemini 2.5 Flash Live† | 0.3440 | 0.4280 | 0.1210 | 0.3980 | – | 0.5530 | 0.0010 | – |
| AURA† | 0.3630 | 0.4670 | 0.5490 | 0.5960 | – | 0.3760 | 0.2700 | – |
| Qwen3-Omni-30B | 0.3649 | 0.4845 | 0.6331 | 0.4678 | 0.4890 | 0.4397 | 0.0739 | 1,875 |
| MiniCPM-o 4.5 | 0.3445 | 0.4209 | 0.6662 | 0.5753 | 0.3695 | 0.2700 | 0.2869 | 897 |
| **MiniSkydive (Ours)** | **0.4940** | **0.6755** | **0.8284** | **0.8072** | **0.6307** | 0.5620 | **0.5309** | **865** |

<br />

## macOS 唤醒模式

在 **Settings → API & Model** 选择 HTTP VLM，然后在 **General → Voice mode** 选择 **Wake**。唤醒词默认为「你好贾维斯」，可输入 2～12 个汉字，点击「保存」后立即生效并在本机保留。要恢复原词，点击「恢复默认」再保存。悬浮条显示 WAKE 后，说出当前唤醒词，等「我在」播完再说一条完整指令。6 秒内没有开始说话会回到待机。说话中停顿约 1 秒会结束本次指令，最长 60 秒。

待机和任务执行期间只检测唤醒词，普通谈话不会提交到 ASR，也不会启动主动屏幕观察。执行中再次唤醒会暂停后续操作，可说「停止」或「继续」，其他有效指令会替换当前任务。每次新指令都需重新唤醒。客户端默认用系统语音读出回复。点击悬浮条的语音按钮可暂停，切回 Live 可恢复连续交互。

## macOS 语音输出

在 **设置 → 通用 → 语音输出** 中可分别控制自动朗读。Live 和 Wake 的语音回复默认朗读，键盘输入的回复默认静音。关闭自动朗读后，唤醒提示「我在」仍会播放。请重启更新后的后端以启用回复来源标记，未标记的回复只显示文字。

Live 下开口说话、Wake 下再次唤醒、发送文字或停止任务均可打断朗读。系统回声消除不可用时，播放期间及结束后 250 毫秒内会屏蔽麦克风输入，此时可通过发送文字或停止任务打断。

在 **设置 → API 与模型** 中，语音识别选择「本地」后可切换 SenseVoice-Small 和 Qwen3-ASR 0.6B INT8。语音合成可选 Kokoro-82M（默认 Xiaoxiao）或 Qwen3-TTS 0.6B（默认 Vivian，需 Apple Silicon）。各模型分别保存音色、音调和语速，可先试听再保存。Kokoro 列表前八项为中文音色。音调和语速在播放时独立调整，范围均为 0.5–2 倍。当前两个模型均不支持自然语言语气提示词。请使用本机后端，首次加载会从 Hugging Face 下载模型到 `~/.cache/miniskydive`，缓存后可离线使用。本地语音合成通过 WebSocket 边接收文本边播放音频。Qwen3-TTS 增量生成音频，Kokoro 按短句合成。播放前合成失败时回退到系统语音。打断后立即停止播放并丢弃后续内容，Kokoro 正在计算的短句会在后台完成。

在 **Settings → API & Model → Speech Synthesis** 可选择 **Aliyun CosyVoice**。填写北京节点的百炼 API Key 和可选的业务空间 ID，点击「Preview」试听，再点击「Save & Apply」保存。默认模型为 `cosyvoice-v3-flash`，音色为 `longanyang`。切换模型时请一并填写匹配的音色 ID。密钥保存在应用本地凭据文件中，留空时依次读取应用进程的 `COSYVOICE_API_KEY` 和 `DASHSCOPE_API_KEY`。

启用后，客户端将试听文本、唤醒提示和回复文本发送至百炼，边接收边播放 PCM 音频。云端合成失败时会自动使用系统语音，错误信息显示在渠道设置中。

设置窗口支持中英双语：在 **Settings → General → Interface language** 中可选择 **跟随系统**、**简体中文** 或 **English**，切换后设置界面文案立即生效并跨启动保存。

源码运行时第一次启用会下载 [Zipformer KWS](https://k2-fsa.github.io/sherpa/onnx/kws/pretrained_models/index.html) 到 `~/.cache/miniskydive`。在 `config.toml` 的 `[vad]` 下可设置 `kws_threshold`（默认 0.15，越大越严格）、`kws_score`（默认 1.5）、`kws_max_active_paths`（默认 8）和 `kws_num_trailing_blanks`（默认 1）。音频通过客户端配置的 WebSocket 传给后端，请使用本机后端进行本地唤醒检测。

## 开放模型配置（URL / Model / Token）

全面兼容**任意 OpenAI 格式 HTTP 视觉大模型**、**OpenAI Realtime 双向 WebSocket 接口**与 **Google Gemini Live 原生实时音视频流接口**，并提供可开关的**虚拟 AI 鼠标光标（`↖ AI` 平滑滑行指示器）**：

| 配置方式 | 使用方法 |
| :--- | :--- |
| **桌面端 App 界面（`macOS` / `Windows` / `Linux`）** | 点击悬浮栏右侧 **`⚙`**（或 macOS **Settings → API &amp; Model**）→ 选择 **HTTP VLM**、**OpenAI Realtime** 或 **Gemini Live**，按需开关 **Virtual AI Cursor**，填写 **URL**、**Model** 与 **API Token** → **Save &amp; Apply**（免重启实时热切） |
| **本地 `.env.local`** | `cp .env.example .env.local` 并配置 `SKYDIVE_API_BASE_URL`、`SKYDIVE_MODEL`、`SKYDIVE_API_TOKEN`（已被 Git 忽略） |
| **项目 [`config.toml`](config.toml)** | 直接编辑 `[llm]` 与 `[agent]` 中的 `dialect`（`deepseek` / `openai_realtime` / `gemini_live`）、`base_url`、`model`、`virtual_cursor` |
| **运行时 HTTP 接口** | 无需重启，通过 `GET` / `POST http://127.0.0.1:8790/v1/config` 动态热切换 |

```bash
# 示例 1：常规 HTTP 视觉推理模型（/v1/chat/completions）+ 虚拟 AI 鼠标
curl -X POST http://127.0.0.1:8790/v1/config \
  -H "Content-Type: application/json" \
  -d '{
    "dialect": "deepseek",
    "url": "https://api.example.com/v1",
    "model": "your-vision-model",
    "token": "sk-your-vision-llm-api-key",
    "virtual_cursor": true,
    "asr": { "mode": "local" }
  }'

# 示例 2：全双工 OpenAI Realtime 接口（或将 dialect 设为 "gemini_live" 切换 Gemini Live）
curl -X POST http://127.0.0.1:8790/v1/config \
  -H "Content-Type: application/json" \
  -d '{
    "dialect": "openai_realtime",
    "url": "wss://api.openai.com/v1/realtime",
    "model": "gpt-4o-realtime-preview",
    "token": "sk-your-openai-api-key",
    "virtual_cursor": true
  }'
```

> **模型与协议说明：**
> - **HTTP 视觉推理大模型（`dialect: "deepseek"`）**：兼容任意支持图像输入（`image_url`）的 OpenAI `/v1/chat/completions` 多模态接口。
> - **全双工 Realtime 流式接口（`openai_realtime` / `gemini_live`）**：原生支持 **OpenAI Realtime API**（`/v1/realtime`）与 **Google Gemini Live API**（`BidiGenerateContent`，如 `gemini-2.0-flash-live-001`，内置 `contextWindowCompression` 与 `sessionResumption` 长会话续接），自动适配 Windows 系统代理（Clash / v2rayN）。
> - **语音识别模型（ASR）**：默认内置本地 `SenseVoice-Small int8` 流式语音模型（零 API Key 开箱即用），也支持随时切换 **Remote API**（使用原生 Realtime 语音流模式时音频直连实时大模型，无需额外 ASR）。

<br />

## 快速开始

<div align="center">
<table>
  <tr>
    <td align="center" width="20%">
      <img src="assets/platforms/macos.svg" width="38" height="38" alt="macOS" /><br />
      <strong>macOS</strong><br />
      <sub>✓ 已发布</sub><br />
      <a href="https://github.com/MiG-NJU/MiniSkydive/releases/latest/download/MiniSkydive-macOS-arm64.dmg">Apple 芯片 (.dmg)</a>
    </td>
    <td align="center" width="20%">
      <img src="assets/platforms/windows.svg" width="38" height="38" alt="Windows" /><br />
      <strong>Windows</strong><br />
      <sub>✓ 已发布</sub><br />
      <a href="https://github.com/MiG-NJU/MiniSkydive/releases/latest/download/MiniSkydive-Windows-x64-Setup.exe">Windows 10/11 (.exe)</a> · <a href="docs/windows.zh-CN.md">指南</a>
    </td>
    <td align="center" width="20%">
      <img src="assets/platforms/linux.svg" width="38" height="38" alt="Linux" /><br />
      <strong>Linux</strong><br />
      <sub>✓ 已发布</sub><br />
      <a href="https://github.com/MiG-NJU/MiniSkydive/releases/latest/download/MiniSkydive-Linux-x86_64.run">Linux x86_64 (.run)</a> · <a href="docs/linux.zh-CN.md">指南</a>
    </td>
    <td align="center" width="20%">
      <img src="assets/platforms/android.svg" width="38" height="38" alt="Phone" /><br />
      <strong>Phone</strong><br />
      <sub>✓ 手机安装包与 ADB</sub><br />
      <a href="https://github.com/MiG-NJU/MiniSkydive/releases/latest/download/MiniSkydive-Android.apk">Android (.apk)</a> · <a href="docs/phone.zh-CN.md">指南</a>
    </td>
    <td align="center" width="20%">
      <img src="assets/platforms/plugin.svg" width="38" height="38" alt="Skill & Plugin" /><br />
      <strong>Skill / Plugin</strong><br />
      <sub>✓ MCP 与通用 Skill</sub><br />
      <a href="plugin/skydive-computer-use">MCP 插件</a> · <a href="plugin/skydive-computer-use/skills/skydive-computer-use/SKILL.md">SKILL.md</a>
    </td>
  </tr>
</table>
</div>

**方式一 · 直接下载桌面端安装包（macOS `.dmg` / Windows `.exe` / Linux `.run`）**

- **macOS 14+（Apple Silicon）**：下载 [**`MiniSkydive-macOS-arm64.dmg`**](https://github.com/MiG-NJU/MiniSkydive/releases/latest/download/MiniSkydive-macOS-arm64.dmg)，将 `MiniSkydive.app` 拖入 **应用程序（Applications）** 打开，在 **Settings → API &amp; Model** 中配置模型即可（语音识别默认内置本地 `SenseVoice-Small int8`）。
- **Windows 10/11 (x64)**：下载 [**`MiniSkydive-Windows-x64-Setup.exe`**](https://github.com/MiG-NJU/MiniSkydive/releases/latest/download/MiniSkydive-Windows-x64-Setup.exe)（或免安装绿色包 [`.zip`](https://github.com/MiG-NJU/MiniSkydive/releases/latest/download/MiniSkydive-Windows-x64.zip)）双击安装启动，点击底部悬浮栏 **`⚙`** 即可一键切换 **HTTP VLM / OpenAI Realtime / Gemini Live**、填入 API Key 并开关**虚拟 AI 鼠标**（详见 [Windows 指南](docs/windows.zh-CN.md)）。
- **Linux (x86_64)**：下载 [**`MiniSkydive-Linux-x86_64.run`**](https://github.com/MiG-NJU/MiniSkydive/releases/latest/download/MiniSkydive-Linux-x86_64.run)（或便携包 [`.tar.gz`](https://github.com/MiG-NJU/MiniSkydive/releases/latest/download/MiniSkydive-Linux-x86_64.tar.gz)），执行 `chmod +x MiniSkydive-Linux-x86_64.run && ./MiniSkydive-Linux-x86_64.run` 即可一键安装（详见 [Linux 指南](docs/linux.zh-CN.md)）。

**方式二 · 从源码编译运行**

**环境要求：** macOS 14+（推荐 Apple Silicon）、Xcode Command Line Tools（`xcode-select --install`）、Python 3.11+（或 `uv`），以及任意**支持视觉输入**的 OpenAI 兼容大模型 API。

```bash
git clone https://github.com/MiG-NJU/MiniSkydive.git
cd MiniSkydive

# 1. 一键安装依赖并编译原生 macOS 应用
./install.sh

# 2. 配置 API Base URL、Model 与 Token（也可启动后直接在 App 界面填写）
cp .env.example .env.local

# 3. 启动 MiniSkydive
./start_app.sh
```

> 首次启动请在 **系统设置 → 隐私与安全性** 中授予 `MiniSkydive` 的 **麦克风**、**辅助功能** 和 **屏幕录制** 权限。（通过 `.dmg` 安装请先拖入 **应用程序**；如首次打开遇到 macOS 未公证安全提示，前往 **系统设置 → 隐私与安全性** 底部点击 **「仍要打开」**，或终端执行 `xattr -cr /Applications/MiniSkydive.app` 即可。）

**在 Xcode 中调试 macOS 开发版**

1. 运行过 `./install.sh` 后，在 Xcode 的 Accounts 中准备好 Apple Development 证书。创建 `app/Signing.local.xcconfig`，写入 `DEVELOPMENT_TEAM = 你的团队ID`。这个文件仅用于本机。
2. 打开 [MiniSkydive.xcodeproj](app/MiniSkydive.xcodeproj)，选择 **MiniSkydive Dev → My Mac**，按 **⌘R**。首次运行时给 **MiniSkydive Dev** 单独授权，按系统提示退出并重新运行。
3. 后续沿用该工程、签名证书和开发版标识 `ai.miniskydive.app.dev`。直接打开 `Package.swift` 运行的可执行文件有独立的权限身份。开发版与发布版共用本地 Brain 服务，建议一次只运行一个客户端。

工程由 [project.yml](app/project.yml) 生成，日常调试可直接打开。增删客户端源文件或调整工程配置时，在 `app` 目录运行 `xcodegen generate` 更新工程。

<br />

## 快捷键与常用命令

| 快捷键 | 功能 | 命令 | 说明 |
| :--- | :--- | :--- | :--- |
| `Esc` | 清除屏幕标注并退出绘画模式，或中止当前任务 | `./start_app.sh` | 启动桌面助手与本地服务 |
| `Esc × 2` | 暂停 7×24 监听 | `./start_app.sh doctor` | 检查接口连通性与系统权限 |
| `⌃Space` | 静音 / 恢复麦克风 | `./start_app.sh stop` | 停止应用与本地服务 |
| `⌥Space` | 显示 / 隐藏控制面板 | `.venv/bin/pytest -v` | 运行测试套件 |
| `⌥D` | 开启 / 退出屏幕绘画模式 | `./app/scripts/bundle.sh` | 重新构建 macOS 应用 |

点击悬浮栏上的画笔图标（或按 `⌥D`），即可开启 Metal 屏幕绘画、切换画笔与荧光笔、更改颜色、清除墨迹，或按需开启将回复同步到底部字幕条。显式 `caption` 指令始终通过底部字幕条呈现（macOS 26 使用液态玻璃效果，macOS 14–15 使用模糊背景），默认保留原有悬浮栏回复卡片交互。

拖动右侧四个按钮左边的竖线，可以把悬浮栏移动到屏幕任意位置；位置会在下次启动时保留，并始终保持在屏幕可见范围内。

试试说「在屏幕上圈出这个按钮」来标注屏幕，或者说「在 Freeform 里画一个圆」来操作画板。说「清除画笔」即可清除屏幕标注。

<br />

## 交流群

微信扫描群二维码即可加入 MiniSkydive 交流群（2026 年 12 月 25 日前有效）。如果无法进群，请添加「MiniSkydive群助手」为好友，小助手会拉你进群。

<p>
  <a href="assets/wechat-group.jpg"><img src="assets/wechat-group.jpg" width="320" alt="MiniSkydive 交流群微信二维码" /></a>
  <a href="assets/wechat-assistant.png"><img src="assets/wechat-assistant.png" width="320" alt="MiniSkydive 群助手微信二维码" /></a>
</p>

<br />

## 引用

如果 **MiniSkydive** 或 **Skydive-Arena** 对你的研究与应用有所帮助，欢迎引用我们的技术报告：

```bibtex
@article{nie2026miniskydive,
  title   = {MiniSkydive: Exploring Open-Source Full-Duplex Agents for Real-Time Computer Use and Interaction},
  author  = {Nie, Chang and Liu, Xiaoyu and Ji, Yuhao and Dong, Shaoqi and Du, Yuxuan and Fu, Chaoyou},
  journal = {Technical Report},
  year    = {2026},
  url     = {https://github.com/MiG-NJU/MiniSkydive}
}
```

## 致谢

衷心感谢 **SkyDive** 在 macOS 桌面操控、原生悬浮交互设计与桌面智能体架构方面提供的优秀工作与启发。

## 开源协议

本项目基于 [Apache-2.0 License](LICENSE) 开源。

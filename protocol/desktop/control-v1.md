# control-v1 跨进程控制协议（v1）

> 状态：T0 固化，v1 锁定。  
> 权威来源：[desktop-electron-implementation.md](../../docs/plans/desktop-electron-implementation.md) 第 2 节。  
> 共享样例：[`protocol/desktop/fixtures/`](fixtures/)；生成与校验脚本：[`protocol/desktop/generate_fixtures.py`](generate_fixtures.py)。

本文件把实施方案第 2 节完整固化，供 Main（TypeScript）、Helper（Swift / Python）与测试共用。
除下文列出的字段外，实现不得自行改名；样例和校验脚本只消费这份契约，不新增字段。

---

## 2. 锁定跨进程契约（`control-v1`）

Agent 在 Main（TS）、Helper（Swift / Python）两端实现通信时，**必须严格遵守以下字段名与语义，禁止自行改名**。

### 2.1 传输与信封格式
- 通道：Electron Main 通过子进程匿名管道与 Helper 通信，**UTF-8 JSON Lines**（`\n` 分隔，单行上限 256 KiB）。
- Main 写 Helper `stdin`，读 Helper `stdout`；Helper 所有日志、OSLog/NSLog/print 必须走 `stderr`，**严禁污染 `stdout`**。
- 三种消息信封：

```ts
// Request (Main -> Helper, 或 Helper -> Main 仅限白名单请求)
type ControlRequest = {
  v: 1;
  kind: "request";
  id: string;        // 进程生命周期内唯一，如 "m-1" / "h-1"
  name: string;      // 见 2.2 表
  data?: Record<string, unknown>;
};

// Response
type ControlResponse = {
  v: 1;
  kind: "response";
  id: string;
  ok: boolean;
  data?: Record<string, unknown>;
  error?: { code: string; message: string; retryable: boolean };
};

// Event (单向推送)
type ControlEvent = {
  v: 1;
  kind: "event";
  seq: number;       // 单调递增正整数
  session?: string;  // 后端 session.created 返回的 session_id
  name: string;
  data: Record<string, unknown>;
};
```

### 2.2 首批锁定消息清单

| 方向 | `kind` | `name` | 关键 `data` 字段 | 说明 |
|---|---|---|---|---|
| H → M | event | `ready` | `{ platform, helperPid, capabilities: string[], companionHost: "swift" \| "electron" \| "none" }` | Helper 启动后首条消息 |
| M → H | request | `session.open` | `{ endpoint, mode, live, authToken?, excludedPids: number[], companionHost }` | 必须等后端 `session.created` 后返回 `{ session }` |
| M → H | request | `session.stop` | `{ reason?: string }` | 立即本地阻断动作与播报，并向后端发 `computer.input.nack` |
| M → H | request | `text.submit` | `{ text: string }` | 仅当 WS 已握手且未停止时返回 `{ accepted: true }`，否则返回错误 |
| M → H | request | `live.set` | `{ on: boolean, wakeMode?: boolean }` | 切换采集/监听状态 |
| M → H | request | `task.activate` / `task.dismiss` | `{ taskId: string }` | 仅操作当前会话内的任务 |
| M → H | request | `state.get` | `{}` | 返回当前会话快照（用于窗口重建/序号缺口恢复） |
| M → H | request | `permissions.get` / `permissions.request` | `{ kind?: "screen" \| "mic" \| "accessibility" }` | 异步授权立即返回 `{ status: "pending" }`，后续发 `permissions.changed` |
| M → H | request | `excludedPids.set` | `{ pids: number[] }` | Electron 窗口进程变更时同步刷新截屏与多屏跟踪过滤列表 |
| M → H | request | `preferences.updated` | `{ language, driveMode, includeOwnWindows, routeRepliesToCaptions, virtualCursorEnabled, wakeWord, wakeModel, readVoiceReplies, readTextReplies, speechEngine }` | **单向真相源**：只有 Main 持久化后下发，Helper 永不直接写配置盘 |
| M → H | request | `shortcuts.set` | `{ bindings: Record<string, string> }` | 平台无关规范串（如 `Command+Shift+M`），Helper 翻译为系统键码并返回冲突 |
| M → H | request | `shutdown` | `{}` | 停止采集、释放按键/鼠标、关闭覆层、断开 WS 后退出 |
| H → M | event | `phase.changed` / `connection.changed` / `task.updated` / `reply.received` / `transcript.updated` / `mic.level` / `permissions.changed` | 归一化 DTO | `mic.level` 允许节流合并；任务终态、错误、停止事件不可丢弃 |
| H → M | event | `window.openRequested` | `{ target: "workspace" \| "settings" \| "history" }` | 仅在启用 Swift 悬浮条时触发 |
| H → M | event | `preferences.changeRequested` | `{ patch: Record<string, unknown> }` | Swift 悬浮条发起修改请求，由 Main 落盘并回推 `preferences.updated` |

### 2.3 固定错误码枚举
`protocol_error` | `unsupported_version` | `not_ready` | `session_not_open` | `permission_denied` | `invalid_params` | `timeout` | `conflict` | `internal_error`

---

## 附录 A：T0 合成样例与校验

样例只含合成数据：不含真实 API Key、真实屏幕截图、真实音频或真实会话 ID。
生成与校验脚本为 `protocol/desktop/generate_fixtures.py`（标准库 + 仓库 `.venv` 已安装的 Pillow）。

### A.1 文件清单

| 文件 | 内容 |
|---|---|
| `fixtures/control_v1_valid.jsonl` | 56 行合法 `control-v1` 消息，覆盖三种信封、全部锁定 request/event 名称与 9 个固定错误码 |
| `fixtures/control_v1_invalid.jsonl` | 34 行非法消息（逐行应被拒绝）；最后一行超过 256 KiB |
| `fixtures/control_v1_invalid_manifest.json` | 非法样例的 1-based 行号 → `reason` / `expectedCode` |
| `fixtures/ws_v1_handshake.json` | 既有 v1 `/v1/session` 握手样例：`session.create` → `session.created` → `computer.label.updated` |
| `fixtures/ws_v1_media_packet.bin` | 13 字节 `>BdI` 头 + 633 字节合成 JPEG payload（共 646 字节） |
| `fixtures/ws_v1_media_packet.json` | 与 `.bin` 对应的头字段、payload 长度、sha256 与图像尺寸元数据 |
| `generate_fixtures.py` | `--write` 重新生成全部样例；`--check` 校验样例与契约 |

### A.2 `control_v1_valid.jsonl`

- 每行一个 UTF-8 JSON 对象，行间以 `\n` 分隔；单行均小于 256 KiB。
- 覆盖 `ready` 与全部 13 个锁定 request 名称、全部 10 个 event 名称，以及 9 个固定错误码
  （每个错误码配一对 request/response）。
- event 的 `seq` 为严格递增的 1..10；request `id` 唯一，response 只应答先出现的 request。
- `session.open` 的 `authToken` 使用占位串 `synthetic-not-a-secret`（覆盖可选字段，不是密钥）。
- `ready` 的 `seq=1` 且不带 `session`；其余 event 带合成 `session: "s_synthetic0001"`。

### A.3 `control_v1_invalid.jsonl`

每一行都违反一条契约规则，必须被验证器拒绝。行号与原因的机器可读版本见
`fixtures/control_v1_invalid_manifest.json`；`expectedCode` 是建议的响应错误码（`invalid_params`
表示信封合法但消息语义不合法）。

| 行 | 违规原因 | `expectedCode` |
|---|---|---|
| 1 | v 必须为整数 1 | `unsupported_version` |
| 2 | kind 只能是 request/response/event | `protocol_error` |
| 3 | request 缺少非空 id | `protocol_error` |
| 4 | request 缺少 name | `protocol_error` |
| 5 | data 必须是对象 | `protocol_error` |
| 6 | response 缺少布尔 ok | `protocol_error` |
| 7 | ok=false 时必须带 error | `protocol_error` |
| 8 | error.code 必须在固定错误码枚举内 | `protocol_error` |
| 9 | error.retryable 必须为布尔 | `protocol_error` |
| 10 | error.message 必须为非空字符串 | `protocol_error` |
| 11 | event.seq 必须为正整数 | `protocol_error` |
| 12 | event.seq 必须为正整数（不是小数） | `protocol_error` |
| 13 | event.seq 必须为数字 | `protocol_error` |
| 14 | event 缺少 seq | `protocol_error` |
| 15 | event 缺少 name | `protocol_error` |
| 16 | event 缺少 data | `protocol_error` |
| 17 | event.data 必须是对象 | `protocol_error` |
| 18 | request.id 不能为空字符串 | `protocol_error` |
| 19 | text.submit 缺少 data.text | `invalid_params` |
| 20 | text.submit 缺少 data.text | `invalid_params` |
| 21 | session.open.companionHost 必须为 swift\|electron\|none | `invalid_params` |
| 22 | permissions.request.kind 必须为 screen\|mic\|accessibility | `invalid_params` |
| 23 | shortcuts.set.bindings 必须是 Record<string, string> | `invalid_params` |
| 24 | ready.helperPid 必须是 number | `protocol_error` |
| 25 | v 必须是数字 1（不是字符串） | `protocol_error` |
| 26 | response.ok 必须是布尔值 | `protocol_error` |
| 27 | 信封必须是 JSON 对象 | `protocol_error` |
| 28 | 不是合法 JSON | `protocol_error` |
| 29 | event.session 必须为字符串 | `protocol_error` |
| 30 | request.name 不在锁定消息清单内 | `protocol_error` |
| 31 | event.name 不在锁定消息清单内 | `protocol_error` |
| 32 | preferences.updated 缺少锁定的偏好字段 | `invalid_params` |
| 33 | excludedPids.set.pids 必须是 number[] | `invalid_params` |
| 34 | 单行超过 256 KiB（262245 字节） | `protocol_error` |

> 注意：第 34 行约 256 KiB，逐行读取样例时不要假定单行很小。

### A.4 `ws_v1_handshake.json`

```jsonc
{
  "schema": "miniskydive.ws-v1.handshake.fixture",
  "synthetic": true,
  "transport": "...",
  "messages": [
    { "direction": "client_to_server", "envelope": { "type": "session.create", ... } },
    { "direction": "server_to_client", "envelope": { "type": "session.created", ... } },
    { "direction": "server_to_client", "envelope": { "type": "computer.label.updated", ... } }
  ]
}
```

- 与既有 v1 WebSocket 文本帧信封一致：`{type, id, session, ts, data}`。
- 首条 `session.create` 来自 Swift `sendHandshake()`：`client: "MiniSkydive.app/1.0"`、`live: false`、
  `mode: "dry-run"`、`modes: ["drive","dry-run"]`、一条合成 `displays` 记录、`capabilities: ["fresh_frame","virtual_cursor"]`。
- 第二条 `session.created` 来自 `skydive_session.py` 的 `session.create` 处理器；顶层 `session` 与
  `data.session` 同为 `s_synthetic0001`。
- 第三条是服务端紧随其后的 `computer.label.updated`（`live:false` 时 `label: "Paused"`）。

### A.5 `ws_v1_media_packet.bin` 与 `ws_v1_media_packet.json`

- 头：`>BdI` 共 13 字节 = `channel` (1 字节，`1` = JPEG) + `timestamp` (8 字节 IEEE-754 双精度大端，
  `1.25`，相对会话开始的秒数) + `sequence` (4 字节 uint32 大端，`1`)。
- payload：633 字节的合成 16×16 纯色 JPEG（`sha256: 9d0aeb72570ca64f8b9aba72c8614275a139ceaecf994240e5053087c815638e`）；
  总长 646 字节。
- `.json` 记录 `header.{struct,bytes,channel,channelName,timestamp,sequence}`、
  `payload.{bytes,sha256,mediaType,width,height}` 与 `totalBytes`。
- `--check` 用 Python `struct` 的 `>BdI` 解头，导入
  `src/skydive_agent/api/skydive_session.py` 的 `MEDIA_HEADER` 复核，再用 Pillow 解码 JPEG 校验尺寸与 sha256。

### A.6 生成与校验命令

```sh
.venv/bin/python protocol/desktop/generate_fixtures.py --write
.venv/bin/python protocol/desktop/generate_fixtures.py --check
```

T0 执行记录（2026-12-23）：

```text
valid JSONL: 56 lines, 13 request names, 10 event names, 9 error codes
invalid JSONL: 34 lines, all rejected as expected
ws_v1 handshake: 3 messages
ws_v1 media packet: 646 bytes = 13-byte >BdI header + 633-byte JPEG payload

FIXTURE CHECK OK
```

import {
  app,
  BrowserWindow,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  screen,
  shell,
  Tray,
  type IpcMainInvokeEvent,
} from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync, chmodSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { join, resolve } from 'node:path'
import { HelperBridge, helperLaunchSpec, type HelperEventMessage } from './helper'
import { parseSpikeArgs } from './spikeArgs'
import { clampCompanionBounds, defaultCompanionOrigin } from './spikeGeometry'
import { backendEnvironment, resolvePreviewPaths } from './config'
import { CredentialStore } from './credentials'
import { PreferencesStore } from './preferences'
import { ProviderStore, isHTTPDialect } from './providers'
import { mapLegacyPreferences, readLegacyDefaultsDomain } from './legacyDefaults'
import { BackendSupervisor, resolveBackendPlan, type BackendPlan } from './backend'
import {
  ALLOWED_SHORTCUT_ACTIONS,
  DEFAULT_SHORTCUTS,
  resolveShortcutBindings,
} from './shortcuts'
import {
  requireTrustedSender,
  validateSettingsPatch,
  validateSubmitText,
  validateCredentialPatch,
  validateRuntimePatch,
  validateDevicePatch,
  validateProviderMode,
  validateProviderUpsert,
  validateProviderId,
  validateProviderTest,
  validateAsrProviderUpsert,
  validateAsrProviderTest,
  validateTtsProviderUpsert,
} from './ipc'
import { registerWindowRole, roleForWebContents } from './windows'
import type { InstallRecord } from './backend'
import {
  PERMISSION_KINDS,
  type AsrProviderProfile,
  type AsrProviderView,
  type CaptureProbeResult,
  type DesktopState,
  type ModelProviderProfile,
  type ModelProviderView,
  type ProviderTestResult,
  type RuntimeConfigView,
  type SettingsSnapshot,
  type TtsProviderProfile,
  type TtsProviderView,
  type DeviceView, 
  type DevicePatch,
  type PermissionKind,
  type PermissionStatus,
  type ProbeResult,
  type SpikeAState,
  type TrackProbeResult,
  type UiExtras,
  type InkToolKind,
} from '../shared/types'

const PERMISSION_STATUSES: readonly PermissionStatus[] = [
  'granted',
  'denied',
  'restricted',
  'not_determined',
  'pending',
  'unknown',
]

const spikeUI = process.env.MINISKYDIVE_SPIKE_UI === '1'
const spikeArgs = parseSpikeArgs(process.argv, spikeUI ? 'none' : 'electron')
const SMOKE = process.env.MINISKYDIVE_SPIKE_SMOKE === '1'
const previewPaths = resolvePreviewPaths()
const profile = join(previewPaths.supportDir, 'electron')
mkdirSync(profile, { recursive: true, mode: 0o700 })
app.setPath('userData', profile)
const gotSingleInstanceLock = app.requestSingleInstanceLock()
const RENDERER_HTML = join(__dirname, '../renderer/index.html')
const PRELOAD_PATH = join(__dirname, '../preload/index.js')

let workbenchWindow: BrowserWindow | null = null
let companionWindow: BrowserWindow | null = null
let inkWindow: BrowserWindow | null = null
let settingsWindow: BrowserWindow | null = null
let historyWindow: BrowserWindow | null = null
let tray: Tray | null = null
let quitStarted = false
let queueTimer: NodeJS.Timeout | null = null
let destroyWorkbenchScheduled = false

let state: SpikeAState = {
  helper: {
    running: false,
    ready: false,
    pid: null,
    capabilities: [],
    unsupported: [],
    companionHost: null,
    lastError: null,
  },
  permissions: { screen: 'unknown', mic: 'unknown', accessibility: 'unknown' },
  probe: null,
  spikeB: {
    companion: spikeArgs.companion,
    levelTop: false,
    drawMode: false,
    lastSubmitted: null,
    lastStop: null,
    queue: { running: false, steps: 0, stoppedBy: null },
  },
  lastUpdated: Date.now(),
}

const helper = new HelperBridge()

const credentialStore = new CredentialStore(previewPaths.credentialsFile)
const preferencesStore = new PreferencesStore(join(previewPaths.supportDir, 'preferences.json'))
const providerStore = new ProviderStore(join(previewPaths.supportDir, 'providers.json'))
const UI_EXTRAS_FILE = join(previewPaths.supportDir, 'ui-extras.json')
const COMPANION_BOUNDS_FILE = join(previewPaths.supportDir, 'companion-bounds.json')

const DEFAULT_UI_EXTRAS: UiExtras = {
  languageChoice: 'system',
  wakeMode: false,
  localASRModel: 'FunAudioLLM/SenseVoiceSmall',
  speechVoice: '',
  speechPitch: 1,
  speechRate: 1,
  ttsModel: 'cosyvoice-v3-flash',
  ttsWorkspace: '',
  inkTool: 'pen',
  inkColor: 'indigo',
}

function loadUiExtras(): UiExtras {
  try {
    const raw = JSON.parse(readFileSync(UI_EXTRAS_FILE, 'utf8')) as Partial<UiExtras>
    return { ...DEFAULT_UI_EXTRAS, ...raw }
  } catch {
    return { ...DEFAULT_UI_EXTRAS }
  }
}

function savePrivateJson(path: string, next: object): void {
  mkdirSync(previewPaths.supportDir, { recursive: true, mode: 0o700 })
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  writeFileSync(tmp, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 })
  chmodSync(tmp, 0o600)
  renameSync(tmp, path)
  chmodSync(path, 0o600)
}

function saveUiExtras(next: UiExtras): void {
  savePrivateJson(UI_EXTRAS_FILE, next)
}

const runtimeFile = join(previewPaths.supportDir, 'runtime.json')
function savedRuntime() {
  if (!existsSync(runtimeFile)) return {}
  return validateRuntimePatch(JSON.parse(readFileSync(runtimeFile, 'utf8')))
}

function migrateLegacyProviderIfNeeded(): void {
  try {
    const legacy = savedRuntime()
    const legacyCreds = credentialStore.read()
    if (!providerStore.exists()) {
      providerStore.migrateFromLegacy(
        {
          dialect: legacy.dialect,
          baseUrl: legacy.baseUrl,
          model: legacy.model,
          reasoningEffort: legacy.reasoningEffort,
        },
        legacyCreds.llmToken.length > 0,
        (providerId) => credentialStore.setProviderToken(providerId, legacyCreds.llmToken),
      )
    }
    providerStore.migrateAsrIfNeeded(
      {
        asrMode: legacy.asrMode,
        asrEndpoint: legacy.asrEndpoint,
        asrModel: legacy.asrModel,
        localASRModel: uiExtras.localASRModel,
      },
      legacyCreds.asrToken.length > 0,
      (providerId) => credentialStore.setProviderToken(providerId, legacyCreds.asrToken),
    )
    const prefs = preferencesStore.get()
    providerStore.migrateTtsIfNeeded({
      speechEngine: prefs.speechEngine,
      speechVoice: uiExtras.speechVoice,
      ttsModel: uiExtras.ttsModel,
      ttsWorkspace: uiExtras.ttsWorkspace,
    })
  } catch (error) {
    process.stderr.write(`[desktop] provider migration skipped: ${errorMessage(error)}\n`)
  }
}

function asrProviderViews(): AsrProviderView[] {
  const activeId = providerStore.getActiveAsrId()
  const tokens = credentialStore.read().providerTokens ?? {}
  return providerStore.getAllAsr().map((p) => ({
    ...p,
    hasApiKey: (tokens[p.id] ?? '').length > 0,
    isActive: p.id === activeId,
  }))
}

function ttsProviderViews(): TtsProviderView[] {
  const activeId = providerStore.getActiveTtsId()
  const tokens = credentialStore.read().providerTokens ?? {}
  return providerStore.getAllTts().map((p) => ({
    ...p,
    hasApiKey: (tokens[p.id] ?? '').length > 0,
    isActive: p.id === activeId,
  }))
}

async function applyAsrProviderToBackend(profile: AsrProviderProfile, apiKey: string): Promise<void> {
  const asrMode = profile.engine
  const asrEndpoint = profile.engine === 'http' ? profile.endpoint : ''
  const asrModel = profile.model
  await applyRuntime({
    asrMode,
    ...(asrEndpoint ? { asrEndpoint } : {}),
    asrModel,
    asrKey: profile.engine === 'http' ? apiKey : '',
  })
  savePrivateJson(runtimeFile, {
    ...savedRuntime(),
    asrMode,
    ...(asrEndpoint ? { asrEndpoint } : {}),
    asrModel,
    asrKey: '',
  })
  if (profile.engine === 'local') {
    uiExtras = { ...uiExtras, localASRModel: profile.model }
    saveUiExtras(uiExtras)
  }
  credentialStore.update({ asrToken: profile.engine === 'http' ? apiKey : '' })
}

function applyTtsProviderToState(profile: TtsProviderProfile): void {
  preferencesStore.update({ speechEngine: profile.engine })
  uiExtras = {
    ...uiExtras,
    ...(profile.engine === 'cloud' && profile.model ? { ttsModel: profile.model } : {}),
    speechVoice: profile.engine === 'system' ? '' : profile.voice,
    ttsWorkspace: profile.engine === 'cloud' ? profile.workspace : '',
  }
  saveUiExtras(uiExtras)
  pushPreferencesToHelper()
}

async function testAsrConnection(input: ReturnType<typeof validateAsrProviderTest>): Promise<ProviderTestResult> {
  const t0 = Date.now()
  if (input.engine === 'local') {
    return {
      ok: true,
      latencyMs: Date.now() - t0,
      message: `本地引擎 ${input.model || 'SenseVoice-Small'} 无需网络连接`,
    }
  }
  const rawEndpoint = input.endpoint.trim()
  if (!rawEndpoint) return { ok: false, latencyMs: Date.now() - t0, message: '请填写 ASR Endpoint' }
  let url: URL
  try {
    url = new URL(rawEndpoint)
    if (!['http:', 'https:'].includes(url.protocol)) {
      return { ok: false, latencyMs: Date.now() - t0, message: 'Endpoint 必须以 http:// 或 https:// 开头' }
    }
  } catch {
    return { ok: false, latencyMs: Date.now() - t0, message: 'ASR Endpoint 格式无效' }
  }
  const storedToken = input.id ? credentialStore.getProviderToken(input.id) : ''
  const token = input.apiKey && input.apiKey.trim().length > 0 ? input.apiKey.trim() : storedToken
  const modelsUrl = rawEndpoint.includes('/audio/transcriptions')
    ? rawEndpoint.replace(/\/audio\/transcriptions.*$/, '/models')
    : `${rawEndpoint.replace(/\/+$/, '')}/models`
  const headers: Record<string, string> = {}
  if (token) headers.authorization = `Bearer ${token}`
  try {
    const resp = await fetch(modelsUrl, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(8000),
    })
    const latencyMs = Date.now() - t0
    if (resp.ok) {
      return { ok: true, latencyMs, message: `连接成功 · ${latencyMs}ms` }
    }
    const errBody = (await resp.text()).slice(0, 140)
    return { ok: false, latencyMs, message: `HTTP ${resp.status}: ${errBody || resp.statusText}` }
  } catch (error) {
    return { ok: false, latencyMs: Date.now() - t0, message: errorMessage(error) }
  }
}

function providerViews(): ModelProviderView[] {
  const activeId = providerStore.getActiveId()
  const tokens = credentialStore.read().providerTokens ?? {}
  return providerStore.getAll().map((p) => ({
    ...p,
    hasApiKey: (tokens[p.id] ?? '').length > 0,
    isActive: p.id === activeId,
  }))
}

async function applyProviderToBackend(profile: ModelProviderProfile, apiKey: string): Promise<void> {
  await applyRuntime({
    dialect: profile.dialect,
    baseUrl: profile.baseUrl,
    model: profile.model,
    ...(isHTTPDialect(profile.dialect) && profile.reasoningEffort
      ? { reasoningEffort: profile.reasoningEffort }
      : {}),
    apiKey,
  })
  savePrivateJson(runtimeFile, {
    ...savedRuntime(),
    dialect: profile.dialect,
    baseUrl: profile.baseUrl,
    model: profile.model,
    ...(isHTTPDialect(profile.dialect) && profile.reasoningEffort
      ? { reasoningEffort: profile.reasoningEffort }
      : {}),
    apiKey: '',
  })
  credentialStore.update({ llmToken: apiKey })
}

async function testProviderConnection(input: ReturnType<typeof validateProviderTest>): Promise<ProviderTestResult> {
  const t0 = Date.now()
  const storedToken = input.id ? credentialStore.getProviderToken(input.id) : ''
  const token = (input.apiKey !== undefined && input.apiKey.trim().length > 0)
    ? input.apiKey.trim()
    : storedToken

  if (!isHTTPDialect(input.dialect)) {
    const rawUrl = input.baseUrl.trim()
    if (rawUrl) {
      try {
        const parsed = new URL(rawUrl)
        if (!['ws:', 'wss:', 'http:', 'https:'].includes(parsed.protocol)) {
          return { ok: false, latencyMs: Date.now() - t0, message: 'URL 协议必须为 wss:// 或 https://' }
        }
      } catch {
        return { ok: false, latencyMs: Date.now() - t0, message: 'WebSocket URL 格式无效' }
      }
    }
    if (!token && input.dialect === 'openai_realtime' && (!rawUrl || rawUrl.includes('api.openai.com'))) {
      return { ok: false, latencyMs: Date.now() - t0, message: 'OpenAI Realtime 需要填写 API Key' }
    }
    if (!token && input.dialect === 'gemini_live' && (!rawUrl || rawUrl.includes('generativelanguage.googleapis.com'))) {
      return { ok: false, latencyMs: Date.now() - t0, message: 'Gemini Live 需要填写 API Key' }
    }
    return {
      ok: true,
      latencyMs: Date.now() - t0,
      message: 'WebSocket 配置校验通过（实际连接将在开启实时模式时建立）',
    }
  }

  const base = input.baseUrl.trim().replace(/\/+$/, '')
  if (!base) return { ok: false, latencyMs: Date.now() - t0, message: '请填写 API Base URL' }
  let modelsUrl: string
  try {
    const u = new URL(base)
    if (!['http:', 'https:'].includes(u.protocol)) {
      return { ok: false, latencyMs: Date.now() - t0, message: 'Base URL 必须以 http:// 或 https:// 开头' }
    }
    modelsUrl = `${base}/models`
  } catch {
    return { ok: false, latencyMs: Date.now() - t0, message: 'API Base URL 格式无效' }
  }

  const headers: Record<string, string> = {}
  if (token) headers.authorization = `Bearer ${token}`
  try {
    const resp = await fetch(modelsUrl, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(8000),
    })
    const latencyMs = Date.now() - t0
    if (resp.ok) {
      let models: string[] = []
      try {
        const body = (await resp.json()) as { data?: Array<{ id?: unknown }> }
        if (Array.isArray(body?.data)) {
          models = body.data
            .map((m) => (typeof m?.id === 'string' ? m.id : ''))
            .filter((id) => id.length > 0)
            .slice(0, 40)
        }
      } catch {
        // non-json response still counts as reachable 200
      }
      const targetModel = input.model.trim()
      const hasTarget = targetModel && models.includes(targetModel)
      const hint = hasTarget
        ? `连接成功，已找到模型 ${targetModel}`
        : models.length > 0
          ? `连接成功（共 ${models.length} 个模型）`
          : '连接成功'
      return { ok: true, latencyMs, message: `${hint} · ${latencyMs}ms`, models }
    }
    const errBody = (await resp.text()).slice(0, 180)
    return {
      ok: false,
      latencyMs,
      message: `HTTP ${resp.status}: ${errBody || resp.statusText}`,
    }
  } catch (error) {
    return {
      ok: false,
      latencyMs: Date.now() - t0,
      message: errorMessage(error),
    }
  }
}

function loadCompanionOrigin(): { x: number; y: number } | null {
  try {
    const raw = JSON.parse(readFileSync(COMPANION_BOUNDS_FILE, 'utf8')) as { x?: unknown; y?: unknown }
    if (typeof raw.x === 'number' && typeof raw.y === 'number') return { x: raw.x, y: raw.y }
  } catch {
    // first launch uses default bottom-centered position
  }
  return null
}

function saveCompanionOrigin(x: number, y: number): void {
  try {
    mkdirSync(previewPaths.supportDir, { recursive: true, mode: 0o700 })
    writeFileSync(COMPANION_BOUNDS_FILE, JSON.stringify({ x, y }), { encoding: 'utf8', mode: 0o600 })
  } catch {
    // best effort
  }
}

let uiExtras: UiExtras = loadUiExtras()
migrateLegacyProviderIfNeeded()
const backendSupervisor = new BackendSupervisor()
let backendPlan: BackendPlan | null = null
let desktopSessionAttempt = 0
let managedToken: string | null = null
const devRenderer = !app.isPackaged && process.env.ELECTRON_RENDERER_URL
  ? new URL(process.env.ELECTRON_RENDERER_URL)
  : null
const RENDERER_ROOT = devRenderer ?? resolve(__dirname, '../renderer')

let desktopState: DesktopState = {
  helper: { ...state.helper },
  connection: 'offline',
  phase: 'idle',
  phaseLabel: '',
  sessionId: null,
  live: false,
  driveMode: false,
  stopped: true,
  isSpeaking: false,
  micLevel: 0,
  transcript: null,
  drawMode: false,
  inkTool: uiExtras.inkTool,
  inkColor: uiExtras.inkColor,
  routeRepliesToCaptions: preferencesStore.get().routeRepliesToCaptions,
  language: preferencesStore.get().language,
  wakeMode: uiExtras.wakeMode,
  wakeWord: preferencesStore.get().wakeWord,
  tasks: [],
  lastReply: null,
  lastError: null,
  permissions: { ...state.permissions },
  credentials: credentialStore.summary(),
  updatedAt: Date.now(),
}

function broadcastDesktopState(): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('desktop:state', desktopState)
  }
}

function updateDesktopState(patch: Partial<DesktopState>): void {
  desktopState = { ...desktopState, ...patch, updatedAt: Date.now() }
  broadcastDesktopState()
  updateTray()
}

function senderRole(event: IpcMainInvokeEvent): ReturnType<typeof roleForWebContents> {
  return roleForWebContents(event.sender.id)
}

/** T7: every Electron window process + main PID is excluded from capture/tracking. */
function excludedPidList(): number[] {
  const pids = new Set<number>([process.pid])
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue
    try {
      const pid = win.webContents.getOSProcessId()
      if (pid > 0) pids.add(pid)
    } catch {
      // window teardown race
    }
  }
  return [...pids]
}

function pushExcludedPids(): void {
  if (!helper.running) return
  void helper
    .request('excludedPids.set', { pids: excludedPidList() }, 5000)
    .catch((error) => process.stderr.write(`[desktop] excludedPids.set failed: ${errorMessage(error)}\n`))
}

async function fetchRuntimeConfigView(): Promise<RuntimeConfigView | null> {
  const port = backendSupervisor.port
  if (!port || !managedToken) return null
  try {
    const response = await fetch(`http://127.0.0.1:${port}/v1/config`, {
      headers: { 'x-skydive-token': managedToken },
      signal: AbortSignal.timeout(2000),
    })
    if (!response.ok) return null
    const data = (await response.json()) as {
      llm?: Record<string, unknown>
      asr?: Record<string, unknown>
      has_token?: boolean
      asr_has_token?: boolean
      virtual_cursor?: boolean
    }
    const llm = data.llm ?? {}
    const asr = data.asr ?? {}
    return {
      dialect: typeof llm.dialect === 'string' ? llm.dialect : '',
      baseUrl: typeof llm.base_url === 'string' ? llm.base_url : '',
      model: typeof llm.model === 'string' ? llm.model : '',
      reasoningEffort: typeof llm.reasoning_effort === 'string' ? llm.reasoning_effort : 'low',
      hasApiKey: Boolean(llm.has_api_key ?? data.has_token),
      asrMode: typeof asr.mode === 'string' ? asr.mode : '',
      asrEndpoint: typeof asr.endpoint === 'string' ? asr.endpoint : '',
      asrModel: typeof asr.model === 'string' ? asr.model : '',
      hasAsrKey: Boolean(asr.has_api_key ?? data.asr_has_token),
      virtualCursor: Boolean(data.virtual_cursor),
    }
  } catch {
    return null
  }
}

const SHORTCUTS_FILE = join(previewPaths.supportDir, 'shortcuts.json')

function loadShortcuts(): Record<string, string> {
  try {
    const raw: unknown = JSON.parse(readFileSync(SHORTCUTS_FILE, 'utf8'))
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (ALLOWED_SHORTCUT_ACTIONS.has(k) && typeof v === 'string' && v.trim().length > 0) {
        out[k] = v.trim()
      }
    }
    return out
  } catch {
    return {}
  }
}

function saveShortcuts(bindings: Record<string, string>): void {
  mkdirSync(previewPaths.supportDir, { recursive: true, mode: 0o700 })
  const tmp = `${SHORTCUTS_FILE}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  writeFileSync(tmp, JSON.stringify(bindings, null, 2), { encoding: 'utf8', mode: 0o600 })
  chmodSync(tmp, 0o600)
  renameSync(tmp, SHORTCUTS_FILE)
  chmodSync(SHORTCUTS_FILE, 0o600)
}

let shortcutBindings: Record<string, string> = { ...DEFAULT_SHORTCUTS, ...loadShortcuts() }
let shortcutConflicts: string[] = []
let lastTraySignature = ''

function applyGlobalShortcuts(bindings: Record<string, string>): {
  conflicts: string[]
  invalid: string | null
} {
  const { parsed, duplicates, invalid } = resolveShortcutBindings(bindings)
  if (invalid) return { conflicts: [], invalid }

  globalShortcut.unregisterAll()
  const conflicts = new Set(duplicates)
  for (const { action, accelerator } of parsed) {
    if (duplicates.has(action)) continue
    try {
      const ok = globalShortcut.register(accelerator, () => {
        void handleGlobalShortcut(action)
      })
      if (!ok) {
        conflicts.add(action)
        process.stderr.write(`[desktop] globalShortcut.register failed for ${action} (${accelerator})\n`)
      }
    } catch (error) {
      conflicts.add(action)
      process.stderr.write(
        `[desktop] globalShortcut.register threw for ${action} (${accelerator}): ${errorMessage(error)}\n`,
      )
    }
  }
  return { conflicts: [...conflicts].sort(), invalid: null }
}

async function handleGlobalShortcut(action: string): Promise<void> {
  try {
    switch (action) {
      case 'toggleBar':
        toggleCompanionWindow()
        break
      case 'toggleLive':
      case 'toggleVoice':
        await setLiveState(!desktopState.live, uiExtras.wakeMode)
        break
      case 'toggleDraw': {
        const next = !state.spikeB.drawMode
        await setDrawMode(next)
        updateDesktopState({ drawMode: next })
        break
      }
      case 'emergencyStop':
        await stopDesktopSession()
        break
      default:
        break
    }
  } catch (error) {
    const message = errorMessage(error)
    process.stderr.write(`[desktop] shortcut ${action} failed: ${message}\n`)
    updateDesktopState({ lastError: message })
  }
}

async function fetchDeviceView(): Promise<DeviceView | null> {
  const port = backendSupervisor.port
  if (!port || !managedToken) return null
  try {
    const response = await fetch(`http://127.0.0.1:${port}/v1/device`, {
      headers: { 'x-skydive-token': managedToken },
      signal: AbortSignal.timeout(2000),
    })
    if (!response.ok) return null
    const d = (await response.json()) as Record<string, unknown>
    return {
      configuredTarget: typeof d.configured_target === 'string' ? d.configured_target : '',
      resolvedTarget: typeof d.resolved_target === 'string' ? d.resolved_target : '',
      adbSerial: typeof d.adb_serial === 'string' ? d.adb_serial : '',
      adbDevices: Array.isArray(d.adb_devices) ? d.adb_devices : [],
      permissions:
        typeof d.permissions === 'object' && d.permissions !== null && !Array.isArray(d.permissions)
          ? (d.permissions as Record<string, unknown>)
          : {},
    }
  } catch {
    return null
  }
}

async function updateDeviceView(patch: DevicePatch): Promise<DeviceView | null> {
  const port = backendSupervisor.port
  if (!port || !managedToken) throw new Error('not_ready')
  const body: Record<string, unknown> = {}
  if (patch.deviceTarget !== undefined) body.device_target = patch.deviceTarget
  if (patch.adbSerial !== undefined) body.adb_serial = patch.adbSerial
  const response = await fetch(`http://127.0.0.1:${port}/v1/device`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-skydive-token': managedToken },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  })
  if (!response.ok) throw new Error(`device_update_failed:${response.status}`)
  return await fetchDeviceView()
}

async function settingsSnapshot(): Promise<SettingsSnapshot> {
  return {
    preferences: { ...preferencesStore.get(), driveMode: desktopState.driveMode },
    extras: { ...uiExtras },
    runtime: await fetchRuntimeConfigView(),
    modelMode: providerStore.getMode(),
    activeHttpProviderId: providerStore.getActiveIdForMode('http'),
    activeLiveProviderId: providerStore.getActiveIdForMode('live'),
    providers: providerViews(),
    activeProviderId: providerStore.getActiveId(),
    asrProviders: asrProviderViews(),
    activeAsrProviderId: providerStore.getActiveAsrId(),
    ttsProviders: ttsProviderViews(),
    activeTtsProviderId: providerStore.getActiveTtsId(),
    credentials: credentialStore.summary(),
    permissions: { ...state.permissions },
    shortcuts: { ...shortcutBindings },
    shortcutConflicts: [...shortcutConflicts],
    backendReady: backendSupervisor.running,
    connection: desktopState.connection,
    lastError: desktopState.lastError,
    capabilities: [...state.helper.capabilities],
    unsupported: [...state.helper.unsupported],
  }
}

function pushPreferencesToHelper(): void {
  const prefs = { ...preferencesStore.get(), driveMode: desktopState.driveMode }
  updateDesktopState({
    routeRepliesToCaptions: prefs.routeRepliesToCaptions,
    language: prefs.language,
    wakeWord: prefs.wakeWord,
  })
  if (!helper.running) return
  void helper.request('preferences.updated', { ...prefs }, 5000).catch((error) => {
    process.stderr.write(`[desktop] preferences.updated failed: ${errorMessage(error)}\n`)
  })
}

const TRAY_ICON_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAABIAAAASCAYAAABWzo5XAAAAY0lEQVR4nL2TUQ7AIAhDqfe/M0v2J1kLDmL/xPpARLMhIdn36pl1CFFxalYg70KoJ97XP+JO/JtX9ShCTFWagcq6BkKynn+1sTkCRemMmGg2ysHCMNopKMJ+V8SArR6x//fqAT3gHQRwwKKNAAAAAElFTkSuQmCC'

function showWorkbenchWindow(): void {
  if (workbenchWindow && !workbenchWindow.isDestroyed()) {
    if (workbenchWindow.isMinimized()) workbenchWindow.restore()
    workbenchWindow.show()
    workbenchWindow.focus()
    return
  }
  createWorkbenchWindow()
}

function showCompanionWindow(): void {
  if (companionWindow && !companionWindow.isDestroyed()) {
    clampCompanionWindow()
    companionWindow.show()
    companionWindow.focus()
    return
  }
  createCompanionWindow()
}

function toggleCompanionWindow(): void {
  if (companionWindow && !companionWindow.isDestroyed() && companionWindow.isVisible()) {
    companionWindow.hide()
    return
  }
  showCompanionWindow()
}

function updateTray(): void {
  if (!tray) return
  const signature = `${desktopState.phase}|${desktopState.connection}`
  if (signature === lastTraySignature) return
  lastTraySignature = signature
  tray.setToolTip(`MiniSkydive · ${desktopState.phase} · ${desktopState.connection}`)
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: `阶段：${desktopState.phase}`, enabled: false },
      { label: `连接：${desktopState.connection}`, enabled: false },
      { type: 'separator' },
      { label: '显示悬浮条', click: () => showCompanionWindow() },
      { label: '设置…', click: () => openSettingsWindow() },
      { label: '历史…', click: () => openHistoryWindow() },
      { label: '开发者工作台', click: () => showWorkbenchWindow() },
      { type: 'separator' },
      { label: '退出 MiniSkydive', click: () => app.quit() },
    ]),
  )
}

function createTray(): void {
  if (tray) return
  const icon = nativeImage.createFromDataURL(
    `data:image/png;base64,${TRAY_ICON_BASE64}`,
  )
  icon.setTemplateImage(true)
  tray = new Tray(icon)
  tray.setToolTip('MiniSkydive')
  tray.on('click', () => showCompanionWindow())
  updateTray()
}

function solidWindowBackgroundColor(): string {
  return nativeTheme.shouldUseDarkColors ? '#121418' : '#f5f6f8'
}

function solidWindowOptions(): Partial<Electron.BrowserWindowConstructorOptions> {
  const base: Partial<Electron.BrowserWindowConstructorOptions> = {
    backgroundColor: solidWindowBackgroundColor(),
  }
  if (process.platform !== 'darwin') return base
  return {
    ...base,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 18 },
  }
}

nativeTheme.on('updated', () => {
  const bg = solidWindowBackgroundColor()
  for (const win of [settingsWindow, historyWindow, workbenchWindow]) {
    if (!win || win.isDestroyed()) continue
    if (win === workbenchWindow && spikeUI) continue
    win.setBackgroundColor(bg)
  }
})

function openSettingsWindow(): void {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.show()
    settingsWindow.focus()
    return
  }
  settingsWindow = new BrowserWindow({
    useContentSize: true,
    width: 760,
    height: 560,
    minWidth: 680,
    minHeight: 480,
    title: 'MiniSkydive Settings',
    ...solidWindowOptions(),
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  registerWindowRole(settingsWindow, 'settings')
  settingsWindow.on('closed', () => {
    settingsWindow = null
  })
  loadRenderer(settingsWindow, 'settings')
}

function openHistoryWindow(): void {
  if (historyWindow && !historyWindow.isDestroyed()) {
    historyWindow.show()
    historyWindow.focus()
    return
  }
  historyWindow = new BrowserWindow({
    width: 720,
    height: 640,
    minWidth: 560,
    minHeight: 440,
    title: 'MiniSkydive History',
    ...solidWindowOptions(),
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  registerWindowRole(historyWindow, 'history')
  historyWindow.on('closed', () => {
    historyWindow = null
  })
  loadRenderer(historyWindow, 'history')
}

function readInstallRecord(): InstallRecord | null {
  let recordPath = process.env.SKYDIVE_DESKTOP_INSTALL_RECORD
  if (!recordPath) {
    const home = process.env.HOME ?? ''
    if (!home) return null
    recordPath = join(home, 'Library', 'Application Support', 'Skydive-Agent', 'brain.json')
  }
  try {
    const record = JSON.parse(readFileSync(recordPath, 'utf8')) as Partial<InstallRecord>
    if (typeof record.python === 'string' && typeof record.root === 'string') {
      return { python: record.python, root: record.root }
    }
  } catch {
    // absent install record is a normal dev state
  }
  return null
}

/**
 * T5: start the managed Python backend (if a plan is found) and then ask the
 * helper to open a dry-run session. Only session.created opens text submit.
 * Spike bench/smoke runs do not auto-open so those measurements stay isolated.
 */
async function ensureDesktopSession(drive?: boolean): Promise<void> {
  if (process.env.MINISKYDIVE_SPIKE_BENCH === '1' || SMOKE) return
  if (!state.helper.ready) return
  if (desktopState.connection === 'connecting' || (desktopState.connection === 'connected' && !desktopState.stopped)) return
  updateDesktopState({ connection: 'connecting', lastError: null, live: false, driveMode: false })
  const attempt = ++desktopSessionAttempt
  const savedDrive = preferencesStore.get().driveMode
  let requestedDrive = drive ?? savedDrive
  let drivePermissionNotice: string | null = null
  if (requestedDrive) {
    await refreshPermissions()
    if (attempt !== desktopSessionAttempt) return
    if (state.permissions.screen !== 'granted' || state.permissions.accessibility !== 'granted') {
      requestedDrive = false
      drivePermissionNotice = '开启桌面控制需要屏幕录制和辅助功能权限，当前为演练模式'
    }
  }
  pushExcludedPids()
  try {
    if (!backendPlan) {
      backendPlan = resolveBackendPlan({
        bundlePath: app.isPackaged ? resolve(process.resourcesPath, '../..') : resolve(__dirname, '../..'),
        supportDir: previewPaths.supportDir,
        installRecord: readInstallRecord(),
      })
      if (!backendPlan) {
        throw new Error('未找到 Python 运行时，请检查项目 .venv 和 config.toml')
      }
    }
    if (!backendSupervisor.running) {
      mkdirSync(previewPaths.supportDir, { recursive: true, mode: 0o700 })
      managedToken = randomBytes(32).toString('hex')
      await backendSupervisor.start({
        plan: backendPlan,
        host: '127.0.0.1',
        port: previewPaths.port,
        env: backendEnvironment(previewPaths),
        logFilePath: join(previewPaths.logDir, 'backend.log'),
        managedToken,
      })
    }
    if (attempt !== desktopSessionAttempt) return
    const backendPort = backendSupervisor.port
    if (!backendPort) throw new Error('Python 服务未就绪')
    const saved = savedRuntime()
    const { llmToken, asrToken } = credentialStore.read()
    const activeProvider = providerStore.getActive()
    const activeProviderToken = activeProvider ? credentialStore.getProviderToken(activeProvider.id) : llmToken
    const activeAsr = providerStore.getActiveAsr()
    const activeAsrToken = activeAsr
      ? (activeAsr.engine === 'http' ? credentialStore.getProviderToken(activeAsr.id) : '')
      : asrToken
    const asrPatch = activeAsr
      ? {
          asrMode: activeAsr.engine,
          ...(activeAsr.engine === 'http' && activeAsr.endpoint ? { asrEndpoint: activeAsr.endpoint } : {}),
          ...(activeAsr.model ? { asrModel: activeAsr.model } : {}),
          ...(activeAsr.engine === 'http' && activeAsrToken ? { asrKey: activeAsrToken } : {}),
        }
      : {
          ...(saved.asrMode !== undefined ? { asrMode: saved.asrMode } : {}),
          ...(saved.asrEndpoint !== undefined ? { asrEndpoint: saved.asrEndpoint } : {}),
          ...(saved.asrModel !== undefined ? { asrModel: saved.asrModel } : {}),
          ...(asrToken ? { asrKey: asrToken } : {}),
        }
    const startupPatch = activeProvider
      ? {
          dialect: activeProvider.dialect,
          baseUrl: activeProvider.baseUrl,
          model: activeProvider.model,
          ...(isHTTPDialect(activeProvider.dialect) && activeProvider.reasoningEffort
            ? { reasoningEffort: activeProvider.reasoningEffort }
            : {}),
          apiKey: activeProviderToken,
          ...asrPatch,
        }
      : providerStore.getAll().length > 0
        ? { apiKey: '', ...asrPatch }
        : { ...saved, ...(llmToken && { apiKey: llmToken }), ...asrPatch }
    if (Object.keys(startupPatch).length > 0) {
      await applyRuntime(startupPatch)
    }
    if (attempt !== desktopSessionAttempt) return
    const endpoint = `ws://127.0.0.1:${backendPort}/v1/session`
    const data = await helper.request(
      'session.open',
      {
        endpoint,
        mode: requestedDrive ? 'drive' : 'dry-run',
        live: false,
        excludedPids: excludedPidList(),
        companionHost: 'none',
        authToken: managedToken ?? undefined,
      },
      17000,
    )
    if (attempt !== desktopSessionAttempt) return
    const driveMode = requestedDrive && data.driveMode === true
    updateDesktopState({
      connection: 'connected', driveMode, tasks: [], transcript: null, lastReply: null,
      sessionId: typeof data.session === 'string' ? data.session : null,
      stopped: false,
      lastError: requestedDrive && !driveMode ? '未取得设备控制权，当前为演练模式' : drivePermissionNotice,
    })
  } catch (error) {
    if (attempt !== desktopSessionAttempt) return
    updateDesktopState({ lastError: errorMessage(error), connection: 'offline', stopped: true, driveMode: false })
  }
}

async function stopDesktopSession(): Promise<void> {
  ++desktopSessionAttempt
  updateDesktopState({ stopped: true, driveMode: false, live: false, micLevel: 0, isSpeaking: false, transcript: null })
  if (helper.running) await helper.request('session.stop', { reason: 'user_stop' }, 5000)
}

async function requireSession(): Promise<void> {
  if (desktopState.stopped) await ensureDesktopSession()
  if (!helper.running || desktopState.connection !== 'connected' || desktopState.stopped) {
    throw new Error(desktopState.lastError || '请等待会话连接')
  }
}

function isPermissionKind(value: unknown): value is PermissionKind {
  return typeof value === 'string' && (PERMISSION_KINDS as readonly string[]).includes(value)
}

function isPermissionStatus(value: unknown): value is PermissionStatus {
  return (
    typeof value === 'string' && (PERMISSION_STATUSES as readonly string[]).includes(value)
  )
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function updateState(mutator: (draft: SpikeAState) => void): void {
  const draft: SpikeAState = {
    helper: { ...state.helper, capabilities: [...state.helper.capabilities], unsupported: [...state.helper.unsupported] },
    permissions: { ...state.permissions },
    probe: state.probe,
    spikeB: {
      ...state.spikeB,
      queue: { ...state.spikeB.queue },
      lastStop: state.spikeB.lastStop ? { ...state.spikeB.lastStop } : null,
    },
    lastUpdated: Date.now(),
  }
  mutator(draft)
  state = draft
  desktopState = {
    ...desktopState,
    helper: { ...state.helper },
    permissions: { ...state.permissions },
    credentials: credentialStore.summary(),
    updatedAt: Date.now(),
  }
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('spike-a:state', state)
  }
  broadcastDesktopState()
}

function applyPermissions(value: unknown): void {
  if (typeof value !== 'object' || value === null) return
  const record = value as Record<string, unknown>
  updateState((draft) => {
    for (const kind of PERMISSION_KINDS) {
      const status = record[kind]
      if (isPermissionStatus(status)) draft.permissions[kind] = status
    }
  })
}

function resolveHelperPath(): string {
  if (process.env.MINISKYDIVE_HELPER_PATH) return process.env.MINISKYDIVE_HELPER_PATH
  if (app.isPackaged) {
    return join(process.resourcesPath, '..', 'Helpers', 'MiniSkydiveHelper')
  }
  return resolve(__dirname, '../../../app/.build/debug/MiniSkydiveHelper')
}

function startHelper(): void {
  const helperPath = resolveHelperPath()
  const windowsHelperPath =
    process.env.MINISKYDIVE_WINDOWS_HELPER_PATH ?? resolve(__dirname, '../../../windows/helper.py')
  const linuxHelperPath =
    process.env.MINISKYDIVE_LINUX_HELPER_PATH ?? resolve(__dirname, '../../../linux/helper.py')
  const launch = helperLaunchSpec(process.platform, {
    darwinHelperPath: helperPath,
    windowsHelperPath,
    linuxHelperPath,
    pythonPath: process.env.MINISKYDIVE_PYTHON,
  })
  if (process.platform === 'darwin' && !existsSync(helperPath)) {
    updateState((draft) => {
      draft.helper.running = false
      draft.helper.ready = false
      draft.helper.pid = null
      draft.helper.lastError = `Helper not found: ${helperPath}`
    })
    return
  }
  try {
    helper.start(launch.command, launch.args)
    updateState((draft) => {
      draft.helper = {
        running: true,
        ready: false,
        pid: helper.pid,
        capabilities: [],
        unsupported: [],
        companionHost: null,
        lastError: null,
      }
      draft.probe = null
    })
  } catch (error) {
    updateState((draft) => {
      draft.helper.running = false
      draft.helper.ready = false
      draft.helper.lastError = errorMessage(error)
    })
  }
}

async function refreshPermissions(): Promise<void> {
  if (!helper.running) return
  try {
    const data = await helper.request('permissions.get', {}, 5000)
    applyPermissions(data.permissions)
    if (SMOKE) {
      console.error(`[spike-a smoke] permissions ${JSON.stringify(data.permissions)}`)
      setTimeout(() => app.quit(), 300)
    }
  } catch (error) {
    updateState((draft) => {
      draft.helper.lastError = errorMessage(error)
    })
  }
}

async function requestPermission(kind: PermissionKind): Promise<void> {
  if (!helper.running) throw new Error('Helper is not running')
  await helper.request('permissions.request', { kind }, 5000)
  await refreshPermissions()
}

async function probe(kind: 'screen' | 'mic'): Promise<ProbeResult> {
  if (!helper.running) throw new Error('Helper is not running')
  const data = await helper.request('permissions.get', { kind, probe: true }, 15000)
  applyPermissions(data.permissions)
  const rawProbe = data.probe
  if (typeof rawProbe !== 'object' || rawProbe === null) {
    throw new Error('Helper returned no probe result')
  }
  const probeRecord = rawProbe as Record<string, unknown>
  const result: ProbeResult = { ...probeRecord, ok: probeRecord.ok === true, kind }
  updateState((draft) => {
    draft.probe = result
  })
  return result
}

async function restartHelper(): Promise<void> {
  await helper.shutdown(1500)
  updateState((draft) => {
    draft.helper = {
      running: false,
      ready: false,
      pid: null,
      capabilities: [],
      unsupported: [],
      companionHost: null,
      lastError: null,
    }
  })
  startHelper()
}

// ---------------------------------------------------------------------------
// Spike B / C: companion host, test workbench, queue + native stop
// ---------------------------------------------------------------------------

function startQueue(): void {
  if (queueTimer) clearInterval(queueTimer)
  updateState((draft) => {
    draft.spikeB.queue = { running: true, steps: 0, stoppedBy: null }
  })
  queueTimer = setInterval(() => {
    if (!state.spikeB.queue.running) return
    updateState((draft) => {
      draft.spikeB.queue.steps += 1
    })
  }, 250)
  queueTimer.unref?.()
}

function stopQueue(source: string, isDouble = false): void {
  if (queueTimer) {
    clearInterval(queueTimer)
    queueTimer = null
  }
  const at = Date.now()
  updateState((draft) => {
    draft.spikeB.queue.running = false
    draft.spikeB.queue.stoppedBy = source
    draft.spikeB.lastStop = { source, double: isDouble, at }
  })
  if (state.spikeB.drawMode) void setDrawMode(false)
}

function companionSubmit(text: string): void {
  const trimmed = text.trim()
  if (!trimmed) return
  updateState((draft) => {
    draft.spikeB.lastSubmitted = trimmed
  })
}

async function setLevelTop(top: boolean): Promise<void> {
  updateState((draft) => {
    draft.spikeB.levelTop = top
  })
  if (companionWindow && !companionWindow.isDestroyed()) {
    companionWindow.setAlwaysOnTop(
      true,
      top ? 'screen-saver' : 'floating',
      top ? 1 : 0,
    )
  }
  if (spikeArgs.companion === 'swift' && helper.running) {
    try {
      await helper.request('spike.companion.level', { top }, 2000)
    } catch {
      // Helper may be restarting; the state is still recorded.
    }
  }
}

function createInkWindow(): void {
  if (inkWindow) return
  const display = screen.getPrimaryDisplay()
  inkWindow = new BrowserWindow({
    x: display.bounds.x,
    y: display.bounds.y,
    width: display.bounds.width,
    height: display.bounds.height,
    frame: false,
    transparent: true,
    hasShadow: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    fullscreenable: false,
    focusable: true,
    title: 'MiniSkydive Spike Ink Overlay',
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  inkWindow.setAlwaysOnTop(true, 'screen-saver', 0)
  inkWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  inkWindow.setIgnoreMouseEvents(false)
  loadRenderer(inkWindow, 'ink')
  inkWindow.on('closed', () => {
    inkWindow = null
    if (state.spikeB.drawMode) {
      updateState((draft) => {
        draft.spikeB.drawMode = false
      })
      void setLevelTop(false)
    }
  })
}

async function setDrawMode(on: boolean): Promise<void> {
  if (state.spikeB.drawMode === on) return
  if (on) {
    createInkWindow()
    updateState((draft) => {
      draft.spikeB.drawMode = true
    })
    await setLevelTop(true)
  } else {
    if (inkWindow) {
      inkWindow.destroy()
      inkWindow = null
    }
    updateState((draft) => {
      draft.spikeB.drawMode = false
    })
    await setLevelTop(false)
  }
}

function createCompanionWindow(): void {
  if (companionWindow) return
  const display = screen.getPrimaryDisplay()
  const size = { width: 632, height: 112 }
  const saved = loadCompanionOrigin()
  const origin = saved
    ? clampCompanionBounds({ ...saved, ...size }, screen.getAllDisplays().map((d) => d.workArea)) ?? saved
    : defaultCompanionOrigin(size, display.workArea)
  companionWindow = new BrowserWindow({
    x: Math.round(origin.x),
    y: Math.round(origin.y),
    width: size.width,
    height: size.height,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    skipTaskbar: true,
    fullscreenable: false,
    alwaysOnTop: true,
    type: 'panel',
    acceptFirstMouse: true,
    title: 'MiniSkydive Companion',
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  registerWindowRole(companionWindow, 'companion')
  companionWindow.setAlwaysOnTop(
    true,
    state.spikeB.levelTop ? 'screen-saver' : 'floating',
    state.spikeB.levelTop ? 1 : 0,
  )
  companionWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  companionWindow.on('moved', () => {
    clampCompanionWindow()
    if (companionWindow && !companionWindow.isDestroyed()) {
      const b = companionWindow.getBounds()
      saveCompanionOrigin(b.x, b.y)
    }
  })
  companionWindow.on('closed', () => {
    companionWindow = null
  })
  loadRenderer(companionWindow, 'companion')
}

function clampCompanionWindow(): void {
  if (!companionWindow || companionWindow.isDestroyed()) return
  const bounds = companionWindow.getBounds()
  const visibleFrames = screen.getAllDisplays().map((display) => display.workArea)
  const origin = clampCompanionBounds(bounds, visibleFrames)
  if (origin) {
    companionWindow.setPosition(Math.round(origin.x), Math.round(origin.y))
  }
}

async function captureProbe(includeOwnWindows: boolean): Promise<CaptureProbeResult> {
  if (!helper.running) return { ok: false, frames: 0, error: 'helper_not_running' }
  try {
    const targetDisplay =
      workbenchWindow && !workbenchWindow.isDestroyed()
        ? screen.getDisplayMatching(workbenchWindow.getBounds())
        : screen.getPrimaryDisplay()
    const data = await helper.request(
      'spike.capture.probe',
      {
        excludedPids: excludedPidList(),
        includeOwnWindows,
        displayId: targetDisplay.id,
      },
      15000,
    )
    const result: CaptureProbeResult = {
      ok: data.ok === true,
      frames: typeof data.frames === 'number' ? data.frames : 0,
    }
    if (typeof data.width === 'number') result.width = data.width
    if (typeof data.height === 'number') result.height = data.height
    if (typeof data.displayId === 'number') result.displayId = data.displayId
    if (typeof data.error === 'string') result.error = data.error
    if (typeof data.imagePath === 'string') {
      try {
        const jpeg = readFileSync(data.imagePath)
        result.dataUrl = `data:image/jpeg;base64,${jpeg.toString('base64')}`
        try {
          unlinkSync(data.imagePath)
        } catch {
          // temp file cleanup is best-effort
        }
      } catch (error) {
        result.error = errorMessage(error)
      }
    }
    return result
  } catch (error) {
    return { ok: false, frames: 0, error: errorMessage(error) }
  }
}

function isTrustedSender(event: IpcMainInvokeEvent): boolean {
  const frame = event.senderFrame
  for (const window of [workbenchWindow, companionWindow, inkWindow]) {
    if (window && !window.isDestroyed() && frame === window.webContents.mainFrame) {
      return true
    }
  }
  return false
}

function assertTrustedSender(event: IpcMainInvokeEvent): void {
  if (!isTrustedSender(event)) throw new Error('Untrusted IPC sender')
}

async function setLiveState(on: boolean, wake: boolean): Promise<void> {
  if (on) {
    await requireSession()
    await refreshPermissions()
    if (state.permissions.mic !== 'granted') {
      if (state.permissions.mic === 'not_determined') await requestPermission('mic')
      throw new Error('请授予麦克风权限后再开启语音')
    }
  }
  await helper.request('live.set', { on, wakeMode: wake }, 5000)
  updateDesktopState({ live: on, wakeMode: wake, lastError: null, micLevel: 0, isSpeaking: false })
}

function registerDesktopIpc(): void {
  const desktopRoles = ['workbench', 'settings', 'history', 'companion'] as const
  ipcMain.handle('desktop:get-state', (event) => {
    requireTrustedSender(event.senderFrame?.url, RENDERER_ROOT, senderRole(event), desktopRoles)
    return desktopState
  })
  ipcMain.handle('desktop:submit-text', async (event, text: unknown) => {
    requireTrustedSender(
      event.senderFrame?.url,
      RENDERER_ROOT,
      senderRole(event),
      ['workbench', 'companion'],
    )
    const value = validateSubmitText(text)
    await requireSession()
    updateDesktopState({ lastError: null, transcript: null, lastReply: null })
    const data = await helper.request('text.submit', { text: value }, 5000)
    return { accepted: data.accepted === true }
  })
  ipcMain.handle('desktop:stop', async (event) => {
    requireTrustedSender(event.senderFrame?.url, RENDERER_ROOT, senderRole(event), desktopRoles)
    await stopDesktopSession()
  })
  ipcMain.handle('desktop:set-live', async (event, on: unknown, wakeMode?: unknown) => {
    requireTrustedSender(
      event.senderFrame?.url,
      RENDERER_ROOT,
      senderRole(event),
      ['workbench', 'companion', 'settings'],
    )
    if (typeof on !== 'boolean') throw new Error('invalid_params')
    const wake = typeof wakeMode === 'boolean' ? wakeMode : uiExtras.wakeMode
    await setLiveState(on, wake)
  })
  ipcMain.handle('desktop:reconnect', async (event) => {
    requireTrustedSender(event.senderFrame?.url, RENDERER_ROOT, senderRole(event), desktopRoles)
    if (!helper.running) startHelper()
    else await ensureDesktopSession()
  })
  ipcMain.handle('desktop:dismiss-bubble', (event) => {
    requireTrustedSender(event.senderFrame?.url, RENDERER_ROOT, senderRole(event), desktopRoles)
    updateDesktopState({ transcript: null, lastReply: null })
  })
  ipcMain.handle('desktop:dismiss-error', (event) => {
    requireTrustedSender(event.senderFrame?.url, RENDERER_ROOT, senderRole(event), desktopRoles)
    updateDesktopState({ lastError: null })
  })
  ipcMain.handle('desktop:set-draw-mode', async (event, on: unknown, tool?: unknown, color?: unknown) => {
    requireTrustedSender(
      event.senderFrame?.url,
      RENDERER_ROOT,
      senderRole(event),
      ['workbench', 'companion'],
    )
    if (typeof on !== 'boolean') throw new Error('invalid_params')
    const nextTool: InkToolKind = tool === 'marker' ? 'marker' : tool === 'pen' ? 'pen' : uiExtras.inkTool
    const nextColor = typeof color === 'string' && color.length > 0 ? color : uiExtras.inkColor
    uiExtras = { ...uiExtras, inkTool: nextTool, inkColor: nextColor }
    saveUiExtras(uiExtras)
    await setDrawMode(on)
    updateDesktopState({ drawMode: on, inkTool: nextTool, inkColor: nextColor })
  })
  ipcMain.handle('desktop:clear-ink', async (event) => {
    requireTrustedSender(
      event.senderFrame?.url,
      RENDERER_ROOT,
      senderRole(event),
      ['workbench', 'companion'],
    )
    if (inkWindow && !inkWindow.isDestroyed()) {
      inkWindow.webContents.send('ink:clear')
    }
    if (state.spikeB.drawMode) await setDrawMode(false)
    updateDesktopState({ drawMode: false })
  })
  ipcMain.handle('desktop:set-route-captions', (event, on: unknown) => {
    requireTrustedSender(
      event.senderFrame?.url,
      RENDERER_ROOT,
      senderRole(event),
      ['workbench', 'companion', 'settings'],
    )
    if (typeof on !== 'boolean') throw new Error('invalid_params')
    preferencesStore.update({ routeRepliesToCaptions: on })
    pushPreferencesToHelper()
  })
  ipcMain.handle('desktop:set-companion-height', (event, height: unknown) => {
    requireTrustedSender(
      event.senderFrame?.url,
      RENDERER_ROOT,
      senderRole(event),
      ['companion'],
    )
    if (!companionWindow || companionWindow.isDestroyed()) return
    if (typeof height !== 'number' || !Number.isFinite(height)) return
    const targetH = Math.max(108, Math.min(580, Math.round(height)))
    const bounds = companionWindow.getBounds()
    if (bounds.height === targetH) return
    const bottomY = bounds.y + bounds.height
    const nextY = bottomY - targetH
    companionWindow.setBounds({ x: bounds.x, y: nextY, width: bounds.width, height: targetH }, false)
  })
  ipcMain.handle('desktop:open-settings', (event) => {
    requireTrustedSender(event.senderFrame?.url, RENDERER_ROOT, senderRole(event), desktopRoles)
    openSettingsWindow()
  })
  ipcMain.handle('desktop:open-history', (event) => {
    requireTrustedSender(event.senderFrame?.url, RENDERER_ROOT, senderRole(event), desktopRoles)
    openHistoryWindow()
  })
  ipcMain.handle('desktop:open-workbench', (event) => {
    requireTrustedSender(event.senderFrame?.url, RENDERER_ROOT, senderRole(event), desktopRoles)
    showWorkbenchWindow()
  })
  ipcMain.handle('desktop:request-permission', async (event, kind: unknown) => {
    requireTrustedSender(event.senderFrame?.url, RENDERER_ROOT, senderRole(event), desktopRoles)
    if (!isPermissionKind(kind)) throw new Error('Invalid permission kind')
    await requestPermission(kind)
  })
  ipcMain.handle('desktop:open-system-settings', async (event, kind: unknown) => {
    requireTrustedSender(event.senderFrame?.url, RENDERER_ROOT, senderRole(event), desktopRoles)
    if (!isPermissionKind(kind)) throw new Error('Invalid permission kind')
    const pane: Record<PermissionKind, string> = {
      screen: 'Privacy_ScreenCapture',
      mic: 'Privacy_Microphone',
      accessibility: 'Privacy_Accessibility',
    }
    await shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${pane[kind]}`)
  })
  ipcMain.handle('desktop:task-action', async (event, action: unknown, taskId: unknown) => {
    requireTrustedSender(
      event.senderFrame?.url,
      RENDERER_ROOT,
      senderRole(event),
      ['history', 'workbench', 'companion'],
    )
    if (action !== 'activate' && action !== 'dismiss') throw new Error('invalid_params')
    if (typeof taskId !== 'string' || taskId.length === 0) throw new Error('invalid_params')
    if (!helper.running) throw new Error('not_ready')
    await helper.request(action === 'activate' ? 'task.activate' : 'task.dismiss', { taskId }, 5000)
  })
  ipcMain.handle('desktop:clear-finished', (event) => {
    requireTrustedSender(
      event.senderFrame?.url,
      RENDERER_ROOT,
      senderRole(event),
      ['history', 'workbench', 'companion'],
    )
    updateDesktopState({ tasks: desktopState.tasks.filter((task) => task.state === 'active') })
  })
  ipcMain.handle('desktop:quit', (event) => {
    requireTrustedSender(
      event.senderFrame?.url,
      RENDERER_ROOT,
      senderRole(event),
      ['workbench', 'companion'],
    )
    app.quit()
  })
}

async function applyRuntime(p: ReturnType<typeof validateRuntimePatch>): Promise<void> {
  if (!backendSupervisor.port || !managedToken) throw new Error('not_ready')
  const body: Record<string, unknown> = {}
  const llmPayload: Record<string, unknown> = {}
  if (p.dialect !== undefined) llmPayload.dialect = p.dialect
  if (p.baseUrl !== undefined) llmPayload.base_url = p.baseUrl
  if (p.model !== undefined) llmPayload.model = p.model
  if (p.reasoningEffort !== undefined) llmPayload.reasoning_effort = p.reasoningEffort
  if (p.apiKey !== undefined) llmPayload.api_key = p.apiKey
  if (Object.keys(llmPayload).length > 0) body.llm = llmPayload
  const asrPayload: Record<string, unknown> = {}
  if (p.asrMode !== undefined) asrPayload.mode = p.asrMode
  if (p.asrEndpoint !== undefined) asrPayload.endpoint = p.asrEndpoint
  if (p.asrModel !== undefined) asrPayload.model = p.asrModel
  if (p.asrKey !== undefined) asrPayload.api_key = p.asrKey
  if (Object.keys(asrPayload).length > 0) body.asr = asrPayload
  if (p.virtualCursor !== undefined) body.virtual_cursor = p.virtualCursor
  const response = await fetch(`http://127.0.0.1:${backendSupervisor.port}/v1/config`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-skydive-token': managedToken },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  })
  if (!response.ok) throw new Error(`config_update_failed:${response.status}`)
}

function registerSettingsIpc(): void {
  const requireSettings = (event: IpcMainInvokeEvent): void =>
    requireTrustedSender(event.senderFrame?.url, RENDERER_ROOT, senderRole(event), ['settings'])
  const requireSettingsOrCompanion = (event: IpcMainInvokeEvent): void =>
    requireTrustedSender(event.senderFrame?.url, RENDERER_ROOT, senderRole(event), ['settings', 'companion'])

  ipcMain.handle('settings:get', async (event) => {
    requireSettingsOrCompanion(event)
    return await settingsSnapshot()
  })
  ipcMain.handle('settings:update-extras', async (event, patch: unknown) => {
    requireSettings(event)
    if (typeof patch === 'object' && patch !== null && !Array.isArray(patch)) {
      const p = patch as Partial<UiExtras>
      uiExtras = {
        ...uiExtras,
        ...(p.languageChoice === 'system' || p.languageChoice === 'zh-Hans' || p.languageChoice === 'en' ? { languageChoice: p.languageChoice } : {}),
        ...(typeof p.wakeMode === 'boolean' ? { wakeMode: p.wakeMode } : {}),
        ...(typeof p.localASRModel === 'string' ? { localASRModel: p.localASRModel } : {}),
        ...(typeof p.speechVoice === 'string' ? { speechVoice: p.speechVoice } : {}),
        ...(typeof p.speechPitch === 'number' && Number.isFinite(p.speechPitch) ? { speechPitch: Math.min(2, Math.max(0.5, p.speechPitch)) } : {}),
        ...(typeof p.speechRate === 'number' && Number.isFinite(p.speechRate) ? { speechRate: Math.min(2, Math.max(0.5, p.speechRate)) } : {}),
        ...(typeof p.ttsModel === 'string' ? { ttsModel: p.ttsModel } : {}),
        ...(typeof p.ttsWorkspace === 'string' ? { ttsWorkspace: p.ttsWorkspace } : {}),
      }
      saveUiExtras(uiExtras)
      updateDesktopState({ wakeMode: uiExtras.wakeMode })
    }
    return await settingsSnapshot()
  })
  ipcMain.handle('settings:open-system-settings', async (event, kind: unknown) => {
    requireSettings(event)
    if (!isPermissionKind(kind)) throw new Error('Invalid permission kind')
    const pane: Record<PermissionKind, string> = {
      screen: 'Privacy_ScreenCapture',
      mic: 'Privacy_Microphone',
      accessibility: 'Privacy_Accessibility',
    }
    await shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${pane[kind]}`)
  })
  ipcMain.handle('settings:relaunch', (event) => {
    requireSettings(event)
    app.relaunch()
    app.quit()
  })
  ipcMain.handle('settings:reconnect', async (event) => {
    requireSettings(event)
    await ensureDesktopSession()
  })
  ipcMain.handle('settings:import-legacy-preferences', async (event) => {
    requireSettings(event)
    const domain = process.env.SKYDIVE_LEGACY_DEFAULTS_DOMAIN ?? 'ai.miniskydive.app.dev'
    const data = readLegacyDefaultsDomain(domain)
    if (!data) throw new Error('legacy_defaults_not_found')
    const patch = mapLegacyPreferences(data)
    if (Object.keys(patch).length === 0) throw new Error('legacy_defaults_empty')
    preferencesStore.update(patch)
    pushPreferencesToHelper()
    return await settingsSnapshot()
  })
  ipcMain.handle('settings:get-device', async (event) => {
    requireSettings(event)
    return await fetchDeviceView()
  })
  ipcMain.handle('settings:set-device', async (event, patch: unknown) => {
    requireSettings(event)
    const device = validateDevicePatch(patch)
    if (desktopState.driveMode || desktopState.live) await stopDesktopSession()
    return await updateDeviceView(device)
  })
  ipcMain.handle('settings:update-preferences', async (event, patch: unknown) => {
    requireSettings(event)
    const { driveMode, ...prefs } = validateSettingsPatch(patch)
    if (driveMode !== undefined && driveMode !== desktopState.driveMode) {
      if (desktopState.connection !== 'connected') throw new Error('请先连接 Python 服务')
      if (driveMode) {
        await refreshPermissions()
        if (state.permissions.screen !== 'granted' || state.permissions.accessibility !== 'granted') {
          throw new Error('开启桌面控制需要屏幕录制和辅助功能权限')
        }
      }
      await stopDesktopSession()
      await ensureDesktopSession(driveMode)
      if (desktopState.driveMode !== driveMode) throw new Error(desktopState.lastError || '模式切换失败')
    }
    const prefPatch = driveMode !== undefined ? { ...prefs, driveMode } : prefs
    if (Object.keys(prefPatch).length) preferencesStore.update(prefPatch)
    pushPreferencesToHelper()
    return await settingsSnapshot()
  })
  ipcMain.handle('settings:update-credentials', async (event, patch: unknown) => {
    requireSettings(event)
    credentialStore.update(validateCredentialPatch(patch))
    return await settingsSnapshot()
  })
  ipcMain.handle('settings:update-runtime', async (event, patch: unknown) => {
    requireSettingsOrCompanion(event)
    const p = validateRuntimePatch(patch)
    await applyRuntime(p)
    const { apiKey, asrKey, ...publicFields } = p
    savePrivateJson(runtimeFile, {
      ...savedRuntime(), ...publicFields,
      ...(apiKey !== undefined ? { apiKey: '' } : {}),
      ...(asrKey !== undefined ? { asrKey: '' } : {}),
    })
    const credPatch: { llmToken?: string; asrToken?: string } = {}
    if (p.apiKey !== undefined) credPatch.llmToken = p.apiKey.trim()
    if (p.asrKey !== undefined) credPatch.asrToken = p.asrKey.trim()
    if (Object.keys(credPatch).length > 0) credentialStore.update(credPatch)
    if (p.apiKey !== undefined) {
      const activeId = providerStore.getActiveId()
      if (activeId) credentialStore.setProviderToken(activeId, p.apiKey)
    }
    return await settingsSnapshot() // write -> read back
  })
  ipcMain.handle('settings:providers-set-mode', async (event, rawMode: unknown) => {
    requireSettings(event)
    const mode = validateProviderMode(rawMode)
    const target = providerStore.setMode(mode)
    if (backendSupervisor.port && managedToken) {
      if (target) {
        await applyProviderToBackend(target, credentialStore.getProviderToken(target.id))
      } else {
        await applyRuntime({ apiKey: '' })
      }
    }
    return await settingsSnapshot()
  })
  ipcMain.handle('settings:providers-upsert', async (event, patch: unknown) => {
    requireSettings(event)
    const p = validateProviderUpsert(patch)
    const saved = providerStore.upsert({
      id: p.id,
      name: p.name,
      dialect: p.dialect,
      baseUrl: p.baseUrl,
      model: p.model,
      reasoningEffort: p.reasoningEffort,
      activate: p.activate,
    })
    if (p.clearApiKey) {
      credentialStore.setProviderToken(saved.id, '')
    } else if (p.apiKey !== undefined && p.apiKey.trim().length > 0) {
      credentialStore.setProviderToken(saved.id, p.apiKey.trim())
    }
    if (providerStore.getActiveId() === saved.id && backendSupervisor.port && managedToken) {
      await applyProviderToBackend(saved, credentialStore.getProviderToken(saved.id))
    }
    return await settingsSnapshot()
  })
  ipcMain.handle('settings:providers-activate', async (event, rawId: unknown) => {
    requireSettings(event)
    const id = validateProviderId(rawId)
    const target = providerStore.activate(id)
    if (backendSupervisor.port && managedToken) {
      await applyProviderToBackend(target, credentialStore.getProviderToken(target.id))
    }
    return await settingsSnapshot()
  })
  ipcMain.handle('settings:providers-delete', async (event, rawId: unknown) => {
    requireSettings(event)
    const id = validateProviderId(rawId)
    const prevActiveId = providerStore.getActiveId()
    const { nextActive } = providerStore.remove(id)
    credentialStore.deleteProviderToken(id)
    if (prevActiveId === id && backendSupervisor.port && managedToken) {
      if (nextActive) {
        await applyProviderToBackend(nextActive, credentialStore.getProviderToken(nextActive.id))
      } else {
        await applyRuntime({ apiKey: '' })
        credentialStore.update({ llmToken: '' })
      }
    }
    return await settingsSnapshot()
  })
  ipcMain.handle('settings:providers-test', async (event, input: unknown) => {
    requireSettings(event)
    const validated = validateProviderTest(input)
    return await testProviderConnection(validated)
  })
  ipcMain.handle('settings:asr-providers-upsert', async (event, patch: unknown) => {
    requireSettings(event)
    const p = validateAsrProviderUpsert(patch)
    const saved = providerStore.upsertAsr({
      id: p.id,
      name: p.name,
      engine: p.engine,
      endpoint: p.endpoint,
      model: p.model,
      activate: p.activate,
    })
    if (p.clearApiKey || p.engine === 'local') {
      credentialStore.setProviderToken(saved.id, '')
    } else if (p.apiKey !== undefined && p.apiKey.trim().length > 0) {
      credentialStore.setProviderToken(saved.id, p.apiKey.trim())
    }
    if (providerStore.getActiveAsrId() === saved.id && backendSupervisor.port && managedToken) {
      await applyAsrProviderToBackend(saved, credentialStore.getProviderToken(saved.id))
    }
    return await settingsSnapshot()
  })
  ipcMain.handle('settings:asr-providers-activate', async (event, rawId: unknown) => {
    requireSettings(event)
    const id = validateProviderId(rawId)
    const target = providerStore.activateAsr(id)
    if (backendSupervisor.port && managedToken) {
      await applyAsrProviderToBackend(target, credentialStore.getProviderToken(target.id))
    }
    return await settingsSnapshot()
  })
  ipcMain.handle('settings:asr-providers-delete', async (event, rawId: unknown) => {
    requireSettings(event)
    const id = validateProviderId(rawId)
    const prevActiveId = providerStore.getActiveAsrId()
    const { nextActive } = providerStore.removeAsr(id)
    credentialStore.deleteProviderToken(id)
    if (prevActiveId === id && nextActive && backendSupervisor.port && managedToken) {
      await applyAsrProviderToBackend(nextActive, credentialStore.getProviderToken(nextActive.id))
    }
    return await settingsSnapshot()
  })
  ipcMain.handle('settings:asr-providers-test', async (event, input: unknown) => {
    requireSettings(event)
    const validated = validateAsrProviderTest(input)
    return await testAsrConnection(validated)
  })
  ipcMain.handle('settings:tts-providers-upsert', async (event, patch: unknown) => {
    requireSettings(event)
    const p = validateTtsProviderUpsert(patch)
    const saved = providerStore.upsertTts({
      id: p.id,
      name: p.name,
      engine: p.engine,
      model: p.model,
      voice: p.voice,
      workspace: p.workspace,
      activate: p.activate,
    })
    if (p.clearApiKey || p.engine !== 'cloud') {
      credentialStore.setProviderToken(saved.id, '')
    } else if (p.apiKey !== undefined && p.apiKey.trim().length > 0) {
      credentialStore.setProviderToken(saved.id, p.apiKey.trim())
    }
    if (providerStore.getActiveTtsId() === saved.id) {
      applyTtsProviderToState(saved)
    }
    return await settingsSnapshot()
  })
  ipcMain.handle('settings:tts-providers-activate', async (event, rawId: unknown) => {
    requireSettings(event)
    const id = validateProviderId(rawId)
    const target = providerStore.activateTts(id)
    applyTtsProviderToState(target)
    return await settingsSnapshot()
  })
  ipcMain.handle('settings:tts-providers-delete', async (event, rawId: unknown) => {
    requireSettings(event)
    const id = validateProviderId(rawId)
    const prevActiveId = providerStore.getActiveTtsId()
    const { nextActive } = providerStore.removeTts(id)
    credentialStore.deleteProviderToken(id)
    if (prevActiveId === id && nextActive) {
      applyTtsProviderToState(nextActive)
    }
    return await settingsSnapshot()
  })
  ipcMain.handle('settings:request-permission', async (event, kind: unknown) => {
    requireSettings(event)
    if (kind !== 'screen' && kind !== 'mic' && kind !== 'accessibility') {
      throw new Error('Invalid permission kind')
    }
    await requestPermission(kind)
  })
  ipcMain.handle('settings:refresh-permissions', async (event) => {
    requireSettings(event)
    await refreshPermissions()
  })
  ipcMain.handle('settings:set-shortcuts', async (event, bindings: unknown) => {
    requireSettings(event)
    if (typeof bindings !== 'object' || bindings === null || Array.isArray(bindings)) {
      throw new Error('invalid_params')
    }
    const record = bindings as Record<string, unknown>
    const clean: Record<string, string> = {}
    for (const [action, value] of Object.entries(record)) {
      if (!ALLOWED_SHORTCUT_ACTIONS.has(action)) throw new Error(`unknown_shortcut_action:${action}`)
      if (typeof value !== 'string') throw new Error('invalid_params')
      if (value.trim().length > 0) clean[action] = value.trim()
    }
    const outcome = applyGlobalShortcuts(clean)
    if (outcome.invalid) throw new Error(outcome.invalid)
    shortcutBindings = clean
    saveShortcuts(clean)
    shortcutConflicts = outcome.conflicts
    return await settingsSnapshot()
  })
  ipcMain.handle('settings:close', (event) => {
    requireSettings(event)
    settingsWindow?.close()
  })
}

function registerIpc(): void {
  registerDesktopIpc()
  registerSettingsIpc()
  ipcMain.handle('spike-a:get-state', (event) => {
    assertTrustedSender(event)
    return state
  })
  ipcMain.handle('spike-a:refresh-permissions', async (event) => {
    assertTrustedSender(event)
    await refreshPermissions()
  })
  ipcMain.handle('spike-a:request-permission', async (event, kind: unknown) => {
    assertTrustedSender(event)
    if (!isPermissionKind(kind)) throw new Error('Invalid permission kind')
    await requestPermission(kind)
  })
  ipcMain.handle('spike-a:open-settings', async (event, kind: unknown) => {
    assertTrustedSender(event)
    if (!isPermissionKind(kind)) throw new Error('Invalid permission kind')
    const pane: Record<PermissionKind, string> = {
      screen: 'Privacy_ScreenCapture',
      mic: 'Privacy_Microphone',
      accessibility: 'Privacy_Accessibility',
    }
    await shell.openExternal(
      `x-apple.systempreferences:com.apple.preference.security?${pane[kind]}`,
    )
  })
  ipcMain.handle('spike-a:probe', async (event, kind: unknown) => {
    assertTrustedSender(event)
    if (kind !== 'screen' && kind !== 'mic') throw new Error('Invalid probe kind')
    return probe(kind)
  })
  ipcMain.handle('spike-a:restart-helper', async (event) => {
    assertTrustedSender(event)
    await restartHelper()
  })
  ipcMain.handle('spike-a:quit', (event) => {
    assertTrustedSender(event)
    app.quit()
  })

  ipcMain.handle('spike-b:start-queue', (event) => {
    assertTrustedSender(event)
    startQueue()
  })
  ipcMain.handle('spike-b:stop-queue', (event) => {
    assertTrustedSender(event)
    stopQueue('workbench')
  })
  ipcMain.handle('spike-b:set-level-top', async (event, top: unknown) => {
    assertTrustedSender(event)
    if (typeof top !== 'boolean') throw new Error('Invalid level flag')
    await setLevelTop(top)
  })
  ipcMain.handle('spike-b:set-draw-mode', async (event, on: unknown) => {
    assertTrustedSender(event)
    if (typeof on !== 'boolean') throw new Error('Invalid draw mode flag')
    await setDrawMode(on)
  })
  ipcMain.handle('spike-b:companion-submit', (event, text: unknown) => {
    assertTrustedSender(event)
    if (typeof text !== 'string') throw new Error('Invalid text')
    companionSubmit(text)
  })
  ipcMain.handle('spike-b:companion-stop', (event) => {
    assertTrustedSender(event)
    stopQueue('companion')
  })
  ipcMain.handle('spike-b:capture-probe', async (event, includeOwnWindows: unknown) => {
    assertTrustedSender(event)
    return captureProbe(includeOwnWindows === true)
  })
  ipcMain.handle('spike-b:track-probe', async (event) => {
    assertTrustedSender(event)
    return trackProbe()
  })
}

async function trackProbe(): Promise<TrackProbeResult> {
  if (!helper.running) return { ok: false, error: 'helper_not_running' }
  try {
    // Give the human time to click the target window on the other display.
    await new Promise((resolve) => setTimeout(resolve, 3000))
    const data = await helper.request('spike.track.probe', { excludedPids: excludedPidList() }, 3000)
    const result: TrackProbeResult = { ok: true }
    if (typeof data.displayId === 'number') result.displayId = data.displayId
    if (typeof data.screenCount === 'number') result.screenCount = data.screenCount
    return result
  } catch (error) {
    return { ok: false, error: errorMessage(error) }
  }
}

function loadRenderer(window: BrowserWindow, hash?: string): void {
  if (devRenderer) {
    const base = devRenderer.href
    void window.loadURL(hash ? `${base}#${hash}` : base)
  } else if (hash) {
    void window.loadFile(RENDERER_HTML, { hash })
  } else {
    void window.loadFile(RENDERER_HTML)
  }
}

function createWorkbenchWindow(): void {
  workbenchWindow = new BrowserWindow({
    width: spikeUI ? 980 : 760,
    height: spikeUI ? 860 : 620,
    minWidth: spikeUI ? 840 : 580,
    minHeight: spikeUI ? 640 : 480,
    title: 'MiniSkydive',
    ...(spikeUI ? {} : solidWindowOptions()),
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  registerWindowRole(workbenchWindow, 'workbench')
  workbenchWindow.on('closed', () => {
    workbenchWindow = null
  })
  loadRenderer(workbenchWindow, spikeUI ? 'spike' : undefined)
}

helper.on('event', (event: HelperEventMessage) => {
  if (event.name === 'ready') {
    const data = event.data
    updateState((draft) => {
      draft.helper.running = true
      draft.helper.ready = true
      draft.helper.pid = typeof data.helperPid === 'number' ? data.helperPid : helper.pid
      draft.helper.capabilities = Array.isArray(data.capabilities)
        ? data.capabilities.filter((item): item is string => typeof item === 'string')
        : []
      draft.helper.unsupported = Array.isArray(data.unsupported)
        ? data.unsupported.filter((item): item is string => typeof item === 'string')
        : []
      draft.helper.companionHost =
        typeof data.companionHost === 'string' ? data.companionHost : null
      draft.helper.lastError = null
    })
    void refreshPermissions()
    pushPreferencesToHelper()
    if (spikeArgs.companion === 'swift') {
      void helper
        .request('spike.companion.show', { levelTop: state.spikeB.levelTop }, 3000)
        .catch(() => {})
    }
    if (process.env.MINISKYDIVE_SPIKE_BENCH === '1') {
      console.log(`[spike-bench] ready ${Date.now()}`)
    }
    if (spikeArgs.destroyWorkbenchAfterMs !== null && !destroyWorkbenchScheduled) {
      destroyWorkbenchScheduled = true
      setTimeout(() => {
        if (workbenchWindow && !workbenchWindow.isDestroyed()) workbenchWindow.destroy()
      }, spikeArgs.destroyWorkbenchAfterMs)
    }
  } else if (event.name === 'permissions.changed') {
    const kind = event.data.kind
    const status = event.data.status
    if (isPermissionKind(kind) && isPermissionStatus(status)) {
      updateState((draft) => {
        draft.permissions[kind] = status
      })
    }
  } else if (event.name === 'spike.companion.submitted') {
    if (typeof event.data.text === 'string') companionSubmit(event.data.text)
  } else if (event.name === 'spike.stop') {
    const source = typeof event.data.source === 'string' ? event.data.source : 'native'
    stopQueue(source, event.data.double === true)
  }
})


// T5 desktop projection events (same helper stream; normalized DTOs).
helper.on('event', (event: HelperEventMessage) => {
  switch (event.name) {
    case 'connection.changed': {
      const status = event.data.status
      if (
        status === 'offline' ||
        status === 'connecting' ||
        status === 'connected' ||
        status === 'unreachable'
      ) {
        if (status === 'offline' || status === 'unreachable') {
          updateDesktopState({ connection: status, live: false, stopped: true, driveMode: false,
            sessionId: null, micLevel: 0, isSpeaking: false, transcript: null })
        } else {
          updateDesktopState({ connection: status })
        }
      }
      break
    }
    case 'phase.changed':
      updateDesktopState({
        phase: typeof event.data.phase === 'string' ? event.data.phase : 'idle',
        phaseLabel: typeof event.data.label === 'string' ? event.data.label : '',
        ...(typeof event.data.live === 'boolean' && { live: event.data.live }),
        ...(event.data.stopped === true && { stopped: true, live: false, driveMode: false, isSpeaking: false }),
        ...(event.data.phase === 'error' && typeof event.data.label === 'string' && { lastError: event.data.label }),
      })
      break
    case 'mic.level':
      if (typeof event.data.level === 'number') {
        updateDesktopState({
          micLevel: event.data.level,
          isSpeaking: event.data.level > 0.08,
        })
      }
      break
    case 'transcript.updated':
      if (typeof event.data.text === 'string') {
        updateDesktopState({
          transcript: event.data.text,
          isSpeaking: event.data.final !== true,
        })
      }
      break
    case 'task.updated': {
      const taskId = event.data.taskId
      if (typeof taskId !== 'string') break
      const task = {
        taskId,
        title: typeof event.data.title === 'string' ? event.data.title : 'Task',
        state: typeof event.data.state === 'string' ? event.data.state : 'active',
        notes: Array.isArray(event.data.notes)
          ? event.data.notes.filter((note): note is string => typeof note === 'string')
          : [],
        updatedAt: Date.now(),
      }
      updateDesktopState({
        tasks: [task, ...desktopState.tasks.filter((t) => t.taskId !== taskId)].slice(0, 60),
      })
      break
    }
    case 'reply.received':
      if (typeof event.data.text === 'string') {
        updateDesktopState({ lastReply: event.data.text, transcript: null })
      }
      break
    case 'window.openRequested': {
      const target = event.data.target
      if (target === 'workspace') showWorkbenchWindow()
      else if (target === 'settings') openSettingsWindow()
      else if (target === 'history') openHistoryWindow()
      break
    }
    case 'preferences.changeRequested': {
      const patch = event.data.patch
      if (typeof patch === 'object' && patch !== null && !Array.isArray(patch)) {
        try {
          preferencesStore.update(validateSettingsPatch(patch))
          pushPreferencesToHelper()
        } catch (error) {
          process.stderr.write(`[desktop] preferences.changeRequested rejected: ${errorMessage(error)}\n`)
        }
      }
      break
    }
    default:
      break
  }
})

// T5: once the helper is ready, start the managed backend and request a
// dry-run session (session.created is required before text.submit opens).
helper.on('event', (event: HelperEventMessage) => {
  if (event.name === 'ready') void ensureDesktopSession()
})

backendSupervisor.on('error', (error: Error) => {
  updateDesktopState({ lastError: error.message, connection: 'offline', stopped: true, driveMode: false, live: false })
})

helper.on('exit', () => {
  ++desktopSessionAttempt
  updateState((draft) => {
    draft.helper.running = false
    draft.helper.ready = false
    draft.helper.pid = null
    draft.helper.capabilities = []
    draft.helper.unsupported = []
    draft.helper.companionHost = null
  })
  updateDesktopState({
    connection: 'offline',
    driveMode: false,
    phase: 'idle',
    sessionId: null,
    live: false,
    stopped: true,
  })
})

helper.on('helper-error', (error: Error) => {
  updateState((draft) => {
    draft.helper.running = false
    draft.helper.ready = false
    draft.helper.lastError = error.message
  })
})

helper.on('protocol-error', (kind: string) => {
  updateState((draft) => {
    draft.helper.lastError = `Helper protocol error: ${kind}`
  })
})

helper.on('log', (chunk: string) => {
  process.stderr.write(`[helper] ${chunk}`)
})

if (!gotSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    showCompanionWindow()
  })
  app.whenReady().then(() => {
    app.on('browser-window-created', (_event, window) => {
      window.on('closed', () => {
        setTimeout(pushExcludedPids, 0)
      })
      window.webContents.once('did-finish-load', () => pushExcludedPids())
      pushExcludedPids()
    })
    registerIpc()
    createTray()
    shortcutConflicts = applyGlobalShortcuts(shortcutBindings).conflicts
    if (spikeUI) createWorkbenchWindow()
    if (spikeArgs.companion === 'electron') createCompanionWindow()
    startHelper()
    if (SMOKE) {
      setTimeout(() => {
        console.error('[spike-a smoke] timeout waiting for helper ready/permissions')
        app.exit(1)
      }, 20000).unref()
    }
  })
}

app.on('activate', () => {
  if (spikeArgs.companion === 'electron') showCompanionWindow()
})

app.on('window-all-closed', () => {
  // Spike B/C: closing the workbench destroys its renderer but Main keeps
  // running while a companion is shown (D-group measurement).
})

app.on('will-quit', () => {
  globalShortcut.unregisterAll()
})

app.on('before-quit', (event) => {
  if (quitStarted) return
  if (helper.running || queueTimer || backendSupervisor.running) {
    event.preventDefault()
    quitStarted = true
    if (queueTimer) {
      clearInterval(queueTimer)
      queueTimer = null
    }
    void (async () => {
      await helper.shutdown(2000)
      backendSupervisor.stopOwned()
      app.quit()
    })()
  }
})

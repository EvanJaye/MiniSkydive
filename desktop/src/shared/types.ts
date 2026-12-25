export type PermissionKind = 'screen' | 'mic' | 'accessibility'

export const PERMISSION_KINDS: readonly PermissionKind[] = [
  'screen',
  'mic',
  'accessibility',
]

export type PermissionStatus =
  | 'granted'
  | 'denied'
  | 'restricted'
  | 'not_determined'
  | 'pending'
  | 'unknown'

export type PermissionsSnapshot = Record<PermissionKind, PermissionStatus>

export interface ProbeResult {
  ok: boolean
  kind: PermissionKind
  error?: string
  width?: number
  height?: number
  markerPixels?: number
  markerFound?: boolean
  rms?: number
  samples?: number
  [key: string]: unknown
}

export interface HelperState {
  running: boolean
  ready: boolean
  pid: number | null
  capabilities: string[]
  /** Capabilities the helper explicitly refuses (e.g. Linux Wayland). */
  unsupported: string[]
  companionHost: string | null
  lastError: string | null
}

export type CompanionHostChoice = 'swift' | 'electron' | 'none'

export interface QueueState {
  running: boolean
  steps: number
  stoppedBy: string | null
}

export interface SpikeBState {
  companion: CompanionHostChoice
  levelTop: boolean
  drawMode: boolean
  lastSubmitted: string | null
  lastStop: { source: string; double?: boolean; at: number } | null
  queue: QueueState
}

export interface SpikeAState {
  helper: HelperState
  permissions: PermissionsSnapshot
  probe: ProbeResult | null
  spikeB: SpikeBState
  lastUpdated: number
}

export interface SpikeAApi {
  getState(): Promise<SpikeAState>
  onState(listener: (state: SpikeAState) => void): () => void
  refreshPermissions(): Promise<void>
  requestPermission(kind: PermissionKind): Promise<void>
  openSettings(kind: PermissionKind): Promise<void>
  probe(kind: 'screen' | 'mic'): Promise<ProbeResult>
  restartHelper(): Promise<void>
  startQueue(): Promise<void>
  stopQueue(): Promise<void>
  setLevelTop(top: boolean): Promise<void>
  setDrawMode(on: boolean): Promise<void>
  companionSubmit(text: string): Promise<void>
  companionStop(): Promise<void>
  captureProbe(includeOwnWindows: boolean): Promise<CaptureProbeResult>
  trackProbe(): Promise<TrackProbeResult>
  quit(): Promise<void>
}

export interface CaptureProbeResult {
  ok: boolean
  frames: number
  width?: number
  height?: number
  displayId?: number
  error?: string
  dataUrl?: string
}

export interface TrackProbeResult {
  ok: boolean
  displayId?: number
  screenCount?: number
  error?: string
}

export interface DesktopTask {
  taskId: string
  title: string
  state: string
  notes: string[]
  updatedAt?: number
}

export type DesktopConnection = 'offline' | 'connecting' | 'connected' | 'unreachable'

export type InkToolKind = 'pen' | 'marker'

export interface UiExtras {
  languageChoice: 'system' | 'zh-Hans' | 'en'
  wakeMode: boolean
  localASRModel: string
  speechVoice: string
  speechPitch: number
  speechRate: number
  ttsModel: string
  ttsWorkspace: string
  inkTool: InkToolKind
  inkColor: string
}

/** Companion & workbench projection. Contains no credential values. */
export interface DesktopState {
  helper: HelperState
  connection: DesktopConnection
  phase: string
  phaseLabel: string
  sessionId: string | null
  live: boolean
  driveMode: boolean
  stopped: boolean
  isSpeaking: boolean
  micLevel: number
  transcript: string | null
  drawMode: boolean
  inkTool: InkToolKind
  inkColor: string
  routeRepliesToCaptions: boolean
  language: string
  wakeMode: boolean
  wakeWord: string
  tasks: DesktopTask[]
  lastReply: string | null
  lastError: string | null
  permissions: PermissionsSnapshot
  credentials: { hasLLMToken: boolean; hasASRToken: boolean }
  updatedAt: number
}

export interface DesktopApi {
  getState(): Promise<DesktopState>
  onState(listener: (state: DesktopState) => void): () => void
  submitText(text: string): Promise<{ accepted: boolean }>
  stop(): Promise<void>
  setLive(on: boolean, wakeMode?: boolean): Promise<void>
  reconnect(): Promise<void>
  dismissBubble(): Promise<void>
  dismissError(): Promise<void>
  setDrawMode(on: boolean, tool?: InkToolKind, color?: string): Promise<void>
  clearInk(): Promise<void>
  setRouteCaptions(on: boolean): Promise<void>
  setCompanionHeight(height: number): Promise<void>
  openSettings(): Promise<void>
  openHistory(): Promise<void>
  openWorkbench(): Promise<void>
  requestPermission(kind: PermissionKind): Promise<void>
  openSystemSettings(kind: PermissionKind): Promise<void>
  taskAction(action: 'activate' | 'dismiss', taskId: string): Promise<void>
  clearFinished(): Promise<void>
  quit(): Promise<void>
}

/** Locked preferences fields (same names as control-v1 preferences.updated). */
export interface Preferences {
  language: string
  driveMode: boolean
  includeOwnWindows: boolean
  routeRepliesToCaptions: boolean
  virtualCursorEnabled: boolean
  wakeWord: string
  wakeModel: string
  readVoiceReplies: boolean
  readTextReplies: boolean
  speechEngine: string
}

export type ModelMode = 'http' | 'live'

export type ProviderDialect =
  | 'openai'
  | 'dashscope'
  | 'qwen4'
  | 'deepseek'
  | 'openai_realtime'
  | 'gemini_live'

export type ReasoningEffort = 'off' | 'low' | 'high' | 'xhigh'

export interface ModelProviderProfile {
  id: string
  name: string
  dialect: ProviderDialect
  baseUrl: string
  model: string
  reasoningEffort?: ReasoningEffort
  createdAt: number
  updatedAt: number
}

export interface ModelProviderView extends ModelProviderProfile {
  hasApiKey: boolean
  isActive: boolean
}

export interface ProviderUpsertPatch {
  id?: string
  name: string
  dialect: ProviderDialect
  baseUrl: string
  model: string
  reasoningEffort?: ReasoningEffort
  /** Submitted once, never returned back to Renderer. Empty on edit keeps the existing key. */
  apiKey?: string
  clearApiKey?: boolean
  activate?: boolean
}

export interface ProviderTestInput {
  id?: string
  dialect: ProviderDialect
  baseUrl: string
  model: string
  apiKey?: string
}

export interface ProviderTestResult {
  ok: boolean
  latencyMs: number
  message: string
  models?: string[]
}

export type AsrProviderEngine = 'local' | 'http'

export interface AsrProviderProfile {
  id: string
  name: string
  engine: AsrProviderEngine
  endpoint: string
  model: string
  createdAt: number
  updatedAt: number
}

export interface AsrProviderView extends AsrProviderProfile {
  hasApiKey: boolean
  isActive: boolean
}

export interface AsrProviderUpsertPatch {
  id?: string
  name: string
  engine: AsrProviderEngine
  endpoint: string
  model: string
  apiKey?: string
  clearApiKey?: boolean
  activate?: boolean
}

export interface AsrProviderTestInput {
  id?: string
  engine: AsrProviderEngine
  endpoint: string
  model: string
  apiKey?: string
}

export type TtsProviderEngine = 'system' | 'kokoro' | 'qwen3-tts' | 'cloud'

export interface TtsProviderProfile {
  id: string
  name: string
  engine: TtsProviderEngine
  model: string
  voice: string
  workspace: string
  createdAt: number
  updatedAt: number
}

export interface TtsProviderView extends TtsProviderProfile {
  hasApiKey: boolean
  isActive: boolean
}

export interface TtsProviderUpsertPatch {
  id?: string
  name: string
  engine: TtsProviderEngine
  model: string
  voice: string
  workspace?: string
  apiKey?: string
  clearApiKey?: boolean
  activate?: boolean
}

export interface RuntimeConfigView {
  dialect: string
  baseUrl: string
  model: string
  reasoningEffort?: string
  hasApiKey: boolean
  asrMode: string
  asrEndpoint: string
  asrModel: string
  hasAsrKey: boolean
  virtualCursor: boolean
}

export interface RuntimeConfigPatch {
  dialect?: string
  baseUrl?: string
  model?: string
  reasoningEffort?: string
  /** Submitted once, never returned back to Renderer. */
  apiKey?: string
  asrMode?: string
  asrEndpoint?: string
  asrModel?: string
  asrKey?: string
  virtualCursor?: boolean
}

export interface SettingsSnapshot {
  preferences: Preferences
  extras: UiExtras
  runtime: RuntimeConfigView | null
  modelMode: ModelMode
  activeHttpProviderId: string | null
  activeLiveProviderId: string | null
  providers: ModelProviderView[]
  activeProviderId: string | null
  asrProviders: AsrProviderView[]
  activeAsrProviderId: string | null
  ttsProviders: TtsProviderView[]
  activeTtsProviderId: string | null
  credentials: { hasLLMToken: boolean; hasASRToken: boolean }
  permissions: PermissionsSnapshot
  shortcuts: Record<string, string>
  shortcutConflicts: string[]
  backendReady: boolean
  connection: DesktopConnection
  lastError: string | null
  capabilities: string[]
  unsupported: string[]
}

export interface SettingsApi {
  get(): Promise<SettingsSnapshot>
  updatePreferences(patch: Partial<Preferences>): Promise<SettingsSnapshot>
  updateExtras(patch: Partial<UiExtras>): Promise<SettingsSnapshot>
  updateCredentials(patch: { llmToken?: string; asrToken?: string }): Promise<SettingsSnapshot>
  updateRuntime(patch: RuntimeConfigPatch): Promise<SettingsSnapshot>
  setProviderMode(mode: ModelMode): Promise<SettingsSnapshot>
  upsertProvider(patch: ProviderUpsertPatch): Promise<SettingsSnapshot>
  deleteProvider(id: string): Promise<SettingsSnapshot>
  activateProvider(id: string): Promise<SettingsSnapshot>
  testProvider(input: ProviderTestInput): Promise<ProviderTestResult>
  upsertAsrProvider(patch: AsrProviderUpsertPatch): Promise<SettingsSnapshot>
  deleteAsrProvider(id: string): Promise<SettingsSnapshot>
  activateAsrProvider(id: string): Promise<SettingsSnapshot>
  testAsrProvider(input: AsrProviderTestInput): Promise<ProviderTestResult>
  upsertTtsProvider(patch: TtsProviderUpsertPatch): Promise<SettingsSnapshot>
  deleteTtsProvider(id: string): Promise<SettingsSnapshot>
  activateTtsProvider(id: string): Promise<SettingsSnapshot>
  requestPermission(kind: PermissionKind): Promise<void>
  refreshPermissions(): Promise<void>
  openSystemSettings(kind: PermissionKind): Promise<void>
  relaunch(): Promise<void>
  setShortcuts(bindings: Record<string, string>): Promise<SettingsSnapshot>
  importLegacyPreferences(): Promise<SettingsSnapshot>
  getDevice(): Promise<DeviceView | null>
  setDevice(patch: DevicePatch): Promise<DeviceView | null>
  reconnect(): Promise<void>
  close(): Promise<void>
}


export interface DeviceView {
  configuredTarget: string
  resolvedTarget: string
  adbSerial: string
  adbDevices: unknown[]
  permissions: Record<string, unknown>
}

export interface DevicePatch {
  deviceTarget?: string
  adbSerial?: string
}

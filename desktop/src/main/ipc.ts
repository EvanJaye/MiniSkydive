import { fileURLToPath } from 'node:url'
import { resolve, sep } from 'node:path'

export type WindowRole = 'workbench' | 'settings' | 'history' | 'companion' | 'spike'

export const WINDOW_ROLES: readonly WindowRole[] = [
  'workbench',
  'settings',
  'history',
  'companion',
  'spike',
]

/** The renderer files all live under `<app>/out/renderer/`. */
export function rendererRootFor(mainDir: string): string {
  return resolve(mainDir, '../renderer')
}

/**
 * Trust bundled files in production or the exact Vite entry page in development.
 */
export function isTrustedSenderFrame(frameURL: string | undefined, rendererRoot: string | URL): boolean {
  if (!frameURL) return false
  try {
    const url = new URL(frameURL)
    if (rendererRoot instanceof URL) {
      url.hash = ''
      return url.protocol === 'http:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) &&
        url.href === rendererRoot.href
    }
    if (url.protocol !== 'file:') return false
    const path = resolve(fileURLToPath(url))
    const root = resolve(rendererRoot) + sep
    return path === resolve(rendererRoot) || path.startsWith(root)
  } catch {
    return false
  }
}

export function isAllowedRole(role: WindowRole | null | undefined, allowed: readonly WindowRole[]): boolean {
  return !!role && allowed.includes(role)
}

export const SETTINGS_FIELDS = [
  'language',
  'driveMode',
  'includeOwnWindows',
  'routeRepliesToCaptions',
  'virtualCursorEnabled',
  'wakeWord',
  'wakeModel',
  'readVoiceReplies',
  'readTextReplies',
  'speechEngine',
] as const

export type SettingsField = (typeof SETTINGS_FIELDS)[number]

export interface SettingsPatch {
  language?: string
  driveMode?: boolean
  includeOwnWindows?: boolean
  routeRepliesToCaptions?: boolean
  virtualCursorEnabled?: boolean
  wakeWord?: string
  wakeModel?: string
  readVoiceReplies?: boolean
  readTextReplies?: boolean
  speechEngine?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isBooleanField(field: SettingsField): boolean {
  return [
    'driveMode',
    'includeOwnWindows',
    'routeRepliesToCaptions',
    'virtualCursorEnabled',
    'readVoiceReplies',
    'readTextReplies',
  ].includes(field)
}

/** Whitelist + type check. Unknown fields are rejected (not silently dropped). */
export function validateSettingsPatch(value: unknown): SettingsPatch {
  if (!isRecord(value)) throw new Error('invalid_params')
  const patch: Record<string, unknown> = {}
  for (const [key, raw] of Object.entries(value)) {
    if (!(SETTINGS_FIELDS as readonly string[]).includes(key)) throw new Error(`unknown_field:${key}`)
    if (isBooleanField(key as SettingsField)) {
      if (typeof raw !== 'boolean') throw new Error(`invalid_field:${key}`)
      patch[key] = raw
    } else {
      if (typeof raw !== 'string') throw new Error(`invalid_field:${key}`)
      patch[key] = raw
    }
  }
  return patch as SettingsPatch
}

export interface RuntimePatch {
  dialect?: string
  baseUrl?: string
  model?: string
  reasoningEffort?: string
  apiKey?: string
  asrMode?: string
  asrEndpoint?: string
  asrModel?: string
  asrKey?: string
  virtualCursor?: boolean
}

export function validateRuntimePatch(value: unknown): RuntimePatch {
  if (!isRecord(value)) throw new Error('invalid_params')
  const stringFields = [
    'dialect',
    'baseUrl',
    'model',
    'reasoningEffort',
    'apiKey',
    'asrMode',
    'asrEndpoint',
    'asrModel',
    'asrKey',
  ]
  const patch: RuntimePatch = {}
  for (const [key, raw] of Object.entries(value)) {
    if (key === 'virtualCursor') {
      if (typeof raw !== 'boolean') throw new Error(`invalid_field:${key}`)
      patch.virtualCursor = raw
    } else if (stringFields.includes(key)) {
      if (typeof raw !== 'string') throw new Error(`invalid_field:${key}`)
      patch[key as Exclude<keyof RuntimePatch, 'virtualCursor'>] = raw
    } else {
      throw new Error(`unknown_field:${key}`)
    }
  }
  return patch
}

const VALID_MODEL_MODES = new Set(['http', 'live'])

export function validateProviderMode(value: unknown): 'http' | 'live' {
  if (typeof value !== 'string' || !VALID_MODEL_MODES.has(value)) {
    throw new Error('invalid_params')
  }
  return value as 'http' | 'live'
}

const VALID_PROVIDER_DIALECTS = new Set([
  'openai',
  'dashscope',
  'qwen4',
  'deepseek',
  'openai_realtime',
  'gemini_live',
])
const VALID_REASONING_EFFORTS = new Set(['off', 'low', 'high', 'xhigh'])

export interface ValidatedProviderUpsert {
  id?: string
  name: string
  dialect: 'openai' | 'dashscope' | 'qwen4' | 'deepseek' | 'openai_realtime' | 'gemini_live'
  baseUrl: string
  model: string
  reasoningEffort?: 'off' | 'low' | 'high' | 'xhigh'
  apiKey?: string
  clearApiKey?: boolean
  activate?: boolean
}

export function validateProviderUpsert(value: unknown): ValidatedProviderUpsert {
  if (!isRecord(value)) throw new Error('invalid_params')
  const allowed = new Set([
    'id',
    'name',
    'dialect',
    'baseUrl',
    'model',
    'reasoningEffort',
    'apiKey',
    'clearApiKey',
    'activate',
  ])
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new Error(`unknown_field:${key}`)
  }
  if (typeof value.name !== 'string' || value.name.trim().length === 0) {
    throw new Error('invalid_field:name')
  }
  if (typeof value.dialect !== 'string' || !VALID_PROVIDER_DIALECTS.has(value.dialect)) {
    throw new Error('invalid_field:dialect')
  }
  if (typeof value.baseUrl !== 'string') throw new Error('invalid_field:baseUrl')
  if (typeof value.model !== 'string') throw new Error('invalid_field:model')
  if (value.id !== undefined && (typeof value.id !== 'string' || value.id.trim().length === 0)) {
    throw new Error('invalid_field:id')
  }
  if (
    value.reasoningEffort !== undefined &&
    (typeof value.reasoningEffort !== 'string' || !VALID_REASONING_EFFORTS.has(value.reasoningEffort))
  ) {
    throw new Error('invalid_field:reasoningEffort')
  }
  if (value.apiKey !== undefined && typeof value.apiKey !== 'string') {
    throw new Error('invalid_field:apiKey')
  }
  if (value.clearApiKey !== undefined && typeof value.clearApiKey !== 'boolean') {
    throw new Error('invalid_field:clearApiKey')
  }
  if (value.activate !== undefined && typeof value.activate !== 'boolean') {
    throw new Error('invalid_field:activate')
  }
  return {
    ...(value.id !== undefined ? { id: value.id.trim() } : {}),
    name: value.name.trim(),
    dialect: value.dialect as ValidatedProviderUpsert['dialect'],
    baseUrl: value.baseUrl.trim(),
    model: value.model.trim(),
    ...(value.reasoningEffort !== undefined
      ? { reasoningEffort: value.reasoningEffort as ValidatedProviderUpsert['reasoningEffort'] }
      : {}),
    ...(value.apiKey !== undefined ? { apiKey: value.apiKey } : {}),
    ...(value.clearApiKey !== undefined ? { clearApiKey: value.clearApiKey } : {}),
    ...(value.activate !== undefined ? { activate: value.activate } : {}),
  }
}

export function validateProviderId(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length === 0) throw new Error('invalid_params')
  return value.trim()
}

export interface ValidatedProviderTest {
  id?: string
  dialect: 'openai' | 'dashscope' | 'qwen4' | 'deepseek' | 'openai_realtime' | 'gemini_live'
  baseUrl: string
  model: string
  apiKey?: string
}

export function validateProviderTest(value: unknown): ValidatedProviderTest {
  if (!isRecord(value)) throw new Error('invalid_params')
  const allowed = new Set(['id', 'dialect', 'baseUrl', 'model', 'apiKey'])
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new Error(`unknown_field:${key}`)
  }
  if (typeof value.dialect !== 'string' || !VALID_PROVIDER_DIALECTS.has(value.dialect)) {
    throw new Error('invalid_field:dialect')
  }
  if (typeof value.baseUrl !== 'string') throw new Error('invalid_field:baseUrl')
  if (typeof value.model !== 'string') throw new Error('invalid_field:model')
  if (value.id !== undefined && (typeof value.id !== 'string' || value.id.trim().length === 0)) {
    throw new Error('invalid_field:id')
  }
  if (value.apiKey !== undefined && typeof value.apiKey !== 'string') {
    throw new Error('invalid_field:apiKey')
  }
  return {
    ...(value.id !== undefined ? { id: value.id.trim() } : {}),
    dialect: value.dialect as ValidatedProviderTest['dialect'],
    baseUrl: value.baseUrl.trim(),
    model: value.model.trim(),
    ...(value.apiKey !== undefined ? { apiKey: value.apiKey } : {}),
  }
}

const VALID_ASR_ENGINES = new Set(['local', 'http'])
const VALID_TTS_ENGINES = new Set(['system', 'kokoro', 'qwen3-tts', 'cloud'])

export interface ValidatedAsrProviderUpsert {
  id?: string
  name: string
  engine: 'local' | 'http'
  endpoint: string
  model: string
  apiKey?: string
  clearApiKey?: boolean
  activate?: boolean
}

export function validateAsrProviderUpsert(value: unknown): ValidatedAsrProviderUpsert {
  if (!isRecord(value)) throw new Error('invalid_params')
  const allowed = new Set(['id', 'name', 'engine', 'endpoint', 'model', 'apiKey', 'clearApiKey', 'activate'])
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new Error(`unknown_field:${key}`)
  }
  if (typeof value.name !== 'string' || value.name.trim().length === 0) throw new Error('invalid_field:name')
  if (typeof value.engine !== 'string' || !VALID_ASR_ENGINES.has(value.engine)) throw new Error('invalid_field:engine')
  if (typeof value.endpoint !== 'string') throw new Error('invalid_field:endpoint')
  if (typeof value.model !== 'string') throw new Error('invalid_field:model')
  if (value.id !== undefined && (typeof value.id !== 'string' || !value.id.trim())) throw new Error('invalid_field:id')
  if (value.apiKey !== undefined && typeof value.apiKey !== 'string') throw new Error('invalid_field:apiKey')
  if (value.clearApiKey !== undefined && typeof value.clearApiKey !== 'boolean') throw new Error('invalid_field:clearApiKey')
  if (value.activate !== undefined && typeof value.activate !== 'boolean') throw new Error('invalid_field:activate')
  return {
    ...(value.id !== undefined ? { id: value.id.trim() } : {}),
    name: value.name.trim(),
    engine: value.engine as 'local' | 'http',
    endpoint: value.endpoint.trim(),
    model: value.model.trim(),
    ...(value.apiKey !== undefined ? { apiKey: value.apiKey } : {}),
    ...(value.clearApiKey !== undefined ? { clearApiKey: value.clearApiKey } : {}),
    ...(value.activate !== undefined ? { activate: value.activate } : {}),
  }
}

export interface ValidatedAsrProviderTest {
  id?: string
  engine: 'local' | 'http'
  endpoint: string
  model: string
  apiKey?: string
}

export function validateAsrProviderTest(value: unknown): ValidatedAsrProviderTest {
  if (!isRecord(value)) throw new Error('invalid_params')
  const allowed = new Set(['id', 'engine', 'endpoint', 'model', 'apiKey'])
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new Error(`unknown_field:${key}`)
  }
  if (typeof value.engine !== 'string' || !VALID_ASR_ENGINES.has(value.engine)) throw new Error('invalid_field:engine')
  if (typeof value.endpoint !== 'string') throw new Error('invalid_field:endpoint')
  if (typeof value.model !== 'string') throw new Error('invalid_field:model')
  if (value.id !== undefined && (typeof value.id !== 'string' || !value.id.trim())) throw new Error('invalid_field:id')
  if (value.apiKey !== undefined && typeof value.apiKey !== 'string') throw new Error('invalid_field:apiKey')
  return {
    ...(value.id !== undefined ? { id: value.id.trim() } : {}),
    engine: value.engine as 'local' | 'http',
    endpoint: value.endpoint.trim(),
    model: value.model.trim(),
    ...(value.apiKey !== undefined ? { apiKey: value.apiKey } : {}),
  }
}

export interface ValidatedTtsProviderUpsert {
  id?: string
  name: string
  engine: 'system' | 'kokoro' | 'qwen3-tts' | 'cloud'
  model: string
  voice: string
  workspace?: string
  apiKey?: string
  clearApiKey?: boolean
  activate?: boolean
}

export function validateTtsProviderUpsert(value: unknown): ValidatedTtsProviderUpsert {
  if (!isRecord(value)) throw new Error('invalid_params')
  const allowed = new Set(['id', 'name', 'engine', 'model', 'voice', 'workspace', 'apiKey', 'clearApiKey', 'activate'])
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new Error(`unknown_field:${key}`)
  }
  if (typeof value.name !== 'string' || value.name.trim().length === 0) throw new Error('invalid_field:name')
  if (typeof value.engine !== 'string' || !VALID_TTS_ENGINES.has(value.engine)) throw new Error('invalid_field:engine')
  if (typeof value.model !== 'string') throw new Error('invalid_field:model')
  if (typeof value.voice !== 'string') throw new Error('invalid_field:voice')
  if (value.workspace !== undefined && typeof value.workspace !== 'string') throw new Error('invalid_field:workspace')
  if (value.id !== undefined && (typeof value.id !== 'string' || !value.id.trim())) throw new Error('invalid_field:id')
  if (value.apiKey !== undefined && typeof value.apiKey !== 'string') throw new Error('invalid_field:apiKey')
  if (value.clearApiKey !== undefined && typeof value.clearApiKey !== 'boolean') throw new Error('invalid_field:clearApiKey')
  if (value.activate !== undefined && typeof value.activate !== 'boolean') throw new Error('invalid_field:activate')
  return {
    ...(value.id !== undefined ? { id: value.id.trim() } : {}),
    name: value.name.trim(),
    engine: value.engine as 'system' | 'kokoro' | 'qwen3-tts' | 'cloud',
    model: value.model.trim(),
    voice: value.voice.trim(),
    ...(value.workspace !== undefined ? { workspace: value.workspace.trim() } : {}),
    ...(value.apiKey !== undefined ? { apiKey: value.apiKey } : {}),
    ...(value.clearApiKey !== undefined ? { clearApiKey: value.clearApiKey } : {}),
    ...(value.activate !== undefined ? { activate: value.activate } : {}),
  }
}

export interface CredentialPatch {
  llmToken?: string
  asrToken?: string
}

/** Settings-window-only credential update; values never flow back to Renderer. */
export function validateCredentialPatch(value: unknown): CredentialPatch {
  if (!isRecord(value)) throw new Error('invalid_params')
  const patch: CredentialPatch = {}
  for (const [key, raw] of Object.entries(value)) {
    if (key !== 'llmToken' && key !== 'asrToken') throw new Error(`unknown_field:${key}`)
    if (typeof raw !== 'string') throw new Error(`invalid_field:${key}`)
    patch[key] = raw
  }
  return patch
}

export function validateSubmitText(value: unknown): string {
  if (typeof value !== 'string') throw new Error('invalid_params')
  const text = value.trim()
  if (text.length === 0) throw new Error('empty_text')
  if (text.length > 4000) throw new Error('text_too_long')
  return text
}

export function requireTrustedSender(
  frameURL: string | undefined,
  rendererRoot: string | URL,
  role: WindowRole | null,
  allowed: readonly WindowRole[],
): void {
  if (!isTrustedSenderFrame(frameURL, rendererRoot)) throw new Error('untrusted_sender')
  if (!isAllowedRole(role, allowed)) throw new Error('role_not_allowed')
}

const DEVICE_TARGETS = ['auto', 'macos', 'windows', 'linux', 'android', 'phone'] as const

export interface DevicePatch {
  deviceTarget?: string
  adbSerial?: string
}

export function validateDevicePatch(value: unknown): DevicePatch {
  if (!isRecord(value)) throw new Error('invalid_params')
  const patch: DevicePatch = {}
  for (const [key, raw] of Object.entries(value)) {
    if (key === 'deviceTarget') {
      if (typeof raw !== 'string' || !(DEVICE_TARGETS as readonly string[]).includes(raw)) {
        throw new Error('invalid_field:deviceTarget')
      }
      patch.deviceTarget = raw
    } else if (key === 'adbSerial') {
      if (typeof raw !== 'string') throw new Error('invalid_field:adbSerial')
      patch.adbSerial = raw
    } else {
      throw new Error(`unknown_field:${key}`)
    }
  }
  return patch
}

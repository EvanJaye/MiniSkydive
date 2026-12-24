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
  apiKey?: string
  asrMode?: string
  asrEndpoint?: string
  asrModel?: string
  asrKey?: string
  virtualCursor?: boolean
}

export function validateRuntimePatch(value: unknown): RuntimePatch {
  if (!isRecord(value)) throw new Error('invalid_params')
  const stringFields = ['dialect', 'baseUrl', 'model', 'apiKey', 'asrMode', 'asrEndpoint', 'asrModel', 'asrKey']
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

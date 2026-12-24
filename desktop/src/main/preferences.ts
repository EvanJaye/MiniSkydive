import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { dirname } from 'node:path'
import { validateSettingsPatch, type SettingsPatch } from './ipc.ts'

/** The ten locked preference fields (same names as control-v1 preferences.updated). */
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

export const DEFAULT_PREFERENCES: Preferences = {
  language: 'zh-Hans',
  driveMode: false,
  includeOwnWindows: false,
  routeRepliesToCaptions: true,
  virtualCursorEnabled: true,
  wakeWord: '你好贾维斯',
  wakeModel: 'int8',
  readVoiceReplies: true,
  readTextReplies: false,
  speechEngine: 'system',
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Full snapshot must have every locked field; unknown fields are rejected. */
export function validateFullPreferences(value: unknown): Preferences {
  if (!isRecord(value)) throw new Error('invalid_params')
  for (const key of Object.keys(DEFAULT_PREFERENCES)) {
    if (!(key in value)) throw new Error(`missing_field:${key}`)
  }
  for (const key of Object.keys(value)) {
    if (!(key in DEFAULT_PREFERENCES)) throw new Error(`unknown_field:${key}`)
  }
  const patch = validateSettingsPatch(value)
  return { ...DEFAULT_PREFERENCES, ...patch }
}

/**
 * Preview preference file (separate from the old Swift UserDefaults).
 * Main is the single source of truth: Helper only ever receives preferences.updated.
 */
export class PreferencesStore {
  readonly filePath: string
  private current: Preferences = { ...DEFAULT_PREFERENCES }

  constructor(filePath: string) {
    this.filePath = filePath
    this.load()
  }

  load(): Preferences {
    try {
      const raw: unknown = JSON.parse(readFileSync(this.filePath, 'utf8'))
      this.current = validateFullPreferences(raw)
    } catch {
      this.current = { ...DEFAULT_PREFERENCES }
    }
    return { ...this.current }
  }

  get(): Preferences {
    return { ...this.current }
  }

  /** Atomic write: temp file 0600 → rename; directory is private (0700). */
  private persist(next: Preferences): void {
    const dir = dirname(this.filePath)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    try {
      chmodSync(dir, 0o700)
    } catch {
      // best effort
    }
    const tmp = `${this.filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
    writeFileSync(tmp, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 })
    chmodSync(tmp, 0o600)
    renameSync(tmp, this.filePath)
    chmodSync(this.filePath, 0o600)
  }

  update(patch: SettingsPatch): Preferences {
    const clean = validateSettingsPatch(patch)
    const next: Preferences = { ...this.current, ...clean }
    this.persist(next)
    this.current = next
    return { ...next }
  }
}

import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Preferences } from '../shared/types'

/** Old Swift App (MiniSkydive Dev) preference keys -> preview Preferences. */
const LEGACY_KEYS: Array<{ legacy: string; field: keyof Preferences }> = [
  { legacy: 'ms.appLanguage', field: 'language' },
  { legacy: 'ms.driveMode', field: 'driveMode' },
  { legacy: 'ms.seeOwnWindow', field: 'includeOwnWindows' },
  { legacy: 'ms.routeCaptions', field: 'routeRepliesToCaptions' },
  { legacy: 'ms.virtualCursor', field: 'virtualCursorEnabled' },
  { legacy: 'ms.wakeWord', field: 'wakeWord' },
  { legacy: 'ms.wakeModel', field: 'wakeModel' },
  { legacy: 'ms.readVoiceReplies', field: 'readVoiceReplies' },
  { legacy: 'ms.readTextReplies', field: 'readTextReplies' },
  { legacy: 'ms.speech.engine', field: 'speechEngine' },
]

/**
 * Pure mapping of the old domain JSON to the locked preview preferences.
 * Unknown values / wrong types are skipped; nothing is inferred from secrets.
 */
export function mapLegacyPreferences(domain: Record<string, unknown>): Partial<Preferences> {
  const patch: Record<string, unknown> = {}
  for (const { legacy, field } of LEGACY_KEYS) {
    const raw = domain[legacy]
    if (field === 'language') {
      if (raw === 'en' || raw === 'zh-Hans' || raw === 'system') {
        patch[field] = raw === 'system' ? 'zh-Hans' : raw
      }
      continue
    }
    if (typeof raw === 'boolean') {
      if (field === 'driveMode' || field === 'includeOwnWindows' || field === 'routeRepliesToCaptions' ||
          field === 'virtualCursorEnabled' || field === 'readVoiceReplies' || field === 'readTextReplies') {
        patch[field] = raw
      }
      continue
    }
    if (typeof raw === 'string' && (field === 'wakeWord' || field === 'wakeModel' || field === 'speechEngine')) {
      patch[field] = raw
    }
  }
  return patch as Partial<Preferences>
}

/** Read the old app's UserDefaults domain without modifying it (macOS only). */
export function readLegacyDefaultsDomain(domain: string): Record<string, unknown> | null {
  if (process.platform !== 'darwin') return null
  const dir = mkdtempSync(join(tmpdir(), 'miniskydive-legacy-defaults-'))
  const file = join(dir, 'domain.plist')
  try {
    execFileSync('defaults', ['export', domain, file], { stdio: 'pipe' })
    const text = execFileSync('plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8' })
    const parsed: unknown = JSON.parse(text)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // best effort
    }
  }
}

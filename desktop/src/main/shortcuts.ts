/** Canonical shortcut parsing and Electron accelerator conversion. */

export const DEFAULT_SHORTCUTS: Record<string, string> = {
  toggleBar: 'Control+Option+Space',
  toggleLive: 'Control+Option+M',
  toggleDraw: 'Control+Option+D',
}

export const ALLOWED_SHORTCUT_ACTIONS = new Set([
  'toggleBar',
  'toggleLive',
  'toggleVoice',
  'toggleDraw',
  'emergencyStop',
])

const SPECIAL_KEY_MAP: Record<string, string> = {
  SPACE: 'Space',
  TAB: 'Tab',
  RETURN: 'Return',
  ENTER: 'Return',
  ESCAPE: 'Escape',
  ESC: 'Escape',
  DELETE: 'Delete',
  BACKSPACE: 'Backspace',
  LEFT: 'Left',
  ARROWLEFT: 'Left',
  RIGHT: 'Right',
  ARROWRIGHT: 'Right',
  UP: 'Up',
  ARROWUP: 'Up',
  DOWN: 'Down',
  ARROWDOWN: 'Down',
  HOME: 'Home',
  END: 'End',
  PAGEUP: 'PageUp',
  PAGEDOWN: 'PageDown',
}

export interface ParsedElectronShortcut {
  accelerator: string
  identity: string
}

/**
 * Convert a control-v1 canonical shortcut string (e.g. `"Control+Option+Space"`,
 * `"Command+1"`) to an Electron `globalShortcut` accelerator string plus a
 * normalized collision identity.
 */
export function parseCanonicalShortcut(spec: string): ParsedElectronShortcut | null {
  const parts = spec
    .split('+')
    .map((p) => p.trim())
    .filter((p) => p.length > 0)
  if (parts.length < 2) return null

  const keyRaw = parts[parts.length - 1]
  let hasCommand = false
  let hasControl = false
  let hasAlt = false
  let hasShift = false

  for (const mod of parts.slice(0, -1)) {
    switch (mod.toLowerCase()) {
      case 'command':
      case 'cmd':
      case '⌘':
      case 'super':
      case 'meta':
        hasCommand = true
        break
      case 'control':
      case 'ctrl':
      case '⌃':
        hasControl = true
        break
      case 'option':
      case 'alt':
      case '⌥':
        hasAlt = true
        break
      case 'shift':
      case '⇧':
        hasShift = true
        break
      default:
        return null
    }
  }

  // Same rule as Swift Shortcut / CanonicalShortcut: require at least one primary modifier.
  if (!(hasCommand || hasControl || hasAlt)) return null

  const upperKey = keyRaw.toUpperCase()
  let key: string | null = null
  if (/^[A-Z0-9]$/.test(upperKey)) {
    key = upperKey
  } else if (/^F([1-9]|1[0-2])$/.test(upperKey)) {
    key = upperKey
  } else if (upperKey in SPECIAL_KEY_MAP) {
    key = SPECIAL_KEY_MAP[upperKey]
  }
  if (!key) return null

  const mods: string[] = []
  if (hasControl) mods.push('Control')
  if (hasAlt) mods.push('Alt')
  if (hasShift) mods.push('Shift')
  if (hasCommand) mods.push('Command')

  const accelerator = [...mods, key].join('+')
  return { accelerator, identity: accelerator.toLowerCase() }
}

export function resolveShortcutBindings(bindings: Record<string, string>): {
  parsed: Array<{ action: string; accelerator: string }>
  duplicates: Set<string>
  invalid: string | null
} {
  const byIdentity = new Map<string, string>()
  const duplicates = new Set<string>()
  const parsed: Array<{ action: string; accelerator: string }> = []

  for (const action of Object.keys(bindings).sort()) {
    const spec = bindings[action]?.trim()
    if (!spec) continue
    const result = parseCanonicalShortcut(spec)
    if (!result) {
      return { parsed: [], duplicates: new Set(), invalid: `invalid shortcut for ${action}` }
    }
    const existing = byIdentity.get(result.identity)
    if (existing) {
      duplicates.add(existing)
      duplicates.add(action)
    } else {
      byIdentity.set(result.identity, action)
    }
    parsed.push({ action, accelerator: result.accelerator })
  }

  return { parsed, duplicates, invalid: null }
}

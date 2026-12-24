/** Convert a browser keydown into the control-v1 canonical shortcut string. */

export interface KeyboardLike {
  code: string
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  key: string
}

const SPECIAL_KEYS: Record<string, string> = {
  Space: 'Space',
  Tab: 'Tab',
  Enter: 'Return',
  Backspace: 'Delete',
  Escape: 'Escape',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  Delete: 'Delete',
}

export function canonicalShortcutFromEvent(event: KeyboardLike): string | null {
  if (event.code === 'Escape') return null // Escape cancels recording
  const parts: string[] = []
  if (event.metaKey) parts.push('Command')
  if (event.ctrlKey) parts.push('Control')
  if (event.altKey) parts.push('Option')
  if (event.shiftKey) parts.push('Shift')
  // Same rule as the Swift Shortcut validator: at least Command/Control/Option.
  if (!(event.metaKey || event.ctrlKey || event.altKey)) return null

  let key: string | null = null
  if (event.code.startsWith('Key')) key = event.code.slice(3)
  else if (event.code.startsWith('Digit')) key = event.code.slice(5)
  else if (/^F([1-9]|1[0-2])$/.test(event.code)) key = event.code
  else if (event.code in SPECIAL_KEYS) key = SPECIAL_KEYS[event.code]
  if (!key) return null
  const validSpecial = Object.values(SPECIAL_KEYS).includes(key)
  if (!/^[A-Z0-9]$/.test(key) && !/^F([1-9]|1[0-2])$/.test(key) && !validSpecial) {
    return null
  }
  return [...parts, key].join('+')
}

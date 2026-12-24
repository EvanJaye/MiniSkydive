import type { BrowserWindow } from 'electron'
import type { WindowRole } from './ipc'

const roleByWebContents = new Map<number, WindowRole>()

/** Remember which UI role a BrowserWindow belongs to (used by IPC sender checks). */
export function registerWindowRole(window: BrowserWindow, role: WindowRole): void {
  const id = window.webContents.id
  roleByWebContents.set(id, role)
  window.webContents.once('destroyed', () => {
    if (roleByWebContents.get(id) === role) roleByWebContents.delete(id)
  })
}

export function roleForWebContents(id: number): WindowRole | null {
  return roleByWebContents.get(id) ?? null
}

export function clearWindowRoles(): void {
  roleByWebContents.clear()
}

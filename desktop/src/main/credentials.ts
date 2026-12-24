import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { randomBytes } from 'node:crypto'
import { dirname } from 'node:path'

/**
 * Preview credential file. Never shared with the old `Skydive-Agent` file.
 * Values are only passed to the backend; Renderer only ever sees hasX booleans.
 */
export interface CredentialFields {
  llmToken: string
  asrToken: string
  providerTokens?: Record<string, string>
}

export interface CredentialSummary {
  hasLLMToken: boolean
  hasASRToken: boolean
}

const LEGACY_KEY_MAP: Record<string, 'llmToken' | 'asrToken'> = {
  vision_llm_api_key: 'llmToken',
  remote_asr_api_key: 'asrToken',
}

export function emptyCredentialFields(): CredentialFields {
  return { llmToken: '', asrToken: '', providerTokens: {} }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export class CredentialStore {
  readonly filePath: string

  constructor(filePath: string) {
    this.filePath = filePath
  }

  private ensureDirectory(): void {
    const dir = dirname(this.filePath)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    try {
      chmodSync(dir, 0o700)
    } catch {
      // Best effort on filesystems without POSIX modes.
    }
  }

  /** Internal only. Do not send this object to Renderer or logs. */
  read(): CredentialFields {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.filePath, 'utf8'))
      if (!isRecord(parsed)) return emptyCredentialFields()
      const rawTokens = isRecord(parsed.providerTokens) ? parsed.providerTokens : {}
      const providerTokens: Record<string, string> = {}
      for (const [k, v] of Object.entries(rawTokens)) {
        if (typeof v === 'string' && v.trim().length > 0) {
          providerTokens[k] = v.trim()
        }
      }
      return {
        llmToken: typeof parsed.llmToken === 'string' ? parsed.llmToken : '',
        asrToken: typeof parsed.asrToken === 'string' ? parsed.asrToken : '',
        providerTokens,
      }
    } catch {
      return emptyCredentialFields()
    }
  }

  /** Masked summary safe for Renderer. */
  summary(): CredentialSummary {
    const fields = this.read()
    return { hasLLMToken: fields.llmToken.length > 0, hasASRToken: fields.asrToken.length > 0 }
  }

  /**
   * Atomic write: temp file in the same directory, mode 0600, fsync, rename.
   * The directory mode is forced to 0700.
   */
  write(fields: CredentialFields): void {
    this.ensureDirectory()
    const tmp = `${this.filePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
    const cleanedProviders: Record<string, string> = {}
    for (const [k, v] of Object.entries(fields.providerTokens ?? {})) {
      const trimmed = typeof v === 'string' ? v.trim() : ''
      if (k.trim().length > 0 && trimmed.length > 0) {
        cleanedProviders[k] = trimmed
      }
    }
    const payload = JSON.stringify(
      {
        llmToken: fields.llmToken?.trim() ?? '',
        asrToken: fields.asrToken?.trim() ?? '',
        providerTokens: cleanedProviders,
      },
      null,
      2,
    )
    try {
      const fd = openSync(tmp, 'wx', 0o600)
      try {
        writeFileSync(fd, payload, 'utf8')
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      chmodSync(tmp, 0o600)
      renameSync(tmp, this.filePath)
      chmodSync(this.filePath, 0o600)
    } catch (error) {
      try {
        unlinkSync(tmp)
      } catch {
        // already gone
      }
      throw error
    }
  }

  update(patch: Partial<CredentialFields>): void {
    const current = this.read()
    this.write({
      llmToken: patch.llmToken ?? current.llmToken,
      asrToken: patch.asrToken ?? current.asrToken,
      providerTokens: patch.providerTokens ?? current.providerTokens,
    })
  }

  getProviderToken(id: string): string {
    return this.read().providerTokens?.[id] ?? ''
  }

  hasProviderToken(id: string): boolean {
    return this.getProviderToken(id).length > 0
  }

  setProviderToken(id: string, token: string): void {
    const current = this.read()
    const nextTokens = { ...(current.providerTokens ?? {}) }
    const trimmed = token.trim()
    if (trimmed.length > 0) nextTokens[id] = trimmed
    else delete nextTokens[id]
    this.write({ ...current, providerTokens: nextTokens })
  }

  deleteProviderToken(id: string): void {
    const current = this.read()
    const currentTokens = current.providerTokens ?? {}
    if (!(id in currentTokens)) return
    const nextTokens = { ...currentTokens }
    delete nextTokens[id]
    this.write({ ...current, providerTokens: nextTokens })
  }

  clear(): void {
    if (existsSync(this.filePath)) {
      try {
        unlinkSync(this.filePath)
      } catch {
        // fall through to an empty write
      }
    }
    this.write(emptyCredentialFields())
  }

  /**
   * Read the old `Skydive-Agent/credentials.json` WITHOUT modifying it.
   * Returns only the masked summary plus whether anything was imported. The
   * old file is never locked or written (old NSLock is not cross-process safe).
   */
  importLegacy(legacyPath: string): { imported: boolean; summary: CredentialSummary } {
    try {
      const parsed: unknown = JSON.parse(readFileSync(legacyPath, 'utf8'))
      if (!isRecord(parsed)) return { imported: false, summary: this.summary() }
      const next = emptyCredentialFields()
      for (const [legacyKey, field] of Object.entries(LEGACY_KEY_MAP)) {
        const value = parsed[legacyKey]
        if (typeof value === 'string' && value.trim().length > 0) {
          next[field] = value.trim()
        }
      }
      const imported = next.llmToken.length > 0 || next.asrToken.length > 0
      if (imported) this.write(next)
      return { imported, summary: this.summary() }
    } catch {
      return { imported: false, summary: this.summary() }
    }
  }

  /** Throws unless the file exists with private mode (for tests / diagnostics). */
  verifyPermissions(): { ok: boolean; mode: number | null } {
    try {
      const stats = statSync(this.filePath)
      const mode = stats.mode & 0o777
      return { ok: (mode & 0o077) === 0, mode }
    } catch {
      return { ok: false, mode: null }
    }
  }
}

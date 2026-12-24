import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { randomBytes, randomUUID } from 'node:crypto'
import { dirname } from 'node:path'
import type {
  ModelProviderProfile,
  ProviderDialect,
  ReasoningEffort,
} from '../shared/types.ts'

export const PROVIDER_DIALECTS: readonly ProviderDialect[] = [
  'openai',
  'dashscope',
  'qwen4',
  'deepseek',
  'openai_realtime',
  'gemini_live',
]

export const REASONING_EFFORTS: readonly ReasoningEffort[] = ['off', 'low', 'high', 'xhigh']

export function isHTTPDialect(dialect: string): boolean {
  return ['openai', 'dashscope', 'qwen4', 'deepseek'].includes(dialect.toLowerCase())
}

export function normalizeDialect(raw: string | undefined): ProviderDialect {
  const v = (raw ?? '').trim().toLowerCase()
  if ((PROVIDER_DIALECTS as readonly string[]).includes(v)) return v as ProviderDialect
  return 'openai'
}

export function normalizeReasoningEffort(raw: string | undefined): ReasoningEffort {
  const v = (raw ?? '').trim().toLowerCase()
  if ((REASONING_EFFORTS as readonly string[]).includes(v)) return v as ReasoningEffort
  return 'low'
}

export function deriveProviderName(baseUrl: string, dialect: ProviderDialect): string {
  const trimmed = baseUrl.trim()
  if (trimmed) {
    try {
      const u = new URL(trimmed)
      if (u.host) return u.host
    } catch {
      // fall through
    }
  }
  switch (dialect) {
    case 'dashscope':
      return 'DashScope'
    case 'qwen4':
      return 'Qwen4'
    case 'deepseek':
      return 'DeepSeek'
    case 'openai_realtime':
      return 'OpenAI Realtime'
    case 'gemini_live':
      return 'Gemini Live'
    default:
      return 'OpenAI'
  }
}

export interface ProvidersFile {
  version: 1
  activeProviderId: string | null
  providers: ModelProviderProfile[]
}

export interface ProviderMetadataPatch {
  id?: string
  name: string
  dialect: ProviderDialect
  baseUrl: string
  model: string
  reasoningEffort?: ReasoningEffort
  activate?: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function sanitizeProfile(raw: unknown): ModelProviderProfile | null {
  if (!isRecord(raw)) return null
  if (typeof raw.id !== 'string' || !raw.id.trim()) return null
  if (typeof raw.name !== 'string' || !raw.name.trim()) return null
  if (typeof raw.dialect !== 'string' || !(PROVIDER_DIALECTS as readonly string[]).includes(raw.dialect)) {
    return null
  }
  const dialect = raw.dialect as ProviderDialect
  const baseUrl = typeof raw.baseUrl === 'string' ? raw.baseUrl.trim() : ''
  const model = typeof raw.model === 'string' ? raw.model.trim() : ''
  const reasoningEffort =
    typeof raw.reasoningEffort === 'string' && (REASONING_EFFORTS as readonly string[]).includes(raw.reasoningEffort)
      ? (raw.reasoningEffort as ReasoningEffort)
      : isHTTPDialect(dialect)
        ? 'low'
        : undefined
  const now = Date.now()
  return {
    id: raw.id.trim(),
    name: raw.name.trim(),
    dialect,
    baseUrl,
    model,
    ...(isHTTPDialect(dialect) && reasoningEffort ? { reasoningEffort } : {}),
    createdAt: typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : now,
    updatedAt: typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : now,
  }
}

/**
 * Stores non-secret model provider metadata in `<supportDir>/providers.json`.
 * API keys are stored separately in CredentialStore keyed by provider `id`.
 */
export class ProviderStore {
  readonly filePath: string
  private state: ProvidersFile = { version: 1, activeProviderId: null, providers: [] }

  constructor(filePath: string) {
    this.filePath = filePath
    this.load()
  }

  exists(): boolean {
    return existsSync(this.filePath)
  }

  load(): ProvidersFile {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.filePath, 'utf8'))
      if (!isRecord(parsed) || !Array.isArray(parsed.providers)) {
        this.state = { version: 1, activeProviderId: null, providers: [] }
        return this.snapshot()
      }
      const providers = parsed.providers
        .map(sanitizeProfile)
        .filter((item): item is ModelProviderProfile => item !== null)
      const activeCandidate = typeof parsed.activeProviderId === 'string' ? parsed.activeProviderId : null
      const activeProviderId =
        activeCandidate && providers.some((p) => p.id === activeCandidate)
          ? activeCandidate
          : (providers[0]?.id ?? null)
      this.state = { version: 1, activeProviderId, providers }
    } catch {
      this.state = { version: 1, activeProviderId: null, providers: [] }
    }
    return this.snapshot()
  }

  private persist(next: ProvidersFile): void {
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

  snapshot(): ProvidersFile {
    return {
      version: 1,
      activeProviderId: this.state.activeProviderId,
      providers: this.state.providers.map((p) => ({ ...p })),
    }
  }

  getAll(): ModelProviderProfile[] {
    return this.state.providers.map((p) => ({ ...p }))
  }

  getActiveId(): string | null {
    return this.state.activeProviderId
  }

  getById(id: string): ModelProviderProfile | null {
    const found = this.state.providers.find((p) => p.id === id)
    return found ? { ...found } : null
  }

  getActive(): ModelProviderProfile | null {
    if (!this.state.activeProviderId) return null
    return this.getById(this.state.activeProviderId)
  }

  /**
   * One-time migration from legacy single-form `runtime.json` + `llmToken`.
   * Returns the migrated provider id if a migration was performed.
   */
  migrateFromLegacy(
    legacy: { dialect?: string; baseUrl?: string; model?: string; reasoningEffort?: string },
    hasLegacyToken: boolean,
    copyTokenToProvider: (providerId: string) => void,
  ): ModelProviderProfile | null {
    if (this.exists()) return null
    const baseUrl = (legacy.baseUrl ?? '').trim()
    const model = (legacy.model ?? '').trim()
    const hasData = Boolean(baseUrl || model || legacy.dialect || hasLegacyToken)
    if (!hasData) return null

    const id = 'migrated-default'
    const dialect = normalizeDialect(legacy.dialect)
    const now = Date.now()
    const profile: ModelProviderProfile = {
      id,
      name: deriveProviderName(baseUrl, dialect),
      dialect,
      baseUrl,
      model,
      ...(isHTTPDialect(dialect) ? { reasoningEffort: normalizeReasoningEffort(legacy.reasoningEffort) } : {}),
      createdAt: now,
      updatedAt: now,
    }
    if (hasLegacyToken) copyTokenToProvider(id)
    const next: ProvidersFile = {
      version: 1,
      activeProviderId: id,
      providers: [profile],
    }
    this.persist(next)
    this.state = next
    return { ...profile }
  }

  upsert(patch: ProviderMetadataPatch): ModelProviderProfile {
    const name = patch.name.trim()
    if (!name) throw new Error('provider_name_required')
    const baseUrl = patch.baseUrl.trim()
    const model = patch.model.trim()
    if (isHTTPDialect(patch.dialect) && !baseUrl) throw new Error('provider_base_url_required')
    if (isHTTPDialect(patch.dialect) && !model) throw new Error('provider_model_required')

    const now = Date.now()
    const providers = [...this.state.providers]
    let saved: ModelProviderProfile

    if (patch.id) {
      const idx = providers.findIndex((p) => p.id === patch.id)
      if (idx < 0) throw new Error('provider_not_found')
      const prev = providers[idx]
      saved = {
        ...prev,
        name,
        dialect: patch.dialect,
        baseUrl,
        model,
        ...(isHTTPDialect(patch.dialect)
          ? { reasoningEffort: patch.reasoningEffort ?? prev.reasoningEffort ?? 'low' }
          : { reasoningEffort: undefined }),
        updatedAt: now,
      }
      if (!isHTTPDialect(patch.dialect)) delete saved.reasoningEffort
      providers[idx] = saved
    } else {
      const id = `prov_${randomUUID().slice(0, 8)}`
      saved = {
        id,
        name,
        dialect: patch.dialect,
        baseUrl,
        model,
        ...(isHTTPDialect(patch.dialect) ? { reasoningEffort: patch.reasoningEffort ?? 'low' } : {}),
        createdAt: now,
        updatedAt: now,
      }
      providers.push(saved)
    }

    const activeProviderId =
      patch.activate || !this.state.activeProviderId ? saved.id : this.state.activeProviderId
    const next: ProvidersFile = { version: 1, activeProviderId, providers }
    this.persist(next)
    this.state = next
    return { ...saved }
  }

  activate(id: string): ModelProviderProfile {
    const target = this.state.providers.find((p) => p.id === id)
    if (!target) throw new Error('provider_not_found')
    const next: ProvidersFile = {
      version: 1,
      activeProviderId: target.id,
      providers: [...this.state.providers],
    }
    this.persist(next)
    this.state = next
    return { ...target }
  }

  remove(id: string): { removed: ModelProviderProfile; nextActive: ModelProviderProfile | null } {
    const idx = this.state.providers.findIndex((p) => p.id === id)
    if (idx < 0) throw new Error('provider_not_found')
    const removed = this.state.providers[idx]
    const providers = this.state.providers.filter((p) => p.id !== id)
    const activeProviderId =
      this.state.activeProviderId === id ? (providers[0]?.id ?? null) : this.state.activeProviderId
    const next: ProvidersFile = { version: 1, activeProviderId, providers }
    this.persist(next)
    this.state = next
    const nextActive = activeProviderId ? (providers.find((p) => p.id === activeProviderId) ?? null) : null
    return { removed: { ...removed }, nextActive: nextActive ? { ...nextActive } : null }
  }
}

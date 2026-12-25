import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { randomBytes, randomUUID } from 'node:crypto'
import { dirname } from 'node:path'
import type {
  AsrProviderEngine,
  AsrProviderProfile,
  ModelMode,
  ModelProviderProfile,
  ProviderDialect,
  ReasoningEffort,
  TtsProviderEngine,
  TtsProviderProfile,
} from '../shared/types.ts'

export const ASR_ENGINES: readonly AsrProviderEngine[] = ['local', 'http']
export const TTS_ENGINES: readonly TtsProviderEngine[] = ['system', 'kokoro', 'qwen3-tts', 'cloud']

export const PROVIDER_DIALECTS: readonly ProviderDialect[] = [
  'openai',
  'dashscope',
  'qwen4',
  'deepseek',
  'openai_realtime',
  'gemini_live',
]

export const REASONING_EFFORTS: readonly ReasoningEffort[] = ['off', 'low', 'high', 'xhigh']

export const MODEL_MODES: readonly ModelMode[] = ['http', 'live']

export function isHTTPDialect(dialect: string): boolean {
  return ['openai', 'dashscope', 'qwen4', 'deepseek'].includes(dialect.toLowerCase())
}

export function modeForDialect(dialect: string): ModelMode {
  return isHTTPDialect(dialect) ? 'http' : 'live'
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
  modelMode?: ModelMode
  activeHttpProviderId?: string | null
  activeLiveProviderId?: string | null
  activeProviderId: string | null
  providers: ModelProviderProfile[]
  activeAsrProviderId?: string | null
  asrProviders?: AsrProviderProfile[]
  activeTtsProviderId?: string | null
  ttsProviders?: TtsProviderProfile[]
}

export interface AsrProviderMetadataPatch {
  id?: string
  name: string
  engine: AsrProviderEngine
  endpoint: string
  model: string
  activate?: boolean
}

export interface TtsProviderMetadataPatch {
  id?: string
  name: string
  engine: TtsProviderEngine
  model: string
  voice: string
  workspace?: string
  activate?: boolean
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

function sanitizeAsrProfile(raw: unknown): AsrProviderProfile | null {
  if (!isRecord(raw)) return null
  if (typeof raw.id !== 'string' || !raw.id.trim()) return null
  if (typeof raw.name !== 'string' || !raw.name.trim()) return null
  if (typeof raw.engine !== 'string' || !(ASR_ENGINES as readonly string[]).includes(raw.engine)) return null
  const now = Date.now()
  return {
    id: raw.id.trim(),
    name: raw.name.trim(),
    engine: raw.engine as AsrProviderEngine,
    endpoint: typeof raw.endpoint === 'string' ? raw.endpoint.trim() : '',
    model: typeof raw.model === 'string' ? raw.model.trim() : '',
    createdAt: typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : now,
    updatedAt: typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : now,
  }
}

function sanitizeTtsProfile(raw: unknown): TtsProviderProfile | null {
  if (!isRecord(raw)) return null
  if (typeof raw.id !== 'string' || !raw.id.trim()) return null
  if (typeof raw.name !== 'string' || !raw.name.trim()) return null
  if (typeof raw.engine !== 'string' || !(TTS_ENGINES as readonly string[]).includes(raw.engine)) return null
  const now = Date.now()
  return {
    id: raw.id.trim(),
    name: raw.name.trim(),
    engine: raw.engine as TtsProviderEngine,
    model: typeof raw.model === 'string' ? raw.model.trim() : '',
    voice: typeof raw.voice === 'string' ? raw.voice.trim() : '',
    workspace: typeof raw.workspace === 'string' ? raw.workspace.trim() : '',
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
  private state: ProvidersFile = {
    version: 1,
    modelMode: 'http',
    activeHttpProviderId: null,
    activeLiveProviderId: null,
    activeProviderId: null,
    providers: [],
    activeAsrProviderId: null,
    asrProviders: [],
    activeTtsProviderId: null,
    ttsProviders: [],
  }

  constructor(filePath: string) {
    this.filePath = filePath
    this.load()
  }

  exists(): boolean {
    return existsSync(this.filePath)
  }

  private emptyState(): ProvidersFile {
    return {
      version: 1,
      modelMode: 'http',
      activeHttpProviderId: null,
      activeLiveProviderId: null,
      activeProviderId: null,
      providers: [],
      activeAsrProviderId: null,
      asrProviders: [],
      activeTtsProviderId: null,
      ttsProviders: [],
    }
  }

  private firstIdForMode(providers: ModelProviderProfile[], mode: ModelMode): string | null {
    return providers.find((p) => modeForDialect(p.dialect) === mode)?.id ?? null
  }

  private resolveModeActiveId(
    providers: ModelProviderProfile[],
    mode: ModelMode,
    preferred: unknown,
    fallback?: string | null,
  ): string | null {
    if (
      typeof preferred === 'string' &&
      providers.some((p) => p.id === preferred && modeForDialect(p.dialect) === mode)
    ) {
      return preferred
    }
    if (
      fallback &&
      providers.some((p) => p.id === fallback && modeForDialect(p.dialect) === mode)
    ) {
      return fallback
    }
    return this.firstIdForMode(providers, mode)
  }

  load(): ProvidersFile {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.filePath, 'utf8'))
      if (!isRecord(parsed)) {
        this.state = this.emptyState()
        return this.snapshot()
      }
      const providers = Array.isArray(parsed.providers)
        ? parsed.providers.map(sanitizeProfile).filter((item): item is ModelProviderProfile => item !== null)
        : []
      const activeCandidate = typeof parsed.activeProviderId === 'string' ? parsed.activeProviderId : null
      const legacyActive =
        (activeCandidate ? providers.find((p) => p.id === activeCandidate) : undefined) ??
        providers[0] ??
        null

      const hasExplicitMode = parsed.modelMode === 'http' || parsed.modelMode === 'live'
      const modelMode: ModelMode = hasExplicitMode
        ? (parsed.modelMode as ModelMode)
        : legacyActive
          ? modeForDialect(legacyActive.dialect)
          : 'http'

      const activeHttpProviderId = this.resolveModeActiveId(
        providers,
        'http',
        parsed.activeHttpProviderId,
        legacyActive && modeForDialect(legacyActive.dialect) === 'http' ? legacyActive.id : null,
      )
      const activeLiveProviderId = this.resolveModeActiveId(
        providers,
        'live',
        parsed.activeLiveProviderId,
        legacyActive && modeForDialect(legacyActive.dialect) === 'live' ? legacyActive.id : null,
      )
      const activeProviderId = modelMode === 'http' ? activeHttpProviderId : activeLiveProviderId

      const asrProviders = Array.isArray(parsed.asrProviders)
        ? parsed.asrProviders.map(sanitizeAsrProfile).filter((item): item is AsrProviderProfile => item !== null)
        : []
      const activeAsrCandidate = typeof parsed.activeAsrProviderId === 'string' ? parsed.activeAsrProviderId : null
      const activeAsrProviderId =
        activeAsrCandidate && asrProviders.some((p) => p.id === activeAsrCandidate)
          ? activeAsrCandidate
          : (asrProviders[0]?.id ?? null)

      const ttsProviders = Array.isArray(parsed.ttsProviders)
        ? parsed.ttsProviders.map(sanitizeTtsProfile).filter((item): item is TtsProviderProfile => item !== null)
        : []
      const activeTtsCandidate = typeof parsed.activeTtsProviderId === 'string' ? parsed.activeTtsProviderId : null
      const activeTtsProviderId =
        activeTtsCandidate && ttsProviders.some((p) => p.id === activeTtsCandidate)
          ? activeTtsCandidate
          : (ttsProviders[0]?.id ?? null)

      this.state = {
        version: 1,
        modelMode,
        activeHttpProviderId,
        activeLiveProviderId,
        activeProviderId,
        providers,
        activeAsrProviderId,
        asrProviders,
        activeTtsProviderId,
        ttsProviders,
      }
    } catch {
      this.state = this.emptyState()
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
      modelMode: this.getMode(),
      activeHttpProviderId: this.state.activeHttpProviderId ?? null,
      activeLiveProviderId: this.state.activeLiveProviderId ?? null,
      activeProviderId: this.state.activeProviderId,
      providers: this.state.providers.map((p) => ({ ...p })),
      activeAsrProviderId: this.state.activeAsrProviderId ?? null,
      asrProviders: (this.state.asrProviders ?? []).map((p) => ({ ...p })),
      activeTtsProviderId: this.state.activeTtsProviderId ?? null,
      ttsProviders: (this.state.ttsProviders ?? []).map((p) => ({ ...p })),
    }
  }

  getMode(): ModelMode {
    return this.state.modelMode === 'live' ? 'live' : 'http'
  }

  getActiveIdForMode(mode: ModelMode): string | null {
    return mode === 'http'
      ? (this.state.activeHttpProviderId ?? null)
      : (this.state.activeLiveProviderId ?? null)
  }

  setMode(mode: ModelMode): ModelProviderProfile | null {
    const providers = this.state.providers
    const activeHttpProviderId = this.resolveModeActiveId(
      providers,
      'http',
      this.state.activeHttpProviderId,
    )
    const activeLiveProviderId = this.resolveModeActiveId(
      providers,
      'live',
      this.state.activeLiveProviderId,
    )
    const activeProviderId = mode === 'http' ? activeHttpProviderId : activeLiveProviderId
    const next: ProvidersFile = {
      ...this.state,
      version: 1,
      modelMode: mode,
      activeHttpProviderId,
      activeLiveProviderId,
      activeProviderId,
    }
    this.persist(next)
    this.state = next
    return activeProviderId ? this.getById(activeProviderId) : null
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
    const migratedMode = modeForDialect(dialect)
    const next: ProvidersFile = {
      version: 1,
      modelMode: migratedMode,
      activeHttpProviderId: migratedMode === 'http' ? id : null,
      activeLiveProviderId: migratedMode === 'live' ? id : null,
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

    const entryMode = modeForDialect(saved.dialect)
    let activeHttpProviderId = this.resolveModeActiveId(providers, 'http', this.state.activeHttpProviderId)
    let activeLiveProviderId = this.resolveModeActiveId(providers, 'live', this.state.activeLiveProviderId)
    let modelMode = this.getMode()
    let activeProviderId = this.state.activeProviderId

    if (entryMode === 'http') {
      if (patch.activate || !activeHttpProviderId) activeHttpProviderId = saved.id
    } else {
      if (patch.activate || !activeLiveProviderId) activeLiveProviderId = saved.id
    }

    if (patch.activate) {
      modelMode = entryMode
      activeProviderId = saved.id
    } else if (activeProviderId === saved.id) {
      // Edited the active provider (possibly switching its dialect across modes)
      modelMode = entryMode
      if (entryMode === 'http') activeHttpProviderId = saved.id
      else activeLiveProviderId = saved.id
    } else if (!activeProviderId && (modelMode === entryMode || this.state.providers.length === 0)) {
      modelMode = entryMode
      activeProviderId = saved.id
    }

    const next: ProvidersFile = {
      ...this.state,
      version: 1,
      modelMode,
      activeHttpProviderId,
      activeLiveProviderId,
      activeProviderId,
      providers,
    }
    this.persist(next)
    this.state = next
    return { ...saved }
  }

  activate(id: string): ModelProviderProfile {
    const target = this.state.providers.find((p) => p.id === id)
    if (!target) throw new Error('provider_not_found')
    const mode = modeForDialect(target.dialect)
    const next: ProvidersFile = {
      ...this.state,
      version: 1,
      modelMode: mode,
      activeHttpProviderId: mode === 'http' ? target.id : (this.state.activeHttpProviderId ?? null),
      activeLiveProviderId: mode === 'live' ? target.id : (this.state.activeLiveProviderId ?? null),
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

    const activeHttpProviderId = this.resolveModeActiveId(
      providers,
      'http',
      this.state.activeHttpProviderId === id ? null : this.state.activeHttpProviderId,
    )
    const activeLiveProviderId = this.resolveModeActiveId(
      providers,
      'live',
      this.state.activeLiveProviderId === id ? null : this.state.activeLiveProviderId,
    )

    let modelMode = this.getMode()
    let activeProviderId = this.state.activeProviderId
    if (activeProviderId === id) {
      const sameModeCandidate = modelMode === 'http' ? activeHttpProviderId : activeLiveProviderId
      if (sameModeCandidate) {
        activeProviderId = sameModeCandidate
      } else {
        const otherMode: ModelMode = modelMode === 'http' ? 'live' : 'http'
        const otherCandidate = otherMode === 'http' ? activeHttpProviderId : activeLiveProviderId
        if (otherCandidate) {
          modelMode = otherMode
          activeProviderId = otherCandidate
        } else {
          activeProviderId = null
        }
      }
    }

    const next: ProvidersFile = {
      ...this.state,
      version: 1,
      modelMode,
      activeHttpProviderId,
      activeLiveProviderId,
      activeProviderId,
      providers,
    }
    this.persist(next)
    this.state = next
    const nextActive = activeProviderId ? (providers.find((p) => p.id === activeProviderId) ?? null) : null
    return { removed: { ...removed }, nextActive: nextActive ? { ...nextActive } : null }
  }

  // ── ASR Providers ────────────────────────────────────────────────────────

  getAllAsr(): AsrProviderProfile[] {
    return (this.state.asrProviders ?? []).map((p) => ({ ...p }))
  }

  getActiveAsrId(): string | null {
    return this.state.activeAsrProviderId ?? null
  }

  getActiveAsr(): AsrProviderProfile | null {
    const id = this.getActiveAsrId()
    if (!id) return null
    const found = (this.state.asrProviders ?? []).find((p) => p.id === id)
    return found ? { ...found } : null
  }

  migrateAsrIfNeeded(
    legacy: { asrMode?: string; asrEndpoint?: string; asrModel?: string; localASRModel?: string },
    hasLegacyToken: boolean,
    copyToken: (providerId: string) => void,
  ): AsrProviderProfile | null {
    if ((this.state.asrProviders ?? []).length > 0) return null
    const now = Date.now()
    const isRemote = (legacy.asrMode ?? '').toLowerCase() === 'http'
    const id = 'migrated-asr-default'
    const localModel = (legacy.localASRModel ?? '').trim() || 'FunAudioLLM/SenseVoiceSmall'
    const endpoint = (legacy.asrEndpoint ?? '').trim()
    const remoteModel = (legacy.asrModel ?? '').trim() || 'FunAudioLLM/SenseVoiceSmall'
    const profile: AsrProviderProfile = isRemote
      ? {
          id,
          name: deriveProviderName(endpoint, 'openai'),
          engine: 'http',
          endpoint,
          model: remoteModel,
          createdAt: now,
          updatedAt: now,
        }
      : {
          id,
          name: localModel.includes('Qwen3') ? 'Qwen3-ASR 0.6B' : 'SenseVoice-Small',
          engine: 'local',
          endpoint: '',
          model: localModel,
          createdAt: now,
          updatedAt: now,
        }
    if (isRemote && hasLegacyToken) copyToken(id)
    const next: ProvidersFile = {
      ...this.state,
      version: 1,
      activeAsrProviderId: id,
      asrProviders: [profile],
    }
    this.persist(next)
    this.state = next
    return { ...profile }
  }

  upsertAsr(patch: AsrProviderMetadataPatch): AsrProviderProfile {
    const name = patch.name.trim()
    if (!name) throw new Error('provider_name_required')
    const endpoint = patch.endpoint.trim()
    const model = patch.model.trim()
    if (patch.engine === 'http' && !endpoint) throw new Error('provider_base_url_required')
    if (!model) throw new Error('provider_model_required')

    const now = Date.now()
    const list = [...(this.state.asrProviders ?? [])]
    let saved: AsrProviderProfile
    if (patch.id) {
      const idx = list.findIndex((p) => p.id === patch.id)
      if (idx < 0) throw new Error('provider_not_found')
      saved = { ...list[idx], name, engine: patch.engine, endpoint: patch.engine === 'http' ? endpoint : '', model, updatedAt: now }
      list[idx] = saved
    } else {
      saved = {
        id: `asr_${randomUUID().slice(0, 8)}`,
        name,
        engine: patch.engine,
        endpoint: patch.engine === 'http' ? endpoint : '',
        model,
        createdAt: now,
        updatedAt: now,
      }
      list.push(saved)
    }
    const activeAsrProviderId =
      patch.activate || !this.state.activeAsrProviderId ? saved.id : this.state.activeAsrProviderId
    const next: ProvidersFile = { ...this.state, version: 1, activeAsrProviderId, asrProviders: list }
    this.persist(next)
    this.state = next
    return { ...saved }
  }

  activateAsr(id: string): AsrProviderProfile {
    const target = (this.state.asrProviders ?? []).find((p) => p.id === id)
    if (!target) throw new Error('provider_not_found')
    const next: ProvidersFile = { ...this.state, version: 1, activeAsrProviderId: target.id }
    this.persist(next)
    this.state = next
    return { ...target }
  }

  removeAsr(id: string): { removed: AsrProviderProfile; nextActive: AsrProviderProfile | null } {
    const current = this.state.asrProviders ?? []
    const idx = current.findIndex((p) => p.id === id)
    if (idx < 0) throw new Error('provider_not_found')
    const removed = current[idx]
    const list = current.filter((p) => p.id !== id)
    const activeAsrProviderId =
      this.state.activeAsrProviderId === id ? (list[0]?.id ?? null) : this.state.activeAsrProviderId
    const next: ProvidersFile = { ...this.state, version: 1, activeAsrProviderId, asrProviders: list }
    this.persist(next)
    this.state = next
    const nextActive = activeAsrProviderId ? (list.find((p) => p.id === activeAsrProviderId) ?? null) : null
    return { removed: { ...removed }, nextActive: nextActive ? { ...nextActive } : null }
  }

  // ── TTS Providers ────────────────────────────────────────────────────────

  getAllTts(): TtsProviderProfile[] {
    return (this.state.ttsProviders ?? []).map((p) => ({ ...p }))
  }

  getActiveTtsId(): string | null {
    return this.state.activeTtsProviderId ?? null
  }

  getActiveTts(): TtsProviderProfile | null {
    const id = this.getActiveTtsId()
    if (!id) return null
    const found = (this.state.ttsProviders ?? []).find((p) => p.id === id)
    return found ? { ...found } : null
  }

  migrateTtsIfNeeded(legacy: {
    speechEngine?: string
    speechVoice?: string
    ttsModel?: string
    ttsWorkspace?: string
  }): TtsProviderProfile | null {
    if ((this.state.ttsProviders ?? []).length > 0) return null
    const now = Date.now()
    const rawEngine = (legacy.speechEngine ?? 'system').trim().toLowerCase()
    const engine: TtsProviderEngine = (TTS_ENGINES as readonly string[]).includes(rawEngine)
      ? (rawEngine as TtsProviderEngine)
      : 'system'
    const nameMap: Record<TtsProviderEngine, string> = {
      system: 'macOS 系统语音',
      kokoro: 'Kokoro-82M',
      'qwen3-tts': 'Qwen3-TTS 0.6B',
      cloud: 'Aliyun CosyVoice',
    }
    const id = 'migrated-tts-default'
    const profile: TtsProviderProfile = {
      id,
      name: nameMap[engine],
      engine,
      model: engine === 'cloud' ? ((legacy.ttsModel ?? '').trim() || 'cosyvoice-v3-flash') : '',
      voice: (legacy.speechVoice ?? '').trim(),
      workspace: engine === 'cloud' ? (legacy.ttsWorkspace ?? '').trim() : '',
      createdAt: now,
      updatedAt: now,
    }
    const next: ProvidersFile = {
      ...this.state,
      version: 1,
      activeTtsProviderId: id,
      ttsProviders: [profile],
    }
    this.persist(next)
    this.state = next
    return { ...profile }
  }

  upsertTts(patch: TtsProviderMetadataPatch): TtsProviderProfile {
    const name = patch.name.trim()
    if (!name) throw new Error('provider_name_required')
    const now = Date.now()
    const list = [...(this.state.ttsProviders ?? [])]
    const model = patch.engine === 'cloud' ? patch.model.trim() : ''
    const voice = patch.engine === 'system' ? '' : patch.voice.trim()
    const workspace = patch.engine === 'cloud' ? (patch.workspace ?? '').trim() : ''
    let saved: TtsProviderProfile
    if (patch.id) {
      const idx = list.findIndex((p) => p.id === patch.id)
      if (idx < 0) throw new Error('provider_not_found')
      saved = { ...list[idx], name, engine: patch.engine, model, voice, workspace, updatedAt: now }
      list[idx] = saved
    } else {
      saved = {
        id: `tts_${randomUUID().slice(0, 8)}`,
        name,
        engine: patch.engine,
        model,
        voice,
        workspace,
        createdAt: now,
        updatedAt: now,
      }
      list.push(saved)
    }
    const activeTtsProviderId =
      patch.activate || !this.state.activeTtsProviderId ? saved.id : this.state.activeTtsProviderId
    const next: ProvidersFile = { ...this.state, version: 1, activeTtsProviderId, ttsProviders: list }
    this.persist(next)
    this.state = next
    return { ...saved }
  }

  activateTts(id: string): TtsProviderProfile {
    const target = (this.state.ttsProviders ?? []).find((p) => p.id === id)
    if (!target) throw new Error('provider_not_found')
    const next: ProvidersFile = { ...this.state, version: 1, activeTtsProviderId: target.id }
    this.persist(next)
    this.state = next
    return { ...target }
  }

  removeTts(id: string): { removed: TtsProviderProfile; nextActive: TtsProviderProfile | null } {
    const current = this.state.ttsProviders ?? []
    const idx = current.findIndex((p) => p.id === id)
    if (idx < 0) throw new Error('provider_not_found')
    const removed = current[idx]
    const list = current.filter((p) => p.id !== id)
    const activeTtsProviderId =
      this.state.activeTtsProviderId === id ? (list[0]?.id ?? null) : this.state.activeTtsProviderId
    const next: ProvidersFile = { ...this.state, version: 1, activeTtsProviderId, ttsProviders: list }
    this.persist(next)
    this.state = next
    const nextActive = activeTtsProviderId ? (list.find((p) => p.id === activeTtsProviderId) ?? null) : null
    return { removed: { ...removed }, nextActive: nextActive ? { ...nextActive } : null }
  }
}

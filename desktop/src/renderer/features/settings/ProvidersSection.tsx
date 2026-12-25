import React, { useEffect, useMemo, useState } from 'react'
import { uiText } from '../../i18n'
import { CloseIcon } from '../../src/components/Icons'
import type {
  ModelMode,
  ModelProviderView,
  ProviderDialect,
  ProviderTestResult,
  ReasoningEffort,
  SettingsSnapshot,
} from '../../../shared/types'

interface DialectMeta {
  id: ProviderDialect
  badge: string
  optionLabel: string
  isHTTP: boolean
  defaultUrl: string
  defaultModel: string
  hintZh: string
  hintEn: string
}

const DIALECT_META: readonly DialectMeta[] = [
  {
    id: 'openai',
    badge: 'OpenAI 兼容',
    optionLabel: 'OpenAI 兼容 (HTTP) — 通用 / vLLM / Ollama / mrouter',
    isHTTP: true,
    defaultUrl: 'https://api.example.com/v1',
    defaultModel: 'your-vision-model',
    hintZh: '标准 OpenAI Chat Completions，不发送 chat_template_kwargs，兼容性最好。',
    hintEn: 'Standard OpenAI Chat Completions without chat_template_kwargs.',
  },
  {
    id: 'dashscope',
    badge: 'DashScope',
    optionLabel: 'DashScope (HTTP) — 阿里云通义',
    isHTTP: true,
    defaultUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-vl-max',
    hintZh: '使用顶层 enable_thinking 与 reasoning_effort（off / low / high / xhigh）。',
    hintEn: 'Uses top-level enable_thinking and reasoning_effort.',
  },
  {
    id: 'qwen4',
    badge: 'Qwen / vLLM',
    optionLabel: 'Qwen / 自建思考 (HTTP) — chat_template_kwargs',
    isHTTP: true,
    defaultUrl: 'http://127.0.0.1:8000/v1',
    defaultModel: 'Qwen4-35B-A3B',
    hintZh: '发送 chat_template_kwargs（enable_thinking + reasoning_effort），不含 thinking_mode。',
    hintEn: 'Sends chat_template_kwargs without thinking_mode.',
  },
  {
    id: 'deepseek',
    badge: 'DeepSeek',
    optionLabel: 'DeepSeek (HTTP) — 含 thinking_mode',
    isHTTP: true,
    defaultUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    hintZh: '发送 chat_template_kwargs.thinking_mode = "chat" / "thinking"。',
    hintEn: 'Sends chat_template_kwargs.thinking_mode = "chat" / "thinking".',
  },
  {
    id: 'openai_realtime',
    badge: 'OpenAI Realtime',
    optionLabel: 'OpenAI Realtime (WebSocket)',
    isHTTP: false,
    defaultUrl: 'wss://api.openai.com/v1/realtime',
    defaultModel: 'gpt-4o-realtime-preview',
    hintZh: '全双工实时语音 + 视觉 WebSocket（URL 可留空使用官方地址）。',
    hintEn: 'Full-duplex WebSocket audio & vision (leave URL blank for official endpoint).',
  },
  {
    id: 'gemini_live',
    badge: 'Gemini Live',
    optionLabel: 'Gemini Live (WebSocket)',
    isHTTP: false,
    defaultUrl: 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent',
    defaultModel: 'gemini-2.0-flash-live-001',
    hintZh: 'Google BidiGenerateContent 实时 WebSocket（URL 可留空使用官方地址）。',
    hintEn: 'Google BidiGenerateContent live WebSocket (leave URL blank for official endpoint).',
  },
]

const EFFORT_OPTIONS: readonly ReasoningEffort[] = ['off', 'low', 'high', 'xhigh']

function getDialectMeta(dialect: ProviderDialect): DialectMeta {
  return DIALECT_META.find((d) => d.id === dialect) ?? DIALECT_META[0]
}

function isLocalUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim()
  if (!trimmed) return false
  try {
    const h = new URL(trimmed).hostname.toLowerCase()
    if (h === 'localhost' || h === '127.0.0.1' || h === '::1') return true
    if (h.startsWith('192.168.') || h.startsWith('10.')) return true
    const m = /^172\.(\d+)\./.exec(h)
    if (m) {
      const n = Number(m[1])
      return n >= 16 && n <= 31
    }
    return false
  } catch {
    return false
  }
}

function shortEndpoint(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  if (!trimmed) return '官方默认'
  try {
    const u = new URL(trimmed)
    const p = u.pathname === '/' ? '' : u.pathname
    return `${u.host}${p}`
  } catch {
    return trimmed
  }
}

function isReady(p: ModelProviderView): boolean {
  const meta = getDialectMeta(p.dialect)
  if (!meta.isHTTP) return p.hasApiKey
  if (!p.baseUrl.trim() || !p.model.trim()) return false
  return p.hasApiKey || isLocalUrl(p.baseUrl)
}

function modeForDialect(dialect: ProviderDialect): ModelMode {
  return getDialectMeta(dialect).isHTTP ? 'http' : 'live'
}

interface Props {
  lang: string
  modelMode: ModelMode
  providers: ModelProviderView[]
  onUpdated: (next: SettingsSnapshot, message?: string) => void
  onError: (message: string) => void
}

interface DraftState {
  id?: string
  mode: ModelMode
  name: string
  dialect: ProviderDialect
  baseUrl: string
  model: string
  reasoningEffort: ReasoningEffort
  apiKey: string
  hasSavedKey: boolean
  clearApiKey: boolean
  activate: boolean
}

export function ProvidersSection({ lang, modelMode, providers, onUpdated, onError }: Props): React.JSX.Element {
  const t = (key: string): string => uiText(lang, key)
  const isEn = lang.toLowerCase().startsWith('en')

  const [modalOpen, setModalOpen] = useState(false)
  const [draft, setDraft] = useState<DraftState | null>(null)
  const [switchingMode, setSwitchingMode] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<ProviderTestResult | null>(null)
  const [modalError, setModalError] = useState<string | null>(null)

  useEffect(() => {
    if (!modalOpen) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setModalOpen(false)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [modalOpen])

  const httpProviders = useMemo(
    () => providers.filter((p) => modeForDialect(p.dialect) === 'http'),
    [providers],
  )
  const liveProviders = useMemo(
    () => providers.filter((p) => modeForDialect(p.dialect) === 'live'),
    [providers],
  )
  const visibleProviders = modelMode === 'http' ? httpProviders : liveProviders
  const modalDialects = useMemo(
    () => DIALECT_META.filter((opt) => (draft ? (draft.mode === 'http' ? opt.isHTTP : !opt.isHTTP) : opt.isHTTP)),
    [draft],
  )

  const activeMeta = useMemo(
    () => (draft ? getDialectMeta(draft.dialect) : DIALECT_META[0]),
    [draft],
  )

  async function handleModeChange(nextMode: ModelMode): Promise<void> {
    if (nextMode === modelMode || switchingMode) return
    setSwitchingMode(true)
    setConfirmDeleteId(null)
    try {
      const next = await window.settingsApi.setProviderMode(nextMode)
      onUpdated(next, t('provider.modeSwitched'))
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e))
    } finally {
      setSwitchingMode(false)
    }
  }

  function openAdd(): void {
    const defaultDialect: ProviderDialect = modelMode === 'http' ? 'openai' : 'openai_realtime'
    setDraft({
      mode: modelMode,
      name: '',
      dialect: defaultDialect,
      baseUrl: '',
      model: '',
      reasoningEffort: 'low',
      apiKey: '',
      hasSavedKey: false,
      clearApiKey: false,
      activate: true,
    })
    setTestResult(null)
    setModalError(null)
    setModalOpen(true)
  }

  function openEdit(p: ModelProviderView): void {
    setDraft({
      id: p.id,
      mode: modeForDialect(p.dialect),
      name: p.name,
      dialect: p.dialect,
      baseUrl: p.baseUrl,
      model: p.model,
      reasoningEffort: p.reasoningEffort ?? 'low',
      apiKey: '',
      hasSavedKey: p.hasApiKey,
      clearApiKey: false,
      activate: p.isActive,
    })
    setTestResult(null)
    setModalError(null)
    setModalOpen(true)
  }

  async function handleActivate(id: string): Promise<void> {
    setBusyId(id)
    try {
      const next = await window.settingsApi.activateProvider(id)
      onUpdated(next, t('provider.switched'))
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusyId(null)
    }
  }

  async function handleDelete(id: string): Promise<void> {
    setBusyId(id)
    setConfirmDeleteId(null)
    try {
      const next = await window.settingsApi.deleteProvider(id)
      onUpdated(next, t('provider.deleted'))
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusyId(null)
    }
  }

  async function handleTest(): Promise<void> {
    if (!draft) return
    setTesting(true)
    setTestResult(null)
    setModalError(null)
    try {
      const res = await window.settingsApi.testProvider({
        ...(draft.id ? { id: draft.id } : {}),
        dialect: draft.dialect,
        baseUrl: draft.baseUrl,
        model: draft.model,
        ...(draft.apiKey.trim().length > 0 ? { apiKey: draft.apiKey.trim() } : {}),
      })
      setTestResult(res)
    } catch (e) {
      setTestResult({
        ok: false,
        latencyMs: 0,
        message: e instanceof Error ? e.message : String(e),
      })
    } finally {
      setTesting(false)
    }
  }

  async function handleSave(): Promise<void> {
    if (!draft) return
    const meta = getDialectMeta(draft.dialect)
    if (!draft.name.trim()) {
      setModalError(t('provider.errName'))
      return
    }
    if (meta.isHTTP && !draft.baseUrl.trim()) {
      setModalError(t('provider.errBaseUrl'))
      return
    }
    if (meta.isHTTP && !draft.model.trim()) {
      setModalError(t('provider.errModel'))
      return
    }
    setSaving(true)
    setModalError(null)
    try {
      const next = await window.settingsApi.upsertProvider({
        ...(draft.id ? { id: draft.id } : {}),
        name: draft.name.trim(),
        dialect: draft.dialect,
        baseUrl: draft.baseUrl.trim(),
        model: draft.model.trim(),
        ...(meta.isHTTP ? { reasoningEffort: draft.reasoningEffort } : {}),
        ...(draft.apiKey.trim().length > 0 ? { apiKey: draft.apiKey.trim() } : {}),
        ...(draft.clearApiKey ? { clearApiKey: true } : {}),
        activate: draft.activate,
      })
      setModalOpen(false)
      onUpdated(next, t('provider.saved'))
    } catch (e) {
      setModalError(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="ms-group">
      <div className="ms-group-title">{t('provider.section')}</div>

      <div className="ms-group-box ms-provider-mode-box">
        <div className="ms-form-row">
          <span className="ms-form-label">{t('provider.modeLabel')}</span>
          <div className="ms-segmented" role="tablist" aria-label={t('provider.modeLabel')}>
            <button
              type="button"
              role="tab"
              aria-selected={modelMode === 'http'}
              disabled={switchingMode}
              className={modelMode === 'http' ? 'is-active' : ''}
              onClick={() => void handleModeChange('http')}
            >
              {t('provider.modeHttp')}
              {httpProviders.length > 0 && <span className="ms-mode-count">{httpProviders.length}</span>}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={modelMode === 'live'}
              disabled={switchingMode}
              className={modelMode === 'live' ? 'is-active' : ''}
              onClick={() => void handleModeChange('live')}
            >
              {t('provider.modeLive')}
              {liveProviders.length > 0 && <span className="ms-mode-count">{liveProviders.length}</span>}
            </button>
          </div>
        </div>
        <div className="ms-form-hint">
          {modelMode === 'http' ? t('provider.modeHintHttp') : t('provider.modeHintLive')}
          {visibleProviders.length === 0 && (
            <>
              {' '}
              <span className="ms-text-amber">{t('provider.modeMissingHint')}</span>
            </>
          )}
        </div>
      </div>

      <div className="ms-provider-list">
        {visibleProviders.length === 0 && (
          <div className="ms-provider-empty">
            {modelMode === 'http' ? t('provider.emptyHttp') : t('provider.emptyLive')}
          </div>
        )}

        {visibleProviders.map((p) => {
          const meta = getDialectMeta(p.dialect)
          const ready = isReady(p)
          const isBusy = busyId === p.id
          const confirming = confirmDeleteId === p.id
          const subtitle = `${shortEndpoint(p.baseUrl)} · ${p.model || meta.defaultModel}`

          return (
            <div
              key={p.id}
              className={`ms-provider-card ${p.isActive ? 'is-active' : ''}`}
            >
              <div className="ms-provider-main">
                <div className="ms-provider-title-row">
                  <span className="ms-provider-name">{p.name}</span>
                  <span className="ms-provider-badge">{meta.badge}</span>
                  <span
                    className={`ms-provider-dot ${ready ? (p.isActive ? 'is-ready-active' : 'is-ready') : 'is-missing'}`}
                    title={ready ? t('provider.statusReady') : t('provider.statusMissingKey')}
                  />
                  {p.isActive && (
                    <span className="ms-provider-active-pill">{t('provider.active')}</span>
                  )}
                </div>
                <div className="ms-provider-sub ms-mono" title={subtitle}>
                  {subtitle}
                </div>
              </div>

              <div className="ms-provider-actions">
                {confirming ? (
                  <>
                    <button
                      type="button"
                      className="ms-btn-danger-link"
                      disabled={isBusy}
                      onClick={() => void handleDelete(p.id)}
                    >
                      {t('provider.confirmDelete')}
                    </button>
                    <button
                      type="button"
                      className="ms-btn-secondary"
                      disabled={isBusy}
                      onClick={() => setConfirmDeleteId(null)}
                    >
                      {t('provider.cancel')}
                    </button>
                  </>
                ) : (
                  <>
                    {!p.isActive && (
                      <button
                        type="button"
                        className="ms-btn-secondary"
                        disabled={isBusy}
                        onClick={() => void handleActivate(p.id)}
                      >
                        {t('provider.enable')}
                      </button>
                    )}
                    <button
                      type="button"
                      className="ms-btn-secondary"
                      disabled={isBusy}
                      onClick={() => openEdit(p)}
                    >
                      {t('provider.edit')}
                    </button>
                    <button
                      type="button"
                      className="ms-btn-danger-link"
                      disabled={isBusy}
                      onClick={() => setConfirmDeleteId(p.id)}
                    >
                      {t('provider.delete')}
                    </button>
                  </>
                )}
              </div>
            </div>
          )
        })}

        <button
          type="button"
          className="ms-provider-add"
          onClick={openAdd}
        >
          {modelMode === 'http' ? t('provider.addHttp') : t('provider.addLive')}
        </button>
      </div>

      {modalOpen && draft && (
        <div
          className="ms-modal-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setModalOpen(false)
          }}
        >
          <div className="ms-modal-card" role="dialog" aria-modal="true">
            <div className="ms-modal-header">
              <span>
                {draft.id
                  ? draft.mode === 'http' ? t('provider.modalEditHttp') : t('provider.modalEditLive')
                  : draft.mode === 'http' ? t('provider.modalAddHttp') : t('provider.modalAddLive')}
              </span>
              <button
                type="button"
                className="ms-icon-close"
                aria-label={t('provider.cancel')}
                onClick={() => setModalOpen(false)}
              >
                <CloseIcon size={10} />
              </button>
            </div>

            <div className="ms-modal-body">
              <div className="ms-form-row">
                <span className="ms-form-label">{t('provider.name')}</span>
                <input
                  className="ms-form-input"
                  value={draft.name}
                  placeholder={t('provider.namePlaceholder')}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
              </div>

              <div className="ms-form-row">
                <span className="ms-form-label">{t('api.protocol')}</span>
                <select
                  className="ms-form-select"
                  value={draft.dialect}
                  onChange={(e) => {
                    const nextDialect = e.target.value as ProviderDialect
                    setDraft({ ...draft, dialect: nextDialect })
                    setTestResult(null)
                  }}
                >
                  {modalDialects.map((opt) => (
                    <option key={opt.id} value={opt.id}>{opt.optionLabel}</option>
                  ))}
                </select>
              </div>
              <div className="ms-form-hint ms-modal-hint">
                {isEn ? activeMeta.hintEn : activeMeta.hintZh}
              </div>

              <div className="ms-form-row">
                <span className="ms-form-label">{activeMeta.isHTTP ? t('api.baseUrl') : t('api.wsUrl')}</span>
                <input
                  className="ms-form-input ms-mono"
                  value={draft.baseUrl}
                  placeholder={activeMeta.defaultUrl}
                  onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
                />
              </div>

              <div className="ms-form-row">
                <span className="ms-form-label">{activeMeta.isHTTP ? t('api.visionModel') : t('api.realtimeModel')}</span>
                <input
                  className="ms-form-input ms-mono"
                  list="ms-provider-models"
                  value={draft.model}
                  placeholder={activeMeta.defaultModel}
                  onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                />
                {testResult?.models && testResult.models.length > 0 && (
                  <datalist id="ms-provider-models">
                    {testResult.models.map((m) => <option key={m} value={m} />)}
                  </datalist>
                )}
              </div>

              <div className="ms-form-row">
                <span className="ms-form-label">API Key</span>
                <div className="ms-form-inline">
                  <input
                    type="password"
                    autoComplete="off"
                    className="ms-form-input ms-mono"
                    value={draft.apiKey}
                    placeholder={
                      draft.hasSavedKey && !draft.clearApiKey
                        ? t('api.savedReplace')
                        : t('api.apiKey')
                    }
                    onChange={(e) => setDraft({ ...draft, apiKey: e.target.value, clearApiKey: false })}
                  />
                  {draft.hasSavedKey && !draft.clearApiKey && (
                    <button
                      type="button"
                      className="ms-btn-secondary"
                      onClick={() => setDraft({ ...draft, apiKey: '', clearApiKey: true })}
                    >
                      {t('api.clear')}
                    </button>
                  )}
                </div>
              </div>

              {activeMeta.isHTTP && (
                <div className="ms-form-row">
                  <span className="ms-form-label">{t('provider.reasoningEffort')}</span>
                  <div className="ms-segmented">
                    {EFFORT_OPTIONS.map((opt) => (
                      <button
                        key={opt}
                        type="button"
                        className={draft.reasoningEffort === opt ? 'is-active' : ''}
                        onClick={() => setDraft({ ...draft, reasoningEffort: opt })}
                      >
                        {opt}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <label className="ms-provider-check">
                <input
                  type="checkbox"
                  checked={draft.activate}
                  onChange={(e) => setDraft({ ...draft, activate: e.target.checked })}
                />
                <span>{t('provider.activateOnSave')}</span>
              </label>

              {testResult && (
                <div className={`ms-modal-feedback ${testResult.ok ? 'is-ok' : 'is-err'}`}>
                  {testResult.message}
                </div>
              )}
              {modalError && (
                <div className="ms-modal-feedback is-err">{modalError}</div>
              )}
            </div>

            <div className="ms-modal-footer">
              <button
                type="button"
                className="ms-btn-secondary"
                disabled={testing || saving}
                onClick={() => void handleTest()}
              >
                {testing ? t('provider.testing') : t('provider.test')}
              </button>
              <div className="ms-modal-footer-right">
                <button
                  type="button"
                  className="ms-btn-secondary"
                  disabled={saving}
                  onClick={() => setModalOpen(false)}
                >
                  {t('provider.cancel')}
                </button>
                <button
                  type="button"
                  className="ms-btn-primary"
                  disabled={saving}
                  onClick={() => void handleSave()}
                >
                  {saving ? t('api.applying') : t('general.save')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

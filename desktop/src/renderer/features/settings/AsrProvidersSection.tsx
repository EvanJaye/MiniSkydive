import React, { useEffect, useState } from 'react'
import { uiText } from '../../i18n'
import { CloseIcon } from '../../src/components/Icons'
import type {
  AsrProviderEngine,
  AsrProviderView,
  ProviderTestResult,
  SettingsSnapshot,
} from '../../../shared/types'

const LOCAL_ASR_MODELS = [
  { value: 'FunAudioLLM/SenseVoiceSmall', label: 'SenseVoice-Small INT8' },
  { value: 'Qwen/Qwen3-ASR-0.6B', label: 'Qwen3-ASR 0.6B INT8' },
]

function isLocalUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim()
  if (!trimmed) return false
  try {
    const h = new URL(trimmed).hostname.toLowerCase()
    if (h === 'localhost' || h === '127.0.0.1' || h === '::1') return true
    if (h.startsWith('192.168.') || h.startsWith('10.')) return true
    const m = /^172\.(\d+)\./.exec(h)
    return Boolean(m && Number(m[1]) >= 16 && Number(m[1]) <= 31)
  } catch {
    return false
  }
}

function shortEndpoint(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  if (!trimmed) return ''
  try {
    const u = new URL(trimmed)
    return `${u.host}${u.pathname === '/' ? '' : u.pathname}`
  } catch {
    return trimmed
  }
}

function isAsrReady(p: AsrProviderView): boolean {
  if (p.engine === 'local') return Boolean(p.model.trim())
  if (!p.endpoint.trim() || !p.model.trim()) return false
  return p.hasApiKey || isLocalUrl(p.endpoint)
}

interface Props {
  lang: string
  providers: AsrProviderView[]
  onUpdated: (next: SettingsSnapshot, message?: string) => void
  onError: (message: string) => void
}

interface DraftState {
  id?: string
  name: string
  engine: AsrProviderEngine
  endpoint: string
  model: string
  apiKey: string
  hasSavedKey: boolean
  clearApiKey: boolean
  activate: boolean
}

export function AsrProvidersSection({ lang, providers, onUpdated, onError }: Props): React.JSX.Element {
  const t = (key: string): string => uiText(lang, key)
  const [modalOpen, setModalOpen] = useState(false)
  const [draft, setDraft] = useState<DraftState | null>(null)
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

  function openAdd(): void {
    setDraft({
      name: '',
      engine: 'local',
      endpoint: 'https://api.siliconflow.cn/v1/audio/transcriptions',
      model: 'FunAudioLLM/SenseVoiceSmall',
      apiKey: '',
      hasSavedKey: false,
      clearApiKey: false,
      activate: true,
    })
    setTestResult(null)
    setModalError(null)
    setModalOpen(true)
  }

  function openEdit(p: AsrProviderView): void {
    setDraft({
      id: p.id,
      name: p.name,
      engine: p.engine,
      endpoint: p.endpoint,
      model: p.model,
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
      const next = await window.settingsApi.activateAsrProvider(id)
      onUpdated(next, t('asr.switched'))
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
      const next = await window.settingsApi.deleteAsrProvider(id)
      onUpdated(next, t('asr.deleted'))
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
      const res = await window.settingsApi.testAsrProvider({
        ...(draft.id ? { id: draft.id } : {}),
        engine: draft.engine,
        endpoint: draft.endpoint,
        model: draft.model,
        ...(draft.apiKey.trim().length > 0 ? { apiKey: draft.apiKey.trim() } : {}),
      })
      setTestResult(res)
    } catch (e) {
      setTestResult({ ok: false, latencyMs: 0, message: e instanceof Error ? e.message : String(e) })
    } finally {
      setTesting(false)
    }
  }

  async function handleSave(): Promise<void> {
    if (!draft) return
    if (!draft.name.trim()) {
      setModalError(t('provider.errName'))
      return
    }
    if (draft.engine === 'http' && !draft.endpoint.trim()) {
      setModalError(t('asr.errEndpoint'))
      return
    }
    if (!draft.model.trim()) {
      setModalError(t('provider.errModel'))
      return
    }
    setSaving(true)
    setModalError(null)
    try {
      const next = await window.settingsApi.upsertAsrProvider({
        ...(draft.id ? { id: draft.id } : {}),
        name: draft.name.trim(),
        engine: draft.engine,
        endpoint: draft.engine === 'http' ? draft.endpoint.trim() : '',
        model: draft.model.trim(),
        ...(draft.engine === 'http' && draft.apiKey.trim().length > 0 ? { apiKey: draft.apiKey.trim() } : {}),
        ...(draft.clearApiKey ? { clearApiKey: true } : {}),
        activate: draft.activate,
      })
      setModalOpen(false)
      onUpdated(next, t('asr.saved'))
    } catch (e) {
      setModalError(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="ms-group">
      <div className="ms-group-title">{t('api.asrSection')}</div>
      <div className="ms-provider-list">
        {providers.length === 0 && (
          <div className="ms-provider-empty">{t('asr.empty')}</div>
        )}

        {providers.map((p) => {
          const ready = isAsrReady(p)
          const isBusy = busyId === p.id
          const confirming = confirmDeleteId === p.id
          const badge = p.engine === 'local' ? t('api.local') : t('api.remote')
          const subtitle =
            p.engine === 'local'
              ? p.model
              : `${shortEndpoint(p.endpoint)} · ${p.model}`

          return (
            <div key={p.id} className={`ms-provider-card ${p.isActive ? 'is-active' : ''}`}>
              <div className="ms-provider-main">
                <div className="ms-provider-title-row">
                  <span className="ms-provider-name">{p.name}</span>
                  <span className="ms-provider-badge">{badge}</span>
                  <span
                    className={`ms-provider-dot ${ready ? (p.isActive ? 'is-ready-active' : 'is-ready') : 'is-missing'}`}
                    title={ready ? t('provider.statusReady') : t('provider.statusMissingKey')}
                  />
                  {p.isActive && <span className="ms-provider-active-pill">{t('provider.active')}</span>}
                </div>
                <div className="ms-provider-sub ms-mono" title={subtitle}>{subtitle}</div>
              </div>
              <div className="ms-provider-actions">
                {confirming ? (
                  <>
                    <button type="button" className="ms-btn-danger-link" disabled={isBusy} onClick={() => void handleDelete(p.id)}>
                      {t('provider.confirmDelete')}
                    </button>
                    <button type="button" className="ms-btn-secondary" disabled={isBusy} onClick={() => setConfirmDeleteId(null)}>
                      {t('provider.cancel')}
                    </button>
                  </>
                ) : (
                  <>
                    {!p.isActive && (
                      <button type="button" className="ms-btn-secondary" disabled={isBusy} onClick={() => void handleActivate(p.id)}>
                        {t('provider.enable')}
                      </button>
                    )}
                    <button type="button" className="ms-btn-secondary" disabled={isBusy} onClick={() => openEdit(p)}>
                      {t('provider.edit')}
                    </button>
                    <button type="button" className="ms-btn-danger-link" disabled={isBusy} onClick={() => setConfirmDeleteId(p.id)}>
                      {t('provider.delete')}
                    </button>
                  </>
                )}
              </div>
            </div>
          )
        })}

        <button type="button" className="ms-provider-add" onClick={openAdd}>
          {t('asr.add')}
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
              <span>{draft.id ? t('asr.modalEdit') : t('asr.modalAdd')}</span>
              <button type="button" className="ms-icon-close" aria-label={t('provider.cancel')} onClick={() => setModalOpen(false)}>
                <CloseIcon size={10} />
              </button>
            </div>

            <div className="ms-modal-body">
              <div className="ms-form-row">
                <span className="ms-form-label">{t('provider.name')}</span>
                <input
                  className="ms-form-input"
                  value={draft.name}
                  placeholder={t('asr.namePlaceholder')}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
              </div>

              <div className="ms-form-row">
                <span className="ms-form-label">{t('api.engine')}</span>
                <div className="ms-segmented">
                  <button
                    type="button"
                    className={draft.engine === 'local' ? 'is-active' : ''}
                    onClick={() => {
                      setDraft({ ...draft, engine: 'local', model: draft.model || 'FunAudioLLM/SenseVoiceSmall' })
                      setTestResult(null)
                    }}
                  >
                    {t('api.local')}
                  </button>
                  <button
                    type="button"
                    className={draft.engine === 'http' ? 'is-active' : ''}
                    onClick={() => {
                      setDraft({
                        ...draft,
                        engine: 'http',
                        endpoint: draft.endpoint || 'https://api.siliconflow.cn/v1/audio/transcriptions',
                      })
                      setTestResult(null)
                    }}
                  >
                    {t('api.remote')}
                  </button>
                </div>
              </div>

              {draft.engine === 'local' ? (
                <>
                  <div className="ms-form-row">
                    <span className="ms-form-label">{t('api.asrModel')}</span>
                    <select
                      className="ms-form-select"
                      value={LOCAL_ASR_MODELS.some((m) => m.value === draft.model) ? draft.model : 'FunAudioLLM/SenseVoiceSmall'}
                      onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                    >
                      {LOCAL_ASR_MODELS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                    </select>
                  </div>
                  <div className="ms-form-hint ms-modal-hint">
                    {draft.model === 'Qwen/Qwen3-ASR-0.6B' ? t('api.localHintQwen') : t('api.localHintSense')}
                  </div>
                </>
              ) : (
                <>
                  <div className="ms-form-row">
                    <span className="ms-form-label">{t('api.asrEndpoint')}</span>
                    <input
                      className="ms-form-input ms-mono"
                      value={draft.endpoint}
                      placeholder="https://api.siliconflow.cn/v1/audio/transcriptions"
                      onChange={(e) => setDraft({ ...draft, endpoint: e.target.value })}
                    />
                  </div>
                  <div className="ms-form-row">
                    <span className="ms-form-label">{t('api.asrModel')}</span>
                    <input
                      className="ms-form-input ms-mono"
                      value={draft.model}
                      placeholder="FunAudioLLM/SenseVoiceSmall"
                      onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                    />
                  </div>
                  <div className="ms-form-row">
                    <span className="ms-form-label">API Key</span>
                    <div className="ms-form-inline">
                      <input
                        type="password"
                        autoComplete="off"
                        className="ms-form-input ms-mono"
                        value={draft.apiKey}
                        placeholder={draft.hasSavedKey && !draft.clearApiKey ? t('api.savedReplace') : t('api.apiKey')}
                        onChange={(e) => setDraft({ ...draft, apiKey: e.target.value, clearApiKey: false })}
                      />
                      {draft.hasSavedKey && !draft.clearApiKey && (
                        <button type="button" className="ms-btn-secondary" onClick={() => setDraft({ ...draft, apiKey: '', clearApiKey: true })}>
                          {t('api.clear')}
                        </button>
                      )}
                    </div>
                  </div>
                </>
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
                <div className={`ms-modal-feedback ${testResult.ok ? 'is-ok' : 'is-err'}`}>{testResult.message}</div>
              )}
              {modalError && <div className="ms-modal-feedback is-err">{modalError}</div>}
            </div>

            <div className="ms-modal-footer">
              <button type="button" className="ms-btn-secondary" disabled={testing || saving} onClick={() => void handleTest()}>
                {testing ? t('provider.testing') : t('provider.test')}
              </button>
              <div className="ms-modal-footer-right">
                <button type="button" className="ms-btn-secondary" disabled={saving} onClick={() => setModalOpen(false)}>
                  {t('provider.cancel')}
                </button>
                <button type="button" className="ms-btn-primary" disabled={saving} onClick={() => void handleSave()}>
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

import React, { useEffect, useState } from 'react'
import { uiText } from '../../i18n'
import { CloseIcon } from '../../src/components/Icons'
import type {
  SettingsSnapshot,
  TtsProviderEngine,
  TtsProviderView,
  UiExtras,
} from '../../../shared/types'

const KOKORO_VOICES = [
  'zf_xiaobei', 'zf_xiaoni', 'zf_xiaoxiao', 'zf_xiaoyi',
  'zm_yunjian', 'zm_yunxi', 'zm_yunxia', 'zm_yunyang',
  'af_alloy', 'af_aoede', 'af_bella', 'af_heart', 'af_jessica', 'af_kore', 'af_nicole',
  'af_nova', 'af_river', 'af_sarah', 'af_sky', 'am_adam', 'am_echo', 'am_eric', 'am_fenrir',
  'am_liam', 'am_michael', 'am_onyx', 'am_puck', 'bf_alice', 'bf_emma', 'bm_daniel', 'bm_george',
]
const QWEN_VOICES = ['Vivian', 'Serena', 'Uncle_Fu', 'Ryan', 'Aiden', 'Ono_Anna', 'Sohee', 'Eric', 'Dylan']

interface EngineMeta {
  id: TtsProviderEngine
  badge: string
  optionLabel: string
  defaultModel: string
  defaultVoice: string
}

const TTS_ENGINE_META: readonly EngineMeta[] = [
  { id: 'system', badge: 'macOS', optionLabel: 'macOS 系统语音（离线）', defaultModel: '', defaultVoice: '' },
  { id: 'kokoro', badge: 'Kokoro-82M', optionLabel: 'Kokoro-82M（本地）', defaultModel: '', defaultVoice: 'zf_xiaobei' },
  { id: 'qwen3-tts', badge: 'Qwen3-TTS', optionLabel: 'Qwen3-TTS 0.6B（本地）', defaultModel: '', defaultVoice: 'Vivian' },
  { id: 'cloud', badge: 'CosyVoice', optionLabel: 'Aliyun CosyVoice（云端）', defaultModel: 'cosyvoice-v3-flash', defaultVoice: 'longanyang' },
]

function getEngineMeta(engine: TtsProviderEngine): EngineMeta {
  return TTS_ENGINE_META.find((e) => e.id === engine) ?? TTS_ENGINE_META[0]
}

interface Props {
  lang: string
  providers: TtsProviderView[]
  extras: UiExtras
  cosyVoicePresets: Array<{ label: string; value: string }>
  onUpdated: (next: SettingsSnapshot, message?: string) => void
  onUpdateExtras: (patch: Partial<UiExtras>) => void
  onError: (message: string) => void
}

interface DraftState {
  id?: string
  name: string
  engine: TtsProviderEngine
  model: string
  voice: string
  workspace: string
  apiKey: string
  hasSavedKey: boolean
  clearApiKey: boolean
  activate: boolean
}

export function TtsProvidersSection({
  lang,
  providers,
  extras,
  cosyVoicePresets,
  onUpdated,
  onUpdateExtras,
  onError,
}: Props): React.JSX.Element {
  const t = (key: string): string => uiText(lang, key)
  const [modalOpen, setModalOpen] = useState(false)
  const [draft, setDraft] = useState<DraftState | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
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
      engine: 'system',
      model: '',
      voice: '',
      workspace: '',
      apiKey: '',
      hasSavedKey: false,
      clearApiKey: false,
      activate: true,
    })
    setModalError(null)
    setModalOpen(true)
  }

  function openEdit(p: TtsProviderView): void {
    setDraft({
      id: p.id,
      name: p.name,
      engine: p.engine,
      model: p.model,
      voice: p.voice,
      workspace: p.workspace,
      apiKey: '',
      hasSavedKey: p.hasApiKey,
      clearApiKey: false,
      activate: p.isActive,
    })
    setModalError(null)
    setModalOpen(true)
  }

  async function handleActivate(id: string): Promise<void> {
    setBusyId(id)
    try {
      const next = await window.settingsApi.activateTtsProvider(id)
      onUpdated(next, t('tts.switched'))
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
      const next = await window.settingsApi.deleteTtsProvider(id)
      onUpdated(next, t('tts.deleted'))
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusyId(null)
    }
  }

  async function handleSave(): Promise<void> {
    if (!draft) return
    if (!draft.name.trim()) {
      setModalError(t('provider.errName'))
      return
    }
    setSaving(true)
    setModalError(null)
    try {
      const next = await window.settingsApi.upsertTtsProvider({
        ...(draft.id ? { id: draft.id } : {}),
        name: draft.name.trim(),
        engine: draft.engine,
        model: draft.engine === 'cloud' ? (draft.model.trim() || 'cosyvoice-v3-flash') : '',
        voice: draft.engine === 'system' ? '' : draft.voice.trim(),
        workspace: draft.engine === 'cloud' ? draft.workspace.trim() : '',
        ...(draft.engine === 'cloud' && draft.apiKey.trim().length > 0 ? { apiKey: draft.apiKey.trim() } : {}),
        ...(draft.clearApiKey ? { clearApiKey: true } : {}),
        activate: draft.activate,
      })
      setModalOpen(false)
      onUpdated(next, t('tts.saved'))
    } catch (e) {
      setModalError(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="ms-group">
      <div className="ms-group-title">{t('api.speechSection')}</div>
      <div className="ms-provider-list">
        {providers.length === 0 && (
          <div className="ms-provider-empty">{t('tts.empty')}</div>
        )}

        {providers.map((p) => {
          const meta = getEngineMeta(p.engine)
          const isBusy = busyId === p.id
          const confirming = confirmDeleteId === p.id
          const ready = p.engine !== 'cloud' || p.hasApiKey
          const subtitle =
            p.engine === 'system'
              ? t('api.localTtsHint')
              : p.engine === 'cloud'
                ? `${p.model || 'cosyvoice-v3-flash'}${p.voice ? ` · ${p.voice}` : ''}`
                : `${meta.badge}${p.voice ? ` · ${p.voice}` : ''}`

          return (
            <div key={p.id} className={`ms-provider-card ${p.isActive ? 'is-active' : ''}`}>
              <div className="ms-provider-main">
                <div className="ms-provider-title-row">
                  <span className="ms-provider-name">{p.name}</span>
                  <span className="ms-provider-badge">{meta.badge}</span>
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
          {t('tts.add')}
        </button>

        {/* Global playback tuning shared across TTS providers */}
        <div className="ms-group-box ms-tts-tuning">
          <div className="ms-form-row">
            <span className="ms-form-label">{t('api.pitch')}</span>
            <div className="ms-slider-wrap">
              <input
                type="range"
                min={0.5}
                max={2}
                step={0.05}
                value={extras.speechPitch}
                onChange={(e) => onUpdateExtras({ speechPitch: Number(e.target.value) })}
              />
              <span className="ms-mono">{extras.speechPitch.toFixed(2)}×</span>
              <button
                type="button"
                className="ms-btn-secondary"
                disabled={extras.speechPitch === 1}
                onClick={() => onUpdateExtras({ speechPitch: 1 })}
              >
                {t('api.restoreDefault')}
              </button>
            </div>
          </div>
          <div className="ms-form-row">
            <span className="ms-form-label">{t('api.rate')}</span>
            <div className="ms-slider-wrap">
              <input
                type="range"
                min={0.5}
                max={2}
                step={0.05}
                value={extras.speechRate}
                onChange={(e) => onUpdateExtras({ speechRate: Number(e.target.value) })}
              />
              <span className="ms-mono">{extras.speechRate.toFixed(2)}×</span>
              <button
                type="button"
                className="ms-btn-secondary"
                disabled={extras.speechRate === 1}
                onClick={() => onUpdateExtras({ speechRate: 1 })}
              >
                {t('api.restoreDefault')}
              </button>
            </div>
          </div>
        </div>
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
              <span>{draft.id ? t('tts.modalEdit') : t('tts.modalAdd')}</span>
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
                  placeholder={t('tts.namePlaceholder')}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
              </div>

              <div className="ms-form-row">
                <span className="ms-form-label">{t('api.engine')}</span>
                <select
                  className="ms-form-select"
                  value={draft.engine}
                  onChange={(e) => {
                    const nextEngine = e.target.value as TtsProviderEngine
                    const meta = getEngineMeta(nextEngine)
                    setDraft({
                      ...draft,
                      engine: nextEngine,
                      model: meta.defaultModel,
                      voice: meta.defaultVoice,
                    })
                  }}
                >
                  {TTS_ENGINE_META.map((opt) => (
                    <option key={opt.id} value={opt.id}>{opt.optionLabel}</option>
                  ))}
                </select>
              </div>

              {draft.engine === 'system' && (
                <div className="ms-form-hint ms-modal-hint">{t('api.localTtsHint')}</div>
              )}

              {draft.engine === 'kokoro' && (
                <>
                  <div className="ms-form-row">
                    <span className="ms-form-label">{t('api.voice')}</span>
                    <select className="ms-form-select" value={draft.voice || 'zf_xiaobei'} onChange={(e) => setDraft({ ...draft, voice: e.target.value })}>
                      {KOKORO_VOICES.map((v) => <option key={v} value={v}>{v}</option>)}
                    </select>
                  </div>
                  <div className="ms-form-hint ms-modal-hint">{t('api.downloadHint')}</div>
                </>
              )}

              {draft.engine === 'qwen3-tts' && (
                <>
                  <div className="ms-form-row">
                    <span className="ms-form-label">{t('api.voice')}</span>
                    <select className="ms-form-select" value={draft.voice || 'Vivian'} onChange={(e) => setDraft({ ...draft, voice: e.target.value })}>
                      {QWEN_VOICES.map((v) => <option key={v} value={v}>{v.replace('_', ' ')}</option>)}
                    </select>
                  </div>
                  <div className="ms-form-hint ms-modal-hint">{t('api.downloadHint')}</div>
                </>
              )}

              {draft.engine === 'cloud' && (
                <>
                  <div className="ms-form-row">
                    <span className="ms-form-label">{t('api.ttsModel')}</span>
                    <input
                      className="ms-form-input ms-mono"
                      value={draft.model}
                      placeholder="cosyvoice-v3-flash"
                      onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                    />
                  </div>
                  <div className="ms-form-row">
                    <span className="ms-form-label">{t('api.voiceId')}</span>
                    <select
                      className="ms-form-select"
                      value={draft.voice || (cosyVoicePresets[0]?.value ?? '')}
                      onChange={(e) => setDraft({ ...draft, voice: e.target.value })}
                    >
                      {cosyVoicePresets.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
                    </select>
                  </div>
                  <div className="ms-form-row">
                    <span className="ms-form-label">{t('api.workspaceId')}</span>
                    <input
                      className="ms-form-input ms-mono"
                      value={draft.workspace}
                      onChange={(e) => setDraft({ ...draft, workspace: e.target.value })}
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
                  <div className="ms-form-hint ms-modal-hint">{t('api.cloudHint')}</div>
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

              {modalError && <div className="ms-modal-feedback is-err">{modalError}</div>}
            </div>

            <div className="ms-modal-footer">
              <span />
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

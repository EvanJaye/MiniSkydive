import React, { useEffect, useState } from 'react'
import { uiText } from '../../i18n'
import { canonicalShortcutFromEvent } from './shortcutRecord'
import {
  BarIcon,
  BrushIcon,
  CheckCircleIcon,
  CommandIcon,
  GearIcon,
  KeyIcon,
  LockIcon,
  MicIcon,
} from '../../src/components/Icons'
import type {
  DeviceView,
  PermissionKind,
  Preferences,
  SettingsSnapshot,
  UiExtras,
} from '../../../shared/types'

type SectionTab = 'api' | 'general' | 'permissions' | 'shortcuts'

const KOKORO_VOICES = [
  'zf_xiaobei', 'zf_xiaoni', 'zf_xiaoxiao', 'zf_xiaoyi',
  'zm_yunjian', 'zm_yunxi', 'zm_yunxia', 'zm_yunyang',
  'af_alloy', 'af_aoede', 'af_bella', 'af_heart', 'af_jessica', 'af_kore', 'af_nicole',
  'af_nova', 'af_river', 'af_sarah', 'af_sky', 'am_adam', 'am_echo', 'am_eric', 'am_fenrir',
  'am_liam', 'am_michael', 'am_onyx', 'am_puck', 'bf_alice', 'bf_emma', 'bm_daniel', 'bm_george',
]
const QWEN_VOICES = ['Vivian', 'Serena', 'Uncle_Fu', 'Ryan', 'Aiden', 'Ono_Anna', 'Sohee', 'Eric', 'Dylan']
const COSYVOICE_PRESETS = [
  { label: '龙安洋 · longanyang', value: 'longanyang' },
  { label: '龙安欢 · longanhuan_v3', value: 'longanhuan_v3' },
  { label: '龙安燃 · longanran_v3', value: 'longanran_v3' },
  { label: '龙书 · longshu_v3', value: 'longshu_v3' },
  { label: '龙硕 · longshuo_v3', value: 'longshuo_v3' },
  { label: 'Bella · loongbella_v3', value: 'loongbella_v3' },
]

const DEFAULT_SHORTCUTS: Record<string, string> = {
  toggleBar: 'Control+Option+Space',
  toggleLive: 'Control+Option+M',
  toggleDraw: 'Control+Option+D',
}

function errText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function IndigoSwitch({
  label,
  checked,
  disabled,
  title,
  onChange,
}: {
  label: string
  checked: boolean
  disabled?: boolean
  title?: string
  onChange: (next: boolean) => void
}): React.JSX.Element {
  return (
    <div className={`ms-form-row ${disabled ? 'is-disabled' : ''}`} title={title}>
      <span className="ms-form-label">{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        className={`ms-switch ${checked ? 'is-on' : ''}`}
        onClick={() => onChange(!checked)}
      >
        <span className="ms-switch-thumb" />
      </button>
    </div>
  )
}

/** 1:1 Electron replica of macOS SettingsWindowView (680×500 NavigationSplitView + Grouped Form). */
export function SettingsView(): React.JSX.Element {
  const [tab, setTab] = useState<SectionTab>('api')
  const [snap, setSnap] = useState<SettingsSnapshot | null>(null)
  const [prefs, setPrefs] = useState<Preferences | null>(null)
  const [extras, setExtras] = useState<UiExtras | null>(null)
  const [llm, setLlm] = useState({ dialect: 'deepseek', baseUrl: '', model: '', apiKey: '' })
  const [asr, setAsr] = useState({ mode: 'local', endpoint: '', model: '', apiKey: '' })
  const [shortcuts, setShortcuts] = useState<Record<string, string>>({})
  const [recording, setRecording] = useState<string | null>(null)
  const [device, setDevice] = useState<DeviceView | null>(null)
  const [deviceTarget, setDeviceTarget] = useState('auto')
  const [adbSerial, setAdbSerial] = useState('')
  const [saving, setSaving] = useState(false)
  const [banner, setBanner] = useState<{ text: string; ok: boolean } | null>(null)
  const [shortcutMsg, setShortcutMsg] = useState<string | null>(null)

  useEffect(() => {
    void load()
    return window.desktopApi.onState(({ driveMode }) => {
      setPrefs((current) => current && current.driveMode !== driveMode ? { ...current, driveMode } : current)
    })
  }, [])

  useEffect(() => {
    if (!recording) return
    const handler = (event: KeyboardEvent): void => {
      event.preventDefault()
      event.stopPropagation()
      if (event.code === 'Escape') {
        setRecording(null)
        return
      }
      const canonical = canonicalShortcutFromEvent(event)
      if (canonical) {
        const nextBindings = { ...shortcuts, [recording]: canonical }
        setShortcuts(nextBindings)
        setRecording(null)
        void commitShortcuts(nextBindings)
      }
    }
    window.addEventListener('keydown', handler, true)
    return () => window.removeEventListener('keydown', handler, true)
  })

  function apply(s: SettingsSnapshot): void {
    setSnap(s)
    setPrefs({ ...s.preferences })
    setExtras({ ...s.extras })
    setLlm({
      dialect: s.runtime?.dialect || 'deepseek',
      baseUrl: s.runtime?.baseUrl ?? '',
      model: s.runtime?.model ?? '',
      apiKey: '',
    })
    setAsr({
      mode: s.runtime?.asrMode === 'http' ? 'http' : 'local',
      endpoint: s.runtime?.asrEndpoint ?? '',
      model: s.runtime?.asrModel ?? '',
      apiKey: '',
    })
    setShortcuts({ ...DEFAULT_SHORTCUTS, ...s.shortcuts })
  }

  async function load(): Promise<void> {
    try {
      const s = await window.settingsApi.get()
      apply(s)
      const d = await window.settingsApi.getDevice()
      setDevice(d)
      if (d) {
        setDeviceTarget(d.configuredTarget === 'android' ? 'android' : 'auto')
        setAdbSerial(d.adbSerial ?? '')
      }
    } catch (e) {
      setBanner({ text: errText(e), ok: false })
    }
  }

  const lang = extras?.languageChoice ?? prefs?.language ?? 'zh-Hans'
  const t = (key: string): string => uiText(lang, key)

  async function updatePrefPatch(patch: Partial<Preferences>): Promise<void> {
    if (!prefs) return
    setBanner(null)
    try {
      const next = await window.settingsApi.updatePreferences(patch)
      apply(next)
    } catch (e) {
      setBanner({ text: errText(e), ok: false })
    }
  }

  async function updateExtraPatch(patch: Partial<UiExtras>): Promise<void> {
    if (!extras) return
    setExtras({ ...extras, ...patch })
    try {
      const next = await window.settingsApi.updateExtras(patch)
      setSnap(next)
      setExtras({ ...next.extras })
    } catch (e) {
      setBanner({ text: errText(e), ok: false })
    }
  }

  async function saveApiAndSpeech(clear?: 'llm' | 'asr'): Promise<void> {
    if (!snap || !prefs || !extras) return
    setSaving(true)
    setBanner(null)
    try {
      const runtimePatch: Record<string, unknown> = {
        dialect: llm.dialect,
        baseUrl: llm.baseUrl,
        model: llm.model,
        asrMode: asr.mode,
        asrEndpoint: asr.endpoint,
        asrModel: asr.model,
      }
      if (clear === 'llm') runtimePatch.apiKey = ''
      else if (llm.apiKey.trim().length > 0) runtimePatch.apiKey = llm.apiKey.trim()
      if (clear === 'asr') runtimePatch.asrKey = ''
      else if (asr.apiKey.trim().length > 0) runtimePatch.asrKey = asr.apiKey.trim()
      await window.settingsApi.updatePreferences({ speechEngine: prefs.speechEngine })
      await window.settingsApi.updateExtras(extras)
      const next = await window.settingsApi.updateRuntime(runtimePatch)
      apply(next)
      setBanner({ text: t('api.saved'), ok: true })
    } catch (e) {
      setBanner({ text: errText(e), ok: false })
    } finally {
      setSaving(false)
    }
  }

  async function commitShortcuts(bindings: Record<string, string>): Promise<void> {
    setShortcutMsg(null)
    try {
      const next = await window.settingsApi.setShortcuts(bindings)
      apply(next)
      if (next.shortcutConflicts.length > 0) {
        setShortcutMsg(`Conflict: ${next.shortcutConflicts.join(', ')}`)
      }
    } catch (e) {
      setShortcutMsg(errText(e))
    }
  }

  if (!snap || !prefs || !extras) {
    return (
      <div className="ms-settings-loading">
        <p>{banner ? banner.text : 'Loading…'}</p>
      </div>
    )
  }

  const isHTTP = ['deepseek', 'dashscope', 'openai', 'qwen4'].includes(llm.dialect)
  const unsupported = snap.unsupported

  const navItems: Array<{ id: SectionTab; label: string; color: string; icon: React.JSX.Element }> = [
    { id: 'api', label: t('tab.api'), color: 'var(--ms-sky)', icon: <KeyIcon size={12} /> },
    { id: 'general', label: t('tab.general'), color: '#6b7280', icon: <GearIcon size={12} /> },
    { id: 'permissions', label: t('tab.permissions'), color: 'var(--ms-emerald)', icon: <LockIcon size={12} /> },
    { id: 'shortcuts', label: t('tab.shortcuts'), color: '#6b7280', icon: <CommandIcon size={12} /> },
  ]

  return (
    <div className="ms-settings-shell">
      <aside className="ms-settings-sidebar">
        {navItems.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`ms-nav-item ${tab === item.id ? 'is-selected' : ''}`}
            onClick={() => setTab(item.id)}
          >
            <span className="ms-nav-badge" style={{ background: item.color }}>
              {item.icon}
            </span>
            <span>{item.label}</span>
          </button>
        ))}
      </aside>

      <main className="ms-settings-detail">
        {unsupported.length > 0 && (
          <div className="ms-inline-notice">
            Unsupported on this platform: {unsupported.join(', ')}
          </div>
        )}

        {tab === 'api' && (
          <>
            <div className="ms-group">
              <div className="ms-group-title">{t('api.llmSection')}</div>
              <div className="ms-group-box">
                <div className="ms-form-row">
                  <span className="ms-form-label">{t('api.protocol')}</span>
                  <div className="ms-segmented">
                    {[
                      { id: 'deepseek', label: 'HTTP VLM' },
                      { id: 'dashscope', label: 'DashScope' },
                      { id: 'openai_realtime', label: 'OpenAI Realtime' },
                      { id: 'gemini_live', label: 'Gemini Live' },
                    ].map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        className={llm.dialect === opt.id ? 'is-active' : ''}
                        onClick={() => setLlm({ ...llm, dialect: opt.id })}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="ms-form-row">
                  <span className="ms-form-label">{isHTTP ? t('api.baseUrl') : t('api.wsUrl')}</span>
                  <input
                    className="ms-form-input ms-mono"
                    value={llm.baseUrl}
                    placeholder="https://api.example.com/v1"
                    onChange={(e) => setLlm({ ...llm, baseUrl: e.target.value })}
                  />
                </div>
                <div className="ms-form-row">
                  <span className="ms-form-label">{isHTTP ? t('api.visionModel') : t('api.realtimeModel')}</span>
                  <input
                    className="ms-form-input ms-mono"
                    value={llm.model}
                    placeholder="your-vision-model"
                    onChange={(e) => setLlm({ ...llm, model: e.target.value })}
                  />
                </div>
                <div className="ms-form-row">
                  <span className="ms-form-label">API Key</span>
                  <div className="ms-form-inline">
                    <input
                      type="password"
                      autoComplete="off"
                      className="ms-form-input ms-mono"
                      value={llm.apiKey}
                      placeholder={snap.runtime?.hasApiKey ? t('api.savedReplace') : t('api.apiKey')}
                      onChange={(e) => setLlm({ ...llm, apiKey: e.target.value })}
                    />
                    {snap.runtime?.hasApiKey && (
                      <button type="button" className="ms-btn-secondary" onClick={() => void saveApiAndSpeech('llm')}>
                        {t('api.clear')}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>

            <div className="ms-group">
              <div className="ms-group-title">{t('api.asrSection')}</div>
              <div className="ms-group-box">
                <div className="ms-form-row">
                  <span className="ms-form-label">{t('api.engine')}</span>
                  <div className="ms-segmented">
                    <button type="button" className={asr.mode === 'local' ? 'is-active' : ''} onClick={() => setAsr({ ...asr, mode: 'local' })}>
                      {t('api.local')}
                    </button>
                    <button type="button" className={asr.mode === 'http' ? 'is-active' : ''} onClick={() => setAsr({ ...asr, mode: 'http' })}>
                      {t('api.remote')}
                    </button>
                  </div>
                </div>
                {asr.mode === 'local' ? (
                  <>
                    <div className="ms-form-row">
                      <span className="ms-form-label">{t('api.asrModel')}</span>
                      <select
                        className="ms-form-select"
                        value={extras.localASRModel}
                        onChange={(e) => setExtras({ ...extras, localASRModel: e.target.value })}
                      >
                        <option value="FunAudioLLM/SenseVoiceSmall">SenseVoice-Small INT8</option>
                        <option value="Qwen/Qwen3-ASR-0.6B">Qwen3-ASR 0.6B INT8</option>
                      </select>
                    </div>
                    <div className="ms-form-hint">
                      {extras.localASRModel === 'Qwen/Qwen3-ASR-0.6B' ? t('api.localHintQwen') : t('api.localHintSense')}
                    </div>
                  </>
                ) : (
                  <>
                    <div className="ms-form-row">
                      <span className="ms-form-label">{t('api.asrEndpoint')}</span>
                      <input className="ms-form-input ms-mono" value={asr.endpoint} onChange={(e) => setAsr({ ...asr, endpoint: e.target.value })} />
                    </div>
                    <div className="ms-form-row">
                      <span className="ms-form-label">{t('api.asrModel')}</span>
                      <input className="ms-form-input ms-mono" value={asr.model} onChange={(e) => setAsr({ ...asr, model: e.target.value })} />
                    </div>
                    <div className="ms-form-row">
                      <span className="ms-form-label">API Key</span>
                      <div className="ms-form-inline">
                        <input
                          type="password"
                          className="ms-form-input ms-mono"
                          value={asr.apiKey}
                          placeholder={snap.runtime?.hasAsrKey ? t('api.savedReplace') : 'API Key'}
                          onChange={(e) => setAsr({ ...asr, apiKey: e.target.value })}
                        />
                        {snap.runtime?.hasAsrKey && (
                          <button type="button" className="ms-btn-secondary" onClick={() => void saveApiAndSpeech('asr')}>
                            {t('api.clear')}
                          </button>
                        )}
                      </div>
                    </div>
                  </>
                )}
              </div>
            </div>

            <div className="ms-group">
              <div className="ms-group-title">{t('api.speechSection')}</div>
              <div className="ms-group-box">
                <div className="ms-form-row">
                  <span className="ms-form-label">{t('api.engine')}</span>
                  <select
                    className="ms-form-select"
                    value={prefs.speechEngine}
                    onChange={(e) => setPrefs({ ...prefs, speechEngine: e.target.value })}
                  >
                    <option value="system">macOS</option>
                    <option value="kokoro">Kokoro-82M · {t('api.local')}</option>
                    <option value="qwen3-tts">Qwen3-TTS 0.6B · {t('api.local')}</option>
                    <option value="cloud">Aliyun CosyVoice</option>
                  </select>
                </div>

                {prefs.speechEngine === 'cloud' && (
                  <>
                    <div className="ms-form-row">
                      <span className="ms-form-label">{t('api.ttsModel')}</span>
                      <input className="ms-form-input ms-mono" value={extras.ttsModel} onChange={(e) => setExtras({ ...extras, ttsModel: e.target.value })} />
                    </div>
                    <div className="ms-form-row">
                      <span className="ms-form-label">{t('api.voiceId')}</span>
                      <select className="ms-form-select" value={extras.speechVoice} onChange={(e) => setExtras({ ...extras, speechVoice: e.target.value })}>
                        {COSYVOICE_PRESETS.map((p) => (
                          <option key={p.value} value={p.value}>{p.label}</option>
                        ))}
                      </select>
                    </div>
                    <div className="ms-form-row">
                      <span className="ms-form-label">{t('api.workspaceId')}</span>
                      <input className="ms-form-input ms-mono" value={extras.ttsWorkspace} onChange={(e) => setExtras({ ...extras, ttsWorkspace: e.target.value })} />
                    </div>
                    <div className="ms-form-hint">{t('api.cloudHint')}</div>
                  </>
                )}

                {prefs.speechEngine === 'kokoro' && (
                  <div className="ms-form-row">
                    <span className="ms-form-label">{t('api.voice')}</span>
                    <select className="ms-form-select" value={extras.speechVoice} onChange={(e) => setExtras({ ...extras, speechVoice: e.target.value })}>
                      {KOKORO_VOICES.map((v) => <option key={v} value={v}>{v}</option>)}
                    </select>
                  </div>
                )}

                {prefs.speechEngine === 'qwen3-tts' && (
                  <div className="ms-form-row">
                    <span className="ms-form-label">{t('api.voice')}</span>
                    <select className="ms-form-select" value={extras.speechVoice} onChange={(e) => setExtras({ ...extras, speechVoice: e.target.value })}>
                      {QWEN_VOICES.map((v) => <option key={v} value={v}>{v.replace('_', ' ')}</option>)}
                    </select>
                  </div>
                )}

                <div className="ms-form-row">
                  <span className="ms-form-label">{t('api.pitch')}</span>
                  <div className="ms-slider-wrap">
                    <input type="range" min={0.5} max={2} step={0.05} value={extras.speechPitch} onChange={(e) => setExtras({ ...extras, speechPitch: Number(e.target.value) })} />
                    <span className="ms-mono">{extras.speechPitch.toFixed(2)}×</span>
                    <button type="button" className="ms-btn-secondary" disabled={extras.speechPitch === 1} onClick={() => setExtras({ ...extras, speechPitch: 1 })}>
                      {t('api.restoreDefault')}
                    </button>
                  </div>
                </div>
                <div className="ms-form-row">
                  <span className="ms-form-label">{t('api.rate')}</span>
                  <div className="ms-slider-wrap">
                    <input type="range" min={0.5} max={2} step={0.05} value={extras.speechRate} onChange={(e) => setExtras({ ...extras, speechRate: Number(e.target.value) })} />
                    <span className="ms-mono">{extras.speechRate.toFixed(2)}×</span>
                    <button type="button" className="ms-btn-secondary" disabled={extras.speechRate === 1} onClick={() => setExtras({ ...extras, speechRate: 1 })}>
                      {t('api.restoreDefault')}
                    </button>
                  </div>
                </div>
                {prefs.speechEngine === 'system' ? (
                  <div className="ms-form-hint">{t('api.localTtsHint')}</div>
                ) : prefs.speechEngine !== 'cloud' ? (
                  <div className="ms-form-hint">{t('api.downloadHint')}</div>
                ) : null}
              </div>
            </div>

            <div className="ms-settings-footer">
              {banner && (
                <span className={`ms-banner-inline ${banner.ok ? 'is-ok' : 'is-err'}`}>{banner.text}</span>
              )}
              <span className="ms-spacer" />
              <button type="button" className="ms-btn-primary" disabled={saving} onClick={() => void saveApiAndSpeech()}>
                {saving ? t('api.applying') : t('api.saveApply')}
              </button>
            </div>
          </>
        )}

        {tab === 'general' && (
          <>
            <div className="ms-group">
              <div className="ms-group-title">{t('general.languageSection')}</div>
              <div className="ms-group-box">
                <div className="ms-form-row">
                  <span className="ms-form-label">{t('general.interfaceLang')}</span>
                  <div className="ms-segmented">
                    {([
                      { id: 'system', label: t('general.system') },
                      { id: 'zh-Hans', label: '简体中文' },
                      { id: 'en', label: 'English' },
                    ] as const).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        className={extras.languageChoice === opt.id ? 'is-active' : ''}
                        onClick={() => {
                          const mapped = opt.id === 'system' ? (navigator.language.toLowerCase().startsWith('zh') ? 'zh-Hans' : 'en') : opt.id
                          void updateExtraPatch({ languageChoice: opt.id })
                          void updatePrefPatch({ language: mapped })
                        }}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="ms-form-hint">{t('general.langHint')}</div>
              </div>
            </div>

            <div className="ms-group">
              <div className="ms-group-title">{t('general.voiceSection')}</div>
              <div className="ms-group-box">
                <div className="ms-form-row">
                  <span className="ms-form-label">{t('general.voiceMode')}</span>
                  <div className="ms-segmented">
                    <button type="button" className={!extras.wakeMode ? 'is-active' : ''} onClick={() => void updateExtraPatch({ wakeMode: false })}>
                      {t('general.live')}
                    </button>
                    <button type="button" className={extras.wakeMode ? 'is-active' : ''} onClick={() => void updateExtraPatch({ wakeMode: true })}>
                      {t('general.wake')}
                    </button>
                  </div>
                </div>
                {extras.wakeMode ? (
                  <>
                    <div className="ms-form-row">
                      <span className="ms-form-label">{t('general.wakeModel')}</span>
                      <div className="ms-segmented">
                        <button type="button" className={prefs.wakeModel === 'int8' ? 'is-active' : ''} onClick={() => void updatePrefPatch({ wakeModel: 'int8' })}>
                          Zipformer INT8
                        </button>
                        <button type="button" className={prefs.wakeModel === 'fp32' ? 'is-active' : ''} onClick={() => void updatePrefPatch({ wakeModel: 'fp32' })}>
                          Zipformer FP32
                        </button>
                      </div>
                    </div>
                    <div className="ms-form-row">
                      <span className="ms-form-label">{t('general.wakeWord')}</span>
                      <div className="ms-form-inline">
                        <input
                          className="ms-form-input"
                          value={prefs.wakeWord}
                          placeholder={t('general.wakePlaceholder')}
                          onChange={(e) => setPrefs({ ...prefs, wakeWord: e.target.value })}
                        />
                        <button type="button" className="ms-btn-secondary" onClick={() => void updatePrefPatch({ wakeWord: '你好贾维斯' })}>
                          {t('api.restoreDefault')}
                        </button>
                        <button type="button" className="ms-btn-primary" onClick={() => void updatePrefPatch({ wakeWord: prefs.wakeWord })}>
                          {t('general.save')}
                        </button>
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="ms-form-hint">{t('general.liveHint')}</div>
                )}
              </div>
            </div>

            <div className="ms-group">
              <div className="ms-group-title">{t('general.voiceOutputSection')}</div>
              <div className="ms-group-box">
                <IndigoSwitch label={t('general.readVoice')} checked={prefs.readVoiceReplies} onChange={(v) => void updatePrefPatch({ readVoiceReplies: v })} />
                <IndigoSwitch label={t('general.readText')} checked={prefs.readTextReplies} onChange={(v) => void updatePrefPatch({ readTextReplies: v })} />
              </div>
            </div>

            <div className="ms-group">
              <div className="ms-group-title">{t('general.connectionSection')}</div>
              <div className="ms-group-box">
                <div className="ms-form-row">
                  <span className="ms-form-label">{t('general.status')}: {t(`connection.${snap.connection}`)}</span>
                  <button type="button" className="ms-btn-secondary" onClick={() => void window.settingsApi.reconnect()}>
                    {t('general.reconnect')}
                  </button>
                </div>
              </div>
            </div>

            <div className="ms-group">
              <div className="ms-group-title">{t('general.targetSection')}</div>
              <div className="ms-group-box">
                <div className="ms-form-row">
                  <span className="ms-form-label">{t('general.targetDevice')}</span>
                  <div className="ms-segmented">
                    <button
                      type="button"
                      className={deviceTarget !== 'android' ? 'is-active' : ''}
                      onClick={async () => {
                        setDeviceTarget('auto')
                        try {
                          const d = await window.settingsApi.setDevice({ deviceTarget: 'auto' })
                          setDevice(d)
                        } catch (e) {
                          setBanner({ text: errText(e), ok: false })
                        }
                      }}
                    >
                      {t('general.targetDesktop')}
                    </button>
                    <button
                      type="button"
                      className={deviceTarget === 'android' ? 'is-active' : ''}
                      onClick={async () => {
                        setDeviceTarget('android')
                        try {
                          const d = await window.settingsApi.setDevice({ deviceTarget: 'android', adbSerial })
                          setDevice(d)
                        } catch (e) {
                          setBanner({ text: errText(e), ok: false })
                        }
                      }}
                    >
                      {t('general.targetAndroid')}
                    </button>
                  </div>
                </div>
                {deviceTarget === 'android' && (
                  <div className="ms-form-row">
                    <span className="ms-form-label">{t('general.adbSerial')}</span>
                    <div className="ms-form-inline">
                      <input className="ms-form-input ms-mono" value={adbSerial} onChange={(e) => setAdbSerial(e.target.value)} />
                      <button
                        type="button"
                        className="ms-btn-secondary"
                        onClick={async () => {
                          const d = await window.settingsApi.setDevice({ deviceTarget: 'android', adbSerial })
                          setDevice(d)
                        }}
                      >
                        {t('general.save')}
                      </button>
                    </div>
                  </div>
                )}
                {device && device.adbDevices.length > 0 && (
                  <div className="ms-form-hint">ADB devices: {device.adbDevices.length}</div>
                )}
              </div>
            </div>

            <div className="ms-group">
              <div className="ms-group-title">{t('general.behaviorSection')}</div>
              <div className="ms-group-box">
                <IndigoSwitch
                  label={t('general.driveMode')}
                  checked={prefs.driveMode}
                  disabled={unsupported.includes('input_injection')}
                  title={unsupported.includes('input_injection') ? 'Unsupported on this display server' : undefined}
                  onChange={(v) => void updatePrefPatch({ driveMode: v })}
                />
                <IndigoSwitch
                  label={t('general.virtualCursor')}
                  checked={prefs.virtualCursorEnabled}
                  disabled={unsupported.includes('virtual_cursor')}
                  onChange={(v) => void updatePrefPatch({ virtualCursorEnabled: v })}
                />
                <IndigoSwitch
                  label={t('general.routeCaptions')}
                  checked={prefs.routeRepliesToCaptions}
                  onChange={(v) => void updatePrefPatch({ routeRepliesToCaptions: v })}
                />
                <IndigoSwitch
                  label={t('general.seeOwn')}
                  checked={prefs.includeOwnWindows}
                  onChange={(v) => void updatePrefPatch({ includeOwnWindows: v })}
                />
                <div className="ms-form-row">
                  <span className="ms-form-label" />
                  <button
                    type="button"
                    className="ms-btn-secondary"
                    onClick={async () => {
                      try {
                        const next = await window.settingsApi.importLegacyPreferences()
                        apply(next)
                        setBanner({ text: t('api.saved'), ok: true })
                      } catch (e) {
                        setBanner({ text: errText(e), ok: false })
                      }
                    }}
                  >
                    {t('general.importLegacy')}
                  </button>
                </div>
              </div>
            </div>
          </>
        )}

        {tab === 'permissions' && (
          <div className="ms-group">
            <div className="ms-group-title">{t('perm.section')}</div>
            <div className="ms-group-box">
              {([
                { kind: 'screen' as PermissionKind, title: t('perm.screen'), detail: t('perm.screenDetail') },
                { kind: 'accessibility' as PermissionKind, title: t('perm.accessibility'), detail: t('perm.accessibilityDetail') },
                { kind: 'mic' as PermissionKind, title: t('perm.mic'), detail: t('perm.micDetail') },
              ]).map((row) => {
                const granted = snap.permissions[row.kind] === 'granted'
                return (
                  <div key={row.kind} className="ms-form-row ms-perm-row">
                    <div>
                      <div className="ms-perm-title">{row.title}</div>
                      <div className="ms-perm-detail">{row.detail}</div>
                    </div>
                    {granted ? (
                      <span className="ms-perm-granted">
                        <CheckCircleIcon size={14} />
                        <span>{t('perm.granted')}</span>
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="ms-btn-primary"
                        onClick={() => {
                          void window.settingsApi.requestPermission(row.kind)
                          void window.settingsApi.openSystemSettings(row.kind)
                        }}
                      >
                        {t('perm.grant')}
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
            <div className="ms-group-box" style={{ marginTop: 12 }}>
              <div className="ms-form-row">
                <div className="ms-form-inline">
                  <button type="button" className="ms-btn-secondary" onClick={() => void window.settingsApi.refreshPermissions().then(load)}>
                    {t('perm.refresh')}
                  </button>
                  <button type="button" className="ms-btn-secondary" onClick={() => void window.settingsApi.relaunch()}>
                    {t('perm.relaunch')}
                  </button>
                </div>
              </div>
              <div className="ms-form-hint">{t('perm.tip')}</div>
            </div>
          </div>
        )}

        {tab === 'shortcuts' && (
          <>
            <div className="ms-group">
              <div className="ms-group-title ms-group-header-row">
                <span>{t('shortcut.section')}</span>
                <button
                  type="button"
                  className="ms-link-btn ms-text-indigo"
                  onClick={() => void commitShortcuts(DEFAULT_SHORTCUTS)}
                >
                  {t('shortcut.restoreDefaults')}
                </button>
              </div>
              <div className="ms-group-box">
                {([
                  { key: 'toggleBar', label: t('shortcut.toggleBar'), icon: <BarIcon size={14} /> },
                  { key: 'toggleLive', label: t('shortcut.toggleVoice'), icon: <MicIcon size={14} /> },
                  { key: 'toggleDraw', label: t('shortcut.toggleDraw'), icon: <BrushIcon size={14} /> },
                ]).map((row) => {
                  const active = recording === row.key
                  return (
                    <div key={row.key} className="ms-form-row">
                      <span className="ms-shortcut-name">
                        <span className="ms-icon-indigo">{row.icon}</span>
                        <span>{row.label}</span>
                      </span>
                      <button
                        type="button"
                        className={`ms-shortcut-pill ${active ? 'is-recording' : ''}`}
                        onClick={() => setRecording(active ? null : row.key)}
                      >
                        {active ? t('shortcut.recording') : shortcuts[row.key] || '—'}
                      </button>
                    </div>
                  )
                })}
              </div>
              <div className="ms-form-hint">
                {shortcutMsg ? (
                  <span className="ms-text-amber">{shortcutMsg}</span>
                ) : recording ? (
                  t('shortcut.recordingHint')
                ) : (
                  t('shortcut.hint')
                )}
              </div>
            </div>

            <div className="ms-group">
              <div className="ms-group-title">{t('shortcut.safetySection')}</div>
              <div className="ms-group-box">
                <div className="ms-form-row">
                  <span className="ms-form-label">{t('shortcut.esc')}</span>
                  <span className="ms-mono ms-text-muted">Esc</span>
                </div>
                <div className="ms-form-row">
                  <span className="ms-form-label">{t('shortcut.esc2')}</span>
                  <span className="ms-mono ms-text-muted">Esc × 2</span>
                </div>
              </div>
            </div>
          </>
        )}
      </main>
    </div>
  )
}

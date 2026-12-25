import React, { useEffect, useState } from 'react'
import { uiText } from '../../i18n'
import { canonicalShortcutFromEvent } from './shortcutRecord'
import { ProvidersSection } from './ProvidersSection'
import { AsrProvidersSection } from './AsrProvidersSection'
import { TtsProvidersSection } from './TtsProvidersSection'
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
  const [shortcuts, setShortcuts] = useState<Record<string, string>>({})
  const [recording, setRecording] = useState<string | null>(null)
  const [device, setDevice] = useState<DeviceView | null>(null)
  const [deviceTarget, setDeviceTarget] = useState('auto')
  const [adbSerial, setAdbSerial] = useState('')
  const [banner, setBanner] = useState<{ text: string; ok: boolean } | null>(null)
  const [shortcutMsg, setShortcutMsg] = useState<string | null>(null)
  const [scrolled, setScrolled] = useState(false)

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

  const unsupported = snap.unsupported

  const navItems: Array<{ id: SectionTab; label: string; badgeClass: string; icon: React.JSX.Element }> = [
    { id: 'api', label: t('tab.api'), badgeClass: 'is-api', icon: <KeyIcon size={12} /> },
    { id: 'general', label: t('tab.general'), badgeClass: 'is-general', icon: <GearIcon size={12} /> },
    { id: 'permissions', label: t('tab.permissions'), badgeClass: 'is-permissions', icon: <LockIcon size={12} /> },
    { id: 'shortcuts', label: t('tab.shortcuts'), badgeClass: 'is-shortcuts', icon: <CommandIcon size={12} /> },
  ]
  const activeNav = navItems.find((item) => item.id === tab) ?? navItems[0]

  return (
    <div className="ms-settings-shell">
      <aside className="ms-settings-sidebar">
        <div className="ms-sidebar-drag-cap" aria-hidden="true" />
        <div className="ms-sidebar-brand">MiniSkydive</div>
        {navItems.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`ms-nav-item ${tab === item.id ? 'is-selected' : ''}`}
            onClick={() => setTab(item.id)}
          >
            <span className={`ms-nav-badge ${item.badgeClass}`}>
              {item.icon}
            </span>
            <span>{item.label}</span>
          </button>
        ))}
      </aside>

      <main
        className="ms-settings-detail"
        onScroll={(e) => {
          const next = e.currentTarget.scrollTop > 10
          if (next !== scrolled) setScrolled(next)
        }}
      >
        <header className={`ms-settings-topbar ${scrolled ? 'is-scrolled' : ''}`}>
          <h1 className="ms-settings-title">{activeNav.label}</h1>
        </header>
        {unsupported.length > 0 && (
          <div className="ms-inline-notice">
            Unsupported on this platform: {unsupported.join(', ')}
          </div>
        )}

        {tab === 'api' && (
          <>
            <ProvidersSection
              lang={lang}
              modelMode={snap.modelMode}
              providers={snap.providers}
              onUpdated={(next, msg) => {
                apply(next)
                if (msg) setBanner({ text: msg, ok: true })
              }}
              onError={(msg) => setBanner({ text: msg, ok: false })}
            />

            <AsrProvidersSection
              lang={lang}
              providers={snap.asrProviders}
              onUpdated={(next, msg) => {
                apply(next)
                if (msg) setBanner({ text: msg, ok: true })
              }}
              onError={(msg) => setBanner({ text: msg, ok: false })}
            />

            <TtsProvidersSection
              lang={lang}
              providers={snap.ttsProviders}
              extras={extras}
              cosyVoicePresets={COSYVOICE_PRESETS}
              onUpdated={(next, msg) => {
                apply(next)
                if (msg) setBanner({ text: msg, ok: true })
              }}
              onUpdateExtras={(patch) => void updateExtraPatch(patch)}
              onError={(msg) => setBanner({ text: msg, ok: false })}
            />

            {banner && (
              <div className="ms-settings-footer">
                <span className={`ms-banner-inline ${banner.ok ? 'is-ok' : 'is-err'}`}>{banner.text}</span>
              </div>
            )}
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

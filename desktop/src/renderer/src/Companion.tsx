import React, { useEffect, useMemo, useRef, useState } from 'react'
import { uiText } from '../i18n'
import type { DesktopState, InkToolKind, SettingsSnapshot } from '../../shared/types'
import {
  ArrowUpIcon,
  BrushIcon,
  CheckCircleIcon,
  CloseIcon,
  EraserIcon,
  GearIcon,
  KeyIcon,
  ListIcon,
  MicOffIcon,
  RefreshIcon,
  WarningIcon,
  WifiOffIcon,
} from './components/Icons'

type DrawerKind = 'none' | 'ink' | 'api' | 'activity'

const INK_PALETTE: Array<{ name: string; color: string }> = [
  { name: 'indigo', color: '#4f46e5' },
  { name: 'sky', color: '#06b6d4' },
  { name: 'coral', color: '#f43f5e' },
  { name: 'amber', color: '#f59e0b' },
  { name: 'emerald', color: '#10b981' },
  { name: 'ink', color: '#1e293b' },
]

function relativeAge(ts?: number): string {
  if (!ts) return 'now'
  const s = (Date.now() - ts) / 1000
  if (s < 60) return 'now'
  if (s < 3600) return `${Math.max(1, Math.floor(s / 60))}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h`
  return `${Math.floor(s / 86400)}d`
}

interface PhaseInfo {
  label: string
  tone: 'neutral' | 'amber' | 'rose' | 'sky' | 'emerald' | 'indigo'
  busy: boolean
}

function getPhaseInfo(state: DesktopState): PhaseInfo {
  if (state.connection === 'offline') return { label: 'OFFLINE', tone: 'neutral', busy: false }
  if (state.connection === 'connecting') return { label: 'SYNC', tone: 'amber', busy: false }
  if (state.connection === 'unreachable') return { label: 'RETRY', tone: 'rose', busy: false }
  if (state.isSpeaking) return { label: 'HEARING', tone: 'sky', busy: false }
  const active = state.tasks.some((t) => t.state === 'active')
  const busy = active || state.phase === 'working'
  const word = (state.phaseLabel || '').trim()
  if (!state.live && !busy) return { label: 'PAUSED', tone: 'amber', busy: false }
  if (state.wakeMode && state.live) {
    if (word === 'Loading') return { label: 'LOADING', tone: 'amber', busy: true }
    if (state.phase === 'listening') return { label: 'LISTENING', tone: 'sky', busy: false }
    if (!busy) return { label: 'WAKE', tone: 'emerald', busy: false }
  }
  const lower = word.toLowerCase()
  if (lower.includes('plan') || lower.includes('think')) {
    return { label: (word || 'PLAN').toUpperCase(), tone: 'indigo', busy: true }
  }
  if (lower.includes('search') || lower.includes('recall')) {
    return { label: (word || 'SEARCH').toUpperCase(), tone: 'sky', busy: true }
  }
  if (lower.includes('tool') || lower.includes('bash')) {
    return { label: (word || 'TOOL').toUpperCase(), tone: 'amber', busy: true }
  }
  if (lower.includes('action') || busy) {
    return { label: (word || 'ACTION').toUpperCase(), tone: 'sky', busy: true }
  }
  if (word && state.phase === 'listening') return { label: 'LISTENING', tone: 'emerald', busy: false }
  return state.live
    ? { label: 'LIVE', tone: 'emerald', busy: false }
    : { label: 'PAUSED', tone: 'amber', busy: false }
}

/** 1:1 Electron replica of the macOS 560pt frosted FloatingCompanionView capsule. */
export function Companion(): React.JSX.Element {
  const [state, setState] = useState<DesktopState | null>(null)
  const [pending, setPending] = useState(false)
  const [actionError, setActionError] = useState('')
  const [draft, setDraft] = useState('')
  const [drawer, setDrawer] = useState<DrawerKind>('none')
  const [inputFocused, setInputFocused] = useState(false)
  const [permissionDismissed, setPermissionDismissed] = useState(false)

  // Quick API drawer state
  const [apiSnap, setApiSnap] = useState<SettingsSnapshot | null>(null)
  const [llmUrl, setLlmUrl] = useState('')
  const [llmModel, setLlmModel] = useState('')
  const [llmKey, setLlmKey] = useState('')
  const [asrMode, setAsrMode] = useState('local')
  const [asrEndpoint, setAsrEndpoint] = useState('')
  const [asrModel, setAsrModel] = useState('')
  const [asrKey, setAsrKey] = useState('')
  const [savingApi, setSavingApi] = useState(false)
  const [apiBanner, setApiBanner] = useState<{ text: string; ok: boolean } | null>(null)

  const stackRef = useRef<HTMLDivElement | null>(null)
  const lastHeightRef = useRef<number>(0)

  useEffect(() => {
    document.documentElement.classList.add('companion-html')
    document.body.classList.add('companion-body')
    let cancelled = false
    void window.desktopApi.getState().then((next) => {
      if (!cancelled) setState(next)
    })
    const unsubscribe = window.desktopApi.onState((next) => setState(next))
    return () => {
      cancelled = true
      unsubscribe()
      document.documentElement.classList.remove('companion-html')
      document.body.classList.remove('companion-body')
    }
  }, [])

  // Resize transparent host window smoothly upward when drawers or bubbles open.
  useEffect(() => {
    const el = stackRef.current
    if (!el) return
    const pushHeight = (): void => {
      const h = Math.ceil(el.getBoundingClientRect().height)
      if (h > 40 && Math.abs(h - lastHeightRef.current) >= 2) {
        lastHeightRef.current = h
        void window.desktopApi.setCompanionHeight(h)
      }
    }
    pushHeight()
    const observer = new ResizeObserver(pushHeight)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  async function loadApiDrawer(): Promise<void> {
    setApiBanner(null)
    try {
      const snap = await window.settingsApi.get()
      setApiSnap(snap)
      setLlmUrl(snap.runtime?.baseUrl ?? '')
      setLlmModel(snap.runtime?.model ?? '')
      setLlmKey('')
      setAsrMode(snap.runtime?.asrMode === 'http' ? 'http' : 'local')
      setAsrEndpoint(snap.runtime?.asrEndpoint ?? '')
      setAsrModel(snap.runtime?.asrModel ?? '')
      setAsrKey('')
    } catch (error) {
      setApiBanner({ text: error instanceof Error ? error.message : String(error), ok: false })
    }
  }

  async function saveApiDrawer(clear?: 'llm' | 'asr'): Promise<void> {
    setSavingApi(true)
    setApiBanner(null)
    try {
      const patch: Record<string, unknown> = {
        baseUrl: llmUrl,
        model: llmModel,
        asrMode,
        asrEndpoint,
        asrModel,
      }
      if (clear === 'llm') patch.apiKey = ''
      else if (llmKey.trim().length > 0) patch.apiKey = llmKey.trim()
      if (clear === 'asr') patch.asrKey = ''
      else if (asrKey.trim().length > 0) patch.asrKey = asrKey.trim()
      const next = await window.settingsApi.updateRuntime(patch)
      setApiSnap(next)
      setLlmKey('')
      setAsrKey('')
      setApiBanner({ text: uiText(state?.language ?? 'zh-Hans', 'api.saved'), ok: true })
    } catch (error) {
      setApiBanner({ text: error instanceof Error ? error.message : String(error), ok: false })
    } finally {
      setSavingApi(false)
    }
  }

  const info = useMemo<PhaseInfo>(
    () => (state ? getPhaseInfo(state) : { label: 'SYNC', tone: 'amber', busy: false }),
    [state],
  )
  const lang = state?.language ?? 'zh-Hans'
  const hasText = draft.trim().length > 0
  const activeTask = state?.tasks.find((t) => t.state === 'active') ?? null

  async function runAction(action: () => Promise<void>): Promise<void> {
    if (pending) return
    setActionError('')
    setPending(true)
    try {
      await action()
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error))
    } finally {
      setPending(false)
    }
  }

  function submit(): void {
    const trimmed = draft.trim()
    if (!trimmed || !state || state.connection !== 'connected') return
    void runAction(async () => {
      const result = await window.desktopApi.submitText(trimmed)
      if (!result.accepted) throw new Error('会话尚未就绪，请重试')
      setDraft((current) => current === draft ? '' : current)
    })
  }

  const permissionWarning = useMemo(() => {
    if (!state || state.connection !== 'connected' || permissionDismissed) return null
    const p = state.permissions
    if (p.screen === 'denied' || p.screen === 'restricted') {
      return { kind: 'screen' as const, msg: 'Screen Recording required — enable MiniSkydive in System Settings, then Relaunch.' }
    }
    if (p.mic === 'not_determined') {
      return { kind: 'mic' as const, msg: 'Microphone access required for live voice control.' }
    }
    if (p.mic === 'denied' || p.mic === 'restricted') {
      return { kind: 'mic' as const, msg: 'Microphone access denied — enable MiniSkydive in System Settings → Microphone.' }
    }
    if (state.driveMode && p.accessibility === 'denied') {
      return { kind: 'accessibility' as const, msg: 'Accessibility required for desktop control — enable MiniSkydive in System Settings → Accessibility.' }
    }
    return null
  }, [state, permissionDismissed])

  const bubbleText = state?.transcript || state?.lastReply || null
  const bubbleIsTranscript = Boolean(state?.transcript)
  const showBubble = Boolean(bubbleText && (bubbleIsTranscript || !state?.routeRepliesToCaptions))
  const error = actionError || state?.lastError
  const disabled = pending || state?.connection !== 'connected'

  return (
    <div ref={stackRef} className="ms-companion-stack">
      {/* Connection alert strip */}
      {state && state.connection !== 'connected' && (
        <div className="ms-drawer-card ms-stroke-amber ms-strip">
          <WifiOffIcon size={14} className="ms-icon-amber" />
          <span className="ms-strip-text">
            {state.lastError || uiText(lang, `connection.${state.connection}`)}
          </span>
          <button
            type="button"
            className="ms-btn-secondary ms-no-drag"
            disabled={state.connection === 'connecting'}
            onClick={() => void runAction(() => window.desktopApi.reconnect())}
          >
            {uiText(lang, 'general.reconnect')}
          </button>
        </div>
      )}

      {state?.connection === 'connected' && error && (
        <div className="ms-drawer-card ms-stroke-amber ms-strip" role="alert">
          <WarningIcon size={14} className="ms-icon-amber" />
          <span className="ms-strip-text">{error}</span>
          <button type="button" className="ms-icon-close" aria-label="关闭" onClick={() => {
            setActionError('')
            void window.desktopApi.dismissError()
          }}>
            <CloseIcon size={9} />
          </button>
        </div>
      )}

      {/* Permission warning strip */}
      {permissionWarning && (
        <div className="ms-drawer-card ms-stroke-amber ms-strip">
          <WarningIcon size={14} className="ms-icon-amber" />
          <span className="ms-strip-text">{permissionWarning.msg}</span>
          <button
            type="button"
            className="ms-btn-primary ms-no-drag"
            onClick={() => void window.desktopApi.requestPermission(permissionWarning.kind)}
          >
            {uiText(lang, 'perm.grant')}
          </button>
          <button
            type="button"
            className="ms-btn-secondary ms-no-drag"
            onClick={() => void window.desktopApi.openSystemSettings(permissionWarning.kind)}
          >
            {uiText(lang, 'workbench.settings')}
          </button>
          <button
            type="button"
            className="ms-icon-close ms-no-drag"
            aria-label="Dismiss"
            onClick={() => setPermissionDismissed(true)}
          >
            <CloseIcon size={9} />
          </button>
        </div>
      )}

      {/* Live transcript / reply bubble card */}
      {showBubble && bubbleText && (
        <div className={`ms-drawer-card ms-bubble ${bubbleIsTranscript ? 'ms-stroke-sky' : 'ms-stroke-indigo'}`}>
          <div className="ms-bubble-header">
            <span className={`ms-dot ${bubbleIsTranscript ? 'ms-bg-sky' : 'ms-bg-indigo'}`} />
            <span className={`ms-mono-badge ${bubbleIsTranscript ? 'ms-text-sky' : 'ms-text-indigo'}`}>
              {bubbleIsTranscript ? 'LIVE VOICE' : 'MINISKYDIVE'}
            </span>
            <span className="ms-spacer" />
            <button
              type="button"
              className="ms-icon-close ms-no-drag"
              aria-label="Close"
              onClick={() => void window.desktopApi.dismissBubble()}
            >
              <CloseIcon size={9} />
            </button>
          </div>
          <div className={`ms-bubble-body ms-no-drag ${bubbleText.length > 260 ? 'ms-scroll' : ''}`}>
            {bubbleText}
          </div>
        </div>
      )}

      {/* Screen Ink & Captions Drawer */}
      {drawer === 'ink' && state && (
        <div className="ms-drawer-card ms-stroke-indigo">
          <div className="ms-ink-row">
            <label className="ms-switch-row ms-no-drag">
              <span>{uiText(lang, 'companion.drawOnScreen')}</span>
              <span
                role="switch"
                aria-checked={state.drawMode}
                tabIndex={0}
                className={`ms-switch ${state.drawMode ? 'is-on' : ''}`}
                onClick={() => void window.desktopApi.setDrawMode(!state.drawMode)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    void window.desktopApi.setDrawMode(!state.drawMode)
                  }
                }}
              >
                <span className="ms-switch-thumb" />
              </span>
            </label>
            <span className="ms-spacer" />
            <div className="ms-segmented ms-no-drag">
              {(['pen', 'marker'] as InkToolKind[]).map((tool) => (
                <button
                  key={tool}
                  type="button"
                  className={state.inkTool === tool ? 'is-active' : ''}
                  onClick={() => void window.desktopApi.setDrawMode(state.drawMode, tool, state.inkColor)}
                >
                  {uiText(lang, tool === 'pen' ? 'companion.pen' : 'companion.marker')}
                </button>
              ))}
            </div>
            <div className="ms-swatches ms-no-drag">
              {INK_PALETTE.map((swatch) => (
                <button
                  key={swatch.name}
                  type="button"
                  title={swatch.name}
                  className={`ms-swatch ${state.inkColor === swatch.name ? 'is-selected' : ''}`}
                  onClick={() => void window.desktopApi.setDrawMode(state.drawMode, state.inkTool, swatch.name)}
                >
                  <span style={{ background: swatch.color }} />
                </button>
              ))}
            </div>
          </div>
          <div className="ms-divider-h" />
          <div className="ms-ink-row">
            <label className="ms-switch-row ms-no-drag">
              <span>{uiText(lang, 'companion.captionsForReplies')}</span>
              <span
                role="switch"
                aria-checked={state.routeRepliesToCaptions}
                tabIndex={0}
                className={`ms-switch ${state.routeRepliesToCaptions ? 'is-on' : ''}`}
                onClick={() => void window.desktopApi.setRouteCaptions(!state.routeRepliesToCaptions)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    void window.desktopApi.setRouteCaptions(!state.routeRepliesToCaptions)
                  }
                }}
              >
                <span className="ms-switch-thumb" />
              </span>
            </label>
            <span className="ms-spacer" />
            <button
              type="button"
              className="ms-btn-secondary ms-no-drag"
              onClick={() => void window.desktopApi.clearInk()}
            >
              <EraserIcon size={12} />
              <span>{uiText(lang, 'companion.clearInk')}</span>
            </button>
          </div>
        </div>
      )}

      {/* Quick API & Model Drawer */}
      {drawer === 'api' && (
        <div className="ms-drawer-card ms-stroke-indigo ms-api-drawer">
          <div className="ms-bubble-header">
            <span className="ms-mono-badge ms-text-indigo">{uiText(lang, 'tab.api')}</span>
            <span className="ms-spacer" />
            {apiBanner && (
              <span className={`ms-banner-inline ${apiBanner.ok ? 'is-ok' : 'is-err'}`}>
                {apiBanner.text}
              </span>
            )}
            <button
              type="button"
              className="ms-icon-close ms-no-drag"
              aria-label="Close"
              onClick={() => setDrawer('none')}
            >
              <CloseIcon size={9} />
            </button>
          </div>
          <div className="ms-mini-grid">
            <span>LLM URL</span>
            <input
              className="ms-mono-input ms-no-drag"
              value={llmUrl}
              placeholder="https://api.example.com/v1"
              onChange={(e) => setLlmUrl(e.target.value)}
            />
            <span>{uiText(lang, 'api.visionModel')}</span>
            <input
              className="ms-mono-input ms-no-drag"
              value={llmModel}
              placeholder="your-vision-model"
              onChange={(e) => setLlmModel(e.target.value)}
            />
            <span>LLM Key</span>
            <div className="ms-key-row">
              <input
                type="password"
                className="ms-mono-input ms-no-drag"
                value={llmKey}
                placeholder={apiSnap?.runtime?.hasApiKey ? uiText(lang, 'api.savedReplace') : 'sk-...'}
                onChange={(e) => setLlmKey(e.target.value)}
              />
              {apiSnap?.runtime?.hasApiKey && (
                <>
                  <CheckCircleIcon size={13} className="ms-icon-emerald" />
                  <button
                    type="button"
                    className="ms-link-btn ms-no-drag"
                    onClick={() => void saveApiDrawer('llm')}
                  >
                    {uiText(lang, 'api.clear')}
                  </button>
                </>
              )}
            </div>
          </div>

          <div className="ms-divider-h" />

          <div className="ms-ink-row">
            <span className="ms-mono-badge ms-text-muted">{uiText(lang, 'api.asrSection')}</span>
            <span className="ms-spacer" />
            <div className="ms-segmented ms-no-drag">
              <button
                type="button"
                className={asrMode === 'local' ? 'is-active' : ''}
                onClick={() => setAsrMode('local')}
              >
                {uiText(lang, 'api.local')}
              </button>
              <button
                type="button"
                className={asrMode === 'http' ? 'is-active' : ''}
                onClick={() => setAsrMode('http')}
              >
                {uiText(lang, 'api.remote')}
              </button>
            </div>
          </div>

          {asrMode === 'local' ? (
            <p className="ms-caption">{uiText(lang, 'api.localHintSense')}</p>
          ) : (
            <div className="ms-mini-grid">
              <span>ASR URL</span>
              <input
                className="ms-mono-input ms-no-drag"
                value={asrEndpoint}
                placeholder="https://api.siliconflow.cn/v1/audio/transcriptions"
                onChange={(e) => setAsrEndpoint(e.target.value)}
              />
              <span>ASR Model</span>
              <input
                className="ms-mono-input ms-no-drag"
                value={asrModel}
                placeholder="FunAudioLLM/SenseVoiceSmall"
                onChange={(e) => setAsrModel(e.target.value)}
              />
              <span>ASR Key</span>
              <div className="ms-key-row">
                <input
                  type="password"
                  className="ms-mono-input ms-no-drag"
                  value={asrKey}
                  placeholder={apiSnap?.runtime?.hasAsrKey ? uiText(lang, 'api.savedReplace') : 'sk-...'}
                  onChange={(e) => setAsrKey(e.target.value)}
                />
                {apiSnap?.runtime?.hasAsrKey && (
                  <>
                    <CheckCircleIcon size={13} className="ms-icon-emerald" />
                    <button
                      type="button"
                      className="ms-link-btn ms-no-drag"
                      onClick={() => void saveApiDrawer('asr')}
                    >
                      {uiText(lang, 'api.clear')}
                    </button>
                  </>
                )}
              </div>
            </div>
          )}

          <div className="ms-drawer-footer">
            <button
              type="button"
              className="ms-link-btn ms-no-drag"
              onClick={() => {
                setDrawer('none')
                void window.desktopApi.openSettings()
              }}
            >
              {uiText(lang, 'companion.allSettings')}
            </button>
            <span className="ms-spacer" />
            <button
              type="button"
              className="ms-btn-primary ms-no-drag"
              disabled={savingApi}
              onClick={() => void saveApiDrawer()}
            >
              {savingApi ? uiText(lang, 'api.applying') : uiText(lang, 'api.saveApply')}
            </button>
          </div>
        </div>
      )}

      {/* Activity & Recent Runs Drawer */}
      {drawer === 'activity' && state && (
        <div className="ms-drawer-card ms-stroke-indigo">
          <div className="ms-bubble-header">
            <span className="ms-mono-badge ms-text-indigo">
              {activeTask ? uiText(lang, 'companion.activeTask') : uiText(lang, 'companion.recentRuns')}
            </span>
            <span className="ms-spacer" />
            <button
              type="button"
              className="ms-link-btn ms-text-indigo ms-no-drag"
              onClick={() => {
                setDrawer('none')
                void window.desktopApi.openHistory()
              }}
            >
              {uiText(lang, 'companion.fullHistory')}
            </button>
            <button
              type="button"
              className="ms-link-btn ms-text-rose ms-no-drag"
              onClick={() => void window.desktopApi.quit()}
            >
              {uiText(lang, 'companion.quit')}
            </button>
            <button
              type="button"
              className="ms-icon-close ms-no-drag"
              aria-label="Close"
              onClick={() => setDrawer('none')}
            >
              <CloseIcon size={9} />
            </button>
          </div>

          {activeTask ? (
            <div className="ms-activity-active">
              <div className="ms-activity-row">
                <span className="ms-dot ms-bg-sky" />
                <strong className="ms-activity-title">{activeTask.title}</strong>
                <span className="ms-spacer" />
                <button
                  type="button"
                  className="ms-link-btn ms-text-rose ms-no-drag"
                  onClick={() => void runAction(() => window.desktopApi.stop())}
                >
                  {uiText(lang, 'companion.stop')}
                </button>
              </div>
              {activeTask.notes.slice(-4).map((note, idx) => (
                <div key={idx} className="ms-activity-note">
                  <span className="ms-dot-sm ms-bg-sky" />
                  <span>{note}</span>
                </div>
              ))}
            </div>
          ) : state.tasks.length === 0 ? (
            <p className="ms-caption">{uiText(lang, 'companion.noRuns')}</p>
          ) : (
            <div className="ms-activity-list">
              {state.tasks.slice(0, 4).map((t) => (
                <div key={t.taskId} className="ms-activity-row">
                  <span
                    className={`ms-dot ${
                      t.state === 'active'
                        ? 'ms-bg-sky'
                        : t.state === 'done'
                          ? 'ms-bg-emerald'
                          : 'ms-bg-rose'
                    }`}
                  />
                  <span className="ms-activity-title">{t.title}</span>
                  <span className="ms-spacer" />
                  <button
                    type="button"
                    className="ms-bar-icon-btn sm ms-no-drag"
                    title="Run again"
                    onClick={() => void window.desktopApi.taskAction('activate', t.taskId)}
                  >
                    <RefreshIcon size={11} />
                  </button>
                  <span className="ms-age">{relativeAge(t.updatedAt)}</span>
                </div>
              ))}
            </div>
          )}

          <div className="ms-shortcut-footer">
            ⌃⌥M Voice · ⌃⌥Space Bar · Esc×2 Pause
          </div>
        </div>
      )}

      {/* Main 52pt Frosted Capsule Bar */}
      <div className={`ms-bar ${state?.isSpeaking || inputFocused ? 'is-active' : ''}`}>
        {/* Left: Live Voice & Vision pill */}
        <button
          type="button"
          className={`ms-live-pill tone-${info.tone} ${state?.live ? 'is-live' : ''} ms-no-drag`}
          disabled={disabled}
          onClick={() => void runAction(() => window.desktopApi.setLive(!state?.live))}
          title={state?.live ? '暂停语音' : '开启语音'}
        >
          <span className="ms-live-circle">
            {state?.live ? (
              <span className={`ms-waveform ${state.isSpeaking ? 'is-speaking' : ''}`}>
                <span style={{ height: `${Math.max(4, Math.min(15, 5 + state.micLevel * 14))}px` }} />
                <span style={{ height: `${Math.max(5, Math.min(16, 8 + state.micLevel * 18))}px` }} />
                <span style={{ height: `${Math.max(4, Math.min(15, 7 + state.micLevel * 15))}px` }} />
                <span style={{ height: `${Math.max(4, Math.min(14, 4 + state.micLevel * 12))}px` }} />
              </span>
            ) : (
              <MicOffIcon size={13} />
            )}
          </span>
          <span className="ms-live-label">{state?.driveMode ? 'DRIVE · ' : ''}{info.label}</span>
        </button>

        {/* Center: Direct inline prompt input */}
        <input
          className="ms-bar-input ms-no-drag"
          value={draft}
          placeholder={uiText(lang, info.busy ? 'companion.placeholderBusy' : 'companion.placeholder')}
          aria-label="Ask MiniSkydive"
          onFocus={() => setInputFocused(true)}
          onBlur={() => setInputFocused(false)}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void submit()
            }
          }}
        />

        {/* Primary action: Stop OR Send */}
        {info.busy && !hasText ? (
          <button
            type="button"
            className="ms-stop-pill ms-no-drag"
            onClick={() => void runAction(() => window.desktopApi.stop())}
            title="Stop current action (Esc)"
          >
            <span className="ms-stop-square" />
            <span>{uiText(lang, 'companion.stop')}</span>
          </button>
        ) : hasText ? (
          <button
            type="button"
            className="ms-send-circle ms-no-drag"
            onClick={() => void submit()}
            disabled={disabled}
            aria-label="Send"
          >
            <ArrowUpIcon size={13} />
          </button>
        ) : null}

        {/* Subtle divider (draggable zone) */}
        <div className="ms-bar-divider" aria-hidden="true" />

        {/* Right: 4 compact drawer & settings buttons */}
        <div className="ms-bar-icons ms-no-drag">
          <button
            type="button"
            className={`ms-bar-icon-btn ${drawer === 'ink' || state?.drawMode ? 'is-active' : ''}`}
            title={uiText(lang, 'companion.drawOnScreen')}
            onClick={() => setDrawer(drawer === 'ink' ? 'none' : 'ink')}
          >
            <BrushIcon size={14} />
          </button>
          <button
            type="button"
            className={`ms-bar-icon-btn ${drawer === 'api' ? 'is-active' : ''}`}
            title={uiText(lang, 'tab.api')}
            onClick={() => {
              const next = drawer === 'api' ? 'none' : 'api'
              setDrawer(next)
              if (next === 'api') void loadApiDrawer()
            }}
          >
            <KeyIcon size={14} />
          </button>
          <button
            type="button"
            className={`ms-bar-icon-btn ${drawer === 'activity' ? 'is-active' : ''}`}
            title={uiText(lang, 'companion.recentRuns')}
            onClick={() => setDrawer(drawer === 'activity' ? 'none' : 'activity')}
          >
            <ListIcon size={14} />
          </button>
          <button
            type="button"
            className="ms-bar-icon-btn"
            title={uiText(lang, 'workbench.settings')}
            onClick={() => void window.desktopApi.openSettings()}
          >
            <GearIcon size={14} />
          </button>
        </div>
      </div>
    </div>
  )
}

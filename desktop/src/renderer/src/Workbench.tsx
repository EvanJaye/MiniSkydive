import { useCallback, useEffect, useState } from 'react'
import type {
  CaptureProbeResult,
  PermissionKind,
  PermissionStatus,
  ProbeResult,
  SpikeAState,
  TrackProbeResult,
} from '../../shared/types'

const PERMISSIONS: { kind: PermissionKind; label: string; detail: string }[] = [
  { kind: 'screen', label: '屏幕录制', detail: 'Screen Recording' },
  { kind: 'mic', label: '麦克风', detail: 'Microphone' },
  { kind: 'accessibility', label: '辅助功能', detail: 'Accessibility' },
]

const STATUS_LABELS: Record<PermissionStatus, string> = {
  granted: '已授权',
  denied: '已拒绝',
  restricted: '受限制',
  not_determined: '未请求',
  pending: '等待系统授权…',
  unknown: '未知',
}

export function Workbench(): React.JSX.Element {
  const [state, setState] = useState<SpikeAState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [probe, setProbe] = useState<ProbeResult | null>(null)
  const [draft, setDraft] = useState('')
  const [editorFocused, setEditorFocused] = useState(false)
  const [includeOwnWindows, setIncludeOwnWindows] = useState(false)
  const [capture, setCapture] = useState<CaptureProbeResult | null>(null)
  const [track, setTrack] = useState<TrackProbeResult | null>(null)

  useEffect(() => {
    const unsubscribe = window.spikeA.onState(setState)
    window.spikeA
      .getState()
      .then(setState)
      .catch((cause: unknown) => setError(String(cause)))
    return unsubscribe
  }, [])

  const run = useCallback(async (label: string, action: () => Promise<void>) => {
    setBusy(label)
    setError(null)
    try {
      await action()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(null)
    }
  }, [])

  const requestPermission = (kind: PermissionKind): void => {
    void run(`request-${kind}`, () => window.spikeA.requestPermission(kind))
  }

  const openSettings = (kind: PermissionKind): void => {
    void run(`settings-${kind}`, () => window.spikeA.openSettings(kind))
  }

  const runProbe = (kind: 'screen' | 'mic'): void => {
    void run(`probe-${kind}`, async () => {
      const result = await window.spikeA.probe(kind)
      setProbe(result)
    })
  }

  const runCaptureProbe = (): void => {
    void run('capture-probe', async () => {
      const result = await window.spikeA.captureProbe(includeOwnWindows)
      setCapture(result)
    })
  }

  const runTrackProbe = (): void => {
    void run('track-probe', async () => {
      setTrack(await window.spikeA.trackProbe())
    })
  }

  // Deliberately blocks this renderer's main thread: the native Helper ESC
  // monitor must still stop the queue in Main while the UI is frozen.
  const freezeRenderer = (): void => {
    const end = Date.now() + 8000
    while (Date.now() < end) {
      // busy-wait
    }
  }

  if (!state) {
    return (
      <main className="page">
        <h1>MiniSkydive Spike B/C</h1>
        <p className="muted">正在读取状态…</p>
      </main>
    )
  }

  const spikeB = state.spikeB

  return (
    <main className="page">
      <header>
        <h1>MiniSkydive Spike B/C</h1>
        <p className="muted">
          Electron 工作台 + 嵌套 <code>MiniSkydiveHelper</code> 的 Spike B/C 测试页。
          当前 companion：<strong>{spikeB.companion}</strong>。
        </p>
      </header>

      <section className="card">
        <h2>Spike B · 测试工作台</h2>
        <label className="field-label" htmlFor="workbench-editor">
          焦点 / 中文输入测试区（先在这里点一下，再用 Companion 输入）
        </label>
        <textarea
          id="workbench-editor"
          className="editor"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onFocus={() => setEditorFocused(true)}
          onBlur={() => setEditorFocused(false)}
          placeholder="在这里输入中文、粘贴、切换焦点…"
        />
        <p className="muted small">
          workbench 焦点：{editorFocused ? '在编辑区' : '不在编辑区'}
        </p>

        <div className="queue-row">
          <div>
            <strong>测试队列</strong>{' '}
            <span className="mono">
              steps={spikeB.queue.steps} · {spikeB.queue.running ? '运行中 / 模拟播报中…' : '已停止'}
              {spikeB.queue.stoppedBy ? ` · stoppedBy=${spikeB.queue.stoppedBy}` : ''}
            </span>
          </div>
          <div className="actions">
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void run('start-queue', () => window.spikeA.startQueue())}
            >
              开始测试队列
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void run('stop-queue', () => window.spikeA.stopQueue())}
            >
              停止队列
            </button>
            <button type="button" onClick={freezeRenderer}>
              冻结 Renderer 8 秒（再按 Esc×2）
            </button>
          </div>
        </div>
        <p className="muted small">
          lastSubmitted：{spikeB.lastSubmitted ?? '—'}；lastStop：
          {spikeB.lastStop
            ? `${spikeB.lastStop.source}${spikeB.lastStop.double ? ' (double)' : ''} @ ${new Date(
                spikeB.lastStop.at,
              ).toLocaleTimeString()}`
            : '—'}
        </p>

        <div className="actions">
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void run('level', () => window.spikeA.setLevelTop(!spikeB.levelTop))}
          >
            {spikeB.levelTop ? '恢复普通层级' : '切换置顶层级 (screenSaver+1)'}
          </button>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void run('draw', () => window.spikeA.setDrawMode(!spikeB.drawMode))}
          >
            {spikeB.drawMode ? '退出涂鸦层级' : '进入涂鸦层级（透明画布）'}
          </button>
        </div>
        <p className="muted small">
          层级状态：{spikeB.levelTop ? 'screenSaver+1' : 'floating'} · 涂鸦层级：
          {spikeB.drawMode ? '开' : '关'} · 涂鸦画布上按 Esc×2 或点 Companion「停止」退出。
        </p>
      </section>

      <section className="card">
        <h2>excludedPids · 截屏排除探针</h2>
        <p className="muted small">
          用 Helper 的 <code>ScreenCaptureEngine</code> 抓取一帧；excludedPids 传 Electron 主进程 PID。
          勾选「包含自身窗口」时按旧语义包含。下方显示抓到的画面，请确认是否仍能看到本工作台 / Companion。
        </p>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={includeOwnWindows}
            onChange={(event) => setIncludeOwnWindows(event.target.checked)}
          />
          包含自身窗口（includeOwnWindows）
        </label>
        <div className="actions">
          <button type="button" disabled={busy !== null} onClick={runCaptureProbe}>
            截屏排除探针
          </button>
          <button type="button" disabled={busy !== null} onClick={runTrackProbe}>
            追踪探针（3 秒后采样，请切到目标窗口）
          </button>
        </div>
        {track && (
          <p className="mono small">
            track: ok={String(track.ok)} · displayId={track.displayId ?? '—'} · screenCount=
            {track.screenCount ?? '—'}
            {track.error ? ` · error=${track.error}` : ''}
          </p>
        )}
        {capture && (
          <>
            <p className="mono small">
              ok={String(capture.ok)} · frames={capture.frames} · {capture.width ?? '—'}×
              {capture.height ?? '—'} · display={capture.displayId ?? '—'}
              {capture.error ? ` · error=${capture.error}` : ''}
            </p>
            {capture.dataUrl && (
              <img className="capture-preview" src={capture.dataUrl} alt="capture probe preview" />
            )}
          </>
        )}
      </section>

      <section className="card">
        <h2>Helper 进程</h2>
        <dl className="facts">
          <div>
            <dt>状态</dt>
            <dd>
              <span className={`dot ${state.helper.ready ? 'ok' : 'off'}`} />
              {state.helper.ready ? 'ready' : state.helper.running ? '启动中' : '未运行'}
            </dd>
          </div>
          <div>
            <dt>PID</dt>
            <dd>{state.helper.pid ?? '—'}</dd>
          </div>
          <div>
            <dt>companionHost</dt>
            <dd>{state.helper.companionHost ?? '—'}</dd>
          </div>
          <div>
            <dt>capabilities</dt>
            <dd>{state.helper.capabilities.length ? state.helper.capabilities.join(', ') : '—'}</dd>
          </div>
        </dl>
        {state.helper.lastError && <p className="error">{state.helper.lastError}</p>}
        <div className="actions">
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void run('refresh', () => window.spikeA.refreshPermissions())}
          >
            刷新权限
          </button>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void run('restart', () => window.spikeA.restartHelper())}
          >
            重启 Helper
          </button>
        </div>
      </section>

      <section className="card">
        <h2>权限状态（Spike A）</h2>
        <ul className="permissions">
          {PERMISSIONS.map(({ kind, label, detail }) => {
            const status = state.permissions[kind]
            return (
              <li key={kind}>
                <div>
                  <strong>{label}</strong>
                  <span className="muted"> · {detail}</span>
                </div>
                <span className={`status ${status}`}>{STATUS_LABELS[status]}</span>
                <div className="row-actions">
                  <button
                    type="button"
                    disabled={busy !== null || status === 'pending'}
                    onClick={() => requestPermission(kind)}
                  >
                    请求授权
                  </button>
                  <button type="button" disabled={busy !== null} onClick={() => openSettings(kind)}>
                    打开设置
                  </button>
                </div>
              </li>
            )
          })}
        </ul>
        <div className="actions">
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => runProbe('screen')}
          >
            读取屏幕合成标记
          </button>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => runProbe('mic')}
          >
            读取麦克风测试音量
          </button>
        </div>
        <div className="marker" id="spike-marker">
          SPIKE-A MARKER
        </div>
        {(probe ?? state.probe) && (
          <pre className="probe-result">{JSON.stringify(probe ?? state.probe, null, 2)}</pre>
        )}
      </section>

      {error && <p className="error">{error}</p>}

      <footer className="actions">
        <button type="button" onClick={() => void window.spikeA.quit()}>
          退出
        </button>
      </footer>
    </main>
  )
}

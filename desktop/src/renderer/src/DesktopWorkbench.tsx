import { useEffect, useState } from 'react'
import { uiText } from '../i18n'
import type { DesktopState } from '../../shared/types'

const statusLabel: Record<string, string> = {
  offline: '离线',
  connecting: '连接中…',
  connected: '已连接',
  unreachable: '连接已断开',
}

/**
 * T5 minimal workbench: connection status, text submission, task list, stop.
 * Contains no settings/credentials UI (T8). All data comes from preload APIs.
 */
export function DesktopWorkbench(): React.JSX.Element {
  const [state, setState] = useState<DesktopState | null>(null)
  const [text, setText] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    let cancelled = false
    void window.desktopApi.getState().then((next) => {
      if (!cancelled) setState(next)
    })
    const unsubscribe = window.desktopApi.onState((next) => setState(next))
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])

  const connected = state?.connection === 'connected'

  async function submit(): Promise<void> {
    if (!connected) {
      setNotice('会话未连接，无法提交。')
      return
    }
    if (text.trim().length === 0) return
    try {
      const result = await window.desktopApi.submitText(text)
      if (result.accepted) {
        setText('')
        setNotice('已提交到当前会话。')
      } else {
        setNotice('提交被拒绝：会话未就绪。')
      }
    } catch (error) {
      setNotice(`提交失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  async function stop(): Promise<void> {
    await window.desktopApi.stop()
    setNotice('已发送停止。')
  }

  if (!state) {
    return (
      <main className="desktop-page">
        <h1>{uiText('zh-Hans', 'workbench.title')}</h1>
        <p className="desktop-meta">正在读取状态…</p>
      </main>
    )
  }

  const tasks = [...state.tasks].sort((a, b) => (a.state === 'active' ? -1 : b.state === 'active' ? 1 : 0))

  return (
    <main className="desktop-page">
      <header className="desktop-header">
        <h1>{uiText('zh-Hans', 'workbench.title')}</h1>
        <div className="desktop-actions" style={{ marginTop: 0 }}>
          <button className="ms-btn-secondary" type="button" onClick={() => void window.desktopApi.openSettings()}>
            {uiText('zh-Hans', 'workbench.settings')}
          </button>
          <button className="ms-btn-secondary" type="button" onClick={() => void window.desktopApi.openHistory()}>
            {uiText('zh-Hans', 'workbench.history')}
          </button>
        </div>
      </header>
      <p className="desktop-meta" aria-live="polite" data-testid="connection-status">
        连接：<strong>{statusLabel[state.connection] ?? state.connection}</strong>
        {state.phaseLabel && ` · ${state.phaseLabel}`}
      </p>
      {state.lastError ? <p className="desktop-alert" role="alert">错误：{state.lastError}</p> : null}
      {state.helper.unsupported.length > 0 ? (
        <p className="desktop-banner" role="status">当前平台不支持：{state.helper.unsupported.join(', ')}</p>
      ) : null}

      <section className="desktop-card">
        <label htmlFor="desktop-text" className="desktop-meta" style={{ display: 'block', marginBottom: 8 }}>
          新任务
        </label>
        <textarea
          id="desktop-text"
          className="desktop-textarea"
          value={text}
          placeholder="描述你希望 MiniSkydive 完成的任务…"
          rows={4}
          onChange={(event) => setText(event.target.value)}
        />
        <div className="desktop-actions">
          <button className="ms-btn-primary" type="button" onClick={() => void submit()} disabled={!connected || !text.trim()}>
            {uiText('zh-Hans', 'workbench.submit')}
          </button>
          <button className="ms-btn-secondary" type="button" onClick={() => void stop()}>
            {uiText('zh-Hans', 'workbench.stop')}
          </button>
        </div>
        {notice ? <p className="desktop-banner">{notice}</p> : null}
      </section>

      <section className="desktop-card">
        <h2>任务</h2>
        {tasks.length === 0 ? (
          <p className="desktop-meta">尚无任务。</p>
        ) : (
          <ul className="desktop-task-list">
            {tasks.map((task) => (
              <li key={task.taskId} className="desktop-task-item">
                <strong>{task.title}</strong> · {task.state}
                {task.notes.length > 0 ? ` · ${task.notes.join(' / ')}` : ''}
              </li>
            ))}
          </ul>
        )}
      </section>

      {state.lastReply ? (
        <section className="desktop-card">
          <h2>最近回复</h2>
          <p>{state.lastReply}</p>
        </section>
      ) : null}
    </main>
  )
}

import React, { useEffect, useState } from 'react'
import { uiText } from '../../i18n'
import { RefreshIcon } from '../../src/components/Icons'
import type { DesktopState } from '../../../shared/types'

function errText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Matching macOS grouped history window. */
export function HistoryView(): React.JSX.Element {
  const [state, setState] = useState<DesktopState | null>(null)
  const [message, setMessage] = useState('')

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

  async function act(action: 'activate' | 'dismiss', taskId: string): Promise<void> {
    setMessage('')
    try {
      await window.desktopApi.taskAction(action, taskId)
    } catch (error) {
      setMessage(errText(error))
    }
  }

  if (!state) {
    return (
      <div className="ms-settings-loading">
        <p>Loading…</p>
      </div>
    )
  }

  const lang = state.language
  const finished = state.tasks.some((task) => task.state !== 'active')

  return (
    <main className="ms-history-page">
      <header className="ms-history-header">
        <h1>{uiText(lang, 'history.title')} ({state.tasks.length})</h1>
        {finished && (
          <button type="button" className="ms-btn-secondary" onClick={() => void window.desktopApi.clearFinished()}>
            {uiText(lang, 'history.clear')}
          </button>
        )}
      </header>
      {state.lastError ? <p className="desktop-alert" role="alert">{state.lastError}</p> : null}
      {message ? <p className="desktop-banner" role="status">{message}</p> : null}

      {state.tasks.length === 0 ? (
        <div className="ms-history-empty">
          <RefreshIcon size={36} />
          <strong>{uiText(lang, 'history.empty')}</strong>
          <span>{uiText(lang, 'history.hint')}</span>
        </div>
      ) : (
        <div className="ms-group-box">
          {state.tasks.map((task) => (
            <div key={task.taskId} className="ms-history-row">
              <div className="ms-history-row-top">
                <span
                  className={`ms-dot ${
                    task.state === 'active'
                      ? 'ms-bg-sky'
                      : task.state === 'done'
                        ? 'ms-bg-emerald'
                        : 'ms-bg-rose'
                  }`}
                />
                <strong className="ms-activity-title">{task.title}</strong>
                <span className="ms-spacer" />
                <span className="ms-mono ms-text-muted" style={{ fontSize: 11 }}>{task.state.toUpperCase()}</span>
                {task.state === 'active' ? (
                  <button type="button" className="ms-btn-secondary" onClick={() => void act('dismiss', task.taskId)}>
                    {uiText(lang, 'companion.stop')}
                  </button>
                ) : (
                  <button type="button" className="ms-btn-secondary ms-btn-icon-only" aria-label="Run again" onClick={() => void act('activate', task.taskId)}>
                    <RefreshIcon size={12} />
                  </button>
                )}
              </div>
              {task.notes.length > 0 && (
                <ul className="ms-history-notes">
                  {task.notes.map((note, idx) => <li key={idx}>{note}</li>)}
                </ul>
              )}
            </div>
          ))}
        </div>
      )}
    </main>
  )
}

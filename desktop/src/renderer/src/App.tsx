import { useEffect } from 'react'
import { Companion } from './Companion'
import { DesktopWorkbench } from './DesktopWorkbench'
import { InkOverlay } from './InkOverlay'
import { Workbench } from './Workbench'
import { SettingsView } from '../features/settings/SettingsView'
import { HistoryView } from '../features/history/HistoryView'

function isMacOS(): boolean {
  const platform = navigator.platform || navigator.userAgent || ''
  return /mac/i.test(platform)
}

export function App(): React.JSX.Element {
  const route = window.location.hash.replace(/^#\/?/, '')
  const useMacGlass = isMacOS() && route !== 'companion' && route !== 'ink' && route !== 'spike'

  useEffect(() => {
    if (!useMacGlass) return
    document.documentElement.classList.add('is-mac-glass')
    document.body.classList.add('is-mac-glass')
    return () => {
      document.documentElement.classList.remove('is-mac-glass')
      document.body.classList.remove('is-mac-glass')
    }
  }, [useMacGlass])

  if (route === 'companion') return <Companion />
  if (route === 'ink') return <InkOverlay />
  if (route === 'spike') return <Workbench />
  if (route === 'settings') return <SettingsView />
  if (route === 'history') return <HistoryView />
  return <DesktopWorkbench />
}

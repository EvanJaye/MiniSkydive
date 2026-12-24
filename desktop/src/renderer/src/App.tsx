import { Companion } from './Companion'
import { DesktopWorkbench } from './DesktopWorkbench'
import { InkOverlay } from './InkOverlay'
import { Workbench } from './Workbench'
import { SettingsView } from '../features/settings/SettingsView'
import { HistoryView } from '../features/history/HistoryView'

export function App(): React.JSX.Element {
  const route = window.location.hash.replace(/^#\/?/, '')
  if (route === 'companion') return <Companion />
  if (route === 'ink') return <InkOverlay />
  if (route === 'spike') return <Workbench />
  if (route === 'settings') return <SettingsView />
  if (route === 'history') return <HistoryView />
  return <DesktopWorkbench />
}

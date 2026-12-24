import type { DesktopApi, SettingsApi, SpikeAApi } from '../../shared/types'

declare global {
  interface Window {
    spikeA: SpikeAApi
    desktopApi: DesktopApi
    settingsApi: SettingsApi
  }
}

export {}

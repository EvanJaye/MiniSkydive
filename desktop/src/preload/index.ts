import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type {
  AsrProviderTestInput,
  AsrProviderUpsertPatch,
  CaptureProbeResult,
  DesktopApi,
  DesktopState,
  InkToolKind,
  ModelMode,
  PermissionKind,
  Preferences,
  ProbeResult,
  ProviderTestInput,
  ProviderTestResult,
  ProviderUpsertPatch,
  RuntimeConfigPatch,
  DeviceView,
  DevicePatch,
  SettingsApi,
  SettingsSnapshot,
  SpikeAApi,
  SpikeAState,
  TrackProbeResult,
  TtsProviderUpsertPatch,
  UiExtras,
} from '../shared/types'

const api: SpikeAApi = {
  getState: () => ipcRenderer.invoke('spike-a:get-state') as Promise<SpikeAState>,
  onState: (listener: (state: SpikeAState) => void) => {
    const handler = (_event: IpcRendererEvent, state: SpikeAState): void => listener(state)
    ipcRenderer.on('spike-a:state', handler)
    return () => {
      ipcRenderer.removeListener('spike-a:state', handler)
    }
  },
  refreshPermissions: () => ipcRenderer.invoke('spike-a:refresh-permissions') as Promise<void>,
  requestPermission: (kind: PermissionKind) =>
    ipcRenderer.invoke('spike-a:request-permission', kind) as Promise<void>,
  openSettings: (kind: PermissionKind) =>
    ipcRenderer.invoke('spike-a:open-settings', kind) as Promise<void>,
  probe: (kind: 'screen' | 'mic') =>
    ipcRenderer.invoke('spike-a:probe', kind) as Promise<ProbeResult>,
  restartHelper: () => ipcRenderer.invoke('spike-a:restart-helper') as Promise<void>,
  startQueue: () => ipcRenderer.invoke('spike-b:start-queue') as Promise<void>,
  stopQueue: () => ipcRenderer.invoke('spike-b:stop-queue') as Promise<void>,
  setLevelTop: (top: boolean) =>
    ipcRenderer.invoke('spike-b:set-level-top', top) as Promise<void>,
  setDrawMode: (on: boolean) =>
    ipcRenderer.invoke('spike-b:set-draw-mode', on) as Promise<void>,
  companionSubmit: (text: string) =>
    ipcRenderer.invoke('spike-b:companion-submit', text) as Promise<void>,
  companionStop: () => ipcRenderer.invoke('spike-b:companion-stop') as Promise<void>,
  captureProbe: (includeOwnWindows: boolean) =>
    ipcRenderer.invoke('spike-b:capture-probe', includeOwnWindows) as Promise<CaptureProbeResult>,
  trackProbe: () => ipcRenderer.invoke('spike-b:track-probe') as Promise<TrackProbeResult>,
  quit: () => ipcRenderer.invoke('spike-a:quit') as Promise<void>,
}

contextBridge.exposeInMainWorld('spikeA', api)

const desktopApi: DesktopApi = {
  getState: () => ipcRenderer.invoke('desktop:get-state') as Promise<DesktopState>,
  onState: (listener: (state: DesktopState) => void) => {
    const handler = (_event: IpcRendererEvent, state: DesktopState): void => listener(state)
    ipcRenderer.on('desktop:state', handler)
    return () => {
      ipcRenderer.removeListener('desktop:state', handler)
    }
  },
  submitText: (text: string) =>
    ipcRenderer.invoke('desktop:submit-text', text) as Promise<{ accepted: boolean }>,
  stop: () => ipcRenderer.invoke('desktop:stop') as Promise<void>,
  setLive: (on: boolean, wakeMode?: boolean) =>
    ipcRenderer.invoke('desktop:set-live', on, wakeMode) as Promise<void>,
  reconnect: () => ipcRenderer.invoke('desktop:reconnect') as Promise<void>,
  dismissBubble: () => ipcRenderer.invoke('desktop:dismiss-bubble') as Promise<void>,
  dismissError: () => ipcRenderer.invoke('desktop:dismiss-error') as Promise<void>,
  setDrawMode: (on: boolean, tool?: InkToolKind, color?: string) =>
    ipcRenderer.invoke('desktop:set-draw-mode', on, tool, color) as Promise<void>,
  clearInk: () => ipcRenderer.invoke('desktop:clear-ink') as Promise<void>,
  setRouteCaptions: (on: boolean) =>
    ipcRenderer.invoke('desktop:set-route-captions', on) as Promise<void>,
  setCompanionHeight: (height: number) =>
    ipcRenderer.invoke('desktop:set-companion-height', height) as Promise<void>,
  openSettings: () => ipcRenderer.invoke('desktop:open-settings') as Promise<void>,
  openHistory: () => ipcRenderer.invoke('desktop:open-history') as Promise<void>,
  openWorkbench: () => ipcRenderer.invoke('desktop:open-workbench') as Promise<void>,
  requestPermission: (kind: PermissionKind) =>
    ipcRenderer.invoke('desktop:request-permission', kind) as Promise<void>,
  openSystemSettings: (kind: PermissionKind) =>
    ipcRenderer.invoke('desktop:open-system-settings', kind) as Promise<void>,
  taskAction: (action, taskId) =>
    ipcRenderer.invoke('desktop:task-action', action, taskId) as Promise<void>,
  clearFinished: () => ipcRenderer.invoke('desktop:clear-finished') as Promise<void>,
  quit: () => ipcRenderer.invoke('desktop:quit') as Promise<void>,
}

contextBridge.exposeInMainWorld('desktopApi', desktopApi)


const settingsApi: SettingsApi = {
  get: () => ipcRenderer.invoke('settings:get') as Promise<SettingsSnapshot>,
  updatePreferences: (patch: Partial<Preferences>) =>
    ipcRenderer.invoke('settings:update-preferences', patch) as Promise<SettingsSnapshot>,
  updateExtras: (patch: Partial<UiExtras>) =>
    ipcRenderer.invoke('settings:update-extras', patch) as Promise<SettingsSnapshot>,
  updateCredentials: (patch: { llmToken?: string; asrToken?: string }) =>
    ipcRenderer.invoke('settings:update-credentials', patch) as Promise<SettingsSnapshot>,
  updateRuntime: (patch: RuntimeConfigPatch) =>
    ipcRenderer.invoke('settings:update-runtime', patch) as Promise<SettingsSnapshot>,
  setProviderMode: (mode: ModelMode) =>
    ipcRenderer.invoke('settings:providers-set-mode', mode) as Promise<SettingsSnapshot>,
  upsertProvider: (patch: ProviderUpsertPatch) =>
    ipcRenderer.invoke('settings:providers-upsert', patch) as Promise<SettingsSnapshot>,
  deleteProvider: (id: string) =>
    ipcRenderer.invoke('settings:providers-delete', id) as Promise<SettingsSnapshot>,
  activateProvider: (id: string) =>
    ipcRenderer.invoke('settings:providers-activate', id) as Promise<SettingsSnapshot>,
  testProvider: (input: ProviderTestInput) =>
    ipcRenderer.invoke('settings:providers-test', input) as Promise<ProviderTestResult>,
  upsertAsrProvider: (patch: AsrProviderUpsertPatch) =>
    ipcRenderer.invoke('settings:asr-providers-upsert', patch) as Promise<SettingsSnapshot>,
  deleteAsrProvider: (id: string) =>
    ipcRenderer.invoke('settings:asr-providers-delete', id) as Promise<SettingsSnapshot>,
  activateAsrProvider: (id: string) =>
    ipcRenderer.invoke('settings:asr-providers-activate', id) as Promise<SettingsSnapshot>,
  testAsrProvider: (input: AsrProviderTestInput) =>
    ipcRenderer.invoke('settings:asr-providers-test', input) as Promise<ProviderTestResult>,
  upsertTtsProvider: (patch: TtsProviderUpsertPatch) =>
    ipcRenderer.invoke('settings:tts-providers-upsert', patch) as Promise<SettingsSnapshot>,
  deleteTtsProvider: (id: string) =>
    ipcRenderer.invoke('settings:tts-providers-delete', id) as Promise<SettingsSnapshot>,
  activateTtsProvider: (id: string) =>
    ipcRenderer.invoke('settings:tts-providers-activate', id) as Promise<SettingsSnapshot>,
  requestPermission: (kind: PermissionKind) =>
    ipcRenderer.invoke('settings:request-permission', kind) as Promise<void>,
  refreshPermissions: () => ipcRenderer.invoke('settings:refresh-permissions') as Promise<void>,
  openSystemSettings: (kind: PermissionKind) =>
    ipcRenderer.invoke('settings:open-system-settings', kind) as Promise<void>,
  relaunch: () => ipcRenderer.invoke('settings:relaunch') as Promise<void>,
  setShortcuts: (bindings: Record<string, string>) =>
    ipcRenderer.invoke('settings:set-shortcuts', bindings) as Promise<SettingsSnapshot>,
  importLegacyPreferences: () =>
    ipcRenderer.invoke('settings:import-legacy-preferences') as Promise<SettingsSnapshot>,
  getDevice: () => ipcRenderer.invoke('settings:get-device') as Promise<DeviceView | null>,
  setDevice: (patch: DevicePatch) =>
    ipcRenderer.invoke('settings:set-device', patch) as Promise<DeviceView | null>,
  reconnect: () => ipcRenderer.invoke('settings:reconnect') as Promise<void>,
  close: () => ipcRenderer.invoke('settings:close') as Promise<void>,
}

contextBridge.exposeInMainWorld('settingsApi', settingsApi)

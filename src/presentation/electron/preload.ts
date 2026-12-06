import { contextBridge, ipcRenderer } from 'electron';
import { IPC_CHANNELS } from '../../shared/constants';
import {
  AppSettingsPatch,
  AppSnapshot,
  ElectronApi,
  VlcSettings,
} from '../../shared/types';

const api: ElectronApi = {
  getConfig: () => ipcRenderer.invoke(IPC_CHANNELS.CONFIG_GET),
  updateConfig: (patch: AppSettingsPatch) =>
    ipcRenderer.invoke(IPC_CHANNELS.CONFIG_UPDATE, patch),
  startLogin: () => ipcRenderer.invoke(IPC_CHANNELS.AUTH_START_LOGIN),
  exchangeCode: (code: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.AUTH_EXCHANGE_CODE, code),
  logout: () => ipcRenderer.invoke(IPC_CHANNELS.AUTH_LOGOUT),
  getSnapshot: () => ipcRenderer.invoke(IPC_CHANNELS.STATE_GET_SNAPSHOT),
  onStateUpdate: (callback: (snapshot: AppSnapshot) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, snapshot: AppSnapshot) => {
      callback(snapshot);
    };
    ipcRenderer.on(IPC_CHANNELS.STATE_UPDATED, listener);
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.STATE_UPDATED, listener);
    };
  },
  manualSync: () => ipcRenderer.invoke(IPC_CHANNELS.SYNC_MANUAL),
  testVlcConnection: (vlc: VlcSettings) =>
    ipcRenderer.invoke(IPC_CHANNELS.VLC_TEST_CONNECTION, vlc),
  restartServices: () => ipcRenderer.invoke(IPC_CHANNELS.SERVICE_RESTART),
  quitApp: () => ipcRenderer.send(IPC_CHANNELS.APP_QUIT),
};

contextBridge.exposeInMainWorld('api', api);

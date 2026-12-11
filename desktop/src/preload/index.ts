import { contextBridge, ipcRenderer } from 'electron';
import { IPC_CHANNELS, type ApexDesktopBridge, type DesktopInfo } from '../shared/bridge';

const apexDesktop: ApexDesktopBridge = {
  getInfo: (): Promise<DesktopInfo> => ipcRenderer.invoke(IPC_CHANNELS.getInfo),
  retryLoad: (): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.retryLoad),
};

contextBridge.exposeInMainWorld('apexDesktop', Object.freeze(apexDesktop));

import type { IpcMainInvokeEvent } from 'electron';
import { IPC_CHANNELS, type DesktopInfo } from '../shared/bridge';
import type { ChannelConfig } from './channel';

export function isAllowedIpcSender(
  senderUrl: string | undefined,
  config: ChannelConfig,
  loadFailedFileUrl: string
): boolean {
  if (!senderUrl) return false;
  if (senderUrl === loadFailedFileUrl) return true;

  try {
    const parsedSender = new URL(senderUrl);
    const parsedBaked = new URL(config.origin);
    return parsedSender.origin === parsedBaked.origin;
  } catch {
    return false;
  }
}

export function registerIpcHandlers(
  ipcMain: Electron.IpcMain,
  config: ChannelConfig,
  appVersion: string,
  loadFailedFileUrl: string,
  onRetryLoad: () => void
): void {
  const originHost = new URL(config.origin).host;

  ipcMain.handle(IPC_CHANNELS.getInfo, (event: IpcMainInvokeEvent): DesktopInfo => {
    const senderUrl = event.senderFrame?.url;
    if (!isAllowedIpcSender(senderUrl, config, loadFailedFileUrl)) {
      throw new Error('IPC sender origin is not allowed');
    }
    return {
      channel: config.channel,
      appVersion,
      originHost,
    };
  });

  ipcMain.handle(IPC_CHANNELS.retryLoad, (event: IpcMainInvokeEvent): void => {
    const senderUrl = event.senderFrame?.url;
    if (!isAllowedIpcSender(senderUrl, config, loadFailedFileUrl)) {
      throw new Error('IPC sender origin is not allowed');
    }
    onRetryLoad();
  });
}

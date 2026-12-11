import path from 'node:path';
import { app, BrowserWindow, ipcMain } from 'electron';
import { getChannelConfig } from './channel';
import { registerIpcHandlers } from './ipc';
import { APEX_PROTOCOL_SCHEME, hasApexProtocolArg } from './protocol';
import { createMainWindow, focusMainWindow, getLoadFailedFileUrl } from './window';

const config = getChannelConfig();
const loadFailedFileUrl = getLoadFailedFileUrl();

let mainWindow: BrowserWindow | null = null;

function registerProtocolForDev(): void {
  if (app.isPackaged) return;
  if (process.defaultApp && process.argv.length >= 2) {
    app.setAsDefaultProtocolClient(APEX_PROTOCOL_SCHEME, process.execPath, [
      path.resolve(process.argv[1]),
    ]);
  } else {
    app.setAsDefaultProtocolClient(APEX_PROTOCOL_SCHEME);
  }
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, commandLine) => {
    const triggeredByProtocol = hasApexProtocolArg(commandLine);
    console.log(
      `[apex-desktop] channel=${config.channel} event=second-instance result=${triggeredByProtocol ? 'apex-link' : 'focus'}`
    );
    if (mainWindow) {
      focusMainWindow(mainWindow, config, loadFailedFileUrl);
    }
  });

  void app.whenReady().then(() => {
    registerProtocolForDev();

    registerIpcHandlers(ipcMain, config, app.getVersion(), loadFailedFileUrl, () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        void mainWindow.loadURL(config.origin);
      }
    });

    if (hasApexProtocolArg(process.argv)) {
      console.log(`[apex-desktop] channel=${config.channel} event=cold-launch result=apex-link`);
    }

    mainWindow = createMainWindow(config);
    mainWindow.on('closed', () => {
      mainWindow = null;
    });
  });

  app.on('window-all-closed', () => {
    app.quit();
  });
}

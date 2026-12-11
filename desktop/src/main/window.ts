import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { BrowserWindow, session, shell } from 'electron';
import type { ChannelConfig } from './channel';
import { decideNavigation } from './navigationPolicy';

const ERR_ABORTED = -3;

export function getLoadFailedPath(): string {
  return path.resolve(__dirname, '..', '..', 'static', 'load-failed.html');
}

export function getLoadFailedFileUrl(): string {
  return pathToFileURL(getLoadFailedPath()).toString();
}

export function sanitizeUserAgent(rawUserAgent: string): string {
  return rawUserAgent.replace(/\s*Electron\/[^\s]+/g, '').replace(/\s{2,}/g, ' ').trim();
}

function logEvent(channel: string, eventName: string, result: string): void {
  console.log(`[apex-desktop] channel=${channel} event=${eventName} result=${result}`);
}

export function focusMainWindow(
  win: BrowserWindow,
  config: ChannelConfig,
  loadFailedFileUrl: string
): void {
  if (win.isDestroyed()) return;
  if (win.isMinimized()) {
    win.restore();
  }
  win.show();
  win.focus();

  const currentUrl = win.webContents.getURL();
  if (!currentUrl || currentUrl === 'about:blank' || currentUrl === loadFailedFileUrl) {
    void win.loadURL(config.origin);
  }
}

export function createMainWindow(config: ChannelConfig): BrowserWindow {
  const loadFailedPath = getLoadFailedPath();
  const loadFailedFileUrl = getLoadFailedFileUrl();
  const preloadPath = path.resolve(__dirname, '..', 'preload', 'index.js');

  const partitionSession = session.fromPartition(config.partition);
  partitionSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    const allowed = permission === 'clipboard-sanitized-write';
    logEvent(config.channel, 'permission-request', allowed ? 'allow' : 'deny');
    callback(allowed);
  });

  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    show: false,
    title: config.windowTitle,
    backgroundColor: '#f5f6f8',
    webPreferences: {
      partition: config.partition,
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });

  const cleanUa = sanitizeUserAgent(win.webContents.getUserAgent());
  win.webContents.setUserAgent(cleanUa);

  win.once('ready-to-show', () => {
    win.show();
    logEvent(config.channel, 'ready-to-show', 'shown');
  });

  const handleNavigation = (event: Electron.Event, targetUrl: string, eventName: string): void => {
    if (targetUrl === loadFailedFileUrl) {
      return;
    }
    const decision = decideNavigation(targetUrl, config);
    if (decision === 'allow') {
      return;
    }
    event.preventDefault();
    if (decision === 'external') {
      logEvent(config.channel, eventName, 'external');
      void shell.openExternal(targetUrl);
    } else {
      logEvent(config.channel, eventName, 'deny');
    }
  };

  win.webContents.on('will-navigate', (event, url) => {
    handleNavigation(event, url, 'will-navigate');
  });

  win.webContents.on('will-redirect', (event, url) => {
    handleNavigation(event, url, 'will-redirect');
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    const decision = decideNavigation(url, config);
    if (decision === 'external') {
      logEvent(config.channel, 'window-open', 'external');
      void shell.openExternal(url);
    } else if (decision === 'allow') {
      logEvent(config.channel, 'window-open', 'allow-in-same-window');
      void win.loadURL(url);
    } else {
      logEvent(config.channel, 'window-open', 'deny');
    }
    return { action: 'deny' };
  });

  win.webContents.on('did-fail-load', (_event, errorCode, _errorDescription, _validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === ERR_ABORTED) {
      return;
    }
    logEvent(config.channel, 'did-fail-load', `error_${errorCode}`);
    void win.loadFile(loadFailedPath);
  });

  void win.loadURL(config.origin);

  return win;
}

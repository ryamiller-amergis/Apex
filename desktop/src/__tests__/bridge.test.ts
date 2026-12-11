import { CHANNEL_CONFIGS } from '../main/channel';
import { isAllowedIpcSender } from '../main/ipc';
import { BRIDGE_METHOD_NAMES, IPC_CHANNELS } from '../shared/bridge';

describe('bridge and IPC sender validation (VT-08)', () => {
  const prod = CHANNEL_CONFIGS.prod;
  const loadFailedFileUrl = 'file:///C:/app/static/load-failed.html';

  it('declares only the allow-listed bridge methods and channels', () => {
    expect(BRIDGE_METHOD_NAMES).toEqual(['getInfo', 'retryLoad']);
    expect(Object.values(IPC_CHANNELS)).toEqual(['desktop:getInfo', 'desktop:retryLoad']);
  });

  it('allows IPC from the baked origin and packaged load-failed.html only', () => {
    expect(isAllowedIpcSender('https://apex.amergis.com/home', prod, loadFailedFileUrl)).toBe(true);
    expect(isAllowedIpcSender(loadFailedFileUrl, prod, loadFailedFileUrl)).toBe(true);
  });

  it('rejects IPC from foreign origins, Entra hosts, and other file URLs', () => {
    expect(isAllowedIpcSender('https://foreign.test/', prod, loadFailedFileUrl)).toBe(false);
    expect(isAllowedIpcSender('https://login.microsoftonline.com/', prod, loadFailedFileUrl)).toBe(false);
    expect(isAllowedIpcSender('file:///C:/other.html', prod, loadFailedFileUrl)).toBe(false);
    expect(isAllowedIpcSender(undefined, prod, loadFailedFileUrl)).toBe(false);
  });
});

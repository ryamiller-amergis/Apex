export type DesktopChannelName = 'dev' | 'staging' | 'prod';

export interface DesktopInfo {
  channel: DesktopChannelName;
  appVersion: string;
  originHost: string;
}

export const IPC_CHANNELS = {
  getInfo: 'desktop:getInfo',
  retryLoad: 'desktop:retryLoad',
} as const;

export type IpcChannelMap = {
  [IPC_CHANNELS.getInfo]: {
    request: void;
    response: DesktopInfo;
  };
  [IPC_CHANNELS.retryLoad]: {
    request: void;
    response: void;
  };
};

export interface ApexDesktopBridge {
  getInfo: () => Promise<DesktopInfo>;
  retryLoad: () => Promise<void>;
}

export const BRIDGE_METHOD_NAMES = ['getInfo', 'retryLoad'] as const;

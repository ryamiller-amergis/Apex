import type { DesktopChannelName } from '../shared/bridge';

export interface ChannelConfig {
  readonly channel: DesktopChannelName;
  readonly origin: string;
  readonly windowTitle: string;
  readonly partition: string;
  readonly authHosts: readonly string[];
}

const ENTRA_AUTH_HOSTS: readonly string[] = Object.freeze([
  'login.microsoftonline.com',
  'login.live.com',
  'aadcdn.msauth.net',
  'aadcdn.msftauth.net',
]);

export const CHANNEL_CONFIGS: Readonly<Record<DesktopChannelName, ChannelConfig>> = Object.freeze({
  dev: Object.freeze({
    channel: 'dev',
    origin: 'http://localhost:3000',
    windowTitle: 'Apex (dev)',
    partition: 'persist:apex-dev',
    authHosts: ENTRA_AUTH_HOSTS,
  }),
  staging: Object.freeze({
    channel: 'staging',
    origin: 'https://app-apex-prd-staging.azurewebsites.net',
    windowTitle: 'Apex (staging)',
    partition: 'persist:apex-staging',
    authHosts: ENTRA_AUTH_HOSTS,
  }),
  prod: Object.freeze({
    channel: 'prod',
    origin: 'https://apex.amergis.com',
    windowTitle: 'Apex',
    partition: 'persist:apex-prod',
    authHosts: ENTRA_AUTH_HOSTS,
  }),
});

/**
 * Replaced at build time by scripts/build-channel.mjs with 'dev' | 'staging' | 'prod'.
 * Never reads environment variables, CLI flags, or config files at runtime.
 */
const BAKED_CHANNEL_TOKEN: string = '__APEX_CHANNEL__';

export function resolveChannelName(token: string = BAKED_CHANNEL_TOKEN): DesktopChannelName {
  if (token === 'dev' || token === 'staging' || token === 'prod') {
    return token;
  }
  return 'dev';
}

export function getChannelConfig(channel: DesktopChannelName = resolveChannelName()): ChannelConfig {
  return CHANNEL_CONFIGS[channel];
}

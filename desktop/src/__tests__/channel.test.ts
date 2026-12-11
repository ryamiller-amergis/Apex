import { CHANNEL_CONFIGS, getChannelConfig, resolveChannelName } from '../main/channel';

describe('channel config (VT-07)', () => {
  it('yields exactly one origin and partition per channel', () => {
    expect(CHANNEL_CONFIGS.dev.origin).toBe('http://localhost:3000');
    expect(CHANNEL_CONFIGS.dev.partition).toBe('persist:apex-dev');
    expect(CHANNEL_CONFIGS.dev.windowTitle).toContain('dev');

    expect(CHANNEL_CONFIGS.staging.origin).toBe('https://app-apex-prd-staging.azurewebsites.net');
    expect(CHANNEL_CONFIGS.staging.partition).toBe('persist:apex-staging');
    expect(CHANNEL_CONFIGS.staging.windowTitle).toContain('staging');

    expect(CHANNEL_CONFIGS.prod.origin).toBe('https://apex.amergis.com');
    expect(CHANNEL_CONFIGS.prod.partition).toBe('persist:apex-prod');
    expect(CHANNEL_CONFIGS.prod.windowTitle).toBe('Apex');
  });

  it('ignores environment variables and argv when resolving channel config', () => {
    const prev = process.env.APEX_ORIGIN;
    process.env.APEX_ORIGIN = 'https://evil.test';
    try {
      expect(getChannelConfig('prod').origin).toBe('https://apex.amergis.com');
      expect(resolveChannelName('prod')).toBe('prod');
      expect(resolveChannelName('staging')).toBe('staging');
      expect(resolveChannelName('dev')).toBe('dev');
      expect(resolveChannelName('unknown')).toBe('dev');
    } finally {
      if (prev === undefined) {
        delete process.env.APEX_ORIGIN;
      } else {
        process.env.APEX_ORIGIN = prev;
      }
    }
  });
});

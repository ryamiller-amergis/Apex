import { hasApexProtocolArg } from '../main/protocol';

describe('protocol.hasApexProtocolArg (VT-12)', () => {
  it('detects apex:// links regardless of payload and does not return payload data', () => {
    expect(hasApexProtocolArg(['apex.exe', 'apex://open'])).toBe(true);
    expect(
      hasApexProtocolArg(['apex.exe', 'apex://open/../../x?next=https://foreign.test#frag'])
    ).toBe(true);
    expect(hasApexProtocolArg(['apex.exe', 'apex://file:///C:/x'])).toBe(true);
  });

  it('ignores non-apex arguments', () => {
    expect(hasApexProtocolArg(['apex.exe', '--flag', 'https://apex.amergis.com'])).toBe(false);
    expect(hasApexProtocolArg([])).toBe(false);
  });
});

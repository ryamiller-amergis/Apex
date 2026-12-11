import { CHANNEL_CONFIGS } from '../main/channel';
import { decideNavigation } from '../main/navigationPolicy';

describe('navigationPolicy.decideNavigation (VT-05)', () => {
  const prod = CHANNEL_CONFIGS.prod;

  it('allows exact baked origin and paths on it', () => {
    expect(decideNavigation('https://apex.amergis.com/', prod)).toBe('allow');
    expect(decideNavigation('https://apex.amergis.com/auth/login?returnTo=%2Fhome', prod)).toBe('allow');
  });

  it('allows Entra auth hosts over https', () => {
    expect(decideNavigation('https://login.microsoftonline.com/tenant/oauth2/v2.0/authorize', prod)).toBe('allow');
    expect(decideNavigation('https://login.live.com/login.srf', prod)).toBe('allow');
    expect(decideNavigation('https://aadcdn.msauth.net/shared/1.0/content/js/app.js', prod)).toBe('allow');
    expect(decideNavigation('https://aadcdn.msftauth.net/shared/1.0/content/js/app.js', prod)).toBe('allow');
  });

  it('routes foreign https URLs and lookalike hosts to external', () => {
    expect(decideNavigation('https://foreign.test/page', prod)).toBe('external');
    expect(decideNavigation('https://apex.amergis.com.evil.test/', prod)).toBe('external');
    expect(decideNavigation('https://apex.amergis.com@evil.test/', prod)).toBe('external');
    expect(decideNavigation('https://login.microsoftonline.com.evil.test/', prod)).toBe('external');
  });

  it('denies non-https schemes including javascript, file, data, and http for non-baked origins', () => {
    expect(decideNavigation('javascript:alert(1)', prod)).toBe('deny');
    expect(decideNavigation('file:///C:/Windows/win.ini', prod)).toBe('deny');
    expect(decideNavigation('data:text/html,<script>alert(1)</script>', prod)).toBe('deny');
    expect(decideNavigation('http://login.microsoftonline.com/', prod)).toBe('deny');
    expect(decideNavigation('not a valid url', prod)).toBe('deny');
  });

  it('allows http localhost baked origin on dev channel only', () => {
    expect(decideNavigation('http://localhost:3000/home', CHANNEL_CONFIGS.dev)).toBe('allow');
    expect(decideNavigation('http://localhost:3000/home', prod)).toBe('deny');
  });
});

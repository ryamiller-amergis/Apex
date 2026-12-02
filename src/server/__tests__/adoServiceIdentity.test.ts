import {
  adoCommentAuthor,
  adoServiceIdentity,
  clearAdoServiceIdentityCache,
  isSameAdoIdentity,
} from '../services/adoServiceIdentity';

const SERVICE = { id: 'svc-guid', account: 'apex-bot@example.com', displayName: 'Apex Bot' };

describe('adoCommentAuthor', () => {
  it('reads an identity object on revisedBy', () => {
    expect(adoCommentAuthor({ revisedBy: { id: 'u-1', uniqueName: 'ada@example.com', displayName: 'Ada' } }, {}))
      .toEqual({ id: 'u-1', account: 'ada@example.com', displayName: 'Ada' });
  });

  it('reads the text form of System.ChangedBy', () => {
    expect(adoCommentAuthor({}, { 'System.ChangedBy': 'Ada Lovelace <ada@example.com>' }))
      .toEqual({ id: null, account: 'ada@example.com', displayName: 'Ada Lovelace' });
  });

  it('falls back to System.ChangedBy when revisedBy names no id or account', () => {
    expect(adoCommentAuthor({ revisedBy: { displayName: 'Ada' } }, { 'System.ChangedBy': 'Ada Lovelace <ada@example.com>' }))
      .toEqual({ id: null, account: 'ada@example.com', displayName: 'Ada Lovelace' });
  });

  it('keeps a display name when no candidate names an id or account', () => {
    expect(adoCommentAuthor({ revisedBy: { displayName: 'Ada' } }, {}))
      .toEqual({ id: null, account: null, displayName: 'Ada' });
  });

  it('returns nothing it cannot read', () => {
    expect(adoCommentAuthor({}, {})).toEqual({ id: null, account: null, displayName: null });
  });
});

describe('isSameAdoIdentity', () => {
  it('matches on id or account, ignoring case', () => {
    expect(isSameAdoIdentity({ id: 'SVC-GUID', account: null, displayName: null }, SERVICE)).toBe(true);
    expect(isSameAdoIdentity({ id: null, account: 'Apex-Bot@Example.com', displayName: null }, SERVICE)).toBe(true);
  });

  it('does not match on display name alone', () => {
    expect(isSameAdoIdentity({ id: null, account: null, displayName: 'Apex Bot' }, SERVICE)).toBe(false);
  });

  it('does not match a person', () => {
    expect(isSameAdoIdentity({ id: 'u-1', account: 'ada@example.com', displayName: 'Ada' }, SERVICE)).toBe(false);
  });
});

describe('adoServiceIdentity', () => {
  const originalFetch = global.fetch;
  const env = { ...process.env };

  beforeEach(() => {
    clearAdoServiceIdentityCache();
    process.env.ADO_ORG = 'https://dev.azure.com/org/';
    process.env.ADO_PAT = 'pat';
  });

  afterEach(() => {
    global.fetch = originalFetch;
    process.env = { ...env };
  });

  it('reads the identity once and caches it', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        authenticatedUser: {
          id: 'svc-guid',
          providerDisplayName: 'Apex Bot',
          properties: { Account: { $value: 'apex-bot@example.com' } },
        },
      }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(adoServiceIdentity(1_000)).resolves.toEqual(SERVICE);
    await adoServiceIdentity(2_000);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('https://dev.azure.com/org/_apis/connectionData');
  });

  it('throws when Azure DevOps refuses', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 401 }) as unknown as typeof fetch;
    await expect(adoServiceIdentity()).rejects.toThrow('HTTP 401');
  });
});

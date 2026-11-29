/**
 * The Azure DevOps identity behind ADO_PAT, and whether a comment author is that identity.
 *
 * Comments a Playbook posts come from this identity. A comment trigger skips them, so a run that
 * comments on its own work item does not start another run.
 */
const CACHE_MS = 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 10_000;

export interface AdoIdentity {
  id: string | null;
  account: string | null;
  displayName: string | null;
}

let cached: { identity: AdoIdentity; at: number } | null = null;

/** Test seam. */
export function clearAdoServiceIdentityCache(): void {
  cached = null;
}

export async function adoServiceIdentity(now = Date.now()): Promise<AdoIdentity> {
  if (cached && now - cached.at < CACHE_MS) return cached.identity;
  const organizationUrl = (process.env.ADO_ORG ?? '').trim().replace(/\/+$/, '');
  const pat = (process.env.ADO_PAT ?? '').trim();
  if (!organizationUrl || !pat) {
    throw new Error('Azure DevOps is not configured on this server (ADO_ORG and ADO_PAT).');
  }
  const response = await fetch(`${organizationUrl}/_apis/connectionData`, {
    headers: {
      Authorization: `Basic ${Buffer.from(`:${pat}`).toString('base64')}`,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Azure DevOps did not return the service account identity (HTTP ${response.status}).`);
  }
  const body = await response.json() as {
    authenticatedUser?: {
      id?: unknown;
      providerDisplayName?: unknown;
      properties?: { Account?: { $value?: unknown } };
    };
  };
  const user = body.authenticatedUser ?? {};
  const identity: AdoIdentity = {
    id: text(user.id),
    account: text(user.properties?.Account?.$value),
    displayName: text(user.providerDisplayName),
  };
  if (!identity.id && !identity.account) {
    throw new Error('Azure DevOps returned no identity for the service account.');
  }
  cached = { identity, at: now };
  return identity;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * A comment author from a service hook. `System.ChangedBy` is either an identity object or text
 * such as `Ada Lovelace <ada@example.com>`.
 */
export function adoCommentAuthor(resource: Record<string, unknown>, fields: Record<string, unknown>): AdoIdentity {
  let displayName: string | null = null;
  for (const candidate of [resource.revisedBy, fields['System.ChangedBy']]) {
    const author = identityFrom(candidate);
    if (author.id || author.account) return { ...author, displayName: author.displayName ?? displayName };
    displayName ??= author.displayName;
  }
  return { id: null, account: null, displayName };
}

function identityFrom(candidate: unknown): AdoIdentity {
  if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
    const value = candidate as Record<string, unknown>;
    const fromName = typeof value.name === 'string' ? angleAccount(value.name) : null;
    return {
      id: text(value.id),
      account: text(value.uniqueName) ?? fromName,
      displayName: text(value.displayName),
    };
  }
  if (typeof candidate === 'string' && candidate.trim()) {
    return {
      id: null,
      account: angleAccount(candidate),
      displayName: candidate.replace(/<[^>]*>/, '').trim() || null,
    };
  }
  return { id: null, account: null, displayName: null };
}

function angleAccount(value: string): string | null {
  return text(/<([^>]+)>/.exec(value)?.[1]);
}

/** Matches on id or account. A display name alone is not proof, because two people can share one. */
export function isSameAdoIdentity(author: AdoIdentity, service: AdoIdentity): boolean {
  if (author.id && service.id && author.id.toLowerCase() === service.id.toLowerCase()) return true;
  return Boolean(
    author.account && service.account && author.account.toLowerCase() === service.account.toLowerCase(),
  );
}

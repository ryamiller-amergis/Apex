import { RateLimitError } from '@cursor/sdk';
import type { AdapterClassifiedError } from './types';

const MAX_CAUSE_DEPTH = 6;
const MAX_SERVER_NAME_LENGTH = 128;
const MAX_POLICY_REASON_LENGTH = 160;

const BLOCKED_MCP_DETAIL =
  'This MCP server is blocked by team policy. Ask an admin.';
const RATE_LIMITED_FALLBACK_DETAIL =
  'The AI service is busy. Try again shortly.';

const URL_OR_SECRET_RE =
  /[a-z][a-z0-9+.-]*:\/\/|\?[^?\s]+=|\bBearer\s+\S+|(?:password|passwd|token|secret|credential|api[_-]?key)\s*[=:]/i;

interface ErrorCandidate {
  name?: unknown;
  cause?: unknown;
  retryAfterMs?: unknown;
  rateLimit?: unknown;
  servers?: unknown;
  serverName?: unknown;
  reason?: unknown;
}

function collectErrorChain(error: unknown): ErrorCandidate[] {
  const chain: ErrorCandidate[] = [];
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (
    current &&
    typeof current === 'object' &&
    !seen.has(current) &&
    chain.length < MAX_CAUSE_DEPTH
  ) {
    seen.add(current);
    const candidate = current as ErrorCandidate;
    chain.push(candidate);
    current = candidate.cause;
  }
  return chain;
}

function isRateLimitCandidate(candidate: ErrorCandidate): boolean {
  if (typeof RateLimitError === 'function' && candidate instanceof RateLimitError) {
    return true;
  }
  return candidate.name === 'RateLimitError';
}

function computeRetryAfterSeconds(
  candidate: ErrorCandidate,
  nowMs: number,
): number | undefined {
  if (
    typeof candidate.retryAfterMs === 'number' &&
    Number.isFinite(candidate.retryAfterMs) &&
    candidate.retryAfterMs > 0
  ) {
    return Math.max(1, Math.ceil(candidate.retryAfterMs / 1000));
  }
  if (candidate.rateLimit && typeof candidate.rateLimit === 'object') {
    const reset = (candidate.rateLimit as { reset?: unknown }).reset;
    if (
      typeof reset === 'number' &&
      Number.isFinite(reset) &&
      reset * 1000 > nowMs
    ) {
      return Math.max(1, Math.ceil((reset * 1000 - nowMs) / 1000));
    }
  }
  return undefined;
}

function sanitizeServerName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.includes('?') || URL_OR_SECRET_RE.test(trimmed)) return null;
  return trimmed.slice(0, MAX_SERVER_NAME_LENGTH);
}

function sanitizePolicyReason(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const collapsed = value.replace(/\s+/g, ' ').trim();
  if (!collapsed) return null;
  if (URL_OR_SECRET_RE.test(collapsed)) return null;
  return collapsed.slice(0, MAX_POLICY_REASON_LENGTH);
}

function classifyBlockedMcpCandidate(
  candidate: ErrorCandidate,
): AdapterClassifiedError {
  const serverNames: string[] = [];
  const seenNames = new Set<string>();
  const reasons: string[] = [];
  const seenReasons = new Set<string>();

  const addName = (raw: unknown): void => {
    const clean = sanitizeServerName(raw);
    if (clean && !seenNames.has(clean)) {
      seenNames.add(clean);
      serverNames.push(clean);
    }
  };
  const addReason = (raw: unknown): void => {
    const clean = sanitizePolicyReason(raw);
    if (clean && !seenReasons.has(clean)) {
      seenReasons.add(clean);
      reasons.push(clean);
    }
  };

  if (Array.isArray(candidate.servers)) {
    for (const entry of candidate.servers) {
      if (!entry || typeof entry !== 'object') continue;
      const record = entry as {
        name?: unknown;
        reason?: unknown;
        message?: unknown;
      };
      addName(record.name);
      if (record.reason !== undefined) {
        addReason(record.reason);
      } else if (record.message !== undefined) {
        addReason(record.message);
      }
    }
  }

  addName(candidate.serverName);
  addReason(candidate.reason);

  return {
    kind: 'mcp_server_blocked',
    failureCategory: 'mcp_server_blocked',
    detail: BLOCKED_MCP_DETAIL,
    blockedServerNames: serverNames,
    policyReason: reasons.length > 0 ? reasons.join('; ') : 'team_policy',
  };
}

/**
 * Classifies structured Cursor SDK errors inside the adapter boundary so
 * callers (V2 actor host / workers) never import `@cursor/sdk` directly.
 */
export function classifyAdapterError(
  error: unknown,
  nowMs: number = Date.now(),
): AdapterClassifiedError | null {
  for (const candidate of collectErrorChain(error)) {
    if (isRateLimitCandidate(candidate)) {
      const retryAfterSeconds = computeRetryAfterSeconds(candidate, nowMs);
      const detail =
        retryAfterSeconds !== undefined
          ? `The AI service is busy. Try again in ${retryAfterSeconds} ${retryAfterSeconds === 1 ? 'second' : 'seconds'}.`
          : RATE_LIMITED_FALLBACK_DETAIL;
      return {
        kind: 'rate_limited',
        failureCategory: 'rate_limited',
        ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
        detail,
      };
    }

    if (
      candidate.name === 'InlineMcpServersBlockedError' ||
      candidate.name === 'McpServerBlockedError'
    ) {
      return classifyBlockedMcpCandidate(candidate);
    }
  }
  return null;
}

export const APEX_PROTOCOL_SCHEME = 'apex';

/**
 * Checks whether an argv array contains an apex:// link.
 * All path, query, and fragment payloads are intentionally ignored in Wave 1.
 */
export function hasApexProtocolArg(argv: readonly string[]): boolean {
  for (const arg of argv) {
    if (typeof arg !== 'string') continue;
    const trimmed = arg.trim();
    if (!trimmed.toLowerCase().startsWith(`${APEX_PROTOCOL_SCHEME}://`)) {
      continue;
    }
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === `${APEX_PROTOCOL_SCHEME}:`) {
        return true;
      }
    } catch {
      // Ignore malformed URIs silently.
    }
  }
  return false;
}

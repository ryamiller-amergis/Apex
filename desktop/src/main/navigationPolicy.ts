import type { ChannelConfig } from './channel';

export type NavigationDecision = 'allow' | 'external' | 'deny';

/**
 * Pure navigation policy. Compares exact URL.origin against the baked channel origin
 * and exact hostname against the Entra auth host allow-list (https only).
 */
export function decideNavigation(rawUrl: string, config: ChannelConfig): NavigationDecision {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return 'deny';
  }

  let bakedOrigin: string;
  try {
    bakedOrigin = new URL(config.origin).origin;
  } catch {
    return 'deny';
  }

  if (parsed.origin === bakedOrigin) {
    return 'allow';
  }

  if (parsed.protocol === 'https:') {
    const hostname = parsed.hostname.toLowerCase();
    const isAllowedAuthHost = config.authHosts.some(
      (allowedHost) => allowedHost.toLowerCase() === hostname
    );
    if (isAllowedAuthHost) {
      return 'allow';
    }
    return 'external';
  }

  return 'deny';
}

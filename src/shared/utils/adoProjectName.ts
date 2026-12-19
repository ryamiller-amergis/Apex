/**
 * Azure DevOps project name rules, shared by the provisioning dialog and the server.
 * Source: Azure DevOps naming restrictions for projects.
 */

const MAX_LENGTH = 64;
const FORBIDDEN = /[\\/:*?"'<>|;#$*{},+=[\]%&@!^~`]/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const RESERVED = new Set([
  'app_browsers', 'app_code', 'app_data', 'app_globalresources', 'app_localresources', 'app_themes',
  'app_webresources', 'bin', 'web.config', 'aux', 'com1', 'com2', 'com3', 'com4', 'com5', 'com6',
  'com7', 'com8', 'com9', 'con', 'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8',
  'lpt9', 'nul', 'prn', 'server', 'signalr', 'defaultcollection', 'web', 'remote',
]);

/** Returns an error message, or null when the name is valid. */
export function adoProjectNameError(name: string): string | null {
  if (name.trim().length === 0) return 'Enter a project name.';
  if (name !== name.trim()) return 'The project name cannot start or end with a space.';
  if (name.length > MAX_LENGTH) return `The project name must be ${MAX_LENGTH} characters or fewer.`;
  if (CONTROL.test(name) || FORBIDDEN.test(name)) return 'The project name has a character Azure DevOps does not allow.';
  if (name.startsWith('_') || name.startsWith('.') || name.endsWith('.')) {
    return 'The project name cannot start with _ or . and cannot end with .';
  }
  if (RESERVED.has(name.toLowerCase())) return 'That project name is reserved by Azure DevOps.';
  return null;
}

/** A valid name made from the request title. */
export function suggestAdoProjectName(title: string): string {
  const cleaned = title
    .replace(new RegExp(FORBIDDEN.source, 'g'), ' ')
    .replace(new RegExp(CONTROL.source, 'g'), ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[_.]+/, '')
    .slice(0, MAX_LENGTH)
    .trim()
    .replace(/\.+$/, '');
  if (cleaned.length === 0 || RESERVED.has(cleaned.toLowerCase())) return 'New product request';
  return cleaned;
}

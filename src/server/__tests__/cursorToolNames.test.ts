import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  SDK_TOOL_NAMES,
  isSdkToolName,
  type SdkToolName,
} from '../services/cursorToolNames';

const repoRoot = path.resolve(__dirname, '../../..');

function extractSdkToolNamesFromInstalledOptions(): string[] {
  const optionsDtsPath = path.join(
    repoRoot,
    'node_modules',
    '@cursor',
    'sdk',
    'dist',
    'esm',
    'options.d.ts',
  );
  const content = readFileSync(optionsDtsPath, 'utf8');
  const match = content.match(/export type ToolName\s*=\s*([^;]+);/);
  if (!match) {
    throw new Error('Could not find ToolName union in @cursor/sdk options.d.ts');
  }
  const names: string[] = [];
  for (const literal of match[1].matchAll(/"([A-Za-z0-9_]+)"/g)) {
    names.push(literal[1]);
  }
  return names;
}

describe('cursorToolNames (FEAT-002 S2 / VT-14)', () => {
  it('VT-14: SDK_TOOL_NAMES matches the exact ToolName union exported by installed @cursor/sdk@1.5.3', () => {
    const installedNames = extractSdkToolNamesFromInstalledOptions();
    expect(installedNames.length).toBeGreaterThan(0);
    expect([...SDK_TOOL_NAMES]).toEqual(installedNames);
  });

  it('VT-14: isSdkToolName accepts exact SDK tool names including camelCase semSearch', () => {
    const valid: readonly SdkToolName[] = [
      'shell',
      'read',
      'edit',
      'grep',
      'glob',
      'ls',
      'task',
      'mcp',
      'webSearch',
      'webFetch',
      'semSearch',
    ];
    for (const tool of valid) {
      expect(isSdkToolName(tool)).toBe(true);
    }
  });

  it('VT-14: isSdkToolName rejects PascalCase, raw proto names, unknown names, and non-strings', () => {
    for (const invalid of [
      'Shell',
      'Read',
      'Grep',
      'Glob',
      'LS',
      'SemanticSearch',
      'web_search_tool_call',
      'bash',
      'unknown-tool',
      '',
      ' shell ',
      null,
      undefined,
      42,
    ]) {
      expect(isSdkToolName(invalid)).toBe(false);
    }
  });
});

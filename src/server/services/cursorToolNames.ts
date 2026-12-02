/**
 * SDK-free registry of Cursor SDK public built-in tool names (`ToolName` in
 * `@cursor/sdk/dist/esm/options.d.ts`).
 *
 * Kept separate from `@cursor/sdk` so App Service admission code (`areaProfiles.ts`)
 * can validate tool names without importing `@cursor/sdk` into the admission graph.
 * `src/server/__tests__/cursorToolNames.test.ts` verifies this list stays in exact
 * lockstep with the installed `@cursor/sdk` declaration.
 */
export const SDK_TOOL_NAMES = [
  'shell',
  'read',
  'edit',
  'grep',
  'glob',
  'ls',
  'task',
  'mcp',
  'webSearch',
  'delete',
  'readLints',
  'webFetch',
  'semSearch',
  'updateTodos',
  'readTodos',
  'askQuestion',
  'await',
  'generateImage',
  'applyAgentDiff',
] as const;

export type SdkToolName = (typeof SDK_TOOL_NAMES)[number];

const SDK_TOOL_NAME_SET: ReadonlySet<string> = new Set(SDK_TOOL_NAMES);

export function isSdkToolName(value: unknown): value is SdkToolName {
  return typeof value === 'string' && SDK_TOOL_NAME_SET.has(value);
}

# Cursor SDK 1.5.3 upgrade notes

Recorded during the FEAT-003 upgrade from `@cursor/sdk` `1.4.0` to `1.5.3`. Facts below were verified directly against the installed `@cursor/sdk@1.5.3` package and offline Jest smoke runs. See `design-docs/cursor-sdk-1-4-watch-items.md` for the prior `1.0.37` -> `1.4.0` record.

## Confirmed 1.5.3 API and runtime facts

| Item | Verified result on `1.5.3` |
|------|----------------------------|
| Package pin | `package.json`, `package-lock.json`, and `node_modules/@cursor/sdk` resolve to `1.5.3` (upgraded from `1.4.0`). |
| Exact `ToolName` union | `"shell" \| "read" \| "edit" \| "grep" \| "glob" \| "ls" \| "task" \| "mcp" \| "webSearch" \| "delete" \| "readLints" \| "webFetch" \| "semSearch" \| "updateTodos" \| "readTodos" \| "askQuestion" \| "await" \| "generateImage" \| "applyAgentDiff"` (plus open `(string & {})` in `options.d.ts`). Names are case-sensitive; note camelCase `semSearch`, `webSearch`, `webFetch`, `readLints`, `updateTodos`, `readTodos`, `askQuestion`, `generateImage`, and `applyAgentDiff`. |
| Blocked MCP error names | `InlineMcpServersBlockedError` (`servers: Array<{ name, reason, message }>`) and `McpServerBlockedError` (`serverName`, `reason`). Present in the bundled local runtime (`dist/cjs/931.js`), not re-exported from the top-level package index. |
| `RateLimitError` | Carries `retryAfterMs?: number` and `rateLimit?: { limit?: number; remaining?: number; reset?: number }`, where `reset` is Unix epoch **seconds**. |
| Stall detector timing | Default `failTimeoutMs = 30_000 ms` (30s; minimum 20s outside tests; stall retry budget `180_000 ms`). 30s is below Apex's 45s default first-event deadline, leaving 15s of headroom for the FEAT-001 timeout default. |
| Connection state callback | `LocalAgentOptions.onConnectionStateChange` and `LocalSendOptions.onConnectionStateChange` receive `SDKConnectionState`: `{ state: 'connected' } \| { state: 'reconnecting'; attempt: number; trigger?: SDKReconnectTrigger }`. |
| Deep type paths | `dist/cjs/agent.d.ts` and `dist/cjs/options.d.ts` remain present in `1.5.3`, so the existing `import type` lines in `chatAgentService.ts` and `askApexService.ts` continue to compile unchanged. |

## Direct `@cursor/sdk` caller smoke pass (S5 / TBI-013)

All 8 legacy chat and non-chat direct `@cursor/sdk` importers were verified on `@cursor/sdk@1.5.3` with zero behavior changes to their source files.

| # | Direct importer | Verification suite(s) | Result on `1.5.3` | Notes |
|---|-----------------|-----------------------|-------------------|-------|
| 1 | `src/server/services/chatAgentService.ts` | `chatAgentService.test.ts`, `cursorSdk153LegacySmoke.test.ts` | PASS | Compiles and passes existing unit suite; deep type paths (`agent.d.ts`, `options.d.ts`) and `Agent` / `CursorAgentError` exports verified. |
| 2 | `src/server/services/askApexService.ts` | `askApexService.test.ts`, `cursorSdk153LegacySmoke.test.ts` | PASS | Compiles and passes existing unit suite; deep type paths and `Agent` export verified. |
| 3 | `src/server/services/modelsService.ts` | `modelsService.test.ts`, `cursorSdk153LegacySmoke.test.ts` | PASS | Compiles and passes existing unit suite (`Agent`, `Cursor` catalog and probe paths). |
| 4 | `src/server/services/cursorCloudAgentClient.ts` | `cursorCloudAgentClient.test.ts`, `cursorSdk153LegacySmoke.test.ts` | PASS | Compiles and passes existing unit suite (cloud agent launch and monitoring). |
| 5 | `src/server/services/releaseChangelogService.ts` | `releaseChangelogService.test.ts`, `cursorSdk153LegacySmoke.test.ts` | PASS | Existing suite short-circuits `createIsolatedHeadlessCursorAgent` under `NODE_ENV === 'test'`; `cursorSdk153LegacySmoke.test.ts` adds a stubbed smoke call through `Agent.create` + streaming on `1.5.3`. |
| 6 | `src/server/services/apexWorkItemService.ts` | `apexWorkItemsRoutes.test.ts`, `cursorSdk153LegacySmoke.test.ts` | PASS | Route suite mocks out `apexWorkItemService`; `cursorSdk153LegacySmoke.test.ts` adds direct smoke tests for `generateDraftsFromFeatureRequest` (stubbed `Agent.create` happy path and missing-key local fallback). |
| 7 | `src/server/services/walkthroughAiDraftService.ts` | `walkthroughAiDraftCursorProvider.test.ts`, `walkthroughAiDraftService.test.ts` | PASS | Compiles and passes provider wiring and draft generation suites. |
| 8 | `src/server/services/groundingImpactEvaluatorService.ts` | `groundingImpactEvaluatorService.test.ts` | PASS | Compiles and passes relevance-gated evaluator suite. |

## 1.4.0 local agent store restore and resume verification (S6 / TBI-014)

Verified offline (zero outbound network calls) in `src/server/__tests__/cursorSdk140StoreResume.test.ts` using the synthetic 1.4.0 store fixture at `src/server/__tests__/fixtures/cursor-sdk-1.4.0-store/` (`agents.ndjson` and `runs.ndjson`, agentId `fixture-agent-140`, cwd `/synthetic/workspace`, captured under `@cursor/sdk@1.4.0`, zero user data). Each test copies the fixture to an isolated temp directory and never mutates the checked-in files.

| Test ID | Scenario | Result on `1.5.3` | Observed behavior |
|---------|----------|-------------------|-------------------|
| VT-20 (`DoD-0`, `DoD-1`) | Restore 1.4.0 store via `agentStoreSync`, read via `JsonlLocalAgentStore`, resume via `createAgentPlatform`, `Agent.resume`, and `cursorSdkAdapter.acquire` | PASS (offline, 0 network calls) | `restoreAgentStore` restores the 1.4.0 store blobs (`status: 'restored'`) and `backupAgentStore` round-trips them. `JsonlLocalAgentStore` loads `fixture-agent-140` (`sdkMetadata.sourceSdkVersion: '1.4.0'`) and `fixture-run-140-1` cleanly. `platform.getAgent`, `platform.listRuns`, `platform.resumeAgent`, direct `Agent.resume`, and `cursorSdkAdapter.acquire` all succeed offline and return `mode: 'resumed'` with `agentId: 'fixture-agent-140'`. |
| VT-21 (`DoD-2`) | Corrupted `agents.ndjson` or mismatched workspace `cwd` in a 1.4.0 store | PASS (offline) | `Agent.resume` rejects with `AgentNotFoundError` (`code: 'agent_not_found'`). `isCursorAgentNotFound` matches it, `cursorSdkAdapter.acquire` marks `fixture-agent-140` unresumable, and acquisition falls back to `Agent.create` returning `mode: 'recreated'`. Subsequent turns on the thread skip `Agent.resume` for the failed binding. |

### Rollout expectation for open threads

- Healthy `1.4.0` JSONL stores deserialize and resume directly under `1.5.3` without forcing recreation.
- If any live `1.4.0` store file is corrupted, missing, or bound to a changed workspace `cwd`, `1.5.3` raises `AgentNotFoundError` (`agent_not_found`) and `cursorSdkAdapter` falls back to `recreated` while marking the old agent ID unresumable. That produces at most a one-time rebuild per affected open thread, using the existing summary-and-context handoff, with no retry loop.

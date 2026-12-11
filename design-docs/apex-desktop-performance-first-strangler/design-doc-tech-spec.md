# Technical Specification — Desktop Host Window and Sign-In

PRD slug: apex-desktop-performance-first-strangler | Owning layer: new isolated desktop package (desktop/, proposed) | Surface: Desktop shell only (no Express, React, or database change) | Verification builds: `npx tsc -p desktop/tsconfig.json --noEmit` for the new package. `npx tsc -p tsconfig.server.json --noEmit` and `npx tsc -p tsconfig.client.json --noEmit` must stay green and untouched (BR-004). Open items: See design-doc-assumptions.md (4 unresolved) | Design doc: design-doc-design.md

## System Boundary and Owning Layer

**Owning layer:** a new desktop package at desktop/ (path decided: desktop/, see assumptions). None of src/server/services/, src/server/routes/, src/client/components/, src/shared/types/, or migrations/ changes.

**Rationale:** The PRD makes Wave 1 an isolated desktop package that loads the hosted React app from the Apex web origin. Sign-in already works as a server-side OIDC flow in src/server/routes/auth.ts (passport OIDCStrategy, responseType: 'code', redirect URL resolved per request Host, session cookie via express-session). A browser-like window that reaches {origin}/auth/login and keeps the session cookie needs no server change. The shell owns the window, navigation policy, cookie partition, preload bridge, and apex:// stub.

**Ownership answers:**

- New or existing Express service in src/server/services/? No — BR-004 forbids App Service changes in Wave 1.
- New or existing route in src/server/routes/? No — /auth/login, /auth/callback, and /auth/status are reused as they are.
- New React component in src/client/components/? No — the hosted UI is the UI. The only new screen is a static load-failed.html inside the desktop package.
- New shared type in src/shared/types/? No. The bridge types live in desktop/src/shared/bridge.ts. Wave 2 moves heartbeat and token types into src/shared/types/.
- Database migration needed? No.

## Security Enforcement

**Authorization mechanism:** None added. All access control stays on the server: Entra sign-in through /auth/login, then the existing session and RBAC guards (home:view, chat:create, per rbac-governance.mdc) on every API call. The shell grants no permission and no new permission key is created.

**Layer that enforces scope:** The server (route middleware and services) for data scope. The shell enforces only its own surface: one allowed origin set, a typed IPC allow-list, and no cookie access for the page.

**Sensitive data handling:**

- The Entra session cookie lives in the Electron persist:apex-{channel} partition. The bridge has no call that returns cookies, and no session, fs, or shell object is exposed to the page.
- Hardening: contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, no remote module, allowRunningInsecureContent: false. Permission requests (camera, geolocation, notifications) are denied by default through session.setPermissionRequestHandler; clipboard writes remain allowed.
- Navigation allow-list: the baked origin plus a fixed Entra host list (assumptions item 1, still open). All other https: URLs go to shell.openExternal; non-https: schemes are dropped. will-redirect is guarded as well as will-navigate, so a server redirect cannot reach a foreign origin.
- Logs never contain URLs with query strings, cookies, prompt text, or command bodies. Log only channel, event name, and result.
- The package holds no Cursor key, client secret, or cloud runner identity. The Entra client secret stays on the server; the shell uses no OAuth client of its own, which keeps the redirect URIs in the existing app registration valid.

## Architecture and Approach

### Layers touched

| Layer | Changed | Notes |
|---|---|---|
| Server services (src/server/services/) | No | BR-004 |
| Server routes (src/server/routes/) | No | auth.ts reused unchanged |
| Server middleware (src/server/middleware/) | No | Existing session auth applies |
| Client components (src/client/components/) | No | Hosted UI unchanged |
| Client hooks (src/client/hooks/) | No | First hook change is Wave 2 (FEAT-008) |
| Shared types (src/shared/types/) | No | Bridge types stay in the desktop package |
| Database (migrations/) | No | |
| Drizzle schema (src/server/db/schema.ts) | No | |
| Desktop package (desktop/, new) | Yes | main, preload, channel config, load-failed.html, tests |

**Proposed layout:**

```
desktop/
  package.json, tsconfig.json, jest.config.js
  src/main/index.ts            # app lifecycle, single-instance lock, window creation
  src/main/channel.ts          # baked channel config (origin, name, title)
  src/main/navigationPolicy.ts # pure allow/deny decision function
  src/main/protocol.ts         # apex:// registration and handler
  src/main/window.ts           # BrowserWindow, failure state, focus helper
  src/preload/index.ts         # contextBridge exposure
  src/shared/bridge.ts         # typed channel names and payloads
  static/load-failed.html
```

### Per-work-item design decisions

#### TBI-001 — Scaffold Electron shell with baked-in origin channels and typed preload bridge

- **Pattern followed:** no desktop precedent in the repo. Server-side, src/server/routes/auth.ts shows the fixed-origin idea (one OIDC strategy per redirect URL, selected by Host, so the flow never hops origins). The shell applies the same rule on the client: one origin per build.
- **Origin baked at build time.** channel.ts reads a constant that the build script substitutes per channel (APEX_CHANNEL = dev | staging | prod); it does not read the environment, a flag, or a file at runtime. Alternative rejected: runtime --origin flag or config file. That is an origin picker by another name and lets Entra sessions mix.
- **Pure navigationPolicy.ts.** decide(url, channel) → 'allow' | 'external' | 'deny' takes a URL and returns a verdict. It has no Electron imports, so Jest tests it directly. Compare parsed URL.origin for exact match; never use prefix or includes checks.
- **Per-channel persistent partition** persist:apex-{channel} so staging and prod sessions stay apart and cookies survive restart.
- **Session cookie persistence.** Decided: the server cookie already has a max age (src/server/sessionStore.ts), so no re-stamp fallback is needed. The earlier fallback design (a cookies.on('changed') listener) is dropped. VT-14 is removed unless the VT-04 check fails.
- **Typed bridge.** src/shared/bridge.ts declares a const map of channel names to request and response types. preload/index.ts exposes window.apexDesktop with one method per entry; Wave 1 has getInfo(): Promise<{ channel; appVersion }> on IPC channel desktop:getInfo. The main process registers handlers with ipcMain.handle and checks event.senderFrame.url origin against the baked origin before replying. FEAT-002 adds runner:health to the same map. Alternative rejected: exposing ipcRenderer directly, which gives the page arbitrary channels.
- **Failure state.** On did-fail-load for the main frame (excluding aborted loads, errorCode -3), call loadFile('static/load-failed.html') with the baked host in a query string-free message (injected through webContents.executeJavaScript is rejected; use a desktop:getInfo call from the page instead, since that file is trusted and loaded from file://). Retry calls loadURL(origin). The bridge is exposed to file:// pages only for getInfo, enforced in main by sender URL.
- **Single instance.** app.requestSingleInstanceLock(); the second-instance event runs the focus helper.

#### PBI-001 — Open Apex in a desktop window and sign in

- **Pattern followed:** /auth/login → Entra → /auth/callback → res.redirect(returnTo ?? '/') in src/server/routes/auth.ts, with the sanitizeAuthReturnTo check in src/shared/utils/authReturnTo.ts. The window drives it as a normal browser would; the first load of {origin}/ lets the hosted app route to its own sign-in.
- **loadURL(origin) is the only sign-in action.** No token handling, no /auth/status polling, no custom login UI in the shell.
- **The Entra pages load in the window under the host allow-list.** Reason: the session cookie is set by /auth/callback on the Apex origin, and the express-session state that holds the OIDC nonce must come from the same cookie jar that started the flow. Opening Entra in the system browser would send the callback to the wrong jar. Alternative rejected: system-browser sign-in plus a handoff token, which is a custom-protocol login the PRD excludes.
- **User agent.** The user agent stays the Chromium default with the Electron/x.y.z token removed, which avoids Entra and corporate gateway rules that special-case unknown clients. Keep Apex-Desktop/{version} out of the UA in Wave 1 to avoid a server-side UA branch; Wave 2 sends desktop identity in its heartbeat, not in the UA.
- **Cold-start target is tens of seconds:** create the window at app.whenReady() with show: false, call loadURL immediately, show on ready-to-show. Do no work before the window exists.
- **Dev channel:** the server redirects to http://localhost:3000 after login outside production, so the dev origin is the Vite origin (decided: http://localhost:3000).

#### PBI-002 — Bring the desktop window forward from an apex link

- **Pattern followed:** none in the repo; standard Electron app.setAsDefaultProtocolClient('apex'), second-instance (Windows passes the URL in argv), and open-url is not used (macOS only).
- **Handler:** find the URL in argv or the launch arguments only to confirm the scheme is apex:; then ignore everything else. It calls focusWindow(), which restores if minimized, shows, focuses, and — only if the window is on load-failed.html or has no content — calls loadURL(origin). It never calls loadURL with link-derived data.
- **Cold launch:** the first instance parses its own process.argv; the window opens on the baked origin and the link payload is dropped.
- **Registration** at install time belongs to FEAT-003. For development, setAsDefaultProtocolClient('apex', process.execPath, [path]) in unpackaged runs only.

## Data and Contracts

### API endpoints

No new or changed endpoints. The shell uses these existing routes, unchanged:

| Method | Route | Request shape | Response shape | Auth |
|---|---|---|---|---|
| GET | /auth/login | optional returnTo (sanitized) | 302 to Entra | None (starts sign-in) |
| GET | /auth/callback | OIDC code, state query | 302 to returnTo or / with session cookie | OIDC |
| GET | /auth/login-failed | none | HTML | None |
| GET | /auth/status | none | { authenticated: boolean, user?: { name, email } } | Session (read-only; the hosted app calls it, not the shell) |

**IPC contract (desktop package only):**

| Channel | Request | Response | Allowed sender |
|---|---|---|---|
| desktop:getInfo | none | { channel: 'dev' \| 'staging' \| 'prod', appVersion: string } | Baked origin frames and packaged load-failed.html |

**Channel config shape (build-time constant):**

```ts
type ChannelConfig = {
  channel: 'dev' | 'staging' | 'prod';
  origin: string;              // e.g. "https://<host>" — exact origin, no path
  authHosts: readonly string[]; // Entra hosts allowed in-window
};
```

### Schema / storage changes

| Target | Change | Reason |
|---|---|---|
| Postgres (all tables) | None | BR-004 |
| Electron user data (persist:apex-{channel} partition) | Cookie jar managed by Chromium | Keeps the Entra session on the device only |

## Testing Strategy

**Unit tests:**

- navigationPolicy.decide — exact-origin allow, Entra host allow, foreign https: → external, javascript:/file:/data: → deny, lookalike hosts (apex.example.com.evil.test, userinfo tricks) → external.
- channel.ts — each channel build yields exactly one origin; no environment or argument override changes it.
- Preload bridge — window.apexDesktop keys equal the declared allow-list; no ipcRenderer, require, process, fs, or cookie method is reachable from the page.
- protocol.ts — payload parsing ignores path, query, and fragment; non-apex: args are ignored.

**Integration tests:**

- Electron main with a stub HTTP server as the "origin": window loads the stub; killing the stub produces load-failed.html; Retry reloads.
- Cookie persistence: set a cookie from the stub, quit and relaunch with the same user-data dir, assert the cookie is present (covers the session cookie lifetime item).
- Single-instance and second-instance with an apex:// argument: window restores and focuses; webContents.getURL() origin unchanged.
- A diff guard in CI: the Wave 1 change set touches nothing under src/, migrations/, or runners/ (BR-004).

**E2E tests (if applicable):**

- Playwright with _electron.launch against the staging channel on a Windows runner: launch, reach the sign-in page, confirm no Set-Cookie data is readable from the page. Full Entra sign-in with MFA is a manual pilot check by the platform team, because it needs a real account; use the test-account rules in src/server/routes/auth.ts (ALLOW_TEST_ACCOUNT_SIGN_IN) only where staging allows them.

Prior art for server-side auth tests lives under src/server/__tests__/; the desktop package follows the same Jest conventions with its own config.

## Observability

- **Custom events/metrics:** None beyond standard telemetry. The shell writes a local log (channel, event name, result code) and never URLs with queries, cookies, prompt text, or command bodies.
- **Alerts:** None.

## Rollback and Deployment

- **Schema changes backward compatible:** Yes — there are none.
- **Rollback procedure:** Stop distributing the build or uninstall it (SysOps for Intune; platform team for the pilot). Users keep using Apex in the browser. No server rollback exists because no server change ships.
- **Deployment dependencies:** The hosted origin is reachable per channel; each origin's /auth/callback is already in the Entra app registration Reply URLs; the Windows x64 installer comes from FEAT-003. SysOps gates (signing, Intune, Defender/EDR, org-wide apex://) block org-wide install only.
- **Feature flag gates deployment:** No — the PRD sets no flag for this work.

## Verification Test Matrix

| ID | Layer | Arrange | Act | Assert | Linked |
|---|---|---|---|---|---|
| VT-01 | Jest + Electron integration | Stub origin serving a page; channel baked to the stub origin | Launch the app | Main window webContents.getURL() origin equals the baked origin; page loads | PBI-001 (a), TBI-001 |
| VT-02 | Jest + Electron integration | Stub origin returns a redirect to an allow-listed Entra host stub, then back with Set-Cookie | Follow the sign-in redirect chain in the window | Every hop stays in the window; cookie lands in persist:apex-{channel} | PBI-001 (a) |
| VT-03 | Electron integration | Stub origin stopped | Launch the app | load-failed.html shows (desktop-load-failed present); webContents.getURL() never leaves the baked origin or the packaged file; Retry reloads the origin once the stub returns | PBI-001 (b) |
| VT-04 | Electron integration | Stub origin sets a cookie; app quits | Relaunch with the same user-data dir | Cookie is present and the stub sees it on the first request | PBI-001 (c) |
| VT-05 | Jest unit | navigationPolicy.decide with a foreign https: URL, a lookalike host, and file:/javascript: URLs | Call decide for each | Returns external for foreign https: and lookalikes, deny for the other schemes | PBI-001 (d) |
| VT-06 | Electron integration | Page script calls window.open('https://foreign.test') and sets location to a foreign origin; shell.openExternal is stubbed | Trigger both | Window origin unchanged; openExternal called once per foreign URL; no new BrowserWindow opens | PBI-001 (d), TBI-001 |
| VT-07 | Jest unit | Channel build for each of dev, staging, prod | Read channel.ts and search the bundle for origin-changing inputs (env, argv, config file) | One origin per channel; changing env or argv does not change it; no UI element accepts a URL | PBI-001 (d), TBI-001 |
| VT-08 | Jest unit + Electron integration | Preload loaded in a sandboxed test window | Enumerate Object.keys(window.apexDesktop); try window.require, process, ipcRenderer, and a cookie read | Keys equal the declared allow-list; the rest are undefined; no call returns cookie data; desktop:getInfo from a foreign-origin frame is rejected | TBI-001 |
| VT-09 | Electron integration | App running, apex:// registered in the test harness | Send second-instance with apex://open | Window shown and focused; URL origin equals baked origin | PBI-002 (a) |
| VT-10 | Electron integration | App not running | Launch with apex://open in argv | App starts; window loads the baked origin | PBI-002 (b) |
| VT-11 | Electron integration | Window minimized | Send second-instance with an apex:// argument | isMinimized() false; isFocused() true | PBI-002 (c) |
| VT-12 | Jest unit | apex://open/../../x?next=https://foreign.test#frag and apex://file:///C:/x | Run the protocol handler | Payload ignored; no loadURL or loadFile call with link data; window origin unchanged | PBI-002 (d) |
| VT-13 | CI diff guard | Branch with the Wave 1 change set | Run the path check | No file changed under src/, migrations/, or runners/ | TBI-001 |
| VT-14 | Jest unit | Server cookie without expiry (fixture) | Run the cookie persistence listener | Cookie re-set with an expiry in the same partition; none exposed to the page | PBI-001 (c) — removed per decision; keep only if VT-04 fails |

## Implementation Plan

- **S1 — Create the desktop/ package:** package.json, tsconfig.json, Jest config, channel config with per-channel build constants. Covers: VT-07. Blocked by: staging and prod origins (assumptions item 3).
- **S2 — Implement navigationPolicy.ts and wire will-navigate, will-redirect, setWindowOpenHandler, and the permission handler.** Covers: VT-02, VT-05, VT-06. Blocked by: S1 and the Entra host list (assumptions item 1).
- **S3 — Create the main window with the persistent per-channel partition and show-on-ready.** Covers: VT-01, VT-04. Blocked by: S1. Cookie persistence is decided; VT-04 checks it.
- **S4 — Add load-failed.html, the did-fail-load handler, and Retry.** Covers: VT-03. Blocked by: S3.
- **S5 — Implement the typed bridge: src/shared/bridge.ts, preload, and ipcMain handlers with a sender-origin check.** Covers: VT-08. Blocked by: S1. Can run in parallel with S2 and S3.
- **S6 — Implement single-instance lock, apex:// registration, and the focus helper.** Covers: VT-09, VT-10, VT-11, VT-12. Blocked by: S3. Can run in parallel with S4 and S5.
- **S7 — Add the CI diff guard for Wave 1 and run the Playwright-Electron smoke test.** Covers: VT-13. Blocked by: S2, S4, S5, S6.

**Execution lanes:**

- Lane 1 (start after S1 inputs are known): S1
- Lane 2 (after S1): S2, S3, S5 (parallel)
- Lane 3 (after S3): S4, S6 (parallel)
- Lane 4 (after S2, S4, S5, S6): S7

## Diagrams

**Diagram 1 — Code Execution Flow** (steps in order; participants: User, Electron main process, Preload bridge, Electron main window, Express /auth routes, rbacService.upsertAppUser, PostgreSQL, hosted React app, Entra):

1. User launches the app.
2. Main process creates the window (persist:apex-{channel}) and calls loadURL(baked origin).
3. Window requests GET / and the hosted React app loads.
4. User signs in. Window requests GET /auth/login and gets a 302 to Entra (allow-listed host).
5. User enters credentials and MFA at Entra.
6. Window requests GET /auth/callback?code=... Server calls upsertAppUser(oid, name, email), which upserts the app user in PostgreSQL.
7. Server replies 302 to returnTo with a Set-Cookie for the session. The user is signed in.
8. Hosted app calls window.apexDesktop.getInfo(). Preload sends ipc invoke desktop:getInfo. Main replies with channel and appVersion after checking the sender origin.
9. Alt (origin unreachable): did-fail-load fires for the main frame. Main calls loadFile(load-failed.html). The user sees the failure state with Retry.
10. Alt (foreign origin navigation): a will-navigate or window.open to a foreign https URL. navigationPolicy.decide returns external. The URL opens in the default browser. The window stays on the baked origin.

**Diagram 2 — Implementation Dependency Map:**

- After S1: S2, S3, S5 run in parallel.
- After S3: S4, S6 run in parallel.
- After S2, S4, S5, S6: S7.
- Tests: VT-05, VT-07, VT-12 are unit tests. VT-01 to VT-04, VT-06, VT-08 to VT-11 are Electron integration tests. VT-13 plus the Playwright-Electron smoke test run in CI / E2E.

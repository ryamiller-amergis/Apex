# Assumptions & Unresolved Items — Desktop Host Window and Sign-In

PRD slug: apex-desktop-performance-first-strangler | Priority: Must Have | Feature flag: None

Shared between design-doc-design.md and design-doc-tech-spec.md. Resolve all ⚠ items before implementation begins.

## Decisions Recorded (2026-12-11)

| Item | Decision |
|---|---|
| Session cookie lifetime (unresolved item 2) | Option 1. The cookie already persists (`src/server/sessionStore.ts` sets `cookie.maxAge`). Drop the cookie re-stamp fallback. VT-14 and the fallback in the tech spec are not needed yet. Update pending. |
| Dev-channel origin (unresolved item 3) | `http://localhost:3000` (Vite). Login ends there outside production. |
| Desktop package location (unresolved item 4) | `desktop/` with its own `package.json`, `tsconfig.json`, and Jest config, outside root workspaces. |
| Root `npm test` (unresolved item 4) | Does not run desktop tests. Use a separate desktop test command. |

Still open: Entra in-window host list and owner (item 1); staging origin and prod origin confirmation (item 3).

## Unresolved Items

Items that could not be inferred from the PRD, backlog, or codebase. Each must be decided before the relevant implementation step starts.

⚠ **Entra sign-in hosts vs. the baked-origin rule:** src/server/routes/auth.ts starts sign-in at /auth/login and redirects the window to login.microsoftonline.com (and any tenant federation or MFA hosts), then back to /auth/callback on the Apex origin. PBI-001 (d) says navigation to a foreign origin opens outside the app window. Applied literally, that rule breaks sign-in, because the Entra page would open in the system browser and its session cookies would not reach the Electron partition. The team must confirm the in-window allow-list (the spec proposes login.microsoftonline.com, login.live.com, aadcdn.msauth.net, aadcdn.msftauth.net, and tenant-federation hosts if any) and who owns the list. Blocks S2 (navigation guard).

⚠ **Session cookie lifetime across relaunch:** PBI-001 (c) requires staying signed in after closing and relaunching. Resolved in part: src/server/sessionStore.ts sets `cookie.maxAge` to `SESSION_COOKIE_MAX_AGE_MS`, so the cookie persists across restart. `rolling` is not set, so the lifetime counts from sign-in. Decision: option 1 (see Decisions Recorded). Verify with VT-04. Blocks S3 until VT-04 passes.

⚠ **Dev-channel origin and redirect URIs:** Outside production, /auth/callback redirects to http://localhost:3000 (Vite) while the server runs on 3001. Dev origin decided: http://localhost:3000. Still open: the staging origin (not found in the code) and confirmation of the prod origin (a test in src/server/__tests__/auth.test.ts uses https://apex.amergis.com). The team must confirm each origin is in the Entra app registration Reply URLs (the PRD says no new registration). Blocks S1 (channel config) for staging and prod.

⚠ **Desktop package location and toolchain:** Decided: `desktop/` outside root workspaces, with its own package.json, tsconfig.json, and Jest config. Root `npm test` does not run it. Blocks S1 until the desktop/ files exist.

## Assumptions Accepted

Inferences made during synthesis that were treated as resolved. Confirm these with stakeholders before implementation locks.

- **No feature flag:** The PRD sets Flag required: No. Derived from the PRD Feature Flag section. Rollback is by pulling the build (SysOps), not a flag. Risk: none for Wave 1; no Express kill switch exists.
- **No new RBAC permission and no server change:** Access is any signed-in user (Authenticated User); home:view and all permissions are unchanged because the hosted app enforces them. Derived from BR-004. Risk: a server change slipping in would break the Wave 1 "zero App Service, schema, or harness changes" metric.
- **Load-failure page is a packaged static page:** PBI-001 (b) needs a failure state when the origin is unreachable. The spec ships one small static HTML file with a Retry button inside the package, loaded via loadFile. It is not an SPA, so "do not bundle an SPA" holds. Risk: product may want it styled like Apex; a plain page ships first.
- **Third-party link handling:** Any navigation or window.open to a non-allow-listed origin goes to shell.openExternal after checking the scheme is https:. Derived from PBI-001 (d). Risk: links to other *.azurewebsites.net Apex slots open in the browser.
- **Persistent per-channel partition:** The window uses persist:apex-{channel} so dev, staging, and prod sessions never mix. Derived from "keeps Entra sessions from mixing origins". Risk: users on two channels sign in twice.
- **Single instance:** The shell takes app.requestSingleInstanceLock() so a second launch or an apex:// link focuses the existing window. Derived from PBI-002 (a, b). Risk: none identified.
- **apex:// handling stays out of this feature's work items:** PBI-002 and the protocol stub are in FEAT-001. The spec covers the stub in the shell and ignores all payloads. Registration is per-user at install and dev time; org-wide registration is a SysOps gate.
- **Developer persona verification:** Developers verify the preload bridge and baked origin through Jest tests and a Playwright-Electron smoke test, not an in-app UI. Derived from the Developer persona in the backlog.
- **Windows x64 only:** The shell does not guard against other platforms beyond not building for them. Derived from PRD non-goals.
- **Electron hardening defaults:** contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity on. Standard Electron practice, not stated in the PRD. Risk: sandboxed preload cannot require Node modules, so the bridge uses ipcRenderer.invoke only.
- **CSP report-only:** Non-blocking, parallel, no backlog item (per PRD assumptions). Not designed here.
- **SysOps gates:** Signing, Intune, Defender/EDR, and org-wide apex:// registration gate org-wide install only, not the platform-team build (per PRD assumptions).
- **Runner process wiring is FEAT-002:** The shell in this feature leaves a supervisor hook for the runner; the runner, the runner:health bridge call, and its tests belong to FEAT-002 (TBI-002, PBI-003). The bridge in this feature ships one typed call, desktop:getInfo (channel and app version), so the allow-list and its tests exist; FEAT-002 adds runner:health. Risk: product may prefer an empty bridge until FEAT-002.
- **Entra Conditional Access:** Tenant policies (device compliance, browser-only) may treat Electron differently from a browser. Assumed that the platform-team pilot tenant allows it. Risk: sign-in is blocked for reasons outside Apex code; treat it as a SysOps gate.

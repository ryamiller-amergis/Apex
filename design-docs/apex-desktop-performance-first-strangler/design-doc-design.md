# Design — Desktop Host Window and Sign-In

PRD slug: apex-desktop-performance-first-strangler | Priority: Must Have | Feature flag: None | Parent Epic: Apex Desktop Shell and Runner Skeleton (Wave 1) | Affected personas: Authenticated User, Developer | Open items: See design-doc-assumptions.md (4 unresolved)

## Feature Summary

**Description:** Interactive Agent Home turns share one pool of cloud containers, and Apex has no desktop host that could move work off it. This Feature ships the first piece: a Windows x64 Electron window that loads the hosted Apex web app and signs the user in through the existing Entra flow. Authenticated Users get the same login and permissions as in the browser. Developers get a typed preload bridge and an origin fixed at build time for each channel (dev, staging, prod). No server code changes.

**Work items:**

| ID | Type | Title | Priority |
|---|---|---|---|
| TBI-001 | TBI | Scaffold Electron shell with baked-in origin channels and typed preload bridge | Must Have |
| PBI-001 | PBI | Open Apex in a desktop window and sign in | Must Have |
| PBI-002 | PBI | Bring the desktop window forward from an apex link | Should Have |

## Scope and Out-of-Scope

**In scope:**

- One Electron window that loads the hosted Apex origin baked into the channel build.
- Sign-in through the existing Entra flow (/auth/login, /auth/callback); session cookie kept in a per-channel Electron partition.
- A load-failure state when the origin is unreachable.
- Navigation guard: no origin picker, foreign origins open outside the window.
- Typed preload bridge (IPC only; no file access, no cookie export).
- apex:// stub that focuses or launches the window on the baked origin and ignores the payload.

**Out of scope:**

- Runtime origin selection or any in-app URL picker.
- New Entra app registration, custom-protocol sign-in, loopback OAuth, or sign-in through apex:// or a runner token.
- Deep-link routing to specific Apex pages; org-wide apex:// registration.
- Offline use and a bundled SPA.
- Runner process, runner health, and the Windows build pipeline (FEAT-002, FEAT-003).
- Any App Service, schema, or Chat Harness change; Agent Home turns stay on cloud interactive.
- Mac and Linux builds.

## Target Surface

**Primary surface:** New isolated desktop package (Electron main process and preload). No Express, React client, shared-type, or database change.

**Experience notes:** The hosted Apex UI is the UI. The only desktop-owned screen is a plain load-failure page. Users see the standard Windows title bar, keyboard shortcuts, and minimize/maximize/close controls.

## Access Control

| Action | Who can perform it | Data scope |
|---|---|---|
| Open Apex Desktop and sign in | Any signed-in Apex user (Authenticated User); installer distribution is SysOps/Intune, not RBAC | User-scoped |
| Use any Apex page in the window | Same permissions as the browser (home:view and others, unchanged) | Project-scoped |
| Build, install, and pilot the unsigned build | Platform team engineers (Developer) | No restriction |

**Feature flag:** None — rollout: GA for whoever has the build installed (platform team first; Intune later). Behavior when flag is off: Not applicable. The kill switch is to pull the app or stop distribution through SysOps; the browser keeps working.

## Acceptance Criteria

### PBI-001 — Open Apex in a desktop window and sign in

| # | Given | When | Then |
|---|---|---|---|
| (a) Happy path | I have installed the desktop build and have an Apex account | I launch the app and complete the Entra sign-in | The hosted Apex app loads in the window and I am signed in with the same permissions as in the browser |
| (b) Error/failure | The hosted origin is unreachable | I launch the app | The window shows a load failure state and does not navigate to any other origin |
| (c) Edge case/boundary | I close and relaunch the app within my session lifetime | The window loads | I am still signed in without re-entering credentials |
| (d) Negative scenario | I am in the desktop window | I try to load a different origin through any control or link in the app shell | No origin picker exists and navigation to a foreign origin opens outside the app window |

Note: the Entra sign-in pages themselves load in the window. See the first unresolved item in the assumptions file.

### PBI-002 — Bring the desktop window forward from an apex link

| # | Given | When | Then |
|---|---|---|---|
| (a) Happy path | The desktop app is running and the apex:// scheme is registered on my machine | I open an apex:// link | The window comes to the front and shows the baked origin |
| (b) Error/failure | The desktop app is not running | I open an apex:// link | The app launches and shows the baked origin |
| (c) Edge case/boundary | The app is minimized | I open an apex:// link | The window restores and takes focus |
| (d) Negative scenario | The link carries an unexpected path or query | I open it | The app ignores the payload and does not load any other origin or file |

### TBI-001 — Scaffold Electron shell with baked-in origin channels and typed preload bridge

Technical item; its definition of done is covered by the PBI rows above and by VT-01 to VT-14 in the tech spec:

- The window loads the baked origin per channel and no UI accepts another origin (PBI-001 b, d).
- The preload bridge exposes only typed calls, covered by tests.
- The apex:// stub focuses the window and opens the baked origin (PBI-002).
- No change to App Service, schema, or harness code.

## UI/UX

**Routes / screens:**

| Route | Screen | Action | New or extend existing |
|---|---|---|---|
| Baked origin / (hosted) | Apex web app, unchanged | Sign in, then use Apex | Extend existing (no change) |
| {origin}/auth/login → Entra → {origin}/auth/callback | Existing Entra sign-in | Enter credentials and MFA | Extend existing (no change) |
| Packaged load-failed.html | Load failure page | Read the message; select Retry | New (static, not an SPA) |

**Component breakdown:**

| Component | Purpose | Loading state | Error state | Empty state |
|---|---|---|---|---|
| Main window (BrowserWindow) | Hosts the Apex origin | Native window shows a neutral background until ready-to-show; the hosted app shows its own loading UI | Switches to load-failed.html on did-fail-load for the main frame | Not applicable |
| load-failed.html | Tells the user Apex could not be reached and offers Retry | None | Not applicable | Not applicable |
| Preload bridge (window.apexDesktop) | Typed IPC only | None | Calls reject with a typed error object | Not applicable |
| apex:// handler | Focus or launch the window | None | Ignores bad payloads silently | Not applicable |

**Validation rules:**

- Navigation: will-navigate, will-redirect, and setWindowOpenHandler allow only the baked origin and the Entra sign-in hosts; every other https: URL opens in the default browser; other schemes are dropped.
- apex:// payload: path, query, and fragment are ignored.
- Window title and any visible text show the channel name on dev and staging builds only, so testers do not confuse channels.

**Accessibility:**

- Standard Windows keyboard behavior and window controls (Alt+F4, Win+arrows, Alt+Tab) stay enabled; the shell adds no custom title bar.
- load-failed.html uses a single h1, a role="alert" message, and a Retry button reachable by Tab and Enter; focus goes to Retry on load.
- On apex:// focus the shell calls restore(), show(), and focus() so screen readers announce the window.
- Hosted UI accessibility is unchanged.

**data-testid attributes:**

- `data-testid="desktop-load-failed"` — container on load-failed.html.
- `data-testid="desktop-load-failed-retry"` — Retry button.
- `data-testid="desktop-load-failed-origin"` — text showing the baked origin host.

## Technical Specification

See design-doc-tech-spec.md for architecture, data contracts, testing strategy, verification test matrix, implementation plan, and diagrams.

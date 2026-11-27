# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

FusenLink is a Manifest V3 Chrome extension (`manifest.json` → "FusenLink — AI LinkedIn Automation") that automates LinkedIn workflows via a **data-driven playbook engine**. Workflows ("playbooks") and their DOM selectors are JSON, not code: when LinkedIn changes its UI, the fix is usually a selector-registry edit rather than an extension rebuild. The system also ships a Node.js **WebSocket sidecar** + **CLI** so playbooks can be triggered from the terminal.

## Common Commands

```bash
npm install              # Install dev deps (.npmrc sets legacy-peer-deps for jest-chrome)
npm run build            # Webpack → dist/{background,content,options,popup}.bundle.js
npm test                 # Run jest (jsdom + jest-chrome); coverage: npm run test:cov
npx jest tests/engine.test.js          # Single file
npx jest -t "selectorResolver"         # Pattern match a describe/it name
npm run smoke            # E2E: built extension in headless Chromium vs fixture linkedin.com (run build first)
npm run check:dist       # Build + fail if committed dist/ differs (CI runs this)
npm run test:e2e         # cdp-shell permission-grant test (imports src/shared/permissions.js)

# Sidecar + CLI (optional)
cd sidecar && npm install && npm start # supervisor.js → server.js; token in ~/.fusenlink/sidecar.token (0600); the CLI reads it
node cli/bin/fusenlink.js upgrade      # build, copy to deployDir (~/.fusenlink/config.json), reload the extension, wait for its new build
node cli/bin/fusenlink.js errors --follow   # errors the extension reported (page scripts, background, popup, options)
node cli/bin/fusenlink.js playbooks
npm run dev & npm run dev:reload       # rebuild on change + reload the extension via the sidecar
```

Loading the extension: open `chrome://extensions/`, enable Developer Mode, "Load unpacked", select repo root. `dist/` is committed so this works without a local build.

Note: `build.sh` and the legacy `content.js`/`invitations.js`/`search.js`/`lib/*` files referenced in older docs no longer exist — webpack is the only build path.

## High-Level Architecture

Three runtime processes plus an optional terminal client:

```
Popup / Options page ──┐
                       ▼
              Background service worker (dist/background.bundle.js)
                       │   chrome.runtime messaging
                       ▼
              Content script (dist/content.bundle.js, on linkedin.com)
                       ▲
                       │   WebSocket :9333  (optional)
                       │
              Sidecar (sidecar/server.js) ◄── HTTP ──  CLI (cli/bin/fusenlink.js)
```

### Background service worker — `src/background/`

`index.js` wires together a fixed set of singletons; each owns one concern and is invoked through the central **`message-router.js`**. The router dispatches every `chrome.runtime.sendMessage` and every WS-bridged CLI request through the same switch on `message.action`, so the CLI and the popup hit identical code paths.

- `playbook-store.js` — CRUD for playbooks/selectors/settings in `chrome.storage.local`. Seeds defaults from `src/defaults/` on first install.
- `ai-client.js` — Multi-provider LLM client. Hits `POST {baseUrl}/chat/completions` (OpenAI-compatible: Ollama, vLLM, SGLang, OpenRouter, NIM, OpenAI). Anthropic native API has a translation adapter. Has retry-with-backoff for 429/5xx, validates `baseUrl` (HTTPS required except localhost).
- `scheduler.js` — `chrome.alarms`-backed recurring playbook runs. Restored on service worker wake.
- `sequence-manager.js` — Multi-step outreach drip; `initSequenceManager` runs hourly, `reply-detector.js` polls inbox every 6h to halt sequences when someone replies.
- `cohort-manager.js` — Hourly sync of shared "cohort" data (leaderboard, content calendar, warm intros).
- `data-store.js` — Append-only collections (`data.contacts`, `data.inbox`, `data.activityLog`, …) keyed in `STORAGE_KEYS` (`src/shared/constants.js`).
- `ws-bridge.js` — Connects to the sidecar at `ws://localhost:9333/ws`. Messages received over WS are fed back into `handleMessage` (see `index.js`), which is why CLI and popup share a router. Liveness: the sidecar pongs each ping; a socket that ponged and then went quiet 45 s (or is stuck CONNECTING 10 s) is dropped and re-dialed (1/2/4 s, then the alarm). On open it sends `hello` (build hash from `dist/build-info.json`, recent attempts) and flushes errors buffered while disconnected.
- `reply-coach.js` — Drafts for the `reply-unread` playbook (`aiType: 'reply_options'`): up to 5 options with calibrated confidence. Learns from the `replyFeedback` collection (what was sent, edited, written by hand or skipped): recent sends shape the voice, skips teach what not to answer, picks calibrate confidence. `fusenlink replies` shows the stats. Everything about how one person replies (rules, word limit, em-dash cleanup, reply guide with examples, who to star) is data: the **reply profile** (`src/defaults/reply-profile.js` is the generic default; the user's own is in `chrome.storage` under `STORAGE_KEYS.REPLY_PROFILE`, edited with `fusenlink replies profile get|push <file>`, kept outside the repo in `~/.fusenlink/reply-profile.json`). Never put a user's names, contacts or phrasing in code or tests.
- `connections.js` — The user's 1st-degree connections, imported from LinkedIn's data export with `fusenlink import connections <export.zip|Connections.csv>` (`cli/lib/export-files.js` reads the zip with zlib, no deps). Own `connections` collection keyed by profile URL, capped at 100,000 — never the `contacts` lead list that outreach works from.
- `reinject.js` — After an extension reload/update, injects the new content script into open LinkedIn tabs (the content script exits if a copy already runs; an orphaned copy removes its own UI).
- `updater.js` — Optional remote playbook update poller (currently disabled in `index.js`).
- `session-manager.js` — Captures the LinkedIn session (`li_at` cookie only, **never** a password) via `chrome.cookies` so headless/unattended runs can authenticate. Auto-saves on login (`chrome.cookies.onChanged`, gated by `settings.sessionAutoSave`). Stored plaintext in `chrome.storage.local['session']` as `{cookie, capturedAt, status}`; the sidecar mirrors it to `~/.fusenlink/session.json` (0600) for `launch-chrome.js --headless`, which injects the cookie into a fresh Chromium and marks the session `expired` if auth fails.

### Content script — `src/content/`

`index.js` (`ContentBridge`) is a thin orchestration layer:
1. Loads playbooks + selector registries from `chrome.storage.local` (with `src/defaults/` as fallback).
2. Watches LinkedIn's SPA URL changes (`url-watcher.js`) and reinjects buttons (`src/ui/button-injector.js`) per `playbook.urlPattern`.
3. On user click or `RUN_PLAYBOOK` message, instantiates a **`PlaybookEngine`** (`engine.js`) with the playbook JSON, the matching selector registry, and merged settings.

The **PlaybookEngine** is a step interpreter, not bespoke code. Each step has an `action` field that maps to a handler in `ACTION_REGISTRY` (`src/content/actions/index.js`). Adding a new capability = add a handler + reference it from a playbook; do not branch in the engine. Built-in control flow: `loop`, `forEach`, `conditional`, plus `breakIf` expressions evaluated by `expression.js`.

Three trust levels gate execution (`TRUST_LEVEL` in `src/shared/messages.js`):
- `auto` — runs unattended.
- `review` — engine pauses before any action in `WRITE_ACTIONS` (`click`, `typeText`, `handleInviteModal`, `navigateNext`, `navigate`, `verifyDropdown`) until the user approves via `src/ui/ai-panel.js`.
- `interactive` — full agent loop; the AI proposes ≤5 steps per turn (see `INTERACTIVE_SYSTEM_PROMPT` in `engine.js`), engine runs them, repeats.

The **SelectorResolver** (`selector-resolver.js`) takes a registry key (e.g. `acceptButton`) and tries an ordered list of `strategies` (`css`, `cssWithText`, `ariaLabel`, `textExact`, `textMatch`, `hasChild`) with optional `scope` (document / modal / dropdown) and filters (`visible`, `enabled`, `notExtensionUI`, …). When LinkedIn breaks something, **first edit the registry** in `src/defaults/selectors.js` (or via the options page, which writes to storage) — only touch JS if a new strategy type is needed.

### UI — `src/ui/`

- `popup.js` — Toolbar launcher, lists playbooks filtered by current tab URL.
- `options.js` — Settings, AI config (requests the gateway's host permission; Test Connection checks without saving), daily limits, cohort. Playbook/selector JSON is edited through the CLI (`fusenlink playbook|selectors|fragments get/push`), not here.
- `overlay.js` — Floating progress UI rendered from inside content scripts.
- `button-injector.js` — Adds per-page action buttons matching `playbook.urlPattern`.
- `ai-panel.js` — User-facing approval prompts (the `prompt` action) and AI agent step display.

### Sidecar + CLI — `sidecar/`, `cli/`

Why a sidecar exists: a Chrome extension service worker cannot host an HTTP server, so `sidecar/server.js` runs (under `sidecar/supervisor.js`, which restarts it on code changes and crashes, keeping its log buffers) exposing HTTP on `127.0.0.1:9333` and `[::1]:9333` (loopback only) and a WS endpoint at `/ws`. The extension's `ws-bridge.js` connects out to the WS, the CLI calls the HTTP API, and the sidecar forwards each HTTP request as a WS message keyed by `_requestId` so the response can be correlated.

Auth: HTTP API requires `Authorization: Bearer <token>`; comparison uses `crypto.timingSafeEqual`. The sidecar owns the token: `FUSENLINK_TOKEN`, else `~/.fusenlink/sidecar.token` (generated and written 0600 atomically). Health check at `/api/health` is the only unauthenticated route. The `/ws` endpoint accepts only a `chrome-extension://` Origin on a localhost Host (`FUSENLINK_EXTENSION_ID` pins one extension; the systemd unit sets it, and `fusenlink health` shows the connected ID); a second extension can't take over a live connection. Reads are GET and changes POST (405 otherwise); extension `{error}` replies map to 4xx; pending requests fail fast when the extension's socket drops. The extension pings every 20 s to stay alive (MV3) and re-dials from a 1-minute alarm.

Testable via `createSidecar({port, token, homeDir})` (`tests/sidecar.test.js`). Other entry points: `launch-chrome.js` (sidecar + Linux Chromium with the extension; `--headless` injects the saved li_at), `cdp-shell/` (drives Chrome over CDP without the extension — `fusenlink-cdp playbooks|run|...`), `dev-reload.js`.

CLI (`cli/bin/fusenlink.js`) is plain Node — no deps. `cli/lib/client.js` wraps `http.request`. Subcommands: `run`, `stop`, `status`, `playbooks`, `schedule`, `data`, `ai`, `health` (explains a missing connection, compares builds), `seq`, `session`, `limits`, `errors`, `upgrade`, plus the live-edit/debug loop below. Requests use a fresh connection each (`agent: false`).

**Live playbook debugging (no rebuild, no extension reload):** `fusenlink playbook get <id> f.json` → edit → `fusenlink playbook push f.json`; same for `selectors get|push <registry-key>` and `fragments list|get|push <name>`. Pushed data lands in `chrome.storage` and open LinkedIn tabs pick it up immediately. `fusenlink run <id> --follow [--param k=v]` streams a step-by-step trace (the engine's `_trace` → `RUN_TRACE` → sidecar ring buffer → `GET /api/logs`); `fusenlink logs [--follow]` shows the last run. A push is overwritten when a later build ships a higher `version` of that item, so copy working fixes back into `src/defaults/`.

## Playbook & Selector Data Model

Playbooks live in `src/defaults/playbooks.js` (and editable via options page → `chrome.storage.local`). Each playbook has:

```js
{
  id, version, name, description,
  urlPattern,            // regex tested against location.href to decide button injection
  selectors,             // registry key in DEFAULT_SELECTOR_REGISTRIES
  trustLevel,            // 'auto' | 'review' | 'interactive'
  settings: { delayMs, maxItems, securityCheckEnabled, ... },
  steps: [               // executed by PlaybookEngine
    { action: 'findAll', selector: 'acceptButton', var: 'buttons' },
    { action: 'loop', breakIf: '$stopRequested', steps: [...] },
    ...
  ]
}
```

Variables prefixed `$` (e.g. `$processedCount`, `$settings.maxItems`) are resolved by `src/content/expression.js` against the engine's `vars` bag. Only strings that *start* with `$` are evaluated, so build text as `"$name + ' says hi'"`, never `"'Hi ' + $name"`. Method calls (`.trim()`) aren't supported; property access is.

**Reusable steps — `callSteps` + fragments.** Shared step lists live in `src/defaults/fragments.js` (stored under `STORAGE_KEYS.FRAGMENTS`, version-migrated like selectors); a playbook may also define its own `fragments` map, which wins. Call with `{ action: 'callSteps', fragment: 'addRecipient', with: { query: '$person' }, var: 'recipient' }`: `with` values resolve in the caller's scope and appear inside as `$args.*`; the fragment's `returns` expression lands in `var`; steps share the caller's vars and pass the trust gate; a `break` inside breaks the caller's loop (or ends the run). Use fragments instead of JS helpers in `playbooks.js` — playbooks must stay plain data.

**User input.** `prompt` steps accept `inputs: [{ var, label, value, multiline }]` (text fields; each value lands in its `var`, `step.var` gets the clicked button). `$params.*` holds caller-supplied values (`fusenlink run <id> --param person="Jane Doe"`), typically used as input defaults. `$pageUrl` is the page the run started on. A `prompt` without `var` is silently skipped by the engine.

`settings.maxItems` and `settings.delayMs` are merged with user settings (`maxInvites` / `delayMs`) at run time — see `mergeRunSettings` in `src/content/run-settings.js`.

`PLAYBOOK_URLS` (`src/shared/constants.js`) maps playbook IDs to canonical LinkedIn URLs the popup uses for "Run on right page" deep-links (a `null` value means the playbook works on any page in its category, e.g. any `/in/` profile).

## Testing

- Jest + jsdom, `tests/setup.js` registers `jest-chrome` to mock `chrome.*` APIs; `tests/setup-after-env.js` installs fresh in-memory `chrome.storage.local` and `chrome.alarms` fakes before every test (`tests/helpers/storage-fake.js`: `seedStorage`, `storageSnapshot`). Override with `mockImplementation` when a test needs different behavior.
- Coverage (opt-in, `npm run test:cov`) collects `src/`, `sidecar/server.js` and `cli/`.
- jsdom can't create trusted events: tests that drive FusenLink UI mock `src/shared/trusted-event.js` and reach the dialog via `getPanelRootForTests()`; `tests/trusted-ui.test.js` checks the real behavior.
- `tests/e2e/smoke.cjs` (`npm run smoke`) is the end-to-end check: real extension in headless Chromium, fixture linkedin.com pages, private sidecar on a spare port, CLI-driven playbooks, keyboard-answered prompts. Its clicks are forced (headless Chromium on some hosts renders no frames). Run it for any change under `src/content` or `src/ui`.
- CI (`.github/workflows/ci.yml`): jest + `check:dist`, then the smoke.

## Conventions / Gotchas

- **Router sender tiers.** `handleMessage` checks the sender: content scripts may only use `CONTENT_SCRIPT_ACTIONS` (message-router.js); extension pages (proven by a sender URL on the extension origin — anything else is content tier) and the sidecar bridge get everything. A new message a content script sends must be added there; the li_at cookie never goes to a content script.
- **FusenLink UI in LinkedIn pages:** the dialog renders in a closed shadow root and every button acts only on trusted input (`isUserGesture`). The selector resolver never returns FusenLink's own UI (`isExtensionUI`).
- **Shared selectors** (modal dismissal, security check, message composer) live in the `linkedin.base` registry, merged under each page registry by `registryFor()`; don't copy them into page registries.
- **Daily limits** are runs per playbook per day, enforced in the content script's `runPlaybook` via `CLAIM_DAILY_RUN` (every run path passes there). Saves merge over the defaults; `fusenlink limits [set <id> <n>]`. `navigate` only goes to linkedin.com.
- **All write actions go through the trust-level gate.** If you add a new destructive action handler, also add its name to `WRITE_ACTIONS` in `src/shared/messages.js`, otherwise `review` mode will silently let it through.
- **`MSG` constants in `src/shared/messages.js` are the canonical wire format.** Many senders still use the raw strings (e.g. `action: 'getSettings'`), which are the same values; new code should reference `MSG.*`. `'openTab'` and `'systemReload'` have no `MSG` constant yet.
- **Default settings live in two places by design.** Playbook-level `settings` (in the JSON) define per-workflow defaults; user-level `settings` (`maxInvites`, `delayMs`) override them only for the invitation playbooks (`accept-invites`, `deny-invites`, `bulk-connect`). Every other playbook keeps its own values and the user's `delayMs` is a floor — see `mergeRunSettings` in `src/content/run-settings.js`. Don't read user settings inside step handlers.
- **Storage is `chrome.storage.local`, not `sync`.** Some data (contacts, activity log) can grow large enough to exceed `sync` quotas; `STORAGE_KEYS` is the only place storage keys are declared — `tests/storage-keys.test.js` fails on a raw key in `src/`.
- **`dist/` is committed.** Run `npm run build` after touching anything in `src/` if you want the loaded extension to reflect changes.
- **Git remote uses SSH:** `git@github.com:Cklaus1/fusenlink.git`.
- **Errors are reported, not just logged.** Use `reportError`/`reportWarning` from `src/shared/error-reporter.js` (context is allowlisted — never put page text, message bodies or cookies in it); they reach `fusenlink errors` and `~/.fusenlink/errors.log`.
- **Inbox conversations** are found through `src/content/conversations.js` (the `linkedin.messaging` registry), never hard-coded classes.
- **Killing processes by pattern** from a shell: `tasks/killp.sh <regex>` (plain `pkill -f` matches the calling shell's own command line).

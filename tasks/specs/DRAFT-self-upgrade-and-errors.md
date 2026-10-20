# DRAFT — not reviewed, not for execution

# Hands-off upgrades and self-reported errors

*2026-10-20 · base `hardening` @ 2ab7b94 (+ uncommitted /api/limits and claim-error fix) · format as `SPEC-hardening.md`*

**Goal:**
- A new build reaches the running extension and the sidecar with no clicks from the user.
- Any error the extension hits reaches the sidecar, where the CLI (and Claude) can read it, without anyone opening Chrome's console.

**Why now:** in one session on 2026-10-20 the user had to act by hand five times:
- open LinkedIn to wake the extension;
- paste the service worker's console output;
- reload the extension;
- refresh the LinkedIn tab after that reload (the CLI run then failed with "Receiving end does not exist");
- and the "daily limit reached (undefined/undefined)" message hid a router error that only the page console showed.

Each of these is a missing feature, not something the user did wrong.

**Order:**
1. **SU-00 first.** Every other item depends on the extension reconnecting by itself.
2. **ER-01..03 second.** Errors that reach us make the upgrade work debuggable.
3. **SU-01..04 last.**

**Non-goal:** fetching code from a remote server. Upgrades come only from builds on this machine. The remote `updater.js` stays disabled (see DRAFT-cleanup CL-H4).

---

## Prerequisite

### SU-00 · Reconnect without user action — P1
- **Files:**
  - `src/background/ws-bridge.js` (`connect`, `scheduleReconnect`, keepalive alarm);
  - `src/background/alarms.js` (`ensureAlarm`);
  - `src/background/index.js`.
- **Observed:**
  - After the sidecar restarted, the extension did not reconnect for 3+ minutes. It came back only when the user opened LinkedIn or reloaded the extension.
  - Meanwhile the sidecar logged no connection attempts, and `curl` from Windows to `localhost:9333` worked (WSL `networkingMode=mirrored`).
  - The service worker console showed one `ERR_CONNECTION_REFUSED`, most likely from the 1 s restart gap.
  - Both the reconnect alarm (30 s) and the 1-minute keepalive alarm should have called `connect()`. Neither visibly did.
- **First, find out why. Hypotheses to test, in order:**
  1. **Worker not woken.** The worker was evicted and the alarms didn't wake it, or `ensureAlarm` found an existing `ws-keepalive` alarm with the same period that Chrome had dropped. Alarms can be lost when an extension is reloaded or updated while a worker is starting.
  2. **Stuck socket.** A `WebSocket` stuck in `CONNECTING` (half-open through the mirrored-network relay) makes every later `connect()` return early.
  3. **Stale backoff.** An exception in the `close` path before `scheduleReconnect()` runs would leave no reconnect scheduled.
- **Fix (after diagnosis):**
  - **Connect timeout:** if a socket is still `CONNECTING` after 10 s, close it and schedule a reconnect.
  - **Recreate the keepalive alarm:** on every worker start and every `onStartup`/`onInstalled`, recreate `ws-keepalive` instead of only adding it when missing.
  - **Record each attempt:** log every connect attempt to `chrome.storage.local['wsBridge.lastAttempt'] = {at, result, error}`. ER-03 reports this.
- **AC:**
  - Jest: a socket stuck in `CONNECTING` is replaced after 10 s, and the keepalive alarm is recreated on init.
  - Smoke: kill and restart the sidecar; the extension reconnects within 75 s with no page activity.
  - Manual on Windows Chrome: the same test, idle for 10 minutes.

---

## Part 1 — Hands-off upgrades

### SU-01 · `fusenlink upgrade`: one command to build, deploy, and reload — P2
- **Files:** `cli/bin/fusenlink.js`, new `scripts/deploy.js`, `package.json`, `dev-reload.js` (reuse its reload call).
- **Today:** `npm run build`, then a hand-written rsync to `C:\Users\cklau\Downloads\fusenlink`, then the user clicks reload in `chrome://extensions`, then refreshes LinkedIn tabs.
- **Fix:**
  1. **Deploy step:** `scripts/deploy.js` builds, then copies `manifest.json`, `dist/`, `icons/` and the `*.html` pages to the deploy target. The target is `FUSENLINK_DEPLOY_DIR`, or `deployDir` in `~/.fusenlink/config.json`.
     - It copies atomically: into `<target>.new`, then swaps directories.
     - It writes `dist/build-info.json` with `{version, gitSha, builtAt}`.
     - If the target and source are the same folder (loading from the repo), it skips the copy.
  2. **Command:** `fusenlink upgrade` runs the deploy step and then calls `POST /api/system/reload`. It waits for the extension to reconnect and checks that the reconnected extension's `buildInfo.gitSha` matches the deployed one (see ER-03). It prints `Upgraded <old> → <new>`.
  3. **Busy check:** if a run is active (`activeRuns` not empty), it refuses with `run in progress; retry or pass --force`. A reload kills the run mid-way.
- **AC:**
  - Jest: the deploy step copies only the listed files, and the atomic swap leaves the old copy intact when the copy fails.
  - The CLI refuses while a run is active.
  - Manual: one command takes the Windows Chrome copy to a new git SHA with no clicks.

### SU-02 · Refresh LinkedIn tabs after an extension reload — P2
- **Files:** `src/background/index.js` (`onInstalled` with `reason === 'update'`), `src/content/index.js`, `src/background/run-dispatch.js`.
- **Problem:**
  - After `chrome.runtime.reload()`, open LinkedIn tabs keep the old content script. That script's `chrome.runtime` is invalidated.
  - Runs then fail with "Receiving end does not exist", and injected buttons stop working.
  - FL-hardening removed `executeScript` re-injection because it registered duplicate listeners into **live** scripts.
- **Fix:**
  1. **On update:** in `onInstalled`, when `reason === 'update'` or this is the first start after a reload, inject `dist/content.bundle.js` with `chrome.scripting.executeScript` into each `*://*.linkedin.com/*` tab. The `scripting` permission is already granted.
  2. **Once per page:** the content script sets a page-global marker keyed by the build's `gitSha` in an isolated-world property. A second copy of the same build exits immediately, which prevents the old double-listener bug.
  3. **Old copies tear down:** an orphaned old content script detects that `chrome.runtime?.id` is undefined on its next timer or event. It then removes its injected buttons and overlay and stops its URL watcher, so the new copy owns the page.
  4. **Fallback:** if injection fails (tab discarded or still loading), `dispatchRun` treats "Receiving end does not exist" on an idle tab as retryable. It reloads that tab once, then retries. Today it retries only after its own navigation.
- **AC:**
  - Smoke: open the fixture LinkedIn tab, reload the extension through the sidecar, then `fusenlink run accept-invites` succeeds with no manual refresh. Exactly one set of injected buttons appears.
  - Jest: a second copy of the same build is a no-op; the orphaned script tears down.

### SU-03 · The sidecar upgrades itself — P3
- **Files:** `sidecar/server.js`, new `sidecar/supervisor.js`, `launch-chrome.js`, `DEV.md`.
- **Today:** a sidecar code change needs someone to kill the process and start it again (done by hand twice on 2026-10-20).
- **Fix:**
  1. **Supervisor:** `node sidecar/supervisor.js` (and `npm start`) runs `server.js` as a child process. It watches `sidecar/*.js` and `cli/lib/*.js`, and restarts the child when they change, debounced by 1 s.
  2. **Wait for idle:** it doesn't restart while a `/api/run` request is in flight. It waits up to 30 min, then restarts anyway and logs it.
  3. **Crash restart:** it restarts a crashed child with backoff (1 s, then 2, 4, up to 30 s).
  4. **Trace buffer survives:** before exiting, the child writes the trace ring buffer and the ER-02 error buffer to `~/.fusenlink/buffers.json` (0600). The new child reloads them, so `fusenlink logs` survives an upgrade.
  5. **Upgrade does both:** `fusenlink upgrade` (SU-01) also restarts the sidecar when its files changed. After SU-00, the extension reconnects by itself.
- **AC:**
  - Test: editing `server.js` restarts the child, and `/api/health` answers again within 3 s.
  - Logs from before the restart are still returned.
  - No restart while a fake `/api/run` is pending.

### SU-04 · Version handshake — P3
- **Files:** `src/background/ws-bridge.js`, `sidecar/server.js`, `cli/bin/fusenlink.js`.
- **Fix:**
  - **Hello message:** on connect, the extension sends `{type:'hello', buildInfo, manifestVersion, clientId}`.
  - **Health output:** `/api/health` returns `extension: {connected, buildInfo, connectedAt, lastSeenAt}`. `fusenlink health` prints the build and warns when it differs from the repo's `dist/build-info.json` ("extension is running an older build; run `fusenlink upgrade`").
- **AC:** a sidecar test checks that `hello` populates `/api/health`; a CLI test checks the warning on a SHA mismatch.

---

## Part 2 — Errors reach the sidecar

### ER-01 · Capture errors in the extension — P2
- **Files:**
  - new `src/shared/error-reporter.js`;
  - `src/background/index.js`, `src/content/index.js`, `src/ui/popup.js`, `src/ui/options.js`;
  - `src/background/message-router.js` (catch block), `src/content/engine.js` (step errors);
  - `src/shared/messages.js`.
- **What to capture:**
  1. **Uncaught errors:** in every context (background worker, content script, popup, options), `self.addEventListener('error')` and `'unhandledrejection'`.
  2. **Reported errors:** `reportError(source, err, context)`, called from:
     - the router's `catch` (it currently only does `console.error` and `{error}`);
     - engine step failures and run aborts;
     - `chrome.runtime.lastError` paths that are currently swallowed (`sendMessage` helpers and `sendToTab`);
     - `ws-bridge` connect failures;
     - and every place that already shows a user-facing warning, such as the daily-limit toast.
  3. **Entry shape:** `{at, source:'background'|'content'|'popup'|'options', level:'error'|'warn', message, stack (first 2 KB), context: {action?, playbookId?, runId?, url (path only, no query string)?}, buildSha, count}`.
- **Privacy:** never include message bodies, AI prompts, cookies, or the session in `context`. URLs are path-only, because LinkedIn query strings can carry names. Apply this in `reportError`; don't rely on callers.
- **Dedupe:** an identical `message`, `source` and `action` within 60 s increments `count` instead of adding a new entry.
- **Transport:**
  - **Content and UI pages:** send `MSG.REPORT_ERROR`. Add it to `CONTENT_SCRIPT_ACTIONS`. The router validates its size (8 KB) and rate (20 per minute per tab).
  - **Background:** sends over WS as `{type:'extError', entry}` when connected.
  - **Offline buffer:** otherwise the background appends to `chrome.storage.local['errors.pending']`, capped at 200 entries (oldest dropped). It flushes the buffer on connect.
- **AC:**
  - Jest: a thrown error in a router handler produces one entry with action context.
  - A rejected promise in the content script produces one entry.
  - Dedupe merges repeated errors.
  - The offline buffer caps at 200 and flushes on connect.
  - Privacy: an error carrying a cookie-like string in `context.session` has that field stripped.

### ER-02 · The sidecar keeps errors; `fusenlink errors` reads them — P2
- **Files:** `sidecar/server.js`, `cli/bin/fusenlink.js`, `tests/sidecar.test.js`, `tests/cli.test.js`.
- **Sidecar:**
  - an error ring buffer of 500 entries, alongside the trace buffer, with the same `bootId` and `_seq` scheme;
  - persisted in SU-03's buffer file;
  - and appended to `~/.fusenlink/errors.log` as JSON lines (0600, rotated at 5 MB), so errors survive outside the process.
- **API:** `GET /api/errors?since=<seq>&level=&source=&limit=`.
- **CLI:**
  - `fusenlink errors [--follow] [--since 10m] [--source content]`;
  - `fusenlink run --follow` also prints errors tagged with that run's `runId` inline, as `ERROR ...` lines.
- **AC:**
  - Sidecar test: `extError` messages are served by `/api/errors` in order; `since` paging works; the buffer is capped.
  - CLI test: `--follow` prints new entries.

### ER-03 · `fusenlink health` diagnoses the connection — P2
- **Files:** `sidecar/server.js`, `cli/bin/fusenlink.js`; the extension side comes from SU-00 and SU-04.
- **Fix:**
  - **Report history:** on connect, the extension sends its `wsBridge.lastAttempt` history (SU-00) and the build info (SU-04).
  - **Sidecar view:** the sidecar adds its own side: rejected WS clients (origin and reason, already logged to the console), the last connect and disconnect times, and the last ping.
  - **Output:** `fusenlink health` prints, for example: `Extension: not connected (last seen 4m ago; last disconnect 4m ago: socket closed; 0 attempts since — the extension's worker is probably asleep: open the FusenLink popup or a LinkedIn tab)`.
  - **Sidecar-only cases:** the health output covers what the sidecar can see by itself: no attempts at all, attempts rejected (with the reason), or attempts that connect and then drop.
- **AC:** a sidecar test covers the three cases (never connected, rejected origin, connected then dropped) with distinct messages.

---

## Risks / decisions for the user
1. **Auto-refreshing tabs (SU-02 fallback)** reloads a LinkedIn page you might be typing in.
   - Proposed: only reload idle tabs, and only during a run dispatch, never on upgrade itself. Re-injection is the primary path.
   - **Decide:** allow the fallback reload at all?
2. **Error log on disk (ER-02)** may hold LinkedIn page paths and playbook names. It holds no message text, cookies, or names from query strings.
   - **Decide:** keep `errors.log` on disk, or keep errors in memory only?
3. **A reload kills a running playbook.** `fusenlink upgrade` refuses while a run is active, unless `--force`.
   - **Decide:** is refuse-by-default right, or should it wait for the run to finish?
4. **Deploy target** is the Windows Downloads folder today (a hand-written rsync).
   - Proposed: store it in `~/.fusenlink/config.json`.
   - **Decide:** keep Downloads, or load the unpacked extension straight from a fixed folder such as `C:\fusenlink`?

## Estimate
| Item | Effort |
|---|---|
| SU-00 diagnosis + fix | 2–3 h, including a Windows Chrome repro |
| SU-01 | 2 h |
| SU-02 | 3–4 h, smoke included |
| SU-03 | 2–3 h |
| SU-04 | 1 h |
| ER-01 | 3–4 h |
| ER-02 | 2 h |
| ER-03 | 1–2 h |
| **Total** | **~16–21 h** |

Smoke runs for every `src/content` and `src/ui` change, per `tasks/commit-gate.sh --smoke`.

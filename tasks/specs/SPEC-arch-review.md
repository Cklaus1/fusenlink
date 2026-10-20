# SPEC — architecture review fixes + hands-off upgrades + self-reported errors

*2026-10-20 · branch `self-upgrade` @ 97cc647 · supersedes `tasks/specs/DRAFT-self-upgrade-and-errors.md` (its items are folded in as SU-* / ER-*, revised per the review) · sources: four read-only reviews (background, content, sidecar/CLI, UI + cross-cutting), two live reconnect experiments on Windows Chrome*

**Goal:**
1. Fix the defects the 2026-10-20 review found in code shipped by the hardening build.
2. A new build reaches the running extension and sidecar with no clicks.
3. Every extension error reaches the sidecar, where `fusenlink` can read it.

**Severity:**
- **P0:** security or data loss.
- **P1:** broken feature or unintended LinkedIn writes.
- **P2:** likely defect.
- **P3:** maintainability or hardening.

**Evidence from 2026-10-20 (live):**
- **Reconnect failure, twice:** the extension did not reconnect after a sidecar restart. Each time it stayed down for minutes, and the sidecar logged no connection attempts.
- **Reconnect worked, twice:** in controlled repeats (sidecar killed 2 s, then 200 s) it reconnected in 8.7 s and 12.8 s. So the bug is conditional.
- **Diagnosis (AR-03):** a half-open or stuck socket makes `connect()` return early, and the extension's own pings keep the worker alive.
- **Other manual steps that day:** refreshing LinkedIn tabs after a reload, and pasting the service-worker console to see errors.
- **Misleading limit message:** "Daily limit reached (undefined/undefined)" hid a non-limit reply. Fixed in 0595a64; AR-24 covers the remaining storage path.

---

## Tier A — connection reliability (everything else depends on it)

### AR-01 · Request ids are unique per sidecar boot — P2 (P1 once SU-03 restarts automatically)
- **[DONE d771067]**
- **Files:** `sidecar/server.js:307-308, 708`.
- **Problem:** `req_${++requestCounter}` restarts at `req_1` on every boot.
  - A late reply from the previous boot (for example a run's `RUN_PLAYBOOK` reply) resolves an unrelated new request.
  - The reviewer reproduced this: instance B's `GET /api/settings` was answered by instance A's run result.
- **Fix:** `${bootId}_${++requestCounter}`. A reply with an unknown id is ignored and logged at debug level.
- **AC:** sidecar test: two instances mint different prefixes, and a reply carrying the other boot's id leaves the request pending (it times out instead of resolving).

### AR-02 · ws-bridge handlers ignore events from a replaced socket — P2
- **[DONE 481f056]** [REVISED: AR-03's forced closes must use the same pattern — null `socket` first, then close, then schedule once.]
- **Files:** `src/background/ws-bridge.js:86-89, 121-196`.
- **Problem:**
  - The `close` handler sets `socket = null` and schedules a reconnect, whichever socket closed.
  - Close events are async, so after a config change (or AR-03's forced close) the old socket's close nulls the live replacement.
  - The visible results: replies get dropped and pings stop.
- **Fix:** capture `const ws = socket` in `connect()`; `open`, `message`, `close` and `error` all return early when `socket !== ws`.
- **AC:** jest with two `FakeWebSocket`s: close the first after the second opens → still connected, pings continue, no `ws-reconnect` alarm.

### AR-03 · Liveness: detect dead sockets and re-dial (SU-00 revised) — P1
- **[REVISED: Step 1 review.]**
  - **forceClose:** every forced close (steps 2 and 3) goes through `forceClose(reason)`: `const ws = socket; socket = null; try { ws.close() } catch {}; record attempt; scheduleReconnect()`. The AR-02 guard then ignores the late close event, so exactly one reconnect is scheduled.
  - **Fast retries don't escalate:** in-worker fast retries do not touch `reconnectAttempts` or `reconnectDelay`; only the alarm fallback does. Otherwise a sidecar that is down hits the 30-minute backstop after about 15 minutes instead of about 100.
  - **Timeout only against a ponging sidecar:** the inbound timeout is armed only after the first `pong` on that socket. An older sidecar, which never pongs, must not cause flapping.
  - **Suspended worker:** if the ping tick itself runs more than 45 s late (worker suspended, or laptop sleep), it resets `lastInboundAt` instead of closing. A spurious reconnect fails a pending `/api/run` on the sidecar.
  - **Same commit:** the sidecar pong ships in the same commit.
  - **Step 4 dropped:** the alarm-path stale check can't be tested separately, and the 45 s tick covers it.
  - **Attempt ring storage:** stored in `chrome.storage.local['wsBridge.lastAttempts']` so it survives worker restarts.
  - **CONNECTING AC:** also assert the first instance was `close()`d.
  - **Depends on AR-04,** so retries always carry `client=`.
- **Files:** `src/background/ws-bridge.js`, `sidecar/server.js:390-411`.
- **Diagnosis:**
  - `connect()` returns early while `socket` is OPEN or CONNECTING (`ws-bridge.js:122-124`). Only a `close` event replaces it.
  - A half-open OPEN socket gets no `close`: for example, the sidecar died but the mirrored-network relay kept the TCP connection.
  - The bridge keeps pinging that socket every 20 s, which keeps the MV3 worker alive (Chrome ≥116). So module state never resets, and every alarm's `connect()` is a no-op.
  - This explains "no attempts reach the sidecar" and why reloading the extension (a new worker) fixed it.
  - The draft's hypotheses 1 (alarms lost) and 3 (exception before reschedule) have no code evidence. Dropped.
- **Fix:**
  1. **Pong:** the sidecar answers `{type:'ping'}` with `{type:'pong'}`.
  2. **Inbound timeout:** the bridge records `lastInboundAt` on every message. In the ping tick, if nothing has arrived for ≥45 s, it calls `socket.close()` and schedules a reconnect.
  3. **Connect timeout:** if the socket is still `CONNECTING` after 10 s, it is closed and a reconnect is scheduled.
  4. **Stale check on alarms:** when an alarm fires with a non-null `socket` whose last inbound message is more than 60 s old, the alarm force-closes it instead of returning.
  5. **Fast retry:** after a close, the bridge retries in-worker at 1 s, 2 s and 4 s (setTimeout) before falling back to the 30 s alarm. A sidecar restart then costs seconds, not ≥30 s.
  6. **Attempt record:** every `connect()` call writes `wsBridge.lastAttempts` (a ring of 10: `{at, outcome: 'dialed'|'skipped-open'|'skipped-connecting'|'opened'|'closed'|'timeout', readyState}`). ER-03 reports it.
- **Not done:** the draft's "recreate `ws-keepalive` on every worker start". It would push the 1-minute alarm back on every wake (the FL-15 anti-pattern). Recreating it only in `onInstalled`/`onStartup` is fine.
- **AC (jest, FakeWebSocket + fake timers):**
  - OPEN with no inbound for 60 s → old socket closed and a new dial follows.
  - CONNECTING for 10 s → a second instance is created.
  - A pong inside the window → no close.
  - Close → retries at 1, 2 and 4 s, then the alarm.
  - The attempt ring is capped at 10.

### AR-04 · Alarm-driven wakes dial with the loaded config and client id — P2
- **[REVISED: build before AR-03, its prerequisite.]**
- **Files:** `src/background/ws-bridge.js:96-105`.
- **Problem:** when an alarm wakes the worker, its listener calls `connect()` before `loadSidecarConfig()` and `loadClientId()` have resolved. The dial then has:
  - no `?client=`, which bypasses the FL-21 second-profile check;
  - and the default host and port, which ignores a configured sidecar.
- **Fix:** a module `ready` promise; every `connect()` path awaits it.
- **AC:** seed port 9444 and a client id; fire the alarm listener before init resolves → exactly one socket, and its URL has `:9444` and `client=`.

### AR-05 · Smoke: sidecar restart → extension reconnects — P1 (test infrastructure)
- **[REVISED: dev-loop.]** Kill the sidecar inside the existing FL-22 45 s idle window (kill at +5 s, respawn at +8 s, assert reconnected by +45 s). The smoke's wall-clock time doesn't grow.
- **Files:** `tests/e2e/smoke.cjs`.
- **Fix:**
  - New scenario: kill the private sidecar, respawn it with the same port and token, and expect `extensionConnected` within 20 s (after AR-03), with no page activity.
  - Place it before the `logs` scenario.
- **Note:** headless Chromium does not evict workers like Windows Chrome, so a manual Windows check stays in the report.

### AR-11 · The sidecar binds to loopback only — P1 (security)
- **[REVISED: Step 1 review.]**
  - **Listen API:** `createSidecar({host})` and `listen()` bind both `127.0.0.1` and `::1` (Windows `localhost` may resolve to `::1` first). Never `*`.
  - **EADDRINUSE:** `main()` maps the `listen()` rejection to the same exit-1 "token unchanged" message.
  - **Smoke:** needs no change.
- **Files:** `sidecar/server.js:748-757, 793`.
- **Problem:**
  - `main()` calls `server.listen(PORT)` with no host, which binds `*` dual-stack. Jest tests `createSidecar().listen()` instead, which binds `127.0.0.1`.
  - Under WSL `networkingMode=mirrored`, `*` is reachable from the LAN.
  - The `/ws` guard checks headers only. A LAN client can claim `Host: localhost` and a `chrome-extension://` Origin, become the extension socket whenever the real one is down, and receive CLI requests: `aiConfigure` with API keys, and session replies.
- **Fix:**
  - `main()` uses `sidecar.listen()` with host `FUSENLINK_HOST`, default `127.0.0.1`.
  - **Verify live** that Windows Chrome still reaches `localhost:9333` (mirrored mode shares loopback). If it doesn't, bind `127.0.0.1` and `::1` explicitly, never `*`.
  - `main()` resolves the real port after listen.
- **AC:**
  - A child-process test (temp HOME) checks the bind address is `127.0.0.1`, the token file is created 0600 after the bind, and the file is untouched on EADDRINUSE.
  - Manual and live: `curl` from Windows works, and the extension reconnects.

---

## Tier B — P1 defects

### AR-06 · Reply detection never runs on its own — P1
- **[DONE 6faef41]**
- **Files:** `src/background/reply-detector.js:42`.
- **Problem:**
  - `chrome.alarms.create(…, {periodInMinutes: 360})` runs on every worker wake, which happens about once a minute (keepalive and tab messages).
  - So the 6-hour alarm never fires, and drip sequences never stop when someone replies. FL-15 missed this file.
- **Fix:** `ensureAlarm`.
- **AC:** add the reply detector to the `test.each` in `tests/alarms.test.js`. It fails today.

### AR-07 · "Save Limits" in Options makes 14 playbooks unlimited — P1
- **[DONE 0f072a4]** [REVISED: the options-form AC was dropped. The router merge covers it; the form's own key conflation moved to AR-37.]
- **Files:** `src/ui/options.js:81-95`, `src/background/message-router.js:305-321`, `src/background/daily-limits.js:28-31, 52-53`.
- **Problem:**
  - `SET_DAILY_LIMITS` replaces the stored map, and the form sends 6 keys. Every missing key then counts as unlimited.
  - The popup merges the defaults on top, so it still shows "0/25" while nothing enforces it.
- **Fix:**
  - The router merges: `{...DEFAULT_DAILY_LIMITS, ...stored, ...cleaned}`.
  - `getLimits()` and `GET_DAILY_LIMITS` return the merged map. `0` still means unlimited explicitly.
- **AC:**
  - Router test: with nothing seeded, `SET_DAILY_LIMITS` with 6 keys, then 26 `claimRun('send-message')` → the 26th is refused (limit 25).
  - Options test: the saved map contains every default key.

### AR-08 · Anthropic-style providers: the popup disables AI playbooks and Test Connection says it failed — P1
- **[DONE 6089dca]** [REVISED: the permission check moved above the provider branch. For `api.anthropic.com`, `hasHostPermission`'s cloud skip (`ai-client.js:74`) still returns true until AR-25.]
- **Files:** `src/background/ai-client.js:162-168`, `src/ui/popup.js:94, 263-278`, `src/ui/options.js:386-391`.
- **Problem:** Anthropic endpoints have no `/models`, so `getStatus` returns `reachable: undefined`. The popup and options treat that as unreachable. This affects the user's own TrainLoop gateway.
- **Fix:**
  - `getStatus` for anthropic and anthropic-proxy returns `{reachable: true, probed: false}`. It returns `false` only when the host permission is missing.
  - Options shows "Configured (no probe endpoint)".
  - The popup gate becomes `configured && reachable !== false`.
- **AC:** popup test with `{configured:true, reachable:undefined}` → no banner and Run enabled; ai-config test for anthropic-proxy.

### AR-09 · A Skip or Escape at a review gate leaves the write step's `var` stale and ignores `required` — P1
- **[REVISED: Step 1 review.]**
  - **Both branches:** apply the fix to the interactive branch too (`engine.js:651-655`).
  - **ai-comment:** a gate Skip on its required clicks stops the whole feed run. The per-post skip is the playbook's own prompt option, which is unchanged.
  - **send-message:** its `typeText` becomes `required: true` (data change, version bump), so a skipped type ends the run before Send.
  - **Skipped writes are logged:** a skipped non-required write sets `var=false` and logs "skipped".
  - **Concrete ACs (replacing the probe inversion):**
    - send-message with `showPrompt → 'Skip'` → `storeData` is not called and the result is `stopped`;
    - a loop of 2 `click var:'sent'` with approve then skip → `processedCount === 1`.
- **Files:** `src/content/engine.js:650-686`.
- **Problem:**
  - Skip returns before the handler runs, so `vars[step.var]` keeps the previous iteration's value, and `required: true` is never enforced.
  - In `send-message`, skipping the Send click still runs `processedCount = 1`, "Message sent!" and `storeData outreach message_sent`. That is a false outreach record.
  - In loops, one approval followed by one skip counts 2.
- **Fix (engineering decision):**
  - On Skip, Escape or an unknown answer: if the step has a `var`, set it to `false`, and increment `skippedCount`.
  - If the step is `required`, end the run as `{stopped: true, reason: 'skipped by user'}`. This is not an error, and nothing after it runs.
- **AC:** jest with `showPrompt` mocked to `'Skip'`:
  - the loop case gives `processedCount === 0`;
  - the required case runs no later steps, records nothing, and returns `stopped`.
  - Invert the reviewer's probe assertions to get these tests.

### AR-10 · The bulk inbox queue re-runs the current thread and can strand itself — P1
- **[REVISED: testability.]** Add a `navigateTo(url)` indirection in `content/index.js` that tests mock, and assert on it rather than on `location.href` (jsdom can't navigate).
- **Files:** `src/content/index.js:39-43, 220-269, 286-351`, `src/ui/ai-panel.js:500-508`.
- **Problem:**
  - **Dead guard:** `checkAutoRunParam` removes `?__fl-run` before `resumeBulkQueueIfPending` (t+2 s) checks for it, so the guard never holds. The resume then clicks the current card and navigates with a new token.
  - **Effects:** a double toggle (star or un-star, Other or back to Focused) on the last thread, and a skipped conversation mid-queue.
  - **Stranded queue:** a refused run (daily limit, not found, already running) never clears `pendingBulk`. It has no expiry, so every later visit to `/messaging/` hijacks navigation.
- **Fix:**
  - A module flag `autoRunHandled`, set by `checkAutoRunParam` and checked by the resume.
  - Re-read `pendingBulk` inside the timer.
  - Any refusal or error removes the queue.
  - Queues older than 10 min are dropped.
- **AC (jsdom, fake timers, `index.js` imported in isolation):**
  - A hand-off landing on the last item → `location.href` assigned 0 times.
  - A `daily_limit` refusal → no `pendingBulk` left.
  - A 15-minute-old queue → ignored and removed.

---

## Tier C — self-reported errors (ER)

### ER-01 · The extension captures and forwards errors — P2
- **[REVISED: `ws-bridge.js:221` is the transport (`pushEvent`), not an error site; `data-store.js:218` is a cap warning, logged at warn level. `sendMessage` reports "Extension context invalidated" as `orphaned`; see SU-02.]**
- **Files:**
  - new `src/shared/error-reporter.js`;
  - `src/shared/storage.js` (`sendMessage`);
  - `src/background/{index,message-router,ws-bridge,scheduler,data-store,playbook-store}.js`;
  - `src/content/{index,engine}.js`;
  - `src/ui/{popup,options}.js`;
  - `src/shared/messages.js`.
- **What it captures:**
  - `reportError(source, err, context)`, plus `error` and `unhandledrejection` listeners in every context.
  - The entry shape is in the draft, with a privacy filter in the reporter: only allowlisted `context` keys (`action`, `playbookId`, `runId`, `step`, `path`) are kept, and URLs are reduced to their path.
- **Dedupe:** the same message, source and action within 60 s increments `count`.
- **Transport:**
  - **Content and UI pages:** send `MSG.REPORT_ERROR`. Add it to `CONTENT_SCRIPT_ACTIONS`. The router caps the size at 8 KB and the rate at 20 per minute per tab.
  - **Background:** sends `{type:'extError'}` over WS when connected.
  - **Offline buffer:** otherwise it writes `errors.pending` (cap 200), flushed on connect.
- **Hook points (the review's inventory, highest value first):**
  - router catch `:507`;
  - engine run error `:282/524`;
  - content `:192, 221-229, 444`;
  - `sendMessage` in `shared/storage.js`, which now distinguishes "extension context invalidated" (orphaned) from an empty reply;
  - ws-bridge `:191-196, 221`;
  - scheduler `:214, 224`;
  - data-store `:30, 218`;
  - playbook-store `:48, 191, 230, 258`;
  - popup `:684, 696, 712`;
  - options `:49, 94`.
- **Folded in:**
  - **AR-28:** each `init*` in `background/index.js` is wrapped in try/catch with `reportError`, and the bridge initialises first.
  - **AR-24:** `daily-limits.read()` rejects on `chrome.runtime.lastError`.
- **AC:**
  - A thrown router handler → one entry with its action.
  - A content-script rejection → one entry.
  - Dedupe merges repeats.
  - The offline buffer caps at 200 and flushes on connect.
  - Non-allowlisted context keys are dropped.
  - An init throw still initialises the bridge.
  - `claimRun` with a storage lastError → `{error}` mentioning the cause, and the next call succeeds.

### ER-02 · The sidecar keeps errors; `fusenlink errors` reads them — P2
- **Files:** `sidecar/server.js`, `cli/bin/fusenlink.js`.
- **Sidecar:**
  - A 500-entry ring with its own `seq` (separate from traces). The API documents this.
  - It also appends to `~/.fusenlink/errors.log` with `appendFileSync` mode 0600, rotating by rename at 5 MB, under `homeDir`.
- **API:** `GET /api/errors?since=&level=&source=&limit=`.
- **CLI:** `fusenlink errors [--follow] [--since 10m] [--source content]`. `run --follow` also polls errors and prints those whose `runId` matches.
- **AC:**
  - Sidecar test: order, `since` paging, the cap, and the file being 0600.
  - CLI test: `--follow` prints new entries from a changing stub.

### ER-03 · `fusenlink health` explains the connection — P2
- **Files:** `sidecar/server.js`, `cli/bin/fusenlink.js`.
- **Sidecar records:**
  - HTTP-layer counters: TCP connections, `upgrade` events (a passive listener), and `clientError`s;
  - a ring of `verifyClient` rejections with the reason;
  - the last connect, disconnect and pong times.
- **Extension reports:** the attempt ring (AR-03) inside `hello` (SU-04).
- **Where it's served:** on an authenticated `GET /api/diag`. `/api/health` stays minimal, since it is unauthenticated.
- **CLI output:** it prints the diagnosis, for example "not connected; last seen 4m ago; 0 upgrade attempts since — the extension isn't dialing: open the FusenLink popup".
- **AC:** sidecar tests for never connected, rejected origin, and connected-then-dropped, each with a distinct message.

---

## Tier D — hands-off upgrades (SU, revised)

### SU-04 · Version handshake — P2 (moved before SU-01)
- **[REVISED: blocking conflict with `check:dist`.]**
  - **Build id:** the webpack `[contenthash]` of the background and content bundles (deterministic, no clock, no git SHA), written to `dist/build-info.json` and read at runtime with `fetch(chrome.runtime.getURL('dist/build-info.json'))`, not imported.
  - **Comparisons:** `hello.buildInfo.hash` is compared with the repo's file, and SU-01 waits for that hash.
- **Fix:**
  - The build writes `dist/build-info.json` (`{version, gitSha, builtAt}`) and the bundles import it.
  - On open, the extension sends `{type:'hello', buildInfo, manifestVersion, clientId, attempts}`. The sidecar stores it on the socket (`ws._hello`) and serves it from `/api/diag`.
  - `fusenlink health` warns when the build differs from the repo's `dist/build-info.json`.
- **AC:** a sidecar test that `hello` populates `/api/diag`; a CLI test for the warning.

### SU-01 · `fusenlink upgrade` — P2
- **[REVISED: compare `buildInfo.hash`, not the git SHA. `getActiveRuns` exposes run-dispatch's existing `activeRuns` map. Create `scripts/`.]**
- **Files:** new `scripts/deploy.js`, `cli/bin/fusenlink.js`, `src/background/message-router.js` (new `getActiveRuns`, bridge and extension tiers only), `sidecar/server.js` (route).
- **Deploy step:**
  - Builds, then copies `manifest.json`, `dist/`, `icons/` and `*.html` to the deploy dir. The dir comes from `FUSENLINK_DEPLOY_DIR`, or from `deployDir` in `~/.fusenlink/config.json`.
  - It writes into `<dir>.new` and then swaps. The unpacked extension id is keyed by path, and the swap keeps the path.
  - It skips the copy when the target is the repo itself.
- **Upgrade sequence:**
  1. Refuse if `getActiveRuns` is non-empty, unless `--force`. The help text warns that `--force` leaves an in-page run that can't be stopped.
  2. Deploy.
  3. Call `POST /api/system/reload`.
  4. Wait for a **new** connection whose `hello.buildInfo.gitSha` equals the deployed one (up to 90 s). The old socket looks alive until Chrome closes it, so connection state alone isn't proof.
  5. Print `Upgraded <old> → <new>`.
- **AC:**
  - Jest: the deploy copies only the listed files, and a failed copy leaves the old dir intact.
  - The CLI refuses while runs are active.
  - Stubbed sidecar: upgrade waits for a hello with the new SHA.
  - Manual: Windows Chrome reaches the new SHA with no clicks.

### SU-02 · Inject the new content script into open LinkedIn tabs after a reload — P2
- **[REVISED: Step 1 review.]**
  - **Separate worlds [INFERENCE]:** after `chrome.runtime.reload()` the injected copy probably runs in a new isolated world and can't see the orphan's globals. So orphan self-teardown (step 3) is the primary defence.
  - **Guard semantics:** the guard (step 1) only prevents a second live copy in the same world. The slot holds `{nonce, teardown}`, keyed by a per-worker-boot nonce passed through `executeScript` `args`, not by build id.
  - **Per-tab try/catch:** each tab's `executeScript` is wrapped in try/catch (discarded tabs, error pages).
  - **Reload signal:** a `chrome.storage.session` flag, set by the `systemReload` handler, covers a reload where `onInstalled` doesn't report `update`.
  - **Orphan message:** the orphan's toast says "FusenLink was updated — refresh this tab" instead of "Could not check the daily run limit".
  - **Comment:** rewrite the `run-dispatch.js:9-13` header comment.
- **Files:** `src/background/index.js` (`onInstalled` with reason `update`, or the first start after a reload), `src/content/index.js`, `src/ui/button-injector.js`, `src/content/url-watcher.js`.
- **Fix (per the content review):**
  1. **Guard first:** before any listener is registered, the content script checks `globalThis.__fusenlinkContent` in the isolated world. If the same build is already present, it exits; otherwise it claims the slot.
  2. **Inject on update:** `onInstalled` (`update`) runs `chrome.scripting.executeScript({files:['dist/content.bundle.js']})` on each `*://*.linkedin.com/*` tab. The `scripting` permission is already declared, which resolves AR-39.
  3. **Orphan teardown:** an orphan (`!chrome.runtime?.id`) tears down on its next url-watcher or timer callback: `stopWatching()` (keep the function; DRAFT-cleanup CL-03 must not delete it), remove its buttons, hide the overlay, remove the panel.
  4. **Build tag:** injected button containers carry the build id. The injector replaces foreign-build containers instead of treating them as already present.
  5. **No page reloads:** if injection fails, `dispatchRun` returns the error "refresh the LinkedIn tab (extension was updated)". It does not reload pages, which avoids losing what the user is typing.
- **AC:**
  - Jest: importing twice in isolation → the second copy registers no listeners.
  - An orphan tears down (no `[data-playbook-injected]` left, and the watcher removed).
  - Foreign-build buttons are replaced.
  - Smoke: open a fixture tab, reload the extension through the sidecar, then `fusenlink run accept-invites` succeeds with no refresh, and exactly one set of buttons is present.

### SU-03 · Sidecar supervisor — P3
- **[REVISED: timings in the ACs are generous (10 s) or covered by a supervisor state-machine test with fake timers.]**
- **Files:** new `sidecar/supervisor.js`, `sidecar/server.js`, `launch-chrome.js`, `package.json`, `DEV.md`.
- **Fix:**
  - **Child process:** the supervisor runs `server.js` as a child with an IPC channel.
  - **Watch:** it watches `sidecar/*.js` and `cli/lib/*.js`, and restarts the child, debounced by 1 s.
  - **Wait for idle:** while a `/api/run` is pending (the child reports this over IPC), it waits up to 30 min.
  - **Crash backoff:** 1, 2, 4, up to 30 s.
  - **Signals:** it forwards SIGTERM and SIGINT, so the smoke's `kill()` leaves no orphan holding the port.
  - **Buffers:** the child snapshots the trace and error buffers *with the same `bootId`* to `~/.fusenlink/buffers.json` (0600). The new child restores them, and `--follow` loops don't reprint.
  - **Launchers:** `launch-chrome.js` spawns the supervisor, and `npm start` uses it.
- **AC:**
  - Editing `server.js` → `/api/diag` answers again within 3 s, and the logs are preserved.
  - No restart while a fake run is pending.
  - SIGTERM on the supervisor leaves no listener on the port.

---

## Tier E — P2 defects

### AR-12 · Saving the AI config merges instead of replacing — P2
- **[REVISED: also `getStatus(candidate)` merges over the stored config, so Test Connection checks what would actually be saved (e.g. `prependUser` is kept).]**
- **Files:** `src/background/ai-client.js:115-142`.
- **Problem:**
  - Options drops `prependUser` (the `/no_think` the TrainLoop gateway needs).
  - `fusenlink ai configure --model x` resets `baseUrl` and the provider to their defaults.
- **Fix:** merge over the stored config before validating. An explicit `''` still clears a field.
- **AC:** seed the gateway config, `saveConfig({model})` → the other fields are unchanged.

### AR-13 · A failed run is shown as "Completed" — P2
- **Files:** `src/content/engine.js:282-286, 309-323, 524-528`, `src/ui/overlay.js:130-139`.
- **Fix:** `_finalize` adds `Failed – <error>`. `showSummary(text, {error:true})` keeps the error state and colour and hides after 20 s.
- **AC:** an engine test where a step throws → the summary matches `/^Failed/`; an overlay test where the error summary is still shown after 5 s.

### AR-14 · The migration log is unreadable to both UIs — P2
- **Files:** `src/background/playbook-store.js:306`, `src/ui/options.js:267-275`, `src/ui/popup.js:137-148`.
- **Fix:** a shared `readMigrationLog()` that accepts the `{entries}` shape; add `STORAGE_KEYS.META_MIGRATIONS`. Both pages use it.
- **AC:** seed the log → `#migrationLog` lists it and the popup banner appears.

### AR-15 · One reply shape for `RUN_PLAYBOOK`; the popup stops saying "Started!" on a refusal — P2
- **[REVISED: Step 1 review.]**
  - **Status mapping:** `statusForExtensionError` maps `daily_limit` → 429.
  - **CLI output:** the CLI `run` command prints the error body as JSON on stdout before exiting 1, which keeps the FL-08 smoke scenario working. `runFailed` is removed.
  - **Tests:** `tests/cli.test.js:74-79` is rewritten to the 429 shape. The original AC "existing CLI tests stay green" was false.
  - **Gate:** smoke required.
- **Files:** `src/background/run-dispatch.js`, `src/ui/popup.js:352-388`.
- **Fix:**
  - `dispatchRun` normalises a content reply `{status:'error', data:{error,…}}` to `{error, ...data}`.
  - The popup shows refusals.
  - "Open LinkedIn tab" uses the returned `tabId` and closes from the callback (UI review F8).
  - The scheduler and CLI are adjusted to the one shape.
- **AC:** a popup test where `daily_limit` shows a limit message; an `already_running` test that focuses tab 42; the existing scheduler and CLI tests stay green.

### AR-16 · The overlay's stale auto-hide timer removes the next run's overlay — P2
- **Files:** `src/ui/overlay.js:16-19, 138, 145-154`.
- **Fix:** track the timer and clear it in show and hide.
- **AC:** fake timers: `showSummary`, then `showOverlay` → still visible after 5 s.

### AR-17 · A missing required field on a `required` step fails the run; the validator checks required fields — P2
- **Files:** `src/content/engine.js:632-637, 706-722`, `src/shared/playbook-validator.js`.
- **Fix:** move `REQUIRED` into `src/shared/`. The validator reports missing fields as errors. The engine throws when `step.required`.
- **AC:** the validator rejects `{action:'click', selector:'x', required:true}`; the engine returns `result.error`.

### AR-18 · `wait` with a non-numeric `ms`; settings types — P2
- **Files:** `src/content/actions/dom.js:76-77`, `src/content/run-settings.js`, `src/shared/playbook-validator.js`.
- **Fix:**
  - `Number(ms)`. On NaN, warn and use the playbook's default delay.
  - The validator type-checks `settings.delayMs`, `maxItems`, `scrollRetries` and `securityCheckInterval`.
- **AC:** `wait` with `"50"` waits ≥50 ms; the validator rejects `delayMs: "x"`.

### AR-19 · `extract` with a missing scope returns nothing (never the whole document) — P2
- **Files:** `src/content/actions/ai.js:14-17`.
- **Fix:** use `lookupOptions`. A null scope gives all fields `null`.
- **AC:** with two posts and a `$missing` scope → all fields are null.

### AR-20 · Stop cancels a pending prompt and in-flight waits — P2
- **Files:** `src/ui/ai-panel.js` (export `cancelPrompt`), `src/content/engine.js:556-560`, `src/content/dom-ops.js:68-100`.
- **Fix:** `stop()` calls `cancelPrompt()`; `waitForElement` and `waitForNew` check `isStopRequested` every interval.
- **AC:** an engine with a never-resolving prompt → `stop()` makes `run()` resolve with `stopped` within 1 s.

### AR-21 · The accept/deny security check runs on schedule — P2
- **[REVISED: AC is jest-only, using a fake resolver with 7 buttons per page.]**
- **Files:** `src/defaults/playbooks.js` (accept-invites, deny-invites); bump the versions.
- **Fix (data only):** track `lastCheckAt`; check when `processedCount - lastCheckAt >= interval`.
- **AC:** with 7 cards per page, `checkSecurity` is called at least once by 14 processed.

### AR-22 · Sidecar routes that build replies map extension errors — P2
- **[REVISED: scope is `/api/limits` GET and `/api/session`. `/api/fragments/:name` already returns 404 and only needs a correct message.]**
- **Files:** `sidecar/server.js` (`/api/limits` GET, `/api/fragments/:name`, `/api/session`).
- **Fix:** an `{error}` reply goes through `statusForExtensionError`. The CLI `limits` command exits 1.
- **AC:** a fake `{error:'Unknown action: getDailyLimits'}` → 400 with `body.error`, and the CLI exits 1.

### AR-23 · AI routes get a timeout that fits the AI call — P2
- **[REVISED: the CLI's `ai chat` passes `{timeoutMs: 0}`.]**
- **Files:** `sidecar/server.js:654, 696`, `cli/bin/fusenlink.js` (`ai chat`).
- **Fix:**
  - A route timeout table next to `ROUTE_METHODS`: `/api/ai/chat` 180 s, `/api/ai/status` 60 s, `/api/session/save` 60 s.
  - `createSidecar({timeouts})` so tests can override it.
  - The CLI's `ai chat` has no client timeout.
- **AC:** a 50 ms override → 504 on a delayed reply, 200 within the limit.

### AR-25 · Cloud AI hosts get a host-permission request too — P2
- **[REVISED: add `ai-client.js:74` (`hasHostPermission`'s cloud skip). The Anthropic header requirement is documented SDK behaviour, not an inference. With the host permission granted, a service-worker fetch isn't CORS-gated, so the header is belt-and-braces.]**
- **Files:** `src/shared/permissions.js:27`, `src/shared/urls.js:400`, `src/background/ai-client.js:511`.
- **Problem:** native Anthropic is fetched without host permission. It works only if Anthropic sends CORS headers, which it does only with an opt-in header [INFERENCE].
- **Fix:** request the one-origin permission for every non-localhost `baseUrl` (drop the `isCloudHost` skip). Also send `anthropic-dangerous-direct-browser-access: true` for the `anthropic` provider.
- **AC:** `requestHostPermission('https://api.anthropic.com/v1')` requests `https://api.anthropic.com/*`; the header is present.

---

## Tier F — P3

| ID | Item | Files | Fix → AC |
|---|---|---|---|
| AR-26 | `senderTier` grants the privileged tier when `sender.tab` is missing | `message-router.js:57-62` | Grant the extension tier only for `sender.url` on the extension origin and `sender.id === chrome.runtime.id`. → A tab-less LinkedIn sender is blocked from `SAVE_PLAYBOOK`. |
| AR-27 [REVISED: `withLock` is non-reentrant — don't wrap `_doSync` and also keep the inner lock] | Cohort sync error paths write a stale snapshot outside the lock | `cohort-manager.js` (`_doSync` error branches) | `withLock`, re-read, set only `syncError`. → An edit during a failed sync survives. |
| AR-29 [REVISED: only `schedule <unknown>`, `seq <unknown>` and `seq delete` with no id are wrong; the rest already exit 1] | CLI usage errors exit 0 | `cli/bin/fusenlink.js` | A `usage(msg)` helper exits 2; required positionals are validated. → `schedule bogus` exits non-zero; `seq delete` with no id makes no HTTP call. |
| AR-30 | `--follow` aborts on one transient poll failure | `cli/bin/fusenlink.js:135, 460` | Tolerate failures for 30 s. → A stub that refuses twice, then answers, keeps printing. |
| AR-31 [REVISED: write with `{mode: 0o600}` plus `chmodSync`; don't import the CJS sidecar into ESM cdp-shell] | `cdp-shell` state file (holds `apiKey`) written with the umask | `cdp-shell/lib/storage.js:47` | Use `writePrivateFile`. → The file is 0600 under umask 022. |
| AR-32 | `launch-chrome.js` hard-codes CDP port 9222 | `launch-chrome.js:134, 229` | `FUSENLINK_CDP_PORT` plus a bind check. → An env override is used. |
| AR-33 | Expressions: bare identifiers, no unary minus, unterminated strings | `src/shared/expression.js` | Reject IDENT at primary position, add unary minus, throw on an unterminated string. → Validator and expression tests. |
| AR-34 [REVISED: P3 → P2; the router also ignores RUN_COMPLETE whose `result.error === 'already_running'`] | `RUN_COMPLETE` for a refusal deletes a live run's `activeRuns` | `content/index.js:88`, router | Don't send `RUN_COMPLETE` for `already_running`. → `activeRuns` stays intact. |
| AR-35 | Inbox conversation selectors are hard-coded in three copies | `ai-panel.js:465-486`, `content/index.js:128-175, 308-332` | A `linkedin.inbox` registry and one `openConversationByName()`. → Fixture tests; registry keys exist. |
| AR-36 | Storage keys outside `STORAGE_KEYS` | many (UI review F13) | Add them; a jest test fails on raw keys in `src/`. |
| AR-37 [REVISED: plus Options' limits form fills 3 inputs but submits 6 keys with hard-coded fallbacks] | Small UI defects | `options.js:35-43, 94`, `popup.js:483, 889-893, 931` | Show a toast on the silent reset and on failed limit saves; guard `contacts`; delay the blob revoke; `isAIError` handles non-strings. → One test each. |
| AR-38 | Runs don't record their source; the Load more click isn't checked | `run-dispatch.js`, `engine.js`, `playbooks.js` | `source` goes in `RUN_PLAYBOOK` and the activity log; `click $loadMore var:'loadMoreClicked'`, with one re-find before break. → The log entry has `source`; a detached-button test continues. |
| AR-40 [REVISED: AC is "push trigger has no branch filter; verified on the next push" — the repo has no workflow lint] | CI runs only for `main` and `hardening` | `.github/workflows/ci.yml` | Run on push to any branch, plus PRs. → Workflow lint. |

**Resolved or folded:**
- AR-24 → ER-01.
- AR-28 → ER-01.
- AR-39 (unused `scripting` permission) → used by SU-02.

**Not acted on (already drafted elsewhere):** async run results (RR-01), interactive mode (IM-*), and the cleanup items (CL-*) are left to their own drafts.

## Decisions (Step 2)

**Engineering decisions, made here:**
- **Skip semantics (AR-09):** Skip on a `required` write ends the run as stopped.
- **No auto page reloads (SU-02):** re-injection only; when it fails, return a clear error.
- **Busy upgrades (SU-01):** `upgrade` refuses during a run unless `--force`.
- **Deploy target (SU-01):** Downloads, via config.
- **Error log on disk (ER-02):** `errors.log` is kept on disk, 0600, with path-only URLs and allowlisted context. It is local only, like `session.json`.
- **Loopback bind (AR-11):** bind loopback, and verify live.

**needs-human (unchanged, not in this spec):** daily limits as actions per day; FL-46 and FL-47 deletions; trust-on-first-use for the extension origin.

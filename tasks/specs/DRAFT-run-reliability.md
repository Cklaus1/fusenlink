# DRAFT — not reviewed, not for execution

# Run reliability across service-worker restarts and storage limits

*2026-10-19 · base `hardening` @ fc761cd · format as `SPEC-hardening.md` · source: `tasks/report.md` opportunities, review finding 4*

**Goal:** a run FusenLink starts ends with a result someone can read, even if the MV3 worker restarts, the sidecar WS drops, or a storage write fails. All items are P3.

---

### RR-01 · Async CLI run results — P3
- **Files:** `src/background/run-dispatch.js:95` (`dispatchRun`), `:67` (`completeRun`); `src/background/message-router.js:198, 239-246`; `src/content/index.js:82-89`; `src/content/engine.js:249`; `sidecar/server.js:319` (`RUN_TIMEOUT_MS`), `:427` (`failPending`), `:642`; `cli/bin/fusenlink.js:109-147`
- **Problem:**
  - `POST /api/run` holds a WS request open until the run ends, for up to 30 min.
  - If the worker restarts, the socket closes and `failPending` answers 503 while the tab keeps running.
  - The router records the `RUN_COMPLETE` result only when `source === 'scheduler'`, so a CLI run's result is lost.
  - The content engine mints `_runId`, so the background has no id to hand back.
- **Scenario:** `fusenlink run bulk-connect` → the worker is evicted at minute 4 → the CLI exits 1 with "Extension disconnected" while the invites keep going out. Nothing records the outcome.
- **Fix:**
  1. `dispatchRun` mints the `runId`, stores it in `activeRuns`, and passes it in `RUN_PLAYBOOK`. The engine adopts it, and `RUN_COMPLETE` sends it back.
  2. `RUN_COMPLETE`, from any source, writes `{runId, playbookId, source, startedAt, finishedAt, status, result}` to a new `STORAGE_KEYS.RUN_RESULTS`, capped at 50.
  3. `/api/run` with `{async:true}` replies `{runId}` as soon as `RUN_PLAYBOOK` is delivered.
  4. New `GET /api/run/:runId` returns `running|complete|error|unknown`. It reads results first, then `activeRuns`.
  5. The CLI polls every 2 s and retries through 503s. `--follow` filters `/api/logs` by `runId=`.
- **Compatibility:** without `async`, `/api/run` blocks as it does today, so old CLIs and scripts keep working.
- **AC:**
  - Jest: an orphaned `request` run's result is stored, and the cap holds.
  - Sidecar test: the async start returns in under 1 s; `/api/run/:id` goes from running to complete, including after a fake-extension WS reconnect.

### RR-02 · AI fetch vs worker lifetime without the sidecar — P3
- **Files:** `src/background/ai-client.js:329-332` (`FETCH_TIMEOUT_MS`), `:373-395`; `src/background/ws-bridge.js:20-27, 143-146`; `src/shared/storage.js:81-91`
- **Problem:**
  - Chrome ends an extension worker when a `fetch()` response takes more than 30 s to arrive, or when one event runs past 5 min. The timeout here is 120 s.
  - With the sidecar connected, the 20 s WS ping keeps the worker alive. Popup and button runs have no keepalive.
  - `process.env.FUSENLINK_FETCH_TIMEOUT_MS` only works in jest. Webpack has no DefinePlugin, so the extension always uses 120 s.
- **Scenario:** a `draft-reply` button run against a thinking model takes 45 s, and the worker dies. The content script's `sendMessage` resolves `null` (port closed), and the step fails with no cause given.
- **Fix:** (a) default `stream: true` for OpenAI-compatible and Anthropic, then assemble the chunks; the first byte arrives early. (b) As a fallback, call `chrome.runtime.getPlatformInfo` every 20 s while a request is in flight (still to verify). (c) Add a `settings.aiTimeoutMs` user setting and drop the dead `process.env` read.
- **AC:**
  - Jest: a streamed response assembles the same as a non-streamed one, and the timeout comes from settings.
  - Manual: with the sidecar stopped, a 60 s mock LLM call from the popup succeeds.

### RR-03 · `saveSequences` / `saveSchedules` swallow write errors — P3
- **Files:** `src/background/sequence-manager.js:636-640` (10 callers), `src/background/scheduler.js:273-277` (4 callers); pattern in `src/background/data-store.js:202`
- **Problem:** both resolve even when `chrome.runtime.lastError` is set. When storage is full, a step marked sent in memory isn't saved, so the next hourly tick sends it again.
- **Fix:** move `data-store.js`'s rejecting `set()` to a shared `storageSet` in `src/shared/storage.js` and use it in all three places. Errors reach the router, which already returns `{error}`.
- **AC:** jest with `lastError` set: both saves reject, and `createSequence` / `setSchedule` return an error.

### RR-04 · Optional IndexedDB for contacts/inbox — P3
- **Files:** `src/background/data-store.js:13-14` (`MAX_ENTRIES` 2000, `MAX_ITEMS` 10000), `:212` (`trimItems`); direct readers `cohort-manager.js:364`, `reply-detector.js:173`; `src/ui/popup.js:118` (`storage.onChanged`); `manifest.json` (no `unlimitedStorage`, so a 10 MB quota)
- **Problem:** the FL-29 caps drop the oldest data, and only a `console.warn` records it.
- **Fix:**
  - Add a `DataBackend` (`get/put/query/count`) with two implementations: `storage.local` (the default) and IndexedDB (stores keyed by the merge key, with an `updatedAt` index). The `settings.dataBackend` setting picks one.
  - Migration copies in batches, verifies the counts, sets `migratedAt`, and only then removes the old keys. It is idempotent and resumable.
  - The two direct readers move to `DataStore`.
  - The background broadcasts `DATA_CHANGED` for the popup.
- **AC:** with `fake-indexeddb`, both backends pass one contract suite, and migrating 12 000 items loses none, even when interrupted.

---

## Open questions
- **OQ-1 (product):** how long to keep run results (50 runs or 7 days?), and should the popup show them?
- **OQ-2 (engineering):** does every provider (Ollama, vLLM, SGLang, OpenRouter, NIM, the gpumaster gateway) stream SSE? Does (b) beat the 30 s fetch rule? Both need a live test.
- **OQ-3 (product):** IndexedDB opt-in or default? Or add `unlimitedStorage` instead, at the cost of one more install-time permission?
- **OQ-4 (engineering):** make `/api/run` async by default in the next major CLI version?

## Dependencies / sequencing
RR-03 comes first; RR-04 reuses its helper. RR-01 changes the `RUN_PLAYBOOK`/`RUN_COMPLETE` wire format, so update `MSG` and the FL-03 sender-tier test with it. RR-02 is independent. RR-04 is last and waits on OQ-3.

## Effort
RR-03 ~0.5 h · RR-01 ~3–4 h · RR-02 ~2–3 h plus a live provider check · RR-04 ~4–6 h. Total ~10–14 h; ~6 h without RR-04.

## Test plan
- **Jest:**
  - `run-dispatch` and `message-router`: runId flow, result store, cap.
  - `ai-client`: streaming, timeout setting.
  - `sequence-manager` and `scheduler`: `lastError`.
  - `data-store`: the backend contract.
- **Sidecar** (`tests/sidecar.test.js` style, fake WS extension): async start, the `/api/run/:id` lifecycle, a reconnect mid-run, unknown id → 404, token required.
- **Smoke** (`tests/e2e/smoke.cjs`): start a run with `async`, stop the worker over CDP mid-run, and assert that `/api/run/:id` ends `complete`.
- Commit through `tasks/commit-gate.sh` (`--smoke` for RR-01).

# DRAFT — not reviewed, not for execution

# Interactive (AI agent) mode in the extension

**Goal:** a user can start an interactive run in the loaded extension (not only via cdp-shell), the agent loop survives its own actions, every AI write is approved, and a Playwright smoke test proves it end to end against a stub model.

## Items

### IM-01 · P2 · Interactive mode cannot load `page-observer` in the extension
- **Files:** `src/content/engine.js:378-383` (`await import('./page-observer.js')`), `webpack.config.js:19-26`, `dist/203.bundle.js`, `cdp-shell/lib/shell.js:329-358,428-447`
- **Problem:** the import compiles to `s.e(203)`, webpack's JSONP loader, which appends `<script src="203.bundle.js">` to the LinkedIn DOM (`publicPath: ''`). That 404s on `www.linkedin.com`. Even with a correct URL it would run in the page's main world, not the isolated world. The webpack comment says chunks are "listed in web_accessible_resources", but there are none, and `tests/manifest.test.js:9` requires that.
- **Scenario:** any `trustLevel:'interactive'` run returns `{success:false, error:'Failed to load page observer…'}` straight away. Only cdp-shell works, because it pre-evaluates the non-entry bundles.
- **Fix:** switch to a static `import { snapshot } from './page-observer.js'`. The bundle grows by about 2 KB. Then:
  - set `optimization.splitChunks: false` and add `LimitChunkCountPlugin({maxChunks:1})` so a future `import()` cannot split the bundle again;
  - rewrite the webpack comment;
  - rebuild, which removes `dist/203.bundle.js` (`clean: true`).

  cdp-shell needs no change: its chunk list becomes `[]`.
- **AC:**
  - `dist/` contains only the four entry bundles;
  - a jest test asserts that set of files;
  - `npm run check:dist` and `npm run test:e2e` (cdp-shell) stay green;
  - the IM smoke scenario (Test plan) passes.

### IM-02 · P2 · A hard `navigate` kills the agent loop silently
- **Files:** `src/content/actions/ai.js:131-177`, `src/content/engine.js:458-520`
- **Problem:** `navigate` defaults to `window.location.assign`, which unloads the content script in the middle of a cycle. `_finalize` never runs, so there is no History entry, `activeRuns` is not cleared and the CLI waits until it times out.
- **Fix:** in interactive mode, run same-origin navigation as `softNavigate`. If it falls back to a hard navigation, first finalize with `exitReason:'navigated'` and a summary.
- **AC:** an engine test where the AI proposes `navigate` gets either a pushState navigation followed by the next cycle, or a finalized result with `exitReason:'navigated'`. A hard reload never happens before finalize.

### IM-03 · P2 · There is no supported way to start an interactive run with a task
- **Files:** `src/shared/playbook-validator.js:14,84-86`, `src/content/engine.js:268-273`, `src/defaults/playbooks.js`, `cli/bin/fusenlink.js:81-90`
- **Problem:**
  - None of the 22 shipped playbooks uses `interactive`, and no UI starts one.
  - A user-authored playbook still needs non-empty `steps`, which the validator requires but `run()` ignores.
  - The task is fixed per playbook (`userRequest || description || name`), so you have to edit JSON to ask something new.
- **Fix:**
  - (a) In the validator, `steps` is optional when `trustLevel:'interactive'`, and `userRequest` is required instead.
  - (b) `run()` prefers `this.params.request`, so `fusenlink run <id> --param request="…"` works.
  - (c) Ship an `ai-agent` playbook with `trustLevel:'interactive'`, `urlPattern` `linkedin\.com`, no injected button and `maxCycles` 10 (button and popup UX are product questions, see Q1).
- **AC:** the validator accepts an interactive playbook without steps. `--param request=X` reaches the AI input as `userRequest:"X"`. `ai-agent` appears in `fusenlink playbooks`.

### IM-04 · P3 · Once-per-run egress prompt for `aiCall` in review mode (FL-07 follow-up)
- **Files:** `src/content/actions/ai.js:68-76`, `src/content/engine.js:~643-680` (review gate), `src/shared/messages.js:107`
- **Problem:** `aiCall` sends resolved page content to the configured provider without asking. Four review playbooks use it: `send-message`, `warm-visit`, `ai-draft-post` and `ai-comment`. Interactive mode sends a page snapshot every cycle.
- **Fix:**
  - Add an engine flag `_egressApproved`.
  - Before the first `aiCall` in a REVIEW run, and before cycle 1 of an interactive run, show `showPrompt` with the text "Send this page's data to <provider host>?" and the options `Send` / `Stop`.
  - Keep this separate from the write-approval batch counter, and leave `aiCall` out of `WRITE_ACTIONS`.
- **AC:**
  - The prompt shows exactly once per run, even with several `aiCall`s in a `forEach`.
  - `Stop` sends no AI request.
  - AUTO runs are unchanged (Q2).

### IM-05 · P3 · Two interactive system prompts that disagree
- **Files:** `src/background/message-router.js:544-548`, `src/content/engine.js:147-184`
- **Problem:** the router's `interactive_step` default lists `done` as an action and leaves out the rules. The engine always sends its own prompt, so the router's copy is dead and misleading.
- **Fix:** delete the router entry, or export `INTERACTIVE_SYSTEM_PROMPT` from a shared module and use it in both places.
- **AC:** there is one definition, checked by a grep test.

## Open questions
- **Q1 (product):** Is there a free-text "Ask AI" box in the popup, an injected button, or CLI only? Is `ai-agent` visible by default?
- **Q2 (product):** Should egress consent also cover AUTO playbooks that call AI (`ai-profile-review`, `inbox-analysis`, `draft-reply`, `message-person`, `intro-two`)? Is it per run, or remembered per provider host?
- **Q3 (eng):** Should a run resume after a hard navigation (persist the loop state, and resume through the FL-01 nonce hand-off), or just end cleanly?
- **Q4 (eng):** Do long AI calls outlive the MV3 worker? Measure it in the smoke test.
- **Q5 (eng, cdp-shell owner):** Should the chunk-preload code be deleted once IM-01 lands?

## Dependencies
FL-05 (allowlist and per-write prompts, built), FL-06 (trusted prompt clicks, which `answerPrompts` relies on), FL-07, FL-09 (host grant). IM-01 blocks IM-02, IM-03 and the smoke test. Coordinate with whoever owns cdp-shell.

## Effort (rough)
| Item | Effort |
|---|---|
| IM-01 | 1 h |
| IM-02 | 2 h |
| IM-03 | 2 h |
| IM-04 | 2 h |
| IM-05 | 0.5 h |
| Smoke scenario | 2–3 h |

Total is about 1.5 days, including the build-loop gates.

## Test plan
1. **Unit (jest):**
   - the dist file set;
   - interactive `navigate` handling (IM-02);
   - validator and `params.request` (IM-03);
   - the egress prompt shows once and `Stop` sends nothing (IM-04).
2. **Smoke scenario in `tests/e2e/smoke.cjs`: "interactive: agent proposes a click, user approves, run completes".**
   - **Stub AI:** start a Node `http` server on `127.0.0.1:<spare port>`. It serves `POST /v1/chat/completions` with scripted replies:
     - cycle 1: `{"reasoning":"accept","steps":[{"action":"click","element":"<accept button CSS from INVITES_HTML>"}],"done":false}`;
     - cycle 2: `{"done":true,"summary":"accepted 1"}`;
   - **Host access:** add `http://127.0.0.1/*` to `host_permissions` in the harness's *test copy* of `manifest.json`, the same way it already patches the port. This avoids the optional-permission prompt, which cannot be clicked headless. Use a real server, because `ctx.route` does not route service-worker fetches by default.
   - **Config:** `fusenlink ai configure --provider openai --baseUrl http://127.0.0.1:<p>/v1 --model stub`, then `fusenlink playbook push` for the interactive fixture if IM-03(c) is not shipped.
   - **Run:** `cli(['run','ai-agent','--param','request=accept one invite'])` on the invitations fixture, then `answerPrompts` for:
     - the egress prompt → `Send`;
     - `Confirm Action` → `Approve`.
   - **Assert:**
     - `window.__accepted === 1`;
     - the CLI result has `exitReason:'done'` and the summary;
     - the stub saw 2 requests, and the first one's input contains `userRequest` and the fixture's `pageState.url`;
     - a variant that answers `Skip` leaves `__accepted` at 0.
3. **Regression:** `npm test`, `npm run smoke` (all existing scenarios), `npm run check:dist` and `npm run test:e2e`.

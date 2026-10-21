# End-of-run report: SPEC-hardening build

Branch `hardening`: 72 commits on `main`, not pushed. Run 2026-10-19 00:24 → 04:22 (~4 h of commits, plus ~1 h of Step 0–3 setup).

## Outcome

| | Count | Items |
|---|---|---|
| **Built** | 52 tasks | FL-01–07, FL-08 (runs/day), FL-09–13, FL-15–45, FL-47 (non-deleting), FL-48–52, FL-54–56, FL-58; FL-14 was resolved before the run |
| **Revised during build** | 5 | FL-12 (use posts' own keys), FL-45 (no maxItems cap), FL-54 (moved into FL-21), FL-57 (not a vulnerability; not built), FL-02 (Origin check instead of pairing UX) |
| **Blocked** | 0 | |
| **needs-human** | 4 | FL-08 actions/day unit; FL-46 dead-file deletions; FL-47 placeholder test + `puppeteer` deletion; review finding 6 (trust-on-first-use extension origin) |

**Final gate vs baseline:**
- **Tests:** 524 → **862 passed**, 1 skipped (same skip), no new failures.
- **Smoke:** 4 → **8 scenarios**, all pass. New scenarios cover FL-01, FL-06, FL-08 and FL-22 in a real browser.
- **`check:dist`:** clean.
- **`test:e2e`:** passes.
- **Coverage:** statements 53.9% → 63.6%; message-router 8% → 91%; playbook-store 13% → 85%; sidecar 0% → ~55%.

## Implementation review (fable, read-only conformance audit)

8 findings, each reproduced before acting:

| # | Item | Disposition |
|---|---|---|
| 1 | FL-10: bulk-connect skip-only loop still unbounded | **Fixed** (skippedCount isn't progress); repro hit 300 000 skips |
| 2 | FL-11: draft-reply/star-thread/cohort-repost reported fake success | **Fixed**; a structural test found 10 unguarded clicks in 5 playbooks |
| 3 | FL-21: second Chrome profile (same unpacked id) takes over | **Fixed** (per-install client id) |
| 4 | FL-23: CLI result lost on worker restart; dead-tab activeRuns | **Partly fixed** (prune on tab close); async run API deferred, since the FL-22 keepalive makes it rare |
| 5 | FL-35: traceValues opt-out unreachable | **Fixed** (user setting) |
| 6 | FL-02: any installed extension passes without the ID pin | **needs-human**: trust-on-first-use would have locked the user out today when they switched between the Downloads and projects copies |
| 7 | FL-45: counts clicks, not card state changes | **Deferred**: needs LinkedIn's live post-accept DOM; the proven overcount is fixed |
| 8 | FL-16: fragment selector keys unchecked | **Fixed** |

Plus a pre-existing raw-NUL cleanup in reply-detector.

## Lessons digest

12 rules: 4 process, 5 tooling/shell, 3 domain.

Most likely to recur:
- *"An intermittent failure needs ≥3 isolated reruns per hypothesis before claiming a cause."* Fired twice: the Puppeteer hang, then the smoke click timeouts, which turned out to be host Chromium producing no frames.
- *"Commits go through `tasks/commit-gate.sh` (exit codes, not grepped output); `--smoke` for src/content and src/ui."* Earned by two slips: FL-38 was committed red, and FL-51's regression was visible only in the smoke.

Rules that fired repeatedly and became mechanisms:
- literal-`$` prompt text → a validator check;
- heredoc quoting → test files written with the Write tool;
- unverified commits → the commit gate.

## Opportunities triage

12 logged, 1 already done. Top candidates for a next run:
1. **P2: interactive mode can't load its lazy chunk in the extension.** A static import fixes it; coordinate with the CDP shell.
2. **P3: async CLI run results.** `/api/run/:runId`.
3. **P3: FL-45 card-state check.** Needs one live observation via `fusenlink run accept-invites --follow`.

Also: the egress prompt for `aiCall`, the drip-sequence sender (feature), lastError in sequences/schedules, dead MSG constants, the popup split, the AI timeout vs worker lifetime, IndexedDB, and host Chromium frame stalls.

## Estimate vs actual

- **Plan:** Fastest at 90 % (the default; not chosen by the user), estimated 7–10 h.
- **Actual:** ~5 h of wall time across setup, 52 tasks and the review loop.
- **Problems found after their own gate passed:** 3. The FL-51 aria-label regression was caught by the smoke in the same tier. FL-38's red commit was caught immediately. The review found 8 more (5 fixed, 2 deferred, 1 to you). That's consistent with the ~10 % slip estimate per task; the review loop earned its place.
- **Biggest time sink:** the smoke click timeouts. It took ~6 diagnostic iterations to learn that headless Chromium on this WSL host intermittently produces no frames. This was foreseeable: the rule "probe rAF in a bare browser before touching product code" would have saved ~30 min.
- **Gate costs:** jest ~40–60 s, smoke ~80 s (it was 40 s before the 45 s idle scenario was added), build ~1 s.
- **Recalibration:** next time, budget ~5–6 min per task with smoke on UI/content changes.

## Divergence from the flight plan

- FL-57 was not built (re-examined: no vulnerability).
- FL-45's cap was dropped (it conflicts with the user's request and the setting's documented meaning).
- FL-12 used the existing posts keys.
- FL-42 kept divergent same-name keys page-specific.
- New, not in the plan:
  - the commit gate script;
  - smoke hardening for host frame stalls;
  - a new `linkedin.base` registry;
  - `$pageUrl`;
  - CSS fallback for interactive mode.
- The tier order held. One regression in FL-51, fixed in its own commit.

## Manual checks for the user

- **FL-09:** re-save the AI config (`http://100.83.207.2:3456/v1`, provider `anthropic`). Chrome's permission prompt should name only `100.83.207.2`.
- **FL-22:** with the sidecar running, leave Chrome idle for 10+ minutes; `fusenlink health` should still say "connected".
- **Live LinkedIn:** selectors for the compose flow (message-person / intro-two) and the invitations Load more were built from fixtures. Verify with `fusenlink run <id> --follow`.

## Decisions (2026-10-21)
- FL-46 / FL-47 deletions: approved and done; `puppeteer` dropped, `"main"` → `src/background/index.js`.
- Trust-on-first-use: rejected. The always-on sidecar pins the extension ID instead (`FUSENLINK_EXTENSION_ID` in the systemd unit); `fusenlink health` shows the ID, whether it is pinned, and the fix line when the pinned ID no longer matches.
- Daily limits as actions/day: deferred. Runs/day stays; add an actions/day cap for `bulk-connect` and `send-message` when those are used.

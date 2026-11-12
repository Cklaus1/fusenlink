# Build loop — SPEC-arch-review.md

Harness for building `tasks/specs/SPEC-arch-review.md` on branch `self-upgrade`.
- **Source of truth:** commits. Use `git log --oneline 89fe32e..HEAD`: one commit per item, subject starting with the item id.
- **Shared files:** `tasks/lessons.md` and `tasks/opportunities.md` are shared with the hardening run and appended to. This run's `todo.md` and `flight-plan.md` live in `tasks/arch/`.

## Resolved placeholders

| Placeholder | Value |
|---|---|
| `<SPEC>` | `tasks/specs/SPEC-arch-review.md` |
| `<TEST_CMD>` | `npx jest --coverage=false --forceExit` (42 s) |
| `<RUN_CMD>` / `<SMOKE_SCENARIO>` | `npm run build && npm run smoke` (100 s). The extension runs in headless Chromium against fixture linkedin.com with a private sidecar. Scenarios: 8 at baseline; AR-05 and SU-02 add 2. Signal: exit 0 and `SMOKE PASS (n scenarios)`. |
| `<FULL_SUITE_BUDGET>` | 42 s jest + 100 s smoke |
| `<RUN_BUDGET>` | unbounded |
| `<RELIABILITY>` | Fastest at 90 % (default; not chosen by the user) |
| `<REVIEW_MODEL>` | fable |

## Baseline (Step 0, at 97cc647)

- **jest:** 863 passed, 1 skipped (68 suites passed, 1 skipped), 42 s.
- **build:** 3 s.
- **smoke:** SMOKE PASS (8 scenarios), 100 s.
- **Host:** load average 14–16. Headless Chromium has stalled under load before (lessons.md).
- **Known failures:** none.

## Loops

- **Inner loop (one item):**
  1. Read the item.
  2. Write the regression test first. A behaviour change needs a test that fails before the fix and passes after; a behaviour-preserving change needs none.
  3. Implement.
  4. Self-review against the checklist:
     - scope confined to the item;
     - no TODOs or dead code;
     - no secret values;
     - reuse existing modules (`lookupOptions`, `writePrivateFile`, `ensureAlarm`, `withLock`, `statusForExtensionError`);
     - match the file's existing pattern;
     - a diff size proportionate to the item.
  5. Commit with `tasks/commit-gate.sh <msg> [--smoke] -- <paths>`.
     - The gate runs jest and the build, and commits `dist/` with the change.
     - `--smoke` is required when the change touches `src/content/**`, `src/ui/**` or `src/background/ws-bridge.js`, or when the item adds a smoke scenario.
- **Outer loop:** take the next ready item in tier order A → F, respecting the edges below.
- **Tier gate:** after each tier:
  1. Run the full jest suite and the smoke, and compare with the baseline.
  2. Copy the build to `/mnt/c/Users/cklau/Downloads/fusenlink/` (rsync of the repo minus `node_modules` and `.git`).
  3. Restart the sidecar if `sidecar/` changed.
  4. Check `fusenlink health` against the user's Windows Chrome. This is the live check and needs no user action once AR-03 is in.
- **Meta loop:** a correction or failure goes into `tasks/lessons.md` (mistake → rule). A rule that fires twice becomes a mechanism. When reality diverges from the plan, update the spec and this file.
- **Implementation review:** after tier F, a read-only fable conformance audit of the finished code against the spec's ACs. Reproduce every finding before acting on it.
- **Live checks:** when an item's AC includes a live Windows check (AR-03, AR-11, SU-01, SU-02), run it at its tier gate. The connected Windows Chrome is a shared resource: never reload the extension while `fusenlink status` reports `running`.
- **Dev-loop cost loop:** once per tier, record gate minutes (jest, smoke) against implementation minutes. If smoke is above 25 % of the time for two tiers in a row, open an opportunities entry, for example to split the smoke into a fast core and a slow idle scenario.
- **Poison ceiling:** after 3 failed attempts, park the item as blocked, block its dependents, and continue.

## Critical-path items

1. **AR-03 (bridge liveness).**
   - **Why critical:** every live check and the SU and ER items need a bridge that reconnects by itself.
   - **Extra gate:** jest liveness tests, the new AR-05 smoke scenario, plus a live kill-and-restart of the sidecar with Windows Chrome reconnecting in under 20 s, twice.
2. **ER-01 (error reporter).**
   - **Why critical:** it is imported by every context.
   - **Extra gate:** the full suite unchanged, the smoke green, and a live check that an induced content-script error appears in `fusenlink errors` (after ER-02).

## Task DAG

Edges are `A → B`. Work within a tier goes in the order listed unless an edge says otherwise.

```
A: AR-01 ─────────────────────────────┐
   AR-02 → AR-04 → AR-03 → AR-05      │   (Step 1: AR-04 is AR-03's prerequisite)
   AR-11                              │
B: AR-06  AR-07  AR-08  AR-09  AR-10  │
C: ER-01 (after AR-03, AR-10) → ER-02 → ER-03 (after SU-04)
D: SU-04 (after AR-03) → SU-01        │
   SU-02 (after ER-01)                │
   SU-03 (after AR-01, ER-02) ◄───────┘
E: AR-12 AR-14 AR-15 AR-16→AR-13 AR-17 AR-18 AR-19 AR-20 AR-21 AR-22 AR-23 AR-25
F: AR-26 AR-27 AR-29 AR-30(after ER-02) AR-31 AR-32 AR-33 AR-34 AR-35(after AR-10)
   AR-36(after AR-14) AR-37 AR-38(after AR-15) AR-40
```

**Execution order (topological):**
- **A:** AR-01 ✓, AR-02 ✓, AR-04, AR-03, AR-05, AR-11.
- **B:** AR-06 ✓, AR-07 ✓, AR-08 ✓, AR-09, AR-10.
- **Divergence:** AR-06, AR-07 and AR-08 ran while the spec review was in flight. They were independent, and the review confirmed them.
- **C/D:** ER-01, ER-02, SU-04, ER-03, SU-01, SU-02, SU-03.
- **E:** AR-12, AR-14, AR-15, AR-16, AR-13, AR-17, AR-18, AR-19, AR-20, AR-21, AR-22, AR-23, AR-25.
- **F:** AR-26, AR-27, AR-29, AR-30, AR-31, AR-32, AR-33, AR-34, AR-35, AR-36, AR-37, AR-38, AR-40.

**Coverage:**
- 44 buildable items, each listed once.
- Folded: AR-24 and AR-28 → ER-01; AR-39 → SU-02.
- needs-human: none in this spec. The hardening run's four needs-human items are unchanged.

**Contention:** `engine.js` (AR-09, 13, 17, 20, 38, ER-01), `content/index.js` (AR-10, 34, 35, ER-01, SU-02), `ws-bridge.js` (AR-02, 03, 04, ER-01, SU-04), `sidecar/server.js` (AR-01, 11, 22, 23, ER-02, ER-03, SU-01, 03, 04), and `popup.js` (AR-08, 14, 15, 37). Nearly every track shares one of these files, so parallel dispatch is not used.

## Known-failure list

*(empty)*

### Flake log
- **sidecar.test.js "connected then dropped" (ER-03)**: 1 failure in the gate run for pull-unread (2026-10-20), then 3/3 passes alone. Cause found by reading the test, not by retrying: it waited for `isExtensionConnected()` to go false (socket CLOSING), but the disconnect record is written on the later close event. The test now waits for the record itself. Class: load-dependent test race, fixed in the test.
- **cli.test.js "errors --follow keeps going through failed polls" (AR-30)**: one timeout in a full-suite gate run at load average ~20, then 3/3 passes alone (3.1 s each). It needs four 1 s polls, each a fresh Node start. Class: load-dependent time budget. The budget went from 10 s to 25 s, with a 40 s test timeout.
- 2026-11-12 `tests/tab-selector.test.js` "navigates to the canonical URL and waits for that page to load": failed once in a full run (reported duration −1427 ms, timer noise under load), passed 3/3 alone and in the next full run. Load-dependent; unrelated change (Review Queue).
- 2026-11-12 `tests/cli.test.js` "gives up when the sidecar stays unreachable past the grace period": failed in one full run and 1 of 3 alone (timing of the grace period vs. a spawned CLI). Load-dependent; unrelated change (LinkedIn frame support). Opportunity: give the test's grace period headroom or a fake clock.

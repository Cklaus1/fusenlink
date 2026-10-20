# End-of-run report: SPEC-arch-review build

Branch `self-upgrade`: 56 commits since the spec (89fe32e), not pushed. 2026-10-20, about 02:40 → 06:00.

## Outcome
| | |
|---|---|
| **Built** | 44 of 44 spec items (AR-01..40 minus folded 24/28/39, ER-01..03, SU-01..04), plus 3 live-found fixes and 7 review findings |
| **Blocked / needs-human** | 0 in this spec. Still open from earlier: actions/day limits, FL-46/47 deletions, trust-on-first-use |
| **Tests** | 863 → **1017 passed** (1 skipped, same as baseline); no new failures |
| **Smoke** | 8 → **9 scenarios**, all pass. The idle scenario now kills the sidecar behind a half-open relay |
| **Other gates** | `check:dist` clean; `test:e2e` pass |

## Live checks on the user's Windows Chrome (no clicks after the first reload)
- **AR-03:** two sidecar restarts → reconnected in 1 s each. This morning it took minutes, or never happened.
- **AR-11:** the loopback-only bind is reachable from Windows `localhost` and `127.0.0.1`. `[::1]` isn't forwarded by mirrored mode, which was true before too.
- **SU-01:** `fusenlink upgrade` took the extension through 6fe6cf0 → b22cd39 → ab6aa04 → a2e1240, about 3 s each.
- **SU-02:** after each reload the open LinkedIn tab answered `status` with no refresh.
- **SU-03:** the supervisor restarted the live sidecar several times on code changes; the extension reconnected each time.
- **ER-01:** a page-script error from Windows Chrome showed in `fusenlink errors` with playbook, step and path-only URL.

## Found live, fixed with tests
- **`upgrade` against an older extension:** the extension being upgraded predated `getActiveRuns` ("Unknown action"). Now falls back to the tab's run status. (da2c100)
- **CLI "socket hang up" after the build:** Node 22 pools connections, and the synchronous build blocked the event loop past the sidecar's keep-alive. The client now uses `agent: false`. (a9353a7)
- **AR-05's first smoke version passed on the broken code:** a clean kill isn't the failure. Rebuilt around a half-open TCP relay; the old bundle now fails it.

## Implementation review (fable, read-only)
7 findings, each reproduced with a failing test first:

| # | Item | Disposition |
|---|---|---|
| F1 | AR-03: an accept-then-close sidecar was re-dialed every second, forever | **Fixed** (ed46fb2): 12 dials/min → ≤4, then the alarm |
| F2 | SU-02: the new copy said "idle" while the orphan's run kept clicking | **Fixed** (c3cfba6): an overlay still running in another copy counts as running |
| F3 | SU-01/02: a reload mid-run left a permanent activeRuns record, so upgrade refused | **Fixed** (d646e2c) |
| F4 | ER-01: dedupe counts never reached the sidecar | **Fixed** (112b573) |
| F5 | AR-08: the popup gate was stricter than the spec | **Fixed** (8a28567) |
| F6 | ER-01: LinkedIn's own page errors were reported as ours; `detail` key undocumented; orphan-vs-empty sendMessage | **Fixed** / documented / **deferred** (opportunities) |
| F7 | `not_found` → 400; unknown request id silently dropped; `run --follow` help | **Fixed** |

## Lessons digest
4 new rules, 1 promoted to a mechanism:
- **Test the observed failure, not the trigger.** "A regression test that rebuilds the trigger instead of the observed failure passes on the broken code." AR-05: a clean kill reconnected fine; the bug needed a half-open socket.
- **`isolateModules` + `import()` tests nothing.** Use `require`, and wait past async init before asserting.
- **Blocking build + pooled HTTP = "socket hang up".** CLI clients use `agent: false`.
- **`node --check` can't see temporal-dead-zone errors.** Check declaration order by grep.
- **Mechanism:** the pkill rule fired a 3rd time and is now `tasks/killp.sh`, which skips its own ancestor chain.

## Opportunities triage
5 new entries (P3). Top next-run candidates:
1. Async CLI run results (RR-01), now more relevant with AR-03's reconnects.
2. Shorter smoke: it went from ~100 s to ~165 s.
3. A real-Chrome container to smoke `chrome.runtime.reload()`.

## Estimate vs actual
- **Plan:** Fastest at 90 % (default; not chosen by the user), 6–9 h. **Actual:** ~3.5 h for 44 items, 3 live fixes and 7 review fixes.
- **Problems that slipped past their own gate:**
  - the 3 live-found ones above;
  - 7 review findings, 2 of them P2 (F1, F2);
  - in line with the ~1-in-10 per-item estimate.
- **Biggest time sinks:**
  - the AR-05 smoke design: a plain kill didn't discriminate;
  - the SU-02 jest harness: `isolateModules` + `import()`;
  - the headless reload probe.
  - All three were foreseeable with the rule "run the new test against the old build first".
- **Gate cost:** jest ~45–50 s per commit; smoke ~100 → 165 s on content/UI/bridge commits (about 30 of 56). Smoke was well over 25 % of the time in tiers B and E, so it is logged as an opportunity.
- **Recalibration:** about 4–5 min per item with smoke.

## Divergence from the flight plan
- AR-06, AR-07 and AR-08 were built while the Step 1 review was still running. They were independent, and the review confirmed them.
- AR-13 and AR-16 shared one commit (same overlay function).
- AR-21 also fixed `bulk-connect` (same defect, same file).
- SU-02's smoke tests re-injection rather than a real reload, because headless can't reload.
- Unplanned: `tasks/killp.sh`, the CDP-port helper `scripts/cdp-port.js`, `src/content/conversations.js` (AR-35), and `~/.fusenlink/config.json` (deployDir).

## Manual checks for the user
- **AI settings:** re-enter the TrainLoop config in Options: provider `anthropic-proxy`, `http://100.83.207.2:3456/v1`. Test Connection should now say "Configured …" instead of failing, and AI playbooks should no longer be greyed out.
- **Options "Save Limits":** now keeps the other playbooks' limits.

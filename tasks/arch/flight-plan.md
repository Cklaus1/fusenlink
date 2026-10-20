# Flight plan — SPEC-arch-review.md

**Mission:** fix the defects in the 2026-10-20 architecture review, make the extension reconnect and upgrade without clicks, and get every extension error to `fusenlink errors`.

**Plan options:**
- **Fastest at 90 % (active):** 6–9 h. Jest and build on every item; smoke only on content, UI and bridge items and at tier gates. About a 1-in-10 chance that one problem slips through, caught at the tier smoke or the final review within about an hour.
  - *In plain words:* done by tonight. Out of 10 runs like this, about 1 lets a small mistake through, and we fix it about an hour later.
- **Most reliable:** 8–12 h. Smoke on every commit, plus a live Windows check per tier.
  - *In plain words:* done tomorrow morning; out of 100 runs, about 2 let a mistake through.
- Running Fastest at 90 % (default; not chosen by the user). Want a different one?
- ⚠ **production-level:** AR-11 (network exposure) and the sender-tier work (AR-26) touch security. For those two items: a full gate plus a live Windows check.

**Decisions:**
- **AR-09 Skip:** a Skip on a `required` write → the run stops. Why: it never records a send that didn't happen. ⚠ close call: in ai-comment, a gate Skip ends the feed run.
- **SU-02 failed injection:** return an error saying to refresh the tab, with no auto page reload. Why: it never loses text the user is typing.
- **SU-01 during a run:** refuse unless `--force`. Why: a reload kills the run.
- **SU-01 deploy target:** Downloads, via config. Why: it's what Windows Chrome loads today.
- **ER-02 error log:** `errors.log` on disk, 0600, path-only URLs and allowlisted context. Why: it has to survive restarts; local only.
- **AR-11 bind:** bind 127.0.0.1 and ::1. Why: closes LAN exposure under mirrored WSL; checked live.
- **SU-04 build id:** the bundles' content hash, not the git SHA. Why: keeps `check:dist` deterministic.
- **AR-03 timeout trigger:** arm the liveness timeout only after the first pong. Why: no flapping against an older sidecar.

**needs-human:** none in this spec. Still open from before: actions per day, FL-46/47 deletions, trust-on-first-use.

**Step 1 revisions:** 28 inline markers.
- **Corrections:** AR-03 (forceClose, retries, pong arming), AR-09 (scope, ai-comment), AR-11 (dual bind), AR-15 (429, CLI and smoke updates), SU-02 (separate worlds), SU-04 (content hash).
- **Severity:** AR-34 raised P3 → P2.
- **Narrowed:** AR-22 and AR-29.
- **Done during review:** AR-01, AR-02, AR-06, AR-07, AR-08.

**Critical path:**
- **AR-03:** jest liveness tests, the AR-05 smoke, and a live Windows reconnect twice in under 20 s.
- **ER-01:** full suite, smoke, and an induced error visible in `fusenlink errors`.

**Shape:**
- 44 items, 6 tiers, longest chain AR-02 → AR-04 → AR-03 → SU-04 → ER-03 / SU-01. Run serially.
- **Baseline:** 863 passing (1 skipped) and smoke 8/8.
- **Budget:** unbounded.
- **Done so far:** 5 of 44.

**Next 3:** AR-04, AR-03, AR-05.

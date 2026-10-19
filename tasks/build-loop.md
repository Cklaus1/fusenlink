# Build loop — SPEC-hardening.md

Harness for building `SPEC-hardening.md` on branch `hardening`. Commits are the source of truth for what is done (`git log --oneline main..hardening`, one commit per task, subject starts with the FL id).

## Resolved placeholders

| Placeholder | Value |
|---|---|
| `<SPEC>` | `SPEC-hardening.md` |
| `<TEST_CMD>` | `npx jest` (≈40 s; coverage on) |
| `<RUN_CMD>` / `<SMOKE_SCENARIO>` | `npm run build && npm run smoke` (≈40 s): extension in headless Chromium, fixture linkedin.com, private sidecar; accept-invites w/ Load more from feed, message-person send, intro-two cancel, fragments/logs. Signal: exit 0 + `SMOKE PASS (n scenarios)` |
| `<FULL_SUITE_BUDGET>` | 40 s jest + 40 s smoke |
| `<RUN_BUDGET>` | unbounded |
| `<RELIABILITY>` | Fastest at 90 % (default, not chosen by the user) |
| `<REVIEW_MODEL>` | fable |

## Baseline (Step 0, commit 43e898c)

- `npx jest`: **524 passed, 1 skipped** (25 suites passed, 1 skipped), 40 s.
- `npm run build`: 1.3 s, no `dist/` diff.
- `npm run smoke`: **SMOKE PASS (4 scenarios)**, 38 s.
- Known-failure list: *(empty)*.

## Loops

- **Inner loop (one task):** read the item + audit notes → write the regression test first (behavior change: must fail before, pass after; behavior-preserving: none required) → implement → `npx jest` (whole repo) → `npm run build` → self-review checklist (diff confined to task scope; no TODO/dead code; no secret values in files; reuse existing modules; matches file's patterns; proportionate size) → commit `FL-nn: <summary>` with `src/` + `dist/` + tests.
- **Outer loop:** next ready task in tier order (T0 → T4), respecting edges below; skip needs-human.
- **Tier gate:** after each tier: full `npx jest` vs baseline + `npm run build && npm run smoke` + copy `dist/` to `/mnt/c/Users/cklau/Downloads/fusenlink/dist/`.
- **Meta loop:** corrections/failures → `tasks/lessons.md`; reality ≠ plan → update spec/DAG here.
- **Smoke growth:** a task whose behavior only shows in a real browser (FL-01, FL-02, FL-06, FL-22, FL-26) adds or extends a smoke scenario in the same commit.
- **Implementation review:** after T4, read-only conformance audit of the finished code vs. the spec's ACs; reproduce each finding before acting.
- **Parallel dispatch:** not used by default — `message-router.js`, `engine.js`, `playbooks.js`, `selectors.js` are touched by most tasks (shared-file contention). Tooling track (FL-24/25/26) is disjoint and may run as one lane if time matters.
- **Poison ceiling:** 3 failed attempts → park blocked, block dependents, continue.

## Critical-path items

- **FL-48** shared `storage.local` fake (every router/scheduler test builds on it) — gate: existing suite unchanged after migration to it.
- **FL-30** exportable sidecar `createServer()` — gate: smoke green (real process start path unchanged) + new sidecar tests.
- **FL-03** router sender tiers (shared dispatch for popup, CLI, content) — gate: table test of every `MSG.*` × sender tier + smoke green.

## Task DAG

Tiers: **T0** foundations · **T1** P0 · **T2** P1 · **T3** P2 · **T4** P3. Edges are `A → B` (A before B).

```
T0:  FL-48 ──┬─────────────────────────────┐
     FL-30 ──┼──────────┐                  │
             │          ▼                  ▼
T1:  FL-01   │   FL-02 → FL-03 ─────► FL-08(eng)     FL-04   FL-06   FL-07
             │     │       │
T2:          │     ▼       ▼
     FL-21 ◄─┘   FL-22 ◄── FL-21      FL-23 (after FL-03, FL-21)
     FL-05  FL-09  FL-40  FL-10  FL-11 ─┐ FL-12 ─┐  FL-13  FL-15
     FL-16 ◄────────────────────────────┴────────┘
     FL-17 (after FL-15)  FL-18  FL-19  FL-20  FL-24  FL-25  FL-26
     FL-27 (after FL-30)  FL-28
T3:  FL-29 FL-31(after FL-03) FL-32 FL-33 FL-34 FL-35 FL-36 FL-37
     FL-39 FL-41 FL-42 FL-43(after FL-30) FL-44(after FL-30) FL-45 FL-58
T4:  FL-38 FL-47(eng parts) FL-49 FL-50 FL-51 FL-52 FL-56
needs-human: FL-08(actions/day) FL-46 FL-47(deletions)
```

Explicit edges: FL-48→{FL-03, FL-08, FL-15, FL-17, FL-20, FL-31}; FL-30→{FL-02, FL-04, FL-21, FL-27, FL-43, FL-44}; FL-02→FL-03→FL-21→FL-22; FL-03→{FL-08, FL-23, FL-31, FL-05}; FL-21→FL-23; FL-11→FL-16; FL-12→FL-16; FL-15→FL-17; FL-06 ships with the messaging-test hook. Folded: FL-53, FL-57 → FL-03; FL-54 → FL-02; FL-55 → FL-17. Resolved before the run: FL-14.

Coverage check: FL-01…FL-58 each appear exactly once above (FL-14 resolved; FL-53/54/55/57 folded; FL-08 split into eng + needs-human; FL-47 split into eng + deletions).

## Known-failure list

*(empty — any new failure blocks)*

### Flake log

- **smoke `message-person` prompt click timeout** — 1 failure in 5 runs after FL-01 (2026-10-19), passed 4× after; earlier failure in the pre-fix run was caused by the rogue auto-run (not counted). Cause unknown; smoke now saves a screenshot + panel/overlay counts on failure. Not on the known-failure list: if it recurs it blocks and gets diagnosed from the evidence.
  - **Diagnosed (recurred 3/3 at FL-02):** host-level — headless Chromium stopped producing frames (rAF never fires in a bare browser, no extension; Puppeteer Chrome 121 also broken). Not product code. Smoke clicks now use `force: true` (still `isTrusted`). Load-dependent/host class; tracked in opportunities.

## Manual checks for the user (can't be automated headless)

- **FL-09:** in Options → AI, save the TrainLoop config (`http://100.83.207.2:3456/v1`). Chrome's prompt should ask for **100.83.207.2 only** (not "all http sites"), and an AI playbook (e.g. inbox-analysis) should still work. Headless probe confirmed Chrome accepts the host-only pattern as a valid optional permission (reaches the prompt); only the human Allow click is unverified.

# Flight plan: SPEC-hardening build

**Mission:** close every P0–P3 finding in SPEC-hardening.md on branch `hardening`, test-first, without breaking the 524-test baseline or the end-to-end smoke.

**Plan options** (active: **1. Fastest at 90 %**, the default; not chosen by the user):
1. **Fastest:** full jest per task, smoke per tier. 7–10 h [INFERENCE], ~70 % chance to land in range; ~10 % chance a real bug slips a gate; a slip is found at the next tier's smoke or by you in Chrome, fixed in ~30 min.
   *Like doing homework and checking it at the end of each page: done by tomorrow morning; out of 10 runs, about 1 lets a small mistake through, which we fix in about half an hour.*
2. **Most reliable:** full jest + smoke on every task, plus a review after each tier. 8–12 h [INFERENCE]; ~3 % slip chance.
   *Checking every single answer: about 2 hours slower; out of 100 runs, about 3 let a mistake through.*

⚠ **production-level:** touches auth/security of a tool that acts on your LinkedIn account and holds its session cookie. Most reliable is recommended (+~1–2 h). Running Fastest unless you say otherwise. **Want a different option?**

**Decisions** (question → choice → why):
- FL-01 `__fl-run` → single-use 60 s nonce in `storage.local`, allowlist star-thread/mark-as-other/draft-reply → only real hand-off targets
- ⚠ close call: FL-02 WS client auth → Origin `chrome-extension://` + localhost Host (optional ID pin), no pairing UX → web pages are the real attacker; same-user processes are out of scope
- FL-03 → sender capability tiers, no HMAC; content never gets the raw li_at or a custom systemPrompt
- FL-05 → harden interactive mode (allowlist, writes prompt, linkedin-only nav), no flag
- FL-07 → add navigate + verifyDropdown to WRITE_ACTIONS; not aiCall/storeData → avoid a dialog before every review playbook
- FL-08 → enforce the documented runs/day at one background choke point; actions/day is needs-human
- FL-12 → add the missing keys to `linkedin.posts`
- FL-19 → stop hourly AI calls; the sender becomes a feature opportunity
- FL-22 → 20 s app ping, min Chrome 116, 1 min backstop alarm
- FL-28 → invitation playbooks: user settings win; others: playbook wins, user delay is a floor
- FL-41 → host timezone stored on each sequence; FL-43 → strip `_requestId` in the sidecar

**needs-human (excluded):** FL-08 actions/day unit, FL-46 file deletions, FL-47 deletions (≈3 tasks pruned).

**Audit revisions:** FL-05, FL-09 P0→P1; FL-40 P2→P1; FL-38 P2→P3; FL-12, FL-17, FL-25, FL-27, FL-31, FL-34 partially corrected; added FL-53–58 (4 folded into FL-02/03/17).

**Critical path:** FL-48 (shared storage fake), FL-30 (exportable sidecar), FL-03 (router tiers: MSG × sender table test + smoke).

**Shape:** 52 tasks, 5 tiers, longest chain FL-30→FL-02→FL-03→FL-21→FL-22, sequential (shared-file contention). TEST_CMD `npx jest` 40 s; smoke `npm run smoke` 38 s; budget unbounded; baseline 524 pass / 1 skip, smoke 4/4.

**First 3 tasks:** FL-48 → FL-30 → FL-01.

# DRAFT — not reviewed, not for execution

# FusenLink Outreach Spec: sequence sender and invite verification

*Date: 2026-10-19. Base: `hardening` @ fc761cd. Format follows `SPEC-hardening.md`.*

## Goal

Drip sequences can be created, contacts can be enrolled, and a reply halts a contact's sequence, but **nothing sends**:
- Since FL-19, the hourly alarm (`sequence-manager.js:191-204`) only reaps finished contacts.
- `PROCESS_SEQUENCES` and `RECORD_MESSAGE_SENT` (`message-router.js:382-391`) have no callers.
- The sidecar has no route for either (`sidecar/server.js:26-27`).

This spec adds a sender that reviews each message by default, applies daily caps, and records a message only after it is confirmed sent. It also closes the FL-45 deferral.

## OR-01 · Sequence send queue (P1, feature)
- **Files:**
  - New `src/background/sequence-sender.js`.
  - `sequence-manager.js:419-505` (`processSequences`) and `:545` (`recordMessageSent`).
  - `reply-detector.js:50` (`checkForReplies`).
  - New `MSG.SEND_SEQUENCE_MESSAGES` (privileged tier), sidecar route `/api/sequence/send`, and CLI `seq send [id]` (`cli/bin/fusenlink.js:271-317`).
- **Problem:** quiet hours are applied only when `nextMessageAt` is scheduled (`:299-300`, `:575-577`). The due check is `nextMessageAt <= now` (`:453-454`), so a backlog drained at 03:00 or on a Saturday would send outside the user's window.
- **Design:** `sendDueMessages({sequenceId?, max})` holds a single-flight lock (`shared/lock.js`). It works through due contacts **one at a time**:
  1. Call `checkForReplies()`.
  2. Call `processSequences()`.
  3. Drop any item where `nextSendableTime(now, seq) !== now`.
  4. Apply the caps from OR-03.
  5. Dispatch `dispatchRun('sequence-send', {params, targetUrl: profileUrl, source: 'sequence'})`.
  6. If the result has `processedCount === 1`, call `recordMessageSent` with the final text. Otherwise leave the contact due and set `contact.lastError`.
  7. Wait `delayMs` plus 30–120 s of jitter before the next contact.

  The batch stops on `already_running`, `daily_limit`, a security check, or a closed tab. Version 1 runs only when triggered manually (CLI or a popup button).
- **AC (jest, with dispatch and AI mocked):**
  - A contact due at 03:00 local is skipped.
  - A contact who has replied is skipped.
  - A failed run leaves `currentStep` unchanged and sets `lastError`.
  - Two concurrent calls produce one batch.

## OR-02 · `sequence-send` playbook and targeted dispatch (P1)
- **Files:**
  - `run-dispatch.js:95-137` and `tab-selector.js:59` (`ensurePlaybookPage`).
  - `playbooks.js` (new playbook, modeled on `send-message:392-446`).
  - `fragments.js:86` (`reviewAndSend`).
  - `constants.js:53,77`.
- **Problem:** `dispatchRun` can only navigate to `PLAYBOOK_URLS[id]`, which is `null` for profile playbooks. `openUrl` (`:101`) is used only when a new tab is opened. `send-message` always drafts its own text with `aiCall` (`:410`).
- **Design:**
  - Add `opts.targetUrl` to `dispatchRun`. Keep the existing refusal to navigate a tab that has a run in progress.
  - Add a `sequence-send` playbook: `urlPattern 'linkedin\\.com/in/'`, `selectors: 'linkedin.profile'`, `trustLevel: 'review'`. Its steps:
    1. `extract profileName`, and stop unless it matches `$params.name`.
    2. `find messageButton` (`selectors.js:426`). If there is none, stop with `not_messageable` (the contact is not 1st-degree).
    3. `click` it.
    4. Run `reviewAndSend` with `draft: '$params.draft'`.
- **Eng unknowns:**
  - `messageButton` now matches `a[href*="messaging/compose"]`, which may navigate the page and kill the run. Check this live. If it does navigate, open compose and reuse `message-person`'s path (`playbooks.js:1318`).
  - The engine result (`engine.js:291`) doesn't return vars, so the text the user edited can't reach `recordMessageSent`. Fix it either by adding declared `outputVars` or by reading the last `outreach` record.
- **AC:**
  - The validator passes.
  - `targetUrl` navigates an idle tab and refuses a running one.
  - With no Message button, the run reports `not_messageable` and sends nothing.

## OR-03 · Caps and account safety (P1)
- **Files:** `daily-limits.js:49` (`claimRun`), `constants.js:53-67`, sequence settings (`sequence-manager.js:22-34`).
- **Design:**
  - Each run sends one message, so the existing runs/day check already acts as a messages/day cap. Add `DEFAULT_DAILY_LIMITS['sequence-send'] = 20` (`send-message` is 25).
  - Add a per-sequence `settings.dailyCap`, default 10, counted from today's `messages[].sentAt`.
  - Each batch sends at most the smallest of `max`, the global cap and the sequence cap.
  - Run `checkSecurity` before every send.
  - No same-day retries.
- **AC:** with a cap of 3 and 5 due contacts, 3 are dispatched; a second batch the same day dispatches 0.

## OR-04 · Unreachable contacts (P2)
- **Files:** `sequence-manager.js`, popup pipeline (`popup.js:409-420`).
- **Design:** `not_messageable` sets `status: 'unreachable'`, which every existing pass already skips. Add `stats.unreachable`. Show `lastError` and `lastAttemptAt` in `seq list`.
- **AC:** an unreachable contact is never retried and is listed by the CLI.

## OR-05 · Accept/deny card-state verification (P3, FL-45 deferral)
- **Files:** `playbooks.js:7-100` (`accept-invites`), `:102` (`deny-invites`), `selectors.js` (`linkedin.invitations`), `cdp-shell/scripts/`.
- **Problem:** the count goes up when `$clicked` is truthy (`playbooks.js:74-79`). That proves the click landed on an attached button, not that LinkedIn accepted the invite. Nobody has observed the post-accept DOM yet (removed card? "Accepted" label? Message button?).
- **Design:**
  1. **Observe.** Add `cdp-shell/scripts/probe-invite-accept.js`, modeled on `probe-buttons.js`. It snapshots one card's outerHTML before the click and at 0.5, 2 and 5 s after. The alternative is `fusenlink run accept-invites --follow` with trace values on. Save the sanitized HTML under `tests/fixtures/`.
  2. **Data-only check, no engine code.** Run `countElements acceptButton` before and after each click. Count the invite only if `$after < $before`, or if a new registry key `acceptedCardMarker` (a `textMatch`) is found. Otherwise increment `unverifiedCount`.
- **AC:**
  - A smoke fixture where Accept leaves the card unchanged reports `processedCount 0, unverifiedCount 7`.
  - The existing scenario still reports 7.

## Open product questions
- **Q1. Auto-send or approve each message?** Recommended: approve each (the current `reviewAndSend` prompt). The options:
  - (a) Approve each message.
  - (b) Batch approval: the popup lists editable drafts with "Approve all", and the approved text is then sent unattended.
  - (c) Fully automatic sending from the hourly alarm. This conflicts with the threat model, because the drafts are built from profile text that other people wrote.
- **Q2. Caps:** 20 a day globally and 10 per sequence? Keep `weekdaysOnly` defaulting to true?
- **Q3. Contacts who aren't 1st-degree:** make step 0 a connection request with a note (the `bulk-connect` path), or refuse to enroll them?
- **Q4. When to draft:** at send time (one AI call per send, consistent with FL-19), or ahead of time for batch review?
- **Q5. Live probe:** may OR-05's probe accept one real invite?

## Open engineering questions
- Does `messageButton` navigate the page?
- How does the run return the edited message text?
- A 20-message batch takes about 20 minutes inside the service worker. Is the FL-22 keepalive enough, or should the queue persist a cursor like `pendingBulk` (`content/index.js:280`)?

## Safety
- A message is sent only after a trusted click in the FL-06 shadow dialog. Batch approval must use the same dialog.
- AI drafts are untrusted: the review prompt shows the final text, and the draft is never used as a URL.
- `targetUrl` must match `^https://www\.linkedin\.com/in/`.
- The profile name must match the enrolled contact before anything is sent.
- On any doubt (a security check, an unexpected page, a missing element), stop the batch rather than guess.

## Dependencies and effort
- **Order:** OR-02 → OR-01 → OR-03 and OR-04.
- **Blockers:** Q1 blocks the UX in OR-01. Q3 blocks OR-04's policy. OR-05 is independent but needs Q5 and live access.
- **Effort:**

  | Item | Estimate |
  |---|---|
  | OR-01 | ~4 h |
  | OR-02 | ~3 h plus a live check |
  | OR-03 | 1 h |
  | OR-04 | 1 h |
  | OR-05 | ~2 h |
  | Batch-approval UI (if Q1 is b) | +3 h |

## Test plan
- **jest:**
  - New `tests/sequence-sender.test.js` covering the AC for OR-01, OR-03 and OR-04.
  - Extend `router-actions` and `router-tiers` (the new MSG is rejected from content scripts).
  - Extend `playbook-validator` (cover `sequence-send`) and `cli` (cover `seq send`).
- **smoke (`tests/e2e/smoke.cjs`, fixture routes):**
  1. Fixture `/in/jane-doe/` with Jane enrolled, then `seq send`. The review prompt shows the draft, Send gives `__sent.length === 1`, and `currentStep` becomes 1.
  2. Same setup, but Cancel: nothing is sent and the step is unchanged.
  3. No Message button: the contact becomes `unreachable`.
  4. Cap of 1 with 2 contacts due: 1 message is sent.
  5. OR-05 fixture where Accept is a no-op: `processedCount 0`.

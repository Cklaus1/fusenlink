# DRAFT — not reviewed, not for execution

# FusenLink — Cleanup & Maintainability Spec

*2026-10-19 · `hardening` @ fc761cd · claims grep-verified across `src/ cli/ sidecar/ cdp-shell/ tests/` · behavior-preserving unless stated.*

**Gate for every item:** `npm test` green, `npm run check:dist` clean (rebuild `dist/` in the same commit), `npm run smoke` for anything under `src/ui` or `src/content`.

---

## Autonomous items

### CL-01 · P3 · Remove dead `MSG` constants
- **Files:** `src/shared/messages.js:34,46,78-80`; `tests/router-actions.test.js:26,47-52`
- **Evidence:** `CHECK_UPDATES`, `EXPORT_DATA`, `WS_STATUS`, `WS_COMMAND`, `WS_RESPONSE` (and their string values) appear only in `messages.js` and the test. No router `case`, no sender. `updater.js` is called directly, not through a message.
- **Change:** delete the 5 keys. In the test, drop `PAYLOADS[MSG.EXPORT_DATA]` (line 26) and remove the 5 keys from `NOT_ROUTER_ACTIONS`. Also update its comment, which points at `opportunities.md`.
- **AC:** `grep -rnE "CHECK_UPDATES|EXPORT_DATA|WS_STATUS|WS_COMMAND|WS_RESPONSE|'(checkUpdates|exportData|wsStatus|wsCommand|wsResponse)'" src cli sidecar cdp-shell/lib tests` prints nothing. The router-actions test still covers every remaining `MSG` value.

### CL-02 · P3 · Split `src/ui/popup.js` per tab
- **Files:** `src/ui/popup.js` (941 lines now, not ~980). Sections: boot/banners `:1-225`, playbooks `:226-393`, pipeline `:394-525`, cohort `:526-634`, schedule `:635-709`, history and data export `:710-898`, helpers `:899-941`.
- **Change:** move each tab into `src/ui/popup/{playbooks,pipeline,cohort,schedule,history}.js`. Put `msgPromise`, `setStatus`, `clearStatus`, `esc`, `sleep`, `waitForTabLoad` and `isAIError` in `src/ui/popup/helpers.js`.
  - Shared mutable state (`aiReady`, `allPlaybooks`, `dailyLimits`) goes into `popup/state.js`. Today it is shared through module-level `let`s.
  - Pipeline exposes `invalidatePipelineCache()`. `storageHandler` (`:112-121`) currently resets `pipelineCache` directly.
  - `src/ui/popup.js` stays the webpack entry (`webpack.config.js:14`) and keeps the boot code and tab wiring (`:48-68`).
  - Replace `localDateString` (`:19`) with a shared day helper: move `localDay` from `src/background/daily-limits.js:19` to `src/shared/`. Note one difference: `localDateString` falls back to UTC on a bad clock, so keep that check in the shared version or accept the change.
  - Fix stale comments: the `popup.js:1-13` header ("Playbooks, Schedule, History tabs"; "#8 handled in playbooks.js") and `tests/popup.test.js:11` (`sumProcessedToday` no longer exists).
- **AC:** `tests/popup.test.js` and `tests/ui-a11y.test.js` pass unchanged; both `require('../src/ui/popup.js')`. No module is over 300 lines. Smoke popup scenarios pass.

### CL-03 · P3 · Delete unused exports
Each name below appears only at its own definition (0 hits in other `src` files, `tests`, `cdp-shell` or `sidecar`):

| Symbol | Location |
|---|---|
| `PLAYBOOK_STATE` | `src/shared/messages.js:90` |
| `SECURITY_CONTAINERS` | `src/shared/constants.js:115` |
| `getLimits` | `src/background/daily-limits.js:28` |
| `migrateLegacyActivityLog` | `src/content/engine.js:116` (its doc says "exported for the playbook-store migration path", but nothing calls it; the comment at `:1070` also points to it) |
| `showResult` | `src/ui/ai-panel.js:517` |
| `stopWatching` | `src/content/url-watcher.js:59` |

- **AC:** the same grep returns 0 hits for each symbol, and the build is clean.
- *Out of scope:* exports used in-file or by tests (`classifyError`, `senderTier`, …) — deliberate test seams.

### CL-04 · P2 · `shared/storage.js`: dead writers make the quota banner unreachable
- **Files:** `src/shared/storage.js:116,149,174,52`; `src/background/data-store.js:202`; `src/ui/popup.js:129`; `src/ui/options.js:246`
- **Evidence:** `updateSettings`, `storageSet`, `storageRemove` and `getStorageStats` have no production caller, only `tests/settings.test.js` and `tests/data-store.test.js`. `meta.quota` is written only by `checkQuotaWarning`, which only `storageSet`/`storageRemove` trigger. The popup and options quota banners therefore never fire. 
- **Change:** move the throttled `checkQuotaWarning` into the background (call it from `data-store.js set()`). Delete `updateSettings`, `storageSet`, `storageRemove` and `getStorageStats`, and retarget their tests.
- **AC:** a test that pushes `getBytesInUse` above 80% via `storeData` writes `meta.quota`. Grep finds no remaining dead exports in `storage.js`.

### CL-05 · P3 · Use `MSG.*` at every sender; fix stale docs
- **Evidence:** there are **no** legacy router aliases. Every `case` in `message-router.js` is an `MSG.*` constant except `'openTab'` (`:484`) and `'systemReload'` (`:497`). `CLAUDE.md:143` says otherwise. The raw `action:` strings are message names, not legacy aliases: `popup.js` (25), `options.js` (13), `storage.js` (2) and `actions/ai.js:143` (`openTab`).
- **Change:**
  - Add `MSG.OPEN_TAB` and `MSG.SYSTEM_RELOAD`.
  - Replace the raw strings in `src/` with `MSG.*`. `sidecar/server.js:544` stays a string, because the sidecar is CJS.
  - Fix the `CLAUDE.md` bullet.
  - Fix the stale "background.js" comments at `message-router.js:3` and `sidecar/server.js:8`.
- **AC:** `grep -rnE "sendMessage\(\{ ?action: '" src/` is empty. `router-tiers` and `router-actions` tests pass.

### CL-06 · P3 · Keep the `notExtensionUI` alias; validate filter names
- **Files:** `src/content/selector-resolver.js:411-438`; `src/shared/playbook-validator.js:~351`; `src/defaults/selectors.js:16,97,133,184,452,644,654,662`
- **Evidence:** `isExtensionUI` is always applied (`:413`), so `case 'notExtensionUI'` is a no-op. The `switch` has no `default`, so an unknown or misspelled filter is silently ignored. The validator checks strategy types but not filters.
- **Change:** keep the alias, because user-stored registries contain it. Removing it from the defaults would need registry version bumps, which re-seed stored registries, for no runtime gain. Instead, export `KNOWN_FILTERS` from the resolver and make `validateSelectorRegistry` reject unknown filter names, accepting `notExtensionUI` as deprecated. Mark it deprecated in the `selectors.js:16` header.
- **AC:** the validator rejects `filters: ['visble']` and accepts the defaults.

---

## needs-human (deletes files or drops features; not for an autonomous run)

### CL-H1 · FL-46 dead files
Verified unreferenced by manifest, webpack, package scripts, `tests/`, `cdp-shell/`:

| File | Evidence |
|---|---|
| root `background.js` | Uses `storage.sync`. Its only reference is `package.json:5` `"main"`; set `"main"` to `src/background/index.js` or remove it. |
| root `options.js` | `options.html:225` loads `dist/options.bundle.js`, and webpack builds from `src/ui/options.js`. |
| `spec` | v0.9 product spec. |
| `tutorial/*.md` (6 files) | Referenced only by each other and `SPEC-hardening.md`. |
| `convertIcons.js` | A demo script that only prints text. |
| `tests/mocks/invitation-page.html`, `search-page.html` | 0 references. |

### CL-H2 · FL-47 deletions
- Delete `tests/integration.test.js`, a 100-line placeholder.
- Drop `puppeteer` from `package.json:33`. It has no other user.

### CL-H3 · FL-50 v1 script
- Delete `cdp-shell/scripts/test-all-playbooks.js` (289 lines). `-v2.js` (311 lines) supersedes it, and neither file is referenced anywhere.

### CL-H4 · Disabled remote updater
- `initUpdater` is imported but commented out (`src/background/index.js:10,44-45`), so `updater.js` and `tests/updater.test.js` are kept-alive dead code.
- Decide: delete it, or keep it as a documented, deliberately disabled feature. Remote playbook push is security-sensitive, so this needs a product call.

---

## Effort
| Item | Effort |
|---|---|
| CL-01 | 15 min |
| CL-02 | 2–3 h (the largest; do it last so it absorbs CL-05's popup edits) |
| CL-03 | 30 min |
| CL-04 | 1 h |
| CL-05 | 1 h |
| CL-06 | 45 min |
| CL-H1–H4, once approved | 30 min |

About 6–7 h in total.

## Test plan
1. Run the per-item AC greps, saved as a script in `tasks/`.
2. `npm test` must have no new failures against the baseline (862 passed, 1 skipped).
3. Run `npm run build` and `npm run check:dist`.
4. Run `npm run smoke`. CL-02 needs the popup tabs to render and Run, Stop and the schedule toggle to work.
5. Manual: open each popup tab; console clean.

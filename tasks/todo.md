# Todo: SPEC-hardening build (derived view of commit history)

## T0 — foundations

- [x] FL-48 shared storage.local test fake
- [x] FL-30 exportable sidecar createServer() + tests

## T1 — P0

- [x] FL-01 nonce-gated __fl-run
- [x] FL-02 WS Origin/Host check (+FL-54)
- [x] FL-03 router sender tiers (+FL-53, FL-57)
- [x] FL-04 body cannot override action
- [x] FL-06 trusted-click dialog/buttons
- [x] FL-07 WRITE_ACTIONS + descriptive prompt
- [x] FL-08 daily limits enforced in background (runs/day)

## T2 — P1

- [x] FL-05 interactive mode hardening
- [x] FL-09 exact-host permission
- [x] FL-40 popup attribute XSS
- [x] FL-10 loop safety cap + no-progress guard
- [x] FL-11 write steps fail loudly; send-message selectors
- [x] FL-12 harvest-commenters selectors
- [x] FL-13 scopeElement in find/findAll/typeText
- [x] FL-15 alarms created only if missing
- [x] FL-16 validator: selector keys, expressions, safetyCap
- [x] FL-17 scheduler single catch-up, shared dispatch (+FL-55)
- [x] FL-18 reply detector last-sender check
- [x] FL-19 stop hourly AI calls
- [x] FL-20 AI config save result
- [x] FL-21 sidecar pending rejection + stale socket guard
- [x] FL-22 WS keepalive
- [x] FL-23 run ack + RUN_COMPLETE; stop/status target tab
- [x] FL-24 CLI exit codes + timeout
- [x] FL-25 dev-reload + e2e imports real function
- [x] FL-26 launch-chrome headless channel + token
- [x] FL-27 sidecar 400/413 + saveSelectors validation
- [x] FL-28 settings merge per playbook class

## T3 — P2

- [x] FL-29 storage lastError + caps
- [x] FL-31 router coverage
- [x] FL-32 CI workflow + dist drift
- [x] FL-33 AI abort reasons
- [x] FL-34 dispose resolver
- [x] FL-35 trace batching/redaction
- [x] FL-36 interactive prompt vs handlers
- [x] FL-37 one lock module
- [x] FL-39 cohort sync fixes
- [x] FL-41 sequence timezone
- [x] FL-42 shared base registry + scoped loadMore
- [x] FL-43 sidecar API consistency
- [x] FL-44 file perms + CORS
- [x] FL-45 accept/deny count real results + maxItems
- [x] FL-58 settings whitelist

## T4 — P3

- [x] FL-38 clone defaults
- [x] FL-47 deps/config (non-deleting)
- [x] FL-49 docs
- [x] FL-50 cdp-shell alignment
- [x] FL-51 UI fixes
- [x] FL-52 draft-reply threadUrl
- [x] FL-56 web_accessible_resources

## needs-human (not built)

- [ ] FL-08 switch daily limits to actions/day (+ new defaults, migration)
- [x] FL-46 delete dead files (user approved 2026-10-21)
- [x] FL-47 delete placeholder Puppeteer test + drop puppeteer (user approved 2026-10-21)

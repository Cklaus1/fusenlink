# Todo: SPEC-hardening build (derived view of commit history)

## T0 — foundations

- [ ] FL-48 shared storage.local test fake
- [ ] FL-30 exportable sidecar createServer() + tests

## T1 — P0

- [ ] FL-01 nonce-gated __fl-run
- [ ] FL-02 WS Origin/Host check (+FL-54)
- [ ] FL-03 router sender tiers (+FL-53, FL-57)
- [ ] FL-04 body cannot override action
- [ ] FL-06 trusted-click dialog/buttons
- [ ] FL-07 WRITE_ACTIONS + descriptive prompt
- [ ] FL-08 daily limits enforced in background (runs/day)

## T2 — P1

- [ ] FL-05 interactive mode hardening
- [ ] FL-09 exact-host permission
- [ ] FL-40 popup attribute XSS
- [ ] FL-10 loop safety cap + no-progress guard
- [ ] FL-11 write steps fail loudly; send-message selectors
- [ ] FL-12 harvest-commenters selectors
- [ ] FL-13 scopeElement in find/findAll/typeText
- [ ] FL-15 alarms created only if missing
- [ ] FL-16 validator: selector keys, expressions, safetyCap
- [ ] FL-17 scheduler single catch-up, shared dispatch (+FL-55)
- [ ] FL-18 reply detector last-sender check
- [ ] FL-19 stop hourly AI calls
- [ ] FL-20 AI config save result
- [ ] FL-21 sidecar pending rejection + stale socket guard
- [ ] FL-22 WS keepalive
- [ ] FL-23 run ack + RUN_COMPLETE; stop/status target tab
- [ ] FL-24 CLI exit codes + timeout
- [ ] FL-25 dev-reload + e2e imports real function
- [ ] FL-26 launch-chrome headless channel + token
- [ ] FL-27 sidecar 400/413 + saveSelectors validation
- [ ] FL-28 settings merge per playbook class

## T3 — P2

- [ ] FL-29 storage lastError + caps
- [ ] FL-31 router coverage
- [ ] FL-32 CI workflow + dist drift
- [ ] FL-33 AI abort reasons
- [ ] FL-34 dispose resolver
- [ ] FL-35 trace batching/redaction
- [ ] FL-36 interactive prompt vs handlers
- [ ] FL-37 one lock module
- [ ] FL-39 cohort sync fixes
- [ ] FL-41 sequence timezone
- [ ] FL-42 shared base registry + scoped loadMore
- [ ] FL-43 sidecar API consistency
- [ ] FL-44 file perms + CORS
- [ ] FL-45 accept/deny count real results + maxItems
- [ ] FL-58 settings whitelist

## T4 — P3

- [ ] FL-38 clone defaults
- [ ] FL-47 deps/config (non-deleting)
- [ ] FL-49 docs
- [ ] FL-50 cdp-shell alignment
- [ ] FL-51 UI fixes
- [ ] FL-52 draft-reply threadUrl
- [ ] FL-56 web_accessible_resources

## needs-human (not built)

- [ ] FL-08 switch daily limits to actions/day (+ new defaults, migration)
- [ ] FL-46 delete dead files
- [ ] FL-47 delete placeholder Puppeteer test + drop puppeteer

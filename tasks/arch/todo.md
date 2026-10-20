# SPEC-arch-review — todo (derived from `git log 89fe32e..HEAD`)

## A — connection
- [x] AR-01 request ids carry boot id (d771067)
- [x] AR-02 ws-bridge socket identity guard (481f056)
- [x] AR-04 alarm wakes wait for config (ce39eaf)
- [x] AR-03 liveness / connect timeout / fast retry (7d79879) — live: Windows Chrome reconnected in 1 s, twice
- [x] AR-05 smoke: half-open relay reproduces the bug (cfb6749)
- [x] AR-11 loopback-only bind, 127.0.0.1 + ::1 (e71eb22) — live: Windows curl localhost OK

## B — P1
- [x] AR-06 (6faef41)  - [x] AR-07 (0f072a4)  - [x] AR-08 (6089dca)
- [x] AR-09 (e2d7958)  - [x] AR-10 (0e72635)

## C/D — errors + upgrades
- [x] ER-01 (dda1b25) — live: page-script error from Windows Chrome shown by `fusenlink errors` (action, playbook, step, path-only URL)
- [x] ER-02 (c4004df)  - [x] SU-04 (2288e26)  - [x] ER-03 (a3db495)
- [x] SU-01 (9d31f04, live fixes da2c100 + a9353a7) — live: `fusenlink upgrade` deploy+reload+new hello in 2.5 s
- [x] SU-02 (20d99ff) — live: LinkedIn tab answered `status` after reload with no refresh
- [ ] SU-03

## E — P2
- [ ] AR-12 - [ ] AR-14 - [ ] AR-15 - [ ] AR-16 - [ ] AR-13 - [ ] AR-17 - [ ] AR-18 - [ ] AR-19 - [ ] AR-20 - [ ] AR-21 - [ ] AR-22 - [ ] AR-23 - [ ] AR-25

## F — P3
- [ ] AR-26 - [ ] AR-27 - [ ] AR-29 - [ ] AR-30 - [ ] AR-31 - [ ] AR-32 - [ ] AR-33 - [ ] AR-34 - [ ] AR-35 - [ ] AR-36 - [ ] AR-37 - [ ] AR-38 - [ ] AR-40

## Tier gates
- A: jest 886 / 1 skipped (baseline 863), smoke 8/8 with the half-open restart, deployed to Downloads, extension reloaded via sidecar, live reconnects 1 s / 1 s.
- B: smoke 8/8 (gate). C/D so far: jest 940 / 1 skipped, smoke 9/9 (SU-02 scenario added).

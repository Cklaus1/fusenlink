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
- [ ] AR-09  - [ ] AR-10

## C/D — errors + upgrades
- [ ] ER-01  - [ ] ER-02  - [ ] SU-04  - [ ] ER-03  - [ ] SU-01  - [ ] SU-02  - [ ] SU-03

## E — P2
- [ ] AR-12 - [ ] AR-14 - [ ] AR-15 - [ ] AR-16 - [ ] AR-13 - [ ] AR-17 - [ ] AR-18 - [ ] AR-19 - [ ] AR-20 - [ ] AR-21 - [ ] AR-22 - [ ] AR-23 - [ ] AR-25

## F — P3
- [ ] AR-26 - [ ] AR-27 - [ ] AR-29 - [ ] AR-30 - [ ] AR-31 - [ ] AR-32 - [ ] AR-33 - [ ] AR-34 - [ ] AR-35 - [ ] AR-36 - [ ] AR-37 - [ ] AR-38 - [ ] AR-40

## Tier gates
- A: jest 886 / 1 skipped (baseline 863), smoke 8/8 with the half-open restart, deployed to Downloads, extension reloaded via sidecar, live reconnects 1 s / 1 s.

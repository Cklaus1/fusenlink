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
- [x] SU-03 (8d4a7c2) — live: supervisor restarted the sidecar 3× on server.js changes; extension reconnected each time

## E — P2
- [x] AR-12 d7b78f3 - [x] AR-14 e0951aa - [x] AR-15 e8c0270 - [x] AR-16+AR-13 1bedb71 - [x] AR-17 5b79e25 - [x] AR-18 a773310 - [x] AR-19 6740f53 - [x] AR-20 fbb05dd - [x] AR-21 2243c6e (+bulk-connect) - [x] AR-22 054a291 - [x] AR-23 d824de8 - [x] AR-25 455e747

## F — P3
- [x] AR-26 ec2198e - [x] AR-27 1c021f6 - [x] AR-29 0735a56 - [x] AR-30 a5a1bbd - [x] AR-31 bbf2e84 - [x] AR-32 eccfa34 - [x] AR-33 e27c1bf - [x] AR-34 8230133 - [x] AR-35 c3a03c8 - [x] AR-36 db70515 - [x] AR-37 a3630ba - [x] AR-38 69ba4d1 - [x] AR-40 13f1970

## Tier gates
- A: jest 886 / 1 skipped (baseline 863), smoke 8/8 with the half-open restart, deployed to Downloads, extension reloaded via sidecar, live reconnects 1 s / 1 s.
- B: smoke 8/8 (gate). C/D so far: jest 940 / 1 skipped, smoke 9/9 (SU-02 scenario added).
- E: jest 981 / 1 skipped, smoke 9/9, test:e2e pass; live `fusenlink upgrade` 6fe6cf0 → b22cd39 in 3.4 s, LinkedIn tab answered without refresh.
- F: jest 1009 / 1 skipped, smoke 9/9, check:dist clean, test:e2e pass; live `fusenlink upgrade` b22cd39 → ab6aa04, tab answered without refresh.
- Implementation review: 7 findings, all reproduced; fixed F1–F7 (ed46fb2, c3cfba6, d646e2c, 112b573, 8a28567); F6 orphan/sendMessage part deferred. Final: jest 1017, smoke 9/9, check:dist, e2e; live upgrade → a2e1240.

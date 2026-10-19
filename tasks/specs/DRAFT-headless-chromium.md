# DRAFT — not reviewed, not for execution

# Headless Chromium frame stalls on the WSL2 dev host

**Problem.** On this host (`megapc`, WSL2), headless Chromium sometimes renders no frames at all. `requestAnimationFrame` never fires, screenshots time out, and Playwright's actionability waits hang. The fault is in the host, not the product. It cost about 6 diagnostic iterations during the hardening build (see `tasks/report.md`, `tasks/lessons.md`, and the Flake log in `tasks/build-loop.md`). The smoke harness currently works around it with `click({ force: true })` plus keyboard input. Those events are still `isTrusted`, but the harness can no longer catch real rendering or visibility bugs, and a stall still looks like a product failure.

## Today's read-only diagnostics (2026-10-19, ~12:40)

- Kernel 6.18.40.1-microsoft-standard-WSL2. Uptime **9 d 17 h**. 32 vCPU. Load average 17 → **26** during the probes.
- Top CPU users: two `audioscript` processes at ~420 % each and `llama-server` at 66 %. Memory: 35/47 GB used, 1 GB free, 11 GB available.
- `/dev/dxg` is present (since Oct 8). `DISPLAY=:0` (WSLg). `/dev/shm` is 1 % used. `glxinfo` is not installed.
- `.wslconfig`: `networkingMode=mirrored`, `memory=48GB`, `swap=16GB`, plus zram. `wsl.conf` has `systemd=true`.
- Playwright 1.58.2 / Chromium **145.0.7632.6**. Several older builds are cached (1187–1234). `xvfb-run` and `docker` are installed. No Playwright docker image has been pulled.
- A stray **agent-browser Chrome 146** headless instance has been running for **7 d 15 h**, with renderers at raised priority (`S<`). It is unrelated to FusenLink.
- **Probe results** (`scratchpad/probe*.cjs`; bare page, no extension, 3 s timeout):

| Variant | newPage | rAF | screenshot |
|---|---|---|---|
| headless-shell (default) ×3 | 52–91 ms | **never** | — |
| `channel: 'chromium'` (new headless) ×3 | 137–208 ms | **never** | — |
| new headless + `--disable-gpu` ×3 | 137–316 ms | **never** | — |
| shell + `--disable-frame-rate-limit` | ok | **never** | timeout |
| shell + `--run-all-compositor-stages-before-draw` | ok | **never** | timeout |
| shell + SwiftShader ANGLE | ok | **never** | timeout |
| headed under `xvfb-run` | **launch timed out (20 s)** | — | — |

Result: the stall is reproducing right now. It happens in every headless mode and with every GPU backend, `document.visibilityState` is `visible`, and `--enable-logging=stderr` shows no GPU errors. Because SwiftShader and `--disable-gpu` fail the same way, the GPU and `/dev/dxg` look less likely. The headed xvfb launch also hanging points to the browser/viz process or host scheduling, not to headless-only frame scheduling.

## Hypotheses and how to test each

| # | Hypothesis | Test |
|---|---|---|
| H1 | Host load / timer starvation: the viz/compositor thread misses deadlines under sustained load (load ≥ 17, ~8 cores spent on audioscript) | Run the probe when load is below 4 vs above 15. Loop the probe every 10 min for 24 h and log loadavg, PSI (`/proc/pressure/cpu`) and the result. Correlate. |
| H2 | Long-uptime WSL/kernel state (hrtimer or clock drift, futex wakeups). Stalls "come and go over hours" | Compare `clock_gettime` MONOTONIC vs BOOTTIME drift. Run the probe right after `wsl --shutdown` (user action). Watch whether the failure rate grows with uptime. |
| H3 | WSLg/dxg compositor state leaks into the browser through env (`DISPLAY`, `WAYLAND_DISPLAY`, `XDG_RUNTIME_DIR`) | Run the probe with `env -i PATH=$PATH HOME=$HOME`, and with `--ozone-platform=headless`. Compare `chrome://gpu` dumps (`page.goto('chrome://gpu')` + `innerText`). |
| H4 | BeginFrame source / vsync: the synthetic BeginFrame timer is never ticked | Use CDP `HeadlessExperimental.beginFrame` with `--enable-begin-frame-control` (headless-shell only). If manual BeginFrames render, the external frame source is what's broken. Also try `--disable-gpu-vsync`. |
| H5 | Contention with the 7-day-old agent-browser Chrome (shared crashpad, zygote, or IPC resources), or with the `S<` priority renderers | Run the probe before and after that instance is closed (the user closes it; this spec kills nothing). |
| H6 | Chromium 145 regression on this kernel | Run the probe with cached chromium-1187/1193 builds and with Puppeteer Chrome 121 (the latter already failed on Oct 19, so this is weak). |

Do at least 3 isolated reruns per hypothesis before claiming a cause (rule in `tasks/report.md`).

## Mitigations (ranked)

1. **Run browser tests in the official Playwright Docker image** (`mcr.microsoft.com/playwright:v1.58.2-noble`, `--ipc=host`, repo bind-mounted). This isolates env and display. It doesn't isolate host CPU load (H1), so measure it.
2. **Detect and report** the stall (HC-01) so it's never mistaken for a product bug. This costs nothing whatever the root cause turns out to be.
3. **Throttle or reschedule load**: run smoke when loadavg is low, or under `nice -n -5` / `chrt` (needs a user decision).
4. **Manual BeginFrame control** (`--enable-begin-frame-control` + CDP `beginFrame`). This gives deterministic frames but changes harness semantics, and Playwright doesn't support it officially.
5. **Fresh WSL session** (`wsl --shutdown`) when stalls start. This is a user action and only a stop-gap.
6. Flags already shown not to help today: `--disable-gpu`, SwiftShader, `--disable-frame-rate-limit`, `--run-all-compositor-stages-before-draw`, new headless vs shell, and headed under xvfb.

## Items

**HC-01 (P1) — Smoke preflight frame probe.**
Problem: a stall surfaces 40+ s later as an opaque click/prompt timeout.
Steps: in `tests/e2e/smoke.cjs`, before step 3 (`launchPersistentContext`), launch a bare browser and open `about:blank`. Count rAF frames for up to 3 s, retrying once. If there are 0 frames, print `ENVIRONMENT: headless Chromium produces no frames (host issue, not product)` with loadavg and uptime, then exit with a distinct code (e.g. 3). `tasks/commit-gate.sh --smoke` treats exit 3 as "smoke unavailable" and refuses to report green, but doesn't count it as a product failure. Add the env var `FUSENLINK_SMOKE_SKIP_FRAME_PROBE=1` to bypass the probe.
AC: on a stalled host, smoke exits 3 within 10 s with that message. On a healthy host, the probe adds under 2 s. The gate output distinguishes exit 3 from a FAIL.

**HC-02 (P2) — Probe logger for diagnosis.**
Steps: add a script, `tests/e2e/frame-probe.cjs` (read-only, short-lived), that prints one JSON line with the result, loadavg, PSI, uptime and Chromium version. It is run manually or from a user-installed cron.
AC: 24 h of samples are enough to accept or reject H1/H2.

**HC-03 (P2) — Dockerised smoke.**
Steps: add `npm run smoke:docker`, which runs the smoke in the pinned Playwright image (the version must match `package.json`).
AC: the smoke passes in the container 5 times in a row while the host-native probe is stalling. If it doesn't pass, record the result and close the item as "does not mitigate".

**HC-04 (P3) — Restore the non-forced click path.**
Steps: once HC-01 guarantees that frames work, put the forced clicks behind `SMOKE_FORCE_CLICKS` (default off in CI) so actionability checks catch real UI bugs again.
AC: CI smoke runs with real actionability checks. The local host can opt into forced clicks.

**HC-05 (P3) — Puppeteer/Jest hang.**
Steps: `tests/integration.test.js`'s `beforeAll` uses the same frame probe and calls `skip` with an environment message instead of hanging.
AC: no Jest timeouts from `newPage` on a stalled host.

## CI implications

`.github/workflows/ci.yml` runs smoke on `ubuntu-latest` (a fresh VM, no WSLg or dxg, low load), after `npx playwright install --with-deps chromium`. It is likely unaffected. HC-01 still protects it: a runner-level stall becomes exit 3, which shows up as a red job with an environment message rather than an unexplained timeout. Don't let CI treat exit 3 as success. Optionally, upload the probe JSON as an artifact.

## Open questions

- Is the audioscript/llama-server load expected to stay at this level? (This decides whether H1 is fixable.)
- Can the agent-browser Chrome be closed for one H5 test?
- Should exit 3 block commits (`commit-gate.sh`) or only warn?

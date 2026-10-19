# Lessons (mistake → rule)

- **Intermittent failure misdiagnosed twice (Puppeteer hang, 2026-10-18).** Two plausible causes (hook timeout, jest-chrome global) each "passed" once by luck. Rule: claim a cause only after ≥3 isolated reruns per hypothesis; bisect by removing one line at a time from the real failing file, not by writing a fresh probe.
- **Playbook expressions must start with `$`.** `"$'To: ' + $x"` evaluates to the whole vars bag. Rule: dynamic text leads with a variable (`"$x + ' …'"`).
- **A `prompt` step without `var` is silently skipped by the engine.** Rule: every prompt step has `var`.
- **JS helpers that generate playbook steps break the data-driven model** (user correction, 2026-10-18). Rule: reuse in playbooks goes through `callSteps` fragments (data), never JS functions in `src/defaults/playbooks.js`.
- **Backticks in `git commit -m "..."` run as shell commands** and silently drop text from the message. Rule: write commit messages to a file with a quoted heredoc and use `git commit -F`.
- **Host-level Chromium rendering stall misread as a product flake (2026-10-19).** Smoke prompt clicks timed out; the cause was headless Chromium on this WSL host intermittently producing no frames at all (rAF never fires, even in a bare browser — also breaks Puppeteer newPage, likely yesterday's "Puppeteer hang"). Rule: when a browser test times out on actionability, probe `requestAnimationFrame` in a bare browser before touching product code; browser-driven tests use `click({ force: true })` (still trusted) and never wait on rendering.
- **`pkill -f <pattern>` inside a bash -c whose command line contains the pattern kills the shell itself.** Rule: find PIDs with pgrep, exclude `$$`, then kill by PID.
- **Literal "$var" in prompt titles/bodies (3 playbooks: send-message, ai-comment, earlier drafts).** Rule fired 3×, so it becomes a mechanism: the validator (FL-16) flags text fields that contain `$name` but don't start with `$`.
- **`\'` inside JS strings written via bash heredoc broke test files twice (FL-31, FL-42).** Rule (2nd occurrence → mechanism): write JS test files with the Write tool, never `cat <<EOF` from bash; avoid apostrophes in test names.

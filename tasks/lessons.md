# Lessons (mistake → rule)

- **Intermittent failure misdiagnosed twice (Puppeteer hang, 2026-10-18).** Two plausible causes (hook timeout, jest-chrome global) each "passed" once by luck. Rule: claim a cause only after ≥3 isolated reruns per hypothesis; bisect by removing one line at a time from the real failing file, not by writing a fresh probe.
- **Playbook expressions must start with `$`.** `"$'To: ' + $x"` evaluates to the whole vars bag. Rule: dynamic text leads with a variable (`"$x + ' …'"`).
- **A `prompt` step without `var` is silently skipped by the engine.** Rule: every prompt step has `var`.
- **JS helpers that generate playbook steps break the data-driven model** (user correction, 2026-10-18). Rule: reuse in playbooks goes through `callSteps` fragments (data), never JS functions in `src/defaults/playbooks.js`.
- **Backticks in `git commit -m "..."` run as shell commands** and silently drop text from the message. Rule: write commit messages to a file with a quoted heredoc and use `git commit -F`.

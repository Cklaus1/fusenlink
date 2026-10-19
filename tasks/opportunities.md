# Opportunities (deferred work — not acted on during the build)

- **FL-07 follow-up (P3):** a once-per-run "send page data to AI?" egress prompt for `aiCall` in review mode.
- **FL-19 follow-up (feature):** build the drip-sequence sender (open profile → send the drafted message in review mode); generate drafts on demand instead of hourly.
- **AI status probe logs a CORS "extension error" (user-reported, 2026-10-19):** `ai-client.js getStatus` fetches `${baseUrl}/models` even when the extension has no host permission for that origin (e.g. the Ollama default `localhost:11434` after storage was wiped), so Chrome records a CORS error on every popup/options open. Fix with FL-20: check `chrome.permissions.contains` first and report "permission not granted" instead of probing.

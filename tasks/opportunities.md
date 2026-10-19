# Opportunities (deferred work — not acted on during the build)

- **FL-07 follow-up (P3):** a once-per-run "send page data to AI?" egress prompt for `aiCall` in review mode.
- **FL-19 follow-up (feature):** build the drip-sequence sender (open profile → send the drafted message in review mode); generate drafts on demand instead of hourly.
- **[DONE in FL-20]** **AI status probe logs a CORS "extension error" (user-reported, 2026-10-19):** `ai-client.js getStatus` fetches `${baseUrl}/models` even when the extension has no host permission for that origin (e.g. the Ollama default `localhost:11434` after storage was wiped), so Chrome records a CORS error on every popup/options open. Fix with FL-20: check `chrome.permissions.contains` first and report "permission not granted" instead of probing.
- **Host: headless Chromium intermittently renders no frames (2026-10-19, P3 infra).** rAF never fires in a bare Playwright/Puppeteer browser on this WSL host (flags --disable-gpu / swiftshader / no-backgrounding don't help). Smoke works around it with forced (still trusted) clicks. Worth checking WSLg/dxg driver state or running browser tests in a container.
- **saveSequences / saveSchedules ignore chrome.runtime.lastError (P3, from FL-29):** same quota-failure blindness as the data store had; reuse a rejecting write helper.
- **IndexedDB for contacts/inbox (P3, from FL-29):** collections are capped now; if users need more history, move them out of chrome.storage.local.
- **Dead message constants (P3, from FL-31):** `MSG.CHECK_UPDATES`, `EXPORT_DATA`, `WS_STATUS`, `WS_COMMAND`, `WS_RESPONSE` have no router handler and no sender; remove them.
- **AI fetch timeout vs SW lifetime (P3, from FL-33):** 120 s default; without the sidecar keepalive (popup/button runs) a long AI call can outlive an idle worker. Consider streaming or a shorter default with a clear error.

# Verification: AI Playbooks Fix (Commit c77484f)

## What Was Fixed

Commit `c77484f` addresses MV3 host-permission blocking of AI playbooks:

1. **Permission request fix** (`src/ui/options.js`): When saving a custom AI gateway config, the extension now requests the wildcard HTTP/HTTPS permission pattern (`http://*/*`, `https://*/*`) that's listed in `optional_host_permissions`, not a concrete origin like `http://100.81.228.80:3456/*` (which Chrome cannot grant, since it's not explicitly declared).

2. **AI routing** (`src/background/ai-client.js`): Background service worker can fetch from the granted gateway origin and return results to content scripts.

3. **Messaging selector fix**: Dead selector for messaging thread links (stale in commit history, not part of this verification).

## How to Verify Manually

### Prerequisites
- A running AI gateway at a non-localhost origin (e.g., Ollama at `http://192.168.50.131:11434/v1`, or TrainLoop at `http://gpumaster:3456/v1`)
- FusenLink extension loaded (unpacked) in Chrome
- An open LinkedIn inbox

### Test Steps

1. Open `chrome://extensions/` → find FusenLink → click **Options**
2. Scroll to "AI Configuration"
3. Set:
   - **Provider**: openai (or anthropic if native API)
   - **Base URL**: `http://192.168.50.131:11434/v1` (your gateway)
   - **API Key**: (any dummy key if using local Ollama; real token if remote)
   - **Model**: `claude-haiku-4-5-20251001` or your local model
4. Click **Save AI Config**
   - Chrome will prompt: "FusenLink wants access to http://* and https://*". Click **Allow**.
   - You should see a "Config saved" toast.
5. Navigate to your LinkedIn inbox (`linkedin.com/messaging/conversations`)
6. Click the FusenLink popup icon → select "Inbox Analysis" playbook
7. Click the "Run" button
   - The playbook should execute without "Failed to fetch" errors
   - Expect the AI to classify your recent messages

### Expected Outcome

✅ **PASS**: Inbox is analyzed, results show high/low/spam priority messages
❌ **FAIL**: Error in console: `aiCall error: Failed to fetch` or "Permission denied"

## Automated Tests

### Unit Test: Permission Request Code
```bash
npm test -- -t "requestOriginPermission"
```
Verifies the pattern is correctly computed as `http://*/*` or `https://*/*`.

### Integration Test: AI Fetch with Config
```bash
cd cdp-shell
node scripts/test-ai-chat.js classify_inbox
```
Verifies background AI routing without browser permission UI (uses mock storage).

## Commit Details

- **Before**: `requestOriginPermission` requested concrete origin `http://100.81.228.80:3456/*`, which Chrome silently denies (not in `optional_host_permissions`).
- **After**: Requests wildcard pattern `http://*/*` (or `https://*/*`), which matches `optional_host_permissions` and Chrome grants on first use.
- **Changed file**: `src/ui/options.js` line 177

## Known Limitations

- Permission is granted once per installation/profile (browser remembers after first Accept)
- This grants the extension access to *all* HTTP/HTTPS origins, not just the configured gateway
  - If tighter granularity is needed, `manifest.json`'s `optional_host_permissions` must list concrete origins
  - E.g., adding `["http://localhost:*/*", "http://192.168.0.0/16/*"]` would allow the code to request those specific patterns

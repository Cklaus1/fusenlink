# Local Development Workflow

Automatic extension reload on file changes.

## Quick Start

### Terminal 1: Build watcher
```bash
npm run dev
```
Rebuilds dist/ on every src/ change.

### Terminal 2: Extension reloader
```bash
npm run dev:reload
```
Watches the `dist/*.bundle.js` files and, when webpack rewrites them, asks the extension to reload through the sidecar (`POST /api/system/reload`). Uses the same token as the CLI (`~/.fusenlink/sidecar.token`).

### Terminal 3 (optional): Sidecar
```bash
cd sidecar && npm start   # supervisor: restarts the sidecar on code changes and crashes (npm run start:raw for server.js alone)
```
Needed for CLI testing or if you use the permission-grant flow (it sends reload via sidecar).

### In Chrome
1. Open `chrome://extensions/`
2. Enable **Developer mode** (top right)
3. Click **Load unpacked**
4. Select the repo root directory
5. Note the extension ID (e.g., `dbkegbjkbhjalmdncejebagiafilldha`)

Now when you edit any src/ file:
- webpack rebuilds dist/ (~1-2s)
- dev-reload.js detects the change
- Sends reload signal through sidecar (if running)
- Extension reloads automatically

## Without Sidecar

If you don't have the sidecar running, the dev-reload script will show a warning but won't break. You'll need to manually reload the extension:
1. Go to `chrome://extensions/`
2. Find FusenLink
3. Click the refresh icon

Alternatively, start the sidecar in a third terminal to enable automatic reload.

## Testing Changes

### Options Page
Edit `src/ui/options.js` → extension reloads → refresh options.html in the tab

### Content Script
Edit `src/content/` → extension reloads → refresh linkedin.com tab

### Background Logic
Edit `src/background/` → extension reloads → changes take effect immediately

### AI Config
Edit `src/background/ai-client.js` → test via options page → should pick up new logic

## Running E2E Tests

```bash
npm run build && npm run smoke
```
Loads the built extension into headless Chromium, serves linkedin.com from fixture pages, starts a private sidecar on a spare port and drives playbooks through the CLI (`tests/e2e/smoke.cjs`). It never touches your real sidecar or LinkedIn session.

```bash
npm run test:e2e
```
Checks the AI-gateway permission-grant and config-save logic (cdp-shell, no browser) against the shipped `src/shared/permissions.js`.

## Production Build

When ready to ship or test the final bundle:
```bash
npm run build
```
Creates optimized, minified bundles in dist/. These are what get shipped.

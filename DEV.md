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
node dev-reload.js
```
Watches dist/ and reloads the extension when webpack finishes.

### Terminal 3 (optional): Sidecar
```bash
cd sidecar && npm start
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

While developing, run:
```bash
npm run test:e2e
```
This verifies the permission-grant and config-save logic without needing the browser.

## Production Build

When ready to ship or test the final bundle:
```bash
npm run build
```
Creates optimized, minified bundles in dist/. These are what get shipped.

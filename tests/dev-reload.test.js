/**
 * @jest-environment node
 */
/**
 * FL-25: dev-reload.js watches the bundle files (webpack rewrites them in
 * place, so the dist/ directory's own mtime never changes).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { latestBundleMtime } = require('../dev-reload.js');

test('reports the newest bundle mtime, ignoring the directory itself', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devreload-'));
  const a = path.join(dir, 'background.bundle.js');
  const b = path.join(dir, 'content.bundle.js');
  fs.writeFileSync(a, 'a'); fs.writeFileSync(b, 'b');
  const dirMtime = fs.statSync(dir).mtimeMs;
  const later = new Date(Date.now() + 60000);
  fs.utimesSync(b, later, later); // rewrite in place: dir mtime unchanged
  expect(fs.statSync(dir).mtimeMs).toBe(dirMtime);
  expect(latestBundleMtime(dir)).toBe(fs.statSync(b).mtimeMs);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('is 0 for a missing directory', () => {
  expect(latestBundleMtime('/nonexistent/dist')).toBe(0);
});

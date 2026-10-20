/**
 * @jest-environment node
 */

/**
 * AR-31: the CDP shell's state file (it holds the AI apiKey) is private
 * (0600) even under the usual 022 umask, and is replaced atomically.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

test('state.json is written 0600 under umask 022', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cdp-storage-'));
  const script = `
    process.umask(0o022);
    const { storageApi: storage } = await import(${JSON.stringify(path.resolve(__dirname, '../cdp-shell/lib/storage.js'))});
    await new Promise(r => storage.local.set({ ai: { apiKey: 'sk-secret' } }, r));
  `;
  execFileSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, HOME: home } });
  const file = path.join(home, '.fusenlink', 'state.json');
  expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  expect(JSON.parse(fs.readFileSync(file, 'utf8')).ai.apiKey).toBe('sk-secret');
  expect(fs.readdirSync(path.dirname(file)).filter(f => f.includes('.tmp'))).toEqual([]);
  fs.rmSync(home, { recursive: true, force: true });
});

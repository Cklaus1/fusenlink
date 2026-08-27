/**
 * FusenLink one-command bring-up.
 *
 *   node launch-chrome.js                 Start the sidecar + launch Linux
 *                                         Chromium with the extension loaded,
 *                                         navigated to the invitation manager.
 *
 *   node launch-chrome.js --sidecar-only  Start the sidecar only and print the
 *                                         auth token. Use this when you want to
 *                                         drive LinkedIn from your own Windows
 *                                         Chrome (see the Windows note in README)
 *                                         instead of the bundled Chromium.
 *
 *   node launch-chrome.js --headless      Unattended run: inject the saved
 *                                         LinkedIn session (li_at from
 *                                         ~/.fusenlink/session.json) into a
 *                                         fresh headless Chromium so it boots
 *                                         already authenticated. If auth fails
 *                                         (login/checkpoint wall), the session
 *                                         is marked expired and the process
 *                                         exits non-zero. Requires a session
 *                                         saved from an interactive login first.
 *
 * Either way the auth token is printed prominently so you can
 *   export FUSENLINK_TOKEN=<token>
 * in the shell where you run the `fusenlink` CLI.
 */

const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = __dirname;
const SIDECAR = path.join(ROOT, 'sidecar', 'server.js');
const TOKEN_FILE = path.join(os.homedir(), '.fusenlink', 'sidecar.token');
const SESSION_FILE = path.join(os.homedir(), '.fusenlink', 'session.json');

const args = process.argv.slice(2);
const sidecarOnly = args.includes('--sidecar-only') || args.includes('--no-chrome');
const headless = args.includes('--headless');

// Resolve a stable token: prefer an explicit env var, then the persisted token
// file (so we reuse what the sidecar already saved), else generate a fresh one.
// We pass it to the sidecar via FUSENLINK_TOKEN so the value is deterministic
// and we can print it — the sidecar itself does not echo a reused token.
function resolveToken() {
  if (process.env.FUSENLINK_TOKEN) return process.env.FUSENLINK_TOKEN;
  try {
    const t = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
    if (t) return t;
  } catch { /* no token file yet */ }
  return crypto.randomBytes(32).toString('hex');
}

const TOKEN = resolveToken();

// --- Start the sidecar as a child process ---
const sidecar = spawn(process.execPath, [SIDECAR], {
  cwd: path.join(ROOT, 'sidecar'),
  env: { ...process.env, FUSENLINK_TOKEN: TOKEN },
  stdio: ['ignore', 'inherit', 'inherit'],
});

sidecar.on('error', (err) => {
  console.error(`[launch] failed to start sidecar: ${err.message}`);
  process.exit(1);
});
sidecar.on('exit', (code, signal) => {
  console.log(`[launch] sidecar exited (code=${code} signal=${signal || 'none'})`);
  process.exit(code || 0);
});

function banner() {
  const line = '─'.repeat(64);
  console.log(`\n${line}`);
  console.log('  FusenLink sidecar is starting on http://localhost:9333');
  console.log('');
  console.log('  AUTH TOKEN:');
  console.log(`    ${TOKEN}`);
  console.log('');
  console.log('  In the shell where you run the CLI:');
  console.log(`    export FUSENLINK_TOKEN=${TOKEN}`);
  console.log('    node cli/bin/fusenlink.js health');
  console.log(`${line}\n`);
}

// Clean up the sidecar when we exit.
function shutdown() {
  try { sidecar.kill('SIGTERM'); } catch { /* already gone */ }
}
process.on('SIGINT', () => { shutdown(); process.exit(0); });
process.on('SIGTERM', () => { shutdown(); process.exit(0); });

// --- Saved LinkedIn session helpers (headless mode) ---

function readSessionFile() {
  try {
    const rec = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'));
    if (rec && typeof rec.cookie === 'string' && rec.cookie) return rec;
  } catch { /* missing or unreadable */ }
  return null;
}

function markSessionExpired() {
  try {
    const rec = readSessionFile() || {};
    fs.writeFileSync(
      SESSION_FILE,
      JSON.stringify({ ...rec, status: 'expired' }, null, 2),
      { mode: 0o600 }
    );
  } catch (err) {
    console.warn(`[launch] could not mark session expired: ${err.message}`);
  }
}

/**
 * Headless / unattended run: inject the saved li_at cookie into a fresh
 * Chromium so it boots authenticated, then leave it running so the CLI can
 * drive playbooks. Marks the session expired and exits non-zero if the
 * injected cookie is dead (LinkedIn bounces to a login/checkpoint wall).
 */
async function runHeadless(chromium) {
  const session = readSessionFile();
  if (!session) {
    console.error('[launch] No saved LinkedIn session at ~/.fusenlink/session.json.');
    console.error('[launch] Log into LinkedIn interactively first (with the extension');
    console.error('[launch] loaded and the sidecar running), then retry --headless.');
    shutdown();
    process.exit(2);
  }
  if (session.status === 'expired') {
    console.error('[launch] Saved session is marked EXPIRED. Log into LinkedIn again');
    console.error('[launch] to refresh it, then retry --headless.');
    shutdown();
    process.exit(2);
  }

  const context = await chromium.launchPersistentContext('/tmp/chrome-profile-headless', {
    headless: true,
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [
      `--disable-extensions-except=${ROOT}`,
      `--load-extension=${ROOT}`,
      '--no-sandbox',
      '--remote-debugging-port=9222',
    ],
  });

  // Inject the saved li_at BEFORE navigating so the first request is authenticated.
  await context.addCookies([{
    name: 'li_at',
    value: session.cookie,
    domain: '.linkedin.com',
    path: '/',
    httpOnly: true,
    secure: true,
    sameSite: 'None',
  }]);

  const page = context.pages()[0] || await context.newPage();
  const AUTH_WALL = /\/(login|checkpoint|authwall|uas\/login)/;

  // A dead li_at doesn't always resolve to a clean /login URL — LinkedIn often
  // bounces an unauthenticated /feed/ request through a redirect chain that
  // Chromium aborts with ERR_TOO_MANY_REDIRECTS, making goto() throw. Treat
  // that (and any auth-wall landing URL) as an expired session, not a crash.
  let navError = null;
  try {
    await page.goto('https://www.linkedin.com/feed/', { waitUntil: 'domcontentloaded' });
    // Give any client-side auth redirect a moment to settle.
    await page.waitForTimeout(3000);
  } catch (err) {
    navError = err;
  }

  const finalUrl = page.url();
  const redirectLoop = navError && /ERR_TOO_MANY_REDIRECTS/.test(navError.message || '');
  if (redirectLoop || AUTH_WALL.test(finalUrl)) {
    const why = redirectLoop ? 'auth redirect loop' : `landed on ${finalUrl}`;
    console.error(`[launch] Auth FAILED — ${why}`);
    console.error('[launch] Marking session expired. Log into LinkedIn again to refresh.');
    markSessionExpired();
    await context.close().catch(() => {});
    shutdown();
    process.exit(3);
  }
  // A navigation error that is NOT an auth bounce (e.g. offline) is a genuine
  // failure — surface it rather than silently pretending we're authenticated.
  if (navError) {
    console.error(`[launch] Navigation error (not an auth wall): ${navError.message}`);
    await context.close().catch(() => {});
    shutdown();
    process.exit(1);
  }

  console.log(`[launch] Headless Chromium authenticated at ${finalUrl}`);
  console.log('[launch] Extension loaded; it will connect to the sidecar shortly.');
  console.log('[launch] Drive it from another shell, e.g.:');
  console.log('[launch]   node cli/bin/fusenlink.js run accept-invites');
  console.log('[launch] Ctrl-C to stop.\n');

  context.on('close', () => { shutdown(); process.exit(0); });
}

async function main() {
  banner();

  if (sidecarOnly) {
    console.log('[launch] --sidecar-only: not launching Chromium.');
    console.log('[launch] Load/refresh the extension in your own Chrome and open a');
    console.log('[launch] linkedin.com tab. Watch for "[sidecar] Extension connected".');
    console.log('[launch] Ctrl-C to stop the sidecar.\n');
    // Keep this launcher alive alongside the sidecar child.
    setInterval(() => {}, 1 << 30);
    return;
  }

  // Lazy-require Playwright so --sidecar-only works without browsers installed.
  let chromium;
  try {
    ({ chromium } = require('playwright'));
  } catch (err) {
    console.error('[launch] Playwright not available; use --sidecar-only and');
    console.error(`[launch] your own Chrome instead. (${err.message})`);
    return;
  }

  if (headless) {
    await runHeadless(chromium);
    return;
  }

  const context = await chromium.launchPersistentContext('/tmp/chrome-profile', {
    headless: false,
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [
      `--disable-extensions-except=${ROOT}`,
      `--load-extension=${ROOT}`,
      '--no-sandbox',
      '--remote-debugging-port=9222',
    ],
  });

  const page = context.pages()[0] || await context.newPage();
  await page.goto('https://www.linkedin.com/mynetwork/invitation-manager/');

  console.log('[launch] Chromium open. Log into LinkedIn in this window if needed.');
  console.log('[launch] The profile at /tmp/chrome-profile persists across runs.');
  console.log('[launch] Window stays open until you close it or Ctrl-C.\n');

  context.on('close', () => { shutdown(); process.exit(0); });
}

main().catch((e) => {
  console.error('[launch] error:', e);
  shutdown();
  process.exit(1);
});

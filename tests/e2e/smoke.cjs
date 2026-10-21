#!/usr/bin/env node
/**
 * End-to-end smoke test: CLI → sidecar → extension → page.
 *
 * Loads the built extension (dist/) into headless Chromium via Playwright,
 * serves linkedin.com from local fixture pages (route interception), starts
 * a private sidecar on a spare port with a temp HOME, and drives real
 * playbooks through the CLI. Prompts are answered with real (trusted) clicks.
 *
 *   npm run smoke            (run `npm run build` first)
 *
 * Exit code 0 and a final "SMOKE PASS" line mean every scenario passed.
 *
 * Isolation: the extension is copied to a temp dir and its default sidecar
 * port is patched to the test port, so it never connects to (and takes over
 * from) a real sidecar on :9333. Nothing is written inside the repo.
 */
const { spawn, execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');
const { chromium } = require('playwright');

const REPO = path.resolve(__dirname, '..', '..');
const PORT = 9400 + Math.floor(Math.random() * 500);
// The extension reaches the sidecar through a TCP relay (relay.halfOpen
// keeps the extension's side open when the sidecar dies, like the WSL
// mirrored-network relay did on 2026-10-20 — AR-05).
const RELAY_PORT = PORT + 500;
const TOKEN = crypto.randomBytes(16).toString('hex');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fusenlink-smoke-'));
const OVERALL_TIMEOUT_MS = 300000;

const results = [];
let sidecar;
let ctx;
let relay;

function log(...a) { console.log('[smoke]', ...a); }

// ---------------------------------------------------------------- fixtures

const INVITES_HTML = `<!doctype html><html><body><main>
<h1>Invitations</h1><div role="button" id="chip"></div><ul id="list"></ul></main>
<script>
  // Like LinkedIn's Received tab: a "Focused (N)" pending count. Paged mode
  // (sessionStorage flPaged) is LinkedIn on 2026-10-21: 12 pending, 5 shown
  // per page load, the rest only after a reload; answers survive reloads.
  const chip = document.getElementById('chip');
  if (sessionStorage.getItem('flPaged') === '1') {
    const answered = JSON.parse(sessionStorage.getItem('flAnswered') || '[]');
    const show = () => { chip.textContent = 'Focused (' + (12 - answered.length) + ')'; };
    show();
    window.__accepted = answered.length;
    const list = document.getElementById('list');
    for (const id of Array.from({ length: 12 }, (_, i) => 'p' + i).filter(id => !answered.includes(id)).slice(0, 5)) {
      const li = document.createElement('li');
      li.setAttribute('data-view-name', 'pending-invitation');
      const b = document.createElement('button');
      b.setAttribute('data-view-name', 'invitation-action');
      b.textContent = 'Accept';
      b.addEventListener('click', () => {
        answered.push(id);
        sessionStorage.setItem('flAnswered', JSON.stringify(answered));
        window.__accepted = answered.length;
        li.remove();
        // LinkedIn doesn't update the count until a reload.
      });
      li.appendChild(b);
      list.appendChild(li);
    }
  } else {
  const pages = [3, 2, 2];
  let next = 0;
  window.__accepted = 0;
  window.__ignored = 0;
  const showCount = () => { chip.textContent = 'Focused (' + (7 - window.__accepted - window.__ignored) + ')'; };
  showCount();
  function addBatch() {
    const list = document.getElementById('list');
    for (let i = 0; i < pages[next]; i++) {
      const li = document.createElement('li');
      li.setAttribute('data-view-name', 'pending-invitation');
      li.textContent = 'Person ' + next + '-' + i + ' ';
      for (const label of ['Ignore', 'Accept']) {
        const b = document.createElement('button');
        b.setAttribute('data-view-name', 'invitation-action');
        b.textContent = label;
        b.addEventListener('click', () => {
          label === 'Accept' ? window.__accepted++ : window.__ignored++;
          showCount();
          li.remove();
        });
        li.appendChild(b);
      }
      list.appendChild(li);
    }
    next++;
    document.getElementById('load-more')?.remove();
    if (next < pages.length) {
      const more = document.createElement('button');
      more.id = 'load-more';
      more.textContent = 'Load more';
      more.addEventListener('click', () => setTimeout(addBatch, 300));
      document.querySelector('main').appendChild(more);
    }
  }
  addBatch();
  }
</script></body></html>`;

const MESSAGING_HTML = `<!doctype html><html><body><main>
<a href="/messaging/compose/" id="compose-link" aria-label="Compose a new message">New message</a>
<section id="compose"></section></main>
<script>
  const CONNECTIONS = ['Jane Doe', 'Sam Lee', 'Priya Patel'];
  window.__sent = [];
  document.getElementById('compose-link').addEventListener('click', (e) => {
    e.preventDefault();
    const c = document.getElementById('compose');
    c.innerHTML = '<div id="pills"></div>' +
      '<input class="msg-connections-typeahead__search-field" placeholder="Type a name or multiple names">' +
      '<ul id="results"></ul>' +
      '<div class="msg-form__contenteditable" contenteditable="true" role="textbox"></div>' +
      '<button class="msg-form__send-button" type="submit">Send</button>';
    const recipients = [];
    const input = c.querySelector('input');
    const results = c.querySelector('#results');
    input.addEventListener('input', () => {
      const q = input.value.toLowerCase();
      setTimeout(() => {
        results.innerHTML = '';
        for (const name of CONNECTIONS.filter(n => q && n.toLowerCase().includes(q))) {
          const li = document.createElement('li');
          li.className = 'msg-connections-typeahead__search-result';
          li.textContent = name;
          li.addEventListener('click', () => {
            recipients.push(name);
            c.querySelector('#pills').textContent = recipients.join(', ');
            input.value = '';
            results.innerHTML = '';
          });
          results.appendChild(li);
        }
      }, 200);
    });
    c.querySelector('.msg-form__send-button').addEventListener('click', () => {
      window.__sent.push({ to: recipients.slice(), text: c.querySelector('.msg-form__contenteditable').textContent });
    });
  });
</script></body></html>`;

const FEED_HTML = '<!doctype html><html><body><main><h1>Feed</h1></main></body></html>';

function fixtureFor(url) {
  const p = new URL(url).pathname;
  if (p.startsWith('/mynetwork/invitation-manager')) return INVITES_HTML;
  if (p.startsWith('/messaging')) return MESSAGING_HTML;
  return FEED_HTML;
}

// ---------------------------------------------------------------- helpers

function healthy() {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: PORT, path: '/api/health', headers: { Host: `localhost:${PORT}` } }, (res) => {
      let d = '';
      res.on('data', c => (d += c));
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch { resolve(null); } });
    });
    req.on('error', () => resolve(null));
    req.setTimeout(1000, () => { req.destroy(); resolve(null); });
  });
}

async function waitFor(fn, timeoutMs, what) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Authenticated sidecar call. */
function api(method, apiPath, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request({
      host: '127.0.0.1', port: PORT, path: apiPath, method,
      headers: { Host: `localhost:${PORT}`, Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }
    }, (res) => {
      let d = '';
      res.on('data', c => (d += c));
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch { resolve(null); } });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

function cli(args, timeoutMs = 60000) {
  return new Promise((resolve) => {
    execFile(process.execPath, [path.join(REPO, 'cli/bin/fusenlink.js'), ...args], {
      env: { ...process.env, HOME: path.join(TMP, 'home'), FUSENLINK_URL: `http://localhost:${PORT}`, FUSENLINK_TOKEN: TOKEN },
      timeout: timeoutMs
    }, (err, stdout, stderr) => resolve({ code: err ? (err.code ?? 1) : 0, stdout, stderr }));
  });
}

function lastJson(text) {
  const start = text.indexOf('{');
  try { return JSON.parse(text.slice(start)); } catch { return null; }
}

// Answer FusenLink prompts on `page` with the keyboard (real, trusted input).
// The dialog lives in a closed shadow root, invisible to page scripts and to
// Playwright selectors; its host exposes role=dialog + aria-label=title.
// Focus starts on the first text field (or the first button if none); each
// answer gives the field count and the button list so we can Tab to `click`.
//   { title, fields: n, options: [...], click: 'Send', type?: 'text for first field' }
async function answerPrompts(page, answers) {
  for (const a of answers) {
    const dialog = page.locator(`[role="dialog"][aria-label="${a.title}"]`);
    await dialog.waitFor({ state: 'attached', timeout: 30000 });
    await page.waitForTimeout(200);
    if (a.type !== undefined) {
      await page.keyboard.press('Control+A');
      await page.keyboard.type(a.type);
    }
    const idx = a.options.indexOf(a.click);
    if (idx < 0) throw new Error(`unknown option ${a.click}`);
    const tabs = (a.fields > 0 ? a.fields : 0) + idx;
    for (let i = 0; i < tabs; i++) await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await dialog.waitFor({ state: 'detached', timeout: 10000 });
  }
}

async function scenario(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - t0 });
    log(`PASS ${name} (${Date.now() - t0}ms)`);
  } catch (err) {
    results.push({ name, ok: false, ms: Date.now() - t0, error: err.message });
    log(`FAIL ${name}: ${err.message}`);
    // Keep evidence outside the temp dir (which cleanup deletes).
    try {
      const pages = ctx.pages();
      log(`  tabs: ${pages.length} [${pages.map(p => p.url()).join(', ')}]`);
      for (const p of pages) {
        const vis = await Promise.race([p.evaluate(() => document.visibilityState), new Promise(r => setTimeout(() => r('evaluate timed out'), 3000))]);
        log(`  ${p.url()} visibility: ${vis}`);
        const raf = await Promise.race([p.evaluate(() => new Promise(r => requestAnimationFrame(() => r('raf fired')))), new Promise(r => setTimeout(() => r('raf did NOT fire in 3s'), 3000))]);
        log(`  rAF: ${raf}; focus: ${await p.evaluate(() => document.hasFocus())}`);
      }
      const shot = path.join(os.tmpdir(), `fusenlink-smoke-fail-${Date.now()}.png`);
      await ctx.pages()[0].screenshot({ path: shot, fullPage: true, timeout: 5000 });
      log(`  screenshot: ${shot}`);
      log(`  page: ${ctx.pages()[0].url()}`);
      log(`  panels: ${await ctx.pages()[0].locator('#li-bulk-ai-panel').count()}, overlay: ${await ctx.pages()[0].locator('#li-bulk-overlay').count()}`);
    } catch {}
  }
}

// ---------------------------------------------------------------- relay

/** TCP relay RELAY_PORT → PORT. With `halfOpen`, a sidecar that goes away
 * leaves the extension's connection open and silent instead of closing it. */
function startRelay() {
  const conns = new Set();
  const server = net.createServer((client) => {
    const up = net.connect(PORT, '127.0.0.1');
    conns.add(client); conns.add(up);
    // The sidecar checks that the Host header names its own port.
    client.once('data', (first) => {
      up.write(Buffer.from(first.toString('latin1').replace(`:${RELAY_PORT}`, `:${PORT}`), 'latin1'));
      client.pipe(up);
    });
    up.pipe(client, { end: false });
    client.on('error', () => {});
    up.on('error', () => {});
    up.on('close', () => {
      client.unpipe(up);
      if (!server.halfOpen) client.destroy();
    });
    client.on('close', () => up.destroy());
  });
  server.halfOpen = false;
  server.destroyAll = () => conns.forEach(c => c.destroy());
  server.listen(RELAY_PORT, '127.0.0.1');
  return server;
}

// ---------------------------------------------------------------- main

async function main() {
  // 1. Test copy of the extension pointed at the test port.
  const ext = path.join(TMP, 'ext');
  fs.mkdirSync(ext);
  for (const f of ['manifest.json', 'popup.html', 'options.html']) fs.copyFileSync(path.join(REPO, f), path.join(ext, f));
  for (const d of ['dist', 'icons']) fs.cpSync(path.join(REPO, d), path.join(ext, d), { recursive: true });
  const bg = path.join(ext, 'dist/background.bundle.js');
  const patched = fs.readFileSync(bg, 'utf8').replace(/\b9333\b/g, String(RELAY_PORT));
  if (!patched.includes(String(RELAY_PORT))) throw new Error('could not patch sidecar port into background bundle');
  fs.writeFileSync(bg, patched);

  // 2. Private sidecar.
  fs.mkdirSync(path.join(TMP, 'home'));
  const sidecarLog = [];
  const startSidecar = () => {
    sidecar = spawn(process.execPath, [path.join(REPO, 'sidecar/server.js')], {
      env: { ...process.env, HOME: path.join(TMP, 'home'), FUSENLINK_PORT: String(PORT), FUSENLINK_TOKEN: TOKEN },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    sidecar.stdout.on('data', d => sidecarLog.push(String(d)));
    sidecar.stderr.on('data', d => sidecarLog.push(String(d)));
  };
  startSidecar();
  await waitFor(healthy, 10000, 'sidecar health');
  relay = startRelay();
  log(`sidecar on :${PORT}`);

  // 3. Chromium with the extension; linkedin.com served from fixtures.
  ctx = await chromium.launchPersistentContext(path.join(TMP, 'profile'), {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`]
  });
  await ctx.route('https://www.linkedin.com/**', route =>
    route.fulfill({ contentType: 'text/html', body: fixtureFor(route.request().url()) }));
  const page = ctx.pages()[0] || await ctx.newPage();
  await page.goto('https://www.linkedin.com/feed/');
  await waitFor(async () => (await healthy())?.extensionConnected, 30000, 'extension to connect to sidecar');
  log('extension connected');

  await scenario('FL-01: a crafted ?__fl-run= link does not start a playbook', async () => {
    await page.goto('https://www.linkedin.com/mynetwork/invitation-manager/?__fl-run=accept-invites');
    await page.waitForTimeout(5000); // auto-run fires 1.5 s after load
    const accepted = await page.evaluate(() => window.__accepted);
    if (accepted !== 0) throw new Error(`link auto-ran accept-invites: ${accepted} accepted`);
    await page.goto('https://www.linkedin.com/feed/');
  });

  await scenario('FL-06: page scripts cannot click FusenLink buttons or reach its dialog', async () => {
    await page.goto('https://www.linkedin.com/mynetwork/invitation-manager/');
    // In the launcher's closed menu (hidden), so includeHidden.
    const btn = page.getByRole('button', { name: 'Accept All', includeHidden: true });
    await btn.waitFor({ state: 'attached', timeout: 15000 });
    // Main-world script (as LinkedIn JS or an injected tag would) clicks it.
    await page.evaluate(() => [...document.querySelectorAll('button')].find(b => b.textContent === 'Accept All').click());
    await page.waitForTimeout(4000);
    const accepted = await page.evaluate(() => window.__accepted);
    if (accepted !== 0) throw new Error(`synthetic click ran accept-invites: ${accepted} accepted`);

    await page.goto('https://www.linkedin.com/messaging/');
    const run = cli(['run', 'message-person', '--param', 'person=Jane'], 90000);
    const dialog = page.locator('[role="dialog"][aria-label="Message someone"]');
    await dialog.waitFor({ state: 'attached', timeout: 30000 });
    const reach = await page.evaluate(() => {
      const host = document.querySelector('[role="dialog"]');
      const buttons = [...document.querySelectorAll('button')].filter(b => /Write it myself|Cancel/.test(b.textContent));
      buttons.forEach(b => b.click());
      return { shadowRoot: host && host.shadowRoot !== null, buttonsVisibleToPage: buttons.length };
    });
    if (reach.shadowRoot || reach.buttonsVisibleToPage) throw new Error(`dialog reachable from page: ${JSON.stringify(reach)}`);
    await answerPrompts(page, [{ title: 'Message someone', fields: 1, options: ['Write it myself', 'Draft with AI', 'Cancel'], click: 'Cancel' }]);
    await run;
    await page.goto('https://www.linkedin.com/feed/');
  });

  await scenario('accept-invites from feed: auto-navigates and clicks Load more until done', async () => {
    const r = await cli(['run', 'accept-invites'], 90000);
    const out = lastJson(r.stdout);
    if (r.code !== 0 || !out) throw new Error(`cli exit ${r.code}: stdout=${JSON.stringify(r.stdout)} stderr=${JSON.stringify(r.stderr)}`);
    if (!page.url().includes('/mynetwork/invitation-manager/')) throw new Error(`tab not navigated: ${page.url()}`);
    const accepted = await page.evaluate(() => window.__accepted);
    const left = await page.locator('[data-view-name="pending-invitation"]').count();
    if (accepted !== 7 || left !== 0) throw new Error(`accepted ${accepted}/7, ${left} left; result ${JSON.stringify(out)}`);
    if (out.data?.processedCount !== 7) throw new Error(`processedCount ${out.data?.processedCount} != 7`);
  });

  await scenario('accept-invites reloads for invitations LinkedIn shows only after a reload', async () => {
    await page.goto('https://www.linkedin.com/mynetwork/invitation-manager/');
    await page.evaluate(() => { sessionStorage.setItem('flPaged', '1'); sessionStorage.removeItem('flAnswered'); });
    await page.reload();
    try {
      const r = await cli(['run', 'accept-invites'], 120000);
      const out = lastJson(r.stdout);
      const accepted = await page.evaluate(() => window.__accepted);
      const d = out?.data || {};
      // 5 + 5 + 2; the count only updates on a reload, so a 4th pass
      // reloads, reads the final count (0) and accepts nobody.
      if (r.code !== 0 || accepted !== 12 || d.processedCount !== 12 || d.passes !== 4 || d.firstVars?.pendingBefore !== 12 || d.vars?.pendingAfter !== 0) {
        throw new Error(`exit ${r.code}, accepted ${accepted}/12; result ${JSON.stringify(out)}`);
      }
    } finally {
      await page.evaluate(() => { sessionStorage.removeItem('flPaged'); sessionStorage.removeItem('flAnswered'); });
    }
  });

  await scenario('FL-08: daily run limit is enforced for CLI runs', async () => {
    const [sw] = ctx.serviceWorkers();
    // accept-invites already ran once above; allow 1 run per day.
    await sw.evaluate(() => new Promise(r => chrome.storage.local.set({ dailyLimits: { 'accept-invites': 1 } }, r)));
    await page.goto('https://www.linkedin.com/mynetwork/invitation-manager/');
    const r = await cli(['run', 'accept-invites'], 60000);
    const out = lastJson(r.stdout);
    const accepted = await page.evaluate(() => window.__accepted);
    await sw.evaluate(() => new Promise(r => chrome.storage.local.remove('dailyLimits', r)));
    if (accepted !== 0) throw new Error(`ran past the daily limit: ${accepted} accepted; ${r.stdout}`);
    if (out?.data?.error !== 'daily_limit' && out?.error !== 'daily_limit') throw new Error(`expected daily_limit, got ${r.stdout}`);
  });

  // SU-02: chrome.runtime.reload() can't be exercised here — in headless
  // Chromium an extension loaded with --load-extension doesn't come back
  // after a reload (probed 2026-10-20: zero workers 10 s later). What can
  // be: re-injecting the content script into a tab that already runs it
  // must not start a second copy (double runs). The orphan hand-over is
  // checked live with `fusenlink upgrade` on Windows Chrome.
  await scenario('SU-02: injecting the content script into a tab that already runs it starts no second copy', async () => {
    await page.goto('https://www.linkedin.com/mynetwork/invitation-manager/');
    await page.waitForSelector('[data-playbook-injected]', { state: 'attached', timeout: 15000 });
    const [sw] = ctx.serviceWorkers();
    const injected = await sw.evaluate(async () => {
      const tabs = await chrome.tabs.query({ url: '*://*.linkedin.com/*' });
      for (const t of tabs) await chrome.scripting.executeScript({ target: { tabId: t.id }, files: ['dist/content.bundle.js'] });
      return tabs.length;
    });
    if (!injected) throw new Error('no LinkedIn tab to inject into');
    await page.waitForTimeout(3000); // past the injected copy's init timers
    const r = await cli(['run', 'accept-invites'], 90000);
    const out = lastJson(r.stdout);
    const accepted = await page.evaluate(() => window.__accepted);
    if (r.code !== 0 || out?.data?.processedCount !== 7 || accepted !== 7) {
      throw new Error(`after re-injection: exit ${r.code}, processedCount ${out?.data?.processedCount}, accepted ${accepted} (want 7/7 — a second copy doubles runs)`);
    }
    const sets = await page.locator('[data-playbook-injected]').count();
    if (sets !== 1) throw new Error(`${sets} button sets after re-injection (want 1)`);
  });

  await scenario('message-person: finds connection, user writes text, explicit Send', async () => {
    const run = cli(['run', 'message-person', '--param', 'person=Jane'], 90000);
    await answerPrompts(page, [
      { title: 'Message someone', fields: 1, options: ['Write it myself', 'Draft with AI', 'Cancel'], click: 'Write it myself' },
      { title: 'Review before sending', fields: 1, options: ['Send', 'Cancel'], type: 'Hi Jane, smoke test.', click: 'Send' }
    ]);
    const r = await run;
    const out = lastJson(r.stdout);
    const sent = await page.evaluate(() => window.__sent);
    if (sent.length !== 1 || sent[0].to.join() !== 'Jane Doe' || sent[0].text !== 'Hi Jane, smoke test.') {
      throw new Error(`sent ${JSON.stringify(sent)}; cli ${r.stdout}`);
    }
    if (out?.data?.processedCount !== 1) throw new Error(`processedCount ${out?.data?.processedCount}`);
  });

  await scenario('intro-two: cancel at review sends nothing', async () => {
    await page.goto('https://www.linkedin.com/messaging/');
    const run = cli(['run', 'intro-two', '--param', 'person1=Jane', '--param', 'person2=Sam'], 90000);
    await answerPrompts(page, [
      { title: 'Introduce two people', fields: 2, options: ['Write it myself', 'Draft with AI', 'Cancel'], click: 'Write it myself' },
      { title: 'Review before sending', fields: 1, options: ['Send', 'Cancel'], click: 'Cancel' }
    ]);
    await run;
    const sent = await page.evaluate(() => window.__sent);
    if (sent.length !== 0) throw new Error(`sent ${JSON.stringify(sent)}`);
  });

  await scenario('live-edit + trace: fragments list and logs of last run', async () => {
    const f = await cli(['fragments', 'list']);
    if (f.code !== 0 || !f.stdout.includes('addRecipient(query)')) throw new Error(`fragments list: ${f.stdout} ${f.stderr}`);
    const l = await cli(['logs']);
    if (l.code !== 0 || !/START intro-two/.test(l.stdout) || !/END /.test(l.stdout)) throw new Error(`logs: ${l.stdout} ${l.stderr}`);
  });

  await scenario('FL-22 + AR-05: stays connected while idle, and re-dials by itself when the sidecar dies behind a half-open connection', async () => {
    await page.goto('about:blank'); // no LinkedIn tab traffic to keep the worker awake
    await page.waitForTimeout(25000); // idle long enough for a pong to have been seen
    if (!(await healthy())?.extensionConnected) throw new Error('disconnected while idle');
    // The sidecar dies but the extension's TCP connection stays open (runs
    // after the logs scenario: this empties the trace buffer).
    relay.halfOpen = true;
    const old = sidecar;
    const exited = new Promise(r => old.once('exit', r));
    old.kill();
    await exited;
    const killedAt = Date.now();
    await page.waitForTimeout(3000);
    startSidecar();
    await waitFor(healthy, 10000, 'restarted sidecar health');
    // The old code kept pinging the dead socket forever; the liveness check
    // drops it ~45-65 s after the last pong and re-dials.
    await waitFor(async () => (await healthy())?.extensionConnected, 90000, 'extension to re-dial after the sidecar died behind a half-open connection');
    log(`reconnected ${((Date.now() - killedAt) / 1000).toFixed(1)} s after the sidecar died`);
    relay.halfOpen = false;
    await page.goto('https://www.linkedin.com/feed/');
  });

  if (results.some(r => !r.ok)) {
    log('sidecar log tail:\n' + sidecarLog.join('').split('\n').slice(-15).join('\n'));
  }
}

const timer = setTimeout(() => {
  console.error('[smoke] FAIL: overall timeout');
  cleanup().finally(() => process.exit(1));
}, OVERALL_TIMEOUT_MS);

async function cleanup() {
  try { if (ctx) await ctx.close(); } catch {}
  try { if (sidecar) sidecar.kill(); } catch {}
  try { if (relay) { relay.destroyAll(); relay.close(); } } catch {}
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
}

main()
  .catch(err => { results.push({ name: 'setup', ok: false, error: err.message }); log(`FAIL setup: ${err.message}`); })
  .finally(async () => {
    clearTimeout(timer);
    await cleanup();
    const failed = results.filter(r => !r.ok);
    console.log(failed.length ? `SMOKE FAIL (${failed.length}/${results.length})` : `SMOKE PASS (${results.length} scenarios)`);
    process.exit(failed.length ? 1 : 0);
  });

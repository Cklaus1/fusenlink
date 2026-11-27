#!/usr/bin/env node
/**
 * FusenLink CLI — control the Chrome extension from the terminal.
 *
 * Usage:
 *   fusenlink run <playbook>         Run a playbook
 *   fusenlink stop                   Stop the current playbook
 *   fusenlink status                 Check extension status
 *   fusenlink playbooks              List available playbooks
 *   fusenlink schedule list          List schedules
 *   fusenlink schedule set <id> <m>  Set schedule (interval in minutes)
 *   fusenlink limits [set <id> <n>]  Show / change daily run limits
 *   fusenlink data <collection>      Get stored data
 *   fusenlink ai status              Check AI provider status
 *   fusenlink ai configure           Configure AI provider
 *   fusenlink health                 Check sidecar + extension health
 *   fusenlink playbook get|push      Read / live-edit a playbook's JSON
 *   fusenlink selectors get|push     Read / live-edit a selector registry
 *   fusenlink fragments list|get|push  Read / live-edit reusable step fragments
 *   fusenlink logs                   Show step-by-step run traces
 *   fusenlink errors [--follow]      Show errors the extension reported
 *   fusenlink upgrade [--force]      Build, deploy and reload the extension
 */

const fs = require('fs');
const path = require('path');
const client = require('../lib/client');

function stripMeta(obj) {
  if (obj && typeof obj === 'object') delete obj._requestId;
  return obj;
}

function writeJson(data, file) {
  const json = JSON.stringify(data, null, 2) + '\n';
  if (file) {
    fs.writeFileSync(file, json);
    console.error(`Wrote ${file}`);
  } else {
    process.stdout.write(json);
  }
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`Could not read ${file}: ${err.message}`);
  }
}

function formatTrace(e) {
  const t = `+${((e.t || 0) / 1000).toFixed(1)}s`.padStart(7);
  const val = (v) => (typeof v === 'string' ? v : JSON.stringify(v));
  switch (e.kind) {
    case 'start':
      return `${t} START ${e.playbookId} v${e.version ?? '?'}  ${e.url || ''}`;
    case 'end':
      return `${t} END   ${JSON.stringify(e.result)}`;
    case 'cond':
      return `${t} if    ${e.condition}  -> ${e.result}`;
    case 'break':
      return `${t} break`;
    case 'call':
      return `${t} call  ${e.fragment}`;
    case 'warn':
      return `${t} WARN  ${e.action}: ${e.message}`;
    case 'error':
      return `${t} ERROR ${e.action}${e.selector ? ' ' + e.selector : ''}: ${e.error}`;
    default: {
      let line = `${t}       ${e.action}`;
      if (e.selector) line += ` ${e.selector}`;
      if (e.message) line += ` "${e.message}"`;
      if (e.var) line += `  -> $${e.var} = ${val(e.value)}`;
      if (e.ms >= 500) line += `  (${e.ms}ms)`;
      return line;
    }
  }
}

/** Where the always-on sidecar's extension pin is set. */
const PIN_UNIT = '/etc/systemd/system/fusenlink-sidecar.service';

/** '4m ago' / '35s ago' / '2h ago'. */
function ago(at, now) {
  const s = Math.max(0, Math.round((now - at) / 1000));
  return s < 120 ? `${s}s ago` : s < 7200 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`;
}

/**
 * Why isn't the extension connected? From the sidecar's record of attempts
 * and the extension's last reported attempts (ER-03).
 * @returns {string[]} lines to print
 */
function explainDisconnect({ sidecar: c, extension: ext = {}, now = Date.now() }) {
  const lines = [];
  const since = c.lastDisconnectAt || c.startedAt;
  const recentRejection = [...(c.rejections || [])].reverse().find(r => r.at >= since);
  const notDialing = 'the extension isn\'t dialing: open the FusenLink popup, or reload FusenLink in chrome://extensions.';
  if (recentRejection) {
    lines.push(`Connection attempts are being rejected: ${recentRejection.reason} (origin ${recentRejection.origin || 'none'}, ${ago(recentRejection.at, now)}).`);
    const seenId = /^chrome-extension:\/\/(.+)$/.exec(recentRejection.origin || '')?.[1];
    if (c.pinnedExtensionId && seenId && seenId !== c.pinnedExtensionId) {
      lines.push(`The extension ID changed (pinned ${c.pinnedExtensionId}, now ${seenId}; an unpacked extension's ID follows its folder). If this is your FusenLink, set FUSENLINK_EXTENSION_ID=${seenId} in ${PIN_UNIT}, then: systemctl daemon-reload && systemctl restart fusenlink-sidecar`);
    }
  } else if (!c.everConnected) {
    lines.push(c.upgradesSinceDisconnect
      ? `${c.upgradesSinceDisconnect} connection attempts since the sidecar started ${ago(c.startedAt, now)}, none completed.`
      : `The extension has not tried to connect since the sidecar started ${ago(c.startedAt, now)} — ${notDialing}`);
  } else {
    const dropped = c.lastDisconnectAt ? `disconnected ${ago(c.lastDisconnectAt, now)} (${c.lastDisconnectReason || 'unknown'})` : 'no disconnect recorded yet';
    lines.push(`Last connected ${ago(c.lastConnectAt, now)}; ${dropped}; ${c.upgradesSinceDisconnect} connection attempts since${c.upgradesSinceDisconnect ? '.' : ` — ${notDialing}`}`);
  }
  const attempts = (ext.attempts || []).slice(-4);
  if (attempts.length) {
    lines.push(`Extension's last reported attempts: ${attempts.map(a => `${a.outcome}${a.count > 1 ? ` x${a.count}` : ''} ${ago(a.at, now)}`).join(', ')}`);
  }
  return lines;
}

/** Hash of this repo's built extension (dist/build-info.json), or null. */
function repoBuildHash() {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'dist', 'build-info.json'), 'utf8')).hash || null;
  } catch {
    return null;
  }
}

/** One line per reported extension error (ER-02). */
function formatError(e) {
  const t = new Date(e.at || e.receivedAt || Date.now()).toLocaleTimeString();
  const c = e.context || {};
  const where = [c.action, c.playbookId, c.step && `step ${c.step}`, c.path].filter(Boolean).join(' ');
  const times = e.repeated ? ` (x${e.count} more in the last minute)` : e.count > 1 ? ` (x${e.count})` : '';
  const shot = e.screenshot ? `\n          screenshot: ${e.screenshot}` : '';
  return `${t}  ${String(e.source || '?').padEnd(10)} ${String(e.level || 'error').padEnd(5)} ${e.message}${times}${where ? `   ${where}` : ''}${shot}`;
}

/** '10m', '2h', '30s' → milliseconds; undefined when absent or invalid. */
function parseDuration(v) {
  const m = /^(\d+)([smhd])$/.exec(v || '');
  return m ? Number(m[1]) * { s: 1e3, m: 6e4, h: 3.6e6, d: 8.64e7 }[m[2]] : undefined;
}

function printTraces(entries) {
  for (const e of entries) console.log(formatTrace(e));
}

// Collect repeated `--param key=value` flags into an object.
function parseParams() {
  const params = {};
  args.forEach((a, i) => {
    if (a !== '--param') return;
    const kv = args[i + 1] || '';
    const eq = kv.indexOf('=');
    if (eq > 0) params[kv.slice(0, eq)] = kv.slice(eq + 1);
  });
  return params;
}

// The extension answers a refused or failed run (daily_limit, already_running,
// a step error) with HTTP 200 and status 'error' / data.error.
/**
 * A --follow poll that rides out a sidecar restart (now routine under the
 * supervisor): failures are retried until they have lasted
 * FUSENLINK_FOLLOW_GRACE_MS (default 30 s), then the last one is thrown.
 * Returns null for a failed poll the caller should just skip (AR-30).
 */
function tolerantPoller() {
  const graceMs = Number(process.env.FUSENLINK_FOLLOW_GRACE_MS) || 30000;
  let failingSince = null;
  return async (fn) => {
    try {
      const value = await fn();
      failingSince = null;
      return value;
    } catch (err) {
      failingSince ??= Date.now();
      if (Date.now() - failingSince >= graceMs) throw err;
      return null;
    }
  };
}

/** Print a usage line to stderr and exit 2 (wrong arguments). */
function usage(line) {
  console.error(`Usage: ${line}`);
  process.exit(2);
}

function runFailed(result) {
  // {error} is the current shape; {status:'error', data:{error}} is what
  // extensions older than AR-15 return.
  return !!result?.error || result?.status === 'error' || !!result?.data?.error;
}

function flagValue(name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

const [,, command, ...args] = process.argv;

async function main() {
  try {
    switch (command) {
      case 'run': {
        const playbookId = args[0];
        if (!playbookId) {
          console.error('Usage: fusenlink run <playbook-id>');
          process.exit(1);
        }
        console.log(`Running playbook: ${playbookId}`);
        if (!args.includes('--follow')) {
          let result;
          try {
            result = await client.post('/api/run', { playbookId, params: parseParams() }, { timeoutMs: 0 });
          } catch (err) {
            // A refused or failed run: its reply (e.g. {error:'daily_limit',
            // used, limit}) goes to stdout like a successful one (AR-15).
            if (!err.body || typeof err.body !== 'object') throw err;
            result = err.body;
          }
          console.log(JSON.stringify(stripMeta(result), null, 2));
          if (runFailed(result)) process.exitCode = 1;
          break;
        }
        // --follow: stream this run's trace while waiting for it to finish.
        let { lastSeq: since, bootId } = await client.get('/api/logs?since=999999999');
        let { lastSeq: errorSince } = await client.get('/api/errors?since=999999999');
        const poll = tolerantPoller();
        let done = false;
        // Settle into {result} / {failure} immediately so a rejected run can't
        // surface as an unhandled rejection while we're still polling.
        const runOutcome = client.post('/api/run', { playbookId, params: parseParams() }, { timeoutMs: 0 })
          .then(result => ({ result }), failure => ({ failure }))
          .finally(() => { done = true; });
        while (true) {
          // Read `done` before polling: once the run has finished, this poll
          // is the final drain that picks up the trailing `end` entry.
          const finished = done;
          const page = await poll(() => client.get(`/api/logs?since=${since}&playbook=${encodeURIComponent(playbookId)}`));
          if (!page) { await new Promise(r => setTimeout(r, 1000)); continue; }
          // Sidecar restarted: sequence numbers began again from 0.
          if (page.bootId !== bootId) { bootId = page.bootId; since = 0; continue; }
          const entries = page.entries || [];
          printTraces(entries);
          if (entries.length) since = entries[entries.length - 1]._seq;
          // Errors reported for this playbook while it runs (ER-02).
          const errs = (await poll(() => client.get(`/api/errors?since=${errorSince}`))) || {};
          for (const e of errs.entries || []) {
            if (!e.context?.playbookId || e.context.playbookId === playbookId) console.log(`        ERROR ${formatError(e)}`);
          }
          errorSince = errs.lastSeq ?? errorSince;
          if (finished) break;
          await new Promise(r => setTimeout(r, 500));
        }
        let { result, failure } = await runOutcome;
        if (failure) {
          if (!failure.body || typeof failure.body !== 'object') throw failure;
          result = failure.body;
        }
        console.log(JSON.stringify(stripMeta(result), null, 2));
        if (runFailed(result)) process.exitCode = 1;
        break;
      }

      case 'stop': {
        const result = await client.post('/api/stop', {});
        console.log(JSON.stringify(result, null, 2));
        break;
      }

      case 'status': {
        const result = await client.get('/api/status');
        console.log(JSON.stringify(result, null, 2));
        break;
      }

      case 'playbooks': {
        const result = await client.get('/api/playbooks');
        if (result && typeof result === 'object' && !result.error) {
          console.log('\nAvailable Playbooks:');
          for (const [id, pb] of Object.entries(result)) {
            const ai = pb.settings?.requiresAI ? ' [AI]' : '';
            const trust = pb.trustLevel ? ` (${pb.trustLevel})` : '';
            console.log(`  ${id}${ai}${trust}`);
            console.log(`    ${pb.description || pb.name}`);
          }
        } else {
          console.log(JSON.stringify(result, null, 2));
        }
        break;
      }

      case 'schedule': {
        const subCmd = args[0];
        if (subCmd === 'list' || !subCmd) {
          const result = await client.get('/api/schedules');
          console.log(JSON.stringify(result, null, 2));
        } else if (subCmd === 'set' && flagValue('--at') !== undefined) {
          // Daily at a local time: `schedule set accept-invites --at 08:00`
          const playbookId = args[1];
          const at = flagValue('--at');
          if (!playbookId || playbookId.startsWith('--') || !/^([01]\d|2[0-3]):[0-5]\d$/.test(at || '')) {
            usage('fusenlink schedule set <playbook-id> --at HH:MM   (24h, local time of the browser)');
          }
          const result = await client.post('/api/schedule', { playbookId, config: { enabled: true, at } });
          console.log(`Scheduled ${playbookId} daily at ${at} (local time). If Chrome is closed then, it runs when Chrome starts the same morning.`);
          console.log(JSON.stringify(result, null, 2));
        } else if (subCmd === 'set') {
          const playbookId = args[1];
          const intervalRaw = args[2];
          if (!playbookId || !intervalRaw || !/^\d+$/.test(intervalRaw)) {
            console.error('Usage: fusenlink schedule set <playbook-id> <interval-minutes-as-integer>');
            console.error('  e.g.: fusenlink schedule set accept-invites 60');
            process.exit(1);
          }
          const interval = parseInt(intervalRaw, 10);
          if (interval < 1 || interval > 10080) {
            console.error('Interval must be between 1 and 10080 minutes (1 week).');
            process.exit(1);
          }
          const result = await client.post('/api/schedule', {
            playbookId,
            config: { enabled: true, intervalMinutes: interval }
          });
          console.log(`Scheduled ${playbookId} every ${interval} minutes`);
          console.log(JSON.stringify(result, null, 2));
        } else if (subCmd === 'disable') {
          const playbookId = args[1];
          if (!playbookId) usage('fusenlink schedule disable <playbook-id>');
          const result = await client.post('/api/schedule', {
            playbookId,
            config: { enabled: false, intervalMinutes: 0 }
          });
          console.log(JSON.stringify(result, null, 2));
        } else {
          usage('fusenlink schedule <list|set|disable>');
        }
        break;
      }

      case 'limits': {
        const { limits, today } = await client.get('/api/limits');
        if (args[0] === 'set') {
          const [, playbookId, nRaw] = args;
          if (!playbookId || !/^\d+$/.test(nRaw || '')) {
            console.error('Usage: fusenlink limits set <playbook-id> <runs-per-day>   (0 = unlimited)');
            process.exit(1);
          }
          // The extension replaces the whole map, so merge into the current one.
          const result = await client.post('/api/limits', { limits: { ...limits, [playbookId]: parseInt(nRaw, 10) } });
          const n = result.applied?.[playbookId];
          console.log(`${playbookId}: ${n ? `${n} runs/day` : 'unlimited'} (${today[playbookId] || 0} used today)`);
        } else {
          for (const [id, n] of Object.entries(limits)) {
            console.log(`  ${id.padEnd(22)} ${String(today[id] || 0).padStart(3)} / ${n || 'unlimited'} today`);
          }
        }
        break;
      }

      case 'data': {
        const collection = args[0];
        if (!collection) {
          console.error('Usage: fusenlink data <collection> [--full] [--format csv]');
          console.error('Collections: contacts, connections, inbox, outreach, profileReviews, activityLog');
          console.error('  --full    Dump all records (may be large)');
          process.exit(1);
        }
        const isFull = args.includes('--full');
        const formatIdx = args.indexOf('--format');
        const format = formatIdx >= 0 ? args[formatIdx + 1] : 'json';
        const limit = isFull ? 0 : (parseInt(flagValue('--limit'), 10) || 10);

        let apiPath = `/api/data/${collection}?format=${format}&limit=${limit}`;
        const result = await client.get(apiPath);

        if (!isFull) {
          const itemCount = result?.items ? Object.keys(result.items).length : (result?.entries?.length || 0);
          console.log(`Showing first ${Math.min(limit, itemCount)} of ${itemCount} items. Use --full for complete data.`);
        }
        if (format === 'csv' && result?.csv) {
          process.stdout.write(result.csv);
        } else {
          console.log(JSON.stringify(result, null, 2));
        }
        break;
      }

      case 'ai': {
        const subCmd = args[0];
        if (subCmd === 'status') {
          const result = await client.get('/api/ai/status');
          console.log(JSON.stringify(result, null, 2));
        } else if (subCmd === 'configure') {
          const config = {};
          for (let i = 1; i < args.length; i += 2) {
            const key = args[i].replace('--', '');
            config[key] = args[i + 1];
          }
          if (Object.keys(config).length === 0) {
            console.error('Usage: fusenlink ai configure --provider ollama --baseUrl http://localhost:11434/v1 --model llama3.1:8b');
            process.exit(1);
          }
          const result = await client.post('/api/ai/configure', config);
          console.log(JSON.stringify(result, null, 2));
        } else if (subCmd === 'chat') {
          const prompt = args.slice(1).join(' ');
          // No client timeout: the sidecar's route timeout (180 s) governs (AR-23).
          const result = await client.post('/api/ai/chat', {
            aiType: 'extract_summary',
            input: prompt
          }, { timeoutMs: 0 });
          console.log(result.content || JSON.stringify(result, null, 2));
        } else {
          console.error('Usage: fusenlink ai <status|configure|chat>');
        }
        break;
      }

      case 'sequence':
      case 'seq': {
        const subCmd = args[0];
        if (subCmd === 'list' || !subCmd) {
          const result = await client.get('/api/sequences');
          const items = result?.items || {};
          if (Object.keys(items).length === 0) {
            console.log('No sequences. Create one with: fusenlink seq create "My Campaign"');
          } else {
            console.log('\nSequences:');
            for (const [id, seq] of Object.entries(items)) {
              const s = seq.stats || {};
              console.log(`  ${seq.name} [${seq.status}]`);
              console.log(`    ${s.enrolled || 0} enrolled, ${s.sent || 0} sent, ${s.replied || 0} replied, ${s.completed || 0} completed`);
              console.log(`    ID: ${id}`);
            }
          }
        } else if (subCmd === 'create') {
          const name = args[1] || 'Outreach Campaign';
          const goal = args.includes('--goal') ? args[args.indexOf('--goal') + 1] : '';
          const result = await client.post('/api/sequence/create', {
            name,
            goal,
            steps: [
              { delayDays: 0, template: 'Hi {name}, I came across your profile and was impressed by your work. I\'d love to connect and explore potential synergies.', aiType: 'personalize' },
              { delayDays: 3, template: 'Hi {name}, just following up on my previous message. Would love to hear your thoughts.', aiType: 'followup' },
              { delayDays: 7, template: 'Hi {name}, last note from me. If now isn\'t the right time, no worries at all. The door is always open.', aiType: 'final' }
            ]
          });
          console.log(`Created sequence: ${result.name} (${result.id})`);
          console.log(`  ${result.steps?.length ?? 0} steps. Enroll contacts with: fusenlink seq enroll ${result.id}`);
        } else if (subCmd === 'enroll') {
          const seqId = args[1];
          if (!seqId) { console.error('Usage: fusenlink seq enroll <sequenceId>'); process.exit(1); }
          // Enroll from stored contacts
          const contacts = await client.get('/api/data/contacts');
          const items = contacts?.items ? Object.values(contacts.items) : [];
          if (items.length === 0) { console.log('No contacts. Run "fusenlink run search-extract" first.'); break; }
          const result = await client.post('/api/sequence/enroll', { sequenceId: seqId, contacts: items });
          console.log(`Enrolled ${result.enrolled} contacts into sequence`);
        } else if (subCmd === 'delete') {
          const seqId = args[1];
          if (!seqId) usage('fusenlink seq delete <sequenceId>');
          await client.post('/api/sequence/delete', { sequenceId: seqId });
          console.log('Sequence deleted');
        } else {
          usage('fusenlink seq <list|create|enroll|delete>');
        }
        break;
      }

      case 'session': {
        const subCmd = args[0] || 'status';
        if (subCmd === 'status') {
          const result = await client.get('/api/session');
          const when = result.capturedAt ? new Date(result.capturedAt).toLocaleString() : 'n/a';
          console.log(`Session:    ${result.status}`);
          console.log(`Captured:   ${when}`);
          console.log(`Source:     ${result.source}`);
          console.log(`Disk mirror: ${result.diskMirror ? 'yes (~/.fusenlink/session.json)' : 'no'}`);
        } else if (subCmd === 'save') {
          const result = await client.post('/api/session/save', {});
          if (result && result.loggedIn) {
            console.log('Session captured and mirrored to ~/.fusenlink/session.json');
          } else {
            console.log('Not logged into LinkedIn — open a LinkedIn tab in the connected Chrome and log in first.');
          }
        } else if (subCmd === 'clear') {
          await client.post('/api/session/clear', {});
          console.log('Session cleared (extension + disk).');
        } else {
          console.error('Usage: fusenlink session <status|save|clear>');
          process.exit(1);
        }
        break;
      }

      case 'playbook': {
        const [sub, target, file] = args;
        if (sub === 'get' && target) {
          const pb = stripMeta(await client.get(`/api/playbook/${encodeURIComponent(target)}`));
          if (!pb || !pb.id) throw new Error(pb?.error || `No playbook "${target}"`);
          writeJson(pb, file);
        } else if (sub === 'push' && target) {
          const pb = readJson(target);
          if (!pb.id) throw new Error(`${target} has no "id" field`);
          const result = stripMeta(await client.post(`/api/playbook/${encodeURIComponent(pb.id)}`, pb));
          if (result.error) throw new Error(result.error);
          console.log(`Pushed playbook ${pb.id} (v${pb.version ?? '?'}). Open LinkedIn tabs pick it up immediately.`);
          for (const w of result.warnings || []) console.log(`  warning: ${w}`);
        } else if (sub === 'delete' && target) {
          const result = stripMeta(await client.post(`/api/playbook/${encodeURIComponent(target)}/delete`, {}));
          if (result.error) throw new Error(result.error);
          console.log(`Deleted playbook ${target}.`);
        } else {
          console.error('Usage: fusenlink playbook get <id> [file.json]');
          console.error('       fusenlink playbook push <file.json>');
          console.error('       fusenlink playbook delete <id>   (not the built-in playbooks)');
          process.exit(1);
        }
        break;
      }

      case 'selectors': {
        const [sub, key, file] = args;
        if (sub === 'get' && key) {
          const reg = stripMeta(await client.get(`/api/selectors/${encodeURIComponent(key)}`));
          if (reg.error) throw new Error(reg.error);
          if (!Object.keys(reg).length) throw new Error(`No selector registry "${key}"`);
          writeJson(reg, file);
        } else if (sub === 'push' && key && file) {
          const reg = readJson(file);
          const result = stripMeta(await client.post(`/api/selectors/${encodeURIComponent(key)}`, reg));
          if (result.error) throw new Error(result.error);
          console.log(`Pushed selectors ${key} (v${reg.version ?? '?'}). Open LinkedIn tabs pick them up immediately.`);
        } else {
          console.error('Usage: fusenlink selectors get <registry-key> [file.json]');
          console.error('       fusenlink selectors push <registry-key> <file.json>');
          process.exit(1);
        }
        break;
      }

      case 'fragments': {
        const [sub, name, file] = args;
        if (sub === 'list' || !sub) {
          const all = stripMeta(await client.get('/api/fragments'));
          if (all.error) throw new Error(all.error);
          for (const [n, f] of Object.entries(all)) {
            const params = (f.params || []).join(', ');
            console.log(`  ${n}(${params})  v${f.version ?? '?'}`);
            if (f.description) console.log(`    ${f.description}`);
          }
        } else if (sub === 'get' && name) {
          const frag = stripMeta(await client.get(`/api/fragments/${encodeURIComponent(name)}`));
          if (frag.error) throw new Error(frag.error);
          writeJson(frag, file);
        } else if (sub === 'push' && name && file) {
          const frag = readJson(file);
          const result = stripMeta(await client.post(`/api/fragments/${encodeURIComponent(name)}`, frag));
          if (result.error) throw new Error(result.error);
          console.log(`Pushed fragment ${name} (v${frag.version ?? '?'}). The next run uses it.`);
        } else {
          console.error('Usage: fusenlink fragments list');
          console.error('       fusenlink fragments get <name> [file.json]');
          console.error('       fusenlink fragments push <name> <file.json>');
          process.exit(1);
        }
        break;
      }

      case 'logs': {
        const params = new URLSearchParams();
        params.set('runId', flagValue('--run') || 'last');
        if (flagValue('--playbook')) params.set('playbook', flagValue('--playbook'));
        if (args.includes('--json')) {
          writeJson((await client.get(`/api/logs?${params}`)).entries);
          break;
        }
        const first = await client.get(`/api/logs?${params}`);
        let entries = first.entries || [];
        let bootId = first.bootId;
        if (!entries.length && !args.includes('--follow')) {
          console.log('No run traces yet. Run a playbook first.');
          break;
        }
        printTraces(entries);
        if (!args.includes('--follow')) break;
        // --follow: keep tailing new entries from any run.
        let since = entries.length ? entries[entries.length - 1]._seq : (await client.get('/api/logs?since=999999999')).lastSeq;
        params.delete('runId');
        const poll = tolerantPoller();
        while (true) {
          await new Promise(r => setTimeout(r, 500));
          params.set('since', since);
          const page = await poll(() => client.get(`/api/logs?${params}`));
          if (!page) continue;
          // Sidecar restarted: sequence numbers began again from 0.
          if (page.bootId !== bootId) { bootId = page.bootId; since = 0; continue; }
          entries = page.entries || [];
          printTraces(entries);
          if (entries.length) since = entries[entries.length - 1]._seq;
        }
      }

      case 'screenshot': {
        // PNG of the LinkedIn tab, saved by the sidecar under ~/.fusenlink/screenshots.
        const qs = args.includes('--focus') ? '?focus=1' : '';
        const shot = await client.get(`/api/screenshot${qs}`, { timeoutMs: 60000 });
        console.log(shot.path);
        break;
      }

      case 'queue': {
        // The Review Queue: list it, or open its page in Chrome.
        if (args[0] === 'open') {
          const r = stripMeta(await client.post('/api/queue/open', {}));
          if (r.error) throw new Error(r.error);
          console.log(`Opened the Review Queue (${r.pending} waiting).`);
          break;
        }
        if (['send', 'archive', 'skip', 'undo', 'discard'].includes(args[0])) {
          // Same decisions as the page's keys; send needs the exact text.
          const [op, name, ...rest] = args;
          const text = rest.join(' ');
          if (!name || (op === 'send' && !text)) {
            console.error('Usage: fusenlink queue send <name> <text>   |   queue archive|skip|discard|undo <name>');
            process.exit(1);
          }
          const r = stripMeta(await client.post('/api/queue/act', { name, op, ...(op === 'send' ? { text } : {}) }));
          if (r.error) throw new Error(r.error);
          console.log(['skip', 'undo', 'discard'].includes(op) ? `${{ skip: 'Skipped', undo: 'Undone', discard: 'Discarded' }[op]}: ${name}` : `Queued to ${op} ${name} (after a 5-second undo window). Check: fusenlink queue`);
          break;
        }
        const q = stripMeta(await client.get('/api/queue'));
        if (q.error) throw new Error(q.error);
        if (args.includes('--json')) { writeJson(q.items); break; }
        const items = q.items || [];
        if (!items.length) { console.log('The queue is empty. Prepare replies: fusenlink run prepare-replies'); break; }
        for (const i of items) {
          const top = i.options?.[0];
          const st = i.autoArchived === true && i.status === 'archived' ? 'auto-archived' : i.status;
          console.log(`${st.padEnd(8)} ${i.starred === true ? '★' : ' '} ${String(i.name).padEnd(26)} ${String(i.category || '').padEnd(11)} ${i.summary || ''}`);
          if (i.status === 'pending' && top) console.log(`${' '.repeat(12)}→ ${top.text}`);
          else if (i.status === 'pending' && i.noReply === true && !i.error) console.log(`${' '.repeat(12)}(no reply suggested)`);
          if (i.failure) console.log(`${' '.repeat(12)}! ${i.failure}`);
        }
        console.log(`\n${items.filter(i => i.status === 'pending').length} waiting. Review: fusenlink queue open`);
        break;
      }

      case 'import': {
        // LinkedIn's data export → FusenLink. Only connections for now.
        const [what, file] = args;
        if (what !== 'connections' || !file) {
          console.error('Usage: fusenlink import connections <Basic_LinkedInDataExport.zip | Connections.csv>');
          process.exit(1);
        }
        const { readExportFile, csvRecords } = require('../lib/export-files');
        const recs = csvRecords(readExportFile(file, 'Connections.csv'), 'First Name');
        const rows = recs.map(r => ({
          firstName: r['First Name'], lastName: r['Last Name'], profileUrl: r.URL, email: r['Email Address'],
          company: r.Company, position: r.Position, connectedOn: r['Connected On']
        }));
        const BATCH = 1500; // under the sidecar's 1 MB request limit
        let stored = 0;
        let dropped = 0;
        for (let i = 0; i < rows.length; i += BATCH) {
          const res = stripMeta(await client.post('/api/import/connections', { rows: rows.slice(i, i + BATCH) }));
          if (res.error) throw new Error(`Import stopped after ${stored} connections: ${res.error}`);
          stored += res.stored || 0;
          dropped += res.dropped || 0;
          process.stderr.write(`\r${Math.min(i + BATCH, rows.length)} / ${rows.length}`);
        }
        process.stderr.write('\n');
        console.log(`Imported ${stored} connections${dropped ? ` (${dropped} rows without a profile link skipped: deleted or hidden accounts)` : ''}. See: fusenlink data connections`);
        break;
      }

      case 'replies': {
        if (args[0] === 'profile') {
          // How the user replies (rules, guide, starring): data, not code.
          const [, sub, file] = args;
          if (!sub || sub === 'get') {
            const res = stripMeta(await client.get('/api/reply-profile'));
            if (res.error) throw new Error(res.error);
            writeJson(res.profile, file);
          } else if (sub === 'push' && file) {
            const result = stripMeta(await client.post('/api/reply-profile', { profile: readJson(file) }));
            if (result.error) throw new Error(result.error);
            console.log('Saved the reply profile. The next drafts use it.');
          } else {
            console.error('Usage: fusenlink replies profile get [file.json]');
            console.error('       fusenlink replies profile push <file.json>');
            process.exit(1);
          }
          break;
        }
        // What the user did with reply-unread's options; the coach learns from it.
        const st = stripMeta(await client.get('/api/replies'));
        if (st.error) throw new Error(st.error);
        if (args.includes('--json')) { writeJson(st); break; }
        if (!st.decisions) {
          console.log('No replies yet. Run: fusenlink run reply-unread  (or FL → Reply to Unread on linkedin.com/messaging)');
          break;
        }
        const pct = (n, d) => (d ? `${Math.round((n / d) * 100)}%` : '-');
        console.log(`${st.decisions} conversations: ${st.sent} answered, ${st.skipped} skipped, ${st.labeledJobs || 0} labeled Jobs`);
        console.log(`  picked a draft as-is: ${st.pickedAsIs}   edited a draft: ${st.edited}   wrote their own: ${st.wroteOwn}`);
        console.log(`  picked by rank: ${st.pickedByRank.map((n, i) => `#${i + 1} ${n}`).join('  ')}`);
        console.log('  confidence vs. picks (calibration):');
        for (const b of st.calibration) {
          if (b.shown) console.log(`    shown at ${b.range.padEnd(8)} picked ${String(b.picked).padStart(3)} of ${String(b.shown).padStart(3)} (${pct(b.picked, b.shown)})`);
        }
        break;
      }

      case 'unread': {
        // Conversations collected by the pull-unread playbook.
        const res = await client.get('/api/data/unread');
        if (args.includes('--json')) { writeJson(res.items || {}); break; }
        const convos = Object.values(res.items || {})
          .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
        if (!convos.length) {
          console.log('No unread conversations pulled yet. Run: fusenlink run pull-unread');
          break;
        }
        for (const c of convos) {
          // LinkedIn names the sender only on the first message of a group.
          let sender = null;
          const msgs = (c.messages || []).map((m) => { sender = m.sender || sender; return { sender, text: m.text || '' }; });
          // The new part: the trailing messages from the other person (all
          // with --all; the last three when that can't be told, e.g. groups).
          let start = msgs.length;
          while (start > 0 && msgs[start - 1].sender === c.name) start--;
          const shown = args.includes('--all') ? msgs : (start < msgs.length ? msgs.slice(start) : msgs.slice(-3));
          console.log(`\n== ${c.name}  (${c.time || 'no time'})`);
          for (const m of shown) console.log(`   ${m.sender || '?'}: ${m.text}`);
        }
        break;
      }

      case 'errors': {
        // Errors the extension reported to the sidecar (ER-02).
        const params = new URLSearchParams({ limit: flagValue('--limit') || '50' });
        if (flagValue('--source')) params.set('source', flagValue('--source'));
        if (flagValue('--level')) params.set('level', flagValue('--level'));
        const window = parseDuration(flagValue('--since'));
        const recent = (list) => (window ? list.filter(e => (e.at || e.receivedAt) >= Date.now() - window) : list);
        const first = await client.get(`/api/errors?${params}`);
        if (args.includes('--json')) { writeJson(recent(first.entries || [])); break; }
        const shown = recent(first.entries || []);
        if (!shown.length && !args.includes('--follow')) {
          console.log('No errors reported.');
          break;
        }
        for (const e of shown) console.log(formatError(e));
        if (!args.includes('--follow')) break;
        let { lastSeq: since, bootId } = first;
        const poll = tolerantPoller();
        while (true) {
          await new Promise(r => setTimeout(r, 1000));
          params.set('since', since);
          const page = await poll(() => client.get(`/api/errors?${params}`));
          if (!page) continue;
          // Sidecar restarted: sequence numbers began again from 0.
          if (page.bootId !== bootId) { bootId = page.bootId; since = 0; continue; }
          for (const e of page.entries || []) console.log(formatError(e));
          since = page.lastSeq ?? since;
        }
      }

      case 'upgrade': {
        // Build, copy to the folder Chrome loads, reload the extension, and
        // wait until it reports the new build (SU-01).
        const os = require('os');
        const { deploy } = require('../../scripts/deploy.js');
        let target = process.env.FUSENLINK_DEPLOY_DIR;
        if (!target) {
          try { target = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.fusenlink', 'config.json'), 'utf8')).deployDir; } catch {}
        }
        const force = args.includes('--force');
        if (!force) {
          let busy;
          try {
            busy = Object.values((await client.get('/api/active-runs')).runs || {});
          } catch (err) {
            if (!/Unknown action/.test(err.message)) throw err;
            // An extension older than this command: ask its tab instead. An
            // unreachable tab (page script orphaned by an earlier reload)
            // can't report a run, so it doesn't block the upgrade.
            const st = await client.get('/api/status').catch(() => null);
            busy = st?.status === 'running' ? [{ playbookId: st.playbookId || 'a playbook' }] : [];
          }
          if (busy.length) {
            console.error(`${busy.map(r => r.playbookId).join(', ')} is running; reloading the extension would stop it mid-run (and it could not be stopped from the CLI afterwards). Retry when it finishes, or pass --force.`);
            process.exit(1);
          }
        }
        if (!args.includes('--no-build')) {
          require('child_process').execFileSync('npm', ['run', 'build'], { cwd: path.join(__dirname, '..', '..'), stdio: 'inherit' });
        }
        const deployed = deploy({ target });
        console.log(`Deployed build ${deployed.hash} to ${deployed.target} (${deployed.mode})`);

        const before = (await client.get('/api/diag')).extension?.buildInfo?.hash || 'unknown';
        const reloadAt = Date.now();
        await client.post('/api/system/reload', { reason: 'fusenlink upgrade' });
        // The old connection looks alive until Chrome closes it, so only a
        // hello sent after the reload, carrying the new hash, counts.
        const waitMs = (Number(flagValue('--wait')) || 90) * 1000;
        while (Date.now() - reloadAt < waitMs) {
          await new Promise(r => setTimeout(r, 1000));
          let ext;
          try { ext = (await client.get('/api/diag')).extension; } catch { continue; }
          if (ext?.connected && ext.buildInfo?.hash === deployed.hash && ext.helloAt >= reloadAt) {
            console.log(`Upgraded ${before} → ${deployed.hash}`);
            return;
          }
        }
        console.error(`The extension did not reconnect with build ${deployed.hash} within ${waitMs / 1000} s. Check \`fusenlink health\`; open LinkedIn tabs may need a refresh.`);
        process.exit(1);
      }

      case 'health': {
        const result = await client.get('/api/health');
        console.log(`Sidecar: running`);
        console.log(`Extension: ${result.extensionConnected ? 'connected' : 'not connected'}`);
        // Details need the token; health itself works without one.
        let diag = null;
        try { diag = await client.get('/api/diag'); } catch { /* no token, or an older sidecar */ }
        if (!result.extensionConnected && diag?.sidecar) {
          for (const line of explainDisconnect(diag)) console.log(`  ${line}`);
        }
        const seenId = diag?.sidecar?.lastExtensionId;
        if (seenId) {
          const pin = diag.sidecar.pinnedExtensionId;
          console.log(`Extension ID: ${seenId}${pin === seenId ? ' (pinned)' : pin ? '' : ` (not pinned: set FUSENLINK_EXTENSION_ID=${seenId} in ${PIN_UNIT})`}`);
        }
        const running = diag?.extension?.buildInfo?.hash;
        if (running) {
          console.log(`Extension build: ${running}`);
          const ours = repoBuildHash();
          if (ours && ours !== running) {
            console.log(`  The extension's build differs from this repo's build (${ours}). Run \`fusenlink upgrade\`.`);
          }
        }
        break;
      }

      default:
        console.log(`FusenLink CLI v1.0.0

Usage: fusenlink <command> [options]

Commands:
  run <playbook> [--follow] [--param k=v ...]
                              Run a playbook (--follow streams its trace and
                              errors reported for that playbook meanwhile;
                              --param pre-fills inputs, e.g. person="Jane Doe")
  stop                        Stop current playbook
  status                      Check extension status
  playbooks                   List available playbooks
  schedule list               List schedules
  schedule set <id> <minutes> Set recurring schedule
  schedule set <id> --at HH:MM  Run daily at a local time (e.g. --at 08:00)
  schedule disable <id>       Disable a schedule
  errors [--follow] [--since 10m] [--source content|background|popup|options] [--level error|warn]
                              Errors the extension reported (also shown inline by run --follow)
  upgrade [--force] [--no-build]
                              Build, copy to the folder Chrome loads (FUSENLINK_DEPLOY_DIR or
                              deployDir in ~/.fusenlink/config.json), reload FusenLink, and wait
                              for it to report the new build. Refuses while a playbook runs.
  screenshot [--focus]        Save a PNG of the LinkedIn tab and print its path (--focus brings
                              the tab to the front first; otherwise a background tab is reported)
  queue [open] [--json]       The Review Queue of prepared replies; "open" shows its page in Chrome
  queue send <name> <text>    Approve and send this text to <name>; queue archive|skip|discard|undo <name>
                              (discard: remove an entry with wrong drafts; nothing on LinkedIn, nothing learned)
  import connections <file>   Import your connections from LinkedIn's data export (.zip or Connections.csv)
  replies [--json]            How you answered reply-unread's drafts, and how its confidence matches your picks
  replies profile get [file]  How drafts are written for you: rules, word limit, reply guide, who to star
  replies profile push <file> Save your reply profile (keep it outside the repo, e.g. ~/.fusenlink/reply-profile.json)
  unread [--all] [--json]     Unread conversations pulled by "run pull-unread" (latest messages;
                              --all for the whole loaded thread)
  limits                      Show daily run limits and today's counts
  limits set <id> <n>         Set a playbook's runs/day (0 = unlimited)
  data <collection>           Get stored data (contacts, inbox, etc.)
  ai status                   Check AI provider status
  ai configure --provider ... Configure AI provider
  ai chat <prompt>            Chat with AI
  session status              Show saved LinkedIn session (for headless runs)
  session save               Capture the current LinkedIn session (li_at)
  session clear              Clear the saved session
  health                      Check sidecar + extension connection
  playbook get <id> [file]    Print / save a playbook's JSON
  playbook push <file>        Live-update a playbook (no rebuild/reload)
  playbook delete <id>        Delete a playbook you added (built-in ones stay)
  selectors get <key> [file]  Print / save a selector registry
  selectors push <key> <file> Live-update a selector registry
  fragments list              List reusable step fragments (callSteps)
  fragments get <name> [file] Print / save a fragment
  fragments push <name> <file>
                              Live-update a fragment
  logs [--run <id>|last] [--playbook <id>] [--follow] [--json]
                              Step-by-step trace of a run (default: last run)

Options:
  --format csv|json           Output format for data command
  --limit N                   Limit results`);
    }
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}

main();

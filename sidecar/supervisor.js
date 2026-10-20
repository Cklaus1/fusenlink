#!/usr/bin/env node
/**
 * Sidecar supervisor (SU-03): runs server.js as a child and restarts it
 *  - when the sidecar or CLI-client code changes (a new version goes live
 *    without anyone restarting it), but never while a CLI run is waiting on
 *    the extension (the child is asked over IPC; up to 30 min);
 *  - when it crashes, with backoff (1, 2, 4 … 30 s).
 * The child saves its trace and error buffers before a requested restart
 * and the next one restores them (same boot id), so `logs`/`errors
 * --follow` keep their place. SIGTERM/SIGINT stop the child too, so nothing
 * is left holding the port.
 *
 * Usage: node sidecar/supervisor.js   (npm start in sidecar/)
 * Env: FUSENLINK_WATCH — comma-separated paths to watch instead of the
 *      defaults; FUSENLINK_SUPERVISOR_POLL_MS — busy re-check interval.
 */

const fs = require('fs');
const path = require('path');
const { fork } = require('child_process');

const SERVER = path.join(__dirname, 'server.js');
const DEFAULT_WATCH = [__dirname, path.join(__dirname, '..', 'cli', 'lib')];
const DEBOUNCE_MS = 1000;
const BUSY_POLL_MS = Number(process.env.FUSENLINK_SUPERVISOR_POLL_MS) || 5000;
const MAX_BUSY_WAIT_MS = 30 * 60 * 1000;
const STABLE_MS = 60 * 1000;      // up this long → crash backoff resets
const MAX_BACKOFF_MS = 30 * 1000;

let child = null;
let stopping = false;
let restarting = false;
let backoffMs = 1000;
let startedAt = 0;

const log = (...a) => console.log('[supervisor]', ...a);

function start() {
  startedAt = Date.now();
  child = fork(SERVER, [], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  const me = child;
  me.on('exit', (code, signal) => {
    if (child !== me) return;
    child = null;
    if (stopping) return process.exit(0);
    if (restarting) return; // restart() starts the next one
    if (Date.now() - startedAt > STABLE_MS) backoffMs = 1000;
    log(`sidecar exited (${signal || code}); restarting in ${backoffMs / 1000} s`);
    setTimeout(() => { if (!stopping) start(); }, backoffMs);
    backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS);
  });
}

/** Ask the child how many CLI runs are waiting; null when it can't answer. */
function pendingRuns() {
  return new Promise((resolve) => {
    if (!child || !child.connected) return resolve(null);
    const me = child;
    const timer = setTimeout(() => { me.off('message', onMsg); resolve(null); }, 2000);
    function onMsg(msg) {
      if (msg?.type !== 'status') return;
      clearTimeout(timer);
      me.off('message', onMsg);
      resolve(msg.pendingRuns);
    }
    me.on('message', onMsg);
    me.send({ type: 'status' });
  });
}

async function restart(reason) {
  if (restarting || stopping) return;
  restarting = true;
  try {
    const waitStart = Date.now();
    while ((await pendingRuns()) > 0 && Date.now() - waitStart < MAX_BUSY_WAIT_MS) {
      log(`${reason}; waiting for a CLI run to finish before restarting`);
      await new Promise(r => setTimeout(r, BUSY_POLL_MS));
    }
    if (Date.now() - waitStart >= MAX_BUSY_WAIT_MS) log('a run is still waiting after 30 min; restarting anyway');
    log(`${reason}; restarting the sidecar`);
    const old = child;
    if (old) {
      const exited = new Promise(r => old.once('exit', r));
      if (old.connected) old.send({ type: 'shutdown' });
      else old.kill();
      const forced = setTimeout(() => old.kill('SIGKILL'), 10000);
      await exited;
      clearTimeout(forced);
    }
    backoffMs = 1000;
    if (!stopping) start();
  } finally {
    restarting = false;
  }
}

function watch(paths) {
  let timer = null;
  for (const p of paths) {
    try {
      fs.watch(p, (event, file) => {
        if (file && !String(file).endsWith('.js') && fs.statSync(p).isDirectory()) return;
        clearTimeout(timer);
        timer = setTimeout(() => restart(`${file || p} changed`), DEBOUNCE_MS);
      });
    } catch (err) {
      log(`not watching ${p}: ${err.message}`);
    }
  }
}

function stop(signal) {
  stopping = true;
  if (!child) process.exit(0);
  child.kill(signal);
  setTimeout(() => { child?.kill('SIGKILL'); process.exit(0); }, 5000).unref();
}

process.on('SIGTERM', () => stop('SIGTERM'));
process.on('SIGINT', () => stop('SIGINT'));

const watched = process.env.FUSENLINK_WATCH ? process.env.FUSENLINK_WATCH.split(',') : DEFAULT_WATCH;
watch(watched);
log(`watching ${watched.join(', ')}`);
start();

/**
 * Background Service Worker — entry point.
 * Manages settings, playbook storage, scheduling, and message routing.
 */

import { initializeDefaults } from './playbook-store.js';
import { initMessageRouter, handleMessage } from './message-router.js';
import { initScheduler } from './scheduler.js';
import { initRunTracking } from './run-dispatch.js';
import { initUpdater } from './updater.js';
import { initWsBridge, sendExtError } from './ws-bridge.js';
import { setErrorSink, reportError, installGlobalErrorHandlers } from '../shared/error-reporter.js';
import { initSequenceManager } from './sequence-manager.js';
import { initReplyDetector } from './reply-detector.js';
import { initCohortManager } from './cohort-manager.js';
import { initSessionManager } from './session-manager.js';
import { initReinjection } from './reinject.js';
import { initReplyQueue } from './reply-queue.js';

// Initialize defaults on install
chrome.runtime.onInstalled.addListener(async () => {
  await initializeDefaults();
});

// Bug 16: also re-run on browser/service-worker startup. onInstalled does
// NOT fire when the user toggles the extension off and back on, so any
// migration that should have run during that cycle was being skipped.
// initializeDefaults is idempotent (only seeds when keys are missing or
// when the shipped version is higher than what's stored), so re-running
// here is safe.
chrome.runtime.onStartup.addListener(async () => {
  await initializeDefaults();
  // Scheduler restores alarms on init
});

// Errors from every background module reach the sidecar (ER-01).
setErrorSink({ source: 'background', send: sendExtError });
installGlobalErrorHandlers(self);

// The sidecar bridge starts first and on its own: an exception in any other
// module's init must not also cut the CLI off from the extension (AR-28).
initWsBridge((message, respond) => {
  // Route WS messages through the same handler as chrome.runtime messages
  handleMessage(message, null, respond);
}).catch(err => reportError(err, { action: 'init:ws-bridge' }));

/** Run one module's init; report a failure instead of aborting the rest. */
function init(name, fn) {
  try {
    const r = fn();
    if (r && typeof r.catch === 'function') r.catch(err => reportError(err, { action: `init:${name}` }));
  } catch (err) {
    reportError(err, { action: `init:${name}` });
  }
}

init('message-router', initMessageRouter);

// Scheduler restores saved alarms; run tracking prunes runs of closed tabs.
init('scheduler', initScheduler);
init('run-tracking', initRunTracking);

// Initialize the updater (optional — set a URL to enable remote updates)
// URL must be HTTPS and hostname must be in the allowedHosts list (second arg,
// default: ['raw.githubusercontent.com']). See updater.js SECURITY / TODO notes
// before re-enabling — signature verification is not yet implemented.
// initUpdater('https://raw.githubusercontent.com/Cklaus1/fusenlink/main/playbooks/latest.json');
// initUpdater('https://raw.githubusercontent.com/Cklaus1/fusenlink/main/playbooks/latest.json', ['raw.githubusercontent.com']);

// Sequence manager (hourly check for due messages), reply detector (inbox
// every 6 hours), cohort manager (hourly shared-data sync), session manager
// (auto-captures li_at on login for headless runs).
init('sequence-manager', initSequenceManager);
init('reply-detector', initReplyDetector);
init('cohort-manager', initCohortManager);
init('session-manager', initSessionManager);

// After a reload, put the new content script into open LinkedIn tabs (SU-02).
init('reinjection', initReinjection);
init('reply-queue', initReplyQueue);

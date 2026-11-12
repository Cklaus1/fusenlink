/**
 * Core engine actions: variables, control flow helpers, progress.
 */

import { reportWarning } from '../../shared/error-reporter.js';

export function setVar(step, engine) {
  engine.vars[step.var] = engine._resolve(step.value);
}

export function incrementVar(step, engine) {
  engine.vars[step.var] = (engine.vars[step.var] || 0) + 1;
}

export function appendArray(step, engine) {
  const existing = engine.vars[step.var] || [];
  const newItems = engine._resolve(step.items);
  if (Array.isArray(newItems)) {
    engine.vars[step.var] = [...existing, ...newItems];
  }
}

export function updateProgress(step, engine, Overlay) {
  Overlay.updateProgress(
    engine._resolve(step.processed) ?? engine.vars.processedCount ?? 0,
    engine._resolve(step.total) ?? engine.vars.totalCount ?? 0,
    engine.getElapsedSeconds()
  );
}

export function log(step, engine, Overlay) {
  Overlay.updateStatus(engine._resolve(step.message) || step.message);
}

/**
 * Tell the user something went wrong, through `fusenlink errors` (not just
 * the overlay). `fail: true` ends the run as failed — a scheduled run then
 * records an error — instead of a quiet "complete" that did nothing; `code`
 * reaches the run result as `errorCode`, and `quiet` (with fail) skips the
 * error report and the failure screenshot.
 * Keep `message` to the playbook's own words: no page text.
 */
export function report(step, engine) {
  const message = String(engine._resolve(step.message) || step.message);
  if (step.fail) {
    const err = new Error(message);
    if (step.code) err.code = String(step.code); // e.g. 'not_visible': the scheduler retries when the user is back
    // An expected condition the caller handles: no error report or
    // failure screenshot (overnight runs filled `fusenlink errors`).
    if (step.quiet) err.quiet = true;
    throw err;
  }
  reportWarning(message, { action: 'report', playbookId: engine.playbook?.id, runId: engine._runId });
}

/** The page's current address in `var` (e.g. an opened thread's own link). */
export function getUrl(step, engine) {
  engine.vars[step.var] = window.location.href;
}

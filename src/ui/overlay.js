/**
 * Overlay UI Component — floating progress display.
 * Consolidated from lib/overlay.js with cleanup.
 */

let overlayElement = null;
let statusElement = null;
let progressElement = null;
let stopButton = null;
let stopCallback = null;
// The pending auto-hide after a summary. Cleared whenever an overlay is shown
// or hidden: otherwise the previous run's timer removed the next run's
// overlay and its Stop button 5 s in (AR-16).
let hideTimer = null;
const HIDE_AFTER_MS = 5000;
const HIDE_AFTER_ERROR_MS = 20000;
// Which content-script copy owns the overlay, and whether its run is still
// going. After an extension reload the orphaned copy's engine keeps running
// in the page; the new copy must see that run (review F2).
const OWNER = Math.random().toString(36).slice(2, 10);

/**
 * Create and show the overlay UI.
 * @param {string} label - The action label to display
 */
export function showOverlay(label) {
  clearTimeout(hideTimer);
  if (overlayElement) {
    hideOverlay();
  }

  overlayElement = document.createElement('div');
  overlayElement.id = 'li-bulk-overlay';
  overlayElement.setAttribute('data-fl-owner', OWNER);
  overlayElement.setAttribute('data-fl-state', 'running');
  overlayElement.setAttribute('role', 'status');
  overlayElement.setAttribute('aria-live', 'polite');

  Object.assign(overlayElement.style, {
    position: 'fixed',
    bottom: '20px',
    right: '20px',
    backgroundColor: 'white',
    borderRadius: '8px',
    boxShadow: '0 2px 10px rgba(0, 0, 0, 0.1)',
    padding: '16px',
    zIndex: '9999',
    fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
    display: 'flex',
    flexDirection: 'column',
    minWidth: '250px',
    border: '1px solid #e0e0e0'
  });

  // Header
  const headerElement = document.createElement('div');
  Object.assign(headerElement.style, {
    fontWeight: 'bold',
    marginBottom: '8px',
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center'
  });

  const labelSpan = document.createElement('span');
  labelSpan.textContent = label;
  labelSpan.style.color = '#0a66c2';
  headerElement.appendChild(labelSpan);

  // Progress
  progressElement = document.createElement('div');
  progressElement.textContent = 'Initializing...';
  Object.assign(progressElement.style, { margin: '8px 0', fontSize: '14px' });

  // Status
  statusElement = document.createElement('div');
  statusElement.textContent = 'Starting...';
  Object.assign(statusElement.style, { fontSize: '12px', color: '#666', marginBottom: '12px' });

  // Stop button
  stopButton = document.createElement('button');
  stopButton.textContent = 'Stop';
  stopButton.setAttribute('aria-label', 'Stop current action');
  Object.assign(stopButton.style, {
    backgroundColor: '#d11124',
    color: 'white',
    border: 'none',
    borderRadius: '4px',
    padding: '6px 12px',
    cursor: 'pointer',
    fontSize: '14px',
    fontWeight: 'bold',
    alignSelf: 'flex-end'
  });

  stopButton.addEventListener('click', () => {
    if (typeof stopCallback === 'function') {
      stopCallback();
      updateStatus('Stopping...');
      stopButton.disabled = true;
      stopButton.textContent = 'Stopping...';
      Object.assign(stopButton.style, { backgroundColor: '#999', cursor: 'default' });
    }
  });

  overlayElement.appendChild(headerElement);
  overlayElement.appendChild(progressElement);
  overlayElement.appendChild(statusElement);
  overlayElement.appendChild(stopButton);

  document.body.appendChild(overlayElement);
}

/**
 * Update the progress display.
 * @param {number} processed
 * @param {number} total
 * @param {number} [elapsedSeconds]
 */
export function updateProgress(processed, total, elapsedSeconds) {
  if (!progressElement) return;
  let text = `Processed: ${processed}`;
  if (total > 0) text += ` / ${total}`;
  if (typeof elapsedSeconds === 'number' && isFinite(elapsedSeconds)) {
    text += ` \u2022 ${elapsedSeconds.toFixed(1)}s elapsed`;
  }
  progressElement.textContent = text;
}

/**
 * Update the status message.
 * @param {string} message
 */
export function updateStatus(message) {
  if (!statusElement) return;
  statusElement.textContent = message;
}

/**
 * Show a summary message and transition the stop button to Done.
 * @param {string} text - Summary text
 * @param {Object} [opts]
 * @param {boolean} [opts.error] - the run failed: say so, in red, and keep it
 *   up longer (AR-13: a failed run used to read "Completed")
 */
export function showSummary(text, { error = false } = {}) {
  if (!overlayElement) return;
  overlayElement.setAttribute('data-fl-state', 'done');
  if (progressElement) progressElement.textContent = text;
  if (statusElement) statusElement.textContent = error ? 'Error' : 'Completed';
  if (stopButton) {
    stopButton.disabled = true;
    stopButton.textContent = 'Done';
    Object.assign(stopButton.style, { backgroundColor: error ? '#d93025' : '#0a66c2', cursor: 'default' });
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => hideOverlay(), error ? HIDE_AFTER_ERROR_MS : HIDE_AFTER_MS);
  }
}

/**
 * Hide and remove the overlay.
 */
export function hideOverlay() {
  clearTimeout(hideTimer);
  hideTimer = null;
  if (overlayElement && overlayElement.parentNode) {
    overlayElement.parentNode.removeChild(overlayElement);
  }
  overlayElement = null;
  statusElement = null;
  progressElement = null;
  stopButton = null;
  stopCallback = null;
}

/**
 * Register a callback for the stop button.
 * @param {Function} callback
 */
export function onStop(callback) {
  stopCallback = callback;
}

/**
 * Check if the overlay is currently visible.
 * @returns {boolean}
 */
export function isOverlayVisible() {
  return overlayElement !== null;
}

/**
 * True when another content-script copy (one orphaned by an extension
 * reload) still has a run going in this page.
 * @returns {boolean}
 */
export function isForeignRunInProgress() {
  const el = document.getElementById('li-bulk-overlay');
  return !!el && el.getAttribute('data-fl-owner') !== OWNER && el.getAttribute('data-fl-state') === 'running';
}

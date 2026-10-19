/**
 * Recurring chrome.alarms that survive service-worker restarts.
 *
 * chrome.alarms.create() with an existing name cancels that alarm and
 * restarts its period. Module init code runs on every service-worker wake
 * (which happens constantly — reconnect alarms, tab messages), so creating
 * unconditionally kept pushing hourly / 6-hourly work into the future and it
 * might never fire. Create only when the alarm is missing or its period
 * changed.
 */

/**
 * @param {string} name
 * @param {number} periodInMinutes
 * @returns {Promise<boolean>} true if the alarm was (re)created
 */
export function ensureAlarm(name, periodInMinutes) {
  return new Promise((resolve) => {
    chrome.alarms.get(name, (existing) => {
      if (existing && existing.periodInMinutes === periodInMinutes) {
        resolve(false);
        return;
      }
      chrome.alarms.create(name, { periodInMinutes });
      resolve(true);
    });
  });
}

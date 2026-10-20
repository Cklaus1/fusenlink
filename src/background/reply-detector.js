/**
 * ReplyDetector — scans inbox for replies from active sequence contacts.
 *
 * Runs daily via chrome.alarms. When a sequence contact replies:
 * 1. Marks them as 'replied' in the sequence (stops follow-ups)
 * 2. Sends a Chrome notification
 * 3. Logs the event
 *
 * Detection strategy: the inbox-analysis playbook (and live messaging tab)
 * extracts conversation participants. We match by normalized profile slug
 * when available and fall back to name-only matching, skipping ambiguous
 * names that map to multiple active sequence contacts.
 */

import { MSG } from '../shared/messages.js';
import { STORAGE_KEYS } from '../shared/constants.js';
import * as Seq from './sequence-manager.js';
import * as Data from './data-store.js';
import { ensureAlarm } from './alarms.js';

function normalizeProfileUrl(url) {
  if (!url) return '';
  const match = String(url).match(/\/in\/([^/?#]+)/);
  if (match) return match[1].toLowerCase();
  // Allow a bare slug to be passed through.
  if (/^[a-z0-9\-_.]+$/i.test(url)) return url.toLowerCase();
  return '';
}

const REPLY_CHECK_ALARM = 'reply-check';
const CHECK_INTERVAL_MINUTES = 360; // Every 6 hours

/**
 * Initialize the reply detector.
 */
export function initReplyDetector() {
  chrome.alarms.onAlarm.addListener(async (alarm) => {
    if (alarm.name === REPLY_CHECK_ALARM) {
      await checkForReplies();
    }
  });

  // ensureAlarm, not create: the worker wakes every minute or so, and
  // re-creating a 6-hour alarm on each wake means it never fires (AR-06).
  ensureAlarm(REPLY_CHECK_ALARM, CHECK_INTERVAL_MINUTES);
}

/**
 * Check inbox for replies from sequence contacts.
 * Can be triggered manually or by alarm.
 * @returns {Promise<{detected: number, contacts: string[]}>}
 */
export async function checkForReplies() {
  const sequences = await Seq.getSequences();
  const items = sequences.items || {};

  // Build maps of active contacts:
  //   bySlug: normalized profile slug → [{seqId, profileUrl, contact}]
  //   byName: lowercased name → [{seqId, profileUrl, contact}]
  // Slug-keyed lookup is preferred and unambiguous; name is the fallback.
  const bySlug = new Map();
  const byName = new Map();
  for (const [seqId, seq] of Object.entries(items)) {
    if (seq.status !== 'active') continue;
    for (const [profileUrl, contact] of Object.entries(seq.contacts)) {
      if (contact.status !== 'active') continue;
      if (contact.messages.length === 0) continue; // Haven't sent first message yet

      const slug = normalizeProfileUrl(profileUrl);
      if (slug) {
        if (!bySlug.has(slug)) bySlug.set(slug, []);
        bySlug.get(slug).push({ seqId, profileUrl, contact });
      }

      const name = (contact.name || '').toLowerCase().trim();
      if (name) {
        if (!byName.has(name)) byName.set(name, []);
        byName.get(name).push({ seqId, profileUrl, contact });
      }
    }
  }

  if (bySlug.size === 0 && byName.size === 0) return { detected: 0, contacts: [] };

  // Reply evidence = conversations whose latest message is from them. A
  // conversation where we wrote last (LinkedIn shows "You: ..." as its
  // preview) is not a reply — that's the thread our own first message
  // created, which used to halt every sequence after step 1.
  const inboxData = await getStoredInbox();
  const recentNames = extractConversationNames(inboxData);
  const recentSlugs = new Set();

  // Live scan of an open messaging tab (per-card last-sender check).
  const live = await scanLiveInbox();
  live.names.forEach((name, i) => {
    if (live.lastFromMe[i] === true) return;
    recentNames.add(name.toLowerCase().trim());
  });
  live.profileUrls.forEach((slug, i) => {
    if (live.lastFromMe[i] === true) return;
    const norm = normalizeProfileUrl(slug);
    if (norm) recentSlugs.add(norm);
  });

  // Track which (seqId, profileUrl) pairs we've already matched so a contact
  // hit by slug isn't re-processed by the name fallback.
  const detected = [];
  const matchedKeys = new Set();

  // Pass 1: slug matches (unambiguous).
  for (const slug of recentSlugs) {
    const entries = bySlug.get(slug);
    if (!entries) continue;
    for (const { seqId, profileUrl, contact } of entries) {
      const key = `${seqId}\0${profileUrl}`;
      if (matchedKeys.has(key)) continue;
      if (contact.messages.length > 0 && contact.status === 'active') {
        matchedKeys.add(key);
        await Seq.markReplied(seqId, profileUrl);
        detected.push(contact.name);
        await logReply(seqId, profileUrl, contact.name);
      }
    }
  }

  // Pass 2: name fallback. Skip names that map to multiple sequence contacts
  // since we cannot disambiguate without a profile URL.
  for (const name of recentNames) {
    const entries = byName.get(name);
    if (!entries) continue;

    // Filter out entries already matched by slug in pass 1.
    const remaining = entries.filter(
      ({ seqId, profileUrl }) => !matchedKeys.has(`${seqId}\0${profileUrl}`)
    );
    if (remaining.length === 0) continue;

    if (remaining.length > 1) {
      console.warn(
        `ReplyDetector: ambiguous name "${name}" matches ${remaining.length} active sequence contacts; skipping all to avoid false positives`
      );
      continue;
    }

    const { seqId, profileUrl, contact } = remaining[0];
    const key = `${seqId}\0${profileUrl}`;
    if (contact.messages.length > 0 && contact.status === 'active') {
      matchedKeys.add(key);
      await Seq.markReplied(seqId, profileUrl);
      detected.push(contact.name);
      await logReply(seqId, profileUrl, contact.name);
    }
  }

  // Notify user if replies detected
  if (detected.length > 0) {
    const names = detected.slice(0, 3).join(', ');
    const more = detected.length > 3 ? ` and ${detected.length - 3} more` : '';

    chrome.notifications.create(`replies-${Date.now()}`, {
      type: 'basic',
      iconUrl: 'icons/icon128.png',
      title: 'FusenLink — New Replies!',
      message: `${detected.length} sequence contact(s) replied: ${names}${more}`
    });
  }

  return { detected: detected.length, contacts: detected };
}

/**
 * Get stored inbox data from previous inbox-analysis runs.
 */
async function getStoredInbox() {
  return new Promise(resolve => {
    chrome.storage.local.get(STORAGE_KEYS.DATA_INBOX, (result) => {
      resolve(result[STORAGE_KEYS.DATA_INBOX] || {});
    });
  });
}

/**
 * Names from stored inbox entries that show the contact wrote last.
 * Only raw conversation entries with a preview qualify; the inbox-analysis
 * AI buckets (highPriority/lowPriority/spam) carry no sender information,
 * so they are not reply evidence.
 * @returns {Set<string>}
 */
function extractConversationNames(inboxData) {
  const names = new Set();
  if (Array.isArray(inboxData.entries)) {
    for (const entry of inboxData.entries) {
      if (!entry.name || typeof entry.preview !== 'string') continue;
      if (isFromMe(entry.preview)) continue;
      names.add(entry.name.toLowerCase().trim());
    }
  }
  return names;
}

/** LinkedIn prefixes the conversation preview with "You:" when we sent last. */
function isFromMe(preview) {
  return /^\s*You:/.test(preview || '');
}

/**
 * Try to scan the live inbox by sending a message to an open messaging tab.
 * @returns {Promise<{names: string[], profileUrls: string[], lastFromMe: Array<boolean|null>}>}
 *   aligned arrays; lastFromMe[i] is true when we sent conversation i's last message
 */
async function scanLiveInbox() {
  const empty = { names: [], profileUrls: [], lastFromMe: [] };
  try {
    const tabs = await chrome.tabs.query({ url: '*://*.linkedin.com/messaging/*' });
    if (tabs.length === 0) return empty;

    return new Promise((resolve) => {
      let resolved = false;
      let timer = null;
      const done = (value) => {
        if (resolved) return;
        resolved = true;
        if (timer) clearTimeout(timer);
        resolve(value);
      };

      chrome.tabs.sendMessage(tabs[0].id, {
        type: 'extractInboxNames'
      }, (result) => {
        if (chrome.runtime.lastError || !result) {
          done(empty);
          return;
        }
        done({
          names: result.names || [],
          profileUrls: result.profileUrls || [],
          lastFromMe: result.lastFromMe || []
        });
      });

      timer = setTimeout(() => done(empty), 5000);
    });
  } catch {
    return empty;
  }
}

/**
 * Log a detected reply via the central activity log (locked).
 */
async function logReply(seqId, profileUrl, name) {
  return Data.logActivity({
    playbookId: 'reply-detected',
    action: 'reply_detected',
    target: profileUrl,
    details: { name, sequenceId: seqId },
    outcome: 'replied'
  });
}

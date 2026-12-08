/**
 * Reply coach — drafts reply options for an inbox thread and learns from
 * what the user does with them (the reply-unread playbook).
 *
 * Every decision lands in the `replyFeedback` collection: the options shown
 * (with the model's raw confidence), which one the user picked ('0'..'4',
 * 'own' or 'skip') and the text actually sent. Two things improve with it:
 *
 *  1. Voice: the next request carries the user's most recent sent replies
 *     (their own words and edits first) and a few conversations they chose
 *     not to answer, so drafts sound like them and stop proposing replies to
 *     what they skip.
 *  2. Confidence: the model's 0–1 guess is calibrated against how often
 *     options with that guess were actually picked, so "80%" comes to mean
 *     "picked about 80% of the time".
 *
 * Nothing leaves the machine except the AI request itself, which already
 * carries the thread being answered.
 */

import { getData } from './data-store.js';
import { STORAGE_KEYS } from '../shared/constants.js';
import { DEFAULT_REPLY_PROFILE, mergeReplyProfile, validateReplyProfile } from '../defaults/reply-profile.js';

export const FEEDBACK_COLLECTION = 'replyFeedback';
export const MAX_OPTIONS = 5;
const wordCount = t => String(t).trim().split(/\s+/).length;
// Intents of drafts that say no; dropped unless the profile allows declineReplies.
const DECLINE_INTENT = /\b(declin\w*|pass(ing)?|no thanks|not interested|turn(ing)? down|reject\w*|say(ing)? no)\b/i;
// Text-level decline guard (avoids false positives on "pass this along to Mahima").
const DECLINE_TEXT = /(?:\bi['\u2019]?(?:ll|\s+will|\s+have\s+to|\s+must)\s+pass\b(?!\s+(?:this|it|your|along|on|them))|\bno\s+thanks?\b|\bno\s+thank\s+you\b|\bnot\s+interested\b|\b(?:have\s+to|going\s+to|must)\s+decline\b)/i;
export const REPLY_MAX_TOKENS = 2048; // 5 options + reasons + summary; 1024 cut answers off
const EXAMPLES = 8;          // sent replies shown to the model
const SKIP_EXAMPLES = 4;     // skipped conversations shown to the model
const SNIPPET = 300;         // characters of a message in an example
const BUCKETS = 5;           // confidence calibration buckets (0–.2, … .8–1)
const PRIOR_WEIGHT = 4;      // how many picks a bucket needs to outweigh the model

/**
 * The profile in effect: the user's stored reply profile over the generic
 * default (src/defaults/reply-profile.js). Everything personal lives there.
 */
export async function getReplyProfile() {
  const res = await chrome.storage.local.get(STORAGE_KEYS.REPLY_PROFILE);
  return mergeReplyProfile(res?.[STORAGE_KEYS.REPLY_PROFILE]);
}

/**
 * Save a reply profile (replaces the stored one; missing fields use the default).
 * @returns {Promise<{success: boolean, errors?: string[]}>}
 */
export async function saveReplyProfile(profile) {
  const errors = validateReplyProfile(profile);
  if (errors.length) return { success: false, errors };
  await chrome.storage.local.set({ [STORAGE_KEYS.REPLY_PROFILE]: profile });
  return { success: true };
}

/** Appended to a retry after an unreadable answer. */
export function shortRetry(profile = DEFAULT_REPLY_PROFILE) {
  const limit = profile.maxWords ? `each at most ${profile.maxWords} words` : 'each one short sentence';
  return `Your last answer could not be read. Answer again with only the JSON object, at most 3 options, ${limit}.`;
}

/**
 * The system prompt for reply options, built from a reply profile.
 * @param {Object} [profile] - a merged profile (getReplyProfile)
 */
export function replyOptionsPrompt(profile = DEFAULT_REPLY_PROFILE) {
  const guide = profile.guide.length
    ? 'How the owner usually handles each kind of message (follow these shapes; the first option should usually be the matching one):\n' +
      profile.guide.map(g => `- ${g.when}: ${g.how}.${g.example ? ` e.g. "${g.example}"` : ''}`).join('\n') + '\n'
    : '';
  const rules = [...profile.rules];
  if (!profile.declineReplies) {
    rules.push('Never draft a reply that declines, passes or says no. When the owner would not answer (cold pitches, vendors, unsolicited asks), set "noReply": true and return no options; the owner simply doesn\'t respond.');
  }
  if (profile.maxWords) rules.push(`Keep each reply to at most ${profile.maxWords} words.`);
  const voice = profile.maxWords
    ? `same tone and sign-off habits, but never longer than ${profile.maxWords} words`
    : 'same length, tone and sign-off habits';
  const star = profile.starCriteria
    ? `The owner stars ${profile.starCriteria}.`
    : 'Rate by how important a follow-up looks.';
  const never = profile.neverStar ? ` Never star ${profile.neverStar} (rate those near 0).` : '';
  return `You draft replies to LinkedIn messages for the inbox owner.
You get the conversation (oldest first; the owner's own messages are the ones not sent by "name") and notes on how the owner replies.
Propose 3 to 5 replies that differ in intent, e.g. propose a call, ask a clarifying question, short thanks, point them elsewhere${profile.declineReplies ? ', politely decline' : ''}.
${guide}${profile.style ? `Style: ${profile.style}\n` : ''}${rules.length ? `Rules the owner set:\n${rules.map(r => `- ${r}`).join('\n')}\n` : ''}Write in the owner's voice as shown in the notes: ${voice}. No placeholders like [Name] or [link]; leave out what you don't know.
For each reply give:
- "intent": 2-4 words
- "text": the reply
- "confidence": 0 to 1, how likely the owner is to send this one (the options' confidences should roughly add up to 1)
Order by confidence, highest first.
Also classify the conversation as "category": one of "job_seeker" (asking for a job, referral or role), "pitch" (selling or fundraising), "networking", "news" (sharing an update, no ask), "personal", "other"; and "categoryConfidence": 0 to 1, how sure you are. Be strict with job_seeker: high only when they clearly ask for a job, referral or introductions for a role.
Also rate "star": 0 to 1, how likely the owner would star this conversation to follow up. ${star}${never}
Return JSON: { "summary": "<what they want, at most 8 words, no names>", "category": "...", "categoryConfidence": 0.0, "star": 0.0,${profile.declineReplies ? '' : ' "noReply": false,'} "options": [ ... ] }`;
}

// The summary shares the dialog's one-line title with the name and count.
export const SUMMARY_MAX = 70;

export const CATEGORIES = ['job_seeker', 'pitch', 'networking', 'news', 'personal', 'other'];
// Decisions that answered nothing: not counted for calibration.
const NOT_ANSWERED = new Set(['skip', 'jobs', 'archive']);

const clip = (s, n = SNIPPET) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** The other person's latest message in a stored decision ('' if none). */
function incomingOf(entry) {
  const msgs = Array.isArray(entry.messages) ? entry.messages : [];
  let sender = null;
  const withSenders = msgs.map((m) => { sender = m?.sender || sender; return { sender, text: m?.text || '' }; });
  const theirs = withSenders.filter(m => m.sender && entry.name && String(m.sender).trim() === String(entry.name).trim());
  return clip((theirs.at(-1) || withSenders.at(-1) || {}).text);
}

async function decisions() {
  const res = await getData(FEEDBACK_COLLECTION);
  return Array.isArray(res?.entries) ? res.entries : [];
}

/**
 * The user message for a reply_options request: the thread plus what the
 * user's past decisions say about how they reply.
 * @param {{name?: string, messages?: Array<{sender?: string, text?: string}>}} input
 * @param {Object[]} [history] - stored decisions (default: the collection)
 * @returns {Promise<string>}
 */
/**
 * Look up the sender in the user's imported 1st-degree LinkedIn connections
 * (`data.connections`) so drafts know their real role & company (e.g. MTS at
 * Physical Intelligence vs. a campus student) before choosing a route.
 * @param {string} [name]
 * @param {Object} [connectionsData] - optional override for tests
 */
export async function lookupConnectionProfile(name, connectionsData) {
  const target = String(name || "").trim().toLowerCase();
  if (!target) return null;
  const data = connectionsData ?? await getData("connections");
  const items = data?.items && typeof data.items === "object" ? Object.values(data.items) : [];
  for (const c of items) {
    if (!c || typeof c !== "object") continue;
    const cn = String(c.name || `${c.firstName || ""} ${c.lastName || ""}`).trim().toLowerCase();
    if (cn && cn === target) return c;
  }
  return null;
}

export async function buildReplyRequest(input, history, profile, connectionsData) {
  const prof = profile || await getReplyProfile();
  const past = history || await decisions();
  const sent = past.filter(e => !NOT_ANSWERED.has(e.choice) && e.sent);
  // The user's own words and edits teach the most; then the rest.
  const ranked = [...sent.filter(e => e.choice === 'own' || isEdited(e)), ...sent.filter(e => !(e.choice === 'own' || isEdited(e)))];
  const examples = ranked.slice(0, EXAMPLES * 2).sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp))).slice(0, EXAMPLES);
  const skipped = past.filter(e => e.choice === 'skip').slice(-SKIP_EXAMPLES);
  const jobs = past.filter(e => e.choice === 'jobs').slice(-SKIP_EXAMPLES);

  let notes = '';
  if (examples.length) {
    notes += 'How the owner actually replied recently:\n' + examples.map(e =>
      // Cleaned like drafts: replies sent before a profile rule must not teach it back.
      `- ${e.name || 'Someone'} wrote: "${incomingOf(e)}"\n  Owner sent: "${cleanReply(clip(e.sent, 500), prof)}"`).join('\n') + '\n\n';
  }
  if (skipped.length) {
    notes += 'Messages the owner chose not to answer (offer short or no-commitment replies to similar ones):\n' +
      skipped.map(e => `- ${e.name || 'Someone'}: "${incomingOf(e)}"`).join('\n') + '\n\n';
  }
  if (jobs.length) {
    notes += 'Messages the owner filed under Jobs instead of answering (classify similar ones as "job_seeker"):\n' +
      jobs.map(e => `- ${e.name || 'Someone'}: "${incomingOf(e)}"`).join('\n') + '\n\n';
  }
  const conn = await lookupConnectionProfile(input?.name, connectionsData);
  let connNote = "";
  if (conn && (conn.position || conn.company)) {
    const roleCo = conn.position && conn.company
      ? `${conn.position} at ${conn.company}`
      : (conn.position || conn.company);
    const since = conn.connectedOn ? ` (connected ${conn.connectedOn})` : "";
    connNote = `Known LinkedIn connection profile for ${input?.name}: ${roleCo}${since}. Use this real role/company when classifying and routing; do not assume they are a student if they work in industry.\n\n`;
  }
  const thread = (input?.messages || []).map(m => ({ sender: m?.sender || undefined, text: clip(m?.text, 1500) }));
  return `${notes || 'No reply history yet.\n\n'}${connNote}Conversation with ${input?.name || 'this person'}:\n${JSON.stringify(thread, null, 2)}`;
}

function isEdited(e) {
  const i = Number(e.choice);
  const shown = Number.isInteger(i) && Array.isArray(e.options) ? e.options[i]?.text : null;
  return !!(shown && e.sent && shown.trim() !== String(e.sent).trim());
}

/**
 * A draft as it may be shown. With the profile's noEmDash (kept in code
 * because models write them anyway): " — " and "—" become ", "; a spaced
 * en dash used as a dash too. Ranges like "2–3" are left alone.
 * @param {string} text
 * @param {Object} [profile]
 */
export function cleanReply(text, profile = DEFAULT_REPLY_PROFILE) {
  if (!profile.noEmDash) return String(text).trim();
  return String(text)
    .replace(/\s*\u2014\s*/g, ', ')
    .replace(/\s+\u2013\s+/g, ', ')
    .replace(/,\s*([.!?])/g, '$1')
    .replace(/^,\s*/, '')
    .trim();
}

const bucketOf = c => Math.min(BUCKETS - 1, Math.max(0, Math.floor(Number(c) * BUCKETS)));

/**
 * Pick rate per confidence bucket, from past decisions: each option shown
 * is a trial, the chosen one a success. Skips don't count (nothing was
 * picked because no reply was wanted, not because the options were bad).
 * @param {Object[]} history
 * @returns {Array<{shown: number, picked: number}>}
 */
export function bucketStats(history) {
  const stats = Array.from({ length: BUCKETS }, () => ({ shown: 0, picked: 0 }));
  for (const e of history) {
    if (NOT_ANSWERED.has(e.choice) || !Array.isArray(e.options)) continue;
    e.options.forEach((o, i) => {
      const raw = Number(o?.rawConfidence ?? o?.confidence);
      if (!Number.isFinite(raw)) return;
      const b = stats[bucketOf(raw)];
      b.shown++;
      if (String(e.choice) === String(i)) b.picked++;
    });
  }
  return stats;
}

/**
 * Clean up the model's options and calibrate their confidence: at most
 * MAX_OPTIONS, each with text; `rawConfidence` keeps the model's number,
 * `confidence` blends it with the observed pick rate for that range
 * (the model's number counts as PRIOR_WEIGHT picks).
 * @param {Object[]} options
 * @param {Object[]} history
 */
export function calibrate(options, history, profile = DEFAULT_REPLY_PROFILE) {
  const limit = profile.dropOverWords;
  const short = o => !limit || wordCount(o.text) <= limit;
  const stats = bucketStats(history);
  return (Array.isArray(options) ? options : [])
    .filter(o => o && typeof o.text === 'string' && o.text.trim())
    // The model sometimes drafts a "no" anyway; without declineReplies, check both intent and text.
    .filter(o => profile.declineReplies || (!DECLINE_INTENT.test(String(o.intent || '')) && !DECLINE_TEXT.test(String(o.text || ''))))
    // Drafts over the profile's dropOverWords go when a shorter one exists.
    .filter((o, _i, all) => short(o) || !all.some(x => x && typeof x.text === 'string' && x.text.trim() && short(x)))
    .slice(0, MAX_OPTIONS)
    .map((o) => {
      let raw = Number(o.confidence);
      if (!Number.isFinite(raw)) raw = 0.2;
      raw = Math.min(1, Math.max(0, raw));
      const b = stats[bucketOf(raw)];
      const confidence = (b.picked + PRIOR_WEIGHT * raw) / (b.shown + PRIOR_WEIGHT);
      return {
        intent: clip(o.intent || 'Reply', 40),
        text: cleanReply(o.text, profile),
        rawConfidence: Math.round(raw * 100) / 100,
        confidence: Math.round(confidence * 100) / 100
      };
    })
    .sort((a, b) => b.confidence - a.confidence);
}

/**
 * Turn a model reply into what the playbook shows and stores:
 * {summary, options, recent}. `recent` is the thread's last few messages,
 * trimmed, with the sender carried forward — what a stored decision keeps
 * instead of the whole thread.
 * @param {Object} parsed - the model's JSON
 * @param {Object} [input] - the request's {name, messages}
 * @param {Object[]} [history]
 */
export async function shapeReplyOptions(parsed, input, history, profile) {
  const prof = profile || await getReplyProfile();
  const past = history || await decisions();
  let sender = null;
  const recent = (Array.isArray(input?.messages) ? input.messages : [])
    .map((m) => { sender = m?.sender || sender; return { sender: sender || undefined, text: clip(m?.text, 500) }; })
    .slice(-4);
  const category = CATEGORIES.includes(parsed?.category) ? parsed.category : 'other';
  // Missing or odd: 0, so nothing is filed automatically on a guess.
  const c = Number(parsed?.categoryConfidence);
  const categoryConfidence = Number.isFinite(c) ? Math.round(Math.min(1, Math.max(0, c)) * 100) / 100 : 0;
  const st = Number(parsed?.star);
  // A job request is labeled Jobs, not starred; missing or odd: 0.
  const star = category === 'job_seeker' || !Number.isFinite(st) ? 0 : Math.round(Math.min(1, Math.max(0, st)) * 100) / 100;
  // No reply suggested: the model said so, or every draft was a "no".
  const options = parsed?.noReply === true && !prof.declineReplies ? [] : calibrate(parsed?.options, past, prof);
  const noReply = !prof.declineReplies && options.length === 0;
  // Did the owner ever write in this thread? Any named sender other than the
  // other person counts (conservative for group threads).
  let who = null;
  const ownerWrote = (Array.isArray(input?.messages) ? input.messages : []).some((m) => {
    who = m?.sender || who;
    return !!who && !!input?.name && String(who).trim() !== String(input.name).trim();
  });
  const at = Number(prof.autoArchiveNoReplyAt) || 0;
  const autoArchive = at > 0 && noReply && !parsed?.error && category === 'pitch' && categoryConfidence >= at && !ownerWrote;
  return { summary: cleanReply(clip(parsed?.summary || '', SUMMARY_MAX), prof).replace(/[.\s]+$/, ''), category, categoryConfidence, star, noReply, autoArchive, options, recent };
}

/**
 * What the user has done with the options so far (`fusenlink replies`).
 * @param {Object[]} [history]
 */
export async function replyStats(history) {
  const past = history || await decisions();
  const answered = past.filter(e => !NOT_ANSWERED.has(e.choice));
  const picked = answered.filter(e => /^\d+$/.test(String(e.choice)));
  const byRank = Array.from({ length: MAX_OPTIONS }, (_, i) => picked.filter(e => Number(e.choice) === i).length);
  return {
    decisions: past.length,
    sent: answered.filter(e => e.sent).length,
    skipped: past.filter(e => e.choice === 'skip').length,
    labeledJobs: past.filter(e => e.choice === 'jobs').length,
    pickedAnOption: picked.length,
    pickedAsIs: picked.filter(e => !isEdited(e)).length,
    edited: picked.filter(isEdited).length,
    wroteOwn: answered.filter(e => e.choice === 'own').length,
    pickedByRank: byRank,
    calibration: bucketStats(past).map((b, i) => ({
      range: `${i * 20}-${(i + 1) * 20}%`, shown: b.shown, picked: b.picked,
      rate: b.shown ? Math.round((b.picked / b.shown) * 100) : null
    }))
  };
}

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

export const FEEDBACK_COLLECTION = 'replyFeedback';
export const MAX_OPTIONS = 5;
// The owner wants terse replies (Nov 17). The prompt asks for at most 12
// words; drafts over this many are dropped when a shorter one exists.
export const MAX_REPLY_WORDS = 16;
const wordCount = t => String(t).trim().split(/\s+/).length;
export const REPLY_MAX_TOKENS = 2048; // 5 options + reasons + summary; 1024 cut answers off
// Appended to a retry after an unreadable answer.
export const SHORT_RETRY = 'Your last answer could not be read. Answer again with only the JSON object, at most 3 options, each at most 12 words.';
const EXAMPLES = 8;          // sent replies shown to the model
const SKIP_EXAMPLES = 4;     // skipped conversations shown to the model
const SNIPPET = 300;         // characters of a message in an example
const BUCKETS = 5;           // confidence calibration buckets (0–.2, … .8–1)
const PRIOR_WEIGHT = 4;      // how many picks a bucket needs to outweigh the model

/**
 * How the owner replies, by kind of message: read from their past LinkedIn
 * replies (harvest-replies, Nov 3; 5 threads with replies) and approved by
 * them. It is a starting point; their sent replies and skips refine it.
 */
export const OWNER_REPLY_GUIDE = `How the owner usually handles each kind of message (follow these shapes; the first option should usually be the matching one):
- A pitch that comes through someone they know: route it to their team. e.g. "Sure, I'll connect you with Mahima."
- A Georgia Tech student or early founder asking for help or mentorship: first ask whether they are in a program, and say where the owner focuses. e.g. "Are you in Create-X? That's where we focus."
- A Georgia Tech alum or peer reaching out: warm thanks, then something concrete: coffee if they are in Atlanta, or move to WhatsApp. e.g. "Great to hear from you. Coffee next time you're in Atlanta?"
- News or an update with no ask: one short line of thanks. e.g. "Thanks Luis, good to see."
- Someone the owner just met: open with something personal from the meeting.
- Cold pitches, vendors, services and cold fundraising asks: the owner almost never replies. Make the first option a polite pass of a few words, e.g. "Thanks, I'll pass."
Style: very short, warm, no fluff, usually one question; route to a program or a person rather than taking it on personally.`;

export const REPLY_OPTIONS_PROMPT = `You draft replies to LinkedIn messages for the inbox owner.
You get the conversation (oldest first; the owner's own messages are the ones not sent by "name") and notes on how the owner replies.
Propose 3 to 5 replies that differ in intent, e.g. propose a call, ask a clarifying question, short thanks, point them elsewhere, politely decline.
${OWNER_REPLY_GUIDE}
Rules the owner set:
- Never use em dashes. Use a comma, a period or "and" instead.
- Be very terse: one sentence, at most 12 words, ideally under 8. No filler, no restating what they said, no pleasantries beyond a quick thanks.
- Don't assume a request that isn't there. If they only share news or an update, say that in the summary and don't treat it as a pitch or an ask.
Write in the owner's voice as shown in the notes: same tone and sign-off habits, but never longer than the 12-word limit. No placeholders like [Name] or [link]; leave out what you don't know.
For each reply give:
- "intent": 2-4 words
- "text": the reply
- "confidence": 0 to 1, how likely the owner is to send this one (the options' confidences should roughly add up to 1)
Order by confidence, highest first.
Also classify the conversation as "category": one of "job_seeker" (asking for a job, referral or role), "pitch" (selling or fundraising), "networking", "news" (sharing an update, no ask), "personal", "other"; and "categoryConfidence": 0 to 1, how sure you are. Be strict with job_seeker: high only when they clearly ask for a job, referral or introductions for a role.
Also rate "star": 0 to 1, how likely the owner would star this conversation to follow up. The owner stars relationships in their Georgia Tech and Atlanta startup world: Georgia Tech or other college student and alum founders (Create-X, Klaus Startup Challenge, GT Spark, Launchpad), people who met the owner or heard them speak, old colleagues (e.g. ISS), warm intros from someone the owner knows, and ecosystem partners. Never star cold pitches, vendors, services, cold fundraising asks or job requests (rate those near 0).
Return JSON: { "summary": "<what they want, at most 8 words, no names>", "category": "...", "categoryConfidence": 0.0, "star": 0.0, "options": [ ... ] }`;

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
export async function buildReplyRequest(input, history) {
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
      // Cleaned like drafts: replies sent before the no-em-dash rule must not teach it back.
      `- ${e.name || 'Someone'} wrote: "${incomingOf(e)}"\n  Owner sent: "${cleanReply(clip(e.sent, 500))}"`).join('\n') + '\n\n';
  }
  if (skipped.length) {
    notes += 'Messages the owner chose not to answer (offer short or no-commitment replies to similar ones):\n' +
      skipped.map(e => `- ${e.name || 'Someone'}: "${incomingOf(e)}"`).join('\n') + '\n\n';
  }
  if (jobs.length) {
    notes += 'Messages the owner filed under Jobs instead of answering (classify similar ones as "job_seeker"):\n' +
      jobs.map(e => `- ${e.name || 'Someone'}: "${incomingOf(e)}"`).join('\n') + '\n\n';
  }
  const thread = (input?.messages || []).map(m => ({ sender: m?.sender || undefined, text: clip(m?.text, 1500) }));
  return `${notes || 'No reply history yet.\n\n'}Conversation with ${input?.name || 'this person'}:\n${JSON.stringify(thread, null, 2)}`;
}

function isEdited(e) {
  const i = Number(e.choice);
  const shown = Number.isInteger(i) && Array.isArray(e.options) ? e.options[i]?.text : null;
  return !!(shown && e.sent && shown.trim() !== String(e.sent).trim());
}

/**
 * A draft as it may be shown: never an em dash (the owner's rule, kept here
 * because models write them anyway). " — " and "—" become ", "; a spaced
 * en dash used as a dash too. Ranges like "2–3" are left alone.
 * @param {string} text
 */
export function cleanReply(text) {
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
export function calibrate(options, history) {
  const stats = bucketStats(history);
  return (Array.isArray(options) ? options : [])
    .filter(o => o && typeof o.text === 'string' && o.text.trim())
    .filter((o, _i, all) => wordCount(o.text) <= MAX_REPLY_WORDS ||
      !all.some(x => x && typeof x.text === 'string' && x.text.trim() && wordCount(x.text) <= MAX_REPLY_WORDS))
    .slice(0, MAX_OPTIONS)
    .map((o) => {
      let raw = Number(o.confidence);
      if (!Number.isFinite(raw)) raw = 0.2;
      raw = Math.min(1, Math.max(0, raw));
      const b = stats[bucketOf(raw)];
      const confidence = (b.picked + PRIOR_WEIGHT * raw) / (b.shown + PRIOR_WEIGHT);
      return {
        intent: clip(o.intent || 'Reply', 40),
        text: cleanReply(o.text),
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
export async function shapeReplyOptions(parsed, input, history) {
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
  return { summary: cleanReply(clip(parsed?.summary || '', SUMMARY_MAX)).replace(/[.\s]+$/, ''), category, categoryConfidence, star, options: calibrate(parsed?.options, past), recent };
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

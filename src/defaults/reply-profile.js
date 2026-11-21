/**
 * Reply profile: everything about HOW one person replies, as data.
 *
 * The reply coach (src/background/reply-coach.js) builds its prompt and
 * cleans its drafts from this profile; the code holds nothing about any one
 * user. This default is generic. A user's own profile is stored in
 * chrome.storage (STORAGE_KEYS.REPLY_PROFILE) and edited with
 * `fusenlink replies profile get|push <file>`; keep it outside the repo
 * (e.g. ~/.fusenlink/reply-profile.json).
 *
 * Fields:
 *   rules         lines the drafts must follow ("Be friendly", ...)
 *   maxWords      the prompt asks for at most this many words per draft (0: no limit)
 *   dropOverWords drafts longer than this are dropped when a shorter one exists (0: keep all)
 *   noEmDash      replace em dashes in everything written as the user
 *   declineReplies false: never draft a reply that declines or passes; when the
 *                 user wouldn't answer, suggest no reply instead (Nov 17)
 *   autoArchiveNoReplyAt  archive a conversation without asking when no reply is
 *                 suggested, it is a pitch (cold pitch, vendor, service), the
 *                 AI is at least this sure of that, and the user never wrote
 *                 in it (0: never; Nov 20)
 *   guide         how the user handles each kind of message:
 *                 [{ when, how, example? }]
 *   style         one line on the user's overall style
 *   starCriteria  who the user stars (follows up with); '' = rate by general importance
 *   neverStar     who the user never stars
 */
export const DEFAULT_REPLY_PROFILE = {
  rules: [
    "Don't assume a request that isn't there. If they only share news or an update, say that in the summary and don't treat it as a pitch or an ask."
  ],
  maxWords: 40,
  dropOverWords: 0,
  noEmDash: false,
  declineReplies: false,
  autoArchiveNoReplyAt: 0.9,
  guide: [],
  style: 'Friendly and to the point.',
  starCriteria: 'people the owner knows or has met, warm introductions, and conversations that need a follow-up',
  neverStar: 'cold pitches, vendors, services and job requests'
};

const STRING_FIELDS = ['style', 'starCriteria', 'neverStar'];
const NUMBER_FIELDS = ['maxWords', 'dropOverWords'];
const MAX_TEXT = 2000;
const MAX_ITEMS = 30;

/**
 * Check a profile someone wants to save. Unknown fields are refused so a
 * typo doesn't silently do nothing.
 * @param {Object} p
 * @returns {string[]} errors ([] when valid)
 */
export function validateReplyProfile(p) {
  const errors = [];
  if (!p || typeof p !== 'object' || Array.isArray(p)) return ['the profile must be a JSON object'];
  const known = new Set(Object.keys(DEFAULT_REPLY_PROFILE));
  for (const k of Object.keys(p)) if (!known.has(k)) errors.push(`unknown field "${k}" (known: ${[...known].join(', ')})`);
  for (const k of STRING_FIELDS) {
    if (k in p && (typeof p[k] !== 'string' || p[k].length > MAX_TEXT)) errors.push(`"${k}" must be text (at most ${MAX_TEXT} characters)`);
  }
  for (const k of NUMBER_FIELDS) {
    if (k in p && !(Number.isInteger(p[k]) && p[k] >= 0 && p[k] <= 500)) errors.push(`"${k}" must be a whole number from 0 to 500 (0: no limit)`);
  }
  if ('autoArchiveNoReplyAt' in p && !(typeof p.autoArchiveNoReplyAt === 'number' && p.autoArchiveNoReplyAt >= 0 && p.autoArchiveNoReplyAt <= 1)) {
    errors.push('"autoArchiveNoReplyAt" must be a number from 0 to 1 (0: never)');
  }
  for (const k of ['noEmDash', 'declineReplies']) {
    if (k in p && typeof p[k] !== 'boolean') errors.push(`"${k}" must be true or false`);
  }
  if ('rules' in p && !(Array.isArray(p.rules) && p.rules.length <= MAX_ITEMS && p.rules.every(r => typeof r === 'string' && r.length <= MAX_TEXT))) {
    errors.push(`"rules" must be a list of at most ${MAX_ITEMS} lines of text`);
  }
  if ('guide' in p) {
    if (!Array.isArray(p.guide) || p.guide.length > MAX_ITEMS) errors.push(`"guide" must be a list of at most ${MAX_ITEMS} entries`);
    else {
      p.guide.forEach((g, i) => {
        const ok = g && typeof g === 'object' && typeof g.when === 'string' && g.when && typeof g.how === 'string' && g.how &&
          (g.example === undefined || typeof g.example === 'string') &&
          Object.keys(g).every(k => ['when', 'how', 'example'].includes(k)) &&
          [g.when, g.how, g.example || ''].every(s => s.length <= MAX_TEXT);
        if (!ok) errors.push(`guide[${i}] must be { "when": text, "how": text, "example"?: text }`);
      });
    }
  }
  return errors;
}

/** The profile in effect: the stored one over the default (missing fields fall back). */
export function mergeReplyProfile(stored) {
  const p = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
  const out = { ...DEFAULT_REPLY_PROFILE };
  for (const k of Object.keys(DEFAULT_REPLY_PROFILE)) if (k in p) out[k] = p[k];
  return out;
}

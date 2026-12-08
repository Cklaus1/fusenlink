/**
 * The reply coach: drafts learn the user's voice from what they sent (own
 * words and edits first), learn what they don't answer from skips, and
 * calibrate confidence against how often options were actually picked.
 */
import { buildReplyRequest, calibrate, bucketStats, replyStats, shapeReplyOptions, cleanReply, MAX_OPTIONS, replyOptionsPrompt, shortRetry, getReplyProfile, SUMMARY_MAX } from '../src/background/reply-coach.js';
import { DEFAULT_REPLY_PROFILE, mergeReplyProfile, validateReplyProfile } from '../src/defaults/reply-profile.js';
import { handleMessage } from '../src/background/message-router.js';
import * as AI from '../src/background/ai-client.js';
import { seedStorage, storageSnapshot } from './helpers/storage-fake.js';

// A made-up owner's profile: the code is generic, everything personal is data.
const OWNER = mergeReplyProfile({
  rules: ['Never use em dashes.', 'Be very terse.', "Don't assume a request that isn't there."],
  maxWords: 12,
  dropOverWords: 16,
  noEmDash: true,
  guide: [
    { when: 'A pitch through someone they know', how: 'route it to their team', example: 'Sure, I\'ll connect you with Dana.' },
    { when: 'A student asking for mentorship', how: 'ask whether they are in a program', example: 'Are you in the accelerator?' },
    { when: 'Cold pitches', how: 'the owner almost never replies' }
  ],
  style: 'Short and warm.',
  starCriteria: 'founders from their university program',
  neverStar: 'cold pitches and job requests'
});
const PROMPT = replyOptionsPrompt(OWNER);
beforeEach(() => seedStorage({ replyProfile: OWNER }));

const opt = (text, c) => ({ intent: 'x', text, confidence: c, rawConfidence: c });
const decision = (over) => ({ name: 'Ann Lee', timestamp: '2026-10-31T10:00:00Z', messages: [{ sender: 'Ann Lee', text: 'Coffee next week?' }], options: [opt('Sure, Tuesday?', 0.7), opt('Busy, sorry', 0.3)], ...over });

describe('what the drafts learn from', () => {
  test('no history: says so, and includes the thread', async () => {
    const msg = await buildReplyRequest({ name: 'Bo', messages: [{ sender: 'Bo', text: 'Hi there' }] }, []);
    expect(msg).toMatch(/No reply history yet/);
    expect(msg).toMatch(/Conversation with Bo/);
    expect(msg).toMatch(/Hi there/);
  });

  test('the user\'s own words and edits come first; skips are listed as not answered', async () => {
    const history = [
      decision({ choice: '0', sent: 'Sure, Tuesday?', timestamp: '2026-10-31T09:00:00Z' }),            // as-is
      decision({ choice: 'own', sent: 'Ping me Monday — Chris', timestamp: '2026-10-30T09:00:00Z' }),  // own
      decision({ choice: '1', sent: 'Busy this month, sorry!', timestamp: '2026-10-29T09:00:00Z' }),   // edited
      decision({ name: 'Spam Co', choice: 'skip', messages: [{ sender: 'Spam Co', text: 'Buy our leads' }] })
    ];
    const msg = await buildReplyRequest({ name: 'Bo', messages: [] }, history);
    expect(msg).toMatch(/Owner sent: "Ping me Monday, Chris"/);
    expect(msg).toMatch(/Owner sent: "Busy this month, sorry!"/);
    expect(msg).toMatch(/Ann Lee wrote: "Coffee next week\?"/);
    expect(msg).toMatch(/chose not to answer[\s\S]*Spam Co: "Buy our leads"/);
  });

  test('the system prompt asks for 3-5 options with intent, text and confidence (no reason line)', () => {
    expect(PROMPT).toMatch(/3 to 5/);
    for (const f of ['intent', 'text', 'confidence']) expect(PROMPT).toContain(`"${f}"`);
    expect(PROMPT).not.toContain('"why"');
  });
});

describe('the owner\'s rules (Oct 31: never em dashes, terse, no made-up asks)', () => {
  test('past sends shown as examples are cleaned too, so they can\'t teach em dashes back', async () => {
    const msg = await buildReplyRequest({ name: 'Bo', messages: [] }, [decision({ choice: '2', sent: 'Thanks for the update, Bo \u2014 good to see it moving.' })]);
    expect(msg).toContain('Owner sent: "Thanks for the update, Bo, good to see it moving."');
    expect(msg).not.toContain('\u2014');
  });

  test('the profile\'s reply guide is in the prompt, em-dash free', () => {
    expect(PROMPT).toMatch(/connect you with Dana/);
    expect(PROMPT).toMatch(/Are you in the accelerator\?/);
    expect(PROMPT).toMatch(/almost never replies/);
    expect(PROMPT).not.toContain('\u2014');
    expect(PROMPT).not.toContain('${');
  });

  test('the prompt states them', () => {
    expect(PROMPT).toMatch(/Never use em dashes/);
    expect(PROMPT).toMatch(/terse/i);
    expect(PROMPT).toMatch(/at most 12 words/);
    expect(PROMPT).toMatch(/Don't assume a request/);
    expect(PROMPT).not.toContain('\u2014');
  });

  test.each([
    ['Happy to hop on a call next week \u2014 what works?', 'Happy to hop on a call next week, what works?'],
    ['Great\u2014thanks!', 'Great, thanks!'],
    ['We grew fast \u2013 really fast', 'We grew fast, really fast'],
    ['Pages 2\u20133 are the key ones', 'Pages 2\u20133 are the key ones'],
    ['Congrats \u2014.', 'Congrats.']
  ])('no em dash ever reaches a draft: %j', (text, want) => {
    expect(cleanReply(text, OWNER)).toBe(want);
  });

  test('every option and the summary are cleaned, even when the model ignores the rule', async () => {
    const out = await shapeReplyOptions({ summary: 'Sharing news \u2014 no ask', options: [opt('Congrats \u2014 call next week?', 0.5)] }, { messages: [] }, []);
    expect(out.summary).toBe('Sharing news, no ask');
    expect(out.options[0].text).toBe('Congrats, call next week?');
    expect(JSON.stringify(out)).not.toContain('\u2014');
  });
});

test('the summary is short enough to share one title line with the name (Oct 31)', async () => {
  expect(PROMPT).toMatch(/at most 8 words/);
  const long = 'Sam pitches Acme\'s investor-matching service and wants the owner to book a call about getting funded.';
  const out = await shapeReplyOptions({ summary: long, options: [] }, {}, []);
  expect(out.summary.length).toBeLessThanOrEqual(SUMMARY_MAX);
  expect((await shapeReplyOptions({ summary: 'Pitches investor matching, wants a call.', options: [] }, {}, [])).summary).toBe('Pitches investor matching, wants a call');
});

describe('Label as Jobs', () => {
  test('the category comes back from the model, unknown ones become "other"', async () => {
    expect((await shapeReplyOptions({ category: 'job_seeker', options: [] }, {}, [])).category).toBe('job_seeker');
    expect((await shapeReplyOptions({ category: 'spam!', options: [] }, {}, [])).category).toBe('other');
  });

  test('conversations filed under Jobs are listed for the model, and not counted as sent or for calibration', async () => {
    const history = [decision({ name: 'Mary Lynn', choice: 'jobs', messages: [{ sender: 'Mary Lynn', text: 'Any startups hiring?' }] })];
    const msg = await buildReplyRequest({ name: 'Bo', messages: [] }, history);
    expect(msg).toMatch(/filed under Jobs[\s\S]*Mary Lynn: "Any startups hiring\?"/);
    expect(msg).not.toMatch(/Owner sent/);
    expect(bucketStats(history).every(b => b.shown === 0)).toBe(true);
    expect(await replyStats(history)).toMatchObject({ decisions: 1, sent: 0, skipped: 0, labeledJobs: 1 });
  });

  test('categoryConfidence comes back clamped; missing means 0, so nothing is filed on a guess', async () => {
    expect((await shapeReplyOptions({ category: 'job_seeker', categoryConfidence: 0.93, options: [] }, {}, [])).categoryConfidence).toBe(0.93);
    expect((await shapeReplyOptions({ category: 'job_seeker', categoryConfidence: 4, options: [] }, {}, [])).categoryConfidence).toBe(1);
    expect((await shapeReplyOptions({ category: 'job_seeker', options: [] }, {}, [])).categoryConfidence).toBe(0);
  });

  test('star rating: clamped, 0 when missing, and never for a job request', async () => {
    expect((await shapeReplyOptions({ category: 'networking', star: 0.87, options: [] }, {}, [])).star).toBe(0.87);
    expect((await shapeReplyOptions({ category: 'networking', options: [] }, {}, [])).star).toBe(0);
    expect((await shapeReplyOptions({ category: 'job_seeker', star: 0.99, options: [] }, {}, [])).star).toBe(0);
    expect(PROMPT).toMatch(/"star"/);
    expect(PROMPT).toMatch(/Never star cold pitches/);
  });

  test('the prompt asks for a category including job_seeker', () => {
    expect(PROMPT).toMatch(/"category".*"job_seeker"/s);
  });
});

describe('confidence', () => {
  test('without history the model\'s number stands; at most five options, highest first', () => {
    const out = calibrate([opt('a', 0.1), opt('b', 0.5), opt('c', 0.2), opt('d', 0.05), opt('e', 0.1), opt('f', 0.05), { text: '' }], []);
    expect(out).toHaveLength(MAX_OPTIONS);
    expect(out[0]).toMatchObject({ text: 'b', confidence: 0.5, rawConfidence: 0.5 });
    expect(out.map(o => o.confidence)).toEqual([...out.map(o => o.confidence)].sort((x, y) => y - x));
  });

  test('picks pull it toward what actually happens', () => {
    // 10 times an option the model rated 0.9 was shown and never picked;
    // options rated 0.3 were picked every time.
    const history = Array.from({ length: 10 }, () => ({ choice: '1', options: [opt('confident', 0.9), opt('modest', 0.3)] }));
    const stats = bucketStats(history);
    expect(stats[4]).toEqual({ shown: 10, picked: 0 });
    expect(stats[1]).toEqual({ shown: 10, picked: 10 });
    const [first, second] = calibrate([opt('new confident', 0.9), opt('new modest', 0.3)], history);
    expect(first).toMatchObject({ text: 'new modest', rawConfidence: 0.3 });
    expect(first.confidence).toBeGreaterThan(0.75);
    expect(second.confidence).toBeLessThan(0.3);
  });

  test('skips don\'t count against the options', () => {
    expect(bucketStats([{ choice: 'skip', options: [opt('a', 0.9)] }])[4]).toEqual({ shown: 0, picked: 0 });
  });

  test('a missing or odd confidence is treated as low, not dropped', () => {
    const out = calibrate([{ text: 'no number' }, { text: 'too big', confidence: 7 }], []);
    expect(out.map(o => o.rawConfidence)).toEqual([1, 0.2]);
  });

  test('the profile\'s dropOverWords: long drafts are dropped when a short one exists', () => {
    const long = 'Thanks so much for reaching out and sharing all of this, I really appreciate you taking the time to write.';
    const out = calibrate([{ text: long, confidence: 0.8 }, { text: 'Thanks, great to connect.', confidence: 0.2 }], [], OWNER);
    expect(out.map(o => o.text)).toEqual(['Thanks, great to connect.']);
    // All long: keep them rather than show nothing.
    expect(calibrate([{ text: long, confidence: 0.5 }], [], OWNER)).toHaveLength(1);
    // Without a dropOverWords limit, long drafts stay.
    expect(calibrate([{ text: long, confidence: 0.8 }, { text: 'Ok', confidence: 0.2 }], [])).toHaveLength(2);
  });

});

test('shapeReplyOptions keeps a trimmed tail of the thread for storage', async () => {
  const messages = Array.from({ length: 10 }, (_, i) => ({ sender: i === 0 ? 'Ann' : null, text: `m${i} ${'x'.repeat(900)}` }));
  const out = await shapeReplyOptions({ summary: 's', options: [opt('a', 0.5)] }, { name: 'Ann', messages }, []);
  expect(out.recent).toHaveLength(4);
  expect(out.recent[0]).toMatchObject({ sender: 'Ann' }); // sender carried forward
  expect(out.recent[0].text.length).toBeLessThanOrEqual(500);
});

test('stats: answered, skipped, as-is vs edited vs own, picks by rank, calibration', async () => {
  const s = await replyStats([
    decision({ choice: '0', sent: 'Sure, Tuesday?' }),
    decision({ choice: '1', sent: 'Busy this month!' }),
    decision({ choice: 'own', sent: 'Mine' }),
    decision({ choice: 'skip' })
  ]);
  expect(s).toMatchObject({ decisions: 4, sent: 3, skipped: 1, pickedAsIs: 1, edited: 1, wroteOwn: 1, pickedByRank: [1, 1, 0, 0, 0] });
  expect(s.calibration.find(b => b.range === '60-80%')).toMatchObject({ shown: 3, picked: 1 });
});

describe('through the router', () => {
  afterEach(() => jest.restoreAllMocks());

  test('a reply_options request uses the coach prompt and history, and comes back calibrated', async () => {
    seedStorage({ 'data.replyFeedback': { entries: [decision({ choice: 'own', sent: 'Ping me Monday' })] } });
    const chat = jest.spyOn(AI, 'chat').mockResolvedValue({ parsed: { summary: 'wants a call', options: [opt('A', 0.2), opt('B', 0.7)] } });
    const r = await new Promise(res => handleMessage({ action: 'aiRequest', aiType: 'reply_options', input: { name: 'Bo', messages: [{ sender: 'Bo', text: 'Call?' }] } }, null, res));
    const req = chat.mock.calls[0][0];
    expect(req.systemPrompt).toBe(PROMPT);
    expect(req.userMessage).toMatch(/Owner sent: "Ping me Monday"/);
    expect(r.parsed.options.map(o => o.text)).toEqual(['B', 'A']);
    expect(r.parsed.recent).toEqual([{ sender: 'Bo', text: 'Call?' }]);
  });

  test.each(['draft_reply', 'draft_message', 'draft_intro', 'connection_note', 'draft_comment', 'draft_post'])('%s drafts come back without em dashes', async (aiType) => {
    jest.spyOn(AI, 'chat').mockResolvedValue({ parsed: { text: 'Hi \u2014 coffee?', options: [{ text: 'Sure \u2014 when?' }] } });
    const r = await new Promise(res => handleMessage({ action: 'aiRequest', aiType, input: 'x' }, null, res));
    expect(r.parsed.text).toBe('Hi, coffee?');
    expect(r.parsed.options[0].text).toBe('Sure, when?');
  });

  test('other AI results are left as they are', async () => {
    jest.spyOn(AI, 'chat').mockResolvedValue({ parsed: { summary: 'a \u2014 b' } });
    const r = await new Promise(res => handleMessage({ action: 'aiRequest', aiType: 'profile_review', input: 'x' }, null, res));
    expect(r.parsed.summary).toBe('a \u2014 b');
  });

  test('reply drafts get room to finish (2048 tokens); a cut-off answer is asked for again', async () => {
    const chat = jest.spyOn(AI, 'chat')
      .mockResolvedValueOnce({ content: '{\n  "summary": "Joe wants coffee",\n  "options": [\n    {' }) // cut off: not JSON
      .mockResolvedValueOnce({ parsed: { summary: 'Joe wants coffee', options: [opt('Friday works.', 0.6)] } });
    const r = await new Promise(res => handleMessage({ action: 'aiRequest', aiType: 'reply_options', input: { name: 'Joe', messages: [] } }, null, res));
    expect(chat).toHaveBeenCalledTimes(2);
    expect(chat.mock.calls[0][0].maxTokens).toBe(2048);
    expect(chat.mock.calls[1][0].userMessage).toMatch(/at most 3 options, each at most 12 words/); // the retry asks for less
    expect(r.parsed.options[0].text).toBe('Friday works.');
  });

  test('two unreadable answers: an error the dialog shows, not an empty list', async () => {
    jest.spyOn(AI, 'chat').mockResolvedValue({ content: '{ "summary": "x", "opt' });
    const r = await new Promise(res => handleMessage({ action: 'aiRequest', aiType: 'reply_options', input: { name: 'Joe', messages: [] } }, null, res));
    expect(r).toEqual({ error: "the AI's answer couldn't be read (twice)" });
  });

  test('a provider error is passed on without a retry', async () => {
    const chat = jest.spyOn(AI, 'chat').mockResolvedValue({ error: 'HTTP 401' });
    const r = await new Promise(res => handleMessage({ action: 'aiRequest', aiType: 'reply_options', input: { name: 'Joe', messages: [] } }, null, res));
    expect(chat).toHaveBeenCalledTimes(1);
    expect(r.error).toBe('HTTP 401');
  });

  test('getReplyStats answers from the stored decisions', async () => {
    seedStorage({ 'data.replyFeedback': { entries: [decision({ choice: 'skip' })] } });
    const r = await new Promise(res => handleMessage({ action: 'getReplyStats' }, null, res));
    expect(r).toMatchObject({ decisions: 1, skipped: 1 });
  });
});

describe('the reply profile: generic code, personal data', () => {
  test('nothing personal ships: the default profile builds a generic prompt', () => {
    const p = replyOptionsPrompt(DEFAULT_REPLY_PROFILE);
    expect(p).not.toMatch(/em dash/i);
    expect(p).not.toMatch(/How the owner usually handles/); // no guide by default
    expect(p).toMatch(/Don't assume a request/);
    expect(p).not.toContain('${');
    expect(validateReplyProfile(DEFAULT_REPLY_PROFILE)).toEqual([]);
  });

  test('without noEmDash, dashes are left as written', () => {
    expect(cleanReply('Great \u2014 thanks', DEFAULT_REPLY_PROFILE)).toBe('Great \u2014 thanks');
  });

  test('maxWords 0 means no word limit in the prompt or the retry', () => {
    const p = mergeReplyProfile({ maxWords: 0 });
    expect(replyOptionsPrompt(p)).not.toMatch(/at most \d+ words per|at most 0 words/);
    expect(shortRetry(p)).toMatch(/each one short sentence/);
  });

  test('stored fields override the default; missing ones fall back', async () => {
    seedStorage({ replyProfile: { maxWords: 9 } });
    const p = await getReplyProfile();
    expect(p.maxWords).toBe(9);
    expect(p.rules).toEqual(DEFAULT_REPLY_PROFILE.rules);
  });

  test.each([
    [{ maxWord: 12 }, /unknown field "maxWord"/],
    [{ maxWords: -1 }, /maxWords/],
    [{ noEmDash: 'yes' }, /noEmDash/],
    [{ rules: 'be short' }, /rules/],
    [{ guide: [{ when: 'x' }] }, /guide\[0\]/],
    [[], /JSON object/]
  ])('an invalid profile is refused with a reason: %j', (p, msg) => {
    expect(validateReplyProfile(p).join('; ')).toMatch(msg);
  });

  test('get and set through the router; a bad one is not saved', async () => {
    const send = m => new Promise(res => handleMessage(m, null, res));
    const good = { ...OWNER, maxWords: 10 };
    expect(await send({ action: 'setReplyProfile', profile: good })).toEqual({ success: true });
    expect((await send({ action: 'getReplyProfile' })).profile.maxWords).toBe(10);
    const bad = await send({ action: 'setReplyProfile', profile: { maxWords: 'ten' } });
    expect(bad.error).toMatch(/Not saved/);
    expect(storageSnapshot().replyProfile.maxWords).toBe(10);
  });

  test('a content script cannot read or change the profile', async () => {
    const sender = { tab: { id: 1 }, url: 'https://www.linkedin.com/messaging/' };
    const r = await new Promise(res => handleMessage({ action: 'setReplyProfile', profile: {} }, sender, res));
    expect(r.error).toBeTruthy();
  });
});

describe('no "no" replies (Nov 17): when the owner would not answer, no reply is suggested', () => {
  test('by default the prompt forbids declining drafts and asks for noReply instead', () => {
    const p = replyOptionsPrompt(DEFAULT_REPLY_PROFILE);
    expect(p).toMatch(/Never draft a reply that declines/);
    expect(p).toMatch(/"noReply"/);
    expect(p).not.toMatch(/politely decline/);
  });

  test('noReply from the model: no options, flagged', async () => {
    const out = await shapeReplyOptions({ summary: 'Cold pitch', noReply: true, options: [opt('Thanks, I\'ll pass.', 0.9)] }, {}, []);
    expect(out).toMatchObject({ noReply: true, options: [] });
  });

  test('declining drafts the model writes anyway are dropped', async () => {
    const out = await shapeReplyOptions({ options: [{ intent: 'Politely decline', text: 'Not for us.', confidence: 0.6 }, { intent: 'Pass', text: 'I\'ll pass.', confidence: 0.3 }, { intent: 'Ask a question', text: 'What stage?', confidence: 0.1 }] }, {}, []);
    expect(out.options.map(o => o.text)).toEqual(['What stage?']);
    expect(out.noReply).toBe(false);
    const none = await shapeReplyOptions({ options: [{ intent: 'Decline', text: 'No thanks.', confidence: 0.9 }] }, {}, []);
    expect(none).toMatchObject({ noReply: true, options: [] });
  });

  test('a profile can allow declining replies again', async () => {
    const allow = mergeReplyProfile({ declineReplies: true });
    expect(replyOptionsPrompt(allow)).toMatch(/politely decline/);
    expect(replyOptionsPrompt(allow)).not.toMatch(/"noReply"/);
    const out = await shapeReplyOptions({ noReply: true, options: [{ intent: 'Decline', text: 'No thanks.', confidence: 0.9 }] }, {}, [], allow);
    expect(out).toMatchObject({ noReply: false, options: [expect.objectContaining({ text: 'No thanks.' })] });
  });
});

describe('auto-archive (Nov 20): cold pitches the owner would never answer', () => {
  const cold = { summary: 'Cold pitch', category: 'pitch', categoryConfidence: 0.95, noReply: true, options: [] };
  const theirs = { name: 'Sam Seller', messages: [{ sender: 'Sam Seller', text: 'Buy our leads' }, { sender: null, text: 'Following up!' }] };

  test('no reply + pitch + sure enough + the owner never wrote: archive', async () => {
    expect((await shapeReplyOptions(cold, theirs, [])).autoArchive).toBe(true);
  });

  test.each([
    ['the owner wrote in the thread', cold, { name: 'Sam Seller', messages: [...theirs.messages, { sender: 'Pat Owner', text: 'Sure, book a time' }] }],
    ['not sure enough', { ...cold, categoryConfidence: 0.85 }, theirs],
    ['not a pitch', { ...cold, category: 'networking' }, theirs],
    ['a reply is suggested', { ...cold, noReply: false, options: [opt('What stage?', 0.5)] }, theirs]
  ])('kept for the owner when %s', async (_why, parsed, input) => {
    expect((await shapeReplyOptions(parsed, input, [])).autoArchive).toBe(false);
  });

  test('autoArchiveNoReplyAt 0 turns it off', async () => {
    expect((await shapeReplyOptions(cold, theirs, [], mergeReplyProfile({ autoArchiveNoReplyAt: 0 }))).autoArchive).toBe(false);
    expect(validateReplyProfile({ autoArchiveNoReplyAt: 2 }).join()).toMatch(/autoArchiveNoReplyAt/);
  });
});

describe('connection profile enrichment and decline text guard (Human-OS RSI)', () => {
  test('buildReplyRequest injects real LinkedIn role and company from data.connections', async () => {
    const conns = {
      items: {
        'https://www.linkedin.com/in/vishnu-mano/': {
          name: 'Vishnu Mano',
          position: 'Member of Technical Staff',
          company: 'Physical Intelligence',
          connectedOn: '2025-05-03'
        }
      }
    };
    const prompt = await buildReplyRequest(
      { name: 'Vishnu Mano', messages: [{ sender: 'Vishnu Mano', text: 'Hey Chris, would love to catch up in SF' }] },
      [],
      undefined,
      conns
    );
    expect(prompt).toContain('Member of Technical Staff at Physical Intelligence');
    expect(prompt).toContain('connected 2025-05-03');
    expect(prompt).toContain('do not assume they are a student');
  });

  test('calibrate drops text-level declines when declineReplies is false but keeps warm handoffs', () => {
    const prof = { declineReplies: false, noEmDash: true, dropOverWords: 16 };
    const out = calibrate([
      { intent: 'Reply', text: 'Thanks, I\'ll pass.', confidence: 0.5 },
      { intent: 'Reply', text: 'No thanks, not interested.', confidence: 0.5 },
      { intent: 'Route', text: 'I\'ll pass this along to my partner Mahima.', confidence: 0.6 }
    ], [], prof);
    expect(out.map(o => o.text)).toEqual(['I\'ll pass this along to my partner Mahima.']);
  });
});

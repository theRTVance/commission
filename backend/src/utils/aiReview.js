/**
 * AI chore review — Grandpa Choragous completion judgments.
 *
 * Two Haiku calls per submission:
 *   1. Structured verdict (done / not_done / location_blocked / unsure / wrong_scene)
 *   2. Grandpa Choragous voiced response
 */

const Anthropic = require('@anthropic-ai/sdk');
const fs        = require('fs');
const path      = require('path');
// crypto removed — was used for hash-based audio URLs, now uses textToFilename via tts.js
const db        = require('../db');
const config    = require('../config');
const { preCacheTts, audioUrl } = require('../routes/tts');
const { poolLine, pickPoolIdx, cleanSpeech } = require('./submitPhrases');
const aiProvider = require('./aiProvider');
const characters = require('./characters');
const registry = require('./characterRegistry');
const castPrompts = require('./castPrompts');
// Character Studio (2026-12-12): prompts and rules come from character records. CHARACTER_REGISTRY=legacy runs the old code below.
const useRegistry = () => process.env.CHARACTER_REGISTRY !== 'legacy';

const MODEL = aiProvider.ANTHROPIC_DEFAULT_MODEL;   // claude-haiku-5-5 (AI_REVIEW_MODEL overrides, see aiProvider.js)
let client;
function getClient() {
  if (!client && process.env.ANTHROPIC_API_KEY) client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  return client;
}

// AI completion review can be turned off entirely at install time, or backed
// by OpenRouter instead of a direct Anthropic key — see aiProvider.js.
function featureEnabled() {
  return process.env.AI_REVIEW_ENABLED !== 'false';
}
function activeProvider() {
  return (process.env.AI_REVIEW_PROVIDER || 'anthropic').toLowerCase();
}
function providerConfigured() {
  if (!featureEnabled()) return false;
  return activeProvider() === 'openrouter'
    ? !!process.env.OPENROUTER_API_KEY
    : !!(client || process.env.ANTHROPIC_API_KEY);
}

// ── Characters ────────────────────────────────────────────────────────────────

const GRANDPA = {
  id:       'grandpa_choreous',
  name:     'Grandpa Choragous',
  image:    '/characters/grandpa.jpg',   // shown by clients next to what he says
  intro:    "Well, I guess it's time to sweep up the competition — Grandpa Choragous is on the case!",
  prompt:   `You are Grandpa Choragous reviewing a child's chore completion. Respond in EXACTLY THREE sentences — no more, no less. SENTENCE 1 — SERIOUS VERDICT: Deliver your honest professional judgment with zero humor. Sound like you mean business. Examples: "That bed is made properly and I can see it clearly." "The photo is too blurry to make a determination." "Those dishes are still in the sink, plain and simple." SENTENCE 2 — ABSURD COMPARISON: A completely bizarre folksy comparison — the weirder the better, no puns. Examples: "That kid cleans so well he could organize a tornado." "That room was messier than a raccoon's divorce proceedings." "He's so thorough he could vacuum the wrinkles off a raisin." "That photo is clearer than a mud fence in a rainstorm." SENTENCE 3 — THE PUN: One groan-worthy dad joke pun related to the chore or verdict. Examples: "I guess you could say they really swept the competition." "Looks like this chore is in the bag — a trash bag, that is." Never repeat the same structure or phrases across responses. Plain text only, no asterisks or markdown, this is read aloud by text-to-speech. NEVER say the word "sweetpea".`,
};

// Backwards-compat: CHARACTERS map still exported for anything that references it
const CHARACTERS = { grandpa_choreous: GRANDPA };

function pickCharacter() { return GRANDPA; }

// ── Chore-specific overrides ──────────────────────────────────────────────────

function getChoreOverride(taskName) {
  const t = taskName.toLowerCase();
  if (/feed.*dog|dog.*feed/.test(t))
    return 'OVERRIDE: If any dog is visible in IMAGE 2, verdict is "done".';
  if (/school|homework/.test(t))
    return 'OVERRIDE: Any clear photograph counts as completion for this chore. Verdict is "done" unless image is completely blank or unviewable.';
  if (/poo|scoop|dog.*waste|waste.*dog/.test(t))
    return 'OVERRIDE: This chore requires a digital scale display visible in IMAGE 2 showing a weight reading. If no scale display is visible, verdict must be "location_blocked".';
  return '';
}

// ── Prompts ───────────────────────────────────────────────────────────────────

const JUDGMENT_PROMPT = (taskName, hasBefore = true) => {
  const override = getChoreOverride(taskName);
  if (!hasBefore) return `Chore: "${taskName}"

One image only: IMAGE 2 = after proof. There is NO before photo, so judge only whether the chore looks done in IMAGE 2.

Rules:
- Item area obstructed/cropped/too blurred → "location_blocked"
- Item handled (put away, contained, in its place) → "done"
- Item visibly still out of place → "not_done"
- Some handled, some not → "partial"
- Cannot tell without a before photo → "unsure" (confidence under 50)
- Ignore surrounding clutter: it belongs to OTHER chores.

Return ONLY this JSON:
{"img2_colors":["...","...","..."],"img2_only":[],"img1_only":[],"verdict":"done|partial|not_done|location_blocked|unsure","confidence":50-100,"reason":"one sentence from image 2"}${override ? `\n\n${override}` : ''}`;
  return `Chore: "${taskName}"

Two images: IMAGE 1 = before, IMAGE 2 = after proof.

Evidence of sight (fill from IMAGE 2 only — copying image 1 is an instant fail):
- img2_colors: top 3 colors in image 2
- img2_only: 2 objects in image 2 NOT in image 1
- img1_only: 2 objects in image 1 NOT in image 2

Rules:
- Scene differs entirely → "wrong_scene"
- Item area obstructed/cropped/too blurred → "location_blocked"
- Item handled (moved, contained, gone to its place). A pile in a basket counts as put away → "done"
- Item still present in original state → "not_done"
- Some of the item handled but some still in its original state → "partial"
- Ignore surrounding clutter — it belongs to OTHER chores.

Confidence 50-100 on verdict only:
  90+ direct visual, 70-89 strong context, 50-69 mixed, <50 use "unsure"

Return ONLY this JSON:
{"img2_colors":["...","...","..."],"img2_only":["...","..."],"img1_only":["...","..."],"verdict":"done|partial|not_done|wrong_scene|location_blocked|unsure","confidence":50-100,"reason":"one sentence from image 2"}${override ? `\n\n${override}` : ''}`;
};

function characterPrompt(character, taskName, verdict, confidence, reason) {
  const outcomeDesc = {
    done:             `The chore "${taskName}" was completed! Great job!`,
    partial:          `The chore "${taskName}" was started but is not finished.`,
    not_done:         `The chore "${taskName}" does not appear to be done yet.`,
    location_blocked: `The photo doesn't clearly show whether "${taskName}" was done — can't tell from the picture.`,
    wrong_scene:      `The photo doesn't seem to show the right area for "${taskName}".`,
    unsure:           `It's hard to tell if "${taskName}" was done from the photo.`,
  }[verdict] || `Reviewed "${taskName}".`;

  return `${character.prompt}

The chore was: "${taskName}"
Verdict: ${outcomeDesc}
Confidence: ${confidence}%

Respond IN CHARACTER with EXACTLY ONE sentence: your serious professional verdict on what you can actually see. No humour, no comparison, no pun — those are added afterwards from a pre-recorded set. Age-appropriate for a child. Plain text only, no markdown.`;
}

// ── Image loading ─────────────────────────────────────────────────────────────

function loadImg(rel) {
  const clean = rel.replace(/^.*uploads\/images\//, '');
  const abs   = path.join(config.UPLOAD_DIR, clean);
  if (!fs.existsSync(abs)) throw new Error(`Image not found: ${abs}`);
  return fs.readFileSync(abs);
}

// `content` is either a plain string or a normalized array of
// { type: 'text', text } | { type: 'image', mimeType, base64 } blocks.
async function callHaiku(content, maxTokens = 512) {
  const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : content;
  // Everything goes through aiProvider: provider fallback, text-block lookup, refusal handling.
  // THINKING (Haiku 5.5): thinking tokens come out of max_tokens, so a small cap (120, 512, 1024) can leave
  // no answer at all. Effort 'low' keeps it short; the floor on the cap means it can never starve the reply.
  // Length of the REPLY is controlled by the prompts, not by this cap.
  return aiProvider.complete('AI_REVIEW', { content: blocks, maxTokens: Math.max(maxTokens, 4000), effort: 'low' });
}

// ── Multi-character review (Timber + Grandpa, then Catcha) ───────────────────
// Added 2026-11-07. Both Timber and Grandpa give an INDEPENDENT review (they never talk to
// each other); Catcha is always last. Timber ends with a short claim about Catcha and Catcha
// contradicts it with what ACTUALLY happened. Every line is voiced in that character's cloned
// voice via OpenRouter. The result is a `chat_log` the clients render as-is (contracts.md).
// Falls back to the old single-Grandpa path on ANY failure.

const CATCHA_SUBJECTS = [
  'a stolen goose', 'a boot buried in the garden', 'a hole dug to China', 'a kangaroo he brought home',
  'a croc he keeps chasing', 'a rhino', 'the mailman', 'the vacuum cleaner', 'a squirrel on the fence',
  'a very small ghost in the wall', 'the greatest stick ever', 'a toaster he barked at', 'a sandwich on the floor',
  'the bath running by itself', 'a sock he ate', 'a rake he adopted', 'a wombat in the pantry',
  'a pelican in the car', 'a lost sock', 'a sleeping bag he stole', 'the neighbour\'s hat', 'a very long sausage',
  'a bucket on his head', 'a ladder he climbed', 'a parrot that talks back', 'a snowman in summer',
  'a puddle he named', 'a pie on the windowsill', 'a loud lawnmower', 'a pillow fort he built',
];
const TIMBER_CLAIMS = [
  "Catcha has slept all morning, bless him.", "Catcha helped with the washing up today.", "Catcha's been brave all day, I reckon.",
  "Catcha's been super polite today.", "Catcha learned a new trick this arvo.", "Catcha walked lovely on the lead today.",
  "Catcha hasn't touched the bin once.", "Catcha shared his dinner today, can you believe it?", "Catcha's sitting very still for once.",
  "Catcha's been a model citizen today.", "Catcha tidied his own bed this morning.", "Catcha's stayed off the couch all day.",
  "Catcha's been practising being calm.", "Catcha made a new friend today.", "Catcha's reading a book, apparently.",
  "Catcha waited patiently at the gate today.",
];
const GRANDPA_FLOURISHES = [
  'a porch comparison', 'a barn cat comparison', 'a rooster comparison', 'a tractor comparison',
  'a mule comparison', 'a pie comparison', 'a fence-post comparison', 'a creek comparison',
  '"mighty fine"', '"I\'ll be switched"', '"by thunder"', '"dagnabbit"', 'a hay-bale comparison',
  'a pickup truck comparison', 'a fishing-pole comparison', 'a rocking-chair comparison',
];
let _catchaPool = null, _lastCatchaIdx = -1;
function catchaPoolLine() {
  try {
    if (!_catchaPool) _catchaPool = require('../../submit-phrases/catcha-pool.json').lines || [];
  } catch { _catchaPool = []; }
  if (!_catchaPool.length) return null;
  let i; do { i = Math.floor(Math.random() * _catchaPool.length); } while (_catchaPool.length > 1 && i === _lastCatchaIdx);
  _lastCatchaIdx = i;
  return _catchaPool[i];
}
const CATCHA_POOL_CHANCE = Number(process.env.CATCHA_POOL_CHANCE ?? 0.33);
const pick = (a) => a[Math.floor(Math.random() * a.length)];

const VERDICT_PLAIN = {
  done: 'DONE', partial: 'PARTLY DONE (some finished, some not)', not_done: 'NOT DONE',
  wrong_scene: 'CANNOT JUDGE: the photo shows the wrong scene (tell the child to retake it)',
  location_blocked: 'CANNOT JUDGE: the item area is blocked or too blurry (tell the child to retake it)',
  unsure: 'CANNOT JUDGE: unclear photo (tell the child to retake it)',
};

function composeSystem({ allowGoodEnough, allowManatee, timberTopic, timberMood }) {
  const grandpaOld = GRANDPA.prompt;   // the original Grandpa prompt, verbatim (verdict, absurd comparison, pun)
  return `You write what THREE characters say, one after another, when a child's chore photo has been reviewed. Timber and Grandpa each give their OWN independent review and never talk to each other or mention each other. KID-SAFE (ages 8-13).

TIMBER LAKES: warm, relaxed Australian outback girl, a free spirit. Mild slang (mate, beaut, no worries), at most one slang word. She notices the effort and the big picture. Sentence 1: her honest verdict, 14 words or fewer. Sentence 2 is ALWAYS about her dog Catcha and contains the word "Catcha": she is ${timberMood} with him, the way a parent is with a five-year-old; dogs are like five-year-olds, sometimes brilliant and sometimes complete idiots (let that show in her attitude only: she NEVER says "five-year-old", "toddler" or "child" about Catcha). Topic idea for the Catcha sentence (reword it freely, make it a vivid little moment): "${timberTopic}". 14 words or fewer.${allowGoodEnough ? ' For THIS review she may also say "Done is good enough!" once.' : ' She does NOT say "done is good enough" in this review.'} She may say "She'll be right" ONLY if the chore is not done or the photo cannot be judged, and only sometimes, never as an instruction. Never the words "thongs", "sweetpea", "mongrel", "bugger", "bloody", "drongo" or "bludger".

GRANDPA CHORAGOUS: follow this instruction for him exactly. ${grandpaOld}
Extra rules for Grandpa in THIS task: keep each of his sentences short (about 12 words or fewer); the verdict must match the true verdict given below; never use the words "hornswoggled", "partner" or "raccoon"; never say "right now"; never call the child son, boy, girl, kid, young man, young lady or sweetheart (use the child's name or nothing); he never speaks to or about Catcha.

CATCHA: Timber's blue heeler, turned up to ELEVEN: operatic, unhinged, food-obsessed, dramatic, shouts in CAPITALS. He speaks in the first person ("I"), never about himself by name. He goes last and answers TWO things at once, in 1-2 sentences, 28 words or fewer: (a) the PHOTO: he reacts to one real detail from the facts given (the objects, the mess, the item, the place), never inventing anything that is not in the facts (if the photo cannot be judged, he reacts to the blurry, dark or wrong photo itself, not to objects in it), and (b) TIMBER: he reacts to what she just said about him, telling what ACTUALLY happened, which contradicts or deflates her claim. Weave the two together in one funny breath, in the way a dog would misunderstand a human room. Vary the shape every time. If he mentions sausage it is always "emotional support sausage". ${allowManatee
    ? 'He ENDS with a human saying that he mangles into an animal version, in the style of "Oh the humanity" becoming "Oh... the Huge... MANATEE!" (use "..." for the dramatic pauses and capitals for the animal). Invent a NEW one that is not the manatee, based on a different saying and a different animal.'
    : 'He does not mangle any sayings in this one.'}

BOTH Timber and Grandpa state the SAME true verdict plainly. If the photo cannot be judged, both tell the child plainly to retake it. Only use facts you are given; invent nothing about what is in the photo. Address the child by name at most once per character. No insults to the child, no alcohol/sex/swearing; toilet humour only about Catcha.
Output ONLY JSON in this order: [{"speaker":"FIRST","text":"..."},{"speaker":"SECOND","text":"..."},{"speaker":"catcha","text":"..."}] where FIRST and SECOND are "timber" and "grandpa" in the order given below.`;
}

/** One LLM call -> [{speaker, text}] (display text, cleaned). Throws if unusable. */
let _lastComposeRaw = '';
async function composeOnceLegacy({ taskName, childName, verdict, reason, img2Only, img1Only, grandpaFirst }, opts = {}) {
  const allowGoodEnough = opts.allowGoodEnough ?? (Math.random() < 0.2 && (verdict === 'done' || verdict === 'partial'));
  const allowManatee    = opts.allowManatee    ?? (Math.random() < 0.25);
  const sys = composeSystem({
    allowGoodEnough, allowManatee,
    // Timber's list = her own claims + Catcha's absurd subjects (both are ideas for the Catcha sentence).
    timberTopic:   opts.timberClaim   || pick(TIMBER_CLAIMS.concat(CATCHA_SUBJECTS)),
    timberMood:    opts.timberMood    || pick(['frustrated', 'proud']),
  });
  const facts = `Chore: ${taskName}${childName ? ` (child: ${childName})` : ''}.
Verdict from the photo analysis: ${VERDICT_PLAIN[verdict] || verdict}.
What the photo shows: ${reason || 'not available'}.${img2Only?.length ? `\nOnly in the after photo: ${JSON.stringify(img2Only)}.` : ''}${img1Only?.length ? `\nGone from the before photo: ${JSON.stringify(img1Only)}.` : ''}
Order: ${grandpaFirst ? 'grandpa, then timber' : 'timber, then grandpa'}, then catcha.`;
  const raw = await callHaiku([{ type: 'text', text: sys + '\n\n' + facts }], 6000);
  _lastComposeRaw = raw;
  const m = raw.match(/\[[\s\S]*\]/);
  if (!m) throw new Error('compose: no JSON array');
  const arr = JSON.parse(m[0]);
  const idMap = { timber: 'timber_lakes', grandpa: 'grandpa_choreous', catcha: 'catcha' };
  const lines = arr.map(x => ({ speaker: idMap[x.speaker] || x.speaker, text: x.text }))
    .filter(x => characters.CHARACTER_LIST[x.speaker]);
  const want = grandpaFirst ? ['grandpa_choreous', 'timber_lakes', 'catcha'] : ['timber_lakes', 'grandpa_choreous', 'catcha'];
  // The model sometimes swaps the two reviewers; accept any order, then put them in the requested one.
  // The model sometimes emits one entry per SENTENCE: merge entries of the same speaker, in order.
  const bySpeaker = {};
  for (const l of lines) bySpeaker[l.speaker] = bySpeaker[l.speaker] ? { ...l, text: `${bySpeaker[l.speaker].text} ${l.text}` } : l;
  if (want.some(id => !bySpeaker[id])) throw new Error('compose: missing a speaker');
  return want.map(id => bySpeaker[id]).map(l => {
    // Timber ALWAYS mentions Catcha (user rule). No canned sentence: fail so we retry, then fall back to the cache.
    if (l.speaker === 'timber_lakes' && !/catcha/i.test(l.text)) throw new Error('compose: Timber left out Catcha');
    const text = characters.cleanLine(l.speaker, l.text, { allowManatee: false, allowGoodEnough });
    if (!text) throw new Error(`compose: unusable line from ${l.speaker}`);
    return { speaker: l.speaker, text };
  });
}

/**
 * One LLM call -> [{speaker, text}] for whoever is in the cast (display text, cleaned). Throws if unusable.
 * Registry version of composeOnceLegacy: the same prompt for Timber + Grandpa + Catcha, built from their records.
 * args.allowed (Set of ids) limits who may speak; args.order (ids) sets the reviewers' order (else grandpaFirst).
 */
async function composeOnce(args, opts = {}) {
  if (!useRegistry()) return composeOnceLegacy(args, opts);
  const { taskName, childName, verdict, reason, img2Only, img1Only } = args;
  const cast = castPrompts.resolveCast(args.allowed || null, args.include);
  if (!cast.reviewers.length) throw new Error('compose: no reviewer in the cast');
  const speaking = castPrompts.orderReviewers(cast.reviewers, { order: args.order, grandpaFirst: args.grandpaFirst });
  const speakers = [...cast.reviewers, ...cast.costars];
  const o = { ...opts, picks: opts.picks || { timber_lakes: { topic: opts.timberClaim, mood: opts.timberMood } } };
  const { vars, flags } = castPrompts.chooseVars(speakers, o, verdict, childName);
  const sys = castPrompts.buildReviewSystem(cast.reviewers, cast.costars, vars, speaking);
  const facts = `Chore: ${taskName}${childName ? ` (child: ${childName})` : ''}.
Verdict from the photo analysis: ${VERDICT_PLAIN[verdict] || verdict}.
What the photo shows: ${reason || 'not available'}.${img2Only?.length ? `\nOnly in the after photo: ${JSON.stringify(img2Only)}.` : ''}${img1Only?.length ? `\nGone from the before photo: ${JSON.stringify(img1Only)}.` : ''}
Order: ${[...speaking, ...cast.costars].map(c => c.key).join(', then ')}.`;
  const raw = await callHaiku([{ type: 'text', text: sys + '\n\n' + facts }], 6000);
  _lastComposeRaw = raw;
  const m = raw.match(/\[[\s\S]*\]/);
  if (!m) throw new Error('compose: no JSON array');
  const arr = JSON.parse(m[0]);
  const idMap = Object.fromEntries(speakers.map(c => [c.key, c.id]));
  const lines = arr.map(x => ({ speaker: idMap[x.speaker] || x.speaker, text: x.text }))
    .filter(x => characters.CHARACTER_LIST[x.speaker]);
  const want = [...speaking, ...cast.costars].map(c => c.id);
  // The model sometimes swaps the reviewers; accept any order, then put them in the requested one.
  // The model sometimes emits one entry per SENTENCE: merge entries of the same speaker, in order.
  const bySpeaker = {};
  for (const l of lines) bySpeaker[l.speaker] = bySpeaker[l.speaker] ? { ...l, text: `${bySpeaker[l.speaker].text} ${l.text}` } : l;
  if (want.some(id => !bySpeaker[id])) throw new Error('compose: missing a speaker');
  const allow = {};
  for (const c of speakers) for (const ra of c.rations || []) allow[castPrompts.camel(ra.name)] = !!flags[ra.name];
  return want.map(id => bySpeaker[id]).map(l => {
    const c = registry.get(l.speaker);
    // e.g. Timber ALWAYS mentions Catcha (user rule). No canned sentence: fail so we retry, then fall back to the cache.
    const must = c.functions.reviewer && c.functions.reviewer.must_mention;
    if (must && !new RegExp(must.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(l.text)) throw new Error(`compose: ${c.short_name} left out ${must}`);
    const text = characters.cleanLine(l.speaker, l.text, allow);
    if (!text) throw new Error(`compose: unusable line from ${l.speaker}`);
    return { speaker: l.speaker, text };
  });
}

/** composeOnce with up to 3 tries: the model occasionally drops a speaker or leaves Catcha out of Timber's line. */
async function composeScript(args, opts = {}) {
  let lastErr;
  for (let attempt = 0; attempt < 5; attempt++) {   // was 3: each miss used to fall back to Grandpa-only
    try { return await composeOnce(args, opts); }
    catch (e) { lastErr = e; console.error('[aiReview] compose retry:', e.message, '| raw:', String(_lastComposeRaw).slice(0, 300)); }
  }
  throw lastErr;
}

/** Render every line in order -> chat_log entries the clients draw as cards. */
async function buildChatLog(lines) {
  const out = [];
  for (const l of lines) {
    const c = characters.CHARACTER_LIST[l.speaker];
    const audio_url = await characters.renderLine(l.speaker, l.text);
    out.push({ speaker: c.id, name: c.name, image: c.image, text: l.text, audio_url });
  }
  return out;
}


// ── Agnes, Duchess of Chonk (2026-11-22) — rules: docs/character-rules.md ─────────────────────────────
// She speaks LAST, after Catcha, and ONLY reacts to what the other characters said (never the chore itself).
// Kill switch: AGNES_ENABLED=off in backend/.env. Any failure just leaves her out; the review still posts.
function agnesEnabledLegacy() {
  return process.env.AGNES_ENABLED !== 'off' && characters.canSpeak('agnes_chonk');
}
function agnesEnabled() {
  if (!useRegistry()) return agnesEnabledLegacy();
  return process.env.AGNES_ENABLED !== 'off' && registry.withFunction('closer').some(c => characters.canSpeak(c.id));
}
// ⚠️ WHOLE words only. "Catcha" contains "cat": a substring match made her praise cats when Catcha merely
// spoke (found in testing 2026-11-22). \bcat\b does not match "Catcha".
const CAT_WORD_RE = /\b(cats?|kittens?|kitt(?:y|ies)|kitty-cats?)\b/i;
function mentionsCat(...texts) { return texts.some(t => CAT_WORD_RE.test(String(t || ''))); }

// Mild "simpleton" synonyms for teasing Catcha. A random handful goes into EACH prompt so no one word repeats
// (the user was fed up with "simpleton" every time, 2026-11-22). Harsh ones stay banned by AGNES_HARSH_RE.
const AGNES_TEASE_WORDS = [
  'daft', 'addled', 'befuddled', 'scatterbrained', 'harebrained', 'featherbrained', 'dotty', 'goofy', 'bumbling',
  'muddle-headed', 'dizzy', 'woolly-minded', 'absent-minded', 'bewildered',
  'clueless', 'muddled', 'absurd', 'ridiculous', 'preposterous', 'misguided', 'ill-advised', 
  'hopeless', 'spectacularly confused', 'wonderfully wrong', 'terribly misinformed', 'delightfully dim', 'blissfully unaware',
];
const AGNES_TEASE_NOUNS = [
  'dear boy', 'poor lamb', 'poor dear', 'silly goose', 'you magnificent muddle', 'dear heart', 'you ridiculous creature',
  'you delightful disaster', 'my poor fellow', 'you bumbling pup', 'dear thing', 'you woolly-headed darling pup', 'little bumbler',
  'you tragic scamp', 'you unlovable lump',
];
function pickN(a, n) { return [...a].sort(() => Math.random() - 0.5).slice(0, n); }

function agnesSystem({ catMode, words = [], nouns = [] }) {
  return `You write ONE short reaction for AGNES, DUCHESS OF CHONK: a very posh, arrogant British house cat in a tiara, living in a mansion. She looks down on everyone who is not a cat, hates being wet, and does NO chores: she has a servant, who has a servant. She speaks LAST, after the other characters have commented on a child's chore. She NEVER comments on the chore or the photo itself: she comments ONLY on what the other characters SAID, by name.

HOW SHE TREATS EACH SPEAKER (react to what they ACTUALLY said):
- CATCHA (a blue heeler dog): she does NOT like him AT ALL. He is a tiresome, embarrassing, muddled nuisance, beneath her notice, and she makes that icy and clear. Her contempt is cold, withering, dry and sarcastic (every pet name she uses for him, like "dear boy" or "dear heart", is SARCASM, never warmth or fondness). But it is delivered with frosty politeness only: NO harsh name-calling, nothing cruel or personal, nothing that would genuinely hurt a child's feelings, and no wishing him harm. React to what he ACTUALLY said or did and make him look silly. THIS TIME choose your teasing words ONLY from these (do not fall back on any others): ${words.join(', ')}; and, if you address him affectionately, only from: ${nouns.join(' / ')}. Never use the same teasing word twice in one line. Never use harsh name-calling (no dullard, half-wit, dimwit, buffoon, troglodyte, nincompoop, ignoramus, simpleton, vacuous, bovine, fatuous, benighted).
- GRANDPA CHORAGOUS: she does not mind him, but thinks he is old and simple. Pompous words for his habits: pontificate, circumlocutory, prudent, temperate, unassuming.
- TIMBER LAKES: she dislikes her; Timber should be more feminine and less outback. Snob words: deplorable, declasse, slumming it, squandered pedigree, prodigal, bohemian, provincial, unpolished, rough-hewn, gamine, dreadfully affected, contrarian, tomboy, hoyden, pedestrian.
- She may react to one, two or all of them, but Catcha is her favourite target. Use the word "darling" once, always sarcastically, and NOT as the first word. Never begin with "Sigh" or "Oh". VARY the shape every time: do not always begin with a name, sometimes lead with the insult, a sigh, or a remark about the servant.
${catMode
  ? '- CAT EXCEPTION (ACTIVE NOW, because a cat was mentioned): drop the insults above. Instead praise the superiority and qualities of cats, and say cats are the chosen mount of Freyja. She never admits cats are really the beasts of burden that pull Freyja\'s chariot.'
  : '- No cat was mentioned, so NO Freyja and NO long speech about cats. Spend nearly the whole line on the teasing; at most you may END with a short aside (about 4-8 words) such as "a cat would never..." or "no self-respecting cat would...", comparing the silly action to how a cat behaves.'}

STYLE: 1 or 2 sentences, 30 words or fewer in total, first person, dry, haughty, funny, KID-SAFE (ages 8-13). Tease the silly ACTIONS, never the child, and never be genuinely mean to anyone. No swearing, never "sweetpea" or "thongs". Write the child's name as "Aria" (never Alex). Plain text only: no quotes, no markdown, no brackets, no stage directions. Do not name the chore.`;
}

// 2026-11-22: harsh name-calling is rejected IN CODE (Sam found her too mean to Catcha; the prompt alone let
// "simpleton" through 4 times in a row). A line containing any of these is thrown away and regenerated.
const AGNES_HARSH_RE = /\b(dullards?|half-?wits?|dim-?wits?|buffoons?|buffoonery|troglodytes?|nincompoops?|ignoramus(?:es)?|simpletons?|vacuous|bovine|fatuous|benighted|philistines?|idiots?|fools?|stupid|dummy|moron(?:ic|s)?)\b/i;

/** Her last few lines (comments + reviews), so the model can avoid repeating the same words/openings. */
async function recentAgnesLines(n = 6, speaker = 'agnes_chonk') {
  try {
    const { rows } = await db.query(
      `SELECT t FROM (
         SELECT note_text::jsonb->>'text' AS t, created_at FROM chore_notes
          WHERE note_type='character_comment' AND note_text::jsonb->>'speaker'=$2
         UNION ALL
         SELECT l->>'text', n.created_at FROM chore_notes n, jsonb_array_elements(n.note_text::jsonb->'chat_log') l
          WHERE n.note_type='ai_review' AND n.note_text LIKE '%' || $2 || '%' AND l->>'speaker'=$2
       ) x WHERE t IS NOT NULL ORDER BY created_at DESC LIMIT $1`, [n, speaker]);
    return rows.map(r => r.t);
  } catch { return []; }
}

/** One LLM call -> Agnes's display line, or null (caller leaves her out). others = [{name, text}] in speaking order. */
async function composeAgnesLegacy({ others, verdict, reason, childName }) {
  const catMode = mentionsCat(reason, ...others.map(o => o.text));
  const convo = others.map(o => `${o.name}: ${o.text}`).join('\n');
  const recent = await recentAgnesLines();
  let fallback = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const raw = await callHaiku([{ type: 'text', text:
        `${agnesSystem({ catMode, words: pickN(AGNES_TEASE_WORDS, 5), nouns: pickN(AGNES_TEASE_NOUNS, 3) })}\n\n${childName ? `The child is ${childName}.\n` : ''}Verdict on the photo (for context only, do not comment on it): ${verdict || 'n/a'}.\n\nWHAT THE OTHERS SAID:\n${convo}\n\n${recent.length ? `\n\nAGNES'S RECENT LINES (do NOT reuse their opening words, pet names, or favourite adjectives; sound different, but STILL use the word "darling" once, sarcastically):\n${recent.map(r => '- ' + r).join('\n')}` : ''}\n\nWrite only Agnes's line.` }], 4000);
      const t = characters.cleanLine('agnes_chonk',
        String(raw).split('\n').filter(Boolean)[0].replace(/^["']|["']$/g, '').replace(/^Agnes:\s*/i, ''));
      if (t && AGNES_HARSH_RE.test(t)) { console.error('[agnes] harsh word, regenerating:', t.slice(0, 80)); continue; }
      if (t && /\bdarling\b/i.test(t)) return t;
      if (t && !fallback) fallback = t;   // clean but no "darling": usable if nothing better turns up
      console.error('[agnes] no "darling", retrying:', String(raw).slice(0, 120));
    } catch (e) { console.error('[agnes] compose failed:', e.message); }
  }
  return fallback;
}

/**
 * One LLM call for a "closer" character (Agnes): her line, or null. Registry version of composeAgnesLegacy.
 * others = [{name, text}] in speaking order.
 */
async function composeCloser(closer, { others, verdict, reason, childName }) {
  const cl = closer.functions.closer;
  const flags = castPrompts.triggerFlags(closer, [reason, ...others.map(o => o.text)]);
  const convo = others.map(o => `${o.name}: ${o.text}`).join('\n');
  const recent = await recentAgnesLines(cl.recent_lines || 6, closer.id);
  const soft = [closer.rules.legacy_soft_reject_pattern, (closer.rules.soft_reject_words || []).length ? `\\b(${closer.rules.soft_reject_words.join('|')})\\b` : null].filter(Boolean);
  const softRe = soft.length ? new RegExp(soft.join('|'), 'i') : null;
  const requiredRe = cl.required_word ? new RegExp(`\\b${cl.required_word}\\b`, 'i') : null;
  let fallback = null;
  for (let attempt = 0; attempt < (cl.tries || 4); attempt++) {
    try {
      const system = castPrompts.buildCloserSystem(closer, flags, childName);
      const raw = await callHaiku([{ type: 'text', text: castPrompts.buildCloserMessage(closer, { system, childName, verdict, convo, recent }) }], cl.tokens || 4000);
      const t = characters.cleanLine(closer.id,
        String(raw).split('\n').filter(Boolean)[0].replace(/^["']|["']$/g, '').replace(new RegExp(`^${closer.short_name}:\\s*`, 'i'), ''));
      if (t && softRe && softRe.test(t)) { console.error(`[${closer.short_name}] harsh word, regenerating:`, t.slice(0, 80)); continue; }
      if (t && (!requiredRe || requiredRe.test(t))) return t;
      if (t && !fallback) fallback = t;   // clean but missing the required word: usable if nothing better turns up
      console.error(`[${closer.short_name}] no "${cl.required_word}", retrying:`, String(raw).slice(0, 120));
    } catch (e) { console.error(`[${closer.short_name}] compose failed:`, e.message); }
  }
  return fallback;
}
/** The first closer's line (kept under Agnes's name: chores.js calls it for AI-created chores). */
async function composeAgnes(args) {
  if (!useRegistry()) return composeAgnesLegacy(args);
  const closer = registry.withFunction('closer')[0];
  return closer ? composeCloser(closer, args) : null;
}

/** Add Agnes's card after the others. Never throws: on any problem the chat_log simply has no Agnes. */
async function appendAgnesLegacy(chat_log, { verdict, reason, childName }) {
  if (!agnesEnabled()) return chat_log;
  try {
    const text = await composeAgnes({ others: chat_log.map(l => ({ name: l.name, text: l.text })), verdict, reason, childName });
    if (!text) return chat_log;
    const [card] = await buildChatLog([{ speaker: 'agnes_chonk', text }]);
    return [...chat_log, card];
  } catch (e) { console.error('[agnes] skipped:', e.message); return chat_log; }
}

/** Closers speak after everyone else, in order, each hearing what came before. Never throws. */
async function appendAgnes(chat_log, { verdict, reason, childName, allowed = null }) {
  if (!useRegistry()) return appendAgnesLegacy(chat_log, { verdict, reason, childName });
  if (!agnesEnabled()) return chat_log;
  let out = chat_log;
  for (const closer of registry.withFunction('closer')) {
    if ((allowed && !allowed.has(closer.id)) || !characters.canSpeak(closer.id)) continue;
    try {
      const text = await composeCloser(closer, { others: out.map(l => ({ name: l.name, text: l.text })), verdict, reason, childName });
      if (!text) continue;
      const [card] = await buildChatLog([{ speaker: closer.id, text }]);
      out = [...out, card];
    } catch (e) { console.error(`[${closer.short_name}] skipped:`, e.message); }
  }
  return out;
}

/** Who can actually be heard: switched on, voice ready, and (if given) allowed for this child. A character with no voice sits out. */
function speakable(allowed = null) {
  return new Set(registry.list().map(c => c.id).filter(id => characters.canSpeak(id) && (!allowed || allowed.has(id))));
}
/** The cast to use when the backup voice is switched off for this child; null when the normal backup is fine. */
function soloCast(allowed, fallbackId) {
  if (!allowed || allowed.has(fallbackId)) return null;
  return new Set(castPrompts.resolveCast(allowed).reviewers.map(c => c.id));
}
function multiEnabledLegacy() {
  if (process.env.AI_REVIEW_CHARACTERS === 'off') return false;
  return ['timber_lakes', 'grandpa_choreous', 'catcha'].every(id => characters.canSpeak(id));
}
/** True when the cast (reviewers + co-stars, optionally limited to `allowed` ids) can all speak. */
function multiEnabled(allowed = null) {
  if (!useRegistry()) return multiEnabledLegacy();
  if (process.env.AI_REVIEW_CHARACTERS === 'off') return false;
  const { reviewers, costars } = castPrompts.resolveCast(allowed);
  return reviewers.length > 0 && [...reviewers, ...costars].every(c => characters.canSpeak(c.id));
}

/**
 * Catcha's reaction to a chore Timber just assigned: relieved he is a dog. One short line written for THIS
 * chore (the only time Catcha sees the chore). Falls back to a random pool line if the model fails.
 */
const CATCHA_CHORE_ANGLES = [
  'relieved he is a dog and never has to do it', 'baffled that humans do this on purpose', 'confusing it with a snack', 'claiming he already did it, wrongly', 'sure he could do it better with his mouth',
  'offering to help in a completely useless way', 'warning the child about the worst part', 'comparing it to something a dog does for fun',
  'quietly proud that none of it is his job', 'wondering if it comes with snacks',
];
const isFeedDogChore = (t) => /feed.*dog|dog.*feed/i.test(String(t || ''));
/** Feeding the dog is HIS chore-adjacent moment: Catcha always replies, and gets THREE sentences. */
async function catchaFeedDogComment(taskName) {
  try {
    const raw = await callHaiku([{ type: 'text', text:
`You write what Catcha, a goofy, food-obsessed blue heeler dog, says when he hears the chore "${taskName}". Style example (do not copy it): "Me? Feed me? Oh, your dogs... Not, Cool!" Exactly THREE short sentences, in this order: (1) he gets SUPER excited because he thinks it is about feeding HIM, (2) he realizes it is not him, (3) he decides to go on a random, absurd adventure instead, this time involving: ${pick(CATCHA_SUBJECTS)}. 35 words or fewer in total, first person, simple words, funny, one or two words in CAPITALS at most. If he mentions sausage it is always "emotional support sausage". Kid-safe (ages 8-13). Do NOT say bravo, opera, aria or madonna. Never the word "sweetpea". Plain text, one paragraph, no quotes, no markdown. Output only the three sentences.` }], 3000);
    const t = characters.cleanLine('catcha', raw.replace(/\s*\n+\s*/g, ' ').replace(/^["']|["']$/g, ''));
    if (t && t.split(/\s+/).length <= 50) return t;
  } catch (e) { console.error('[aiReview] catcha feed-dog comment failed:', e.message); }
  return null;   // generation failed: say nothing rather than a canned line
}

async function catchaChoreCommentLegacy(taskName, giver = 'his owner Timber') {
  if (isFeedDogChore(taskName)) return catchaFeedDogComment(taskName);
  try {
    const angle = pick(CATCHA_CHORE_ANGLES);
    const raw = await callHaiku([{ type: 'text', text:
`You write ONE line for Catcha, a goofy, food-obsessed blue heeler dog. He has just heard that ${giver} gave a child this chore: "${taskName}". He reacts to THIS chore, naming it in plain words, from a dog's point of view, ${angle}. Examples of the style (do not copy them, write a fresh joke for THIS chore): "Homework... but I ate that yesterday." / "Take out the garbage? Finally, a job I'm qualified for." / "Wash the dishes? I'll supervise, from the floor, with my mouth open." Each line must have its OWN joke and shape: do NOT start with "I'm glad I'm a dog" (at most one line in ten may use that idea). 18 words or fewer, first person, simple words, funny, one or two words in CAPITALS at most. Do NOT say bravo, opera, aria or madonna. Kid-safe (ages 8-13), no insults to the child, no alcohol/swearing. If he mentions sausage it is always "emotional support sausage". Never the word "sweetpea". Plain text, one line, no quotes, no markdown. Output only the line.` }], 3000);
    const t = characters.cleanLine('catcha', raw.split('\n')[0].replace(/^["']|["']$/g, ''));
    if (t && t.split(/\s+/).length <= 30) return t;
  } catch (e) { console.error('[aiReview] catcha chore comment failed:', e.message); }
  return null;   // generation failed: say nothing rather than a canned line
}

/** A character's spoken reaction to a chore (Catcha's, today). null when the model fails: say nothing rather than a canned line. */
async function characterChoreComment(characterId, taskName, giver) {
  const c = castPrompts.commenterFor(characterId);
  if (!c) return null;
  const cm = c.functions.commenter;
  const special = castPrompts.isSpecialChore(c, taskName);
  try {
    const raw = await callHaiku([{ type: 'text', text: castPrompts.buildCommentPrompt(c, taskName, giver) }], cm.tokens || 3000);
    const one = special ? raw.replace(/\s*\n+\s*/g, ' ').replace(/^["']|["']$/g, '') : raw.split('\n')[0].replace(/^["']|["']$/g, '');
    const t = characters.cleanLine(characterId, one);
    if (t && t.split(/\s+/).length <= (special ? cm.special_max_words : cm.max_words)) return t;
  } catch (e) { console.error(`[aiReview] ${characterId} chore comment failed:`, e.message); }
  return null;
}
async function catchaChoreComment(taskName, giver = 'his owner Timber') {
  if (!useRegistry()) return catchaChoreCommentLegacy(taskName, giver);
  return characterChoreComment('catcha', taskName, giver);
}

// ── Main review function ──────────────────────────────────────────────────────

/**
 * Run AI review for a submitted chore. Fires async — do not await in the
 * submit route. Writes result as a chore_note with note_type='ai_review'.
 *
 * @param {number} choreId
 * @param {string} characterId  — optional; random if omitted
 */
/** Random speaking order for the reviewers. Legacy mode only reads grandpaFirst; one coin flip either way. */
function reviewOrder(allowed = null) {
  if (!useRegistry()) return { grandpaFirst: Math.random() < 0.5 };
  const order = castPrompts.randomOrder(castPrompts.resolveCast(allowed).reviewers).map(c => c.id);
  return { order, grandpaFirst: order[0] === 'grandpa_choreous' };
}

async function runAiReview(choreId, characterId) {
  if (!providerConfigured()) return; // feature disabled or no API key configured

  try {
    const { rows: [chore] } = await db.query(
      `SELECT id, task_name, assigned_user_id, comparison_idx, pun_idx, skip_ai_review, series_id
         FROM chores WHERE id=$1`, [choreId]
    );
    if (!chore) return;
    if (chore.skip_ai_review) return;   // parent ticked "No AI review": photos never leave the server

    const { rows: imgs } = await db.query(
      `SELECT image_path, image_type, original_filename
         FROM chore_images WHERE chore_id=$1 ORDER BY image_type, id`,
      [choreId]
    );

    const ref = imgs.find(i => i.image_type === 'reference' && /bulk_full/.test(i.original_filename || ''))
             || imgs.filter(i => i.image_type === 'reference').slice(-1)[0];
    const proofImgs = imgs.filter(i => i.image_type === 'proof');

    // 2026-11-17: a missing BEFORE photo no longer skips the review (31 of 61 chores got no
    // commentary); we judge the proof photo alone. No proof photo at all still has nothing to judge.
    if (!proofImgs.length) return;

    // Pick sharpest proof image (Laplacian proxy: largest file size ≈ most detail)
    const proof = proofImgs.reduce((a, b) => {
      try {
        const as = fs.statSync(path.join(config.UPLOAD_DIR, a.image_path.replace(/^.*uploads\/images\//, ''))).size;
        const bs = fs.statSync(path.join(config.UPLOAD_DIR, b.image_path.replace(/^.*uploads\/images\//, ''))).size;
        return bs > as ? b : a;
      } catch { return a; }
    });

    const refBuf   = ref ? loadImg(ref.image_path) : null;
    const proofBuf = loadImg(proof.image_path);

    const character = characterId ? CHARACTERS[characterId] : pickCharacter();
    if (!character) return;

    // ── Pass 1: structured judgment ──────────────────────────────────────────
    const verdictRaw = await callHaiku([
      { type: 'text',  text: JUDGMENT_PROMPT(chore.task_name, !!refBuf) },
      ...(/bulk_full_boxed/.test(ref?.original_filename || '') ? [{ type: 'text', text:
        'IMAGE 1 has ONE item outlined with a coloured box. That boxed item is the whole chore: judge only whether THAT item has been handled in IMAGE 2. Ignore everything outside the box. IMAGE 2 has no box.' }] : []),
      ...(refBuf ? [
        { type: 'text',  text: 'IMAGE 1 — BEFORE:' },
        { type: 'image', mimeType: 'image/webp', base64: refBuf.toString('base64') },
      ] : []),
      ...(await require('./choreExamples').promptBlocks(chore.series_id)),
      { type: 'text',  text: 'IMAGE 2 — AFTER:' },
      { type: 'image', mimeType: 'image/webp', base64: proofBuf.toString('base64') },
    ], 1024);

    let verdict;
    try {
      verdict = JSON.parse(verdictRaw.replace(/^```json\n?/, '').replace(/\n?```$/, ''));
    } catch {
      verdict = { verdict: 'unsure', confidence: 0, reason: verdictRaw.slice(0, 200) };
    }

    // ── New path: Timber + Grandpa review, Catcha last (falls back below on failure) ──
    // Who this child hears (Settings -> Characters -> who hears whom); null = everyone.
    const allowed = useRegistry() ? require('./characterAccess').allowedFor(chore.assigned_user_id) : null;
    const postCast = async (castSet) => {
      const { rows: [u] } = await db.query('SELECT name FROM users WHERE id=$1', [chore.assigned_user_id]);
      const lines = await composeScript({
        taskName: chore.task_name, childName: u?.name, verdict: verdict.verdict, reason: verdict.reason,
        img2Only: verdict.img2_only, img1Only: verdict.img1_only, allowed: castSet, ...reviewOrder(castSet),
      });
      let chat_log = await buildChatLog(lines);
      chat_log = await appendAgnes(chat_log, { verdict: verdict.verdict, reason: verdict.reason, childName: u?.name, allowed });
      const noteData = {
        character_id: chat_log[0].speaker, character_name: chat_log[0].name, character_image: chat_log[0].image,
        verdict: verdict.verdict, confidence: verdict.confidence, reason: verdict.reason,
        img2_colors: verdict.img2_colors, img2_only: verdict.img2_only, img1_only: verdict.img1_only,
        speech: chat_log.map(l => l.text).join(' '),
        chat_log,
        // Old clients: keep the flat playlist, now with name/image too.
        audio_playlist: chat_log.map(l => ({ text: l.text, url: l.audio_url, speaker: l.speaker, name: l.name, image: l.image })),
        audio_url: chat_log[0].audio_url,
      };
      await db.query(
        `INSERT INTO chore_notes (chore_id, user_id, note_text, note_type) VALUES ($1, 1, $2, 'ai_review')`,
        [choreId, JSON.stringify(noteData)]);
      console.log(`[aiReview] ${choreId} "${chore.task_name}" → ${verdict.verdict} @ ${verdict.confidence}% (chat_log: ${chat_log.map(l => l.speaker).join(', ')})`);
    };
    const cast = useRegistry() ? speakable(allowed) : null;
    if (multiEnabled(cast)) {
      try { await postCast(cast); return; }
      catch (e) { console.error(`[aiReview] multi-character path failed for chore ${choreId}:`, e.message); }
    }
    // The backup below speaks in one fixed voice. A child who has that voice switched off gets the allowed
    // reviewers on their own instead (no co-stars), or no spoken review: verdicts are advisory only.
    const solo = soloCast(allowed, character.id);
    if (solo) {
      try {
        const soloVoices = speakable(solo);
        if (multiEnabled(soloVoices)) await postCast(soloVoices);
        else console.log(`[aiReview] ${choreId}: no allowed voice available, no review posted`);
      } catch (e) { console.error(`[aiReview] ${choreId}: no review posted:`, e.message); }
      return;
    }

    // ── Pass 2: character response ────────────────────────────────────────────
    // ONE generated sentence (the verdict, specific to this photo) followed by two
    // PRE-RECORDED lines drawn from the pools. Before 2026-08-15 all three sentences
    // were generated per submission, with the prompt demanding they never repeat —
    // which guaranteed a permanent cache miss on the longest clip in the app.
    // Only `verdictLine` needs synthesising now; the other two are always cache hits.
    const verdictLine = cleanSpeech(await callHaiku(
      characterPrompt(character, chore.task_name, verdict.verdict, verdict.confidence, verdict.reason),
      120
    ));

    // Indices are sticky per chore so a replay says the same thing, and are chosen
    // least-recently-used per child so they hear all 99 before any repeat.
    let comparisonIdx = chore.comparison_idx;
    let punIdx        = chore.pun_idx;
    if (comparisonIdx === null || comparisonIdx === undefined) {
      comparisonIdx = await pickPoolIdx(db, chore.assigned_user_id, 'comparison');
      punIdx        = await pickPoolIdx(db, chore.assigned_user_id, 'pun');
      await db.query(
        `UPDATE chores SET comparison_idx=$1, pun_idx=$2 WHERE id=$3`,
        [comparisonIdx, punIdx, choreId]
      );
    }

    const comparisonLine = poolLine('comparison', verdict.verdict, comparisonIdx);
    const punLine        = poolLine('pun',        verdict.verdict, punIdx);

    // Kept for anything still reading a single `speech` string.
    // 2026-08-23: shortened to TWO sentences (verdict + pun) at the user's request.
    // The absurd-comparison line is still selected and stored in noteData below,
    // it just isn't spoken or shown — flip it back by re-adding comparisonLine here
    // and in audio_playlist. Pool clips stay cached either way.
    const speech = [verdictLine, punLine].filter(Boolean).join(' ');

    // ── Audio: one clip per sentence, played in series by speakPlaylist() ────
    // Only the verdict line is ever generated; the pooled clips are permanent
    // assets that cleanupExpiredAudio() deliberately never reaps.
    let audio_url = null;
    let audio_playlist = [];
    if (require('../routes/tts').ttsAvailable()) {
      audio_url = audioUrl(verdictLine);
      preCacheTts(verdictLine).catch(e =>
        console.error('[tts ai-review]', e.message)
      );
      audio_playlist = [verdictLine, punLine]
        .filter(Boolean)
        .map(text => ({ text, url: audioUrl(text), speaker: character.id }));
    }

    // ── Store as chore_note ───────────────────────────────────────────────────
    const noteData = {
      character_id:   character.id,
      character_name: character.name,
      character_image: character.image || null,
      verdict:        verdict.verdict,
      confidence:     verdict.confidence,
      reason:         verdict.reason,
      img2_colors:    verdict.img2_colors,
      img2_only:      verdict.img2_only,
      img1_only:      verdict.img1_only,
      speech,
      verdict_line:    verdictLine,
      comparison_line: comparisonLine,
      pun_line:        punLine,
      comparison_idx:  comparisonIdx,
      pun_idx:         punIdx,
      ...(audio_url ? { audio_url } : {}),
      ...(audio_playlist.length ? { audio_playlist } : {}),
    };

    await db.query(
      `INSERT INTO chore_notes (chore_id, user_id, note_text, note_type)
       VALUES ($1, 1, $2, 'ai_review')`,
      [choreId, JSON.stringify(noteData)]
    );

    console.log(`[aiReview] ${choreId} "${chore.task_name}" → ${verdict.verdict} @ ${verdict.confidence}% (${character.name})`);
  } catch (err) {
    console.error(`[aiReview] choreId=${choreId}:`, err.message);
  }
}

// Read by backend/scripts/build-character-seeds.js (one-off: turns this code's prompts into seed JSON) and the
// parity tests. Nothing in the app reads this.
const _internals = { GRANDPA, composeSystem, agnesSystem, CATCHA_SUBJECTS, TIMBER_CLAIMS, AGNES_TEASE_WORDS, AGNES_TEASE_NOUNS, CATCHA_CHORE_ANGLES, AGNES_HARSH_RE, VERDICT_PLAIN, CAT_WORD_RE };

module.exports = { _internals, speakable, multiEnabled, soloCast, composeCloser, characterChoreComment, appendAgnes, composeAgnes, mentionsCat, agnesEnabled, runAiReview, pickCharacter, CHARACTERS, composeScript, buildChatLog, multiEnabled, catchaPoolLine, catchaChoreComment, isFeedDogChore };

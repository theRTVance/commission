/**
 * Builds the prompts the review pipeline sends, from character records (utils/characterRegistry.js).
 * Pure text work: nothing here calls the AI, the database or the voice. aiReview.js does the calling.
 *
 * Why this exists: the review prompt used to be one hardcoded block for exactly Timber + Grandpa + Catcha. Now each
 * character carries its own block and this file stitches the blocks of whoever is in the cast into one prompt.
 * With the four built-in characters the result is word for word what the old code produced (character-parity test).
 */
const registry = require('./characterRegistry');
const { render, variablesIn } = require('./characterTemplate');

const NUMBER_WORDS = ['ZERO', 'ONE', 'TWO', 'THREE', 'FOUR', 'FIVE', 'SIX', 'SEVEN', 'EIGHT'];
const ORDINALS = ['FIRST', 'SECOND', 'THIRD', 'FOURTH', 'FIFTH', 'SIXTH', 'SEVENTH', 'EIGHTH'];
const camel = (name) => 'allow' + name.split('_').map(w => w[0].toUpperCase() + w.slice(1)).join('');
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const pickN = (a, n) => [...a].sort(() => Math.random() - 0.5).slice(0, n);
const joinNames = (names) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/**
 * Who speaks in this review, in prompt order. `allowed` = a Set of character ids this child may hear (null = everyone).
 * Co-stars sit out when a character they `need` is not in the cast.
 */
function resolveCast(allowed = null, include = []) {
  const ok = (c) => !allowed || allowed.has(c.id);
  // `include` pulls a switched-off character in (its own test run)
  const withJob = (job) => registry.list({ all: true }).filter(c => c.functions && c.functions[job] && (c.enabled !== false || include.includes(c.id)));
  const reviewers = withJob('reviewer').filter(ok);
  const present = new Set(reviewers.map(c => c.id));
  const costars = [];
  for (const c of withJob('costar').filter(ok)) {
    if ((c.functions.costar.needs || []).every(id => present.has(id))) { costars.push(c); present.add(c.id); }
  }
  return { reviewers, costars };
}

/**
 * Speaking order of the reviewers. `order` (ids) wins; `grandpaFirst` is the old two-reviewer coin flip:
 * true = the reverse of the usual order. Otherwise the usual (sort) order.
 */
function orderReviewers(reviewers, { order, grandpaFirst } = {}) {
  if (order && order.length) return order.map(id => reviewers.find(c => c.id === id)).filter(Boolean);
  return grandpaFirst && reviewers.length === 2 ? [...reviewers].reverse() : [...reviewers];
}
/** A random speaking order. For two reviewers it is one coin flip (as before); more are shuffled. */
function randomOrder(reviewers) {
  if (reviewers.length === 2) return Math.random() < 0.5 ? [...reviewers].reverse() : [...reviewers];
  const a = [...reviewers];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/**
 * Pick this review's random values: one flag per ration (with its odds and verdict limits), and one pick from each
 * pool a block actually uses. Explicit values in `opts` win (tests and old callers pass them).
 * @returns {{ vars: Record<string, Record<string, any>>, flags: Record<string, boolean> }} vars is per character id
 */
function chooseVars(speakers, opts, verdict, childName) {
  const flags = {};
  const vars = {};
  for (const c of speakers) {
    for (const ra of c.rations || []) {
      const given = opts[camel(ra.name)];
      flags[ra.name] = given ?? (Math.random() < ra.chance && (!ra.only_verdicts || ra.only_verdicts.includes(verdict)));
    }
  }
  for (const c of speakers) {
    const block = (c.functions.reviewer || c.functions.costar).block;
    const used = new Set(variablesIn(block));
    const v = { child: childName || '' };
    for (const ra of c.rations || []) v[ra.name] = !!flags[ra.name];
    for (const [name, items] of Object.entries(c.pools || {})) {
      if (!used.has(name)) continue;
      const given = opts.picks && opts.picks[c.id] && opts.picks[c.id][name];
      v[name] = given ?? pick(items);
    }
    if (c.functions.reviewer && c.functions.reviewer.legacy_prompt != null) v.legacy_prompt = c.functions.reviewer.legacy_prompt;
    vars[c.id] = v;
  }
  return { vars, flags };
}

/** The words the frame needs, worked out from who is in the cast. */
function frameVars(reviewers, costars, speakingOrder) {
  const names = reviewers.map(c => c.short_name || c.name);
  const total = reviewers.length + costars.length;
  const reviewersIntro = reviewers.length >= 2
    ? `${joinNames(names)} each give their OWN independent review and never talk to each other or mention each other.`
    : `${names[0]} gives an independent review.`;
  const verdictRule = reviewers.length === 2
    ? `BOTH ${joinNames(names)} state the SAME true verdict plainly. If the photo cannot be judged, both tell the child plainly to retake it.`
    : reviewers.length > 2
      ? `ALL of ${joinNames(names)} state the SAME true verdict plainly. If the photo cannot be judged, all tell the child plainly to retake it.`
      : `${names[0]} states the true verdict plainly. If the photo cannot be judged, the child is told plainly to retake it.`;
  const slots = reviewers.length >= 2 ? speakingOrder.map((_, i) => ORDINALS[i]) : speakingOrder.map(c => c.key);
  const entries = [...slots.map(s => `{"speaker":"${s}","text":"..."}`), ...costars.map(c => `{"speaker":"${c.key}","text":"..."}`)];
  const quotedKeys = reviewers.map(c => `"${c.key}"`);
  const orderNote = reviewers.length >= 2
    ? ` where ${joinNames(slots)} are ${joinNames(quotedKeys)} in the order given below.`
    : '';
  return { cast_phrase: total === 1 ? 'ONE character says' : `${NUMBER_WORDS[total] || total} characters say`, reviewers_intro: reviewersIntro, verdict_rule: verdictRule, json_example: `[${entries.join(',')}]`, order_note: orderNote };
}

/** The full review system prompt. `vars` as returned by chooseVars(). */
function buildReviewSystem(reviewers, costars, vars, speakingOrder = reviewers) {
  const frame = registry.globalSettings().review_frame || {};
  const f = frameVars(reviewers, costars, speakingOrder);
  const blocks = [...reviewers, ...costars].map(c => render((c.functions.reviewer || c.functions.costar).block, vars[c.id]));
  return [render(frame.header, f), ...blocks, render(frame.footer, f)].join('\n\n');
}

/** "Order: grandpa, then timber, then catcha." line of the facts. */
function orderLine(speakingOrder, costars) {
  return `Order: ${[...speakingOrder, ...costars].map(c => c.key).join(', then ')}, then ${''}`.replace(/, then $/, '') + '.';
}

// ── the closer (Agnes) ──
function triggerFlags(closer, texts) {
  const flags = {};
  for (const t of closer.functions.closer.triggers || []) {
    const re = new RegExp(`\\b(${t.when_mentions.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`, 'i');
    flags[t.flag] = texts.some(x => re.test(String(x || '')));
  }
  return flags;
}
/** The closer's own prompt, with fresh random word picks. */
function buildCloserSystem(closer, flags, childName) {
  const cl = closer.functions.closer;
  const v = { child: childName || '', name_rule: registry.globalSettings().closer_name_rule || '', ...flags };
  for (const [pool, n] of Object.entries(cl.picks || {})) v[pool] = pickN(closer.pools[pool] || [], n).join(pool === 'pet_names' ? ' / ' : ', ');
  for (const ra of closer.rations || []) v[ra.name] = false;
  return render(cl.prompt, v);
}
/** The full message sent for the closer's line. */
function buildCloserMessage(closer, { system, childName, verdict, convo, recent }) {
  return render(closer.functions.closer.message, {
    system, child_line: childName ? `The child is ${childName}.\n` : '', verdict: verdict || 'n/a', convo,
    has_recent: recent.length > 0, recent_list: recent.map(r => '- ' + r).join('\n'),
  });
}

// ── chore comments (Catcha) ──
function commenterFor(characterId) {
  const c = registry.get(characterId);
  return c && c.functions.commenter ? c : null;
}
/** True when this chore name triggers the character's special prompt (e.g. "feed the dog"). */
function isSpecialChore(commenter, taskName) {
  const words = commenter.functions.commenter.special_when_contains_all;
  if (!words || !words.length || !commenter.functions.commenter.special_prompt) return false;
  const t = String(taskName || '').toLowerCase();
  return words.every(w => t.includes(w.toLowerCase()));
}
function buildCommentPrompt(commenter, taskName, giver) {
  const cm = commenter.functions.commenter;
  if (isSpecialChore(commenter, taskName)) return render(cm.special_prompt, { task: taskName, giver: giver || '', angle: '', subject: pick(commenter.pools.subjects || ['']) });
  return render(cm.prompt, { task: taskName, giver: giver || '', angle: pick(commenter.pools.angles || ['']), subject: '' });
}

module.exports = {
  resolveCast, orderReviewers, randomOrder, chooseVars, frameVars, buildReviewSystem, orderLine,
  triggerFlags, buildCloserSystem, buildCloserMessage, commenterFor, isSpecialChore, buildCommentPrompt,
  pick, pickN, camel,
};

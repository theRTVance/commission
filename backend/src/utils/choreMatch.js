/**
 * Chore-name matching by NOUN, not by word overlap. (2026-11-15)
 *
 * "Pick up the yellow cup" -> verb "pick up", adjective "yellow", noun "cup".
 * Two chores can only be the same chore if their NOUN PHRASE is the same. A different
 * noun is never a duplicate, however many words they share:
 *     "Pick up yellow cup"  vs "Pick up yellow bowl"   -> cup  != bowl        -> no match
 *     "Throw away paper"    vs "Throw away paper towels"-> paper != paper towel -> no match
 *
 * Why not the old word-overlap/substring rules (still in routes/chores.js as findExistingFuzzy):
 * they treated "blue cup" and "blue shoes" as one chore because they share "blue", and merged
 * "paper" into "paper towels". With the finer-grained chores the detect prompt now produces,
 * that silently swallowed chores and 500'd the confirm (todo_server A13).
 *
 * A compound noun stays whole: we only strip words we KNOW are adjectives, verbs, articles or
 * a trailing location. An unknown word is left in the noun phrase, which can only make two
 * names LESS likely to match — and a missed match just creates a new chore, which is the safe side.
 */

const VERBS = ['pickup', 'cleanup', 'clean up', 'clear off', 'clear out', 'clean', 'clear', 'do', 'wash', 'wipe down', 'wipe',
  'pick up', 'put away', 'put back', 'put', 'take out', 'take', 'organize', 'sort', 'tidy up', 'tidy',
  'sweep', 'mop', 'vacuum', 'scrub', 'rinse', 'dry', 'fold', 'hang up', 'hang', 'throw away', 'throw out',
  'throw', 'toss', 'empty', 'fill', 'make', 'fix', 'straighten up', 'straighten', 'remove', 'carry',
  'bring', 'return', 'stack', 'load', 'unload', 'pack', 'unpack', 'dust', 'feed', 'water', 'plug in',
  'charge', 'close', 'open', 'set', 'gather', 'collect', 'move', 'push in', 'line up', 'hang up'];
VERBS.sort((a, b) => b.length - a.length);   // longest first so "pick up" wins over "pick"
const VERB_RE = new RegExp('^(' + VERBS.map(v => v.replace(/ /g, '\\s+')).join('|') + ')\\b\\s*', 'i');

const ARTICLES = new Set(['the', 'a', 'an', 'all', 'my', 'your', 'those', 'these', 'some', 'this', 'that', 'his', 'her', 'their', 'our', 'any']);

// Words that describe a noun rather than name it. Colors, sizes, state, material.
const ADJECTIVES = new Set([
  'red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'brown', 'black', 'white', 'gray', 'grey',
  'silver', 'gold', 'tan', 'beige', 'teal', 'navy', 'clear', 'striped', 'colorful', 'dark', 'light',
  'big', 'small', 'little', 'large', 'tiny', 'huge', 'tall', 'long', 'short', 'wide',
  'dirty', 'clean', 'messy', 'wet', 'dry', 'empty', 'full', 'broken', 'old', 'new', 'used', 'extra',
  'loose', 'scattered', 'spilled', 'sticky', 'stray', 'leftover', 'open', 'closed',
  'wooden', 'plastic', 'metal', 'glass', 'stuffed', 'fuzzy', 'soft',
]);

// A trailing location / destination phrase ("by the couch", "off the floor", "in the bin").
const PREPOSITIONS = new Set(['by', 'in', 'on', 'under', 'near', 'from', 'off', 'into', 'onto', 'at', 'inside',
  'behind', 'beside', 'next', 'above', 'below', 'around', 'over', 'to', 'with', 'for', 'of']);

// Nouns that say nothing about WHICH object. "Green thingy" vs "purple thingy" are not evidence of
// one chore, so a vague noun can only ever match EXACTLY (same full name), never by noun.
const VAGUE = new Set(['thing', 'thingy', 'thingie', 'thingamajig', 'thingamabob', 'doohickey', 'whatchamacallit',
  'stuff', 'item', 'object', 'gadget', 'junk', 'clutter', 'mess', 'something', 'misc', 'miscellaneous', 'it', 'one', 'other', 'others']);

function singular(w) {
  if (w.length <= 3) return w;
  if (/ies$/.test(w)) return w.slice(0, -3) + 'y';
  if (/(ss|us|is)$/.test(w)) return w;
  if (/(ches|shes|sses|xes|zes)$/.test(w)) return w.slice(0, -2);
  if (/s$/.test(w)) return w.slice(0, -1);
  return w;
}

function words(name) {
  return String(name || '').toLowerCase().replace(/[^a-z0-9\s'-]/g, ' ').replace(/'s\b/g, '').replace(/\s+/g, ' ').trim();
}

/** Parse ONE subject ("yellow cup", "socks by the couch") into { adjectives, noun, place }. */
function parseSubject(seg) {
  const toks = seg.split(' ').filter(Boolean);
  // Cut at the first preposition: everything after is a place, not the thing.
  let cut = toks.findIndex((t, i) => i > 0 && PREPOSITIONS.has(t));
  if (cut === -1) cut = toks.length;
  const place = toks.slice(cut).join(' ');
  const head = toks.slice(0, cut).filter(t => !ARTICLES.has(t));

  const adjectives = [];
  const nounToks = [];
  head.forEach((t, i) => {
    // Only strip an adjective when something else remains to be the noun.
    const isLast = i === head.length - 1;
    if (ADJECTIVES.has(t) && !isLast) adjectives.push(t); else nounToks.push(t);
  });
  const noun = nounToks.map(singular).join(' ');
  // Vague when the HEAD (last word) is a catch-all: "clothing thingy" is vague, "paper towel" is not.
  const vague = !noun || VAGUE.has(noun.split(' ').pop());
  return { adjectives, noun, place, vague };
}

/**
 * Parse a chore name into { verb, subjects[], adjectives, noun, place }.
 * A list ("Pick up the yellow cup, blue bowl, and green plate") is split on commas / "and" / "&" into
 * separate subjects that share the verb; each is parsed on its own, so every noun is found.
 * `noun`/`adjectives`/`place` mirror the FIRST subject for callers that only need one.
 */
function parseChore(name) {
  let s = words(name);
  let verb = '';
  const vm = s.match(VERB_RE);
  if (vm) { verb = vm[1].replace(/\s+/g, ' '); s = s.slice(vm[0].length); }
  // words() turned commas into spaces; split on the ORIGINAL punctuation instead.
  const raw = String(name || '').toLowerCase().replace(/[^a-z0-9\s',&+-]/g, ' ').replace(/'s\b/g, '');
  const afterVerb = vm ? raw.replace(VERB_RE, '') : raw;
  const segs = afterVerb.split(/\s*(?:,|&|\+|\band\b)\s*/).map(x => x.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const subjects = (segs.length ? segs : [s]).map(parseSubject).filter(x => x.noun);
  const first = subjects[0] || { adjectives: [], noun: '', place: '', vague: true };
  return { verb, subjects, adjectives: first.adjectives, noun: first.noun, place: first.place, key: first.noun, vague: subjects.length === 0 || subjects.some(x => x.vague) };
}

/** Normalized whole name (articles dropped, singular) for exact-duplicate detection. */
function fullKey(name) {
  return words(name).replace(/\band\b/g, ' ').split(' ').filter(t => t && !ARTICLES.has(t)).map(singular).join(' ');
}

/**
 * Compare a proposed chore name with an existing one.
 *   'exact'      same name once articles/plurals are ignored
 *   'same_noun'  same noun phrase, different verb / adjective / place
 *   null         different noun: NOT the same chore, never merge
 */
function matchLevel(proposed, existing) {
  const fk = fullKey(proposed);
  if (!fk || !fullKey(existing)) return null;   // nothing to compare: never a match
  if (fk === fullKey(existing)) return 'exact';
  const a = parseChore(proposed), b = parseChore(existing);
  const bn = new Set(b.subjects.filter(x => !x.vague).map(x => x.noun));
  // Any shared REAL noun is a possible duplicate (a list shares a noun with each of its items).
  // Vague nouns (thingy, stuff...) never match by noun — only by an exact name, handled above.
  if (a.subjects.some(x => !x.vague && bn.has(x.noun))) return 'same_noun';
  return null;
}

/** Best match for `proposed` in `list` ([{id, task_name, ...}]); exact beats same_noun. */
function findMatch(proposed, list) {
  let best = null;
  for (const c of list) {
    const level = matchLevel(proposed, c.task_name);
    if (level === 'exact') return { existing: c, level };
    if (level && !best) best = { existing: c, level };
  }
  return best;
}

/** True when a chore name doesn't say what the object is ("Pick up green thingy"). The review screen asks for a better name. */
function isVague(name) { return parseChore(name).vague; }

module.exports = { parseChore, matchLevel, findMatch, fullKey, isVague };

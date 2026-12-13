/**
 * Characters: who they are, how their lines are cleaned for display, how the SPOKEN text differs from the
 * DISPLAY text, and how a line becomes a cached clip in that character's cloned voice (OpenRouter).
 *
 * Since Character Studio (2026-12-12) every rule here comes from the character's record in
 * utils/characterRegistry.js (editable in Settings). The exports are unchanged, so callers did not change.
 * The pre-Studio code is kept in characterLegacy.js and used when CHARACTER_REGISTRY=legacy.
 *
 * Rules decided with the user (2026-11-07) — they now live in the seed files backend/src/characters/defaults/:
 *  - never "sweetpea" (any character), never "thongs"
 *  - Catcha: "sausage" is always "emotional support sausage"
 *  - Catcha SAYS "juh-raff" for giraffe (comedy); the screen still shows "giraffe"
 *  - Timber's "done is good enough" is rationed (the caller passes `allowGoodEnough`)
 *  - Do not try to engineer pauses/spacing: one request per line, ellipses become commas.
 */
if (process.env.CHARACTER_REGISTRY === 'legacy') {
  module.exports = require('./characterLegacy');
} else {
  const registry = require('./characterRegistry');

  const MANATEE = 'Oh... the Huge... MANATEE!';
  const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const camel = (name) => 'allow' + name.split('_').map(w => w[0].toUpperCase() + w.slice(1)).join('');

  // Regexes are rebuilt only when the settings object changes (a save replaces it).
  const memo = new WeakMap();
  const cached = (obj, key, make) => {
    if (!obj || typeof obj !== 'object') return make();
    let m = memo.get(obj); if (!m) memo.set(obj, (m = {}));
    return key in m ? m[key] : (m[key] = make());
  };
  const wordRe = (words) => (words && words.length ? new RegExp(`\\b(${words.map(w => esc(w).replace(/\\? /g, '\\s*')).join('|')})\\b`, 'i') : null);

  const globals = () => registry.globalSettings();
  const safety = () => globals().kid_safety || {};

  /** The always-rejected test. Built from the old pattern (kept verbatim) plus any words added in Settings. */
  function bannedRe() {
    const k = safety();
    return cached(k, 'banned', () => {
      const parts = [];
      if (k.legacy_reject_pattern) parts.push(k.legacy_reject_pattern);
      if (k.reject_words && k.reject_words.length) parts.push(`\\b(${k.reject_words.map(esc).join('|')})\\b`);
      return parts.length ? new RegExp(parts.join('|'), 'i') : /$^/;
    });
  }
  function stripRe() {
    const k = safety();
    return cached(k, 'strip', () => (k.strip_words && k.strip_words.length
      ? new RegExp(`,?\\s*(?:${k.strip_words.map(w => esc(w).replace(/\\? /g, '\\s*')).join('|')})\\b[,.!?]?`, 'gi') : null));
  }

  /** Display-safe text for one line. Returns '' if it can't be made safe (caller falls back). */
  function cleanLine(characterId, text, opts = {}) {
    const c = registry.get(characterId);
    const r = (c && c.rules) || {};
    let t = String(text || '').replace(/[*_`#]/g, '');
    if (r.strip_delivery_tags) t = t.replace(/\s*[\[(][a-z ]{3,20}[\])]\s*/gi, ' ');   // never show delivery tags like [sarcastically]
    const sp = stripRe();
    if (sp) t = t.replace(sp, '');
    t = t.replace(/\s{2,}/g, ' ').trim();
    for (const s of r.display_swaps || []) {
      const re = cached(s, 'display', () => new RegExp(`\\b(?<!${esc(s.unless_after || '')})${esc(s.word)}${s.plural ? 's?' : ''}\\b`, 'gi'));
      if (!s.unless_after) { /* no lookbehind needed */ }
      t = t.replace(re, m => (m === m.toUpperCase() ? s.prepend.toUpperCase() : s.prepend) + m);
    }
    // a rationed line (e.g. "done is good enough") is cut out unless the caller says it is allowed this time
    for (const ra of (c && c.rations) || []) {
      if (!ra.strip_phrase || opts[camel(ra.name)]) continue;
      const re = cached(ra, 'strip', () => new RegExp(`[^.!?]*${esc(ra.strip_phrase)}[^.!?]*[.!?]?`, 'i'));
      t = t.replace(re, '').replace(/\s{2,}/g, ' ').trim();
    }
    if (bannedRe().test(t)) return '';
    if (r.reject_words && r.reject_words.length && wordRe(r.reject_words).test(t)) return '';   // e.g. Grandpa is American: no Australian slang
    // Length caps keep the audio snappy (words): the model overshoots the prompt's limits.
    const words = t.split(/\s+/).length;
    if (r.max_words && words > r.max_words) return '';
    return t;
  }

  /** What the voice actually reads. Display text is untouched. */
  function spokenText(characterId, text) {
    const c = registry.get(characterId);
    let t = String(text || '');
    const swap = (s) => {
      const re = cached(s, 'spoken', () => new RegExp(s.whole_word === false ? esc(s.from) : `\\b${esc(s.from)}\\b`, 'gi'));
      t = t.replace(re, () => s.to);
    };
    (globals().spoken_swaps || []).forEach(swap);
    if (c) {
      (c.voice.spoken_swaps || []).forEach(swap);
      for (const p of c.voice.spoken_prefix_words || []) {
        const re = cached(p, 'prefix', () => new RegExp(`\\b(${p.words.map(esc).join('|')})\\b`, 'gi'));
        t = t.replace(re, m => `${p.prefix}${m}`);
      }
    }
    // One request per line; the model mis-voices fragments split at ellipses.
    return t.replace(/\.{2,}|…/g, ',').replace(/,\s*,/g, ',').replace(/\s{2,}/g, ' ').trim();
  }

  const view = (c) => ({ id: c.id, name: c.name, image: c.image, clone: c.voice.clone, speed: c.voice.speed ?? null, prefix: c.voice.prefix || '', key: c.key, short_name: c.short_name });
  /** Live view of the registry shaped like the old CHARACTER_LIST: CHARACTER_LIST[id] -> { id, name, image, clone, speed, prefix }. */
  const CHARACTER_LIST = new Proxy({}, {
    get: (_t, id) => (typeof id === 'string' && registry.get(id) ? view(registry.get(id)) : undefined),
    has: (_t, id) => !!registry.get(id),
    ownKeys: () => registry.list({ all: true }).map(c => c.id),
    getOwnPropertyDescriptor: (_t, id) => (registry.get(id) ? { enumerable: true, configurable: true, value: view(registry.get(id)) } : undefined),
  });

  /** True when this install has everything needed to speak as `characterId`. */
  /** Has a voice that works, whether or not it is switched on. */
  function voiceReady(characterId) {
    const tts = require('../routes/tts');
    const c = registry.get(characterId);
    return !!c && tts.orConfigured() && tts.orCloneAvailable(c.voice.clone);
  }
  function canSpeak(characterId) {
    const c = registry.get(characterId);
    return !!c && c.enabled !== false && voiceReady(characterId);
  }

  function _variant(characterId) {
    const tts = require('../routes/tts');
    const c = CHARACTER_LIST[characterId];
    return { ...tts.OR_DEFAULTS, voice: '', clone: c.clone, speed: c.speed, prefix: c.prefix };
  }

  /**
   * Render (or fetch from cache) one line in the character's voice.
   * @returns {Promise<string>} the clip URL (/uploads/audio/...)
   */
  async function renderLine(characterId, displayText) {
    const tts = require('../routes/tts');
    if (!CHARACTER_LIST[characterId]) throw new Error(`Unknown character ${characterId}`);
    const r = await tts.generateOpenRouterVariant(spokenText(characterId, displayText), _variant(characterId));
    return r.url;
  }
  /** Sync: where a rendered line lives, and whether it is cached yet. */
  function lineUrl(characterId, displayText) {
    return require('../routes/tts').audioUrlOr(spokenText(characterId, displayText), _variant(characterId));
  }
  function lineExists(characterId, displayText) {
    return require('../routes/tts').orAudioExists(spokenText(characterId, displayText), _variant(characterId));
  }

  module.exports = {
    CHARACTER_LIST, cleanLine, spokenText, canSpeak, voiceReady, renderLine, lineUrl, lineExists,
    get BANNED() { return bannedRe(); }, MANATEE,
  };
}

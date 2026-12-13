/**
 * LEGACY COPY of utils/characters.js as it was before Character Studio (2026-12-12). Used only when
 * CHARACTER_REGISTRY=legacy. Do not delete without asking the user; do not edit rules here (edit the registry).
 *
 * The three review characters: who they are, how their lines are cleaned for
 * display, how the SPOKEN text differs from the DISPLAY text, and how a line is
 * turned into a cached clip in that character's cloned voice (OpenRouter).
 *
 * Rules decided with the user (2026-11-07) — see memory project_timber_lakes_persona:
 *  - never "sweetpea" (any character), never "thongs"
 *  - Catcha: "sausage" is always "emotional support sausage"
 *  - Catcha SAYS "juh-raff" for giraffe (comedy); the screen still shows "giraffe"
 *  - Catcha's mangled-saying ending (e.g. "Oh... the Huge... MANATEE!") only ~1 review in 4, invented by the model
 *  - Timber's "done is good enough" is rationed (the caller passes `allowGoodEnough`)
 *  - Alex is spoken "Aria"
 *  - Do not try to engineer pauses/spacing: one request per line, ellipses become commas.
 */

const CHARACTER_LIST = {
  grandpa_choreous: {
    id: 'grandpa_choreous', name: 'Grandpa Choragous', image: '/characters/grandpa.jpg',
    clone: 'grandpa', speed: null, prefix: '',
  },
  timber_lakes: {
    id: 'timber_lakes', name: 'Timber Lakes', image: '/characters/timber-lakes.jpg',
    clone: 'timber', speed: 1.08, prefix: '',
  },
  catcha: {
    id: 'catcha', name: 'Catcha', image: '/characters/catcha.jpg',
    clone: 'catcha', speed: 1.15, prefix: '(excited) ',   // the reference clip is flat; this lifts it
  },
  // Agnes, Duchess of Chonk (2026-11-22): posh cat who speaks LAST and only reacts to what the others said.
  // Rules: docs/character-rules.md. Voice = Fish clone of voice-clones/agnes_chonk.wav (made with ElevenLabs, user-tweaked).
  agnes_chonk: {
    id: 'agnes_chonk', name: 'Agnes, Duchess of Chonk', image: '/characters/agnes-chonk.webp',
    clone: 'agnes', speed: null, prefix: '(haughty)(disdainful) ',
  },
};

const BANNED = /sweet\s*pea|\bthongs?\b|\b(mongrel|bugger|bloody|piss|drongo|bludger|bogan)\b/i;
const MANATEE_RE = /\s*Oh[.,… ]+the huge[.,… ]+manatee!?/i;
const MANATEE = 'Oh... the Huge... MANATEE!';
const GOOD_ENOUGH_RE = /[^.!?]*done is good enough[^.!?]*[.!?]?/i;

/** Display-safe text for one line. Returns '' if it can't be made safe (caller falls back). */
function cleanLine(characterId, text, { allowManatee = false, allowGoodEnough = false } = {}) {
  let t = String(text || '')
    .replace(/[*_`#]/g, '')
    .replace(characterId === 'agnes_chonk' ? /\s*[\[(][a-z ]{3,20}[\])]\s*/gi : /$^/, ' ')   // Agnes: never show delivery tags like [sarcastically]
    .replace(/,?\s*sweet\s*pea\b[,.!?]?/gi, '')
    .replace(/\s{2,}/g, ' ').trim();
  if (characterId === 'catcha') {
    t = t.replace(/\b(?<!support )sausages?\b/gi, m => (m === m.toUpperCase() ? 'EMOTIONAL SUPPORT ' : 'emotional support ') + m);
  }
  if (characterId === 'timber_lakes' && !allowGoodEnough) t = t.replace(GOOD_ENOUGH_RE, '').replace(/\s{2,}/g, ' ').trim();
  if (BANNED.test(t)) return '';
  // Australian slang is Timber's alone; Grandpa is American folksy.
  if (characterId === 'grandpa_choreous' && /\b(mate|beaut|crikey|strewth|arvo|brekky|ripper|reckon)\b/i.test(t)) return '';
  // Length caps keep the audio snappy (words): the model overshoots the prompt's limits.
  const words = t.split(/\s+/).length;
  const cap = { grandpa_choreous: 55, timber_lakes: 50, catcha: 40, agnes_chonk: 45 }[characterId];
  if (cap && words > cap) return '';
  return t;
}

/** What the voice actually reads. Display text is untouched. */
function spokenText(characterId, text) {
  if (characterId === 'catcha') {
    t = t.replace(/giraffe/gi, 'juh-raff');          // comedy: the dog says it wrong on purpose
  }
  if (characterId === 'agnes_chonk') {
    t = t.replace(/\b(darling|dear boy|dear heart|dear thing|poor lamb|poor dear|my poor fellow)\b/gi, m => `(sarcastic) ${m}`);   // user rules: "darling" and "dear boy" are ALWAYS sarcastic
  }
  // One request per line; the model mis-voices fragments split at ellipses.
  return t.replace(/\.{2,}|…/g, ',').replace(/,\s*,/g, ',').replace(/\s{2,}/g, ' ').trim();
}

/** True when this install has everything needed to speak as `characterId`. */
function canSpeak(characterId) {
  const tts = require('../routes/tts');
  const c = CHARACTER_LIST[characterId];
  return !!c && tts.orConfigured() && tts.orCloneAvailable(c.clone);
}

/**
 * Render (or fetch from cache) one line in the character's voice.
 * @returns {Promise<string>} the clip URL (/uploads/audio/...)
 */
async function renderLine(characterId, displayText) {
  const tts = require('../routes/tts');
  const c = CHARACTER_LIST[characterId];
  if (!c) throw new Error(`Unknown character ${characterId}`);
  const v = { ...tts.OR_DEFAULTS, voice: '', clone: c.clone, speed: c.speed, prefix: c.prefix };
  const spoken = spokenText(characterId, displayText);
  const r = await tts.generateOpenRouterVariant(spoken, v);
  return r.url;
}

function _variant(characterId) {
  const tts = require('../routes/tts');
  const c = CHARACTER_LIST[characterId];
  return { ...tts.OR_DEFAULTS, voice: '', clone: c.clone, speed: c.speed, prefix: c.prefix };
}
/** Sync: where a rendered line lives, and whether it is cached yet. */
function lineUrl(characterId, displayText) {
  return require('../routes/tts').audioUrlOr(spokenText(characterId, displayText), _variant(characterId));
}
function lineExists(characterId, displayText) {
  return require('../routes/tts').orAudioExists(spokenText(characterId, displayText), _variant(characterId));
}

module.exports = { CHARACTER_LIST, cleanLine, spokenText, canSpeak, renderLine, lineUrl, lineExists, BANNED, MANATEE };

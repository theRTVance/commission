/**
 * Weekly new submit lines (user, 2026-12-05): 5 new Catcha + 5 new Agnes, added automatically.
 * Checked nightly, runs when 7+ days have passed (so a night with the server off is not lost).
 * Lines go to submit-phrases/submit-generated.json; hand-approved lines stay in catcha-submit.json.
 * Each character's submit audio is kept up to 500 MB, then the oldest GENERATED lines are dropped.
 */
const cron = require('node-cron');
const fs = require('fs');
const path = require('path');
const config = require('../config');
const characters = require('../utils/characters');
const submit = require('../utils/catchaSubmit');

const PER_WEEK = 5;
const CAP_BYTES = 500 * 1024 * 1024;
const WEEK_MS = 7 * 86400_000;
const NAMES = /\b(kena\s*dee|kennedy|aria|ariya)\b/i;     // shared lines: never a child's name
const HARSH = /\b(dullards?|half-?wits?|dim-?wits?|buffoons?|buffoonery|troglodytes?|nincompoops?|ignoramus(?:es)?|simpletons?|vacuous|bovine|fatuous|benighted|philistines?|idiots?|fools?|stupid|dummy|moron(?:ic|s)?|lazy|useless|ugly|hate)\b/i;

const WHO = {
  catcha: 'CATCHA, a goofy, food-obsessed, melodramatic blue heeler dog. First person, simple words, one or two words in CAPITALS. If he mentions sausage it is always "emotional support sausage". Never the words bravo, opera, aria or madonna.',
  agnes_chonk: 'AGNES, DUCHESS OF CHONK, a very posh, haughty British house cat with a tiara, a mansion and a servant who has a servant. Dry and funny, never cruel, never insults the child. Every line uses the word "darling" exactly once, sarcastically, and not as the first word. Never begin with "Sigh" or "Oh".',
};

/** A usable display line, or '' when it breaks a rule. */
function accept(character, raw) {
  const t = characters.cleanLine(character, String(raw || '').trim());
  if (!t || NAMES.test(t) || HARSH.test(t) || t.split(/\s+/).length > 30) return '';
  if (character === 'catcha' && /\b(bravo|opera|madonna)\b/i.test(t)) return '';
  if (character === 'agnes_chonk' && ((t.match(/\bdarling\b/gi) || []).length !== 1 || /^(darling|sigh|oh)\b/i.test(t))) return '';
  return t;
}

async function askModel(character, existing) {
  const aiProvider = require('../utils/aiProvider');
  const raw = await aiProvider.complete('AI_REVIEW', { maxTokens: 6000, effort: 'low', content: [{ type: 'text', text:
`Write ${PER_WEEK * 2} NEW short lines for ${WHO[character]}
Each is spoken the moment a child (age 8-13) presses "submit" on a finished chore. Nothing has been checked yet, so never say the chore passed, failed or looks good. No child's name. 30 words or fewer. Kid-safe: no alcohol, swearing or name-calling. Never the word "sweetpea". Each line needs its own joke and shape.
Do not repeat or lightly reword any of these:
${existing.slice(-80).map(t => '- ' + t).join('\n')}
Return ONLY a JSON array of strings.` }] });
  return JSON.parse(raw.match(/\[[\s\S]*\]/)[0]);
}

/** Add up to PER_WEEK accepted lines per character to the generated file. */
async function generateBatch({ ask = askModel, now = Date.now() } = {}) {
  const data = submit.loadGenerated();
  const added = {};
  for (const character of Object.keys(WHO)) {
    const list = data[character] || (data[character] = []);
    const have = submit.allLines().filter(l => l.character === character).map(l => l.text);
    const seen = new Set(have.map(t => t.toLowerCase()));
    added[character] = [];
    for (let attempt = 0; attempt < 3 && added[character].length < PER_WEEK; attempt++) {
      try {
        for (const raw of await ask(character, [...have, ...added[character]])) {
          const t = accept(character, raw);
          if (!t || seen.has(t.toLowerCase()) || added[character].length >= PER_WEEK) continue;
          seen.add(t.toLowerCase()); added[character].push(t);
        }
      } catch (e) { console.error(`[submit-lines] ${character}:`, e.message); }
    }
    list.push(...added[character].map(text => ({ text, added: new Date(now).toISOString() })));
  }
  if (Object.values(added).some(a => a.length)) data.lastRun = now;
  submit.saveGenerated(data);
  return added;
}

const clipSize = (character, text) => {
  try { return fs.statSync(path.join(config.AUDIO_DIR, path.basename(characters.lineUrl(character, text)))).size; }
  catch { return 0; }
};

/** Over the cap: drop the oldest generated lines (and their clips) until the character fits. */
function prune({ size = clipSize, cap = CAP_BYTES } = {}) {
  const data = submit.loadGenerated();
  for (const character of Object.keys(WHO)) {
    let total = submit.allLines().filter(l => l.character === character).reduce((n, l) => n + size(character, l.text), 0);
    const list = data[character] || [];
    while (total > cap && list.length) {
      const { text } = list.shift();
      total -= size(character, text);
      try { fs.unlinkSync(path.join(config.AUDIO_DIR, path.basename(characters.lineUrl(character, text)))); } catch {}
    }
  }
  submit.saveGenerated(data);
}

async function renderMissing() {
  for (const { character, text } of submit.allLines()) {
    if (characters.lineExists(character, text) || !characters.canSpeak(character)) continue;
    try { await characters.renderLine(character, text); }
    catch (e) { console.error('[submit-lines] render failed, will retry tomorrow:', e.message); }
  }
}

async function tick() {
  const last = submit.loadGenerated().lastRun || 0;
  // an hour of slack so "7 days later at the same time" counts
  if (Date.now() - last >= WEEK_MS - 3600_000) {
    const added = await generateBatch();
    console.log(`[submit-lines] added ${added.catcha.length} Catcha, ${added.agnes_chonk.length} Agnes`);
  }
  await renderMissing();
  prune();
}

cron.schedule('20 3 * * *', () => tick().catch(e => console.error('[submit-lines]', e.message)));

module.exports = { accept, generateBatch, prune, renderMissing, tick };

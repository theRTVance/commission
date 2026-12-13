/**
 * The "Prove it" button: runs about 10 sample lines for ONE saved character through the SAME code the real app uses
 * (review, co-star, closer, chore announcer, chore comment, submit lines), speaks each in the character's cloned voice, and
 * flags anything that breaks a rule. It writes nothing to the chores, notes or notifications: it only talks to the AI and the
 * voice service (and the voice usage counter).
 *
 * It tests the SAVED character, not a draft on screen: a draft placed in the live registry could be heard by a real child's
 * review while the test runs. The screen saves first (every save keeps a revision), then tests.
 */
const crypto = require('crypto');
const registry = require('./characterRegistry');

const SAMPLES = 10;

// Canned situations. Verdict + reason stand in for the photo check, so no photo is needed.
const REVIEWS = [
  { taskName: 'Wash the dishes', verdict: 'done', reason: 'The sink is empty and every dish is in the rack, dry and tidy.' },
  { taskName: 'Clean your room', verdict: 'partial', reason: 'The bed is made and the floor is clear, but clothes are still piled on the chair.' },
  { taskName: 'Take out the trash', verdict: 'not_done', reason: 'The bin by the door is still full and no bag has been replaced.' },
  { taskName: 'Water the plants', verdict: 'unsure', reason: 'The photo is very dark and blurry, so nothing in it can be made out.' },
  { taskName: 'Vacuum the living room', verdict: 'done', reason: 'The carpet shows fresh vacuum lines and nothing is left on the floor.' },
];
const OTHERS = [
  [{ name: 'Grandpa Choragous', text: 'That is done properly, well done.' }, { name: 'Timber Lakes', text: 'Good enough for me, mate.' }, { name: 'Catcha', text: 'I SAW a sausage! Where is the sausage?' }],
  [{ name: 'Grandpa Choragous', text: 'Not quite finished, I am afraid.' }, { name: 'Catcha', text: 'The cat is on the sofa and I am NOT happy.' }],
];
const CHORES = ['Wash the dishes', 'Feed the dog', 'Take out the trash', 'Clean your room'];

const jobs = new Map();
const newId = () => crypto.randomBytes(6).toString('hex');
const words = (t) => String(t || '').trim().split(/\s+/).filter(Boolean).length;

/** Plain-language problems with a finished line. Empty = clean. */
function flagsFor(c, text) {
  const flags = [];
  const g = registry.globalSettings();
  const k = g.kid_safety || {};
  if (!text) return ['no line came back'];
  if (words(text) > (c.rules.max_words || 999)) flags.push(`too long (${words(text)} words, limit ${c.rules.max_words})`);
  if (k.legacy_reject_pattern && new RegExp(k.legacy_reject_pattern, 'i').test(text)) flags.push('uses a word that is never allowed');
  for (const w of k.reject_words || []) if (new RegExp(`\\b${w}\\b`, 'i').test(text)) flags.push(`uses a never-allowed word: ${w}`);
  for (const n of g.blocked_names || []) if (new RegExp(`\\b${n.replace(/ /g, '\\s*')}\\b`, 'i').test(text)) flags.push('mentions a blocked name');
  for (const w of c.rules.reject_words || []) if (new RegExp(`\\b${w}\\b`, 'i').test(text)) flags.push(`uses a word this character must not say: ${w}`);
  const must = c.functions.closer && c.functions.closer.required_word;
  if (must && !new RegExp(`\\b${must}\\b`, 'i').test(text)) flags.push(`is missing the required word "${must}"`);
  return flags;
}

/** The situations to run for a character, one list per job it has switched on. */
function scenariosFor(c) {
  const ai = require('./aiReview');
  const by = {};
  const f = c.functions || {};

  if (f.reviewer || f.costar) {
    // the cast for the test: this character, whoever it needs, and (for a co-star) one reviewer so the review can run
    const ids = new Set([c.id, ...((f.costar && f.costar.needs) || [])]);
    if (!f.reviewer) { const rv = registry.withFunction('reviewer')[0]; if (rv) ids.add(rv.id); }
    by[f.reviewer ? 'reviewer' : 'costar'] = REVIEWS.map(r => ({
      input: `${r.taskName} (${r.verdict})`,
      run: async () => {
        const lines = await ai.composeScript({ ...r, childName: 'Sam', allowed: ids, include: [...ids] }, {});
        const mine = lines.find(l => l.speaker === c.id);
        if (!mine) throw new Error('the character was not in the review that came back');
        return mine.text;
      },
    }));
  }
  if (f.closer) {
    by.closer = OTHERS.map(others => ({
      input: `reacting to ${others.map(o => o.name).join(', ')}`,
      run: async () => {
        const text = await ai.composeCloser(c, { others, verdict: 'done', reason: 'All clean.', childName: 'Sam' });
        if (!text) throw new Error('no usable line came back after several tries');
        return text;
      },
    }));
  }
  if (f.commenter) {
    by.commenter = CHORES.map(task => ({
      input: `comment on "${task}"`,
      run: async () => {
        const text = await ai.characterChoreComment(c.id, task, f.commenter.default_giver || 'a parent');
        if (!text) throw new Error('no usable line came back');
        return text;
      },
    }));
  }
  if (f.announcer) {
    const { buildChoreTtsScript } = require('./choreSpeech');
    by.announcer = CHORES.map(task => ({
      input: `read out "${task}"`,
      run: async () => buildChoreTtsScript({ taskName: task, assignedName: 'Sam', dueDate: null, isPaid: false, prerequisiteNames: [] }),
      audioOnly: true,
    }));
  }
  if (f.submit_lines) {
    const weekly = require('../jobs/weeklySubmitLines');
    let pool = null;
    const lines = async () => {
      if (pool) return pool;
      const raw = await weekly.askModel(c.id, []);
      pool = raw.map(t => weekly.accept(c.id, t)).filter(Boolean);
      if (!pool.length) throw new Error('none of the lines the AI wrote were acceptable under the rules');
      return pool;
    };
    by.submit_lines = [0, 1, 2].map(i => ({
      input: `line spoken when a child presses Submit (#${i + 1})`,
      run: async () => { const l = await lines(); return l[i % l.length]; },
    }));
  }
  return by;
}

/** Spread ~SAMPLES situations across the jobs the character has on, so each job is exercised. */
function plan(by, n = SAMPLES) {
  const kinds = Object.keys(by);
  const out = [];
  const used = Object.fromEntries(kinds.map(k => [k, 0]));
  while (out.length < n && kinds.length) {
    let progressed = false;
    for (const k of kinds) {
      if (out.length >= n) break;
      const list = by[k];
      out.push({ job: k, ...list[used[k] % list.length] });
      used[k]++; progressed = true;
    }
    if (!progressed) break;
  }
  return out;
}

/**
 * Run the proof for one saved character.
 * @param {string} characterId
 * @param {{ onSample?: (s:object)=>void, render?: boolean, count?: number }} [opts] render:false skips the voice (tests)
 * @returns {Promise<{ samples: object[], clean: number, failed: number }>}
 */
async function runSamples(characterId, { onSample = () => {}, render = true, count = SAMPLES } = {}) {
  const characters = require('./characters');
  const c = registry.get(characterId);
  if (!c) throw new Error('Character not found');
  const by = scenariosFor(c);
  if (!Object.keys(by).length) throw new Error('Turn on at least one job for this character first (the Jobs section)');
  const list = plan(by, count);
  const samples = [];
  for (let i = 0; i < list.length; i++) {
    const s = { n: i + 1, job: list[i].job, input: list[i].input, text: null, audio_url: null, flags: [], ok: false };
    try {
      s.text = characters.cleanLine(c.id, await list[i].run()) || null;
      if (!s.text) s.flags.push('the line was rejected by this character\'s own rules');
      else s.flags.push(...flagsFor(c, s.text));
      if (s.text && render) {
        if (!characters.voiceReady(c.id)) s.flags.push('no audio: the voice is not ready (check the clip and the voice service key)');
        else {
          try { s.audio_url = await characters.renderLine(c.id, s.text); }
          catch (e) { s.flags.push(`no audio: ${String(e.message).slice(0, 120)}`); }
        }
      }
      s.ok = !!s.text && s.flags.length === 0;
    } catch (e) {
      s.flags.push(String(e.message).slice(0, 200));
    }
    samples.push(s);
    onSample(s);
  }
  const clean = samples.filter(s => s.ok).length;
  return { samples, clean, failed: samples.length - clean };
}

// ── HTTP side: start a run in the background, poll for the samples as they arrive ──
function start(req, res) {
  const c = registry.get(req.params.id);
  if (!c) return res.status(404).json({ error: 'Character not found' });
  for (const [id, j] of jobs) if (Date.now() - j.started > 3600_000) jobs.delete(id);
  if ([...jobs.values()].some(j => j.character === c.id && j.status === 'running')) return res.status(409).json({ error: 'A test for this character is already running' });
  const job = { id: newId(), character: c.id, status: 'running', started: Date.now(), samples: [], clean: 0, failed: 0, error: null, total: SAMPLES };
  jobs.set(job.id, job);
  runSamples(c.id, { onSample: (s) => job.samples.push(s) })
    .then(r => { job.clean = r.clean; job.failed = r.failed; job.status = 'done'; })
    .catch(e => { job.error = e.message; job.status = 'error'; });
  res.status(202).json({ job_id: job.id });
}
function status(req, res) {
  const j = jobs.get(req.params.jobId);
  if (!j) return res.status(404).json({ error: 'No such test run' });
  res.json(j);
}

module.exports = { runSamples, scenariosFor, plan, flagsFor, start, status, SAMPLES };

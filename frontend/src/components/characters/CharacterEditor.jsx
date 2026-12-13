import { useRef, useState } from 'react';
import { api } from '../../utils/api';
import TestRunPanel from './TestRunPanel';
import EMPTY_JOB from './starters.json';

const JOBS = {
  reviewer:     { title: 'Checks the photo', help: 'Gives the verdict when a child sends a photo of finished work.' },
  costar:       { title: 'Joins the review', help: 'Adds a line to someone else\'s review (like a pet reacting).' },
  closer:       { title: 'Has the last word', help: 'Speaks last in every review, reacting to the others.' },
  announcer:    { title: 'Reads chores out', help: 'Is the voice that announces chores and reads notes.' },
  commenter:    { title: 'Comments on chores', help: 'Adds a short comment when a chore is created.' },
  submit_lines: { title: 'Line when Submit is pressed', help: 'A pool of short lines, refreshed weekly, spoken when a child presses Submit.' },
};
const LABELS = {
  block: 'What this character says / how they act', must_mention: 'Must mention', intro: 'Short introduction line',
  prompt: 'Instructions for the AI', message: 'Message template', special_prompt: 'Instructions for special chores',
  special_when_contains_all: 'Special chore when its name has all of these words', max_words: 'Longest line (words)',
  special_max_words: 'Longest special line (words)', tokens: 'Thinking budget', default_giver: 'Name used when no one assigned it',
  comments_on_assigner: 'Comments on chores assigned by', needs: 'Only joins when these characters are also in the review',
  per_week: 'New lines per week', hand_key: 'File name for the line pool', who: 'Who the lines are written as',
  forbid_words: 'Words never used', forbid_first_words: 'Never start a line with', require_word_once: 'Word that must appear exactly once',
  default: 'Is the default voice', assigns_ai_chores: 'Appears as the one who assigned AI-made chores', assign_order: 'Order in the assigning rotation',
  reads_notes: 'Reads chore notes aloud', giver_text: 'How they introduce who gave the chore', tries: 'Tries before giving up', recent_lines: 'Recent lines remembered',
  required_word: 'Required word', prefix: 'Delivery hint (prefix)', name: 'Name',
};
const box = { background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: 8, padding: '.7rem', marginBottom: '.8rem' };
const h = { fontWeight: 700, marginBottom: '.15rem' };
const help = { fontSize: '.8rem', color: 'var(--text2)', marginBottom: '.5rem' };

function Field({ k, value, onChange }) {
  const label = LABELS[k] || k;
  if (typeof value === 'boolean') return (
    <label style={{ display: 'flex', gap: '.5rem', alignItems: 'center', margin: '.3rem 0' }}>
      <input type="checkbox" checked={value} onChange={e => onChange(e.target.checked)} /> {label}
    </label>);
  if (typeof value === 'number') return (
    <div className="form-group" style={{ margin: '.3rem 0' }}><label className="form-label">{label}</label>
      <input className="form-input" type="number" value={value} onChange={e => onChange(Number(e.target.value))} /></div>);
  if (Array.isArray(value) && value.every(v => typeof v === 'string')) return (
    <div className="form-group" style={{ margin: '.3rem 0' }}><label className="form-label">{label} (separate with commas)</label>
      <input className="form-input" defaultValue={value.join(', ')} onBlur={e => onChange(e.target.value.split(',').map(x => x.trim()).filter(Boolean))} /></div>);
  if (typeof value === 'string') return (
    <div className="form-group" style={{ margin: '.3rem 0' }}><label className="form-label">{label}</label>
      {value.length > 70 || value.includes('\n')
        ? <textarea className="form-textarea" rows={Math.min(14, Math.max(3, value.split('\n').length + 1))} value={value} onChange={e => onChange(e.target.value)} />
        : <input className="form-input" value={value} onChange={e => onChange(e.target.value)} />}
    </div>);
  return null;   // anything more complex (picks, triggers, rations) is kept as it is, edited in the file seeds
}

export default function CharacterEditor({ initial, canEdit, onSaved, onDeleted, onClose }) {
  const [c, setC] = useState(() => JSON.parse(JSON.stringify(initial)));
  const [dirty, setDirty] = useState(false);
  const [msg, setMsg] = useState({ text: '', bad: false });
  const [busy, setBusy] = useState(false);
  const stash = useRef({});
  const clip = useRef(); const pic = useRef(); const transcript = useRef();

  const edit = (fn) => { setC(prev => { const n = JSON.parse(JSON.stringify(prev)); fn(n); return n; }); setDirty(true); };
  const say = (text, bad = false) => setMsg({ text, bad });

  async function save() {
    setBusy(true); say('');
    try { const r = await api.put(`/characters/${c.id}`, c); setC(r.character); setDirty(false); say('Saved. A copy of the old version is kept, so you can go back.'); onSaved?.(r.character); }
    catch (e) { say(e.message, true); }
    setBusy(false);
  }
  async function upload(kind) {
    const f = (kind === 'voice' ? clip : pic).current?.files?.[0];
    if (!f) return say('Choose a file first.', true);
    const fd = new FormData();
    if (kind === 'voice') { fd.append('clip', f); fd.append('transcript', transcript.current.value); } else fd.append('image', f);
    setBusy(true); say('');
    try {
      await api.upload(`/characters/${c.id}/${kind}`, fd);
      const r = await api.get(`/characters/${c.id}`); setC(r.character); say(kind === 'voice' ? 'Voice clip saved.' : 'Picture saved.'); onSaved?.(r.character);
    } catch (e) { say(e.message, true); }
    setBusy(false);
  }
  async function remove() {
    if (!window.confirm(`Delete ${c.name}? This cannot be undone.`)) return;
    try { await api.delete(`/characters/${c.id}`); onDeleted?.(c.id); } catch (e) { say(e.message, true); }
  }
  async function reset() {
    if (!window.confirm(`Put ${c.name} back exactly as it came with the app?`)) return;
    try { const r = await api.post(`/characters/${c.id}/reset`, {}); setC(r.character); setDirty(false); say('Back to the original.'); onSaved?.(r.character); }
    catch (e) { say(e.message, true); }
  }
  async function history() {
    try {
      const revs = await api.get(`/characters/${c.id}/revisions`);
      if (!revs.length) return say('No earlier versions yet.');
      const pick = window.prompt('Earlier versions:\n' + revs.map((r, i) => `${i + 1}. ${new Date(r.saved_at).toLocaleString()}`).join('\n') + '\n\nType the number to go back to:');
      const r = revs[Number(pick) - 1]; if (!r) return;
      const out = await api.post(`/characters/${c.id}/revert`, { revision_id: r.id }); setC(out.character); setDirty(false); say('Went back.'); onSaved?.(out.character);
    } catch (e) { say(e.message, true); }
  }
  function toggleJob(k, on) {
    edit(n => {
      if (on) n.functions[k] = stash.current[k] || JSON.parse(JSON.stringify(EMPTY_JOB[k]));
      else { stash.current[k] = n.functions[k]; delete n.functions[k]; }
    });
  }

  const dis = !canEdit;
  return (
    <div className="card" style={{ marginTop: '.5rem' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '.6rem', marginBottom: '.6rem' }}>
        <div style={{ fontWeight: 800, fontSize: '1.05rem', flex: 1 }}>{c.name}{c.builtin ? ' · came with the app' : ''}</div>
        <button className="btn btn-sm btn-ghost" onClick={onClose}>✕ Close</button>
      </div>

      {/* 1. Picture */}
      <div style={box}>
        <div style={h}>Picture</div>
        <div style={help}>Shown on chores this character reads or assigns.</div>
        {c.image && <img src={c.image} alt="" style={{ width: 72, height: 72, borderRadius: 12, objectFit: 'cover', marginBottom: '.4rem' }} />}
        {canEdit && <div style={{ display: 'flex', gap: '.5rem', flexWrap: 'wrap' }}>
          <input ref={pic} type="file" accept="image/*" />
          <button className="btn btn-sm btn-secondary" disabled={busy} onClick={() => upload('image')}>Upload picture</button>
        </div>}
      </div>

      {/* 2. Voice */}
      <div style={box}>
        <div style={h}>Voice</div>
        <div style={help}>
          A clear 3 to 30 second recording of ONE person speaking, plus exactly what they say. The app copies that voice.
          {c.voice?.file ? ` Current clip: ${c.voice.file}.` : ' No clip yet: this character cannot speak until you add one.'}
        </div>
        {canEdit && <>
          <input ref={clip} type="file" accept="audio/*" />
          <div className="form-group" style={{ margin: '.4rem 0' }}><label className="form-label">What is said in the clip</label>
            <textarea ref={transcript} className="form-textarea" rows={2} /></div>
          <button className="btn btn-sm btn-secondary" disabled={busy} onClick={() => upload('voice')}>Upload voice clip</button>
        </>}
        <Field k="prefix" value={c.voice?.prefix || ''} onChange={v => edit(n => { n.voice.prefix = v; })} />
        <div style={help}>The prefix is a delivery hint put in front of every line, like (haughty). Leave blank for none.</div>
        <div className="form-group" style={{ margin: '.3rem 0' }}><label className="form-label">Speed (blank = normal)</label>
          <input className="form-input" type="number" step="0.05" disabled={dis} value={c.voice?.speed ?? ''}
            onChange={e => edit(n => { n.voice.speed = e.target.value === '' ? null : Number(e.target.value); })} /></div>
      </div>

      {/* 3. Who they are */}
      <div style={box}>
        <div style={h}>Who they are</div>
        <Field k="name" value={c.name} onChange={v => edit(n => { n.name = v; })} />
        <div className="form-group" style={{ margin: '.3rem 0' }}><label className="form-label">One-line description</label>
          <input className="form-input" disabled={dis} value={c.blurb || ''} onChange={e => edit(n => { n.blurb = e.target.value; })} /></div>
        <label style={{ display: 'flex', gap: '.5rem', alignItems: 'center', margin: '.4rem 0' }}>
          <input type="checkbox" disabled={dis} checked={c.enabled !== false} onChange={e => edit(n => { n.enabled = e.target.checked; })} /> Switched on
        </label>
        {c.enabled === false && <div style={help}>Switched off, so no child hears it. Add a voice, save, run the test, then switch it on.</div>}
      </div>

      {/* 4. Rules */}
      <div style={box}>
        <div style={h}>Rules</div>
        <div style={help}>Every line this character writes is checked against these. Lines that break them are thrown away and re-tried.</div>
        <Field k="max_words" value={c.rules?.max_words ?? 40} onChange={v => edit(n => { n.rules.max_words = v; })} />
        <Field k="forbid_words" value={c.rules?.reject_words || []} onChange={v => edit(n => { n.rules.reject_words = v; })} />
        <div style={help}>The list above is words this character must never say (the app also has a built-in list for everyone).</div>
      </div>

      {/* 5. Jobs */}
      <div style={box}>
        <div style={h}>Jobs</div>
        <div style={help}>Switch on what this character does. Each job shows its own settings.</div>
        {Object.keys(JOBS).map(k => {
          const on = !!c.functions?.[k];
          return (
            <div key={k} style={{ borderTop: '1px solid var(--border)', padding: '.5rem 0' }}>
              <label style={{ display: 'flex', gap: '.5rem', alignItems: 'center', fontWeight: 600 }}>
                <input type="checkbox" disabled={dis} checked={on} onChange={e => toggleJob(k, e.target.checked)} /> {JOBS[k].title}
              </label>
              <div style={help}>{JOBS[k].help}</div>
              {on && Object.entries(c.functions[k]).filter(([f]) => !f.startsWith('legacy_')).map(([f, v]) => (
                <Field key={f} k={f} value={v} onChange={nv => edit(n => { n.functions[k][f] = nv; })} />
              ))}
            </div>
          );
        })}
      </div>

      {msg.text && <div style={{ color: msg.bad ? 'var(--danger)' : 'var(--success)', fontSize: '.88rem', margin: '.4rem 0' }}>{msg.text}</div>}
      {canEdit && (
        <div style={{ display: 'flex', gap: '.5rem', flexWrap: 'wrap', marginBottom: '.8rem' }}>
          <button className="btn btn-primary" disabled={busy || !dirty} onClick={save}>{busy ? '…' : 'Save'}</button>
          <button className="btn btn-secondary" onClick={history}>Earlier versions</button>
          {c.builtin ? <button className="btn btn-secondary" onClick={reset}>Put back the original</button>
                     : <button className="btn btn-danger" onClick={remove}>Delete</button>}
        </div>
      )}

      {/* 6. Test */}
      {canEdit && <div style={box}><div style={h}>Try it</div><TestRunPanel characterId={c.id} dirty={dirty} /></div>}
    </div>
  );
}

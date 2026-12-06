import React, { useEffect, useState } from 'react';
import { api, imageUrl } from '../../utils/api';

/** Pick up to 3 approved proof photos the AI should treat as "this is what done looks like". Saves per tap. */
export default function CompletedExamples({ choreId }) {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const url = `/chores/${choreId}/examples`;

  useEffect(() => { api.get(url).then(setData).catch(e => setMsg(e.message || 'Could not load examples')); }, [url]);

  async function save(keep, add) {
    setBusy(true); setMsg('');
    try { setData(await api.put(url, { keep, add })); }
    catch (e) { setMsg(e.message || 'Could not save'); }
    finally { setBusy(false); }
  }
  if (!data) return <div style={{ fontSize:'.8rem', color:'var(--text2)', marginTop:'.75rem' }}>{msg || 'Loading examples…'}</div>;

  const ids = data.selected.map(s => s.id);
  const full = ids.length >= data.max;
  const thumb = (key, path, on, onClick) => (
    <button key={key} type="button" disabled={busy} onClick={onClick}
      style={{ padding:0, width:84, height:84, flexShrink:0, position:'relative', borderRadius:8, overflow:'hidden',
               border: on ? '3px solid var(--success)' : '1px solid var(--border)', background:'var(--surface2)', cursor:'pointer' }}>
      <img src={`${imageUrl(path)}?w=300`} alt="" loading="lazy" style={{ width:'100%', height:'100%', objectFit:'cover' }} />
      {on && <span style={{ position:'absolute', top:2, right:4 }}>✅</span>}
    </button>
  );

  return (
    <div style={{ marginTop:'.75rem' }}>
      <div style={{ fontWeight:600, fontSize:'.9rem' }}>✨ Completed examples ({ids.length}/{data.max})</div>
      <div style={{ fontSize:'.78rem', color:'var(--text2)', marginBottom:'.4rem' }}>
        The AI compares new photos to these. Tap to add or remove. Saved right away, for the whole series.
      </div>
      {data.selected.length + data.candidates.length === 0 ? (
        <div style={{ fontSize:'.8rem', color:'var(--text3)' }}>No approved photos for this chore yet.</div>
      ) : (
        <div style={{ display:'flex', flexWrap:'wrap', gap:'.4rem', maxHeight:272, overflowY:'auto' }}>
          {data.selected.map(s => thumb(`s${s.id}`, s.image_path, true, () => save(ids.filter(i => i !== s.id), [])))}
          {data.candidates.map(c => thumb(c.image_id, c.image_path, false,
            () => full ? setMsg(`Remove one first (${data.max} max)`) : save(ids, [c.image_id])))}
        </div>
      )}
      {msg && <div className="form-error">⚠️ {msg}</div>}
    </div>
  );
}

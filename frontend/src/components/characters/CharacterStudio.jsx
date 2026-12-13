import { useEffect, useState } from 'react';
import { api } from '../../utils/api';
import AccessGrid from './AccessGrid';
import CharacterEditor from './CharacterEditor';

/** Settings -> Characters. Parents can see who hears whom; admins can build and edit characters. */
export default function CharacterStudio({ user }) {
  const isAdmin = user.role === 'admin';
  const [open, setOpen] = useState(false);
  const [list, setList] = useState([]);
  const [editing, setEditing] = useState(null);
  const [err, setErr] = useState('');
  const [adding, setAdding] = useState(null);

  const reload = () => api.get('/characters').then(setList).catch(e => setErr(e.message));
  useEffect(() => { if (open) reload(); }, [open]);

  async function edit(id) {
    setErr('');
    if (!isAdmin) return;
    try { setEditing((await api.get(`/characters/${id}`)).character); } catch (e) { setErr(e.message); }
  }
  async function create() {
    setErr('');
    try {
      const r = await api.post('/characters', { duplicate_of: adding.from, id: adding.id.trim(), name: adding.name.trim() });
      setAdding(null); await reload(); setEditing(r.character);
    } catch (e) { setErr(e.message); }
  }

  return (
    <div className="card" style={{ marginBottom: '1rem' }}>
      <div onClick={() => setOpen(!open)} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', userSelect: 'none' }}>
        <div style={{ fontWeight: 700 }}>🎭 Characters</div>
        <span style={{ transition: 'transform .2s', transform: open ? 'rotate(180deg)' : 'none' }}>▼</span>
      </div>
      {open && (
        <div style={{ marginTop: '.75rem' }}>
          <div style={{ fontSize: '.85rem', color: 'var(--text2)', marginBottom: '.6rem' }}>
            The voices kids hear. {isAdmin ? 'Open one to change how it talks, its voice and what it does, or add your own.' : 'Choose below who hears which character.'}
          </div>
          {err && <div style={{ color: 'var(--danger)', fontSize: '.85rem', marginBottom: '.4rem' }}>{err}</div>}

          {!editing && <div style={{ display: 'flex', flexDirection: 'column', gap: '.4rem', marginBottom: '.8rem' }}>
            {list.map(c => (
              <div key={c.id} onClick={() => edit(c.id)} style={{ display: 'flex', alignItems: 'center', gap: '.6rem', background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: 8, padding: '.5rem .6rem', cursor: isAdmin ? 'pointer' : 'default', opacity: c.enabled ? 1 : .55 }}>
                {c.image ? <img src={c.image} alt="" style={{ width: 40, height: 40, borderRadius: 10, objectFit: 'cover' }} /> : <div style={{ width: 40, height: 40 }} />}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 600 }}>{c.name}{!c.enabled && ' (off)'}</div>
                  <div style={{ fontSize: '.75rem', color: 'var(--text3)' }}>{c.blurb}</div>
                </div>
                {!c.voice_ready && <span title="No voice clip yet" style={{ fontSize: '.75rem', color: 'var(--warning)' }}>no voice</span>}
              </div>
            ))}
            {isAdmin && !adding && <button className="btn btn-secondary" onClick={() => setAdding({ from: list[0]?.id, id: '', name: '' })}>＋ Add a character</button>}
            {adding && (
              <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '.6rem' }}>
                <div style={{ fontSize: '.82rem', color: 'var(--text2)', marginBottom: '.4rem' }}>
                  A new character starts as a copy of an existing one, so every setting is filled in. Then you change it to be yours and add its voice clip.
                </div>
                <div className="form-group"><label className="form-label">Start from</label>
                  <select className="form-select" value={adding.from} onChange={e => setAdding({ ...adding, from: e.target.value })}>
                    {list.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select></div>
                <div className="form-group"><label className="form-label">Name</label>
                  <input className="form-input" value={adding.name} onChange={e => setAdding({ ...adding, name: e.target.value })} /></div>
                <div className="form-group"><label className="form-label">Short id (lowercase letters, numbers, underscores)</label>
                  <input className="form-input" value={adding.id} onChange={e => setAdding({ ...adding, id: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '') })} /></div>
                <div style={{ display: 'flex', gap: '.5rem', marginTop: '.5rem' }}>
                  <button className="btn btn-primary" disabled={!adding.id || !adding.name} onClick={create}>Create</button>
                  <button className="btn btn-ghost" onClick={() => setAdding(null)}>Cancel</button>
                </div>
              </div>
            )}
          </div>}

          {editing && <CharacterEditor key={editing.id} initial={editing} canEdit={isAdmin}
            onSaved={reload} onDeleted={() => { setEditing(null); reload(); }} onClose={() => { setEditing(null); reload(); }} />}

          <div style={{ fontWeight: 700, margin: '.8rem 0 .3rem' }}>Who hears whom</div>
          <AccessGrid canEdit={isAdmin} />
        </div>
      )}
    </div>
  );
}

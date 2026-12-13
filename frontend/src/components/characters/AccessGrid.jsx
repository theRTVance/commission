import { useEffect, useState } from 'react';
import { api } from '../../utils/api';

/** Who hears whom: one row per child, one switch per character. Parents can look; only the admin can change it. */
export default function AccessGrid({ canEdit }) {
  const [grid, setGrid] = useState(null);
  const [msg, setMsg] = useState('');

  useEffect(() => { api.get('/characters/access').then(setGrid).catch(e => setMsg(e.message)); }, []);

  async function flip(characterId, userId, enabled) {
    setMsg('');
    try { setGrid(await api.put('/characters/access', { character_id: characterId, user_id: userId, enabled })); }
    catch (e) { setMsg(e.message); }
  }

  if (!grid) return msg ? <div style={{ color: 'var(--danger)', fontSize: '.85rem' }}>{msg}</div> : null;
  const chars = grid.characters || [];
  const users = grid.users || [];
  const on = (cid, uid) => grid.cells?.[cid]?.[uid] !== false;

  return (
    <div>
      <div style={{ fontSize: '.85rem', color: 'var(--text2)', marginBottom: '.5rem' }}>
        Pick which characters each child hears. A child always keeps at least one character who reviews their work.
        {!canEdit && ' (Only an admin can change this.)'}
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: '.85rem' }}>
          <thead>
            <tr>
              <th style={{ textAlign: 'left', padding: '.3rem' }}></th>
              {chars.map(c => <th key={c.id} style={{ padding: '.3rem', fontWeight: 600 }}>{c.name.split(/[ ,]/)[0]}</th>)}
            </tr>
          </thead>
          <tbody>
            {users.map(u => (
              <tr key={u.id} style={{ borderTop: '1px solid var(--border)' }}>
                <td style={{ padding: '.4rem .3rem', fontWeight: 600 }}>{u.name}</td>
                {chars.map(c => (
                  <td key={c.id} style={{ textAlign: 'center', padding: '.3rem' }}>
                    <input type="checkbox" checked={on(c.id, u.id)} disabled={!canEdit || c.enabled === false}
                      aria-label={`${u.name} hears ${c.name}`}
                      onChange={e => flip(c.id, u.id, e.target.checked)} style={{ width: 20, height: 20 }} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {msg && <div style={{ color: 'var(--danger)', fontSize: '.85rem', marginTop: '.4rem' }}>{msg}</div>}
    </div>
  );
}

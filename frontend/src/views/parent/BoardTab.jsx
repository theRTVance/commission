import { useEffect, useState, useCallback } from 'react';
import { api } from '../../utils/api';
import { useAuth } from '../../hooks/useAuth';

// Bounty Board (2026-12-25). Everyone sees the open bounties. A child taps Claim: first one wins and gets their own
// normal chore (marked 💰 Bounty). Parents/admin also get the builder and can cancel an open bounty.
const money = n => `₢${Number(n || 0).toFixed(2)}`;
const BLANK = { task_name: '', notes: '', amount: '', days_to_finish: 1, require_proof: true };

function Builder({ onDone }) {
  const [f, setF] = useState(BLANK);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k, v) => setF(p => ({ ...p, [k]: v }));
  async function save() {
    setErr('');
    if (!f.task_name.trim()) return setErr('Give the bounty a name');
    if (!(Number(f.amount) > 0)) return setErr('Set how much it pays');
    setBusy(true);
    try {
      await api.post('/bounties', { ...f, amount: Number(f.amount), days_to_finish: Number(f.days_to_finish) });
      setF(BLANK); onDone();
    } catch (e) { setErr(e.message || 'Could not save'); }
    setBusy(false);
  }
  return (
    <div className="card" style={{ marginBottom: '1rem' }}>
      <div style={{ fontWeight: 700, marginBottom: '.5rem' }}>➕ New bounty</div>
      <div className="form-group">
        <label className="form-label">Task name</label>
        <input className="form-input" value={f.task_name} maxLength={100} onChange={e => set('task_name', e.target.value)} placeholder="Wash the car" />
      </div>
      <div className="form-group">
        <label className="form-label">Notes (optional)</label>
        <textarea className="form-input" rows={2} value={f.notes} maxLength={500} onChange={e => set('notes', e.target.value)} />
      </div>
      <div className="form-group">
        <label className="form-label">Pays (₢, whole job)</label>
        <input className="form-input" type="number" min="0.25" step="0.25" inputMode="decimal" style={{ width: 120 }}
          value={f.amount} onChange={e => set('amount', e.target.value)} />
      </div>
      <div className="form-group">
        <label className="form-label">Days to finish after taking it (0 = same day)</label>
        <input className="form-input" type="number" min="0" max="30" style={{ width: 90 }}
          value={f.days_to_finish} onChange={e => set('days_to_finish', e.target.value)} />
      </div>
      <label style={{ display: 'flex', gap: '.5rem', alignItems: 'center', marginBottom: '.75rem' }}>
        <input type="checkbox" checked={f.require_proof} onChange={e => set('require_proof', e.target.checked)} /> Needs a proof photo
      </label>
      {err && <div style={{ color: 'var(--danger)', marginBottom: '.5rem' }}>{err}</div>}
      <button className="btn btn-primary w-full" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Post bounty'}</button>
    </div>
  );
}

export default function BoardTab() {
  const { user } = useAuth();
  const isParent = user.role === 'parent' || user.role === 'admin';
  const isChild = user.role === 'child';
  const [rows, setRows] = useState(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');

  const load = useCallback(() => {
    api.get('/bounties').then(setRows).catch(e => setErr(e.message || 'Could not load'));
  }, []);
  useEffect(() => { load(); }, [load]);

  async function claim(b) {
    setMsg('');
    try { await api.post(`/bounties/${b.id}/claim`); setMsg(`✅ You took "${b.task_name}". Find it in Chores.`); }
    catch (e) { setMsg(e.message || 'Could not claim'); }
    load();
  }
  async function cancel(b) {
    if (!window.confirm(`Cancel "${b.task_name}"?`)) return;
    try { await api.delete(`/bounties/${b.id}`); } catch (e) { setMsg(e.message || 'Could not cancel'); }
    load();
  }

  if (err) return <div className="card" style={{ margin: '1rem' }}>{err}</div>;
  if (!rows) return <div style={{ padding: '1rem' }}>Loading…</div>;
  const open = rows.filter(b => b.status === 'open');
  const taken = rows.filter(b => b.status === 'claimed');

  return (
    <div style={{ padding: '1rem' }}>
      <div className="section-header">💰 Bounty Board</div>
      <p style={{ color: 'var(--text2)', fontSize: '.88rem', marginBottom: '1rem' }}>
        Extra jobs anyone can take. First to tap Claim gets it and gets paid when it's approved.
      </p>
      {msg && <div className="card" style={{ marginBottom: '.75rem' }}>{msg}</div>}
      {isParent && <Builder onDone={load} />}
      {open.length === 0 && <div className="card">No open bounties right now.</div>}
      {open.map(b => (
        <div key={b.id} className="card" style={{ marginBottom: '.75rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700 }}>
            <span>{b.task_name}</span><span>{money(b.amount)}</span>
          </div>
          {b.notes && <div style={{ fontSize: '.88rem', color: 'var(--text2)', margin: '.3rem 0' }}>{b.notes}</div>}
          <div style={{ fontSize: '.8rem', color: 'var(--text2)', marginBottom: '.5rem' }}>
            {b.days_to_finish === 0 ? 'Finish the same day' : `${b.days_to_finish} day(s) to finish`}{b.require_proof ? ' · photo needed' : ''}
          </div>
          {(isChild || isParent) && <button className="btn btn-success w-full" style={isParent ? { marginBottom: '.4rem' } : undefined} onClick={() => claim(b)}>🙋 Claim it{isParent ? ' (unpaid for parents)' : ''}</button>}
          {isParent && <button className="btn btn-secondary btn-sm" onClick={() => cancel(b)}>Cancel bounty</button>}
        </div>
      ))}
      {isParent && taken.length > 0 && (
        <>
          <div style={{ fontWeight: 700, margin: '1rem 0 .4rem' }}>Taken this week</div>
          {taken.map(b => (
            <div key={b.id} style={{ fontSize: '.88rem', padding: '.15rem 0' }}>
              {b.task_name} — {b.claimed_by_name} ({money(b.amount)})
            </div>
          ))}
        </>
      )}
    </div>
  );
}

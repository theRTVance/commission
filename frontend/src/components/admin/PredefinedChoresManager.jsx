import React, { useState, useEffect, useCallback } from 'react';
import { api } from '../../utils/api';

const EMPTY_FORM = {
  task_name: '', emoji: '📋', room_category: '', base_units: '1',
  rate_per_unit: '1.00', advanced_pay: false, pay_immediately: false,
  default_notes: '', is_active: true,
};

function ChoreForm({ initial = EMPTY_FORM, onSave, onCancel, saving }) {
  const [form, setForm] = useState({ ...EMPTY_FORM, ...initial });
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));
  const row = (label, content) => (
    <div style={{ display:'grid', gridTemplateColumns:'110px 1fr', gap:'.4rem', alignItems:'center', marginBottom:'.4rem' }}>
      <label style={{ fontSize:'.82rem', color:'var(--text2)', fontWeight:600 }}>{label}</label>
      {content}
    </div>
  );
  return (
    <div style={{ display:'flex', flexDirection:'column', gap:'.1rem' }}>
      {row('Name', <input className="input" value={form.task_name} onChange={e => set('task_name', e.target.value)} placeholder="e.g. Vacuum Stairs" />)}
      {row('Emoji', <input className="input" value={form.emoji} onChange={e => set('emoji', e.target.value)} style={{ maxWidth:60 }} />)}
      {row('Category', <input className="input" value={form.room_category} onChange={e => set('room_category', e.target.value)} placeholder="e.g. Bedroom" />)}
      {row('Units', <input className="input" type="number" min="0" step="1" value={form.base_units} onChange={e => set('base_units', e.target.value)} style={{ maxWidth:70 }} />)}
      {row('Rate/unit', <input className="input" type="number" min="0" step="0.01" value={form.rate_per_unit} onChange={e => set('rate_per_unit', e.target.value)} style={{ maxWidth:80 }} />)}
      {row('Notes', <textarea className="input" rows={2} value={form.default_notes} onChange={e => set('default_notes', e.target.value)} placeholder="Default instructions…" style={{ resize:'vertical' }} />)}
      <div style={{ display:'flex', gap:'1rem', paddingLeft:'110px', marginBottom:'.25rem' }}>
        <label style={{ display:'flex', alignItems:'center', gap:'.35rem', fontSize:'.82rem', cursor:'pointer' }}>
          <input type="checkbox" checked={form.advanced_pay} onChange={e => set('advanced_pay', e.target.checked)} /> Child sets qty
        </label>
        <label style={{ display:'flex', alignItems:'center', gap:'.35rem', fontSize:'.82rem', cursor:'pointer' }}>
          <input type="checkbox" checked={form.pay_immediately} onChange={e => set('pay_immediately', e.target.checked)} /> Pay immediately
        </label>
        <label style={{ display:'flex', alignItems:'center', gap:'.35rem', fontSize:'.82rem', cursor:'pointer' }}>
          <input type="checkbox" checked={form.is_active} onChange={e => set('is_active', e.target.checked)} /> Active
        </label>
      </div>
      <div style={{ display:'flex', gap:'.5rem', paddingLeft:'110px' }}>
        <button className="btn btn-primary btn-sm" onClick={() => onSave(form)} disabled={saving || !form.task_name.trim() || !form.room_category.trim()}>
          {saving ? '⏳' : '💾 Save'}
        </button>
        <button className="btn btn-secondary btn-sm" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

function ChoreRow({ chore, onEdit, onDelete }) {
  const [confirming, setConfirming] = useState(false);
  const amount = (chore.base_units * parseFloat(chore.rate_per_unit)).toFixed(2);
  return (
    <div style={{
      display:'grid', gridTemplateColumns:'1fr auto',
      alignItems:'center', gap:'.5rem',
      padding:'.4rem .6rem',
      background: chore.is_active ? 'var(--surface2)' : 'rgba(0,0,0,.15)',
      borderRadius:'var(--radius-sm)',
      border: '1px solid var(--border)',
      opacity: chore.is_active ? 1 : 0.55,
    }}>
      <div>
        <span style={{ fontSize:'.95rem' }}>{chore.emoji} </span>
        <strong style={{ fontSize:'.88rem' }}>{chore.task_name}</strong>
        <span style={{ fontSize:'.78rem', color:'var(--text2)', marginLeft:'.4rem' }}>{chore.room_category}</span>
        <span style={{ fontSize:'.78rem', color:'var(--accent)', marginLeft:'.4rem' }}>${amount}</span>
        {!chore.is_active && <span style={{ fontSize:'.72rem', color:'var(--text2)', marginLeft:'.4rem' }}>[hidden]</span>}
      </div>
      <div style={{ display:'flex', gap:'.3rem' }}>
        <button className="btn btn-secondary btn-sm" style={{ padding:'.2rem .5rem', fontSize:'.78rem' }} onClick={() => onEdit(chore)}>✏️</button>
        {confirming ? (
          <>
            <button className="btn btn-sm" style={{ padding:'.2rem .5rem', fontSize:'.78rem', background:'var(--danger)', color:'#fff' }} onClick={() => onDelete(chore.id)}>Sure?</button>
            <button className="btn btn-secondary btn-sm" style={{ padding:'.2rem .5rem', fontSize:'.78rem' }} onClick={() => setConfirming(false)}>✕</button>
          </>
        ) : (
          <button className="btn btn-secondary btn-sm" style={{ padding:'.2rem .5rem', fontSize:'.78rem' }} onClick={() => setConfirming(true)}>🗑️</button>
        )}
      </div>
    </div>
  );
}

export default function PredefinedChoresManager({ embedded = false }) {
  const [chores, setChores] = useState([]);
  const [loading, setLoading] = useState(true);
  const [editTarget, setEditTarget] = useState(null); // null | 'new' | chore object
  const [saving, setSaving] = useState(false);
  const [filter, setFilter] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api.get('/predefined/all');
      setChores(data);
    } catch (e) { console.error(e); }
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  async function handleSave(form) {
    setSaving(true);
    try {
      if (editTarget === 'new') {
        await api.post('/predefined', form);
      } else {
        await api.patch(`/predefined/${editTarget.id}`, form);
      }
      setEditTarget(null);
      await load();
    } catch (e) { console.error(e); }
    setSaving(false);
  }

  async function handleDelete(id) {
    try {
      await api.delete(`/predefined/${id}`);
      await load();
    } catch (e) { console.error(e); }
  }

  const visible = chores.filter(c =>
    !filter || c.task_name.toLowerCase().includes(filter.toLowerCase()) ||
    c.room_category.toLowerCase().includes(filter.toLowerCase())
  );

  // Group by category
  const byCategory = {};
  for (const c of visible) {
    if (!byCategory[c.room_category]) byCategory[c.room_category] = [];
    byCategory[c.room_category].push(c);
  }

  return (
    <div className={embedded ? '' : 'card'} style={embedded ? {} : { marginBottom:'1rem' }}>
      <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:'.75rem' }}>
        {!embedded && <div style={{ fontWeight:700 }}>📋 Predefined Chores</div>}
        <button className="btn btn-primary btn-sm" onClick={() => setEditTarget('new')}>➕ Add</button>
      </div>

      {editTarget === 'new' && (
        <div style={{ background:'var(--surface)', border:'1px solid var(--border)', borderRadius:'var(--radius-sm)', padding:'.75rem', marginBottom:'.75rem' }}>
          <div style={{ fontWeight:600, fontSize:'.85rem', marginBottom:'.5rem' }}>New Predefined Chore</div>
          <ChoreForm onSave={handleSave} onCancel={() => setEditTarget(null)} saving={saving} />
        </div>
      )}

      <input
        className="input"
        placeholder="Filter by name or category…"
        value={filter}
        onChange={e => setFilter(e.target.value)}
        style={{ marginBottom:'.6rem', fontSize:'.85rem' }}
      />

      {loading ? <div className="spinner" /> : (
        Object.entries(byCategory).sort(([a],[b]) => a.localeCompare(b)).map(([cat, items]) => (
          <div key={cat} style={{ marginBottom:'.75rem' }}>
            <div style={{ fontSize:'.78rem', fontWeight:700, color:'var(--text2)', textTransform:'uppercase', letterSpacing:'.05em', marginBottom:'.3rem' }}>{cat}</div>
            <div style={{ display:'flex', flexDirection:'column', gap:'.3rem' }}>
              {items.map(c => (
                editTarget?.id === c.id ? (
                  <div key={c.id} style={{ background:'var(--surface)', border:'1px solid var(--border)', borderRadius:'var(--radius-sm)', padding:'.75rem' }}>
                    <ChoreForm initial={c} onSave={handleSave} onCancel={() => setEditTarget(null)} saving={saving} />
                  </div>
                ) : (
                  <ChoreRow key={c.id} chore={c} onEdit={setEditTarget} onDelete={handleDelete} />
                )
              ))}
            </div>
          </div>
        ))
      )}
    </div>
  );
}

import React, { useState } from 'react';
import { api, currency } from '../../utils/api';
import PhotoPicker from '../common/PhotoPicker';

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}

export default function ParentExpenseForm({ kid, onClose, onCreated }) {
  const [description, setDescription] = useState('');
  const [amount, setAmount]           = useState('');
  const [date, setDate]               = useState(todayStr());
  const [receipt, setReceipt]         = useState(null);
  const [saving, setSaving]           = useState(false);
  const [error, setError]             = useState('');

  async function handleSubmit() {
    setError('');
    if (!description.trim()) { setError('Description required'); return; }
    const amt = parseFloat(amount);
    if (!amt || amt <= 0) { setError('Amount must be greater than 0'); return; }

    setSaving(true);
    try {
      const fd = new FormData();
      fd.append('user_id', kid.id);
      fd.append('description', description.trim());
      fd.append('amount', amt);
      fd.append('date', date);
      fd.append('invoice_mode', 'simple');
      if (receipt) fd.append('receipt', receipt);
      await api.upload('/banking/expense/parent', fd);
      onCreated();
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <div className="modal-header">
        <button className="btn btn-ghost btn-icon" onClick={onClose}>← Back</button>
        <h2 style={{ flex: 1 }}>💸 Charge Expense</h2>
      </div>

      <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>

        <div className="card" style={{ background: 'rgba(124,58,237,.08)', borderColor: 'rgba(124,58,237,.3)', fontSize: '.85rem', display: 'flex', alignItems: 'center', gap: '.6rem' }}>
          <div style={{
            width: 36, height: 36, borderRadius: '50%',
            background: kid.avatar_color || '#7c3aed',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontWeight: 700, color: '#fff', flexShrink: 0, fontSize: '.9rem',
          }}>
            {kid.name.split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2)}
          </div>
          <div>
            <div style={{ fontWeight: 700 }}>{kid.name}</div>
            <div style={{ color: 'var(--text2)', fontSize: '.78rem' }}>This expense will be deducted immediately</div>
          </div>
        </div>

        <div className="form-group">
          <label className="form-label">Description *</label>
          <input
            className="form-input"
            value={description}
            onChange={e => setDescription(e.target.value)}
            placeholder="What is this charge for?"
          />
        </div>

        <div className="form-group">
          <label className="form-label">Amount (₢) *</label>
          <input
            type="number" className="form-input"
            min="0.01" step="0.01"
            value={amount} onChange={e => setAmount(e.target.value)}
            placeholder="0.00"
          />
        </div>

        <div className="form-group">
          <label className="form-label">Date</label>
          <input type="date" className="form-input" value={date} onChange={e => setDate(e.target.value)} />
        </div>

        <div>
          <div className="form-label" style={{ marginBottom: '.4rem' }}>Receipt Photo (optional)</div>
          <PhotoPicker
            photos={receipt ? [receipt] : []}
            onChange={files => setReceipt(files[0] ?? null)}
            userRole="parent"
          />
        </div>

        {error && <div className="form-error">⚠️ {error}</div>}

      </div>

      <div className="modal-footer">
        <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
        <button
          className="btn btn-primary"
          style={{ flex: 1 }}
          onClick={handleSubmit}
          disabled={saving}
        >{saving ? '…Charging' : '💸 Charge Expense'}</button>
      </div>
    </div>
  );
}

import React, { useState } from 'react';
import { api, currency } from '../../utils/api';
import PhotoPicker from '../common/PhotoPicker';

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}

export default function ExpenseForm({ onClose, onCreated }) {
  const [mode, setMode]       = useState('simple'); // 'simple' | 'advanced'
  const [merchant, setMerchant] = useState('');
  const [amount, setAmount]   = useState('');
  const [date, setDate]       = useState(todayStr());
  const [desc, setDesc]       = useState('');
  const [receipt, setReceipt] = useState(null);
  const [items, setItems]     = useState([{ description: '', qty: 1, price: '' }]);
  const [saving, setSaving]   = useState(false);
  const [error, setError]     = useState('');

  const advancedTotal = items.reduce((s, it) => s + ((parseFloat(it.price) || 0) * (parseFloat(it.qty) || 0)), 0);

  function addItem() {
    setItems(prev => [...prev, { description: '', qty: 1, price: '' }]);
  }

  function removeItem(idx) {
    setItems(prev => prev.filter((_, i) => i !== idx));
  }

  function updateItem(idx, field, val) {
    setItems(prev => prev.map((it, i) => i === idx ? { ...it, [field]: val } : it));
  }

  async function handleSubmit() {
    setError('');
    const finalAmount = mode === 'advanced' ? advancedTotal : parseFloat(amount);
    if (!merchant.trim()) { setError('Merchant name required'); return; }
    if (!finalAmount || finalAmount <= 0) { setError('Amount must be greater than 0'); return; }

    setSaving(true);
    try {
      const fd = new FormData();
      fd.append('merchant', merchant.trim());
      fd.append('amount', finalAmount);
      fd.append('date', date);
      fd.append('description', desc.trim() || merchant.trim());
      fd.append('invoice_mode', mode);
      if (mode === 'advanced') {
        fd.append('invoice_items', JSON.stringify(
          items.map(it => ({
            description: it.description,
            qty: parseFloat(it.qty) || 1,
            price: parseFloat(it.price) || 0,
            total: (parseFloat(it.qty) || 1) * (parseFloat(it.price) || 0),
          }))
        ));
      }
      if (receipt) fd.append('receipt', receipt);
      await api.upload('/banking/expense', fd);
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
        <h2 style={{ flex: 1 }}>💸 Submit Expense</h2>
      </div>

      <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>

        {/* Mode toggle */}
        <div style={{ display: 'flex', gap: '.5rem' }}>
          <button
            className={`btn btn-sm ${mode === 'simple' ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setMode('simple')}
          >Simple</button>
          <button
            className={`btn btn-sm ${mode === 'advanced' ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setMode('advanced')}
          >Invoice</button>
        </div>

        <div className="form-group">
          <label className="form-label">Merchant / Store *</label>
          <input className="form-input" value={merchant} onChange={e => setMerchant(e.target.value)} placeholder="e.g. Target, Amazon…" />
        </div>

        <div className="form-group">
          <label className="form-label">Date</label>
          <input type="date" className="form-input" value={date} onChange={e => setDate(e.target.value)} />
        </div>

        {mode === 'simple' ? (
          <div className="form-group">
            <label className="form-label">Amount (₢) *</label>
            <input
              type="number" className="form-input" min="0.01" step="0.01"
              value={amount} onChange={e => setAmount(e.target.value)} placeholder="0.00"
            />
          </div>
        ) : (
          <div>
            <div className="form-label" style={{ marginBottom: '.4rem' }}>Line Items</div>
            {items.map((it, idx) => (
              <div key={idx} style={{ display: 'flex', gap: '.35rem', marginBottom: '.4rem', alignItems: 'center' }}>
                <input
                  className="form-input"
                  style={{ flex: 2 }}
                  value={it.description}
                  onChange={e => updateItem(idx, 'description', e.target.value)}
                  placeholder="Item…"
                />
                <input
                  type="number" className="form-input"
                  style={{ width: 52 }} min="1"
                  value={it.qty}
                  onChange={e => updateItem(idx, 'qty', e.target.value)}
                  placeholder="Qty"
                />
                <input
                  type="number" className="form-input"
                  style={{ width: 72 }} min="0" step="0.01"
                  value={it.price}
                  onChange={e => updateItem(idx, 'price', e.target.value)}
                  placeholder="Price"
                />
                {items.length > 1 && (
                  <button
                    className="btn btn-sm"
                    style={{ flexShrink: 0, background: 'rgba(239,68,68,.15)', color: 'var(--danger)', border: 'none', padding: '.3rem .5rem' }}
                    onClick={() => removeItem(idx)}
                  >×</button>
                )}
              </div>
            ))}
            <button className="btn btn-sm btn-secondary" onClick={addItem} style={{ marginTop: '.25rem' }}>+ Add Item</button>
            <div style={{ textAlign: 'right', fontWeight: 700, color: 'var(--success)', marginTop: '.5rem' }}>
              Total: {currency(advancedTotal)}
            </div>
          </div>
        )}

        <div className="form-group">
          <label className="form-label">Description (optional)</label>
          <textarea
            className="form-textarea" rows={2}
            value={desc} onChange={e => setDesc(e.target.value)}
            placeholder="What was this for?"
          />
        </div>

        {/* Receipt upload */}
        <div>
          <div className="form-label" style={{ marginBottom: '.2rem' }}>
            Receipt Photo
          </div>
          <div style={{ fontSize: '.8rem', color: 'var(--text2)', marginBottom: '.4rem', lineHeight: 1.4 }}>
            📸 If you attach a receipt, your full amount is approved as-is.
            Without one, a parent can add a <strong style={{ color: 'var(--danger)' }}>10% penalty</strong> to your total — so ₢10.00 becomes ₢11.00.
          </div>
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
        >{saving ? '…Submitting' : '💸 Submit Expense'}</button>
      </div>
    </div>
  );
}

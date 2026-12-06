import React, { useState } from 'react';
import { api, currency } from '../../utils/api';
import PhotoPicker from '../common/PhotoPicker';

const MIN_EXPLANATION = 25;

export default function PunishmentForm({ users, initialUserId, onClose, onCreated }) {
  const kids = (users || []).filter(u => u.role === 'child');

  const [userId, setUserId]           = useState(initialUserId || kids[0]?.id || '');
  const [amount, setAmount]           = useState('');
  const [explanation, setExplanation] = useState('');
  const [image, setImage]             = useState(null);
  const [saving, setSaving]           = useState(false);
  const [error, setError]             = useState('');

  const remaining = Math.max(0, MIN_EXPLANATION - explanation.length);

  async function handleSubmit() {
    setError('');
    if (!userId) { setError('Select a child'); return; }
    const amt = parseFloat(amount);
    if (!amt || amt <= 0) { setError('Amount must be greater than 0'); return; }
    if (explanation.trim().length < MIN_EXPLANATION) {
      setError(`Explanation must be at least ${MIN_EXPLANATION} characters`);
      return;
    }

    setSaving(true);
    try {
      // Backend requires description (short) + explanation (25 char min)
      const shortDesc = explanation.trim().slice(0, 60);
      const fd = new FormData();
      fd.append('user_id', parseInt(userId));
      fd.append('amount', amt);
      fd.append('description', shortDesc);
      fd.append('explanation', explanation.trim());
      if (image) fd.append('image', image);
      await api.upload('/banking/punishment', fd, 'POST');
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
        <h2 style={{ flex: 1 }}>⚠️ Issue Punishment</h2>
      </div>

      <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>

        <div className="card" style={{ background: 'rgba(239,68,68,.06)', borderColor: 'rgba(239,68,68,.3)', fontSize: '.85rem' }}>
          <strong>Note:</strong> The child has 7 days to dispute this before it is automatically approved and deducted from their balance.
        </div>

        {kids.length === 0 ? (
          <div style={{ color: 'var(--text2)', textAlign: 'center', padding: '1rem' }}>
            No children found. Add children in the Users tab first.
          </div>
        ) : (
          <>
            <div className="form-group">
              <label className="form-label">Child *</label>
              <select
                className="form-input"
                value={userId}
                onChange={e => setUserId(parseInt(e.target.value))}
              >
                {kids.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select>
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
              <label className="form-label">
                Explanation *
                <span style={{ color: 'var(--text2)', fontSize: '.8rem', marginLeft: '.4rem' }}>
                  (min {MIN_EXPLANATION} chars)
                </span>
              </label>
              <textarea
                className="form-textarea"
                rows={4}
                value={explanation}
                onChange={e => setExplanation(e.target.value)}
                placeholder="Clearly explain why this punishment is being issued…"
              />
              <div style={{
                fontSize: '.78rem', textAlign: 'right', marginTop: '.2rem',
                color: remaining === 0 ? 'var(--success)' : 'var(--text2)',
              }}>
                {remaining > 0 ? `${remaining} more characters needed` : `✓ ${explanation.length} chars`}
              </div>
            </div>

            <div>
              <div className="form-label" style={{ marginBottom: '.4rem' }}>Evidence (optional)</div>
              <PhotoPicker
                photos={image ? [image] : []}
                onChange={files => setImage(files[0] ?? null)}
                userRole="parent"
              />
            </div>
          </>
        )}

        {error && <div className="form-error">⚠️ {error}</div>}

      </div>

      <div className="modal-footer">
        <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
        <button
          className="btn btn-danger"
          style={{ flex: 1 }}
          onClick={handleSubmit}
          disabled={saving || kids.length === 0}
        >{saving ? '…Issuing' : '⚠️ Issue Punishment'}</button>
      </div>
    </div>
  );
}

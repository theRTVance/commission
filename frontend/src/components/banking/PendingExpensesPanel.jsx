import React, { useState, useEffect, useCallback } from 'react';
import { api, currency, formatHistoryTime } from '../../utils/api';

/**
 * Inline panel showing all pending expense requests across all children.
 * Approve / reject without going into the ledger.
 * Shown on the parent Banking tab when any expenses are waiting.
 */
export default function PendingExpensesPanel({ onRefresh }) {
  const [expenses, setExpenses]     = useState([]);
  const [loading, setLoading]       = useState(true);
  const [rejectingId, setRejectingId] = useState(null);
  const [rejectNote, setRejectNote] = useState('');
  const [working, setWorking]       = useState(null); // id currently being processed

  const reload = useCallback(async () => {
    try {
      const data = await api.get('/banking/pending-expenses');
      setExpenses(data);
    } catch {}
    setLoading(false);
  }, []);

  useEffect(() => { reload(); }, [reload]);

  async function approve(id, applyPenalty) {
    setWorking(id);
    try {
      await api.put(`/banking/expense/${id}/approve`, { apply_penalty: applyPenalty });
      await reload();
      onRefresh();
    } catch (e) { alert(e.message); }
    setWorking(null);
  }

  async function reject(id) {
    if (rejectNote.trim().length < 10) return;
    setWorking(id);
    try {
      await api.put(`/banking/expense/${id}/reject`, { note: rejectNote.trim() });
      setRejectingId(null);
      setRejectNote('');
      await reload();
      onRefresh();
    } catch (e) { alert(e.message); }
    setWorking(null);
  }

  if (loading || !expenses.length) return null;

  return (
    <div style={{ marginBottom: '1.5rem' }}>
      <div className="section-header" style={{ color: 'var(--warning)' }}>
        💸 Pending Expenses
        <span className="badge badge-yellow" style={{ marginLeft: '.5rem' }}>{expenses.length}</span>
      </div>

      {expenses.map(exp => {
        const isWorking   = working === exp.id;
        const isRejecting = rejectingId === exp.id;
        const initials    = exp.user_name.split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2);

        return (
          <div key={exp.id} className="card" style={{
            marginBottom: '.75rem',
            borderColor: 'rgba(234,179,8,.35)',
            background: 'rgba(234,179,8,.04)',
          }}>
            {/* Kid avatar + description + amount */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '.6rem', marginBottom: '.65rem' }}>
              <div style={{
                width: 36, height: 36, borderRadius: '50%',
                background: exp.user_avatar_color || '#7c3aed',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                fontWeight: 700, fontSize: '.8rem', color: '#fff', flexShrink: 0,
              }}>
                {initials}
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 600, fontSize: '.95rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {exp.description}
                </div>
                <div style={{ fontSize: '.75rem', color: 'var(--text2)', display: 'flex', gap: '.4rem', alignItems: 'center' }}>
                  <span>{exp.user_name}</span>
                  <span>·</span>
                  <span>{formatHistoryTime(exp.created_at)}</span>
                  {!exp.has_receipt && (
                    <span style={{ color: 'var(--warning)' }}>⚠️ No receipt</span>
                  )}
                </div>
              </div>
              <div style={{ fontWeight: 800, fontSize: '1.15rem', flexShrink: 0 }}>
                {currency(exp.amount)}
              </div>
            </div>

            {/* Actions */}
            {!isRejecting ? (
              <div style={{ display: 'flex', gap: '.4rem' }}>
                <button
                  className="btn btn-sm btn-success"
                  style={{ flex: 1 }}
                  onClick={() => approve(exp.id, false)}
                  disabled={isWorking}
                >
                  {isWorking ? '…' : '✓ Approve'}
                </button>
                {!exp.has_receipt && (
                  <button
                    className="btn btn-sm"
                    style={{
                      flex: 1,
                      background: 'rgba(234,179,8,.18)',
                      color: 'var(--warning)',
                      border: '1px solid rgba(234,179,8,.45)',
                    }}
                    onClick={() => approve(exp.id, true)}
                    disabled={isWorking}
                    title="Approve with 10% no-receipt penalty"
                  >
                    {isWorking ? '…' : '✓ +Penalty'}
                  </button>
                )}
                <button
                  className="btn btn-sm"
                  style={{
                    flex: 1,
                    background: 'rgba(239,68,68,.12)',
                    color: 'var(--danger)',
                    border: '1px solid rgba(239,68,68,.3)',
                  }}
                  onClick={() => { setRejectingId(exp.id); setRejectNote(''); }}
                  disabled={isWorking}
                >
                  ✕ Reject
                </button>
              </div>
            ) : (
              <div>
                <textarea
                  className="form-textarea"
                  rows={2}
                  value={rejectNote}
                  onChange={e => setRejectNote(e.target.value)}
                  placeholder="Rejection reason (min 10 characters)…"
                  style={{ marginBottom: '.5rem' }}
                  autoFocus
                />
                <div style={{ fontSize: '.75rem', color: 'var(--text2)', marginBottom: '.5rem' }}>
                  {rejectNote.trim().length}/10 min characters
                </div>
                <div style={{ display: 'flex', gap: '.4rem' }}>
                  <button
                    className="btn btn-sm btn-secondary"
                    style={{ flex: 1 }}
                    onClick={() => { setRejectingId(null); setRejectNote(''); }}
                  >
                    Cancel
                  </button>
                  <button
                    className="btn btn-sm"
                    style={{
                      flex: 1,
                      background: 'rgba(239,68,68,.15)',
                      color: 'var(--danger)',
                      border: '1px solid rgba(239,68,68,.4)',
                    }}
                    onClick={() => reject(exp.id)}
                    disabled={rejectNote.trim().length < 10 || isWorking}
                  >
                    {isWorking ? '…' : 'Confirm Reject'}
                  </button>
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

import React, { useState, useEffect, useCallback } from 'react';
import { isFinished } from '../utils/imagePair';
import { api, currency, imageUrl, formatHistoryTime, STATUS, statusLabel } from '../utils/api';
import ImageViewer from '../components/common/ImageViewer';

// Status labels come from the canonical STATUS map in utils/api.js.
// This file kept its own copy until 2026-08-15; it had drifted ('Paid' vs
// 'Paid Out') and was the only place that knew about the 'deleted' status.

export default function CompleteHistory({ onClose }) {
  const [chores, setChores] = useState([]);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState(null);
  const [filter, setFilter] = useState('all'); // 'all' | 'deleted'

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api.get('/chores');
      setChores(data);
    } catch (e) { console.error(e); }
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  const displayed = filter === 'deleted'
    ? chores.filter(c => c.status === 'deleted')
    : chores;

  return (
    <div style={{ flex:1, minHeight:0, display:'flex', flexDirection:'column' }}>
      <div className="modal-header">
        <button className="btn btn-ghost btn-icon" onClick={onClose}>✕</button>
        <h2 style={{ flex:1 }}>📜 Complete History</h2>
      </div>

      <div className="modal-body" style={{ display:'flex', flexDirection:'column', gap:'.75rem' }}>

        {/* Filter toggle */}
        <div style={{ display:'flex', gap:'.5rem' }}>
          <button className={`btn btn-sm ${filter === 'all' ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setFilter('all')}>All Chores</button>
          <button className={`btn btn-sm ${filter === 'deleted' ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setFilter('deleted')}>🗑️ Deleted Only</button>
        </div>

        {loading && <div className="spinner" />}

        {!loading && displayed.length === 0 && (
          <div className="empty-state">
            <div className="empty-state-icon">{filter === 'deleted' ? '🗑️' : '📋'}</div>
            <div className="empty-state-title">
              {filter === 'deleted' ? 'No deleted chores' : 'No chores recorded yet'}
            </div>
          </div>
        )}

        {displayed.map(chore => {
          const isDeleted = chore.status === 'deleted';
          const isOpen = expanded === chore.id;
          const deleteNote = (chore.notes || []).find(n => n.note_type === 'delete_reason');
          const proofImages = (chore.images || []).filter(i => i.image_type === 'proof');
          const refImages = (chore.images || []).filter(i => i.image_type === 'reference');
          const payAmount = currency((chore.adjusted_units || chore.base_units) * chore.rate_per_unit);
          const statusText = statusLabel(chore.status);

          return (
            <div key={chore.id}
              className="card"
              style={{
                cursor:'pointer',
                borderColor: isDeleted ? 'var(--danger)' : undefined,
                background: isDeleted ? 'rgba(239,68,68,.05)' : undefined,
              }}
              onClick={() => setExpanded(isOpen ? null : chore.id)}>

              <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start' }}>
                <div style={{ flex:1, minWidth:0 }}>
                  <div style={{ fontWeight:700, color: isDeleted ? 'var(--danger)' : 'var(--text)' }}>
                    {chore.task_name}
                  </div>
                  <div style={{ fontSize:'.82rem', color:'var(--text2)', marginTop:'.1rem' }}>
                    {chore.assigned_user_name} · {chore.is_paid_chore ? payAmount : 'Unpaid'}
                  </div>
                  <div style={{ fontSize:'.78rem', marginTop:'.2rem',
                    color: isDeleted ? 'var(--danger)' : 'var(--text2)' }}>
                    {statusText}
                    {isDeleted && chore.deleted_at && (
                      <span> · Deleted {new Date(chore.deleted_at).toLocaleDateString()}</span>
                    )}
                    {!isDeleted && chore.created_at && (
                      <span> · Created {new Date(chore.created_at).toLocaleDateString()}</span>
                    )}
                  </div>
                </div>
                <span style={{ color:'var(--text2)', fontSize:'.85rem', marginLeft:'.5rem' }}>
                  {isOpen ? '▲' : '▼'}
                </span>
              </div>

              {isOpen && (
                <div style={{ marginTop:'.75rem', borderTop:'1px solid var(--border)', paddingTop:'.75rem',
                              display:'flex', flexDirection:'column', gap:'.75rem' }}>

                  {/* Delete reason */}
                  {deleteNote && (
                    <div>
                      <div className="form-label" style={{ marginBottom:'.25rem' }}>Delete Reason</div>
                      <div className="card" style={{ borderColor:'var(--danger)', background:'rgba(239,68,68,.08)', fontSize:'.9rem' }}>
                        {deleteNote.note_text}
                      </div>
                    </div>
                  )}

                  {/* Reference images */}
                  {refImages.length > 0 && (
                    <div>
                      <div className="form-label" style={{ marginBottom:'.25rem' }}>Reference Images</div>
                      <ImageViewer images={refImages} still={isFinished(chore)} />
                    </div>
                  )}

                  {/* Proof of work */}
                  {proofImages.length > 0 && (
                    <div>
                      <div className="form-label" style={{ marginBottom:'.25rem' }}>Proof of Work</div>
                      <ImageViewer images={proofImages} />
                    </div>
                  )}

                  {/* History */}
                  {(chore.history || []).length > 0 && (
                    <div>
                      <div className="form-label" style={{ marginBottom:'.25rem' }}>History</div>
                      {[...(chore.history || [])].sort((a,b) => new Date(b.created_at)-new Date(a.created_at)).map((h,i) => (
                        <div key={i} className="history-item">
                          <span className="history-time">{formatHistoryTime(h.created_at)}</span>
                          <span className="history-user">{h.user_name}</span>
                          <span className="history-action">{h.description}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}

        {/* Spacer tall enough to clear the fixed bottom nav */}
        <div style={{ height:'calc(80px + var(--safe-bottom) + 1rem)' }} />
      </div>
    </div>
  );
}

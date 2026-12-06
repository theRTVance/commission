import React, { useState } from 'react';
import { api, currency, speak } from '../../utils/api';
import { useAuth } from '../../hooks/useAuth.jsx';
import ImageViewer from '../common/ImageViewer';

const MIN_NOTE      = 10;
const MIN_REJECTION = 10;

function disputeTimeLeft(endIso) {
  const ms = new Date(endIso) - Date.now();
  if (ms <= 0) return null;
  const d = Math.floor(ms / 86400000);
  const h = Math.floor((ms % 86400000) / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  if (d > 0) return `${d}d ${h}h`;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

export default function TransactionDetail({ tx: initialTx, onClose, onRefresh, onBack }) {
  const { user }  = useAuth();
  const [notes, setNotes]         = useState(initialTx.notes || []);
  const [noteText, setNoteText]   = useState('');
  const [loading, setLoading]     = useState(false);

  const [disputing, setDisputing]         = useState(false);
  const [disputeReason, setDisputeReason] = useState('');
  const [editingAmount, setEditingAmount] = useState(false);
  const [editAmount, setEditAmount]       = useState('');

  const [rejecting, setRejecting]   = useState(false);
  const [rejectNote, setRejectNote] = useState('');

  const tx = initialTx;

  // Image processing (only relevant for earnings transactions linked to a chore)
  const allImages    = tx.chore_images || [];
  const refImages    = allImages.filter(i => i.image_type === 'reference');
  const proofImages  = allImages.filter(i => i.image_type === 'proof');
  const markupImages = allImages.filter(i => i.image_type === 'markup');

  // Proof expanded if it exists; otherwise reference expanded
  const [showRefImages, setShowRefImages]     = useState(refImages.length > 0 && proofImages.length === 0);
  const [showProofImages, setShowProofImages] = useState(proofImages.length > 0);

  // Build markup-in-place map: reference image id → its latest markup
  const markupByRefId = {};
  markupImages.forEach(m => {
    if (m.parent_image_id) {
      const prev = markupByRefId[m.parent_image_id];
      if (!prev || m.id > prev.id) markupByRefId[m.parent_image_id] = m;
    }
  });
  const displayRefImages   = refImages.map(ref => markupByRefId[ref.id] || ref);
  const markedUpOriginals  = refImages.filter(ref => markupByRefId[ref.id]);
  const isParent  = user.role !== 'child';
  const isAdmin   = user.role === 'admin';
  const isArchived = !!tx.archived;
  const isDebit   = ['expense', 'punishment'].includes(tx.transaction_type);
  const amtColor  = isDebit ? 'var(--danger)' : 'var(--success)';

  // Kids CAN dispute — note: backend currently has requireParent on this route (known issue)
  const canDispute = (
    tx.transaction_type === 'punishment' &&
    tx.status === 'pending' &&
    tx.dispute_window_end &&
    new Date(tx.dispute_window_end) > new Date()
  );
  const timeLeft = tx.dispute_window_end ? disputeTimeLeft(tx.dispute_window_end) : null;

  async function refreshNotes() {
    try {
      const full = await api.get(`/banking/transaction/${tx.id}`);
      setNotes(full.notes || []);
    } catch (e) { /* non-fatal */ }
  }

  async function handleApprove() {
    setLoading(true);
    try {
      await api.put(`/banking/expense/${tx.id}/approve`);
      onRefresh();
      onClose();
    } catch (e) { alert(e.message); }
    setLoading(false);
  }

  async function handleReject() {
    if (rejectNote.trim().length < MIN_REJECTION) return;
    setLoading(true);
    try {
      await api.put(`/banking/expense/${tx.id}/reject`, { note: rejectNote.trim() });
      onRefresh();
      onClose();
    } catch (e) { alert(e.message); }
    setLoading(false);
  }

  async function handleDispute() {
    if (disputeReason.trim().length < MIN_NOTE) return;
    setLoading(true);
    try {
      await api.put(`/banking/punishment/${tx.id}/dispute`, { reason: disputeReason.trim() });
      onRefresh();
      onClose();
    } catch (e) { alert(e.message); }
    setLoading(false);
  }

  async function handleResolve() {
    setLoading(true);
    try {
      await api.put(`/banking/punishment/${tx.id}/approve`);
      onRefresh();
      onClose();
    } catch (e) { alert(e.message); }
    setLoading(false);
  }

  async function addNote() {
    if (!noteText.trim()) return;
    const note_type = isParent ? 'parent_response' : 'kid_question';
    try {
      await api.post(`/banking/note/${tx.id}`, { note_text: noteText.trim(), note_type });
      setNoteText('');
      refreshNotes();
    } catch (e) { alert(e.message); }
  }

  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      {/* Header */}
      <div className="modal-header">
        {onBack
          ? <button className="btn btn-ghost btn-sm" onClick={onBack} style={{ gap: '.25rem' }}>← Back</button>
          : <button className="btn btn-ghost btn-icon" onClick={onClose}>✕</button>
        }
        <div style={{ flex: 1 }}>
          <h2 style={{ fontSize: '1.05rem' }}>{tx.description || tx.transaction_type}</h2>
          <div style={{ fontSize: '.8rem', color: 'var(--text2)' }}>
            {tx.chore_due_date
              ? new Date(tx.chore_due_date).toLocaleDateString()
              : new Date(tx.created_at).toLocaleString()}
            {tx.assigned_user_name && ` · ${tx.assigned_user_name}`}
          </div>
        </div>
        <div style={{ color: amtColor, fontWeight: 700, fontSize: '1.15rem', flexShrink: 0 }}>
          {isDebit ? '−' : '+'}{currency(tx.amount)}
        </div>
      </div>

      {/* Body */}
      <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>

        {/* Punishment explanation */}
        {tx.transaction_type === 'punishment' && tx.explanation && (
          <div className="card" style={{ borderColor: 'var(--danger)', background: 'rgba(239,68,68,.06)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '.5rem', marginBottom: '.3rem' }}>
              <div style={{ fontWeight: 600, color: 'var(--danger)', flex: 1 }}>⚠️ Reason for Punishment</div>
              <button className="tts-btn" style={{ fontSize: '1rem', padding: '4px 8px', minHeight: 30 }}
                onClick={() => speak(`Reason for punishment: ${tx.explanation}. Issued by ${tx.created_by_name || 'parent'}.`)}>🔊</button>
            </div>
            <p style={{ fontSize: '.9rem' }}>{tx.explanation}</p>
            {tx.created_by_name && (
              <div style={{ fontSize: '.75rem', color: 'var(--text2)', marginTop: '.5rem' }}>Issued by {tx.created_by_name}</div>
            )}
          </div>
        )}

        {/* Punishment evidence image */}
        {tx.transaction_type === 'punishment' && tx.punishment_image_path && (
          <div className="card" style={{ marginBottom: '.25rem' }}>
            <div style={{ fontWeight: 600, marginBottom: '.5rem' }}>📎 Evidence</div>
            <img
              src={`/api/banking/punishment-image/${tx.id}`}
              alt="punishment evidence"
              style={{ width: '100%', borderRadius: 8, cursor: 'pointer' }}
              onClick={() => window.open(`/api/banking/punishment-image/${tx.id}`, '_blank')}
            />
          </div>
        )}

        {/* Dispute window info */}
        {tx.transaction_type === 'punishment' && tx.dispute_window_end && (
          <div style={{
            fontSize: '.82rem', textAlign: 'center', padding: '.6rem',
            background: 'var(--surface2)', borderRadius: 8,
            color: canDispute ? 'var(--warning)' : 'var(--text2)',
          }}>
            {canDispute
              ? `⏱ You have ${timeLeft} left to dispute`
              : 'Dispute window has expired — punishment will be applied automatically'}
          </div>
        )}

        {/* Expense invoice items */}
        {tx.transaction_type === 'expense' && tx.invoice_mode === 'advanced' && tx.invoice_items && (
          <div className="card">
            <div style={{ fontWeight: 600, marginBottom: '.5rem' }}>Invoice Items</div>
            {tx.invoice_items.map((item, i) => (
              <div key={i} style={{ display: 'flex', justifyContent: 'space-between', padding: '.25rem 0', borderBottom: '1px solid var(--border)', fontSize: '.88rem' }}>
                <span>{item.description} × {item.qty}</span>
                <span>{currency(item.total)}</span>
              </div>
            ))}
          </div>
        )}

        {/* Reference images (chore task photos) — collapsed accordion */}
        {displayRefImages.length > 0 && (
          <section>
            <div className="collapse-header" onClick={() => setShowRefImages(o => !o)}>
              <span className={`collapse-arrow ${showRefImages ? 'open' : ''}`}>▼</span>
              📷 Reference Images ({displayRefImages.length})
              {markedUpOriginals.length > 0 && (
                <span style={{ fontSize: '.72rem', color: 'var(--text2)', marginLeft: '.5rem' }}>✏️ marked up</span>
              )}
            </div>
            {showRefImages && (
              <>
                <ImageViewer images={displayRefImages} />
                {markedUpOriginals.length > 0 && (
                  <details style={{ marginTop: '.5rem' }}>
                    <summary style={{ fontSize: '.78rem', color: 'var(--text2)', cursor: 'pointer', padding: '.25rem 0' }}>
                      📁 Original versions before markup ({markedUpOriginals.length})
                    </summary>
                    <ImageViewer images={markedUpOriginals} />
                  </details>
                )}
              </>
            )}
          </section>
        )}

        {/* Proof of work images — collapsed accordion */}
        {proofImages.length > 0 && (
          <section>
            <div className="collapse-header" onClick={() => setShowProofImages(o => !o)}>
              <span className={`collapse-arrow ${showProofImages ? 'open' : ''}`}>▼</span>
              ✅ Proof of Work ({proofImages.length} photo{proofImages.length !== 1 ? 's' : ''})
            </div>
            {showProofImages && (
              <ImageViewer images={proofImages} />
            )}
          </section>
        )}

        {/* Notes thread */}
        {notes.length > 0 && (
          <section>
            <div className="section-header" style={{ display: 'flex', alignItems: 'center' }}>
              <span style={{ flex: 1 }}>💬 Notes</span>
              <button
                className="tts-btn"
                style={{ fontSize: '.85rem', padding: '4px 8px', minHeight: 30 }}
                onClick={() => speak(notes.map(n => `${n.user_name} says: ${n.note_text}`).join('. '))}
                title="Read all notes aloud"
              >🔊 All</button>
            </div>
            {notes.map(n => (
              <div key={n.id} style={{
                display: 'flex', padding: '.4rem 0',
                justifyContent: n.user_id === user.id ? 'flex-end' : 'flex-start',
              }}>
                <div style={{
                  background: n.user_id === user.id ? 'rgba(124,58,237,.15)' : 'var(--surface2)',
                  borderRadius: 8, padding: '.5rem .75rem', maxWidth: '82%',
                }}>
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: '.5rem' }}>
                    <p style={{ fontSize: '.88rem', flex: 1, margin: 0 }}>{n.note_text}</p>
                    <button
                      className="tts-btn"
                      style={{ fontSize: '1rem', padding: '4px 6px', minWidth: 32, minHeight: 30, flexShrink: 0 }}
                      onClick={() => speak(`${n.user_name} says: ${n.note_text}`)}
                      title="Read aloud"
                    >🔊</button>
                  </div>
                  <div style={{ fontSize: '.7rem', color: 'var(--text2)', marginTop: '.2rem' }}>
                    {n.user_name} · {new Date(n.created_at).toLocaleDateString()}
                  </div>
                </div>
              </div>
            ))}
          </section>
        )}

        {/* Archived notice */}
        {isArchived && (
          <div style={{
            fontSize: '.8rem', textAlign: 'center', padding: '.6rem',
            background: 'var(--surface2)', borderRadius: 8, color: 'var(--text2)',
          }}>
            🗄️ This record is archived — view only
          </div>
        )}

        {/* Add note — hidden when archived */}
        {!isArchived && (
          <div className="form-group">
            <div style={{ display: 'flex', gap: '.5rem' }}>
              <input
                className="form-input"
                value={noteText}
                onChange={e => setNoteText(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') addNote(); }}
                placeholder="Ask a question or add a note…"
              />
              <button className="btn btn-secondary" onClick={addNote} disabled={!noteText.trim()}>Send</button>
            </div>
          </div>
        )}

        {/* Parent: approve / reject expense */}
        {!isArchived && isParent && tx.transaction_type === 'expense' && tx.status === 'pending' && (
          <section>
            <div className="section-header">👨‍👩‍👧 Actions</div>
            <button
              className="btn btn-success w-full"
              style={{ marginBottom: '.5rem' }}
              onClick={handleApprove}
              disabled={loading}
            >
              ✓ Approve Expense
            </button>

            {!rejecting ? (
              <button className="btn btn-danger w-full" onClick={() => setRejecting(true)}>
                🚫 Reject
              </button>
            ) : (
              <div className="card" style={{ borderColor: 'var(--danger)' }}>
                <textarea
                  className="form-textarea"
                  rows={3}
                  value={rejectNote}
                  onChange={e => setRejectNote(e.target.value)}
                  placeholder={`Reason for rejection (min ${MIN_REJECTION} chars)…`}
                />
                <div style={{ fontSize: '.78rem', color: 'var(--text2)', marginBottom: '.5rem' }}>
                  {rejectNote.length}/{MIN_REJECTION} min
                </div>
                <div style={{ display: 'flex', gap: '.5rem' }}>
                  <button className="btn btn-secondary btn-sm" onClick={() => setRejecting(false)}>Cancel</button>
                  <button
                    className="btn btn-danger btn-sm"
                    onClick={handleReject}
                    disabled={rejectNote.trim().length < MIN_REJECTION || loading}
                  >Reject</button>
                </div>
              </div>
            )}
          </section>
        )}

        {/* Parent: resolve active dispute */}
        {!isArchived && isParent && tx.transaction_type === 'punishment' && tx.dispute_status === 'disputed' && tx.status === 'disputed' && (
          <section>
            <div className="section-header" style={{ color: 'var(--warning)' }}>⚠️ Active Dispute</div>
            <p style={{ fontSize: '.85rem', color: 'var(--text2)', marginBottom: '.75rem' }}>
              This child has disputed the punishment. Review the notes and resolve.
            </p>
            <div style={{ display: 'flex', gap: '.5rem' }}>
              <button className="btn btn-success" style={{ flex: 1 }} onClick={handleResolve} disabled={loading}>
                Uphold — Deduct
              </button>
              <button
                className="btn btn-secondary"
                style={{ flex: 1 }}
                onClick={() => api.put(`/banking/punishment/${tx.id}/cancel`).then(() => { onRefresh(); onClose(); }).catch(e => alert(e.message))}
                disabled={loading}
              >
                Cancel Punishment
              </button>
            </div>
          </section>
        )}

        {/* Parent: edit punishment amount (pending or disputed) */}
        {!isArchived && isParent && tx.transaction_type === 'punishment' && ['pending','disputed'].includes(tx.status) && (
          <section>
            {editingAmount ? (
              <div style={{ display: 'flex', gap: '.5rem', alignItems: 'center' }}>
                <input
                  type="number" min="0.01" step="0.01"
                  className="form-input" style={{ flex: 1 }}
                  placeholder="New amount"
                  value={editAmount}
                  onChange={e => setEditAmount(e.target.value)}
                  autoFocus
                />
                <button className="btn btn-primary btn-sm" disabled={loading} onClick={async () => {
                  if (!editAmount || parseFloat(editAmount) <= 0) return;
                  setLoading(true);
                  try {
                    await api.patch(`/banking/punishment/${tx.id}/amount`, { amount: editAmount });
                    setEditingAmount(false);
                    onRefresh();
                  } catch(e) { alert(e.message); }
                  finally { setLoading(false); }
                }}>Save</button>
                <button className="btn btn-secondary btn-sm" onClick={() => setEditingAmount(false)}>Cancel</button>
              </div>
            ) : (
              <button className="btn btn-secondary btn-sm" onClick={() => { setEditAmount(parseFloat(tx.amount).toFixed(2)); setEditingAmount(true); }}>
                ✏️ Edit Amount
              </button>
            )}
          </section>
        )}

        {/* Admin: approve punishment immediately (bypass dispute window) */}
        {!isArchived && isAdmin && tx.transaction_type === 'punishment' && tx.status === 'pending' && (
          <section>
            <button
              className="btn btn-danger w-full"
              onClick={() => {
                if (!window.confirm('Apply this punishment now, bypassing the dispute window?')) return;
                api.put(`/banking/punishment/${tx.id}/approve`)
                  .then(() => { onRefresh(); onClose(); })
                  .catch(e => alert(e.message));
              }}
              disabled={loading}
            >
              ⚡ Approve Now
            </button>
          </section>
        )}

        {/* Parent: cancel pending punishment */}
        {!isArchived && isParent && tx.transaction_type === 'punishment' && tx.status === 'pending' && (
          <section>
            <button
              className="btn btn-secondary w-full"
              onClick={() => api.put(`/banking/punishment/${tx.id}/cancel`).then(() => { onRefresh(); onClose(); }).catch(e => alert(e.message))}
              disabled={loading}
            >
              🚫 Cancel Punishment
            </button>
          </section>
        )}

        {/* Parent: override/reverse an already-applied punishment */}
        {!isArchived && isParent && tx.transaction_type === 'punishment' && tx.status === 'approved' && (
          <section>
            <div className="section-header" style={{ color: 'var(--text2)' }}>Admin Override</div>
            <p style={{ fontSize: '.82rem', color: 'var(--text2)', marginBottom: '.5rem' }}>
              This punishment has been applied. Overriding will refund the amount to the child.
            </p>
            <button
              className="btn btn-secondary w-full"
              onClick={() => {
                if (!window.confirm('Reverse this punishment and refund ₢' + parseFloat(tx.amount).toFixed(2) + '?')) return;
                api.put(`/banking/punishment/${tx.id}/cancel`)
                  .then(() => { onRefresh(); onClose(); })
                  .catch(e => alert(e.message));
              }}
              disabled={loading}
            >
              ↩️ Reverse & Refund
            </button>
          </section>
        )}

        {/* Kid: dispute punishment */}
        {!isArchived && canDispute && !isParent && (
          <section>
            {!disputing ? (
              <button className="btn btn-secondary w-full" onClick={() => setDisputing(true)}>
                ✋ Dispute This Punishment
              </button>
            ) : (
              <div className="card" style={{ borderColor: 'var(--warning)' }}>
                <div style={{ fontWeight: 600, marginBottom: '.5rem' }}>Dispute Reason</div>
                <textarea
                  className="form-textarea"
                  rows={3}
                  value={disputeReason}
                  onChange={e => setDisputeReason(e.target.value)}
                  placeholder={`Explain why this is unfair (min ${MIN_NOTE} chars)…`}
                />
                <div style={{ fontSize: '.78rem', color: 'var(--text2)', marginBottom: '.5rem' }}>
                  {disputeReason.length}/{MIN_NOTE} min
                </div>
                <div style={{ display: 'flex', gap: '.5rem', marginTop: '.5rem' }}>
                  <button className="btn btn-secondary btn-sm" onClick={() => setDisputing(false)}>Cancel</button>
                  <button
                    className="btn btn-warning btn-sm"
                    onClick={handleDispute}
                    disabled={disputeReason.trim().length < MIN_NOTE || loading}
                  >Submit Dispute</button>
                </div>
              </div>
            )}
          </section>
        )}

      </div>
    </div>
  );
}

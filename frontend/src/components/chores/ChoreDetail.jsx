import React, { useState, useRef, useEffect, useCallback } from 'react';
import { isFinished } from '../../utils/imagePair';
import { MaybeCast } from '../common/CastBar';
import { api, currency, imageUrl, speak, speakPlaylist, stopSpeak, formatHistoryTime, getStatus, isOverdue, toLocalIso, fmt12h } from '../../utils/api';
import { useAuth } from '../../hooks/useAuth.jsx';
import ImageViewer from '../common/ImageViewer';
import MarkupCanvas from '../common/MarkupCanvas';
import StatusBadge from '../common/StatusBadge';
import SchedulePicker from './SchedulePicker';
import ReminderPicker from './ReminderPicker';
import ChoreCreator from './ChoreCreator';
import CameraCapture from '../common/CameraCapture';
import { useBackHandler } from '../../hooks/useBackHandler';

const MIN_REJECTION = 10;
const MIN_REASON = 10;


const COMMENT_READERS = [
  { id: 'timber_lakes',     name: 'Timber Lakes',      image: '/characters/timber-lakes.jpg' },
  { id: 'grandpa_choreous', name: 'Grandpa Choragous', image: '/characters/grandpa.jpg' },
];

export default function ChoreDetail({ chore: initialChore, onClose, onRefresh, users, startRejecting = false }) {
  const { user } = useAuth();
  const ttsAvailable = user?.tts_available ?? false;
  const [ttsState, setTtsState] = useState('idle');
  const [aiTtsState, setAiTtsState] = useState('idle');
  const [prereqTtsState, setPrereqTtsState] = useState('idle');
  const [chore, setChore] = useState(initialChore);
  const [showHistory, setShowHistory]   = useState(false);
  const [showRefImages, setShowRefImages]     = useState(false);
  const [showProofImages, setShowProofImages] = useState(false);
  const [markupImg, setMarkupImg]         = useState(null);
  const [markupSource, setMarkupSource]   = useState(null); // 'proof' | 'reference'

  // Edit mode — opens ChoreCreator pre-filled
  const [editMode, setEditMode]         = useState(false);
  const [showReschedule, setShowReschedule] = useState(false);
  const [rescheduleReminders, setRescheduleReminders] = useState([]);

  // Delete panel state
  const [showDelete, setShowDelete]     = useState(false);
  const [deleteScope, setDeleteScope]   = useState('one');
  const [deleteReason, setDeleteReason] = useState('');
  const [deleteError, setDeleteError]   = useState('');

  // Fetch full chore (includes history) on open; also re-fetches after each action
  useEffect(() => {
    api.get(`/chores/${initialChore.id}`).then(setChore).catch(() => {});
  }, [initialChore.id]);

  // Open accordions when images are present — only ever opens, never closes.
  // No one-shot guard: runs on every chore.images update so a refresh after
  // markup save doesn't collapse a section that was already open.
  useEffect(() => {
    const images = chore.images || [];
    if (!images.length) return;
    if (images.some(i => i.image_type === 'proof')) setShowProofImages(true);
    if (images.some(i => i.image_type === 'reference' || i.image_type === 'markup')) setShowRefImages(true);
  }, [chore.images]);

  // Window availability check — rechecks every 30s so button enables automatically
  // The time window only applies ON the due date. Past-due chores are submittable
  // any time unless deadline_enforced=true (server enforces the hard close). This
  // mirrors backend chores.js POST /:id/submit. Regression trap: do NOT remove
  // the date check — it has come back twice now.
  function checkInWindow() {
    if (!chore.window_start || !chore.window_end) return true;
    const now = new Date();
    if (chore.due_date) {
      const d = new Date(chore.due_date);
      const dueDay = new Date(d.getFullYear(), d.getMonth(), d.getDate());
      const today  = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      if (today.getTime() !== dueDay.getTime()) {
        // Not on the due date — window doesn't apply. (deadline_enforced past-due
        // hard-block is enforced server-side; surfacing that here would duplicate.)
        return true;
      }
    }
    const nm  = now.getHours() * 60 + now.getMinutes();
    const toM = t => { const [h,m] = t.split(':').map(Number); return h*60+m; };
    const s = toM(chore.window_start), e = toM(chore.window_end);
    return e < s ? (nm >= s || nm <= e) : (nm >= s && nm <= e);
  }
  const [inWindow, setInWindow] = useState(() => checkInWindow());
  useEffect(() => {
    setInWindow(checkInWindow()); // re-evaluate immediately when chore loads/changes
    if (!chore.window_start || !chore.window_end) return;
    const id = setInterval(() => setInWindow(checkInWindow()), 30_000);
    return () => clearInterval(id);
  }, [chore.window_start, chore.window_end]);


  // Submission form
  const [submitting, setSubmitting] = useState(false);
  const [submitUnits, setSubmitUnits] = useState(chore.base_units || 1);
  const [submitUnitsEditing, setSubmitUnitsEditing] = useState(false);
  const [submitNote, setSubmitNote] = useState('');
  const [submitFiles, setSubmitFiles] = useState([]);
  const fileRef = useRef();
  const [showCamera, setShowCamera] = useState(false);

  // Rejection form
  const [rejecting, setRejecting] = useState(startRejecting);
  const [rejectNote, setRejectNote] = useState('');
  const [rejectError, setRejectError] = useState('');

  // Adjustment form
  const [adjusting, setAdjusting] = useState(false);
  const [adjUnits, setAdjUnits] = useState(chore.submitted_units || chore.base_units || 1);
  const [adjUnitsEditing, setAdjUnitsEditing] = useState(false);
  const [adjReason, setAdjReason] = useState('');
  const [adjError, setAdjError] = useState('');

  // Comment
  const [commentText, setCommentText] = useState('');

  // Submit-phrase audio indicator — green dot when the pre-recorded Grandpa phrase is cached.
  // Initialized from chore.submit_phrase_ready (set by GET /api/chores/:id).
  // Polls /api/tts/submit-phrase-status?text=... every 5s if not ready on load (max 60s).
  // No hashing — backend derives the filename from the text itself.
  const [phraseReady, setPhraseReady] = useState(chore.submit_phrase_ready ?? false);
  useEffect(() => {
    if (phraseReady || !chore.submit_phrase_text || !ttsAvailable) return;
    let cancelled = false;
    let polls = 0;
    async function check() {
      try {
        const r = await api.get(`/tts/submit-phrase-status?text=${encodeURIComponent(chore.submit_phrase_text)}`);
        if (!cancelled && r.ready) setPhraseReady(true);
      } catch {}
    }
    check();
    const id = setInterval(() => { if (++polls >= 12) clearInterval(id); else check(); }, 5000);
    return () => { cancelled = true; clearInterval(id); };
  }, [chore.submit_phrase_text, ttsAvailable]);

  // Back-button handlers for sub-views (innermost first)
  useBackHandler(() => setShowCamera(false),      showCamera);
  useBackHandler(() => setMarkupSource(null),     !!markupSource);
  useBackHandler(() => setShowReschedule(false),  showReschedule);
  useBackHandler(() => setEditMode(false),        editMode);

  const isParent = user.role !== 'child';
  const isOwner  = user.id === chore.assigned_user_id;
  const overdue  = isOverdue(chore);
  const st = getStatus(chore.status, overdue);
  const isFuture = chore.due_date && (() => {
    const due = new Date(chore.due_date);
    const dueDay = new Date(due.getFullYear(), due.getMonth(), due.getDate());
    const today  = new Date(); today.setHours(0, 0, 0, 0);
    return dueDay > today;
  })();

  const refImages    = (chore.images || []).filter(i => i.image_type === 'reference');
  const proofImages  = (chore.images || []).filter(i => i.image_type === 'proof');
  const markupImages = (chore.images || []).filter(i => i.image_type === 'markup');

  // Build map: reference image id → its latest markup (so we display markup in-place)
  const markupByRefId = {};
  markupImages.forEach(m => {
    if (m.parent_image_id) {
      const prev = markupByRefId[m.parent_image_id];
      if (!prev || m.id > prev.id) markupByRefId[m.parent_image_id] = m;
    }
  });
  // For display: show markup version in place of its source reference image
  const displayRefImages = refImages.map(ref => markupByRefId[ref.id] || ref);
  // Originals that were marked up (kept for history, shown collapsed below)
  const markedUpOriginals = refImages.filter(ref => markupByRefId[ref.id]);

  const rejectionNotes = (chore.notes || []).filter(n => n.note_type === 'rejection');
  const taskNotes      = (chore.notes || []).filter(n => n.note_type === 'task');
  // Rejection reasons live in the SAME flow as comments (same layout), just shown in red.
  const comments       = (chore.notes || []).filter(n => n.note_type === 'comment' || n.note_type === 'rejection' || n.note_type === 'character_comment')
    .sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
  const adjNotes       = (chore.notes || []).filter(n => n.note_type === 'adjustment');
  const aiReview = (() => {
    const n = (chore.notes || []).find(n => n.note_type === 'ai_review');
    if (!n) return null;
    try { return JSON.parse(n.note_text); } catch { return null; }
  })();

  const history = [...(chore.history || [])].sort((a,b) => new Date(b.created_at) - new Date(a.created_at));

  const payAmount = currency((chore.adjusted_units || chore.base_units) * chore.rate_per_unit);

  async function handleApprove() {
    try {
      await api.post(`/chores/${chore.id}/approve`);
      onRefresh();
      onClose();
    } catch (err) {
      alert(err.message || 'Failed to approve');
    }
  }

  async function handleReject() {
    if (rejectNote.trim().length < MIN_REJECTION) {
      setRejectError(`Minimum ${MIN_REJECTION} characters required`);
      return;
    }
    try {
      await api.post(`/chores/${chore.id}/reject`, { rejection_note: rejectNote.trim() });
    } catch (err) {
      // Was unhandled: a failed reject looked like a dead button (2026-11-06).
      setRejectError(err.message || 'Reject failed - try again');
      return;
    }
    onRefresh();
    onClose();
  }

  async function handleAdjust() {
    if (adjReason.trim().length < MIN_REASON) {
      setAdjError(`Minimum ${MIN_REASON} characters required`);
      return;
    }
    await api.post(`/chores/${chore.id}/adjust-payment`, {
      adjusted_units: adjUnits,
      adjustment_reason: adjReason.trim(),
    });
    onRefresh();
    onClose();
  }

  // Parent override: the chore still has to be done and submitted, but it pays $0.
  async function handleNoPay() {
    const reason = window.prompt('Pay $0 for this chore. Reason?', "Didn't attend school");
    if (reason === null) return;
    if (reason.trim().length < MIN_REASON) { alert(`Reason needs at least ${MIN_REASON} characters`); return; }
    try { await api.post(`/chores/${chore.id}/no-pay`, { reason: reason.trim() }); } catch (e) { alert(e.message || 'Failed'); return; }
    onRefresh();
    onClose();
  }
  async function handleForceSubmit() {
    if (!window.confirm('Mark this chore as submitted for the child? It will go to your approval list.')) return;
    try { await api.post(`/chores/${chore.id}/force-submit`); } catch (e) { alert(e.message || 'Failed'); return; }
    onRefresh();
    onClose();
  }
  async function handleRestorePay() {
    try { await api.post(`/chores/${chore.id}/no-pay`, { undo: true }); } catch (e) { alert(e.message || 'Failed'); return; }
    onRefresh();
    onClose();
  }

  async function handleAcceptAdj() {
    await api.post(`/chores/${chore.id}/accept-adjustment`);
    onRefresh();
    onClose();
  }

  async function handleSubmit() {
    // require_proof=false flow: no photo required, child taps "Mark Done"
    if (chore.require_proof === false ? false : submitFiles.length === 0) return;
    setSubmitting(true);

    // Speak the chore's assigned Grandpa phrase (unique per chore, seeded at creation).
    // Falls back to browser TTS if the cached MP3 isn't ready yet.
    let pickedCharacter = null;
    if (refImages.length > 0) {
      pickedCharacter = { id: 'grandpa_choreous' };
    }
    if (ttsAvailable && chore.submit_phrase_text) {
      speak(chore.submit_phrase_text, chore.submit_phrase_url ?? null);
    }

    try {
      const fd = new FormData();
      fd.append('units', submitUnits);
      if (submitNote) fd.append('notes', submitNote);
      if (pickedCharacter) fd.append('character_id', pickedCharacter.id);
      submitFiles.forEach(f => fd.append('images', f));
      await api.upload(`/chores/${chore.id}/submit`, fd);
      onRefresh();
      onClose();
    } catch (err) {
      alert(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleComment() {
    if (!commentText.trim()) return;
    await api.post(`/chores/${chore.id}/comment`, { note_text: commentText.trim() });
    setCommentText('');
    onRefresh();
  }

  async function handleMarkupSave(blob) {
    if (!markupImg) return;
    if (!blob) { alert('Markup save failed — could not export image from canvas.'); return; }
    const fd = new FormData();
    fd.append('images', blob, `markup_${Date.now()}.webp`);
    const wasProof = markupSource === 'proof';

    if (wasProof) {
      // Proof markup → saved as new reference photo (thumbnail), old refs pushed to end
      fd.append('image_type', 'reference');
      fd.append('source', 'proof_markup');
      if (markupImg.id) fd.append('parent_image_id', String(markupImg.id));
    } else {
      // Reference markup → saved as markup overlay (existing flow)
      fd.append('image_type', 'markup');
      if (markupImg.id) fd.append('parent_image_id', String(markupImg.id));
    }

    try {
      await api.upload(`/chores/${chore.id}/images`, fd);
    } catch (err) {
      alert('Failed to save markup: ' + (err.message || 'Unknown error'));
      return;
    }
    setMarkupImg(null);
    setMarkupSource(null);

    if (wasProof) {
      // Stay in ChoreDetail, refresh chore data so annotated image is visible,
      // and open the rejection form so parent can write a rejection note.
      const updated = await api.get(`/chores/${chore.id}`);
      setChore(updated);
      setShowRefImages(true);
      setRejecting(true);
    } else {
      onRefresh();
    }
  }

  function openMarkup(img, source) {
    setMarkupImg(img);
    setMarkupSource(source);
  }

  async function handleReschedule(val, deadlineEnf) {
    const fd = new FormData();
    fd.append('due_date', val || '');
    if (deadlineEnf !== undefined) fd.append('deadline_enforced', deadlineEnf ? '1' : '0');
    if (rescheduleReminders.length) fd.append('reminders', JSON.stringify(rescheduleReminders));
    const newChore = await api.upload(`/chores/${chore.id}/replace`, fd);
    setChore(newChore);
    setShowReschedule(false);
    setRescheduleReminders([]);
    onRefresh();
  }

  async function handleDelete() {
    if (deleteReason.trim().length < 10) { setDeleteError('Minimum 10 characters required'); return; }
    const isRepeating = chore.repeat_type && chore.repeat_type !== 'none';
    await api.delete(`/chores/${chore.id}`, {
      delete_reason: deleteReason.trim(),
      ...(isRepeating ? { scope: deleteScope } : {}),
    });
    onRefresh();
    onClose();
  }

  function speakPrereqs() {
    if (prereqTtsState === 'playing') { stopSpeak(); setPrereqTtsState('idle'); return; }
    const parts = chore.prerequisites.map(pr => {
      const done = ['approved', 'paid'].includes(pr.status);
      return `${pr.task_name} — ${done ? 'done' : 'not yet done'}`;
    });
    const allDone = chore.prerequisites.every(pr => ['approved', 'paid'].includes(pr.status));
    const text = allDone
      ? `All required chores are complete. This chore required: ${parts.join(', ')}.`
      : `This chore requires ${parts.join(', ')}.`;
    speak(text, null, setPrereqTtsState);
  }

  function speakChore() {
    if (ttsState === 'playing') { stopSpeak(); return; }
    if (ttsState === 'loading') return;
    // Two-track playlist: main chore audio, then notes addendum if present.
    // Backend renders both as separate cached MP3s so editing a note doesn't
    // invalidate the main file. (recacheChoreTts pre-caches both.)
    const list = [];
    if (chore.task_audio_text) {
      list.push({ url: chore.task_audio_url ?? null, text: chore.task_audio_text });
    } else {
      const fallback = [
        chore.task_name,
        chore.is_paid_chore ? `Payment: ${payAmount}` : null,
        `Status: ${st.label}`,
        ...rejectionNotes.map(n => `Rejection: ${n.note_text}`),
      ].filter(Boolean).join('. ');
      list.push({ url: null, text: fallback });
    }
    const notesFallback = taskNotes.map(n => n.note_text).filter(Boolean).join('. ');
    if (chore.notes_audio_text || notesFallback) {
      list.push({
        url: chore.notes_audio_url ?? null,
        text: chore.notes_audio_text || notesFallback,
      });
    }
    speakPlaylist(list, setTtsState);
  }

  // Edit mode — swap to ChoreCreator pre-filled
  if (editMode) {
    return (
      <ChoreCreator
        initialChore={chore}
        users={users || []}
        onClose={() => setEditMode(false)}
        onSaved={(updated) => {
          setChore(updated);
          setEditMode(false);
          onRefresh();
        }}
      />
    );
  }

  // Reschedule — single screen: clock + reminders
  if (showReschedule) {
    return (
      <SchedulePicker
        initialValue={chore.due_date ? toLocalIso(chore.due_date) : ''}
        onSelect={handleReschedule}
        onClose={() => { setShowReschedule(false); setRescheduleReminders([]); }}
        renderExtra={currentDue => (
          <>
            <div className="section-header" style={{ marginTop: '.5rem' }}>🔔 Reminders</div>
            <ReminderPicker
              dueDate={currentDue}
              value={rescheduleReminders}
              onChange={setRescheduleReminders}
            />
          </>
        )}
      />
    );
  }

  if (markupImg) {
    return (
      <div style={{ height:'100%', display:'flex', flexDirection:'column', padding:'1rem', gap:'.75rem' }}>
        <h3>Markup Image</h3>
        <MarkupCanvas image={markupImg} onSave={handleMarkupSave} onCancel={() => { setMarkupImg(null); setMarkupSource(null); }} />
        {markupSource === 'proof' && (
          <p style={{ fontSize: '.82rem', color: 'var(--accent)', textAlign: 'center', marginTop: '-.25rem' }}>
            💾 Save will promote this proof image to Reference Photo (thumbnail) — existing refs move to end
          </p>
        )}
      </div>
    );
  }

  return (
    <>
    <div style={{ flex:1, minHeight:0, display:'flex', flexDirection:'column' }}>
      {/* Header */}
      <div className="modal-header">
        <button className="btn btn-ghost btn-icon" onClick={onClose}>✕</button>
        <div style={{ flex:1 }}>
          <div style={{ display:'flex', alignItems:'center', gap:'.5rem', flexWrap:'wrap' }}>
            <h2 style={{ fontSize:'1.1rem' }}>{chore.task_name}</h2>
            <StatusBadge chore={chore} />
          </div>
          {chore.assigned_user_name && isParent && (
            <div style={{ fontSize:'.82rem', color:'var(--text2)' }}>Assigned to {chore.assigned_user_name}</div>
          )}
        </div>
        <div style={{ textAlign:'right' }}>
          <div style={{ fontWeight:700, fontSize:'1.1rem', color: chore.is_paid_chore ? 'var(--success)' : 'var(--text2)' }}>
            {chore.is_paid_chore ? payAmount : 'Unpaid'}
          </div>
          {chore.due_date && (
            <div style={{ fontSize:'.78rem', color: overdue ? 'var(--danger)' : 'var(--text2)' }}>
              {overdue ? '⏰ Overdue' : `📅 Due ${new Date(chore.due_date).toLocaleString()}`}
            </div>
          )}
        </div>
      </div>

      {/* Body */}
      <div className="modal-body" style={{ display:'flex', flexDirection:'column', gap:'1rem' }}>

        {/* TTS */}
        <button className="tts-btn" style={{ alignSelf:'flex-start' }} onClick={speakChore} disabled={ttsState === 'loading'}>
          {ttsState === 'loading' ? '⏳' : ttsState === 'playing' ? '⏹' : '🔊'} {ttsState === 'playing' ? 'Stop' : 'Read Aloud'}
        </button>

        {/* Reference images — collapsed accordion */}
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
                <ImageViewer images={displayRefImages} still={isFinished(chore)} onMarkup={isParent ? (img) => openMarkup(img, 'reference') : null} />
                {markedUpOriginals.length > 0 && (
                  <details style={{ marginTop: '.5rem' }}>
                    <summary style={{ fontSize: '.78rem', color: 'var(--text2)', cursor: 'pointer', padding: '.25rem 0' }}>
                      📁 Original versions before markup ({markedUpOriginals.length})
                    </summary>
                    <ImageViewer images={markedUpOriginals} still={isFinished(chore)} />
                  </details>
                )}
              </>
            )}
          </section>
        )}

        {/* Task notes */}
        {taskNotes.length > 0 && (
          <section>
            <div className="section-header">📝 Instructions</div>
            {taskNotes.map((n, i) => (
              <div key={i} className="card" style={{ fontSize:'.95rem', lineHeight:1.6 }}>
                {n.note_text}
                <div style={{ fontSize:'.75rem', color:'var(--text2)', marginTop:'.25rem' }}>— {n.note_type}</div>
              </div>
            ))}
          </section>
        )}

        {/* Prerequisites */}
        {chore.prerequisites && chore.prerequisites.length > 0 && (
          <section>
            <div className="section-header" style={{ display:'flex', alignItems:'center', justifyContent:'space-between' }}>
              <span>🔗 Required Before Payout</span>
              {ttsAvailable && (
                <button className="tts-btn" style={{ fontSize:'.8rem', padding:'1px 3px' }}
                  onClick={speakPrereqs} disabled={prereqTtsState === 'loading'}>
                  {prereqTtsState === 'playing' ? '⏹' : '🔊'}
                </button>
              )}
            </div>
            {chore.prerequisites.map((pr, i) => (
              <div key={i} className="card" style={{ fontSize:'.9rem', padding:'.6rem .75rem' }}>
                <div style={{ display:'flex', alignItems:'center', gap:'.5rem' }}>
                  <span>{['approved','paid'].includes(pr.status) ? '✅' : '⏳'}</span>
                  <span style={{ fontWeight:500 }}>{pr.task_name}</span>
                  <span style={{ fontSize:'.75rem', color:'var(--text2)', marginLeft:'auto' }}>
                    {['approved','paid'].includes(pr.status) ? 'Done' : pr.status}
                  </span>
                </div>
                {pr.sub_prereqs && pr.sub_prereqs.length > 0 && (
                  <div style={{ marginLeft:'1.5rem', marginTop:'.3rem' }}>
                    {pr.sub_prereqs.map((sp, j) => (
                      <div key={j} style={{ fontSize:'.8rem', color:'var(--text2)', display:'flex', gap:'.4rem', alignItems:'center' }}>
                        └ {['approved','paid'].includes(sp.status) ? '✅' : '⏳'} {sp.task_name}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </section>
        )}

        {/* Payment adjustment info */}
        {chore.status === 'payment_adjusted' && (
          <section>
            <div className="section-header" style={{ color:'var(--warning)' }}>💲 Payment Adjustment</div>
            <div className="card" style={{ borderColor:'var(--warning)' }}>
              <p>Original: {currency((chore.submitted_units || chore.base_units) * chore.rate_per_unit)}</p>
              <p style={{ fontWeight:700 }}>Adjusted: {currency(chore.adjusted_units * chore.rate_per_unit)}</p>
              {chore.adjustment_reason && <p style={{ marginTop:'.5rem', color:'var(--text2)' }}>{chore.adjustment_reason}</p>}
            </div>
            {isOwner && (
              <div style={{ display:'flex', gap:'.75rem', marginTop:'.5rem' }}>
                <button className="btn btn-success btn-sm" onClick={handleAcceptAdj}>
                  ✓ Accept {currency(chore.adjusted_units * chore.rate_per_unit)}
                </button>
                <button className="btn btn-secondary btn-sm" onClick={() => fileRef.current?.click()}>
                  📷 Resubmit with More Proof
                </button>
              </div>
            )}
          </section>
        )}

        {/* AI character review */}
        {aiReview && (
          <section>
            <div className="section-header">🤖 AI Review</div>
            <MaybeCast collapse={user.role === 'parent' || user.role === 'admin'} review={aiReview}>
            {Array.isArray(aiReview.chat_log) && aiReview.chat_log.length > 0 ? (
              /* Data-driven: one card per chat_log entry, drawn exactly as listed (contracts.md). */
              <div className="card" style={{ padding:'.65rem .75rem' }}>
                <div style={{ display:'flex', alignItems:'center', gap:'.4rem', marginBottom:'.5rem' }}>
                  <span style={{
                    fontSize: '.72rem', padding: '2px 6px', borderRadius: 4, fontWeight:600, color:'#fff',
                    background: aiReview.verdict === 'done' ? 'var(--success)' : aiReview.verdict === 'not_done' ? 'var(--danger)' : 'var(--warning)',
                  }}>
                    {aiReview.verdict === 'done' ? '✓ Done' : aiReview.verdict === 'partial' ? '◐ Partly Done' : aiReview.verdict === 'not_done' ? '✗ Not Done' : aiReview.verdict === 'location_blocked' ? '📷 Unclear' : aiReview.verdict === 'wrong_scene' ? '🔍 Wrong Scene' : '? Unsure'}
                    {aiReview.confidence ? ` ${aiReview.confidence}%` : ''}
                  </span>
                  <button className="tts-btn" style={{ marginLeft:'auto' }} disabled={aiTtsState === 'loading'}
                    onClick={() => {
                      if (aiTtsState === 'playing') { stopSpeak(); return; }
                      speakPlaylist(aiReview.chat_log.map(l => ({ url: l.audio_url ?? null, text: l.text })), setAiTtsState);
                    }}>{aiTtsState === 'loading' ? '⏳ Play all' : aiTtsState === 'playing' ? '⏹ Stop' : '🔊 Play all'}</button>
                </div>
                {aiReview.chat_log.map((l, i) => (
                  <div key={i} style={{ display:'flex', gap:'.5rem', alignItems:'flex-start', padding:'.45rem 0', borderTop: i ? '1px solid var(--border)' : 'none' }}>
                    {l.image && <img src={l.image} alt={l.name}
                      style={{ width:56, height:56, borderRadius:6, objectFit:'cover', flexShrink:0 }} />}
                    <div style={{ minWidth:0, flex:1 }}>
                      <div style={{ fontWeight:700, color:'var(--accent)', fontSize:'.85rem' }}>{l.name}</div>
                      <p style={{ fontSize:'.88rem', fontStyle:'italic', margin:'.1rem 0 0', color:'var(--text2)' }}>{l.text}</p>
                    </div>
                    <button className="tts-btn" style={{ flexShrink:0 }} disabled={aiTtsState === 'loading'}
                      onClick={() => {
                        if (aiTtsState === 'playing') { stopSpeak(); return; }
                        speak(l.text, l.audio_url ?? null, setAiTtsState);
                      }}>🔊</button>
                  </div>
                ))}
                {aiReview.reason && (
                  <p style={{ fontSize:'.75rem', color:'var(--text3)', margin:'.4rem 0 0' }}>AI reason: {aiReview.reason}</p>
                )}
              </div>
            ) : (
            <div className="card" style={{ padding:'.65rem .75rem' }}>
              <div style={{ overflow:'hidden' }}>
                {ttsAvailable && (
                  <img src="/grandpa-choreous.jpg" alt="Grandpa Choragous"
                    style={{ float:'left', width:63, height:63, borderRadius:6, objectFit:'cover', marginRight:'.5rem', marginBottom:'.25rem' }} />
                )}
                <div style={{ minWidth:0 }}>
                  <div style={{ display:'flex', alignItems:'center', gap:'.4rem', marginBottom:'.35rem' }}>
                    {ttsAvailable && <span style={{ fontWeight:700, color:'var(--accent)' }}>{aiReview.character_name}</span>}
                    <span style={{
                      fontSize: '.72rem', padding: '2px 6px', borderRadius: 4, fontWeight:600, color:'#fff',
                      background: aiReview.verdict === 'done' ? 'var(--success)' : aiReview.verdict === 'not_done' ? 'var(--danger)' : 'var(--warning)',
                    }}>
                      {aiReview.verdict === 'done' ? '✓ Done' : aiReview.verdict === 'partial' ? '◐ Partly Done' : aiReview.verdict === 'not_done' ? '✗ Not Done' : aiReview.verdict === 'location_blocked' ? '📷 Unclear' : aiReview.verdict === 'wrong_scene' ? '🔍 Wrong Scene' : '? Unsure'}
                      {aiReview.confidence ? ` ${aiReview.confidence}%` : ''}
                    </span>
                    <button className="tts-btn" style={{ marginLeft:'auto' }} disabled={aiTtsState === 'loading'}
                      onClick={() => {
                        if (aiTtsState === 'playing') { stopSpeak(); return; }
                        // Three clips (generated verdict + two pooled) when present;
                        // older reviews only carry the single combined `speech`.
                        if (Array.isArray(aiReview.audio_playlist) && aiReview.audio_playlist.length) {
                          speakPlaylist(
                            aiReview.audio_playlist.map(i => ({ url: i.url ?? null, text: i.text })),
                            setAiTtsState
                          );
                        } else {
                          speak(aiReview.speech, aiReview.audio_url ?? null, setAiTtsState);
                        }
                      }}>{aiTtsState === 'loading' ? '⏳' : aiTtsState === 'playing' ? '⏹' : '🔊'}</button>
                  </div>
                  <p style={{ fontSize:'.88rem', fontStyle:'italic', margin:0, color:'var(--text2)' }}>{aiReview.speech}</p>
                  {aiReview.reason && (
                    <p style={{ fontSize:'.75rem', color:'var(--text3)', margin:'.4rem 0 0' }}>AI reason: {aiReview.reason}</p>
                  )}
                </div>
              </div>
            </div>
            )}
            </MaybeCast>
          </section>
        )}

        {/* Comments */}
        {comments.length > 0 && (
          <section>
            <div className="section-header">💬 Comments</div>
            {comments.map((n, i) => {
              // Stable per-comment pick (same comment, same reader): Timber or Grandpa.
              // A character's own comment (Catcha on Timber's chores): JSON note, he wrote it and voices it himself.
              let cc = null;
              if (n.note_type === 'character_comment') { try { cc = JSON.parse(n.note_text); } catch { cc = null; } }
              const who = cc ? { id: cc.speaker, name: cc.name, image: cc.image }
                : n.audio_url ? { id: n.read_by.speaker, name: n.read_by.name, image: n.read_by.image }
                : ((n.id ?? 0) + (n.note_text || '').length) % 2 ? COMMENT_READERS[0] : COMMENT_READERS[1];
              const bodyText = cc ? cc.text : n.note_text;
              // Writer's first name: server field, else the assignee when they wrote it.
              const writer = cc ? cc.name : (n.author_name || (n.user_id === chore.assigned_user_id ? chore.assigned_user_name : '') || '').split(' ')[0];
              return (
              <div key={i} style={{ display:'flex', gap:'.5rem', padding:'.5rem 0', borderBottom:'1px solid var(--border)' }}>
                <div style={{ flex:1 }}>
                  {/* The writer is the person who typed it; the character only READS it aloud. */}
                  <div style={{ display:'flex', alignItems:'flex-start', gap:'.35rem' }}>
                    <p style={{ fontSize:'.9rem', flex:1, margin:0, color: n.note_type === 'rejection' ? 'var(--danger)' : undefined }}>
                      {writer && <strong style={{ color: n.note_type === 'rejection' ? 'var(--danger)' : 'var(--text2)' }}>{writer}: </strong>}
                      {n.note_type === 'rejection' && <strong>🚫 Rejected: </strong>}{bodyText}
                    </p>
                    <button className="tts-btn" style={{ fontSize:'.8rem', padding:'1px 3px', flexShrink:0 }}
                      onClick={() => speak(bodyText, cc?.audio_url ?? n.audio_url ?? null, null, who.id)}>🔊</button>
                  </div>
                  <div style={{ display:'flex', alignItems:'center', gap:'.35rem', fontSize:'.72rem', color:'var(--text3)', marginTop:'.2rem' }}>
                    <span>{cc ? 'Voiced by' : 'Read aloud by'}</span>
                    <img src={who.image} alt="" style={{ width:18, height:18, borderRadius:4, objectFit:'cover' }} />
                    <span>{who.name}</span>
                  </div>
                  <div style={{ fontSize:'.75rem', color:'var(--text2)', marginTop:'.2rem' }}>{new Date(n.created_at).toLocaleString()}</div>
                </div>
              </div>
            );})}
          </section>
        )}

        {/* Comment input */}
        <div className="form-group">
          <label className="form-label">Add Comment</label>
          <div style={{ display:'flex', gap:'.5rem' }}>
            <input className="form-input" value={commentText} onChange={e => setCommentText(e.target.value)}
              placeholder="Type a comment…" />
            <button className="btn btn-secondary" onClick={handleComment}>Send</button>
          </div>
        </div>

        {/* ── SUBMISSION FORM (child, assigned/rejected/payment_adjusted) ── */}
        {isOwner && ['assigned','rejected','payment_adjusted'].includes(chore.status) && (
          isFuture && !isParent ? (
            <section>
              <div style={{ padding:'1rem', borderRadius:'var(--radius)', background:'rgba(124,58,237,.1)', border:'1px solid rgba(124,58,237,.3)', textAlign:'center', color:'var(--text2)' }}>
                ⏳ Available on {new Date(chore.due_date).toLocaleString([], { weekday:'long', month:'long', day:'numeric', hour:'numeric', minute:'2-digit' })}
              </div>
            </section>
          ) : (
            <section>
              <div className="section-header">📤 Submit Proof</div>

            {chore.require_proof === false ? (
              <p style={{ color:'var(--text2)', marginBottom:'.25rem', fontSize:'.85rem' }}>
                ✋ No photo required — tap below when complete.
              </p>
            ) : (
              <>
                {submitFiles.length > 0 && (
                  <p style={{ color:'var(--success)', marginBottom:'.5rem', fontWeight:600 }}>
                    ✓ {submitFiles.length} photo{submitFiles.length !== 1 ? 's' : ''} selected
                  </p>
                )}
                <div style={{ display:'flex', gap:'.5rem', marginBottom:'.25rem' }}>
                  <button type="button" className="btn btn-proof w-full"
                    onClick={() => setShowCamera(true)}>
                    📷 Take Photo
                  </button>
                  <button type="button" className="btn btn-proof w-full"
                    onClick={() => fileRef.current?.click()}>
                    🖼️ Gallery
                  </button>
                </div>
                {submitFiles.length === 0 && (
                  <p style={{ fontSize:'.78rem', color:'var(--text2)', textAlign:'center', margin:'.25rem 0 0' }}>
                    At least one photo required
                  </p>
                )}
                <input ref={fileRef} type="file" accept="image/*" multiple hidden
                  onChange={e => setSubmitFiles(prev => [...prev, ...Array.from(e.target.files)])}
                />
              </>
            )}

            {/* Units (if advanced pay) */}
            {chore.is_paid_chore && (
              <div className="form-group" style={{ marginTop:'.75rem' }}>
                <label className="form-label">Units completed ({chore.rate_per_unit}/unit)</label>
                {submitUnitsEditing ? (
                  <input type="number" className="form-input" min="0" step="0.01" autoFocus
                    defaultValue={submitUnits}
                    style={{ width:120 }}
                    onBlur={e => { setSubmitUnits(parseFloat(e.target.value) || 0); setSubmitUnitsEditing(false); }}
                    onKeyDown={e => { if (e.key === 'Enter') e.target.blur(); }}
                  />
                ) : (
                  <div style={{ display:'flex', alignItems:'center', gap:'.5rem' }}>
                    <button className="btn btn-sm btn-secondary"
                      onClick={() => setSubmitUnits(u => Math.max(0, Math.round(u) - 1))}
                      style={{ width:36, fontWeight:700, fontSize:'1.1rem' }}>−</button>
                    <span onClick={() => setSubmitUnitsEditing(true)}
                      style={{ cursor:'pointer', fontWeight:700, fontSize:'1.1rem', minWidth:48, textAlign:'center',
                               padding:'.3rem .5rem', borderRadius:6, background:'var(--surface2)', border:'1px solid var(--border)' }}>
                      {submitUnits}
                    </span>
                    <button className="btn btn-sm btn-secondary"
                      onClick={() => setSubmitUnits(u => Math.round(u) + 1)}
                      style={{ width:36, fontWeight:700, fontSize:'1.1rem' }}>+</button>
                  </div>
                )}
                <div style={{ fontSize:'.82rem', color:'var(--success)', marginTop:'.35rem' }}>
                  = {((parseFloat(submitUnits)||0) * chore.rate_per_unit).toFixed(2)} ₢
                </div>
              </div>
            )}

            <div className="form-group" style={{ marginTop:'.75rem' }}>
              <label className="form-label">Note (optional)</label>
              <textarea className="form-textarea" rows={2} value={submitNote}
                onChange={e => setSubmitNote(e.target.value)} placeholder="Any notes for the parent…" />
            </div>

            {!inWindow && chore.window_start && chore.window_end && (
              <div style={{ marginTop:'.75rem', padding:'.5rem .75rem', borderRadius:'var(--radius-sm)', background:'rgba(124,58,237,.08)', border:'1px solid rgba(124,58,237,.2)', fontSize:'.85rem', color:'var(--text2)', textAlign:'center' }}>
                ⏰ Only available {fmt12h(chore.window_start)} – {fmt12h(chore.window_end)}
              </div>
            )}
            <button className="btn btn-primary btn-lg w-full" style={{ marginTop:'.75rem' }}
              onClick={handleSubmit}
              disabled={(chore.require_proof !== false && submitFiles.length === 0) || submitting || !inWindow}>
              {/* [Lavinia_claude BEGIN 2026-04-09T15:10] — voice-ready indicator dot */}
              {ttsAvailable && chore.submit_phrase_text && (
                <span title={phraseReady ? 'Voice ready' : 'Voice loading…'}
                  style={{ display:'inline-block', width:8, height:8, borderRadius:'50%',
                           background: phraseReady ? '#10b981' : '#64748b',
                           marginRight:6, verticalAlign:'middle', flexShrink:0,
                           boxShadow: phraseReady ? '0 0 6px #10b981' : 'none' }} />
              )}
              {/* [Lavinia_claude END 2026-04-09T15:10] */}
              {submitting ? '…Submitting' : (chore.require_proof === false ? '✓ Mark Done' : '📤 Submit for Approval')}
            </button>
            </section>
          )
        )}

        {/* ── PARENT ACTIONS ── */}
        {isParent && chore.status === 'submitted' && (
          <section>
            <div className="section-header">👨‍👩‍👧 Parent Actions</div>

            {chore.submitted_at && (
              <div style={{ fontSize:'.82rem', color:'var(--text2)', marginBottom:'.75rem', display:'flex', alignItems:'center', gap:'.4rem' }}>
                <span>📤 Submitted</span>
                <strong style={{ color:'var(--text)' }}>
                  {new Date(chore.submitted_at).toLocaleString([], { weekday:'short', month:'short', day:'numeric', hour:'numeric', minute:'2-digit' })}
                </strong>
              </div>
            )}

            {chore.prerequisites?.some(p => !['approved','paid'].includes(p.status)) && (
              <div style={{
                background:'rgba(239,68,68,.1)', border:'1px solid var(--danger)',
                borderRadius:8, padding:'.5rem .75rem', marginBottom:'.5rem',
                fontSize:'.85rem', color:'var(--danger)'
              }}>
                ⚠️ {chore.prerequisites.filter(p => !['approved','paid'].includes(p.status)).length} required chore(s) not yet done
              </div>
            )}
            <button className="btn btn-success w-full" style={{ marginBottom:'.75rem' }} onClick={() => handleApprove()}>
              ✓ Approve
            </button>

            {/* Adjustment */}
            {!adjusting ? (
              <button className="btn btn-secondary w-full" style={{ marginBottom:'.75rem' }} onClick={() => setAdjusting(true)}>
                💲 Adjust Payment
              </button>
            ) : (
              <div className="card" style={{ marginBottom:'.75rem' }}>
                <div className="form-group">
                  <label className="form-label">Adjusted Units (submitted: {chore.submitted_units})</label>
                  {adjUnitsEditing ? (
                    <input type="number" className="form-input" min="0" step="0.01" autoFocus
                      defaultValue={adjUnits}
                      style={{ width:120 }}
                      onBlur={e => { setAdjUnits(parseFloat(e.target.value) || 0); setAdjUnitsEditing(false); }}
                      onKeyDown={e => { if (e.key === 'Enter') e.target.blur(); }}
                    />
                  ) : (
                    <div style={{ display:'flex', alignItems:'center', gap:'.5rem' }}>
                      <button className="btn btn-sm btn-secondary"
                        onClick={() => setAdjUnits(u => Math.max(0, Math.round(u) - 1))}
                        style={{ width:36, fontWeight:700, fontSize:'1.1rem' }}>−</button>
                      <span onClick={() => setAdjUnitsEditing(true)}
                        style={{ cursor:'pointer', fontWeight:700, fontSize:'1.1rem', minWidth:48, textAlign:'center',
                                 padding:'.3rem .5rem', borderRadius:6, background:'var(--surface2)', border:'1px solid var(--border)' }}>
                        {adjUnits}
                      </span>
                      <button className="btn btn-sm btn-secondary"
                        onClick={() => setAdjUnits(u => Math.round(u) + 1)}
                        style={{ width:36, fontWeight:700, fontSize:'1.1rem' }}>+</button>
                    </div>
                  )}
                  {/* Quick round buttons */}
                  <div style={{ display:'flex', gap:'.4rem', marginTop:'.5rem', flexWrap:'wrap' }}>
                    {[Math.floor(chore.submitted_units), Math.round(chore.submitted_units), Math.ceil(chore.submitted_units)]
                      .filter((v,i,a) => a.indexOf(v) === i && v >= 0)
                      .map(v => (
                        <button key={v} className="btn btn-sm btn-secondary" onClick={() => { setAdjUnits(v); setAdjUnitsEditing(false); }}>
                          {v === Math.floor(chore.submitted_units) ? `↓ ${v}` : v === Math.ceil(chore.submitted_units) ? `↑ ${v}` : `~ ${v}`}
                        </button>
                      ))
                    }
                  </div>
                  <div style={{ fontSize:'.85rem', color:'var(--text2)', marginTop:'.25rem' }}>
                    = {currency(adjUnits * chore.rate_per_unit)}
                  </div>
                </div>
                <div className="form-group" style={{ marginTop:'.75rem' }}>
                  <label className="form-label">Reason for Adjustment *</label>
                  <textarea className={`form-textarea ${adjError ? 'error' : ''}`} rows={2}
                    value={adjReason} onChange={e => { setAdjReason(e.target.value); setAdjError(''); }}
                    placeholder={`Minimum ${MIN_REASON} characters required…`} />
                  {adjError && <div className="form-error">⚠️ {adjError}</div>}
                </div>
                <div style={{ display:'flex', gap:'.5rem', marginTop:'.75rem' }}>
                  <button className="btn btn-secondary btn-sm" onClick={() => setAdjusting(false)}>Cancel</button>
                  <button className="btn btn-warning btn-sm" onClick={handleAdjust}>Submit Adjustment</button>
                </div>
              </div>
            )}

            {/* Rejection */}
            {!rejecting ? (
              <button className="btn btn-danger w-full" onClick={() => setRejecting(true)}>
                🚫 Reject
              </button>
            ) : (
              <div className="card" style={{ borderColor:'var(--danger)' }}>
                <div className="form-group">
                  <label className="form-label">Rejection Reason *</label>
                  <textarea className={`form-textarea ${rejectError ? 'error' : ''}`} rows={3} autoFocus
                    value={rejectNote} onChange={e => { setRejectNote(e.target.value); setRejectError(''); }}
                    placeholder={`Minimum ${MIN_REJECTION} characters…`} />
                  {rejectError && <div className="form-error">⚠️ {rejectError}</div>}
                  <div style={{ fontSize:'.78rem', color:'var(--text2)', marginTop:'.2rem' }}>
                    {rejectNote.length}/{MIN_REJECTION} min characters
                  </div>
                </div>
                <div style={{ display:'flex', gap:'.5rem', marginTop:'.75rem' }}>
                  <button className="btn btn-secondary btn-sm" onClick={() => setRejecting(false)}>Cancel</button>
                  <button className="btn btn-danger btn-sm"
                    onClick={handleReject}
                    disabled={rejectNote.trim().length < MIN_REJECTION}>
                    Reject
                  </button>
                </div>
              </div>
            )}
          </section>
        )}

        {/* ── PARENT: OVERRIDE DECISION (approve a rejected chore; or pay $0 but still require the chore) ── */}
        {isParent && (['assigned','rejected'].includes(chore.status) || (chore.is_paid_chore && ['submitted','payment_adjusted','approved'].includes(chore.status))) && (
          <section>
            <div className="section-header">👨‍👩‍👧 Override Decision</div>
            {chore.status === 'rejected' && (
              <>
                <p style={{ fontSize:'.88rem', color:'var(--text2)', marginBottom:'.75rem' }}>
                  This chore was rejected. You can approve it directly without requiring resubmission.
                </p>
                <button className="btn btn-success w-full" style={{ marginBottom:'.5rem' }} onClick={handleApprove}>
                  ✓ Override &amp; Approve
                </button>
              </>
            )}
            {['assigned','rejected'].includes(chore.status) && (
              <button className="btn btn-warning w-full" style={{ marginBottom:'.5rem' }} onClick={handleForceSubmit}>
                ⏩ Force submit (no resubmit needed)
              </button>
            )}
            {chore.is_paid_chore && (chore.adjusted_units != null && Number(chore.adjusted_units) === 0 ? (
              <>
                <p style={{ fontSize:'.88rem', color:'var(--text2)', marginBottom:'.5rem' }}>
                  Pays $0{chore.adjustment_reason ? ` — ${chore.adjustment_reason}` : ''}. Still has to be submitted.
                </p>
                <button className="btn btn-secondary w-full" onClick={handleRestorePay}>💲 Restore pay</button>
              </>
            ) : (
              <button className="btn btn-secondary w-full" onClick={handleNoPay}>🚫 Override: No pay (still must submit)</button>
            ))}
          </section>
        )}

        {/* ── PARENT: EDIT / RESCHEDULE / DELETE ── */}
        {isParent && chore.status !== 'deleted' && (
          <section>
            <div className="section-header">🔧 Manage Chore</div>

            {!showDelete && (
              <div style={{ display:'flex', gap:'.5rem', flexWrap:'wrap', marginBottom:'.5rem' }}>
                <button className="btn btn-secondary btn-sm" onClick={() => setEditMode(true)}>
                  ✏️ Edit
                </button>
                <button className="btn btn-secondary btn-sm" onClick={() => setShowReschedule(true)}>
                  📅 Reschedule
                </button>
                <button className="btn btn-sm" style={{ background:'rgba(239,68,68,.15)', color:'var(--danger)', border:'1px solid rgba(239,68,68,.3)' }}
                  onClick={() => setShowDelete(true)}>🗑️ Delete</button>
              </div>
            )}

            {showDelete && (
              <div className="card" style={{ borderColor:'var(--danger)' }}>
                <div style={{ fontWeight:600, color:'var(--danger)', marginBottom:'.5rem' }}>
                  ⚠️ Delete "{chore.task_name}"?
                </div>

                {chore.repeat_type && chore.repeat_type !== 'none' && (
                  <div style={{ display:'flex', gap:'.5rem', marginBottom:'.75rem' }}>
                    <button
                      className={`btn btn-sm ${deleteScope === 'one' ? 'btn-danger' : 'btn-secondary'}`}
                      onClick={() => setDeleteScope('one')}>
                      Just this one
                    </button>
                    <button
                      className={`btn btn-sm ${deleteScope === 'all' ? 'btn-danger' : 'btn-secondary'}`}
                      onClick={() => setDeleteScope('all')}>
                      All repeating
                    </button>
                  </div>
                )}

                <p style={{ fontSize:'.85rem', color:'var(--text2)', marginBottom:'.75rem' }}>
                  {chore.repeat_type && chore.repeat_type !== 'none' && deleteScope === 'all'
                    ? 'All pending and future repeating instances will be archived.'
                    : 'This chore will be archived. It can be viewed in Complete History. Proof of work is preserved.'}
                </p>
                <div className="form-group" style={{ marginBottom:'.75rem' }}>
                  <label className="form-label">Reason for deletion *</label>
                  <textarea className={`form-textarea ${deleteError ? 'error' : ''}`} rows={2}
                    value={deleteReason}
                    onChange={e => { setDeleteReason(e.target.value); setDeleteError(''); }}
                    placeholder="Minimum 10 characters…" />
                  {deleteError && <div className="form-error">⚠️ {deleteError}</div>}
                </div>
                <div style={{ display:'flex', gap:'.5rem' }}>
                  <button className="btn btn-secondary btn-sm" onClick={() => { setShowDelete(false); setDeleteScope('one'); }}>Cancel</button>
                  <button className="btn btn-danger btn-sm" onClick={handleDelete}>Confirm Delete</button>
                </div>
              </div>
            )}
          </section>
        )}

        {/* Proof images — collapsed accordion, below all actions */}
        {proofImages.length > 0 && (
          <section>
            <div className="collapse-header" onClick={() => setShowProofImages(o => !o)}>
              <span className={`collapse-arrow ${showProofImages ? 'open' : ''}`}>▼</span>
              ✅ Proof of Work ({proofImages.length})
              {chore.submitted_units && (
                <span style={{ fontSize: '.72rem', color: 'var(--text2)', marginLeft: '.5rem' }}>
                  {chore.submitted_units} unit{chore.submitted_units !== 1 ? 's' : ''} submitted
                </span>
              )}
            </div>
            {showProofImages && (
              <ImageViewer images={proofImages} onMarkup={isParent ? (img) => openMarkup(img, 'proof') : null} />
            )}
          </section>
        )}

        {/* ── HISTORY ── */}
        <section>
          <div className="collapse-header" onClick={() => setShowHistory(h => !h)}>
            <span className={`collapse-arrow ${showHistory ? 'open' : ''}`}>▼</span>
            History ({history.length})
          </div>
          {showHistory && (
            <div>
              {history.map((h, i) => (
                <div key={i} className="history-item">
                  <span className="history-time">{formatHistoryTime(h.created_at)}</span>
                  <span className="history-user">{h.user_name}</span>
                  <span className="history-action">{h.description}</span>
                </div>
              ))}
            </div>
          )}
        </section>

      </div>
    </div>

    {showCamera && (
      <CameraCapture
        onCapture={files => { setSubmitFiles(prev => [...prev, ...files]); setShowCamera(false); }}
        onClose={() => setShowCamera(false)}
        userRole={user.role}
      />
    )}
    </>
  );
}

import React, { useState, useRef, useEffect } from 'react';
import { api, imageUrl, toLocalIso } from '../../utils/api';
import SchedulePicker from './SchedulePicker';
import ReminderPicker from './ReminderPicker';
import MarkupCanvas from '../common/MarkupCanvas';
import CameraCapture from '../common/CameraCapture';
import BulkChoreResult from './BulkChoreResult';
import CompletedExamples from './CompletedExamples';
import { useBackHandler } from '../../hooks/useBackHandler';
import { useAuth } from '../../hooks/useAuth.jsx';

const DAYS = ['S','M','T','W','T','F','S'];
const DAYS_FULL = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];

function formatDueDate(iso) {
  if (!iso) return null;
  return new Date(iso).toLocaleString([], { weekday:'short', month:'short', day:'numeric', hour:'numeric', minute:'2-digit' });
}

// Converts a stored ISO timestamp to local datetime-local input format (YYYY-MM-DDTHH:MM)

// ── Main ChoreCreator ────────────────────────────────────────────────────────
// initialChore: when provided, component runs in edit mode (PATCH instead of POST)
export default function ChoreCreator({ onClose, onCreated, onSaved, users, initialChore, seriesEdit = false }) {
  const isEdit = !!initialChore;
  const { user: currentUser } = useAuth();

  // Helper: get first task note from initialChore
  function getInitialNote() {
    if (!initialChore) return '';
    const taskNote = (initialChore.notes || []).find(n => n.note_type === 'task');
    return taskNote ? taskNote.note_text : '';
  }
  // ─ Images (field order #1) ─
  const [removedIds, setRemovedIds] = useState([]);
  const existingRefImages = isEdit ? (initialChore.images || []).filter(i => i.image_type === 'reference' && !removedIds.includes(i.id)) : [];
  const [images, setImages] = useState([]);       // new File objects to upload
  const [markupImg, setMarkupImg] = useState(null); // {src, index, isExisting}
  const [showCamera, setShowCamera] = useState(false);
  const fileRef = useRef();

  // ─ Task Name (#2) ─
  const [taskName, setTaskName] = useState(isEdit ? (initialChore.task_name || '') : '');
  const [taskNameError, setTaskNameError] = useState('');

  // ─ Assigned To (#3) ─
  const [assignedTo, setAssignedTo] = useState(isEdit ? String(initialChore.assigned_user_id || '') : '');
  const [assignedError, setAssignedError] = useState('');

  // ─ Notes (#4) ─
  const [notes, setNotes] = useState(isEdit ? getInitialNote() : '');
  const [catchaComment, setCatchaComment] = useState(false);   // tick box: have Catcha comment on this chore

  // ─ Notifications (#5 — moved above schedule) ─
  const [notifyOnAssign, setNotifyOnAssign] = useState(true);
  // Repeat-reminder ('nag') interval in minutes, starting at the due time. 'off' = never.
  const [nagMode, setNagMode] = useState(
    !isEdit ? 'hourly'
      : initialChore.nag_interval_minutes == null ? 'off'
      : initialChore.nag_escalate ? 'escalate' : initialChore.nag_interval_minutes === 1440 ? 'daily' : 'hourly');

  // ─ Schedule / Due Date (#6) ─
  const [dueDate, setDueDate] = useState(
    isEdit && initialChore.due_date ? toLocalIso(initialChore.due_date) : ''
  );
  const [deadlineEnforced, setDeadlineEnforced] = useState(isEdit ? !!initialChore.deadline_enforced : false);
  const [requireProof, setRequireProof] = useState(isEdit && initialChore.require_proof !== undefined ? !!initialChore.require_proof : true);
  // Separate from deadlineEnforced on purpose — that one forfeits pay, this one just
  // makes an unsubmitted chore disappear after N days past due (e.g. tubby, shower).
  const [autoRemoveEnabled, setAutoRemoveEnabled] = useState(isEdit ? initialChore.auto_remove_days != null : false);
  const [autoRemoveDays, setAutoRemoveDays] = useState(isEdit && initialChore.auto_remove_days != null ? String(initialChore.auto_remove_days) : '7');
  const [showSchedulePicker, setShowSchedulePicker] = useState(false);

  // ─ Payment (#7) ─
  const [isPaid, setIsPaid] = useState(isEdit ? !!initialChore.is_paid_chore : false);
  const [unpaidReason, setUnpaidReason] = useState('');
  const [unpaidReasonError, setUnpaidReasonError] = useState('');
  const [ratePerUnit, setRatePerUnit] = useState(isEdit ? (initialChore.rate_per_unit != null ? String(initialChore.rate_per_unit) : '1.00') : '1.00');
  const [rateEditing, setRateEditing] = useState(false);
  const [baseUnits, setBaseUnits] = useState(isEdit ? (initialChore.base_units != null ? initialChore.base_units : 1) : 1);
  const [unitsEditing, setUnitsEditing] = useState(false);
  const [payImmediately, setPayImmediately] = useState(isEdit ? !!initialChore.pay_immediately : false);

  // ─ Reminders (#7b — between Schedule and Payment) ─
  const [reminders, setReminders] = useState([]);

  // ─ Repeat (#8) ─
  const [skipAiReview, setSkipAiReview] = useState(isEdit ? !!initialChore.skip_ai_review : false);
  const [repeatType, setRepeatType] = useState(isEdit ? (initialChore.repeat_type || 'none') : 'none');
  const [repeatInterval, setRepeatInterval] = useState(isEdit ? (initialChore.repeat_interval || 1) : 1);
  const [repeatDays, setRepeatDays] = useState(isEdit ? (initialChore.repeat_days || []) : []);
  // A multi-day weekly chore is one chain per weekday, so a single chore only knows
  // ITS day. Load the whole series' weekdays so every day shows and can be changed
  // (2026-11-06: "edit only shows one day, can't make a 5-day chore Thu+Fri").
  useEffect(() => {
    if (!isEdit || initialChore.repeat_type !== 'weekly' || !initialChore.series_id) return;
    api.get('/chores/repeating').then(list => {
      const hit = Array.isArray(list) && list.find(x => x.series_id === initialChore.series_id);
      if (hit && Array.isArray(hit.repeat_days) && hit.repeat_days.length) setRepeatDays(hit.repeat_days);
    }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Monthly: array of days-of-month (supports multi-day like [14, 28])
  const [repeatDoms, setRepeatDoms] = useState(
    isEdit ? (initialChore.repeat_days?.length ? initialChore.repeat_days : [initialChore.repeat_day_of_month || 1]) : [1]
  );

  // ─ Time Window (#6b — optional) ─
  const [windowStart, setWindowStart] = useState(isEdit ? (initialChore.window_start || '') : '');
  const [windowEnd,   setWindowEnd]   = useState(isEdit ? (initialChore.window_end   || '') : '');

  // ─ Prerequisites (#9 — after Repeat) ─
  const [prereqIds, setPrereqIds] = useState(
    isEdit && initialChore.prerequisites ? initialChore.prerequisites.map(p => p.required_chore_id || p.id) : []
  );
  const [showPrereqPicker, setShowPrereqPicker] = useState(false);
  const [availableChores, setAvailableChores] = useState([]);

  // ─ Bulk detect mode ─
  const [bulkMode, setBulkMode] = useState(false);
  const [bulkProposals, setBulkProposals] = useState(null); // null | {session_key, proposals[], image_count}
  const [detecting, setDetecting] = useState(false);
  const [detectProgress, setDetectProgress] = useState(null);   // {done,total} while batches run
  const [bulkConfigured, setBulkConfigured] = useState(false);
  const [bulkTier, setBulkTier] = useState('mid');
  const [bulkUsage, setBulkUsage] = useState(0);
  const [bulkBalanceWarning, setBulkBalanceWarning] = useState(false);
  const [tierSaving, setTierSaving] = useState(false);
  const [guideRails, setGuideRails] = useState('');
  const [bulkNotes, setBulkNotes] = useState('');
  const [bulkFlash, setBulkFlash] = useState(false);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  // [Calista_claude BEGIN] — edit-scope picker state
  const [showScopePicker, setShowScopePicker] = useState(false);
  // [Calista_claude END]

  // Wake Chatterbox server so it's warm by the time the chore is saved
  useEffect(() => { api.post('/tts/wake').catch(() => {}); }, []);

  // Check if bulk detection is available (admin/parent only)
  useEffect(() => {
    if (currentUser?.role === 'admin' || currentUser?.role === 'parent') {
      api.get('/chores/bulk-detect/status')
        .then(data => {
          setBulkConfigured(!!data.configured);
          setBulkTier(data.tier || 'mid');
          setBulkUsage(data.usage || 0);
          setBulkBalanceWarning(!!data.balanceWarning);
        })
        .catch(() => setBulkConfigured(false));
    }
  }, [currentUser]);

  // Back-button: intercept for the form itself — confirm before discarding work
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const hasWork = !!(images.length || taskName.trim() || notes.trim() || assignedTo || bulkNotes.trim() || guideRails.trim());
  useBackHandler(() => {
    if (hasWork) { setConfirmDiscard(true); } else { onClose(); }
  }, !showCamera && !showSchedulePicker && !bulkProposals && !confirmDiscard);

  // Back-button handlers for sub-views (higher priority — registered after form handler)
  useBackHandler(() => setConfirmDiscard(false),     confirmDiscard);
  useBackHandler(() => setShowCamera(false),         showCamera);
  useBackHandler(() => setShowSchedulePicker(false), showSchedulePicker);
  useBackHandler(() => setBulkProposals(null),       !!bulkProposals);

  const assignableUsers = (users || []).filter(u => u.role !== 'kiosk');

  // Parent/admin chores are never paid — detect from selected assignee's role
  const selectedUser = assignableUsers.find(u => String(u.id) === String(assignedTo));
  const isParentChore = selectedUser && (selectedUser.role === 'parent' || selectedUser.role === 'admin');

  function handleImageAdd(e) {
    const files = Array.from(e.target.files);
    setImages(prev => [...prev, ...files].slice(0, 21));
  }

  function removeImage(i) {
    setImages(prev => prev.filter((_, idx) => idx !== i));
  }

  async function removeSavedImage(img) {
    const series = initialChore.repeat_type && initialChore.repeat_type !== 'none';
    if (!window.confirm(series ? 'Remove this photo from the whole repeating chore?' : 'Remove this photo?')) return;
    try {
      await api.delete(`/chores/${initialChore.id}/images/${img.id}`);
      setRemovedIds(prev => [...prev, img.id]);
    } catch (err) {
      setError(err.message || 'Could not remove the photo');
    }
  }

  function toggleDay(i) {
    setRepeatDays(prev => prev.includes(i) ? prev.filter(d => d !== i) : [...prev, i]);
  }

  function toggleDom(d) {
    setRepeatDoms(prev => prev.includes(d) ? (prev.length > 1 ? prev.filter(x => x !== d) : prev) : [...prev, d].sort((a,b)=>a-b));
  }

  function validate() {
    let ok = true;
    if (!bulkMode && !taskName.trim()) { setTaskNameError('Task name is required'); ok = false; }
    if (!assignedTo) { setAssignedError('Please select who this is for'); ok = false; }
    return ok;
  }

  async function handleMarkupSave(blob) {
    if (!markupImg) return;
    if (!blob) { setError('Markup save failed — could not export image from canvas.'); setMarkupImg(null); return; }
    if (markupImg.isExisting) {
      // Upload markup for an existing saved image
      const fd = new FormData();
      fd.append('images', blob, `markup_${Date.now()}.webp`);
      fd.append('image_type', 'markup');
      await api.upload(`/chores/${initialChore.id}/images`, fd);
    } else {
      // Add markup blob as an additional new image
      const markupFile = new File([blob], `markup_${Date.now()}.webp`, { type: 'image/webp' });
      setImages(prev => [...prev, markupFile]);
    }
    setMarkupImg(null);
  }

  async function handleBulkDetect() {
    setError('');
    setAssignedError('');
    if (!assignedTo) { setAssignedError('Please select who this is for'); return; }
    if (!images.length && !existingRefImages.length) { setError('Add at least one photo to detect chores'); return; }

    setDetecting(true);
    // More than 4 photos run in batches of 3 on the server; poll so the screen shows it is still working.
    const nPhotos = images.length + existingRefImages.length;
    const progressKey = `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    setDetectProgress({ done: 0, total: nPhotos > 4 ? Math.ceil(nPhotos / 3) : 1 });
    const poll = setInterval(async () => {
      try {
        const p = await api.get(`/chores/bulk-detect/progress/${progressKey}`);
        if (p && p.total > 0) setDetectProgress({ done: p.done, total: p.total });
      } catch { /* a missed poll is fine */ }
    }, 1500);
    try {
      const fd = new FormData();
      fd.append('progress_key', progressKey);
      images.forEach(f => fd.append('images', f));
      if (existingRefImages.length > 0) {
        fd.append('existing_image_paths', JSON.stringify(existingRefImages.map(i => i.image_path)));
      }
      if (guideRails.trim()) fd.append('guide_rails', guideRails.trim());
      if (bulkNotes.trim()) fd.append('bulk_notes', bulkNotes.trim());

      const data = await api.upload('/chores/bulk-detect', fd);
      setBulkProposals(data); // {session_key, proposals, image_count}
    } catch (err) {
      setError(err.message || 'Bulk detection failed');
    } finally {
      clearInterval(poll);
      setDetectProgress(null);
      setDetecting(false);
    }
  }

  // [Calista_claude BEGIN] — build edit FormData (shared by handleSave + submitWithScope)
  function buildEditFormData(scope) {
    const fd = new FormData();
    fd.append('task_name', taskName.trim());
    fd.append('assigned_user_id', assignedTo);
    fd.append('due_date', dueDate || '');
    fd.append('base_units', baseUnits);
    fd.append('rate_per_unit', ratePerUnit);
    fd.append('is_paid_chore', isPaid);
    if (!isPaid) fd.append('unpaid_reason', unpaidReason.trim());
    fd.append('pay_immediately', payImmediately);
    fd.append('deadline_enforced', deadlineEnforced);
    fd.append('auto_remove_days', autoRemoveEnabled ? (parseInt(autoRemoveDays) || 7) : '');
    fd.append('require_proof', requireProof);
    fd.append('nag_interval_minutes', nagMode === 'off' ? 'off' : nagMode === 'daily' ? '1440' : '60');
    fd.append('nag_escalate', nagMode === 'escalate');
    fd.append('repeat_type', repeatType);
    fd.append('skip_ai_review', repeatType !== 'none' && skipAiReview);
    fd.append('repeat_interval', repeatInterval);
    if (repeatType === 'weekly')  fd.append('repeat_days', JSON.stringify(repeatDays));
    if (repeatType === 'monthly') fd.append('repeat_days', JSON.stringify(repeatDoms));
    fd.append('window_start', windowStart);
    fd.append('window_end', windowEnd);
    if (notes.trim()) fd.append('notes', notes.trim());
    if (catchaComment) fd.append('catcha_comment', 'true');
    fd.append('reminders', JSON.stringify(reminders));
    if (scope) fd.append('scope', scope);
    fd.append('prerequisite_chore_ids', JSON.stringify(prereqIds));
    images.forEach(f => fd.append('images', f));
    return fd;
  }

  async function submitWithScope(scope) {
    setShowScopePicker(false);
    setSaving(true);
    try {
      const fd = buildEditFormData(scope);
      const chore = await api.upload(`/chores/${initialChore.id}/replace`, fd);
      (onSaved || onCreated)(chore);
    } catch (err) {
      setError(err.message || 'Failed to save changes');
    } finally {
      setSaving(false);
    }
  }
  // [Calista_claude END]

  async function handleSave() {
    setError('');
    setTaskNameError('');
    setAssignedError('');
    setUnpaidReasonError('');
    if (!validate()) return;

    setSaving(true);
    try {
      if (isEdit) {
        // [Calista_claude BEGIN] — show scope picker for repeating chores
        const isRepeating = initialChore.repeat_type && initialChore.repeat_type !== 'none';
        if (isRepeating && seriesEdit) {
          // Opened from the Hub's Repeating card: always the whole series.
          setSaving(false);
          await submitWithScope('all');
          return;
        }
        if (isRepeating) {
          setSaving(false);
          setShowScopePicker(true);
          return;
        }
        // Non-repeating edit: submit directly
        const fd = buildEditFormData(null);
        const chore = await api.upload(`/chores/${initialChore.id}/replace`, fd);
        (onSaved || onCreated)(chore);
        // [Calista_claude END]
      } else {
        // Create mode: POST new chore
        const fd = new FormData();
        fd.append('task_name', taskName.trim());
        fd.append('assigned_user_id', assignedTo);
        if (notes.trim()) fd.append('notes', notes.trim());
        if (catchaComment) fd.append('catcha_comment', 'true');
        fd.append('due_date', dueDate || '');
        fd.append('base_units', baseUnits);
        fd.append('rate_per_unit', ratePerUnit);
        fd.append('is_paid_chore', isPaid);
        if (!isPaid) fd.append('unpaid_reason', unpaidReason.trim());
        fd.append('pay_immediately', payImmediately);
        fd.append('repeat_type', repeatType);
        if (repeatType !== 'none' && skipAiReview) fd.append('skip_ai_review', 'true');
        fd.append('repeat_interval', repeatInterval);
        if (repeatType === 'weekly')  fd.append('repeat_days', JSON.stringify(repeatDays));
        if (repeatType === 'monthly') fd.append('repeat_days', JSON.stringify(repeatDoms));
        if (windowStart) fd.append('window_start', windowStart);
        if (windowEnd)   fd.append('window_end',   windowEnd);
        fd.append('deadline_enforced', deadlineEnforced);
        fd.append('auto_remove_days', autoRemoveEnabled ? (parseInt(autoRemoveDays) || 7) : '');
    fd.append('require_proof', requireProof);
        fd.append('nag_interval_minutes', nagMode === 'off' ? 'off' : nagMode === 'daily' ? '1440' : '60');
        fd.append('nag_escalate', nagMode === 'escalate');
        fd.append('notification_message', notifyOnAssign);
        if (reminders.length) fd.append('reminders', JSON.stringify(reminders));
        if (prereqIds.length) fd.append('prerequisite_chore_ids', JSON.stringify(prereqIds));
        images.forEach(f => fd.append('images', f));
        let chore;
        try {
          chore = await api.upload('/chores', fd);
        } catch (e) {
          // Rings during school: double confirm, then resend with confirm_school.
          if (!e.schoolConflict) throw e;
          const when = (e.times || []).map(t => new Date(t).toLocaleString()).join(', ');
          if (!window.confirm(`This will go off during school (${when}). The child could get detention. Continue?`)) { setSaving(false); return; }
          if (!window.confirm('Are you sure? Confirm again to create it with an alarm during school.')) { setSaving(false); return; }
          fd.append('confirm_school', 'true');
          chore = await api.upload('/chores', fd);
        }
        onCreated(chore);
      }
    } catch (err) {
      setError(err.message || (isEdit ? 'Failed to save changes' : 'Failed to create chore'));
    } finally {
      setSaving(false);
    }
  }

  // Bulk proposals review — full swap
  if (bulkProposals) {
    return (
      <BulkChoreResult
        proposals={bulkProposals.proposals}
        sessionKey={bulkProposals.session_key}
        sourceImages={images}
        choreParams={{
          assigned_user_id: assignedTo,
          base_units: baseUnits,
          rate_per_unit: ratePerUnit,
          is_paid_chore: isPaid,
          pay_immediately: payImmediately,
          catcha_comment: catchaComment || undefined,
          skip_ai_review: (repeatType !== 'none' && skipAiReview) || undefined,
          due_date: dueDate || null,
          repeat_type: repeatType !== 'none' ? repeatType : 'none',
          repeat_days: repeatType === 'weekly' ? JSON.stringify(repeatDays)
                     : repeatType === 'monthly' ? JSON.stringify(repeatDoms) : null,
          window_start: windowStart || null,
          window_end: windowEnd || null,
        }}
        users={assignableUsers}
        onDone={() => { setBulkProposals(null); if (onCreated) onCreated(); }}
        onCancel={() => setBulkProposals(null)}
      />
    );
  }

  // Markup canvas — full swap inside the modal shell
  if (markupImg) {
    return (
      <div style={{ flex:1, minHeight:0, display:'flex', flexDirection:'column', padding:'1rem', gap:'.75rem' }}>
        <h3>✏️ Markup Image</h3>
        <MarkupCanvas image={markupImg.src} onSave={handleMarkupSave} onCancel={() => setMarkupImg(null)} />
      </div>
    );
  }

  // Schedule picker — full swap inside the modal shell
  if (showSchedulePicker) {
    return (
      <SchedulePicker
        initialValue={dueDate}
        onSelect={(val, enf) => { setDueDate(val); setDeadlineEnforced(enf); }}
        onClose={() => setShowSchedulePicker(false)}
      />
    );
  }

  // Discard confirmation dialog
  if (confirmDiscard) {
    return (
      <div style={{ flex:1, display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', padding:'2rem', gap:'1rem' }}>
        <div style={{ fontSize:'2.5rem' }}>⚠️</div>
        <h3 style={{ textAlign:'center', margin:0 }}>Discard this chore?</h3>
        <p style={{ textAlign:'center', color:'var(--text2)', margin:0 }}>
          You'll lose everything you've entered.
        </p>
        <div style={{ display:'flex', gap:'.75rem', width:'100%', maxWidth:320 }}>
          <button className="btn btn-secondary" style={{ flex:1 }}
            onClick={() => setConfirmDiscard(false)}>
            Keep Editing
          </button>
          <button className="btn btn-danger" style={{ flex:1 }}
            onClick={onClose}>
            Discard
          </button>
        </div>
      </div>
    );
  }

  return (
    <div style={{ flex:1, minHeight:0, display:'flex', flexDirection:'column' }}>
      <div className="modal-header">
        <button className="btn btn-ghost btn-icon" onClick={() => hasWork ? setConfirmDiscard(true) : onClose()}>✕</button>
        <h2 style={{ flex:1 }}>{isEdit ? '✏️ Edit Chore' : 'New Chore'}</h2>
        {bulkMode ? (
          <button className="btn btn-primary" onClick={handleBulkDetect} disabled={detecting}>
            {detecting ? (detectProgress ? `⏳ ${detectProgress.done} of ${detectProgress.total} done — waiting on returns…` : '⏳ Detecting…') : '🔍 Detect & Create'}
          </button>
        ) : (
          <button className="btn btn-primary" onClick={handleSave} disabled={saving}>
            {saving ? '…' : isEdit ? '✓ Save' : '✓ Create'}
          </button>
        )}
      </div>

      <div className="modal-body" style={{ display:'flex', flexDirection:'column', gap:'1.25rem' }}>

        {error && <div className="form-error" style={{ padding:'.5rem', background:'rgba(239,68,68,.1)', borderRadius:8 }}>⚠️ {error}</div>}

        {/* ── 1. IMAGES ────────────────────────────────────────────────── */}
        <section>
          <div className="section-header">📷 Reference Images ({existingRefImages.length + images.length}/21)</div>
          {showCamera ? (
            <CameraCapture
              onCapture={files => { setImages(prev => [...prev, ...files]); setShowCamera(false); }}
              onClose={() => setShowCamera(false)}
              userRole={currentUser?.role}
            />
          ) : (
            <div style={{ display:'flex', gap:'.5rem', marginBottom:'.75rem' }}>
              <button type="button" className="btn btn-secondary w-full" onClick={() => setShowCamera(true)}>
                📷 Take Photo
              </button>
              <button type="button" className="btn btn-secondary w-full" onClick={() => fileRef.current?.click()}>
                🖼️ Gallery
              </button>
            </div>
          )}
          <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={handleImageAdd} />

          {/* Existing saved images (edit mode) */}
          {existingRefImages.length > 0 && (
            <div className="img-grid" style={{ marginBottom:'.5rem' }}>
              {existingRefImages.map((img, i) => {
                const src = imageUrl(img.image_path);
                return (
                  <div key={img.id} style={{ position:'relative' }}>
                    <img src={src} alt="" className="img-thumb" style={{ width:'100%' }} />
                    <button type="button" aria-label="Remove photo" onClick={() => removeSavedImage(img)}
                      style={{
                        position:'absolute', top:3, right:3,
                        background:'rgba(0,0,0,.7)', border:'none', color:'#fff',
                        borderRadius:'50%', width:28, height:28, fontSize:'.85rem', cursor:'pointer',
                        display:'flex', alignItems:'center', justifyContent:'center',
                      }}>✕</button>
                    <button onClick={() => setMarkupImg({ src, index: i, isExisting: true })}
                      style={{
                        position:'absolute', bottom:3, right:3,
                        background:'rgba(124,58,237,.85)', border:'none', color:'#fff',
                        borderRadius:'4px', padding:'2px 6px', fontSize:'.7rem', cursor:'pointer',
                      }}>✏️</button>
                  </div>
                );
              })}
            </div>
          )}

          {/* New images to upload */}
          {images.length > 0 && (
            <div className="img-grid">
              {images.map((f, i) => {
                const src = URL.createObjectURL(f);
                return (
                  <div key={i} style={{ position:'relative' }}>
                    <img src={src} alt="" className="img-thumb" style={{ width:'100%' }} />
                    <button onClick={() => removeImage(i)}
                      style={{
                        position:'absolute', top:3, right:3,
                        background:'rgba(0,0,0,.7)', border:'none', color:'#fff',
                        borderRadius:'50%', width:22, height:22, fontSize:'.75rem', cursor:'pointer',
                        display:'flex', alignItems:'center', justifyContent:'center',
                      }}>✕</button>
                    <button onClick={() => setMarkupImg({ src, index: i, isExisting: false })}
                      style={{
                        position:'absolute', bottom:3, right:3,
                        background:'rgba(124,58,237,.85)', border:'none', color:'#fff',
                        borderRadius:'4px', padding:'2px 6px', fontSize:'.7rem', cursor:'pointer',
                      }}>✏️</button>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* ── BULK MODE TOGGLE ──────────────────────────────────────────── */}
        {bulkConfigured && (images.length >= 1 || existingRefImages.length >= 1) && (currentUser?.role === 'admin' || currentUser?.role === 'parent') && (
          <section style={{ background:'var(--surface2)', borderRadius:'var(--radius-sm)', padding:'.65rem .85rem' }}>
            <div style={{ display:'flex', alignItems:'center', gap:'.65rem', marginBottom:'.25rem' }}>
              {bulkFlash && (
                <span style={{ fontSize:'.78rem', color:'var(--accent)', fontWeight:600, whiteSpace:'nowrap' }}>
                  Switched to AI Detection
                </span>
              )}
              <label className="toggle" style={{ margin:0 }}>
                <input type="checkbox" checked={bulkMode}
                  onChange={e => {
                    const on = e.target.checked;
                    setBulkMode(on);
                    if (on) {
                      if (assignedTo) setAssignedTo('');
                      setBulkFlash(true);
                      setTimeout(() => setBulkFlash(false), 5000);
                    }
                  }} />
                <div className="toggle-track"><div className="toggle-thumb" /></div>
                <span style={{ fontSize:'.9rem', fontWeight:600 }}>Create multiple chores from images</span>
              </label>
            </div>

            {/* Balance warning */}
            {bulkBalanceWarning && (
              <div style={{
                background:'rgba(239,68,68,.12)', border:'1px solid rgba(239,68,68,.4)',
                borderRadius:6, padding:'.5rem .65rem', marginTop:'.4rem', marginBottom:'.3rem',
                fontSize:'.8rem', color:'var(--danger)', fontWeight:600,
              }}>
                ⚠️ {bulkUsage} images processed — check your{' '}
                <a href="https://console.anthropic.com/settings/billing" target="_blank" rel="noopener noreferrer"
                  style={{ color:'var(--danger)', textDecoration:'underline' }}>API balance</a>
              </div>
            )}

            {/* Tier selector */}
            {bulkMode && (
              <div style={{ marginTop:'.4rem', marginBottom:'.3rem' }}>
                <div style={{ fontSize:'.78rem', color:'var(--text2)', marginBottom:'.3rem' }}>Detection quality:</div>
                <div style={{ display:'flex', gap:'.35rem' }}>
                  {[
                    { id:'low', label:'Low', sub:'Haiku ~$0.002' },
                    { id:'mid', label:'Mid', sub:'Sonnet ~$0.02' },
                    { id:'god', label:'God', sub:'Opus ~$0.10' },
                  ].map(t => (
                    <button key={t.id}
                      className={`btn btn-sm ${bulkTier === t.id ? 'btn-primary' : 'btn-secondary'}`}
                      disabled={tierSaving}
                      onClick={async () => {
                        if (bulkTier === t.id) return;
                        setTierSaving(true);
                        try {
                          await api.put('/chores/bulk-detect/tier', { tier: t.id });
                          setBulkTier(t.id);
                        } catch {}
                        setTierSaving(false);
                      }}
                      style={{ flex:1, flexDirection:'column', padding:'.4rem .25rem', lineHeight:1.3 }}>
                      <div style={{ fontWeight:700 }}>{t.label}</div>
                      <div style={{ fontSize:'.65rem', opacity:.7 }}>{t.sub}</div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div style={{ fontSize:'.78rem', color:'var(--text2)', marginTop:'.2rem' }}>
              Circling items is optional — Claude will detect tasks automatically.
              {bulkUsage > 0 && <span style={{ marginLeft:'.3rem' }}>({bulkUsage} images used)</span>}
              <br />
              <a href="https://console.anthropic.com/settings/billing" target="_blank" rel="noopener noreferrer"
                style={{ color:'var(--accent)' }}>Check API credits →</a>
            </div>
          </section>
        )}

        {/* ── 2. TASK NAME (hidden in bulk mode — replaced by Guide Rails below) ── */}
        {!bulkMode && (
          <div className="form-group" style={taskNameError ? { outline:'2px solid var(--danger)', borderRadius:'var(--radius-sm)', padding:'.5rem .75rem' } : {}}>
            <label className="form-label" style={taskNameError ? { color:'var(--danger)' } : {}}>Task Name *</label>
            <input
              className={`form-input ${taskNameError ? 'error' : ''}`}
              value={taskName}
              onChange={e => { setTaskName(e.target.value); setTaskNameError(''); }}
              placeholder="e.g. Clean Bedroom"
            />
            {taskNameError && <div className="form-error">⚠️ {taskNameError}</div>}
          </div>
        )}

        {/* ── BULK MODE: Guide Rails + Notes (above Assigned To) ───────── */}
        {bulkMode && (
          <>
            <div className="form-group">
              <label className="form-label">What should Claude look for?</label>
              <input
                className="form-input"
                value={guideRails}
                onChange={e => setGuideRails(e.target.value)}
                placeholder="Find all of the chores"
              />
              <div style={{ fontSize:'.75rem', color:'var(--text2)', marginTop:'.25rem' }}>
                Leave blank to find everything. Example: "Stuffed Animal" → only stuffed animals.
              </div>
            </div>
            <div className="form-group">
              <label className="form-label">Notes for every task</label>
              <textarea
                className="form-textarea"
                value={bulkNotes}
                onChange={e => setBulkNotes(e.target.value)}
                placeholder="These notes will be included in every task."
                rows={2}
              />
            </div>
          </>
        )}

        {/* ── 3. ASSIGNED TO ───────────────────────────────────────────── */}
        <div className="form-group" style={assignedError ? { outline:'2px solid var(--danger)', borderRadius:'var(--radius-sm)', padding:'.5rem .75rem' } : {}}>
          <label className="form-label" style={assignedError ? { color:'var(--danger)' } : {}}>Assigned To *</label>
          <select
            className={`form-select ${assignedError ? 'error' : ''}`}
            value={assignedTo}
            onChange={e => { setAssignedTo(e.target.value); setAssignedError(''); }}
          >
            <option value="">Select person…</option>
            {assignableUsers.map(u => (
              <option key={u.id} value={u.id}>{u.name} ({u.role})</option>
            ))}
          </select>
          {assignedError && <div className="form-error">⚠️ {assignedError}</div>}
        </div>

        {/* ── 4. NOTES (non-bulk only — bulk uses bulkNotes above) ─────── */}
        {!bulkMode && (
          <div className="form-group">
            <label className="form-label">Notes / Instructions</label>
            <textarea
              className="form-textarea"
              value={notes}
              onChange={e => setNotes(e.target.value)}
              placeholder="Optional instructions, tips, or expectations…"
              rows={3}
            />
          </div>
        )}

        {/* Part of the Notes step (field order stays Images → Name → Assigned → Notes → …) */}
        {import.meta.env.VITE_EXTRA_CHARACTERS !== 'off' && (
        <label className="toggle" style={{ marginBottom: '.75rem' }}>
          <input type="checkbox" checked={catchaComment} onChange={e => setCatchaComment(e.target.checked)} />
          <div className="toggle-track"><div className="toggle-thumb" /></div>
          <span style={{ fontSize:'.9rem' }}>🐶 Have Catcha comment on this chore</span>
        </label>
        )}

        {/* ── 5. NOTIFICATIONS (moved above schedule) ───────────────────── */}
        <section>
          <div className="section-header">🔔 Notifications</div>
          <label className="toggle">
            <input type="checkbox" checked={notifyOnAssign}
              onChange={e => setNotifyOnAssign(e.target.checked)} />
            <div className="toggle-track"><div className="toggle-thumb" /></div>
            <span style={{ fontSize:'.9rem' }}>Notify child on assignment</span>
          </label>
          <label style={{ display:'flex', alignItems:'center', gap:'.6rem', marginTop:'.6rem', fontSize:'.9rem' }}>
            <span>🔁 Nag until submitted</span>
            <select value={nagMode} onChange={e => setNagMode(e.target.value)}>
              <option value="hourly">Every hour</option>
              <option value="daily">Once a day</option>
              <option value="escalate">Escalating (60→30→15→7→1 min)</option>
              <option value="off">Off</option>
            </select>
          </label>
          <div style={{ fontSize:'.78rem', color:'var(--text2)', marginTop:'.25rem' }}>
            Starts at the due time. Stops when the chore is submitted.
          </div>
        </section>

        {/* ── 6. SCHEDULE ──────────────────────────────────────────────── */}
        <section>
          <div className="section-header">📅 Schedule</div>
          <button
            className="btn btn-secondary"
            style={{ width:'100%', justifyContent:'flex-start', gap:'.6rem', textAlign:'left' }}
            onClick={() => setShowSchedulePicker(true)}
          >
            <span style={{ fontSize:'1.2rem' }}>🕐</span>
            <span style={{ flex:1, color: dueDate ? 'var(--text)' : 'var(--text2)' }}>
              {dueDate ? formatDueDate(dueDate) : 'Tap to set date & time…'}
            </span>
            <span style={{ color:'var(--text2)', fontSize:'.85rem' }}>›</span>
          </button>
          {dueDate && deadlineEnforced && (
            <div style={{ fontSize:'.82rem', color:'var(--warning)', marginTop:'.4rem', display:'flex', alignItems:'center', gap:'.3rem' }}>
              ⚠️ Payment forfeited if deadline missed
            </div>
          )}

          <label style={{ display:'flex', alignItems:'center', gap:'.6rem', marginTop:'.7rem', cursor:'pointer' }}>
            <input type="checkbox" checked={requireProof} onChange={e => setRequireProof(e.target.checked)} />
            <span style={{ fontSize:'.9rem' }}>📷 Require photo proof</span>
            <span style={{ fontSize:'.78rem', color:'var(--text2)' }}>
              (off = simple "Mark Done" button — for shower, school, etc.)
            </span>
          </label>

          <label style={{ display:'flex', alignItems:'center', gap:'.6rem', marginTop:'.7rem', cursor:'pointer' }}>
            <input type="checkbox" checked={autoRemoveEnabled} onChange={e => setAutoRemoveEnabled(e.target.checked)} />
            <span style={{ fontSize:'.9rem' }}>🗑️ Auto-remove if not done</span>
          </label>
          {autoRemoveEnabled && (
            <div style={{ display:'flex', alignItems:'center', gap:'.5rem', marginTop:'.4rem', marginLeft:'1.9rem' }}>
              <span style={{ fontSize:'.82rem', color:'var(--text2)' }}>Remove</span>
              <input type="number" min="1" max="30" className="form-input" style={{ width:'4.5rem' }}
                value={autoRemoveDays} onChange={e => setAutoRemoveDays(e.target.value)} />
              <span style={{ fontSize:'.82rem', color:'var(--text2)' }}>day(s) after due date if still unsubmitted</span>
            </div>
          )}
        </section>

        {/* ── 6b. TIME WINDOW (optional) ────────────────────────────────── */}
        {(dueDate || repeatType !== 'none') && (
          <section>
            <div className="section-header">⏰ Time Window <span style={{ fontWeight:400, color:'var(--text2)', fontSize:'.82rem' }}>(optional)</span></div>
            <div style={{ fontSize:'.82rem', color:'var(--text2)', marginBottom:'.5rem' }}>
              Child can only submit during this window. Leave blank for no restriction.
            </div>
            <div style={{ display:'flex', gap:'.75rem', alignItems:'center', flexWrap:'wrap' }}>
              <div style={{ flex:1, minWidth:100 }}>
                <div style={{ fontSize:'.78rem', color:'var(--text2)', marginBottom:'.2rem' }}>From</div>
                <input type="time" className="form-input" value={windowStart}
                  onChange={e => setWindowStart(e.target.value)} />
              </div>
              <div style={{ flex:1, minWidth:100 }}>
                <div style={{ fontSize:'.78rem', color:'var(--text2)', marginBottom:'.2rem' }}>To</div>
                <input type="time" className="form-input" value={windowEnd}
                  onChange={e => setWindowEnd(e.target.value)} />
              </div>
              {(windowStart || windowEnd) && (
                <button className="btn btn-ghost btn-sm" style={{ alignSelf:'flex-end', marginBottom:'.1rem' }}
                  onClick={() => { setWindowStart(''); setWindowEnd(''); }}>
                  ✕ Clear
                </button>
              )}
            </div>
          </section>
        )}

        {/* ── 6b. REMINDERS ────────────────────────────────────────────── */}
        <section>
          <div className="section-header">🔔 Reminders</div>
          <ReminderPicker
            dueDate={dueDate}
            value={reminders}
            onChange={setReminders}
          />
        </section>

        {/* ── 7. PAYMENT ───────────────────────────────────────────────── */}
        <section style={unpaidReasonError ? { outline:'2px solid var(--danger)', borderRadius:'var(--radius-sm)', padding:'.5rem .75rem' } : {}}>
          <div className="section-header" style={unpaidReasonError ? { color:'var(--danger)' } : {}}>💰 Payment</div>

          {isParentChore ? (
            <div style={{ padding:'.65rem .85rem', borderRadius:'var(--radius-sm)', background:'var(--surface2)', border:'1px solid var(--border)', fontSize:'.88rem', color:'var(--text2)' }}>
              👨‍👩‍👧 Parent Chore — no payment
            </div>
          ) : (
            <>
              <label className="toggle" style={{ marginBottom:'.75rem' }}>
                <input type="checkbox" checked={isPaid}
                  onChange={e => setIsPaid(e.target.checked)} />
                <div className="toggle-track"><div className="toggle-thumb" /></div>
                <span style={{ fontSize:'.9rem' }}>{isPaid ? 'Paid Chore' : 'Unpaid Chore'}</span>
              </label>

              {!isPaid && (
                <div className="form-group" style={{ marginBottom:'.75rem' }}>
                  <label className="form-label">Reason (optional, not shown to child)</label>
                  <textarea className={`form-textarea ${unpaidReasonError ? 'error' : ''}`} rows={2}
                    value={unpaidReason}
                    onChange={e => { setUnpaidReason(e.target.value); setUnpaidReasonError(''); }}
                    placeholder="Minimum 10 characters…" />
                  {unpaidReasonError && <div className="form-error">⚠️ {unpaidReasonError}</div>}
                </div>
              )}

              {isPaid && (
                <>
                  <div style={{ display:'flex', gap:'1rem', alignItems:'flex-end', marginBottom:'.75rem', flexWrap:'wrap' }}>

                    {/* Units stepper — min 1, integer +/-, click to type decimal */}
                    <div className="form-group" style={{ flex:1, minWidth:120 }}>
                      <label className="form-label">Units</label>
                      {unitsEditing ? (
                        <input type="number" className="form-input" min="1" step="0.01" autoFocus
                          defaultValue={baseUnits}
                          onBlur={e => { setBaseUnits(Math.max(1, parseFloat(e.target.value) || 1)); setUnitsEditing(false); }}
                          onKeyDown={e => { if (e.key === 'Enter') e.target.blur(); if (e.key === 'Escape') { setUnitsEditing(false); } }}
                        />
                      ) : (
                        <div style={{ display:'flex', alignItems:'center', gap:'.4rem' }}>
                          <button className="btn btn-sm btn-secondary"
                            onClick={() => setBaseUnits(u => Math.max(1, Math.round(u) - 1))}
                            style={{ width:34, fontWeight:700, fontSize:'1.1rem' }}>−</button>
                          <span onClick={() => setUnitsEditing(true)}
                            style={{ cursor:'pointer', fontWeight:700, fontSize:'1rem', minWidth:40, textAlign:'center',
                                     padding:'.35rem .5rem', borderRadius:6, background:'var(--surface2)', border:'1px solid var(--border)' }}>
                            {baseUnits}
                          </span>
                          <button className="btn btn-sm btn-secondary"
                            onClick={() => setBaseUnits(u => Math.round(u) + 1)}
                            style={{ width:34, fontWeight:700, fontSize:'1.1rem' }}>+</button>
                        </div>
                      )}
                    </div>

                    {/* Rate stepper — click to type */}
                    <div className="form-group" style={{ flex:1, minWidth:120 }}>
                      <label className="form-label">Rate per Unit (₢)</label>
                      {rateEditing ? (
                        <input type="number" className="form-input" min="0" step="0.50" autoFocus
                          defaultValue={ratePerUnit}
                          onBlur={e => { const v = parseFloat(e.target.value); setRatePerUnit(!isNaN(v) && v >= 0 ? v.toFixed(2) : '0.00'); setRateEditing(false); }}
                          onKeyDown={e => { if (e.key === 'Enter') e.target.blur(); if (e.key === 'Escape') { setRateEditing(false); } }}
                        />
                      ) : (
                        <div style={{ display:'flex', alignItems:'center', gap:'.4rem' }}>
                          <button className="btn btn-sm btn-secondary"
                            onClick={() => setRatePerUnit(r => String(Math.max(0, parseFloat(r) - 1).toFixed(2)))}
                            style={{ width:34, fontWeight:700, fontSize:'1.1rem' }}>−</button>
                          <span onClick={() => setRateEditing(true)}
                            style={{ cursor:'pointer', fontWeight:700, fontSize:'1rem', minWidth:50, textAlign:'center',
                                     padding:'.35rem .5rem', borderRadius:6, background:'var(--surface2)', border:'1px solid var(--border)' }}>
                            ₢{parseFloat(ratePerUnit || 0).toFixed(2)}
                          </span>
                          <button className="btn btn-sm btn-secondary"
                            onClick={() => setRatePerUnit(r => String((parseFloat(r) + 1).toFixed(2)))}
                            style={{ width:34, fontWeight:700, fontSize:'1.1rem' }}>+</button>
                        </div>
                      )}
                    </div>

                    {/* Total */}
                    <div style={{ flex:1, minWidth:120, paddingBottom:'.2rem' }}>
                      <div style={{ fontSize:'.8rem', color:'var(--text2)' }}>Total</div>
                      <div style={{ fontWeight:700, fontSize:'1.1rem', color:'var(--success)' }}>
                        ₢{(baseUnits * parseFloat(ratePerUnit || 0)).toFixed(2)}
                      </div>
                    </div>
                  </div>

                  <label className="toggle">
                    <input type="checkbox" checked={payImmediately}
                      onChange={e => setPayImmediately(e.target.checked)} />
                    <div className="toggle-track"><div className="toggle-thumb" /></div>
                    <span style={{ fontSize:'.9rem' }}>Pay immediately (hourly) instead of weekly</span>
                  </label>
                </>
              )}
            </>
          )}
        </section>

        {/* ── 8. REPEAT ────────────────────────────────────────────────── */}
        <section>
          <div className="section-header">🔁 Repeat</div>
          <div style={{ display:'flex', gap:'.5rem', flexWrap:'wrap' }}>
            {[
              { id:'none',    label:'No Repeat' },
              { id:'daily',   label:'Daily'     },
              { id:'weekly',  label:'Weekly'    },
              { id:'monthly', label:'+ Monthly' },
            ].map(({ id, label }) => (
              <button key={id}
                className={`btn btn-sm ${repeatType === id ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setRepeatType(id)}>
                {label}
              </button>
            ))}
          </div>

          {repeatType === 'weekly' && (
            <div style={{ marginTop:'.75rem' }}>
              <div style={{ fontSize:'.85rem', color:'var(--text2)', marginBottom:'.4rem' }}>Repeat on:</div>
              <div className="day-picker">
                {DAYS.map((d, i) => (
                  <button key={i} className={`day-btn ${repeatDays.includes(i) ? 'selected' : ''}`}
                    onClick={() => toggleDay(i)} title={DAYS_FULL[i]}>{d}</button>
                ))}
              </div>
            </div>
          )}

          {repeatType === 'monthly' && (
            <div style={{ marginTop:'.75rem', display:'flex', flexDirection:'column', gap:'.75rem' }}>

              {/* Interval quick-pick */}
              <div>
                <div style={{ fontSize:'.85rem', color:'var(--text2)', marginBottom:'.4rem' }}>Every:</div>
                <div style={{ display:'flex', gap:'.4rem', flexWrap:'wrap' }}>
                  {[1,2,3,4,5,6,12].map(n => (
                    <button key={n}
                      className={`btn btn-sm ${repeatInterval === n ? 'btn-primary' : 'btn-secondary'}`}
                      onClick={() => setRepeatInterval(n)}
                      style={{ minWidth:52 }}>
                      {n === 1 ? '1 mo' : n === 12 ? '1 yr' : `${n} mo`}
                    </button>
                  ))}
                </div>
              </div>

              {/* Day-of-month grid */}
              <div>
                <div style={{ fontSize:'.85rem', color:'var(--text2)', marginBottom:'.4rem' }}>
                  On day(s) of month:
                </div>
                <div style={{ display:'flex', flexWrap:'wrap', gap:'.35rem' }}>
                  {Array.from({length:31}, (_,i) => i+1).map(d => (
                    <button key={d}
                      className={`btn btn-sm ${repeatDoms.includes(d) ? 'btn-primary' : 'btn-secondary'}`}
                      onClick={() => toggleDom(d)}
                      style={{ minWidth:38, padding:'.25rem 0' }}>
                      {d}
                    </button>
                  ))}
                </div>
                <div style={{ marginTop:'.4rem', fontSize:'.8rem', color:'var(--accent)' }}>
                  {repeatInterval === 1
                    ? `Repeats monthly on the ${repeatDoms.join(', ')}`
                    : repeatInterval === 12
                      ? `Repeats annually on the ${repeatDoms[0]}`
                      : `Repeats every ${repeatInterval} months on the ${repeatDoms[0]}`}
                </div>
              </div>

            </div>
          )}

          {repeatType !== 'none' && (
            <label style={{ display:'flex', alignItems:'center', gap:'.5rem', marginTop:'.75rem', cursor:'pointer' }}>
              <input type="checkbox" checked={skipAiReview} onChange={e => setSkipAiReview(e.target.checked)} />
              <span>🙈 No AI review (proof photos are not sent to the AI)</span>
            </label>
          )}
          {isEdit && repeatType !== 'none' && initialChore.repeat_type && initialChore.repeat_type !== 'none' && !skipAiReview && (
            <CompletedExamples choreId={initialChore.id} />
          )}
        </section>

        {/* ─ Prerequisites (#9) ─ */}
        <section className="form-section" style={{ marginTop:'.75rem' }}>
          <label style={{ fontWeight:600, fontSize:'.95rem' }}>🔗 Required Chores</label>
          <div style={{ fontSize:'.8rem', color:'var(--text2)', marginBottom:'.4rem' }}>
            This chore won't pay out until all required chores are done. The whole group pays together or not at all.
          </div>

          {prereqIds.length > 0 && (
            <div style={{ display:'flex', flexWrap:'wrap', gap:'.35rem', marginBottom:'.5rem' }}>
              {prereqIds.map(pid => {
                const ch = availableChores.find(c => c.id === pid);
                return (
                  <div key={pid} style={{
                    display:'inline-flex', alignItems:'center', gap:'.3rem',
                    background:'var(--surface2)', borderRadius:12, padding:'.2rem .6rem',
                    fontSize:'.82rem'
                  }}>
                    {ch ? ch.task_name : `#${pid}`}
                    <button onClick={() => setPrereqIds(prev => prev.filter(id => id !== pid))}
                      style={{ background:'none', border:'none', cursor:'pointer', color:'var(--text2)',
                               fontSize:'1rem', lineHeight:1, padding:0 }}>✕</button>
                  </div>
                );
              })}
            </div>
          )}

          <button className="btn btn-secondary btn-sm" onClick={async () => {
            try {
              const chores = await api.get('/chores?status=assigned');
              // Don't filter to root rows here. A repeating chore's root template is
              // often status='paid'/'deleted' (only its spawned INSTANCES are still
              // 'assigned'), so a root-only filter hid every daily/weekly chore whose
              // root had already been paid out — e.g. "Clean the Upstairs Bathroom"
              // vanished and School was the only pickable option. The grouping below
              // collapses instances to one entry per task family and links by chain root.
              setAvailableChores(chores);
              setShowPrereqPicker(true);
            } catch {}
          }}>+ Add requirement</button>
        </section>

        {/* Prerequisite picker overlay */}
        {showPrereqPicker && (
          <div style={{
            position:'fixed', inset:0, background:'rgba(0,0,0,.7)',
            backdropFilter:'blur(4px)', display:'flex', alignItems:'center',
            justifyContent:'center', zIndex:300
          }} onClick={() => setShowPrereqPicker(false)}>
            <div className="card" style={{
              maxWidth:400, width:'90%', maxHeight:'70vh', overflow:'auto', padding:'1.25rem'
            }} onClick={e => e.stopPropagation()}>
              <h3 style={{ marginTop:0 }}>Select Required Chores</h3>
              {(() => {
                // Group templates by (task_name + assigned_user_id + repeat_type) so a
                // multi-day weekly chore (which is stored as one template row per weekday)
                // appears as ONE entry. Selecting links to all underlying template IDs.
                const filtered = availableChores.filter(c => {
                  if (isEdit && c.id === initialChore.id) return false;
                  if (assignedTo && String(c.assigned_user_id) !== String(assignedTo)) return false;
                  const isRepeating = repeatType && repeatType !== 'none';
                  if (isRepeating && (!c.repeat_type || c.repeat_type === 'none')) return false;
                  return true;
                });
                // Group by series_id (migration 022) — the single source of truth for
                // "these rows are the same recurring chore". The old name+user+type
                // string key was one of eight competing definitions and disagreed with
                // the backend's, which is why a multi-weekday chore like Clean Stairs
                // showed up once per weekday chain instead of once.
                const groups = new Map();
                for (const c of filtered) {
                  const key = c.series_id || `nos:${c.id}`;
                  if (!groups.has(key)) groups.set(key, { rep: c, ids: [] });
                  const rootId = c.parent_chore_id || c.id;
                  const g = groups.get(key);
                  if (!g.ids.includes(rootId)) g.ids.push(rootId);
                }
                return Array.from(groups.values()).map(({ rep, ids }) => {
                  const allChecked = ids.every(id => prereqIds.includes(id));
                  return (
                    <label key={ids.join(',')} style={{
                      display:'flex', alignItems:'center', gap:'.5rem',
                      padding:'.5rem', borderBottom:'1px solid var(--border)',
                      cursor:'pointer'
                    }}>
                      <input type="checkbox"
                        checked={allChecked}
                        onChange={() => {
                          setPrereqIds(prev => allChecked
                            ? prev.filter(id => !ids.includes(id))
                            : Array.from(new Set([...prev, ...ids]))
                          );
                        }} />
                      <div>
                        <div style={{ fontWeight:500 }}>{rep.task_name}</div>
                        <div style={{ fontSize:'.75rem', color:'var(--text2)' }}>
                          {rep.repeat_type !== 'none' ? `🔁 ${rep.repeat_type}` : 'One-time'}
                          {ids.length > 1 ? ` · ${ids.length} days/week` : ''}
                        </div>
                      </div>
                    </label>
                  );
                });
              })()}
              {availableChores.filter(c => {
                if (isEdit && c.id === initialChore.id) return false;
                if (assignedTo && String(c.assigned_user_id) !== String(assignedTo)) return false;
                const isRepeating = repeatType && repeatType !== 'none';
                if (isRepeating && (!c.repeat_type || c.repeat_type === 'none')) return false;
                return true;
              }).length === 0 && (
                <div style={{ padding:'1rem', color:'var(--text2)', textAlign:'center' }}>
                  No eligible chores found for this user
                </div>
              )}
              <button className="btn btn-primary" style={{ marginTop:'.75rem', width:'100%' }}
                onClick={() => setShowPrereqPicker(false)}>
                Done
              </button>
            </div>
          </div>
        )}

        {/* Bottom padding */}
        <div style={{ height:'1rem' }} />
      </div>

      {/* [Calista_claude BEGIN] — edit scope picker overlay for repeating chores */}
      {showScopePicker && (
        <div style={{
          position:'fixed', inset:0,
          background:'rgba(0,0,0,.7)',
          backdropFilter:'blur(4px)',
          display:'flex', alignItems:'center', justifyContent:'center',
          zIndex:300
        }} onClick={() => setShowScopePicker(false)}>
          <div className="card" style={{
            maxWidth:340, width:'90%', padding:'1.25rem',
            background:'var(--surface)', borderRadius:'var(--radius)'
          }} onClick={e => e.stopPropagation()}>
            <div style={{ fontWeight:600, marginBottom:'.5rem' }}>
              Edit repeating chore
            </div>
            <p style={{ fontSize:'.85rem', color:'var(--text2)', marginBottom:'.75rem' }}>
              Apply changes to just this instance or all future instances in the series?
            </p>
            <div style={{ display:'flex', gap:'.5rem' }}>
              <button className="btn btn-secondary" style={{ flex:1 }}
                onClick={() => submitWithScope('one')}>
                Just this one
              </button>
              <button className="btn btn-primary" style={{ flex:1 }}
                onClick={() => submitWithScope('all')}>
                All in series
              </button>
            </div>
          </div>
        </div>
      )}
      {/* [Calista_claude END] */}
    </div>
  );
}

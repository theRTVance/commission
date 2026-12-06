import { cropWindow, hitZone } from '../../utils/cropBox';
import React, { useRef, useEffect, useState } from 'react';
import { api } from '../../utils/api';

/**
 * BulkChoreResult — review proposals from AI detection before creating chores.
 * Uses server-rendered annotated images (no client-side canvas).
 *
 * Features:
 *  • Per-card "Duplicate or Assign" expandable menu
 *  • Assign picker — change which user gets this chore (defaults to global assignee)
 *  • Duplicate picker — manually link two cards as the same item from a different angle
 *  • AI-detected angles (alt_image_indices) shown as a "+N angles" badge on the primary card
 */
export default function BulkChoreResult({ proposals, sessionKey, sourceImages, choreParams, users, onDone, onCancel }) {
  const [items, setItems] = useState(() =>
    (proposals || []).map((p, i) => ({
      ...p,
      _key: i,
      _globalIdx: i,
      accepted: true,
      assigned_user_id: String(choreParams.assigned_user_id),
      duplicateOf: null,   // null | _key of primary card this is linked to
    }))
  );
  const [confirming, setConfirming]     = useState(false);
  const [error, setError]               = useState('');
  const [adjustingKey, setAdjustingKey] = useState(null);
  const [summary, setSummary]           = useState(null);
  // "Ask before merging": the server lists cards whose NOUN matches a chore the kid already has.
  const [dupAsk, setDupAsk]             = useState(null); // null | [{_key, task_name, level, existing:{id,task_name}}]
  const [dupChoice, setDupChoice]       = useState({});   // _key -> 'merge' | 'create'
  const [previewUrls, setPreviewUrls]   = useState({}); // key → blob URL after bbox adjust
  const [pickerState, setPickerState]   = useState(null); // null | {type:'user'|'duplicate', key}
  const scrollRef      = useRef(null);
  const savedScrollRef = useRef(0);

  // Restore scroll position when returning from BboxAdjuster
  useEffect(() => {
    if (adjustingKey === null && scrollRef.current) {
      scrollRef.current.scrollTop = savedScrollRef.current;
    }
  }, [adjustingKey]);

  if (!proposals || proposals.length === 0) {
    return (
      <div style={{ flex:1, display:'flex', flexDirection:'column', padding:'1rem', gap:'1rem' }}>
        <div className="modal-header"><h2 style={{ flex:1 }}>No Tasks Detected</h2></div>
        <div style={{ textAlign:'center', padding:'2rem', color:'var(--text2)' }}>
          Claude couldn't identify any distinct chores in the photo(s). Try taking clearer photos or circling specific items.
        </div>
        <button className="btn btn-primary w-full" onClick={onCancel}>Back</button>
      </div>
    );
  }

  // Only primary (non-duplicate) accepted cards count toward the confirm button
  const acceptedCount = items.filter(i => i.accepted && i.duplicateOf === null).length;
  const adjustingItem = adjustingKey !== null ? items.find(i => i._key === adjustingKey) : null;

  function updateItem(key, field, value) {
    setItems(prev => prev.map(it => it._key === key ? { ...it, [field]: value } : it));
  }

  async function handleConfirm() {
    const primaryItems = items.filter(i => i.accepted && i.duplicateOf === null);
    if (primaryItems.length === 0) { setError('Accept at least one task'); return; }
    setConfirming(true);
    setError('');
    try {
      const payload = {
        session_key: sessionKey,
        items: primaryItems.map(item => {
          // Collect manual duplicate image indices from cards linked to this one
          const manualAlts = items
            .filter(i => i.duplicateOf === item._key)
            .map(i => i.image_index);
          return {
            task_name: item.task_name,
            notes: item.notes,
            bbox: item.bbox,
            image_index: item.image_index,
            assigned_user_id: item.assigned_user_id,
            alt_image_indices: [...(item.alt_image_indices || []), ...manualAlts],
            ...(dupChoice[item._key] ? { on_match: dupChoice[item._key] } : {}),
          };
        }),
        ask_on_match: true,
        ...choreParams,
      };
      const results = await api.post('/chores/bulk-confirm', payload);
      const merged  = results.filter(r => r.merged).length;
      const created = results.filter(r => !r.merged).length;
      setSummary({ created, merged, results });
    } catch (err) {
      if (err.status === 409 && err.data?.error === 'possible_duplicates') {
        // Nothing was created. Ask about each match, defaulting to "make a new chore".
        const asked = err.data.conflicts.map(c => ({ ...c, _key: primaryItems[c.index]?._key })).filter(c => c._key !== undefined);
        setDupChoice(prev => { const next = { ...prev }; asked.forEach(c => { if (!next[c._key]) next[c._key] = 'create'; }); return next; });
        setDupAsk(asked);
      } else {
        setError(err.message || 'Failed to create chores');
      }
    } finally {
      setConfirming(false);
    }
  }

  // ── Summary screen ──────────────────────────────────────────────────────────
  if (summary) {
    return (
      <div style={{ display:'flex', flexDirection:'column', height:'100%', justifyContent:'center', padding:'2rem', gap:'1rem', textAlign:'center' }}>
        <div style={{ fontSize:'2.5rem' }}>✅</div>
        <h2>Done!</h2>
        {summary.created > 0 && <div style={{ fontSize:'1rem' }}>{summary.created} new chore{summary.created !== 1 ? 's' : ''} created</div>}
        {summary.merged  > 0 && <div style={{ fontSize:'1rem', color:'var(--accent)' }}>{summary.merged} image{summary.merged !== 1 ? 's' : ''} added to existing chore{summary.merged !== 1 ? 's' : ''}</div>}
        <button className="btn btn-primary w-full" style={{ marginTop:'1rem' }} onClick={() => onDone(summary.results)}>Close</button>
      </div>
    );
  }

  // ── Possible duplicates: ask before merging anything ────────────────────────
  if (dupAsk) {
    return (
      <div style={{ display:'flex', flexDirection:'column', height:'100%', padding:'1rem', gap:'0.75rem', overflowY:'auto' }}>
        <h2>Already on the board?</h2>
        <div style={{ color:'var(--text2)', fontSize:'0.9rem' }}>
          These look like chores that already exist. Nothing has been created yet. Pick what to do with each one.
        </div>
        {dupAsk.map(c => (
          <div key={c._key} style={{ border:'1px solid var(--border, #444)', borderRadius:10, padding:'0.75rem', display:'flex', flexDirection:'column', gap:'0.5rem' }}>
            <div><b>{c.task_name}</b></div>
            <div style={{ fontSize:'0.85rem', color:'var(--text2)' }}>
              {c.level === 'exact' ? 'Same as' : 'Looks like'} the open chore <b>{c.existing.task_name}</b>
            </div>
            <div style={{ display:'flex', gap:'0.5rem' }}>
              <button className={`btn ${dupChoice[c._key] === 'create' ? 'btn-primary' : ''}`} style={{ flex:1 }}
                onClick={() => setDupChoice(p => ({ ...p, [c._key]: 'create' }))}>Make a new chore</button>
              <button className={`btn ${dupChoice[c._key] === 'merge' ? 'btn-primary' : ''}`} style={{ flex:1 }}
                onClick={() => setDupChoice(p => ({ ...p, [c._key]: 'merge' }))}>Add to the old one</button>
            </div>
          </div>
        ))}
        {error && <div style={{ color:'var(--red, #f66)' }}>{error}</div>}
        <div style={{ display:'flex', gap:'0.5rem', marginTop:'auto' }}>
          <button className="btn" style={{ flex:1 }} disabled={confirming} onClick={() => setDupAsk(null)}>Back</button>
          <button className="btn btn-primary" style={{ flex:2 }} disabled={confirming}
            onClick={() => { setDupAsk(null); handleConfirm(); }}>{confirming ? 'Creating…' : 'Continue'}</button>
        </div>
      </div>
    );
  }

  // ── BboxAdjuster overlay ────────────────────────────────────────────────────
  if (adjustingItem) {
    return (
      <BboxAdjuster
        bbox={adjustingItem.bbox}
        sourceImage={sourceImages[adjustingItem.image_index]}
        taskName={adjustingItem.task_name}
        paletteKey={adjustingKey}
        onSave={(newBbox, previewBlob) => {
          updateItem(adjustingKey, 'bbox', newBbox);
          if (previewBlob) {
            const url = URL.createObjectURL(previewBlob);
            setPreviewUrls(prev => ({ ...prev, [adjustingKey]: url }));
          }
          setAdjustingKey(null);
        }}
        onCancel={() => setAdjustingKey(null)}
      />
    );
  }

  // ── Group items by image_index ──────────────────────────────────────────────
  const groups = [];
  const seen = new Map();
  for (const item of items) {
    if (!seen.has(item.image_index)) {
      seen.set(item.image_index, groups.length);
      groups.push([]);
    }
    groups[seen.get(item.image_index)].push(item);
  }
  const GROUP_COLORS = ['rgba(40,40,50,0.6)', 'rgba(55,40,70,0.6)'];

  // Assignable users (non-kiosk) — users prop may be undefined on older callers
  const assignableUsers = (users || []).filter(u => u.role !== 'kiosk');

  // ── Picker overlay helpers ──────────────────────────────────────────────────
  const pickerItem = pickerState ? items.find(i => i._key === pickerState.key) : null;

  return (
    <div style={{ display:'flex', flexDirection:'column', height:'100%', position:'relative' }}>
      <div className="modal-header" style={{ flexShrink:0 }}>
        <button className="btn btn-ghost btn-icon" onClick={onCancel}>✕</button>
        <h2 style={{ flex:1 }}>{proposals.length} Task{proposals.length !== 1 ? 's' : ''} Found</h2>
        <button className="btn btn-success" onClick={handleConfirm} disabled={confirming || acceptedCount === 0}>
          {confirming ? '⏳ Creating…' : `Create ${acceptedCount}`}
        </button>
      </div>

      {error && <div style={{ padding:'.5rem 1rem', color:'var(--danger)', fontSize:'.85rem', flexShrink:0 }}>{error}</div>}

      <div ref={scrollRef} style={{ flex:1, overflowY:'auto', WebkitOverflowScrolling:'touch', padding:'0 .75rem .75rem' }}>
        <div style={{ fontSize:'.8rem', color:'var(--text2)', textAlign:'center', padding:'.5rem 0' }}>
          Tap image to accept/decline · ✏️ edit · Crop adjust · › reassign or link angles
        </div>

        <div style={{ display:'flex', flexDirection:'column', gap:'.75rem' }}>
          {groups.map((group, gi) => (
            <div key={gi} style={{
              background: GROUP_COLORS[gi % GROUP_COLORS.length],
              borderRadius: 'var(--radius)', padding: '.5rem',
              display:'flex', flexDirection:'column', gap:'.6rem',
            }}>
              <img
                src={`/api/chores/bulk-detect/image/${sessionKey}/${group[0].image_index}_annotated.webp`}
                alt={`Photo ${gi + 1} — ${group.length} tasks detected`}
                style={{ width:'100%', height:'auto', borderRadius:8, display:'block' }}
              />
              {group.length > 1 && (
                <div style={{ fontSize:'.75rem', color:'var(--text2)', padding:'0 .25rem' }}>
                  Photo {gi + 1} — {group.length} tasks detected
                </div>
              )}
              {group.map(item => {
                if (item.duplicateOf !== null) {
                  // Compact "angle of" view for manually linked duplicates
                  const primary = items.find(i => i._key === item.duplicateOf);
                  return (
                    <AngleOfCard
                      key={item._key}
                      item={item}
                      primaryName={primary?.task_name || '?'}
                      sessionKey={sessionKey}
                      previewUrl={previewUrls[item._key]}
                      onUnlink={() => updateItem(item._key, 'duplicateOf', null)}
                    />
                  );
                }
                return (
                  <ProposalCard
                    key={item._key}
                    item={item}
                    sessionKey={sessionKey}
                    previewUrl={previewUrls[item._key]}
                    assignableUsers={assignableUsers}
                    onToggle={() => updateItem(item._key, 'accepted', !item.accepted)}
                    onUpdateName={v => { updateItem(item._key, 'task_name', v); updateItem(item._key, 'vague', false); }}
                    onUpdateNotes={v => updateItem(item._key, 'notes', v)}
                    onAdjustBbox={() => { savedScrollRef.current = scrollRef.current?.scrollTop ?? 0; setAdjustingKey(item._key); }}
                    onOpenUserPicker={() => setPickerState({ type: 'user', key: item._key })}
                    onOpenDupePicker={() => setPickerState({ type: 'duplicate', key: item._key })}
                    currentDupeKey={item.duplicateOf}
                  />
                );
              })}
            </div>
          ))}
          <div style={{ height:'1rem' }} />
        </div>
      </div>

      {/* ── Picker overlay ── */}
      {pickerState && pickerItem && (
        <div
          onClick={() => setPickerState(null)}
          style={{
            position:'absolute', inset:0, background:'rgba(0,0,0,0.65)',
            zIndex:200, display:'flex', flexDirection:'column', justifyContent:'flex-end',
          }}
        >
          <div onClick={e => e.stopPropagation()} style={{
            background:'var(--surface)', borderRadius:'var(--radius) var(--radius) 0 0',
            padding:'1rem', maxHeight:'60vh', overflowY:'auto',
            display:'flex', flexDirection:'column', gap:'.5rem',
          }}>
            <div style={{ fontWeight:700, fontSize:'.9rem', marginBottom:'.25rem' }}>
              {pickerState.type === 'user' ? 'Assign to…' : 'Link as angle of…'}
            </div>

            {pickerState.type === 'user' && assignableUsers.map(u => (
              <button
                key={u.id}
                className="btn btn-secondary"
                style={{ justifyContent:'flex-start', gap:'.5rem', background: String(u.id) === pickerItem.assigned_user_id ? 'var(--accent)' : undefined }}
                onClick={() => { updateItem(pickerState.key, 'assigned_user_id', String(u.id)); setPickerState(null); }}
              >
                <span style={{
                  width:28, height:28, borderRadius:'50%',
                  background: u.avatar_color || 'var(--accent)',
                  display:'inline-flex', alignItems:'center', justifyContent:'center',
                  color:'#fff', fontWeight:700, fontSize:'.75rem', flexShrink:0,
                }}>
                  {u.name.charAt(0).toUpperCase()}
                </span>
                {u.name} <span style={{ color:'var(--text2)', fontSize:'.8rem' }}>({u.role})</span>
              </button>
            ))}

            {pickerState.type === 'duplicate' && (
              <>
                {items
                  .filter(i => i._key !== pickerState.key && i.duplicateOf === null)
                  .map(i => (
                    <button
                      key={i._key}
                      className="btn btn-secondary"
                      style={{ display:'flex', alignItems:'center', gap:'.65rem', textAlign:'left' }}
                      onClick={() => { updateItem(pickerState.key, 'duplicateOf', i._key); setPickerState(null); }}
                    >
                      <img
                        src={previewUrls[i._key] || `/api/chores/bulk-detect/image/${sessionKey}/item_${i._globalIdx}.webp`}
                        alt=""
                        style={{ width:48, height:48, objectFit:'cover', borderRadius:6, flexShrink:0 }}
                        onError={e => { e.target.style.display='none'; }}
                      />
                      <span style={{ fontSize:'.85rem', fontWeight:600 }}>{i.task_name}</span>
                    </button>
                  ))}
                {items.filter(i => i._key !== pickerState.key && i.duplicateOf === null).length === 0 && (
                  <div style={{ color:'var(--text2)', fontSize:'.85rem', textAlign:'center', padding:'1rem' }}>
                    No other proposals to link to.
                  </div>
                )}
              </>
            )}

            <button className="btn btn-ghost w-full" style={{ marginTop:'.25rem' }} onClick={() => setPickerState(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ── AngleOfCard — compact view for manually linked duplicate proposals ────────

function AngleOfCard({ item, primaryName, sessionKey, previewUrl, onUnlink }) {
  const imgSrc = previewUrl || `/api/chores/bulk-detect/image/${sessionKey}/item_${item._globalIdx}.webp`;
  return (
    <div style={{
      background: 'var(--surface2)', borderRadius: 'var(--radius)', overflow:'hidden',
      border: '2px solid var(--border)', opacity: 0.75,
      display:'flex', alignItems:'center', gap:'.65rem', padding:'.5rem .65rem',
    }}>
      <img
        src={imgSrc}
        alt={item.task_name}
        style={{ width:52, height:52, objectFit:'cover', borderRadius:6, flexShrink:0 }}
        onError={e => { e.target.style.display='none'; }}
      />
      <div style={{ flex:1, minWidth:0 }}>
        <div style={{ fontSize:'.7rem', color:'var(--text2)' }}>📎 Angle of:</div>
        <div style={{ fontWeight:700, fontSize:'.88rem', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>
          {primaryName}
        </div>
        <div style={{ fontSize:'.78rem', color:'var(--text2)', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>
          {item.task_name}
        </div>
      </div>
      <button
        className="btn btn-sm btn-ghost"
        onClick={onUnlink}
        title="Unlink — restore as separate card"
        style={{ flexShrink:0 }}
      >
        ✕
      </button>
    </div>
  );
}

// ── ProposalCard — uses server-rendered cropped preview ──────────────────────

function ProposalCard({ item, sessionKey, previewUrl, assignableUsers, onToggle, onUpdateName, onUpdateNotes, onAdjustBbox, onOpenUserPicker, onOpenDupePicker }) {
  const [editing, setEditing]     = useState(false);
  const [menuOpen, setMenuOpen]   = useState(false);
  const dimStyle = !item.accepted ? { opacity: 0.4, filter: 'grayscale(80%)' } : {};
  const imgSrc = previewUrl || `/api/chores/bulk-detect/image/${sessionKey}/item_${item._globalIdx}.webp`;

  const assignedUser = assignableUsers.find(u => String(u.id) === String(item.assigned_user_id));
  const assignedName = assignedUser?.name?.split(' ')[0] || '?';

  return (
    <div style={{
      background: 'var(--surface2)', borderRadius: 'var(--radius)', overflow: 'hidden',
      border: item.accepted ? '2px solid var(--success)' : '2px solid var(--border)',
      transition: 'border-color .2s, opacity .2s', ...dimStyle,
    }}>
      {/* Cropped preview — tap to toggle */}
      <div onClick={onToggle} style={{ cursor:'pointer', position:'relative', width:'100%', overflow:'hidden', background:'#1a1a2e' }}>
        <img
          src={imgSrc}
          alt={item.task_name}
          style={{ width:'100%', height:'auto', display:'block', maxHeight: 300 }}
          onError={e => { e.target.style.display = 'none'; }}
        />
        {/* Accept/decline badge */}
        <div style={{
          position:'absolute', top:8, right:8,
          background: item.accepted ? 'var(--success)' : 'var(--danger)',
          color:'#fff', borderRadius:'50%', width:32, height:32,
          display:'flex', alignItems:'center', justifyContent:'center',
          fontSize:'1.1rem', fontWeight:700, boxShadow:'0 2px 8px rgba(0,0,0,.4)',
        }}>
          {item.accepted ? '✓' : '✕'}
        </div>
        {/* Alt-angle badge (AI-detected grouping) */}
        {item.alt_image_indices?.length > 0 && (
          <div style={{
            position:'absolute', top:8, left:8,
            background:'rgba(124,58,237,.85)', color:'#fff',
            borderRadius:8, padding:'2px 7px', fontSize:'.72rem', fontWeight:600,
          }}>
            📎 +{item.alt_image_indices.length} angle{item.alt_image_indices.length > 1 ? 's' : ''}
          </div>
        )}
      </div>

      {/* Info / edit area */}
      <div style={{ padding:'.65rem .85rem' }}>
        {editing ? (
          <div style={{ display:'flex', flexDirection:'column', gap:'.4rem' }}>
            <input className="form-input" value={item.task_name}
              onChange={e => onUpdateName(e.target.value)}
              style={{ fontWeight:700, fontSize:'.95rem' }} placeholder="Task name" />
            <textarea className="form-input" value={item.notes}
              onChange={e => onUpdateNotes(e.target.value)}
              rows={2} style={{ fontSize:'.85rem', resize:'vertical' }} placeholder="Notes" />
            <button className="btn btn-sm btn-secondary" onClick={() => setEditing(false)}>Done</button>
          </div>
        ) : (
          <>
            <div style={{ display:'flex', alignItems:'flex-start', gap:'.5rem' }}>
              <div style={{ flex:1 }}>
                <div style={{ fontWeight:700, fontSize:'.95rem' }}>{item.task_name}</div>
                {item.vague && <div style={{ fontSize:'.78rem', color:'var(--warning, #e8a100)', marginTop:'.15rem' }}>⚠️ Doesn't say what the thing is. Tap ✏️ to name it.</div>}
                {item.notes && <div style={{ fontSize:'.82rem', color:'var(--text2)', marginTop:'.15rem' }}>{item.notes}</div>}
              </div>
              <button className="btn btn-sm btn-ghost" onClick={onAdjustBbox} title="Adjust crop">Crop</button>
              <button className="btn btn-sm btn-ghost" onClick={() => setEditing(true)} title="Edit text">✏️</button>
            </div>

            {/* Expandable: Duplicate or Assign */}
            <div style={{ marginTop:'.4rem', borderTop:'1px solid var(--border)', paddingTop:'.3rem' }}>
              <button
                onClick={() => setMenuOpen(!menuOpen)}
                style={{
                  background:'none', border:'none', cursor:'pointer',
                  color:'var(--text2)', fontSize:'.78rem', padding:'2px 0',
                  display:'flex', alignItems:'center', gap:'.3rem',
                }}
              >
                <span style={{ display:'inline-block', transform: menuOpen ? 'rotate(90deg)' : 'none', transition:'transform .15s' }}>›</span>
                Duplicate or Assign
              </button>

              {menuOpen && (
                <div style={{ paddingLeft:'.6rem', marginTop:'.25rem', display:'flex', flexDirection:'column', gap:'.2rem' }}>
                  <button
                    onClick={onOpenDupePicker}
                    style={{
                      background:'none', border:'none', cursor:'pointer', textAlign:'left',
                      color:'var(--text)', fontSize:'.82rem', padding:'3px 0',
                      display:'flex', alignItems:'center', gap:'.3rem',
                    }}
                  >
                    <span style={{ color:'var(--text2)', fontSize:'.75rem' }}>∧</span>
                    <span style={{ fontWeight:600 }}>Duplicate:</span>
                    <span style={{ color:'var(--text2)' }}>— select…</span>
                  </button>
                  <button
                    onClick={onOpenUserPicker}
                    style={{
                      background:'none', border:'none', cursor:'pointer', textAlign:'left',
                      color:'var(--text)', fontSize:'.82rem', padding:'3px 0',
                      display:'flex', alignItems:'center', gap:'.3rem',
                    }}
                  >
                    <span style={{ color:'var(--text2)', fontSize:'.75rem' }}>↕</span>
                    <span style={{ fontWeight:600 }}>Assign to:</span>
                    <span style={{ color: assignedUser?.avatar_color || 'var(--accent)', fontWeight:600 }}>{assignedName}</span>
                  </button>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ── BboxAdjuster — full-screen crop box editor ─────────────────────────────

// Bright outline palette — rotates per chore. Matches global accent colors.
const CROP_PALETTE = ['#7c3aed', '#a855f7', '#ef4444', '#f59e0b', '#22c55e'];
function pickPaletteColor(key) {
  const s = String(key || '');
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return CROP_PALETTE[h % CROP_PALETTE.length];
}

function BboxAdjuster({ bbox, sourceImage, taskName, paletteKey, onSave, onCancel }) {
  const containerRef = useRef(null);
  const imgRef = useRef(null);
  const blobUrlRef = useRef(null);
  const [imgSize, setImgSize] = useState(null);
  const [box, setBox] = useState({ x: bbox[0], y: bbox[1], w: bbox[2], h: bbox[3] });
  const dragRef = useRef(null);

  useEffect(() => {
    if (!sourceImage) return;
    const url = URL.createObjectURL(sourceImage);
    blobUrlRef.current = url;
    const img = new Image();
    img.src = url;
    imgRef.current = img;
    img.onload = () => { computeLayout(img); };
    // Revoke on unmount only
    return () => { URL.revokeObjectURL(url); blobUrlRef.current = null; };
  }, [sourceImage]);

  useEffect(() => {
    function handleResize() { if (imgRef.current?.naturalWidth) computeLayout(imgRef.current); }
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  function computeLayout(img) {
    const c = containerRef.current;
    if (!c) return;
    const cw = c.clientWidth, ch = c.clientHeight;
    const imgAspect = img.naturalWidth / img.naturalHeight;
    let dispW, dispH;
    if (imgAspect > cw / ch) { dispW = cw; dispH = cw / imgAspect; }
    else { dispH = ch; dispW = ch * imgAspect; }
    setImgSize({ w: dispW, h: dispH, offsetX: (cw - dispW) / 2, offsetY: (ch - dispH) / 2 });
  }

  function toFrac(e) {
    if (!imgSize || !containerRef.current) return { fx: 0, fy: 0 };
    const rect = containerRef.current.getBoundingClientRect();
    const src = e.touches ? e.touches[0] : e;
    return { fx: (src.clientX - rect.left - imgSize.offsetX) / imgSize.w, fy: (src.clientY - rect.top - imgSize.offsetY) / imgSize.h };
  }

  function handleStart(e) {
    e.preventDefault();
    const { fx, fy } = toFrac(e);
    const zone = hitZone(fx, fy, box);
    if (!zone) return;
    dragRef.current = { type: zone, startFx: fx, startFy: fy, startBox: { ...box } };
  }

  function handleMove(e) {
    if (!dragRef.current) return;
    e.preventDefault();
    const { fx, fy } = toFrac(e);
    const d = dragRef.current, dx = fx - d.startFx, dy = fy - d.startFy, s = d.startBox;
    let newBox;
    if (d.type === 'move') {
      newBox = { x: Math.max(0, Math.min(s.x + dx, 1 - s.w)), y: Math.max(0, Math.min(s.y + dy, 1 - s.h)), w: s.w, h: s.h };
    } else {
      let { x, y, w, h } = s;
      if (d.type.includes('n')) { y = s.y + dy; h = s.h - dy; }
      if (d.type.includes('s')) { h = s.h + dy; }
      if (d.type.includes('w')) { x = s.x + dx; w = s.w - dx; }
      if (d.type.includes('e')) { w = s.w + dx; }
      if (w < 0.03) { w = 0.03; if (d.type.includes('w')) x = s.x + s.w - 0.03; }
      if (h < 0.03) { h = 0.03; if (d.type.includes('n')) y = s.y + s.h - 0.03; }
      x = Math.max(0, Math.min(x, 1 - w)); y = Math.max(0, Math.min(y, 1 - h));
      newBox = { x, y, w, h };
    }
    setBox(newBox);
  }

  function handleEnd() { dragRef.current = null; }

  const bpx = imgSize ? {
    left: imgSize.offsetX + box.x * imgSize.w, top: imgSize.offsetY + box.y * imgSize.h,
    width: box.w * imgSize.w, height: box.h * imgSize.h,
  } : null;

  const handleSize = 24;
  const hs = (pos) => ({ position:'absolute', width:handleSize, height:handleSize, background:'var(--accent)', border:'2px solid #fff', borderRadius:4, ...pos });

  return (
    <div style={{ display:'flex', flexDirection:'column', height:'100%', background:'var(--surface)' }}>
      <div className="modal-header" style={{ flexShrink:0 }}>
        <button className="btn btn-ghost btn-icon" onClick={onCancel}>✕</button>
        <h2 style={{ flex:1, fontSize:'.95rem' }}>Adjust: {taskName}</h2>
        <button className="btn btn-success" onClick={() => {
          const img = imgRef.current;
          if (img?.naturalWidth) {
            // Same picture the server saves: a roomy colour zoom with the box outlined.
            const W = img.naturalWidth, H = img.naturalHeight;
            const [vx, vy, vw, vh] = cropWindow([box.x, box.y, box.w, box.h]);
            const px = Math.round(vx * W), py = Math.round(vy * H);
            const pw = Math.max(1, Math.round(vw * W)), ph = Math.max(1, Math.round(vh * H));
            const c = document.createElement('canvas');
            c.width = pw; c.height = ph;
            const ctx = c.getContext('2d');
            ctx.drawImage(img, px, py, pw, ph, 0, 0, pw, ph);
            const lw = Math.max(3, Math.round(pw / 150));
            ctx.strokeStyle = pickPaletteColor(paletteKey);
            ctx.lineWidth = lw;
            ctx.strokeRect(box.x * W - px + lw / 2, box.y * H - py + lw / 2, Math.max(1, box.w * W - lw), Math.max(1, box.h * H - lw));
            c.toBlob(blob => onSave([box.x, box.y, box.w, box.h], blob || null), 'image/webp', 0.85);
          } else {
            onSave([box.x, box.y, box.w, box.h], null);
          }
        }}>Save</button>
      </div>
      <div style={{ fontSize:'.78rem', color:'var(--text2)', textAlign:'center', padding:'.25rem', flexShrink:0 }}>
        Drag box to move. Drag corners to resize.
      </div>
      <div ref={containerRef} style={{ flex:1, position:'relative', overflow:'hidden', touchAction:'none', background:'#111', userSelect:'none' }}
        onMouseDown={handleStart} onMouseMove={handleMove} onMouseUp={handleEnd} onMouseLeave={handleEnd}
        onTouchStart={handleStart} onTouchMove={handleMove} onTouchEnd={handleEnd}>
        {imgSize && blobUrlRef.current && (
          <img src={blobUrlRef.current} alt="" style={{
            position:'absolute', left:imgSize.offsetX, top:imgSize.offsetY,
            width:imgSize.w, height:imgSize.h, pointerEvents:'none', filter:'brightness(0.6)',
          }} />
        )}
        {bpx && <>
          <div style={{ position:'absolute', left:imgSize.offsetX, top:imgSize.offsetY, width:imgSize.w, height:bpx.top-imgSize.offsetY, background:'rgba(0,0,0,0.5)', pointerEvents:'none' }} />
          <div style={{ position:'absolute', left:imgSize.offsetX, top:bpx.top+bpx.height, width:imgSize.w, height:(imgSize.offsetY+imgSize.h)-(bpx.top+bpx.height), background:'rgba(0,0,0,0.5)', pointerEvents:'none' }} />
          <div style={{ position:'absolute', left:imgSize.offsetX, top:bpx.top, width:bpx.left-imgSize.offsetX, height:bpx.height, background:'rgba(0,0,0,0.5)', pointerEvents:'none' }} />
          <div style={{ position:'absolute', left:bpx.left+bpx.width, top:bpx.top, width:(imgSize.offsetX+imgSize.w)-(bpx.left+bpx.width), height:bpx.height, background:'rgba(0,0,0,0.5)', pointerEvents:'none' }} />
        </>}
        {bpx && (
          <div style={{ position:'absolute', left:bpx.left, top:bpx.top, width:bpx.width, height:bpx.height, border:'2px solid #fff', boxSizing:'border-box', pointerEvents:'none' }}>
            <div style={hs({ top:-handleSize/2, left:-handleSize/2 })} />
            <div style={hs({ top:-handleSize/2, right:-handleSize/2 })} />
            <div style={hs({ bottom:-handleSize/2, left:-handleSize/2 })} />
            <div style={hs({ bottom:-handleSize/2, right:-handleSize/2 })} />
          </div>
        )}
      </div>
    </div>
  );
}

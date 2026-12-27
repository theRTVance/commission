import React, { useState, useContext, createContext } from 'react';
import { currency, isOverdue, getStatus, imageUrl, speak, speakPlaylist, stopSpeak, fmt12h } from '../../utils/api';
import CyclingImage from '../common/CyclingImage';
import { MaybeCast } from '../common/CastBar';
import { toSlots, isFinished } from '../../utils/imagePair';
import StatusBadge from '../common/StatusBadge';
import { useAuth } from '../../hooks/useAuth.jsx';

const DAY_ABBRS = ['S','M','T','W','Th','F','S'];

// Statuses that use the new compact layout
const NEW_LAYOUT_STATUSES = new Set(['assigned','submitted','rejected','payment_adjusted','scheduled']);

function RepeatBadge({ repeat_type, repeat_days }) {
  if (!repeat_type || repeat_type === 'none') return null;
  return (
    <span style={{ display:'inline-flex', alignItems:'center', gap:'.25rem', fontSize:'.72rem', color:'var(--text2)' }}>
      🔁
      {repeat_type === 'daily' && 'Daily'}
      {repeat_type === 'monthly' && 'Monthly'}
      {repeat_type === 'weekly' && (
        <>
          <span>Weekly</span>
          {DAY_ABBRS.map((abbr, i) => {
            const active = Array.isArray(repeat_days) && repeat_days.includes(i);
            return (
              <span key={i} style={{
                color:      active ? 'var(--accent)' : 'var(--text3)',
                fontWeight: active ? 700 : 400,
                opacity:    active ? 1 : 0.45,
              }}>{abbr}</span>
            );
          })}
        </>
      )}
      {repeat_type !== 'daily' && repeat_type !== 'weekly' && repeat_type !== 'monthly' && (
        <span style={{ textTransform:'capitalize' }}>{repeat_type}</span>
      )}
    </span>
  );
}


function formatDue(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const now = new Date();
  const isToday    = d.toDateString() === now.toDateString();
  const isTomorrow = d.toDateString() === new Date(now.getTime() + 86400000).toDateString();
  if (isToday)    return `Today ${d.toLocaleTimeString([], { hour:'numeric', minute:'2-digit' })}`;
  if (isTomorrow) return `Tomorrow ${d.toLocaleTimeString([], { hour:'numeric', minute:'2-digit' })}`;
  return d.toLocaleDateString('en-US', { month:'short', day:'numeric', hour:'numeric', minute:'2-digit' });
}

function formatDateCompact(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.getMonth()+1}/${d.getDate()}`;
}

function getStatusDate(chore) {
  if (chore.status === 'submitted' && chore.submitted_at)
    return { label: 'Submitted', iso: chore.submitted_at };
  if (chore.status === 'rejected' && chore.updated_at)
    return { label: 'Reassigned', iso: chore.updated_at };
  if (chore.status === 'payment_adjusted' && chore.updated_at)
    return { label: 'Adjusted', iso: chore.updated_at };
  return { label: 'Assigned', iso: chore.created_at };
}

// Provided by the parent hub: opens the chore with the rejection reason box already open.
export const QuickRejectContext = createContext(null);

export default function ChoreCard({ chore, onClick, onApprove, locked }) {
  const { user } = useAuth();
  const quickReject = useContext(QuickRejectContext);
  const ttsAvailable = user?.tts_available ?? false;
  const [ttsState, setTtsState] = useState('idle');     // 'idle'|'loading'|'playing'
  const [aiTtsState, setAiTtsState] = useState('idle');
  const overdue = isOverdue(chore);
  const st = getStatus(chore.status, overdue);

  // ── Locked future chores ────────────────────────────────────────────────
  if (locked) {
    const availDate = chore.due_date
      ? new Date(chore.due_date).toLocaleDateString('en-US', { weekday:'short', month:'short', day:'numeric' })
      : null;
    return (
      <div className="chore-card" style={{ opacity:.5, cursor:'default', userSelect:'none' }}>
        <div className="chore-card-header">
          <span style={{ fontSize:'1.3rem' }}>🔒</span>
          <div className="chore-card-title">{chore.bounty_id ? '💰 ' : ''}{chore.task_name}</div>
          {chore.is_paid_chore !== false && (
            <span className="chore-card-amount">{currency((chore.adjusted_units || chore.base_units) * chore.rate_per_unit)}</span>
          )}
        </div>
        <div className="chore-card-meta" style={{ fontSize:'.8rem', color:'var(--text2)' }}>
          {availDate && <span>📅 Available {availDate}</span>}
          {chore.window_start && chore.window_end && (
            <span>⏰ {fmt12h(chore.window_start)}–{fmt12h(chore.window_end)}</span>
          )}
        </div>
      </div>
    );
  }

  // Build full playlist: combined chore MP3 → AI review → user notes (played in series)
  const allNotesPre = chore.notes || [];
  const taskNotesPre = allNotesPre.filter(n => n.note_type === 'task' && n.note_text).map(n => n.note_text).join('. ');
  const choreFallbackText = [
    chore.task_name,
    chore.is_paid_chore ? `Pays ${currency((chore.adjusted_units || chore.base_units) * chore.rate_per_unit)}` : 'Unpaid',
    chore.due_date ? `Due ${new Date(chore.due_date).toLocaleDateString('en-US', { weekday: 'long' })}` : null,
  ].filter(Boolean).join('. ');

  function buildPlaylist() {
    const list = [];
    // 1. Main chore audio — stable across note edits. Built from name + date +
    //    pay rate + prereqs only (NOT notes). See backend buildChoreTtsScript.
    list.push({
      url: chore.task_audio_url ?? null,
      text: chore.task_audio_text || choreFallbackText,
    });
    // 2. Notes addendum — separate MP3 so adding a note doesn't invalidate the
    //    main cache. Falls back to a frontend-built string if backend didn't
    //    render notes_audio_text (older response shapes).
    if (chore.notes_audio_text || taskNotesPre) {
      list.push({
        url: chore.notes_audio_url ?? null,
        text: chore.notes_audio_text || taskNotesPre,
      });
    }
    // 3. AI review (Grandpa's speech)
    const aiNote = allNotesPre.find(n => n.note_type === 'ai_review');
    if (aiNote) {
      try {
        const ai = JSON.parse(aiNote.note_text);
        // Grandpa's review is three clips: one generated verdict line plus two
        // pre-recorded pool lines. Push them separately so each is its own cache
        // entry — the pooled two are permanent and always hit. Falls back to the
        // single combined `speech` for reviews written before 2026-08-15.
        if (Array.isArray(ai.audio_playlist) && ai.audio_playlist.length) {
          ai.audio_playlist.forEach(item =>
            list.push({ url: item.url ?? null, text: item.text })
          );
        } else if (ai.speech) {
          list.push({ url: ai.audio_url ?? null, text: ai.speech });
        }
      } catch {}
    }
    // 4. Other notes: rejection, comment, adjustment (each a separate track).
    for (const n of allNotesPre) {
      if (n.note_type === 'character_comment') {
        // Catcha's own comment: JSON note with his recording. Never speak the raw JSON.
        try { const cc = JSON.parse(n.note_text); if (cc?.text) list.push({ url: cc.audio_url ?? null, text: cc.text, speaker: cc.speaker }); } catch {}
      } else if (n.note_type !== 'task' && n.note_type !== 'ai_review' && n.note_text) {
        // audio_url + read_by: a note recorded by a specific character (Agnes rejections)
        list.push({ url: n.audio_url ?? null, text: n.note_text, speaker: n.audio_url ? n.read_by?.speaker : undefined });
      }
    }
    return list;
  }

  function handleSpeak(e) {
    e.stopPropagation();
    if (ttsState === 'playing') { stopSpeak(); return; }
    if (ttsState === 'loading') return;
    speakPlaylist(buildPlaylist(), setTtsState);
  }

  // ── NEW layout: assigned / submitted / rejected / payment_adjusted ──────
  if (NEW_LAYOUT_STATUSES.has(chore.status)) {
    const { label: dateLabel, iso: dateIso } = getStatusDate(chore);
    const allNotes = chore.notes || [];
    const aiReview = (() => {
      const n = allNotes.find(n => n.note_type === 'ai_review');
      if (!n) return null;
      try { return JSON.parse(n.note_text); } catch { return null; }
    })();
    const taskNotes    = allNotes.filter(n => n.note_type === 'task');
    // Parents: the cast (review + character comments) stays behind the score bar until opened.
    const collapseCast = !!aiReview && (user.role === 'parent' || user.role === 'admin');
    const castNotes    = collapseCast ? allNotes.filter(n => n.note_type === 'character_comment').flatMap(n => {
      try { const cc = JSON.parse(n.note_text); return cc?.text ? [cc] : []; } catch { return []; }
    }) : [];
    const userNotes    = allNotes.filter(n => n.note_type !== 'ai_review' && n.note_type !== 'task'
      && !(collapseCast && n.note_type === 'character_comment'));
    const firstName    = chore.assigned_user_name ? chore.assigned_user_name.split(' ')[0] : null;
    const amount       = chore.is_paid_chore
      ? currency((chore.adjusted_units || chore.base_units) * chore.rate_per_unit)
      : 'Unpaid';
    const refImgs   = chore.images ? chore.images.filter(i => i.image_type === 'reference') : [];
    const proofImgs = chore.images ? chore.images.filter(i => i.image_type === 'proof') : [];

    // Image sizes: 1 = 140px, 2 = 120px, 3 = 100px, 4+ = 90px (all square, horizontally scrollable)
    function imgRowStyle(count) {
      const sz = count === 1 ? 140 : count === 2 ? 120 : count === 3 ? 100 : 90;
      return { width: sz, height: sz, flexShrink: 0 };
    }

    return (
      <div
        className={`chore-card chore-card-new ${overdue ? 'overdue-card' : ''}`}
        onClick={onClick}
        style={overdue ? { borderColor:'var(--danger)' } : {}}
      >
        {/* Row 1: 🔊 · icon · user—amount | title drops to line 2 on mobile */}
        <div className="ccn-header">
          <button className="tts-btn ccn-tts" onClick={handleSpeak} disabled={ttsState === 'loading'}>
            {ttsState === 'loading' ? '⏳' : ttsState === 'playing' ? '⏹' : '🔊'}
          </button>
          <span className="ccn-icon">{st.icon}</span>
          <div className="ccn-right">
            {firstName && <span className="ccn-user">{firstName}</span>}
            <span className={`ccn-amount ${!chore.is_paid_chore ? 'ccn-amount--unpaid' : ''}`}>{amount}</span>
          </div>
          <span className="ccn-title">{chore.task_name}</span>
        </div>

        {/* Row 2: status (no shrink) · repeat · compact date · created-by — all one line */}
        <div className="ccn-meta">
          <StatusBadge chore={chore} />
          <RepeatBadge repeat_type={chore.repeat_type} repeat_days={chore.repeat_days} />
          <span className="ccn-meta-secondary">{dateLabel} {formatDateCompact(dateIso)}</span>
          {(chore.assigner_name || chore.created_by_name) && (
            <span className="ccn-meta-secondary" style={{ display:'inline-flex', alignItems:'center', gap:'.25rem' }}>
              {chore.assigner_image && <img src={chore.assigner_image} alt="" style={{ width:16, height:16, borderRadius:4, objectFit:'cover' }} />}
              by {(chore.assigner_name || chore.created_by_name).split(' ')[0]}</span>
          )}
          {chore.ai_assisted && <span className="ccn-claude ccn-meta-secondary">🤖</span>}
          {chore.prereq_count > 0 && (
            <span className="ccn-meta-secondary" style={{ color:'var(--accent)' }}>
              🔗 {chore.prereq_count} required
            </span>
          )}
        </div>

        {/* Row 3: due date / window */}
        {(chore.due_date || (chore.window_start && chore.window_end)) && (
          <div className="ccn-due">
            {chore.due_date && (
              <span style={{ color: overdue ? 'var(--danger)' : 'var(--text2)' }}>
                {overdue ? '⏰' : '📅'} Due {formatDue(chore.due_date)}
              </span>
            )}
            {chore.window_start && chore.window_end && (
              <span style={{ color:'var(--text2)' }}>
                🕐 {fmt12h(chore.window_start)}–{fmt12h(chore.window_end)}
              </span>
            )}
          </div>
        )}

        {/* Reference images row */}
        {refImgs.length > 0 && (
          <>
            <div className="ccn-img-section-label">Assigned:</div>
            <div className="ccn-img-row">
              {toSlots(refImgs).map((slot, i, all) => (
                <CyclingImage key={i} images={slot} alt="ref"
                  style={{ ...imgRowStyle(all.length), objectFit:'cover', borderRadius:6, border:'1px solid var(--border)' }} />
              ))}
            </div>
          </>
        )}

        {/* Proof images row */}
        {proofImgs.length > 0 && (
          <>
            <div className="ccn-img-section-label">Proof of Work:</div>
            <div className="ccn-img-row">
              {proofImgs.map((img, i) => (
                <img key={i} src={imageUrl(img.image_path)} alt="proof"
                  style={{ ...imgRowStyle(proofImgs.length), objectFit:'cover', borderRadius:6, border:'1px solid var(--border)' }} />
              ))}
            </div>
          </>
        )}

        {/* Task creator notes */}
        {taskNotes.length > 0 && (
          <div className="ccn-notes-block">
            <span className="ccn-notes-label">Notes:</span>
            {taskNotes.map((n, i) => (
              <div key={i} className="ccn-notes-text">{n.note_text}</div>
            ))}
          </div>
        )}

        {/* AI character review bubble */}
        {aiReview && (
          <MaybeCast collapse={collapseCast} review={aiReview} extra={castNotes.map(cc => ({ url: cc.audio_url ?? null, text: cc.text, speaker: cc.speaker }))}>
          <div className="ccn-ai-bubble" onClick={e => e.stopPropagation()}>
            <div style={{ overflow:'hidden' }}>
              {ttsAvailable && (
                <img src="/grandpa-choreous.jpg" alt="Grandpa Choragous"
                  style={{ float:'left', width:57, height:57, borderRadius:6, objectFit:'cover', marginRight:'.45rem', marginBottom:'.2rem' }} />
              )}
              <div style={{ display:'flex', alignItems:'center', gap:'.35rem', marginBottom:'.2rem' }}>
                {ttsAvailable && <span style={{ fontWeight:700, color:'var(--accent)' }}>{aiReview.character_name}</span>}
                <span style={{
                  fontSize: '.68rem', padding: '1px 5px', borderRadius: 4, fontWeight: 600, color: '#fff',
                  background: aiReview.verdict === 'done' ? 'var(--success)' : aiReview.verdict === 'not_done' ? 'var(--danger)' : 'var(--warning)',
                }}>
                  {aiReview.verdict === 'done' ? '✓ Done' : aiReview.verdict === 'not_done' ? '✗ Not Done' : aiReview.verdict === 'location_blocked' ? '📷 Unclear' : aiReview.verdict === 'wrong_scene' ? '🔍 Wrong Scene' : '? Unsure'}
                  {aiReview.confidence ? ` ${aiReview.confidence}%` : ''}
                </span>
                <button
                  className="tts-btn" style={{ marginLeft:'auto', fontSize:'.85rem' }}
                  disabled={aiTtsState === 'loading'}
                  onClick={e => {
                    e.stopPropagation();
                    if (aiTtsState === 'playing') { stopSpeak(); return; }
                    speak(aiReview.speech, aiReview.audio_url ?? null, setAiTtsState);
                  }}
                >{aiTtsState === 'loading' ? '⏳' : aiTtsState === 'playing' ? '⏹' : '🔊'}</button>
              </div>
              <div style={{ color:'var(--text2)', fontStyle:'italic', fontSize:'.78rem', lineHeight:1.45 }}>{aiReview.speech}</div>
            </div>
            {castNotes.map((cc, i) => (
              <div key={i} className="ccn-notes-text"><strong>{cc.name || 'Catcha'}:</strong> {cc.text}</div>
            ))}
          </div>
          </MaybeCast>
        )}

        {/* User-added notes (rejection reasons, parent comments, etc.) */}
        {userNotes.length > 0 && (
          <div className="ccn-user-notes">
            {userNotes.map((n, i) => {
              // character_comment notes store JSON ({speaker,name,image,text,audio_url}); never show it raw.
              if (n.note_type === 'character_comment') {
                let cc = null; try { cc = JSON.parse(n.note_text); } catch {}
                if (!cc?.text) return null;
                return (
                  <div key={i} className="ccn-notes-text" style={{ display:'flex', alignItems:'center', gap:'.4rem' }}>
                    {cc.image && <img src={cc.image} alt="" style={{ width:22, height:22, borderRadius:'50%', objectFit:'cover' }} />}
                    <span><strong>{cc.name || 'Catcha'}:</strong> {cc.text}</span>
                  </div>
                );
              }
              return <div key={i} className="ccn-notes-text">{n.note_text}</div>;
            })}
          </div>
        )}

        {/* Quick approve */}
        {onApprove && chore.status === 'submitted' && (
          <div style={{ marginTop:'.25rem', display:'flex', justifyContent:'space-between', gap:'.5rem' }}>
            <button className="btn btn-success btn-sm" onClick={e => { e.stopPropagation(); onApprove(chore); }}>
              ✓ Quick Approve
            </button>
            {quickReject && (
              <button className="btn btn-danger btn-sm" onClick={e => { e.stopPropagation(); quickReject(chore); }}>
                🚫 Quick Reject
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  // ── ORIGINAL layout: approved / paid (unchanged) ────────────────────────
  const amount = chore.is_paid_chore
    ? currency((chore.adjusted_units || chore.base_units) * chore.rate_per_unit)
    : 'Unpaid';

  const proofImages = chore.images ? chore.images.filter(i => i.image_type === 'proof') : [];
  const refImages   = chore.images ? chore.images.filter(i => i.image_type === 'reference') : [];
  const refSlots    = toSlots(refImages);
  const refOverflow = refSlots.length > 4 ? refSlots.length - 3 : 0;
  const refVisible  = refOverflow > 0 ? refSlots.slice(0, 3) : refSlots;

  return (
    <div className={`chore-card ${overdue ? 'overdue-card' : ''}`} onClick={onClick}
      style={overdue ? { borderColor:'var(--danger)' } : {}}>

      <div className="chore-card-header">
        <span style={{ fontSize:'1.3rem' }}>{st.icon}</span>
        <div className="chore-card-title">
          {chore.task_name}
          {chore.assigned_user_name && <span style={{ color:'var(--text2)', fontWeight:400, fontSize:'.88rem' }}> · {chore.assigned_user_name}</span>}
        </div>
        {chore.is_paid_chore !== false && (
          <span className="chore-card-amount">{amount}</span>
        )}
      </div>

      <RepeatBadge repeat_type={chore.repeat_type} repeat_days={chore.repeat_days} />

      <div className="chore-card-meta">
        <StatusBadge chore={chore} />
        {chore.due_date && (
          <span style={{ color: overdue ? 'var(--danger)' : 'var(--text2)' }}>
            {overdue ? '⏰' : '📅'} {formatDue(chore.due_date)}
          </span>
        )}
        {chore.window_start && chore.window_end && (
          <span style={{ color:'var(--text2)' }}>
            ⏰ {fmt12h(chore.window_start)}–{fmt12h(chore.window_end)}
          </span>
        )}
        {chore.submitted_at && chore.status === 'submitted' && (
          <span>Submitted {formatDue(chore.submitted_at)}</span>
        )}
        {chore.approved_at && chore.status === 'approved' && (
          <span style={{ color:'var(--text2)' }}>✅ Approved {formatDue(chore.approved_at)}</span>
        )}
        {chore.submitted_at && chore.status === 'approved' && (
          <span style={{ color:'var(--text2)' }}>📤 Submitted {formatDue(chore.submitted_at)}</span>
        )}
      </div>

      {refImages.length > 0 && (
        <div className="thumb-strip">
          {refVisible.map((slot, i) => (
            <CyclingImage key={i} images={slot} still={isFinished(chore)} className="thumb-strip-img" alt="ref" />
          ))}
          {refOverflow > 0 && (
            <div className="thumb-strip-img thumb-strip-overflow">+{refOverflow}</div>
          )}
        </div>
      )}

      {proofImages.length > 0 && (
        <div className="thumb-strip">
          {proofImages.slice(0, 4).map((img, i) => (
            <img key={i} className="thumb-strip-img" src={imageUrl(img.image_path)} alt="proof" />
          ))}
          {proofImages.length > 4 && (
            <div className="thumb-strip-img thumb-strip-overflow">+{proofImages.length - 4}</div>
          )}
        </div>
      )}

      <div className="chore-card-actions">
        <button className="tts-btn" onClick={handleSpeak} disabled={ttsState === 'loading'}>{ttsState === 'loading' ? '⏳' : ttsState === 'playing' ? '⏹' : '🔊'} Read</button>
        {onApprove && chore.status === 'submitted' && (
          <button className="btn btn-success btn-sm" onClick={e => { e.stopPropagation(); onApprove(chore); }}>
            ✓ Quick Approve
          </button>
        )}
      </div>
    </div>
  );
}

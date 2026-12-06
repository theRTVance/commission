import React, { useState } from 'react';
import { speakPlaylist, stopSpeak } from '../../utils/api';

const LABELS = { done: '✓ Done', partial: '◐ Partly Done', not_done: '✗ Not Done', location_blocked: '📷 Unclear', wrong_scene: '🔍 Wrong Scene' };

/** Everything the cast said, in order, in whichever shape the review was saved. */
export function castPlaylist(review, extra = []) {
  const lines = review.chat_log?.length ? review.chat_log
    : review.audio_playlist?.length ? review.audio_playlist
    : [{ url: review.audio_url, text: review.speech }];
  return [...lines.map(l => ({ url: l.audio_url ?? l.url ?? null, text: l.text })), ...extra].filter(l => l.text);
}

/** Parent view of an AI review (user, 2026-12-05): only the score and Play all until opened. */
export default function CastBar({ review, extra, children }) {
  const [open, setOpen] = useState(false);
  const [tts, setTts] = useState('idle');
  const toggle = (e) => { e.stopPropagation(); setOpen(o => !o); };
  const small = { fontSize: '.78rem', padding: '2px 8px' };
  if (open) {
    return (
      <>
        {children}
        <button type="button" className="btn btn-secondary btn-sm" style={{ ...small, marginTop: '.35rem' }} onClick={toggle}>▴ Hide comments</button>
      </>
    );
  }
  return (
    <div onClick={e => e.stopPropagation()} style={{ display: 'flex', alignItems: 'center', gap: '.5rem', margin: '.25rem 0' }}>
      <span style={{
        fontSize: '.8rem', padding: '2px 8px', borderRadius: 4, fontWeight: 700, color: '#fff',
        background: review.verdict === 'done' ? 'var(--success)' : review.verdict === 'not_done' ? 'var(--danger)' : 'var(--warning)',
      }}>
        {LABELS[review.verdict] || '? Unsure'}{review.confidence ? ` ${review.confidence}%` : ''}
      </span>
      <button type="button" className="btn btn-secondary btn-sm" style={{ ...small, marginLeft: 'auto' }} disabled={tts === 'loading'}
        onClick={e => {
          e.stopPropagation();
          if (tts === 'playing') { stopSpeak(); return; }
          speakPlaylist(castPlaylist(review, extra), setTts);
        }}>{tts === 'loading' ? '⏳ Play all' : tts === 'playing' ? '⏹ Stop' : '🔊 Play all'}</button>
      <button type="button" className="btn btn-secondary btn-sm" style={small} aria-label="Show comments" onClick={toggle}>▾</button>
    </div>
  );
}

/** Collapses `children` behind the bar when `collapse` is true; otherwise shows them as they are. */
export function MaybeCast({ collapse, review, extra, children }) {
  return collapse ? <CastBar review={review} extra={extra}>{children}</CastBar> : children;
}

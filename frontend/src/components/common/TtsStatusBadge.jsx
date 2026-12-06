import React, { useState, useEffect, useRef } from 'react';
import { api } from '../../utils/api';

export default function TtsStatusBadge() {
  const [status, setStatus] = useState(null);
  const timerRef = useRef(null);

  async function poll() {
    try {
      const s = await api.get('/tts/status');
      setStatus(s);
    } catch {
      setStatus(null);
    }
  }

  useEffect(() => {
    poll();
    timerRef.current = setInterval(poll, 15_000);
    return () => clearInterval(timerRef.current);
  }, []);

  // Poll faster while starting up so the badge updates promptly when ready
  useEffect(() => {
    if (!status?.starting) return;
    const fast = setInterval(poll, 5_000);
    return () => clearInterval(fast);
  }, [status?.starting]);

  if (!status?.available) return null;

  const isStarting = status.starting && !status.busy;
  const total = status.queue_depth + (status.busy ? 1 : 0);

  if (!isStarting && !status.busy && total === 0) return null;

  const label = isStarting
    ? 'Grandpa warming up…'
    : status.busy
      ? `${status.pct}%${total > 1 ? ` +${total - 1}` : ''}`
      : `+${total}`;

  const title = isStarting
    ? 'Grandpa Choragous is loading (~3 min). Audio will be ready soon.'
    : status.current_text
      ? `Generating: "${status.current_text}"`
      : `${total} track${total !== 1 ? 's' : ''} queued`;

  return (
    <div
      title={title}
      style={{
        display: 'flex', alignItems: 'center', gap: '.3rem',
        background: isStarting ? 'rgba(234,179,8,.15)' : 'rgba(124,58,237,.15)',
        border: `1px solid ${isStarting ? 'rgba(234,179,8,.45)' : 'rgba(124,58,237,.35)'}`,
        borderRadius: 999, padding: '.2rem .55rem',
        fontSize: '.75rem', fontWeight: 600,
        color: isStarting ? '#a16207' : 'var(--accent)',
        userSelect: 'none',
      }}
    >
      <span style={{ display: 'inline-block', animation: 'spin 1.2s linear infinite' }}>
        {isStarting ? '⏳' : '🎙️'}
      </span>
      {label}
    </div>
  );
}

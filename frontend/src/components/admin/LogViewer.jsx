import React, { useState, useRef, useEffect } from 'react';

const TYPE_COLORS = {
  log:   'var(--text)',
  warn:  'var(--warning)',
  error: 'var(--danger)',
  api:   '#38bdf8',
  click: 'var(--text2)',
};

const TYPE_ICONS = {
  log:   '📝',
  warn:  '⚠️',
  error: '❌',
  api:   '🌐',
  click: '👆',
};

const ALL_FILTERS = ['log', 'warn', 'error', 'api', 'click'];

export default function LogViewer({ entries, onClear }) {
  const [filters, setFilters] = useState(new Set(['log', 'warn', 'error', 'api']));
  const [autoScroll, setAutoScroll] = useState(true);
  const bottomRef = useRef(null);

  useEffect(() => {
    if (autoScroll && bottomRef.current) {
      bottomRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [entries, autoScroll]);

  function toggleFilter(type) {
    setFilters(f => {
      const next = new Set(f);
      next.has(type) ? next.delete(type) : next.add(type);
      return next;
    });
  }

  const visible = entries.filter(e => filters.has(e.type));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      {/* Toolbar */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '.4rem', marginBottom: '.5rem', flexWrap: 'wrap' }}>
        {ALL_FILTERS.map(type => (
          <button
            key={type}
            className="btn btn-sm"
            style={{
              padding: '.2rem .55rem',
              fontSize: '.72rem',
              background: filters.has(type) ? 'rgba(124,58,237,.25)' : 'var(--surface2)',
              color: filters.has(type) ? TYPE_COLORS[type] : 'var(--text3)',
              border: `1px solid ${filters.has(type) ? 'rgba(124,58,237,.5)' : 'var(--border)'}`,
            }}
            onClick={() => toggleFilter(type)}
          >
            {TYPE_ICONS[type]} {type}
          </button>
        ))}
        <div style={{ flex: 1 }} />
        <label style={{ display: 'flex', alignItems: 'center', gap: '.3rem', fontSize: '.75rem', color: 'var(--text2)', cursor: 'pointer' }}>
          <input type="checkbox" checked={autoScroll} onChange={e => setAutoScroll(e.target.checked)} />
          Auto-scroll
        </label>
        <button
          className="btn btn-sm"
          style={{ fontSize: '.72rem', color: 'var(--danger)', border: '1px solid rgba(239,68,68,.3)', background: 'rgba(239,68,68,.08)' }}
          onClick={onClear}
        >
          Clear
        </button>
      </div>

      {/* Log entries */}
      <div style={{
        flex: 1, minHeight: 0, overflowY: 'auto',
        background: '#0a0a12', borderRadius: 8, border: '1px solid var(--border)',
        padding: '.5rem', fontFamily: 'monospace', fontSize: '.72rem', lineHeight: 1.6,
      }}>
        {visible.length === 0 && (
          <div style={{ color: 'var(--text3)', textAlign: 'center', paddingTop: '2rem' }}>
            No log entries yet — try clicking around or making an API call.
          </div>
        )}
        {visible.map(entry => (
          <div key={entry.id} style={{ display: 'flex', gap: '.5rem', borderBottom: '1px solid rgba(255,255,255,.03)', paddingBottom: '.15rem', marginBottom: '.1rem' }}>
            <span style={{ color: 'var(--text3)', flexShrink: 0 }}>
              {new Date(entry.ts).toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })}
            </span>
            <span style={{ color: TYPE_COLORS[entry.type], flexShrink: 0 }}>{TYPE_ICONS[entry.type]}</span>
            <span style={{ color: TYPE_COLORS[entry.type], wordBreak: 'break-all' }}>{entry.text}</span>
          </div>
        ))}
        <div ref={bottomRef} />
      </div>
    </div>
  );
}

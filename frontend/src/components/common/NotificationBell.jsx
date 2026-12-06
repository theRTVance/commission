import React, { useState, useRef, useEffect } from 'react';

// Bell: full color if any notifications; greyscale + 50% opacity if none.
function bellStyle(hasAny) {
  return {
    fontSize: '1.35rem',
    lineHeight: 1,
    filter: hasAny ? 'none' : 'grayscale(1)',
    opacity: hasAny ? 1 : 0.5,
    cursor: 'pointer',
    position: 'relative',
    userSelect: 'none',
  };
}

function Badge({ n }) {
  if (!n) return null;
  return (
    <span style={{
      position: 'absolute', top: -5, right: -6,
      background: 'var(--danger)', color: '#fff',
      borderRadius: '999px', fontSize: '.6rem', fontWeight: 700,
      minWidth: 16, height: 16, display: 'flex', alignItems: 'center', justifyContent: 'center',
      padding: '0 3px', lineHeight: 1,
    }}>{n > 99 ? '99+' : n}</span>
  );
}

function Row({ icon, label, count, onClick }) {
  if (!count && count !== 0) return null;
  return (
    <button
      onClick={onClick}
      style={{
        display: 'flex', alignItems: 'center', gap: '.65rem',
        width: '100%', padding: '.75rem 1rem', background: 'none',
        border: 'none', borderBottom: '1px solid var(--border)',
        color: count > 0 ? 'var(--text)' : 'var(--text2)',
        cursor: count > 0 ? 'pointer' : 'default',
        fontSize: '.92rem', textAlign: 'left',
      }}
      onMouseEnter={e => { if (count > 0) e.currentTarget.style.background = 'rgba(124,58,237,.1)'; }}
      onMouseLeave={e => { e.currentTarget.style.background = 'none'; }}
    >
      <span style={{ fontSize: '1.1rem' }}>{icon}</span>
      <span style={{ flex: 1 }}>{label}</span>
      <span style={{
        background: count > 0 ? 'var(--accent)' : 'var(--border)',
        color: count > 0 ? '#fff' : 'var(--text2)',
        borderRadius: '999px', fontSize: '.75rem', fontWeight: 700,
        minWidth: 22, height: 22, display: 'flex', alignItems: 'center', justifyContent: 'center',
        padding: '0 6px',
      }}>{count}</span>
    </button>
  );
}

// Bell dropdown — child view
function ChildPanel({ counts, onNav, onClose }) {
  const total = (counts.pending || 0) + (counts.progress || 0) + (counts.punishments || 0);
  return (
    <>
      <div style={{ padding: '.65rem 1rem', fontWeight: 700, fontSize: '.8rem', color: 'var(--text2)', borderBottom: '1px solid var(--border)', textTransform: 'uppercase', letterSpacing: '.05em' }}>
        {total > 0 ? `${total} notification${total !== 1 ? 's' : ''}` : 'No notifications'}
      </div>
      <Row icon="📋" label="Pending Chores"      count={counts.pending || 0}     onClick={() => { onNav('chores');   onClose(); }} />
      <Row icon="📊" label="In Progress"          count={counts.progress || 0}    onClick={() => { onNav('progress'); onClose(); }} />
      <Row icon="⚠️" label="Punishments / Disputes" count={counts.punishments || 0} onClick={() => { onNav('bank');     onClose(); }} />
    </>
  );
}

// Bell dropdown — parent/admin view
function ParentPanel({ counts, onNav, onClose }) {
  const total = (counts.pending || 0) + (counts.progress || 0) + (counts.punishments || 0);
  return (
    <>
      <div style={{ padding: '.65rem 1rem', fontWeight: 700, fontSize: '.8rem', color: 'var(--text2)', borderBottom: '1px solid var(--border)', textTransform: 'uppercase', letterSpacing: '.05em' }}>
        My tasks {total > 0 ? `· ${total}` : ''}
      </div>
      <Row icon="📋" label="My Pending Chores"    count={counts.pending || 0}     onClick={() => { onNav('chores');   onClose(); }} />
      <Row icon="📊" label="My In Progress"        count={counts.progress || 0}    onClick={() => { onNav('progress'); onClose(); }} />
      <Row icon="⚠️" label="Punishments / Disputes" count={counts.punishments || 0} onClick={() => { onNav('bank');     onClose(); }} />
    </>
  );
}

// ── Main bell component ───────────────────────────────────────────────────────

export default function NotificationBell({ counts, role, onNavigate }) {
  const [open, setOpen] = useState(false);
  const wrapperRef = useRef();

  // All hooks must be called before any conditional return
  useEffect(() => {
    if (!open) return;
    function handleMouseDown(e) {
      if (!wrapperRef.current?.contains(e.target)) setOpen(false);
    }
    document.addEventListener('mousedown', handleMouseDown);
    return () => document.removeEventListener('mousedown', handleMouseDown);
  }, [open]);

  if (!counts) return null;

  const myTotal = (counts.pending || 0) + (counts.progress || 0) + (counts.punishments || 0);
  const hasAny  = myTotal > 0;

  return (
    <div ref={wrapperRef} style={{ position: 'relative' }}>
      <button
        style={{ background: 'none', border: 'none', padding: '4px', cursor: 'pointer', position: 'relative' }}
        onClick={() => setOpen(o => !o)}
        aria-label="Notifications"
      >
        <span style={bellStyle(hasAny)}>🔔</span>
        <Badge n={myTotal} />
      </button>

      {open && (
        <div style={{
          position: 'absolute', top: 'calc(100% + 6px)', right: 0, zIndex: 399,
          background: 'var(--surface)', border: '1px solid var(--border)',
          borderRadius: 'var(--radius)', minWidth: 240,
          boxShadow: '0 8px 32px rgba(0,0,0,.5)', overflow: 'hidden',
        }}>
          {role === 'child'
            ? <ChildPanel  counts={counts} onNav={onNavigate} onClose={() => setOpen(false)} />
            : <ParentPanel counts={counts} onNav={onNavigate} onClose={() => setOpen(false)} />
          }
        </div>
      )}
    </div>
  );
}

// ── Awaiting Approval indicator (parents only) ────────────────────────────────

export function AwaitingApprovalBadge({ count, onNavigate }) {
  if (count === undefined || count === null) return null;
  const hasAny = count > 0;
  return (
    <div style={{ position: 'relative' }}>
      <button
        style={{ background: 'none', border: 'none', padding: '4px', cursor: 'pointer', position: 'relative' }}
        onClick={() => hasAny && onNavigate('hub')}
        aria-label={`${count} chore${count !== 1 ? 's' : ''} awaiting approval`}
        title={`${count} awaiting approval`}
      >
        <span style={{
          fontSize: '1.35rem', lineHeight: 1,
          filter: hasAny ? 'none' : 'grayscale(1)',
          opacity: hasAny ? 1 : 0.5,
          cursor: hasAny ? 'pointer' : 'default',
        }}>📥</span>
        <Badge n={count} />
      </button>
    </div>
  );
}

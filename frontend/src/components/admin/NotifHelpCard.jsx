import React, { useState } from 'react';

const INSTRUCTIONS = [
  { icon: '📱', label: 'iPhone (Safari)',
    steps: 'Settings → Apps → Safari → Notifications → Allow. Then re-open Commission and tap Enable.' },
  { icon: '🤖', label: 'Android (PWA from home screen)',
    steps: 'Long-press the Commission icon on your home screen → App info → Notifications → turn on. Then re-open Commission.' },
  { icon: '🤖', label: 'Android (Chrome browser)',
    steps: 'Long-press the Commission icon on your home screen → tap the ⓘ info icon → Permissions → Notifications → Allow.' },
  { icon: '💻', label: 'Desktop (Chrome/Edge/Firefox)',
    steps: 'Click the 🔒 lock icon in the address bar → Notifications → Allow.' },
];

export default function NotifHelpCard({ children: disabledChildren, onDismiss }) {
  const [expanded, setExpanded] = useState(false);

  if (!disabledChildren || disabledChildren.length === 0) return null;

  const names = disabledChildren.map(c => c.name.split(' ')[0]).join(', ');
  const plural = disabledChildren.length > 1;

  return (
    <div className="card" style={{
      marginBottom: '1rem',
      border: '1px solid rgba(245,158,11,.4)',
      background: 'rgba(245,158,11,.06)',
    }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: '.5rem' }}>
        <span style={{ fontSize: '1.1rem', lineHeight: 1.4 }}>⚠️</span>
        <div style={{ flex: 1 }}>
          <div style={{ fontWeight: 700, fontSize: '.9rem' }}>
            {names} {plural ? 'have' : 'has'} notifications turned off
          </div>
          <div style={{ fontSize: '.78rem', color: 'var(--text2)', marginTop: '.1rem' }}>
            {plural ? 'They' : 'They'} may miss chore reminders and important updates.
          </div>
        </div>
        {onDismiss && (
          <button
            style={{ background: 'none', border: 'none', color: 'var(--text3)', cursor: 'pointer', fontSize: '1rem', lineHeight: 1, flexShrink: 0 }}
            onClick={onDismiss}
            aria-label="Dismiss"
          >✕</button>
        )}
      </div>

      <button
        style={{ background: 'none', border: 'none', color: 'var(--accent)', cursor: 'pointer', fontSize: '.8rem', marginTop: '.6rem', padding: 0, display: 'block' }}
        onClick={() => setExpanded(e => !e)}
      >
        {expanded ? '▲ Hide instructions' : '▼ How to fix it'}
      </button>

      {expanded && (
        <div style={{ marginTop: '.6rem', fontSize: '.8rem', lineHeight: 1.6 }}>
          {INSTRUCTIONS.map(({ icon, label, steps }) => (
            <div key={label} style={{ marginBottom: '.4rem' }}>
              <span>{icon} <strong>{label}:</strong></span>
              <br />
              <span style={{ color: 'var(--text2)', paddingLeft: '1.5rem', display: 'block' }}>{steps}</span>
            </div>
          ))}
          <div style={{ marginTop: '.5rem', padding: '.5rem', background: 'var(--surface2)', borderRadius: 6, color: 'var(--text2)' }}>
            Or: open Commission on their device → tap their name → Settings → Notifications → tap <strong>Enable Notifications</strong>
          </div>
        </div>
      )}
    </div>
  );
}

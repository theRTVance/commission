import React, { useState, useEffect, useCallback } from 'react';
import { api, currency } from '../utils/api';
import { useAuth } from '../hooks/useAuth.jsx';

function localDay(d) {
  const x = new Date(d);
  return Date.UTC(x.getFullYear(), x.getMonth(), x.getDate());
}
function localDayNow() {
  const n = new Date();
  return Date.UTC(n.getFullYear(), n.getMonth(), n.getDate());
}
function isToday(d)  { return localDay(d) === localDayNow(); }
function isPast(d)   { return localDay(d) <  localDayNow(); }

function formatDue(iso) {
  if (!iso) return 'No due date';
  const d = new Date(iso);
  if (isToday(iso)) return `Today ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
  if (isPast(iso))  return `Overdue · ${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}`;
  return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

// ⚠️ DELIBERATELY DIVERGENT from the canonical STATUS map in utils/api.js:
// the kiosk shows 📋/❌ where every other view shows 💜/🚫. That is a visible
// design choice for a wall display, not drift, so the 2026-08-15 consolidation
// left it alone rather than silently restyling it. If the icons should match the
// rest of the app, delete this map and use statusLabel() from utils/api.js.
const STATUS_LABEL = {
  assigned:  '📋 Assigned',
  rejected:  '❌ Rejected',
};

function initials(name) {
  return (name || '?').split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2);
}

// ── Chores Column ─────────────────────────────────────────────────────────────

function KioskChores({ chores, loading }) {
  if (loading) return <div className="spinner" style={{ marginTop: '4rem' }} />;
  if (!chores.length) return (
    <div className="empty-state">
      <div className="empty-state-icon">🧹</div>
      <div className="empty-state-title">No active chores</div>
    </div>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '.6rem', padding: '1rem' }}>
      {chores.map(c => {
        const overdue = c.due_date && isPast(c.due_date) && c.status === 'assigned';
        return (
          <div key={c.id} className="card" style={{ borderLeft: overdue ? '3px solid var(--danger)' : c.status === 'rejected' ? '3px solid var(--warning)' : undefined }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '.6rem', marginBottom: '.25rem' }}>
              <div style={{
                width: 34, height: 34, borderRadius: '50%', flexShrink: 0,
                background: c.assigned_user_color || '#7c3aed',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                fontWeight: 700, fontSize: '.8rem', color: '#fff',
              }}>
                {initials(c.assigned_user_name)}
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 700, fontSize: '.95rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {c.task_name}
                </div>
                <div style={{ fontSize: '.75rem', color: 'var(--text2)' }}>{c.assigned_user_name}</div>
              </div>
              <span style={{ fontSize: '.72rem', flexShrink: 0, color: c.status === 'rejected' ? 'var(--warning)' : 'var(--text2)' }}>
                {STATUS_LABEL[c.status] || c.status}
              </span>
            </div>
            <div style={{ fontSize: '.8rem', color: overdue ? 'var(--danger)' : 'var(--text2)', paddingLeft: '2.6rem' }}>
              📅 {formatDue(c.due_date)}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ── Bank Column ───────────────────────────────────────────────────────────────

function KioskBank({ family, loading }) {
  if (loading) return <div className="spinner" style={{ marginTop: '4rem' }} />;
  if (!family.length) return (
    <div className="empty-state">
      <div className="empty-state-icon">👪</div>
      <div className="empty-state-title">No balances yet</div>
    </div>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '.75rem', padding: '1rem' }}>
      {family.map(kid => (
        <div key={kid.id} className="card">
          {/* Name + balance */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '.65rem', marginBottom: '.75rem' }}>
            <div style={{
              width: 40, height: 40, borderRadius: '50%', flexShrink: 0,
              background: kid.avatar_color || '#7c3aed',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              fontWeight: 700, fontSize: '.9rem', color: '#fff',
            }}>
              {initials(kid.name)}
            </div>
            <div style={{ flex: 1 }}>
              <div style={{ fontWeight: 700, fontSize: '1rem' }}>{kid.name}</div>
            </div>
            <div style={{
              fontWeight: 800, fontSize: '1.4rem', flexShrink: 0,
              color: parseFloat(kid.balance) < 0 ? 'var(--danger)' : 'var(--success)',
            }}>
              {currency(kid.balance)}
            </div>
          </div>

          {/* All-time stats */}
          <div style={{ display: 'flex', gap: '1rem', marginBottom: '.6rem' }}>
            <div style={{ flex: 1, textAlign: 'center' }}>
              <div style={{ fontSize: '.68rem', color: 'var(--text2)', marginBottom: '.1rem' }}>Total Earned</div>
              <div style={{ fontWeight: 700, fontSize: '.9rem', color: 'var(--success)' }}>{currency(kid.total_earned)}</div>
            </div>
            <div style={{ flex: 1, textAlign: 'center' }}>
              <div style={{ fontSize: '.68rem', color: 'var(--text2)', marginBottom: '.1rem' }}>Total Spent</div>
              <div style={{ fontWeight: 700, fontSize: '.9rem', color: 'var(--danger)' }}>{currency(kid.total_spent)}</div>
            </div>
          </div>

          {/* 7-day stats */}
          <div style={{ borderTop: '1px solid var(--border)', paddingTop: '.6rem', display: 'flex', gap: '1rem' }}>
            <div style={{ flex: 1, textAlign: 'center' }}>
              <div style={{ fontSize: '.65rem', color: 'var(--text2)', marginBottom: '.1rem' }}>Earned (7d)</div>
              <div style={{ fontWeight: 600, fontSize: '.85rem', color: 'var(--success)' }}>{currency(kid.week_earned)}</div>
            </div>
            <div style={{ flex: 1, textAlign: 'center' }}>
              <div style={{ fontSize: '.65rem', color: 'var(--text2)', marginBottom: '.1rem' }}>Spent (7d)</div>
              <div style={{ fontWeight: 600, fontSize: '.85rem', color: 'var(--danger)' }}>{currency(kid.week_spent)}</div>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

// ── Main Kiosk App ────────────────────────────────────────────────────────────

export default function KioskApp() {
  const { user, logout } = useAuth();
  const [chores, setChores]   = useState([]);
  const [family, setFamily]   = useState([]);
  const [loading, setLoading] = useState(true);

  // Apply kiosk-root class — CSS handles landscape rotation
  useEffect(() => {
    document.body.classList.add('kiosk-root');
    document.getElementById('root')?.classList.add('kiosk-root');
    return () => {
      document.body.classList.remove('kiosk-root');
      document.getElementById('root')?.classList.remove('kiosk-root');
    };
  }, []);

  const load = useCallback(async () => {
    try {
      const [choreData, familyData] = await Promise.all([
        api.get('/chores?status=assigned,rejected'),
        api.get('/banking/family'),
      ]);
      const sorted = [...choreData].sort((a, b) => {
        if (!a.due_date && !b.due_date) return 0;
        if (!a.due_date) return 1;
        if (!b.due_date) return -1;
        return new Date(a.due_date) - new Date(b.due_date);
      });
      setChores(sorted);
      setFamily(familyData);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  // Auto-refresh every 60 seconds
  useEffect(() => {
    const t = setInterval(load, 60000);
    return () => clearInterval(t);
  }, [load]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100dvh', overflow: 'hidden' }}>

      {/* Header */}
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        padding: '.6rem 1rem', background: 'var(--surface)', borderBottom: '1px solid var(--border)',
        flexShrink: 0,
      }}>
        <div style={{ fontWeight: 700, fontSize: '1.1rem' }}>📋 Commission</div>
        <span style={{ fontSize: '.82rem', color: 'var(--text2)' }}>{user?.name}</span>
      </div>

      {/* Two-column body */}
      <div style={{ flex: 1, display: 'flex', overflow: 'hidden', minHeight: 0 }}>

        {/* Left — Chores (2/3) */}
        <div style={{ flex: 2, overflowY: 'auto', borderRight: '1px solid var(--border)' }}>
          <div style={{ padding: '.75rem 1rem .25rem', fontWeight: 700, fontSize: '.85rem', color: 'var(--text2)', textTransform: 'uppercase', letterSpacing: '.05em' }}>
            🧹 Chores
          </div>
          <KioskChores chores={chores} loading={loading} />
        </div>

        {/* Right — Bank (1/3) */}
        <div style={{ flex: 1, overflowY: 'auto' }}>
          <div style={{ padding: '.75rem 1rem .25rem', fontWeight: 700, fontSize: '.85rem', color: 'var(--text2)', textTransform: 'uppercase', letterSpacing: '.05em' }}>
            🏦 Balances
          </div>
          <KioskBank family={family} loading={loading} />
        </div>

      </div>
    </div>
  );
}

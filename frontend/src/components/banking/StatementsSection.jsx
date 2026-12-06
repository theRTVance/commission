import React, { useState, useEffect } from 'react';
import { api, currency } from '../../utils/api';

const MONTH_NAMES = [
  'January','February','March','April','May','June',
  'July','August','September','October','November','December',
];

export default function StatementsSection({ userId }) {
  const [statements, setStatements] = useState([]);
  const [loading, setLoading]       = useState(true);
  const [open, setOpen]             = useState(false);

  useEffect(() => {
    api.get(`/banking/statements/${userId}`)
      .then(rows => { setStatements(rows); setLoading(false); })
      .catch(() => setLoading(false));
  }, [userId]);

  if (loading || statements.length === 0) return null;

  function openPdf(year, month) {
    // Opens the PDF in a new tab — browser handles rendering
    window.open(`/api/banking/statements/${userId}/${year}/${month}`, '_blank');
  }

  return (
    <section style={{ marginTop: '1rem' }}>
      <div className="collapse-header" onClick={() => setOpen(o => !o)}>
        <span className={`collapse-arrow ${open ? 'open' : ''}`}>▼</span>
        📄 Monthly Statements ({statements.length})
      </div>

      {open && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '.4rem', marginTop: '.4rem' }}>
          {statements.map(s => {
            const monthName = MONTH_NAMES[(s.month || 1) - 1];
            const earned = parseFloat(s.total_earned || 0);
            const spent  = parseFloat(s.total_spent  || 0);
            const close  = parseFloat(s.closing_balance || 0);
            return (
              <button
                key={`${s.year}-${s.month}`}
                className="card"
                style={{
                  display: 'flex', alignItems: 'center', gap: '.75rem',
                  width: '100%', textAlign: 'left', cursor: 'pointer',
                  padding: '.6rem .75rem', border: '1px solid var(--border)',
                  background: 'var(--surface)', borderRadius: 10,
                }}
                onClick={() => openPdf(s.year, s.month)}
              >
                <div style={{ fontSize: '1.4rem', flexShrink: 0 }}>📄</div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 600, fontSize: '.9rem' }}>
                    {monthName} {s.year}
                  </div>
                  <div style={{ fontSize: '.75rem', color: 'var(--text2)', marginTop: '.1rem' }}>
                    <span style={{ color: 'var(--success)' }}>+{currency(earned)}</span>
                    {' · '}
                    <span style={{ color: 'var(--danger)' }}>−{currency(spent)}</span>
                    {' · '}
                    Balance {currency(close)}
                  </div>
                </div>
                <div style={{ fontSize: '.75rem', color: 'var(--text2)', flexShrink: 0 }}>Open ↗</div>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}

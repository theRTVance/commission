import React from 'react';
import { currency, speak } from '../../utils/api';

const TX_ICONS = { earnings: '💰', expense: '🛍️', punishment: '⚠️' };

const STATUS_BADGE = {
  pending:   { label: 'Pending',   cls: 'badge-yellow' },
  approved:  { label: 'Approved',  cls: 'badge-green'  },
  rejected:  { label: 'Rejected',  cls: 'badge-red'    },
  reversed:  { label: 'Reversed',  cls: 'badge-orange' },
  disputed:  { label: 'Disputed',  cls: 'badge-yellow' },
  cancelled: { label: 'Cancelled', cls: 'badge-red'    },
};

const shortDate = (iso) => iso ? `${new Date(iso).getMonth()+1}/${new Date(iso).getDate()}` : null;

function disputeTimeLeft(endIso) {
  const ms = new Date(endIso) - Date.now();
  if (ms <= 0) return null;
  const d = Math.floor(ms / 86400000);
  const h = Math.floor((ms % 86400000) / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  if (d > 0) return `${d}d ${h}h left`;
  return h > 0 ? `${h}h ${m}m left` : `${m}m left`;
}

export default function TransactionCard({ tx, onClick }) {
  const isDebit  = ['expense', 'punishment'].includes(tx.transaction_type);
  const amtColor = isDebit ? 'var(--danger)' : 'var(--success)';
  const amtSign  = isDebit ? '−' : '+';
  const badge    = STATUS_BADGE[tx.status] || { label: tx.status, cls: '' };
  const showBadge = tx.status !== 'approved';
  const timeLeft  = tx.dispute_window_end && tx.status === 'pending'
    ? disputeTimeLeft(tx.dispute_window_end)
    : null;

  return (
    <div
      className="card"
      onClick={onClick}
      style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '.75rem', padding: '.85rem 1rem', marginBottom: '.5rem' }}
    >
      <span style={{ fontSize: '1.4rem', flexShrink: 0 }}>
        {TX_ICONS[tx.transaction_type] || '₢'}
      </span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontWeight: 600, fontSize: '.92rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {tx.description || tx.transaction_type}
        </div>
        <div style={{ fontSize: '.7rem', color: 'var(--text2)', marginTop: '.15rem', display: 'flex', alignItems: 'center', gap: '.3rem', flexWrap: 'nowrap', overflow: 'hidden' }}>
          {showBadge && (
            <span className={`badge ${badge.cls}`} style={{ fontSize: '.7rem', flexShrink: 0 }}>{badge.label}</span>
          )}
          <span style={{ whiteSpace: 'nowrap', flexShrink: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {tx.chore_due_date
              ? `${new Date(tx.chore_due_date).getMonth()+1}/${new Date(tx.chore_due_date).getDate()}`
              : tx.approved_at
                ? `Approved ${new Date(tx.approved_at).getMonth()+1}/${new Date(tx.approved_at).getDate()}`
                : `Submitted ${new Date(tx.created_at).getMonth()+1}/${new Date(tx.created_at).getDate()}`}
          </span>
          {timeLeft && (
            <span style={{ color: 'var(--warning)', fontSize: '.67rem', whiteSpace: 'nowrap', flexShrink: 1 }}>⏱ {timeLeft}</span>
          )}
          {tx.assigned_user_name && (
            <span style={{ color: 'var(--text2)', whiteSpace: 'nowrap', flexShrink: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>· {tx.assigned_user_name}</span>
          )}
        </div>
        {tx.chore_id && (
          <div style={{ fontSize: '.65rem', color: 'var(--text2)', marginTop: '.1rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {[
              tx.chore_assigned_at  && `Assigned ${shortDate(tx.chore_assigned_at)}`,
              tx.chore_submitted_at && `Submitted ${shortDate(tx.chore_submitted_at)}`,
              tx.chore_approved_at  && `Approved ${shortDate(tx.chore_approved_at)}`,
            ].filter(Boolean).join(' · ')}
          </div>
        )}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: '.4rem', flexShrink: 0 }}>
        <div style={{ color: amtColor, fontWeight: 700, fontSize: '1rem' }}>
          {amtSign}{currency(tx.amount)}
        </div>
        {tx.transaction_type === 'punishment' && (
          <button
            className="tts-btn"
            style={{ fontSize: '1rem', padding: '5px 8px', minHeight: 32 }}
            onClick={e => {
              e.stopPropagation();
              const parts = [`Punishment: ${tx.description || ''}. Amount: ${currency(tx.amount)}.`];
              if (tx.explanation) parts.push(`Reason: ${tx.explanation}.`);
              if (tx.notes && tx.notes.length > 0) {
                tx.notes.forEach(n => parts.push(`${n.user_name} says: ${n.note_text}.`));
              }
              speak(parts.join(' '));
            }}
          >🔊</button>
        )}
      </div>
    </div>
  );
}

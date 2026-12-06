import React from 'react';

const LABELS = { date: '📅 Date', user: '👤 User', paid: '💰 Paid' };

export default function SortBar({ sort, setSort, options = ['date', 'user', 'paid'] }) {
  return (
    <div style={{ display:'flex', gap:'.35rem', marginBottom:'.75rem', flexWrap:'wrap' }}>
      {options.map(s => (
        <button
          key={s}
          onClick={() => setSort(s)}
          className={`btn btn-sm ${sort === s ? 'btn-primary' : 'btn-secondary'}`}
          style={{ flexShrink:0 }}
        >
          {LABELS[s]}
        </button>
      ))}
    </div>
  );
}

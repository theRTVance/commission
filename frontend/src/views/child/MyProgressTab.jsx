import React, { useState, useEffect, useCallback } from 'react';
import { api } from '../../utils/api';
import { useAuth } from '../../hooks/useAuth.jsx';
import ChoreCard from '../../components/chores/ChoreCard';
import ChoreDetail from '../../components/chores/ChoreDetail';
import ModalOverlay from '../../components/common/ModalOverlay';
import SortBar from '../../components/common/SortBar';
import { usePullToRefresh } from '../../hooks/usePullToRefresh';

function choreAmount(c) {
  return (c.adjusted_units || c.base_units || 0) * (c.rate_per_unit || 0);
}

// ── Sorted renderers ──────────────────────────────────────────────────────────

function DateGroupedProgress({ chores, onSelect }) {
  const pending  = chores.filter(c => c.status === 'submitted');
  const approved = chores.filter(c => c.status === 'approved');
  return (
    <>
      {pending.length > 0 && (
        <>
          <div className="section-header">🕐 Pending Approval</div>
          <div style={{ display:'flex', flexDirection:'column', gap:'.75rem', marginBottom:'1rem' }}>
            {pending.map(c => <ChoreCard key={c.id} chore={c} onClick={() => onSelect(c)} />)}
          </div>
        </>
      )}
      {approved.length > 0 && (
        <>
          <div className="section-header">💰 Approved — Awaiting Payment</div>
          <div style={{ display:'flex', flexDirection:'column', gap:'.75rem', marginBottom:'1rem' }}>
            {approved.map(c => <ChoreCard key={c.id} chore={c} onClick={() => onSelect(c)} />)}
          </div>
        </>
      )}
    </>
  );
}

function UserGroupedProgress({ chores, currentUserId, onSelect }) {
  const mine   = chores.filter(c => c.assigned_user_id === currentUserId);
  const others = chores.filter(c => c.assigned_user_id !== currentUserId);
  const byUser = {};
  others.forEach(c => {
    if (!byUser[c.assigned_user_id]) byUser[c.assigned_user_id] = { name: c.assigned_user_name, chores: [] };
    byUser[c.assigned_user_id].chores.push(c);
  });
  return (
    <>
      {mine.length > 0 && (
        <>
          <div className="section-header" style={{ color:'var(--accent)' }}>👤 My Tasks</div>
          <DateGroupedProgress chores={mine} onSelect={onSelect} />
        </>
      )}
      {Object.values(byUser).map(({ name, chores: uc }) => (
        <div key={name}>
          <div className="section-header">{name}</div>
          <DateGroupedProgress chores={uc} onSelect={onSelect} />
        </div>
      ))}
    </>
  );
}

function PaidSortedProgress({ chores, onSelect }) {
  const sorted = [...chores].sort((a, b) => choreAmount(b) - choreAmount(a));
  return (
    <div style={{ display:'flex', flexDirection:'column', gap:'.75rem' }}>
      {sorted.map(c => <ChoreCard key={c.id} chore={c} onClick={() => onSelect(c)} />)}
    </div>
  );
}

// ── Main tab ──────────────────────────────────────────────────────────────────

export default function MyProgressTab() {
  const { user } = useAuth();
  const isParent = user.role !== 'child';

  const [chores, setChores] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState(null);
  const [sort, setSort] = useState('date');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api.get('/chores?status=submitted,approved');
      setChores(data);
    } catch (e) { console.error(e); }
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  const { containerRef, pullY, ready } = usePullToRefresh(load);

  const sortOptions = isParent ? ['date','user','paid'] : ['date','paid'];

  return (
    <div className="page-content" ref={containerRef}>

      {pullY > 0 && (
        <div style={{
          height: pullY, display:'flex', alignItems:'center', justifyContent:'center',
          overflow:'hidden', color: ready ? 'var(--accent2)' : 'var(--text2)', fontSize:'.82rem', gap:'.35rem',
        }}>
          <span style={{ display:'inline-block', transform: `rotate(${ready ? 180 : Math.round(pullY/60*180)}deg)`, transition:'transform .15s' }}>↓</span>
          {ready ? 'Release to refresh' : 'Pull to refresh'}
        </div>
      )}

      {loading && <div className="spinner" />}

      {!loading && chores.length === 0 && (
        <div className="empty-state">
          <div className="empty-state-icon">📊</div>
          <div className="empty-state-title">Nothing in progress</div>
          <p className="text-muted text-sm">Submit some chores to see progress here</p>
        </div>
      )}

      {!loading && chores.length > 0 && (
        <>
          <SortBar sort={sort} setSort={setSort} options={sortOptions} />

          {sort === 'date' && (
            isParent
              ? <UserGroupedProgress chores={chores} currentUserId={user.id} onSelect={setSelected} />
              : <DateGroupedProgress chores={chores} onSelect={setSelected} />
          )}
          {sort === 'user' && (
            <UserGroupedProgress chores={chores} currentUserId={user.id} onSelect={setSelected} />
          )}
          {sort === 'paid' && <PaidSortedProgress chores={chores} onSelect={setSelected} />}
        </>
      )}

      {selected && (
        <ModalOverlay onClose={() => setSelected(null)}>
          <ChoreDetail chore={selected} onClose={() => setSelected(null)}
            onRefresh={() => { load(); setSelected(null); }} />
        </ModalOverlay>
      )}
    </div>
  );
}

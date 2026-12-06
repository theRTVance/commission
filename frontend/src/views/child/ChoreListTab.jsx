import React, { useState, useEffect, useCallback, useRef, useLayoutEffect } from 'react';
import { api } from '../../utils/api';
import { useAuth } from '../../hooks/useAuth.jsx';
import ChoreCard from '../../components/chores/ChoreCard';
import ChoreDetail from '../../components/chores/ChoreDetail';
import PredefinedPicker from '../../components/chores/PredefinedPicker';
import ChoreCreator from '../../components/chores/ChoreCreator';
import ModalOverlay from '../../components/common/ModalOverlay';
import SortBar from '../../components/common/SortBar';
import { usePullToRefresh } from '../../hooks/usePullToRefresh';

// ── Date helpers ─────────────────────────────────────────────────────────────

function localDay(d) {
  const x = new Date(d);
  return Date.UTC(x.getFullYear(), x.getMonth(), x.getDate());
}
function localDayNow() {
  const n = new Date();
  return Date.UTC(n.getFullYear(), n.getMonth(), n.getDate());
}
function dayStart(d) { return new Date(localDay(d)); }
function isToday(d)  { return localDay(d) === localDayNow(); }
function isPast(d)   { return localDay(d) <  localDayNow(); }

function formatSectionDate(d) {
  const x = new Date(d);
  return `${x.getUTCMonth()+1}/${x.getUTCDate()}/${String(x.getUTCFullYear()).slice(2)}`;
}

// Sort chores by effective time (window_end > due_date > created_at)
function choreTime(c) {
  if (c.window_end) return new Date(`1970-01-01T${c.window_end}`).getTime();
  if (c.due_date)   return new Date(c.due_date).getTime();
  return new Date(c.created_at).getTime();
}

function choreAmount(c) {
  return (c.adjusted_units || c.base_units || 0) * (c.rate_per_unit || 0);
}

// ── Collapsible date bucket ──────────────────────────────────────────────────

function DateSection({ label, chores, onSelect, defaultOpen = false }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div style={{ marginBottom:'.5rem' }}>
      <button
        onClick={() => setOpen(o => !o)}
        style={{
          display:'flex', alignItems:'center', gap:'.5rem',
          width:'100%', padding:'.45rem .6rem',
          background: open ? 'rgba(124,58,237,.1)' : 'rgba(124,58,237,.05)',
          border:'1px solid rgba(124,58,237,.2)', borderRadius:'var(--radius-sm)',
          cursor:'pointer', color:'var(--text)', fontSize:'.9rem', fontWeight:600,
          textAlign:'left',
        }}
      >
        <span style={{ color:'var(--text2)', fontSize:'.85rem' }}>{open ? '▾' : '▸'}</span>
        {label}
        <span className="badge" style={{ marginLeft:'auto', fontSize:'.75rem', background:'rgba(124,58,237,.2)', color:'var(--accent)' }}>
          {chores.length}
        </span>
      </button>
      {open && (
        <div style={{ paddingTop:'.5rem', display:'flex', flexDirection:'column', gap:'.75rem' }}>
          {chores.map(c => <ChoreCard key={c.id} chore={c} onClick={() => onSelect(c)} />)}
        </div>
      )}
    </div>
  );
}

// ── Date-grouped flat list (interleaved users, no per-person sections) ────────

function DateGroupedFlat({ chores, onSelect }) {
  const overdue = [], today = [], futureByDate = {};

  for (const c of chores) {
    if (!c.due_date) { today.push(c); }
    else if (isPast(c.due_date)) { overdue.push(c); }
    else if (isToday(c.due_date)) { today.push(c); }
    else {
      const key = dayStart(c.due_date).toISOString();
      if (!futureByDate[key]) futureByDate[key] = [];
      futureByDate[key].push(c);
    }
  }

  // Sort within each bucket by window_end / due_date time
  const sortBucket = arr => arr.slice().sort((a, b) => choreTime(a) - choreTime(b));
  const futureSorted = Object.entries(futureByDate).sort(([a],[b]) => new Date(a) - new Date(b));
  const hasOther = overdue.length > 0 || futureSorted.length > 0;

  return (
    <>
      {overdue.length > 0 && (
        <>
          <div className="section-header" style={{ color:'var(--danger)', fontSize:'.8rem' }}>⚠️ Overdue</div>
          <div style={{ display:'flex', flexDirection:'column', gap:'.75rem', marginBottom:'.5rem' }}>
            {sortBucket(overdue).map(c => <ChoreCard key={c.id} chore={c} onClick={() => onSelect(c)} />)}
          </div>
        </>
      )}
      {today.length > 0 && (
        <>
          {hasOther && <div className="section-header" style={{ fontSize:'.8rem' }}>📅 Today</div>}
          <div style={{ display:'flex', flexDirection:'column', gap:'.75rem', marginBottom:'.5rem' }}>
            {sortBucket(today).map(c => <ChoreCard key={c.id} chore={c} onClick={() => onSelect(c)} />)}
          </div>
        </>
      )}
      {futureSorted.map(([dateKey, items]) => (
        <DateSection key={dateKey} label={formatSectionDate(dateKey)} chores={sortBucket(items)} onSelect={onSelect} />
      ))}
    </>
  );
}

// ── User-grouped list (per-person sections, each date-grouped inside) ─────────

function UserGroupedList({ chores, currentUserId, onSelect }) {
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
          <div className="section-header">My Tasks</div>
          <DateGroupedFlat chores={mine} onSelect={onSelect} />
        </>
      )}
      {Object.values(byUser).map(({ name, chores: uc }) => (
        <div key={name}>
          <div className="section-header">{name}</div>
          <DateGroupedFlat chores={uc} onSelect={onSelect} />
        </div>
      ))}
    </>
  );
}

// ── Paid-sorted flat list ────────────────────────────────────────────────────

function PaidSortedList({ chores, onSelect }) {
  const sorted = [...chores].sort((a, b) => choreAmount(b) - choreAmount(a));
  return (
    <div style={{ display:'flex', flexDirection:'column', gap:'.75rem' }}>
      {sorted.map(c => <ChoreCard key={c.id} chore={c} onClick={() => onSelect(c)} />)}
    </div>
  );
}

// ── Main tab ─────────────────────────────────────────────────────────────────

export default function ChoreListTab() {
  const { user } = useAuth();
  const isParent = user.role !== 'child';

  const [chores, setChores]               = useState([]);
  const [loading, setLoading]             = useState(true);
  const [users, setUsers]                 = useState([]);
  const [selectedChore, setSelectedChore] = useState(null);
  const [showPredefined, setShowPredefined] = useState(false);
  const [showCreator, setShowCreator]     = useState(false);
  const [sort, setSort]                   = useState('date');

  const load = useCallback(async () => {
    if (scrollContainerRef.current) scrollSaveRef.current = scrollContainerRef.current.scrollTop;
    setLoading(true);
    try {
      const requests = [api.get('/chores?status=assigned,scheduled,rejected,payment_adjusted')];
      if (isParent) requests.push(api.get('/users'));
      const [choreData, userData] = await Promise.all(requests);
      setChores(choreData);
      if (userData) setUsers(userData);
    } catch (e) { console.error(e); }
    setLoading(false);
  }, [isParent]);

  useEffect(() => { load(); }, [load]);

  // Prefetch audio for chores sequentially after list loads
  useEffect(() => {
    if (!chores.length) return;
    let cancelled = false;
    (async () => {
      for (const chore of chores) {
        if (cancelled) break;
        if (chore.task_audio_url) {
          await fetch(chore.task_audio_url).catch(() => {});
        }
      }
    })();
    return () => { cancelled = true; };
  }, [chores]);

  const scrollSaveRef      = useRef(null);
  const scrollContainerRef = useRef(null);

  useLayoutEffect(() => {
    if (scrollSaveRef.current !== null && scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = scrollSaveRef.current;
      scrollSaveRef.current = null;
    }
  }, [chores]);

  const { containerRef, pullY, ready } = usePullToRefresh(load);
  const setScrollRef = (el) => { containerRef.current = el; scrollContainerRef.current = el; };
  const isEmpty = chores.length === 0;

  // Children don't benefit from "user" sort (all chores are theirs)
  const sortOptions = isParent ? ['date','user','paid'] : ['date','paid'];

  return (
    <div className="page-content" ref={setScrollRef}>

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

      {!loading && isEmpty && (
        <div className="empty-state">
          <div className="empty-state-icon">🎉</div>
          <div className="empty-state-title">All done!</div>
          <p className="text-muted text-sm">No active chores right now</p>
        </div>
      )}

      {!loading && !isEmpty && (
        <>
          <SortBar sort={sort} setSort={setSort} options={sortOptions} />

          {sort === 'date' && <DateGroupedFlat chores={chores} onSelect={setSelectedChore} />}
          {sort === 'user' && <UserGroupedList chores={chores} currentUserId={user.id} onSelect={setSelectedChore} />}
          {sort === 'paid' && <PaidSortedList chores={chores} onSelect={setSelectedChore} />}
        </>
      )}

      {/* FABs */}
      <div className="fab-stack">
        {isParent && (
          <button className="fab" onClick={() => setShowCreator(true)} title="Create custom chore"
            style={{ position:'static', boxShadow:'0 4px 16px rgba(124,58,237,.5)' }}>
            ➕
          </button>
        )}
        <button className="fab" onClick={() => setShowPredefined(true)} title="Add from chore list"
          style={{ position:'static', background:'var(--surface2)', border:'2px solid var(--border)', color:'var(--text)', boxShadow:'0 4px 16px rgba(0,0,0,.3)' }}>
          📋
        </button>
      </div>

      {selectedChore && (
        <ModalOverlay onClose={() => setSelectedChore(null)}>
          <ChoreDetail chore={selectedChore} users={users} onClose={() => setSelectedChore(null)} onRefresh={load} />
        </ModalOverlay>
      )}

      {showPredefined && (
        <ModalOverlay onClose={() => setShowPredefined(false)}>
          <PredefinedPicker onClose={() => setShowPredefined(false)} onCreated={() => { load(); setShowPredefined(false); }} />
        </ModalOverlay>
      )}

      {showCreator && (
        <ModalOverlay onClose={() => setShowCreator(false)}>
          <ChoreCreator users={users} onClose={() => setShowCreator(false)} onCreated={() => { load(); setShowCreator(false); }} />
        </ModalOverlay>
      )}
    </div>
  );
}

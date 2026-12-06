import React, { useState, useEffect, useCallback, useRef, useLayoutEffect } from 'react';
import { api } from '../../utils/api';
import { useAuth } from '../../hooks/useAuth.jsx';
import { usePullToRefresh } from '../../hooks/usePullToRefresh';
import ChoreCard, { QuickRejectContext } from '../../components/chores/ChoreCard';
import ChoreDetail from '../../components/chores/ChoreDetail';
import ChoreCreator from '../../components/chores/ChoreCreator';
import ModalOverlay from '../../components/common/ModalOverlay';
import NotifHelpCard from '../../components/admin/NotifHelpCard';
import SortBar from '../../components/common/SortBar';

// ── Date helpers ──────────────────────────────────────────────────────────────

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

function choreTime(c) {
  if (c.window_end) return new Date(`1970-01-01T${c.window_end}`).getTime();
  if (c.due_date)   return new Date(c.due_date).getTime();
  return new Date(c.created_at).getTime();
}
function choreAmount(c) {
  return (c.adjusted_units || c.base_units || 0) * (c.rate_per_unit || 0);
}

// ── Collapsible date bucket ───────────────────────────────────────────────────

function DateSection({ label, chores, onSelect, onApprove, defaultOpen = false }) {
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
          {chores.map(c => <ChoreCard key={c.id} chore={c} onClick={() => onSelect(c)} onApprove={onApprove} />)}
        </div>
      )}
    </div>
  );
}

// ── Date-grouped flat (interleaved users) ─────────────────────────────────────

function DateGroupedFlat({ chores, onSelect, onApprove }) {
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

  const sortBucket = arr => arr.slice().sort((a, b) => choreTime(a) - choreTime(b));
  const futureSorted = Object.entries(futureByDate).sort(([a],[b]) => new Date(a) - new Date(b));
  const hasOther = overdue.length > 0 || futureSorted.length > 0;

  return (
    <>
      {overdue.length > 0 && (
        <>
          <div className="section-header" style={{ color:'var(--danger)', fontSize:'.8rem' }}>⚠️ Overdue</div>
          <div style={{ display:'flex', flexDirection:'column', gap:'.75rem', marginBottom:'.5rem' }}>
            {sortBucket(overdue).map(c => <ChoreCard key={c.id} chore={c} onClick={() => onSelect(c)} onApprove={onApprove} />)}
          </div>
        </>
      )}
      {today.length > 0 && (
        <>
          {hasOther && <div className="section-header" style={{ fontSize:'.8rem' }}>📅 Today</div>}
          <div style={{ display:'flex', flexDirection:'column', gap:'.75rem', marginBottom:'.5rem' }}>
            {sortBucket(today).map(c => <ChoreCard key={c.id} chore={c} onClick={() => onSelect(c)} onApprove={onApprove} />)}
          </div>
        </>
      )}
      {futureSorted.map(([dateKey, items]) => (
        <DateSection key={dateKey} label={formatSectionDate(dateKey)} chores={sortBucket(items)} onSelect={onSelect} onApprove={onApprove} />
      ))}
    </>
  );
}

// ── User-grouped list ─────────────────────────────────────────────────────────

function UserGroupedList({ chores, currentUserId, onSelect, onApprove }) {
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
          <DateGroupedFlat chores={mine} onSelect={onSelect} onApprove={onApprove} />
        </>
      )}
      {Object.values(byUser).map(({ name, chores: uc }) => (
        <div key={name}>
          <div className="section-header">{name}</div>
          <DateGroupedFlat chores={uc} onSelect={onSelect} onApprove={onApprove} />
        </div>
      ))}
    </>
  );
}

// ── Paid-sorted flat ──────────────────────────────────────────────────────────

function PaidSortedList({ chores, onSelect, onApprove }) {
  const sorted = [...chores].sort((a, b) => choreAmount(b) - choreAmount(a));
  return (
    <div style={{ display:'flex', flexDirection:'column', gap:'.75rem' }}>
      {sorted.map(c => <ChoreCard key={c.id} chore={c} onClick={() => onSelect(c)} onApprove={onApprove} />)}
    </div>
  );
}

// ── Repeating chore helpers ───────────────────────────────────────────────────

const DOW = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];

function repeatLabel(r) {
  if (r.repeat_type === 'daily') return 'Daily';
  if (r.repeat_type === 'monthly') {
    const days = r.repeat_days?.length ? r.repeat_days.join(', ') : (r.repeat_day_of_month ?? '?');
    return `Monthly (${days})`;
  }
  if (r.repeat_type === 'weekly' && r.repeat_days?.length) {
    const names = [...r.repeat_days].sort((a,b)=>a-b).map(d => DOW[d] ?? d).join(', ');
    return `Weekly (${names})`;
  }
  return r.repeat_type;
}

function nextSpawnLabel(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  const now = new Date();
  const diffMs = d - now;
  const diffDays = Math.round(diffMs / 86400000);
  const dateStr = d.toLocaleDateString('en-US', { weekday:'short', month:'short', day:'numeric' });
  if (diffDays < 0) return `${dateStr} (overdue)`;
  if (diffDays === 0) return `Today`;
  if (diffDays === 1) return `Tomorrow`;
  return dateStr;
}

function RepeatingList({ items, onRefresh, onEdit }) {
  if (!items.length) {
    return (
      <div className="empty-state">
        <div className="empty-state-icon">🔁</div>
        <div className="empty-state-title">No repeating chores</div>
        <p className="text-muted text-sm">Create a chore with a repeat schedule to see it here</p>
      </div>
    );
  }

  const STATUS_BADGE = {
    submitted:        { cls: 'badge-yellow', label: 'Pending' },
    approved:         { cls: 'badge-green',  label: 'Approved' },
    assigned:         { cls: 'badge-purple', label: 'Assigned' },
    payment_adjusted: { cls: 'badge-orange', label: 'Adjusted' },
    rejected:         { cls: 'badge-red',    label: 'Rejected' },
  };

  return (
    <div style={{ display:'flex', flexDirection:'column', gap:'.5rem' }}>
      {items.map((r, i) => {
        const isStale = r.is_stale;
        const statuses = r.active_child_statuses || [];
        return (
          <div key={i} style={{
            background:'var(--surface)',
            border:`1px solid ${isStale ? 'var(--danger)' : 'var(--border)'}`,
            borderRadius:'var(--radius)',
            padding:'.75rem 1rem',
          }}>
            <div style={{ display:'flex', alignItems:'flex-start', justifyContent:'space-between', gap:'.5rem' }}>
              <div style={{ flex:1, minWidth:0 }}>
                <div style={{ fontWeight:600, fontSize:'.95rem', marginBottom:'.2rem' }}>
                  {r.task_name}
                </div>
                <div style={{ fontSize:'.82rem', color:'var(--text2)' }}>
                  {r.assigned_user_name}
                </div>
              </div>
              <div style={{ display:'flex', flexWrap:'wrap', gap:'.3rem', justifyContent:'flex-end', flexShrink:0 }}>
                {statuses.length === 0
                  ? <span className="badge" style={{ fontSize:'.72rem', background:'rgba(100,100,100,.15)', color:'var(--text2)' }}>idle</span>
                  : statuses.map(s => {
                      const b = STATUS_BADGE[s] || { cls: '', label: s };
                      return <span key={s} className={`badge ${b.cls}`} style={{ fontSize:'.72rem' }}>{b.label}</span>;
                    })
                }
              </div>
            </div>

            <div style={{ marginTop:'.5rem', fontSize:'.82rem', display:'flex', flexWrap:'wrap', gap:'.5rem .75rem' }}>
              <span>🔁 {repeatLabel(r)}</span>
              {r.is_paid_chore && <span style={{ color:'var(--accent2)' }}>₢ paid</span>}
              {(r.window_start || r.window_end) && (
                <span style={{ color:'var(--text2)' }}>
                  {r.window_start && r.window_end
                    ? `${r.window_start}–${r.window_end}`
                    : r.window_start ? `by ${r.window_start}` : ''}
                </span>
              )}
            </div>

            <div style={{ marginTop:'.5rem' }}>
              <button className="btn btn-secondary" style={{ fontSize:'.8rem', padding:'.3rem .7rem' }}
                      onClick={() => onEdit && onEdit(r)}>
                ✏️ Edit repeat / days
              </button>
            </div>

            <div style={{ marginTop:'.4rem', fontSize:'.8rem', display:'flex', alignItems:'center', gap:'.4rem' }}>
              <span style={{ color:'var(--text2)' }}>Next spawn:</span>
              <span style={{ color: isStale ? 'var(--danger)' : 'var(--text)', fontWeight: isStale ? 700 : 400 }}>
                {nextSpawnLabel(r.next_spawn_date)}
              </span>
              {isStale && <span title="Chain may be stuck — next spawn is in the past" style={{ cursor:'help' }}>⚠️</span>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ── Tab config ────────────────────────────────────────────────────────────────

const HUB_TABS = [
  { id: 'assigned',   label: '💜 Assigned'         },
  { id: 'pending',    label: '🕐 Pending Approval'  },
  { id: 'approved',   label: '💰 Pending Payment'   },
  { id: 'paid',       label: '✅ Paid'              },
  { id: 'repeating',  label: '🔁 Repeating'         },
];

const STATUS_MAP = {
  assigned: ['assigned', 'rejected', 'payment_adjusted'],
  pending:  ['submitted'],
  approved: ['approved'],
  paid:     ['paid'],
};

const QUAD_COLS = [
  { id: 'assigned', label: '💜 Assigned'        },
  { id: 'pending',  label: '🕐 Pending Approval' },
  { id: 'approved', label: '💰 Payment Pending'  },
  { id: 'paid',     label: '✅ Paid'             },
];

// ── Main component ────────────────────────────────────────────────────────────

export default function ParentHubTab() {
  const { user } = useAuth();
  const [hubTab, setHubTab]       = useState('assigned');
  const [chores, setChores]       = useState([]);
  const [loading, setLoading]     = useState(true);
  const [selected, setSelected]   = useState(null);
  const [rejectOnOpen, setRejectOnOpen] = useState(false);
  const [showCreator, setShowCreator] = useState(false);
  const [users, setUsers]         = useState([]);
  const [childrenNoNotif, setChildrenNoNotif] = useState([]);
  const [notifCardDismissed, setNotifCardDismissed] = useState(false);
  const [hasNewData, setHasNewData] = useState(false);
  const [sort, setSort]           = useState('date');
  const [repeating, setRepeating] = useState([]);
  const [seriesChore, setSeriesChore] = useState(null); // root chore being edited from the Repeating card
  async function openSeriesEditor(r) {
    try { setSeriesChore(await api.get(`/chores/${r.id}`)); }
    catch (e) { alert(e.message || 'Could not open this repeating chore'); }
  }
  const fingerprintRef  = useRef(null);
  const scrollContainerRef = useRef(null);  // points at the page-content div
  const scrollSaveRef   = useRef(null);     // saved scrollTop before a reload

  function fingerprint(data) {
    return data.map(c => `${c.id}:${c.status}:${c.updated_at}`).sort().join('|');
  }

  const load = useCallback(async () => {
    // Save scroll position before re-render
    if (scrollContainerRef.current) scrollSaveRef.current = scrollContainerRef.current.scrollTop;
    setLoading(true);
    setHasNewData(false);
    try {
      const [choreData, userData, noNotifData, repeatingData] = await Promise.all([
        api.get('/chores'),
        api.get('/users'),
        api.get('/notifications/children-status').catch(() => []),
        api.get('/chores/repeating').catch(() => []),
      ]);
      setChores(choreData);
      setUsers(userData);
      setChildrenNoNotif(noNotifData || []);
      setRepeating(Array.isArray(repeatingData) ? repeatingData : []);
      fingerprintRef.current = fingerprint(choreData);
    } catch (e) { console.error(e); }
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    const poll = async () => {
      if (document.hidden) return;
      try {
        const fresh = await api.get('/chores');
        if (fingerprintRef.current && fingerprint(fresh) !== fingerprintRef.current) {
          setHasNewData(true);
        }
      } catch {}
    };
    const id = setInterval(poll, 30_000);
    return () => clearInterval(id);
  }, []);

  const { containerRef, pullY, ready } = usePullToRefresh(load);

  // Combine pull-to-refresh ref with our scroll container ref
  const setScrollRef = (el) => {
    containerRef.current = el;
    scrollContainerRef.current = el;
  };

  // Restore scroll position after chores re-render
  useLayoutEffect(() => {
    if (scrollSaveRef.current !== null && scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = scrollSaveRef.current;
      scrollSaveRef.current = null;
    }
  }, [chores]);

  const filtered = STATUS_MAP[hubTab] ? chores.filter(c => STATUS_MAP[hubTab].includes(c.status)) : [];

  function quickReject(chore) { setRejectOnOpen(true); setSelected(chore); }

  async function quickApprove(chore) {
    await api.post(`/chores/${chore.id}/approve`);
    load();
  }

  // Desktop quad column — sort applies to assigned column only
  function ChoreColumn({ statusKey, label }) {
    const items = chores.filter(c => STATUS_MAP[statusKey].includes(c.status));
    const showSort = statusKey === 'assigned' || statusKey === 'pending';
    return (
      <div className="hub-quad-col">
        <div className="hub-quad-header">
          {label}
          {items.length > 0 && <span className="hub-quad-count">{items.length}</span>}
        </div>
        {showSort && items.length > 0 && (
          <div style={{ padding:'.25rem .1rem .1rem' }}>
            <SortBar sort={sort} setSort={setSort} options={['date','user','paid']} />
          </div>
        )}
        <div style={{ display:'flex', flexDirection:'column', gap:'.6rem', flex:1, overflowY:'auto', padding:'.25rem .1rem' }}>
          {items.length === 0 ? (
            <div style={{ color:'var(--text2)', fontSize:'.85rem', textAlign:'center', padding:'2rem 0' }}>Nothing here</div>
          ) : showSort ? (
            sort === 'date' ? <DateGroupedFlat chores={items} onSelect={setSelected} onApprove={statusKey === 'pending' ? quickApprove : null} /> :
            sort === 'user' ? <UserGroupedList chores={items} currentUserId={user?.id} onSelect={setSelected} onApprove={statusKey === 'pending' ? quickApprove : null} /> :
            <PaidSortedList chores={items} onSelect={setSelected} onApprove={statusKey === 'pending' ? quickApprove : null} />
          ) : items.map(c => (
            <ChoreCard key={c.id} chore={c} onClick={() => setSelected(c)} onApprove={statusKey === 'pending' ? quickApprove : null} />
          ))}
        </div>
      </div>
    );
  }

  // Mobile: show sort bar only on assigned + pending tabs (not repeating)
  const showMobileSort = hubTab === 'assigned' || hubTab === 'pending';

  return (
    <QuickRejectContext.Provider value={quickReject}>
    <div className="page-content" ref={setScrollRef}>
      {pullY > 0 && (
        <div style={{
          height: pullY, display:'flex', alignItems:'center', justifyContent:'center',
          overflow:'hidden', color: ready ? 'var(--accent2)' : 'var(--text2)', fontSize:'.82rem', gap:'.35rem',
        }}>
          <span style={{ display:'inline-block', transform:`rotate(${ready ? 180 : Math.round(pullY/60*180)}deg)`, transition:'transform .15s' }}>↓</span>
          {ready ? 'Release to refresh' : 'Pull to refresh'}
        </div>
      )}
      {loading && <div className="spinner" />}

      {!notifCardDismissed && childrenNoNotif.length > 0 && (
        <NotifHelpCard children={childrenNoNotif} onDismiss={() => setNotifCardDismissed(true)} />
      )}

      {/* Desktop quadrant */}
      <div className="hub-quad-grid">
        {QUAD_COLS.map(col => (
          <ChoreColumn key={col.id} statusKey={col.id} label={col.label} />
        ))}
        {/* 5th card: see + edit repeating chores (2026-11-06; was mobile-only) */}
        <div className="hub-quad-col">
          <div className="hub-quad-header">
            🔁 Repeating
            {repeating.length > 0 && <span className="hub-quad-count">{repeating.length}</span>}
          </div>
          <div style={{ display:'flex', flexDirection:'column', gap:'.6rem', flex:1, overflowY:'auto', padding:'.25rem .1rem' }}>
            <RepeatingList items={repeating} onRefresh={load} onEdit={openSeriesEditor} />
          </div>
        </div>
      </div>

      {/* Mobile tab view */}
      <div className="hub-mobile-view">
        <div style={{ display:'flex', gap:'.4rem', overflowX:'auto', paddingBottom:'.5rem', marginBottom:'1rem' }}>
          {HUB_TABS.map(t => {
            const count = t.id === 'repeating'
              ? repeating.length
              : (STATUS_MAP[t.id] ? chores.filter(c => STATUS_MAP[t.id].includes(c.status)).length : 0);
            const staleCount = t.id === 'repeating' ? repeating.filter(r => r.is_stale).length : 0;
            return (
              <button key={t.id} onClick={() => setHubTab(t.id)}
                className={`btn btn-sm ${hubTab === t.id ? 'btn-primary' : 'btn-secondary'}`}
                style={{ whiteSpace:'nowrap', flexShrink:0 }}>
                {t.label}
                {count > 0 && (
                  <span style={{ marginLeft:'.3rem', background: staleCount > 0 ? 'rgba(239,68,68,.4)' : 'rgba(255,255,255,.25)', borderRadius:'10px', padding:'.1rem .4rem', fontSize:'.75rem' }}>
                    {staleCount > 0 ? `⚠️${staleCount}` : count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {showMobileSort && filtered.length > 0 && (
          <SortBar sort={sort} setSort={setSort} options={['date','user','paid']} />
        )}

        {hubTab === 'repeating' ? (
          <RepeatingList items={repeating} onRefresh={load} onEdit={openSeriesEditor} />
        ) : (
          <>
            {!loading && filtered.length === 0 && (
              <div className="empty-state">
                <div className="empty-state-icon">✨</div>
                <div className="empty-state-title">Nothing here</div>
                <p className="text-muted text-sm">No chores in this status</p>
              </div>
            )}

            <div style={{ display:'flex', flexDirection:'column', gap:'.75rem' }}>
              {showMobileSort ? (
                sort === 'date' ? <DateGroupedFlat chores={filtered} onSelect={setSelected} onApprove={hubTab === 'pending' ? quickApprove : null} /> :
                sort === 'user' ? <UserGroupedList chores={filtered} currentUserId={user?.id} onSelect={setSelected} onApprove={hubTab === 'pending' ? quickApprove : null} /> :
                <PaidSortedList chores={filtered} onSelect={setSelected} onApprove={hubTab === 'pending' ? quickApprove : null} />
              ) : filtered.map(c => (
                <ChoreCard key={c.id} chore={c} onClick={() => setSelected(c)} onApprove={hubTab === 'pending' ? quickApprove : null} />
              ))}
            </div>
          </>
        )}
      </div>

      {/* FABs */}
      <div className="fab-stack">
        <button className="fab" onClick={() => setShowCreator(true)} title="Create chore"
          style={{ position:'static', boxShadow:'0 4px 16px rgba(124,58,237,.5)' }}>➕</button>
        <button className="fab" onClick={load} title="Refresh"
          style={{
            position:'static',
            background: hasNewData ? '#2563eb' : 'var(--surface2)',
            border: hasNewData ? '2px solid #3b82f6' : '2px solid var(--border)',
            color: hasNewData ? '#fff' : 'var(--text)',
            boxShadow: hasNewData ? '0 4px 20px rgba(37,99,235,.6)' : '0 4px 16px rgba(0,0,0,.3)',
            transition: 'background .3s, box-shadow .3s, border-color .3s',
          }}>🔄</button>
      </div>

      {selected && (
        <ModalOverlay onClose={() => { setSelected(null); setRejectOnOpen(false); }}>
          <ChoreDetail chore={selected} users={users} startRejecting={rejectOnOpen}
            onClose={() => { setSelected(null); setRejectOnOpen(false); }} onRefresh={load} />
        </ModalOverlay>
      )}

      {seriesChore && (
        <ModalOverlay onClose={() => setSeriesChore(null)}>
          <ChoreCreator initialChore={seriesChore} users={users} seriesEdit
            onClose={() => setSeriesChore(null)}
            onSaved={() => { setSeriesChore(null); load(); }} />
        </ModalOverlay>
      )}

      {showCreator && (
        <ModalOverlay onClose={() => setShowCreator(false)}>
          <ChoreCreator users={users} onClose={() => setShowCreator(false)} onCreated={() => { load(); setShowCreator(false); }} />
        </ModalOverlay>
      )}
    </div>
    </QuickRejectContext.Provider>
  );
}

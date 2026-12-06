import React, { useState, useCallback, useEffect } from 'react';
import { api, currency } from '../../utils/api';
import ModalOverlay from '../../components/common/ModalOverlay';
import TransactionCard from '../../components/banking/TransactionCard';
import TransactionDetail from '../../components/banking/TransactionDetail';
import PunishmentForm from '../../components/banking/PunishmentForm';
import ParentExpenseForm from '../../components/banking/ParentExpenseForm';
import PendingExpensesPanel from '../../components/banking/PendingExpensesPanel';
import { usePullToRefresh } from '../../hooks/usePullToRefresh';
import StatementsSection from '../../components/banking/StatementsSection';

/** Kid ledger opened as a full-screen modal, with transaction detail as sub-view */
function KidLedgerModal({ kid, onClose, onRefresh }) {
  const [transactions, setTransactions] = useState([]);
  const [loading, setLoading]           = useState(true);
  const [selectedTx, setSelectedTx]     = useState(null);

  useEffect(() => {
    api.get(`/banking/ledger/${kid.id}`)
      .then(data => { setTransactions(data.transactions || []); setLoading(false); })
      .catch(() => setLoading(false));
  }, [kid.id]);

  // Intercept Escape in capture phase so it goes BACK to list (not close modal)
  // when a transaction is open; when at the list level let ModalOverlay handle it.
  useEffect(() => {
    if (!selectedTx) return;
    function handleKey(e) {
      if (e.key === 'Escape') {
        e.stopPropagation(); // prevent ModalOverlay from closing
        setSelectedTx(null);
      }
    }
    document.addEventListener('keydown', handleKey, true); // capture phase
    return () => document.removeEventListener('keydown', handleKey, true);
  }, [selectedTx]);

  function reloadLedger() {
    api.get(`/banking/ledger/${kid.id}`)
      .then(data => setTransactions(data.transactions || []))
      .catch(() => {});
  }

  if (selectedTx) {
    return (
      <TransactionDetail
        tx={selectedTx}
        onBack={() => setSelectedTx(null)}
        onClose={onClose}
        onRefresh={() => { reloadLedger(); setSelectedTx(null); onRefresh(); }}
      />
    );
  }

  const pending = transactions.filter(tx => tx.status === 'pending' || tx.status === 'disputed');
  const rest    = transactions.filter(tx => tx.status !== 'pending' && tx.status !== 'disputed');

  // Group history by calendar month, newest first
  const byMonth = {};
  rest.forEach(tx => {
    const d   = new Date(tx.chore_due_date || tx.created_at);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    if (!byMonth[key]) {
      byMonth[key] = {
        label: d.toLocaleString('default', { month: 'long', year: 'numeric' }),
        archived: tx.archived,
        txs: [],
      };
    }
    byMonth[key].txs.push(tx);
  });
  const monthKeys = Object.keys(byMonth).sort((a, b) => b.localeCompare(a));

  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <div className="modal-header">
        <button className="btn btn-ghost btn-icon" onClick={onClose}>✕</button>
        <h2 style={{ flex: 1 }}>{kid.name}'s Ledger</h2>
        <div style={{ fontWeight: 800, fontSize: '1.2rem', color: 'var(--success)' }}>
          {currency(kid.balance)}
        </div>
      </div>
      <div className="modal-body">
        {loading && <div className="spinner" />}

        {!loading && transactions.length === 0 && (
          <div className="empty-state" style={{ padding: '2rem 0' }}>
            <div className="empty-state-icon">📒</div>
            <div className="empty-state-title">No transactions</div>
          </div>
        )}

        {!loading && pending.length > 0 && (
          <>
            <div className="section-header" style={{ color: 'var(--warning)' }}>
              🕐 Needs Attention
              <span className="badge badge-yellow" style={{ marginLeft: '.5rem' }}>{pending.length}</span>
            </div>
            {pending.map(tx => (
              <TransactionCard key={tx.id} tx={tx} onClick={() => setSelectedTx(tx)} />
            ))}
          </>
        )}

        {!loading && monthKeys.map(key => (
          <React.Fragment key={key}>
            <div className="section-header" style={{ color: byMonth[key].archived ? 'var(--text2)' : undefined }}>
              📒 {byMonth[key].label}
              {byMonth[key].archived && (
                <span style={{ fontSize: '.7rem', color: 'var(--text2)', marginLeft: '.4rem' }}>🗄️ archived</span>
              )}
            </div>
            {byMonth[key].txs.map(tx => (
              <TransactionCard key={tx.id} tx={tx} onClick={() => setSelectedTx(tx)} />
            ))}
          </React.Fragment>
        ))}

        {!loading && <StatementsSection userId={kid.id} />}
      </div>
    </div>
  );
}

export default function ParentBankTab() {
  const [family, setFamily]                 = useState([]);
  const [users, setUsers]                   = useState([]);
  const [loading, setLoading]               = useState(true);

  const [selectedKid, setSelectedKid]       = useState(null);
  const [showPunishment, setShowPunishment] = useState(false);
  const [punishKid, setPunishKid]           = useState(null);
  const [showExpense, setShowExpense]       = useState(false);
  const [expenseKid, setExpenseKid]         = useState(null);


  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [familyData, usersData] = await Promise.all([
        api.get('/banking/family'),
        api.get('/users'),
      ]);
      setFamily(familyData);
      setUsers(usersData);
    } catch (e) { console.error(e); }
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  const { containerRef, pullY, ready } = usePullToRefresh(load);

  const totalPending = family.reduce((s, k) => s + parseInt(k.pending_count || 0), 0);

  function openPunishForm(kid) {
    setPunishKid(kid);
    setShowPunishment(true);
  }

  function openExpenseForm(kid) {
    setExpenseKid(kid);
    setShowExpense(true);
  }

  return (
    <div className="page-content" ref={containerRef}>

      {/* Pull-to-refresh indicator */}
      {pullY > 0 && (
        <div style={{
          height: pullY, display: 'flex', alignItems: 'center', justifyContent: 'center',
          overflow: 'hidden', color: ready ? 'var(--accent2)' : 'var(--text2)', fontSize: '.82rem', gap: '.35rem',
        }}>
          <span style={{ display: 'inline-block', transform: `rotate(${ready ? 180 : Math.round(pullY/60*180)}deg)`, transition: 'transform .15s' }}>↓</span>
          {ready ? 'Release to refresh' : 'Pull to refresh'}
        </div>
      )}

      {loading && <div className="spinner" />}

      {!loading && (
        <>
          {/* Summary banner if there are pending items */}
          {totalPending > 0 && (
            <div className="card" style={{ background: 'rgba(234,179,8,.12)', borderColor: 'rgba(234,179,8,.4)', marginBottom: '1rem', display: 'flex', alignItems: 'center', gap: '.75rem' }}>
              <span style={{ fontSize: '1.5rem' }}>🕐</span>
              <div>
                <div style={{ fontWeight: 600 }}>{totalPending} item{totalPending !== 1 ? 's' : ''} need attention</div>
                <div style={{ fontSize: '.82rem', color: 'var(--text2)' }}>Tap a child's Ledger to review</div>
              </div>
            </div>
          )}

          {/* Pending expense approvals — dedicated inline panel */}
          <PendingExpensesPanel onRefresh={load} />

          {/* Family balance overview */}
          <div className="section-header">👨‍👩‍👧 Family Balances</div>

          {family.length === 0 && (
            <div className="empty-state">
              <div className="empty-state-icon">👪</div>
              <div className="empty-state-title">No kids yet</div>
              <p className="text-muted text-sm">Add children in the Users tab</p>
            </div>
          )}

          {family.map(kid => {
            const pendingCount = parseInt(kid.pending_count || 0);
            return (
              <div key={kid.id} className="card" style={{ marginBottom: '.75rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '.75rem', marginBottom: '.75rem' }}>
                  <div style={{
                    width: 42, height: 42, borderRadius: '50%',
                    background: kid.avatar_color || '#7c3aed',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    fontWeight: 700, fontSize: '1rem', color: '#fff', flexShrink: 0,
                  }}>
                    {kid.name.split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2)}
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: '1rem', display: 'flex', alignItems: 'center', gap: '.5rem' }}>
                      {kid.name}
                      {pendingCount > 0 && (
                        <span className="badge badge-yellow" style={{ fontSize: '.7rem' }}>{pendingCount} pending</span>
                      )}
                    </div>
                    <div style={{ fontSize: '.78rem', color: 'var(--text2)' }}>
                      Earned {currency(kid.total_earned)} · Spent {currency(kid.total_spent)}
                    </div>
                  </div>
                  <div style={{ fontWeight: 800, fontSize: '1.5rem', color: parseFloat(kid.balance) < 0 ? 'var(--danger)' : 'var(--success)', flexShrink: 0 }}>
                    {currency(kid.balance)}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '.5rem' }}>
                  <button
                    className="btn btn-sm btn-secondary"
                    style={{ flex: 1 }}
                    onClick={() => setSelectedKid(kid)}
                  >
                    📒 Ledger{pendingCount > 0 ? ` (${pendingCount})` : ''}
                  </button>
                  <button
                    className="btn btn-sm btn-primary"
                    style={{ flex: 1 }}
                    onClick={() => openExpenseForm(kid)}
                  >
                    💸 Expense
                  </button>
                  <button
                    className="btn btn-sm"
                    style={{ flex: 1, background: 'rgba(239,68,68,.12)', color: 'var(--danger)', border: '1px solid rgba(239,68,68,.3)' }}
                    onClick={() => openPunishForm(kid)}
                  >
                    ⚠️ Punish
                  </button>
                </div>
              </div>
            );
          })}
        </>
      )}


      {/* Kid ledger */}
      {selectedKid && !showPunishment && (
        <ModalOverlay onClose={() => setSelectedKid(null)}>
          <KidLedgerModal
            kid={selectedKid}
            onClose={() => setSelectedKid(null)}
            onRefresh={load}
          />
        </ModalOverlay>
      )}

      {/* Punishment form */}
      {showPunishment && (
        <ModalOverlay onClose={() => { setShowPunishment(false); setPunishKid(null); }}>
          <PunishmentForm
            users={users}
            initialUserId={punishKid?.id}
            onClose={() => { setShowPunishment(false); setPunishKid(null); }}
            onCreated={() => { load(); setShowPunishment(false); setPunishKid(null); }}
          />
        </ModalOverlay>
      )}

      {/* Parent expense form */}
      {showExpense && expenseKid && (
        <ModalOverlay onClose={() => { setShowExpense(false); setExpenseKid(null); }}>
          <ParentExpenseForm
            kid={expenseKid}
            onClose={() => { setShowExpense(false); setExpenseKid(null); }}
            onCreated={() => { load(); setShowExpense(false); setExpenseKid(null); }}
          />
        </ModalOverlay>
      )}
    </div>
  );
}

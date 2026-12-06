import React, { useState, useEffect, useCallback } from 'react';
import { api, currency } from '../../utils/api';
import { useAuth } from '../../hooks/useAuth.jsx';
import ModalOverlay from '../../components/common/ModalOverlay';
import TransactionCard from '../../components/banking/TransactionCard';
import TransactionDetail from '../../components/banking/TransactionDetail';
import ExpenseForm from '../../components/banking/ExpenseForm';
import StatementsSection from '../../components/banking/StatementsSection';
import { usePullToRefresh } from '../../hooks/usePullToRefresh';

export default function BankTab() {
  const { user } = useAuth();
  const [balanceData, setBalanceData]     = useState(null);
  const [transactions, setTransactions]   = useState([]);
  const [pendingChores, setPendingChores] = useState([]);
  const [loading, setLoading]             = useState(true);
  const [selected, setSelected]           = useState(null);
  const [showExpense, setShowExpense]     = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [balData, ledgerData, bankData] = await Promise.all([
        api.get(`/banking/balance/${user.id}`),
        api.get(`/banking/ledger/${user.id}`),
        api.get(`/users/${user.id}/bank`),
      ]);
      setBalanceData(balData);
      setTransactions(ledgerData.transactions || []);
      setPendingChores(bankData.pendingChores || []);
    } catch (e) { console.error(e); }
    setLoading(false);
  }, [user.id]);

  useEffect(() => { load(); }, [load]);

  const { containerRef, pullY, ready } = usePullToRefresh(load);

  const pendingApproval = pendingChores.filter(c => c.status === 'submitted');
  const pendingPayout   = pendingChores.filter(c => c.status === 'approved');
  const pendingTotal    = pendingChores.reduce((s, c) => s + ((c.adjusted_units || c.base_units) * c.rate_per_unit), 0);

  const balance     = balanceData?.balance      ?? 0;
  const totalEarned = balanceData?.total_earned ?? 0;
  const totalSpent  = balanceData?.total_spent  ?? 0;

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
          {/* Balance hero card */}
          <div className="card" style={{
            textAlign: 'center', padding: '2rem 1rem', marginBottom: '1rem',
            background: 'linear-gradient(135deg, rgba(124,58,237,.2), rgba(168,85,247,.1))',
          }}>
            <div style={{ fontSize: '.9rem', color: 'var(--text2)', marginBottom: '.3rem' }}>Current Balance</div>
            <div style={{ fontSize: '3rem', fontWeight: 800, color: 'var(--success)' }}>{currency(balance)}</div>
            {pendingTotal > 0 && (
              <div style={{ fontSize: '.9rem', color: 'var(--warning)', marginTop: '.5rem' }}>
                + {currency(pendingTotal)} pending chore earnings
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'center', gap: '2.5rem', marginTop: '1.25rem' }}>
              <div>
                <div style={{ fontSize: '.75rem', color: 'var(--text2)' }}>Total Earned</div>
                <div style={{ fontWeight: 700, color: 'var(--success)', fontSize: '.95rem' }}>{currency(totalEarned)}</div>
              </div>
              <div>
                <div style={{ fontSize: '.75rem', color: 'var(--text2)' }}>Total Spent</div>
                <div style={{ fontWeight: 700, color: 'var(--danger)', fontSize: '.95rem' }}>{currency(totalSpent)}</div>
              </div>
            </div>
          </div>

          {/* Pending chore earnings */}
          {pendingChores.length > 0 && (
            <>
              <div className="section-header">🕐 Pending Chore Earnings</div>
              {[...pendingApproval, ...pendingPayout].map(c => (
                <div key={c.id} className="card" style={{ marginBottom: '.5rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <div style={{ fontWeight: 600, fontSize: '.9rem' }}>{c.task_name}</div>
                    <div style={{ fontSize: '.78rem', color: c.status === 'approved' ? 'var(--success)' : 'var(--warning)' }}>
                      {c.status === 'approved' ? '💰 Approved — Awaiting Payment' : '🕐 Pending Approval'}
                    </div>
                  </div>
                  <div style={{ fontWeight: 700, color: c.status === 'approved' ? 'var(--success)' : 'var(--warning)' }}>
                    {currency((c.adjusted_units || c.base_units) * c.rate_per_unit)}
                  </div>
                </div>
              ))}
            </>
          )}

          {/* Transaction ledger */}
          {transactions.length > 0 && (
            <>
              <div className="section-header">📒 Transactions</div>
              {transactions.map(tx => (
                <TransactionCard key={tx.id} tx={tx} onClick={() => setSelected(tx)} />
              ))}
            </>
          )}

          {transactions.length === 0 && pendingChores.length === 0 && (
            <div className="empty-state">
              <div className="empty-state-icon">🏦</div>
              <div className="empty-state-title">No transactions yet</div>
              <p className="text-muted text-sm">Complete chores to earn ₢!</p>
            </div>
          )}

          <StatementsSection userId={user.id} />
        </>
      )}

      {/* Submit Expense FAB */}
      <button className="fab" onClick={() => setShowExpense(true)} title="Submit an expense">
        💸
      </button>

      {/* Transaction detail modal */}
      {selected && (
        <ModalOverlay onClose={() => setSelected(null)}>
          <TransactionDetail
            tx={selected}
            onClose={() => setSelected(null)}
            onRefresh={() => { load(); setSelected(null); }}
          />
        </ModalOverlay>
      )}

      {/* Expense submission modal */}
      {showExpense && (
        <ModalOverlay onClose={() => setShowExpense(false)}>
          <ExpenseForm
            onClose={() => setShowExpense(false)}
            onCreated={() => { load(); setShowExpense(false); }}
          />
        </ModalOverlay>
      )}
    </div>
  );
}

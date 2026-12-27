import React, { useState, useEffect, useRef } from 'react';
import BottomNav from '../../components/common/BottomNav';
import ModalOverlay from '../../components/common/ModalOverlay';
import ChoreDetail from '../../components/chores/ChoreDetail';
import { api } from '../../utils/api';
import ChoreListTab from './ChoreListTab';
import MyProgressTab from './MyProgressTab';
import BankTab from './BankTab';
import BoardTab from '../parent/BoardTab';
import { useAuth } from '../../hooks/useAuth';
import { usePush } from '../../hooks/usePush';
import { useNotifications } from '../../hooks/useNotifications';
import NotificationBell from '../../components/common/NotificationBell';
import SettingsTab, { restoreFontPreference } from '../SettingsTab';
import { dispatchBack } from '../../hooks/useBackHandler';

restoreFontPreference();

const TABS = [
  { id: 'chores',   icon: '📋', label: 'Chores'  },
  { id: 'progress', icon: '📊', label: 'Progress' },
  { id: 'bank',     icon: '🏦', label: 'Bank'     },
  { id: 'board',    icon: '💰', label: 'Bounty'   },
];

function UserDropdown({ onSelect, onClose }) {
  return (
    <>
      <div style={{ position:'fixed', inset:0, zIndex:298 }} onClick={onClose} />
      <div style={{
        position:'absolute', top:'calc(100% + 6px)', left:0, zIndex:299,
        background:'var(--surface)', border:'1px solid var(--border)',
        borderRadius:'var(--radius)', minWidth:160,
        boxShadow:'0 8px 32px rgba(0,0,0,.5)',
        overflow:'hidden',
      }}>
        {[
          { id:'settings', icon:'⚙️', label:'Settings' },
          { id:'signout',  icon:'🚪', label:'Sign Out'  },
        ].map(item => (
          <button key={item.id}
            style={{
              display:'flex', alignItems:'center', gap:'.6rem',
              width:'100%', padding:'.8rem 1rem', background:'none',
              border:'none', borderBottom:'1px solid var(--border)',
              color:'var(--text)', cursor:'pointer', fontSize:'.95rem',
              textAlign:'left',
            }}
            onMouseEnter={e => e.currentTarget.style.background = 'rgba(124,58,237,.12)'}
            onMouseLeave={e => e.currentTarget.style.background = 'none'}
            onClick={() => { onSelect(item.id); onClose(); }}
          >
            <span>{item.icon}</span>
            <span>{item.label}</span>
          </button>
        ))}
      </div>
    </>
  );
}

const NOTIF_DISMISSED_KEY = 'commission-notif-prompt-dismissed';

export default function ChildApp() {
  const [activeTab, setActiveTab] = useState('chores');
  const [menuOpen, setMenuOpen]   = useState(false);
  const [showNotifBanner, setShowNotifBanner] = useState(false);
  const [showExitHint, setShowExitHint] = useState(false);
  const [notifChore, setNotifChore] = useState(null);
  const { user, logout } = useAuth();
  usePush();
  const { counts } = useNotifications();

  const activeTabRef = useRef(activeTab);
  useEffect(() => { activeTabRef.current = activeTab; }, [activeTab]);

  useEffect(() => {
    history.pushState({ commission: true }, '');
    const lastBackRef = { t: 0 };
    let exitTimer;

    function onPopState() {
      if (dispatchBack()) {
        history.pushState({ commission: true }, '');
        return;
      }
      if (activeTabRef.current !== 'chores') {
        setActiveTab('chores');
        history.pushState({ commission: true }, '');
        return;
      }
      const now = Date.now();
      if (now - lastBackRef.t < 2000) {
        // Second press within 2 s — let the PWA exit (don't re-push)
        clearTimeout(exitTimer);
        setShowExitHint(false);
        return;
      }
      lastBackRef.t = now;
      setShowExitHint(true);
      clearTimeout(exitTimer);
      exitTimer = setTimeout(() => { setShowExitHint(false); lastBackRef.t = 0; }, 2000);
      history.pushState({ commission: true }, '');
    }

    window.addEventListener('popstate', onPopState);
    return () => { window.removeEventListener('popstate', onPopState); clearTimeout(exitTimer); };
  }, []);

  useEffect(() => {
    if (
      typeof Notification !== 'undefined' &&
      Notification.permission === 'default' &&
      !localStorage.getItem(NOTIF_DISMISSED_KEY)
    ) {
      setShowNotifBanner(true);
    }
  }, []);

  // Open chore detail when a push notification is tapped
  useEffect(() => {
    if (!navigator.serviceWorker) return;
    const handler = async (e) => {
      if (e.data?.type !== 'NOTIFICATION_CLICK' || !e.data.choreId) return;
      try {
        const chore = await api.get(`/chores/${e.data.choreId}`);
        setNotifChore(chore);
      } catch {}
    };
    navigator.serviceWorker.addEventListener('message', handler);
    return () => navigator.serviceWorker.removeEventListener('message', handler);
  }, []);

  function handleMenuSelect(id) {
    if (id === 'signout') { logout(); return; }
    setActiveTab(id);
  }

  return (
    <div className="page">
      {showExitHint && (
        <div style={{
          position: 'fixed', bottom: '5rem', left: '50%', transform: 'translateX(-50%)',
          background: 'rgba(0,0,0,.82)', color: '#fff', padding: '.55rem 1.1rem',
          borderRadius: 20, fontSize: '.85rem', zIndex: 9999,
          pointerEvents: 'none', whiteSpace: 'nowrap',
        }}>
          Press back again to exit
        </div>
      )}
      {showNotifBanner && (
        <div style={{
          position: 'fixed', top: 0, left: 0, right: 0, zIndex: 400,
          background: 'rgba(124,58,237,.95)', color: '#fff',
          padding: '.6rem 1rem', display: 'flex', alignItems: 'center', gap: '.75rem',
          fontSize: '.85rem', backdropFilter: 'blur(8px)',
        }}>
          <span>🔔</span>
          <span style={{ flex: 1 }}>Enable notifications to get chore reminders.</span>
          <button
            className="btn btn-sm"
            style={{ background: '#fff', color: '#7c3aed', fontWeight: 700, flexShrink: 0 }}
            onClick={() => { setActiveTab('settings'); setShowNotifBanner(false); localStorage.setItem(NOTIF_DISMISSED_KEY, '1'); }}
          >
            Enable
          </button>
          <button
            style={{ background: 'none', border: 'none', color: '#fff', cursor: 'pointer', fontSize: '1rem', flexShrink: 0 }}
            onClick={() => { setShowNotifBanner(false); localStorage.setItem(NOTIF_DISMISSED_KEY, '1'); }}
          >
            ✕
          </button>
        </div>
      )}
      <div className="page-header" style={{ justifyContent:'space-between' }}>
        <div style={{ position:'relative' }}>
          <button
            style={{ display:'flex', alignItems:'center', gap:'.6rem', background:'none', border:'none', cursor:'pointer', color:'var(--text)', padding:'.25rem .4rem', borderRadius:'var(--radius-sm)' }}
            onClick={() => setMenuOpen(o => !o)}
          >
            <div style={{
              width:34, height:34, borderRadius:'50%',
              background: user.avatar_color || '#7c3aed',
              display:'flex', alignItems:'center', justifyContent:'center',
              fontWeight:700, fontSize:'.9rem', color:'#fff', flexShrink:0,
            }}>
              {user.name.split(' ').map(n=>n[0]).join('').toUpperCase().slice(0,2)}
            </div>
            <span style={{ fontWeight:600 }}>{user.name.split(' ')[0]}</span>
            <span style={{ color:'var(--text2)', fontSize:'.75rem' }}>▾</span>
          </button>

          {menuOpen && (
            <UserDropdown onSelect={handleMenuSelect} onClose={() => setMenuOpen(false)} />
          )}
        </div>
        <NotificationBell counts={counts} role="child" onNavigate={setActiveTab} />
      </div>

      {activeTab === 'chores'   && <ChoreListTab />}
      {activeTab === 'progress' && <MyProgressTab />}
      {activeTab === 'bank'     && <BankTab />}
      {activeTab === 'board'    && <BoardTab />}
      {activeTab === 'settings' && <SettingsTab />}

      <BottomNav tabs={TABS} active={TABS.some(t=>t.id===activeTab) ? activeTab : null} onChange={setActiveTab} />

      {notifChore && (
        <ModalOverlay onClose={() => setNotifChore(null)}>
          <ChoreDetail
            chore={notifChore}
            users={[]}
            onClose={() => setNotifChore(null)}
            onRefresh={async () => {
              const updated = await api.get(`/chores/${notifChore.id}`);
              setNotifChore(updated);
            }}
          />
        </ModalOverlay>
      )}
    </div>
  );
}

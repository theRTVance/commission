import React, { useState, useRef, useEffect } from 'react';
import { dispatchBack } from '../../hooks/useBackHandler';
import BottomNav from '../../components/common/BottomNav';
import { useAuth } from '../../hooks/useAuth';
import { usePush } from '../../hooks/usePush';
import { useNotifications } from '../../hooks/useNotifications';
import NotificationBell, { AwaitingApprovalBadge } from '../../components/common/NotificationBell';
import TtsStatusBadge from '../../components/common/TtsStatusBadge';
import ModalOverlay from '../../components/common/ModalOverlay';
import ChoreDetail from '../../components/chores/ChoreDetail';
import { api } from '../../utils/api';

import { installInterceptors } from '../../hooks/useAdminLogger';
import ChoreListTab from '../child/ChoreListTab';
import MyProgressTab from '../child/MyProgressTab';
import BankTab from './BankTab';
import ParentHubTab from './ParentHubTab';
import UsersTab from './UsersTab';
import BoardTab from './BoardTab';
import SettingsTab, { restoreFontPreference } from '../SettingsTab';
import CompleteHistory from '../CompleteHistory';
import AdminTab from '../AdminTab';
import QRModal from '../../components/common/QRModal';

restoreFontPreference();

const DEV_MODE = localStorage.getItem('commission-dev-mode') === 'true';
// Install log interceptors immediately at module load so logging starts before Admin tab is opened
if (DEV_MODE) installInterceptors();

const BASE_TABS = [
  { id: 'chores',   icon: '📋', label: 'Chores'     },
  { id: 'progress', icon: '📊', label: 'Progress'    },
  { id: 'bank',     icon: '🏦', label: 'Bank'        },
  { id: 'hub',      icon: '👨‍👩‍👧', label: 'Parent Hub' },
  { id: 'users',    icon: '👤', label: 'Users'       },
];

const TABS = DEV_MODE
  ? [...BASE_TABS, { id: 'admin', icon: '🛠️', label: 'Admin' }]
  : BASE_TABS;

function UserDropdown({ user, onSelect, onClose }) {
  return (
    <>
      {/* Backdrop */}
      <div style={{ position:'fixed', inset:0, zIndex:298 }} onClick={onClose} />
      {/* Menu */}
      <div style={{
        position:'absolute', top:'calc(100% + 6px)', left:0, zIndex:299,
        background:'var(--surface)', border:'1px solid var(--border)',
        borderRadius:'var(--radius)', minWidth:190,
        boxShadow:'0 8px 32px rgba(0,0,0,.5)',
        overflow:'hidden',
      }}>
        {[
          { id:'settings', icon:'⚙️', label:'Settings' },
          { id:'history',  icon:'📜', label:'Complete History' },
          { id:'qr',       icon:'📲', label:'Invite / QR Code' },
          { id:'signout',  icon:'🚪', label:'Sign Out' },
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

export default function ParentApp() {
  const [activeTab, setActiveTab] = useState(() => localStorage.getItem('commission-default-tab') || 'chores');
  const [menuOpen, setMenuOpen]   = useState(false);
  const [showQR, setShowQR]       = useState(false);
  const [showNotifBanner, setShowNotifBanner] = useState(false);
  const [showExitHint, setShowExitHint] = useState(false);
  const [notifChore, setNotifChore] = useState(null);
  const [notifUsers, setNotifUsers] = useState([]);
  const { user, logout } = useAuth();
  const myTabs = [...TABS, { id: 'board', icon: '💰', label: 'Bounty' }];   // Bounty Board: everyone (admin-only was just the test phase)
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
        const [chore, users] = await Promise.all([
          api.get(`/chores/${e.data.choreId}`),
          api.get('/users'),
        ]);
        setNotifUsers(users);
        setNotifChore(chore);
      } catch {}
    };
    navigator.serviceWorker.addEventListener('message', handler);
    return () => navigator.serviceWorker.removeEventListener('message', handler);
  }, []);

  function handleMenuSelect(id) {
    if (id === 'signout') { logout(); return; }
    if (id === 'qr') { setShowQR(true); return; }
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
          <span style={{ flex: 1 }}>Enable notifications to stay informed about chores.</span>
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
        {/* User menu trigger */}
        <div style={{ display:'flex', alignItems:'center', gap:'.4rem' }}>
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
              <span className="badge badge-purple">{user.role}</span>
              <span style={{ color:'var(--text2)', fontSize:'.75rem' }}>▾</span>
            </button>

            {menuOpen && (
              <UserDropdown user={user} onSelect={handleMenuSelect} onClose={() => setMenuOpen(false)} />
            )}
          </div>

          {/* My assigned tasks badge */}
          {counts?.pending > 0 && (
            <button
              onClick={() => setActiveTab('chores')}
              title="My assigned tasks"
              style={{
                display:'flex', alignItems:'center', gap:'.3rem',
                background:'rgba(124,58,237,.15)', border:'1px solid rgba(124,58,237,.35)',
                borderRadius:999, padding:'.2rem .55rem',
                cursor:'pointer', color:'var(--accent)', fontSize:'.8rem', fontWeight:700,
              }}
            >
              📋 {counts.pending}
            </button>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '.25rem' }}>
          {user.tts_available && <TtsStatusBadge />}
          <AwaitingApprovalBadge count={counts?.awaiting_approval} onNavigate={setActiveTab} />
          <NotificationBell counts={counts} role={user.role} onNavigate={setActiveTab} />
        </div>
      </div>

      {activeTab === 'chores'   && <ChoreListTab />}
      {activeTab === 'progress' && <MyProgressTab />}
      {activeTab === 'bank'     && <BankTab />}
      {activeTab === 'hub'      && <ParentHubTab />}
      {activeTab === 'users'    && <UsersTab />}
      {activeTab === 'board'    && <BoardTab />}
      {activeTab === 'settings' && <SettingsTab />}
      {activeTab === 'admin'    && <AdminTab />}
      {activeTab === 'history'  && (
        <div className="page-content" style={{ padding:0 }}>
          <div style={{ height:'100%', display:'flex', flexDirection:'column' }}>
            <CompleteHistory onClose={() => setActiveTab('hub')} />
          </div>
        </div>
      )}

      <BottomNav tabs={myTabs} active={myTabs.some(t=>t.id===activeTab) ? activeTab : null} onChange={setActiveTab} />
      {showQR && <QRModal onClose={() => setShowQR(false)} />}

      {notifChore && (
        <ModalOverlay onClose={() => setNotifChore(null)}>
          <ChoreDetail
            chore={notifChore}
            users={notifUsers}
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

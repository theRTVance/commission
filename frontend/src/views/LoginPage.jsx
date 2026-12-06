import React, { useState, useEffect } from 'react';
import { api } from '../utils/api';
import { useAuth } from '../hooks/useAuth.jsx';
import PinPad from '../components/auth/PinPad';

const COLORS = ['#7c3aed','#2563eb','#0891b2','#059669','#d97706','#dc2626','#db2777','#7c3aed'];

export default function LoginPage() {
  const { login } = useAuth();
  const [profiles, setProfiles] = useState(null); // null = loading, [] = loaded empty
  const [selected, setSelected] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [fetchError, setFetchError] = useState(false);

  async function loadProfiles() {
    // Ping first (short cap) to distinguish "server unreachable" from
    // "server slow" — a high-latency connection (e.g. over duckdns/Tailscale)
    // can legitimately take longer than a dead server without being dead.
    try {
      await api.ping(15000);
    } catch {
      setProfiles([]);
      setFetchError(true);
      return;
    }
    try {
      const p = await api.get('/auth/users', 20000);
      setProfiles(p);
    } catch {
      setProfiles([]);
      setFetchError(true);
    }
  }

  useEffect(() => {
    loadProfiles();
  }, []);

  async function handlePin(pin) {
    setError('');
    setLoading(true);
    try {
      await login(selected.id, pin);
    } catch (err) {
      setError(err.message || 'Incorrect PIN');
    } finally {
      setLoading(false);
    }
  }

  function getInitials(name) {
    return name.split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2);
  }

  if (selected) {
    return (
      <div style={{ height:'100%', display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', padding:'1.5rem', gap:'1.5rem' }}>
        {/* Avatar */}
        <div style={{ display:'flex', flexDirection:'column', alignItems:'center', gap:'.75rem' }}>
          <div style={{
            width: 80, height: 80, borderRadius: '50%',
            background: selected.avatar_color || '#7c3aed',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontSize: '2rem', fontWeight: 700, color: '#fff',
            boxShadow: `0 0 0 4px ${selected.avatar_color || '#7c3aed'}44`,
          }}>
            {getInitials(selected.name)}
          </div>
          <div style={{ fontSize:'1.25rem', fontWeight:700 }}>{selected.name}</div>
          <div style={{ fontSize:'.85rem', color:'var(--text2)', textTransform:'capitalize' }}>{selected.role}</div>
        </div>

        <PinPad onComplete={handlePin} error={error} loading={loading} />

        <button className="btn btn-ghost btn-sm" onClick={() => { setSelected(null); setError(''); }}>
          ← Back
        </button>
      </div>
    );
  }

  return (
    <div style={{ height:'100%', display:'flex', flexDirection:'column', padding:'1.5rem', gap:'1.5rem', overflowY:'auto' }}>
      {/* Header */}
      <div style={{ textAlign:'center', padding:'1rem 0 .5rem' }}>
        <div style={{ fontSize:'2.5rem', marginBottom:'.5rem' }}>📋</div>
        <h1 style={{ fontSize:'2rem', background:'linear-gradient(135deg,#a78bfa,#7c3aed)', WebkitBackgroundClip:'text', WebkitTextFillColor:'transparent' }}>
          Commission
        </h1>
        <p className="text-muted" style={{ marginTop:'.3rem' }}>Who's earning today?</p>
      </div>

      {/* Profile picker */}
      {profiles === null ? (
        <div style={{ textAlign: 'center', color: 'var(--text2)', marginTop: '2rem' }}>
          <div className="spinner" />
        </div>
      ) : fetchError ? (
        <div className="empty-state">
          <div className="empty-state-icon">⚠️</div>
          <div className="empty-state-title">Can't reach server</div>
          <p className="text-muted text-sm">Check your network connection — VPN or firewall may be blocking access</p>
          <button className="btn btn-secondary btn-sm" style={{ marginTop: '1rem' }}
            onClick={() => { setFetchError(false); setProfiles(null); loadProfiles(); }}>
            Retry
          </button>
        </div>
      ) : profiles.length === 0 ? (
        <div className="empty-state">
          <div className="empty-state-icon">👥</div>
          <div className="empty-state-title">No users yet</div>
          <p className="text-muted text-sm">Ask your admin to set up user accounts</p>
        </div>
      ) : (
        <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fill, minmax(130px, 1fr))', gap:'1rem' }}>
          {profiles.map(profile => (
            <button
              key={profile.id}
              onClick={() => setSelected(profile)}
              style={{
                background: 'var(--surface)',
                border: '2px solid var(--border)',
                borderRadius: 'var(--radius)',
                padding: '1.25rem .75rem',
                cursor: 'pointer',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: '.6rem',
                transition: 'border-color .15s, transform .1s',
                WebkitTapHighlightColor: 'transparent',
              }}
              onMouseEnter={e => e.currentTarget.style.borderColor = profile.avatar_color || '#7c3aed'}
              onMouseLeave={e => e.currentTarget.style.borderColor = 'var(--border)'}
            >
              <div style={{
                width: 60, height: 60, borderRadius: '50%',
                background: profile.avatar_color || '#7c3aed',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                fontSize: '1.4rem', fontWeight: 700, color: '#fff',
              }}>
                {getInitials(profile.name)}
              </div>
              <div style={{ fontWeight:600, fontSize:'.95rem', color:'var(--text)', textAlign:'center' }}>
                {profile.name.split(' ')[0]}
              </div>
              <span style={{ fontSize:'.72rem', color:'var(--text2)', textTransform:'capitalize' }}>
                {profile.role}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

import React, { useState, useEffect, useCallback } from 'react';
import { startRegistration } from '@simplewebauthn/browser';
import { api } from '../../utils/api';

/**
 * Passkey management card — Settings tab.
 * Shows all users with their passkey count and lets admins register a new
 * passkey (for self) or revoke existing ones.
 */
export default function WebAuthnSetup() {
  const [rows, setRows]       = useState(null); // [{user_id, user_name, credentials:[]}]
  const [status, setStatus]   = useState('idle');
  const [errorMsg, setErrorMsg] = useState('');

  const load = useCallback(async () => {
    try {
      const r = await api.get('/auth/webauthn/admin-list');
      setRows(r);
    } catch (e) {
      if (e.status === 403) setRows([]); // non-admin: show nothing fancy
      else setRows([]);
    }
  }, []);

  useEffect(() => { load(); }, [load, status]);

  async function register() {
    setStatus('registering');
    setErrorMsg('');
    try {
      const options  = await api.get('/auth/webauthn/register-options');
      const response = await startRegistration({ optionsJSON: options });
      await api.post('/auth/webauthn/register-verify', { ...response, credentialId: response.id });
      setStatus('success');
    } catch (e) {
      if (e.status === 403)                    setErrorMsg('Passkey setup is only available on the home network.');
      else if (e.name === 'NotAllowedError')   setErrorMsg('Registration cancelled.');
      else                                     setErrorMsg(e.message || 'Registration failed.');
      setStatus('error');
    }
  }

  async function revoke(cred, userName) {
    if (!window.confirm(`Revoke this passkey for ${userName}?`)) return;
    try {
      await api.delete(`/auth/webauthn/admin-revoke/${cred.id}`);
      load();
    } catch (e) {
      setErrorMsg(e.message || 'Revoke failed');
    }
  }

  return (
    <div className="card" style={{ marginBottom: '1rem' }}>
      <div style={{ fontWeight: 700, marginBottom: '.25rem' }}>🔐 Passkey</div>
      <div style={{ fontSize: '.85rem', color: 'var(--text2)', marginBottom: '.75rem' }}>
        Register your fingerprint or device PIN as a passkey. This lets you activate external access from any device without needing a code. Must be done on the home network.
      </div>

      {rows && rows.length > 0 && (
        <div style={{ marginBottom: '.75rem' }}>
          {rows.map(u => {
            const n = u.credentials.length;
            return (
              <div key={u.user_id} style={{
                display: 'flex', alignItems: 'center', gap: '.5rem',
                padding: '.5rem .75rem', marginBottom: '.3rem',
                background: n > 0 ? 'rgba(34,197,94,.08)' : 'var(--surface2)',
                border: `1px solid ${n > 0 ? 'rgba(34,197,94,.3)' : 'var(--border)'}`,
                borderRadius: 'var(--radius-sm)',
              }}>
                <span style={{ fontWeight: 600, fontSize: '.9rem', flex: 1 }}>
                  {u.user_name}
                </span>
                <span style={{ fontSize: '.8rem', color: n > 0 ? 'var(--success)' : 'var(--text3)' }}>
                  {n} passkey{n !== 1 ? 's' : ''}
                </span>
                {n > 0 && u.credentials.map(c => (
                  <button
                    key={c.id}
                    className="btn btn-sm"
                    style={{ background: 'rgba(239,68,68,.12)', color: 'var(--danger)', border: '1px solid rgba(239,68,68,.3)', fontSize: '.72rem', padding: '.2rem .5rem' }}
                    onClick={() => revoke(c, u.user_name)}
                    title={`Registered ${new Date(c.created_at).toLocaleDateString()}`}
                  >
                    Revoke
                  </button>
                ))}
              </div>
            );
          })}
        </div>
      )}

      <button
        className="btn btn-primary btn-sm"
        onClick={register}
        disabled={status === 'registering'}
        style={{ marginBottom: errorMsg ? '.5rem' : 0 }}
      >
        {status === 'registering' ? '⏳ Follow device prompt…' : 'Register Passkey'}
      </button>

      {status === 'success' && (
        <div style={{ fontSize: '.82rem', color: 'var(--success)', marginTop: '.5rem' }}>
          ✅ Passkey registered successfully.
        </div>
      )}

      {errorMsg && (
        <div style={{ fontSize: '.82rem', color: 'var(--danger)', marginTop: '.5rem' }}>
          ❌ {errorMsg}
        </div>
      )}
    </div>
  );
}

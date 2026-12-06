import React, { useState, useEffect, useRef } from 'react';
import { startAuthentication } from '@simplewebauthn/browser';
import { api } from '../../utils/api';
import { getDeviceFingerprint } from '../../utils/fingerprint';

/**
 * Full-screen overlay shown when the backend returns code: 'DEVICE_REQUIRED'.
 * Primary flow: passkey authentication → automatic device key issuance.
 * Fallback: request access → admin approves → auto-delivered via poll (no key entry needed).
 */
export default function DeviceExpiredOverlay({ onDismiss }) {
  const [mode, setMode] = useState('main'); // main | request | enterKey | done
  const [nickname, setNickname] = useState('');
  const [deviceKey, setDeviceKey] = useState('');
  const [status, setStatus] = useState('idle'); // idle | submitting | error
  const [errorMsg, setErrorMsg] = useState('');
  const pollTokenRef = useRef(null);
  const pollTimerRef = useRef(null);

  // Poll for approval after request submitted
  useEffect(() => {
    if (mode !== 'done' || !pollTokenRef.current) return;
    function poll() {
      fetch(`/api/devices/poll/${pollTokenRef.current}`)
        .then(r => r.json())
        .then(data => {
          if (data.status === 'approved' && data.key) {
            clearInterval(pollTimerRef.current);
            localStorage.setItem('commission_device_key', data.key);
            window.location.reload();
          }
        })
        .catch(() => {}); // silent — just keep polling
    }
    poll(); // immediate first check
    pollTimerRef.current = setInterval(poll, 5000);
    return () => clearInterval(pollTimerRef.current);
  }, [mode]);

  async function activateWithPasskey() {
    if (status === 'submitting') return;
    setStatus('submitting');
    setErrorMsg('');
    try {
      // Get auth challenge
      const options = await api.get('/auth/webauthn/auth-options');

      // Browser passkey prompt
      const authResponse = await startAuthentication({ optionsJSON: options });

      // Verify + get device key
      const fp = await getDeviceFingerprint();
      const result = await api.post('/devices/activate', {
        ...authResponse,
        fingerprint: fp,
        nickname: nickname.trim() || 'My Phone',
      });

      // Store key and reload
      localStorage.setItem('commission_device_key', result.key);
      window.location.reload();
    } catch (e) {
      if (e.name === 'NotAllowedError') {
        setErrorMsg('Passkey prompt was cancelled.');
      } else if (e.status === 404) {
        setErrorMsg('No passkey registered. Use "Request Access" instead.');
      } else {
        setErrorMsg(e.message || 'Passkey authentication failed.');
      }
      setStatus('error');
    }
  }

  async function requestAccess() {
    if (status === 'submitting') return;
    setStatus('submitting');
    setErrorMsg('');
    try {
      const fp = await getDeviceFingerprint();
      const result = await api.post('/devices/request', {
        fingerprint: fp,
        nickname: nickname.trim() || 'My Device',
      });
      pollTokenRef.current = result.poll_token;
      setMode('done');
      setStatus('idle');
    } catch (e) {
      setErrorMsg(e.message || 'Something went wrong.');
      setStatus('error');
    }
  }

  function saveKey() {
    const key = deviceKey.trim();
    if (!key) return;
    localStorage.setItem('commission_device_key', key);
    window.location.reload();
  }

  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 9999,
      background: 'var(--bg)',
      display: 'flex', flexDirection: 'column',
      alignItems: 'center', justifyContent: 'center',
      padding: '2rem',
      gap: '1rem',
    }}>
      <div style={{ fontSize: '3rem', lineHeight: 1 }}>🔒</div>
      <h2 style={{ textAlign: 'center', maxWidth: 320 }}>Access Expired</h2>

      {mode === 'main' && (
        <>
          <p style={{ fontSize: '.9rem', color: 'var(--text2)', textAlign: 'center', maxWidth: 320 }}>
            Verify your identity with a passkey to activate this device.
          </p>
          <input
            className="form-input"
            style={{ width: '100%', maxWidth: 320 }}
            placeholder="Device name (e.g. My Phone)"
            value={nickname}
            onChange={e => setNickname(e.target.value)}
          />
          <button
            className="btn btn-primary"
            style={{ width: '100%', maxWidth: 320, padding: '.75rem' }}
            onClick={activateWithPasskey}
            disabled={status === 'submitting'}
          >
            {status === 'submitting' ? '⏳ Verifying…' : '🔑 Authenticate with Passkey'}
          </button>

          <div style={{ fontSize: '.8rem', color: 'var(--text3)', textAlign: 'center', maxWidth: 320, marginTop: '.5rem' }}>
            No passkey?{' '}
            <span
              style={{ color: 'var(--accent)', cursor: 'pointer', textDecoration: 'underline' }}
              onClick={() => { setMode('request'); setErrorMsg(''); setStatus('idle'); }}
            >
              Request access
            </span>
            {' · '}
            <span
              style={{ color: 'var(--accent)', cursor: 'pointer', textDecoration: 'underline' }}
              onClick={() => { setMode('enterKey'); setErrorMsg(''); setStatus('idle'); }}
            >
              Enter a key
            </span>
          </div>

          {errorMsg && (
            <div style={{ fontSize: '.82rem', color: 'var(--danger)', textAlign: 'center', maxWidth: 320 }}>
              {errorMsg}
            </div>
          )}
        </>
      )}

      {mode === 'request' && (
        <>
          <p style={{ fontSize: '.9rem', color: 'var(--text2)', textAlign: 'center', maxWidth: 320 }}>
            Your admin will approve it and send you a key.
          </p>
          <input
            className="form-input"
            style={{ width: '100%', maxWidth: 320 }}
            placeholder="Device nickname (e.g. My Phone)"
            value={nickname}
            onChange={e => setNickname(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && requestAccess()}
          />
          <button
            className="btn btn-primary"
            style={{ width: '100%', maxWidth: 320, padding: '.75rem' }}
            onClick={requestAccess}
            disabled={status === 'submitting'}
          >
            {status === 'submitting' ? '⏳ Sending…' : 'Request Access'}
          </button>
          <button
            className="btn btn-ghost"
            style={{ fontSize: '.85rem' }}
            onClick={() => { setMode('main'); setErrorMsg(''); setStatus('idle'); }}
          >
            Back
          </button>
          {errorMsg && (
            <div style={{ fontSize: '.82rem', color: 'var(--danger)', textAlign: 'center', maxWidth: 320 }}>
              {errorMsg}
            </div>
          )}
        </>
      )}

      {mode === 'enterKey' && (
        <>
          <p style={{ fontSize: '.9rem', color: 'var(--text2)', textAlign: 'center', maxWidth: 320 }}>
            Paste the device key your admin gave you.
          </p>
          <input
            className="form-input"
            style={{ width: '100%', maxWidth: 320, fontFamily: 'monospace', fontSize: '.8rem' }}
            placeholder="Paste device key here"
            value={deviceKey}
            onChange={e => setDeviceKey(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && saveKey()}
          />
          <button
            className="btn btn-primary"
            style={{ width: '100%', maxWidth: 320, padding: '.75rem' }}
            onClick={saveKey}
            disabled={!deviceKey.trim()}
          >
            Activate Key
          </button>
          <button
            className="btn btn-ghost"
            style={{ fontSize: '.85rem' }}
            onClick={() => setMode('main')}
          >
            Back
          </button>
        </>
      )}

      {mode === 'done' && (
        <>
          <div className="spinner" style={{ borderTopColor: 'var(--accent)', width: 32, height: 32 }} />
          <p style={{ fontSize: '.95rem', color: 'var(--success)', textAlign: 'center', maxWidth: 320, fontWeight: 600 }}>
            Request sent!
          </p>
          <p style={{ fontSize: '.85rem', color: 'var(--text2)', textAlign: 'center', maxWidth: 320 }}>
            Waiting for approval… the app will open automatically once approved.
          </p>
          {onDismiss && (
            <button className="btn btn-ghost" style={{ marginTop: '.5rem' }} onClick={onDismiss}>
              Dismiss
            </button>
          )}
        </>
      )}
    </div>
  );
}

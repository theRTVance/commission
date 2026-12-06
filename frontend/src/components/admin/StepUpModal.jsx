import React, { useState, useCallback } from 'react';
import { startAuthentication } from '@simplewebauthn/browser';
import { api } from '../../utils/api';
import ModalOverlay from '../common/ModalOverlay';

/**
 * WebAuthn step-up prompt — shown before admin device actions (approve/revoke).
 *
 * Usage:
 *   const [showStepUp, setShowStepUp] = useState(false);
 *   const [pendingAction, setPendingAction] = useState(null);
 *
 *   function doProtectedAction() {
 *     setPendingAction(() => actualAction);
 *     setShowStepUp(true);
 *   }
 *
 *   {showStepUp && (
 *     <StepUpModal
 *       onVerified={() => { setShowStepUp(false); pendingAction?.(); }}
 *       onClose={() => setShowStepUp(false)}
 *     />
 *   )}
 */
export default function StepUpModal({ onVerified, onClose }) {
  const [status, setStatus] = useState('idle'); // idle | waiting | error
  const [errorMsg, setErrorMsg] = useState('');

  const verify = useCallback(async () => {
    setStatus('waiting');
    setErrorMsg('');
    try {
      const options = await api.get('/auth/webauthn/auth-options');
      const response = await startAuthentication({ optionsJSON: options });
      await api.post('/auth/webauthn/auth-verify', {
        ...response,
        credentialId: response.id,
      });
      setStatus('idle');
      onVerified();
    } catch (e) {
      if (e.name === 'NotAllowedError') {
        setErrorMsg('Verification cancelled.');
      } else if (e.status === 404) {
        setErrorMsg('No passkey registered — set one up in Settings first.');
      } else {
        setErrorMsg(e.message || 'Verification failed.');
      }
      setStatus('error');
    }
  }, [onVerified]);

  return (
    <ModalOverlay onClose={onClose}>
      <div style={{ padding: '1.5rem', display: 'flex', flexDirection: 'column', gap: '1rem', alignItems: 'center' }}>
        <div style={{ fontSize: '2.5rem', lineHeight: 1 }}>🔐</div>
        <h3 style={{ textAlign: 'center' }}>Admin Verification Required</h3>
        <p style={{ fontSize: '.88rem', color: 'var(--text2)', textAlign: 'center', maxWidth: 280 }}>
          Use your device PIN or fingerprint to confirm this action.
        </p>

        {status !== 'waiting' && (
          <button
            className="btn btn-primary"
            style={{ width: '100%', padding: '.75rem' }}
            onClick={verify}
          >
            Verify with Device PIN / Fingerprint
          </button>
        )}

        {status === 'waiting' && (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '.5rem' }}>
            <div className="spinner" />
            <div style={{ fontSize: '.82rem', color: 'var(--text2)' }}>Waiting for device…</div>
          </div>
        )}

        {errorMsg && (
          <div style={{ fontSize: '.82rem', color: 'var(--danger)', textAlign: 'center' }}>
            ❌ {errorMsg}
          </div>
        )}

        <button className="btn btn-ghost btn-sm" onClick={onClose} style={{ marginTop: '-.25rem' }}>
          Cancel
        </button>
      </div>
    </ModalOverlay>
  );
}

import React, { useState, useEffect, useCallback } from 'react';
import { api } from '../../utils/api';
import StepUpModal from './StepUpModal';

/**
 * Device management panel — admin only.
 *
 * Two sections:
 *  1. Pending requests — fingerprint + requester + Approve / Reject buttons
 *  2. Active devices   — per-device card with expiry, last seen, users, Revoke button
 *
 * Approve and Revoke both require a WebAuthn step-up (5-min window).
 * Step-up is requested once and reused for subsequent actions in that window.
 */
export default function DeviceManager() {
  const [requests, setRequests] = useState([]);
  const [devices,  setDevices]  = useState([]);
  const [loading,  setLoading]  = useState(true);
  const [working,  setWorking]  = useState(null); // requestId or deviceId being acted on

  // Step-up modal state
  const [showStepUp,    setShowStepUp]    = useState(false);
  const [pendingAction, setPendingAction] = useState(null);

  // Key result (shown once after approve)
  const [newKey, setNewKey] = useState(null); // { deviceId, key }

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [reqs, devs] = await Promise.all([
        api.get('/devices/requests'),
        api.get('/devices'),
      ]);
      setRequests(reqs);
      setDevices(devs);
    } catch {}
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  // Run an action that requires step-up.
  // If the session already has a fresh stamp, the action will just succeed.
  // If it fails with STEP_UP_REQUIRED, show the step-up modal and retry.
  async function withStepUp(action) {
    try {
      await action();
    } catch (e) {
      if (e.code === 'STEP_UP_REQUIRED' || e.status === 401) {
        // Queue the action and prompt for step-up
        setPendingAction(() => action);
        setShowStepUp(true);
      }
    }
  }

  async function approveRequest(req) {
    const nickname = req.nickname || `Device ${req.id}`;
    setWorking(req.id);
    await withStepUp(async () => {
      const result = await api.post(`/devices/approve/${req.id}`, { nickname });
      setNewKey({ deviceId: result.deviceId, key: result.key });
      await load();
    });
    setWorking(null);
  }

  async function rejectRequest(req) {
    if (!window.confirm(`Reject request from "${req.nickname || req.fingerprint.slice(0, 12) + '…'}"?`)) return;
    setWorking(req.id);
    try {
      // There's no reject endpoint — just remove from view via approve/decline
      // For now, we optimistically remove from local list
      // TODO: add DELETE /api/devices/requests/:id backend endpoint
      setRequests(r => r.filter(x => x.id !== req.id));
    } catch {}
    setWorking(null);
  }

  async function renameDevice(device) {
    const name = window.prompt('New device name:', device.nickname || '');
    if (!name || !name.trim() || name === device.nickname) return;
    try {
      await api.patch(`/devices/${device.id}`, { nickname: name.trim() });
      await load();
    } catch (e) { alert(e.message || 'Rename failed'); }
  }

  async function revokeDevice(device) {
    if (!window.confirm(`Revoke access for "${device.nickname}"?\n\nThis immediately blocks the device.`)) return;
    setWorking(device.id);
    await withStepUp(async () => {
      await api.post(`/devices/${device.id}/revoke`);
      await load();
    });
    setWorking(null);
  }

  function daysUntil(dateStr) {
    return Math.ceil((new Date(dateStr) - Date.now()) / 86400000);
  }

  function expiryBadge(device) {
    if (device.revoked) return { label: 'Revoked', bg: 'rgba(239,68,68,.15)', color: 'var(--danger)' };
    const d = daysUntil(device.expires_at);
    if (d < 0)  return { label: 'Expired',     bg: 'rgba(239,68,68,.15)', color: 'var(--danger)' };
    if (d <= 7) return { label: `${d}d left`,  bg: 'rgba(245,158,11,.15)', color: 'var(--warning)' };
    return               { label: `${d}d left`, bg: 'rgba(34,197,94,.1)', color: 'var(--success)' };
  }

  return (
    <div style={{ marginBottom: '1rem' }}>

      {/* ── Pending Requests ─────────────────────────────────────────── */}
      <div className="card" style={{ marginBottom: '.75rem' }}>
        <div style={{ fontWeight: 700, marginBottom: '.75rem' }}>
          📨 Pending Device Requests
          {requests.length > 0 && (
            <span className="badge badge-purple" style={{ marginLeft: '.5rem', fontSize: '.72rem' }}>
              {requests.length}
            </span>
          )}
        </div>

        {loading && <div className="spinner" style={{ margin: '.5rem auto' }} />}

        {!loading && requests.length === 0 && (
          <div style={{ fontSize: '.85rem', color: 'var(--text2)' }}>No pending requests.</div>
        )}

        {requests.map(req => (
          <div key={req.id} style={{
            display: 'flex', alignItems: 'center', gap: '.75rem',
            padding: '.65rem .75rem', marginBottom: '.4rem',
            background: 'var(--surface2)', borderRadius: 'var(--radius-sm)',
          }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 600, fontSize: '.9rem' }}>
                {req.nickname || '(no name)'}
              </div>
              <div style={{ fontSize: '.75rem', color: 'var(--text3)', marginTop: '.1rem' }}>
                {req.requested_by_name && `Requested by ${req.requested_by_name} · `}
                {new Date(req.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
              </div>
            </div>
            <button
              className="btn btn-sm btn-success"
              onClick={() => approveRequest(req)}
              disabled={!!working}
              style={{ flexShrink: 0 }}
            >
              {working === req.id ? '⏳' : '✓ Approve'}
            </button>
            <button
              className="btn btn-sm"
              style={{ flexShrink: 0, background: 'rgba(239,68,68,.12)', color: 'var(--danger)', border: '1px solid rgba(239,68,68,.3)' }}
              onClick={() => rejectRequest(req)}
              disabled={!!working}
            >
              ✕
            </button>
          </div>
        ))}
      </div>

      {/* ── Key display (shown once after approve) ───────────────────── */}
      {newKey && (
        <div style={{
          padding: '1rem', marginBottom: '.75rem',
          background: 'rgba(34,197,94,.08)', border: '1px solid rgba(34,197,94,.3)',
          borderRadius: 'var(--radius-sm)',
        }}>
          <div style={{ fontWeight: 700, color: 'var(--success)', marginBottom: '.4rem' }}>
            ✅ Device approved — key generated
          </div>
          <div style={{ fontSize: '.78rem', color: 'var(--text2)', marginBottom: '.4rem' }}>
            Share this key with the user. It will NOT be shown again.
          </div>
          <div style={{
            fontFamily: 'monospace', fontSize: '.8rem', wordBreak: 'break-all',
            padding: '.5rem', background: 'var(--surface2)', borderRadius: 6,
            border: '1px solid var(--border)', marginBottom: '.5rem',
          }}>
            {newKey.key}
          </div>
          <button
            className="btn btn-sm btn-secondary"
            onClick={() => { navigator.clipboard?.writeText(newKey.key); }}
          >
            📋 Copy Key
          </button>
          <button
            className="btn btn-sm btn-ghost"
            style={{ marginLeft: '.5rem' }}
            onClick={() => setNewKey(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      {/* ── All Devices ──────────────────────────────────────────────── */}
      <div className="card">
        <div style={{ display: 'flex', alignItems: 'center', gap: '.5rem', marginBottom: '.75rem' }}>
          <div style={{ fontWeight: 700, flex: 1 }}>📱 Registered Devices</div>
          <button className="btn btn-sm btn-ghost" onClick={load} style={{ fontSize: '.78rem' }}>↺ Refresh</button>
        </div>

        {loading && <div className="spinner" style={{ margin: '.5rem auto' }} />}

        {!loading && devices.length === 0 && (
          <div style={{ fontSize: '.85rem', color: 'var(--text2)' }}>No registered devices.</div>
        )}

        {(() => {
          // Group devices by user (a device with multiple users appears under each).
          const byUser = new Map(); // userId -> { name, devices:[] }
          for (const d of devices) {
            const users = d.users?.length ? d.users : [{ id: '_none', name: '(unassigned)' }];
            for (const u of users) {
              if (!byUser.has(u.id)) byUser.set(u.id, { name: u.name, devices: [] });
              byUser.get(u.id).devices.push(d);
            }
          }
          return Array.from(byUser.entries()).map(([uid, { name, devices: udevs }]) => (
            <div key={uid} style={{ marginBottom: '.75rem' }}>
              <div style={{ fontSize: '.8rem', fontWeight: 700, color: 'var(--text2)', marginBottom: '.3rem', textTransform: 'uppercase', letterSpacing: '.03em' }}>
                {name}
              </div>
              {udevs.map(device => {
                const badge = expiryBadge(device);
                return (
                  <div key={device.id} style={{
                    display: 'flex', alignItems: 'center', gap: '.5rem',
                    padding: '.55rem .75rem', marginBottom: '.35rem',
                    background: 'var(--surface2)', borderRadius: 'var(--radius-sm)',
                    border: device.revoked ? '1px solid rgba(239,68,68,.25)' : '1px solid var(--border)',
                    opacity: device.revoked ? .65 : 1,
                  }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '.5rem', flexWrap: 'wrap' }}>
                        <span style={{ fontWeight: 600, fontSize: '.88rem' }}>{device.nickname}</span>
                        <span style={{
                          fontSize: '.68rem', padding: '.12rem .4rem', borderRadius: 20, fontWeight: 600,
                          background: badge.bg, color: badge.color,
                        }}>
                          {badge.label}
                        </span>
                      </div>
                      {device.last_seen && (
                        <div style={{ fontSize: '.7rem', color: 'var(--text3)', marginTop: '.15rem' }}>
                          Last seen {new Date(device.last_seen).toLocaleDateString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
                        </div>
                      )}
                    </div>
                    <button
                      className="btn btn-sm btn-ghost"
                      style={{ flexShrink: 0, fontSize: '.72rem' }}
                      onClick={() => renameDevice(device)}
                      disabled={!!working || device.revoked}
                    >
                      ✏️ Rename
                    </button>
                    {!device.revoked && (
                      <button
                        className="btn btn-sm"
                        style={{ flexShrink: 0, background: 'rgba(239,68,68,.12)', color: 'var(--danger)', border: '1px solid rgba(239,68,68,.3)', fontSize: '.72rem' }}
                        onClick={() => revokeDevice(device)}
                        disabled={!!working}
                      >
                        {working === device.id ? '⏳' : 'Revoke'}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          ));
        })()}
      </div>

      {/* ── Step-up modal ─────────────────────────────────────────────── */}
      {showStepUp && (
        <StepUpModal
          onVerified={async () => {
            setShowStepUp(false);
            if (pendingAction) {
              setPendingAction(null);
              try { await pendingAction(); } catch {}
            }
          }}
          onClose={() => { setShowStepUp(false); setPendingAction(null); setWorking(null); }}
        />
      )}
    </div>
  );
}

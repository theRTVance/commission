import React, { useState, useEffect, useCallback, useRef } from 'react';
import { api } from '../../utils/api';

const POLL_MS = 2 * 60 * 1000; // 2 minutes
const BACKEND_POLL_INTERVAL = 3000; // 3s between /api/auth/me checks after restart
const BACKEND_POLL_TIMEOUT  = 30000; // give up after 30s

function pill(color, bg) {
  return {
    display: 'inline-flex', alignItems: 'center', gap: '.25rem',
    padding: '.15rem .45rem', borderRadius: 4,
    fontSize: '.72rem', fontWeight: 600, fontFamily: 'monospace',
    color, background: bg, border: `1px solid ${color}33`,
    whiteSpace: 'nowrap', lineHeight: 1.4,
  };
}

function ServiceBadge({ svc, onRestart, restarting }) {
  if (!svc) return null;

  const skipped  = svc.skipped;
  const healthy  = svc.ok;

  let color, bg, label;
  if (skipped) {
    color = 'var(--text3)'; bg = 'var(--surface2)';
    label = `${svc.label} N/A`;
  } else if (healthy) {
    color = 'var(--success)'; bg = 'rgba(34,197,94,.10)';
    const extra = svc.device ? ` · ${svc.device}` : '';
    const ms    = svc.latency_ms != null ? ` · ${svc.latency_ms}ms` : '';
    label = `${svc.label}${ms}${extra}`;
  } else {
    color = 'var(--danger)'; bg = 'rgba(239,68,68,.10)';
    label = `${svc.label}: ${svc.error || 'down'}`;
  }

  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '.3rem' }}>
      <span style={pill(color, bg)}>{label}</span>
      {onRestart && !skipped && (
        <button
          onClick={onRestart}
          disabled={restarting}
          title={`Restart ${svc.label}`}
          style={{
            background: 'none', border: '1px solid var(--border)', borderRadius: 3,
            cursor: restarting ? 'default' : 'pointer', padding: '.1rem .3rem',
            fontSize: '.68rem', color: 'var(--text2)', lineHeight: 1,
          }}
        >
          {restarting ? '⏳' : '↺'}
        </button>
      )}
    </span>
  );
}

export default function HealthChecker() {
  const [health,   setHealth]   = useState(null);
  const [checking, setChecking] = useState(false);
  const [fetchErr, setFetchErr] = useState(null);

  // Per-service restart state
  const [restartingTts,      setRestartingTts]      = useState(false);
  const [restartingTtsTurbo, setRestartingTtsTurbo] = useState(false);
  const [restartingBackend,  setRestartingBackend]  = useState(false);
  const [restartMsg,         setRestartMsg]          = useState(null);

  const mountedRef = useRef(true);
  useEffect(() => { return () => { mountedRef.current = false; }; }, []);

  const runCheck = useCallback(async () => {
    if (!mountedRef.current) return;
    setChecking(true);
    try {
      const data = await api.get('/admin/health');
      if (!mountedRef.current) return;
      setHealth(data);
      setFetchErr(null);

      // Log to LogViewer via console interception in useAdminLogger
      const s = data.services;
      if (data.ok) {
        const parts = [
          `API ok`,
          `DB ${s.db.ok ? 'ok' : 'ERR'} (${s.db.latency_ms}ms)`,
          s.tts.skipped
            ? 'TTS skipped'
            : `TTS ${s.tts.ok ? 'ok' : 'ERR'} (${s.tts.latency_ms}ms${s.tts.device ? ', ' + s.tts.device : ''})`,
        ];
        console.log(`[HealthCheck] All healthy — ${parts.join(' | ')}`);
      } else {
        const failed = Object.values(s)
          .filter(sv => !sv.ok && !sv.skipped)
          .map(sv => `${sv.label}: ${sv.error || 'down'}`);
        console.warn(`[HealthCheck] Degraded — ${failed.join(' | ')}`);
      }
    } catch (e) {
      if (!mountedRef.current) return;
      setFetchErr(e.message);
      console.error(`[HealthCheck] Check failed: ${e.message}`);
    }
    if (mountedRef.current) setChecking(false);
  }, []);

  useEffect(() => {
    runCheck();
    const id = setInterval(runCheck, POLL_MS);
    return () => clearInterval(id);
  }, [runCheck]);

  // ── Restart Chatterbox ────────────────────────────────────────────────────────
  async function restartTts() {
    setRestartingTts(true);
    setRestartMsg(null);
    try {
      await api.post('/admin/restart-service', { service: 'choreboard-chatterbox' });
      setRestartMsg('Chatterbox restarting…');
      console.log('[HealthCheck] Chatterbox restart triggered — re-checking in 5s');
      setTimeout(() => { if (mountedRef.current) runCheck(); }, 5000);
    } catch (e) {
      setRestartMsg(`Restart failed: ${e.message}`);
      console.error(`[HealthCheck] Chatterbox restart failed: ${e.message}`);
    }
    setRestartingTts(false);
  }

  async function restartTtsTurbo() {
    setRestartingTtsTurbo(true);
    setRestartMsg(null);
    try {
      await api.post('/admin/restart-service', { service: 'choreboard-chatterbox-turbo' });
      setRestartMsg('Chatterbox Turbo restarting…');
      console.log('[HealthCheck] Chatterbox Turbo restart triggered — re-checking in 5s');
      setTimeout(() => { if (mountedRef.current) runCheck(); }, 5000);
    } catch (e) {
      setRestartMsg(`Restart failed: ${e.message}`);
      console.error(`[HealthCheck] Chatterbox Turbo restart failed: ${e.message}`);
    }
    setRestartingTtsTurbo(false);
  }

  // ── Restart Backend ───────────────────────────────────────────────────────────
  async function restartBackend() {
    setRestartingBackend(true);
    setRestartMsg('Backend restarting in 2s…');
    console.warn('[HealthCheck] Backend self-restart triggered — polling for recovery');
    try {
      await api.post('/admin/restart-backend', {});
    } catch {
      // Expected — backend may die before responding
    }

    // Poll /api/auth/me until it responds (backend is back)
    const deadline = Date.now() + BACKEND_POLL_TIMEOUT;
    const poll = async () => {
      if (!mountedRef.current) return;
      if (Date.now() > deadline) {
        setRestartMsg('Backend did not come back within 30s — check server logs');
        console.error('[HealthCheck] Backend recovery timeout');
        setRestartingBackend(false);
        return;
      }
      try {
        await fetch('/api/auth/me', { credentials: 'include' });
        // Any response means backend is up
        setRestartMsg(null);
        console.log('[HealthCheck] Backend recovered — running health check');
        setRestartingBackend(false);
        runCheck();
      } catch {
        setTimeout(poll, BACKEND_POLL_INTERVAL);
      }
    };
    setTimeout(poll, 2500); // give systemd 2.5s head start
  }

  const svcs = health?.services;
  const ts   = health?.ts
    ? new Date(health.ts).toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : null;

  return (
    <div className="card" style={{ marginBottom: '1rem' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '.5rem', flexWrap: 'wrap' }}>

        {/* Service badges */}
        {svcs ? (
          <>
            <ServiceBadge svc={svcs.api} />
            <ServiceBadge
              svc={svcs.db}
            />
            <ServiceBadge
              svc={svcs.tts}
              onRestart={restartTts}
              restarting={restartingTts}
            />
            <ServiceBadge
              svc={svcs.tts_turbo}
              onRestart={restartTtsTurbo}
              restarting={restartingTtsTurbo}
            />
          </>
        ) : fetchErr ? (
          <span style={pill('var(--danger)', 'rgba(239,68,68,.10)')}>check failed: {fetchErr}</span>
        ) : (
          <span style={{ fontSize: '.72rem', color: 'var(--text3)', fontFamily: 'monospace' }}>checking…</span>
        )}

        {/* Restart message */}
        {restartMsg && (
          <span style={{ fontSize: '.72rem', color: 'var(--warning)', fontFamily: 'monospace' }}>{restartMsg}</span>
        )}

        <div style={{ flex: 1 }} />

        {/* Last checked time */}
        {ts && (
          <span style={{ fontSize: '.68rem', color: 'var(--text3)', fontFamily: 'monospace' }}>
            {checking ? 'checking…' : `checked ${ts}`}
          </span>
        )}

        {/* Manual check + backend restart */}
        <button
          className="btn btn-sm btn-secondary"
          style={{ fontSize: '.72rem', padding: '.2rem .55rem' }}
          onClick={runCheck}
          disabled={checking || restartingBackend}
        >
          {checking ? '⏳' : '↺ Check'}
        </button>
        <button
          className="btn btn-sm btn-secondary"
          style={{ fontSize: '.72rem', padding: '.2rem .55rem', color: 'var(--danger)' }}
          onClick={restartBackend}
          disabled={restartingBackend || checking}
          title="Restart choreboard-backend service"
        >
          {restartingBackend ? '⏳ Restarting…' : '↺ Backend'}
        </button>
      </div>
    </div>
  );
}

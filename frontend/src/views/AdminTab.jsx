import React, { useState, useCallback, useEffect } from 'react';
import { api } from '../utils/api';
import { useAdminLogger } from '../hooks/useAdminLogger';
import TimeOverride from '../components/admin/TimeOverride';
import LogViewer from '../components/admin/LogViewer';
import DeviceManager from '../components/admin/DeviceManager';
import HealthChecker from '../components/admin/HealthChecker';
import AuditionPlayer from '../components/admin/AuditionPlayer';

// ── Version / uptime header ───────────────────────────────────────────────────

function fmtVersion(v = '') {
  const [maj, min, patch] = v.split('.');
  if (!patch) return v;
  return `${maj}.${min}.${String(patch).padStart(3, '0')}`;
}

function fmtUptime(secs) {
  if (secs == null) return '—';
  if (secs < 60)   return `${secs}s`;
  const m = Math.floor(secs / 60);
  if (m < 60)      return `${m}m ${secs % 60}s`;
  const h = Math.floor(m / 60);
  if (h < 24)      return `${h}h ${m % 60}m`;
  const d = Math.floor(h / 24);
  return `${d}d ${h % 24}h`;
}

function VersionUptime() {
  const [uptime, setUptime] = useState(null);
  const [err, setErr]       = useState(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const r = await api.get('/admin/uptime');
        if (!cancelled) { setUptime(r); setErr(null); }
      } catch (e) {
        if (!cancelled) setErr(e.message || 'failed');
      }
    }
    load();
    const id = setInterval(load, 30_000);
    return () => { cancelled = true; clearInterval(id); };
  }, []);

  const justRestarted = uptime && uptime.uptime_seconds < 300;

  return (
    <div className="card" style={{ marginBottom: '1rem', display: 'flex', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
      <div>
        <div style={{ fontSize: '.72rem', color: 'var(--text3)', textTransform: 'uppercase', letterSpacing: '.05em' }}>Version</div>
        <div style={{ fontWeight: 700 }}>v{fmtVersion(__APP_VERSION__)}</div>
      </div>
      <div>
        <div style={{ fontSize: '.72rem', color: 'var(--text3)', textTransform: 'uppercase', letterSpacing: '.05em' }}>Backend Uptime</div>
        <div style={{ fontWeight: 700, color: justRestarted ? 'var(--danger)' : 'var(--success)' }}>
          {err ? '⚠️ ' + err : uptime ? fmtUptime(uptime.uptime_seconds) : '…'}
          {justRestarted && ' ⚠️'}
        </div>
      </div>
      {uptime && (
        <div style={{ fontSize: '.75rem', color: 'var(--text3)', marginLeft: 'auto' }}>
          pid {uptime.pid} · started {new Date(uptime.started_at).toLocaleString([], { month:'short', day:'numeric', hour:'2-digit', minute:'2-digit' })}
        </div>
      )}
    </div>
  );
}

// ── Job trigger buttons ───────────────────────────────────────────────────────

const JOBS = [
  { id: 'overdue',   icon: '⏰', label: 'Run Overdue Check'  },
  { id: 'payment',   icon: '💰', label: 'Run Payment Job'    },
  { id: 'repeat',    icon: '🔁', label: 'Run Repeat Spawner' },
  { id: 'reminders',    icon: '🔔', label: 'Run Reminders'       },
  { id: 'tts_precache', icon: '🎙️', label: 'Re-cache All Audio'  },
  { id: 'statement', icon: '📄', label: 'Run Statement Job'  },
  { id: 'archive',   icon: '🗄️',  label: 'Run Archive Job'   },
];

function JobTriggers() {
  const [working, setWorking] = useState(null);
  const [results, setResults] = useState([]);

  async function trigger(jobId) {
    setWorking(jobId);
    try {
      const res = await api.post('/admin/trigger-job', { job: jobId });
      setResults(r => [{ ts: new Date().toISOString(), ok: true, job: jobId, result: res.result }, ...r].slice(0, 20));
    } catch (e) {
      setResults(r => [{ ts: new Date().toISOString(), ok: false, job: jobId, result: e.message }, ...r].slice(0, 20));
    }
    setWorking(null);
  }

  return (
    <div className="card" style={{ marginBottom: '1rem' }}>
      <div style={{ fontWeight: 700, marginBottom: '.75rem' }}>🚀 Manual Cron Triggers</div>
      <div style={{ display: 'flex', gap: '.5rem', flexWrap: 'wrap', marginBottom: '.75rem' }}>
        {JOBS.map(job => (
          <button
            key={job.id}
            className="btn btn-sm btn-secondary"
            onClick={() => trigger(job.id)}
            disabled={!!working}
            style={{ flexShrink: 0 }}
          >
            {working === job.id ? '⏳' : job.icon} {job.label}
          </button>
        ))}
      </div>
      {results.length > 0 && (
        <div style={{ fontSize: '.75rem', lineHeight: 1.7, maxHeight: 120, overflowY: 'auto' }}>
          {results.map((r, i) => (
            <div key={i} style={{ color: r.ok ? 'var(--success)' : 'var(--danger)' }}>
              <span style={{ color: 'var(--text3)', marginRight: '.4rem' }}>
                {new Date(r.ts).toLocaleTimeString()}
              </span>
              {r.ok ? '✅' : '❌'} <strong>{r.job}</strong>: {r.result}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Custom toggle row (native checkboxes unreliable on mobile/PWA) ────────────
function SeedToggle({ checked, label, onToggle }) {
  return (
    <div
      onClick={onToggle}
      style={{
        display: 'flex', alignItems: 'center', gap: '.6rem',
        padding: '.35rem .25rem', cursor: 'pointer', userSelect: 'none',
        fontSize: '.9rem',
      }}
    >
      <span style={{
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        width: '1.4rem', height: '1.4rem', flexShrink: 0,
        border: '2px solid', borderRadius: 4,
        borderColor: checked ? 'var(--accent)' : 'var(--border)',
        background: checked ? 'var(--accent)' : 'transparent',
        color: '#fff', fontSize: '1rem', lineHeight: 1,
        transition: 'background .15s, border-color .15s',
      }}>
        {checked ? '✓' : ''}
      </span>
      {label}
    </div>
  );
}

// ── Developer test data tools (moved from BankTab) ────────────────────────────

function DevTools() {
  const [open, setOpen]           = useState(true);
  const [working, setWorking]     = useState(false);
  const [result, setResult]       = useState(null);
  const [showSeed, setShowSeed]   = useState(false);
  const [seedChildId, setSeedChildId] = useState('');
  const [family, setFamily]       = useState([]);
  const [seedOpts, setSeedOpts]   = useState({
    assigned: true, submitted: true, approved: true, paid: true,
    expenses: true, punishments: true,
    aged91: false, aged181: false,
  });

  const now = new Date();
  const [stmtUserId, setStmtUserId] = useState('');
  const [stmtYear,   setStmtYear]   = useState(now.getFullYear());
  const [stmtMonth,  setStmtMonth]  = useState(now.getMonth() + 1);

  const loadFamily = useCallback(async () => {
    try {
      const f = await api.get('/banking/family');
      setFamily(f || []);
    } catch {}
  }, []);

  useEffect(() => { loadFamily(); }, [loadFamily]);

  function handleOpen() {
    setOpen(o => !o);
    setResult(null);
  }

  async function simulatePayday() {
    setWorking(true); setResult(null);
    try {
      const r = await api.post('/admin/simulate-payday');
      setResult({ ok: true, type: 'payday', ...r });
      loadFamily();
    } catch (e) { setResult({ ok: false, error: e.message }); }
    setWorking(false);
  }

  async function deleteTestData() {
    if (!window.confirm('Delete ALL records prefixed "TEST:" from chores and banking?\n\nThis cannot be undone.')) return;
    setWorking(true); setResult(null);
    try {
      const r = await api.delete('/admin/test-data');
      setResult({ ok: true, type: 'delete', ...r });
      loadFamily();
    } catch (e) { setResult({ ok: false, error: e.message }); }
    setWorking(false);
  }

  async function runArchiveJob() {
    setWorking(true); setResult(null);
    try {
      const r = await api.post('/admin/run-archive', {});
      setResult({ ok: true, type: 'archive', ...r });
    } catch (e) { setResult({ ok: false, error: e.message }); }
    setWorking(false);
  }

  async function generateStatement() {
    const uid = stmtUserId || (family[0]?.id);
    if (!uid) { setResult({ ok: false, error: 'Select a user first (still loading?)' }); return; }
    setWorking(true); setResult(null);
    try {
      const r = await api.post('/admin/generate-statement', {
        userId: parseInt(uid), year: stmtYear, month: stmtMonth,
      });
      const pdfUrl = `/api/banking/statements/${uid}/${stmtYear}/${stmtMonth}`;
      setResult({ ok: true, type: 'statement', pdfUrl, ...r });
      // Don't use window.open (blocked as popup after async) — show a link instead
    } catch (e) { setResult({ ok: false, error: e.message }); }
    setWorking(false);
  }

  async function seedTestData() {
    if (!Object.values(seedOpts).some(Boolean)) return;
    setWorking(true); setResult(null);
    try {
      const body = { ...seedOpts };
      if (seedChildId) body.childId = parseInt(seedChildId);
      const r = await api.post('/admin/seed-test-data', body);
      setResult({ ok: true, type: 'seed', ...r });
      setShowSeed(false);
      loadFamily();
    } catch (e) { setResult({ ok: false, error: e.message }); }
    setWorking(false);
  }

  return (
    <div style={{ marginBottom: '1rem' }}>
      <button
        className="btn btn-ghost btn-sm"
        style={{ color: 'var(--text3)', fontSize: '.9rem', width: '100%', justifyContent: 'flex-start' }}
        onClick={handleOpen}
      >
        {open ? '▾' : '▸'} 🔧 Test Data Tools
      </button>

      {open && (
        <div className="card" style={{ marginTop: '.5rem', border: '1px dashed rgba(239,68,68,.4)', background: 'rgba(239,68,68,.05)' }}>
          <div style={{ fontWeight: 600, marginBottom: '.5rem', color: 'var(--danger)', fontSize: '.95rem' }}>
            ⚠️ Test Data Utilities
          </div>

          {/* Row 1 */}
          <div style={{ display: 'flex', gap: '.5rem', marginBottom: '.4rem', flexWrap: 'wrap' }}>
            <button className="btn btn-sm btn-success" style={{ flex: 1 }} onClick={simulatePayday} disabled={working}>
              {working && result === null ? '⏳ Paying…' : '💰 Simulate Payday'}
            </button>
            <button className="btn btn-sm btn-secondary" style={{ flex: 1 }} onClick={runArchiveJob} disabled={working}>
              ⏰ Run Archive Job
            </button>
          </div>

          {/* Export */}
          <div style={{ display: 'flex', gap: '.5rem', marginBottom: '.4rem', flexWrap: 'wrap' }}>
            <button className="btn btn-sm btn-secondary" style={{ flex: 1 }} onClick={() => { window.location.href = '/api/admin/export?format=json'; }}>
              📥 Export JSON
            </button>
            <button className="btn btn-sm btn-secondary" style={{ flex: 1 }} onClick={() => { window.location.href = '/api/admin/export?format=csv'; }}>
              📥 Export CSV
            </button>
          </div>

          {/* Row 2 */}
          <div style={{ display: 'flex', gap: '.5rem', marginBottom: '.5rem', flexWrap: 'wrap' }}>
            <button className="btn btn-sm btn-secondary" style={{ flex: 1 }} onClick={() => { setShowSeed(o => !o); setResult(null); }} disabled={working}>
              {showSeed ? '✕ Cancel' : '➕ Add TEST Data'}
            </button>
            <button
              className="btn btn-sm"
              style={{ flex: 1, background: 'rgba(239,68,68,.15)', color: 'var(--danger)', border: '1px solid rgba(239,68,68,.4)' }}
              onClick={deleteTestData} disabled={working}
            >
              {working && result === null ? '⏳ Deleting…' : '🗑️ Delete TEST Data'}
            </button>
          </div>

          {/* Statement generator */}
          <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '.6rem .75rem', marginBottom: '.5rem', background: 'var(--surface2)' }}>
            <div style={{ fontWeight: 600, fontSize: '.9rem', marginBottom: '.4rem' }}>📄 Generate Statement PDF</div>
            <div style={{ display: 'flex', gap: '.4rem', flexWrap: 'wrap', alignItems: 'center' }}>
              <select className="form-input" style={{ flex: 2, fontSize: '.9rem', padding: '.3rem .5rem', minWidth: 100 }} value={stmtUserId} onChange={e => setStmtUserId(e.target.value)}>
                {family.map(k => <option key={k.id} value={k.id}>{k.name}</option>)}
              </select>
              <select className="form-input" style={{ flex: 1, fontSize: '.9rem', padding: '.3rem .5rem', minWidth: 70 }} value={stmtMonth} onChange={e => setStmtMonth(parseInt(e.target.value))}>
                {['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'].map((m, i) => (
                  <option key={i+1} value={i+1}>{m}</option>
                ))}
              </select>
              <input className="form-input" type="number" style={{ flex: 1, fontSize: '.9rem', padding: '.3rem .5rem', minWidth: 70 }} value={stmtYear} onChange={e => setStmtYear(parseInt(e.target.value))} />
              <button className="btn btn-sm btn-secondary" onClick={generateStatement} disabled={working} style={{ flexShrink: 0 }}>
                {working && result?.type === 'statement' ? '⏳…' : '📄 Generate'}
              </button>
            </div>
          </div>

          {/* Seed panel */}
          {showSeed && (
            <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '.75rem', marginBottom: '.5rem', background: 'var(--surface2)' }}>
              <div style={{ fontWeight: 600, fontSize: '.95rem', marginBottom: '.5rem' }}>Select what to create:</div>
              {family.length > 1 && (
                <div style={{ marginBottom: '.5rem' }}>
                  <label style={{ fontSize: '.9rem', color: 'var(--text2)', display: 'block', marginBottom: '.2rem' }}>For child:</label>
                  <select className="form-input" style={{ fontSize: '.9rem', padding: '.3rem .5rem' }} value={seedChildId} onChange={e => setSeedChildId(e.target.value)}>
                    <option value="">First child (default)</option>
                    {family.map(k => <option key={k.id} value={k.id}>{k.name}</option>)}
                  </select>
                </div>
              )}
              <div style={{ fontSize: '.9rem', color: 'var(--text2)', fontWeight: 600, marginBottom: '.3rem' }}>Chores (5 each):</div>
              {[
                { key: 'assigned',  label: 'Assigned — waiting to be done' },
                { key: 'submitted', label: 'Submitted — waiting for approval' },
                { key: 'approved',  label: 'Approved — pending payment (pays out with Simulate Payday)' },
                { key: 'paid',      label: 'Paid — completed + earnings transaction' },
              ].map(({ key, label }) => (
                <SeedToggle key={key} checked={seedOpts[key]} label={label} onToggle={() => setSeedOpts(o => ({ ...o, [key]: !o[key] }))} />
              ))}
              <div style={{ fontSize: '.9rem', color: 'var(--text2)', fontWeight: 600, marginTop: '.5rem', marginBottom: '.3rem' }}>Banking (5 each: 3 pending, 2 approved):</div>
              {[
                { key: 'expenses',    label: 'Expenses' },
                { key: 'punishments', label: 'Punishments (with dispute window)' },
              ].map(({ key, label }) => (
                <SeedToggle key={key} checked={seedOpts[key]} label={label} onToggle={() => setSeedOpts(o => ({ ...o, [key]: !o[key] }))} />
              ))}
              <div style={{ fontSize: '.9rem', color: 'var(--warning)', fontWeight: 600, marginTop: '.6rem', marginBottom: '.3rem' }}>⏰ Aged archived data (for testing storage/purge):</div>
              {[
                { key: 'aged91',  label: '91-day-old records — shows in "beyond 90 days" bucket' },
                { key: 'aged181', label: '181-day-old records — shows in "beyond 180 days" bucket' },
              ].map(({ key, label }) => (
                <SeedToggle key={key} checked={seedOpts[key]} label={label} onToggle={() => setSeedOpts(o => ({ ...o, [key]: !o[key] }))} />
              ))}
              <button className="btn btn-sm btn-primary" style={{ width: '100%', marginTop: '.75rem', fontSize: '.95rem' }} onClick={seedTestData} disabled={working || !Object.values(seedOpts).some(Boolean)}>
                {working ? '⏳ Seeding…' : '➕ Create Selected'}
              </button>
            </div>
          )}

          {/* Results */}
          {result && result.ok && result.type === 'payday' && (
            <div style={{ marginTop: '.4rem', fontSize: '.88rem', color: 'var(--success)' }}>
              💰 Paid {result.paid} chore{result.paid !== 1 ? 's' : ''}, closed {result.closed ?? 0} unpaid
              {result.paid === 0 && result.closed === 0 ? ' — no approved chores found' : ''}
            </div>
          )}
          {result && result.ok && result.type === 'statement' && (
            <div style={{ marginTop: '.4rem', fontSize: '.88rem', color: 'var(--success)' }}>
              ✅ Statement generated —{' '}
              <a href={result.pdfUrl} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--accent)', fontWeight: 600 }}>
                Open PDF ↗
              </a>
            </div>
          )}
          {result && result.ok && result.type === 'archive' && (
            <div style={{ marginTop: '.4rem', fontSize: '.88rem', color: 'var(--success)' }}>
              ⏰ Archive job ran — {result.archived} transaction{result.archived !== 1 ? 's' : ''} archived
            </div>
          )}
          {result && result.ok && result.type === 'seed' && (
            <div style={{ marginTop: '.4rem', fontSize: '.88rem', color: 'var(--success)', lineHeight: 1.5 }}>
              ✅ Seeded for {result.child} —
              {result.counts.assigned > 0 && ` ${result.counts.assigned} assigned`}
              {result.counts.submitted > 0 && ` ${result.counts.submitted} submitted`}
              {result.counts.approved > 0 && ` ${result.counts.approved} approved`}
              {result.counts.paid > 0 && ` ${result.counts.paid} paid`}
              {result.counts.expenses > 0 && ` ${result.counts.expenses} expenses`}
              {result.counts.punishments > 0 && ` ${result.counts.punishments} punishments`}
              {result.counts.aged91 > 0 && ` ${result.counts.aged91} aged-91d`}
              {result.counts.aged181 > 0 && ` ${result.counts.aged181} aged-181d`}
            </div>
          )}
          {result && result.ok && result.type === 'delete' && (
            <div style={{ marginTop: '.4rem', fontSize: '.78rem', color: 'var(--success)', lineHeight: 1.5 }}>
              ✅ Deleted — chores: {result.deleted.chores}, transactions: {result.deleted.transactions}
              {result.balancesRecalculated.length > 0 && ` · recalculated: ${result.balancesRecalculated.join(', ')}`}
            </div>
          )}
          {result && !result.ok && (
            <div style={{ marginTop: '.4rem', fontSize: '.88rem', color: 'var(--danger)' }}>❌ {result.error}</div>
          )}
        </div>
      )}
    </div>
  );
}

// ── TTS model toggle + audition ───────────────────────────────────────────────

function TtsModelCard() {
  const [model,       setModel]       = useState(null);   // null = loading
  const [switching,   setSwitching]   = useState(false);
  const [showAudition, setShowAudition] = useState(false);

  useEffect(() => {
    api.get('/admin/tts-model').then(r => setModel(r.model)).catch(() => setModel('standard'));
  }, []);

  async function switchModel(next) {
    if (next === model || switching) return;
    setSwitching(true);
    try {
      await api.put('/admin/tts-model', { model: next });
      setModel(next);
    } catch (e) {
      console.error('[TtsModelCard] switch failed:', e.message);
    }
    setSwitching(false);
  }

  const btnBase = { flex: 1, padding: '.35rem .6rem', fontSize: '.8rem', fontWeight: 600, borderRadius: 6, border: '1px solid var(--border)', cursor: 'pointer', transition: 'all .15s' };
  const active  = { ...btnBase, background: 'var(--accent)', color: '#fff', border: '1px solid var(--accent)' };
  const inactive = { ...btnBase, background: 'var(--surface2)', color: 'var(--text2)' };

  return (
    <div className="card" style={{ marginBottom: '1rem' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '.75rem', flexWrap: 'wrap' }}>
        <span style={{ fontWeight: 700, fontSize: '.9rem' }}>🎙️ TTS Model</span>

        <div style={{ display: 'flex', gap: '.4rem', flex: 1, minWidth: 200 }}>
          <button style={model === 'standard' ? active : inactive} onClick={() => switchModel('standard')} disabled={switching || model === null}>
            {switching && model !== 'standard' ? '⏳' : ''} Standard (3GB)
          </button>
          <button style={model === 'turbo' ? active : inactive} onClick={() => switchModel('turbo')} disabled={switching || model === null}>
            {switching && model !== 'turbo' ? '⏳' : ''} Turbo (1.5GB)
          </button>
        </div>

        <button
          className="btn btn-sm btn-ghost"
          style={{ fontSize: '.78rem', color: 'var(--text3)' }}
          onClick={() => setShowAudition(o => !o)}
        >
          {showAudition ? '▾' : '▸'} Audition
        </button>
      </div>

      {showAudition && (
        <div style={{ marginTop: '.75rem', borderTop: '1px solid var(--border)', paddingTop: '.75rem' }}>
          <AuditionPlayer />
        </div>
      )}
    </div>
  );
}

// ── AdminTab ─────────────────────────────────────────────────────────────────

export default function AdminTab() {
  const devMode = localStorage.getItem('commission-dev-mode') === 'true';
  const { entries, clear } = useAdminLogger(devMode);
  const [showLog, setShowLog] = useState(false);

  return (
    <div className="page-content" style={{ display: 'flex', flexDirection: 'column' }}>
      <h2 style={{ marginBottom: '1.5rem' }}>🛠️ Admin Panel</h2>

      <div style={{ flexShrink: 0 }}>
        <VersionUptime />
        <HealthChecker />
        <TtsModelCard />
        <DeviceManager />
        <TimeOverride />
        <JobTriggers />
        <DevTools />
      </div>

      {/* Log viewer — minHeight when expanded so it fills the screen; page scrolls
          past it using page-content's padding-bottom (no height:100% trap). */}
      <div className="card" style={{ display: 'flex', flexDirection: 'column', minHeight: showLog ? 'calc(100dvh - 300px)' : 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '.5rem', marginBottom: '.5rem' }}>
          <div style={{ fontWeight: 700 }}>📋 Verbose Log</div>
          <span className="badge badge-purple" style={{ fontSize: '.72rem' }}>{entries.length}</span>
          <div style={{ flex: 1 }} />
          <button
            className="btn btn-sm btn-secondary"
            style={{ fontSize: '.75rem' }}
            onClick={() => setShowLog(o => !o)}
          >
            {showLog ? '⬆️ Collapse' : '⬇️ Expand'}
          </button>
        </div>
        {showLog ? (
          <div style={{ flex: 1, minHeight: 300 }}>
            <LogViewer entries={entries} onClear={clear} />
          </div>
        ) : (
          <div style={{ fontSize: '.78rem', color: 'var(--text2)' }}>
            {entries.length === 0
              ? 'No log entries yet — interact with the app to see them.'
              : `${entries.length} entries captured — click Expand to view.`
            }
          </div>
        )}
      </div>
    </div>
  );
}

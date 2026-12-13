import CharacterStudio from '../components/characters/CharacterStudio';
import React, { useState, useEffect, useCallback } from 'react';
import { api, nextPayoutDate } from '../utils/api';
import { useAuth } from '../hooks/useAuth.jsx';
import { usePush } from '../hooks/usePush';
import PredefinedChoresManager from '../components/admin/PredefinedChoresManager';
import WebAuthnSetup from '../components/admin/WebAuthnSetup';
import { getDeviceFingerprint } from '../utils/fingerprint';

const FONTS = [
  { id: 'default',   label: 'Default',      family: "'Segoe UI', system-ui, -apple-system, sans-serif",   preview: 'System font — clean and familiar' },
  { id: 'dyslexic',  label: 'OpenDyslexic', family: "'OpenDyslexic', 'Comic Sans MS', Arial, sans-serif", preview: 'Designed for readers with dyslexia' },
  { id: 'comicsans', label: 'Comic Sans',   family: "'Comic Sans MS', 'Comic Sans', cursive",             preview: 'Widely recommended for dyslexia' },
  { id: 'arial',     label: 'Arial',        family: 'Arial, Helvetica, sans-serif',                       preview: 'Plain, evenly-spaced, easy to read' },
];

const DAYS = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];

export function applyFont(fontId) {
  const font = FONTS.find(f => f.id === fontId) || FONTS[0];
  // Font is self-hosted via @font-face in global.css — no CDN loading needed
  document.documentElement.style.setProperty('--font', font.family);
  document.body.style.letterSpacing = fontId === 'default' ? '' : '0.04em';
  document.body.style.lineHeight    = fontId === 'default' ? '' : '1.85';
  localStorage.setItem('commission-font', fontId);
}

export function restoreFontPreference() {
  const saved = localStorage.getItem('commission-font');
  if (saved && saved !== 'default') applyFont(saved);
}

function fmtBytes(bytes) {
  if (bytes === 0) return '0 B';
  const k = 1024, sizes = ['B','KB','MB','GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

function NotificationsSection() {
  const { permission, subscribed, supported, enable, unsubscribe, sendTest, testResult } = usePush();
  const [enabling, setEnabling] = useState(false);
  const [enableError, setEnableError] = useState('');
  const [unsubbing, setUnsubbing] = useState(false);
  const [unsubResult, setUnsubResult] = useState(null);

  async function handleEnable() {
    setEnabling(true);
    setEnableError('');
    const result = await enable();
    if (result && result.error) setEnableError(result.error);
    setEnabling(false);
  }

  async function handleUnsubscribe() {
    if (!window.confirm('Remove push notifications from this device?\n\nYou can re-enable them at any time.')) return;
    setUnsubbing(true);
    setUnsubResult(null);
    const result = await unsubscribe();
    setUnsubResult(result);
    setUnsubbing(false);
  }

  const statusColor = !supported ? 'var(--text3)'
    : permission === 'granted' && subscribed ? 'var(--success)'
    : permission === 'denied' ? 'var(--danger)'
    : 'var(--warning)';

  const statusLabel = !supported ? 'Not supported in this browser'
    : permission === 'granted' && subscribed ? '✅ Active — push notifications enabled'
    : permission === 'granted' && !subscribed ? '⚠️ Permission granted but not subscribed'
    : permission === 'denied' ? '🚫 Blocked — allow notifications in browser settings'
    : '⚪ Not enabled — tap Enable to turn on';

  return (
    <div className="card" style={{ marginBottom: '1rem' }}>
      <div style={{ fontWeight: 700, marginBottom: '.25rem' }}>🔔 Push Notifications</div>
      <div style={{ fontSize: '.82rem', color: statusColor, marginBottom: '.75rem', fontWeight: 600 }}>
        {statusLabel}
      </div>

      {!supported && (
        <div style={{ fontSize: '.8rem', color: 'var(--text2)', marginBottom: '.75rem' }}>
          Push notifications require a browser that supports Service Workers (Chrome, Edge, Firefox, Safari 16.4+).
          <br /><strong>HTTPS is required</strong> — notifications won't work over plain HTTP on a local IP.
        </div>
      )}

      {supported && permission === 'denied' && (
        <div style={{ fontSize: '.8rem', color: 'var(--text2)', marginBottom: '.75rem' }}>
          Notifications are blocked. To re-enable: click the lock/info icon in the browser address bar
          → Site Settings → Notifications → Allow. Then tap Enable below.
        </div>
      )}

      {supported && permission !== 'denied' && !subscribed && (
        <button
          className="btn btn-primary btn-sm"
          onClick={handleEnable}
          disabled={enabling}
          style={{ marginBottom: '.5rem' }}
        >
          {enabling ? 'Enabling…' : 'Enable Notifications'}
        </button>
      )}

      {enableError && (
        <div style={{ fontSize: '.78rem', color: 'var(--danger)', marginBottom: '.5rem' }}>
          ❌ {enableError}
          {enableError.includes('HTTP') || enableError.includes('subscribe') ? (
            <span> — This app requires HTTPS for push notifications. See install/nginx.conf for SSL setup.</span>
          ) : null}
        </div>
      )}

      {supported && permission === 'granted' && subscribed && (
        <>
          <div style={{ display: 'flex', gap: '.5rem', flexWrap: 'wrap', marginBottom: '.5rem' }}>
            <button className="btn btn-secondary btn-sm" onClick={sendTest}>
              Send Test Notification
            </button>
            <button
              className="btn btn-sm"
              style={{ background: 'rgba(239,68,68,.1)', color: 'var(--danger)', border: '1px solid rgba(239,68,68,.3)' }}
              onClick={handleUnsubscribe}
              disabled={unsubbing}
            >
              {unsubbing ? '⏳ Removing…' : '🔕 Remove this device'}
            </button>
          </div>
          {testResult && testResult.ok && (
            <div style={{ fontSize: '.78rem', color: 'var(--success)', marginBottom: '.25rem' }}>
              ✅ Test sent to {testResult.sent} device(s) — check your notifications
            </div>
          )}
          {testResult && !testResult.ok && (
            <div style={{ fontSize: '.78rem', color: 'var(--danger)', marginBottom: '.25rem' }}>
              ❌ {testResult.error}
            </div>
          )}
          {unsubResult && unsubResult.ok && (
            <div style={{ fontSize: '.78rem', color: 'var(--success)' }}>
              ✅ This device removed — notifications disabled here
            </div>
          )}
          {unsubResult && unsubResult.error && (
            <div style={{ fontSize: '.78rem', color: 'var(--danger)' }}>
              ❌ {unsubResult.error}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function StorageSection() {
  const [stats, setStats]     = useState(null);
  const [loading, setLoading] = useState(false);
  const [working, setWorking] = useState(null); // '90' | '180'
  const [result, setResult]   = useState(null);

  const loadStats = useCallback(async () => {
    setLoading(true);
    try { setStats(await api.get('/admin/storage-stats')); } catch { }
    setLoading(false);
  }, []);

  useEffect(() => { loadStats(); }, [loadStats]);

  async function purge(days) {
    if (!window.confirm(
      `Permanently delete archived transaction records and chore images older than ${days} days?\n\nPDF statements are kept. This cannot be undone.`
    )) return;
    setWorking(String(days));
    setResult(null);
    try {
      const r = await api.delete(`/admin/purge-old-data/${days}`);
      setResult({ ok: true, days, ...r });
      loadStats();
    } catch (e) {
      setResult({ ok: false, error: e.message });
    }
    setWorking(null);
  }

  return (
    <div className="card" style={{ marginBottom: '1rem' }}>
      <div style={{ fontWeight: 700, marginBottom: '.25rem' }}>🗄️ Storage Usage</div>
      <div style={{ fontSize: '.85rem', color: 'var(--text2)', marginBottom: '.75rem' }}>
        PDF statements are always kept. Purging removes archived transaction records and chore photos beyond the selected age.
      </div>

      {loading && <div className="spinner" style={{ margin: '.5rem auto' }} />}

      {stats && (
        <>
          {/* Totals row */}
          <div className="grid-stats">
            {[
              { label: 'Chore Images', bytes: stats.uploads.bytes },
              { label: 'Archives',     bytes: stats.archives.bytes },
              { label: 'Statements',   bytes: stats.statements.bytes },
            ].map(({ label, bytes }) => (
              <div key={label} style={{ background: 'var(--surface2)', borderRadius: 8, padding: '.5rem', textAlign: 'center' }}>
                <div style={{ fontSize: '.72rem', color: 'var(--text2)' }}>{label}</div>
                <div style={{ fontWeight: 700, fontSize: '.88rem' }}>{fmtBytes(bytes)}</div>
              </div>
            ))}
          </div>
          <div style={{ fontSize: '.8rem', color: 'var(--text2)', marginBottom: '.75rem', textAlign: 'right' }}>
            Total on disk: <strong>{fmtBytes(stats.total.bytes)}</strong>
          </div>

          {/* Per-threshold rows */}
          {[
            { days: 90,  txCount: stats.archivedTx.beyond90,  imgCount: stats.choreImages.beyond90 },
            { days: 180, txCount: stats.archivedTx.beyond180, imgCount: stats.choreImages.beyond180 },
          ].map(({ days, txCount, imgCount }) => (
            <div key={days} style={{
              display: 'flex', alignItems: 'center', gap: '.75rem',
              padding: '.6rem .75rem', marginBottom: '.4rem',
              background: 'var(--surface2)', borderRadius: 8,
            }}>
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 600, fontSize: '.85rem' }}>Older than {days} days</div>
                <div style={{ fontSize: '.75rem', color: 'var(--text2)' }}>
                  {txCount} archived transaction{txCount !== 1 ? 's' : ''} · {imgCount} chore image{imgCount !== 1 ? 's' : ''}
                </div>
              </div>
              <button
                className="btn btn-sm"
                style={{
                  background: txCount + imgCount === 0 ? undefined : 'rgba(239,68,68,.12)',
                  color: txCount + imgCount === 0 ? 'var(--text3)' : 'var(--danger)',
                  border: `1px solid ${txCount + imgCount === 0 ? 'var(--border)' : 'rgba(239,68,68,.3)'}`,
                  flexShrink: 0,
                }}
                onClick={() => purge(days)}
                disabled={!!working || txCount + imgCount === 0}
              >
                {working === String(days) ? '⏳ Purging…' : `🗑️ Purge ${days}d`}
              </button>
            </div>
          ))}
        </>
      )}

      {result && result.ok && (
        <div style={{ marginTop: '.4rem', fontSize: '.78rem', color: 'var(--success)' }}>
          ✅ Purged {result.days}d+ data — {result.txPurged} transactions, {result.imagesPurged} image records, {result.filesPurged} files removed
        </div>
      )}
      {result && !result.ok && (
        <div style={{ marginTop: '.4rem', fontSize: '.78rem', color: 'var(--danger)' }}>❌ {result.error}</div>
      )}
    </div>
  );
}

function RunPaydayCard() {
  const [status, setStatus] = useState('idle'); // idle | running | done | error
  const [msg, setMsg]       = useState('');

  async function runPayday() {
    setStatus('running');
    setMsg('');
    try {
      const res = await api.post('/admin/trigger-job', { job: 'payment' });
      setMsg(res.result || 'Payday complete.');
      setStatus('done');
    } catch (e) {
      setMsg(e?.error || 'Something went wrong.');
      setStatus('error');
    }
  }

  return (
    <div className="card" style={{ marginBottom:'1rem' }}>
      <div style={{ fontWeight:700, marginBottom:'.25rem' }}>Run Payday Now</div>
      <div style={{ fontSize:'.85rem', color:'var(--text2)', marginBottom:'.75rem' }}>
        Missed the automatic 5 PM payout? Run it manually to pay all approved chores due today.
      </div>
      <button
        className="btn btn-primary btn-sm"
        onClick={runPayday}
        disabled={status === 'running'}>
        {status === 'running' ? '⏳ Running…' : '💰 Run Payday Now'}
      </button>
      {msg && (
        <div style={{ marginTop:'.6rem', fontSize:'.85rem', color: status === 'error' ? 'var(--danger)' : 'var(--success)' }}>
          {status === 'done' ? '✅' : '⚠️'} {msg}
        </div>
      )}
    </div>
  );
}

function ChildPaydaySection({ userId }) {
  const [preferredDow, setPreferredDow] = useState(null); // null = loading

  useEffect(() => {
    api.get(`/users/${userId}`)
      .then(u => setPreferredDow(u.preferred_payday ?? 5))
      .catch(() => setPreferredDow(5));
  }, [userId]);

  const dow = preferredDow ?? 5;
  const dayName = DAYS[dow];
  const nextDate = nextPayoutDate(dow);

  return (
    <div className="card" style={{ marginBottom: '1rem' }}>
      <div style={{ fontWeight: 700, marginBottom: '.25rem' }}>💰 My Pay Day</div>
      {preferredDow === null ? (
        <div className="spinner" style={{ margin: '.5rem 0' }} />
      ) : (
        <>
          <div style={{ fontSize: '.95rem', fontWeight: 600, color: 'var(--accent)', marginBottom: '.25rem' }}>
            {dayName}s at 5:00 PM
          </div>
          <div style={{ fontSize: '.82rem', color: 'var(--text2)' }}>
            Next payday: <strong>{nextDate}</strong>
          </div>
          <div style={{ fontSize: '.75rem', color: 'var(--text3)', marginTop: '.35rem' }}>
            Ask a parent to change your payday in the Users tab.
          </div>
        </>
      )}
    </div>
  );
}

function CollapsiblePredefinedChores() {
  const [open, setOpen] = useState(false);
  return (
    <div className="card" style={{ marginBottom: '1rem' }}>
      <div
        onClick={() => setOpen(!open)}
        style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          cursor: 'pointer', userSelect: 'none',
        }}
      >
        <div style={{ fontWeight: 700 }}>📋 Predefined Tasks</div>
        <span style={{
          fontSize: '1.1rem', transition: 'transform .2s',
          transform: open ? 'rotate(180deg)' : 'rotate(0deg)',
        }}>▼</span>
      </div>
      {open && (
        <div style={{ marginTop: '.75rem' }}>
          <PredefinedChoresManager embedded />
        </div>
      )}
    </div>
  );
}

const PARENT_TABS = [
  { id: 'chores',   label: '📋 Chores'     },
  { id: 'hub',      label: '👨‍👩‍👧 Parent Hub' },
  { id: 'progress', label: '📊 Progress'    },
  { id: 'bank',     label: '🏦 Bank'        },
  { id: 'users',    label: '👤 Users'       },
];

// [Wendell_claude BEGIN]
function ChatterboxToggle() {
  const [installed, setInstalled] = useState(null);
  const [toggling, setToggling] = useState(false);

  useEffect(() => {
    api.get('/admin/chatterbox-status')
      .then(r => setInstalled(r.installed))
      .catch(() => setInstalled(null));
  }, []);

  async function toggle() {
    setToggling(true);
    try {
      const r = await api.post('/admin/chatterbox-toggle', { installed: !installed });
      setInstalled(r.installed);
    } catch {}
    setToggling(false);
  }

  if (installed === null) return null;

  return (
    <div className="card" style={{ marginBottom: '1rem' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '.75rem' }}>
        <div style={{ flex: 1 }}>
          <div style={{ fontWeight: 700 }}>Chatterbox TTS</div>
          <div style={{ fontSize: '.82rem', color: 'var(--text2)', marginTop: '.15rem' }}>
            When off, falls back to device TTS
          </div>
        </div>
        <button
          className={`btn btn-sm ${installed ? 'btn-primary' : 'btn-secondary'}`}
          style={{ flexShrink: 0, minWidth: 64 }}
          onClick={toggle}
          disabled={toggling}
        >
          {toggling ? '...' : installed ? 'ON' : 'OFF'}
        </button>
      </div>
    </div>
  );
}
// [Wendell_claude END]

export default function SettingsTab() {
  const { user } = useAuth();
  const [fontId, setFontId] = useState(() => localStorage.getItem('commission-font') || 'default');
  const [payDay, setPayDay] = useState(5);
  const [payDaySaving, setPayDaySaving] = useState(false);
  const [devMode, setDevMode] = useState(() => localStorage.getItem('commission-dev-mode') === 'true');
  const [voice, setVoice] = useState(() => localStorage.getItem('commission-tts-voice') || 'grandpa');
  const [defaultTab, setDefaultTab] = useState(() => localStorage.getItem('commission-default-tab') || 'chores');

  // PWA install prompt
  const [installable, setInstallable] = useState(!!window.__PWA_INSTALL_PROMPT);
  const [showAccessModal, setShowAccessModal] = useState(false);

  useEffect(() => {
    function onInstallable() { setInstallable(true); }
    function onInstalled()   { setInstallable(false); setShowAccessModal(true); }
    window.addEventListener('pwa-installable', onInstallable);
    window.addEventListener('pwa-installed',   onInstalled);
    return () => {
      window.removeEventListener('pwa-installable', onInstallable);
      window.removeEventListener('pwa-installed',   onInstalled);
    };
  }, []);

  // Load the real server-side default payday (admin only) — this used to live
  // only in localStorage and never reached the server at all, which is why it
  // kept silently "reverting": nothing was ever actually saved.
  useEffect(() => {
    if (user.role !== 'admin') return;
    api.get('/admin/default-payday')
      .then(r => setPayDay(r.day))
      .catch(() => {});
  }, [user.role]);

  function handleFont(id) {
    setFontId(id);
    applyFont(id);
  }

  async function handlePayDay(d) {
    setPayDaySaving(true);
    try {
      const r = await api.put('/admin/default-payday', { day: d });
      setPayDay(r.day);
    } catch (e) {
      alert(e.message || 'Failed to save payday');
    } finally {
      setPayDaySaving(false);
    }
  }

  function handleDevMode(enabled) {
    setDevMode(enabled);
    localStorage.setItem('commission-dev-mode', String(enabled));
    // Reload so nav re-renders with/without Admin tab
    window.location.reload();
  }

  const currentFont = FONTS.find(f => f.id === fontId) || FONTS[0];

  return (
    <div className="page-content">
      <h2 style={{ marginBottom:'1.5rem' }}>⚙️ Settings</h2>

      {/* ── PWA install prompt ───────────────────────────────────────── */}
      {installable && (
        <div className="card" style={{ marginBottom: '1rem', borderColor: 'var(--accent)' }}>
          <div style={{ fontWeight: 700, marginBottom: '.25rem' }}>📲 Install App</div>
          <div style={{ fontSize: '.85rem', color: 'var(--text2)', marginBottom: '.75rem' }}>
            Add Commission to your home screen for the full app experience.
          </div>
          <button
            className="btn btn-primary btn-sm"
            onClick={async () => {
              const prompt = window.__PWA_INSTALL_PROMPT;
              if (!prompt) return;
              prompt.prompt();
              const { outcome } = await prompt.userChoice;
              if (outcome === 'accepted') window.__PWA_INSTALL_PROMPT = null;
            }}
          >
            Install App
          </button>
        </div>
      )}

      {/* ── Post-install: enable external access ─────────────────────── */}
      {showAccessModal && (
        <EnableExternalAccessModal onClose={() => setShowAccessModal(false)} userId={user.id} />
      )}

      {/* ── Font / Dyslexia ───────────────────────────────────────────── */}
      <div className="card" style={{ marginBottom:'1rem' }}>
        <div style={{ fontWeight:700, marginBottom:'.25rem' }}>Font Style</div>
        <div style={{ fontSize:'.85rem', color:'var(--text2)', marginBottom:'1rem' }}>
          OpenDyslexic and Comic Sans are recommended for readers with dyslexia.
        </div>

        <div style={{ display:'flex', flexDirection:'column', gap:'.6rem' }}>
          {FONTS.map(f => (
            <label key={f.id}
              style={{
                display:'flex', alignItems:'center', gap:'.75rem', cursor:'pointer',
                padding:'.65rem .85rem',
                background: fontId === f.id ? 'rgba(124,58,237,.15)' : 'var(--surface2)',
                border: `1.5px solid ${fontId === f.id ? 'var(--accent)' : 'var(--border)'}`,
                borderRadius:'var(--radius-sm)',
              }}
              onClick={() => handleFont(f.id)}
            >
              {/* Radio dot */}
              <div style={{
                width:18, height:18, borderRadius:'50%', flexShrink:0,
                border: `2px solid ${fontId === f.id ? 'var(--accent)' : 'var(--border)'}`,
                background: fontId === f.id ? 'var(--accent)' : 'transparent',
                display:'flex', alignItems:'center', justifyContent:'center',
              }}>
                {fontId === f.id && <div style={{ width:8, height:8, borderRadius:'50%', background:'#fff' }} />}
              </div>

              {/* Labels */}
              <div style={{ flex:1, minWidth:0 }}>
                <div style={{ fontWeight:600, fontFamily: f.family }}>{f.label}</div>
                <div style={{ fontSize:'.82rem', color:'var(--text2)', fontFamily: f.family, marginTop:'.1rem' }}>
                  The quick brown fox jumps over the lazy dog
                </div>
              </div>
            </label>
          ))}
        </div>

        {/* Live sentence preview */}
        <div style={{
          marginTop:'1rem', padding:'.75rem', background:'var(--surface2)',
          border:'1px solid var(--border)', borderRadius:'var(--radius-sm)',
          fontFamily: currentFont.family, fontSize:'1.05rem', lineHeight:1.7,
        }}>
          The quick brown fox jumps over the lazy dog. 0 1 2 3 4 5 6 7 8 9.
        </div>
      </div>

      {/* ── Default Tab (admin/parent only) ──────────────────────────── */}
      {user.role !== 'child' && (
        <div className="card" style={{ marginBottom:'1rem' }}>
          <div style={{ fontWeight:700, marginBottom:'.25rem' }}>🏠 Default Tab</div>
          <div style={{ fontSize:'.85rem', color:'var(--text2)', marginBottom:'.75rem' }}>
            Which tab opens when you log in.
          </div>
          <div style={{ display:'flex', flexWrap:'wrap', gap:'.4rem' }}>
            {PARENT_TABS.map(t => (
              <button key={t.id}
                className={`btn btn-sm ${defaultTab === t.id ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => { setDefaultTab(t.id); localStorage.setItem('commission-default-tab', t.id); }}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* ── Kiosk Display (admin only) ────────────────────────────────── */}
      {user.role === 'admin' && (
        <div className="card" style={{ marginBottom:'1rem' }}>
          <div style={{ fontWeight:700, marginBottom:'.25rem' }}>📺 Kiosk Display</div>
          <div style={{ fontSize:'.85rem', color:'var(--text2)', marginBottom:'.75rem' }}>
            Use when setting up a kiosk device. Lock the screen to landscape before switching to the kiosk account.
          </div>
          <div style={{ display:'flex', gap:'.75rem', flexWrap:'wrap' }}>
            <button className="btn btn-secondary btn-sm"
              onClick={async () => {
                try {
                  if (!document.fullscreenElement) {
                    await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
                  }
                  await screen.orientation.lock('landscape');
                } catch(e) { alert(e.message); }
              }}>
              🔄 Lock Landscape
            </button>
            <button className="btn btn-ghost btn-sm"
              onClick={() => { screen.orientation?.unlock?.(); document.exitFullscreen?.().catch(()=>{}); }}>
              Unlock
            </button>
          </div>
        </div>
      )}

      {/* [Wendell_claude BEGIN] ── Chatterbox TTS toggle (admin only) ── */}
      {user.role === 'admin' && <ChatterboxToggle />}
      {/* [Wendell_claude END] */}

      {/* ── Run Payday Now (parent/admin only) ───────────────────────── */}
      {user.role !== 'child' && (
        <RunPaydayCard />
      )}

      {/* ── Global Pay Day (admin only) ───────────────────────────────── */}
      {user.role === 'admin' && (
        <div className="card" style={{ marginBottom:'1rem' }}>
          <div style={{ fontWeight:700, marginBottom:'.25rem' }}>Weekly Pay Day (Global Default)</div>
          <div style={{ fontSize:'.85rem', color:'var(--text2)', marginBottom:'.75rem' }}>
            Sets the default payday for all family members. Individual children can set their own.
          </div>
          <div style={{ display:'flex', gap:'.4rem', flexWrap:'wrap' }}>
            {DAYS.map((d, i) => (
              <button key={i}
                className={`btn btn-sm ${payDay === i ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => handlePayDay(i)}
                disabled={payDaySaving}
                style={{ minWidth:44 }}>
                {d.slice(0,3)}
              </button>
            ))}
          </div>
          <div style={{ fontSize:'.82rem', color:'var(--text2)', marginTop:'.6rem' }}>
            Currently: <strong>{DAYS[payDay]}</strong>
          </div>
          <div style={{ fontSize:'.78rem', color:'var(--accent)', marginTop:'.35rem', fontWeight:600 }}>
            🕔 Payouts run automatically at 5:00 PM on each user's payday
          </div>
        </div>
      )}

      {/* ── Next Pay Day (child — read-only) ──────────────────────────── */}
      {user.role === 'child' && (
        <ChildPaydaySection userId={user.id} />
      )}

      <p style={{ fontSize:'.78rem', color:'var(--text2)', textAlign:'center', marginBottom: '1.5rem' }}>
        Font preferences are saved per device.
      </p>

      <NotificationsSection />

      {/* ── Voice Toggle ───────────────────────────────────────────────── */}
      <div className="card" style={{ marginBottom: '1rem' }}>
        <div style={{ fontWeight: 700, marginBottom: '.25rem' }}>🎙️ Voice</div>
        <div style={{ fontSize: '.82rem', color: 'var(--text2)', marginBottom: '.75rem' }}>
          Choose the voice used when reading chores aloud.
        </div>
        <div style={{ display: 'flex', gap: '.5rem' }}>
          {[
            { id: 'grandpa', label: 'Grandpa Choragous', desc: 'Custom AI voice' },
            { id: 'system', label: 'System Voice', desc: 'Browser built-in' },
          ].map(v => {
            const active = v.id === 'grandpa'
              ? localStorage.getItem('commission-tts-voice') !== 'system'
              : localStorage.getItem('commission-tts-voice') === 'system';
            return (
              <button
                key={v.id}
                className="btn btn-sm"
                style={{
                  flex: 1,
                  background: active ? 'var(--accent)' : 'var(--surface2)',
                  color: active ? '#fff' : 'var(--text)',
                  border: `1px solid ${active ? 'var(--accent)' : 'var(--border)'}`,
                }}
                onClick={() => {
                  localStorage.setItem('commission-tts-voice', v.id === 'system' ? 'system' : 'grandpa');
                  setVoice(v.id);
                }}
              >
                <div style={{ fontWeight: 600, fontSize: '.82rem' }}>{v.label}</div>
                <div style={{ fontSize: '.7rem', opacity: .7 }}>{v.desc}</div>
              </button>
            );
          })}
        </div>
      </div>

      {/* ── Passkey (all users) ────────────────────────────────────────── */}
      <WebAuthnSetup />

      {/* ── My Devices (all users) ──────────────────────────────────────── */}
      <MyDevicesSection />

      {/* ── AI Detection (admin/parent only) ─────────────────────────────── */}
      {user.role !== 'child' && <AiDetectionCard />}
      {(user.role === 'admin' || user.role === 'parent') && <CharacterStudio user={user} />}

      {/* ── Predefined Chores Manager (parent/admin only) ─────────────────── */}
      {user.role !== 'child' && <CollapsiblePredefinedChores />}

      {/* ── Dev Mode toggle (admin only) ────────────────────────────────────── */}
      {user.role === 'admin' && (
        <div className="card" style={{ marginBottom:'1rem', border: devMode ? '1px solid rgba(239,68,68,.4)' : undefined }}>
          <div style={{ display:'flex', alignItems:'center', gap:'.75rem' }}>
            <div style={{ flex:1 }}>
              <div style={{ fontWeight:700 }}>🛠️ Developer Mode — Enables Admin Tab</div>
              <div style={{ fontSize:'.82rem', color:'var(--text2)', marginTop:'.15rem' }}>
                Shows the Admin tab with data export, time override, job triggers, and verbose logging.
              </div>
            </div>
            <button
              className={`btn btn-sm ${devMode ? 'btn-primary' : 'btn-secondary'}`}
              style={{ flexShrink:0, minWidth:64 }}
              onClick={() => handleDevMode(!devMode)}
            >
              {devMode ? 'ON' : 'OFF'}
            </button>
          </div>
          {devMode && (
            <div style={{ marginTop:'.5rem', fontSize:'.75rem', color:'var(--warning)' }}>
              ⚠️ Dev mode active — Admin tab visible in navigation. Reload the app to see it.
            </div>
          )}
        </div>
      )}

      {user.role !== 'child' && <StorageSection />}

      {/* ── Version + Update ────────────────────────────────────────────── */}
      <VersionFooter />
    </div>
  );
}

function EnableExternalAccessModal({ onClose }) {
  const [nickname, setNickname] = useState('');
  const [status, setStatus]     = useState('asking'); // asking | submitting | done

  async function requestAccess() {
    if (!nickname.trim()) return;
    setStatus('submitting');
    try {
      const fp = await getDeviceFingerprint();
      await api.post('/devices/request', {
        fingerprint: fp,
        nickname: nickname.trim(),
      });
      setStatus('done');
    } catch {
      setStatus('asking');
    }
  }

  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 9000,
      background: 'rgba(0,0,0,.75)',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      padding: '1.5rem',
    }}>
      <div className="card" style={{ width: '100%', maxWidth: 340, padding: '1.5rem' }}>
        {status !== 'done' ? (
          <>
            <h3 style={{ marginBottom: '.5rem' }}>Enable Outside Access?</h3>
            <p style={{ fontSize: '.85rem', color: 'var(--text2)', marginBottom: '1rem' }}>
              Request permission to use this app from outside your home network.
              Your admin will approve it.
            </p>
            <input
              className="form-input"
              style={{ width: '100%', marginBottom: '.75rem' }}
              placeholder="Device name (e.g. My Phone)"
              value={nickname}
              onChange={e => setNickname(e.target.value)}
            />
            <div style={{ display: 'flex', gap: '.5rem' }}>
              <button
                className="btn btn-primary"
                style={{ flex: 1 }}
                onClick={requestAccess}
                disabled={status === 'submitting' || !nickname.trim()}
              >
                {status === 'submitting' ? '⏳…' : 'Request Access'}
              </button>
              <button className="btn btn-ghost" onClick={onClose}>Not now</button>
            </div>
          </>
        ) : (
          <>
            <h3 style={{ marginBottom: '.5rem' }}>Request Sent</h3>
            <p style={{ fontSize: '.85rem', color: 'var(--text2)', marginBottom: '1rem' }}>
              Your admin will approve it. The app will work outside your home network after approval.
            </p>
            <button className="btn btn-primary" style={{ width: '100%' }} onClick={onClose}>Done</button>
          </>
        )}
      </div>
    </div>
  );
}

function MyDevicesSection() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const [devices, setDevices] = useState(null);

  const load = useCallback(() => {
    api.get(isAdmin ? '/devices' : '/devices/mine')
      .then(setDevices)
      .catch(() => setDevices([]));
  }, [isAdmin]);

  useEffect(() => { load(); }, [load]);

  if (!devices || devices.length === 0) return null;

  const daysUntil = (s) => Math.ceil((new Date(s) - Date.now()) / 86400000);

  async function rename(d) {
    const name = window.prompt('New device name:', d.nickname || '');
    if (!name?.trim() || name === d.nickname) return;
    try { await api.patch(`/devices/${d.id}`, { nickname: name.trim() }); load(); }
    catch (e) { alert(e.message || 'Rename failed'); }
  }

  async function revoke(d) {
    if (!window.confirm(`Revoke "${d.nickname}"?`)) return;
    try { await api.post(`/devices/${d.id}/revoke`); load(); }
    catch (e) { alert(e.message || 'Revoke failed'); }
  }

  function DeviceRow({ d }) {
    const days = daysUntil(d.expires_at);
    const expiring = !d.revoked && days <= 7;
    return (
      <div style={{
        display: 'flex', alignItems: 'center', gap: '.5rem',
        padding: '.55rem .75rem', marginBottom: '.35rem',
        background: d.revoked ? 'rgba(239,68,68,.08)' : expiring ? 'rgba(251,191,36,.12)' : 'rgba(34,197,94,.1)',
        border: `1px solid ${d.revoked ? 'rgba(239,68,68,.25)' : expiring ? 'rgba(251,191,36,.3)' : 'rgba(34,197,94,.25)'}`,
        borderRadius: 'var(--radius-sm)',
        opacity: d.revoked ? .7 : 1,
      }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontWeight: 600, fontSize: '.88rem' }}>{d.nickname}</div>
          <div style={{ fontSize: '.74rem', color: d.revoked ? 'var(--danger)' : expiring ? 'var(--warning)' : 'var(--success)', fontWeight: 600 }}>
            {d.revoked ? '🚫 Revoked' : days < 0 ? '⚠️ Expired' : `${days}d remaining`}
          </div>
        </div>
        {isAdmin && !d.revoked && (
          <>
            <button className="btn btn-sm btn-ghost" style={{ fontSize: '.7rem' }} onClick={() => rename(d)}>✏️ Rename</button>
            <button className="btn btn-sm" style={{ background:'rgba(239,68,68,.12)', color:'var(--danger)', border:'1px solid rgba(239,68,68,.3)', fontSize:'.7rem' }} onClick={() => revoke(d)}>Revoke</button>
          </>
        )}
      </div>
    );
  }

  // Admin view: group by user
  if (isAdmin) {
    const byUser = new Map();
    for (const d of devices) {
      const users = d.users?.length ? d.users : [{ id: '_none', name: '(unassigned)' }];
      for (const u of users) {
        if (!byUser.has(u.id)) byUser.set(u.id, { name: u.name, devices: [] });
        byUser.get(u.id).devices.push(d);
      }
    }
    return (
      <div className="card" style={{ marginBottom: '1rem' }}>
        <div style={{ fontWeight: 700, marginBottom: '.75rem' }}>📱 Registered Devices</div>
        {Array.from(byUser.entries()).map(([uid, { name, devices: udevs }]) => (
          <div key={uid} style={{ marginBottom: '.6rem' }}>
            <div style={{ fontSize: '.78rem', fontWeight: 700, color: 'var(--text2)', marginBottom: '.25rem', textTransform: 'uppercase', letterSpacing: '.03em' }}>
              {name}
            </div>
            {udevs.map(d => <DeviceRow key={d.id} d={d} />)}
          </div>
        ))}
      </div>
    );
  }

  // Non-admin view: just my devices
  return (
    <div className="card" style={{ marginBottom: '1rem' }}>
      <div style={{ fontWeight: 700, marginBottom: '.75rem' }}>📱 My Registered Devices</div>
      {devices.map(d => <DeviceRow key={d.id} d={d} />)}
    </div>
  );
}

function AiDetectionCard() {
  const [data, setData] = useState(null);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);

  useEffect(() => {
    api.get('/chores/bulk-detect/status')
      .then(setData)
      .catch(() => setData(null));
  }, []);

  async function changeTier(tier) {
    setSaving(true);
    try {
      await api.put('/chores/bulk-detect/tier', { tier });
      setData(prev => ({ ...prev, tier }));
    } catch {}
    setSaving(false);
  }

  async function resetUsage() {
    if (!window.confirm('Reset the usage counter to 0? This does not affect your actual API balance.')) return;
    setResetting(true);
    try {
      await api.post('/chores/bulk-detect/reset-usage');
      setData(prev => ({ ...prev, usage: 0, balanceWarning: false }));
    } catch {}
    setResetting(false);
  }

  if (!data) return null;

  const TIERS = [
    { id: 'low', label: 'Low',  model: 'Haiku',  cost: '~$0.002/photo', color: 'var(--success)' },
    { id: 'mid', label: 'Mid',  model: 'Sonnet', cost: '~$0.02/photo',  color: 'var(--accent)' },
    { id: 'god', label: 'God',  model: 'Opus',   cost: '~$0.10/photo',  color: 'var(--warning)' },
  ];

  return (
    <div className="card" style={{ marginBottom: '1rem' }}>
      <div style={{ fontWeight: 700, marginBottom: '.25rem' }}>🤖 AI Chore Detection</div>
      <div style={{ fontSize: '.85rem', color: 'var(--text2)', marginBottom: '.75rem' }}>
        Controls the Claude model used for bulk image detection. Higher tiers are more accurate but cost more.
      </div>

      {!data.configured && (
        <div style={{ fontSize: '.82rem', color: 'var(--danger)', marginBottom: '.5rem' }}>
          ⚠️ ANTHROPIC_API_KEY not set in backend/.env — detection is disabled.
        </div>
      )}

      {/* Tier selector */}
      <div style={{ display: 'flex', gap: '.4rem', marginBottom: '.75rem' }}>
        {TIERS.map(t => (
          <button key={t.id}
            className={`btn btn-sm ${data.tier === t.id ? 'btn-primary' : 'btn-secondary'}`}
            disabled={saving}
            onClick={() => changeTier(t.id)}
            style={{
              flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center',
              padding: '.5rem .25rem', lineHeight: 1.3, gap: '.1rem',
              ...(data.tier === t.id ? { boxShadow: `0 0 0 2px ${t.color}` } : {}),
            }}>
            <div style={{ fontWeight: 700, fontSize: '.9rem' }}>{t.label}</div>
            <div style={{ fontSize: '.7rem', opacity: .7 }}>{t.model}</div>
            <div style={{ fontSize: '.65rem', opacity: .6 }}>{t.cost}</div>
          </button>
        ))}
      </div>

      {/* Usage stats */}
      <div style={{
        background: data.balanceWarning ? 'rgba(239,68,68,.08)' : 'var(--surface2)',
        border: `1px solid ${data.balanceWarning ? 'rgba(239,68,68,.3)' : 'var(--border)'}`,
        borderRadius: 8, padding: '.6rem .75rem',
        display: 'flex', alignItems: 'center', gap: '.75rem',
      }}>
        <div style={{ flex: 1 }}>
          <div style={{ fontWeight: 600, fontSize: '.88rem' }}>
            {data.usage} image{data.usage !== 1 ? 's' : ''} processed
          </div>
          {data.balanceWarning && (
            <div style={{ fontSize: '.78rem', color: 'var(--danger)', marginTop: '.15rem', fontWeight: 600 }}>
              ⚠️ Check your API balance —{' '}
              <a href="https://console.anthropic.com/settings/billing" target="_blank" rel="noopener noreferrer"
                style={{ color: 'var(--danger)', textDecoration: 'underline' }}>Anthropic Console</a>
            </div>
          )}
          {!data.balanceWarning && (
            <div style={{ fontSize: '.75rem', color: 'var(--text3)' }}>
              Warning at 400 images
            </div>
          )}
        </div>
        <button className="btn btn-sm btn-ghost" onClick={resetUsage} disabled={resetting || data.usage === 0}
          style={{ flexShrink: 0, fontSize: '.75rem' }}>
          {resetting ? '⏳' : '↺ Reset'}
        </button>
      </div>
    </div>
  );
}

function fmtVersion(v) {
  // Format semver patch to 3 digits: "0.9.20" → "0.9.020"
  const [major, minor, patch = '0'] = String(v).split('.');
  return `${major}.${minor}.${String(patch).padStart(3, '0')}`;
}

function fmtUptime(s) {
  if (s == null) return '—';
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

function VersionFooter() {
  const [updateAvailable, setUpdateAvailable] = useState(!!window.__SW_UPDATE_AVAILABLE);
  const [uptime, setUptime] = useState(null);

  useEffect(() => {
    let cancelled = false;
    const load = () => api.get('/admin/uptime').then(r => !cancelled && setUptime(r)).catch(() => {});
    load();
    const id = setInterval(load, 30_000);
    return () => { cancelled = true; clearInterval(id); };
  }, []);

  useEffect(() => {
    function onUpdate() { setUpdateAvailable(true); }
    window.addEventListener('sw-update-available', onUpdate);
    return () => window.removeEventListener('sw-update-available', onUpdate);
  }, []);

  const justRestarted = uptime && uptime.uptime_seconds < 300;

  function applyUpdate() {
    if (window.__SW_WAITING) {
      window.__SW_WAITING.postMessage({ type: 'SKIP_WAITING' });
    } else {
      window.location.reload();
    }
  }

  return (
    <div style={{ textAlign:'center', padding:'1.5rem 0 1rem', display:'flex', flexDirection:'column', gap:'.5rem', alignItems:'center' }}>
      {updateAvailable && (
        <button
          className="btn btn-primary"
          onClick={applyUpdate}
          style={{ fontWeight:700, padding:'.6rem 1.5rem' }}
        >
          Update available — tap to reload
        </button>
      )}
      <div style={{ fontSize:'.75rem', color:'var(--text2)' }}>
        Commission v{fmtVersion(__APP_VERSION__)}
        {uptime && (
          <span style={{ marginLeft:'.6rem', color: justRestarted ? 'var(--danger)' : 'var(--text3)' }}>
            · up {fmtUptime(uptime.uptime_seconds)}{justRestarted ? ' ⚠️' : ''}
          </span>
        )}
      </div>
    </div>
  );
}

import React, { useState, useEffect, useRef } from 'react';
import { api } from '../../utils/api';

function toDatetimeLocal(isoStr) {
  if (!isoStr) return '';
  // ISO → "YYYY-MM-DDTHH:MM" in local time
  const d = new Date(isoStr);
  const pad = n => String(n).padStart(2, '0');
  return (
    d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
    'T' + pad(d.getHours()) + ':' + pad(d.getMinutes())
  );
}

export default function TimeOverride() {
  const [timeInfo, setTimeInfo] = useState(null);
  const [input, setInput]       = useState('');
  const [saving, setSaving]     = useState(false);
  const [msg, setMsg]           = useState(null);
  const prevFakeRef             = useRef(undefined); // undefined = not yet loaded

  async function loadTime() {
    try {
      const t = await api.get('/admin/time');
      setTimeInfo(t);
      if (prevFakeRef.current === undefined) {
        // First load — pre-fill input if fake time already active (e.g. page refresh)
        if (t.fake) setInput(toDatetimeLocal(t.fake));
      } else if (prevFakeRef.current && !t.fake) {
        // Fake was cleared since last poll (server restart) — clear the input
        setInput('');
        setMsg({ ok: true, text: 'Server restarted — fake time was cleared' });
      }
      prevFakeRef.current = t.fake ?? null;
    } catch {}
  }

  useEffect(() => {
    loadTime();
    const iv = setInterval(loadTime, 20000); // poll every 20s — just keeps the "Real:" clock ticking
    return () => clearInterval(iv);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function setFake() {
    if (!input) return;
    setSaving(true); setMsg(null);
    try {
      const res = await api.post('/admin/set-time', { fakeNow: new Date(input).toISOString() });
      setTimeInfo(res);
      setMsg({ ok: true, text: 'Fake time set to ' + new Date(res.fake).toLocaleString() });
    } catch (e) {
      setMsg({ ok: false, text: e.message });
    }
    setSaving(false);
  }

  async function clearFake() {
    setSaving(true); setMsg(null);
    try {
      const res = await api.post('/admin/set-time', { fakeNow: null });
      setTimeInfo(res);
      setInput(''); // clear the input so user starts fresh
      setMsg({ ok: true, text: 'Restored to real time' });
    } catch (e) {
      setMsg({ ok: false, text: e.message });
    }
    setSaving(false);
  }

  const isFaked = timeInfo?.fake != null;

  return (
    <div className="card" style={{ marginBottom: '1rem' }}>
      <div style={{ fontWeight: 700, marginBottom: '.5rem' }}>⏰ Time Override</div>

      {timeInfo && (
        <div style={{ fontSize: '.78rem', color: 'var(--text2)', marginBottom: '.75rem', lineHeight: 1.7 }}>
          <div>Real: <span style={{ fontFamily: 'monospace' }}>{new Date(timeInfo.real).toLocaleString()}</span></div>
          {isFaked && (
            <div style={{ color: 'var(--warning)' }}>
              Fake: <span style={{ fontFamily: 'monospace', fontWeight: 700 }}>{new Date(timeInfo.fake).toLocaleString()}</span>
            </div>
          )}
          <div style={{ color: isFaked ? 'var(--warning)' : 'var(--success)' }}>
            Effective: <span style={{ fontFamily: 'monospace', fontWeight: 700 }}>{new Date(timeInfo.effective).toLocaleString()}</span>
            {isFaked ? ' ⚠️ OVERRIDE ACTIVE' : ' ✅ Real time'}
          </div>
        </div>
      )}

      <div style={{ display: 'flex', gap: '.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
        <input
          type="datetime-local"
          className="form-input"
          style={{ flex: 1, minWidth: 180, fontSize: '.85rem' }}
          value={input}
          onChange={e => setInput(e.target.value)}
        />
        <button
          className="btn btn-sm btn-primary"
          onClick={setFake}
          disabled={saving || !input}
          style={{ flexShrink: 0 }}
        >
          {saving ? '⏳' : '⏰ Set'}
        </button>
        <button
          className="btn btn-sm btn-secondary"
          onClick={clearFake}
          disabled={saving || !isFaked}
          style={{ flexShrink: 0, opacity: !isFaked ? 0.5 : 1 }}
        >
          Reset to Real
        </button>
      </div>

      {msg && (
        <div style={{ marginTop: '.5rem', fontSize: '.78rem', color: msg.ok ? 'var(--success)' : 'var(--danger)' }}>
          {msg.ok ? '✅' : '❌'} {msg.text}
        </div>
      )}
    </div>
  );
}

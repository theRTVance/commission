import React, { useState, useEffect, useRef } from 'react';
import { api } from '../../utils/api';

function truncate(text, n = 72) {
  return text.length > n ? text.slice(0, n) + '…' : text;
}

function PlayButton({ url, label, disabled }) {
  const [playing, setPlaying] = useState(false);
  const audioRef = useRef(null);

  function play() {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    if (!url) return;
    const a = new Audio(url);
    audioRef.current = a;
    setPlaying(true);
    a.play().catch(() => {});
    a.onended = () => setPlaying(false);
    a.onerror = () => setPlaying(false);
  }

  return (
    <button
      className="btn btn-sm btn-secondary"
      style={{ fontSize: '.7rem', padding: '.15rem .4rem', minWidth: 54, opacity: disabled ? 0.4 : 1 }}
      onClick={play}
      disabled={disabled || !url}
      title={url ? `Play ${label}` : `${label} not cached`}
    >
      {playing ? '⏹' : `▶ ${label}`}
    </button>
  );
}

export default function AuditionPlayer() {
  const [data,       setData]       = useState(null);
  const [meta,       setMeta]       = useState(null);   // { defaults, models, usage }
  const [loading,    setLoading]    = useState(true);
  const [error,      setError]      = useState(null);
  const [generating, setGenerating] = useState({});
  const [genAll,     setGenAll]     = useState(false);
  const [model,      setModel]      = useState('');
  const [voice,      setVoice]      = useState('');
  const [instr,      setInstr]      = useState('Gruff, folksy grandpa. Punchy, dry delivery. Short pauses.');
  const mountedRef = useRef(true);

  useEffect(() => { return () => { mountedRef.current = false; }; }, []);

  const qs = () => new URLSearchParams({ model, voice, instructions: instr }).toString();

  async function load() {
    setLoading(true);
    try {
      const d = await api.get(`/admin/tts-audition/or?${qs()}`);
      if (mountedRef.current) { setData(d); setError(null); }
    } catch (e) {
      if (mountedRef.current) setError(e.message);
    }
    if (mountedRef.current) setLoading(false);
  }

  async function loadMeta() {
    try {
      const m = await api.get('/admin/tts-audition/or-models');
      if (!mountedRef.current) return;
      setMeta(m);
      setModel(cur => cur || m.defaults.model);
      setVoice(cur => cur || m.defaults.voice);
    } catch (e) {
      if (mountedRef.current) setMeta({ error: e.message, models: [], usage: {}, defaults: {} });
    }
  }

  useEffect(() => { loadMeta(); }, []);
  useEffect(() => { if (model) load(); }, [model, voice, instr]);

  async function generate(text) {
    setGenerating(g => ({ ...g, [text]: true }));
    try {
      await api.post('/admin/tts-audition/generate-or', { text, model, voice, instructions: instr });
      const d = await api.get(`/admin/tts-audition/or?${qs()}`);
      if (mountedRef.current) setData(d);
      loadMeta(); // refresh running usage
    } catch (e) {
      if (mountedRef.current) setError(e.message);
    }
    if (mountedRef.current) setGenerating(g => ({ ...g, [text]: false }));
  }

  async function generateAll() {
    if (!data?.rows) return;
    setGenAll(true);
    for (const row of data.rows) {
      if (!row.or_url && mountedRef.current) await generate(row.text);
    }
    if (mountedRef.current) setGenAll(false);
  }

  if (loading && !data) return <p style={{ fontSize: '.8rem', color: 'var(--text3)' }}>Loading audition data…</p>;

  const rows = data?.rows || [];
  const missing = rows.filter(r => !r.or_url).length;
  const cur = (meta?.models || []).find(m => m.id === model);
  const perChar = cur?.pricing ? Number(cur.pricing.prompt ?? cur.pricing.request ?? 0) : null;
  const u = meta?.usage?.[model];
  const spent = (u && perChar) ? u.chars * perChar : null;

  const field = { fontSize: '.75rem', padding: '.25rem .4rem', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--surface2)', color: 'var(--text1)' };

  return (
    <div>
      {data && !data.configured && (
        <p style={{ fontSize: '.78rem', color: 'var(--danger)' }}>
          OPENROUTER_API_KEY is not set. Run backend/scripts/set-openrouter-key.sh on the server, then restart the backend.
        </p>
      )}
      {error && <p style={{ fontSize: '.78rem', color: 'var(--danger)' }}>Error: {error}</p>}
      {meta?.error && <p style={{ fontSize: '.78rem', color: 'var(--text3)' }}>Model list unavailable: {meta.error}</p>}

      <div style={{ display: 'flex', gap: '.4rem', flexWrap: 'wrap', marginBottom: '.5rem' }}>
        <select style={{ ...field, flex: 2, minWidth: 180 }} value={model} onChange={e => setModel(e.target.value)}>
          {model && !(meta?.models || []).some(m => m.id === model) && <option value={model}>{model}</option>}
          {(meta?.models || []).map(m => <option key={m.id} value={m.id}>{m.id}</option>)}
        </select>
        <input style={{ ...field, flex: 1, minWidth: 90 }} value={voice} onChange={e => setVoice(e.target.value)} placeholder="voice (blank = clone Grandpa)" />
      </div>
      <textarea
        style={{ ...field, width: '100%', boxSizing: 'border-box', marginBottom: '.5rem' }}
        rows={2} value={instr} onChange={e => setInstr(e.target.value)}
        placeholder="Style instruction (models that support it)"
      />

      <div style={{ display: 'flex', alignItems: 'center', gap: '.5rem', marginBottom: '.5rem', flexWrap: 'wrap' }}>
        <span style={{ fontSize: '.75rem', color: 'var(--text2)' }}>
          {rows.length} phrases{missing > 0 && ` · ${missing} not rendered`}
          {perChar != null && ` · ${(perChar * 1e6).toFixed(2)} $/M chars`}
          {u && ` · ${u.calls} calls, ${u.chars} chars`}
          {spent != null && ` ≈ $${spent.toFixed(4)} (${(spent / u.calls).toFixed(5)}/clip)`}
        </span>
        {missing > 0 && (
          <button className="btn btn-sm btn-secondary" style={{ fontSize: '.72rem', padding: '.2rem .5rem' }}
                  onClick={generateAll} disabled={genAll || !data?.configured}>
            {genAll ? '⏳ Generating…' : `Render All (${missing})`}
          </button>
        )}
        <button className="btn btn-sm btn-secondary" style={{ fontSize: '.72rem', padding: '.2rem .5rem' }}
                onClick={() => { load(); loadMeta(); }} disabled={loading}>
          ↺ Refresh
        </button>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '.4rem' }}>
        {rows.map((row, i) => (
          <div key={i} style={{
            display: 'flex', alignItems: 'center', gap: '.5rem', flexWrap: 'wrap',
            padding: '.4rem .5rem', borderRadius: 6, background: 'var(--surface2)', fontSize: '.75rem',
          }}>
            <span style={{ flex: 1, color: 'var(--text1)', minWidth: 120 }}>
              {truncate(row.text)} <span style={{ color: 'var(--text3)' }}>({row.chars})</span>
            </span>
            <PlayButton url={row.standard_url} label="Std" />
            {row.or_url ? (
              <PlayButton url={row.or_url} label="OR" />
            ) : (
              <button className="btn btn-sm btn-secondary"
                      style={{ fontSize: '.7rem', padding: '.15rem .4rem', minWidth: 54 }}
                      onClick={() => generate(row.text)}
                      disabled={generating[row.text] || genAll || !data?.configured}>
                {generating[row.text] ? '⏳' : '+ OR'}
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

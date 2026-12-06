import React, { useState, useEffect } from 'react';
import { api } from '../../utils/api';
import PhotoPicker from '../common/PhotoPicker';

function EmojiOrIcon({ emoji, size = '1.3rem' }) {
  if (emoji && emoji.startsWith('/')) {
    return <img src={emoji} alt="" style={{ width: size, height: size, objectFit:'contain', flexShrink:0 }} />;
  }
  return <span style={{ fontSize: size }}>{emoji}</span>;
}

export default function PredefinedPicker({ onClose, onCreated }) {
  const [data, setData] = useState({ grouped: {}, flat: [] });
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState({});
  const [selected, setSelected] = useState(null);
  const [units, setUnits] = useState(1);
  const [photos, setPhotos] = useState([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    api.get('/predefined').then(d => { setData(d); setLoading(false); }).catch(console.error);
  }, []);

  function toggleCategory(cat) {
    setExpanded(prev => ({ ...prev, [cat]: !prev[cat] }));
  }

  function handleSelect(chore) {
    setSelected(chore);
    setUnits(chore.base_units || 1);
    setPhotos([]);
  }

  async function handleConfirm() {
    if (!selected || photos.length === 0) return;
    setSubmitting(true);
    setError('');
    try {
      const fd = new FormData();
      fd.append('predefined_id', selected.id);
      fd.append('units', units);
      photos.forEach(f => fd.append('images', f));
      await api.upload('/chores/predefined', fd);
      onCreated();
    } catch (err) {
      setError(err.message);
      setSubmitting(false);
    }
  }

  if (selected) {
    return (
      <div style={{ flex:1, minHeight:0, display:'flex', flexDirection:'column' }}>
        <div className="modal-header">
          <button className="btn btn-ghost btn-icon" onClick={() => setSelected(null)}>←</button>
          <h2 style={{ flex:1, display:'flex', alignItems:'center', gap:'.4rem' }}>
          <EmojiOrIcon emoji={selected.emoji} size="1.4rem" /> {selected.task_name}
        </h2>
        </div>
        <div className="modal-body" style={{ display:'flex', flexDirection:'column', gap:'1rem' }}>
          {selected.default_notes && (
            <div className="card">
              <div className="section-header">Instructions</div>
              <p style={{ fontSize:'.9rem', lineHeight:1.6 }}>{selected.default_notes}</p>
            </div>
          )}
          <div style={{ display:'flex', justifyContent:'space-between' }}>
            <span>Rate:</span>
            <span style={{ fontWeight:700, color:'var(--success)' }}>₢{selected.rate_per_unit}/unit</span>
          </div>

          {selected.advanced_pay && (
            <div className="form-group">
              <label className="form-label">Units (adjustable)</label>
              <input type="number" className="form-input" min="0" step="0.01"
                value={units}
                onChange={e => setUnits(parseFloat(e.target.value) || 0)}
                style={{ width:120 }}
              />
              <div style={{ fontSize:'.85rem', color:'var(--success)', marginTop:'.3rem' }}>
                Estimated: ₢{(units * selected.rate_per_unit).toFixed(2)}
              </div>
            </div>
          )}

          {/* Proof photo — required */}
          <div>
            <div style={{
              fontWeight: 600, marginBottom: '.4rem',
              color: photos.length === 0 ? 'var(--danger)' : 'var(--success)',
            }}>
              📷 Proof Photo{photos.length === 0 ? ' — required' : ` (${photos.length})`}
            </div>
            <PhotoPicker
              photos={photos}
              onChange={setPhotos}
              multiple
              userRole="child"
            />
          </div>

          {error && <div className="form-error">⚠️ {error}</div>}

          <button
            className="btn btn-success btn-lg w-full"
            onClick={handleConfirm}
            disabled={submitting || photos.length === 0}
          >
            {submitting ? '…Submitting' : photos.length === 0 ? '📷 Add a photo first' : '✓ Submit for Approval'}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div style={{ flex:1, minHeight:0, display:'flex', flexDirection:'column' }}>
      <div className="modal-header">
        <button className="btn btn-ghost btn-icon" onClick={onClose}>✕</button>
        <h2 style={{ flex:1 }}>Pick a Chore</h2>
      </div>
      <div className="modal-body">
        {loading && <div className="spinner" />}

        {Object.entries(data.grouped).map(([category, chores]) => (
          <div key={category} style={{ marginBottom:'.5rem' }}>
            <button
              onClick={() => toggleCategory(category)}
              style={{
                width:'100%', display:'flex', alignItems:'center', justifyContent:'space-between',
                padding:'.75rem 1rem', background:'var(--surface2)', border:'1px solid var(--border)',
                borderRadius:'var(--radius-sm)', cursor:'pointer', color:'var(--text)',
                fontWeight:600, fontSize:'.95rem',
              }}
            >
              <span>{category}</span>
              <span style={{ color:'var(--text2)' }}>{expanded[category] ? '▼' : '▶'} {chores.length}</span>
            </button>

            {expanded[category] && (
              <div style={{ border:'1px solid var(--border)', borderTop:'none', borderRadius:'0 0 var(--radius-sm) var(--radius-sm)', overflow:'hidden' }}>
                {chores.map(c => (
                  <button
                    key={c.id}
                    onClick={() => handleSelect(c)}
                    style={{
                      width:'100%', display:'flex', alignItems:'center', gap:'.75rem',
                      padding:'.75rem 1rem', background:'var(--surface)',
                      border:'none', borderBottom:'1px solid var(--border)',
                      cursor:'pointer', color:'var(--text)', textAlign:'left',
                    }}
                  >
                    <EmojiOrIcon emoji={c.emoji} size="1.3rem" />
                    <div style={{ flex:1 }}>
                      <div style={{ fontWeight:500 }}>{c.task_name}</div>
                      {c.default_notes && <div style={{ fontSize:'.78rem', color:'var(--text2)' }}>{c.default_notes.slice(0,50)}…</div>}
                    </div>
                    <div style={{ color:'var(--success)', fontWeight:700, whiteSpace:'nowrap' }}>
                      ₢{c.rate_per_unit}{c.advanced_pay ? '/unit' : ''}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

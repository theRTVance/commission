import React, { useState } from 'react';

const DUE_PRESETS = [
  { label: 'Today 5 PM',    getValue: () => todayAt(17) },
  { label: 'Tomorrow 9 AM', getValue: () => tomorrowAt(9) },
  { label: 'End of Week',   getValue: () => fridayAt(17) },
];

function localIso(d) {
  const yyyy = d.getFullYear();
  const mo   = String(d.getMonth()+1).padStart(2,'0');
  const dd   = String(d.getDate()).padStart(2,'0');
  const hh   = String(d.getHours()).padStart(2,'0');
  const mi   = String(d.getMinutes()).padStart(2,'0');
  return `${yyyy}-${mo}-${dd}T${hh}:${mi}`;
}
function todayAt(h)    { const d=new Date(); d.setHours(h,0,0,0); return localIso(d); }
function tomorrowAt(h) { const d=new Date(); d.setDate(d.getDate()+1); d.setHours(h,0,0,0); return localIso(d); }
function fridayAt(h)   { const d=new Date(); d.setDate(d.getDate()+(5-d.getDay()+7)%7||7); d.setHours(h,0,0,0); return localIso(d); }

export default function SchedulePicker({ initialValue, onSelect, onClose, renderExtra }) {
  const parseIso = (iso) => {
    if (!iso) return { dateStr: todayAt(17).slice(0,10), h24: 17, min: 0 };
    return { dateStr: iso.slice(0,10), h24: parseInt(iso.slice(11,13)), min: parseInt(iso.slice(14,16)) };
  };
  const init = parseIso(initialValue);

  const [dateStr, setDateStr]     = useState(init.dateStr);
  const [hour24, setHour24]       = useState(init.h24);
  const [minute, setMinute]       = useState(init.min);
  const [phase, setPhase]         = useState('hour'); // 'hour' | 'minute'
  const [deadlineEnf, setDeadlineEnf] = useState(false);
  const [editingField, setEditingField] = useState(null); // 'hour' | 'minute' | null

  const isPM       = hour24 >= 12;
  const displayH   = hour24 % 12 || 12;
  const CLOCK_SIZE = 240;
  const cx = CLOCK_SIZE / 2;
  const cy = CLOCK_SIZE / 2;
  const R  = 92;

  function applyPreset(preset) {
    const val = preset.getValue();
    if (!val) return;
    setDateStr(val.slice(0,10));
    setHour24(parseInt(val.slice(11,13)));
    setMinute(parseInt(val.slice(14,16)));
    setPhase('hour');
  }

  function toggleAMPM() {
    setHour24(h => h < 12 ? h + 12 : h - 12);
  }

  function selectHour(h) {
    const h24 = isPM ? (h === 12 ? 12 : h + 12) : (h === 12 ? 0 : h);
    setHour24(h24);
    setPhase('minute');
  }

  function commitHourTyped(raw) {
    const n = parseInt(raw, 10);
    if (isNaN(n) || n < 1 || n > 12) { setEditingField(null); return; }
    const h24 = isPM ? (n === 12 ? 12 : n + 12) : (n === 12 ? 0 : n);
    setHour24(h24);
    setPhase('minute');
    setEditingField(null);
  }

  function commitMinuteTyped(raw) {
    const n = parseInt(raw, 10);
    if (!isNaN(n) && n >= 0 && n <= 59) setMinute(n);
    setEditingField(null);
  }

  function handleConfirm() {
    const hh = String(hour24).padStart(2,'0');
    const mm = String(minute).padStart(2,'0');
    onSelect(`${dateStr}T${hh}:${mm}`, deadlineEnf);
    onClose();
  }

  const HOURS   = [12,1,2,3,4,5,6,7,8,9,10,11];
  const MINUTES = [0,5,10,15,20,25,30,35,40,45,50,55];

  function clockItems() {
    if (phase === 'hour') {
      return HOURS.map((h, i) => {
        const angle  = (i * 30 - 90) * Math.PI / 180;
        const x = cx + R * Math.cos(angle);
        const y = cy + R * Math.sin(angle);
        const selected = displayH === h;
        return (
          <g key={h} onClick={() => selectHour(h)} style={{ cursor:'pointer' }}>
            <circle cx={x} cy={y} r={22}
              fill={selected ? 'var(--accent)' : 'rgba(255,255,255,.06)'}
              stroke={selected ? 'var(--accent)' : 'var(--border)'}
              strokeWidth="1.5" />
            <text x={x} y={y} textAnchor="middle" dominantBaseline="central"
              fill={selected ? '#fff' : 'var(--text)'}
              fontSize="15" fontWeight={selected ? '700' : '500'}>{h}</text>
          </g>
        );
      });
    } else {
      return MINUTES.map((m, i) => {
        const angle  = (i * 30 - 90) * Math.PI / 180;
        const x = cx + R * Math.cos(angle);
        const y = cy + R * Math.sin(angle);
        const selected = minute === m;
        return (
          <g key={m} onClick={() => setMinute(m)} style={{ cursor:'pointer' }}>
            <circle cx={x} cy={y} r={22}
              fill={selected ? 'var(--accent)' : 'rgba(255,255,255,.06)'}
              stroke={selected ? 'var(--accent)' : 'var(--border)'}
              strokeWidth="1.5" />
            <text x={x} y={y} textAnchor="middle" dominantBaseline="central"
              fill={selected ? '#fff' : 'var(--text)'}
              fontSize="13" fontWeight={selected ? '700' : '500'}>{String(m).padStart(2,'0')}</text>
          </g>
        );
      });
    }
  }

  function clockHand() {
    const angle = phase === 'hour'
      ? ((displayH % 12) / 12 * 360 - 90) * Math.PI / 180
      : (minute / 60 * 360 - 90) * Math.PI / 180;
    return <line x1={cx} y1={cy} x2={cx + 58 * Math.cos(angle)} y2={cy + 58 * Math.sin(angle)}
      stroke="var(--accent)" strokeWidth="3" strokeLinecap="round" />;
  }

  return (
    <div style={{ flex:1, minHeight:0, display:'flex', flexDirection:'column' }}>
      <div className="modal-header">
        <button className="btn btn-ghost btn-icon" onClick={onClose}>← Back</button>
        <h2 style={{ flex:1 }}>📅 Schedule</h2>
        {initialValue && (
          <button className="btn btn-ghost btn-sm" onClick={() => { onSelect('', false); onClose(); }}>Clear</button>
        )}
      </div>

      <div className="modal-body" style={{ display:'flex', flexDirection:'column', gap:'1rem' }}>

        {/* Presets */}
        <div>
          <div className="form-label" style={{ marginBottom:'.4rem' }}>Quick Pick</div>
          <div style={{ display:'flex', gap:'.5rem', flexWrap:'wrap' }}>
            {DUE_PRESETS.map(p => (
              <button key={p.label} className="btn btn-sm btn-secondary" onClick={() => applyPreset(p)}>{p.label}</button>
            ))}
          </div>
        </div>

        {/* Date input */}
        <div className="form-group">
          <label className="form-label">Date</label>
          <input type="date" className="form-input"
            value={dateStr}
            onChange={e => setDateStr(e.target.value)} />
        </div>

        {/* Time display + AM/PM */}
        <div style={{ textAlign:'center' }}>
          <div style={{ fontSize:'2.75rem', fontWeight:700, letterSpacing:'.05em', marginBottom:'.5rem',
                        display:'flex', alignItems:'center', justifyContent:'center', gap:'.1rem' }}>

            {/* Hour — click to edit with keyboard */}
            {editingField === 'hour' ? (
              <input type="number" min="1" max="12" autoFocus
                defaultValue={displayH}
                style={{
                  width:'3.5rem', fontSize:'2.75rem', fontWeight:700, textAlign:'center',
                  background:'var(--surface2)', border:'2px solid var(--accent)',
                  borderRadius:6, color:'var(--accent2)', padding:'0 .1rem',
                }}
                onBlur={e => commitHourTyped(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') commitHourTyped(e.target.value);
                  if (e.key === 'Escape') setEditingField(null);
                }}
              />
            ) : (
              <span
                onClick={() => { setPhase('hour'); setEditingField('hour'); }}
                title="Click to type hour"
                style={{ cursor:'text', color: phase==='hour' ? 'var(--accent2)' : 'var(--text)',
                         borderBottom: phase==='hour' ? '2px solid var(--accent)' : '2px solid transparent',
                         paddingBottom:'2px', userSelect:'none' }}>
                {String(displayH).padStart(2,'0')}
              </span>
            )}

            <span style={{ color:'var(--text2)', margin:'0 .1rem' }}>:</span>

            {/* Minute — click to edit with keyboard */}
            {editingField === 'minute' ? (
              <input type="number" min="0" max="59" autoFocus
                defaultValue={minute}
                style={{
                  width:'3.5rem', fontSize:'2.75rem', fontWeight:700, textAlign:'center',
                  background:'var(--surface2)', border:'2px solid var(--accent)',
                  borderRadius:6, color:'var(--accent2)', padding:'0 .1rem',
                }}
                onBlur={e => commitMinuteTyped(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') commitMinuteTyped(e.target.value);
                  if (e.key === 'Escape') setEditingField(null);
                }}
              />
            ) : (
              <span
                onClick={() => { setPhase('minute'); setEditingField('minute'); }}
                title="Click to type minute"
                style={{ cursor:'text', color: phase==='minute' ? 'var(--accent2)' : 'var(--text)',
                         borderBottom: phase==='minute' ? '2px solid var(--accent)' : '2px solid transparent',
                         paddingBottom:'2px', userSelect:'none' }}>
                {String(minute).padStart(2,'0')}
              </span>
            )}
          </div>

          <div style={{ display:'flex', gap:'.5rem', justifyContent:'center' }}>
            <button className={`btn btn-sm ${!isPM ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => { if (isPM) toggleAMPM(); }}>AM</button>
            <button className={`btn btn-sm ${isPM ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => { if (!isPM) toggleAMPM(); }}>PM</button>
          </div>
          <div style={{ fontSize:'.78rem', color:'var(--text2)', marginTop:'.4rem' }}>
            {editingField ? 'Type a value, then press Enter' : phase === 'hour' ? 'Tap clock or click digits to type' : 'Tap clock or click digits to type'}
          </div>
        </div>

        {/* Analog clock face */}
        <div style={{ display:'flex', justifyContent:'center' }}>
          <svg width={CLOCK_SIZE} height={CLOCK_SIZE} viewBox={`0 0 ${CLOCK_SIZE} ${CLOCK_SIZE}`}
            style={{ userSelect:'none', touchAction:'pan-y' }}>
            <circle cx={cx} cy={cy} r={cx - 4} fill="var(--surface2)" stroke="var(--border)" strokeWidth="1.5" />
            {clockItems()}
            <circle cx={cx} cy={cy} r={5} fill="var(--accent)" />
            {clockHand()}
          </svg>
        </div>

        {/* Deadline enforcement */}
        <label className="toggle">
          <input type="checkbox" checked={deadlineEnf}
            onChange={e => setDeadlineEnf(e.target.checked)} />
          <div className="toggle-track"><div className="toggle-thumb" /></div>
          <span style={{ fontSize:'.9rem' }}>Forfeit payment if deadline missed</span>
        </label>

        <div style={{ height:'.5rem' }} />

        {renderExtra && renderExtra(`${dateStr}T${String(hour24).padStart(2,'0')}:${String(minute).padStart(2,'0')}`)}

      </div>

      <div className="modal-footer">
        <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" style={{ flex:1 }} onClick={handleConfirm}>
          Set Schedule
        </button>
      </div>
    </div>
  );
}

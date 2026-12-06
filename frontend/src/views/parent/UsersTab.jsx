import React, { useState, useEffect, useCallback } from 'react';
import { api } from '../../utils/api';
import { useAuth } from '../../hooks/useAuth';
import ModalOverlay from '../../components/common/ModalOverlay';

const COLORS = [
  '#7c3aed','#2563eb','#0891b2','#059669',
  '#d97706','#dc2626','#db2777','#6d28d9',
];

export default function UsersTab() {
  const { user: me } = useAuth();
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(false);
  const [editUser, setEditUser] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    try { setUsers(await api.get('/users')); } catch(e) { console.error(e); }
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  function getInitials(name) {
    return name.split(' ').map(n=>n[0]).join('').toUpperCase().slice(0,2);
  }

  return (
    <div className="page-content">
      <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:'1rem' }}>
        <h2 style={{ fontSize:'1.1rem' }}>Family Members</h2>
        {me.role === 'admin' && (
          <button className="btn btn-primary btn-sm" onClick={() => setShowAdd(true)}>+ Add User</button>
        )}
      </div>

      {loading && <div className="spinner" />}

      <div style={{ display:'flex', flexDirection:'column', gap:'.75rem' }}>
        {users.map(u => (
          <div key={u.id} className="card" style={{ display:'flex', alignItems:'center', gap:'1rem' }}>
            <div style={{
              width:48, height:48, borderRadius:'50%',
              background: u.avatar_color || '#7c3aed',
              display:'flex', alignItems:'center', justifyContent:'center',
              fontWeight:700, fontSize:'1rem', color:'#fff', flexShrink:0,
            }}>{getInitials(u.name)}</div>

            <div style={{ flex:1, minWidth:0 }}>
              <div style={{ fontWeight:600, display:'flex', alignItems:'center', gap:'.4rem' }}>
                {u.name}
                {!u.is_active && <span className="badge badge-red">Disabled</span>}
              </div>
              <div style={{ fontSize:'.82rem', color:'var(--text2)', textTransform:'capitalize' }}>
                {u.role} · {u.active_chores || 0} active chore(s)
              </div>
              {u.email && <div style={{ fontSize:'.78rem', color:'var(--text2)' }}>{u.email}</div>}
            </div>

            {me.role === 'admin' && (
              <button className="btn btn-ghost btn-sm" onClick={() => setEditUser(u)}>Edit</button>
            )}
          </div>
        ))}
      </div>

      {showAdd && (
        <ModalOverlay onClose={() => setShowAdd(false)}>
          <UserForm onClose={() => setShowAdd(false)} onSaved={() => { load(); setShowAdd(false); }} />
        </ModalOverlay>
      )}

      {editUser && (
        <ModalOverlay onClose={() => setEditUser(null)}>
          <UserForm user={editUser} onClose={() => setEditUser(null)} onSaved={() => { load(); setEditUser(null); }} />
        </ModalOverlay>
      )}
    </div>
  );
}

const DAYS = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];

function UserForm({ user, onClose, onSaved }) {
  const isEdit = !!user;
  const [name, setName] = useState(user?.name || '');
  const [email, setEmail] = useState(user?.email || '');
  const [role, setRole] = useState(user?.role || 'child');
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [avatarColor, setAvatarColor] = useState(user?.avatar_color || COLORS[0]);
  const [isActive, setIsActive] = useState(user?.is_active !== false);
  const [preferredPayday, setPreferredPayday] = useState(
    user?.preferred_payday !== undefined ? user.preferred_payday : null
  );
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  // Notification settings
  const [sleepStart, setSleepStart] = useState(user?.notification_settings?.sleep_start || '21:00');
  const [sleepEnd,   setSleepEnd]   = useState(user?.notification_settings?.sleep_end   || '07:00');
  const ns0 = user?.notification_settings || {};
  const [schoolWindows, setSchoolWindows] = useState(
    Array.isArray(ns0.school_windows) ? ns0.school_windows
      : [{ days:[1,2,3,4,5], start: ns0.school_start || '08:00', end: ns0.school_end || '14:30' }]
  );
  const [schoolExceptions, setSchoolExceptions] = useState(Array.isArray(ns0.school_exceptions) ? ns0.school_exceptions : []);
  const [schoolYearEnd, setSchoolYearEnd] = useState(ns0.school_year_end || '');
  const [newException, setNewException] = useState('');
  const [blockSchool,setBlockSchool]= useState(user?.notification_settings?.school_notifications_blocked !== false);

  async function handleSave() {
    setError('');
    if (!name.trim()) return setError('Name is required');
    if (!isEdit && pin.length !== 4) return setError('PIN must be 4 digits');
    if (!isEdit && pin !== confirmPin) return setError('PINs do not match');
    if (pin && pin !== confirmPin) return setError('PINs do not match');

    setSaving(true);
    try {
      const body = {
        name: name.trim(), email: email || null, role,
        avatar_color: avatarColor, is_active: isActive,
        preferred_payday: preferredPayday,
        notification_settings: {
          sleep_start: sleepStart, sleep_end: sleepEnd,
          school_windows: schoolWindows,
          school_exceptions: schoolExceptions,
          school_year_end: schoolYearEnd || null,
          school_notifications_blocked: blockSchool,
        },
      };
      if (pin && pin.length !== 4) return setError("PIN must be 4 digits");
      if (pin) body.pin = pin;

      if (isEdit) {
        await api.patch(`/users/${user.id}`, body);
      } else {
        await api.post('/users', { ...body, pin });
      }
      onSaved();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div style={{ height:'100%', display:'flex', flexDirection:'column' }}>
      <div className="modal-header">
        <button className="btn btn-ghost btn-icon" onClick={onClose}>✕</button>
        <h2 style={{ flex:1 }}>{isEdit ? 'Edit User' : 'Add User'}</h2>
        <button className="btn btn-primary" onClick={handleSave} disabled={saving}>
          {saving ? '…' : '✓ Save'}
        </button>
      </div>

      <div className="modal-body" style={{ display:'flex', flexDirection:'column', gap:'1rem' }}>
        {error && <div className="form-error" style={{ padding:'.5rem', background:'rgba(239,68,68,.1)', borderRadius:8 }}>⚠️ {error}</div>}

        {/* Avatar color */}
        <div className="form-group">
          <label className="form-label">Avatar Color</label>
          <div style={{ display:'flex', gap:'.4rem', flexWrap:'wrap' }}>
            {COLORS.map(c => (
              <button key={c} onClick={() => setAvatarColor(c)} style={{
                width:32, height:32, borderRadius:'50%', background:c, border:'none',
                cursor:'pointer', outline: avatarColor===c ? '3px solid #fff' : 'none',
                outlineOffset:2,
              }} />
            ))}
          </div>
        </div>

        <div className="form-group">
          <label className="form-label">Name *</label>
          <input className="form-input" value={name} onChange={e => setName(e.target.value)} placeholder="Full name" />
        </div>

        <div className="form-group">
          <label className="form-label">Email (optional)</label>
          <input className="form-input" type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="user@email.com" />
        </div>

        <div className="form-group">
          <label className="form-label">Role</label>
          <select className="form-select" value={role} onChange={e => setRole(e.target.value)}>
            <option value="child">Child</option>
            <option value="parent">Parent</option>
            <option value="admin">Admin</option>
            <option value="kiosk">Kiosk (read-only display)</option>
          </select>
        </div>

        {(role === 'child' || (isEdit && user?.role === 'child')) && (
          <div className="form-group">
            <label className="form-label">
              Preferred Pay Day
              <span style={{ fontSize:'.8rem', color:'var(--text2)', marginLeft:'.4rem' }}>(optional — overrides family default)</span>
            </label>
            <div style={{ display:'flex', gap:'.4rem', flexWrap:'wrap' }}>
              {DAYS.map((d, i) => (
                <button
                  key={i} type="button"
                  className={`btn btn-sm ${preferredPayday === i ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => setPreferredPayday(preferredPayday === i ? null : i)}
                  style={{ minWidth:40 }}
                >
                  {d.slice(0,3)}
                </button>
              ))}
            </div>
            <div style={{ fontSize:'.78rem', color:'var(--text2)', marginTop:'.3rem' }}>
              {preferredPayday !== null ? `${DAYS[preferredPayday]} selected` : 'None — using family default'}
            </div>
          </div>
        )}

        <div className="form-group">
          <label className="form-label">{isEdit ? 'New PIN (leave blank to keep)' : 'PIN * (4 digits)'}</label>
          <input className="form-input" type="password" inputMode="numeric" maxLength={4}
            value={pin} onChange={e => setPin(e.target.value.replace(/\D/g, ""))} placeholder="4-digit PIN" />
        </div>

        {(pin || !isEdit) && (
          <div className="form-group">
            <label className="form-label">Confirm PIN</label>
            <input className="form-input" type="password" inputMode="numeric" maxLength={4}
              value={confirmPin} onChange={e => setConfirmPin(e.target.value.replace(/\D/g, ""))} placeholder="Repeat PIN" />
          </div>
        )}

        {isEdit && (
          <label className="toggle">
            <input type="checkbox" checked={isActive} onChange={e => setIsActive(e.target.checked)} />
            <div className="toggle-track"><div className="toggle-thumb" /></div>
            <span>Account active</span>
          </label>
        )}

        {/* Notification schedule */}
        <div className="section-header" style={{ marginTop:'.5rem' }}>🔔 Notification Schedule</div>

        <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'.75rem' }}>
          <div className="form-group">
            <label className="form-label">Sleep Start</label>
            <input type="time" className="form-input" value={sleepStart} onChange={e => setSleepStart(e.target.value)} />
          </div>
          <div className="form-group">
            <label className="form-label">Sleep End</label>
            <input type="time" className="form-input" value={sleepEnd} onChange={e => setSleepEnd(e.target.value)} />
          </div>
        </div>

        <div className="form-label" style={{ marginTop:'.5rem' }}>School windows</div>
        {schoolWindows.map((w, i) => (
          <div key={i} style={{ border:'1px solid var(--border, #444)', borderRadius:8, padding:'.5rem', marginBottom:'.5rem' }}>
            <div style={{ display:'flex', gap:'.25rem', flexWrap:'wrap', marginBottom:'.4rem' }}>
              {['Su','Mo','Tu','We','Th','Fr','Sa'].map((d, di) => (
                <button type="button" key={di}
                  className={w.days.includes(di) ? 'btn btn-primary' : 'btn'}
                  style={{ padding:'.2rem .5rem', fontSize:'.8rem' }}
                  onClick={() => setSchoolWindows(ws => ws.map((x, xi) => xi !== i ? x : {
                    ...x, days: x.days.includes(di) ? x.days.filter(n => n !== di) : [...x.days, di].sort(),
                  }))}>{d}</button>
              ))}
            </div>
            <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr auto', gap:'.5rem', alignItems:'center' }}>
              <input type="time" className="form-input" value={w.start}
                onChange={e => setSchoolWindows(ws => ws.map((x, xi) => xi === i ? { ...x, start:e.target.value } : x))} />
              <input type="time" className="form-input" value={w.end}
                onChange={e => setSchoolWindows(ws => ws.map((x, xi) => xi === i ? { ...x, end:e.target.value } : x))} />
              <button type="button" className="btn" onClick={() => setSchoolWindows(ws => ws.filter((_, xi) => xi !== i))}>✕</button>
            </div>
          </div>
        ))}
        <button type="button" className="btn" onClick={() => setSchoolWindows(ws => [...ws, { days:[1,2,3,4,5], start:'08:00', end:'14:30' }])}>+ Add window</button>

        <div className="form-group" style={{ marginTop:'.75rem' }}>
          <label className="form-label">No-school days (notifications stay on)</label>
          <div style={{ display:'flex', gap:'.5rem' }}>
            <input type="date" className="form-input" value={newException} onChange={e => setNewException(e.target.value)} />
            <button type="button" className="btn" onClick={() => {
              if (newException && !schoolExceptions.includes(newException)) setSchoolExceptions(x => [...x, newException].sort());
              setNewException('');
            }}>Add</button>
          </div>
          <div style={{ display:'flex', gap:'.35rem', flexWrap:'wrap', marginTop:'.4rem' }}>
            {schoolExceptions.map(d => (
              <button type="button" key={d} className="btn" style={{ fontSize:'.8rem', padding:'.15rem .5rem' }}
                onClick={() => setSchoolExceptions(x => x.filter(y => y !== d))}>{d} ✕</button>
            ))}
          </div>
        </div>

        <div className="form-group">
          <label className="form-label">Last day of school year (optional)</label>
          <input type="date" className="form-input" value={schoolYearEnd} onChange={e => setSchoolYearEnd(e.target.value)} />
        </div>

        <label className="toggle">
          <input type="checkbox" checked={blockSchool} onChange={e => setBlockSchool(e.target.checked)} />
          <div className="toggle-track"><div className="toggle-thumb" /></div>
          <span style={{ fontSize:'.9rem' }}>Block notifications during school hours</span>
        </label>

        <div style={{ height:'.5rem' }} />
      </div>
    </div>
  );
}

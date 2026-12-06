import React, { useState } from 'react';
import SchedulePicker from './SchedulePicker';

const PRESETS = [
  { type: 'preset_15m', label: '15 min before' },
  { type: 'preset_1h',  label: '1 hr before'   },
  { type: 'preset_1d',  label: '1 day before'   },
];

/**
 * ReminderPicker — lets user select preset reminder offsets and/or custom times.
 *
 * Props:
 *   dueDate    — ISO string of the chore's due date (required for presets)
 *   value      — array of reminder specs: [{ type, remind_at? }]
 *   onChange   — called with new array of reminder specs
 */
export default function ReminderPicker({ dueDate, value = [], onChange }) {
  const [showCustom, setShowCustom] = useState(false);

  const activePresets = new Set(value.filter(r => r.type !== 'custom').map(r => r.type));
  const customReminders = value.filter(r => r.type === 'custom');

  function togglePreset(type) {
    if (activePresets.has(type)) {
      onChange(value.filter(r => r.type !== type));
    } else {
      onChange([...value, { type }]);
    }
  }

  function addCustom(isoStr) {
    if (!isoStr) return;
    onChange([...value, { type: 'custom', remind_at: isoStr }]);
    setShowCustom(false);
  }

  function removeCustom(remindAt) {
    onChange(value.filter(r => !(r.type === 'custom' && r.remind_at === remindAt)));
  }

  const hasAny = value.length > 0;

  if (showCustom) {
    return (
      <SchedulePicker
        initialValue={dueDate}
        onSelect={(val) => addCustom(val)}
        onClose={() => setShowCustom(false)}
      />
    );
  }

  return (
    <div>
      {/* Preset buttons */}
      <div style={{ display: 'flex', gap: '.4rem', flexWrap: 'wrap', marginBottom: '.6rem' }}>
        {PRESETS.map(({ type, label }) => {
          const active = activePresets.has(type);
          const disabled = !dueDate; // can't set preset without a due date
          return (
            <button
              key={type}
              type="button"
              className={`btn btn-sm ${active ? 'btn-primary' : 'btn-secondary'}`}
              style={{ opacity: disabled ? 0.4 : 1 }}
              disabled={disabled}
              onClick={() => togglePreset(type)}
              title={disabled ? 'Set a due date first' : undefined}
            >
              {active ? '✓ ' : ''}{label}
            </button>
          );
        })}
        <button
          type="button"
          className="btn btn-sm btn-secondary"
          onClick={() => setShowCustom(true)}
        >
          + Custom
        </button>
      </div>

      {/* Active reminder chips */}
      {hasAny && (
        <div style={{ display: 'flex', gap: '.35rem', flexWrap: 'wrap' }}>
          {customReminders.map(r => (
            <div key={r.remind_at} style={{
              display: 'flex', alignItems: 'center', gap: '.3rem',
              padding: '.2rem .55rem', borderRadius: 999,
              background: 'rgba(124,58,237,.18)', border: '1px solid rgba(124,58,237,.35)',
              fontSize: '.78rem', color: 'var(--accent2)',
            }}>
              🔔 {new Date(r.remind_at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
              <button
                type="button"
                onClick={() => removeCustom(r.remind_at)}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', padding: 0, fontSize: '.8rem', lineHeight: 1 }}
              >✕</button>
            </div>
          ))}
        </div>
      )}

      {!dueDate && (
        <div style={{ fontSize: '.78rem', color: 'var(--text3)', marginTop: '.25rem' }}>
          Set a due date to enable preset reminders.
        </div>
      )}
    </div>
  );
}

import React, { useState, useEffect } from 'react';

const PIN_LENGTH = 4;
const KEYS = [
  '1','2','3',
  '4','5','6',
  '7','8','9',
  '','0','⌫',
];

export default function PinPad({ onComplete, error, loading }) {
  const [pin, setPin] = useState('');

  // Physical keyboard support
  useEffect(() => {
    function onKey(e) {
      if (e.key >= '0' && e.key <= '9') handleKey(e.key);
      if (e.key === 'Backspace') handleKey('⌫');
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pin]);

  function handleKey(k) {
    if (loading) return;
    if (k === '⌫') {
      setPin(p => p.slice(0, -1));
      return;
    }
    if (!k) return;
    const next = pin + k;
    setPin(next);
    if (next.length === PIN_LENGTH) {
      onComplete(next);
      setPin('');
    }
  }

  return (
    <div style={{ width:'100%', maxWidth:300, margin:'0 auto' }}>
      {/* Dots */}
      <div className="pin-display">
        {Array.from({ length: PIN_LENGTH }).map((_, i) => (
          <div key={i} className={`pin-dot ${i < pin.length ? 'filled' : ''}`} />
        ))}
      </div>

      {/* Error */}
      {error && (
        <div style={{ textAlign:'center', color:'var(--danger)', fontSize:'.9rem', marginBottom:'.75rem' }}>
          ⚠️ {error}
        </div>
      )}

      {/* Grid */}
      <div className="pin-grid">
        {KEYS.map((k, i) => (
          <button
            key={i}
            className="pin-btn"
            onClick={() => handleKey(k)}
            disabled={loading || k === ''}
            style={{ opacity: k === '' ? 0 : 1, pointerEvents: k === '' ? 'none' : 'auto' }}
          >
            {k}
          </button>
        ))}
      </div>
    </div>
  );
}

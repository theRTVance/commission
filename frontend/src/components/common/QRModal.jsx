import React, { useEffect, useRef } from 'react';
import QRCode from 'qrcode';

export default function QRModal({ onClose }) {
  const canvasRef = useRef();
  const url = window.location.origin;

  useEffect(() => {
    QRCode.toCanvas(canvasRef.current, url, {
      width: 240,
      margin: 2,
      color: { dark: '#ffffff', light: '#1e1b2e' },
    });
  }, [url]);

  return (
    <div style={{
      position:'fixed', inset:0, zIndex:500,
      background:'rgba(0,0,0,.7)', backdropFilter:'blur(4px)',
      display:'flex', alignItems:'center', justifyContent:'center',
    }} onClick={onClose}>
      <div style={{
        background:'var(--surface)', border:'1px solid var(--border)',
        borderRadius:'var(--radius)', padding:'1.5rem',
        display:'flex', flexDirection:'column', alignItems:'center', gap:'1rem',
        maxWidth:300,
      }} onClick={e => e.stopPropagation()}>
        <div style={{ fontWeight:700, fontSize:'1.05rem' }}>📲 Join Commission</div>
        <canvas ref={canvasRef} style={{ borderRadius:8 }} />
        <div style={{ fontSize:'.78rem', color:'var(--text2)', textAlign:'center', wordBreak:'break-all' }}>
          {url}
        </div>
        <p style={{ fontSize:'.8rem', color:'var(--text2)', textAlign:'center', margin:0 }}>
          Scan with a phone or tablet on the same WiFi
        </p>
        <button className="btn btn-secondary w-full" onClick={onClose}>Close</button>
      </div>
    </div>
  );
}

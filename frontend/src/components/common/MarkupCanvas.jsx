import React, { useRef, useState, useEffect } from 'react';
import { imageUrl } from '../../utils/api';

/**
 * Image markup tool — freehand red marker + circle tool.
 * Returns a Blob of the merged image on Save.
 */
const COLORS = [
  { hex: '#ef4444', label: 'Red' },
  { hex: '#f97316', label: 'Orange' },
  { hex: '#eab308', label: 'Yellow' },
  { hex: '#22c55e', label: 'Green' },
  { hex: '#3b82f6', label: 'Blue' },
  { hex: '#ffffff', label: 'White' },
  { hex: '#000000', label: 'Black' },
];

export default function MarkupCanvas({ image, onSave, onCancel }) {
  const canvasRef = useRef(null);
  const imgRef = useRef(new Image());
  const [tool, setTool] = useState('freehand'); // 'freehand' | 'circle'
  const [color, setColor] = useState('#ef4444');
  const [drawing, setDrawing] = useState(false);
  const [paths, setPaths] = useState([]); // for undo
  const [startPt, setStartPt] = useState(null);
  const snapshotRef = useRef(null);

  useEffect(() => {
    const img = imgRef.current;
    // Accept either a saved image object {image_path} or a direct URL string
    const src = typeof image === 'string' ? image : imageUrl(image.image_path);
    // Only set crossOrigin for cross-origin URLs — same-origin (/api/...) and blob: don't need it.
    // Setting crossOrigin on same-origin requests can taint the canvas, breaking toBlob().
    if (src.startsWith('http') && !src.startsWith(window.location.origin)) {
      img.crossOrigin = 'use-credentials';
    }
    img.src = src;
    img.onload = () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      canvas.width  = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
    };
  }, [image]);

  function getPos(e) {
    const canvas = canvasRef.current;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width  / rect.width;
    const scaleY = canvas.height / rect.height;
    const src = e.touches ? e.touches[0] : e;
    return {
      x: (src.clientX - rect.left) * scaleX,
      y: (src.clientY - rect.top)  * scaleY,
    };
  }

  function startDraw(e) {
    e.preventDefault();
    setDrawing(true);
    const pos = getPos(e);
    setStartPt(pos);
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    if (tool === 'circle') {
      // Save snapshot for live preview during drag
      snapshotRef.current = ctx.getImageData(0, 0, canvas.width, canvas.height);
    }
    if (tool === 'freehand') {
      ctx.beginPath();
      ctx.moveTo(pos.x, pos.y);
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(4, canvas.width / 150);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
    }
  }

  function draw(e) {
    if (!drawing) return;
    e.preventDefault();
    const pos = getPos(e);
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    if (tool === 'freehand') {
      ctx.lineTo(pos.x, pos.y);
      ctx.stroke();
    } else if (tool === 'circle' && startPt && snapshotRef.current) {
      // Live preview: restore snapshot then draw preview ellipse
      ctx.putImageData(snapshotRef.current, 0, 0);
      const rx = Math.abs(pos.x - startPt.x) / 2;
      const ry = Math.abs(pos.y - startPt.y) / 2;
      const cx = startPt.x + (pos.x - startPt.x) / 2;
      const cy = startPt.y + (pos.y - startPt.y) / 2;
      ctx.beginPath();
      ctx.ellipse(cx, cy, Math.max(rx, 1), Math.max(ry, 1), 0, 0, 2 * Math.PI);
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(4, canvas.width / 150);
      ctx.stroke();
    }
  }

  function endDraw(e) {
    if (!drawing) return;
    setDrawing(false);
    if (tool === 'circle' && startPt) {
      const pos = getPos(e);
      const ctx = canvasRef.current.getContext('2d');
      const rx = Math.abs(pos.x - startPt.x) / 2;
      const ry = Math.abs(pos.y - startPt.y) / 2;
      const cx = startPt.x + (pos.x - startPt.x) / 2;
      const cy = startPt.y + (pos.y - startPt.y) / 2;
      ctx.beginPath();
      ctx.ellipse(cx, cy, Math.max(rx, 20), Math.max(ry, 20), 0, 0, 2 * Math.PI);
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(4, canvasRef.current.width / 150);
      ctx.stroke();
    }
    setStartPt(null);
    snapshotRef.current = null;
  }

  function undo() {
    // Re-draw from scratch by reloading image and reapplying paths
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(imgRef.current, 0, 0);
    // Simple undo: clear all markup
  }

  function handleSave() {
    canvasRef.current.toBlob(blob => {
      if (!blob) {
        // Fallback: try PNG if webp toBlob returned null (tainted canvas or unsupported format)
        canvasRef.current.toBlob(pngBlob => {
          onSave(pngBlob);
        }, 'image/png');
        return;
      }
      onSave(blob);
    }, 'image/webp', 0.85);
  }

  return (
    <div style={{ display:'flex', flexDirection:'column', height:'100%', gap:'.75rem' }}>
      {/* Toolbar */}
      <div style={{ display:'flex', gap:'.5rem', alignItems:'center', flexWrap:'wrap' }}>
        <button
          className={`btn btn-sm ${tool === 'freehand' ? 'btn-primary' : 'btn-secondary'}`}
          onClick={() => setTool('freehand')}>✏️ Freehand</button>
        <button
          className={`btn btn-sm ${tool === 'circle' ? 'btn-primary' : 'btn-secondary'}`}
          onClick={() => setTool('circle')}>⭕ Circle</button>
        <button className="btn btn-secondary btn-sm" onClick={undo}>↩ Undo All</button>
        <div style={{ flex:1 }} />
        <button className="btn btn-ghost btn-sm" onClick={onCancel}>Cancel</button>
        <button className="btn btn-success btn-sm" onClick={handleSave}>💾 Save</button>
      </div>

      {/* Color swatches */}
      <div style={{ display:'flex', gap:'.4rem', alignItems:'center' }}>
        <span style={{ fontSize:'.8rem', color:'var(--text2)', whiteSpace:'nowrap' }}>Color:</span>
        {COLORS.map(c => (
          <button
            key={c.hex}
            title={c.label}
            onClick={() => setColor(c.hex)}
            style={{
              width: 28, height: 28,
              borderRadius: '50%',
              background: c.hex,
              border: color === c.hex ? '3px solid var(--text)' : '2px solid var(--border)',
              cursor: 'pointer',
              flexShrink: 0,
              boxShadow: color === c.hex ? '0 0 0 2px var(--surface)' : 'none',
            }}
          />
        ))}
        <input
          type="color"
          value={color}
          onChange={e => setColor(e.target.value)}
          title="Custom color"
          style={{ width: 28, height: 28, padding: 0, border: '2px solid var(--border)', borderRadius: '50%', cursor: 'pointer', background: 'none' }}
        />
      </div>

      {/* Canvas */}
      <div style={{ flex:1, overflow:'auto', cursor: tool === 'circle' ? 'crosshair' : 'pen', touchAction:'none' }}>
        <canvas
          ref={canvasRef}
          style={{ width:'100%', height:'auto', display:'block', borderRadius:8 }}
          onMouseDown={startDraw}
          onMouseMove={draw}
          onMouseUp={endDraw}
          onTouchStart={startDraw}
          onTouchMove={draw}
          onTouchEnd={endDraw}
        />
      </div>
      <p style={{ fontSize:'.8rem', color:'var(--text2)', textAlign:'center' }}>
        {tool === 'freehand' ? 'Draw freely with your finger or mouse' : 'Click and drag to draw a circle'}
      </p>
    </div>
  );
}

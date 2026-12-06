import React, { useState } from 'react';
import { imageUrl } from '../../utils/api';
import { toSlots } from '../../utils/imagePair';
import CyclingImage from './CyclingImage';

export default function ImageViewer({ images, onMarkup, still }) {
  const [lightbox, setLightbox] = useState(null);

  if (!images || images.length === 0) return null;

  return (
    <>
      <div className="img-grid">
        {toSlots(images).map((slot, i) => (
          <CyclingImage
            still={still}
            key={slot[0].id || i}
            images={slot}
            alt={slot[0].image_type}
            className="img-thumb"
            onClick={img => setLightbox(images.indexOf(img))}
          />
        ))}
      </div>

      {lightbox !== null && (
        <div
          style={{
            position:'fixed', inset:0, background:'rgba(0,0,0,.92)', zIndex:300,
            display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center',
          }}
          onClick={() => setLightbox(null)}
        >
          <img
            src={imageUrl(images[lightbox].image_path)}
            alt=""
            style={{ maxWidth:'100%', maxHeight:'85vh', objectFit:'contain', borderRadius:8 }}
            onClick={e => e.stopPropagation()}
          />
          <div style={{ display:'flex', gap:'.75rem', marginTop:'1rem' }}>
            <button className="btn btn-secondary btn-sm"
              onClick={e => { e.stopPropagation(); setLightbox(i => Math.max(0, i - 1)); }}
              disabled={lightbox === 0}>← Prev</button>
            <span style={{ color:'var(--text2)', fontSize:'.85rem', padding:'.3rem .5rem' }}>
              {lightbox + 1} / {images.length} · {images[lightbox].image_type}
            </span>
            <button className="btn btn-secondary btn-sm"
              onClick={e => { e.stopPropagation(); setLightbox(i => Math.min(images.length - 1, i + 1)); }}
              disabled={lightbox === images.length - 1}>Next →</button>
          </div>
          {onMarkup && (
            <button className="btn btn-primary btn-sm" style={{ marginTop:'.5rem' }}
              onClick={e => { e.stopPropagation(); onMarkup(images[lightbox]); setLightbox(null); }}>
              ✏️ Markup Image
            </button>
          )}
          <button className="btn btn-ghost btn-sm" style={{ marginTop:'.25rem' }}
            onClick={() => setLightbox(null)}>✕ Close</button>
        </div>
      )}
    </>
  );
}

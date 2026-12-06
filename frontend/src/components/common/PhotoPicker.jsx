import React, { useRef, useState } from 'react';
import CameraCapture from './CameraCapture';

/**
 * Unified camera + gallery photo picker.
 *
 * Props:
 *   photos    File[]               — current selection (controlled)
 *   onChange  (File[]) => void     — called with new array on any change
 *   multiple  bool                 — allow multiple photos (default false)
 *   userRole  string               — passed to CameraCapture ('child'|'parent'|'admin')
 *   max       number               — max photos in multiple mode (default 21)
 */
export default function PhotoPicker({
  photos = [],
  onChange,
  multiple = false,
  userRole = 'parent',
  max = 21,
}) {
  const [showCamera, setShowCamera] = useState(false);
  const fileRef = useRef();

  function handleCapture(files) {
    if (multiple) {
      const remaining = max - photos.length;
      onChange([...photos, ...files.slice(0, remaining)]);
    } else {
      onChange(files.slice(0, 1));
    }
    setShowCamera(false);
  }

  function handleGallery(e) {
    const files = Array.from(e.target.files);
    if (multiple) {
      const remaining = max - photos.length;
      onChange([...photos, ...files.slice(0, remaining)]);
    } else {
      if (files[0]) onChange([files[0]]);
    }
    e.target.value = '';
  }

  function remove(idx) {
    onChange(photos.filter((_, i) => i !== idx));
  }

  const atMax = multiple && photos.length >= max;

  if (showCamera) {
    return (
      <CameraCapture
        onCapture={handleCapture}
        onClose={() => setShowCamera(false)}
        userRole={userRole}
      />
    );
  }

  return (
    <div>
      {/* Buttons — hidden when single mode already has a photo */}
      {(!photos.length || multiple) && !atMax && (
        <div style={{ display: 'flex', gap: '.5rem', marginBottom: photos.length ? '.5rem' : 0 }}>
          <button type="button" className="btn btn-secondary w-full" onClick={() => setShowCamera(true)}>
            📷 Take Photo
          </button>
          <button type="button" className="btn btn-secondary w-full" onClick={() => fileRef.current?.click()}>
            🖼️ Gallery
          </button>
        </div>
      )}
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        multiple={multiple}
        hidden
        onChange={handleGallery}
      />

      {/* Single-photo preview */}
      {!multiple && photos.length > 0 && (
        <div style={{ position: 'relative', display: 'inline-block', width: '100%' }}>
          <img
            src={URL.createObjectURL(photos[0])}
            alt="preview"
            style={{ width: '100%', borderRadius: 8, maxHeight: 200, objectFit: 'cover', display: 'block' }}
          />
          <button
            type="button"
            onClick={() => onChange([])}
            style={{
              position: 'absolute', top: 4, right: 4,
              background: 'rgba(0,0,0,.6)', color: '#fff', border: 'none',
              borderRadius: '50%', width: 28, height: 28, cursor: 'pointer',
              fontSize: '1rem', lineHeight: 1, display: 'flex', alignItems: 'center', justifyContent: 'center',
            }}
          >✕</button>
        </div>
      )}

      {/* Multi-photo thumbnails */}
      {multiple && photos.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '.4rem', marginTop: '.5rem' }}>
          {photos.map((f, i) => (
            <div key={i} style={{ position: 'relative' }}>
              <img
                src={URL.createObjectURL(f)}
                alt=""
                style={{ width: 64, height: 64, objectFit: 'cover', borderRadius: 6, display: 'block' }}
              />
              <button
                type="button"
                onClick={() => remove(i)}
                style={{
                  position: 'absolute', top: -4, right: -4,
                  background: 'var(--danger)', color: '#fff',
                  border: 'none', borderRadius: '999px',
                  width: 18, height: 18, fontSize: '.65rem',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  cursor: 'pointer', padding: 0,
                }}
              >✕</button>
            </div>
          ))}
          {/* "Add more" button when at least one photo exists */}
          {!atMax && (
            <button
              type="button"
              onClick={() => setShowCamera(true)}
              style={{
                width: 64, height: 64, borderRadius: 6,
                border: '2px dashed var(--border)', background: 'var(--surface2)',
                color: 'var(--text2)', fontSize: '1.4rem', cursor: 'pointer',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
              }}
            >+</button>
          )}
        </div>
      )}
    </div>
  );
}

import React, { useEffect, useState } from 'react';
import { imageUrl } from '../../utils/api';

const CYCLE_MS = 3000;

/** One picture slot that alternates through `images`. Both stay loaded, so there is no flash. */
export default function CyclingImage({ images, still = false, onClick, className, style, alt = '' }) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (still || images.length < 2) return;
    const id = setInterval(() => setTick(t => t + 1), CYCLE_MS);
    return () => clearInterval(id);
  }, [images.length, still]);
  const shown = images[still ? 0 : tick % images.length];
  return images.map(img => (
    <img key={img.image_path} src={imageUrl(img.image_path)} alt={alt} className={className}
      style={{ ...style, ...(images.length > 1 ? { objectFit: 'contain' } : {}), ...(img === shown ? {} : { display: 'none' }) }}
      onClick={onClick ? () => onClick(img) : undefined} />
  ));
}

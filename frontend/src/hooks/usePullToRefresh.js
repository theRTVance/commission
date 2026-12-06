import { useEffect, useRef, useState } from 'react';

const THRESHOLD = 60;  // rubber-banded px needed to trigger refresh
const MAX_PULL   = 84;

/**
 * Attach to a scrollable container to enable pull-to-refresh.
 * Returns { containerRef, pullY, ready }
 */
export function usePullToRefresh(onRefresh) {
  const containerRef = useRef(null);
  const [pullY, setPullY] = useState(0);

  // Use refs so event handlers always see current values without re-registering
  const startY   = useRef(0);
  const mode     = useRef('idle'); // 'idle' | 'ptr' | 'scroll'
  const currentY = useRef(0);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    function onTouchStart(e) {
      startY.current   = e.touches[0].clientY;
      currentY.current = 0;
      // If the touch started inside a modal, let the modal scroll normally — never PTR
      if (e.target.closest('.modal-overlay')) {
        mode.current = 'scroll';
      } else {
        mode.current = 'idle';
      }
    }

    function onTouchMove(e) {
      // Once we know it's a regular scroll, don't interfere at all
      if (mode.current === 'scroll') return;

      const dy = e.touches[0].clientY - startY.current;

      if (mode.current === 'idle') {
        // Need at least 5px of movement to determine direction
        if (Math.abs(dy) < 5) return;

        if (dy > 0 && el.scrollTop <= 0) {
          // Downward pull at top of content → PTR
          mode.current = 'ptr';
        } else {
          // Any other direction or not at top → let browser scroll
          mode.current = 'scroll';
          return;
        }
      }

      // PTR mode: prevent native scroll/bounce, show indicator
      e.preventDefault();
      const clamped = Math.min(dy * 0.5, MAX_PULL);
      currentY.current = clamped;
      setPullY(clamped);
    }

    function onTouchEnd() {
      if (mode.current === 'ptr' && currentY.current >= THRESHOLD) {
        onRefresh();
      }
      mode.current   = 'idle';
      currentY.current = 0;
      setPullY(0);
    }

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove',  onTouchMove,  { passive: false });
    el.addEventListener('touchend',   onTouchEnd);

    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove',  onTouchMove);
      el.removeEventListener('touchend',   onTouchEnd);
    };
  }, [onRefresh]);

  return { containerRef, pullY, ready: pullY >= THRESHOLD };
}

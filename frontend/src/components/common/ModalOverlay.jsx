import { useEffect } from 'react';
import { useBackHandler } from '../../hooks/useBackHandler';

/**
 * Standard modal overlay — closes on backdrop click, Escape key, or Android back button.
 */
export default function ModalOverlay({ onClose, children }) {
  useBackHandler(onClose, true);

  useEffect(() => {
    function handleKey(e) {
      if (e.key === 'Escape') onClose();
    }
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [onClose]);

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-sheet" onClick={e => e.stopPropagation()}>
        {children}
      </div>
    </div>
  );
}

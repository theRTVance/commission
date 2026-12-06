/**
 * Android hardware back-button handler for the PWA.
 *
 * Pattern:
 *   - ChildApp/ParentApp pushes one history state on mount and re-pushes on
 *     every handled popstate, keeping the PWA "alive" in history.
 *   - Components that manage overlay/sub-view state call useBackHandler() to
 *     register a close callback while their overlay is open.
 *   - dispatchBack() is called by the popstate listener to invoke the top handler.
 */

import { useEffect, useRef } from 'react';

// Module-level stack — no React state needed
const _stack = [];

/** Add a handler to the top of the stack (called when overlay opens). */
export function pushBack(fn) {
  _stack.push(fn);
}

/** Remove a specific handler from the stack (called when overlay closes). */
export function popBack(fn) {
  const idx = _stack.lastIndexOf(fn);
  if (idx !== -1) _stack.splice(idx, 1);
}

/**
 * Call the top-most handler. Returns true if a handler ran, false if stack empty.
 */
export function dispatchBack() {
  if (_stack.length > 0) {
    _stack[_stack.length - 1]();
    return true;
  }
  return false;
}

/**
 * Hook: register a back handler while `active` is true.
 * Uses a ref so the latest version of `fn` is always called even if it changes.
 *
 * @param {Function} fn     - callback to invoke on back press
 * @param {boolean}  active - register when true, deregister when false
 */
export function useBackHandler(fn, active) {
  const fnRef = useRef(fn);
  useEffect(() => { fnRef.current = fn; });

  useEffect(() => {
    if (!active) return;
    const wrapper = () => fnRef.current();
    pushBack(wrapper);
    return () => popBack(wrapper);
  }, [active]); // eslint-disable-line react-hooks/exhaustive-deps
}

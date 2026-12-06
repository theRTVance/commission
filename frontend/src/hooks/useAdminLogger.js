/**
 * useAdminLogger — intercepts console, fetch, click and error events when dev mode is on.
 * Maintains a circular buffer of the last 1000 log entries in module-level state
 * so it persists across component remounts. All subscribers receive updates via
 * a simple listener set.
 */

const MAX_ENTRIES = 1000;

// Module-level buffer shared across all hook instances
let buffer = [];
let listeners = new Set();
let installed = false;

function notify() {
  listeners.forEach(fn => fn([...buffer]));
}

function push(entry) {
  buffer.push({ id: Date.now() + Math.random(), ...entry });
  if (buffer.length > MAX_ENTRIES) buffer.shift();
  notify();
}

function installInterceptors() {
  if (installed) return;
  installed = true;

  // ── console interception ─────────────────────────────────────────────────
  const origLog   = console.log.bind(console);
  const origWarn  = console.warn.bind(console);
  const origError = console.error.bind(console);

  console.log = (...args) => {
    origLog(...args);
    push({ type: 'log', text: args.map(safeStr).join(' '), ts: new Date().toISOString() });
  };
  console.warn = (...args) => {
    origWarn(...args);
    push({ type: 'warn', text: args.map(safeStr).join(' '), ts: new Date().toISOString() });
  };
  console.error = (...args) => {
    origError(...args);
    push({ type: 'error', text: args.map(safeStr).join(' '), ts: new Date().toISOString() });
  };

  // ── global errors ────────────────────────────────────────────────────────
  window.addEventListener('error', (e) => {
    push({ type: 'error', text: `JS Error: ${e.message} (${e.filename}:${e.lineno})`, ts: new Date().toISOString() });
  });
  window.addEventListener('unhandledrejection', (e) => {
    push({ type: 'error', text: `Unhandled Promise: ${safeStr(e.reason)}`, ts: new Date().toISOString() });
  });

  // ── click tracking ───────────────────────────────────────────────────────
  document.addEventListener('click', (e) => {
    const el = e.target;
    const tag = el.tagName.toLowerCase();
    const text = (el.textContent || '').trim().slice(0, 40);
    const cls  = el.className && typeof el.className === 'string' ? el.className.split(' ').filter(Boolean).slice(0, 2).join('.') : '';
    push({ type: 'click', text: `${tag}${cls ? '.' + cls : ''}: "${text}"`, ts: new Date().toISOString() });
  }, { capture: true, passive: true });

  // ── fetch interception ────────────────────────────────────────────────────
  const origFetch = window.fetch.bind(window);
  window.fetch = async function(url, opts = {}) {
    const method = (opts.method || 'GET').toUpperCase();
    const start  = Date.now();
    const short  = String(url).replace(window.location.origin, '');
    push({ type: 'api', text: `→ ${method} ${short}`, ts: new Date().toISOString() });
    try {
      const res = await origFetch(url, opts);
      const ms  = Date.now() - start;
      push({ type: 'api', text: `← ${res.status} ${method} ${short} (${ms}ms)`, ts: new Date().toISOString() });
      return res;
    } catch (err) {
      const ms = Date.now() - start;
      push({ type: 'error', text: `✗ ${method} ${short} failed (${ms}ms): ${err.message}`, ts: new Date().toISOString() });
      throw err;
    }
  };
}

function safeStr(v) {
  if (v === null) return 'null';
  if (v === undefined) return 'undefined';
  if (typeof v === 'string') return v;
  if (v instanceof Error) return v.message;
  try { return JSON.stringify(v); } catch { return String(v); }
}

// ── Public API ────────────────────────────────────────────────────────────────

import { useState, useEffect } from 'react';

/** Call this at app-load time (from ParentApp) when dev mode is on. */
export { installInterceptors };

export function useAdminLogger(enabled) {
  const [entries, setEntries] = useState([...buffer]);

  useEffect(() => {
    if (!enabled) return;
    installInterceptors();
    const fn = (newEntries) => setEntries(newEntries);
    listeners.add(fn);
    setEntries([...buffer]);
    return () => listeners.delete(fn);
  }, [enabled]);

  function clear() {
    buffer = [];
    setEntries([]);
    notify();
  }

  return { entries, clear };
}

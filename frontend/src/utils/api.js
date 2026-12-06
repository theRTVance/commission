/**
 * Thin fetch wrapper — always sends credentials (cookies), always parses JSON.
 */
const BASE = '/api';

async function request(method, path, body, isFormData = false, timeoutMs) {
  const opts = {
    method,
    credentials: 'include',
    headers: {},
  };

  let timer;
  if (timeoutMs) {
    const controller = new AbortController();
    opts.signal = controller.signal;
    timer = setTimeout(() => controller.abort(), timeoutMs);
  }

  // Attach device key on every request (no-op if not stored; backend ignores it on LAN)
  const deviceKey = localStorage.getItem('commission_device_key');
  if (deviceKey) opts.headers['X-Device-Key'] = deviceKey;

  if (body) {
    if (isFormData) {
      opts.body = body; // FormData — let browser set content-type
    } else {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
  }

  let res;
  try {
    res = await fetch(BASE + path, opts);
  } catch (e) {
    if (e.name === 'AbortError') {
      const err = new Error('Server unreachable');
      err.code = 'TIMEOUT';
      throw err;
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }

  if (!res.ok) {
    // Device key expired or missing — let the overlay handle it
    if (res.status === 401 && data?.code === 'DEVICE_REQUIRED') {
      window.dispatchEvent(new CustomEvent('device-key-required'));
    }
    const err = new Error((data && data.error) || `HTTP ${res.status}`);
    err.status = res.status;
    err.code   = data?.code;
    err.field  = data?.field;
    err.schoolConflict = data?.school_conflict === true;
    err.times = data?.times;
    err.data = (data && typeof data === 'object') ? data : null;   // full error body (e.g. bulk-confirm 409 conflicts)
    throw err;
  }
  return data;
}

export const api = {
  get:    (path, timeoutMs)  => request('GET',    path, undefined, false, timeoutMs),
  post:   (path, body, timeoutMs) => request('POST', path, body, false, timeoutMs),
  put:       (path, body)     => request('PUT',   path, body),
  patch:     (path, body)     => request('PATCH', path, body),
  patchForm: (path, formData) => request('PATCH', path, formData, true),
  delete: (path, body)       => request('DELETE', path, body),
  upload: (path, formData, method = 'POST') => request(method, path, formData, true),
  ping:   (timeoutMs)        => request('GET',    '/ping', undefined, false, timeoutMs),
};

/** Build image URL from stored relative path */
export function imageUrl(imgPath) {
  if (!imgPath) return null;
  // imgPath like "123/reference/1234_abc.webp"
  const [choreId, type, filename] = imgPath.split('/');
  return `/api/chores/image/${choreId}/${type}/${filename}`;
}

/** Format currency */
export function currency(amount) {
  return `₢${parseFloat(amount || 0).toFixed(2)}`;
}

/** Status display helpers */
export const STATUS = {
  assigned:        { icon: '💜', label: 'Assigned',              cls: 'status-assigned',  badge: 'badge-purple' },
  submitted:       { icon: '🕐', label: 'Pending Approval',      cls: 'status-submitted', badge: 'badge-yellow' },
  rejected:        { icon: '🚫', label: 'Rejected',              cls: 'status-rejected',  badge: 'badge-red'    },
  payment_adjusted:{ icon: '💲', label: 'Payment Adjusted',      cls: 'status-adjusted',  badge: 'badge-orange' },
  approved:        { icon: '💰', label: 'Pending Payment',       cls: 'status-approved',  badge: 'badge-green'  },
  paid:            { icon: '✅', label: 'Paid Out',              cls: 'status-paid',      badge: 'badge-green'  },
  deleted:         { icon: '🗑️', label: 'Deleted',               cls: 'status-deleted',   badge: 'badge-red'    },
};

/** "💜 Assigned" — single canonical status string for list/table views. */
export function statusLabel(status) {
  const st = STATUS[status];
  return st ? `${st.icon} ${st.label}` : status;
}

export function getStatus(status, isOverdue) {
  if (isOverdue && (status === 'assigned' || status === 'rejected')) {
    return { icon: '⏰', label: 'Overdue', cls: 'status-overdue', badge: 'badge-red' };
  }
  return STATUS[status] || { icon: '❓', label: status, cls: '', badge: '' };
}

export function isOverdue(chore) {
  return chore.due_date && new Date(chore.due_date) < new Date() &&
    ['assigned', 'rejected', 'payment_adjusted'].includes(chore.status);
}

/** Next payday at 5pm for the given day-of-week (0=Sun, 5=Fri default) */
export function nextPayoutDate(paydayDow = 5) {
  const now = new Date();
  const d = new Date(now);
  const daysUntil = (paydayDow - d.getDay() + 7) % 7 || 7;
  d.setDate(d.getDate() + daysUntil);
  d.setHours(17, 0, 0, 0);
  if (d <= now) d.setDate(d.getDate() + 7);
  return d.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
}

/** ISO string -> value for a <input type="datetime-local">, in LOCAL time.
 *  Was duplicated byte-for-byte in ChoreCreator.jsx and ChoreDetail.jsx.
 *  Uses getFullYear/getMonth/getDate deliberately — never the UTC variants. */
export function toLocalIso(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** "14:30" -> "2:30 PM". Was duplicated in ChoreCard.jsx and ChoreDetail.jsx. */
export function fmt12h(timeStr) {
  if (!timeStr) return '';
  const [h, m] = timeStr.split(':').map(Number);
  const ampm = h >= 12 ? 'PM' : 'AM';
  return `${h > 12 ? h - 12 : h || 12}:${String(m).padStart(2,'0')} ${ampm}`;
}

/** Format timestamp for history display */
export function formatHistoryTime(iso) {
  const d = new Date(iso);
  return d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/** Preprocess text for TTS — replaces ₢ amounts with "Daddy Dollars" */
function ttsText(text) {
  // ₢3.00 → "3 Daddy Dollars"   ₢3.50 → "3.50 Daddy Dollars"
  return text.replace(/₢(\d+)\.00/g, '$1 Daddy Dollars')
             .replace(/₢(\d+\.\d+)/g, '$1 Daddy Dollars')
             .replace(/₢(\d+)/g, '$1 Daddy Dollars');
}

// ── Active audio tracking (module-level so stop works across components) ──────
let _currentAudio = null;    // Audio object if MP3 playing
let _onStateChange = null;   // callback to notify current button
let _playlistAbort = false;  // set true by stopSpeak() to abort in-progress playlists

/** Stop whatever is currently playing (MP3, speechSynthesis, or playlist). */
export function stopSpeak() {
  _playlistAbort = true; // abort any in-progress playlist
  if (_currentAudio) {
    _currentAudio.pause();
    _currentAudio.currentTime = 0;
    _currentAudio = null;
  }
  if (window.speechSynthesis?.speaking || window.speechSynthesis?.pending) {
    window.speechSynthesis.cancel();
  }
  _onStateChange?.('idle');
  _onStateChange = null;
}

/** speechSynthesis fallback (browser built-in voice) */
function speakFallback(text, onStateChange) {
  if (!window.speechSynthesis) { onStateChange?.('idle'); return; }
  const doSpeak = () => {
    const utt = new SpeechSynthesisUtterance(ttsText(text));
    utt.rate = 0.9;
    utt.onend = utt.onerror = () => { onStateChange?.('idle'); _onStateChange = null; };
    _onStateChange = onStateChange;
    window.speechSynthesis.speak(utt);
    onStateChange?.('playing');
  };
  if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
    window.speechSynthesis.cancel();
    setTimeout(doSpeak, 150);
  } else {
    doSpeak();
  }
}

// [Eudora_claude BEGIN]

/** Check if user prefers Grandpa Choragous voice (default) vs System TTS */
export function isGrandpaVoice() {
  return localStorage.getItem('commission-tts-voice') !== 'system';
}

/**
 * Resolve a TTS URL — returns cached MP3 URL or fetches one from backend.
 * Returns null if unavailable.
 */
async function resolveTtsUrl(text, knownUrl, speaker = null) {
  // Only trust knownUrl if it uses text-based naming (not legacy SHA256 hash URLs).
  // Hash URLs (64 hex chars + "-v0") point to files that never existed.
  if (knownUrl && !/chc-[0-9a-f]{64}/.test(knownUrl)) return knownUrl;
  let wakeTriggered = false;
  const wakeTimer = setTimeout(() => {
    if (!wakeTriggered) { wakeTriggered = true; api.post('/tts/wake').catch(() => {}); }
  }, 2000);
  try {
    const ttsFetch = api.post('/tts', speaker ? { text, speaker } : { text });
    const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('tts_timeout')), speaker ? 15000 : 5000));
    const res = await Promise.race([ttsFetch, timeout]);
    clearTimeout(wakeTimer);
    if (res?.error === 'tts_unavailable') return null;
    return res?.url ?? null;
  } catch { clearTimeout(wakeTimer); return null; }
}

/** Play a single audio URL. Resolves when done. */
function playAudioUrl(url) {
  return new Promise(resolve => {
    const audio = new Audio(url);
    _currentAudio = audio;
    audio.onended  = () => { _currentAudio = null; resolve(); };
    audio.onerror  = () => { _currentAudio = null; resolve(); };
    audio.play().catch(() => { _currentAudio = null; resolve(); });
  });
}

/**
 * Play a playlist of audio items in series.
 * Each item: { url?: string, text: string }
 * Grandpa voice: plays MP3s via backend TTS. System voice: uses speechSynthesis.
 * Prefetches next URL while current plays.
 */
export async function speakPlaylist(playlist, onStateChange = null) {
  stopSpeak();
  _playlistAbort = false;

  if (!playlist || playlist.length === 0) { onStateChange?.('idle'); return; }

  const useGrandpa = isGrandpaVoice();
  _onStateChange = onStateChange;
  onStateChange?.('loading');

  for (let i = 0; i < playlist.length; i++) {
    if (_playlistAbort) break;
    const item = playlist[i];

    if (useGrandpa) {
      // Prefetch next while current plays
      const nextPromise = (i + 1 < playlist.length)
        ? resolveTtsUrl(playlist[i + 1].text, playlist[i + 1].url, playlist[i + 1].speaker)
        : null;

      const url = await resolveTtsUrl(item.text, item.url, item.speaker);
      if (_playlistAbort) break;

      if (url) {
        onStateChange?.('playing');
        await playAudioUrl(url);
      } else {
        // Grandpa unavailable (cache miss or Chatterbox busy) — fall back to
        // browser TTS so the kid hears something immediately rather than silence.
        await new Promise(resolve => {
          speakFallback(item.text, state => {
            onStateChange?.(state);
            if (state === 'idle') resolve();
          });
        });
      }

      // Store prefetched URL on next item
      if (nextPromise) {
        const nextUrl = await nextPromise.catch(() => null);
        if (nextUrl && i + 1 < playlist.length) playlist[i + 1].url = nextUrl;
      }
    } else {
      // System TTS fallback
      await new Promise(resolve => {
        speakFallback(item.text, state => {
          onStateChange?.(state);
          if (state === 'idle') resolve();
        });
      });
    }
  }

  _currentAudio = null;
  _onStateChange = null;
  onStateChange?.('idle');
}

/**
 * Text-to-speech — single item. Uses Grandpa when available, falls back to speechSynthesis.
 * For playing all chore content in series, use speakPlaylist() instead.
 */
export async function speak(text, knownUrl = null, onStateChange = null, speaker = null) {
  return speakPlaylist([{ text, url: knownUrl, speaker }], onStateChange);
}

/**
 * Pre-cache TTS audio for the current user's assigned chores.
 * Called after login / session restore. Fire-and-forget — errors are silent.
 */
export async function preCacheUserAudio() {
  try {
    const chores = await api.get('/chores?status=assigned');
    if (!Array.isArray(chores) || chores.length === 0) return;
    // Fire POST /api/tts for each chore's canonical scripts. chore.notes is an
    // array of note OBJECTS — never inline it into a string (that regression
    // produced "[object Object]" cache filenames and audio that literally said
    // "object object"). Prefer the backend-rendered scripts when present.
    for (const chore of chores) {
      const mainText  = chore.task_audio_text  || chore.task_name;
      const notesText = chore.notes_audio_text || null;
      if (mainText)  api.post('/tts', { text: mainText  }).catch(() => {});
      if (notesText) api.post('/tts', { text: notesText }).catch(() => {});
    }
  } catch {
    // Silently ignore — pre-cache is best-effort
  }
}
// [Eudora_claude END]

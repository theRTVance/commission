#!/usr/bin/env node
/**
 * Grandpa Choragous — Audition Server (port 8889)
 * Standalone dev tool — no auth, reads filesystem directly.
 *
 * Usage:
 *   node scripts/audition-server.js
 *   open http://localhost:8889
 *
 * Shows all 78 submit phrases (longest first) with side-by-side
 * Standard (port 5050) and Turbo (port 5051) playback.
 * Generates missing Turbo audio via POST to the Chatterbox server directly.
 */

const http     = require('http');
const fs       = require('fs');
const path     = require('path');
const { exec } = require('child_process');

const PORT       = process.env.AUDITION_PORT || 8889;
const AUDIO_DIR  = process.env.AUDIO_DIR || path.join(__dirname, '..', 'uploads', 'audio');
const PHRASES    = require('../backend/submit-phrases/approved.json');
const TURBO_URL  = process.env.TURBO_URL || 'http://127.0.0.1:5051';

// ── Filename helper (must match backend/src/routes/tts.js) ───────────────────
function textToFilename(text) {
  return String(text || '').trim().toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 225) || '_';
}

function stdPath(text)   { return path.join(AUDIO_DIR, `chc-${textToFilename(text)}.mp3`); }
function turboPath(text) { return path.join(AUDIO_DIR, `chc-turbo-${textToFilename(text)}.mp3`); }
function stdUrl(text)    { return `/audio/chc-${textToFilename(text)}.mp3`; }
function turboUrl(text)  { return `/audio/chc-turbo-${textToFilename(text)}.mp3`; }

// ── Rows: std-cached first (for comparison), then remainder by text length ───
function buildRows() {
  const mapped = [...PHRASES].map(p => ({
    text:         p.text,
    standard_url: fs.existsSync(stdPath(p.text))  ? stdUrl(p.text)  : null,
    turbo_url:    fs.existsSync(turboPath(p.text)) ? turboUrl(p.text) : null,
  }));
  const withStd    = mapped.filter(r => r.standard_url).sort((a, b) => b.text.length - a.text.length);
  const withoutStd = mapped.filter(r => !r.standard_url).sort((a, b) => b.text.length - a.text.length);
  return [...withStd, ...withoutStd];
}

// ── Generate turbo audio via Chatterbox server ───────────────────────────────
function generateTurbo(text) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ text });
    const url  = new URL(`${TURBO_URL}/generate`);
    const req  = http.request({
      hostname: url.hostname,
      port:     Number(url.port),
      path:     '/generate',
      method:   'POST',
      headers:  { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
      timeout:  300_000,
    }, res => {
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`Chatterbox Turbo returned HTTP ${res.statusCode}`));
      }
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end',  () => {
        const mp3  = Buffer.concat(chunks);
        const fp   = turboPath(text);
        const tmp  = `${fp}.tmp-${Date.now()}`;
        fs.writeFileSync(tmp, mp3);
        fs.renameSync(tmp, fp);
        resolve(turboUrl(text));
      });
    });
    req.on('error',   reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('Chatterbox Turbo timeout')); });
    req.write(body);
    req.end();
  });
}

// ── Static file handler ───────────────────────────────────────────────────────
function serveStatic(res, filePath, mime) {
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': mime });
    res.end(data);
  });
}

// ── HTML page ─────────────────────────────────────────────────────────────────
const HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Grandpa Choragous — Model Audition</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    body {
      margin: 0; padding: 0 0 2rem;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      background: #0f0f13; color: #e2e8f0; font-size: 14px;
    }
    header {
      padding: 1.25rem 1.5rem .75rem;
      border-bottom: 1px solid #2d2d3a;
      display: flex; align-items: center; gap: 1rem; flex-wrap: wrap;
    }
    header h1 { margin: 0; font-size: 1.15rem; font-weight: 700; color: #a78bfa; }
    header .meta { font-size: .78rem; color: #6b7280; }
    .toolbar {
      padding: .75rem 1.5rem;
      display: flex; gap: .6rem; align-items: center; flex-wrap: wrap;
      border-bottom: 1px solid #1e1e28;
    }
    button {
      padding: .35rem .75rem; border-radius: 6px; border: 1px solid #3d3d55;
      background: #1e1e2e; color: #c4b5fd; font-size: .78rem; font-weight: 600;
      cursor: pointer; transition: background .15s;
    }
    button:hover:not(:disabled)  { background: #2d2d44; }
    button:disabled { opacity: .4; cursor: default; }
    button.play-std   { color: #34d399; border-color: #34d39944; }
    button.play-turbo { color: #60a5fa; border-color: #60a5fa44; }
    button.gen-turbo  { color: #fbbf24; border-color: #fbbf2444; }
    button.gen-all    { background: #4c1d95; color: #ddd6fe; border-color: #7c3aed; }
    .status { font-size: .75rem; color: #6b7280; margin-left: auto; }
    table { width: 100%; border-collapse: collapse; }
    th {
      position: sticky; top: 0; background: #15151e; z-index: 2;
      padding: .5rem 1rem; text-align: left; font-size: .72rem;
      text-transform: uppercase; letter-spacing: .06em; color: #6b7280;
      border-bottom: 1px solid #2d2d3a;
    }
    tr { border-bottom: 1px solid #1a1a24; }
    tr:hover { background: #16161f; }
    td { padding: .45rem 1rem; vertical-align: middle; }
    td.text-col { color: #e2e8f0; max-width: 480px; line-height: 1.4; }
    td.btn-col  { white-space: nowrap; width: 1px; }
    .spinner {
      display: inline-block; width: 14px; height: 14px; border: 2px solid #3d3d55;
      border-top-color: #a78bfa; border-radius: 50%; animation: spin .7s linear infinite;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
    .badge {
      display: inline-block; padding: .1rem .35rem; border-radius: 4px;
      font-size: .68rem; font-weight: 700; margin-left: .3rem;
    }
    .badge-std   { background: #064e3b; color: #34d399; }
    .badge-turbo { background: #1e3a5f; color: #60a5fa; }
    .badge-miss  { background: #2d1b00; color: #fbbf24; }
    #log { padding: .5rem 1.5rem; font-size: .72rem; color: #6b7280; min-height: 1.5rem; }
  </style>
</head>
<body>
  <header>
    <h1>🎙️ Grandpa Choragous — Model Audition</h1>
    <div class="meta">Side-by-side Standard vs Turbo · localhost:8889</div>
  </header>

  <div class="toolbar">
    <button class="gen-all" id="genAllBtn" onclick="generateAll()">⬇ Generate All Turbo</button>
    <button onclick="loadRows()">↺ Refresh</button>
    <span class="status" id="statusLine">Loading…</span>
  </div>

  <div id="log"></div>

  <table>
    <thead>
      <tr>
        <th>Phrase</th>
        <th>Standard</th>
        <th>Turbo</th>
      </tr>
    </thead>
    <tbody id="tbody"></tbody>
  </table>

  <script>
    let rows = [];
    let currentAudio = null;

    function log(msg) {
      document.getElementById('log').textContent = msg;
    }

    function play(url) {
      if (currentAudio) { currentAudio.pause(); currentAudio = null; }
      currentAudio = new Audio(url);
      currentAudio.play().catch(e => log('Play error: ' + e.message));
    }

    function renderRows() {
      const missing = rows.filter(r => !r.turbo_url).length;
      document.getElementById('statusLine').textContent =
        rows.length + ' phrases · ' + rows.filter(r=>r.standard_url).length + ' std cached · ' +
        rows.filter(r=>r.turbo_url).length + ' turbo cached' +
        (missing ? ' · ' + missing + ' turbo missing' : '');

      document.getElementById('genAllBtn').disabled = missing === 0;

      const tbody = document.getElementById('tbody');
      tbody.innerHTML = '';
      rows.forEach((row, i) => {
        const tr = document.createElement('tr');
        tr.id = 'row-' + i;

        // Text cell
        const tdText = document.createElement('td');
        tdText.className = 'text-col';
        tdText.textContent = row.text;
        if (row.standard_url) tdText.innerHTML += ' <span class="badge badge-std">STD</span>';
        if (row.turbo_url)    tdText.innerHTML += ' <span class="badge badge-turbo">TURBO</span>';

        // Standard cell
        const tdStd = document.createElement('td');
        tdStd.className = 'btn-col';
        if (row.standard_url) {
          const b = document.createElement('button');
          b.className = 'play-std';
          b.textContent = '▶ Std';
          b.onclick = () => play(row.standard_url);
          tdStd.appendChild(b);
        } else {
          tdStd.innerHTML = '<span style="color:#4b5563;font-size:.72rem">not cached</span>';
        }

        // Turbo cell
        const tdTurbo = document.createElement('td');
        tdTurbo.className = 'btn-col';
        if (row.turbo_url) {
          const b = document.createElement('button');
          b.className = 'play-turbo';
          b.textContent = '▶ Turbo';
          b.onclick = () => play(row.turbo_url);
          tdTurbo.appendChild(b);
        } else {
          const b = document.createElement('button');
          b.className = 'gen-turbo';
          b.textContent = '+ Generate';
          b.dataset.idx = i;
          b.onclick = () => generateOne(i, b);
          tdTurbo.appendChild(b);
        }

        tr.appendChild(tdText);
        tr.appendChild(tdStd);
        tr.appendChild(tdTurbo);
        tbody.appendChild(tr);
      });
    }

    async function loadRows() {
      log('');
      try {
        const r = await fetch('/api/rows');
        rows = await r.json();
        renderRows();
      } catch(e) {
        log('Error loading rows: ' + e.message);
      }
    }

    async function generateOne(idx, btn) {
      const row = rows[idx];
      if (!row) return;
      const orig = btn.textContent;
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner"></span>';
      log('Generating turbo for: ' + row.text.slice(0, 60) + '…');
      try {
        const r = await fetch('/api/generate-turbo', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: row.text }),
        });
        const data = await r.json();
        if (data.error) throw new Error(data.error);
        rows[idx].turbo_url = data.url;
        log('Done: ' + row.text.slice(0, 60));
        renderRows();
      } catch(e) {
        btn.textContent = orig;
        btn.disabled = false;
        log('Error: ' + e.message);
      }
    }

    async function generateAll() {
      const missing = rows.filter(r => !r.turbo_url);
      const btn = document.getElementById('genAllBtn');
      btn.disabled = true;
      for (let i = 0; i < rows.length; i++) {
        if (rows[i].turbo_url) continue;
        log('[' + (missing.indexOf(rows.filter(r=>!r.turbo_url)[0]) + 1) + '/' + missing.length + '] ' + rows[i].text.slice(0,50) + '…');
        const r = await fetch('/api/generate-turbo', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: rows[i].text }),
        });
        const data = await r.json();
        if (data.url) rows[i].turbo_url = data.url;
        renderRows();
      }
      log('All done.');
      btn.disabled = false;
    }

    async function autoQueueTurbo() {
      // Generate turbo for every row that has standard but no turbo yet
      const targets = rows.filter(r => r.standard_url && !r.turbo_url);
      if (targets.length === 0) { log('All standard rows already have turbo.'); return; }
      log('Auto-queuing turbo for ' + targets.length + ' standard-cached phrase(s)…');
      for (let i = 0; i < rows.length; i++) {
        if (!rows[i].standard_url || rows[i].turbo_url) continue;
        log('[' + (targets.indexOf(targets.find(t=>t.text===rows[i].text))+1) + '/' + targets.length + '] ' + rows[i].text.slice(0,55) + '…');
        try {
          const r = await fetch('/api/generate-turbo', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: rows[i].text }),
          });
          const data = await r.json();
          if (data.url) rows[i].turbo_url = data.url;
          renderRows();
        } catch(e) {
          log('Error on "' + rows[i].text.slice(0,40) + '": ' + e.message);
        }
      }
      log('Auto-queue complete — ' + rows.filter(r=>r.turbo_url).length + ' turbo tracks ready.');
    }

    async function init() {
      await loadRows();
      autoQueueTurbo(); // fire-and-forget — page is usable while it runs
    }

    init();
  </script>
</body>
</html>`;

// ── HTTP server ───────────────────────────────────────────────────────────────
const server = http.createServer(async (req, res) => {
  const url = req.url.split('?')[0];

  // Audio files
  if (url.startsWith('/audio/')) {
    const filename = path.basename(url);
    const filePath = path.join(AUDIO_DIR, filename);
    if (!fs.existsSync(filePath)) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': 'audio/mpeg' });
    fs.createReadStream(filePath).pipe(res);
    return;
  }

  // API: rows
  if (url === '/api/rows') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(buildRows()));
    return;
  }

  // API: generate turbo
  if (url === '/api/generate-turbo' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', async () => {
      try {
        const { text } = JSON.parse(body);
        if (!text) { res.writeHead(400); res.end(JSON.stringify({ error: 'text required' })); return; }
        if (fs.existsSync(turboPath(text))) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ url: turboUrl(text) }));
          return;
        }
        const url = await generateTurbo(text);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ url }));
      } catch (e) {
        console.error('[audition] generate-turbo error:', e.message);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }

  // HTML page
  if (url === '/' || url === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(HTML);
    return;
  }

  res.writeHead(404);
  res.end('Not found');
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`🎙️  Audition server running at http://localhost:${PORT}`);
  console.log(`    Audio dir : ${AUDIO_DIR}`);
  console.log(`    Turbo URL : ${TURBO_URL}`);
  console.log(`    Phrases   : ${PHRASES.length}`);
});

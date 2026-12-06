/**
 * Home Assistant summary — one read-only pull endpoint.
 *
 *   GET /api/ha/summary     Authorization: Bearer <HA_API_TOKEN>
 *
 * Auth is a single long-lived token from .env (HA_API_TOKEN), NOT a session cookie.
 * Unset token = endpoint disabled (404). Audio URLs are absolute, built from
 * LAN_BASE_URL (e.g. http://192.168.x.x:3001) so a Nest hub can fetch them.
 * Home Assistant does the sorting/filtering/truncating; we send everything.
 *
 * Chore audio goes through attachChoreAudio() from chores.js — the one definition.
 */
const express = require('express');
const crypto = require('crypto');
const db = require('../db');
const config = require('../config');

const router = express.Router();
const TODAY_CAP_PER_CHILD = 5;

function tokenOk(req) {
  const want = process.env.HA_API_TOKEN;
  if (!want) return null;                                   // disabled
  const got = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const a = Buffer.from(got), b = Buffer.from(want);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const abs = (u) => (u ? (process.env.LAN_BASE_URL || '').replace(/\/$/, '') + u : null);

// ⚠️ Local calendar day, never getUTCDay()/toISOString (CLAUDE.md: UTC day-offset bug, fixed 3x).
const ymd = (d) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;

router.get('/summary', async (req, res) => {
  const ok = tokenOk(req);
  if (ok === null) return res.status(404).json({ error: 'Not found' });
  if (!ok) return res.status(401).json({ error: 'Bad token' });

  try {
    const { attachChoreAudio } = require('./chores');

    const bal = await db.query(
      `SELECT u.id, u.name, COALESCE(b.balance, 0) AS balance
         FROM users u LEFT JOIN bank_balances b ON b.user_id = u.id
        WHERE u.role = 'child' AND u.is_active ORDER BY u.id`);
    const balances = {};
    bal.rows.forEach(r => { balances[r.name] = Number(r.balance); });

    const { rows } = await db.query(
      `SELECT c.*, u.name AS assigned_user_name,
              COALESCE((SELECT json_agg(to_jsonb(cn) ORDER BY cn.created_at)
                          FROM chore_notes cn WHERE cn.chore_id = c.id), '[]'::json) AS notes,
              COALESCE((SELECT json_agg(p) FROM (
                  SELECT DISTINCT rc.task_name
                    FROM chore_prerequisites cp
                    JOIN chores rc ON rc.id = cp.required_chore_id
                   WHERE rc.deleted_at IS NULL
                     AND cp.chore_id IN (SELECT id FROM chores WHERE series_id = c.series_id)) p),
                '[]'::json) AS prereqs_summary
         FROM chores c JOIN users u ON u.id = c.assigned_user_id
        WHERE c.deleted_at IS NULL AND u.role = 'child'
          AND c.status IN ('assigned','rejected','submitted')
        ORDER BY c.due_date NULLS LAST, c.id`);
    attachChoreAudio(rows);

    const today = ymd(config.getNow());
    const row = (r) => ({
      id: r.id,
      title: r.task_name,
      child: r.assigned_user_name,
      label: `${r.assigned_user_name}: ${r.task_name}`,
      due: r.due_date,
      status: r.status,
      pays: r.is_paid_chore ? Number(((Number(r.adjusted_units || r.base_units) || 0) * Number(r.rate_per_unit || 0)).toFixed(2)) : 0,
      audio: [abs(r.task_audio_url), abs(r.notes_audio_url)].filter(Boolean),
    });

    const todayByChild = {};
    const todayAll = [];
    for (const r of rows) {
      if (r.status === 'submitted' || !r.due_date || ymd(new Date(r.due_date)) !== today) continue;
      const list = (todayByChild[r.assigned_user_name] ||= []);
      if (list.length >= TODAY_CAP_PER_CHILD) continue;
      const o = row(r);
      list.push(o); todayAll.push(o);
    }

    // Pending approval, with the newest AI review's chat_log in play order.
    const pend = rows.filter(r => r.status === 'submitted');
    const reviews = {};
    if (pend.length) {
      const rv = await db.query(
        `SELECT DISTINCT ON (chore_id) chore_id, note_text FROM chore_notes
          WHERE note_type = 'ai_review' AND chore_id = ANY($1) ORDER BY chore_id, created_at DESC`,
        [pend.map(r => r.id)]);
      for (const n of rv.rows) {
        try {
          const j = JSON.parse(n.note_text);
          reviews[n.chore_id] = (j.chat_log || []).map(l => ({
            speaker: l.speaker, name: l.name, text: l.text, audio_url: abs(l.audio_url),
          }));
        } catch {}
      }
    }
    const pending = pend.map(r => ({
      ...row(r),
      submitted_at: r.submitted_at || r.updated_at,
      review: reviews[r.id] || [],
      audio: (reviews[r.id] || []).map(l => l.audio_url).filter(Boolean),   // play-all for THIS chore
    }));

    res.json({ generated_at: config.getNow(), balances, today: todayByChild, today_all: todayAll, pending });
  } catch (e) {
    console.error('[ha summary]', e.message);
    res.status(500).json({ error: 'Database error' });
  }
});

module.exports = router;

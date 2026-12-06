/**
 * Nag job — "annoy the child". Runs every minute.
 * Re-sends a push for every chore that is past its due time and still
 * assigned/rejected, once per chore.nag_interval_minutes (NULL = off).
 * nag_escalate chores instead follow NAG_LADDER: 60 -> 30 -> 15 -> 7 -> 1 min, then
 * stay at 1 min until submitted.
 * Stops by itself the moment the chore is submitted/deleted/paid (status filter),
 * or its enforced deadline closes (overdueNotifications.js forfeits it).
 *
 * "Due time" = effectiveDeadline(): window_end on the due day if set, else due_date.
 * Quiet/school hours are respected (non-urgent push); a suppressed nag still
 * counts as sent, so it resumes one interval later rather than at wake-up.
 */
const cron = require('node-cron');
const db = require('../db');
const config = require('../config');
const { sendNotificationToUser } = require('../utils/notifications');
const { effectiveDeadline } = require('./overdueNotifications');
const { nextNagAudioUrl } = require('../utils/nagClips');

const NAG_LADDER = [60, 30, 15, 7, 1];

// Minutes to wait after the Nth nag (nag_count = nags already sent).
function nagGapMinutes(chore) {
  if (!chore.nag_escalate) return chore.nag_interval_minutes;
  return NAG_LADDER[Math.min(Math.max(chore.nag_count - 1, 0), NAG_LADDER.length - 1)];
}

async function runNagJob() {
  const now = config.getNow();
  const { rows } = await db.query(
    `SELECT c.id, c.task_name, c.assigned_user_id, c.due_date, c.window_end,
            c.deadline_enforced, c.nag_interval_minutes, c.nag_escalate, c.nag_count, c.last_nag_sent_at, c.created_at
       FROM chores c
      WHERE c.status IN ('assigned', 'rejected')
        AND c.deleted_at IS NULL
        AND c.nag_interval_minutes IS NOT NULL
        AND ((c.due_date IS NOT NULL AND c.due_date < $1::timestamptz + INTERVAL '1 day')
             -- "Daily until done" (1440 min) also works for chores with no due date: first
             -- reminder 24 h after creation, then every 24 h.
             OR (c.due_date IS NULL AND c.nag_interval_minutes = 1440 AND NOT c.nag_escalate))`,
    [now]
  );

  // ⚠️ ONE PUSH PER CHILD PER RUN (2026-11-21). This used to send one push per overdue
  // chore (tag `nag-<choreId>`), so a child with 32 overdue chores got 32 alarms in one
  // minute at every hourly step (37 seen at 13:00 and 14:00). Chores are collected per
  // child first; the per-chore bookkeeping below is unchanged, so every chore still
  // advances its own nag schedule. Do not move sendNotificationToUser back inside the
  // per-chore loop.
  const dueByChild = new Map();   // userId -> [{ chore, deadline }]
  for (const chore of rows) {
    const deadline = chore.due_date ? effectiveDeadline(chore) : new Date(new Date(chore.created_at).getTime() + 86400000);
    if (deadline > now) continue;                       // not due yet
    if (chore.deadline_enforced && deadline <= now) continue; // closed — forfeit job owns it
    if (chore.last_nag_sent_at &&
        now - new Date(chore.last_nag_sent_at) < nagGapMinutes(chore) * 60000 - 5000) continue; // 5s slack for cron jitter
    if (!dueByChild.has(chore.assigned_user_id)) dueByChild.set(chore.assigned_user_id, []);
    dueByChild.get(chore.assigned_user_id).push({ chore, deadline });
  }

  let sent = 0;     // chores nagged (schedule advanced)
  let pushes = 0;   // notifications actually sent
  for (const [userId, due] of dueByChild) {
    due.sort((a, b) => a.deadline - b.deadline);        // longest overdue first
    const first = due[0].chore;

    // A12: attach a spoken nag as data.audio_url — the next clip in a shuffled rotation of
    // 60 pre-rendered lines (3 characters x 20), so the voice and line change on every
    // notification. Only already-cached clips are drawn; if none is, the push goes out
    // without audio. NEVER wait for a render (the app allows ~8 s).
    let audioUrl = null;
    try { audioUrl = nextNagAudioUrl(); } catch (e) { console.warn('[nag] audio pick failed:', e.message); }

    const names = due.map(d => d.chore.task_name);
    const many = names.length > 1;
    await sendNotificationToUser(userId, {
      title: many ? `${names.length} chores still not done` : `Do it now: ${first.task_name}`,
      body: many
        ? `${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}. Finish them and submit!`
        : 'Still not done. Finish it and submit!',
      tag: `nag-user-${userId}`,   // stable per child: each nag REPLACES the last one
      renotify: true,
      data: { choreId: first.id, type: 'nag', ...(audioUrl ? { audio_url: audioUrl } : {}) },
      actions: [{ action: 'open', title: many ? 'Open Chores' : 'Open Task' }],
    });
    pushes++;
    for (const { chore } of due) {
      await db.query('UPDATE chores SET last_nag_sent_at=$2, nag_count=nag_count+1 WHERE id=$1', [chore.id, now]);
      sent++;
    }
  }
  if (sent) console.log(`[CRON] Sent ${pushes} nag push(es) covering ${sent} chore(s)`);
  return sent;
}

cron.schedule('* * * * *', async () => {
  try { await runNagJob(); } catch (err) { console.error('[CRON] Nag job error:', err); }
});

module.exports = { runNagJob, nagGapMinutes, NAG_LADDER };

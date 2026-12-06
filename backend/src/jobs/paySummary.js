/**
 * Pay Summary push — daily 06:00, sent only to children whose payday was YESTERDAY (the morning AFTER payday) (owner-approved text, 2026-11-08).
 *
 * ⚠️ Was Saturday 06:00 (first run 2026-11-14), i.e. ~18h BEFORE the 23:59 payout: the
 * child was told "you didn't get paid" the day before she was paid. The owner asked for
 * the explanation the day AFTER payroll. Payday is per user (users.preferred_payday, else app_settings default_payday), so
 * this must key off each child's payday, not a fixed weekday. Do not hardcode a weekday.
 *
 * Tells each child what they earned this pay week and, for every paid chore that did
 * NOT pay in full, WHY (taken from the chore's recorded unpaid_reason, never typed by
 * hand). Parents get one push with every child's summary. A child with no paid chores
 * this week gets nothing. Nothing is paid or changed here: it is read-only.
 *
 * Week = the 7 local days ending YESTERDAY (Sun..Sat, the pay week just paid out). Local calendar days only; never
 * getUTCDay()/toISOString (CLAUDE.md: UTC day-offset bug, fixed 3x).
 * Pay follows SUBMIT time, not approval time (see spawnerOverhaul/payments trap comments).
 * Saturday's 23:59 payout has already run, so at Sunday 06:00 the numbers are final.
 * Kill switch: PAY_SUMMARY_PUSH=off
 */
const cron = require('node-cron');
const db = require('../db');
const config = require('../config');
const { getDefaultPaydayDow } = require('./payments');
const { sendNotificationToUser, sendNotificationToRole } = require('../utils/notifications');

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const money = (n) => '$' + Number(n).toFixed(2);

function whyText(c) {
  const r = c.unpaid_reason || '';
  const m = r.match(/^Required chores? not completed: (.+)$/i);
  if (m) return `${m[1]} wasn't submitted in time`;
  if (r) return r.replace(/^Linked chore unpaid: /i, '').replace(/\.$/, '');
  if (['assigned', 'rejected'].includes(c.status)) return 'it was never submitted';
  return 'it was not paid in full';
}

async function buildSummaries(now = config.getNow()) {
  // Yesterday's weekday = the payday whose payout just ran at 23:59 last night.
  const yDow = (now.getDay() + 6) % 7;
  const defaultDow = await getDefaultPaydayDow();
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate());       // local midnight starting today (Sun) = end of the pay week
  const start = new Date(end); start.setDate(start.getDate() - 7);
  const { rows } = await db.query(
    `SELECT u.id AS user_id, u.name, u.preferred_payday, c.id, c.task_name, c.status, c.due_date, c.unpaid_reason,
            ROUND(COALESCE(c.adjusted_units, c.base_units) * c.rate_per_unit, 2) AS worth,
            COALESCE((SELECT SUM(t.amount) FROM bank_transactions t
                       WHERE t.chore_id = c.id AND t.transaction_type = 'earnings' AND t.status = 'approved'), 0) AS paid
       FROM chores c JOIN users u ON u.id = c.assigned_user_id
      WHERE u.role = 'child' AND u.is_active AND c.deleted_at IS NULL
        AND c.task_name NOT LIKE '%TEST:%'
        AND c.due_date >= $1 AND c.due_date < $2
        -- ⚠️ is_paid_chore is REQUIRED (2026-11-22). Unpaid chores keep a default $1 rate/unit, so units*rate alone
        -- counted them as money "possible" and the push said "you earned $5 of $7" with fake "missed" chores
        -- (Alex 11/21 shoe + wrappers; Sam "$5 of $32"). Never judge "paid" by rate_per_unit.
        AND c.is_paid_chore
        AND COALESCE(c.adjusted_units, c.base_units) * c.rate_per_unit > 0
      ORDER BY u.id, c.due_date`, [start, end]);
  const by = new Map();
  for (const r of rows) {
    const payday = r.preferred_payday !== null ? r.preferred_payday : defaultDow;
    if (Number(payday) !== yDow) continue;      // not paid yesterday: no summary today
    const s = by.get(r.user_id) || { userId: r.user_id, name: r.name, earned: 0, possible: 0, missed: [] };
    const worth = Number(r.worth), paid = Number(r.paid);
    s.possible += worth; s.earned += Math.min(paid, worth);
    if (paid < worth) {
      const d = new Date(r.due_date);
      s.missed.push(`${r.task_name} on ${DAYS[d.getDay()]} ${d.getMonth() + 1}/${d.getDate()}, because ${whyText(r)}`);
    }
    by.set(r.user_id, s);
  }
  return [...by.values()].map(s => ({
    ...s,
    text: `you earned ${money(s.earned)} of ${money(s.possible)} this week. ` +
      (s.missed.length ? `Missed: ${s.missed.join('; ')}.` : 'Nothing missed.'),
  }));
}

async function sendPaySummaries() {
  if (process.env.PAY_SUMMARY_PUSH === 'off') return 0;
  const sums = await buildSummaries();
  for (const s of sums) {
    await sendNotificationToUser(s.userId, {
      title: 'Pay Summary', body: `Pay Summary: ${s.text}`, tag: 'pay-summary', data: { type: 'pay_summary' },
    });
  }
  if (sums.length) {
    await sendNotificationToRole('parent', {
      title: 'Pay Summary', tag: 'pay-summary-parents', data: { type: 'pay_summary' },
      body: sums.map(s => `${s.name}: ${s.text}`).join('\n'),
    });
  }
  console.log(`[pay-summary] sent for ${sums.length} children`);
  return sums.length;
}

cron.schedule('0 6 * * *', () => { sendPaySummaries().catch(e => console.error('[pay-summary]', e.message)); });

module.exports = { buildSummaries, sendPaySummaries };

/**
 * sysLog — write to both system_log table and stdout.
 * Use for cron jobs and any system-wide events that aren't tied to a single
 * user action. Per-chore audit events should still use logAction (audit_log).
 */
const db = require('../db');

async function sysLog(jobName, level, message, choreId = null, payload = null) {
  const tag = `[${jobName}]${level === 'error' ? ' ❌' : level === 'warn' ? ' ⚠️' : ''}`;
  // eslint-disable-next-line no-console
  (level === 'error' ? console.error : console.log)(`${tag} ${message}`);
  try {
    await db.query(
      `INSERT INTO system_log (job_name, level, message, chore_id, payload)
       VALUES ($1, $2, $3, $4, $5)`,
      [jobName, level, message, choreId, payload ? JSON.stringify(payload) : null]
    );
  } catch (err) {
    // Don't let logging failures break the cron — but make it loud.
    // eslint-disable-next-line no-console
    console.error('[sysLog] failed to write to system_log:', err.message);
  }
}

module.exports = { sysLog };

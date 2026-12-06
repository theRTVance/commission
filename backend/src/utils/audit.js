const db = require('../db');

/**
 * Append an entry to the audit_log table.
 * Never throws — audit failures should not block main operations.
 */
async function logAction(choreId, userId, userName, actionType, description, oldValue, newValue) {
  try {
    await db.query(
      `INSERT INTO audit_log (chore_id, user_id, user_name, action_type, description, old_value, new_value)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [
        choreId || null,
        userId || null,
        userName || 'System',
        actionType,
        description,
        oldValue ? JSON.stringify(oldValue) : null,
        newValue ? JSON.stringify(newValue) : null,
      ]
    );
  } catch (err) {
    console.error('Audit log error (non-fatal):', err.message);
  }
}

module.exports = { logAction };

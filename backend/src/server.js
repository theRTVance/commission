require('./jobs/payments');
require('./jobs/spawnerOverhaul');
require('./jobs/overdueNotifications');
require('./jobs/banking');
require('./jobs/reminders');
require('./jobs/nagReminders');
require('./jobs/paySummary');
require('./jobs/notifCheck');
require('./jobs/weeklySubmitLines');

const app = require('./app');
require('./utils/syncStamps').startSyncStamps();
const config = require('./config');

// Character Studio: load the characters and who-hears-whom from the database. Until then (or if the tables are missing)
// the built-in defaults are used, so the app keeps working.
require('./utils/characterRegistry').load()
  .then(() => require('./utils/characterAccess').load())
  .then(() => console.log('[characters] loaded from the database'))
  .catch(e => console.error('[characters] using built-in defaults:', e.message));

// 127.0.0.1 only — all traffic must come through nginx (geoblock, logging,
// fail2ban, TLS). Binding wider also lets clients spoof X-Real-IP to deviceAuth.
app.listen(config.PORT, '127.0.0.1', () => {
  console.log(`✅ Commission API running on port ${config.PORT}`);
  console.log(`   VAPID push: ${config.VAPID_PUBLIC_KEY ? 'configured' : 'NOT configured (run npm run gen-vapid)'}`);
});

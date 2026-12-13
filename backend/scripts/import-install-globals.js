#!/usr/bin/env node
/**
 * Copies this install's own character settings (backend/src/characters/install.json: spoken name swaps,
 * blocked names, the name rule for Agnes) into the database row app_settings.character_global.
 * Run once at cutover:  node backend/scripts/import-install-globals.js        (live DB)
 *                       DB_NAME=choreboard_test node backend/scripts/import-install-globals.js
 * Safe to run twice. Does not touch characters.
 */
const fs = require('fs');
const path = require('path');
const db = require('../src/db');
const reg = require('../src/utils/characterRegistry');
(async () => {
  const file = path.join(__dirname, '../src/characters/install.json');
  if (!fs.existsSync(file)) { console.log('No install.json: nothing to import.'); process.exit(0); }
  await reg.load();
  const r = await reg.saveGlobal(JSON.parse(fs.readFileSync(file, 'utf8')));
  if (r.errors.length) { console.error('Not imported:', r.errors.join('; ')); process.exit(1); }
  console.log('Imported install settings into app_settings.character_global');
  await db.query('SELECT 1'); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });

/**
 * Re-run AI review on cloned chores that failed due to the missing constraint.
 */
const fs = require('fs');
fs.readFileSync(__dirname + '/../.env', 'utf8').split('\n').forEach(line => {
  const m = line.match(/^([^#=]+)=(.*)$/);
  if (m) process.env[m[1].trim()] = m[2].trim();
});

const db = require('../src/db');
const { runAiReview, pickCharacter } = require('../src/utils/aiReview');

// Chores that failed — 689 and 690 have no ref image so skip those
const IDS = [686,687,688,691,692,693,694,695,696,697,698,699,700,701,702,703,704,705,706,707,708,709];

async function main() {
  for (const id of IDS) {
    const char = pickCharacter();
    console.log(`[${id}] → ${char.name}`);
    await runAiReview(id, char.id);
  }
  console.log('\nDone.');
  process.exit(0);
}

main().catch(err => { console.error(err); process.exit(1); });

#!/usr/bin/env node
// Generates docs/FUNCTIONS.md: every HTTP route and top-level function, by file, from source.
// Usage: node scripts/gen-functions.js > docs/FUNCTIONS.md
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const dirs = ['backend/src/routes', 'backend/src/jobs', 'backend/src/utils', 'backend/src/middleware', 'frontend/src/utils'];
const skip = /catcha|agnes|weeklySubmit|noteVoice/i;
console.log('# Commission — functions and routes\n\nGenerated from source by `scripts/gen-functions.js` (name + the comment above each function, if any).\n');
for (const d of dirs) {
  const dir = path.join(root, d); if (!fs.existsSync(dir)) continue;
  for (const f of fs.readdirSync(dir).filter(x => /\.jsx?$/.test(x) && !skip.test(x)).sort()) {
    const lines = fs.readFileSync(path.join(dir, f), 'utf8').split('\n');
    const out = [];
    lines.forEach((l, i) => {
      let m = l.match(/^router\.(get|post|put|patch|delete)\(\s*['"`]([^'"`]+)/);
      if (m) return out.push(`- \`${m[1].toUpperCase()} ${m[2]}\``);
      m = l.match(/^(?:async\s+)?function\s+(\w+)\s*\(([^)]*)\)/) || l.match(/^const\s+(\w+)\s*=\s*(?:async\s*)?\(([^)]*)\)\s*=>/);
      if (m) {
        let c = ''; for (let j = i - 1; j >= 0 && /^\s*(\/\/|\*|\/\*)/.test(lines[j]); j--) c = lines[j].replace(/^\s*(\/\/+|\/?\*+\/?)\s?/, '').trim() + ' ' + c;
        out.push(`- \`${m[1]}(${m[2].trim()})\`${c.trim() ? ' — ' + c.trim().slice(0, 200) : ''}`);
      }
    });
    if (out.length) console.log(`## ${d}/${f}\n\n${out.join('\n')}\n`);
  }
}

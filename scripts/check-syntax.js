'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const roots = ['src', 'scripts'];
const files = [];
function walk(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.isFile() && full.endsWith('.js') && full !== __filename) files.push(full);
  }
}
for (const root of roots) walk(path.resolve(process.cwd(), root));

let failed = 0;
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (result.status !== 0) {
    failed++;
    process.stderr.write('\n[FAIL] ' + file + '\n' + (result.stderr || result.stdout || 'Syntax check failed') + '\n');
  } else {
    process.stdout.write('[PASS] ' + file + '\n');
  }
}
process.stdout.write('\nChecked ' + files.length + ' JavaScript files; failures: ' + failed + '.\n');
process.exitCode = failed ? 1 : 0;

'use strict';
// CLI manajemen akses (untuk SSH di VPS / PowerShell di Windows):
//   node scripts/akses.js add 628xxx [label]
//   node scripts/akses.js del 628xxx
//   node scripts/akses.js list
//   node scripts/akses.js log
const config = require('../src/config');
const db = require('../src/db');
const { normalizeNumber, sanitizeLabel, formatTime } = require('../src/utils');

const [, , action, numArg, ...rest] = process.argv;
const fail = (m) => { console.error(m); process.exit(1); };

switch (action) {
  case 'add': {
    const n = normalizeNumber(numArg);
    if (!n) fail('Nomor tidak valid.');
    if (config.owners.includes(n)) fail('Nomor itu adalah owner.');
    console.log(db.addAccess(n, sanitizeLabel(rest.join(' ')), 'cli') ? `Ditambahkan: ${n}` : `Sudah terdaftar: ${n}`);
    break;
  }
  case 'del': {
    const n = normalizeNumber(numArg);
    if (!n) fail('Nomor tidak valid.');
    if (config.owners.includes(n)) fail('Owner tidak bisa dihapus.');
    console.log(db.delAccess(n, 'cli') ? `Dihapus: ${n}` : `Tidak ditemukan: ${n}`);
    break;
  }
  case 'list': {
    const rows = db.listAccess(100000, 0);
    console.log(`Total: ${rows.length}`);
    rows.forEach((r, i) => console.log(`${i + 1}. ${r.number}${r.label ? ` (${r.label})` : ''}  [${formatTime(r.added_at, config.timezone)}, oleh ${r.added_by}]`));
    break;
  }
  case 'log':
    db.recentAudit(30).forEach((r) => console.log(`${formatTime(r.ts, config.timezone)}  ${r.action} ${r.target} oleh ${r.actor}`));
    break;
  default:
    console.log('Pemakaian: node scripts/akses.js <add|del|list|log> [nomor] [label]');
}
db.raw.close();

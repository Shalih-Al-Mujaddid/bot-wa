'use strict';
// Backup database + sesi WhatsApp ke data/backups/<timestamp>. Menyimpan 7 backup terakhir.
// File backup berisi kredensial sesi -> perlakukan seperti password!
const fs = require('fs');
const path = require('path');
const config = require('../src/config');
const db = require('../src/db');

(async () => {
  const root = path.join(config.dataDir, 'backups');
  const dir = path.join(root, new Date().toISOString().replace(/[:.]/g, '-'));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

  await db.raw.backup(path.join(dir, 'bot.db')); // backup konsisten walau bot sedang jalan
  const sess = path.join(config.dataDir, 'session');
  if (fs.existsSync(sess)) fs.cpSync(sess, path.join(dir, 'session'), { recursive: true });

  const all = fs.readdirSync(root).sort();
  while (all.length > 7) fs.rmSync(path.join(root, all.shift()), { recursive: true, force: true });

  console.log('Backup selesai:', dir);
  db.raw.close();
})().catch((e) => { console.error(e); process.exit(1); });

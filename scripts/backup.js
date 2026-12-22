'use strict';
// Membuat snapshot SQLite konsisten (termasuk WAL), mengemas sesi, gzip, lalu AES-256-GCM.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const config = require('../src/config');
const db = require('../src/db');

function collectFiles(directory, prefix = '') {
  if (!fs.existsSync(directory)) return [];
  const result = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    const relative = path.posix.join(prefix, entry.name);
    if (entry.isDirectory()) result.push(...collectFiles(full, relative));
    else if (entry.isFile()) result.push({ name: relative, data: fs.readFileSync(full).toString('base64') });
  }
  return result;
}

async function createEncryptedBackup(database = db) {
  const secret = process.env.BACKUP_KEY;
  if (!secret) throw new Error('BACKUP_KEY belum diset');
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'zen-backup-'));
  const plainDbPath = path.join(tempRoot, 'bot.db');
  const encryptedPath = path.join(os.tmpdir(), 'zen-backup-' + Date.now() + '.enc');
  try {
    await database.raw.backup(plainDbPath);
    const bundle = {
      version: 1,
      createdAt: new Date().toISOString(),
      database: fs.readFileSync(plainDbPath).toString('base64'),
      session: collectFiles(path.join(config.dataDir, 'session'), 'session'),
    };
    const compressed = zlib.gzipSync(Buffer.from(JSON.stringify(bundle)), { level: 9 });
    const key = crypto.createHash('sha256').update(String(secret), 'utf8').digest();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(compressed), cipher.final()]);
    const tag = cipher.getAuthTag();
    const output = Buffer.concat([Buffer.from('ZENBKP1'), iv, tag, ciphertext]);
    fs.writeFileSync(encryptedPath, output, { mode: 0o600, flag: 'wx' });
    return {
      path: encryptedPath,
      fileName: 'zen-backup-' + new Date().toISOString().replace(/[:.]/g, '-') + '.enc',
    };
  } catch (error) {
    try { fs.unlinkSync(encryptedPath); } catch {}
    throw error;
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

async function runCli() {
  if (!process.env.BACKUP_KEY) {
    console.warn('BACKUP_KEY belum diset; backup otomatis dilewati.');
    return;
  }
  const backup = await createEncryptedBackup(db);
  console.log('Backup terenkripsi dibuat:', backup.path);
}

if (require.main === module) {
  runCli().catch((error) => { console.error('Backup gagal:', error); process.exitCode = 1; })
    .finally(() => { try { db.raw.close(); } catch {} });
}

module.exports = { createEncryptedBackup };

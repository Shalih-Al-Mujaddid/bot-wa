'use strict';
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const config = require('./config');

fs.mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });

// Migrasi satu kali dari lokasi data lama saat DATA_DIR dipindahkan ke Persistent Volume.
// Sumber tidak pernah dihapus; jika tidak ditemukan, database baru dibuat normal.
const legacyDataDir = path.resolve(process.env.LEGACY_DATA_DIR || path.join(__dirname, '..', 'data'));
const targetDbPath = path.join(config.dataDir, 'bot.db');
const legacyDbPath = path.join(legacyDataDir, 'bot.db');
if (path.resolve(config.dataDir) !== legacyDataDir && !fs.existsSync(targetDbPath) && fs.existsSync(legacyDbPath)) {
  for (const suffix of ['', '-wal', '-shm']) {
    const source = legacyDbPath + suffix;
    if (fs.existsSync(source)) fs.copyFileSync(source, targetDbPath + suffix);
  }
  const legacySession = path.join(legacyDataDir, 'session');
  const targetSession = path.join(config.dataDir, 'session');
  if (fs.existsSync(legacySession) && !fs.existsSync(targetSession)) {
    fs.cpSync(legacySession, targetSession, { recursive: true });
  }
  console.info('[DATA] Data lama disalin ke DATA_DIR baru; sumber tetap dipertahankan.');
}
if (process.platform !== 'win32') { try { fs.chmodSync(config.dataDir, 0o700); } catch {} }
const db = new Database(targetDbPath);
db.pragma('journal_mode = WAL'); // aman dibaca CLI/API saat bot berjalan
db.pragma('synchronous = NORMAL');

db.exec(`
CREATE TABLE IF NOT EXISTS access (
  number   TEXT PRIMARY KEY,
  label    TEXT NOT NULL DEFAULT '',
  added_by TEXT NOT NULL,
  added_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS audit (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  ts     TEXT NOT NULL DEFAULT (datetime('now')),
  actor  TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS game_points (
  group_jid  TEXT NOT NULL,
  number     TEXT NOT NULL,
  name       TEXT NOT NULL DEFAULT '',
  points     INTEGER NOT NULL DEFAULT 0,
  wins       INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (group_jid, number)
);
CREATE TABLE IF NOT EXISTS group_mutes (
  group_jid TEXT NOT NULL,
  number TEXT NOT NULL,
  until_ms INTEGER NOT NULL,
  PRIMARY KEY (group_jid, number)
);
CREATE TABLE IF NOT EXISTS ai_history (
  conversation_key TEXT NOT NULL,
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  role TEXT NOT NULL CHECK(role IN ('user','model')),
  content TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ai_history_conversation ON ai_history(conversation_key, seq);
CREATE TABLE IF NOT EXISTS group_settings (
  jid        TEXT PRIMARY KEY,
  antilink   INTEGER NOT NULL DEFAULT 0,
  welcome    INTEGER NOT NULL DEFAULT 0,
  games_enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS user_activity (
  number TEXT PRIMARY KEY,
  push_name TEXT NOT NULL DEFAULT '',
  first_seen TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen TEXT NOT NULL DEFAULT (datetime('now')),
  message_count INTEGER NOT NULL DEFAULT 0,
  dm_message_count INTEGER NOT NULL DEFAULT 0,
  group_message_count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_user_activity_last_seen ON user_activity(last_seen);
`);

db.exec('CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, primary_id TEXT NOT NULL UNIQUE, phone_number TEXT, push_name TEXT NOT NULL DEFAULT \'\', first_seen TEXT NOT NULL DEFAULT (datetime(\'now\')), last_seen TEXT NOT NULL DEFAULT (datetime(\'now\')), message_count INTEGER NOT NULL DEFAULT 0, dm_message_count INTEGER NOT NULL DEFAULT 0, group_message_count INTEGER NOT NULL DEFAULT 0, log_opt_in INTEGER NOT NULL DEFAULT 0 CHECK (log_opt_in IN (0,1)))');
db.exec('CREATE TABLE IF NOT EXISTS lid_map (jid TEXT PRIMARY KEY, primary_id TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime(\'now\')))');
db.exec('CREATE INDEX IF NOT EXISTS idx_lid_map_primary_id ON lid_map(primary_id)');
db.exec('CREATE TABLE IF NOT EXISTS chat_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, primary_id TEXT NOT NULL, direction TEXT NOT NULL CHECK (direction IN (\'in\',\'out\')), content TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime(\'now\')))');
db.exec('CREATE INDEX IF NOT EXISTS idx_chat_logs_user_time ON chat_logs(primary_id, created_at)');
db.exec('CREATE INDEX IF NOT EXISTS idx_chat_logs_created_at ON chat_logs(created_at)');
const backfillUsers = db.transaction(() => {
  db.prepare('INSERT OR IGNORE INTO users (primary_id, phone_number, push_name, first_seen, last_seen, message_count, dm_message_count, group_message_count) SELECT number || \'@s.whatsapp.net\', number, push_name, first_seen, last_seen, message_count, dm_message_count, group_message_count FROM user_activity ORDER BY first_seen ASC, number ASC').run();
  db.prepare('INSERT OR IGNORE INTO lid_map (jid, primary_id) SELECT number || \'@s.whatsapp.net\', number || \'@s.whatsapp.net\' FROM user_activity').run();
});
backfillUsers();


// Additive migration: grup lama tetap aktif untuk fitur hiburan/game seperti perilaku sebelumnya.
const groupSettingColumns = db.prepare('PRAGMA table_info(group_settings)').all().map((column) => column.name);
if (!groupSettingColumns.includes('games_enabled')) {
  db.exec('ALTER TABLE group_settings ADD COLUMN games_enabled INTEGER NOT NULL DEFAULT 1');
}
db.exec(`CREATE TABLE IF NOT EXISTS ai_daily_usage (
  primary_id TEXT NOT NULL,
  usage_date TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (primary_id, usage_date)
)`);

const q = {
  has:    db.prepare('SELECT 1 FROM access WHERE number = ?'),
  add:    db.prepare('INSERT OR IGNORE INTO access (number, label, added_by) VALUES (?, ?, ?)'),
  del:    db.prepare('DELETE FROM access WHERE number = ?'),
  list:   db.prepare('SELECT number, label, added_by, added_at FROM access ORDER BY added_at, number LIMIT ? OFFSET ?'),
  count:  db.prepare('SELECT COUNT(*) AS c FROM access'),
  audit:  db.prepare('INSERT INTO audit (actor, action, target) VALUES (?, ?, ?)'),
  recent: db.prepare('SELECT ts, actor, action, target FROM audit ORDER BY id DESC LIMIT ?'),
  getSet: db.prepare('SELECT value FROM settings WHERE key = ?'),
  setSet: db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
  getGrp: db.prepare('SELECT antilink, welcome, games_enabled FROM group_settings WHERE jid = ?'),
  getMute: db.prepare('SELECT until_ms FROM group_mutes WHERE group_jid = ? AND number = ?'),
  setMute: db.prepare(`INSERT INTO group_mutes (group_jid, number, until_ms) VALUES (?, ?, ?)
    ON CONFLICT(group_jid, number) DO UPDATE SET until_ms = excluded.until_ms`),
  delMute: db.prepare('DELETE FROM group_mutes WHERE group_jid = ? AND number = ?'),
  addGamePoints: db.prepare(`INSERT INTO game_points (group_jid, number, name, points, wins, updated_at)
    VALUES (?, ?, ?, ?, 1, datetime('now'))
    ON CONFLICT(group_jid, number) DO UPDATE SET
      name = CASE WHEN excluded.name <> '' THEN excluded.name ELSE game_points.name END,
      points = game_points.points + excluded.points,
      wins = game_points.wins + 1,
      updated_at = datetime('now')`),
  getGameScore: db.prepare('SELECT group_jid, number, name, points, wins FROM game_points WHERE group_jid = ? AND number = ?'),
  deductGamePoints: db.prepare(`INSERT INTO game_points (group_jid, number, name, points, wins, updated_at)
    VALUES (?, ?, ?, 0, 0, datetime('now'))
    ON CONFLICT(group_jid, number) DO UPDATE SET
      name = CASE WHEN excluded.name <> '' THEN excluded.name ELSE game_points.name END,
      points = MAX(0, game_points.points - ?),
      updated_at = datetime('now')`),
  adjustGamePoints: db.prepare(`INSERT INTO game_points (group_jid, number, name, points, wins, updated_at)
    VALUES (?, ?, ?, ?, 0, datetime('now'))
    ON CONFLICT(group_jid, number) DO UPDATE SET
      name = CASE WHEN excluded.name <> '' THEN excluded.name ELSE game_points.name END,
      points = MAX(0, game_points.points + excluded.points),
      updated_at = datetime('now')`),
  topGameScores: db.prepare('SELECT number, name, points, wins FROM game_points WHERE group_jid = ? ORDER BY points DESC, wins DESC, name COLLATE NOCASE ASC LIMIT ?'),
  getAiHistory: db.prepare('SELECT role, content FROM ai_history WHERE conversation_key = ? ORDER BY seq DESC LIMIT ?'),
  getAiHistoryWithTime: db.prepare('SELECT seq, role, content, created_at FROM ai_history WHERE conversation_key = ? ORDER BY seq DESC LIMIT ?'),
  addAiHistory: db.prepare('INSERT INTO ai_history (conversation_key, role, content) VALUES (?, ?, ?)'),
  trimAiHistory: db.prepare('DELETE FROM ai_history WHERE conversation_key = ? AND seq NOT IN (SELECT seq FROM ai_history WHERE conversation_key = ? ORDER BY seq DESC LIMIT ?)'),
  setGrp: db.prepare(`INSERT INTO group_settings (jid, antilink, welcome, games_enabled, updated_at)
    VALUES (?, ?, ?, ?, datetime('now'))
    ON CONFLICT(jid) DO UPDATE SET antilink = excluded.antilink, welcome = excluded.welcome, games_enabled = excluded.games_enabled, updated_at = datetime('now')`),
  getDailyAiUsage: db.prepare('SELECT used FROM ai_daily_usage WHERE primary_id = ? AND usage_date = ?'),
  upsertDailyAiUsage: db.prepare(`INSERT INTO ai_daily_usage (primary_id, usage_date, used, updated_at)
    VALUES (?, ?, 1, datetime('now'))
    ON CONFLICT(primary_id, usage_date) DO UPDATE SET used = ai_daily_usage.used + 1, updated_at = datetime('now')`),
  refundDailyAiUsage: db.prepare('UPDATE ai_daily_usage SET used = MAX(0, used - 1), updated_at = datetime(\'now\') WHERE primary_id = ? AND usage_date = ?'),
  recordActivity: db.prepare(`INSERT INTO user_activity (number, push_name, first_seen, last_seen, message_count, dm_message_count, group_message_count)
    VALUES (?, ?, datetime('now'), datetime('now'), 1, ?, ?)
    ON CONFLICT(number) DO UPDATE SET
      push_name = CASE WHEN excluded.push_name <> '' THEN excluded.push_name ELSE user_activity.push_name END,
      last_seen = datetime('now'), message_count = user_activity.message_count + 1,
      dm_message_count = user_activity.dm_message_count + excluded.dm_message_count,
      group_message_count = user_activity.group_message_count + excluded.group_message_count`),
  activityCount: db.prepare('SELECT COUNT(*) AS total, SUM(CASE WHEN dm_message_count > 0 THEN 1 ELSE 0 END) AS dm_users, SUM(CASE WHEN group_message_count > 0 THEN 1 ELSE 0 END) AS group_users FROM user_activity'),
  listDmActivity: db.prepare('SELECT number, push_name, first_seen, last_seen, message_count, dm_message_count, group_message_count FROM user_activity WHERE dm_message_count > 0 ORDER BY last_seen DESC LIMIT ? OFFSET ?'),
  listDmUsers: db.prepare('SELECT id, primary_id, phone_number AS number, push_name, first_seen, last_seen, message_count, dm_message_count, group_message_count FROM users WHERE dm_message_count > 0 ORDER BY id ASC LIMIT ? OFFSET ?'),
  userStats: db.prepare('SELECT COUNT(*) AS total, SUM(CASE WHEN dm_message_count > 0 THEN 1 ELSE 0 END) AS dm_users, SUM(CASE WHEN group_message_count > 0 THEN 1 ELSE 0 END) AS group_users FROM users'),
  userByPrimary: db.prepare('SELECT * FROM users WHERE primary_id = ?'),
  userByPhone: db.prepare('SELECT * FROM users WHERE phone_number = ?'),
  userById: db.prepare('SELECT * FROM users WHERE id = ?'),
  mapByJid: db.prepare('SELECT primary_id FROM lid_map WHERE jid = ?'),
  mapJid: db.prepare('INSERT INTO lid_map (jid, primary_id) VALUES (?, ?) ON CONFLICT(jid) DO UPDATE SET primary_id = excluded.primary_id'),
  upsertUser: db.prepare('INSERT INTO users (primary_id, phone_number, push_name) VALUES (?, ?, ?) ON CONFLICT(primary_id) DO UPDATE SET phone_number = COALESCE(excluded.phone_number, users.phone_number), push_name = CASE WHEN excluded.push_name <> \'\' THEN excluded.push_name ELSE users.push_name END, last_seen = datetime(\'now\')'),
  bumpUserActivity: db.prepare('UPDATE users SET push_name = CASE WHEN ? <> \'\' THEN ? ELSE push_name END, last_seen = datetime(\'now\'), message_count = message_count + 1, dm_message_count = dm_message_count + ?, group_message_count = group_message_count + ? WHERE primary_id = ?'),
  setLogOptIn: db.prepare('UPDATE users SET log_opt_in = ? WHERE primary_id = ?'),
  getLogOptIn: db.prepare('SELECT log_opt_in FROM users WHERE primary_id = ?'),
  insertChatLog: db.prepare('INSERT INTO chat_logs (primary_id, direction, content) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM users WHERE primary_id = ? AND log_opt_in = 1)'),
  deleteChatLogs: db.prepare('DELETE FROM chat_logs WHERE primary_id = ?'),
};

function normalizeIdentityJid(value) {
  if (typeof value !== 'string') return null;
  const raw = value.trim().toLowerCase();
  const at = raw.indexOf('@');
  if (at <= 0) return null;
  const local = raw.slice(0, at).split(':')[0];
  const domain = raw.slice(at + 1);
  if (domain === 's.whatsapp.net' && /^\d{8,15}$/.test(local)) return local + '@s.whatsapp.net';
  if (domain === 'lid' && /^\d{5,30}$/.test(local)) return local + '@lid';
  return null;
}
function resolveUserKey(jid, msg) {
  const key = (msg && msg.key) || {};
  const candidates = [];
  const add = (value) => {
    const normalized = normalizeIdentityJid(value);
    if (normalized && !candidates.includes(normalized)) candidates.push(normalized);
  };
  add(jid); add(key.remoteJid); add(key.remoteJidAlt); add(key.senderPn);
  add(key.participant); add(key.participantAlt); add(key.participantPn);
  const pn = candidates.find((value) => value.endsWith('@s.whatsapp.net')) || null;
  const lid = candidates.find((value) => value.endsWith('@lid')) || null;
  if (!pn && !lid) return null;
  let primaryId = null;
  for (const candidate of [pn, lid, ...candidates]) {
    if (!candidate) continue;
    const mapped = q.mapByJid.get(candidate);
    if (mapped && mapped.primary_id) { primaryId = mapped.primary_id; break; }
  }
  if (!primaryId) primaryId = pn || lid;
  const existingUser = q.userByPrimary.get(primaryId);
  const phoneNumber = pn ? pn.slice(0, pn.indexOf('@')) : ((existingUser && existingUser.phone_number) || (primaryId.endsWith('@s.whatsapp.net') ? primaryId.split('@')[0] : null));
  const pushName = String((msg && msg.pushName) || '').slice(0, 80);
  q.upsertUser.run(primaryId, phoneNumber, pushName);
  for (const candidate of candidates) q.mapJid.run(candidate, primaryId);
  return { primary_id: primaryId, phone_number: phoneNumber, user_id: (q.userByPrimary.get(primaryId) || {}).id || null };
}
module.exports = {
  raw: db,
  resolveUserKey,
  findUserForDetail: (target) => {
    const value = String(target || '').trim();
    if (/^\d{1,9}$/.test(value)) return q.userById.get(Number(value)) || null;
    const normalizedJid = normalizeIdentityJid(value);
    if (normalizedJid) {
      const mapped = q.mapByJid.get(normalizedJid);
      return mapped ? (q.userByPrimary.get(mapped.primary_id) || null) : null;
    }
    const number = value.replace(/\D/g, '');
    if (/^\d{8,15}$/.test(number)) return q.userByPhone.get(number) || null;
    return null;
  },
  getAiHistoryForUser: (primaryId, limit = 25) => {
    const max = Math.max(2, Math.min(30, Number(limit) || 25));
    const aliases = db.prepare('SELECT jid FROM lid_map WHERE primary_id = ?').all(String(primaryId)).map((row) => row.jid);
    if (!aliases.includes(String(primaryId))) aliases.push(String(primaryId));
    const user = q.userByPrimary.get(String(primaryId));
    if (user && user.phone_number) {
      const pnJid = user.phone_number + '@s.whatsapp.net';
      if (!aliases.includes(pnJid)) aliases.push(pnJid);
    }
    const rows = [];
    for (const alias of aliases) rows.push(...q.getAiHistoryWithTime.all(alias, max));
    return rows.sort((a, b) => Number(a.seq) - Number(b.seq)).slice(-max);
  },
  setChatLogOptIn: (primaryId, enabled) => q.setLogOptIn.run(enabled ? 1 : 0, String(primaryId)).changes > 0,
  getChatLogOptIn: (primaryId) => Boolean((q.getLogOptIn.get(String(primaryId)) || {}).log_opt_in),
  saveChatLog: (primaryId, direction, content) => {
    const cleanDirection = direction === 'out' ? 'out' : 'in';
    const cleanContent = String(content || '').trim().slice(0, 4000);
    if (!cleanContent) return false;
    return q.insertChatLog.run(String(primaryId), cleanDirection, cleanContent, String(primaryId)).changes > 0;
  },
  deleteChatLogs: (primaryId) => q.deleteChatLogs.run(String(primaryId)).changes,
  pruneChatLogsIfDue: () => {
    const lastRun = q.getSet.get('chat_logs_last_prune')?.value;
    const lastMs = lastRun ? Date.parse(lastRun) : 0;
    if (Number.isFinite(lastMs) && Date.now() - lastMs < 24 * 60 * 60 * 1000) return 0;
    const prune = db.transaction(() => {
      const result = db.prepare("DELETE FROM chat_logs WHERE created_at < datetime('now', '-30 days')").run();
      q.setSet.run('chat_logs_last_prune', new Date().toISOString());
      return result.changes;
    });
    return prune();
  },
  recordUserActivity: (number, pushName, isGroup, primaryId = null) => {
    const cleanNumber = String(number || '').replace(/\D/g, '');
    if (!/^\d{8,15}$/.test(cleanNumber)) return false;
    q.recordActivity.run(cleanNumber, String(pushName || '').slice(0, 80), isGroup ? 0 : 1, isGroup ? 1 : 0);
    const key = primaryId || (cleanNumber + '@s.whatsapp.net');
    q.upsertUser.run(String(key), cleanNumber, String(pushName || '').slice(0, 80));
    q.bumpUserActivity.run(String(pushName || '').slice(0, 80), String(pushName || '').slice(0, 80), isGroup ? 0 : 1, isGroup ? 1 : 0, String(key));
    return true;
  },
  getUserActivityStats: () => q.userStats.get(),
  listDmUsers: (limit = 30, offset = 0) => q.listDmUsers.all(Math.max(1, Math.min(100, Number(limit) || 30)), Math.max(0, Number(offset) || 0)),
  hasAccess: (n) => !!q.has.get(String(n)),
  addAccess: (n, label, by) => {
    const r = q.add.run(String(n), label || '', String(by));
    if (r.changes > 0) q.audit.run(String(by), 'ADD', String(n));
    return r.changes > 0;
  },
  delAccess: (n, by) => {
    const r = q.del.run(String(n));
    if (r.changes > 0) q.audit.run(String(by), 'DEL', String(n));
    return r.changes > 0;
  },
  listAccess: (limit = 30, offset = 0) => q.list.all(limit, offset),
  countAccess: () => q.count.get().c,
  recentAudit: (n = 15) => q.recent.all(n),
  getDailyAiUsage: (primaryId, date = new Date().toISOString().slice(0, 10)) => Number((q.getDailyAiUsage.get(String(primaryId), String(date)) || {}).used || 0),
  consumeDailyAiQuota: (primaryId, limit = 20, date = new Date().toISOString().slice(0, 10)) => {
    const cleanId = String(primaryId || '');
    if (!cleanId) return { allowed: false, used: 0, remaining: 0, limit };
    const reserve = db.transaction(() => {
      const used = Number((q.getDailyAiUsage.get(cleanId, String(date)) || {}).used || 0);
      if (used >= limit) return { allowed: false, used, remaining: 0, limit };
      q.upsertDailyAiUsage.run(cleanId, String(date));
      const nextUsed = used + 1;
      return { allowed: true, used: nextUsed, remaining: Math.max(0, limit - nextUsed), limit };
    });
    return reserve();
  },
  refundDailyAiQuota: (primaryId, date = new Date().toISOString().slice(0, 10)) => q.refundDailyAiUsage.run(String(primaryId), String(date)).changes > 0,
  getSetting: (k, def = null) => {
    const row = q.getSet.get(String(k));
    return row ? row.value : def;
  },
  setSetting: (k, v) => { q.setSet.run(String(k), String(v)); },
  getAiHistory: (key, limit = 25) => q.getAiHistory.all(String(key), Math.max(2, Math.min(30, Number(limit) || 25))).reverse(),
  getAiHistoryWithTime: (key, limit = 25) => q.getAiHistoryWithTime.all(String(key), Math.max(2, Math.min(30, Number(limit) || 12))).reverse(),
  saveAiExchange: (key, userText, assistantText, limit = 25) => {
    const save = db.transaction(() => {
      q.addAiHistory.run(String(key), 'user', String(userText).slice(0, 4000));
      q.addAiHistory.run(String(key), 'model', String(assistantText).slice(0, 4000));
      q.trimAiHistory.run(String(key), String(key), Math.max(2, Math.min(30, Number(limit) || 12)));
    });
    save();
  },
  getAiRules: () => {
    try {
      const value = JSON.parse(q.getSet.get('ai_owner_rules')?.value || '[]');
      return Array.isArray(value) ? value.filter((x) => typeof x === 'string') : [];
    } catch { return []; }
  },
  // Fakta dan preferensi owner disimpan terpisah dari aturan perilaku lama.
  // Penyimpanan memakai settings yang sudah ada agar database lama tetap utuh.
  getOwnerMemories: () => {
    try {
      const value = JSON.parse(q.getSet.get('ai_owner_memory')?.value || '[]');
      return Array.isArray(value) ? value.filter((item) =>
        item && typeof item.category === 'string' &&
        typeof item.key === 'string' && typeof item.value === 'string'
      ).slice(-50) : [];
    } catch { return []; }
  },
  upsertOwnerMemory: (category, key, value) => {
    const allowed = ['profile', 'preference', 'identity', 'context'];
    const cleanCategory = String(category || '').trim().toLowerCase();
    const cleanKey = String(key || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_').slice(0, 60);
    const cleanValue = String(value || '').trim().slice(0, 300);
    if (!allowed.includes(cleanCategory) || !cleanKey || !cleanValue) return { saved: false, count: module.exports.getOwnerMemories().length };
    const memories = module.exports.getOwnerMemories();
    const index = memories.findIndex((item) => item.category === cleanCategory && item.key === cleanKey);
    const entry = { category: cleanCategory, key: cleanKey, value: cleanValue, updatedAt: new Date().toISOString() };
    if (index >= 0) memories[index] = entry;
    else memories.push(entry);
    while (memories.length > 50) memories.shift();
    q.setSet.run('ai_owner_memory', JSON.stringify(memories));
    return { saved: true, updated: index >= 0, count: memories.length };
  },
  deleteOwnerMemory: (category, key) => {
    const memories = module.exports.getOwnerMemories();
    const cleanCategory = String(category || '').trim().toLowerCase();
    const cleanKey = String(key || '').trim().toLowerCase();
    const filtered = memories.filter((item) =>
      !((!cleanCategory || item.category === cleanCategory) && (!cleanKey || item.key === cleanKey))
    );
    if (filtered.length === memories.length) return false;
    q.setSet.run('ai_owner_memory', JSON.stringify(filtered));
    return true;
  },
  addAiRule: (rule) => {
    const rules = module.exports.getAiRules();
    const clean = String(rule || '').trim().slice(0, 500);
    if (!clean) return { added: false, count: rules.length };
    const existing = rules.findIndex((x) => x.toLowerCase() === clean.toLowerCase());
    if (existing >= 0) rules[existing] = clean;
    else rules.push(clean);
    while (rules.length > 30) rules.shift();
    q.setSet.run('ai_owner_rules', JSON.stringify(rules));
    return { added: true, count: rules.length, updated: existing >= 0 };
  },
  updateAiRule: (index, rule) => {
    const rules = module.exports.getAiRules();
    const clean = String(rule || '').trim().slice(0, 500);
    if (!Number.isInteger(index) || index < 1 || index > rules.length || !clean) return false;
    rules[index - 1] = clean;
    q.setSet.run('ai_owner_rules', JSON.stringify(rules));
    return true;
  },
  deleteAiRule: (index) => {
    const rules = module.exports.getAiRules();
    if (!Number.isInteger(index) || index < 1 || index > rules.length) return false;
    rules.splice(index - 1, 1);
    q.setSet.run('ai_owner_rules', JSON.stringify(rules));
    return true;
  },
  clearAiRules: () => { q.setSet.run('ai_owner_rules', '[]'); },
  addGamePoints: (jid, number, name, points = 10) => {
    q.addGamePoints.run(String(jid), String(number), String(name || ''), Math.max(0, Number(points) || 0));
    return q.getGameScore.get(String(jid), String(number));
  },
  deductGamePoints: (jid, number, name, points = 5) => {
    const amount = Math.max(0, Number(points) || 0);
    q.deductGamePoints.run(String(jid), String(number), String(name || ''), amount);
    return q.getGameScore.get(String(jid), String(number));
  },
  adjustGamePoints: (jid, number, name, points) => {
    const delta = Number(points);
    if (!Number.isFinite(delta) || !Number.isInteger(delta) || delta === 0) return null;
    q.adjustGamePoints.run(String(jid), String(number), String(name || ''), delta);
    return q.getGameScore.get(String(jid), String(number));
  },
  getGameScore: (jid, number) => q.getGameScore.get(String(jid), String(number)) || {
    group_jid: String(jid), number: String(number), name: '', points: 0, wins: 0,
  },
  getGameLeaderboard: (jid, limit = 10) => q.topGameScores.all(String(jid), Math.max(1, Math.min(50, Number(limit) || 10))),
  setGroupMute: (jid, number, untilMs) => { q.setMute.run(String(jid), String(number), Number(untilMs)); },
  getGroupMute: (jid, number) => {
    const row = q.getMute.get(String(jid), String(number));
    if (!row) return null;
    if (row.until_ms <= Date.now()) { q.delMute.run(String(jid), String(number)); return null; }
    return row.until_ms;
  },
  clearGroupMute: (jid, number) => q.delMute.run(String(jid), String(number)).changes > 0,
  getGroupSettings: (jid) => {
    const row = q.getGrp.get(String(jid));
    return row ? { antilink: !!row.antilink, welcome: !!row.welcome, games: row.games_enabled !== 0 } : { antilink: false, welcome: false, games: true };
  },
  setGroupSetting: (jid, field, enabled) => {
    const cur = q.getGrp.get(String(jid)) || { antilink: 0, welcome: 0, games_enabled: 1 };
    const next = {
      antilink: field === 'antilink' ? (enabled ? 1 : 0) : cur.antilink,
      welcome: field === 'welcome' ? (enabled ? 1 : 0) : cur.welcome,
      games_enabled: field === 'games' ? (enabled ? 1 : 0) : (cur.games_enabled === undefined ? 1 : cur.games_enabled),
    };
    q.setGrp.run(String(jid), next.antilink, next.welcome, next.games_enabled);
    return { antilink: !!next.antilink, welcome: !!next.welcome, games: !!next.games_enabled };
  },
};

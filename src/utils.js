'use strict';

const log = {
  _p(level, args) {
    const fn = level === 'ERROR' ? console.error : console.log;
    fn(`${new Date().toISOString()} [${level}]`, ...args);
  },
  info: (...a) => log._p('INFO', a),
  warn: (...a) => log._p('WARN', a),
  error: (...a) => log._p('ERROR', a),
};

/**
 * Normalisasi & validasi nomor HP ke format internasional tanpa "+".
 * "08123456789" -> "628123456789", "+62 812-3456-789" -> "628123456789"
 * Return null jika tidak valid (hanya angka, 8-15 digit, tidak diawali 0).
 */
function normalizeNumber(input) {
  if (input === null || input === undefined) return null;
  let n = String(input).trim().replace(/[\s\-().+]/g, '');
  if (!/^\d+$/.test(n)) return null;
  if (n.startsWith('00')) n = n.slice(2);
  else if (n.startsWith('0')) n = '62' + n.slice(1);
  if (!/^[1-9]\d{7,14}$/.test(n)) return null;
  return n;
}

/** "628123:12@s.whatsapp.net" -> "628123"; selain JID nomor biasa -> null */
function jidToNumber(jid) {
  if (!jid || typeof jid !== 'string' || !jid.endsWith('@s.whatsapp.net')) return null;
  const n = jid.split('@')[0].split(':')[0];
  return /^\d{8,15}$/.test(n) ? n : null;
}

/**
 * Ambil nomor PENGIRIM asli. Fail-closed: jika tidak bisa dipastikan -> null (ditolak).
 * Menangani JID @lid (format baru WhatsApp) lewat field *Pn / *Alt jika tersedia.
 */
function getSenderNumber(msg, sock) {
  const key = msg.key || {};
  if (key.fromMe) return jidToNumber(sock.user && sock.user.id);
  const isGroup = (key.remoteJid || '').endsWith('@g.us');
  const candidates = isGroup
    ? [key.participantPn, key.participantAlt, key.participant]
    : [key.senderPn, key.remoteJidAlt, key.remoteJid];
  for (const c of candidates) {
    const n = jidToNumber(c);
    if (n) return n;
  }
  return null;
}

function unwrapMessageContent(message) {
  let current = message;
  for (let i = 0; i < 5 && current; i++) {
    const nested = current.ephemeralMessage?.message ||
      current.viewOnceMessage?.message ||
      current.viewOnceMessageV2?.message ||
      current.documentWithCaptionMessage?.message;
    if (!nested) break;
    current = nested;
  }
  return current || {};
}

function getMessageContextInfo(msg) {
  const content = unwrapMessageContent(msg && msg.message);
  if (!content || typeof content !== 'object') return {};
  for (const value of Object.values(content)) {
    if (value && typeof value === 'object' && value.contextInfo) return value.contextInfo;
  }
  return {};
}

function extractText(msg) {
  const m = unwrapMessageContent(msg && msg.message);
  const t = m.conversation ||
    (m.extendedTextMessage && m.extendedTextMessage.text) ||
    (m.imageMessage && m.imageMessage.caption) ||
    (m.videoMessage && m.videoMessage.caption) ||
    (m.documentMessage && m.documentMessage.caption) || '';
  return String(t).slice(0, 2000);
}

function toNum(v) {
  if (v === null || v === undefined) return 0;
  if (typeof v === 'number') return v;
  if (typeof v.toNumber === 'function') return v.toNumber();
  return Number(v) || 0;
}

function sanitizeLabel(s) {
  return String(s || '').replace(/[^\p{L}\p{N} _.\-@]/gu, '').trim().slice(0, 40);
}

function formatUptime(sec) {
  sec = Math.floor(sec);
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600),
        m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return `${d}h ${h}j ${m}m ${s}d`;
}

function formatTime(sqliteUtc, tz) {
  try {
    return new Date(sqliteUtc.replace(' ', 'T') + 'Z')
      .toLocaleString('id-ID', { timeZone: tz, hour12: false });
  } catch { return sqliteUtc; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Ambil daftar JID target dari mention, reply/quoted, atau argumen nomor HP. */
function getTargetJids(msg, args = [], participants = []) {
  const m = msg.message || {};
  const ctx =
    (m.extendedTextMessage && m.extendedTextMessage.contextInfo) ||
    (m.imageMessage && m.imageMessage.contextInfo) ||
    (m.videoMessage && m.videoMessage.contextInfo) ||
    {};
  const mentioned = Array.isArray(ctx.mentionedJid) ? ctx.mentionedJid : [];
  const resolveParticipant = (jid) => {
    const raw = String(jid || '').toLowerCase();
    const base = raw.split('@')[0].split(':')[0];
    const participant = (Array.isArray(participants) ? participants : []).find((p) => {
      if (!p) return false;
      return [p.id, p.lid, p.phoneNumber, p.jid].some((value) => {
        if (!value) return false;
        const candidate = String(value).toLowerCase();
        return candidate === raw || candidate.split('@')[0].split(':')[0] === base;
      });
    });
    return participant && participant.id ? participant.id : jid;
  };
  if (mentioned.length > 0) return [...new Set(mentioned.map(resolveParticipant))];
  if (ctx.participant) return [resolveParticipant(ctx.participant)];
  const targets = [];
  for (const a of args) {
    const n = normalizeNumber(a.replace(/^@/, ''));
    if (n) targets.push(`${n}@s.whatsapp.net`);
  }
  return [...new Set(targets)];
}

/** Cek apakah peserta adalah admin/superadmin grup (mendukung @s.whatsapp.net & @lid). */
function isParticipantAdmin(participants = [], jid = '', number = '') {
  const normalizeJid = (value) => {
    if (!value || typeof value !== 'string') return '';
    const [left, domain] = value.toLowerCase().split('@');
    if (!left || !domain) return '';
    return `${left.split(':')[0]}@${domain}`;
  };
  const targetJids = new Set([jid].map(normalizeJid).filter(Boolean));
  const targetNumber = normalizeNumber(number) || jidToNumber(jid);
  return participants.some((p) => {
    if (!p || !p.admin) return false;
    const identities = [p.id, p.lid, p.phoneNumber, p.jid]
      .map(normalizeJid).filter(Boolean);
    if (identities.some((value) => targetJids.has(value))) return true;
    if (targetNumber && identities.some((value) => jidToNumber(value) === targetNumber)) return true;
    const participantNumber = normalizeNumber(p.phoneNumber);
    return Boolean(targetNumber && participantNumber === targetNumber);
  });
}

module.exports = {
  log, normalizeNumber, jidToNumber, getSenderNumber,
  extractText, unwrapMessageContent, getMessageContextInfo, toNum, sanitizeLabel, formatUptime, formatTime,
  sleep, getTargetJids, isParticipantAdmin,
};

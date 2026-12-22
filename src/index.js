'use strict';
const fs = require('fs');
const path = require('path');
const pino = require('pino');
const qrcode = require('qrcode-terminal');

// Patch known Baileys 6.7.x ACK/retry issues before loading the library.
require('../scripts/patch-baileys.js');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  makeCacheableSignalKeyStore,
  Browsers,
} = require('@whiskeysockets/baileys');

const config = require('./config');
const db = require('./db');
const { commands } = require('./commands');
const { startAdminApi } = require('./adminApi');
const ai = require('./ai');
const aiQueue = require('./aiQueue');
const { reportError } = require('./errorReporter');
const { createEncryptedBackup } = require('../scripts/backup');
const { log, getSenderNumber, extractText, getMessageContextInfo, toNum, jidToNumber, normalizeNumber, isParticipantAdmin } = require('./utils');

// Bersihkan chat_logs yang melewati retensi 30 hari saat startup dan cek berkala.
try { db.pruneChatLogsIfDue(); } catch (e) { log.warn('Auto-prune chat_logs gagal:', e && e.message); }
setInterval(() => {
  try { db.pruneChatLogsIfDue(); }
  catch (e) { log.warn('Auto-prune chat_logs gagal:', e && e.message); }
}, 6 * 60 * 60 * 1000).unref();

// Muat prefix tersimpan dari SQLite jika ada
const savedPrefix = db.getSetting('prefix');
if (savedPrefix) config.prefix = savedPrefix;

const LINK_REGEX = /(?:https?:\/\/|hxxps?:\/\/|www\.|(?:chat\.)?whatsapp\.(?:com|net)(?:\/|\b)|whatsapp\.com\/(?:channel|channel\/|invite|business)|wa\.me\/(?:channel\/)?|t\.me\/|telegram\.me\/|(?:[a-z0-9-]+\.)+(?:com|net|org|id|co|io|me|app|gg|dev|xyz|site|online|store|info|biz|top|live|link)(?:[/:?#][^\s]*)?)/i;

// ---------- Validasi konfigurasi ----------
if (config.owners.length === 0) {
  log.error('OWNER_NUMBERS belum diisi / tidak valid di file .env (contoh: 628123456789).');
  process.exit(2); // 2 = jangan di-restart otomatis
}

const sessionDir = path.join(config.dataDir, 'session');
fs.mkdirSync(sessionDir, { recursive: true, mode: 0o700 });
if (process.platform !== 'win32') { try { fs.chmodSync(sessionDir, 0o700); } catch {} }

const baileysLogger = pino({ level: 'warn' });
const startedAt = Date.now();
const runtime = {
  startedAt,
  connection: 'close',
  since: Date.now(),
  attempts: 0,
  user: null,
  qr: null,
  pairingCode: null,
};

// ---------- Rate limit (anti flood), owner dikecualikan ----------
const hits = new Map();
const pendingPlay = new Map();
const commandCooldowns = new Map();
const HEAVY_COMMAND_COOLDOWN_MS = 4000;
function checkCommandCooldown(sender, command) {
  const key = String(sender) + ':' + String(command);
  const now = Date.now();
  const until = commandCooldowns.get(key) || 0;
  if (until > now) return Math.ceil((until - now) / 1000);
  commandCooldowns.set(key, now + HEAVY_COMMAND_COOLDOWN_MS);
  if (commandCooldowns.size > 5000) {
    for (const [entry, expiry] of commandCooldowns) if (expiry <= now) commandCooldowns.delete(entry);
  }
  return 0;
}
// Konteks obrolan grup sementara agar AI memahami suasana tanpa membalas setiap pesan.
const groupChatContext = new Map();
function rateLimited(sender) {
  const now = Date.now();
  const arr = (hits.get(sender) || []).filter((t) => now - t < config.rateLimit.windowMs);
  arr.push(now);
  hits.set(sender, arr);
  return arr.length > config.rateLimit.max;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of hits) if (!v.some((t) => now - t < config.rateLimit.windowMs)) hits.delete(k);
}, 60_000).unref();

// ---------- Penanganan pesan ----------
async function onMessage(sock, msg) {
  // Jangan proses pesan yang dikirim oleh akun bot sendiri.
  if (msg.key && msg.key.fromMe) return;
  if (!msg.message) return;
  const jid = msg.key.remoteJid || '';
  if (!/@(s\.whatsapp\.net|lid|g\.us)$/.test(jid)) return; // abaikan status/broadcast/channel

  // Abaikan pesan lama yang menumpuk saat bot offline
  const ts = toNum(msg.messageTimestamp);
  if (ts && ts * 1000 < startedAt - 30_000) return;

  const text = extractText(msg).trim();
  const isGroup = jid.endsWith('@g.us');
  // Simpan pemetaan LID owner -> nomor asli saat WhatsApp menyediakan PN/Alt.
  // Pemetaan ini persisten di SQLite agar identitas owner tetap dikenali di grup.
  const rawSenderJid = isGroup ? (msg.key.participant || msg.key.participantAlt || '') : jid;
  const resolvedUser = db.resolveUserKey(rawSenderJid, msg);
  let sender = getSenderNumber(msg, sock) || (resolvedUser && resolvedUser.phone_number) || null;
  if (sender && config.owners.includes(sender) && rawSenderJid.endsWith('@lid')) {
    db.setSetting('owner_lid:' + rawSenderJid, sender);
  }
  if (!sender && rawSenderJid.endsWith('@lid')) {
    const mappedOwner = normalizeNumber(db.getSetting('owner_lid:' + rawSenderJid, ''));
    if (mappedOwner && config.owners.includes(mappedOwner)) sender = mappedOwner;
  }
  if (!sender) { log.warn('Pengirim tidak dapat diverifikasi -> ditolak'); return; }
  // Catat aktivitas tanpa menyimpan isi pesan: nomor, nama profil, waktu, dan hitungan DM/grup.
  // Data ini dipakai untuk statistik owner; isi percakapan tetap berada di ai_history terpisah.
  try { db.recordUserActivity(sender, msg.pushName || '', isGroup, resolvedUser && resolvedUser.primary_id); }
  catch (e) { log.warn('Gagal mencatat aktivitas pengguna:', e && e.message); }
  const isOwner = config.owners.includes(sender);
  const isWhitelisted = config.publicAccess || isOwner || db.hasAccess(sender);
  // Mode diam AI disimpan per grup; command bot biasa tetap diproses.
  const isAiPaused = isGroup && db.getSetting('ai_paused:' + jid, '0') === '1';

  // Mute individual: hapus pesan anggota selama masa mute masih aktif.
  if (isGroup && !msg.key.fromMe) {
    const mutedUntil = db.getGroupMute(jid, sender);
    if (mutedUntil) {
      try {
        await sock.sendMessage(jid, { delete: msg.key });
        return;
      } catch (e) {
        log.warn('Gagal menghapus pesan anggota yang di-mute:', e && e.message);
      }
    }
  }
  let responseQuotedMsg = msg;
  const reply = (t) => sock.sendMessage(jid, { text: t }, { quoted: responseQuotedMsg });
  const saveNonAiDm = (content, direction = 'in') => {
    if (isGroup || !resolvedUser || !db.getChatLogOptIn(resolvedUser.primary_id)) return false;
    try { return db.saveChatLog(resolvedUser.primary_id, direction, content); }
    catch (e) { log.warn('Gagal menyimpan chat_logs:', e && e.message); return false; }
  };

  // Bot hanya memproses pesan yang me-reply pesan milik bot sendiri.
  const contextInfo = getMessageContextInfo(msg);
  // Pada chat pribadi, pengirim pesan yang di-quote adalah lawan chat (bot).
  // Baileys tidak selalu mengisi contextInfo.participant untuk DM.
  const quotedParticipant = contextInfo && contextInfo.participant
    ? contextInfo.participant
    : (!isGroup && contextInfo && contextInfo.stanzaId ? jid : '');
  const normalizeJid = (value) => {
    const raw = String(value || '').toLowerCase();
    const at = raw.indexOf('@');
    if (at < 0) return raw.split(':')[0];
    return raw.slice(0, at).split(':')[0] + raw.slice(at);
  };
  const botJids = [sock.user && sock.user.id, sock.user && sock.user.lid]
    .filter(Boolean).map(normalizeJid);
  const quotedSender = normalizeJid(quotedParticipant);
  const isReplyToBot = Boolean(contextInfo && contextInfo.stanzaId && quotedSender && botJids.includes(quotedSender));
  const mentionedJids = (contextInfo && Array.isArray(contextInfo.mentionedJid) ? contextInfo.mentionedJid : [])
    .map(normalizeJid);
  const isMentionedBot = botJids.some((botJid) => mentionedJids.includes(botJid));
  // Buat objek pesan dari pesan asli yang di-quote owner, agar balasan pertama ZEN
  // menempel ke pesan member tersebut, bukan ke pesan perintah/tag milik owner.
  const quotedTargetMsg = contextInfo && contextInfo.stanzaId && contextInfo.quotedMessage
    ? {
        key: {
          remoteJid: jid,
          id: contextInfo.stanzaId,
          participant: isGroup ? quotedParticipant : undefined,
          fromMe: botJids.includes(normalizeJid(quotedParticipant)),
        },
        message: contextInfo.quotedMessage,
        messageTimestamp: msg.messageTimestamp,
      }
    : null;
  // Jika owner me-reply pesan member lalu mention ZEN, semua respons
  // harus mengutip pesan asli member, bukan instruksi owner.
  if (isGroup && isOwner && isMentionedBot && quotedTargetMsg) {
    responseQuotedMsg = quotedTargetMsg;
  }
  const compactRoast = (value) => {
    let result = String(value || '').replace(/\s+/g, ' ').trim();
    result = result.split(' ').slice(0, 25).join(' ');
    return result.slice(0, 180).trim();
  };

  // Mode reaksi saja per grup: ZEN tidak mengirim teks sampai owner mengaktifkannya lagi.
  if (isGroup) {
    const reactOnlyKey = 'ai_react_only:' + jid;
    const reactOnly = db.getSetting(reactOnlyKey, '0') === '1';
    const quietCommand = /\b(diam|diem|stop|cukup|udah|sudah|selesai|berhenti|off)\b/i.test(text);
    const speakCommand = /\b(ngomong|bicara|aktif|nyala|lanjut|on)\b/i.test(text);

    if (isOwner && isMentionedBot && quietCommand) {
      db.setSetting(reactOnlyKey, '1');
      db.setSetting('ai_roast:' + jid, '');
      await sock.sendMessage(jid, { react: { text: '🫡', key: msg.key } });
      return;
    }

    if (isOwner && isMentionedBot && speakCommand) {
      db.setSetting(reactOnlyKey, '0');
      await sock.sendMessage(jid, { react: { text: '🫡', key: msg.key } });
      return;
    }

    if (reactOnly) {
      // Dalam mode diam, hanya beri emoji pada pesan yang benar-benar me-reply pesan ZEN.
      if (isReplyToBot) {
        const reactions = ['😹', '😂', '🤣', '😼', '🙄', '💀', '🗿', '🤡'];
        const reaction = reactions[Math.floor(Math.random() * reactions.length)];
        await sock.sendMessage(jid, { react: { text: reaction, key: msg.key } });
      }
      return;
    }
  }

  // Mode roasting per grup: hanya owner yang dapat memulai dan menghentikannya.
  if (isGroup) {
    const roastKey = 'ai_roast:' + jid;
    let roastMode = null;
    try { roastMode = JSON.parse(db.getSetting(roastKey, 'null') || 'null'); } catch {}

    if (isOwner && isMentionedBot && contextInfo && contextInfo.stanzaId) {
      const targetJid = String(quotedParticipant || '');
      if (!targetJid || !targetJid.includes('@')) {
        return reply('❌ pengirim pesan yang lu reply nggak kebaca. reply langsung pesan membernya, lalu tag @ZEN');
      }
      let quotedNumber = jidToNumber(targetJid);
      if (!quotedNumber) {
        try {
          const meta = await sock.groupMetadata(jid);
          const targetParticipant = (meta.participants || []).find((p) =>
            [p.id, p.lid, p.phoneNumber, p.jid].some((value) =>
              normalizeJid(value) === normalizeJid(targetJid)
            )
          );
          quotedNumber = normalizeNumber(targetParticipant && targetParticipant.phoneNumber) ||
            jidToNumber(targetParticipant && targetParticipant.id) ||
            jidToNumber(targetParticipant && targetParticipant.jid);
        } catch (e) {
          log.warn('Gagal mencocokkan identitas target roasting:', e && e.message);
        }
      }
      const currentParticipant = msg.key.participant || jid;
      if (normalizeJid(targetJid) === normalizeJid(currentParticipant) ||
          (quotedNumber && String(quotedNumber) === String(sender)) ||
          botJids.includes(normalizeJid(targetJid))) {
        return reply('😹 lu harus reply pesan member lain, bukan pesan lu sendiri atau pesan ZEN');
      }
      {
        const quotedText = extractText({ message: contextInfo.quotedMessage || {} }).trim();
        if (!quotedText) return reply('❌ pesan yang lu reply nggak kebaca. coba reply pesan member lalu tag @ZEN lagi');
        if (normalizeJid(targetJid) === normalizeJid(msg.key.participant || '')) {
          return reply('😹 masa roasting diri sendiri? reply pesan member lain dulu');
        }
        const targetName = 'member yang pesannya dikutip';
        const prompt = 'Owner mengaktifkan mode roasting untuk member yang pesannya dikutip. Nama pengirim pesan: ' + targetName +
          '. Isi pesan member yang dikutip: "' + quotedText.slice(0, 1000) +
          '". Mulai balas dengan roasting ringan, cerdas, spontan, dan lucu. Jangan menyerang hal sensitif, keluarga, fisik, identitas, agama, atau kondisi pribadi. Balas langsung sebagai ZEN, singkat seperti chat grup.';
        try {
          const firstRoast = await aiQueue.run(() => ai.ask({
            text: prompt,
            jid: jid + ':roast:' + normalizeJid(targetJid),
            config, db, authority: 'owner', trigger: 'roast_start',
          }));
          if (typeof firstRoast !== 'string' || !firstRoast.trim() || firstRoast.trim().toLowerCase() === 'undefined') {
            throw new Error('AI tidak menghasilkan teks roasting yang valid');
          }
          db.setSetting(roastKey, JSON.stringify({ targetJid, targetNumber: quotedNumber || null, startedBy: sender, startedAt: Date.now() }));
          await sock.sendMessage(jid, {
            text: compactRoast(firstRoast),
          }, { quoted: quotedTargetMsg || msg });
          return;
        } catch (e) {
          log.warn('Gagal memulai mode roasting:', e && (e.stack || e.message) || e);
          await reportError(sock, config, 'roast_start', e);
          return reply('⚠️ ZEN lagi gagal nyiapin roasting. coba sekali lagi');
        }
      }
    }

    const sameRoastTarget = Boolean(roastMode && (
      normalizeJid(msg.key.participant || '') === normalizeJid(roastMode.targetJid || '') ||
      (roastMode.targetNumber && sender === String(roastMode.targetNumber))
    ));
    if (roastMode && sameRoastTarget) {
      // Saat sesi aktif, ZEN hanya membalas jika target me-reply pesan ZEN.
      // Pesan biasa target (yang tidak mengutip pesan bot) harus diabaikan.
      if (!isReplyToBot && !isMentionedBot) return;
      if (isAiPaused) return;
      if (!text || text.startsWith(config.prefix) || !ai.getProviders(config).length) return;
      try {
        const roastAnswer = await aiQueue.run(() => ai.ask({
          text: 'Member yang sedang diajak adu bacot membalas: "' + text.slice(0, 1200) +
            '". Balas balik dengan roasting yang cerdas, spontan, lucu, dan setara intensitasnya. Tetap playful, jangan menyerang keluarga, fisik, identitas, agama, trauma, atau kondisi pribadi. Jangan mengajak anggota lain mengeroyoknya. Mode tetap aktif sampai owner sendiri tag @ZEN dan mengetik stop.',
          jid: jid + ':roast:' + normalizeJid(roastMode.targetJid),
          config, db, authority: 'public', trigger: 'roast',
        }));
        return sock.sendMessage(jid, { text: compactRoast(roastAnswer) }, { quoted: msg });
      } catch (e) {
        log.warn('Roasting AI gagal:', e && (e.stack || e.message) || e);
        await reportError(sock, config, 'roast', e);
        return;
      }
    }
  }

  // Di grup, AI publik hanya merespons jika bot di-mention atau pesan me-reply bot.

  // --- PILIHAN AUDIO AUDIUS ---
  if (/^[1-5]$/.test(text) && msg.message &&
      msg.message.extendedTextMessage &&
      msg.message.extendedTextMessage.contextInfo &&
      msg.message.extendedTextMessage.contextInfo.stanzaId &&
      commands.play && commands.play.handleSelection) {
    const selectionSender = getSenderNumber(msg, sock);
    if (selectionSender) {
      // Pilihan 1-5 adalah kelanjutan dari .play, bukan pemanggilan command baru.
      const handled = await commands.play.handleSelection({
        sock,
        msg,
        jid,
        sender: selectionSender,
        pendingPlay,
        reply: (t) => sock.sendMessage(jid, { text: t }, { quoted: msg }),
      });
      if (handled) return;
    }
  }


  // --- ANTILINK GRUP ---
  const linkCheckText = text
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s*(?:\[\.\]|\(\.\)|\{dot\})\s*/gi, '.')
    .replace(/\s+\(dot\)\s+/gi, '.');
  if (isGroup && !msg.key.fromMe && linkCheckText && LINK_REGEX.test(linkCheckText)) {
    const gs = db.getGroupSettings(jid);
    if (gs.antilink) {
      try {
        const meta = await sock.groupMetadata(jid);
        const senderNum = getSenderNumber(msg, sock);
        const isBotOwner = senderNum && config.owners.includes(senderNum);
        const isBotAdmin =
          isParticipantAdmin(meta.participants, sock.user && sock.user.id, jidToNumber(sock.user && sock.user.id)) ||
          isParticipantAdmin(meta.participants, sock.user && sock.user.lid, '');
        // Berlaku untuk anggota publik maupun whitelist, termasuk admin grup.
        // Owner bot dikecualikan agar tetap bisa mengelola grup.
        if (!isBotOwner && isBotAdmin) {
          await sock.sendMessage(jid, { delete: msg.key });
          const targetMention = msg.key.participant || msg.key.remoteJid;
          await sock.sendMessage(jid, {
            text: '🛡️ @' + targetMention.split('@')[0].split(':')[0] + ', tautan grup/saluran tidak diperbolehkan di grup ini. Pesan dihapus otomatis.',
            mentions: [targetMention],
          });
          return;
        } else if (!isBotOwner && !isBotAdmin) {
          log.warn('Antilink aktif di ' + jid + ', tetapi bot bukan admin; pesan tautan dari ' + senderNum + ' tidak dapat dihapus.');
          return;
        }
      } catch (e) {
        log.warn('Antilink check gagal:', e && e.message);
      }
    }
  }

  // Mode owner-only berlaku untuk AI, command, dan pilihan interaktif; moderasi anti-link tetap berjalan.
  if (!isOwner && db.getSetting('bot_owner_only', '0') === '1') {
    const isRequestingBot = text.startsWith(config.prefix) || isMentionedBot || isReplyToBot;
    if (isRequestingBot) {
      log.info(`BOT TERKUNCI: ${sender} mencoba menggunakan bot`);
      return reply('🔒 Bot sedang dikunci oleh owner. Hanya owner yang dapat menggunakannya saat ini.');
    }
    return;
  }

  // Simpan konteks chat grup secara sementara. AI tetap diam kecuali ada reply ke pesannya.
  if (isGroup && text && !text.startsWith(config.prefix) && !msg.key.fromMe) {
    const recent = groupChatContext.get(jid) || [];
    recent.push({
      name: String(msg.pushName || 'Anggota').slice(0, 40),
      jid: msg.key.participant || msg.key.remoteJid || '',
      number: sender,
      text: text.slice(0, 500),
    });
    if (recent.length > 12) recent.splice(0, recent.length - 12);
    groupChatContext.set(jid, recent);
  }

  // Masukan khusus owner untuk mengajari perilaku AI: uy: <aturan>
  if (isOwner && /^uy\s*:/i.test(text)) {
    const rule = text.replace(/^uy\s*:/i, '').trim();
    if (isGroup) return reply('🔒 Kirim masukan uy: melalui chat pribadi dengan bot agar aturan owner tidak terlihat di grup.');
    if (!rule) return reply('Format: uy: <masukan untuk AI>\nContoh: uy: jawab dengan santai dan singkat.');
    const saved = db.addAiRule(rule);
    return reply(`🧠 Masukan owner berhasil disimpan!\nAturan aktif: ${saved.count}/30\nAI akan menerapkannya pada percakapan berikutnya.`);
  }

  // Jawaban permainan tebak hero diproses sebelum pesan biasa diteruskan ke AI.
  if (!text.startsWith(config.prefix) && isGroup && commands.tebakhero && commands.tebakhero.handleAnswer) {
    const groupFeatures = db.getGroupSettings(jid);
    if (groupFeatures.games) {
      const handled = await commands.tebakhero.handleAnswer({ sock, msg, jid, sender, text });
      if (handled) return;
    }
  }

  // Pahami maksud pesan dengan model AI, bukan daftar frasa/regex yang kaku.
  // Hanya command yang terdaftar yang boleh dipanggil; hak akses tetap diperiksa di sini.
  let ownerTemporaryInstruction = '';
  if (!isAiPaused && text && !text.startsWith(config.prefix) && (!isGroup || isReplyToBot || isMentionedBot)) {
    let intent;
    // Pertanyaan waktu saat ini dan uptime dibedakan secara deterministik.
    // Jangan biarkan classifier menukar "jam berapa sekarang?" dengan command runtime.
    const normalizedQuestion = text.toLowerCase().replace(/[’']/g, '').replace(/\s+/g, ' ').trim();
    const asksUptime = /\b(uptime|lama\s+(?:bot\s+)?aktif|sudah\s+aktif\s+berapa|aktif\s+berapa\s+lama|sejak\s+kapan\s+(?:bot\s+)?aktif)\b/i.test(normalizedQuestion);
    const asksCurrentTime = !asksUptime && (
      /\b(jam|pukul|waktu)\b.*\b(sekarang|skrng|saat\s+ini|berapa|brp|brapa|brpa)\b/i.test(normalizedQuestion) ||
      /\b(sekarang|skrng|saat\s+ini)\b.*\b(jam|pukul|waktu)\b/i.test(normalizedQuestion) ||
      /\bjam\s*(?:brp|brapa|brpa|berapa)\b/i.test(normalizedQuestion)
    );
    if (asksCurrentTime) intent = { type: 'command', name: 'tanggal', args: [] };
    else if (asksUptime) intent = { type: 'command', name: 'runtime', args: [] };
    try {
      if (!intent) intent = await aiQueue.run(() => ai.classifyIntent({
        text,
        jid: isGroup ? `${jid}:${sender}` : jid,
        db,
        config,
        commandNames: Object.keys(commands).filter((name) => !commands[name].hidden || (isOwner && commands[name].owner)),
        authority: isOwner && !isGroup ? 'owner' : 'public',
        ownerAccess: isOwner,
      }));
    } catch (e) {
      if (e && e.code === 'AI_QUEUE_FULL') return reply('⏳ AI sedang ramai. Coba kirim pesan lagi sebentar ya.');
      throw e;
    }
    if (intent && intent.type === 'clarify') return reply(intent.question);
    if (isOwner && !isGroup && intent && intent.type === 'owner_memory') {
      const saved = db.upsertOwnerMemory(intent.category, intent.key, intent.value);
      if (saved.saved) return reply('🧠 oke, gue simpan buat diingat. ' + intent.key + ': ' + intent.value + (saved.updated ? ' (memori diperbarui)' : ''));
    }
    if (isOwner && !isGroup && intent && intent.type === 'owner_rule') {
      const saved = db.addAiRule(intent.rule);
      return reply('🧠 siap, aturan baru gue simpan dan bakal gue terapkan ke depannya. aturan aktif: ' + saved.count + '/30.');
    }
    if (isOwner && !isGroup && intent && intent.type === 'owner_forget') {
      const removed = db.deleteOwnerMemory(intent.category, intent.key);
      return reply(removed ? 'oke, memori yang diminta sudah gue hapus dari catatan ZEN.' : 'gue nggak nemu memori itu di catatan.');
    }
    if (isOwner && !isGroup && intent && intent.type === 'owner_temporary') {
      ownerTemporaryInstruction = intent.instruction;
    }
    if (intent && intent.type === 'command') {
      const name = intent.name;
      const cmd = commands[name];
      if (cmd) {
        if (cmd.owner && !isOwner) return reply('⛔ Perintah ini khusus owner.');
        if (!isWhitelisted && cmd.category !== 'hiburan' && name !== 'menu' && !['logdm', 'hapuslog'].includes(name)) {
          return reply('⛔ Akses publik hanya untuk menu hiburan. Ketik ' + config.prefix + 'menu');
        }
        if (cmd.group && !isGroup) return reply('⛔ Perintah ini hanya bisa digunakan di dalam grup.');
        if (isGroup && cmd.category === 'hiburan' && !db.getGroupSettings(jid).games) {
          return reply('🔕 Fitur game/hiburan sedang dimatikan di grup ini oleh admin.');
        }
        if (!isOwner && rateLimited(sender)) return;
        let groupMeta = null;
        if (cmd.group) {
          try { groupMeta = await sock.groupMetadata(jid); }
          catch { return reply('Data grup belum bisa diambil. Coba lagi sebentar.'); }
          if (cmd.admin && !isOwner &&
              !isParticipantAdmin(groupMeta.participants, msg.key.participant, sender)) {
            return reply('⛔ Perintah ini hanya untuk admin grup.');
          }
          if (cmd.botAdmin) {
            const botAdmin =
              isParticipantAdmin(groupMeta.participants, sock.user && sock.user.id, jidToNumber(sock.user && sock.user.id)) ||
              isParticipantAdmin(groupMeta.participants, sock.user && sock.user.lid, '');
            if (!botAdmin) return reply('⛔ Bot harus menjadi admin grup untuk menjalankan perintah ini.');
          }
        }
        log.info('NATURAL INTENT ' + sender + ' -> ' + config.prefix + name);
        if (!isGroup && !['logdm', 'hapuslog'].includes(name)) saveNonAiDm(text, 'in');
        // Simpan pasangan pesan + jawaban untuk command data read-only owner DM,
        // agar follow-up seperti "sebutkan semuanya" tetap punya konteks.
        const contextualCommands = new Set(['aktivitas', 'pernahchat', 'jumlahdm', 'detaildm', 'daftargrup', 'jumlahgrup', 'statuszen']);
        let commandReplyText = '';
        const contextualReply = async (message, ...replyArgs) => {
          if (typeof message === 'string') commandReplyText = message;
          return reply(message, ...replyArgs);
        };
        const result = await cmd.run({
          sock, msg, jid, sender, userKey: resolvedUser && resolvedUser.primary_id, isOwner, isWhitelisted, isGroup, groupMeta,
          args: intent.args || [], reply: async (message, ...replyArgs) => {
            if (!isGroup && !['logdm', 'hapuslog'].includes(name) && typeof message === 'string') saveNonAiDm(message, 'out');
            return contextualReply(message, ...replyArgs);
          }, pendingPlay,
          groupContext: isGroup ? (groupChatContext.get(jid) || []) : [],
        });
        if (isOwner && !isGroup && contextualCommands.has(name) && commandReplyText) {
          try { db.saveAiExchange(jid, text, commandReplyText, 25); }
          catch (e) { log.warn('Gagal menyimpan konteks command owner:', e && e.message); }
        }
        return result;
      }
    }
  }

  // AI hanya merespons jika pesan secara langsung me-reply pesan bot; mention saja tidak cukup.
  if (!text.startsWith(config.prefix) && !isAiPaused) {
    if (!text) return;
    if (!ai.getProviders(config).length) {
      if (!isGroup) saveNonAiDm(text, 'in');
      return;
    }
    let authority = isOwner ? 'owner' : 'public';
    if (isGroup) {
      if (!isOwner) {
        try {
          const meta = await sock.groupMetadata(jid);
          if (isParticipantAdmin(meta.participants, msg.key.participant, sender)) authority = 'admin';
        } catch (e) { log.warn('Gagal menentukan peran admin untuk AI:', e && e.message); }
      }
      // Pesan grup boleh memicu AI lewat mention langsung ATAU reply ke pesan ZEN.
      if (!isReplyToBot && !isMentionedBot) return;
    } else {
      // Chat pribadi: balas pesan masuk dari siapa pun, termasuk owner.
      // Pesan dari akun bot sendiri sudah dihentikan di awal handler.
    }
    if (!isOwner && rateLimited(sender)) return;
    try {
      const commandKnowledge = Object.entries(commands)
        .filter(([name, cmd]) => (!cmd.hidden || (isOwner && cmd.owner)) && (isOwner || !cmd.owner))
        .map(([name, cmd]) => {
          const description = typeof cmd.desc === 'function' ? cmd.desc(config.prefix) : cmd.desc;
          return config.prefix + name + ': ' + String(description || cmd.category || 'perintah bot');
        }).join('\n');
      const answer = await aiQueue.run(() => ai.ask({ text, jid: isGroup ? `${jid}:${sender}` : jid, config, db, authority, trigger: isGroup ? (isMentionedBot ? 'mention' : 'reply') : 'dm', groupContext: isGroup ? (groupChatContext.get(jid) || []) : [], ownerTemporaryInstruction, commandKnowledge }));
      return reply(answer);
    } catch (e) {
      // Jika semua provider gagal, jangan kirim pesan error teknis/generik ke chat.
      // Catat detailnya di log agar owner bisa memeriksa tanpa mengganggu percakapan.
      if (e && e.code === 'AI_QUEUE_FULL') return reply('⏳ AI sedang ramai. Coba kirim pesan lagi sebentar ya.');
      log.warn('AI gagal menjawab setelah mencoba provider cadangan:', e && e.message);
      await reportError(sock, config, '.ai / AI reply', e);
      return;
    }
  }

  // Saat AI grup dibisukan, pesan biasa diabaikan tanpa dianggap command tidak dikenal.
  if (isAiPaused && !text.startsWith(config.prefix)) return;

  const [rawName, ...args] = text.slice(config.prefix.length).trim().split(/\s+/);
  const name = (rawName || '').toLowerCase();
  if (!name) return;

  // --- GERBANG KEAMANAN ---

  if (!isOwner && rateLimited(sender)) { log.warn(`Rate limit: ${sender}`); return; }

  if (!Object.prototype.hasOwnProperty.call(commands, name)) {
    return reply(`❓ Perintah tidak dikenal. Ketik ${config.prefix}menu`);
  }
  const cmd = commands[name];
  if (cmd.owner && !isOwner) {
    log.warn(`Non-owner coba perintah owner: ${sender} -> ${name}`);
    return reply('⛔ Perintah ini khusus owner.');
  }
  if (!isWhitelisted && cmd.category !== 'hiburan' && name !== 'menu' && !['logdm', 'hapuslog'].includes(name)) {
    log.info(`TERBATAS ${sender} -> ${config.prefix}${name}`);
    return reply(`⛔ Akses publik hanya untuk menu hiburan. Ketik ${config.prefix}menu`);
  }
  if (cmd.group && !isGroup) {
    return reply('⛔ Perintah ini hanya bisa digunakan di dalam grup.');
  }
  if (isGroup && cmd.category === 'hiburan' && !db.getGroupSettings(jid).games) {
    return reply('🔕 Fitur game/hiburan sedang dimatikan di grup ini oleh admin.');
  }

  let groupMeta = null;
  if (cmd.group) {
    try {
      groupMeta = await sock.groupMetadata(jid);
    } catch (e) {
      log.error('Gagal mengambil metadata grup:', e && e.message);
      return reply('❌ Gagal mengambil data grup.');
    }
    if (cmd.admin && !isOwner) {
      const senderAdmin = isParticipantAdmin(groupMeta.participants, msg.key.participant, sender);
      if (!senderAdmin) return reply('⛔ Perintah ini hanya untuk admin grup.');
    }
    if (cmd.botAdmin) {
      const botAdmin =
        isParticipantAdmin(groupMeta.participants, sock.user && sock.user.id, jidToNumber(sock.user && sock.user.id)) ||
        isParticipantAdmin(groupMeta.participants, sock.user && sock.user.lid, '');
      if (!botAdmin) return reply('⛔ Bot harus menjadi admin grup untuk menjalankan perintah ini.');
    }
  }

  const cooldownCommands = new Set(['ai', 'play', 'bratb', 'bratk']);
  if (cooldownCommands.has(name)) {
    const waitSeconds = checkCommandCooldown(sender, name);
    if (waitSeconds) return reply('⏳ tunggu ' + waitSeconds + ' detik sebelum memakai ' + config.prefix + name + ' lagi');
  }
  log.info(`OK       ${sender}${isOwner ? ' (owner)' : isWhitelisted ? '' : ' (publik)'} -> ${config.prefix}${name}`);
  if (!isGroup && !['logdm', 'hapuslog'].includes(name)) saveNonAiDm(text, 'in');
  const commandReply = async (message, ...replyArgs) => {
    if (!isGroup && !['logdm', 'hapuslog'].includes(name) && typeof message === 'string') saveNonAiDm(message, 'out');
    return reply(message, ...replyArgs);
  };
  try {
    await cmd.run({
      sock, msg, jid, sender, userKey: resolvedUser && resolvedUser.primary_id, isOwner, isWhitelisted, isGroup, groupMeta, args, reply: commandReply, pendingPlay,
      groupContext: isGroup ? (groupChatContext.get(jid) || []) : [],
    });
  } catch (error) {
    log.error('Command .' + name + ' gagal:', error && (error.stack || error.message) || error);
    await reportError(sock, config, '.' + name, error);
    return reply('⚠️ perintah gagal diproses. owner sudah diberi laporan jika notifikasi tersedia');
  }
}

// ---------- Koneksi WhatsApp ----------
async function start() {
  const { state, saveCreds } = await useMultiFileAuthState(sessionDir);

  let version;
  try {
    const latestWeb = await fetchLatestWaWebVersion({});
    if (latestWeb && latestWeb.isLatest && Array.isArray(latestWeb.version)) {
      version = latestWeb.version;
      log.info(`Versi WhatsApp Web terbaru digunakan: ${version.join('.')}`);
    } else {
      log.warn('Versi WhatsApp Web terbaru tidak tersedia; mencoba versi bawaan Baileys.');
      const fallback = await fetchLatestBaileysVersion();
      version = fallback && fallback.version;
      if (version) log.info(`Versi fallback Baileys: ${version.join('.')}`);
      if (latestWeb && latestWeb.error && latestWeb.error.message) {
        log.warn('Detail pengambilan versi WhatsApp Web:', latestWeb.error.message);
      }
    }
  } catch (e) {
    log.warn('Gagal mengambil versi WhatsApp Web terbaru:', e && e.message);
    try {
      const fallback = await fetchLatestBaileysVersion();
      version = fallback && fallback.version;
      if (version) log.info(`Versi fallback Baileys: ${version.join('.')}`);
    } catch (fallbackError) {
      log.warn('Gagal mengambil versi fallback Baileys:', fallbackError && fallbackError.message);
    }
  }

  const sock = makeWASocket({
    ...(version ? { version } : {}),
    auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, baileysLogger) },
    logger: baileysLogger,
    browser: Browsers.ubuntu('Chrome'),
    syncFullHistory: false,
    markOnlineOnConnect: false,
    generateHighQualityLinkPreview: false,
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async (u) => {
    const { connection, lastDisconnect, qr } = u;

    if (qr) {
      runtime.qr = qr;
      log.info('Scan QR berikut: WhatsApp > Perangkat tertaut > Tautkan perangkat');
      qrcode.generate(qr, { small: true });
    }

    if (connection) { runtime.connection = connection; runtime.since = Date.now(); }

    if (connection === 'open') {
      runtime.attempts = 0;
      runtime.qr = null;
      runtime.pairingCode = null;
      runtime.user = (sock.user && sock.user.id) || null;
      log.info(`✅ Terhubung sebagai ${sock.user && sock.user.id}`);
      if (!config.backupTimerStarted) {
        config.backupTimerStarted = true;
        const runBackupIfDue = async () => {
          if (!process.env.BACKUP_KEY) {
            if (!config.backupKeyWarningShown) {
              config.backupKeyWarningShown = true;
              log.warn('BACKUP_KEY belum diset; backup otomatis terenkripsi dilewati.');
            }
            return;
          }
          const last = Number(db.getSetting('last_encrypted_backup_at', '0')) || 0;
          if (Date.now() - last < 24 * 60 * 60 * 1000) return;
          let encryptedPath = null;
          try {
            const backup = await createEncryptedBackup(db);
            encryptedPath = backup.path;
            for (const owner of config.owners) {
              await sock.sendMessage(owner + '@s.whatsapp.net', {
                document: fs.readFileSync(encryptedPath),
                mimetype: 'application/octet-stream',
                fileName: backup.fileName,
                caption: '🔐 Backup database + sesi ZEN terenkripsi otomatis.',
              });
            }
            db.setSetting('last_encrypted_backup_at', String(Date.now()));
            log.info('Backup terenkripsi berhasil dikirim ke DM owner.');
          } catch (error) {
            log.error('Backup terenkripsi gagal:', error && (error.stack || error.message) || error);
            await reportError(sock, config, 'backup otomatis', error);
          } finally {
            if (encryptedPath) { try { fs.unlinkSync(encryptedPath); } catch (error) { log.warn('Gagal menghapus file backup sementara:', error.message); } }
          }
        };
        setTimeout(runBackupIfDue, 30_000).unref();
        setInterval(runBackupIfDue, 60 * 60 * 1000).unref();
      }
    }

    if (connection === 'close') {
      runtime.user = null;
      runtime.qr = null;
      runtime.pairingCode = null;
      const code = lastDisconnect && lastDisconnect.error && lastDisconnect.error.output
        ? lastDisconnect.error.output.statusCode : undefined;
      const disconnectError = lastDisconnect && lastDisconnect.error;
      const disconnectMessage = disconnectError && disconnectError.message;
      const disconnectPayload = disconnectError && disconnectError.output && disconnectError.output.payload;
      log.warn(`Koneksi terputus (kode ${code})${disconnectMessage ? `: ${disconnectMessage}` : ''}`);
      if (disconnectPayload && (disconnectPayload.message || disconnectPayload.error)) {
        log.warn('Detail penolakan WhatsApp:', disconnectPayload.message || disconnectPayload.error);
      }

      if (code === DisconnectReason.loggedOut) {
        log.error('WhatsApp melaporkan sesi logout (401). Folder session dipertahankan; tidak ada file login yang dihapus. Perlu pemeriksaan manual sebelum mencoba login ulang.');
        return;
      }
      if (code === DisconnectReason.connectionReplaced) {
        log.error('Sesi dipakai instance lain (connectionReplaced). Pastikan hanya satu bot berjalan.');
        process.exit(2);
      }
      const delay = code === DisconnectReason.restartRequired
        ? 500
        : Math.min(30_000, 2_000 * 2 ** Math.min(runtime.attempts++, 4));
      log.info(`Menyambung ulang dalam ${Math.round(delay / 1000)} detik...`);
      setTimeout(() => start().catch((e) => { log.error('Gagal start ulang:', e); process.exit(1); }), delay);
    }
  });

  // Login selalu menggunakan QR agar bisa dipindai dari panel /panel.
  // PAIRING_NUMBER di Railway tidak lagi mengalihkan proses login ke kode tautan.
  
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const msg of messages) {
      try { await onMessage(sock, msg); }
      catch (e) {
        log.error('Error menangani pesan:', e && (e.stack || e.message) || e);
        const incoming = extractText(msg).trim();
        const command = incoming.startsWith(config.prefix) ? incoming.split(/\s+/)[0].slice(0, 40) : 'message handler';
        await reportError(sock, config, command, e);
      }
    }
  });

  sock.ev.on('group-participants.update', async (update) => {
    try {
      log.info('Event grup:', update.action, update.id, JSON.stringify(update.participants));
      if (update.action !== 'add' || !update.id || !Array.isArray(update.participants)) return;
      const gs = db.getGroupSettings(update.id);
      if (!gs.welcome) return;
      const mentions = update.participants
        .map((p) => (typeof p === 'string' ? p : p && p.id))
        .filter(Boolean);
      if (!mentions.length) return;
      let subject = 'ini';
      try {
        const meta = await sock.groupMetadata(update.id);
        if (meta && meta.subject) subject = meta.subject;
      } catch {}
      const tags = mentions.map((m) => `@${m.split('@')[0].split(':')[0]}`).join(', ');
      await sock.sendMessage(update.id, {
        text:
          `👋 Selamat datang ${tags} di grup *${subject}*!\n\n` +
          `🙋‍♂️/🙋‍♀️ *FORMAT PERKENALAN MEMBER*\n` +
          `━━━━━━━━━━━━━━━━━━━\n` +
          `•  Nama / Panggilan :\n` +
          `•  Asal :\n` +
          `•  Umur (opsional) :\n` +
          `•  Jenis kelamin :\n` +
          `•  Game favorit :\n` +
          `━━━━━━━━━━━━━━━━━━━\n` +
          `💬 NOTE\n` +
          `━━━━━━━━━━━━━━━━━━━\n` +
          `wajib isi ya kimay dikit doang ini.\n` +
          `━━━━━━━━━━━━━━━━━━━`,
        mentions,
      });
    } catch (e) {
      log.warn('Welcome message gagal:', e && e.message);
    }
  });
}

// ---------- Watchdog & proteksi crash ----------
setInterval(() => {
  // Jika tidak terhubung > 5 menit, keluar agar PM2 / start.bat me-restart proses
  if (runtime.connection !== 'open' && Date.now() - runtime.since > 5 * 60_000) {
    log.error('Tidak terhubung > 5 menit. Restart proses...');
    process.exit(1);
  }
}, 60_000).unref();

let httpServer = null;
process.on('unhandledRejection', (e) => log.error('unhandledRejection:', e));
process.on('uncaughtException', (e) => { log.error('uncaughtException:', e); process.exit(1); });
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    log.info(`${sig} diterima, berhenti.`);
    try {
      if (httpServer) {
        httpServer.close();
        if (typeof httpServer.closeAllConnections === 'function') httpServer.closeAllConnections();
      }
    } catch {}
    try { db.raw.close(); } catch {}
    process.exit(0);
  });
}

log.info(`Memulai ${config.botName} | owner: ${config.owners.join(', ')} | akses terdaftar: ${db.countAccess()}`);
httpServer = startAdminApi({ config, db, runtime });
start().catch((e) => { log.error('Gagal memulai bot:', e); process.exit(1); });

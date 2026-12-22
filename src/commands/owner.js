'use strict';
const fs = require('fs');
const path = require('path');
const config = require('../config');
const db = require('../db');
const { normalizeNumber, sanitizeLabel, formatTime, jidToNumber, sleep, getTargetJids } = require('../utils');

const PAGE_SIZE = 30;

module.exports = {
  uylist: {
    category: 'owner',
    owner: true,
    desc: 'Lihat aturan AI dari owner',
    async run({ reply }) {
      const rules = db.getAiRules();
      if (!rules.length) return reply('📭 Belum ada masukan uy: yang tersimpan.');
      return reply('🧠 *Aturan AI dari owner*\n\n' + rules.map((r, i) => `${i + 1}. ${r}`).join('\n\n') + `\n\nHapus: ${config.prefix}uyhapus nomor`);
    },
  },

  adduy: {
    category: 'owner',
    owner: true,
    desc: (p) => `Tambah aturan AI → ${p}adduy teks aturan`,
    async run({ args, reply }) {
      const rule = args.join(' ').trim();
      if (!rule) return reply(`Format: ${config.prefix}adduy <aturan untuk AI>\nContoh: ${config.prefix}adduy jawab dengan santai dan singkat.`);
      const saved = db.addAiRule(rule);
      return reply(saved.updated
        ? `✏️ Aturan AI yang sama berhasil diperbarui.\nTotal aturan: ${saved.count}/30`
        : `🧠 Aturan AI berhasil ditambahkan!\nTotal aturan aktif: ${saved.count}/30`);
    },
  },

  uyedit: {
    category: 'owner',
    owner: true,
    desc: (p) => `Edit aturan AI → ${p}uyedit nomor aturan teks baru`,
    async run({ args, reply }) {
      const n = Number(args[0]);
      const rule = args.slice(1).join(' ').trim();
      if (!Number.isInteger(n) || n < 1 || !rule) {
        return reply(`Format: ${config.prefix}uyedit nomor aturan teks baru\nLihat daftar: ${config.prefix}uylist`);
      }
      return reply(db.updateAiRule(n, rule) ? '✏️ Aturan AI berhasil diperbarui.' : '❌ Nomor aturan tidak ditemukan atau teks kosong.');
    },
  },

  uyhapus: {
    category: 'owner',
    owner: true,
    desc: 'Hapus aturan AI berdasarkan nomor',
    async run({ args, reply }) {
      const n = Number(args[0]);
      if (!Number.isInteger(n) || n < 1) return reply(`Format: ${config.prefix}uyhapus nomor\nLihat daftar: ${config.prefix}uylist`);
      return reply(db.deleteAiRule(n) ? '🗑️ Aturan AI berhasil dihapus.' : '❌ Nomor aturan tidak ditemukan.');
    },
  },

  uyreset: {
    category: 'owner',
    owner: true,
    desc: 'Hapus semua aturan AI dari owner',
    async run({ reply }) {
      db.clearAiRules();
      return reply('🧹 Semua aturan tambahan AI berhasil dihapus.');
    },
  },


  ai: {
    category: 'owner',
    owner: true,
    group: true,
    desc: (p) => `Atur mode AI grup → ${p}ai diam/aktif/status`,
    async run({ jid, args, reply }) {
      const mode = String(args[0] || '').toLowerCase();
      const key = 'ai_paused:' + jid;
      const paused = db.getSetting(key, '0') === '1';
      if (mode === 'diam' || mode === 'off' || mode === 'mati') {
        db.setSetting(key, '1');
        return reply('🔇 Mode AI grup ini sekarang DIAM. Command bot lainnya tetap aktif. Aktifkan lagi dengan .ai aktif.');
      }
      if (mode === 'aktif' || mode === 'on' || mode === 'nyala') {
        db.setSetting(key, '0');
        return reply('🔊 Mode AI grup ini kembali AKTIF. ZEN bisa menjawab saat dipanggil.');
      }
      if (mode === 'status' || !mode) {
        return reply(paused
          ? '🔇 Status AI grup ini: DIAM. Gunakan .ai aktif untuk mengaktifkan.'
          : '🔊 Status AI grup ini: AKTIF. Gunakan .ai diam untuk membisukan.');
      }
      return reply('Format: .ai diam, .ai aktif, atau .ai status');
    },
  },

  self: {
    category: 'owner',
    owner: true,
    desc: 'Aktifkan mode owner-only',
    async run({ reply }) {
      db.setSetting('bot_owner_only', '1');
      return reply('🔒 Mode .self aktif. ZEN hanya merespons owner. Gunakan .public untuk membuka kembali.');
    },
  },

  public: {
    category: 'owner',
    owner: true,
    desc: 'Aktifkan mode publik sesuai aturan akses',
    async run({ reply }) {
      db.setSetting('bot_owner_only', '0');
      return reply('🌐 Mode .public aktif. ZEN kembali merespons pengguna sesuai aturan akses dan whitelist.');
    },
  },

  lockbot: {
    category: 'owner',
    owner: true,
    desc: 'Kunci bot agar hanya owner yang bisa memakai',
    async run({ reply }) {
      db.setSetting('bot_owner_only', '1');
      return reply('🔒 Bot berhasil dikunci. Sekarang hanya owner yang bisa menggunakan perintah bot. Buka kembali dengan .unlockbot.');
    },
  },

  unlockbot: {
    category: 'owner',
    owner: true,
    desc: 'Buka kunci bot untuk pengguna lain',
    async run({ reply }) {
      db.setSetting('bot_owner_only', '0');
      return reply('🔓 Kunci bot berhasil dibuka. Pengguna lain bisa memakai bot sesuai aturan akses sebelumnya.');
    },
  },

  lockstatus: {
    category: 'owner',
    owner: true,
    desc: 'Lihat status kunci bot',
    async run({ reply }) {
      const locked = db.getSetting('bot_owner_only', '0') === '1';
      return reply(locked
        ? '🔒 Status bot: TERKUNCI. Hanya owner yang bisa menggunakan bot. Buka dengan .unlockbot.'
        : '🔓 Status bot: TERBUKA. Akses berjalan sesuai aturan whitelist dan menu publik.');
    },
  },

  addpoint: {
    category: 'owner',
    owner: true,
    desc: (p) => `Tambah poin game → ${p}addpoint [@member] jumlah`,
    async run({ msg, jid, sender, isGroup, groupMeta, args, reply }) {
      if (!isGroup) return reply('Perintah ini hanya bisa digunakan di grup karena poin dihitung per grup.');
      const amount = Number(args[args.length - 1]);
      if (!Number.isSafeInteger(amount) || amount < 1 || amount > 1000000) {
        return reply(`Format: ${config.prefix}addpoint [@member] jumlah\nContoh: ${config.prefix}addpoint 200 atau ${config.prefix}addpoint @member 100`);
      }
      const targets = getTargetJids(msg, args.slice(0, -1), groupMeta && groupMeta.participants || []);
      if (targets.length > 1) return reply(`Tag atau reply maksimal satu member.\nFormat: ${config.prefix}addpoint [@member] jumlah`);

      let number = sender; // sender sudah berupa nomor, bukan JID
      if (targets.length === 1) {
        const targetJid = targets[0];
        number = jidToNumber(targetJid);
        if (!number && groupMeta && Array.isArray(groupMeta.participants)) {
          const base = String(targetJid).split('@')[0].split(':')[0];
          const participant = groupMeta.participants.find((p) =>
            p && [p.id, p.lid, p.phoneNumber, p.jid].some((v) =>
              v && String(v).split('@')[0].split(':')[0] === base
            )
          );
          number = jidToNumber(participant && (participant.phoneNumber || participant.id || participant.jid));
          if (!number && participant && participant.phoneNumber) {
            number = String(participant.phoneNumber).replace(/\D/g, '');
          }
        }
      }
      if (!number || !/^\d{8,15}$/.test(number)) {
        return reply('❌ Nomor penerima poin tidak terbaca. Coba reply pesan member atau pastikan nomor WhatsApp-nya tersedia di data grup.');
      }
      const score = db.adjustGamePoints(jid, number, '', amount);
      const self = targets.length === 0;
      return reply(`👑 Owner menambahkan *+${amount} poin* untuk ${self ? 'dirinya sendiri' : number}.\n⭐ Total poin sekarang: *${score.points}*\n🏆 Menang: *${score.wins} ronde*.`);
    },
  },

  addakses: {
    category: 'owner',
    owner: true,
    desc: (p) => `Tambah akses → ${p}addakses 628xxx [label]`,
    async run({ args, sock, sender, reply }) {
      if (!args[0]) return reply(`Format: ${config.prefix}addakses 628xxxxxxxxxx [label]`);
      const number = normalizeNumber(args[0]);
      if (!number) {
        return reply('❌ Nomor tidak valid.\nGunakan angka saja, format internasional (contoh: 6281234567890) atau 0812xxxx.');
      }
      if (config.owners.includes(number)) return reply('ℹ️ Nomor tersebut adalah owner (sudah punya akses penuh).');

      let warn = '';
      try {
        const res = await sock.onWhatsApp(number + '@s.whatsapp.net');
        const r = res && res[0];
        if (!r || !r.exists) return reply(`❌ Nomor ${number} tidak terdaftar di WhatsApp.`);
      } catch {
        warn = '\n⚠️ Verifikasi nomor ke WhatsApp gagal (jaringan), hanya format yang divalidasi.';
      }

      const label = sanitizeLabel(args.slice(1).join(' '));
      const added = db.addAccess(number, label, sender);
      return reply(added
        ? `✅ Akses ditambahkan: ${number}${label ? ` (${label})` : ''}${warn}`
        : `ℹ️ Nomor ${number} sudah terdaftar.`);
    },
  },

  delakses: {
    category: 'owner',
    owner: true,
    desc: (p) => `Hapus akses → ${p}delakses 628xxx`,
    async run({ args, sender, reply }) {
      if (!args[0]) return reply(`Format: ${config.prefix}delakses 628xxxxxxxxxx`);
      const number = normalizeNumber(args[0]);
      if (!number) return reply('❌ Nomor tidak valid.');
      if (config.owners.includes(number)) {
        return reply('⛔ Owner tidak bisa dihapus (diatur lewat OWNER_NUMBERS di .env).');
      }
      return reply(db.delAccess(number, sender)
        ? `🗑️ Akses dihapus: ${number}`
        : `ℹ️ Nomor ${number} tidak ada di daftar.`);
    },
  },

  listakses: {
    category: 'owner',
    owner: true,
    desc: (p) => `Daftar nomor → ${p}listakses [halaman]`,
    async run({ args, reply }) {
      const total = db.countAccess();
      const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
      const page = Math.min(Math.max(parseInt(args[0], 10) || 1, 1), pages);
      const rows = db.listAccess(PAGE_SIZE, (page - 1) * PAGE_SIZE);
      if (!total) return reply('📭 Belum ada nomor terdaftar (selain owner).');
      let t = `📋 *Daftar Akses* (${total} nomor) — hal ${page}/${pages}\n\n`;
      t += rows.map((r, i) =>
        `${(page - 1) * PAGE_SIZE + i + 1}. ${r.number}${r.label ? ` (${r.label})` : ''}\n    ${formatTime(r.added_at, config.timezone)}`
      ).join('\n');
      if (page < pages) t += `\n\nLanjut: ${config.prefix}listakses ${page + 1}`;
      return reply(t);
    },
  },

  logakses: {
    category: 'owner',
    owner: true,
    desc: 'Riwayat perubahan akses (15 terakhir)',
    async run({ reply }) {
      const rows = db.recentAudit(15);
      if (!rows.length) return reply('📭 Belum ada riwayat.');
      return reply('🧾 *Riwayat Akses*\n\n' + rows.map((r) =>
        `${formatTime(r.ts, config.timezone)}\n${r.action} ${r.target} oleh ${r.actor}`).join('\n\n'));
    },
  },

  block: {
    category: 'owner',
    owner: true,
    desc: (p) => `Blokir pengguna → ${p}block 628xxx`,
    async run({ sock, args, reply }) {
      const number = normalizeNumber(args[0]);
      if (!number) return reply(`Format: ${config.prefix}block 628xxxxxxxxxx`);
      const botNum = jidToNumber(sock.user && sock.user.id);
      if (config.owners.includes(number) || number === botNum) {
        return reply('⛔ Tidak dapat memblokir owner atau nomor bot.');
      }
      await sock.updateBlockStatus(`${number}@s.whatsapp.net`, 'block');
      return reply(`🚫 Nomor ${number} berhasil diblokir.`);
    },
  },

  unblock: {
    category: 'owner',
    owner: true,
    desc: (p) => `Buka blokir → ${p}unblock 628xxx`,
    async run({ sock, args, reply }) {
      const number = normalizeNumber(args[0]);
      if (!number) return reply(`Format: ${config.prefix}unblock 628xxxxxxxxxx`);
      await sock.updateBlockStatus(`${number}@s.whatsapp.net`, 'unblock');
      return reply(`✅ Blokir nomor ${number} berhasil dibuka.`);
    },
  },

  backup: {
    category: 'owner',
    owner: true,
    desc: 'Backup database & sesi',
    async run({ reply }) {
      const root = path.join(config.dataDir, 'backups');
      const dir = path.join(root, new Date().toISOString().replace(/[:.]/g, '-'));
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      await db.raw.backup(path.join(dir, 'bot.db'));
      const sess = path.join(config.dataDir, 'session');
      if (fs.existsSync(sess)) fs.cpSync(sess, path.join(dir, 'session'), { recursive: true });
      const all = fs.readdirSync(root).sort();
      while (all.length > 7) fs.rmSync(path.join(root, all.shift()), { recursive: true, force: true });
      return reply(`💾 Backup selesai!\nFolder: ${path.basename(dir)}\n(Menyimpan maksimal 7 backup terakhir)`);
    },
  },

  setprefix: {
    category: 'owner',
    owner: true,
    desc: (p) => `Ubah prefix → ${p}setprefix !`,
    async run({ args, reply }) {
      const next = (args[0] || '').trim();
      if (!next || next.length > 3 || /\s/.test(next)) {
        return reply(`Format: ${config.prefix}setprefix <prefix>\nPanjang 1–3 karakter tanpa spasi.`);
      }
      db.setSetting('prefix', next);
      config.prefix = next;
      return reply(`✅ Prefix berhasil diubah menjadi: *${next}*\nContoh: ${next}menu`);
    },
  },

  broadcast: {
    category: 'owner',
    owner: true,
    desc: (p) => `Kirim pesan ke semua whitelist → ${p}broadcast pesan`,
    async run({ sock, args, reply }) {
      const text = args.join(' ').trim();
      if (!text) return reply(`Format: ${config.prefix}broadcast <pesan>`);
      const rows = db.listAccess(100000, 0);
      if (!rows.length) return reply('📭 Belum ada pengguna terdaftar di whitelist.');

      await reply(`📣 Mengirim broadcast ke ${rows.length} pengguna whitelist...`);
      let sent = 0;
      let failed = 0;
      for (const r of rows) {
        try {
          await sock.sendMessage(`${r.number}@s.whatsapp.net`, {
            text: `📢 *Broadcast ${config.botName}*\n\n${text}`,
          });
          sent++;
        } catch {
          failed++;
        }
        await sleep(1200);
      }
      return reply(`✅ Broadcast selesai.\nTerkirim: ${sent}\nGagal: ${failed}`);
    },
  },

  privasi: {
    category: 'hiburan',
    desc: 'Informasi data yang diproses dan disimpan bot',
    async run({ reply }) {
      return reply('🔐 *Informasi Privasi ZEN*\n\n' +
        'Untuk menjalankan bot, sistem dapat mencatat nomor WhatsApp, nama profil yang tersedia, waktu interaksi, dan jumlah pesan DM/grup. Catatan aktivitas tidak menyimpan isi pesan.\n\n' +
        'Jika AI digunakan, isi pesan dan sebagian riwayat percakapan dapat disimpan terpisah di database agar ZEN memahami konteks, serta dikirim ke penyedia AI yang dikonfigurasi untuk menghasilkan jawaban.\n\n' +
        'Data operasional digunakan untuk statistik, keamanan, dan pemeliharaan bot. Akses daftar aktivitas lengkap dibatasi untuk owner yang terverifikasi. Jangan kirim password, OTP, atau token ke bot.');
    },
  },

  aktivitas: {
    hidden: true,
    category: 'owner',
    owner: true,
    desc: 'Statistik aktivitas pengguna bot',
    async run({ reply }) {
      const stats = db.getUserActivityStats() || {};
      return reply('📊 *Statistik Aktivitas ZEN*\n\n' +
        'Pengguna unik tercatat: *' + (stats.total || 0) + '*\n' +
        'Pernah chat pribadi: *' + (stats.dm_users || 0) + '*\n' +
        'Pernah berinteraksi di grup: *' + (stats.group_users || 0) + '*\n\n' +
        'Catatan: statistik mulai dihitung sejak fitur pencatatan aktivitas aktif. Pesan lama tidak dihitung mundur.');
    },
  },

  jumlahdm: {
    hidden: true,
    category: 'owner',
    owner: true,
    desc: 'Hitung pengguna yang pernah chat pribadi',
    async run({ reply }) {
      const stats = db.getUserActivityStats() || {};
      const total = Number(stats.dm_users) || 0;
      return reply('👥 Ada *' + total + ' pengguna* yang pernah chat pribadi dengan ZEN.');
    },
  },

  detaildm: {
    hidden: true,
    category: 'owner',
    owner: true,
    desc: 'Lihat riwayat AI berdasarkan ID permanen, nomor WhatsApp, atau JID LID',
    async run({ args, reply }) {
      const target = String(args[0] || '').trim();
      const limit = Math.max(2, Math.min(30, Number(args[1]) || 12));
      if (!target) return reply('Format: ' + config.prefix + 'detaildm <ID-permanen|nomor-wa|JID-LID> [jumlah pesan]. Contoh: ' + config.prefix + 'detaildm 2');
      const selected = db.findUserForDetail(target);
      if (!selected) return reply('Pengguna tidak ditemukan. Gunakan ID permanen dari .pernahchat, nomor WhatsApp lengkap, atau JID LID yang sudah terpetakan.');
      const history = db.getAiHistoryForUser(selected.primary_id, limit);
      const displayUser = selected.phone_number || selected.primary_id;
      if (!history.length) {
        return reply('Belum ada riwayat AI yang tersimpan untuk pengguna #' + selected.id + ' (' + displayUser + '). Statistik aktivitas tidak menyimpan isi pesan lama.');
      }
      const lines = history.map((item) => {
        const who = item.role === 'user' ? 'Pengguna' : 'ZEN';
        const content = String(item.content || '').replace(/\s+/g, ' ').trim().slice(0, 900);
        return '[' + (item.created_at || 'waktu tidak tersedia') + '] ' + who + ': ' + content;
      });
      return reply('🗂️ *Riwayat percakapan AI tersimpan*\nID pengguna: *#' + selected.id + '*\nPengguna: ' + displayUser + '\n\n' + lines.join('\n\n') + '\n\nCatatan: hanya riwayat AI yang tersimpan, bukan seluruh pesan WhatsApp.');
    },
  },

  pernahchat: {
    hidden: true,
    category: 'owner',
    owner: true,
    desc: (p) => `Daftar pengguna yang pernah chat pribadi → ${p}pernahchat [halaman]`,
    async run({ args, reply }) {
      const pageSize = 20;
      const page = Math.max(1, Math.min(10000, parseInt(args[0], 10) || 1));
      const rows = db.listDmUsers(pageSize, (page - 1) * pageSize);
      const stats = db.getUserActivityStats() || {};
      const total = Number(stats.dm_users) || 0;
      if (!total) return reply('📭 Belum ada aktivitas chat pribadi yang tercatat sejak fitur ini diaktifkan.');
      if (!rows.length) return reply('Halaman tersebut kosong. Total halaman: ' + Math.ceil(total / pageSize));
      const lines = rows.map((r) =>
        '#' + r.id + '. *' + (r.push_name || 'Tanpa nama') + '* — ' + (r.number || r.primary_id) +
        '\n   Pesan DM: ' + r.dm_message_count + ' · Terakhir: ' + formatTime(r.last_seen, config.timezone)
      );
      const pages = Math.ceil(total / pageSize);
      return reply('👥 *Pengguna yang pernah chat pribadi*\nHalaman ' + page + '/' + pages + ' · Total ' + total + '\n\n' + lines.join('\n\n') +
        (page < pages ? '\n\nHalaman berikutnya: ' + config.prefix + 'pernahchat ' + (page + 1) : ''));
    },
  },

  jumlahgrup: {
    hidden: true,
    category: 'owner',
    owner: true,
    desc: 'Hitung jumlah grup WhatsApp yang sedang diikuti bot',
    async run({ sock, reply }) {
      if (typeof sock.groupFetchAllParticipating !== 'function') return reply('⚠️ Fitur pembacaan daftar grup tidak tersedia pada koneksi ini.');
      try {
        const groups = await sock.groupFetchAllParticipating();
        return reply('👥 Saat ini ZEN terdaftar di *' + Object.keys(groups || {}).length + ' grup WhatsApp*.');
      } catch {
        return reply('⚠️ ZEN belum bisa mengambil daftar grup dari WhatsApp. Data tidak akan ditebak.');
      }
    },
  },

  daftargrup: {
    hidden: true,
    category: 'owner',
    owner: true,
    desc: 'Lihat daftar grup WhatsApp yang sedang diikuti bot',
    async run({ sock, reply }) {
      if (typeof sock.groupFetchAllParticipating !== 'function') return reply('⚠️ Fitur pembacaan daftar grup tidak tersedia pada koneksi ini.');
      try {
        const groups = await sock.groupFetchAllParticipating();
        const rows = Object.values(groups || {});
        if (!rows.length) return reply('ZEN belum tergabung dalam grup WhatsApp mana pun.');
        const lines = rows.slice(0, 50).map((g, i) =>
          `${i + 1}. ${String(g.subject || 'Grup tanpa nama').slice(0, 80)} · ${Array.isArray(g.participants) ? g.participants.length : '?'} anggota`
        );
        return reply('📚 *Daftar grup ZEN* (' + rows.length + ')\n\n' + lines.join('\n') +
          (rows.length > 50 ? '\n\nMenampilkan 50 grup pertama.' : ''));
      } catch {
        return reply('⚠️ Gagal mengambil daftar grup dari WhatsApp. Data tidak akan ditebak.');
      }
    },
  },

  statuszen: {
    hidden: true,
    category: 'owner',
    owner: true,
    desc: 'Lihat status operasional ZEN',
    async run({ sock, reply }) {
      const uptime = Math.floor(process.uptime());
      const days = Math.floor(uptime / 86400);
      const hours = Math.floor((uptime % 86400) / 3600);
      const minutes = Math.floor((uptime % 3600) / 60);
      const connected = Boolean(sock.user && sock.user.id);
      let groupCount = 'tidak tersedia';
      try {
        if (typeof sock.groupFetchAllParticipating === 'function') groupCount = Object.keys(await sock.groupFetchAllParticipating() || {}).length;
      } catch {}
      return reply('🖥️ *Status Operasional ZEN*\n\nKoneksi akun: ' + (connected ? 'terhubung' : 'belum terverifikasi') +
        '\nUptime proses: ' + days + ' hari ' + hours + ' jam ' + minutes + ' menit' +
        '\nJumlah grup: ' + groupCount);
    },
  },
};

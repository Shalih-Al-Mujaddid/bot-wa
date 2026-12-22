'use strict';
const config = require('../config');
const db = require('../db');
const { getTargetJids, jidToNumber, normalizeNumber } = require('../utils');

function participantPhoneNumber(participant, target) {
  const values = [participant && participant.phoneNumber, participant && participant.id, participant && participant.jid, target];
  for (const value of values) {
    if (!value) continue;
    const text = String(value).trim();
    const fromJid = jidToNumber(text);
    if (fromJid) return fromJid;
    const fromPlain = normalizeNumber(text);
    if (fromPlain) return fromPlain;
  }
  return null;
}

function participantJid(participant) {
  return participant && (participant.id || participant.jid || participant.lid) || null;
}

function uniqueParticipantJids(participants) {
  return [...new Set((participants || []).map(participantJid).filter(Boolean))];
}

module.exports = {
  tagall: {
    category: 'grup',
    owner: false,
    group: true,
    admin: true,
    desc: (p) => `Mention semua anggota → ${p}tagall [pesan]`,
    async run({ sock, jid, args, groupMeta }) {
      const participants = (groupMeta && groupMeta.participants) || [];
      if (!participants.length) return;
      const mentions = uniqueParticipantJids(participants);
      const header = args.length ? args.join(' ') : '📢 *Tag All*';
      const body = mentions.map((m) => `@${m.split('@')[0].split(':')[0]}`).join(' ');
      await sock.sendMessage(jid, { text: `${header}\n\n${body}`, mentions });
    },
  },

  tagalat: {
    category: 'grup',
    owner: false,
    group: true,
    admin: true,
    desc: (p) => `Mention khusus admin grup → ${p}tagalat [pesan]`,
    async run({ sock, jid, args, groupMeta, reply }) {
      const participants = (groupMeta && groupMeta.participants) || [];
      const admins = participants.filter((p) => p && (p.admin === 'admin' || p.admin === 'superadmin'));
      if (!admins.length) return reply('Tidak ada admin grup yang ditemukan.');
      const mentions = uniqueParticipantJids(admins);
      const header = args.length ? args.join(' ') : '📢 *Tag Admin*';
      const body = mentions.map((m) => `@${m.split('@')[0].split(':')[0]}`).join(' ');
      await sock.sendMessage(jid, { text: `${header}\n\n${body}`, mentions });
    },
  },

  tagmem: {
    category: 'grup',
    owner: false,
    group: true,
    admin: true,
    desc: (p) => `Mention khusus member grup → ${p}tagmem [pesan]`,
    async run({ sock, jid, args, groupMeta, reply }) {
      const participants = (groupMeta && groupMeta.participants) || [];
      const members = participants.filter((p) => p && p.admin !== 'admin' && p.admin !== 'superadmin');
      if (!members.length) return reply('Tidak ada member biasa yang ditemukan.');
      const mentions = uniqueParticipantJids(members);
      const header = args.length ? args.join(' ') : '📢 *Tag Member*';
      const body = mentions.map((m) => `@${m.split('@')[0].split(':')[0]}`).join(' ');
      await sock.sendMessage(jid, { text: `${header}\n\n${body}`, mentions });
    },
  },

  hidetag: {
    category: 'grup',
    owner: false,
    group: true,
    admin: true,
    desc: (p) => `Mention tersembunyi → ${p}hidetag <pesan>`,
    async run({ sock, jid, args, groupMeta, reply }) {
      if (!args.length) return reply(`Format: ${config.prefix}hidetag <pesan>`);
      const participants = (groupMeta && groupMeta.participants) || [];
      const mentions = uniqueParticipantJids(participants);
      await sock.sendMessage(jid, { text: args.join(' '), mentions });
    },
  },

  groupinfo: {
    category: 'grup',
    owner: false,
    group: true,
    desc: 'Informasi grup ini',
    async run({ jid, groupMeta, reply }) {
      const meta = groupMeta;
      const participants = meta.participants || [];
      const admins = participants.filter((p) => p.admin === 'admin' || p.admin === 'superadmin');
      const gs = db.getGroupSettings(jid);
      const owner = meta.owner ? `@${meta.owner.split('@')[0].split(':')[0]}` : '-';
      const created = meta.creation
        ? new Date(meta.creation * 1000).toLocaleDateString('id-ID', { timeZone: config.timezone })
        : '-';
      return reply(
        `👥 *Info Grup*\n` +
        `Nama      : ${meta.subject || '-'}\n` +
        `ID        : ${jid}\n` +
        `Pembuat   : ${owner}\n` +
        `Dibuat    : ${created}\n` +
        `Anggota   : ${participants.length}\n` +
        `Admin     : ${admins.length}\n` +
        `Antilink  : ${gs.antilink ? 'ON' : 'OFF'}\n` +
        `Welcome   : ${gs.welcome ? 'ON' : 'OFF'}\n` +
        `Game/Hiburan: ${gs.games ? 'ON' : 'OFF'}\n` +
        `Deskripsi :\n${meta.desc ? String(meta.desc).slice(0, 400) : '-'}`
      );
    },
  },

  antilink: {
    category: 'grup',
    owner: false,
    group: true,
    admin: true,
    desc: (p) => `Anti-link grup → ${p}antilink on/off`,
    async run({ jid, args, reply }) {
      const mode = (args[0] || '').toLowerCase();
      if (mode !== 'on' && mode !== 'off') {
        const cur = db.getGroupSettings(jid);
        return reply(`Format: ${config.prefix}antilink on/off\nStatus saat ini: *${cur.antilink ? 'ON' : 'OFF'}*`);
      }
      db.setGroupSetting(jid, 'antilink', mode === 'on');
      return reply(`🛡️ Antilink di grup ini sekarang *${mode.toUpperCase()}*.`);
    },
  },

  welcome: {
    category: 'grup',
    owner: false,
    group: true,
    admin: true,
    desc: (p) => `Pesan sambutan → ${p}welcome on/off`,
    async run({ jid, args, reply }) {
      const mode = (args[0] || '').toLowerCase();
      if (mode !== 'on' && mode !== 'off') {
        const cur = db.getGroupSettings(jid);
        return reply(`Format: ${config.prefix}welcome on/off\nStatus saat ini: *${cur.welcome ? 'ON' : 'OFF'}*`);
      }
      db.setGroupSetting(jid, 'welcome', mode === 'on');
      return reply(`👋 Welcome message di grup ini sekarang *${mode.toUpperCase()}*.`);
    },
  },

  game: {
    category: 'grup',
    owner: false,
    group: true,
    admin: true,
    desc: (p) => `Saklar game dan hiburan grup → ${p}game on/off`,
    async run({ jid, args, reply }) {
      const mode = String(args[0] || '').toLowerCase();
      const current = db.getGroupSettings(jid);
      if (mode !== 'on' && mode !== 'off') {
        return reply(`🎮 Game/Hiburan grup: *${current.games ? 'ON' : 'OFF'}*\\nFormat: ${config.prefix}game on/off`);
      }
      db.setGroupSetting(jid, 'games', mode === 'on');
      return reply(mode === 'on'
        ? '🎮 Fitur game dan hiburan grup diaktifkan.'
        : '🔕 Fitur game dan hiburan grup dimatikan. Perintah hiburan tidak akan dijalankan di grup ini.');
    },
  },

  kick: {
    category: 'grup',
    owner: true,
    group: true,
    admin: true,
    botAdmin: true,
    desc: (p) => `Keluarkan anggota → ${p}kick @user`,
    async run({ sock, msg, jid, args, reply, groupMeta }) {
      const targets = getTargetJids(msg, args, groupMeta && groupMeta.participants);
      if (!targets.length) return reply(`Format: ${config.prefix}kick @user (atau reply pesan target)`);
      const botJids = [sock.user && sock.user.id, sock.user && sock.user.lid].filter(Boolean);
      const filtered = targets.filter((t) => {
        const participant = (groupMeta && groupMeta.participants || []).find((p) => p && p.id === t);
        const n = jidToNumber(t) || jidToNumber(participant && participant.phoneNumber);
        const isBot = botJids.includes(t);
        const isOwner = n && config.owners.includes(n);
        return !isBot && !isOwner;
      });
      if (!filtered.length) return reply('⛔ Tidak dapat mengeluarkan bot atau owner.');
      await sock.groupParticipantsUpdate(jid, filtered, 'remove');
      return reply(`✅ Berhasil mengeluarkan ${filtered.length} anggota.`);
    },
  },

  mute: {
    category: 'grup',
    owner: true,
    group: true,
    admin: true,
    botAdmin: true,
    desc: (p) => `Bisukan anggota sementara → ${p}mute @user 10m`,
    async run({ sock, msg, jid, args, reply, groupMeta }) {
      const targets = getTargetJids(msg, args.slice(0, -1), groupMeta && groupMeta.participants);
      if (targets.length !== 1) return reply(`Format: ${config.prefix}mute @user 10m (atau reply pesan target)`);
      const duration = String(args[args.length - 1] || '').match(/^(\d+)(m|h|d)$/i);
      if (!duration) return reply('Durasi wajib diisi. Contoh: 10m, 1h, atau 1d (maksimal 24 jam).');
      const amount = Number(duration[1]);
      const unit = duration[2].toLowerCase();
      const ms = amount * (unit === 'm' ? 60000 : unit === 'h' ? 3600000 : 86400000);
      if (!Number.isSafeInteger(amount) || amount < 1 || ms > 86400000) {
        return reply('Durasi mute minimal 1 menit dan maksimal 24 jam.');
      }
      const target = targets[0];
      const participant = (groupMeta && groupMeta.participants || []).find((p) =>
        p && [p.id, p.lid, p.phoneNumber, p.jid].some((v) => v && String(v).split('@')[0].split(':')[0] === String(target).split('@')[0].split(':')[0])
      );
      const number = participantPhoneNumber(participant, target);
      if (!number) {
        return reply('❌ Nomor WhatsApp anggota tidak tersedia di data grup. Coba reply pesan anggota tersebut, lalu jalankan .mute 1m.');
      }
      const botJids = [sock.user && sock.user.id, sock.user && sock.user.lid].filter(Boolean);
      const isBot = botJids.some((v) => String(v).split('@')[0].split(':')[0] === String(target).split('@')[0].split(':')[0]);
      const isAdmin = participant && (participant.admin === 'admin' || participant.admin === 'superadmin');
      if (isBot || isAdmin || config.owners.includes(number)) {
        return reply('⛔ Bot, owner, dan admin grup tidak bisa di-mute.');
      }
      const until = Date.now() + ms;
      db.setGroupMute(jid, number, until);
      const label = unit === 'm' ? 'menit' : unit === 'h' ? 'jam' : 'hari';
      return reply(`🔇 Anggota @${number} berhasil di-mute selama *${amount} ${label}*. Pesannya akan dihapus otomatis sampai masa mute berakhir.`);
    },
  },

  unmute: {
    category: 'grup',
    owner: true,
    group: true,
    admin: true,
    desc: (p) => `Buka mute anggota → ${p}unmute @user`,
    async run({ msg, jid, args, reply, groupMeta }) {
      const targets = getTargetJids(msg, args, groupMeta && groupMeta.participants);
      if (targets.length !== 1) return reply(`Format: ${config.prefix}unmute @user (atau reply pesan target)`);
      const target = targets[0];
      const participant = (groupMeta && groupMeta.participants || []).find((p) =>
        p && [p.id, p.lid, p.phoneNumber, p.jid].some((v) => v && String(v).split('@')[0].split(':')[0] === String(target).split('@')[0].split(':')[0])
      );
      const number = participantPhoneNumber(participant, target);
      if (!number) return reply('❌ Nomor WhatsApp anggota tidak tersedia di data grup. Coba reply pesan anggota tersebut.');
      return reply(db.clearGroupMute(jid, number)
        ? `🔊 Mute @${number} berhasil dibuka.`
        : 'ℹ️ Anggota tersebut tidak sedang di-mute.');
    },
  },

  promote: {
    category: 'grup',
    owner: false,
    group: true,
    admin: true,
    botAdmin: true,
    desc: (p) => `Jadikan admin → ${p}promote @user`,
    async run({ sock, msg, jid, args, reply }) {
      const targets = getTargetJids(msg, args);
      if (!targets.length) return reply(`Format: ${config.prefix}promote @user (atau reply pesan target)`);
      await sock.groupParticipantsUpdate(jid, targets, 'promote');
      return reply(`✅ Berhasil menjadikan ${targets.length} anggota sebagai admin.`);
    },
  },

  demote: {
    category: 'grup',
    owner: false,
    group: true,
    admin: true,
    botAdmin: true,
    desc: (p) => `Turunkan admin → ${p}demote @user`,
    async run({ sock, msg, jid, args, reply }) {
      const targets = getTargetJids(msg, args);
      if (!targets.length) return reply(`Format: ${config.prefix}demote @user (atau reply pesan target)`);
      await sock.groupParticipantsUpdate(jid, targets, 'demote');
      return reply(`✅ Berhasil menurunkan ${targets.length} admin menjadi anggota biasa.`);
    },
  },
};

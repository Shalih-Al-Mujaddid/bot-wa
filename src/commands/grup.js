'use strict';
const config = require('../config');
const db = require('../db');
const { getTargetJids, jidToNumber } = require('../utils');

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
      const mentions = participants.map((p) => p.id);
      const header = args.length ? args.join(' ') : '📢 *Tag All*';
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
      const mentions = participants.map((p) => p.id);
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

  kick: {
    category: 'grup',
    owner: false,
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

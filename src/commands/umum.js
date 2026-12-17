'use strict';
const config = require('../config');
const db = require('../db');
const { formatUptime } = require('../utils');

const CATEGORY_LABELS = {
  umum: 'Perintah Umum',
  grup: 'Perintah Grup',
  hiburan: 'Perintah Hiburan',
  owner: 'Perintah Owner',
};

function buildMenu(commands, isOwner, isWhitelisted = true) {
  const P = config.prefix;
  const groups = { umum: [], grup: [], hiburan: [], owner: [] };
  const isPublic = !isOwner && !isWhitelisted;

  const importantCommands = {
    umum: ['menu', 'ping', 'info'],
    grup: ['tagall', 'tagalat', 'tagmem', 'welcome', 'antilink', 'kick', 'mute', 'unmute'],
    hiburan: ['ai', 'play', 'tebakhero'],
    owner: ['addakses', 'delakses', 'listakses', 'logakses'],
  };

  for (const [name, cmd] of Object.entries(commands)) {
    if (cmd.hidden) continue;
    const catName = cmd.category && groups[cmd.category] ? cmd.category : 'umum';
    if (!importantCommands[catName].includes(name)) continue;
    if (cmd.owner && !isOwner) continue;
    const cat = cmd.category && groups[cmd.category] ? cmd.category : 'umum';
    if (isPublic && cat !== 'hiburan') continue;
    groups[cat].push([name, cmd]);
  }

  const accessText = isOwner ? '👑 Owner' : isWhitelisted ? '✅ Terdaftar' : '🌐 Publik (Hiburan)';
  let text = `╭─「 *${config.botName}* 」\n│ Akses  : ${accessText}\n│ Prefix : ${P}`;
  for (const [cat, label] of Object.entries(CATEGORY_LABELS)) {
    if (!groups[cat].length) continue;
    text += `\n│\n│ *${label}*\n`;
    text += groups[cat]
      .map(([n]) => `│ • ${P}${n}`)
      .join('\n');
  }
  text += '\n╰──────────────';
  return text;
}

module.exports = function createUmumCommands(getCommands) {
  return {
    menu: {
      category: 'umum',
      owner: false,
      desc: 'Tampilkan menu ini',
      async run({ reply, isOwner, isWhitelisted }) {
        return reply(buildMenu(getCommands(), isOwner, isWhitelisted !== false));
      },
    },

    ping: {
      category: 'umum',
      owner: false,
      desc: 'Cek bot aktif',
      async run({ reply }) {
        return reply(`🏓 Pong! Aktif ${formatUptime(process.uptime())}`);
      },
    },

    info: {
      category: 'umum',
      owner: false,
      desc: 'Status bot',
      async run({ reply }) {
        const mem = (process.memoryUsage().rss / 1024 / 1024).toFixed(0);
        return reply(
          `🤖 *${config.botName}*\n` +
          `Uptime : ${formatUptime(process.uptime())}\n` +
          `Memori : ${mem} MB\n` +
          `Node   : ${process.version}\n` +
          `Nomor terdaftar: ${db.countAccess()}`
        );
      },
    },

    runtime: {
      category: 'umum',
      owner: false,
      desc: 'Lama bot aktif',
      async run({ reply }) {
        return reply(`⏱️ Bot aktif selama: *${formatUptime(process.uptime())}*`);
      },
    },

    owner: {
      category: 'umum',
      owner: false,
      desc: 'Informasi owner bot',
      async run({ reply }) {
        const list = config.owners.map((n, i) => `${i + 1}. wa.me/${n}`).join('\n');
        return reply(`👑 *Owner ${config.botName}*\n\n${list}\n\nHubungi owner untuk pendaftaran akses whitelist.`);
      },
    },

    tanggal: {
      category: 'umum',
      owner: false,
      desc: 'Tanggal dan waktu sekarang',
      async run({ reply }) {
        const now = new Date();
        const tanggal = now.toLocaleDateString('id-ID', {
          timeZone: config.timezone,
          weekday: 'long',
          day: 'numeric',
          month: 'long',
          year: 'numeric',
        });
        const waktu = now.toLocaleTimeString('id-ID', {
          timeZone: config.timezone,
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hour12: false,
        });
        return reply(`📅 *Tanggal & Waktu*\nHari/Tgl : ${tanggal}\nJam      : ${waktu} (${config.timezone})`);
      },
    },
  };
};

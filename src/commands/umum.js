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

  // Menu dibangun langsung dari registry command agar tidak ada perintah
  // aktif yang tertinggal hanya karena belum dimasukkan ke daftar manual.
  for (const [name, cmd] of Object.entries(commands)) {
    if (!cmd || cmd.hidden) continue;
    const category = groups[cmd.category] ? cmd.category : 'umum';
    if (cmd.owner && !isOwner) continue;
    if (isPublic && category !== 'hiburan' && name !== 'menu') continue;
    groups[category].push([name, cmd]);
  }

  const order = ['umum', 'grup', 'hiburan', 'owner'];
  const accessText = isOwner ? '👑 Owner' : isWhitelisted ? '✅ Terdaftar' : '🌐 Publik (Hiburan)';
  let text = `╭─「 *${config.botName}* 」\\n│ Akses  : ${accessText}\\n│ Prefix : ${P}`;

  for (const category of order) {
    const entries = groups[category];
    if (!entries.length) continue;
    entries.sort((a, b) => a[0].localeCompare(b[0], 'id'));
    text += `\\n│\\n│ *${CATEGORY_LABELS[category]}*\\n`;
    text += entries.map(([name]) => `│ • ${P}${name}`).join('\\n');
  }

  text += '\\n╰──────────────';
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

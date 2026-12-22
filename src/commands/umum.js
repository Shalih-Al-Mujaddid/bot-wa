'use strict';
const config = require('../config');
const db = require('../db');
const { formatUptime } = require('../utils');

const CATEGORY_LABELS = {
  umum: 'UMUM',
  ai: 'AI',
  hiburan: 'HIBURAN',
  grup: 'ADMIN GRUP',
  owner: 'OWNER',
};

function buildMenu(commands, isOwner, isWhitelisted = true) {
  const P = config.prefix;
  const groups = { umum: [], ai: [], hiburan: [], grup: [], owner: [] };
  const isPublic = !isOwner && !isWhitelisted && !config.publicAccess;

  for (const [name, cmd] of Object.entries(commands)) {
    if (cmd.hidden || (cmd.owner && !isOwner)) continue;
    let cat = cmd.category && groups[cmd.category] ? cmd.category : 'umum';
    if (name === 'ai') cat = 'ai';
    if (cat === 'grup') cat = 'grup';
    if (isPublic && !['ai', 'hiburan'].includes(cat) && name !== 'menu') continue;
    groups[cat].push([name, cmd]);
  }

  const accessText = isOwner ? 'OWNER' : config.publicAccess ? 'PUBLIK' : isWhitelisted ? 'TERDAFTAR' : 'PUBLIK TERBATAS';
  const lines = [
    '╭━━「 *' + config.botName + '* 」',
    '┃ akses: ' + accessText,
    '┃ prefix: ' + P,
  ];
  for (const [cat, label] of Object.entries(CATEGORY_LABELS)) {
    if (!groups[cat].length) continue;
    lines.push('┣━━ *' + label + '*');
    for (const [name, cmd] of groups[cat]) {
      const description = typeof cmd.desc === 'function' ? cmd.desc(P) : cmd.desc;
      const shortDescription = String(description || '').replace(new RegExp('^' + P.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), '').trim();
      lines.push('┃ • ' + P + name + (shortDescription ? ' — ' + shortDescription.slice(0, 62) : ''));
    }
  }
  lines.push('╰━━━━━━━━━━━━');
  return lines.join('\\n');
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

    logdm: {
      category: 'umum',
      owner: false,
      desc: 'Atur persetujuan penyimpanan isi pesan DM: on/off',
      async run({ sender, args, reply }) {
        const selected = db.findUserForDetail(String(sender) + '@s.whatsapp.net');
        if (!selected) return reply('⚠️ Identitas akun belum tersedia. Kirim pesan lagi lalu coba perintah ini.');
        const mode = String(args[0] || '').toLowerCase();
        if (mode !== 'on' && mode !== 'off') {
          const enabled = db.getChatLogOptIn(selected.primary_id);
          return reply('🔐 Pencatatan isi pesan DM: ' + (enabled ? 'AKTIF' : 'NONAKTIF') +
            '\nGunakan .logdm on untuk menyetujui atau .logdm off untuk berhenti.');
        }
        const enabled = mode === 'on';
        db.setChatLogOptIn(selected.primary_id, enabled);
        return reply(enabled
          ? '✅ Persetujuan aktif. Pesan DM non-AI berikutnya dapat disimpan untuk konteks/diagnostik dan dihapus dengan .hapuslog. Retensi maksimal 30 hari.'
          : '🔒 Persetujuan dimatikan. Pesan DM non-AI berikutnya tidak akan disimpan. Data yang sudah tersimpan tetap ada; gunakan .hapuslog untuk menghapusnya.');
      },
    },

    hapuslog: {
      category: 'umum',
      owner: false,
      desc: 'Hapus isi pesan DM yang tersimpan',
      async run({ sender, reply }) {
        const selected = db.findUserForDetail(sender);
        if (!selected) return reply('Belum ada data log untuk akun ini.');
        const deleted = db.deleteChatLogs(selected.primary_id);
        return reply('🗑️ Isi chat_logs akun ini berhasil dihapus (' + deleted + ' baris). Status persetujuan .logdm tidak berubah.');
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
        return reply(`👑 *Owner ${config.botName}*\n\n${list}\n\nBot dapat digunakan publik; perintah owner tetap dibatasi.`);
      },
    },

    tanggal: {
      category: 'umum',
      owner: false,
      desc: 'Tanggal dan waktu sekarang',
      async run({ reply, isOwner }) {
        const memories = isOwner && typeof db.getOwnerMemories === 'function' ? db.getOwnerMemories() : [];
        const savedTimezone = memories.find((item) => item.category === 'profile' && item.key === 'timezone');
        const savedLocation = memories.find((item) => item.category === 'profile' && item.key === 'location');
        const locationZones = {
          baubau: 'Asia/Makassar', kendari: 'Asia/Makassar', makassar: 'Asia/Makassar',
          palu: 'Asia/Makassar', manado: 'Asia/Makassar', gorontalo: 'Asia/Makassar',
          jakarta: 'Asia/Jakarta', bandung: 'Asia/Jakarta', surabaya: 'Asia/Jakarta',
          yogyakarta: 'Asia/Jakarta', medan: 'Asia/Jakarta', padang: 'Asia/Jakarta',
          jayapura: 'Asia/Jayapura', ambon: 'Asia/Jayapura', sorong: 'Asia/Jayapura',
        };
        const locationKey = String(savedLocation && savedLocation.value || '').trim().toLowerCase();
        const timezone = (savedTimezone && savedTimezone.value && savedTimezone.value.includes('/') && savedTimezone.value) ||
          locationZones[locationKey] || config.timezone;
        const now = new Date();
        const tanggal = now.toLocaleDateString('id-ID', {
          timeZone: timezone,
          weekday: 'long',
          day: 'numeric',
          month: 'long',
          year: 'numeric',
        });
        const waktu = now.toLocaleTimeString('id-ID', {
          timeZone: timezone,
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hour12: false,
        });
        return reply(`📅 *Tanggal & Waktu*\nHari/Tgl : ${tanggal}\nJam      : ${waktu} (${timezone})`);
      },
    },
  };
};

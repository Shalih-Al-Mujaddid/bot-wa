'use strict';

const recentReports = new Map();
const THROTTLE_MS = 5 * 60 * 1000;

function shortError(error) {
  const raw = error && (error.message || error.toString()) || 'Unknown error';
  return String(raw).replace(/[\r\n\t]+/g, ' ').slice(0, 240);
}

async function reportError(sock, config, command, error) {
  const message = shortError(error);
  const key = String(command || 'unknown') + ':' + message.toLowerCase();
  const now = Date.now();
  const previous = recentReports.get(key) || 0;
  if (now - previous < THROTTLE_MS) return false;
  recentReports.set(key, now);
  if (recentReports.size > 500) {
    for (const [entry, time] of recentReports) if (now - time >= THROTTLE_MS) recentReports.delete(entry);
  }
  const timestamp = new Date(now).toISOString();
  const text = [
    '⚠️ *ZEN ERROR REPORT*',
    'Perintah: ' + String(command || 'unknown').slice(0, 60),
    'Error: ' + message,
    'Waktu: ' + timestamp,
  ].join('\n');
  for (const owner of (config.owners || [])) {
    try { await sock.sendMessage(owner + '@s.whatsapp.net', { text }); }
    catch (sendError) {
      // Jangan membuat kegagalan pengiriman laporan menjadi error berantai.
      console.error('[errorReporter] gagal mengirim DM owner:', shortError(sendError));
    }
  }
  return true;
}

module.exports = { reportError };

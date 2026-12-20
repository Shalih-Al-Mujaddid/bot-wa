'use strict';

const fs = require('fs');
const path = require('path');

const packageEntry = require.resolve('@whiskeysockets/baileys');
const packageRoot = path.resolve(path.dirname(packageEntry), '..');
const candidates = [
  path.join(packageRoot, 'Socket', 'messages-recv.js'),
  path.join(packageRoot, 'lib', 'Socket', 'messages-recv.js')
];

function findRecvFile(dir, depth = 0) {
  if (depth > 5) return null;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && entry.name === 'messages-recv.js') return full;
    if (entry.isDirectory()) {
      const found = findRecvFile(full, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

const target = candidates.find((file) => fs.existsSync(file)) || findRecvFile(packageRoot);
if (!target) {
  console.warn('[patch-baileys] messages-recv.js not found; skipped without touching auth/session files.');
  process.exit(0);
}

let source = fs.readFileSync(target, 'utf8');
const marker = "await upsertMessage(msg, node.attrs.offline ? 'append' : 'notify')";
const markerIndex = source.indexOf(marker);
if (markerIndex < 0 || source.indexOf(marker, markerIndex + marker.length) >= 0) {
  console.warn('[patch-baileys] Expected message upsert marker not found exactly once; skipped safely.');
  process.exit(0);
}

const ack = 'await sendMessageAck(node);';
const beforeMarker = source.slice(0, markerIndex);
const lastAckIndex = beforeMarker.lastIndexOf(ack);
if (lastAckIndex >= 0 && /^\s*$/.test(beforeMarker.slice(lastAckIndex + ack.length))) {
  console.log('[patch-baileys] Successful-message ACK already present.');
} else {
  source = source.slice(0, markerIndex) + ack + '\n\t\t\t\t\t' + source.slice(markerIndex);
  fs.writeFileSync(target, source, 'utf8');
  console.log('[patch-baileys] Restored successful-message ACK in ' + path.relative(packageRoot, target));
}

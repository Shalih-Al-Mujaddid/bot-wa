'use strict';

const fs = require('fs');
const path = require('path');

// Baileys 6.7.20–6.7.24 removed the successful inbound-message ACK.
// Restore the 6.7.19 behavior to prevent WhatsApp's "Stream Errored (ack)".
const target = path.join(__dirname, '..', 'node_modules', '@whiskeysockets', 'baileys', 'lib', 'Socket', 'messages-recv.js');
if (!fs.existsSync(target)) throw new Error('[patch-baileys] Baileys runtime file not found: ' + target);

let source = fs.readFileSync(target, 'utf8');
const marker = "await upsertMessage(msg, node.attrs.offline ? 'append' : 'notify')";
const markerIndex = source.indexOf(marker);
if (markerIndex < 0 || source.indexOf(marker, markerIndex + marker.length) >= 0) {
  throw new Error('[patch-baileys] Expected exactly one message upsert marker; refusing unsafe patch.');
}

const ack = 'await sendMessageAck(node);';
const beforeMarker = source.slice(0, markerIndex);
const lastAckIndex = beforeMarker.lastIndexOf(ack);
if (lastAckIndex >= 0 && /^\\s*$/.test(beforeMarker.slice(lastAckIndex + ack.length))) {
  console.log('[patch-baileys] Successful-message ACK already present.');
} else {
  source = source.slice(0, markerIndex) + ack + '\\n\\t\\t\\t\\t\\t' + source.slice(markerIndex);
  fs.writeFileSync(target, source, 'utf8');
  console.log('[patch-baileys] Restored successful-message ACK.');
}

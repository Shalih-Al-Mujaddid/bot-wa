'use strict';

// Restore the successful-message ACK removed in Baileys 6.7.20.
// WhatsApp expects this ACK; without it, the stream can later close with
// "Stream Errored (ack)", followed by reconnect/decrypt-retry noise.
// This mirrors the upstream 6.7.19 behavior and preserves the existing auth store.
const fs = require('fs');
const path = require('path');

const target = path.join(
  __dirname,
  '..',
  'node_modules',
  '@whiskeysockets',
  'baileys',
  'lib',
  'Socket',
  'messages-recv.js'
);

if (!fs.existsSync(target)) {
  throw new Error('[patch-baileys] Expected Baileys runtime file not found: ' + target);
}

let source = fs.readFileSync(target, 'utf8');
const marker = 'await upsertMessage(msg, node.attrs.offline ? \'append\' : \'notify\')';
const ack = 'await sendMessageAck(node);';

if (source.includes(ack + '\n' + marker) || source.includes(ack + '\r\n' + marker)) {
  console.log('[patch-baileys] Successful-message ACK already present.');
} else {
  const occurrences = source.split(marker).length - 1;
  if (occurrences !== 1) {
    throw new Error('[patch-baileys] Expected exactly one message upsert marker, found ' + occurrences + '; refusing unsafe patch.');
  }
  source = source.replace(marker, ack + '\n\t\t\t\t\t' + marker);
  fs.writeFileSync(target, source, 'utf8');
  console.log('[patch-baileys] Restored successful-message ACK for Baileys 6.7.24.');
}

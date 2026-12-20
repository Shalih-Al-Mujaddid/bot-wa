'use strict';

// Restore the successful-message ACK removed in Baileys 6.7.20.
// Without it, WhatsApp can close the stream with "Stream Errored (ack)".
// This mirrors the upstream 6.7.19 behavior and keeps the existing auth store.
const fs = require('fs');
const path = require('path');

const target = path.join(
  __dirname, '..', 'node_modules', '@whiskeysockets', 'baileys',
  'lib', 'Socket', 'messages-recv.js'
);

if (!fs.existsSync(target)) {
  throw new Error('[patch-baileys] Baileys runtime file not found: ' + target);
}

let source = fs.readFileSync(target, 'utf8');
const marker = "await upsertMessage(msg, node.attrs.offline ? 'append' : 'notify')";
const alreadyPatched = /await sendMessageAck\\(node\\);\\s*await upsertMessage\\(msg, node\\.attrs\\.offline \\? 'append' : 'notify'\\)/;

if (alreadyPatched.test(source)) {
  console.log('[patch-baileys] Successful-message ACK already present.');
} else {
  const occurrences = source.split(marker).length - 1;
  if (occurrences !== 1) {
    throw new Error('[patch-baileys] Expected exactly one message upsert marker, found ' + occurrences + '; refusing unsafe patch.');
  }
  source = source.replace(marker, 'await sendMessageAck(node);\\n\\t\\t\\t\\t\\t' + marker);
  fs.writeFileSync(target, source, 'utf8');
  console.log('[patch-baileys] Restored successful-message ACK.');
}

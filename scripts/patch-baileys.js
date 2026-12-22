'use strict';

const fs = require('fs');
const path = require('path');

function findPackageRoot(entry) {
  let dir = path.dirname(entry);
  while (dir !== path.dirname(dir)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
      if (pkg.name === '@whiskeysockets/baileys') return dir;
    } catch {}
    dir = path.dirname(dir);
  }
  return null;
}

function replaceOnce(source, before, after, label) {
  const first = source.indexOf(before);
  if (first < 0 || source.indexOf(before, first + before.length) >= 0) {
    throw new Error(label + ': expected exactly one source anchor');
  }
  return source.slice(0, first) + after + source.slice(first + before.length);
}

try {
  let entry;
  try { entry = require.resolve('@whiskeysockets/baileys'); } catch {}
  const root = entry && findPackageRoot(entry);
  const target = root && path.join(root, 'lib', 'Socket', 'messages-recv.js');
  if (!target || !fs.existsSync(target)) {
    console.warn('[patch-baileys] Baileys receive source not found; skipping safely.');
    throw new Error('Baileys receive source not found');
  }

  let source = fs.readFileSync(target, 'utf8');
  let changed = [];

  // Baileys 6.7.20+ stopped ACKing successfully decrypted inbound messages.
  const upsert = "await upsertMessage(msg, node.attrs.offline ? 'append' : 'notify')";
  const upsertAt = source.indexOf(upsert);
  if (upsertAt < 0 || source.indexOf(upsert, upsertAt + upsert.length) >= 0) {
    throw new Error('successful-message upsert anchor not found exactly once');
  }
  const beforeUpsert = source.slice(0, upsertAt);
  if (!beforeUpsert.slice(-120).includes('await sendMessageAck(node);')) {
    source = source.slice(0, upsertAt) + 'await sendMessageAck(node);\n\t\t\t\t\t' + source.slice(upsertAt);
    changed.push('successful-message ACK');
  }

  // On the first encrypted-message decrypt failure, include a pre-key bundle in
  // the retry receipt. Baileys 6.7.24 otherwise sends keys only on retry #2,
  // which can leave missing PN/LID sessions unable to recover group sender keys.
  const retryRequest = 'await sendRetryRequest(node, !encNode)';
  if (source.includes(retryRequest)) {
    source = replaceOnce(source, retryRequest, 'await sendRetryRequest(node, true)', 'first-retry key bundle');
    changed.push('first-retry key bundle');
  } else if (!source.includes('await sendRetryRequest(node, true)')) {
    throw new Error('encrypted-message retry anchor not found');
  }

  // The retry mutex promise was not awaited, leaking WhatsApp 500/bad-request
  // failures as process-level unhandledRejection events.
  const retryCall = 'retryMutex.mutex(async () => {';
  if (source.includes(retryCall) && !source.includes('await ' + retryCall)) {
    source = replaceOnce(source, retryCall, 'await ' + retryCall, 'retry mutex');
    changed.push('await retry mutex');
  }

  // Backport top-level <status> ACK handling, preserving the offline queue.
  if (!source.includes("acking status stanza")) {
    const offlineAnchor = 'const makeOfflineNodeProcessor = () => {';
    const statusHandler = `const handleStatus = async (node) => {
\t\ttry {
\t\t\tif (getBinaryNodeChild(node, 'enc')) {
\t\t\t\tawait handleMessage(node);
\t\t\t} else if (!getBinaryNodeChild(node, 'message') && !getBinaryNodeChild(node, 'newsletter')) {
\t\t\t\tawait sendMessageAck(node);
\t\t\t}
\t\t} catch (error) {
\t\t\tonUnexpectedError(error, 'acking status stanza');
\t\t}
\t};

`;
    source = replaceOnce(source, offlineAnchor, statusHandler + offlineAnchor, 'status handler');

    const mapAnchor = "['notification', handleNotification]";
    source = replaceOnce(source, mapAnchor, mapAnchor + ",\n\t\t\t['status', handleStatus]", 'offline status map');

    const listenerAnchor = "ws.on('CB:message'";
    const listener = `ws.on('CB:status', node => {
\t\tprocessNode('status', node, 'acking status stanza', handleStatus);
\t});

\t`;
    source = replaceOnce(source, listenerAnchor, listener + listenerAnchor, 'status listener');
    changed.push('top-level status ACK');
  }

  fs.writeFileSync(target, source, 'utf8');
  console.log('[patch-baileys] Applied: ' + (changed.length ? changed.join(', ') : 'already patched'));
} catch (error) {
  // Never fail the app image build because an upstream Baileys layout changed.
  console.warn('[patch-baileys] Skipped safely: ' + (error && error.message ? error.message : String(error)));
}

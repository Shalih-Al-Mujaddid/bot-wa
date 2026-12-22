'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { promisify } = require('util');
const sharp = require('sharp');
const ffmpegPath = require('ffmpeg-static');
const { downloadMediaMessage } = require('@whiskeysockets/baileys');
const config = require('../config');
const db = require('../db');
const { log, isParticipantAdmin, getMessageContextInfo, getTargetJids, jidToNumber, normalizeNumber } = require('../utils');
const aiService = require('../ai');

const execFileAsync = promisify(execFile);

const MAX_PLAY_AUDIO_BYTES = 20 * 1024 * 1024;
const MAX_PLAY_AUDIO_SECONDS = 15 * 60;

async function getAudioDurationSeconds(filePath) {
  let stderr = '';
  try {
    const result = await execFileAsync(ffmpegPath, ['-hide_banner', '-i', filePath], {
      timeout: 12_000,
      maxBuffer: 1024 * 1024,
    });
    stderr = result.stderr || '';
  } catch (error) {
    stderr = String(error && error.stderr || '');
  }
  const match = stderr.match(/Duration:\s*(\d{2,}):(\d{2}):(\d{2}(?:\.\d+)?)/i);
  if (!match) throw new Error('Durasi MP3 tidak dapat diverifikasi atau file tidak valid.');
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

function unwrapMessage(m) {
  if (!m) return null;
  return (m.ephemeralMessage && m.ephemeralMessage.message) ||
    (m.viewOnceMessage && m.viewOnceMessage.message) ||
    (m.viewOnceMessageV2 && m.viewOnceMessageV2.message) ||
    (m.documentWithCaptionMessage && m.documentWithCaptionMessage.message) ||
    m;
}

function getMediaTarget(msg) {
  const m = unwrapMessage(msg.message);
  if (!m) return null;
  if (m.imageMessage) return { type: 'image', target: msg };
  if (m.videoMessage) return { type: 'video', target: msg };
  const quoted = m.extendedTextMessage &&
    m.extendedTextMessage.contextInfo &&
    m.extendedTextMessage.contextInfo.quotedMessage;
  if (!quoted) return null;
  const qm = unwrapMessage(quoted);
  if (qm.imageMessage) return { type: 'image', target: { key: msg.key, message: qm } };
  if (qm.videoMessage) return { type: 'video', target: { key: msg.key, message: qm } };
  if (qm.stickerMessage) return { type: 'image', target: { key: msg.key, message: qm } };
  return null;
}

async function videoToWebp(buffer) {
  const id = crypto.randomBytes(6).toString('hex');
  const inPath = path.join(os.tmpdir(), `wa-in-${id}.mp4`);
  const outPath = path.join(os.tmpdir(), `wa-out-${id}.webp`);
  try {
    fs.writeFileSync(inPath, buffer, { flag: 'wx' });
    await execFileAsync(ffmpegPath, [
      '-y', '-i', inPath,
      '-t', '7',
      '-vf', 'fps=15,scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000',
      '-vcodec', 'libwebp', '-lossless', '0', '-compression_level', '6',
      '-qscale', '50', '-loop', '0', '-preset', 'default', '-an', '-vsync', '0',
      outPath,
    ], { timeout: 30_000 });
    return fs.readFileSync(outPath);
  } finally {
    try { fs.unlinkSync(inPath); } catch { }
    try { fs.unlinkSync(outPath); } catch { }
  }
}

function escapeXml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function wrapText(text, maxCharsPerLine) {
  const words = text.split(/\s+/);
  const lines = [];
  let line = '';
  for (const w of words) {
    if (!line) line = w;
    else if (line.length + 1 + w.length <= maxCharsPerLine) line += ' ' + w;
    else { lines.push(line); line = w; }
  }
  if (line) lines.push(line);
  return lines;
}

async function renderBratSticker(text, size = 'big') {
  const clean = String(text || '').trim().slice(0, 180);
  if (!clean) throw new Error('Teks stiker kosong');

  const big = size === 'big';
  const initialFontSize = big
    ? (clean.length <= 8 ? 124 : clean.length <= 16 ? 104 : clean.length <= 28 ? 84 : clean.length <= 50 ? 68 : 54)
    : (clean.length <= 8 ? 76 : clean.length <= 16 ? 64 : clean.length <= 28 ? 54 : clean.length <= 50 ? 44 : 36);

  const left = 28;
  const right = 28;
  const top = 24;
  const bottom = 24;
  const maxWidth = 512 - left - right;
  const minFontSize = 18;
  let fontSize = initialFontSize;
  let lines = [];

  // Perkiraan lebar huruf tebal agar teks otomatis mengecil dan membungkus,
  // termasuk kata panjang, tanpa terpotong di sisi kanvas.
  const makeLines = (value, currentSize) => {
    const maxChars = Math.max(3, Math.floor(maxWidth / (currentSize * 0.62)));
    const words = value.replace(/\s+/g, ' ').split(' ');
    const result = [];
    let line = '';
    for (let word of words) {
      while (word.length > maxChars) {
        const piece = word.slice(0, maxChars);
        word = word.slice(maxChars);
        if (line) { result.push(line); line = ''; }
        result.push(piece);
      }
      if (!word) continue;
      const candidate = line ? line + ' ' + word : word;
      if (candidate.length <= maxChars) line = candidate;
      else { if (line) result.push(line); line = word; }
    }
    if (line) result.push(line);
    return result;
  };

  for (; fontSize >= minFontSize; fontSize -= 2) {
    lines = makeLines(clean, fontSize);
    const lineHeight = Math.round(fontSize * 1.12);
    if (lines.length <= 7 && top + fontSize + (lines.length - 1) * lineHeight <= 512 - bottom) break;
  }
  if (fontSize < minFontSize) {
    fontSize = minFontSize;
    lines = makeLines(clean, fontSize);
  }
  if (!lines.length) lines = [clean.slice(0, 24)];

  const lineHeight = Math.round(fontSize * 1.04);
  const firstBaseline = top + fontSize;
  const tspans = lines.map((line, index) =>
    `<tspan x="${left}" y="${firstBaseline + index * lineHeight}">${escapeXml(line)}</tspan>`
  ).join('');

  // Gaya referensi Pinterest: bidang abu-abu sangat muda, teks hitam,
  // sans-serif condensed, rata kiri, dan rapat seperti meme tipografi.
  // Bratb/bratk dirender langsung ke Buffer; tidak membuat file sementara di disk.
  const svg = `<svg width="512" height="512" viewBox="0 0 512 512" xmlns="http://www.w3.org/2000/svg">
    <rect width="512" height="512" fill="#F3F3F3"/>
    <text text-anchor="start" font-family="DejaVu Sans Condensed, Liberation Sans Narrow, Arial, sans-serif"
      font-stretch="condensed" font-weight="400" font-size="${fontSize}" fill="#111111"
      stroke="#111111" stroke-width="0.35" stroke-linejoin="round"
      paint-order="stroke fill">${tspans}</text>
  </svg>`;

  return sharp(Buffer.from(svg)).webp({ quality: 96, effort: 6 }).toBuffer();
}

async function sendBratSticker({ sock, msg, jid, args, reply, size }) {
  const text = args.join(' ').trim();
  if (!text) return reply(`Format: ${config.prefix}${size === 'big' ? 'bratb' : 'bratk'} <teks>`);
  try {
    const webp = await renderBratSticker(text, size);
    await sock.sendMessage(jid, { sticker: webp }, { quoted: msg });
  } catch (e) {
    log.error('Brat sticker error:', e && e.message);
    return reply('❌ Gagal membuat stiker Brat.');
  }
}

function buildTextLayer(lines, startY, lineHeight, fontSize) {
  return lines
    .map((ln, i) => `<tspan x="256" y="${startY + i * lineHeight}">${escapeXml(ln)}</tspan>`)
    .join('');
}

async function overlayTextOnImage(buffer, rawText) {
  const parts = rawText.split('|').map((s) => s.trim());
  const topText = parts.length > 1 ? parts[0].slice(0, 80) : '';
  const bottomText = (parts.length > 1 ? parts.slice(1).join(' ') : parts[0]).slice(0, 80);

  const fontSize = 44;
  const lineHeight = 50;
  const maxChars = 18;

  let svgContent = '';
  if (topText) {
    const topLines = wrapText(topText.toUpperCase(), maxChars).slice(0, 3);
    svgContent += `<text text-anchor="middle" font-family="Arial, Impact, sans-serif" font-weight="900" font-size="${fontSize}" fill="#ffffff" stroke="#000000" stroke-width="8" paint-order="stroke">${buildTextLayer(topLines, 58, lineHeight, fontSize)}</text>`;
  }
  if (bottomText) {
    const botLines = wrapText(bottomText.toUpperCase(), maxChars).slice(0, 3);
    const startY = 486 - (botLines.length - 1) * lineHeight;
    svgContent += `<text text-anchor="middle" font-family="Arial, Impact, sans-serif" font-weight="900" font-size="${fontSize}" fill="#ffffff" stroke="#000000" stroke-width="8" paint-order="stroke">${buildTextLayer(botLines, startY, lineHeight, fontSize)}</text>`;
  }

  const svgOverlay = Buffer.from(`<svg width="512" height="512" xmlns="http://www.w3.org/2000/svg">${svgContent}</svg>`);
  return sharp(buffer)
    .resize(512, 512, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .composite([{ input: svgOverlay, top: 0, left: 0 }])
    .webp({ quality: 85 })
    .toBuffer();
}

const http = require('http');
const https = require('https');

function requestBuffer(url, options = {}, timeoutMs = 15_000, maxBytes = 15 * 1024 * 1024, depth = 0) {
  return new Promise((resolve, reject) => {
    if (depth > 5) return reject(new Error('Too many redirects'));
    const lib = url.startsWith('https') ? https : http;
    const req = lib.request(url, {
      method: options.method || 'GET',
      family: 4,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        ...(options.headers || {}),
      },
      timeout: timeoutMs,
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return resolve(requestBuffer(new URL(res.headers.location, url).href, options, timeoutMs, maxBytes, depth + 1));
      }
      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      let total = 0;
      const chunks = [];
      res.on('data', (c) => {
        total += c.length;
        if (total > maxBytes) {
          req.destroy(new Error('Ukuran file terlalu besar'));
          return;
        }
        chunks.push(c);
      });
      res.on('end', () => resolve(Buffer.concat(chunks)));
    });
    req.on('timeout', () => req.destroy(new Error('Request timeout')));
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

async function fetchJson(url, options = {}, timeoutMs = 12_000) {
  const buf = await requestBuffer(url, options, timeoutMs);
  return JSON.parse(buf.toString('utf8'));
}

function fetchBuffer(url, timeoutMs = 15_000, maxBytes = 15 * 1024 * 1024) {
  return requestBuffer(url, {}, timeoutMs, maxBytes);
}

async function askAi(prompt) {
  const { provider, apiKey, model, baseUrl } = config.ai;
  if (!apiKey) {
    throw new Error('AI_API_KEY belum diisi di file .env.');
  }
  if (provider === 'openai') {
    const url = (baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '') + '/chat/completions';
    const data = await fetchJson(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: model || 'gpt-4o-mini',
        messages: [{ role: 'user', content: prompt }],
        max_tokens: 800,
      }),
    }, 25_000);
    const out = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    if (!out) throw new Error('Respons AI kosong.');
    return out.trim();
  }

  // Default: Google Gemini API
  const geminiModel = model || 'gemini-2.5-flash';
  const base = (baseUrl || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, '');
  const url = `${base}/models/${encodeURIComponent(geminiModel)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const data = await fetchJson(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
    }),
  }, 25_000);
  const parts = data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts;
  const text = Array.isArray(parts) ? parts.map((p) => p.text || '').join('') : '';
  if (!text.trim()) throw new Error('Respons AI kosong.');
  return text.trim();
}


async function searchYouTubeVideos(query, limit = 5) {
  const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
  const html = (await requestBuffer(url, {
    headers: {
      'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36',
    },
  }, 20_000, 20 * 1024 * 1024)).toString('utf8');

  const marker = 'var ytInitialData = ';
  const start = html.indexOf(marker);
  if (start < 0) throw new Error('Data hasil pencarian YouTube tidak ditemukan.');
  const jsonStart = html.indexOf('{', start + marker.length);
  if (jsonStart < 0) throw new Error('Format hasil pencarian YouTube berubah.');

  let depth = 0;
  let inString = false;
  let escaped = false;
  let jsonEnd = -1;
  for (let i = jsonStart; i < html.length; i++) {
    const ch = html[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) { jsonEnd = i + 1; break; }
  }
  if (jsonEnd < 0) throw new Error('Data pencarian YouTube tidak lengkap.');
  const data = JSON.parse(html.slice(jsonStart, jsonEnd));
  const found = [];
  const seen = new Set();
  const walk = (node) => {
    if (!node || typeof node !== 'object' || found.length >= limit) return;
    if (node.videoRenderer && node.videoRenderer.videoId) {
      const v = node.videoRenderer;
      const id = v.videoId;
      if (!seen.has(id)) {
        seen.add(id);
        const title = v.title && (v.title.simpleText ||
          (Array.isArray(v.title.runs) ? v.title.runs.map((r) => r.text || '').join('') : ''));
        const artist = v.ownerText && (v.ownerText.simpleText ||
          (Array.isArray(v.ownerText.runs) ? v.ownerText.runs.map((r) => r.text || '').join('') : ''));
        const duration = v.lengthText && v.lengthText.simpleText || 'Durasi tidak tersedia';
        if (title) found.push({ id, title, artist: artist || 'Kanal YouTube', duration, url: `https://www.youtube.com/watch?v=${id}` });
      }
      return;
    }
    for (const value of Object.values(node)) {
      if (found.length >= limit) break;
      if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === 'object') walk(value);
    }
  };
  walk(data);
  return found;
}

function extractTrackTitle(video) {
  const rawTitle = String(video && video.title || '').trim();
  const artist = String(video && video.artist || '').trim();
  if (!rawTitle) return '';

  let title = rawTitle;
  if (artist && artist !== 'Kanal YouTube') {
    const prefix = rawTitle.slice(0, artist.length);
    const separator = rawTitle.slice(artist.length).match(/^\s*[-–—:|]\s*/);
    if (separator && normalizeMusicText(prefix) === normalizeMusicText(artist)) {
      title = rawTitle.slice(artist.length + separator[0].length);
    }
  }

  title = title
    .replace(/\s*[\[(]\s*(?:official\s*)?(?:lyric(?:s)?|music)?\s*video\s*[\])]\s*/ig, ' ')
    .replace(/\s*[\[(]\s*(?:official\s*)?(?:audio|visualizer|lyrics?)\s*[\])]\s*/ig, ' ')
    .replace(/\s*[-–—|]\s*(?:official\s*)?(?:lyric(?:s)?|lyrics?|audio|visualizer).*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  return title || rawTitle;
}

function normalizeMusicText(value) {
  return String(value || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}

function archiveLicenseAllowed(url) {
  const license = String(url || '').toLowerCase();
  return license.includes('creativecommons.org/licenses/by/') || license.includes('creativecommons.org/licenses/by-sa/') || license.includes('creativecommons.org/licenses/by-nd/') || license.includes('creativecommons.org/publicdomain/zero/') || license.includes('creativecommons.org/publicdomain/mark/');
}

async function findOpenLicensedArchiveTrack(video) {
  const title = extractTrackTitle(video);
  const artist = String(video.artist || '').trim();
  const safe = (value) => value.replace(/[\"\\\\]/g, ' ').replace(/\s+/g, ' ').trim();
  const titleQuery = safe(title);
  const artistQuery = safe(artist);
  const terms = [
    'mediatype:audio AND licenseurl:http*creativecommons.org/licenses/by* AND title:\"' + titleQuery + '\"',
    'mediatype:audio AND licenseurl:http*creativecommons.org/publicdomain/* AND title:\"' + titleQuery + '\"',
  ];
  if (artistQuery && artistQuery !== 'Kanal YouTube') terms.push('mediatype:audio AND licenseurl:http*creativecommons.org/licenses/by* AND creator:\"' + artistQuery + '\" AND title:\"' + titleQuery + '\"');
  const candidates = [];
  for (const q of terms) {
    const params = new URLSearchParams({ q, rows: '8', page: '1', output: 'json' });
    for (const field of ['identifier', 'title', 'creator', 'date', 'year', 'licenseurl']) params.append('fl[]', field);
    const url = 'https://archive.org/advancedsearch.php?' + params.toString();
    const data = await fetchJson(url, {}, 20000);
    const docs = data && data.response && data.response.docs || [];
    for (const doc of docs) {
      if (!doc.identifier || !archiveLicenseAllowed(doc.licenseurl)) continue;
      const at = normalizeMusicText(doc.title), wanted = normalizeMusicText(title);
      if (!at || !wanted) continue;
      const exact = at === wanted;
      if (exact || at.includes(wanted) || wanted.includes(at)) candidates.push({ ...doc, exact });
    }
    if (candidates.length) break;
  }
  const unique = [...new Map(candidates.map((item) => [item.identifier, item])).values()];
  for (const item of unique.sort((a, b) => Number(b.exact) - Number(a.exact))) {
    const metadata = await fetchJson('https://archive.org/metadata/' + encodeURIComponent(item.identifier), {}, 20000);
    const meta = metadata && metadata.metadata || {};
    const licenseurl = meta.licenseurl || item.licenseurl || '';
    if (!archiveLicenseAllowed(licenseurl)) continue;
    const files = (metadata && metadata.files || []).filter((file) => {
      const name = String(file.name || '').toLowerCase();
      return name.endsWith('.mp3') && !name.includes('__ia_thumb') && Number(file.size || 0) > 0 && Number(file.size || 0) <= MAX_PLAY_AUDIO_BYTES;
    }).sort((a, b) => Number(a.size || 0) - Number(b.size || 0));
    if (!files.length) continue;
    return { id: item.identifier, title: meta.title || item.title || title, artist: meta.creator || item.creator || artist, year: meta.year || item.year || (String(meta.date || item.date || '').match(/\b\d{4}\b/) || [])[0] || '', licenseurl, url: 'https://archive.org/download/' + encodeURIComponent(item.identifier) + '/' + files[0].name.split('/').map(encodeURIComponent).join('/') };
  }
  return null;
}


async function findOpenLicensedCommonsTrack(video) {
  const title = String(video.title || '').split(' - ')[0].trim();
  const artist = String(video.artist || '').trim();
  const queries = [title, [title, artist].filter(Boolean).join(' ')];
  for (const query of [...new Set(queries)]) {
    const params = new URLSearchParams({
      action: 'query',
      generator: 'search',
      gsrsearch: query + ' filetype:audio',
      gsrnamespace: '6',
      gsrlimit: '15',
      prop: 'imageinfo',
      iiprop: 'url|extmetadata',
      iiurlwidth: '0',
      format: 'json',
      formatversion: '2',
    });
    const data = await fetchJson('https://commons.wikimedia.org/w/api.php?' + params.toString(), {
      headers: { 'Api-User-Agent': 'WhatsAppBot/1.0 (MP3 search; contact via bot owner)' },
    }, 20000);
    const pages = data && data.query && data.query.pages || [];
    const wanted = normalizeMusicText(title);
    const matches = pages.map((page) => {
      const info = page.imageinfo && page.imageinfo[0];
      const ext = info && info.extmetadata || {};
      const licenseurl = ext.LicenseUrl && ext.LicenseUrl.value || '';
      const licenseName = ext.LicenseShortName && ext.LicenseShortName.value || '';
      const fileName = String(page.title || '').replace(/^File:/i, '');
      const normalizedFile = normalizeMusicText(fileName.replace(/\.[^.]+$/, ''));
      const cleanLicenseName = String(licenseName).toLowerCase().replace(/\s+/g, ' ').trim();
      const licenseNameAllowed = /^(cc by|cc by-sa|cc by-nd)(?:\s+\d+(?:\.\d+)*)?$/.test(cleanLicenseName) ||
        /^cc0(?:\s+\d+(?:\.\d+)*)?$/.test(cleanLicenseName) ||
        /^public domain$/.test(cleanLicenseName);
      const allowed = archiveLicenseAllowed(licenseurl) || licenseNameAllowed;
      const exact = normalizedFile === wanted;
      const relevant = wanted && (normalizedFile.includes(wanted) || wanted.includes(normalizedFile));
      return { page, info, ext, licenseurl, licenseName, fileName, exact, relevant, allowed };
    }).filter((item) => item.info && item.allowed && item.relevant &&
      /\.mp3$/i.test(item.fileName) && item.info.url);
    matches.sort((a, b) => Number(b.exact) - Number(a.exact));
    if (!matches.length) continue;
    const item = matches[0];
    const artistText = item.ext.Artist && item.ext.Artist.value || artist;
    const dateText = item.ext.DateTimeOriginal && item.ext.DateTimeOriginal.value ||
      item.ext.DateTime && item.ext.DateTime.value || '';
    return {
      id: item.page.pageid,
      title: item.fileName.replace(/\.mp3$/i, ''),
      artist: String(artistText).replace(/<[^>]*>/g, '').trim(),
      year: (String(dateText).match(/\b\d{4}\b/) || [])[0] || '',
      licenseurl: item.licenseurl || item.licenseName,
      url: item.info.url,
      sourceLink: 'https://commons.wikimedia.org/wiki/' + encodeURIComponent(item.page.title.replace(/ /g, '_')),
    };
  }
  return null;
}

const activeHeroGames = new Map();
const HERO_QUESTIONS = [
  { name: 'Miya', aliases: ['miya'], role: 'Marksman', lane: 'Gold Lane', clue: 'Semakin lama ia menjaga jarak, semakin sulit lawan mengejarnya.' },
  { name: 'Layla', aliases: ['layla'], role: 'Marksman', lane: 'Gold Lane', clue: 'Ancaman utamanya terasa ketika pertarungan berlangsung dari jarak yang sangat jauh.' },
  { name: 'Alucard', aliases: ['alucard'], role: 'Fighter/Assassin', lane: 'Jungler', clue: 'Ia justru semakin berbahaya ketika berhasil terus menempel pada targetnya.' },
  { name: 'Tigreal', aliases: ['tigreal'], role: 'Tank', lane: 'Roam', clue: 'Kehadirannya bisa mengubah posisi banyak lawan sekaligus dalam satu momen.' },
  { name: 'Nana', aliases: ['nana'], role: 'Mage', lane: 'Mid Lane', clue: 'Jangan remehkan teman kecil yang sering menemaninya.' },
  { name: 'Fanny', aliases: ['fanny'], role: 'Assassin', lane: 'Jungler', clue: 'Dinding dan sudut medan tempur justru menjadi jalur tercepat baginya.' },
  { name: 'Franco', aliases: ['franco'], role: 'Tank', lane: 'Roam', clue: 'Satu kesalahan menjaga posisi bisa membuat lawan tiba-tiba menghilang dari barisannya.' },
  { name: 'Eudora', aliases: ['eudora'], role: 'Mage', lane: 'Mid Lane', clue: 'Saat tanda-tandanya muncul, lawan biasanya tak punya banyak waktu untuk bereaksi.' },
  { name: 'Saber', aliases: ['saber'], role: 'Assassin', lane: 'Jungler', clue: 'Ia lebih suka memastikan satu target tak sempat ikut bertarung.' },
  { name: 'Gusion', aliases: ['gusion'], role: 'Assassin', lane: 'Jungler', clue: 'Serangannya terasa seperti rangkaian gerakan singkat yang sulit diikuti mata.' },
  { name: 'Chou', aliases: ['chou'], role: 'Fighter', lane: 'EXP Lane', clue: 'Ia bisa memisahkan satu lawan dari kelompoknya hanya dengan satu gerakan.' },
  { name: 'Johnson', aliases: ['johnson'], role: 'Tank', lane: 'Roam', clue: 'Perjalanan menuju pertarungan kadang dimulai dengan suara mesin.' },
  { name: 'Angela', aliases: ['angela'], role: 'Support', lane: 'Roam', clue: 'Ia bisa hadir di tempat yang jauh tanpa harus berjalan ke sana.' },
  { name: 'Harley', aliases: ['harley'], role: 'Mage/Assassin', lane: 'Jungler', clue: 'Benda yang biasa dipakai di kepala menjadi bagian penting dari triknya.' },
  { name: 'Lesley', aliases: ['lesley'], role: 'Marksman/Assassin', lane: 'Gold Lane', clue: 'Ia lebih suka menunggu momen yang tepat daripada membuka pertarungan.' },
  { name: 'Hayabusa', aliases: ['hayabusa'], role: 'Assassin', lane: 'Jungler', clue: 'Mengejar sosok aslinya bukan selalu cara terbaik untuk menemukannya.' },
  { name: 'Kagura', aliases: ['kagura'], role: 'Mage', lane: 'Mid Lane', clue: 'Sebuah benda yang tampak biasa menjadi pusat dari hampir semua gerakannya.' },
  { name: 'Dyrroth', aliases: ['dyrroth'], role: 'Fighter', lane: 'EXP Lane', clue: 'Darah keturunannya membuatnya berada di antara dua dunia yang bertentangan.' },
  { name: 'Balmond', aliases: ['balmond'], role: 'Fighter', lane: 'Jungler/EXP Lane', clue: 'Ia tak perlu banyak trik; terus berada di tengah keributan adalah keahliannya.' },
  { name: 'Lancelot', aliases: ['lancelot'], role: 'Assassin', lane: 'Jungler', clue: 'Gerakannya sulit dihentikan ketika ia menemukan jalur untuk terus maju.' },
  { name: 'Aamon', aliases: ['Aamon'], role: 'Assassin', lane: 'Jungle', clue: 'Gaya bertarungnya berkaitan dengan chase dan magic damage; kenali kemampuan bernama "Soul Shards".' },
  { name: 'Akai', aliases: ['Akai'], role: 'Tank', lane: 'Roam', clue: 'Gaya bertarungnya berkaitan dengan guard dan crowd control; kenali kemampuan bernama "Headbutt".' },
  { name: 'Aldous', aliases: ['Aldous'], role: 'Fighter', lane: 'Exp Lane', clue: 'Gaya bertarungnya berkaitan dengan burst dan support; kenali kemampuan bernama "Contract: Soul Steal".' },
  { name: 'Alice', aliases: ['Alice'], role: 'Tank/Mage', lane: 'Exp Lane/Jungle', clue: 'Gaya bertarungnya berkaitan dengan charge dan regen; kenali kemampuan bernama "Crimson Gleam".' },
  { name: 'Alpha', aliases: ['Alpha'], role: 'Fighter', lane: 'Jungle/Exp Lane', clue: 'Gaya bertarungnya berkaitan dengan charge dan damage; kenali kemampuan bernama "Rotary Impact".' },
  { name: 'Argus', aliases: ['Argus'], role: 'Fighter', lane: 'Exp Lane', clue: 'Gaya bertarungnya berkaitan dengan charge dan burst; kenali kemampuan bernama "Warmonger".' },
  { name: 'Arlott', aliases: ['Arlott'], role: 'Fighter/Assassin', lane: 'Exp Lane', clue: 'Gaya bertarungnya berkaitan dengan charge dan burst; kenali kemampuan bernama "Dauntless Strike".' },
  { name: 'Atlas', aliases: ['Atlas'], role: 'Tank', lane: 'Roam', clue: 'Gaya bertarungnya berkaitan dengan crowd control dan initiator; kenali kemampuan bernama "Annihilate".' },
  { name: 'Aulus', aliases: ['Aulus'], role: 'Fighter', lane: 'Jungle/Exp Lane', clue: 'Gaya bertarungnya berkaitan dengan damage dan charge; kenali kemampuan bernama "Aulus, Charge!".' },
  { name: 'Aurora', aliases: ['Aurora'], role: 'Mage', lane: 'Mid Lane', clue: 'Gaya bertarungnya berkaitan dengan crowd control dan poke; kenali kemampuan bernama "Hailstone Blast".' },
  { name: 'Badang', aliases: ['Badang'], role: 'Fighter', lane: 'Roam/Exp Lane', clue: 'Gaya bertarungnya berkaitan dengan charge dan burst; kenali kemampuan bernama "Fist Wind".' },
  { name: 'Bane', aliases: ['Bane'], role: 'Fighter/Mage', lane: 'Jungle/Exp Lane', clue: 'Gaya bertarungnya berkaitan dengan push dan burst; kenali kemampuan bernama "Crab Claw Cannon".' },
  { name: 'Barats', aliases: ['Barats'], role: 'Tank/Fighter', lane: 'Exp Lane/Jungle', clue: 'Gaya bertarungnya berkaitan dengan damage dan crowd control; kenali kemampuan bernama "So-Called Teamwork".' },
  { name: 'Baxia', aliases: ['Baxia'], role: 'Tank', lane: 'Jungle/Roam', clue: 'Gaya bertarungnya berkaitan dengan support dan damage; kenali kemampuan bernama "Baxia-Shield Unity".' },
  { name: 'Beatrix', aliases: ['Beatrix'], role: 'Marksman', lane: 'Gold Lane', clue: 'Gaya bertarungnya berkaitan dengan finisher dan damage; kenali kemampuan bernama "Masterful Gunner".' },
  { name: 'Belerick', aliases: ['Belerick'], role: 'Tank', lane: 'Roam', clue: 'Gaya bertarungnya berkaitan dengan crowd control dan regen; kenali kemampuan bernama "Ancient Seed".' },
  { name: 'Benedetta', aliases: ['Benedetta'], role: 'Fighter/Assassin', lane: 'Exp Lane', clue: 'Gaya bertarungnya berkaitan dengan chase dan burst; kenali kemampuan bernama "Phantom Slash".' },
  { name: 'Brody', aliases: ['Brody'], role: 'Marksman', lane: 'Gold Lane', clue: 'Gaya bertarungnya berkaitan dengan burst dan finisher; kenali kemampuan bernama "Abyss Impact".' },
  { name: 'Bruno', aliases: ['Bruno'], role: 'Marksman', lane: 'Gold Lane', clue: 'Gaya bertarungnya berkaitan dengan finisher dan burst; kenali kemampuan bernama "Volley Shot".' },
  { name: 'Carmilla', aliases: ['Carmilla'], role: 'Tank/Support', lane: 'Roam', clue: 'Gaya bertarungnya berkaitan dengan crowd control dan damage; kenali kemampuan bernama "Crimson Flower".' },
  { name: 'Cecilion', aliases: ['Cecilion'], role: 'Mage', lane: 'Mid Lane', clue: 'Gaya bertarungnya berkaitan dengan poke dan burst; kenali kemampuan bernama "Bat Impact".' },
  { name: 'Chang\'e', aliases: ['Chang\'e'], role: 'Mage', lane: 'Mid Lane', clue: 'Gaya bertarungnya berkaitan dengan poke dan burst; kenali kemampuan bernama "Starmoon Shockwave".' },
  { name: 'Chip', aliases: ['Chip'], role: 'Tank/Support', lane: 'Roam', clue: 'Gaya bertarungnya berkaitan dengan support dan crowd control; kenali kemampuan bernama "Crash Course".' },
  { name: 'Cici', aliases: ['Cici'], role: 'Fighter', lane: 'Exp Lane', clue: 'Gaya bertarungnya berkaitan dengan damage dan regen; kenali kemampuan bernama "Yo-Yo Blitz".' },
  { name: 'Claude', aliases: ['Claude'], role: 'Marksman', lane: 'Gold Lane', clue: 'Gaya bertarungnya berkaitan dengan burst dan chase; kenali kemampuan bernama "Art of Thievery".' },
  { name: 'Clint', aliases: ['Clint'], role: 'Marksman', lane: 'Gold Lane', clue: 'Gaya bertarungnya berkaitan dengan finisher dan burst; kenali kemampuan bernama "Quick Draw".' },
  { name: 'Cyclops', aliases: ['Cyclops'], role: 'Mage', lane: 'Mid Lane', clue: 'Gaya bertarungnya berkaitan dengan poke dan control; kenali kemampuan bernama "Stardust Shock".' },
  { name: 'Diggie', aliases: ['Diggie'], role: 'Support', lane: 'Roam', clue: 'Gaya bertarungnya berkaitan dengan guard dan poke; kenali kemampuan bernama "Auto Alarm Bomb".' },
  { name: 'Dori', aliases: ['Dori'], role: 'Mage', lane: 'Mid Lane', clue: 'Gaya bertarungnya berkaitan dengan poke dan control; kenali kemampuan bernama "Timid Courage".' },
  { name: 'Edith', aliases: ['Edith'], role: 'Tank/Marksman', lane: 'Exp Lane/Roam', clue: 'Gaya bertarungnya berkaitan dengan control dan burst; kenali kemampuan bernama "Earth Shatter".' },
  { name: 'Esmeralda', aliases: ['Esmeralda'], role: 'Tank/Mage', lane: 'Exp Lane', clue: 'Gaya bertarungnya berkaitan dengan regen dan mixed damage; kenali kemampuan bernama "Frostmoon Shield".' },
  { name: 'Estes', aliases: ['Estes'], role: 'Support', lane: 'Roam', clue: 'Gaya bertarungnya berkaitan dengan regen dan guard; kenali kemampuan bernama "Moonlight Immersion".' },
  { name: 'Faramis', aliases: ['Faramis'], role: 'Mage/Support', lane: 'Mid Lane/Roam', clue: 'Gaya bertarungnya berkaitan dengan guard dan charge; kenali kemampuan bernama "Shadow Stampede".' },
  { name: 'Floryn', aliases: ['Floryn'], role: 'Support', lane: 'Roam', clue: 'Gaya bertarungnya berkaitan dengan poke dan guard; kenali kemampuan bernama "Sow".' },
  { name: 'Fredrinn', aliases: ['Fredrinn'], role: 'Tank/Fighter', lane: 'Jungle', clue: 'Gaya bertarungnya berkaitan dengan damage dan chase; kenali kemampuan bernama "Piercing Strike".' },
  { name: 'Freya', aliases: ['Freya'], role: 'Fighter', lane: 'Exp Lane/Jungle', clue: 'Gaya bertarungnya berkaitan dengan chase dan damage; kenali kemampuan bernama "Leap of Faith".' },
  { name: 'Gatotkaca', aliases: ['Gatotkaca'], role: 'Tank/Fighter', lane: 'Roam/Exp Lane', clue: 'Gaya bertarungnya berkaitan dengan crowd control dan burst; kenali kemampuan bernama "Blast Iron Fist".' },
  { name: 'Gloo', aliases: ['Gloo'], role: 'Tank', lane: 'Roam/Exp Lane', clue: 'Gaya bertarungnya berkaitan dengan regen dan control; kenali kemampuan bernama "Slam, Slam".' },
  { name: 'Gord', aliases: ['Gord'], role: 'Mage', lane: 'Mid Lane', clue: 'Gaya bertarungnya berkaitan dengan poke dan burst; kenali kemampuan bernama "Mystic Projectile".' },
  { name: 'Granger', aliases: ['Granger'], role: 'Marksman', lane: 'Gold Lane', clue: 'Gaya bertarungnya berkaitan dengan burst dan finisher; kenali kemampuan bernama "Rhapsody".' },
  { name: 'Grock', aliases: ['Grock'], role: 'Tank/Fighter', lane: 'Roam', clue: 'Gaya bertarungnya berkaitan dengan crowd control dan initiator; kenali kemampuan bernama "Mighty Swing".' },
  { name: 'Guinevere', aliases: ['Guinevere'], role: 'Fighter', lane: 'Exp Lane', clue: 'Gaya bertarungnya berkaitan dengan burst dan magic damage; kenali kemampuan bernama "Energy Wave".' },
  { name: 'Hanabi', aliases: ['Hanabi'], role: 'Marksman', lane: 'Gold Lane', clue: 'Gaya bertarungnya berkaitan dengan finisher dan damage; kenali kemampuan bernama "Ninjutsu: Equinox".' },
  { name: 'Hanzo', aliases: ['Hanzo'], role: 'Assassin', lane: 'Jungle', clue: 'Gaya bertarungnya berkaitan dengan burst dan poke; kenali kemampuan bernama "Ninjutsu: Demon Feast".' },
  { name: 'Harith', aliases: ['Harith'], role: 'Mage', lane: 'Gold Lane', clue: 'Gaya bertarungnya berkaitan dengan chase dan damage; kenali kemampuan bernama "Synchro Fission".' },
  { name: 'Helcurt', aliases: ['Helcurt'], role: 'Assassin', lane: 'Jungle/Roam', clue: 'Gaya bertarungnya berkaitan dengan push dan burst; kenali kemampuan bernama "Hidden Terror".' },
  { name: 'Hilda', aliases: ['Hilda'], role: 'Tank/Fighter', lane: 'Roam/Exp Lane', clue: 'Gaya bertarungnya berkaitan dengan damage dan regen; kenali kemampuan bernama "Combat Ritual".' },
  { name: 'Hirara', aliases: ['Hirara'], role: 'Assassin', lane: 'Jungle', clue: 'Gaya bertarungnya berkaitan dengan chase dan finisher; kenali kemampuan bernama "Meisen-e".' },
  { name: 'Hylos', aliases: ['Hylos'], role: 'Tank', lane: 'Roam', clue: 'Gaya bertarungnya berkaitan dengan guard dan initiator; kenali kemampuan bernama "Law and Order".' },
  { name: 'Irithel', aliases: ['Irithel'], role: 'Marksman', lane: 'Gold Lane', clue: 'Gaya bertarungnya berkaitan dengan finisher dan burst; kenali kemampuan bernama "Strafe".' },
  { name: 'Ixia', aliases: ['Ixia'], role: 'Marksman', lane: 'Gold Lane', clue: 'Gaya bertarungnya berkaitan dengan finisher dan damage; kenali kemampuan bernama "Dual Beam".' },
  { name: 'Jawhead', aliases: ['Jawhead'], role: 'Fighter', lane: 'Roam/Exp Lane', clue: 'Gaya bertarungnya berkaitan dengan charge dan burst; kenali kemampuan bernama "Smart Missiles".' },
  { name: 'Joy', aliases: ['Joy'], role: 'Assassin', lane: 'Jungle', clue: 'Gaya bertarungnya berkaitan dengan chase dan damage; kenali kemampuan bernama "Look, Leonin Crystal!".' },
  { name: 'Julian', aliases: ['Julian'], role: 'Fighter/Assassin', lane: 'Jungle/Exp Lane', clue: 'Gaya bertarungnya berkaitan dengan chase dan magic damage; kenali kemampuan bernama "Scythe".' },
  { name: 'Kadita', aliases: ['Kadita'], role: 'Assassin/Mage', lane: 'Mid Lane', clue: 'Gaya bertarungnya berkaitan dengan burst dan charge; kenali kemampuan bernama "Ocean Ode".' },
  { name: 'Kaja', aliases: ['Kaja'], role: 'Support', lane: 'Roam', clue: 'Gaya bertarungnya berkaitan dengan initiator dan charge; kenali kemampuan bernama "Ring of Order".' },
  { name: 'Kalea', aliases: ['Kalea'], role: 'Fighter/Support', lane: 'Roam', clue: 'Gaya bertarungnya berkaitan dengan control dan regen; kenali kemampuan bernama "Wavebreaker".' },
  { name: 'Karina', aliases: ['Karina'], role: 'Assassin', lane: 'Jungle', clue: 'Gaya bertarungnya berkaitan dengan finisher dan magic damage; kenali kemampuan bernama "Dance of Blades".' },
  { name: 'Karrie', aliases: ['Karrie'], role: 'Marksman', lane: 'Gold Lane', clue: 'Gaya bertarungnya berkaitan dengan finisher dan damage; kenali kemampuan bernama "Spinning Lightwheel".' },
  { name: 'Khaleed', aliases: ['Khaleed'], role: 'Fighter', lane: 'Roam/Exp Lane', clue: 'Gaya bertarungnya berkaitan dengan damage dan regen; kenali kemampuan bernama "Desert Tornado".' },
  { name: 'Khufra', aliases: ['Khufra'], role: 'Tank', lane: 'Roam', clue: 'Gaya bertarungnya berkaitan dengan initiator dan crowd control; kenali kemampuan bernama "Tyrant\'s Revenge".' },
  { name: 'Kimmy', aliases: ['Kimmy'], role: 'Mage/Marksman', lane: 'Mid Lane/Gold Lane', clue: 'Gaya bertarungnya berkaitan dengan damage dan magic damage; kenali kemampuan bernama "Anti-Grav Thruster".' },
  { name: 'Lapu-Lapu', aliases: ['Lapu-Lapu'], role: 'Fighter', lane: 'Exp Lane', clue: 'Gaya bertarungnya berkaitan dengan chase dan burst; kenali kemampuan bernama "Justice Blades".' },
  { name: 'Leomord', aliases: ['Leomord'], role: 'Fighter', lane: 'Jungle', clue: 'Gaya bertarungnya berkaitan dengan chase dan burst; kenali kemampuan bernama "Momentum".' },
  { name: 'Ling', aliases: ['Ling'], role: 'Assassin', lane: 'Jungle', clue: 'Gaya bertarungnya berkaitan dengan chase dan burst; kenali kemampuan bernama "Finch Poise".' },
  { name: 'Lolita', aliases: ['Lolita'], role: 'Tank/Support', lane: 'Roam', clue: 'Gaya bertarungnya berkaitan dengan guard dan crowd control; kenali kemampuan bernama "Power Charge".' },
  { name: 'Lukas', aliases: ['Lukas'], role: 'Fighter', lane: 'Exp Lane/Jungle', clue: 'Gaya bertarungnya berkaitan dengan regen dan damage; kenali kemampuan bernama "Flash Combo".' },
  { name: 'Lunox', aliases: ['Lunox'], role: 'Mage', lane: 'Mid Lane', clue: 'Gaya bertarungnya berkaitan dengan burst dan damage; kenali kemampuan bernama "Starlight Pulse".' },
  { name: 'Luo Yi', aliases: ['Luo Yi'], role: 'Mage', lane: 'Mid Lane', clue: 'Gaya bertarungnya berkaitan dengan support dan crowd control; kenali kemampuan bernama "Dispersion".' },
  { name: 'Lylia', aliases: ['Lylia'], role: 'Mage', lane: 'Mid Lane', clue: 'Gaya bertarungnya berkaitan dengan push dan damage; kenali kemampuan bernama "Magic Shockwave".' },
  { name: 'Marcel', aliases: ['Marcel'], role: 'Support', lane: 'Roam', clue: 'Gaya bertarungnya berkaitan dengan crowd control dan support; kenali kemampuan bernama "Framed Moment".' },
  { name: 'Martis', aliases: ['Martis'], role: 'Fighter', lane: 'Jungle/Exp Lane', clue: 'Gaya bertarungnya berkaitan dengan finisher dan charge; kenali kemampuan bernama "Asura Aura".' },
  { name: 'Masha', aliases: ['Masha'], role: 'Tank/Fighter', lane: 'Exp Lane', clue: 'Gaya bertarungnya berkaitan dengan push dan damage; kenali kemampuan bernama "Wild Power".' },
  { name: 'Mathilda', aliases: ['Mathilda'], role: 'Assassin/Support', lane: 'Roam', clue: 'Gaya bertarungnya berkaitan dengan initiator dan guard; kenali kemampuan bernama "Soul Bloom".' },
  { name: 'Melissa', aliases: ['Melissa'], role: 'Marksman', lane: 'Gold Lane', clue: 'Gaya bertarungnya berkaitan dengan finisher dan damage; kenali kemampuan bernama "Falling!".' },
  { name: 'Minotaur', aliases: ['Minotaur'], role: 'Tank/Support', lane: 'Roam', clue: 'Gaya bertarungnya berkaitan dengan crowd control; kenali kemampuan bernama "Despair Stomp".' },
  { name: 'Minsitthar', aliases: ['Minsitthar'], role: 'Fighter', lane: 'Exp Lane/Roam', clue: 'Gaya bertarungnya berkaitan dengan initiator dan crowd control; kenali kemampuan bernama "Spear of Glory".' },
  { name: 'Moskov', aliases: ['Moskov'], role: 'Marksman', lane: 'Gold Lane', clue: 'Gaya bertarungnya berkaitan dengan finisher dan chase; kenali kemampuan bernama "Abyss Walker".' },
  { name: 'Natalia', aliases: ['Natalia'], role: 'Assassin', lane: 'Jungle/Roam', clue: 'Gaya bertarungnya berkaitan dengan chase dan finisher; kenali kemampuan bernama "Claw Dash".' },
  { name: 'Natan', aliases: ['Natan'], role: 'Marksman', lane: 'Gold Lane', clue: 'Gaya bertarungnya berkaitan dengan burst dan magic damage; kenali kemampuan bernama "Superposition".' },
  { name: 'Nolan', aliases: ['Nolan'], role: 'Assassin', lane: 'Jungle', clue: 'Gaya bertarungnya berkaitan dengan chase dan burst; kenali kemampuan bernama "Expansion".' },
  { name: 'Novaria', aliases: ['Novaria'], role: 'Mage', lane: 'Mid Lane', clue: 'Gaya bertarungnya berkaitan dengan burst dan poke; kenali kemampuan bernama "Astral Meteor".' },
  { name: 'Obsidia', aliases: ['Obsidia'], role: 'Marksman', lane: 'Gold Lane', clue: 'Gaya bertarungnya berkaitan dengan finisher dan damage; kenali kemampuan bernama "Abyssal Bone Needle".' },
  { name: 'Odette', aliases: ['Odette'], role: 'Mage', lane: 'Mid Lane', clue: 'Gaya bertarungnya berkaitan dengan burst dan poke; kenali kemampuan bernama "Avian Authority".' },
  { name: 'Paquito', aliases: ['Paquito'], role: 'Fighter/Assassin', lane: 'Exp Lane', clue: 'Gaya bertarungnya berkaitan dengan chase dan damage; kenali kemampuan bernama "Heavy Left Punch".' },
  { name: 'Pharsa', aliases: ['Pharsa'], role: 'Mage', lane: 'Mid Lane', clue: 'Gaya bertarungnya berkaitan dengan burst dan poke; kenali kemampuan bernama "Curse of Crow".' },
  { name: 'Phoveus', aliases: ['Phoveus'], role: 'Fighter', lane: 'Exp Lane', clue: 'Gaya bertarungnya berkaitan dengan regen dan damage; kenali kemampuan bernama "Demonic Impact".' },
  { name: 'Popol and Kupa', aliases: ['Popol and Kupa'], role: 'Marksman', lane: 'Jungle/Gold Lane', clue: 'Gaya bertarungnya berkaitan dengan push dan burst; kenali kemampuan bernama "Bite \'em, Kupa!".' },
  { name: 'Rafaela', aliases: ['Rafaela'], role: 'Support', lane: 'Roam', clue: 'Gaya bertarungnya berkaitan dengan regen dan guard; kenali kemampuan bernama "Light of Retribution".' },
  { name: 'Roger', aliases: ['Roger'], role: 'Fighter/Marksman', lane: 'Jungle', clue: 'Gaya bertarungnya berkaitan dengan finisher dan burst; kenali kemampuan bernama "Open Fire".' },
  { name: 'Ruby', aliases: ['Ruby'], role: 'Fighter', lane: 'Exp Lane', clue: 'Gaya bertarungnya berkaitan dengan crowd control dan regen; kenali kemampuan bernama "Be Good!".' },
  { name: 'Selena', aliases: ['Selena'], role: 'Assassin/Mage', lane: 'Mid Lane/Roam', clue: 'Gaya bertarungnya berkaitan dengan initiator dan finisher; kenali kemampuan bernama "Abyssal Trap".' },
  { name: 'Silvanna', aliases: ['Silvanna'], role: 'Fighter', lane: 'Exp Lane', clue: 'Gaya bertarungnya berkaitan dengan initiator dan magic damage; kenali kemampuan bernama "Cometic Lance".' },
  { name: 'Sora', aliases: ['Sora'], role: 'Fighter/Assassin', lane: 'Exp Lane', clue: 'Gaya bertarungnya berkaitan dengan charge dan burst; kenali kemampuan bernama "Sundering Strike".' },
  { name: 'Sun', aliases: ['Sun'], role: 'Fighter', lane: 'Exp Lane/Jungle', clue: 'Gaya bertarungnya berkaitan dengan push dan damage; kenali kemampuan bernama "Endless Variety".' },
  { name: 'Suyou', aliases: ['Suyou'], role: 'Fighter/Assassin', lane: 'Jungle', clue: 'Gaya bertarungnya berkaitan dengan chase dan burst; kenali kemampuan bernama "Blade Surge".' },
  { name: 'Terizla', aliases: ['Terizla'], role: 'Tank/Fighter', lane: 'Exp Lane', clue: 'Gaya bertarungnya berkaitan dengan burst dan crowd control; kenali kemampuan bernama "Revenge Strike".' },
  { name: 'Thamuz', aliases: ['Thamuz'], role: 'Fighter', lane: 'Exp Lane', clue: 'Gaya bertarungnya berkaitan dengan chase dan damage; kenali kemampuan bernama "Molten Scythes".' },
  { name: 'Uranus', aliases: ['Uranus'], role: 'Tank', lane: 'Exp Lane', clue: 'Gaya bertarungnya berkaitan dengan regen; kenali kemampuan bernama "Ionic Edge".' },
  { name: 'Vale', aliases: ['Vale'], role: 'Mage', lane: 'Mid Lane', clue: 'Gaya bertarungnya berkaitan dengan burst dan crowd control; kenali kemampuan bernama "Wind Blade".' },
  { name: 'Valentina', aliases: ['Valentina'], role: 'Mage', lane: 'Mid Lane', clue: 'Gaya bertarungnya berkaitan dengan burst dan finisher; kenali kemampuan bernama "Shadow Strike".' },
  { name: 'Valir', aliases: ['Valir'], role: 'Mage', lane: 'Mid Lane', clue: 'Gaya bertarungnya berkaitan dengan damage dan guard; kenali kemampuan bernama "Burst Fireball".' },
  { name: 'Vexana', aliases: ['Vexana'], role: 'Mage', lane: 'Mid Lane', clue: 'Gaya bertarungnya berkaitan dengan poke dan control; kenali kemampuan bernama "Deathly Grasp".' },
  { name: 'Wanwan', aliases: ['Wanwan'], role: 'Marksman', lane: 'Gold Lane', clue: 'Gaya bertarungnya berkaitan dengan finisher dan burst; kenali kemampuan bernama "Swallow\'s Path".' },
  { name: 'X.Borg', aliases: ['X.Borg'], role: 'Fighter', lane: 'Exp Lane', clue: 'Gaya bertarungnya berkaitan dengan regen dan burst; kenali kemampuan bernama "Fire Missiles".' },
  { name: 'Xavier', aliases: ['Xavier'], role: 'Mage', lane: 'Mid Lane', clue: 'Gaya bertarungnya berkaitan dengan damage dan guard; kenali kemampuan bernama "Infinite Extension".' },
  { name: 'Yi Sun-shin', aliases: ['Yi Sun-shin'], role: 'Assassin/Marksman', lane: 'Jungle', clue: 'Gaya bertarungnya berkaitan dengan finisher dan chase; kenali kemampuan bernama "Traceless".' },
  { name: 'Yin', aliases: ['Yin'], role: 'Fighter/Assassin', lane: 'Jungle/Exp Lane', clue: 'Gaya bertarungnya berkaitan dengan burst dan control; kenali kemampuan bernama "Charged Punch".' },
  { name: 'Yu Zhong', aliases: ['Yu Zhong'], role: 'Fighter', lane: 'Exp Lane', clue: 'Gaya bertarungnya berkaitan dengan regen dan damage; kenali kemampuan bernama "Dragon Tail".' },
  { name: 'Yve', aliases: ['Yve'], role: 'Mage', lane: 'Mid Lane', clue: 'Gaya bertarungnya berkaitan dengan burst dan poke; kenali kemampuan bernama "Void Blast".' },
  { name: 'Zetian', aliases: ['Zetian'], role: 'Mage', lane: 'Mid Lane', clue: 'Gaya bertarungnya berkaitan dengan damage dan crowd control; kenali kemampuan bernama "Phoenix Strike".' },
  { name: 'Zhask', aliases: ['Zhask'], role: 'Mage', lane: 'Mid Lane', clue: 'Gaya bertarungnya berkaitan dengan chase dan damage; kenali kemampuan bernama "Nightmaric Spawn".' },
  { name: 'Zhuxin', aliases: ['Zhuxin'], role: 'Mage', lane: 'Mid Lane', clue: 'Gaya bertarungnya berkaitan dengan damage dan crowd control; kenali kemampuan bernama "Fluttering Grace".' },
  { name: 'Zilong', aliases: ['Zilong'], role: 'Fighter/Assassin', lane: 'Exp Lane', clue: 'Gaya bertarungnya berkaitan dengan chase dan damage; kenali kemampuan bernama "Spear Flip".' }
];

function normalizeHeroAnswer(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function getHeroMention(msg, sender) {
  return (msg.key && msg.key.participant) || (sender ? `${sender}@s.whatsapp.net` : '');
}

function normalizePersonName(value) {
  return String(value || '').toLowerCase().normalize('NFKD')
    .replace(/[\\u0300-\\u036f]/g, '').replace(/[^a-z0-9]/g, '');
}

function resolveAiGroupTarget(targetText, msg, participants, groupContext, botJids = []) {
  const direct = getTargetJids(msg, [], participants);
  const normalizedBotIds = new Set(botJids.filter(Boolean).map((v) => String(v).split('@')[0].split(':')[0]));
  if (direct.length) {
    const directJid = direct[0];
    const directId = String(directJid).split('@')[0].split(':')[0];
    if (normalizedBotIds.has(directId)) {
      // Balasan ke pesan AI bukan target moderasi; lanjutkan pencarian berdasarkan nama.
    } else {
    const participant = participants.find((p) => p && [p.id, p.lid, p.phoneNumber, p.jid]
      .some((v) => v && String(v).split('@')[0].split(':')[0] === String(directJid).split('@')[0].split(':')[0]));
    if (participant) return participant;
    }
  }

  const wanted = normalizePersonName(targetText);
  if (!wanted) return null;
  const recent = (groupContext || []).filter((item) => normalizePersonName(item.name) === wanted);
  const identities = [...new Map(recent.map((item) => [item.number || item.jid, item])).values()];
  if (identities.length !== 1) return null;
  const match = identities[0];
  return participants.find((p) => p && [p.id, p.lid, p.phoneNumber, p.jid]
    .some((v) => {
      if (!v) return false;
      const raw = String(v);
      return (match.jid && raw.split('@')[0].split(':')[0] === String(match.jid).split('@')[0].split(':')[0]) ||
        (match.number && (jidToNumber(raw) === match.number || normalizeNumber(raw) === match.number));
    })) || null;
}

async function runOwnerAiAction({ prompt, sock, msg, jid, isOwner, isGroup, groupMeta, groupContext, reply }) {
  if (!isOwner) return false;
  const match = String(prompt || '').trim().match(/^(?:tolong\\s+)?(mute|bisukan|unmute|buka\\s+mute|kick|keluarkan)\\s+(.+?)(?:\\s+(\\d{1,3})(m|h|d))?$/i);
  if (!match) return false;
  if (!isGroup) {
    await reply('Perintah moderasi lewat AI hanya bisa dipakai di grup.');
    return true;
  }

  const action = match[1].toLowerCase();
  const targetText = match[2].replace(/^@/, '').trim();
  const durationAmount = Number(match[3] || 10);
  const durationUnit = (match[4] || 'm').toLowerCase();
  const ms = durationAmount * (durationUnit === 'm' ? 60_000 : durationUnit === 'h' ? 3_600_000 : 86_400_000);
  if (['mute', 'bisukan'].includes(action) && (!Number.isSafeInteger(durationAmount) || durationAmount < 1 || ms > 86_400_000)) {
    await reply('Durasi mute maksimal 24 jam. Contoh: .ai mute zen 10m');
    return true;
  }

  const participants = groupMeta && groupMeta.participants || [];
  const target = resolveAiGroupTarget(targetText, msg, participants, groupContext, [sock.user && sock.user.id, sock.user && sock.user.lid]);
  if (!target) {
    await reply('Aku belum bisa memastikan orang yang dimaksud. Tag orangnya langsung atau gunakan nama yang pernah muncul di chat grup.');
    return true;
  }
  const targetJid = target.id || target.jid || target.lid;
  const replyMention = (text) => sock.sendMessage(jid, { text, mentions: [targetJid] }, { quoted: msg });
  const number = normalizeNumber(target.phoneNumber) || jidToNumber(targetJid) || normalizeNumber(targetJid);
  if (!targetJid || !number) {
    await reply('Nomor WhatsApp target tidak tersedia, jadi perintah tidak dijalankan.');
    return true;
  }
  const botJid = sock.user && sock.user.id;
  const isBot = [botJid, sock.user && sock.user.lid].some((v) =>
    v && String(v).split('@')[0].split(':')[0] === String(targetJid).split('@')[0].split(':')[0]);
  const targetAdmin = target.admin === 'admin' || target.admin === 'superadmin';
  if (isBot || config.owners.includes(number) || targetAdmin) {
    await reply('Target itu bot, owner, atau admin grup. Aku tidak akan menjalankan tindakan tersebut.');
    return true;
  }

  if (['kick', 'keluarkan'].includes(action)) {
    const botAdmin = isParticipantAdmin(participants, botJid, jidToNumber(botJid)) ||
      isParticipantAdmin(participants, sock.user && sock.user.lid, '');
    if (!botAdmin) {
      await reply('Bot harus menjadi admin grup dulu untuk mengeluarkan anggota.');
      return true;
    }
    await sock.groupParticipantsUpdate(jid, [targetJid], 'remove');
    await replyMention(`Sudah, @${number} dikeluarkan dari grup.`);
    return true;
  }

  if (['unmute', 'buka mute'].includes(action)) {
    const changed = db.clearGroupMute(jid, number);
    if (changed) await replyMention(`Mute @${number} sudah dibuka.`);
    else await reply('Orang itu tidak sedang di-mute.');
    return true;
  }

  const botAdmin = isParticipantAdmin(participants, botJid, jidToNumber(botJid)) ||
    isParticipantAdmin(participants, sock.user && sock.user.lid, '');
  if (!botAdmin) {
    await reply('Bot harus menjadi admin grup agar bisa menghapus pesan anggota yang di-mute.');
    return true;
  }
  db.setGroupMute(jid, number, Date.now() + ms);
  const unit = durationUnit === 'm' ? 'menit' : durationUnit === 'h' ? 'jam' : 'hari';
  await replyMention(`Sip, @${number} di-mute selama ${durationAmount} ${unit}.`);
  return true;
}

module.exports = {
  s: {
    category: 'hiburan',
    owner: false,
    desc: (p) => `Buat stiker dari gambar/video/stiker → ${p}s [teks]`,
    async run({ sock, msg, jid, args, reply }) {
      const media = getMediaTarget(msg);
      if (!media) {
        return reply(`Kirim atau reply gambar/video/stiker dengan caption ${config.prefix}s [teks opsional]`);
      }
      try {
        const buffer = await downloadMediaMessage(media.target, 'buffer', {}, { logger: log, reuploadRequest: sock.updateMediaMessage });
        if (!buffer || !buffer.length) return reply('❌ Gagal mengunduh media.');
        if (buffer.length > 10 * 1024 * 1024) return reply('❌ Ukuran media terlalu besar (maksimal 10 MB).');
        const overlayText = args.join(' ').trim();
        let webp;
        if (media.type === 'image') {
          if (overlayText) {
            webp = await overlayTextOnImage(buffer, overlayText);
          } else {
            webp = await sharp(buffer)
              .resize(512, 512, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
              .webp({ quality: 85 })
              .toBuffer();
          }
        } else {
          if (!ffmpegPath) return reply('❌ Binary ffmpeg tidak tersedia.');
          webp = await videoToWebp(buffer);
        }
        await sock.sendMessage(jid, { sticker: webp }, { quoted: msg });
      } catch (e) {
        log.error('Sticker error:', e && e.message);
        return reply('❌ Gagal membuat stiker. Pastikan gambar/video valid (video maks 7 detik).');
      }
    },
  },

  brat: {
    category: 'hiburan',
    owner: false,
    desc: (p) => `Buat stiker Brat huruf besar → ${p}brat teks`,
    async run(ctx) { return sendBratSticker({ ...ctx, size: 'big' }); },
  },

  bratb: {
    category: 'hiburan',
    owner: false,
    desc: (p) => `Buat stiker Brat huruf besar → ${p}bratb teks`,
    async run(ctx) { return sendBratSticker({ ...ctx, size: 'big' }); },
  },

  bratk: {
    category: 'hiburan',
    owner: false,
    desc: (p) => `Buat stiker Brat huruf kecil → ${p}bratk teks`,
    async run(ctx) { return sendBratSticker({ ...ctx, size: 'small' }); },
  },

  quote: {
    category: 'hiburan',
    owner: false,
    desc: 'Kata-kata bijak random',
    async run({ reply }) {
      try {
        const data = await fetchJson('https://dummyjson.com/quotes/random');
        const translated = await askAi(`Terjemahkan kutipan berikut ke bahasa Indonesia yang alami dan mudah dipahami. Pertahankan maknanya, jangan tambahkan penjelasan atau kutipan baru. Keluarkan hanya hasil terjemahan:\n${data.quote}`);
        return reply(`💬 _"${translated}"_\n\n— *${data.author}*\n\n_(diterjemahkan ke bahasa Indonesia)_`);
      } catch (e) {
        log.error('Quote error:', e && e.message);
        return reply('❌ Gagal mengambil quote dari server. Coba lagi sebentar.');
      }
    },
  },

  fact: {
    category: 'hiburan',
    owner: false,
    desc: 'Fakta unik random',
    async run({ reply }) {
      try {
        const data = await fetchJson('https://uselessfacts.jsph.pl/api/v2/facts/random?language=en');
        const translated = await askAi(`Terjemahkan fakta berikut ke bahasa Indonesia yang alami dan mudah dipahami. Pertahankan angka, nama, dan makna faktanya. Jangan menambah informasi. Keluarkan hanya hasil terjemahan:\n${data.text}`);
        return reply(`🧠 *Fakta Unik*\n\n${translated}`);
      } catch (e) {
        log.error('Fact error:', e && e.message);
        return reply('❌ Gagal mengambil fakta dari server. Coba lagi sebentar.');
      }
    },
  },

  jokes: {
    category: 'hiburan',
    owner: false,
    desc: 'Lelucon random',
    async run({ reply }) {
      try {
        try {
          const idJoke = await fetchJson('https://candaan-api.vercel.app/api/text/random', {}, 8000);
          if (idJoke && idJoke.data) return reply(`😂 *Jokes*\n\n${idJoke.data}`);
        } catch { }
        const data = await fetchJson('https://v2.jokeapi.dev/joke/Any?safe-mode');
        const txt = data.type === 'twopart' ? `${data.setup}\n\n${data.delivery}` : data.joke;
        return reply(`😂 *Jokes*\n\n${txt}`);
      } catch (e) {
        log.error('Jokes error:', e && e.message);
        return reply('❌ Gagal mengambil lelucon dari server. Coba lagi sebentar.');
      }
    },
  },

  ai: {
    category: 'hiburan',
    owner: false,
    desc: (p) => `Tanya AI → ${p}ai pertanyaan`,
    async run({ args, reply, sock, jid, sender, userKey, isOwner, isGroup, msg, groupMeta, groupContext }) {
      const prompt = args.join(' ').trim();
      if (!prompt) return reply(`Format: ${config.prefix}ai <pertanyaan>`);
      let actionGroupMeta = groupMeta;
      if (isOwner && isGroup && !actionGroupMeta) {
        try { actionGroupMeta = await sock.groupMetadata(jid); }
        catch (e) { log.warn('Gagal mengambil metadata untuk perintah AI owner:', e && e.message); }
      }
      if (await runOwnerAiAction({ prompt, sock, msg, jid, isOwner, isGroup, groupMeta: actionGroupMeta, groupContext, reply })) return;
      const quotaDate = new Date().toISOString().slice(0, 10);
      const quotaExempt = isOwner || db.hasAccess(sender);
      let quotaReservation = null;
      if (!quotaExempt) {
        if (!userKey) return reply('⚠️ Identitas akun belum siap. Coba kirim pesan lagi lalu ulangi perintah .ai.');
        quotaReservation = db.consumeDailyAiQuota(userKey, 20, quotaDate);
        if (!quotaReservation.allowed) {
          return reply('⛔ Kuota .ai hari ini habis (20/20). Coba lagi setelah reset harian.');
        }
      }
      let authority = isOwner ? 'owner' : 'public';
      if (isGroup && !isOwner) {
        try {
          const meta = await sock.groupMetadata(jid);
          if (isParticipantAdmin(meta.participants, msg && msg.key && msg.key.participant, sender)) {
            authority = 'admin';
          }
        } catch (e) {
          log.warn('Gagal menentukan peran admin untuk command AI:', e && e.message);
        }
      }
      try {
        const answer = await aiService.ask({
          text: prompt,
          jid: isGroup ? `${jid}:${sender}` : jid,
          config,
          db,
          authority,
          trigger: 'command',
        });
        const quotaNote = quotaReservation
          ? '\\n\\n📊 Sisa kuota AI hari ini: ' + quotaReservation.remaining + '/20'
          : '';
        return reply(answer.slice(0, 3500) + quotaNote);
      } catch (e) {
        if (quotaReservation) db.refundDailyAiQuota(userKey, quotaDate);
        log.error('AI command error:', e && e.message);
        return reply('⚠️ AI sedang mengalami kendala. Kuota tidak terpotong, coba lagi sebentar ya.');
      }
    },
  },

  play: {
    category: 'hiburan',
    owner: false,
    desc: (p) => `Cari lagu di YouTube → ${p}play judul lagu`,

    async run({ sock, msg, jid, sender, args, pendingPlay, reply }) {
      const asDocument = args.some((arg) => ['-d', '--doc'].includes(String(arg).toLowerCase()));
      const query = args.filter((arg) => !['-d', '--doc'].includes(String(arg).toLowerCase())).join(' ').trim();
      if (!query) return reply(`Format: ${config.prefix}play <judul lagu / artis> [-d|--doc]`);

      try {
        const videos = await searchYouTubeVideos(query, 5);
        if (!videos.length) {
          return reply(`🔎 Pencarian YouTube untuk *${query}* belum memberikan hasil. Coba tambahkan nama penyanyi atau judul yang lebih lengkap.`);
        }

        const lines = videos.map((video, index) =>
          `${index + 1}. *${video.title}*\n   Kanal: ${video.artist}\n   Durasi: ${video.duration}\n   ${video.url}`
        ).join('\n\n');

        const sent = await reply(
          `🎵 *HASIL PENCARIAN YOUTUBE*\n\n${lines}\n\nBalas pesan ini dengan angka *1–${videos.length}* untuk memilih lagu. Bot akan mengirim audio jika tersedia dari sumber yang mengizinkan unduhan.\n\n_Pilihan berlaku 5 menit._`
        );

        pendingPlay.set(`${jid}:${sender}`, {
          videos,
          messageId: sent && sent.key && sent.key.id,
          expiresAt: Date.now() + 5 * 60_000,
          asDocument,
        });
      } catch (e) {
        log.error('YouTube search error:', e && e.message);
        return reply('⚠️ Pencarian lagu sedang mengalami gangguan. Coba ulang beberapa saat lagi.');
      }
    },

    async handleSelection({ sock, msg, jid, sender, pendingPlay, reply }) {
      const key = `${jid}:${sender}`;
      const pending = pendingPlay.get(key);
      if (!pending) return false;

      if (Date.now() > pending.expiresAt) {
        pendingPlay.delete(key);
        return false;
      }

      const contextInfo = getMessageContextInfo(msg);
      const quotedId = contextInfo && contextInfo.stanzaId;
      const text = msg.message && msg.message.extendedTextMessage &&
        msg.message.extendedTextMessage.text
        ? msg.message.extendedTextMessage.text.trim() : '';

      if (!quotedId || quotedId !== pending.messageId || !/^[1-5]$/.test(text)) return false;
      const number = Number(text);
      if (number < 1 || number > pending.videos.length) return false;

      pendingPlay.delete(key);
      const video = pending.videos[number - 1];

      try {
        await reply(`⏳ Memproses pilihan *${video.title}* dari YouTube...`);
        let track = null;
        const providers = [
          ['Internet Archive', findOpenLicensedArchiveTrack],
          ['Wikimedia Commons', findOpenLicensedCommonsTrack],
        ];
        for (const [, searchProvider] of providers) {
          try {
            track = await searchProvider(video);
            if (track) break;
          } catch (providerError) {
            log.warn('MP3 provider search failed:', providerError && providerError.message);
          }
        }
        if (!track) {
          await reply(
            `🎧 File MP3 berlisensi terbuka dengan judul yang cocok belum ditemukan.\n\nLagu tetap bisa didengarkan melalui YouTube:\n${video.url}`
          );
          return true;
        }

        let tempAudioPath = null;
        try {
          const audio = await fetchBuffer(track.url, 60000, MAX_PLAY_AUDIO_BYTES);
          if (!audio || audio.length < 1000) throw new Error('File MP3 kosong atau tidak valid.');
          if (audio.length > MAX_PLAY_AUDIO_BYTES) throw new Error('Ukuran MP3 melebihi batas 20 MB.');

          tempAudioPath = path.join(os.tmpdir(), 'zen-play-' + crypto.randomBytes(10).toString('hex') + '.mp3');
          await fs.promises.writeFile(tempAudioPath, audio, { flag: 'wx' });
          const durationSeconds = await getAudioDurationSeconds(tempAudioPath);
          if (durationSeconds > MAX_PLAY_AUDIO_SECONDS) {
            throw new Error('Durasi audio terlalu panjang (maksimal 15 menit).');
          }

          const fileName = String(track.title || video.title || 'audio').replace(/[^\w\s-]/g, '').trim().slice(0, 80) || 'audio';
          const sourceLink = track.sourceLink || (track.id
            ? 'https://archive.org/details/' + track.id
            : track.url);
          await reply('🎵 *' + track.title + '*\n👤 ' + (track.artist || 'Artis tidak tercantum') + '\n📅 ' + (track.year || 'Tahun tidak tercantum') + '\n📜 Lisensi: ' + track.licenseurl + '\n🔗 Sumber: ' + sourceLink);
          if (pending.asDocument) {
            await sock.sendMessage(jid, { document: audio, mimetype: 'audio/mpeg', fileName: fileName + '.mp3' }, { quoted: msg });
          } else {
            await sock.sendMessage(jid, { audio, mimetype: 'audio/mpeg', fileName: fileName + '.mp3', ptt: false }, { quoted: msg });
          }
        } finally {
          if (tempAudioPath) {
            try { await fs.promises.unlink(tempAudioPath); }
            catch (cleanupError) {
              if (cleanupError.code !== 'ENOENT') log.warn('Gagal menghapus MP3 sementara:', cleanupError.message);
            }
          }
        }
      } catch (e) {
        const errorMessage = String(e && e.message || '');
        log.error('Play selection error:', errorMessage);
        let userMessage = 'Audio gagal diunduh atau dikirim. Coba lagi beberapa saat.';
        if (/Ukuran file terlalu besar|melebihi batas 20 MB/i.test(errorMessage)) {
          userMessage = 'Ukuran audio terlalu besar. Batas pengiriman adalah 20 MB.';
        } else if (/Durasi audio terlalu panjang/i.test(errorMessage)) {
          userMessage = 'Durasi audio melebihi batas 15 menit, jadi tidak dikirim.';
        } else if (/Durasi MP3 tidak dapat diverifikasi|tidak valid|kosong/i.test(errorMessage)) {
          userMessage = 'File audio tidak valid atau durasinya tidak bisa diperiksa. Coba pilih lagu lain.';
        }
        await reply(`⚠️ ${userMessage}\nKamu tetap bisa memutarnya melalui YouTube:\n${video.url}`);
      }
      return true;
    },
  },

  pin: {
    category: 'hiburan',
    owner: false,
    desc: (p) => `Cari gambar Pinterest → ${p}pin kata kunci`,
    async run({ sock, msg, jid, args, reply }) {
      const query = args.join(' ').trim();
      if (!query) return reply(`Format: ${config.prefix}pin <kata kunci>`);
      try {
        const searchUrl = `https://www.bing.com/images/async?q=${encodeURIComponent(query + ' pinterest')}&first=1&count=35`;
        const html = (await requestBuffer(searchUrl, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
            'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
          },
        }, 12_000)).toString('utf8');

        const items = [...html.matchAll(/purl&quot;:&quot;([^&]+?)&quot;.*?murl&quot;:&quot;(https?:\/\/[^&]+?)&quot;/g)]
          .map((m) => ({ purl: m[1], murl: m[2] }));

        const pinOnly = items
          .filter((x) => x.murl.includes('pinimg.com') && !x.murl.includes('/videos/thumbnails/'))
          .map((x) => x.murl);
        const pinPage = items
          .filter((x) => x.purl.includes('pinterest.') && !x.murl.includes('/videos/thumbnails/'))
          .map((x) => x.murl);
        const pool = [...new Set(pinOnly.length ? pinOnly : pinPage)];
        if (!pool.length) return reply(`❌ Gambar Pinterest untuk "${query}" tidak ditemukan.`);

        const top = pool.slice(0, 6);
        const startIdx = Math.floor(Math.random() * top.length);
        let imgBuf = null;
        for (let i = 0; i < Math.min(3, top.length); i++) {
          const url = top[(startIdx + i) % top.length];
          try {
            imgBuf = await fetchBuffer(url, 15_000);
            if (imgBuf && imgBuf.length > 1000) break;
          } catch { }
        }
        if (!imgBuf) return reply('❌ Gagal mengunduh gambar Pinterest.');

        await sock.sendMessage(jid, {
          image: imgBuf,
          caption: `📌 *Pinterest:* ${query}`,
        }, { quoted: msg });
      } catch (e) {
        log.error('Pin error:', e && e.message);
        return reply('❌ Gagal mencari gambar Pinterest. Coba lagi sebentar.');
      }
    },
  },

  tebakhero: {
    category: 'hiburan',
    owner: false,
    desc: (p) => `Mulai tebak hero Mobile Legends → ${p}tebakhero`,
    async run({ sock, jid, isGroup, reply }) {
      if (!isGroup) return reply('🎮 Fitur tebak hero hanya bisa dimainkan di grup WhatsApp.');
      const current = activeHeroGames.get(jid);
      if (current && Date.now() < current.expiresAt) {
        return reply('🎮 Masih ada ronde yang berjalan! Silakan tebak hero yang sedang ditampilkan atau ketik .nyerah.');
      }
      const hero = HERO_QUESTIONS[Math.floor(Math.random() * HERO_QUESTIONS.length)];
      const game = { hero, expiresAt: Date.now() + 30_000, timer: null, promptMessageId: null };
      game.timer = setTimeout(async () => {
        if (activeHeroGames.get(jid) !== game) return;
        activeHeroGames.delete(jid);
        try {
          await sock.sendMessage(jid, {
            text: `⏰ Waktu habis! Jawabannya adalah *${hero.name.trim()}*. Ketik *.tebakhero* untuk ronde baru.`,
          });
        } catch (e) {
          log.warn('Tebak hero timeout gagal mengirim pesan:', e && e.message);
        }
      }, 30_000);
      if (game.timer.unref) game.timer.unref();
      activeHeroGames.set(jid, game);
      const sentQuestion = await reply(
        `🎮 *TEBAK HERO MOBILE LEGENDS!*\n\n` +
        `❓ Siapakah hero ini?\n\n` +
        `💡 Petunjuk: ${hero.clue}\n\n` +
        `⏳ Waktu: *30 detik*\n` +
        `🏆 Jawaban benar: *+10 poin*\n\n` +
        `Balas pesan soal ini dengan nama heronya untuk menjawab!\nKetik *.nyerah* dengan me-reply pesan soal untuk menyerah.`
      );
      game.promptMessageId = sentQuestion && sentQuestion.key && sentQuestion.key.id;
      return sentQuestion;
    },
    async handleAnswer({ sock, msg, jid, sender, text }) {
      if (!jid.endsWith('@g.us') || !text || text.startsWith(config.prefix)) return false;
      const game = activeHeroGames.get(jid);
      if (!game) return false;
      const contextInfo = getMessageContextInfo(msg);
      const quotedId = contextInfo && contextInfo.stanzaId;
      if (!quotedId || !game.promptMessageId || quotedId !== game.promptMessageId) return false;
      if (Date.now() >= game.expiresAt) {
        activeHeroGames.delete(jid);
        await sock.sendMessage(jid, { text: `⏰ Waktu habis! Jawabannya adalah *${game.hero.name.trim()}*. Ketik *.tebakhero* untuk ronde baru.` }, { quoted: msg });
        return true;
      }
      const guess = normalizeHeroAnswer(text);
      if (!game.hero.aliases.some((alias) => normalizeHeroAnswer(alias) === guess)) {
        const wrongName = (msg.pushName || '').trim().slice(0, 60);
        const beforePenalty = db.getGameScore(jid, sender).points;
        const afterPenalty = db.deductGamePoints(jid, sender, wrongName, 5);
        await sock.sendMessage(jid, {
          text: `❌ Jawaban belum tepat, @${sender.split('@')[0]}!\n⭐ Poin: ${beforePenalty} → *${afterPenalty.points}* (*-5 poin*)\n\nCoba tebak lagi sebelum waktunya habis!`,
          mentions: [sender],
        }, { quoted: msg });
        return true;
      }
      activeHeroGames.delete(jid);
      if (game.timer) clearTimeout(game.timer);
      const name = (msg.pushName || '').trim().slice(0, 60);
      const score = db.addGamePoints(jid, sender, name, 10);
      const mention = getHeroMention(msg, sender);
      const mentions = mention ? [mention] : [];
      await sock.sendMessage(jid, {
        text: `🎉 BENAR! Jawabannya *${game.hero.name.trim()}*!\n\n@${sender} mendapatkan *+10 poin*!\n⭐ Total poin: *${score.points}*\n🏆 Total kemenangan: *${score.wins}*\n\nKetik *.tebakhero* untuk lanjut bermain!`,
        mentions,
      }, { quoted: msg });
      return true;
    },
  },

  nyerah: {
    category: 'hiburan',
    owner: false,
    desc: 'Menyerah pada ronde tebak hero (reply soal)',
    async run({ msg, jid, isGroup, reply }) {
      if (!isGroup) return reply('Perintah ini hanya bisa digunakan di grup.');
      const game = activeHeroGames.get(jid);
      if (!game) return reply('Tidak ada ronde tebak hero yang sedang berjalan.');
      const contextInfo = getMessageContextInfo(msg);
      const quotedId = contextInfo && contextInfo.stanzaId;
      if (!quotedId || !game.promptMessageId || quotedId !== game.promptMessageId) {
        return reply('Balas pesan soal *tebak hero* yang sedang aktif dengan perintah *.nyerah* ya.');
      }
      activeHeroGames.delete(jid);
      if (game.timer) clearTimeout(game.timer);
      return reply(`🏳️ Ronde selesai! Jawabannya adalah *${game.hero.name.trim()}*.\nKetik *.tebakhero* untuk bermain lagi.`);
    },
  },

  skortebak: {
    category: 'hiburan',
    owner: false,
    desc: 'Lihat poin tebak hero milikmu',
    async run({ jid, isGroup, sender, reply }) {
      if (!isGroup) return reply('🎮 Skor tebak hero hanya tersedia di grup.');
      const score = db.getGameScore(jid, sender);
      return reply(`🏆 *SKOR TEBAK HERO*\n\nPoin kamu: *${score.points}*\nMenang: *${score.wins} ronde*\n\nKetik *.ranktebak* untuk melihat peringkat grup.`);
    },
  },

  ranktebak: {
    category: 'hiburan',
    owner: false,
    desc: 'Lihat peringkat poin tebak hero grup',
    async run({ jid, isGroup, reply }) {
      if (!isGroup) return reply('🎮 Peringkat tebak hero hanya tersedia di grup.');
      const rows = db.getGameLeaderboard(jid, 10);
      if (!rows.length) return reply('🏆 Belum ada skor. Jadilah yang pertama bermain dengan mengetik *.tebakhero*!');
      const lines = rows.map((row, index) => `${index + 1}. ${row.name || row.number} — *${row.points} poin* (${row.wins} menang)`);
      return reply(`🏆 *RANKING TEBAK HERO*\n\n${lines.join('\n')}\n\nMain dan kumpulkan poin untuk naik peringkat!`);
    },
  },

};
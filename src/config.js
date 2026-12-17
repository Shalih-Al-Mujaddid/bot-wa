'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const { normalizeNumber } = require('./utils');

const list = (s) => String(s || '').split(',').map((x) => normalizeNumber(x)).filter(Boolean);
const int = (v, d) => (Number.isFinite(parseInt(v, 10)) ? parseInt(v, 10) : d);

module.exports = {
  owners: list(process.env.OWNER_NUMBERS),
  prefix: process.env.PREFIX || '.',
  botName: process.env.BOT_NAME || 'sitampanzen',
  timezone: process.env.TIMEZONE || 'Asia/Jakarta',
  pairingNumber: normalizeNumber(process.env.PAIRING_NUMBER || ''),
  denyReply: String(process.env.DENY_REPLY).toLowerCase() === 'true',
  rateLimit: {
    max: int(process.env.RATE_LIMIT_MAX, 5),
    windowMs: int(process.env.RATE_LIMIT_WINDOW_SEC, 10) * 1000,
  },
  dataDir: path.resolve(__dirname, '..', process.env.DATA_DIR || './data'),
  server: {
    enabled: String(process.env.WEB_SERVER_ENABLED || 'true').toLowerCase() !== 'false',
    host: process.env.HOST || process.env.ADMIN_API_HOST || '0.0.0.0',
    port: int(process.env.PORT || process.env.ADMIN_API_PORT, 3030),
  },
  api: {
    enabled: String(process.env.ADMIN_API_ENABLED).toLowerCase() === 'true',
    host: process.env.ADMIN_API_HOST || process.env.HOST || '0.0.0.0',
    port: int(process.env.PORT || process.env.ADMIN_API_PORT, 3030),
    token: process.env.ADMIN_API_TOKEN || '',
  },
  ai: {
    provider: (process.env.AI_PROVIDER || 'gemini').toLowerCase(),
    apiKey: process.env.AI_API_KEY || '',
    model: process.env.AI_MODEL && process.env.AI_MODEL !== 'gemini-2.5-flash'
      ? process.env.AI_MODEL
      : 'gemini-3.5-flash-lite',
    baseUrl: process.env.AI_BASE_URL || '',
    openaiApiKey: process.env.OPENAI_API_KEY || '',
    openaiModel: process.env.OPENAI_MODEL || 'gpt-4o-mini',
    groqApiKey: process.env.GROQ_API_KEY || '',
    groqModel: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile',
  },
};

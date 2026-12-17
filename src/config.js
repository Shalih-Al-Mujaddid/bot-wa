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
  // Mode publik: semua nomor boleh memakai fitur non-owner; perintah owner tetap terkunci.
  publicAccess: String(process.env.PUBLIC_ACCESS || 'false').toLowerCase() === 'true',
  aiQueue: {
    concurrency: Math.max(1, Math.min(5, int(process.env.AI_MAX_CONCURRENT, 2))),
    maxPending: Math.max(5, Math.min(200, int(process.env.AI_MAX_PENDING, 40))),
  },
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
    model: process.env.AI_MODEL || 'gemini-3.5-flash-lite',
    baseUrl: process.env.AI_BASE_URL || '',
    openaiApiKey: process.env.OPENAI_API_KEY || '',
    openaiModel: process.env.OPENAI_MODEL || 'gpt-4o-mini',
    groqApiKey: process.env.GROQ_API_KEY || '',
    groqModel: process.env.GROQ_MODEL || 'openai/gpt-oss-120b',
    mistralApiKey: process.env.MISTRAL_API_KEY || '',
    mistralModel: process.env.MISTRAL_MODEL || 'mistral-small-2603',
    mistralBaseUrl: process.env.MISTRAL_BASE_URL || '',
    deepseekApiKey: process.env.DEEPSEEK_API_KEY || '',
    deepseekModel: process.env.DEEPSEEK_MODEL || 'deepseek-flash',
    deepseekBaseUrl: process.env.DEEPSEEK_BASE_URL || '',
    togetherApiKey: process.env.TOGETHER_API_KEY || '',
    togetherModel: process.env.TOGETHER_MODEL || 'meta-llama/Llama-3.3-70B-Instruct-Turbo',
    togetherBaseUrl: process.env.TOGETHER_BASE_URL || '',
    cerebrasApiKey: process.env.CEREBRAS_API_KEY || '',
    cerebrasModel: process.env.CEREBRAS_MODEL || 'llama-3.3-70b',
    cerebrasBaseUrl: process.env.CEREBRAS_BASE_URL || '',
    openrouterApiKey: process.env.OPENROUTER_API_KEY || '',
    openrouterModel: process.env.OPENROUTER_MODEL || 'openrouter/auto',
    openrouterBaseUrl: process.env.OPENROUTER_BASE_URL || '',
  },
};

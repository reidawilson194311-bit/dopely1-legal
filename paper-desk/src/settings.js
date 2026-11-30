import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// Load .env if there is one. Node reads it itself, so there is no dependency.
try {
  process.loadEnvFile(join(ROOT, '.env'));
} catch {
  /* no .env is fine: every key is optional */
}

/** Settings a Telegram command may change while the desk runs, with their bounds. */
export const TUNABLE = {
  ANALYST_PASS: [0, 100],
  STOP_PCT: [-50, -1],
  TRAIL_PCT: [1, 90],
  GOAL_X: [1, 100000],
  POSITION_PCT: [1, 100],
};

const REQUIRED_NUMBERS = [
  'START_STACK_USD', 'MIN_LIQ_USD', 'MAX_TOP10_PCT', 'ANALYST_PASS', 'POSITION_PCT', 'MAX_OPEN',
  'MAX_LIQ_SHARE', 'SLIPPAGE_BPS', 'STOP_PCT', 'TRAIL_PCT', 'COOLDOWN_STOPS', 'COOLDOWN_MIN', 'GOAL_X',
  'NETWORK_FEE_USD', 'EXTRA_SLIPPAGE_BPS', 'RISK_POLL_SEC', 'FEED_POLL_SEC',
];

export function loadSettings(path = join(ROOT, 'settings.json')) {
  const s = JSON.parse(readFileSync(path, 'utf8'));
  validate(s);
  return s;
}

export function validate(s) {
  for (const k of REQUIRED_NUMBERS) {
    if (typeof s[k] !== 'number' || !Number.isFinite(s[k])) throw new Error(`settings: ${k} must be a number`);
  }
  if (s.STOP_PCT >= 0) throw new Error('settings: STOP_PCT is a loss, so it must be negative (e.g. -7)');
  if (!/^\d\d:\d\d-\d\d:\d\d$/.test(s.NIGHT_WINDOW)) throw new Error('settings: NIGHT_WINDOW must look like 23:45-06:30');
  if (!Array.isArray(s.FEE_BANDS) || !s.FEE_BANDS.length) throw new Error('settings: FEE_BANDS must be a list');
  if (!['auto', 'rpc', 'geckoterminal'].includes(s.HOLDERS_SOURCE)) {
    throw new Error('settings: HOLDERS_SOURCE must be auto, rpc or geckoterminal');
  }
  return s;
}

/** Endpoints and keys come from the environment so settings.json can be shared. */
export function env() {
  return {
    rpcUrl: process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com',
    rpcIsPublic: !process.env.SOLANA_RPC_URL,
    jupiterUrl: (process.env.JUPITER_API_URL || 'https://lite-api.jup.ag/swap/v1').replace(/\/$/, ''),
    jupiterKey: process.env.JUPITER_API_KEY || '',
    telegramToken: process.env.TELEGRAM_BOT_TOKEN || '',
    telegramChatId: process.env.TELEGRAM_CHAT_ID || '',
    dbPath: process.env.DESK_DB || join(ROOT, 'data', 'desk.db'),
  };
}

/** Which holder source a run uses. "auto" means the RPC when you gave one, else GeckoTerminal. */
export function holdersSource(s, e = env()) {
  if (s.HOLDERS_SOURCE !== 'auto') return s.HOLDERS_SOURCE;
  return e.rpcIsPublic ? 'geckoterminal' : 'rpc';
}

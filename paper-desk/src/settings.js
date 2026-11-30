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

/** The three desks and their settings files. */
export const DESKS = {
  meme: { file: 'settings.json', kind: 'meme' },
  crypto: { file: 'settings-crypto.json', kind: 'liquid' },
  stocks: { file: 'settings-stocks.json', kind: 'liquid' },
};

const LIQUID_NUMBERS = [
  'START_STACK_USD', 'ANALYST_PASS', 'POSITION_PCT', 'MAX_OPEN', 'MAX_LIQ_SHARE', 'MIN_TICKET_USD',
  'STOP_PCT', 'TRAIL_PCT', 'MAX_HOLD_MIN', 'COOLDOWN_STOPS', 'COOLDOWN_MIN', 'GOAL_X', 'MIN_HOUR_USD',
  'MIN_PRICE', 'MAX_SPREAD_BPS', 'SPREAD_TIGHT_BPS', 'MAX_BAR_AGE_MIN', 'MOVE_MIN_PCT', 'MOVE_MAX_PCT',
  'MOVE_H1_MAX_PCT', 'FEED_POLL_SEC', 'SCAN_EVERY_SEC', 'RISK_POLL_SEC', 'UNIVERSE_EVERY_MIN', 'NO_ROUTE_WRITE_OFF_MIN',
];
const DESK_NUMBERS = {
  crypto: ['TAKER_FEE_PCT', 'EXTRA_SLIPPAGE_BPS', 'MIN_DAY_USD', 'REPORT_GRACE_MIN'],
  stocks: ['UNIVERSE_TOP', 'ENTRY_AFTER_OPEN_MIN', 'ENTRY_STOP_BEFORE_CLOSE_MIN', 'FLATTEN_BEFORE_CLOSE_MIN'],
};

export function loadSettings(path = join(ROOT, 'settings.json'), desk = 'meme') {
  const s = JSON.parse(readFileSync(path, 'utf8'));
  validate(s, desk);
  return s;
}

/** A desk's settings, from its own file unless a path is given. */
export function deskSettings(desk, path) {
  if (!DESKS[desk]) throw new Error(`unknown desk ${desk}. Desks: ${Object.keys(DESKS).join(', ')}`);
  return loadSettings(path || join(ROOT, DESKS[desk].file), desk);
}

const needNumbers = (s, keys) => {
  for (const k of keys) {
    if (typeof s[k] !== 'number' || !Number.isFinite(s[k])) throw new Error(`settings: ${k} must be a number`);
  }
};

export function validate(s, desk = 'meme') {
  if (desk !== 'meme') {
    needNumbers(s, [...LIQUID_NUMBERS, ...(DESK_NUMBERS[desk] || [])]);
    if (s.STOP_PCT >= 0) throw new Error('settings: STOP_PCT is a loss, so it must be negative (e.g. -1.5)');
    if (desk === 'crypto' && (!Array.isArray(s.SYMBOLS) || !s.SYMBOLS.length)) throw new Error('settings: SYMBOLS must be a list');
    return s;
  }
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
    alpacaKeyId: process.env.ALPACA_API_KEY_ID || '',
    alpacaSecret: process.env.ALPACA_API_SECRET_KEY || '',
    dataDir: process.env.DESK_DIR || join(ROOT, 'data'),
  };
}

/** Each desk keeps its own database. */
export const dbPath = (desk, e = env()) => join(e.dataDir, `${desk}.db`);

/** Which holder source a run uses. "auto" means the RPC when you gave one, else GeckoTerminal. */
export function holdersSource(s, e = env()) {
  if (s.HOLDERS_SOURCE !== 'auto') return s.HOLDERS_SOURCE;
  return e.rpcIsPublic ? 'geckoterminal' : 'rpc';
}

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * Everything the desk does lands here, and every number in a report is read
 * back from here. Nothing is reported from memory.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS nights (
  id INTEGER PRIMARY KEY,
  started_at INTEGER NOT NULL,
  window_start INTEGER NOT NULL,
  window_end INTEGER NOT NULL,
  report_at INTEGER NOT NULL,
  start_stack REAL NOT NULL,
  desk TEXT NOT NULL DEFAULT 'meme',
  holders_source TEXT NOT NULL,
  settings_json TEXT NOT NULL,
  ended_at INTEGER,
  final_stack REAL,
  report TEXT
);
CREATE TABLE IF NOT EXISTS pools (
  night_id INTEGER NOT NULL,
  pool TEXT NOT NULL,
  mint TEXT NOT NULL,
  dex TEXT,
  name TEXT,
  created_at INTEGER,
  seen_at INTEGER NOT NULL,
  PRIMARY KEY (night_id, pool)
);
CREATE TABLE IF NOT EXISTS watch (
  night_id INTEGER NOT NULL,
  mint TEXT NOT NULL,
  symbol TEXT,
  first_seen INTEGER NOT NULL,
  next_check INTEGER NOT NULL,
  checks INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'watching',
  last_seat TEXT,
  last_reason TEXT,
  best_score INTEGER,
  PRIMARY KEY (night_id, mint)
);
CREATE INDEX IF NOT EXISTS watch_due ON watch (night_id, status, next_check);
CREATE TABLE IF NOT EXISTS scores (
  id INTEGER PRIMARY KEY,
  night_id INTEGER NOT NULL,
  at INTEGER NOT NULL,
  mint TEXT NOT NULL,
  symbol TEXT,
  score INTEGER NOT NULL,
  flow INTEGER, turnover INTEGER, move INTEGER, spread INTEGER, window INTEGER, trend INTEGER,
  pass INTEGER NOT NULL,
  weakest TEXT,
  reason TEXT
);
CREATE TABLE IF NOT EXISTS trades (
  id INTEGER PRIMARY KEY,
  night_id INTEGER NOT NULL,
  mint TEXT NOT NULL,
  symbol TEXT,
  pair TEXT,
  score INTEGER,
  weakest TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  opened_at INTEGER NOT NULL,
  ticket_usd REAL NOT NULL,
  pct_of_stack REAL NOT NULL,
  buy_fee_usd REAL NOT NULL,
  swap_usd REAL NOT NULL,
  tokens_raw TEXT NOT NULL,
  decimals INTEGER NOT NULL,
  fill_price REAL NOT NULL,
  impact_bps INTEGER,
  peak_price REAL NOT NULL,
  last_price REAL,
  misses INTEGER NOT NULL DEFAULT 0,
  no_route_since INTEGER,
  closed_at INTEGER,
  rule TEXT,
  exit_price REAL,
  trigger_price REAL,
  gross_usd REAL,
  sell_fee_usd REAL,
  proceeds_usd REAL,
  pnl_usd REAL,
  pnl_pct REAL
);
CREATE TABLE IF NOT EXISTS ticks (
  trade_id INTEGER NOT NULL,
  at INTEGER NOT NULL,
  price REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS ticks_trade ON ticks (trade_id, at);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  night_id INTEGER,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  msg TEXT NOT NULL
);
`;

export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  // Databases made before there was more than one desk.
  const cols = db.prepare('PRAGMA table_info(nights)').all().map((c) => c.name);
  if (!cols.includes('desk')) db.exec("ALTER TABLE nights ADD COLUMN desk TEXT NOT NULL DEFAULT 'meme'");
  const scoreCols = db.prepare('PRAGMA table_info(scores)').all().map((c) => c.name);
  if (!scoreCols.includes('trend')) db.exec('ALTER TABLE scores ADD COLUMN trend INTEGER');
  return db;
}

/** node:sqlite refuses booleans and undefined; turn them into what SQLite stores. */
export function clean(row) {
  const out = {};
  for (const [k, v] of Object.entries(row)) out[k] = v === undefined ? null : typeof v === 'boolean' ? Number(v) : v;
  return out;
}

export function insert(db, table, row) {
  const r = clean(row);
  const cols = Object.keys(r);
  const sql = `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((c) => `$${c}`).join(', ')})`;
  return Number(db.prepare(sql).run(r).lastInsertRowid);
}

export function update(db, table, where, set) {
  const s = clean(set);
  const w = clean(where);
  const sql = `UPDATE ${table} SET ${Object.keys(s).map((c) => `${c} = $s_${c}`).join(', ')} WHERE ${Object.keys(w)
    .map((c) => `${c} = $w_${c}`)
    .join(' AND ')}`;
  const params = {};
  for (const [k, v] of Object.entries(s)) params[`s_${k}`] = v;
  for (const [k, v] of Object.entries(w)) params[`w_${k}`] = v;
  return db.prepare(sql).run(params);
}

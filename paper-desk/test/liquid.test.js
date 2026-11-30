import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import { liquidDesk } from '../src/liquid/desk.js';
import { scanSymbol, scoreSymbol, ema } from '../src/liquid/strategy.js';
import { inRegularSession } from '../src/liquid/alpaca.js';
import { routeCommand } from '../src/desks.js';
import { isFreshCommand } from '../src/telegram.js';
import { validate } from '../src/settings.js';
import { buildReport } from '../src/report.js';
import { tune } from '../src/tune.js';

const here = dirname(fileURLToPath(import.meta.url));
const load = (f) => JSON.parse(readFileSync(join(here, '..', f), 'utf8'));
const MIN = 60_000;
const T0 = new Date(2026, 10, 30, 0, 0).getTime();

/**
 * 36 five-minute bars ending at `now`: a quiet first two hours, then an hour
 * of steady up bars on 1.5x the volume. Scores 100 on the liquid Analyst.
 */
function strongBars(now, { base = 100, step = 0.0015, lastDown = false } = {}) {
  const bars = [];
  let p = base;
  for (let i = 0; i < 36; i++) {
    const late = i >= 24;
    const o = p;
    p = late ? p * (1 + step) : p * (1 + (i % 2 ? 0.0002 : -0.0001));
    const c = p;
    bars.push({ t: now - (35 - i) * 5 * MIN, o, h: Math.max(o, c), l: Math.min(o, c), c, v: late ? 1500 : 1000 });
  }
  if (lastDown) {
    const b = bars[35];
    bars[35] = { ...b, o: b.c * 1.001 };
  }
  return bars;
}
const quoteAt = (p, bps = 1) => ({ bid: p * (1 - bps / 20_000), ask: p * (1 + bps / 20_000), last: p, t: 0 });

test('liquid settings files are valid', () => {
  assert.doesNotThrow(() => validate(load('settings-crypto.json'), 'crypto'));
  assert.doesNotThrow(() => validate(load('settings-stocks.json'), 'stocks'));
  assert.throws(() => validate({ ...load('settings-crypto.json'), STOP_PCT: 1 }, 'crypto'), /negative/);
  assert.throws(() => validate({ ...load('settings-stocks.json'), UNIVERSE_TOP: 'x' }, 'stocks'), /UNIVERSE_TOP/);
});

test('liquid scanner cuts on data, price, volume and spread, in that order', () => {
  const s = load('settings-stocks.json');
  const now = T0;
  const bars = strongBars(now);
  const q = quoteAt(bars.at(-1).c);
  assert.equal(scanSymbol({ bars, quote: q, now }, s), null);
  assert.match(scanSymbol({ bars: bars.slice(0, 10), quote: q, now }, s), /^not enough bars/);
  assert.match(scanSymbol({ bars, quote: q, now: now + 20 * MIN }, s), /^bars stale \(20m old\)/);
  assert.match(scanSymbol({ bars: bars.map((b) => ({ ...b, c: 3 })), quote: q, now }, s), /^price \$3 < \$5/);
  assert.match(scanSymbol({ bars: bars.map((b) => ({ ...b, v: 10 })), quote: q, now }, s), /^volume \$12K\/h < \$200K\/h/);
  assert.match(scanSymbol({ bars, quote: quoteAt(bars.at(-1).c, 40), now }, s), /^spread 40\.0 bps > 15/);
  assert.equal(scanSymbol({ bars, quote: { bid: 0, ask: 0 }, now }, s), 'no quote');
});

test('liquid analyst: a steady climb on rising volume scores 100', () => {
  const s = load('settings-crypto.json');
  const bars = strongBars(T0);
  const a = scoreSymbol({ bars, quote: quoteAt(bars.at(-1).c) }, s);
  assert.deepEqual(a.parts, { flow: 25, turnover: 20, move: 20, trend: 20, spread: 15 });
  assert.equal(a.pass, true);
});

test('liquid analyst: chasing, spikes and a down bar cost points', () => {
  const s = load('settings-crypto.json');
  const q = (b) => quoteAt(b.at(-1).c);
  // The last three bars jump 0.6% each: +1.8% in 15 minutes, still under +4% for the hour.
  const chase = strongBars(T0);
  for (let i = 33; i < 36; i++) {
    const o = chase[i - 1].c;
    chase[i] = { ...chase[i], o, c: o * 1.006, h: o * 1.006, l: o };
  }
  assert.equal(scoreSymbol({ bars: chase, quote: q(chase) }, s).parts.move, 5);
  const huge = strongBars(T0, { step: 0.004 }); // ~+4.9% in the hour
  assert.equal(scoreSymbol({ bars: huge, quote: q(huge) }, s).parts.move, 0);
  const down = strongBars(T0, { lastDown: true });
  assert.equal(scoreSymbol({ bars: down, quote: q(down) }, s).parts.flow, 8);
  const spike = strongBars(T0).map((b, i) => (i >= 24 ? { ...b, v: 5000 } : b));
  assert.equal(scoreSymbol({ bars: spike, quote: q(spike) }, s).parts.turnover, 5);
  const wide = scoreSymbol({ bars: strongBars(T0), quote: quoteAt(100, 3) }, s);
  assert.equal(wide.parts.spread, 8);
  assert.match(scoreSymbol({ bars: down, quote: quoteAt(100, 30) }, s).reason, /^score \d+ < 74 · /);
});

test('ema follows the series', () => {
  assert.deepEqual(ema([1, 1, 1], 3), [1, 1, 1]);
  assert.equal(ema([1, 2, 3, 4], 3).at(-1).toFixed(3), '3.125');
});

test('only bars inside 9:30-16:00 New York count as the regular session', () => {
  assert.equal(inRegularSession(Date.parse('2026-11-30T14:35:00Z')), true); // 9:35 EST
  assert.equal(inRegularSession(Date.parse('2026-11-30T14:25:00Z')), false); // 9:25
  assert.equal(inRegularSession(Date.parse('2026-11-30T21:00:00Z')), false); // 16:00
  assert.equal(inRegularSession(Date.parse('2026-07-01T13:35:00Z')), true); // 9:35 EDT
});

/** A crypto desk on a fake market whose price the test moves. */
function rig(over = {}) {
  const s = { ...load('settings-crypto.json'), ...over };
  let now = T0;
  let price = 100;
  const sent = [];
  const fee = (usd) => Math.round(usd * s.TAKER_FEE_PCT) / 100;
  const market = {
    venue: 'fake',
    universe: async () => ['AAA'],
    bars: async (syms) => new Map(syms.map((x) => [x, strongBars(now, { base: price / 1.0015 ** 12 })])),
    quotes: async (syms) => new Map(syms.map((x) => [x, quoteAt(price)])),
    buy: async (_sym, usd) => ({ filled: true, qty: (usd - fee(usd)) / price, price, fee: fee(usd) }),
    sell: async (_sym, qty) => {
      const gross = Math.round(qty * price * 100) / 100;
      return { sold: true, price, gross, fee: fee(gross), proceeds: Math.round((gross - fee(gross)) * 100) / 100 };
    },
  };
  const desk = liquidDesk({ name: 'crypto', settings: s, db: openDb(':memory:'), market, clock: () => now, send: (m) => sent.push(m), log: () => {} });
  desk.startNight({ windowStart: T0, windowEnd: T0 + 6 * 60 * MIN, reportAt: T0 + 6.5 * 60 * MIN });
  return { desk, s, sent, advance: (ms) => (now += ms), setPrice: (p) => (price = p), db: desk.db };
}

test('crypto desk: universe -> scanner -> analyst -> paper buy -> trail exit -> report', async () => {
  const r = rig();
  assert.equal(await r.desk.pollFeed(), 1);
  await r.desk.scanDue();
  const t = r.db.prepare("SELECT * FROM trades WHERE status = 'open'").get();
  assert.ok(t, 'bought');
  assert.equal(t.ticket_usd, 14.96);
  assert.equal(t.buy_fee_usd, 0.09);
  assert.equal(t.pair, 'fake');

  r.advance(5000);
  r.setPrice(102);
  await r.desk.riskTick();
  r.advance(5000);
  r.setPrice(100.9); // 1.08% off the 102 peak: the 1% trail fires
  await r.desk.riskTick();
  const c = r.db.prepare('SELECT * FROM trades WHERE id = ?').get(t.id);
  assert.equal(c.rule, 'trail');
  // Up 0.9% on price, but 0.6% in and 0.6% out leaves well under that.
  assert.ok(c.pnl_pct > -0.5 && c.pnl_pct < 0.5, `pnl ${c.pnl_pct}%`);

  await r.desk.scanDue();
  r.advance(6.5 * 60 * MIN);
  const report = await r.desk.chiefTick();
  assert.match(report, /^CRYPTO NIGHT 1 /);
  assert.match(report, /symbols 1 · trades 2/);
  assert.match(report, /taker fee, both sides/);
  assert.match(report, /avg trade [+-]\d+\.\d\d% after fees/);
  assert.doesNotMatch(report, /holders via/);
  assert.ok(r.sent.some((m) => m.startsWith('CRYPTO NIGHT 1')));
  const out = tune(r.db, 1);
  assert.match(out, /STOP_PCT -2\b/);
  assert.match(out, /TRAIL_PCT 1\.25/);
});

test('crypto desk: a position held too long is closed on time, and a held symbol is not bought twice', async () => {
  const r = rig({ MAX_OPEN: 2 });
  await r.desk.pollFeed();
  await r.desk.scanDue();
  await r.desk.scanDue();
  assert.equal(r.db.prepare('SELECT COUNT(*) AS c FROM trades').get().c, 1);
  assert.match(r.db.prepare("SELECT last_reason FROM watch WHERE mint = 'AAA'").get().last_reason, /not entered: already held/);
  r.advance(181 * MIN);
  await r.desk.riskTick();
  assert.equal(r.db.prepare('SELECT rule FROM trades').get().rule, 'time');
});

test('one Telegram chat steers several desks', () => {
  const calls = [];
  const fake = (name, goalHold = false) => ({ goalHold, command: (t) => (calls.push([name, t]), `${name}: ${t}`) });
  const desks = new Map([['meme', fake('meme')], ['crypto', fake('crypto', true)]]);
  assert.equal(routeCommand('/status', desks), '[MEME] meme: /status\n\n[CRYPTO] crypto: /status');
  assert.equal(routeCommand('/status crypto', desks), '[CRYPTO] crypto: /status');
  assert.equal(routeCommand('/pause meme', desks), '[MEME] meme: /pause');
  assert.match(routeCommand('/pass 76', desks), /^More than one desk is running/);
  assert.equal(routeCommand('/pass 76 crypto', desks), '[CRYPTO] crypto: /pass 76');
  assert.equal(routeCommand('yes', desks), '[CRYPTO] crypto: yes');
  assert.match(routeCommand('/live', desks), /paper only/);
  assert.match(routeCommand('hello', desks), /^Running: meme, crypto/);
  const solo = new Map([['stocks', fake('stocks')]]);
  assert.equal(routeCommand('/pass 70', solo), 'stocks: /pass 70');
});

test('old Telegram messages are not acted on by a new run', () => {
  const start = Date.parse('2026-11-30T07:00:00Z');
  const msg = (at, chat = 42) => ({ text: '/pause', date: Math.floor(at / 1000), chat: { id: chat } });
  assert.equal(isFreshCommand(msg(start + 1000), '42', start), true);
  assert.equal(isFreshCommand(msg(start - 3 * 3_600_000), '42', start), false, 'a 4am /pause does not pause the next night');
  assert.equal(isFreshCommand(msg(start + 1000, 7), '42', start), false, 'other chats are ignored');
  assert.equal(isFreshCommand({ date: start / 1000, chat: { id: 42 } }, '42', start), false, 'no text');
});

test('stocks reports call a session a day and say commission-free', () => {
  const db = openDb(':memory:');
  db.prepare("INSERT INTO nights (started_at, window_start, window_end, report_at, start_stack, desk, holders_source, settings_json, ended_at, final_stack) VALUES (?, ?, ?, ?, 68, 'stocks', 'n/a', '{}', ?, 68)")
    .run(T0, T0, T0 + MIN, T0 + 2 * MIN, T0 + 2 * MIN);
  const report = buildReport(db, 1);
  assert.match(report, /^STOCKS DAY 1 /);
  assert.match(report, /commission-free/);
});

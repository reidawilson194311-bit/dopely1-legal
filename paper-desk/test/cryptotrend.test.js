import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runCryptoTrend, cryptoTrendMessage, cryptoTrendPage } from '../src/cryptotrend/desk.js';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-02T07:03:00Z');
const R = {
  CRYPTO_SYMBOLS: ['BTC-USD', 'ETH-USD', 'SOL-USD'],
  CRYPTO_TARGET_VOL: 0.6,
  CRYPTO_TREND: { N: 20, SIZING: 'vol', START_EQUITY: 10000, REBALANCE_DAYS: 21, MIN_TRADE_FRACTION: 0.01, TAKER_FEE_PCT: 0.6 },
};

/** Daily closes ending at the last finished day; `shape(i, n)` gives each close. */
function fakeHistory(shapes, n = 60, end = NOW - DAY) {
  return {
    daily: async (symbol) =>
      Array.from({ length: n }, (_, i) => {
        const t = end - (n - 1 - i) * DAY;
        const c = shapes[symbol](i, n);
        return { t, d: new Date(t).toISOString().slice(0, 10), o: c, c };
      }),
  };
}

/** A paper market at fixed prices, with the 0.6% fee each way. */
function fakeMarket(prices) {
  const calls = [];
  return {
    calls,
    quotes: async (syms) => new Map(syms.map((s) => [s, { bid: prices[s] * 0.999, ask: prices[s] * 1.001, last: prices[s] }])),
    buy: async (s, usd) => {
      calls.push(['buy', s, usd]);
      const fee = Math.round(usd * 0.006 * 100) / 100;
      return { filled: true, qty: (usd - fee) / (prices[s] * 1.001), price: prices[s] * 1.001, fee };
    },
    sell: async (s, qty) => {
      calls.push(['sell', s, qty]);
      const gross = qty * prices[s] * 0.999;
      const fee = Math.round(gross * 0.006 * 100) / 100;
      return { sold: true, price: prices[s] * 0.999, gross: Math.round(gross * 100) / 100, fee, proceeds: Math.round((gross - fee) * 100) / 100 };
    },
  };
}

const wiggle = (i) => (i % 2 ? 1.01 : 0.99);
// BTC breaks out to a new high on the last day; ETH drifts down; SOL is flat then jumps too.
const breakout = {
  'BTC-USD': (i, n) => (i === n - 1 ? 70000 : 60000 * wiggle(i)),
  'ETH-USD': (i) => 2000 * 0.995 ** i * wiggle(i),
  'SOL-USD': (i, n) => (i === n - 1 ? 95 : 80 * wiggle(i)),
};

test('first day: buys the coins that closed at a new 20-day high, sized by risk, the rest in cash', async () => {
  const mk = fakeMarket({ 'BTC-USD': 70000, 'ETH-USD': 1500, 'SOL-USD': 95 });
  const r = await runCryptoTrend({ settings: R, now: NOW, history: fakeHistory(breakout), market: mk, log: () => {} });
  assert.equal(r.asOf, '2026-12-01');
  assert.deepEqual(r.held.sort(), ['BTC-USD', 'SOL-USD']);
  assert.equal(r.reason, 'first day');
  assert.deepEqual(mk.calls.map((c) => c[0] + ' ' + c[1]).sort(), ['buy BTC-USD', 'buy SOL-USD']);
  // Never more than an equal share of the universe each (1/3 here); the rest stays as cash.
  for (const p of r.positions) assert.ok(p.weight <= 1 / 3 + 1e-9, `${p.symbol} ${p.weight}`);
  assert.ok(r.cash > 0 && r.cash < 10000);
  assert.ok(r.equity < 10000 && r.equity > 9900, `fees and spread cost a little: ${r.equity}`);
  assert.equal(r.start.btc, 70000);
  assert.equal(r.signals['BTC-USD'].inTrend, true);
  assert.equal(r.signals['ETH-USD'].inTrend, false);
  const msg = cryptoTrendMessage(r);
  assert.match(msg, /^\[CRYPTO TREND\] 2026-12-01 close, PAPER: \$9,9\d\d\.\d\d/);
  assert.match(msg, /\nHolding: (BTC|SOL) \d+%, (BTC|SOL) \d+%; cash \$/);
  assert.match(msg, /\nTrades: buy (BTC|SOL)/);
});

test('next day: holds while above the 10-day low, sells on a new 10-day low, runs once per close', async () => {
  const mk1 = fakeMarket({ 'BTC-USD': 70000, 'ETH-USD': 1500, 'SOL-USD': 95 });
  const day1 = await runCryptoTrend({ settings: R, now: NOW, history: fakeHistory(breakout), market: mk1, log: () => {} });

  // The same close again: nothing to do.
  const again = await runCryptoTrend({ settings: R, now: NOW + 3600_000, last: day1, history: fakeHistory(breakout), market: mk1, log: () => {} });
  assert.equal(again.skipReason, 'already ran for 2026-12-01');
  assert.equal(cryptoTrendMessage(again), '[CRYPTO TREND] no run: already ran for 2026-12-01.');

  // A day later SOL closes at a new 10-day low; BTC holds up.
  const next = {
    'BTC-USD': (i, n) => (i >= n - 2 ? 71000 : 60000 * wiggle(i)),
    'ETH-USD': breakout['ETH-USD'],
    'SOL-USD': (i, n) => (i === n - 2 ? 95 : i === n - 1 ? 50 : 80 * wiggle(i)),
  };
  const mk2 = fakeMarket({ 'BTC-USD': 71000, 'ETH-USD': 1500, 'SOL-USD': 50 });
  const day2 = await runCryptoTrend({ settings: R, now: NOW + DAY, last: day1, history: fakeHistory(next, 60, NOW), market: mk2, log: () => {} });
  assert.equal(day2.reason, 'the set of coins changed');
  assert.deepEqual(day2.held, ['BTC-USD']);
  assert.ok(!day2.holdings['SOL-USD'], 'SOL sold in full');
  assert.ok(mk2.calls.some((c) => c[0] === 'sell' && c[1] === 'SOL-USD'));
  assert.equal(day2.start.asOf, '2026-12-01', 'the start stays put');
  assert.ok(Math.abs(day2.btcSinceStart - (71000 / 70000 - 1)) < 1e-4);

  const page = cryptoTrendPage([day1, again, day2]);
  assert.match(page, /\*\*Since 2026-12-01: \$10,000\.00 → \$[\d,.]+ \([+-]\d+\.\d%\)\. Holding Bitcoin instead: \+1\.4%\.\*\*/);
  // On a change of set the whole book is resized, so BTC is trimmed back to its target too.
  assert.match(page, /\| 2026-12-02 \| \$[\d,.]+ \| [+-]\d+\.\d% \| \+1\.4% \| BTC \d+% \| [a-z ,A-Z]*sell SOL \|/);
});

test('dry run trades nothing and changes no state', async () => {
  const mk = fakeMarket({ 'BTC-USD': 70000, 'ETH-USD': 1500, 'SOL-USD': 95 });
  const r = await runCryptoTrend({ settings: R, now: NOW, dryRun: true, history: fakeHistory(breakout), market: mk, log: () => {} });
  assert.equal(mk.calls.length, 0);
  assert.ok(r.trades.length === 2 && r.trades.every((x) => x.status === 'dry run'));
  assert.equal(r.equity, 10000);
  assert.match(cryptoTrendMessage(r), /\(dry run, nothing traded\)/);
});

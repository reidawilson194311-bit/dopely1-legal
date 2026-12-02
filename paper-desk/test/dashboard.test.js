import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildDashboard, nextFirstMonday, FUNDS, roundTrips } from '../src/dashboard.js';

function fakeResults() {
  const root = mkdtempSync(join(tmpdir(), 'cc-'));
  const put = (path, obj) => {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), JSON.stringify(obj));
  };
  const days = Array.from({ length: 140 }, (_, i) => new Date(Date.UTC(2026, 5, 1) + i * 86_400_000).toISOString().slice(0, 10));
  put('trend/rebalances/2026-11-30.json', {
    design: 'blend',
    at: '2026-11-30T15:41:37.294Z',
    asOf: '2026-11-27',
    dryRun: false,
    sleeves: { trend: 0.7, momentum: 0.15, spy: 0.15, momentumPicks: ['USO', 'DBC', 'EWJ'], books: { trend: { TIP: -0.25, SPY: -0.05 }, momentum: { USO: 1 / 3, DBC: 1 / 3, EWJ: 1 / 3 }, spy: { SPY: 1 } } },
    signals: { TIP: { r1m: -0.01, r3m: -0.02, r12m: -0.03, vol: 0.05 } },
    equity: 100000,
    capital: 100000,
    weights: { SPY: 0.115, TIP: -0.175, USO: 0.05, DBC: 0.05, EWJ: 0.05 },
    gross: 0.44,
    targetQty: { SPY: 15, TIP: -165, USO: 40, DBC: 160, EWJ: 60 },
    orders: [
      { symbol: 'TIP', qty: 165, side: 'sell', why: 'open short', status: 'accepted' },
      { symbol: 'SPY', qty: 15, side: 'buy', why: 'open long', status: 'failed: HTTP 403' },
    ],
    history: [{ d: '2026-11-27', equity: 0 }, { d: '2026-11-30', equity: 100000 }],
    spy: days.map((d, i) => ({ d, c: 500 + i })),
    ief: days.map((d) => ({ d, c: 95 })),
  });
  put('trend/rebalances/2026-11-23.json', { dryRun: true, at: '2026-11-23T15:00:00Z', weights: {}, gross: 0 });
  put('meme/nights/2026-11-30-run2.json', {
    date: '2026-11-30', from: '01:32', to: '06:17', tz: 'PST', desk: 'meme', finished: true, start: 68, final: 37.94, trades: 1, green: 0, red: 1, fees: 1.04,
    tradeLog: [{ symbol: 'Cupsey', score: 77, openedAt: '2026-11-30T09:37:57Z', closedAt: '2026-11-30T09:37:58Z', ticket: 14.96, pnl: -14.96, pnlPct: -100, rule: 'stop', status: 'closed' }],
  });
  put('crypto/nights/2026-12-01-run3.json', { date: '2026-11-30', from: '23:45', to: '04:30', tz: 'PST', finished: true, start: 68, final: 69, trades: 2, green: 1, red: 1, fees: 0.4 });
  put('research/runs/2026-11-30T0604.json', {
    ranAt: '2026-11-30T06:04:25Z',
    trials: 96,
    families: [
      { family: 'blend:trend+momentum+hold', title: 'Blend', universe: 'multi-asset', evidence: { tier: 'strong' }, verdict: 'FAIL', gates: [{ gate: 'a', pass: true }, { gate: 'luck', pass: false }], oos: { cagr: 0.04, sharpe: 0.54, maxDrawdown: -0.19 }, benchName: '60/40', benchmark: { cagr: 0.087, sharpe: 0.8 }, vsBenchmark: { label: 'NO EDGE' } },
      { family: 'mean-reversion', universe: 'crypto', evidence: { tier: 'weak' }, verdict: 'FAIL', gates: [{ gate: 'a', pass: false }, { gate: 'luck', pass: false }], oos: { cagr: -0.1, sharpe: -0.3 } },
    ],
    liveDeskRules: { total: -0.972 },
  });
  return root;
}

test('command center data: the book, the ring of 23 funds, research, controls and the log', () => {
  const d = buildDashboard(fakeResults(), { now: Date.parse('2026-12-01T00:00:00Z') });
  const s = d.summary[0];
  assert.equal(s.design, 'blend');
  assert.equal(s.nextRebalance, '2026-12-07');
  assert.equal(s.longs, 4);
  assert.equal(s.shorts, 1);
  assert.equal(s.flat, 18);
  assert.ok(Math.abs(s.net - 0.09) < 1e-9);
  assert.equal(s.ordersFailed, 1);
  assert.equal(s.bestPassed, 1);
  assert.equal(s.memeOut, 37.94);
  assert.equal(s.cryptoNights, 1);
  assert.equal(s.momentumPicks, 'USO, DBC, EWJ');

  assert.equal(d.positions.length, Object.keys(FUNDS).length, 'every fund, flat ones too');
  const tip = d.positions.find((p) => p.symbol === 'TIP');
  assert.deepEqual([tip.side, tip.dollars, tip.trend, tip.r12m], ['short', -17500, -0.25, -0.03]);
  assert.equal(d.positions.find((p) => p.symbol === 'FXE').side, 'flat');

  assert.deepEqual(d.research.map((r) => [r.rank, r.passed, r.gates, r.universe]), [[1, 1, 2, 'Multi-asset ETFs'], [2, 0, 2, 'Crypto majors']]);
  assert.equal(d.research[1].title, 'Mean reversion: RSI(2) dips');
  assert.ok(d.log.some((x) => x.kind === 'ORDER' && x.text === 'sell 165 TIP · open short'));
  assert.equal(d.research[0].failedOn, 'luck');

  // A night past midnight ends the next morning; the log is newest first.
  const ends = d.log.filter((x) => x.kind === 'NIGHT').map((x) => x.at);
  assert.deepEqual(ends, ['2026-12-01T12:30:00.000Z', '2026-11-30T14:17:00.000Z']);
  assert.ok(d.log.every((x, i) => i === 0 || d.log[i - 1].at >= x.at));
  assert.ok(d.log.some((x) => x.kind === 'STOP' && x.pnl === -14.96 && x.desk === 'MEME'));
  assert.ok(d.log.some((x) => x.kind === 'FAIL' && x.symbol === 'SPY'));
  assert.ok(d.log.some((x) => x.kind === 'RESEARCH' && /0 of 2 passed every gate · best: Blend, 1 of 2/.test(x.text)));
  assert.ok(!d.log.some((x) => x.at.startsWith('2026-11-23')), 'dry runs are not rebalances');

  assert.equal(d.markets.length, 130);
  assert.equal(d.markets[0].spy, 100);
  assert.equal(d.markets[0].sixtyForty, 100);
  assert.ok(d.markets.at(-1).spy > 100 && d.markets.at(-1).sixtyForty > 100 && d.markets.at(-1).sixtyForty < d.markets.at(-1).spy);
});

test('next rebalance is the first Monday of the following month', () => {
  assert.equal(nextFirstMonday('2026-11-30'), '2026-12-07');
  assert.equal(nextFirstMonday('2026-12-07'), '2027-01-04');
  assert.equal(nextFirstMonday('2027-02-01'), '2027-03-01');
});

test('an empty results branch still builds', () => {
  const d = buildDashboard(mkdtempSync(join(tmpdir(), 'cc-empty-')));
  assert.equal(d.summary[0].design, null);
  assert.equal(d.positions.length, 23);
  assert.deepEqual([d.log.length, d.research.length, d.markets.length], [0, 0, 0]);
});

test('command center data: the crypto trend desk and the terminal snapshot', () => {
  const root = fakeResults();
  mkdirSync(join(root, 'crypto-trend', 'days'), { recursive: true });
  writeFileSync(
    join(root, 'crypto-trend', 'days', '2026-12-01.json'),
    JSON.stringify({
      desk: 'crypto-trend', at: '2026-12-02T07:05:00Z', asOf: '2026-12-01', dryRun: false,
      start: { asOf: '2026-12-01', equity: 10000, btc: 60000 }, equity: 9990, cash: 8000, sinceStart: -0.001, btcSinceStart: 0,
      positions: [{ symbol: 'BTC-USD', qty: 0.033, price: 60000, value: 1990, weight: 0.1992 }],
      trades: [{ symbol: 'BTC-USD', side: 'buy', usd: 2000, why: 'entry' }],
      signals: { 'BTC-USD': { close: 60000, entryHigh: 59000, exitLow: 55000, inTrend: true, vol: 0.5 }, 'ETH-USD': { close: 1600, entryHigh: 2000, exitLow: 1550, inTrend: false, vol: 0.6 } },
    }),
  );
  const terminal = {
    at: '2026-12-02T17:40:00Z',
    quotes: [{ group: 'stock', symbol: 'NVDA', name: 'Nvidia', region: 'US', last: 150, change: 3, pct: 0.02 }],
    btc: [{ t: '2026-12-02T17:35:00Z', price: 60000 }],
    news: [{ id: 'a', time: '2026-12-02T17:30:00Z', source: 'Reuters', title: 'Chips rally', link: null, related: 'NVDA +2.00%', tickers: 'NVDA', impact: 0.02 }],
    errors: ['^BSESN: HTTP 404'],
  };
  const d = buildDashboard(root, { terminal });
  const s = d.summary[0];
  assert.deepEqual([s.ctEquity, s.ctHolding, s.ctDays, s.terminalAt], [9990, 'BTC 20%', 1, '2026-12-02T17:40:00Z']);
  assert.deepEqual(d.crypto.map((c) => [c.coin, c.held, c.toBreakout]), [['BTC', true, 0.0169], ['ETH', false, -0.2]]);
  assert.ok(d.log.some((x) => x.desk === 'CTREND' && x.kind === 'BUY' && x.text === 'buy BTC $2000.00 · entry'));
  assert.ok(d.log.some((x) => x.desk === 'CTREND' && x.kind === 'DAY' && /BTC 20%/.test(x.text)));
  assert.equal(d.tquotes.length, 1);
  assert.equal(d.tnews[0].rank, 1);
  assert.deepEqual(d.tmeta, [{ at: '2026-12-02T17:40:00Z', quotes: 1, headlines: 1, fearGreed: null, fearGreedLabel: null, fearGreedWeekAgo: null, errors: '^BSESN: HTTP 404' }]);
  // Without a snapshot the terminal sections are empty, not missing.
  const bare = buildDashboard(fakeResults());
  assert.deepEqual([bare.tquotes.length, bare.tnews.length, bare.tmeta[0].at, bare.crypto.length], [0, 0, null, 0]);
});

test('scorecard: one row per desk, with win rate, average win and loss, fees and the last 7 days', () => {
  const root = fakeResults();
  mkdirSync(join(root, 'crypto-trend', 'days'), { recursive: true });
  const day = (asOf, at, equity, trades) => ({ desk: 'crypto-trend', asOf, at, dryRun: false, start: { asOf: '2026-11-20', equity: 10000, btc: 60000 }, equity, cash: 0, sinceStart: equity / 10000 - 1, btcSinceStart: 0, positions: [], trades, signals: {} });
  writeFileSync(join(root, 'crypto-trend', 'days', '2026-11-20.json'), JSON.stringify(day('2026-11-20', '2026-11-21T07:05:00Z', 9980, [{ symbol: 'BTC-USD', side: 'buy', qty: 0.05, usd: 3000, fee: 18 }])));
  writeFileSync(join(root, 'crypto-trend', 'days', '2026-11-30.json'), JSON.stringify(day('2026-11-30', '2026-12-01T07:05:00Z', 10100, [{ symbol: 'BTC-USD', side: 'sell', qty: 0.05, usd: 3200, fee: 19.2 }])));
  const d = buildDashboard(root, { now: Date.parse('2026-12-02T00:00:00Z') });
  const rows = Object.fromEntries(d.scorecard.map((r) => [r.desk, r]));
  const ct = rows['Crypto trend'];
  assert.equal(ct.trades, 2);
  assert.equal(ct.closed, 1);
  assert.equal(ct.winRate, 1);
  assert.equal(ct.avgWin, 180.8); // 3200 - 19.2 - 3000
  assert.equal(ct.fees, 37.2);
  assert.equal(ct.net, 100);
  assert.equal(ct.net7d, 120, 'from 9,980 a week ago to 10,100');
  const meme = rows.Memecoins;
  assert.deepEqual([meme.status, meme.closed, meme.winRate, meme.avgLoss, meme.biggestLoss, meme.net], ['retired', 1, 0, -14.96, -14.96, -30.06]);
  assert.equal(rows['Crypto control (5-minute)'].net, 1);
  assert.ok(rows['Evidence desk · blend']);
  assert.deepEqual(roundTrips([{ symbol: 'X', side: 'buy', qty: 2, usd: 100 }, { symbol: 'X', side: 'sell', qty: 1, usd: 60, fee: 1 }, { symbol: 'X', side: 'sell', qty: 1, usd: 40, fee: 1 }]).map((x) => x.pnl), [9, -11]);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planOrders, rebalanceTrend, trendPerformance, trendMessage, trendPage, orderFailed } from '../src/trend/rebalance.js';
import { alpacaReason } from '../src/sources.js';
import { byTime } from '../src/report.js';

test('orders: flips close first, small top-ups wait, closes always go, sells before buys', () => {
  const { orders, skipped } = planOrders({
    targetQty: { SPY: 20, TLT: -15, GLD: 101, EEM: 0 },
    currentQty: { SPY: 10, TLT: 12, GLD: 100, EEM: 7, FXE: 3 },
    prices: { SPY: 600, TLT: 90, GLD: 200, EEM: 45, FXE: 105 },
    minTradeUsd: 500,
  });
  assert.deepEqual(
    orders.map((o) => `${o.side} ${o.qty} ${o.symbol} ${o.why}`),
    ['sell 12 TLT close before flipping', 'sell 15 TLT open short', 'sell 7 EEM close', 'sell 3 FXE close', 'buy 10 SPY resize'],
  );
  assert.deepEqual(skipped.map((s) => s.symbol), ['GLD']); // one more share is $200, under $500
});

/** Stand in for Alpaca's paper trading and data APIs; records every call. */
function fakeAlpaca({ isOpen = true, positions = [], shortable = true, n = 330, fill = 'filled', refuse = null } = {}) {
  const calls = [];
  const real = globalThis.fetch;
  const day = (i) => new Date(Date.UTC(2025, 0, 2) + i * 86_400_000).toISOString().slice(0, 10);
  // SPY climbs, TLT falls, GLD climbs with bigger swings. Bars end well before "now".
  const series = {
    SPY: (i) => 500 * 1.002 ** i * (1 + (i % 2 ? 0.004 : -0.004)),
    TLT: (i) => 100 * 0.998 ** i * (1 + (i % 2 ? 0.004 : -0.004)),
    GLD: (i) => 200 * 1.002 ** i * (1 + (i % 2 ? 0.02 : -0.02)),
    IEF: (i) => 95 * 1.0001 ** i * (1 + (i % 2 ? 0.002 : -0.002)),
  };
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method || 'GET';
    calls.push({ method, path: u.pathname, body: init.body ? JSON.parse(init.body) : null });
    const ok = (body) => new Response(JSON.stringify(body), { status: 200 });
    if (u.pathname === '/v2/clock') return ok({ is_open: isOpen, timestamp: '2026-11-30T10:20:00-05:00' });
    if (u.pathname === '/v2/stocks/bars') {
      const syms = u.searchParams.get('symbols').split(',');
      return ok({ bars: Object.fromEntries(syms.filter((s) => series[s]).map((s) => [s, Array.from({ length: n }, (_, i) => ({ t: `${day(i)}T05:00:00Z`, o: series[s](i - 1 < 0 ? 0 : i - 1), h: 0, l: 0, c: series[s](i), v: 1 }))])), next_page_token: null });
    }
    if (u.pathname === '/v2/account') return ok({ equity: '100000' });
    if (u.pathname === '/v2/positions') return ok(positions);
    if (u.pathname.startsWith('/v2/assets/')) return ok({ shortable });
    if (u.pathname === '/v2/orders' && method === 'POST') {
      const b = JSON.parse(init.body);
      // refuse: (order) => true for the orders Alpaca turns down, with the body it sends.
      if (refuse?.(b)) return new Response(JSON.stringify({ code: 40310000, message: 'potential wash trade detected. use complex orders' }), { status: 403 });
      return ok({ id: `o${calls.length}`, status: 'accepted' });
    }
    // An order's state: `fill` says what Alpaca reports for it ('filled' unless a test says otherwise).
    if (u.pathname.startsWith('/v2/orders/') && method === 'GET') return ok({ id: u.pathname.split('/').pop(), status: fill });
    if (u.pathname === '/v2/account/portfolio/history') return ok({ timestamp: [1795000000, 1795086400], equity: [100000, 100500] });
    return new Response('{}', { status: 404 });
  };
  return { calls, restore: () => (globalThis.fetch = real) };
}

const R = { MULTI_ASSET_SYMBOLS: ['SPY', 'TLT', 'GLD', 'IEF'], NO_SHORT: [], TREND_TARGET_VOL: 0.1, TREND_CAPITAL_FRACTION: 1, TREND_MIN_TRADE_FRACTION: 0.005 };
const e = { alpacaKeyId: 'PK', alpacaSecret: 'S' };
const NOW = Date.parse('2026-11-30T15:20:00Z');

test('rebalance: long the risers, short the faller, flip a wrong-way position, only the paper host', async () => {
  const f = fakeAlpaca({ positions: [{ symbol: 'TLT', qty: '10' }, { symbol: 'AAPL', qty: '5' }] });
  try {
    const r = await rebalanceTrend({ settings: R, e, now: NOW, log: () => {} });
    assert.ok(r.weights.SPY > 0 && r.weights.GLD > 0 && r.weights.TLT < 0);
    assert.ok(r.weights.SPY > r.weights.GLD, 'the calmer riser carries more weight');
    assert.ok(r.gross <= 1 + 1e-9);
    const posts = f.calls.filter((c) => c.method === 'POST').map((c) => c.body);
    // TLT was long 10: closed, then opened short. AAPL is not this desk's and is left alone.
    assert.deepEqual(posts.filter((b) => b.symbol === 'TLT').map((b) => `${b.side} ${b.qty}`), ['sell 10', `sell ${Math.abs(r.targetQty.TLT)}`]);
    assert.ok(!posts.some((b) => b.symbol === 'AAPL'));
    assert.ok(posts.every((b) => b.type === 'market' && b.time_in_force === 'day'));
    assert.equal(r.history.at(-1).equity, 100500);
    assert.match(trendMessage(r, null), /^\[TREND\] monthly rebalance, PAPER: \d long, \d short/);
  } finally {
    f.restore();
  }
});

test('rebalance: dry run sends nothing; closed market skips; unshortable goes flat', async () => {
  let f = fakeAlpaca({ shortable: false });
  try {
    const r = await rebalanceTrend({ settings: R, e, now: NOW, dryRun: true, log: () => {} });
    assert.equal(f.calls.filter((c) => c.method === 'POST').length, 0);
    assert.ok(r.orders.every((o) => o.status === 'dry run'));
    assert.equal(r.targetQty.TLT, undefined);
    assert.match(r.notes[0], /TLT: wanted short, but Alpaca cannot short it/);
    assert.equal(r.weights.TLT, 0, 'the report shows what is actually held');
    assert.match(trendMessage(r, null), /PAPER: \d long, 0 short/);
  } finally {
    f.restore();
  }
  f = fakeAlpaca({ isOpen: false });
  try {
    const r = await rebalanceTrend({ settings: R, e, now: NOW, log: () => {} });
    assert.equal(r.skipReason, 'market closed');
    assert.equal(trendMessage(r), '[TREND] no rebalance: market closed.');
  } finally {
    f.restore();
  }
  // Already rebalanced this month: a status line, no orders.
  f = fakeAlpaca();
  try {
    const r = await rebalanceTrend({ settings: R, e, now: NOW, lastRebalance: { at: '2026-11-02T15:20:00Z' }, log: () => {} });
    assert.equal(r.skipReason, 'holding until the first Monday of next month');
    assert.equal(f.calls.filter((c) => c.method === 'POST').length, 0);
    assert.equal(trendMessage(r), '[TREND] no rebalance: holding until the first Monday of next month. Paper equity $100,000.');
    const forced = await rebalanceTrend({ settings: R, e, now: NOW, lastRebalance: { at: '2026-11-02T15:20:00Z' }, force: true, log: () => {} });
    assert.ok(forced.orders.length > 0, 'force rebalances anyway');
    const newMonth = await rebalanceTrend({ settings: R, e, now: NOW, lastRebalance: { at: '2026-10-05T14:20:00Z' }, log: () => {} });
    assert.ok(!newMonth.skipReason, 'a new month rebalances');
  } finally {
    f.restore();
  }
});

test('blend design: three sleeves netted into one paper book, tagged [BLEND]', async () => {
  const RB = { ...R, PAPER_DESIGN: 'blend', MULTI_ASSET_COST_RATE: 0.0008, SHORT_BORROW_RATE: 0.01 };
  let f = fakeAlpaca();
  try {
    const r = await rebalanceTrend({ settings: RB, e, now: NOW, log: () => {} });
    assert.equal(r.design, 'blend');
    const s = r.sleeves;
    assert.ok(Math.abs(s.trend + s.momentum + s.spy - 1) < 1e-9);
    assert.equal(s.momentumPicks.length, 3);
    assert.equal(Object.keys(s.books.momentum).length, 3);
    assert.equal(s.books.spy.SPY, 1);
    assert.ok(r.signals.TLT.r12m < 0 && r.signals.SPY.r12m > 0 && r.signals.GLD.vol > r.signals.SPY.vol);
    assert.ok(!s.momentumPicks.includes('TLT'), 'the falling fund is not a momentum pick');
    assert.ok(r.weights.SPY > 0 && r.weights.TLT < 0);
    assert.ok(r.gross <= 1 + 1e-9);
    assert.ok(f.calls.some((c) => c.method === 'POST'));
    const msg = trendMessage(r, null);
    assert.match(msg, /^\[BLEND\] monthly rebalance, PAPER: \d long, \d short/);
    assert.match(msg, /\nEqual-risk sleeves: trend \d+%, momentum \d+% \([A-Z, ]+\), SPY \d+%\./);
    assert.match(trendPage([r]), /^# Evidence desk \(paper\): blend/);
    assert.match(trendPage([r]), /\| blend: trend \d+%/);
  } finally {
    f.restore();
  }
  // A month already rebalanced as trend: switching to the blend trades now, not next month.
  f = fakeAlpaca();
  try {
    const r = await rebalanceTrend({ settings: RB, e, now: NOW, lastRebalance: { at: '2026-11-02T15:20:00Z', design: 'trend' }, log: () => {} });
    assert.ok(!r.skipReason);
    const again = await rebalanceTrend({ settings: RB, e, now: NOW, lastRebalance: { at: '2026-11-02T15:20:00Z', design: 'blend' }, log: () => {} });
    assert.equal(trendMessage(again), '[BLEND] no rebalance: holding until the first Monday of next month. Paper equity $100,000.');
  } finally {
    f.restore();
  }
  // Too little history fails loudly rather than trading half a design.
  f = fakeAlpaca({ n: 300 });
  try {
    await assert.rejects(rebalanceTrend({ settings: RB, e, now: NOW, log: () => {} }), /the blend needs more than 315 trading days/);
    await assert.rejects(rebalanceTrend({ settings: { ...RB, PAPER_DESIGN: 'yolo' }, e, now: NOW, log: () => {} }), /PAPER_DESIGN must be one of blend, trend/);
  } finally {
    f.restore();
  }
});

test('performance is measured from the first real rebalance, against SPY and 60/40', () => {
  const spy = [{ d: '2026-11-27', c: 600 }, { d: '2026-12-04', c: 606 }];
  const ief = [{ d: '2026-11-27', c: 95 }, { d: '2026-12-04', c: 94.05 }];
  const first = { at: '2026-11-30T15:20:00Z', asOf: '2026-11-27', equity: 100000, weights: { SPY: 0.2, TLT: -0.1 }, gross: 0.3, orders: [], skipped: [], history: [] };
  const second = { ...first, at: '2026-12-07T15:20:00Z', asOf: '2026-12-04', equity: 101000, history: [{ d: '2026-11-30', equity: 100000 }, { d: '2026-12-02', equity: 99000 }, { d: '2026-12-04', equity: 101000 }], spy, ief };
  const p = trendPerformance([{ dryRun: true, ...first }, first, second]);
  assert.ok(Math.abs(p.ret - 0.01) < 1e-12);
  assert.ok(Math.abs(p.worst + 0.01) < 1e-12);
  assert.ok(Math.abs(p.spy - 0.01) < 1e-12);
  assert.ok(Math.abs(p.sixtyForty - (0.6 * 0.01 + 0.4 * -0.01)) < 1e-12);
  assert.equal(p.weeks, 2);
  const page = trendPage([first, second]);
  assert.match(page, /\*\*Since 2026-11-27 \(2 rebalances\): \+1\.0%, worst dip -1\.0%\. Same days: SPY \+1\.0%, 60\/40 \+0\.2%\.\*\*/);
  assert.match(page, /\| 2026-11-30 \| trend \| \$100,000 \| 1 \/ 1 \| 30% \| \+SPY 20%, −TLT 10% \| 0 \|/);
});

test('flips: the reopen waits for the close to fill; held back if it never does, or if the close is refused', async () => {
  const quick = { fillWaitMs: 6, pollMs: 2, sleep: async () => {} };
  // The close fills: Alpaca is asked about it before the reopen goes out.
  let f = fakeAlpaca({ positions: [{ symbol: 'TLT', qty: '10' }] });
  try {
    const r = await rebalanceTrend({ settings: R, e, now: NOW, log: () => {}, ...quick });
    const tlt = f.calls.filter((c) => (c.body?.symbol === 'TLT') || c.path.startsWith('/v2/orders/'));
    assert.deepEqual(tlt.map((c) => `${c.method} ${c.body ? c.body.side : 'status'}`), ['POST sell', 'GET status', 'POST sell']);
    const close = r.orders.find((o) => o.symbol === 'TLT' && o.why === 'close before flipping');
    assert.equal(close.status, 'filled');
    assert.ok(!r.orders.some(orderFailed));
  } finally {
    f.restore();
  }
  // The close is still open when time runs out: the reopen is not sent, and the message says so.
  f = fakeAlpaca({ positions: [{ symbol: 'TLT', qty: '10' }], fill: 'new' });
  try {
    const r = await rebalanceTrend({ settings: R, e, now: NOW, log: () => {}, ...quick });
    const posts = f.calls.filter((c) => c.method === 'POST' && c.body.symbol === 'TLT');
    assert.equal(posts.length, 1, 'only the close went out');
    const open = r.orders.find((o) => o.symbol === 'TLT' && o.flip);
    assert.match(open.status, /^not sent: the close was still "new" after 0 seconds/);
    assert.ok(orderFailed(open));
    assert.match(r.notes.join('\n'), /TLT: the close was still "new".*so the short side was not opened\. A forced run \(force\) finishes it\./);
    assert.match(trendMessage(r, null), /orders \(1 failed or held back\)/);
  } finally {
    f.restore();
  }
  // A close Alpaca refuses: its reason is shown, and the reopen is held back.
  f = fakeAlpaca({ positions: [{ symbol: 'TLT', qty: '10' }], refuse: (b) => b.symbol === 'TLT' });
  try {
    const r = await rebalanceTrend({ settings: R, e, now: NOW, log: () => {}, ...quick });
    const [close, open] = r.orders.filter((o) => o.symbol === 'TLT');
    assert.equal(close.status, 'failed: alpaca: HTTP 403 potential wash trade detected. use complex orders');
    assert.equal(open.status, 'not sent: the close was refused');
    assert.equal(f.calls.filter((c) => c.method === 'POST' && c.body.symbol === 'TLT').length, 1);
  } finally {
    f.restore();
  }
});

test("Alpaca's own reason is shown; only a bare 401/403 is put down to the keys", () => {
  assert.equal(alpacaReason(403, '{"code":40310000,"message":"potential wash trade detected. use complex orders"}'), 'potential wash trade detected. use complex orders');
  assert.equal(alpacaReason(422, '{"message":"qty must be > 0"}'), 'qty must be > 0');
  assert.equal(alpacaReason(403, '{"message":"forbidden."}'), 'forbidden.: keys refused (are they the PAPER keys?)');
  assert.equal(alpacaReason(403, ''), 'keys refused (are they the PAPER keys?)');
  assert.equal(alpacaReason(401, '{"message":"request is not authorized"}'), 'request is not authorized: keys refused (are they the PAPER keys?)');
  assert.equal(alpacaReason(500, '<html>Bad gateway</html>'), '<html>Bad gateway</html>');
});

test('a repeat run the same day is its own record: sorted by time, its own row, one rebalance day', () => {
  const base = { asOf: '2026-12-04', equity: 100000, weights: { SPY: 0.2 }, gross: 0.2, orders: [], skipped: [], history: [{ d: '2026-12-07', equity: 100000 }] };
  const first = { ...base, at: '2026-12-07T17:38:10Z', orders: [{}, {}] };
  const repeat = { ...base, at: '2026-12-07T17:39:52Z', orders: [{}] };
  const earlier = { ...base, at: '2026-11-30T15:20:00Z', asOf: '2026-11-27' };
  // Saved as 2026-12-07-2.json, the repeat sorts before 2026-12-07.json by name; by time it comes after.
  const sorted = byTime([earlier, repeat, first]);
  assert.deepEqual(sorted.map((r) => r.at), [earlier.at, first.at, repeat.at]);
  assert.deepEqual(byTime([{ x: 1 }, { at: 'b' }]), [{ x: 1 }, { at: 'b' }], 'records without times keep their order');
  assert.equal(trendPerformance(sorted).weeks, 2);
  const page = trendPage(sorted);
  assert.match(page, /\| 2026-12-07 \| trend \| \$100,000 \| 1 \/ 0 \| 20% \| \+SPY 20% \| 2 \|/);
  assert.match(page, /\| 2026-12-07 \(repeat run\) \| trend \| \$100,000 \| 1 \/ 0 \| 20% \| \+SPY 20% \| 1 \|/);
});

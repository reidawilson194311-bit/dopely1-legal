import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normCdf, normInv, sharpe, cagr, maxDrawdown, moments, deflatedSharpe, expectedMaxSharpe, pbo } from '../src/research/stats.js';
import { runDaily, benchmark } from '../src/research/backtest.js';
import { makePanel } from '../src/research/history.js';
import { dailyVariants, indicators } from '../src/research/strategies.js';
import { walkForward, judge } from '../src/research/validate.js';
import { simulateTrades } from '../src/research/intraday.js';

/** A small deterministic random generator, so the tests never flake. */
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}
const gauss = (r) => Math.sqrt(-2 * Math.log(r() || 1e-12)) * Math.cos(2 * Math.PI * r());

test('normal distribution helpers', () => {
  assert.ok(Math.abs(normCdf(0) - 0.5) < 1e-7);
  assert.ok(Math.abs(normCdf(1.959964) - 0.975) < 1e-6);
  assert.ok(Math.abs(normInv(0.975) - 1.959964) < 1e-5);
  assert.ok(Math.abs(normInv(0.01) + 2.326348) < 1e-5);
  for (const p of [0.001, 0.2, 0.5, 0.8, 0.999]) assert.ok(Math.abs(normCdf(normInv(p)) - p) < 1e-6);
});

test('return statistics', () => {
  assert.equal(sharpe([0.01, 0.01, 0.01]), 0);
  assert.ok(Math.abs(cagr(Array(365).fill(0.001), 365) - (1.001 ** 365 - 1)) < 1e-9);
  assert.ok(Math.abs(maxDrawdown([0.1, -0.5, 0.2]) + 0.5) < 1e-9);
  const r = rng(1);
  const m = moments(Array.from({ length: 20000 }, () => gauss(r)));
  assert.ok(Math.abs(m.skew) < 0.1 && Math.abs(m.kurt - 3) < 0.2);
});

test('deflated Sharpe: more trials raise the bar, real skill clears it', () => {
  assert.ok(expectedMaxSharpe(100, 0.01) > expectedMaxSharpe(10, 0.01));
  assert.equal(expectedMaxSharpe(1, 0.01), 0);
  const r = rng(7);
  const noise = Array.from({ length: 1000 }, () => gauss(r) * 0.01);
  const skill = Array.from({ length: 1000 }, () => 0.003 + gauss(r) * 0.01);
  assert.ok(deflatedSharpe(noise, 100, 0.001).dsr < 0.5);
  assert.ok(deflatedSharpe(skill, 100, 0.001).dsr > 0.95);
});

test('probability of overfitting: about a coin flip on noise, near zero when one variant really is better', () => {
  // One noise sample can land anywhere; averaged over many it sits near 0.5.
  const ps = [];
  for (let seed = 1; seed <= 20; seed++) {
    const r = rng(seed);
    ps.push(pbo(Array.from({ length: 20 }, () => Array.from({ length: 1000 }, () => gauss(r) * 0.01))));
  }
  const avg = ps.reduce((a, b) => a + b, 0) / ps.length;
  assert.ok(avg > 0.35 && avg < 0.65, `noise pbo averages ${avg}`);
  const r = rng(3);
  const noise = Array.from({ length: 20 }, () => Array.from({ length: 1000 }, () => gauss(r) * 0.01));
  const real = noise.map((x) => [...x]);
  real[4] = real[4].map((v) => v + 0.004);
  assert.ok(pbo(real) < 0.05);
  assert.equal(pbo([noise[0]]), null);
});

/** Two symbols, prices given by close series; opens equal the previous close plus a gap. */
function panelOf(closes, gap = 0) {
  const bars = new Map();
  for (const [s, cs] of Object.entries(closes)) {
    bars.set(s, cs.map((c, i) => ({ d: `2020-01-${String(i + 1).padStart(2, '0')}`, o: i ? cs[i - 1] * (1 + gap) : c, c })));
  }
  return makePanel(bars);
}

test('backtest trades at the next open, never at the close it decided on', () => {
  // A rule that buys on day 0 and knows nothing else. Day 1 opens 10% higher
  // than day 0's close: a backtest that filled at day 0's close would book it.
  const p = panelOf({ A: [100, 110, 110] }, 0.1);
  const res = runDaily(p, (t) => (t === 0 ? { A: 1 } : null), { costRate: 0 });
  assert.equal(res.returns.length, 2);
  assert.ok(Math.abs(res.returns[0]) < 1e-12, 'the overnight jump is not captured');
  assert.equal(res.entries[0], 1);
});

test('backtest charges costs on what changes hands and lets holdings drift', () => {
  const p = panelOf({ A: [100, 100, 100], B: [100, 100, 100] });
  const res = runDaily(p, (t) => (t === 0 ? { A: 0.5, B: 0.5 } : t === 1 ? { A: 1 } : null), { costRate: 0.01 });
  assert.ok(Math.abs(res.returns[0] + 0.01) < 1e-12); // bought 100% of the account
  assert.ok(Math.abs(res.returns[1] + 0.01) < 1e-12); // sold B (0.5) and bought A (0.5)
  assert.ok(Math.abs(res.turnover - 2) < 1e-12);
  const up = panelOf({ A: [100, 200, 200] });
  const b = runDaily(up, (t) => (t === 0 ? { A: 0.5 } : null), { costRate: 0 });
  assert.ok(Math.abs(b.returns[0] - 0.5) < 1e-12); // half the account doubled
});

test('equal-weight benchmark holds everything that trades', () => {
  const p = panelOf({ A: [100, 110, 121], B: [100, 100, 100] });
  const b = benchmark(p, { costRate: 0 });
  assert.ok(Math.abs(b.returns[0] - 0.05) < 1e-12);
});

test('every daily strategy family runs on a real-shaped panel without peeking or crashing', () => {
  const r = rng(11);
  const n = 400;
  const closes = {};
  for (const s of ['A', 'B', 'C']) {
    let p = 100;
    closes[s] = Array.from({ length: n }, () => (p *= 1 + 0.0005 + gauss(r) * 0.02));
  }
  const bars = new Map(Object.entries(closes).map(([s, cs]) => [s, cs.map((c, i) => ({ d: new Date(Date.UTC(2020, 0, 1) + i * 86_400_000).toISOString().slice(0, 10), o: i ? cs[i - 1] : c, c }))]));
  const panel = makePanel(bars);
  const variants = dailyVariants({ universe: 'x', periodsPerYear: 365, targetVol: 0.5 });
  assert.equal(variants.length, 28);
  assert.equal(new Set(variants.map((v) => v.name)).size, 28);
  for (const v of variants) {
    const res = runDaily(panel, v.make(panel), { costRate: 0.001 });
    assert.equal(res.returns.length, n - 1, v.name);
    assert.ok(res.returns.every(Number.isFinite), v.name);
  }
  // Looking ahead would show up as a decision that changes when the future does.
  const ind = indicators(panel);
  const sma = ind.sma('A', 50)[100];
  closes.A[101] = 1e9;
  const padded = closes.A.map((c, i) => ({ d: String(i).padStart(4, '0'), o: c, c }));
  assert.equal(indicators(makePanel(new Map([['A', padded]]))).sma('A', 50)[100], sma);
});

test('walk-forward picks on the past and is scored on the future', () => {
  const dates = Array.from({ length: 40 }, (_, i) => `d${i}`);
  // "early" wins the first half and loses after; "late" the opposite.
  const early = { name: 'early', returns: dates.map((_, i) => (i < 20 ? 0.01 + (i % 2) * 0.001 : -0.01 - (i % 2) * 0.001)), entries: dates.map(() => 1) };
  const late = { name: 'late', returns: dates.map((_, i) => (i < 20 ? -0.01 - (i % 2) * 0.001 : 0.01 + (i % 2) * 0.001)), entries: dates.map(() => 0) };
  const wf = walkForward({ dates, variants: [early, late], isLen: 20, oosLen: 10 });
  assert.equal(wf.windows[0].pick, 'early'); // the past said early...
  assert.ok(wf.windows[0].ret < 0); // ...and the future punished it
  assert.equal(wf.windows[1].pick, 'late');
  assert.equal(wf.returns.length, 20);
  assert.equal(wf.trades, 10);
});

test('judge fails a strategy that loses out of sample, and sizes one that passes', () => {
  const r = rng(5);
  const days = 1500;
  const dates = Array.from({ length: days }, (_, i) => `d${i}`);
  // Settings that really differ: picking on the past should carry into the future.
  const good = Array.from({ length: 6 }, (_, k) => ({ name: `g${k}`, returns: dates.map(() => 0.0015 + k * 0.001 + gauss(r) * 0.01), entries: dates.map(() => 1) }));
  const gates = { MIN_OOS_SHARPE: 0.5, MIN_WINDOWS_POSITIVE: 0.6, MIN_DSR: 0.95, MAX_PBO: 0.5, COST_STRESS: 2, MIN_OOS_TRADES: 30 };
  const risk = { TARGET_PORTFOLIO_VOL: 0.12, KELLY_FRACTION: 0.25 };
  const wf = walkForward({ dates, variants: good, isLen: 500, oosLen: 125 });
  const j = judge({ wf, wfStress: wf, matrix: good.map((v) => v.returns), trials: 6, srVariance: 0.0001, periodsPerYear: 252, gates, risk, benchmark: null });
  assert.equal(j.verdict, 'PASS', JSON.stringify(j.gates));
  assert.ok(j.sizing.exposure > 0 && j.sizing.exposure <= 1);
  const bad = good.map((v) => ({ ...v, returns: v.returns.map((x) => -x) }));
  const wfBad = walkForward({ dates, variants: bad, isLen: 500, oosLen: 125 });
  const jb = judge({ wf: wfBad, wfStress: wfBad, matrix: bad.map((v) => v.returns), trials: 6, srVariance: 0.0001, periodsPerYear: 252, gates, risk, benchmark: null });
  assert.equal(jb.verdict, 'FAIL');
  assert.equal(jb.sizing, null);
});

test('intraday simulation: next-bar fill, stop, trail from earlier highs, time limit, fees', () => {
  const flat = (n, p = 100) => Array.from({ length: n }, (_, i) => ({ d: 'x', o: p, h: p, l: p, c: p, t: i }));
  const params = { pass: 74, stopPct: -1, trailPct: 1, maxHoldBars: 5, feePct: 0, slipBps: 0 };
  // Signal at bar 47 only.
  const scores = (n) => Array.from({ length: n }, (_, i) => (i === 47 ? 90 : 0));

  const stopBars = flat(60);
  stopBars[49] = { ...stopBars[49], l: 98.5 }; // falls through the 99 stop
  assert.deepEqual(simulateTrades(stopBars, scores(60), params).map((t) => Math.round(t.ret * 1000) / 1000), [-0.01]);

  const trailBars = flat(60);
  trailBars[49] = { ...trailBars[49], h: 103, c: 103 };
  trailBars[50] = { ...trailBars[50], o: 103, l: 101, c: 101 }; // 103 * 0.99 = 101.97 is the trail
  const tr = simulateTrades(trailBars, scores(60), params);
  assert.ok(Math.abs(tr[0].ret - (101.97 / 100 - 1)) < 1e-9);

  const timeBars = flat(60);
  assert.equal(simulateTrades(timeBars, scores(60), params).length, 1);

  const fees = simulateTrades(flat(60), scores(60), { ...params, feePct: 0.6 });
  assert.ok(Math.abs(fees[0].ret - (0.994 ** 2 - 1)) < 1e-9); // 1.2% round trip with nothing moving
});

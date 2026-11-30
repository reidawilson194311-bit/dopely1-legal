import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runDaily, fixedMix } from '../src/research/backtest.js';
import { makePanel } from '../src/research/history.js';
import { indicators, trendTargets, rotationTargets, multiAssetVariants, portfolioVol, EVIDENCE, TIER_ORDER } from '../src/research/strategies.js';
import { sleeveReturns, sleeveWeights, blendTargets, blendStrategy, BLEND_START } from '../src/research/blend.js';
import { sharpePrecision } from '../src/research/validate.js';

const day = (i) => new Date(Date.UTC(2016, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);
/** A panel from close series; each open is the previous close. */
function panelOf(series) {
  return makePanel(new Map(Object.entries(series).map(([s, cs]) => [s, cs.map((c, i) => ({ d: day(i), o: i ? cs[i - 1] : c, c }))])));
}
/** Wiggly but trending prices, so volatility is never zero. */
const trending = (n, drift, wiggle = 0.01, start = 100) =>
  Array.from({ length: n }, (_, i) => start * (1 + drift) ** i * (1 + (i % 2 ? wiggle : -wiggle)));

test('a short position loses when the price rises, and pays to borrow', () => {
  const p = panelOf({ A: [100, 100, 110] });
  const res = runDaily(p, (t) => (t === 0 ? { A: -0.5 } : null), { costRate: 0, borrowRate: 0.252, periodsPerYear: 252 });
  // Day 1: flat price, but 0.1% a day borrow on half the book.
  assert.ok(Math.abs(res.returns[0] + 0.0005) < 1e-12);
  // Day 2: up 10% while short half the book: about -5%, then the borrow.
  assert.ok(Math.abs(res.returns[1] - (0.95 * (1 - 0.0005 * (0.5 * 1.1 / 0.95) / 0.5) - 1)) < 1e-3);
  assert.equal(res.entries[0], 1);
  const flip = runDaily(panelOf({ A: [100, 100, 100] }), (t) => (t === 0 ? { A: 0.5 } : { A: -0.5 }), { costRate: 0.01 });
  assert.equal(flip.entries[1], 1, 'going from long to short counts as a new position');
  assert.ok(Math.abs(flip.turns[1] - 1) < 1e-12, 'and trades the whole swing');
});

test('diversified trend: long what is rising, short what is falling, each sized by its risk, never levered', () => {
  const n = 320;
  const p = panelOf({
    UP: trending(n, 0.002, 0.004), // steady riser, calm
    DOWN: trending(n, -0.002, 0.004), // steady faller
    WILD: trending(n, 0.002, 0.03), // riser with big swings
  });
  const ind = indicators(p);
  const t = n - 1;
  const ls = trendTargets(p, ind, t, { longShort: true, targetVol: 0.1, periodsPerYear: 252 });
  assert.ok(ls.UP > 0 && ls.WILD > 0 && ls.DOWN < 0);
  assert.ok(ls.UP > ls.WILD, 'the calmer market gets the bigger position');
  assert.ok(Object.values(ls).reduce((a, x) => a + Math.abs(x), 0) <= 1 + 1e-9, 'gross exposure never above 1');
  const lo = trendTargets(p, ind, t, { longShort: false, targetVol: 0.1, periodsPerYear: 252 });
  assert.equal(lo.DOWN, undefined, 'long-only skips the falling market');
  assert.deepEqual(trendTargets(p, ind, 100, { longShort: true, targetVol: 0.1, periodsPerYear: 252 }), {}, 'needs a year of history');
});

test('trend targets aim at the volatility target when that needs no leverage', () => {
  const n = 320;
  const p = panelOf({ A: trending(n, 0.003, 0.03), B: trending(n, 0.003, 0.03, 50) });
  const w = trendTargets(p, indicators(p), n - 1, { longShort: true, targetVol: 0.05, periodsPerYear: 252 });
  assert.ok(Math.abs(portfolioVol(w, p, n - 1, 60, 252) - 0.05) < 1e-6);
});

test('the multi-asset variants are the published design plus a small grid, and run end to end', () => {
  const vs = multiAssetVariants({ universe: 'multi-asset', periodsPerYear: 252 });
  assert.equal(vs.length, 5);
  assert.equal(vs[0].name, 'as-published:diversified-trend');
  assert.deepEqual(multiAssetVariants({ universe: 'etf', periodsPerYear: 252 }), []);
  const n = 400;
  const p = panelOf({ A: trending(n, 0.001, 0.01), B: trending(n, -0.001, 0.01), C: trending(n, 0.0005, 0.02) });
  for (const v of vs) {
    const r = runDaily(p, v.make(p), { costRate: 0.0008, borrowRate: 0.01 });
    assert.ok(r.returns.every(Number.isFinite), v.name);
  }
});

test('equal-risk sleeves lean toward the calmer one, decided on past data only', () => {
  const n = 100;
  const calm = Array.from({ length: n }, (_, i) => (i % 2 ? 0.001 : -0.001));
  const wild = Array.from({ length: n }, (_, i) => (i % 2 ? 0.003 : -0.003));
  assert.equal(sleeveWeights([calm, wild], 10, 20), null, 'no weights before a full window');
  // With 3x the swings, the wild one gets a quarter of the weight.
  const w = sleeveWeights([calm, wild], 50, 20);
  assert.ok(Math.abs(w[0] - 0.75) < 1e-9 && Math.abs(w[1] - 0.25) < 1e-9);
  // Day 50's decision reads returns up to index 49 (day 50), nothing after.
  const later = [...wild];
  for (let i = 50; i < n; i++) later[i] = 0.5;
  assert.deepEqual(sleeveWeights([calm, later], 50, 20), w);
  // A sleeve that held nothing the whole window gets nothing.
  assert.deepEqual(sleeveWeights([calm, Array(n).fill(0)], 50, 20), [1, 0]);
});

test('momentum rotation: the k strongest over the lookback, a 1/k share each', () => {
  const n = 300;
  const p = panelOf({ A: trending(n, 0.002), B: trending(n, 0.001), C: trending(n, -0.001), D: trending(n, 0.003) });
  const ind = indicators(p);
  assert.deepEqual(rotationTargets(p, ind, 299, { lookback: 252, k: 2 }), { D: 0.5, A: 0.5 });
  assert.deepEqual(Object.keys(rotationTargets(p, ind, 299, { lookback: 252, k: 4, absolute: true })).sort(), ['A', 'B', 'D']);
});

test('the blend nets three equal-risk sleeves into one unlevered book, monthly', () => {
  const n = 420;
  const p = panelOf({
    SPY: trending(n, 0.0006, 0.008),
    QQQ: trending(n, 0.0009, 0.012),
    TLT: trending(n, -0.0005, 0.006),
    GLD: trending(n, 0.0004, 0.01),
    UUP: trending(n, -0.0002, 0.003),
  });
  const ind = indicators(p);
  const returns = sleeveReturns(p, { costRate: 0.0008, borrowRate: 0.01 });
  assert.equal(returns.length, 3);
  assert.equal(blendTargets(p, ind, BLEND_START - 1, { returns }), null, 'not before a year of signals plus a risk window');
  const t = n - 2;
  const b = blendTargets(p, ind, t, { returns });
  assert.ok(Math.abs(b.sleeveWeights.reduce((a, x) => a + x, 0) - 1) < 1e-12);
  // Fund by fund, the book is the sleeves added up at their weights.
  for (const s of p.symbols) {
    const want = b.sleeves.reduce((a, sl, k) => a + b.sleeveWeights[k] * (sl[s] || 0), 0);
    assert.ok(Math.abs((b.weights[s] || 0) - want) < 1e-12, s);
  }
  assert.ok(b.weights.TLT < 0, 'the falling bond fund is short');
  assert.ok(b.weights.SPY > b.sleeves[0].SPY * b.sleeveWeights[0], 'SPY is held by more than one sleeve');
  assert.ok(Object.values(b.weights).reduce((a, x) => a + Math.abs(x), 0) <= 1 + 1e-9, 'no leverage');
  // As a strategy: nothing until it can decide, then a trade every 21 days.
  const r = runDaily(p, blendStrategy(p, { returns }), { costRate: 0.0008, borrowRate: 0.01 });
  const tradeDays = r.turns.map((x, i) => (x > 0 ? i : -1)).filter((i) => i >= 0);
  assert.equal(tradeDays[0], BLEND_START);
  assert.ok(tradeDays.every((d, i) => i === 0 || d - tradeDays[i - 1] === 21));
});

test('a 60/40 mix is the yardstick for the multi-asset universe', () => {
  const p = panelOf({ SPY: [100, 110, 110], IEF: [100, 100, 100] });
  const r = fixedMix(p, { SPY: 0.6, IEF: 0.4 }, { costRate: 0 });
  assert.ok(Math.abs(r.returns[0] - 0.06) < 1e-12);
});

test('how much data a Sharpe ratio needs (Lo 2002)', () => {
  const p = sharpePrecision(0.5, 10);
  assert.ok(Math.abs(p.high - p.low - 2 * 1.96 * Math.sqrt(1.125 / 10)) < 1e-12);
  assert.ok(Math.abs(p.yearsNeeded - 17.29) < 0.01, `${p.yearsNeeded}`); // about 17 years to show 0.5 is not luck
  assert.equal(sharpePrecision(-0.2, 10).yearsNeeded, null);
});

test('every family the research desk runs has an evidence rating', () => {
  for (const [family, [tier, why]] of Object.entries(EVIDENCE)) {
    assert.ok(tier in TIER_ORDER, family);
    assert.ok(why.length > 10, family);
  }
  for (const f of ['trend-average', 'trend-breakout', 'momentum-rotation', 'mean-reversion', 'crypto-desk-rules', 'diversified-trend', 'blend:trend+momentum+hold']) {
    assert.ok(EVIDENCE[f], f);
  }
});

import { runDaily, holdOne } from './backtest.js';
import { indicators, trendTargets, rotationTargets } from './strategies.js';

/**
 * The blend: three return sources that tend not to move together, held at
 * equal risk (Asness, Moskowitz and Pedersen 2013: low-correlation premia are
 * stronger combined than alone).
 *
 *   1. trend: diversified trend following, long/short, 10% volatility target
 *      (Hurst, Ooi and Pedersen 2017), exactly trendTargets
 *   2. momentum: the 3 strongest of the funds over the last 12 months, a third each
 *   3. SPY: plain US stocks
 *
 * Each sleeve gets the inverse of its own volatility over the last 63 trading
 * days, so each carries the same risk, and the three are added up fund by fund
 * into one book. A fund one sleeve shorts and another holds nets to the
 * difference. Gross exposure stays at or under 1 (no leverage): every sleeve
 * does, and the sleeve weights add up to 1.
 *
 * The research desk and the paper desk both call blendTargets, so the book
 * traded is the book tested: rebalanced monthly, with costs charged on the
 * combined book's actual turnover.
 */
export const BLEND = { lookback: 63, every: 21, warmup: 252, momentumLookback: 252, momentumTop: 3, trendVol: 0.1 };

/** First day the blend can trade: a year for the signals, then a full risk window for every sleeve. */
export const BLEND_START = BLEND.warmup + BLEND.lookback;

/** A sleeve that decides at the year mark and every `every` days after, like the published monthly rules. */
function monthly(pick, every = BLEND.every) {
  let last = -Infinity;
  return (t) => {
    if (t < BLEND.warmup || t - last < every) return null;
    last = t;
    return pick(t);
  };
}

/**
 * Each sleeve's daily returns run on its own, which is what sizes the sleeves.
 * returns[k][i] is sleeve k's return on day i + 1.
 */
export function sleeveReturns(panel, { costRate, borrowRate = 0, noShort = [], targetVol = BLEND.trendVol, periodsPerYear = 252 }) {
  const ind = indicators(panel);
  const opts = { costRate, borrowRate, periodsPerYear };
  return [
    runDaily(panel, monthly((t) => trendTargets(panel, ind, t, { longShort: true, targetVol, periodsPerYear, noShort })), opts).returns,
    runDaily(panel, monthly((t) => rotationTargets(panel, ind, t, { lookback: BLEND.momentumLookback, k: BLEND.momentumTop })), opts).returns,
    holdOne(panel, 'SPY', { costRate }).returns,
  ];
}

/**
 * Equal-risk weights for the sleeves when deciding at day t's close: each the
 * inverse of its volatility over the `lookback` days up to and including day
 * t, and nothing later. A sleeve that held nothing all window gets nothing.
 * Null until every sleeve has a full window.
 */
export function sleeveWeights(returns, t, lookback = BLEND.lookback) {
  const vols = returns.map((r) => {
    const win = r.slice(Math.max(0, t - lookback), t);
    if (win.length < lookback) return null;
    const m = win.reduce((a, b) => a + b, 0) / win.length;
    return Math.sqrt(win.reduce((a, b) => a + (b - m) ** 2, 0) / (win.length - 1));
  });
  if (vols.some((v) => v == null)) return null;
  const inv = vols.map((v) => (v > 0 ? 1 / v : 0));
  const total = inv.reduce((a, b) => a + b, 0);
  return total > 0 ? inv.map((x) => x / total) : null;
}

/**
 * The blended book on day t: { weights, sleeves, sleeveWeights }, or null
 * before there is enough history. `returns` comes from sleeveReturns on the
 * same panel.
 */
export function blendTargets(panel, ind, t, { returns, noShort = [], targetVol = BLEND.trendVol, periodsPerYear = 252 }) {
  if (t < BLEND_START) return null;
  const w = sleeveWeights(returns, t);
  if (!w) return null;
  const sleeves = [
    trendTargets(panel, ind, t, { longShort: true, targetVol, periodsPerYear, noShort }),
    rotationTargets(panel, ind, t, { lookback: BLEND.momentumLookback, k: BLEND.momentumTop }),
    panel.close.SPY?.[t] ? { SPY: 1 } : {},
  ];
  const weights = {};
  sleeves.forEach((sleeve, k) => {
    for (const [s, x] of Object.entries(sleeve)) weights[s] = (weights[s] || 0) + w[k] * x;
  });
  for (const s of Object.keys(weights)) if (Math.abs(weights[s]) < 1e-9) delete weights[s];
  return { weights, sleeves, sleeveWeights: w };
}

/** The blend as a runDaily strategy: the whole book rebalanced every `every` days. */
export function blendStrategy(panel, { returns, noShort = [], targetVol = BLEND.trendVol, periodsPerYear = 252, every = BLEND.every }) {
  const ind = indicators(panel);
  let last = -Infinity;
  return (t) => {
    if (t - last < every) return null;
    const b = blendTargets(panel, ind, t, { returns, noShort, targetVol, periodsPerYear });
    if (!b) return null;
    last = t;
    return b.weights;
  };
}

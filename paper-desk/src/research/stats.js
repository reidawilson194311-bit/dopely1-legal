/**
 * The statistics the Validator relies on. Returns are simple per-period
 * returns (daily for the daily strategies). Sharpe ratios are per period
 * unless a function says it annualizes.
 */

export const mean = (x) => (x.length ? x.reduce((a, b) => a + b, 0) / x.length : 0);

export function std(x) {
  if (x.length < 2) return 0;
  const m = mean(x);
  return Math.sqrt(x.reduce((a, b) => a + (b - m) ** 2, 0) / (x.length - 1));
}

/** Skewness and (non-excess) kurtosis, population moments. A normal series gives 0 and 3. */
export function moments(x) {
  const m = mean(x);
  const n = x.length;
  const m2 = x.reduce((a, b) => a + (b - m) ** 2, 0) / n;
  const m3 = x.reduce((a, b) => a + (b - m) ** 3, 0) / n;
  const m4 = x.reduce((a, b) => a + (b - m) ** 4, 0) / n;
  return { skew: m2 > 0 ? m3 / m2 ** 1.5 : 0, kurt: m2 > 0 ? m4 / m2 ** 2 : 3 };
}

/** Per-period Sharpe ratio, against zero (cash is assumed to earn nothing). */
export const sharpe = (x) => {
  const s = std(x);
  return s > 0 ? mean(x) / s : 0;
};

export const annualSharpe = (x, periodsPerYear) => sharpe(x) * Math.sqrt(periodsPerYear);

/** Compound annual growth rate of a return series. */
export function cagr(x, periodsPerYear) {
  if (!x.length) return 0;
  const growth = x.reduce((g, r) => g * (1 + r), 1);
  return growth > 0 ? growth ** (periodsPerYear / x.length) - 1 : -1;
}

/** Largest fall from a running peak of the equity curve, as a negative fraction. */
export function maxDrawdown(x) {
  let eq = 1;
  let peak = 1;
  let worst = 0;
  for (const r of x) {
    eq *= 1 + r;
    peak = Math.max(peak, eq);
    worst = Math.min(worst, eq / peak - 1);
  }
  return worst;
}

/** Standard normal CDF (Abramowitz-Stegun 7.1.26 on erf, |error| < 1.5e-7). */
export function normCdf(z) {
  const t = 1 / (1 + 0.3275911 * (Math.abs(z) / Math.SQRT2));
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(z * z) / 2);
  return z >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

/** Inverse standard normal CDF (Acklam's rational approximation, |error| < 1.2e-9). */
export function normInv(p) {
  if (p <= 0) return -Infinity;
  if (p >= 1) return Infinity;
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const lo = 0.02425;
  if (p < lo) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > 1 - lo) return -normInv(1 - p);
  const q = p - 0.5;
  const r = q * q;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

const EULER = 0.5772156649015329;

/**
 * The Sharpe ratio you would expect from the best of `trials` strategies
 * that have no skill at all, when their Sharpe ratios vary by `srVariance`
 * (Bailey and Lopez de Prado, 2014). Per period.
 */
export function expectedMaxSharpe(trials, srVariance) {
  if (trials < 2) return 0;
  return Math.sqrt(srVariance) * ((1 - EULER) * normInv(1 - 1 / trials) + EULER * normInv(1 - 1 / (trials * Math.E)));
}

/**
 * Deflated Sharpe Ratio: the probability that a strategy's true Sharpe is
 * above what luck alone would produce, given how many strategies were tried
 * and how fat-tailed its returns are. 0.95 means 95% confident it is skill.
 */
export function deflatedSharpe(returns, trials, srVariance) {
  const sr = sharpe(returns);
  const sr0 = expectedMaxSharpe(trials, srVariance);
  const { skew, kurt } = moments(returns);
  const denom = Math.sqrt(Math.max(1e-12, 1 - skew * sr + ((kurt - 1) / 4) * sr * sr));
  return { dsr: normCdf(((sr - sr0) * Math.sqrt(returns.length - 1)) / denom), sr, sr0 };
}

/**
 * Probability of Backtest Overfitting by combinatorially symmetric
 * cross-validation (Bailey, Borwein, Lopez de Prado and Zhu, 2017).
 * `matrix` is one return series per variant, all the same length. The
 * history is cut into `blocks` pieces; for every way of choosing half of them
 * as "in sample", the best variant in sample is ranked out of sample. PBO is
 * how often that winner lands in the bottom half. Near 0: the selection
 * carries over. Near 0.5 or above: it was luck.
 */
export function pbo(matrix, blocks = 10) {
  const n = matrix.length;
  if (n < 2) return null;
  const T = Math.min(...matrix.map((r) => r.length));
  const size = Math.floor(T / blocks);
  if (size < 5) return null;
  // Per variant, per block: sum, sum of squares, count. Every split's Sharpe comes from these.
  const stats = matrix.map((r) =>
    Array.from({ length: blocks }, (_, b) => {
      let s = 0;
      let s2 = 0;
      for (let i = b * size; i < (b + 1) * size; i++) {
        s += r[i];
        s2 += r[i] * r[i];
      }
      return [s, s2, size];
    }),
  );
  const sr = (v, set) => {
    let s = 0;
    let s2 = 0;
    let c = 0;
    for (const b of set) {
      s += stats[v][b][0];
      s2 += stats[v][b][1];
      c += stats[v][b][2];
    }
    const m = s / c;
    const sd = Math.sqrt(Math.max(0, s2 / c - m * m));
    return sd > 0 ? m / sd : 0;
  };
  let below = 0;
  let total = 0;
  for (const combo of combinations(blocks, blocks / 2)) {
    const inSet = new Set(combo);
    const outSet = [...Array(blocks).keys()].filter((b) => !inSet.has(b));
    let best = 0;
    let bestSr = -Infinity;
    for (let v = 0; v < n; v++) {
      const x = sr(v, combo);
      if (x > bestSr) {
        bestSr = x;
        best = v;
      }
    }
    const oos = Array.from({ length: n }, (_, v) => sr(v, outSet));
    const rank = oos.filter((x) => x < oos[best]).length + 1; // 1 = worst
    const omega = rank / (n + 1);
    if (Math.log(omega / (1 - omega)) <= 0) below++;
    total++;
  }
  return below / total;
}

function* combinations(n, k, start = 0, acc = []) {
  if (acc.length === k) {
    yield acc;
    return;
  }
  for (let i = start; i <= n - (k - acc.length); i++) yield* combinations(n, k, i + 1, [...acc, i]);
}

/**
 * The Alpha Researcher's list: every hypothesis is written down here, with
 * its settings, BEFORE any test runs. Each family has a reason to exist in the
 * published research, and a small grid of settings. Every variant counts as a
 * trial for the deflated Sharpe test, so adding variants makes passing harder.
 *
 * A variant is { family, name, params, make(panel) -> decide(t) }. decide may
 * only read data at or before index t; the backtester trades at t+1's open.
 */

/** Per-symbol helpers over a panel, computed once and read by index. */
export function indicators(panel) {
  const cache = new Map();
  const get = (key, fn) => {
    if (!cache.has(key)) cache.set(key, fn());
    return cache.get(key);
  };
  const series = (s) => panel.close[s];
  return {
    /** Simple moving average of the close over n days ending at t, or null without n days. */
    sma: (s, n) =>
      get(`sma:${s}:${n}`, () => {
        const c = series(s);
        const out = new Array(c.length).fill(null);
        let sum = 0;
        let count = 0;
        for (let i = 0; i < c.length; i++) {
          if (c[i] == null) {
            sum = 0;
            count = 0;
            continue;
          }
          sum += c[i];
          count++;
          if (count > n) sum -= c[i - n];
          if (count >= n) out[i] = sum / n;
        }
        return out;
      }),
    /** Return over the last n days, or null. */
    ret: (s, n, t) => {
      const c = series(s);
      return t - n >= 0 && c[t] && c[t - n] ? c[t] / c[t - n] - 1 : null;
    },
    /** Highest and lowest close of the n days BEFORE t. */
    range: (s, n, t) => {
      const c = series(s);
      if (t - n < 0) return null;
      let hi = -Infinity;
      let lo = Infinity;
      for (let i = t - n; i < t; i++) {
        if (c[i] == null) return null;
        hi = Math.max(hi, c[i]);
        lo = Math.min(lo, c[i]);
      }
      return { hi, lo };
    },
    /** Annualized volatility of daily returns over the last n days. */
    vol: (s, n, t, periodsPerYear) => {
      const c = series(s);
      if (t - n < 1) return null;
      const r = [];
      for (let i = t - n + 1; i <= t; i++) {
        if (c[i] == null || c[i - 1] == null) return null;
        r.push(c[i] / c[i - 1] - 1);
      }
      const m = r.reduce((a, b) => a + b, 0) / r.length;
      const v = r.reduce((a, b) => a + (b - m) ** 2, 0) / (r.length - 1);
      return Math.sqrt(v * periodsPerYear);
    },
    /** Wilder's RSI over n days. */
    rsi: (s, n) =>
      get(`rsi:${s}:${n}`, () => {
        const c = series(s);
        const out = new Array(c.length).fill(null);
        let up = 0;
        let dn = 0;
        let k = 0;
        for (let i = 1; i < c.length; i++) {
          if (c[i] == null || c[i - 1] == null) {
            up = dn = k = 0;
            continue;
          }
          const ch = c[i] - c[i - 1];
          const u = Math.max(ch, 0);
          const d = Math.max(-ch, 0);
          if (k < n) {
            up += u / n;
            dn += d / n;
            k++;
          } else {
            up = (up * (n - 1) + u) / n;
            dn = (dn * (n - 1) + d) / n;
          }
          if (k >= n) out[i] = dn === 0 ? 100 : 100 - 100 / (1 + up / dn);
        }
        return out;
      }),
  };
}

const live = (panel, t) => panel.symbols.filter((s) => panel.close[s][t] != null);

/**
 * Turn a set of symbols to hold into weights: equal, or scaled down for
 * volatile ones so each aims at targetVol (never above an equal share).
 */
function weigh(members, panel, t, ind, { sizing, targetVol, periodsPerYear }) {
  const u = live(panel, t).length || 1;
  const out = {};
  for (const s of members) {
    let w = 1 / u;
    if (sizing === 'vol') {
      const v = ind.vol(s, 20, t, periodsPerYear);
      w *= v ? Math.min(1, targetVol / v) : 0;
    }
    if (w > 0) out[s] = w;
  }
  return out;
}

/**
 * Hold a changing set of symbols: rebalance when the set changes, and once a
 * month anyway so weights do not drift far from what the rule wants.
 */
function membership(pick, ctx) {
  return (panel) => {
    const ind = indicators(panel);
    let held = new Set();
    let lastRebalance = -Infinity;
    return (t) => {
      const want = new Set(pick(panel, ind, t, held));
      const same = want.size === held.size && [...want].every((s) => held.has(s));
      if (same && t - lastRebalance < 21) return null;
      held = want;
      lastRebalance = t;
      return weigh(want, panel, t, ind, ctx);
    };
  };
}

export function dailyVariants({ universe, periodsPerYear, targetVol }) {
  const out = [];
  const add = (family, name, params, make) => out.push({ family, name: `${family}:${name}`, params, universe, make });

  // A. Trend, time-series: hold whatever is above its own long average.
  //    (Moskowitz, Ooi and Pedersen 2012; Faber 2007.)
  for (const n of [50, 100, 200]) {
    for (const sizing of ['equal', 'vol']) {
      const ctx = { sizing, targetVol, periodsPerYear };
      add('trend-average', `sma${n}-${sizing}`, { n, sizing }, membership((panel, ind, t) => live(panel, t).filter((s) => {
        const m = ind.sma(s, n)[t];
        return m != null && panel.close[s][t] > m;
      }), ctx));
    }
  }

  // B. Trend, breakout: in on a new L-day high, out on a new L/2-day low. (Donchian; the "turtle" rules.)
  for (const n of [20, 55]) {
    for (const sizing of ['equal', 'vol']) {
      const ctx = { sizing, targetVol, periodsPerYear };
      add('trend-breakout', `${n}d-${sizing}`, { n, sizing }, membership((panel, ind, t, held) => live(panel, t).filter((s) => {
        const c = panel.close[s][t];
        const entry = ind.range(s, n, t);
        const exit = ind.range(s, Math.round(n / 2), t);
        if (!entry || !exit) return false;
        if (held.has(s)) return c > exit.lo;
        return c >= entry.hi;
      }), ctx));
    }
  }

  // C. Momentum rotation: every month hold the K strongest over L days,
  //    optionally only those that are up at all. (Jegadeesh and Titman 1993; Antonacci's dual momentum.)
  for (const lookback of [63, 126, 252]) {
    for (const k of [1, 3]) {
      for (const absolute of [false, true]) {
        add('momentum-rotation', `${lookback}d-top${k}${absolute ? '-abs' : ''}`, { lookback, k, absolute }, (panel) => {
          const ind = indicators(panel);
          let last = -Infinity;
          return (t) => {
            if (t - last < 21) return null;
            const ranked = live(panel, t)
              .map((s) => ({ s, r: ind.ret(s, lookback, t) }))
              .filter((x) => x.r != null && (!absolute || x.r > 0))
              .sort((a, b) => b.r - a.r)
              .slice(0, k);
            last = t; // nothing qualifying means holding cash
            return Object.fromEntries(ranked.map((x) => [x.s, 1 / k]));
          };
        });
      }
    }
  }

  // D. Short-term mean reversion: buy a sharp two-day dip while the long trend
  //    is up, sell on the bounce. (Connors' RSI(2).)
  for (const below of [5, 10, 20]) {
    for (const exit of ['sma5', 'rsi70']) {
      const ctx = { sizing: 'equal', targetVol, periodsPerYear };
      add('mean-reversion', `rsi2<${below}-exit-${exit}`, { below, exit }, membership((panel, ind, t, held) => live(panel, t).filter((s) => {
        const c = panel.close[s][t];
        const r = ind.rsi(s, 2)[t];
        if (r == null) return false;
        if (held.has(s)) return exit === 'sma5' ? !(c > (ind.sma(s, 5)[t] ?? Infinity)) : r < 70;
        const trend = ind.sma(s, 200)[t];
        return trend != null && c > trend && r < below;
      }), ctx));
    }
  }
  return out;
}

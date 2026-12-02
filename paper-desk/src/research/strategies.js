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

export const live = (panel, t) => panel.symbols.filter((s) => panel.close[s][t] != null);

/**
 * The breakout rule's holdings on day t (Donchian; the Turtles): a symbol not
 * held comes in when it closes at or above its highest close of the n days
 * before; one held stays in while it closes above its lowest close of the n/2
 * days before. Shared by the research desk and the crypto trend desk.
 */
export function breakoutMembers(panel, ind, t, held, n) {
  return live(panel, t).filter((s) => {
    const c = panel.close[s][t];
    const entry = ind.range(s, n, t);
    const exit = ind.range(s, Math.round(n / 2), t);
    if (!entry || !exit) return false;
    if (held.has(s)) return c > exit.lo;
    return c >= entry.hi;
  });
}

/**
 * Momentum rotation's book on day t: the k strongest over the last `lookback`
 * days, a 1/k share each; with `absolute`, only those that are up at all.
 * (Jegadeesh and Titman 1993; Antonacci's dual momentum.)
 */
export function rotationTargets(panel, ind, t, { lookback, k, absolute = false }) {
  const ranked = live(panel, t)
    .map((s) => ({ s, r: ind.ret(s, lookback, t) }))
    .filter((x) => x.r != null && (!absolute || x.r > 0))
    .sort((a, b) => b.r - a.r)
    .slice(0, k);
  return Object.fromEntries(ranked.map((x) => [x.s, 1 / k]));
}

/**
 * Turn a set of symbols to hold into weights: equal, or scaled down for
 * volatile ones so each aims at targetVol (never above an equal share).
 */
export function weigh(members, panel, t, ind, { sizing, targetVol, periodsPerYear }) {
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

export function dailyVariants({ universe, periodsPerYear, targetVol, regime = null }) {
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
      add('trend-breakout', `${n}d-${sizing}`, { n, sizing }, membership((panel, ind, t, held) => breakoutMembers(panel, ind, t, held, n), ctx));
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
            last = t; // nothing qualifying means holding cash
            return rotationTargets(panel, ind, t, { lookback, k, absolute });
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

  // E. The live crypto trend desk's breakout rule (20 days, sized by risk), but
  //    no new entries while the whole market is in "red mode": its benchmark
  //    (BTC or SPY) under its own average, or, for crypto, the Fear and Greed
  //    index at 20 or below. Existing holdings keep their exit rule.
  //    (Cooper, Gutierrez and Hameed 2004: momentum pays after up markets, not
  //    after down ones; the "RED mode" in the 20-page Grok Bot desk post.)
  if (regime?.symbol) {
    const above = (n) => (panel, ind, t) => {
      const m = ind.sma(regime.symbol, n)[t];
      const c = panel.close[regime.symbol]?.[t];
      return m == null || c == null || c > m;
    };
    const filters = [
      ['above-sma50', above(50)],
      ['above-sma200', above(200)],
    ];
    if (regime.fearGreed) {
      // The index for a day is published at that day's 00:00 UTC, before its close.
      filters.push(['fear-greed-above-20', (panel, ind, t) => {
        const v = regime.fearGreed.get(panel.dates[t]);
        return v == null || v > 20;
      }]);
    }
    const ctx = { sizing: 'vol', targetVol, periodsPerYear };
    for (const [name, ok] of filters) {
      add('trend-breakout-regime', `20d-vol-${name}`, { n: 20, regime: name }, membership((panel, ind, t, held) => {
        const members = breakoutMembers(panel, ind, t, held, 20);
        return ok(panel, ind, t) ? members : members.filter((s) => held.has(s));
      }, ctx));
    }
  }
  return out;
}

/** True on the first trading day of a month: published monthly rules decide then and trade the next open. */
const monthStart = (panel, t) => t > 0 && panel.dates[t].slice(0, 7) !== panel.dates[t - 1].slice(0, 7);

/**
 * Famous rules run exactly as their authors wrote them, untuned. Each is its
 * own one-variant family, so nothing is picked with hindsight, and each still
 * counts as a trial against everything else.
 */
export function publishedVariants({ universe, symbols }) {
  const has = (...list) => list.every((s) => symbols.includes(s));
  const out = [];
  const add = (key, title, source, make) => out.push({ family: `as-published:${key}`, name: `as-published:${key}`, title, source, params: {}, universe, published: true, make });

  if (universe === 'etf' && has('SPY', 'EFA', 'IEF', 'VNQ', 'DBC')) {
    // Faber (2007): five asset classes, each held only while above its 10-month average, checked monthly.
    add('faber-10-month', 'Faber 10-month timing, 5 asset classes', 'Faber, A Quantitative Approach to Tactical Asset Allocation, 2007', (panel) => {
      const ind = indicators(panel);
      const five = ['SPY', 'EFA', 'IEF', 'VNQ', 'DBC'];
      return (t) => {
        if (!monthStart(panel, t)) return null;
        return Object.fromEntries(five.filter((s) => (ind.sma(s, 210)[t] ?? Infinity) < panel.close[s][t]).map((s) => [s, 1 / 5]));
      };
    });
  }
  if (universe === 'etf' && has('SPY', 'EFA', 'IEF')) {
    // Antonacci's Global Equities Momentum (2014): if US stocks beat cash over 12 months,
    // hold the stronger of US and foreign stocks; otherwise hold bonds. Cash earns 0 here.
    add('antonacci-gem', 'Antonacci dual momentum (GEM)', 'Antonacci, Dual Momentum Investing, 2014', (panel) => {
      const ind = indicators(panel);
      return (t) => {
        if (!monthStart(panel, t)) return null;
        const us = ind.ret('SPY', 252, t);
        const intl = ind.ret('EFA', 252, t);
        if (us == null || intl == null) return null;
        if (us <= 0) return { IEF: 1 };
        return intl > us ? { EFA: 1 } : { SPY: 1 };
      };
    });
  }
  if (universe === 'etf' && has('SPY')) {
    // Connors (2008): S&P above its 200-day average and RSI(2) under 10, sell when it closes above its 5-day average.
    add('connors-rsi2-spy', 'Connors RSI(2) on SPY', 'Connors and Alvarez, Short Term Trading Strategies That Work, 2008', (panel) => {
      const ind = indicators(panel);
      let held = false;
      return (t) => {
        const c = panel.close.SPY[t];
        if (c == null) return null;
        const want = held ? !(c > (ind.sma('SPY', 5)[t] ?? Infinity)) : c > (ind.sma('SPY', 200)[t] ?? Infinity) && (ind.rsi('SPY', 2)[t] ?? 100) < 10;
        if (want === held) return null;
        held = want;
        return want ? { SPY: 1 } : {};
      };
    });
  }
  const crossAsset = universe === 'etf' ? 'SPY' : universe === 'crypto' ? 'BTC-USD' : null;
  if (crossAsset && has(crossAsset)) {
    // The golden cross: hold while the 50-day average is above the 200-day.
    add(`golden-cross-${crossAsset.split('-')[0].toLowerCase()}`, `Golden cross on ${crossAsset}`, 'chartist rule, 50/200-day averages', (panel) => {
      const ind = indicators(panel);
      let held = false;
      return (t) => {
        const fast = ind.sma(crossAsset, 50)[t];
        const slow = ind.sma(crossAsset, 200)[t];
        if (fast == null || slow == null) return null;
        const want = fast > slow;
        if (want === held) return null;
        held = want;
        return want ? { [crossAsset]: 1 } : {};
      };
    });
  }
  if (universe === 'etf' || universe === 'crypto') {
    // The Turtles' System 2: in on a 55-day high, out on a 20-day low, equal shares of the universe.
    add('turtle-55-20', 'Turtle System 2 (55-day in, 20-day out)', 'Faith, Way of the Turtle, 2007', membership((panel, ind, t, held) => live(panel, t).filter((s) => {
      const c = panel.close[s][t];
      if (held.has(s)) {
        const exit = ind.range(s, 20, t);
        return exit ? c > exit.lo : true;
      }
      const entry = ind.range(s, 55, t);
      return entry ? c >= entry.hi : false;
    }), { sizing: 'equal' }));
  }
  return out;
}

/** Annualized volatility of a weighted portfolio over the last n days, from each asset's daily returns. */
export function portfolioVol(weights, panel, t, n, periodsPerYear) {
  const syms = Object.keys(weights);
  if (!syms.length || t - n < 1) return 0;
  const daily = [];
  for (let i = t - n + 1; i <= t; i++) {
    let r = 0;
    for (const s of syms) {
      const c = panel.close[s];
      if (c[i] != null && c[i - 1] != null) r += weights[s] * (c[i] / c[i - 1] - 1);
    }
    daily.push(r);
  }
  const m = daily.reduce((a, b) => a + b, 0) / daily.length;
  const v = daily.reduce((a, b) => a + (b - m) ** 2, 0) / (daily.length - 1);
  return Math.sqrt(v * periodsPerYear);
}

/**
 * Diversified trend following as the long-run evidence describes it (Hurst,
 * Ooi and Pedersen 2017; Moskowitz, Ooi and Pedersen 2012): for every market,
 * the average of the signs of its 1-, 3- and 12-month returns; each position
 * sized by the inverse of that market's volatility, so every market carries
 * similar risk; the whole book scaled toward a volatility target. Long AND
 * short, across stock indices, bonds, commodities and currencies.
 *
 * Here with ETFs instead of futures, and with gross exposure capped at 1:
 * no leverage, so with low-volatility bonds in the mix it usually runs under
 * the target. Sharpe ratios are unaffected by that; returns are smaller.
 */
export function trendTargets(panel, ind, t, { longShort, targetVol, periodsPerYear, noShort = [] }) {
  const raw = {};
  for (const s of panel.symbols) {
    const c = panel.close[s];
    if (c[t] == null || t < 252 || c[t - 252] == null) continue;
    const signal = [21, 63, 252].reduce((a, n) => a + Math.sign(ind.ret(s, n, t) ?? 0), 0) / 3;
    // Some funds cannot be borrowed to short (on Alpaca: most currency and foreign-bond
    // trusts); they can only be long or flat, here exactly as on the paper account.
    const side = longShort && !noShort.includes(s) ? signal : Math.max(0, signal);
    const vol = ind.vol(s, 60, t, periodsPerYear);
    if (!side || !vol) continue;
    raw[s] = side / vol;
  }
  const pv = portfolioVol(raw, panel, t, 60, periodsPerYear);
  let k = pv > 0 ? targetVol / pv : 0;
  const gross = Object.values(raw).reduce((a, x) => a + Math.abs(x), 0) * k;
  if (gross > 1) k /= gross; // no leverage
  return Object.fromEntries(Object.entries(raw).map(([s, x]) => [s, x * k]));
}

export function multiAssetVariants({ universe, periodsPerYear, noShort = [] }) {
  if (universe !== 'multi-asset') return [];
  const out = [];
  const make = (cfg) => (panel) => {
    const ind = indicators(panel);
    let last = -Infinity;
    return (t) => {
      if (t < 252 || t - last < cfg.rebalanceDays) return null;
      last = t;
      return trendTargets(panel, ind, t, { ...cfg, periodsPerYear, noShort });
    };
  };
  // As the papers describe it: long/short, rebalanced monthly (Hurst et al.
  // work from monthly returns), 10% volatility target.
  out.push({
    family: 'as-published:diversified-trend',
    name: 'as-published:diversified-trend',
    title: 'Diversified trend following, long/short, 10% vol target',
    source: 'Hurst, Ooi and Pedersen, A Century of Evidence on Trend-Following Investing, 2017',
    published: true,
    params: { longShort: true, rebalanceDays: 21, targetVol: 0.1 },
    universe,
    make: make({ longShort: true, rebalanceDays: 21, targetVol: 0.1 }),
  });
  // A small grid around it: long-only versus long/short, weekly versus monthly.
  for (const longShort of [true, false]) {
    for (const rebalanceDays of [5, 21]) {
      const params = { longShort, rebalanceDays, targetVol: 0.1 };
      out.push({
        family: 'diversified-trend',
        name: `diversified-trend:${longShort ? 'long-short' : 'long-only'}-${rebalanceDays === 5 ? 'weekly' : 'monthly'}`,
        params,
        universe,
        make: make(params),
      });
    }
  }
  return out;
}

/**
 * How strong the outside evidence is for each family, so the leaderboard can
 * put the best-supported ideas first. "contradicted" means the research says
 * this kind of strategy loses for people who try it.
 */
export const EVIDENCE = {
  'as-published:diversified-trend': ['strong', 'profitable in every decade since 1880 across 67 markets (Hurst, Ooi & Pedersen 2017)'],
  'diversified-trend': ['strong', 'time-series momentum across asset classes (Moskowitz, Ooi & Pedersen 2012; Hurst et al. 2017)'],
  'blend:trend+momentum+hold': ['strong', 'combining low-correlation premia (Asness, Moskowitz & Pedersen 2013)'],
  'momentum-rotation': ['mixed', 'momentum is real but crash-prone and shrinks after publication (Daniel & Moskowitz 2016; McLean & Pontiff 2016)'],
  'as-published:antonacci-gem': ['mixed', 'two-asset momentum; little breadth'],
  'as-published:faber-10-month': ['mixed', 'long-only trend on five assets; no short side'],
  'trend-average': ['mixed', 'long-only trend in one asset class: lacks the breadth and short side the evidence relies on'],
  'trend-breakout': ['mixed', 'long-only trend in one asset class: lacks the breadth and short side the evidence relies on'],
  'trend-breakout-regime': ['mixed', 'momentum pays after up markets, not after down ones (Cooper, Gutierrez & Hameed 2004); the filter itself is a social-media rule'],
  'as-published:turtle-55-20': ['mixed', 'long-only trend in one asset class'],
  'as-published:golden-cross-spy': ['weak', 'single-market chart rule; such rules failed out of sample (Sullivan, Timmermann & White 1999)'],
  'as-published:golden-cross-btc': ['weak', 'single-market chart rule; crypto momentum is sample-dependent (Grobys et al.)'],
  'mean-reversion': ['weak', 'short-horizon technical rules failed out of sample (Sullivan, Timmermann & White 1999)'],
  'as-published:connors-rsi2-spy': ['weak', 'short-horizon technical rule'],
  'crypto-desk-rules': ['contradicted', 'high-turnover retail trading loses after costs (Barber & Odean 2000; Novy-Marx & Velikov 2016)'],
};
export const TIER_ORDER = { strong: 0, mixed: 1, weak: 2, contradicted: 3 };

/**
 * The Quant Developer's engine for daily strategies.
 *
 * A strategy looks at everything up to and including day t's close and says
 * what it wants to hold (or null: keep what it has). It trades at day t+1's
 * OPEN, never at the close it just looked at, so it cannot use a price it
 * could not have traded at. Holdings drift with prices between trades, and
 * every trade pays `costRate` on the fraction of the account that changes
 * hands: fees, half the spread and slippage, both ways.
 *
 * Negative weights are short positions, which pay `borrowRate` a year on
 * their size. Strategies keep their own gross exposure at or under 1 (no
 * leverage), and cash earns nothing.
 */
export function runDaily(panel, decide, { costRate, startIndex = 0, borrowRate = 0, periodsPerYear = 252 }) {
  const { dates, symbols, open, close } = panel;
  let w = {};
  const returns = [];
  const outDates = [];
  const entries = []; // positions opened (or flipped long/short) each day
  const turns = []; // fraction of the account traded each day, both sides counted
  let turnover = 0;

  for (let t = startIndex; t < dates.length - 1; t++) {
    const target = decide(t);

    // Overnight: close t to open t+1, on what is held.
    let r1 = 0;
    const g = {};
    for (const s of Object.keys(w)) {
      const c0 = close[s][t];
      const o1 = open[s][t + 1];
      g[s] = c0 && o1 ? o1 / c0 - 1 : 0;
      r1 += w[s] * g[s];
    }
    w = drift(w, g, r1);

    // Trade at the open. Something with no price tomorrow cannot be bought.
    let cost = 0;
    let opened = 0;
    let tw = 0;
    if (target) {
      const next = {};
      for (const [s, x] of Object.entries(target)) if (Math.abs(x) > 1e-9 && open[s]?.[t + 1] && close[s]?.[t + 1]) next[s] = x;
      for (const s of new Set([...Object.keys(w), ...Object.keys(next)])) {
        tw += Math.abs((next[s] || 0) - (w[s] || 0));
        const was = w[s] || 0;
        const now = next[s] || 0;
        if (Math.abs(now) > 1e-9 && (Math.abs(was) < 1e-9 || Math.sign(was) !== Math.sign(now))) opened++;
      }
      cost = tw * costRate;
      turnover += tw;
      w = next;
    }

    // Open t+1 to close t+1, on the new holdings.
    let r2 = 0;
    const h = {};
    for (const s of Object.keys(w)) {
      const o1 = open[s][t + 1];
      const c1 = close[s][t + 1];
      h[s] = o1 && c1 ? c1 / o1 - 1 : 0; // a held symbol with no price today (a delisting) is frozen
      r2 += w[s] * h[s];
    }
    w = drift(w, h, r2);

    // Shorts pay to borrow what they sold, a day at a time.
    const borrow = (Object.values(w).reduce((a, x) => a + Math.max(0, -x), 0) * borrowRate) / periodsPerYear;
    returns.push((1 + r1) * (1 - cost) * (1 + r2) * (1 - borrow) - 1);
    outDates.push(dates[t + 1]);
    entries.push(opened);
    turns.push(tw);
  }
  return { returns, dates: outDates, entries, turns, turnover, symbols };
}

/** Weights after each holding moved by its own return; cash makes up the rest. */
function drift(w, rets, portfolioReturn) {
  const out = {};
  for (const [s, x] of Object.entries(w)) {
    const v = (x * (1 + (rets[s] || 0))) / (1 + portfolioReturn);
    if (Math.abs(v) > 1e-12) out[s] = v;
  }
  return out;
}

/** Equal-weight buy and hold of everything trading, topped back up monthly: the bar a strategy should beat. */
export function benchmark(panel, { costRate, startIndex = 0, every = 21 }) {
  return runDaily(
    panel,
    (t) => {
      if ((t - startIndex) % every !== 0) return null;
      const live = panel.symbols.filter((s) => panel.close[s][t]);
      return Object.fromEntries(live.map((s) => [s, 1 / live.length]));
    },
    { costRate, startIndex },
  );
}

/**
 * Buy one asset the first day it trades and hold it: the plain "do nothing
 * clever" yardstick (SPY for ETFs, BTC for crypto), as the article uses.
 */
export function holdOne(panel, symbol, { costRate }) {
  let bought = false;
  return runDaily(
    panel,
    (t) => {
      if (bought || !panel.close[symbol]?.[t]) return null;
      bought = true;
      return { [symbol]: 1 };
    },
    { costRate },
  );
}

/** A fixed mix, such as 60% SPY and 40% IEF, topped back up monthly: the classic balanced yardstick. */
export function fixedMix(panel, mix, { costRate, every = 21 }) {
  let last = -Infinity;
  return runDaily(
    panel,
    (t) => {
      if (t - last < every || !Object.keys(mix).every((s) => panel.close[s]?.[t])) return null;
      last = t;
      return mix;
    },
    { costRate },
  );
}

/**
 * Several strategies' daily returns combined with equal risk: each weighted by
 * the inverse of its volatility over the previous `lookback` days, decided on
 * yesterday's data. Returns the combined series, entries and turnover.
 */
export function blendEqualRisk(parts, lookback = 63) {
  const n = parts[0].returns.length;
  const returns = [];
  const entries = [];
  const turns = [];
  for (let i = 0; i < n; i++) {
    const vols = parts.map((p) => {
      const win = p.returns.slice(Math.max(0, i - lookback), i);
      if (win.length < 20) return null;
      const m = win.reduce((a, b) => a + b, 0) / win.length;
      return Math.sqrt(win.reduce((a, b) => a + (b - m) ** 2, 0) / (win.length - 1));
    });
    const inv = vols.map((v) => (v ? 1 / v : 0));
    const total = inv.reduce((a, b) => a + b, 0);
    const w = total > 0 ? inv.map((x) => x / total) : parts.map(() => 1 / parts.length);
    returns.push(parts.reduce((a, p, k) => a + w[k] * p.returns[i], 0));
    entries.push(parts.reduce((a, p) => a + (p.entries?.[i] || 0), 0));
    turns.push(parts.reduce((a, p, k) => a + w[k] * (p.turns?.[i] || 0), 0));
  }
  return { returns, entries, turns };
}

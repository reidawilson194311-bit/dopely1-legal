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
 * Long only, no leverage, and cash earns nothing.
 */
export function runDaily(panel, decide, { costRate, startIndex = 0 }) {
  const { dates, symbols, open, close } = panel;
  let w = {};
  const returns = [];
  const outDates = [];
  const entries = []; // positions opened each day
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
    if (target) {
      const next = {};
      for (const [s, x] of Object.entries(target)) if (x > 1e-9 && open[s]?.[t + 1] && close[s]?.[t + 1]) next[s] = x;
      let tw = 0;
      for (const s of new Set([...Object.keys(w), ...Object.keys(next)])) {
        tw += Math.abs((next[s] || 0) - (w[s] || 0));
        if (!(w[s] > 1e-9) && next[s] > 1e-9) opened++;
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

    returns.push((1 + r1) * (1 - cost) * (1 + r2) - 1);
    outDates.push(dates[t + 1]);
    entries.push(opened);
  }
  return { returns, dates: outDates, entries, turnover, symbols };
}

/** Weights after each holding moved by its own return; cash makes up the rest. */
function drift(w, rets, portfolioReturn) {
  const out = {};
  for (const [s, x] of Object.entries(w)) {
    const v = (x * (1 + (rets[s] || 0))) / (1 + portfolioReturn);
    if (v > 1e-12) out[s] = v;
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

import { scoreSymbol } from '../liquid/strategy.js';

/**
 * The crypto desk's own rules, tested on months of real 5-minute bars: the
 * same five-part score, then a paper fill on the NEXT bar's open, then the
 * stop, the trail and the time limit, with the taker fee both ways.
 *
 * Where a 5-minute bar is too coarse to know what happened first, it assumes
 * the worse: the peak a trail is measured from only counts highs of earlier
 * bars, and a bar that opens through a stop fills at its open.
 *
 * Each symbol trades its own sub-account and the daily results are averaged,
 * a close stand-in for the live desk's single shared slot.
 */

/** The Analyst's score at every bar, computed once and shared by every variant. Spread is not in history, so it is assumed tight. */
export function scoreSeries(bars, settings) {
  const scores = new Array(bars.length).fill(null);
  const quote = (p) => ({ bid: p * (1 - 0.5 / 10_000), ask: p * (1 + 0.5 / 10_000) });
  for (let i = 47; i < bars.length; i++) {
    const window = bars.slice(i - 47, i + 1);
    scores[i] = scoreSymbol({ bars: window, quote: quote(window[47].c) }, settings).score;
  }
  return scores;
}

/** Every trade one set of exit rules would have made on one symbol: [{ exitDay, ret }]. */
export function simulateTrades(bars, scores, { pass, stopPct, trailPct, maxHoldBars, feePct, slipBps }) {
  const fee = feePct / 100;
  const slip = slipBps / 10_000;
  const trades = [];
  let i = 47;
  while (i < bars.length - 1) {
    if (scores[i] == null || scores[i] < pass) {
      i++;
      continue;
    }
    const entryBar = i + 1;
    const fill = bars[entryBar].o * (1 + slip);
    const stop = fill * (1 + stopPct / 100);
    let peak = fill;
    let exit = null;
    let j = entryBar;
    for (; j < bars.length; j++) {
      const b = bars[j];
      const trail = peak > fill ? peak * (1 - trailPct / 100) : -Infinity;
      if (b.l <= stop) {
        exit = Math.min(b.o, stop);
        break;
      }
      if (b.l <= trail) {
        exit = Math.min(b.o, trail);
        break;
      }
      if (j - entryBar >= maxHoldBars) {
        exit = b.c;
        break;
      }
      peak = Math.max(peak, b.h); // only after this bar is done
    }
    if (exit == null) break; // still open when the history ends
    const ret = (1 - fee) ** 2 * ((exit * (1 - slip)) / fill) - 1;
    trades.push({ exitDay: bars[Math.min(j, bars.length - 1)].d, ret });
    i = j + 1;
  }
  return trades;
}

export function intradayVariants(base) {
  const out = [];
  for (const pass of [70, 74, 80]) {
    for (const stopPct of [-1, -1.5, -2]) {
      for (const trailPct of [0.5, 1, 1.5]) {
        const params = { pass, stopPct, trailPct };
        const current = pass === base.ANALYST_PASS && stopPct === base.STOP_PCT && trailPct === base.TRAIL_PCT;
        out.push({ family: 'crypto-desk-rules', name: `crypto-desk-rules:pass${pass}-stop${stopPct}-trail${trailPct}${current ? ' (live desk)' : ''}`, params, current });
      }
    }
  }
  return out;
}

/**
 * Daily account returns for one variant across symbols: each day, the average
 * over symbols of POSITION_PCT times that symbol's trades closing that day.
 */
export function intradayDaily({ barsBySymbol, scoresBySymbol, days, params, settings, costMultiplier = 1 }) {
  const syms = [...barsBySymbol.keys()];
  const byDay = new Map(days.map((d) => [d, 0]));
  let trades = 0;
  const entriesByDay = new Map(days.map((d) => [d, 0]));
  const turnsByDay = new Map(days.map((d) => [d, 0]));
  for (const s of syms) {
    const list = simulateTrades(barsBySymbol.get(s), scoresBySymbol.get(s), {
      ...params,
      maxHoldBars: Math.round(settings.MAX_HOLD_MIN / 5),
      feePct: settings.TAKER_FEE_PCT * costMultiplier,
      slipBps: settings.EXTRA_SLIPPAGE_BPS * costMultiplier,
    });
    trades += list.length;
    for (const tr of list) {
      if (!byDay.has(tr.exitDay)) continue;
      byDay.set(tr.exitDay, byDay.get(tr.exitDay) + ((settings.POSITION_PCT / 100) * tr.ret) / syms.length);
      entriesByDay.set(tr.exitDay, entriesByDay.get(tr.exitDay) + 1);
      // In and out of a POSITION_PCT position in one symbol's share of the account.
      turnsByDay.set(tr.exitDay, turnsByDay.get(tr.exitDay) + (2 * settings.POSITION_PCT) / 100 / syms.length);
    }
  }
  return { returns: days.map((d) => byDay.get(d)), entries: days.map((d) => entriesByDay.get(d)), turns: days.map((d) => turnsByDay.get(d)), trades };
}

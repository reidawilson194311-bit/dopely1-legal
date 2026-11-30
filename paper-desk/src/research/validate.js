import { mean, std, sharpe, annualSharpe, cagr, maxDrawdown, deflatedSharpe, pbo } from './stats.js';

/**
 * The Validator. It never proposes anything and its pass marks are fixed in
 * settings-research.json before a test runs.
 *
 * Walk-forward: at each step, pick the family's variant with the best Sharpe
 * on the previous IS window only, then record what that pick did on the next
 * OOS window, which it has never seen. Roll forward and repeat. The joined OOS
 * windows are the family's honest track record, selection included.
 */
export function walkForward({ dates, variants, isLen, oosLen }) {
  const T = dates.length;
  const oos = [];
  const oosDates = [];
  const windows = [];
  let trades = 0;
  for (let start = isLen; start < T; start += oosLen) {
    const end = Math.min(T, start + oosLen);
    let best = null;
    let bestSr = -Infinity;
    for (const v of variants) {
      const sr = sharpe(v.returns.slice(start - isLen, start));
      if (sr > bestSr) {
        bestSr = sr;
        best = v;
      }
    }
    const slice = best.returns.slice(start, end);
    oos.push(...slice);
    oosDates.push(...dates.slice(start, end));
    trades += best.entries.slice(start, end).reduce((a, b) => a + b, 0);
    windows.push({ from: dates[start], to: dates[end - 1], pick: best.name, ret: slice.reduce((g, r) => g * (1 + r), 1) - 1 });
  }
  return { returns: oos, dates: oosDates, windows, trades };
}

/** Variance of the per-period Sharpe ratios of every variant tried, for the deflated Sharpe test. */
export const sharpeVariance = (allReturns) => {
  const srs = allReturns.map(sharpe);
  const m = mean(srs);
  return srs.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, srs.length - 1);
};

/**
 * Judge one family on one universe against every gate. Returns the verdict,
 * each gate with its value and the mark it needed, the honest OOS numbers,
 * the buy-and-hold numbers over the same days, and a size if it passed.
 */
export function judge({ wf, wfStress, matrix, trials, srVariance, periodsPerYear, gates, risk, benchmark }) {
  const r = wf.returns;
  const oosSharpe = annualSharpe(r, periodsPerYear);
  const positive = wf.windows.length ? wf.windows.filter((w) => w.ret > 0).length / wf.windows.length : 0;
  const d = deflatedSharpe(r, trials, srVariance);
  const p = pbo(matrix);
  const stressCagr = cagr(wfStress.returns, periodsPerYear);
  const list = [
    { gate: 'profitable after costs, out of sample', value: oosSharpe, need: `Sharpe ≥ ${gates.MIN_OOS_SHARPE}`, pass: oosSharpe >= gates.MIN_OOS_SHARPE && cagr(r, periodsPerYear) > 0 },
    { gate: 'holds across walk-forward windows', value: positive, need: `≥ ${Math.round(gates.MIN_WINDOWS_POSITIVE * 100)}% of windows up`, pass: positive >= gates.MIN_WINDOWS_POSITIVE },
    { gate: 'deflated Sharpe (luck ruled out)', value: d.dsr, need: `≥ ${gates.MIN_DSR}`, pass: d.dsr >= gates.MIN_DSR },
    { gate: 'probability of overfitting', value: p, need: `≤ ${gates.MAX_PBO}`, pass: p != null && p <= gates.MAX_PBO },
    { gate: `still profitable at ${gates.COST_STRESS}x costs`, value: stressCagr, need: 'yearly return > 0', pass: stressCagr > 0 },
    { gate: 'enough trades to mean anything', value: wf.trades, need: `≥ ${gates.MIN_OOS_TRADES}`, pass: wf.trades >= gates.MIN_OOS_TRADES },
  ];
  const pass = list.every((g) => g.pass);

  // Risk Manager: size by volatility, capped at a fraction of Kelly, never leveraged.
  const vol = std(r) * Math.sqrt(periodsPerYear);
  const mu = mean(r) * periodsPerYear;
  const kelly = vol > 0 ? mu / (vol * vol) : 0;
  const exposure = mu > 0 && vol > 0 ? Math.min(1, risk.TARGET_PORTFOLIO_VOL / vol, risk.KELLY_FRACTION * kelly) : 0;

  const picks = new Map();
  for (const w of wf.windows) picks.set(w.pick, (picks.get(w.pick) || 0) + 1);
  return {
    verdict: pass ? 'PASS' : 'FAIL',
    gates: list,
    oos: {
      from: wf.dates[0],
      to: wf.dates[wf.dates.length - 1],
      days: r.length,
      total: r.reduce((g, x) => g * (1 + x), 1) - 1,
      cagr: cagr(r, periodsPerYear),
      sharpe: oosSharpe,
      maxDrawdown: maxDrawdown(r),
      trades: wf.trades,
      windows: wf.windows.length,
    },
    benchmark: benchmark && {
      cagr: cagr(benchmark, periodsPerYear),
      sharpe: annualSharpe(benchmark, periodsPerYear),
      maxDrawdown: maxDrawdown(benchmark),
    },
    dsr: d,
    mostPicked: [...picks.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null,
    sizing: pass ? { exposure, vol, kelly } : null,
  };
}

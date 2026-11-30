import { coinbaseHistory, alpacaHistory, makePanel } from './history.js';
import { runDaily, benchmark } from './backtest.js';
import { dailyVariants } from './strategies.js';
import { scoreSeries, intradayVariants, intradayDaily } from './intraday.js';
import { walkForward, judge, sharpeVariance } from './validate.js';
import { cagr, annualSharpe, maxDrawdown } from './stats.js';

const DAY = 86_400_000;

/**
 * One research run: fetch history, run every written-down variant with
 * costs, then put every family through the Validator. Nothing here trades.
 *
 * Returns a plain object; the report and the leaderboard are written from it.
 */
export async function runResearch({ settings: R, liveCrypto, e, log = console.log, skipStocks = false, skipIntraday = false, quick = false }) {
  const startedAt = Date.now();
  const universes = [];

  // Crypto majors, daily, from Coinbase.
  const cb = coinbaseHistory();
  log(`fetching daily crypto history for ${R.CRYPTO_SYMBOLS.length} coins since ${R.CRYPTO_START}...`);
  const cryptoBars = new Map();
  for (const s of quick ? R.CRYPTO_SYMBOLS.slice(0, 3) : R.CRYPTO_SYMBOLS) {
    cryptoBars.set(s, await cb.daily(s, Date.parse(R.CRYPTO_START)));
  }
  universes.push({
    universe: 'crypto',
    label: 'crypto majors (Coinbase)',
    panel: makePanel(cryptoBars),
    periodsPerYear: 365,
    costRate: R.CRYPTO_COST_RATE,
    targetVol: R.CRYPTO_TARGET_VOL,
    isLen: R.WF_IS_YEARS * 365,
    oosLen: Math.round((R.WF_OOS_MONTHS / 12) * 365),
  });

  // US ETFs, daily, from Alpaca.
  let etfFeed = null;
  if (!skipStocks) {
    const al = alpacaHistory({ keyId: e.alpacaKeyId, secret: e.alpacaSecret });
    log(`fetching daily ETF history for ${R.ETF_SYMBOLS.length} ETFs since ${R.ETF_START}...`);
    const etfBars = await al.daily(R.ETF_SYMBOLS, Date.parse(R.ETF_START));
    etfFeed = al.feedUsed;
    universes.push({
      universe: 'etf',
      label: `US ETFs (Alpaca, ${etfFeed.toUpperCase()} feed)`,
      panel: makePanel(etfBars),
      periodsPerYear: 252,
      costRate: R.ETF_COST_RATE,
      targetVol: R.ETF_TARGET_VOL,
      isLen: R.WF_IS_YEARS * 252,
      oosLen: Math.round((R.WF_OOS_MONTHS / 12) * 252),
    });
  }

  // Every daily variant on every universe, at normal and at stressed costs.
  const runs = [];
  for (const u of universes) {
    const bench = benchmark(u.panel, { costRate: u.costRate });
    u.benchmark = bench;
    log(`${u.label}: ${u.panel.symbols.length} symbols, ${u.panel.dates.length} days (${u.panel.dates[0]} to ${u.panel.dates.at(-1)})`);
    for (const v of dailyVariants({ universe: u.universe, periodsPerYear: u.periodsPerYear, targetVol: u.targetVol })) {
      const normal = runDaily(u.panel, v.make(u.panel), { costRate: u.costRate });
      const stress = runDaily(u.panel, v.make(u.panel), { costRate: u.costRate * R.GATES.COST_STRESS });
      runs.push({ ...v, u, returns: normal.returns, entries: normal.entries, dates: normal.dates, stress: stress.returns });
    }
  }

  // The live crypto desk's own rules, on 5-minute bars.
  let intraday = null;
  if (!skipIntraday) {
    const days = quick ? 30 : R.INTRADAY_DAYS;
    log(`fetching ${days} days of 5-minute bars for ${R.INTRADAY_SYMBOLS.join(', ')} (this is the slow part)...`);
    const from = Date.now() - days * DAY;
    const barsBySymbol = new Map();
    const scoresBySymbol = new Map();
    for (const s of R.INTRADAY_SYMBOLS) {
      const bars = await cb.fiveMinute(s, from);
      barsBySymbol.set(s, bars);
      scoresBySymbol.set(s, scoreSeries(bars, liveCrypto));
    }
    const dayList = [...new Set([...barsBySymbol.values()].flatMap((b) => b.map((x) => x.d)))].sort();
    const u = {
      universe: 'crypto-5m',
      label: `crypto desk rules on 5-minute bars (${R.INTRADAY_SYMBOLS.join(', ')})`,
      periodsPerYear: 365,
      isLen: quick ? 10 : R.INTRADAY_WF_IS_DAYS,
      oosLen: quick ? 5 : R.INTRADAY_WF_OOS_DAYS,
      panel: { dates: dayList },
    };
    universes.push(u);
    for (const v of intradayVariants(liveCrypto)) {
      const normal = intradayDaily({ barsBySymbol, scoresBySymbol, days: dayList, params: v.params, settings: liveCrypto });
      const stress = intradayDaily({ barsBySymbol, scoresBySymbol, days: dayList, params: v.params, settings: liveCrypto, costMultiplier: R.GATES.COST_STRESS });
      runs.push({ ...v, u, returns: normal.returns, entries: normal.entries, dates: dayList, stress: stress.returns, trades: normal.trades });
      if (v.current) {
        intraday = {
          days: dayList.length,
          trades: normal.trades,
          total: normal.returns.reduce((g, r) => g * (1 + r), 1) - 1,
          cagr: cagr(normal.returns, 365),
          sharpe: annualSharpe(normal.returns, 365),
          maxDrawdown: maxDrawdown(normal.returns),
        };
      }
    }
  }

  // The Validator, family by family. Every variant tried, on any market, counts
  // against every family; the spread of Sharpe ratios that luck is measured
  // against comes from the same market's variants, so a 5-minute rule losing
  // fast does not make a daily trend look better or worse than it is.
  const trials = runs.length;
  const families = [];
  for (const u of universes) {
    const mine = runs.filter((r) => r.u === u);
    const srVariance = sharpeVariance(mine.map((r) => r.returns));
    for (const family of [...new Set(mine.map((r) => r.family))]) {
      const vs = mine.filter((r) => r.family === family);
      const dates = vs[0].dates;
      const wf = walkForward({ dates, variants: vs, isLen: u.isLen, oosLen: u.oosLen });
      const wfStress = walkForward({ dates, variants: vs.map((v) => ({ ...v, returns: v.stress })), isLen: u.isLen, oosLen: u.oosLen });
      let bench = null;
      if (u.benchmark) {
        const byDate = new Map(u.benchmark.dates.map((d, i) => [d, u.benchmark.returns[i]]));
        bench = wf.dates.map((d) => byDate.get(d) ?? 0);
      }
      if (!wf.returns.length) continue;
      const j = judge({
        wf,
        wfStress,
        matrix: vs.map((v) => v.returns),
        trials,
        srVariance,
        periodsPerYear: u.periodsPerYear,
        gates: R.GATES,
        risk: R.RISK,
        benchmark: bench,
      });
      families.push({ universe: u.universe, label: u.label, family, variants: vs.length, ...j });
    }
  }
  return {
    ranAt: new Date(startedAt).toISOString(),
    minutes: Math.round(((Date.now() - startedAt) / 60_000) * 10) / 10,
    quick,
    trials,
    etfFeed,
    universes: universes.map((u) => ({ universe: u.universe, label: u.label, from: u.panel.dates[0], to: u.panel.dates.at(-1), days: u.panel.dates.length, symbols: u.panel.symbols?.length ?? null })),
    families,
    liveDeskRules: intraday,
    gates: R.GATES,
    risk: R.RISK,
  };
}

const pct = (x, d = 1) => (x == null ? '–' : `${x >= 0 ? '+' : ''}${(x * 100).toFixed(d)}%`);
const num = (x, d = 2) => (x == null ? '–' : x.toFixed(d));

/** The plain-text report: what passed, then every family with each gate. */
export function researchReport(res) {
  const passed = res.families.filter((f) => f.verdict === 'PASS');
  const lines = [
    `RESEARCH ${res.ranAt.slice(0, 10)} · ${res.trials} variants tried · ${passed.length} of ${res.families.length} families passed${res.quick ? ' · QUICK RUN (short history, not a verdict)' : ''}`,
    ...res.universes.map((u) => `  ${u.label}: ${u.from} to ${u.to}, ${u.days} days${u.symbols ? `, ${u.symbols} symbols` : ''}`),
    '',
  ];
  if (res.liveDeskRules) {
    const l = res.liveDeskRules;
    lines.push(
      `THE LIVE CRYPTO DESK'S OWN SETTINGS on ${l.days} days of 5-minute bars: ${l.trades} trades, ${pct(l.total)} over the period${l.days >= 180 ? ` (${pct(l.cagr)} a year)` : ''}, worst drawdown ${pct(l.maxDrawdown)}`,
      '',
    );
  }
  for (const f of res.families) {
    lines.push(`${f.verdict === 'PASS' ? 'PASS' : 'fail'}  ${f.family} on ${f.label} (${f.variants} variants)`);
    lines.push(
      `      out of sample ${f.oos.from} to ${f.oos.to}: ${f.oos.days >= 180 ? `${pct(f.oos.cagr)} a year` : `${pct(f.oos.total)} over ${f.oos.days} days`}, Sharpe ${num(f.oos.sharpe)}, worst drawdown ${pct(f.oos.maxDrawdown)}, ${f.oos.trades} trades`,
    );
    if (f.benchmark) lines.push(`      buy and hold, same days: ${pct(f.benchmark.cagr)} a year, Sharpe ${num(f.benchmark.sharpe)}, worst drawdown ${pct(f.benchmark.maxDrawdown)}`);
    for (const g of f.gates) {
      const v = typeof g.value === 'number' ? (Number.isInteger(g.value) ? String(g.value) : num(g.value)) : '–';
      lines.push(`      ${g.pass ? '✓' : '✗'} ${g.gate}: ${v} (needs ${g.need})`);
    }
    if (f.sizing) lines.push(`      Risk Manager: hold about ${Math.round(f.sizing.exposure * 100)}% of the account in it (vol ${pct(f.sizing.vol, 0)}, quarter-Kelly capped)`);
    lines.push(`      settings picked most often: ${f.mostPicked}`, '');
  }
  lines.push(
    passed.length
      ? `Next: ${passed.map((f) => `${f.family} on ${f.universe}`).join(', ')} can move to paper trading.`
      : 'Nothing passed. That is a useful answer: none of these rules showed an edge that survives costs, unseen data and the number of ideas tried.',
  );
  return lines.join('\n');
}

/** The research page on the results branch: one row per family, latest run. */
export function researchPage(res) {
  const rows = res.families.map(
    (f) =>
      `| ${f.verdict === 'PASS' ? '**PASS**' : 'fail'} | ${f.family} | ${f.universe} | ${f.oos.days >= 180 ? pct(f.oos.cagr) : `${pct(f.oos.total)} in ${f.oos.days}d`} | ${num(f.oos.sharpe)} | ${pct(f.oos.maxDrawdown, 0)} | ${f.benchmark ? `${pct(f.benchmark.cagr)} / ${num(f.benchmark.sharpe)}` : '–'} | ${num(f.dsr.dsr)} | ${f.gates[3].value == null ? '–' : num(f.gates[3].value)} | ${f.oos.trades} | ${f.gates.filter((g) => g.pass).length}/${f.gates.length} |`,
  );
  return [
    '# Research desk: leaderboard',
    '',
    `Latest run ${res.ranAt.slice(0, 16).replace('T', ' ')} UTC · ${res.trials} variants tried · nothing here trades.`,
    '',
    'A family passes only if it clears every gate: profitable after costs on data it never saw (walk-forward), up in most windows, a deflated Sharpe that rules out luck given every variant tried, a low probability of overfitting, still profitable at double costs, and enough trades. Only a pass moves on to paper trading.',
    '',
    '| Verdict | Family | Market | OOS return/yr | OOS Sharpe | Worst drawdown | Buy & hold return / Sharpe | Deflated Sharpe | Overfit prob. | Trades | Gates |',
    '|---|---|---|---|---|---|---|---|---|---|---|',
    ...rows,
    '',
    res.liveDeskRules
      ? `The live crypto desk's own settings, on ${res.liveDeskRules.days} days of 5-minute bars: ${res.liveDeskRules.trades} trades, ${pct(res.liveDeskRules.total)} over the period, worst drawdown ${pct(res.liveDeskRules.maxDrawdown)}.`
      : '',
    '',
    'Full reports for every run are in `runs/`.',
  ].join('\n');
}

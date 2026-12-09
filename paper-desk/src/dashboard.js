import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { trendPerformance, DESIGNS, orderFailed } from './trend/rebalance.js';
import { byTime } from './report.js';
import { ROOT } from './settings.js';

/**
 * The command center's data: one JSON file built from a checkout of the
 * paper-desk-results branch, with a section per panel. Every number the page
 * shows is in here, worked out once, so the page only draws.
 *
 *   summary    one row: the evidence desk's account, book and sleeves, the latest research, control totals
 *   positions  one row per fund of the 23, flat ones too (the ring places every fund)
 *   orders     the latest rebalance's orders
 *   research   the latest research run's leaderboard, strongest evidence first
 *   controls   one row per control-desk night
 *   log        the decision log: rebalances, orders, control trades and research runs, newest first
 *   markets    the last 130 trading days of SPY, 60/40 and the paper account, each as an index from 100
 *   crypto     the crypto trend desk: one row per coin, with its breakout levels and what is held
 *   scorecard  one row per desk: trades, win rate, average win and loss, biggest loss, fees,
 *              net since the start and over the last 7 days (the weekly scorecard idea)
 *   tquotes, tbtc, tnews, tmeta   the market terminal snapshot, when one is given (terminal-snapshot)
 */

export const FUNDS = {
  SPY: ['US large caps', 'stocks'],
  QQQ: ['Nasdaq 100', 'stocks'],
  IWM: ['US small caps', 'stocks'],
  EFA: ['Developed markets', 'stocks'],
  EEM: ['Emerging markets', 'stocks'],
  EWJ: ['Japan', 'stocks'],
  TLT: ['Long Treasuries', 'bonds'],
  IEF: ['7–10 year Treasuries', 'bonds'],
  TIP: ['Inflation-linked Treasuries', 'bonds'],
  LQD: ['Corporate bonds', 'bonds'],
  BWX: ['Foreign government bonds', 'bonds'],
  GLD: ['Gold', 'commodities'],
  SLV: ['Silver', 'commodities'],
  USO: ['Oil', 'commodities'],
  DBA: ['Agriculture', 'commodities'],
  DBB: ['Base metals', 'commodities'],
  DBC: ['Broad commodities', 'commodities'],
  UUP: ['US dollar', 'currencies'],
  FXE: ['Euro', 'currencies'],
  FXY: ['Japanese yen', 'currencies'],
  FXB: ['British pound', 'currencies'],
  FXA: ['Australian dollar', 'currencies'],
  FXC: ['Canadian dollar', 'currencies'],
};

const DAY = 86_400_000;
const UNIVERSES = { 'multi-asset': 'Multi-asset ETFs', etf: 'US ETFs', crypto: 'Crypto majors', 'crypto-5m': 'Crypto, 5-minute bars' };
const DESK_TAGS = { meme: 'MEME', crypto: 'CRYPTO', stocks: 'STOCKS' };
const FAMILY_NAMES = {
  'trend-average': 'Trend: above a moving average',
  'trend-breakout': 'Trend: new highs and lows',
  'trend-breakout-regime': 'Trend: new highs, none in red mode',
  'momentum-rotation': 'Momentum rotation',
  'mean-reversion': 'Mean reversion: RSI(2) dips',
  'diversified-trend': 'Diversified trend, tuned',
  'crypto-desk-rules': 'Crypto desk rules, 5-minute bars',
};
/** A readable name for a research family: its own title, or a plain name and how many settings were tried. */
function familyTitle(f) {
  if (f.title) return f.title;
  const base = FAMILY_NAMES[f.family] || f.family.replace(/[-:]/g, ' ').replace(/^./, (c) => c.toUpperCase());
  return f.variants > 1 ? `${base} (${f.variants} settings)` : base;
}

const r4 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 1e4) / 1e4);
const r2 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);

function readDir(dir) {
  if (!existsSync(dir)) return [];
  return byTime(
    readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .map((f) => ({ file: f.replace(/\.json$/, ''), ...JSON.parse(readFileSync(join(dir, f), 'utf8')) })),
  );
}

/** The first Monday of the month after a 'YYYY-MM-DD' date: when the evidence desk rebalances next. */
export function nextFirstMonday(iso) {
  const d = new Date(`${iso}T12:00:00Z`);
  const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1, 12));
  return new Date(first.getTime() + ((8 - first.getUTCDay()) % 7) * DAY).toISOString().slice(0, 10);
}

/**
 * Round trips of a long-only book from its trades, oldest first: each sale's
 * proceeds against the average cost of what it sold. Returns { pnl, at } per sale.
 */
export function roundTrips(trades) {
  const pos = new Map(); // symbol -> { qty, cost }
  const out = [];
  for (const x of trades) {
    const p = pos.get(x.symbol) || { qty: 0, cost: 0 };
    if (x.side === 'buy') {
      p.qty += Number(x.qty) || 0;
      p.cost += Number(x.usd) || 0; // the fee is inside what was paid
    } else if (p.qty > 0) {
      const part = Math.min(1, (Number(x.qty) || 0) / p.qty);
      const cost = p.cost * part;
      out.push({ symbol: x.symbol, at: x.at, pnl: Number(x.usd) - (Number(x.fee) || 0) - cost });
      p.qty -= p.qty * part;
      p.cost -= cost;
    }
    pos.set(x.symbol, p);
  }
  return out;
}

/** One scorecard row from per-trade results and the desk's money. */
function scoreRow({ desk, status, since, sessions, trades, results, fees, start, end, startOfWeek }) {
  const wins = results.filter((x) => x > 0);
  const losses = results.filter((x) => x <= 0);
  const avg = (a) => (a.length ? r2(a.reduce((s, x) => s + x, 0) / a.length) : null);
  return {
    desk,
    status,
    since,
    sessions,
    trades,
    closed: results.length,
    winRate: results.length ? r4(wins.length / results.length) : null,
    avgWin: avg(wins),
    avgLoss: avg(losses),
    biggestLoss: losses.length ? r2(Math.min(...losses)) : null,
    fees: fees == null ? null : r2(fees),
    net: start != null && end != null ? r2(end - start) : null,
    netPct: start ? r4(end / start - 1) : null,
    net7d: startOfWeek != null && end != null ? r2(end - startOfWeek) : null,
  };
}

/** When a night's entry window closed, as an ISO time, from its local date, clock times and zone label. */
function nightEnd(n) {
  const offset = { PST: '-08:00', PDT: '-07:00' }[n.tz] || 'Z';
  let at = Date.parse(`${n.date}T${n.to}:00${offset}`);
  if (n.to < n.from) at += DAY; // the window ran past midnight
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
}

/**
 * The control period, from the overnight workflow, so the two can't disagree:
 * its last day, and whether it still runs on a schedule (it was stopped on
 * 9 December 2026, when its schedule was removed).
 */
function controlEnd() {
  try {
    const yml = readFileSync(join(ROOT, '..', '.github', 'workflows', 'paper-desk.yml'), 'utf8');
    return { end: yml.match(/CONTROL_END:\s*'(\d{4}-\d{2}-\d{2})'/)?.[1] ?? null, stopped: !/^\s*schedule:/m.test(yml) };
  } catch {
    return { end: null, stopped: false };
  }
}

export function buildDashboard(root, { now = Date.now(), terminal = null } = {}) {
  const rebalances = readDir(join(root, 'trend', 'rebalances')).filter((r) => !r.dryRun && !r.skipReason);
  const last = rebalances.at(-1) || null;
  const runs = readDir(join(root, 'research', 'runs'));
  const lastRun = runs.at(-1) || null;
  const ctDays = readDir(join(root, 'crypto-trend', 'days')).filter((d) => !d.dryRun && !d.skipReason);
  const ct = ctDays.at(-1) || null;
  const nights = ['meme', 'crypto']
    .flatMap((desk) => readDir(join(root, desk, 'nights')).map((n) => ({ ...n, desk: n.desk || desk })))
    .sort((a, b) => (nightEnd(a) || '').localeCompare(nightEnd(b) || ''));

  // ── the evidence desk's book ──
  const capital = last?.capital ?? last?.equity ?? 0;
  const books = last?.sleeves?.books;
  const positions = Object.entries(FUNDS).map(([symbol, [name, group]]) => {
    const w = last?.weights?.[symbol] ?? 0;
    const sig = last?.signals?.[symbol] || {};
    return {
      symbol,
      name,
      group,
      side: w > 1e-9 ? 'long' : w < -1e-9 ? 'short' : 'flat',
      weight: r4(w),
      shares: last?.targetQty?.[symbol] ?? 0,
      dollars: Math.round(w * capital),
      trend: books ? r4(books.trend?.[symbol] ?? 0) : null,
      momentum: books ? r4(books.momentum?.[symbol] ?? 0) : null,
      spy: books ? r4(books.spy?.[symbol] ?? 0) : null,
      r1m: sig.r1m ?? null,
      r3m: sig.r3m ?? null,
      r12m: sig.r12m ?? null,
      vol: sig.vol ?? null,
    };
  });
  const longs = positions.filter((p) => p.side === 'long');
  const shorts = positions.filter((p) => p.side === 'short');
  const sum = (list) => list.reduce((a, p) => a + Math.abs(p.weight), 0);
  const perf = last ? trendPerformance(rebalances) : null;
  const history = (last?.history || []).filter((x) => x.equity > 0 && x.d >= (rebalances[0]?.at || '').slice(0, 10));

  // ── research ──
  const research = (lastRun?.families || []).map((f, i) => {
    const gates = f.gates || [];
    return {
      rank: i + 1,
      title: familyTitle(f),
      family: f.family,
      universe: UNIVERSES[f.universe] || f.label || f.universe,
      evidence: f.evidence?.tier || 'unrated',
      verdict: f.verdict,
      passed: gates.filter((g) => g.pass).length,
      gates: gates.length,
      failedOn: gates.filter((g) => !g.pass).map((g) => g.gate).join('; '),
      cagr: r4(f.oos?.cagr),
      sharpe: r2(f.oos?.sharpe),
      maxDrawdown: r4(f.oos?.maxDrawdown),
      benchmark: f.benchName || null,
      benchCagr: r4(f.benchmark?.cagr),
      benchSharpe: r2(f.benchmark?.sharpe),
      vsBenchmark: f.vsBenchmark?.label || null,
    };
  });
  const best = [...research].sort((a, b) => b.passed - a.passed || (b.sharpe ?? -9) - (a.sharpe ?? -9))[0] || null;

  // ── control desks ──
  const controls = nights.map((n) => ({
    desk: DESK_TAGS[n.desk] || n.desk.toUpperCase(),
    night: n.file,
    date: n.date,
    window: `${n.from}–${n.to} ${n.tz || 'UTC'}`,
    start: n.start,
    final: n.final,
    multiple: n.start ? r2(n.final / n.start) : null,
    trades: n.trades,
    green: n.green,
    red: n.red,
    fees: n.fees,
    avgTradePct: n.avgTradePct ?? null,
    finished: n.finished,
  }));
  const deskTotal = (tag) => {
    const done = controls.filter((c) => c.desk === tag && c.finished);
    return { in: r2(done.reduce((a, c) => a + c.start, 0)), out: r2(done.reduce((a, c) => a + c.final, 0)), nights: done.length };
  };
  const meme = deskTotal('MEME');
  const crypto = deskTotal('CRYPTO');

  // ── the decision log ──
  const log = [];
  const add = (at, desk, kind, text, extra = {}) => at && log.push({ at, desk, kind, text, symbol: extra.symbol ?? null, pnl: extra.pnl ?? null });
  for (const r of rebalances) {
    const tag = DESIGNS[r.design || 'trend']?.tag || 'TREND';
    const w = Object.values(r.weights || {});
    const t0 = Date.parse(r.at);
    add(r.at, tag, 'REBAL', `monthly rebalance · ${w.filter((x) => x > 0).length} long, ${w.filter((x) => x < 0).length} short · ${Math.round(r.gross * 100)}% of the book`);
    (r.orders || []).forEach((o, i) =>
      add(new Date(t0 + i + 1).toISOString(), tag, orderFailed(o) ? 'FAIL' : 'ORDER', `${o.side} ${o.qty} ${o.symbol} · ${o.why}${orderFailed(o) ? ` · ${o.status}` : ''}`, { symbol: o.symbol }),
    );
  }
  for (const n of nights) {
    const tag = DESK_TAGS[n.desk] || n.desk.toUpperCase();
    if (n.tradeLog) {
      for (const t of n.tradeLog) {
        add(t.openedAt, tag, 'OPEN', `bought ${t.symbol} · $${t.ticket.toFixed(2)} · score ${t.score}`, { symbol: t.symbol });
        if (t.closedAt) {
          const kind = { stop: 'STOP', trail: 'TRAIL' }[t.rule] || 'CLOSE';
          add(t.closedAt, tag, kind, `${t.rule} ${t.symbol} · ${t.pnlPct >= 0 ? '+' : ''}${t.pnlPct}%`, { symbol: t.symbol, pnl: t.pnl });
        }
      }
    }
    add(nightEnd(n), tag, 'NIGHT', `night ends · ${n.trades} trades · ${n.green} green / ${n.red} red · $${n.start.toFixed(2)} → $${n.final.toFixed(2)}`, { pnl: r2(n.final - n.start) });
  }
  for (const d of ctDays) {
    const t0 = Date.parse(d.at);
    const held = (d.positions || []).map((p) => `${p.symbol.replace('-USD', '')} ${Math.round(p.weight * 100)}%`).join(', ');
    add(d.at, 'CTREND', 'DAY', `${d.asOf} close · $${d.equity.toFixed(2)} · ${held || 'all cash'}`);
    (d.trades || []).forEach((x, i) =>
      add(new Date(t0 + i + 1).toISOString(), 'CTREND', x.side === 'buy' ? 'BUY' : 'SELL', `${x.side} ${x.symbol.replace('-USD', '')} $${Number(x.usd).toFixed(2)} · ${x.why}`, { symbol: x.symbol }),
    );
  }
  for (const run of runs.slice(-2)) {
    const fams = run.families || [];
    const top = [...fams].sort((a, b) => (b.gates || []).filter((g) => g.pass).length - (a.gates || []).filter((g) => g.pass).length)[0];
    const passedAll = fams.filter((f) => f.verdict === 'PASS').length;
    add(run.ranAt, 'RESEARCH', 'RESEARCH', `${run.trials} variants · ${passedAll} of ${fams.length} passed every gate${top ? ` · best: ${familyTitle(top)}, ${(top.gates || []).filter((g) => g.pass).length} of ${(top.gates || []).length}` : ''}`);
  }
  log.sort((a, b) => b.at.localeCompare(a.at));

  // ── markets: SPY, 60/40 and the paper account as indexes from 100 ──
  const spy = last?.spy || [];
  const iefBy = new Map((last?.ief || []).map((x) => [x.d, x.c]));
  const paperBy = new Map(history.map((x) => [x.d, x.equity]));
  const tail = spy.slice(-130);
  const markets = [];
  let mix = 100;
  for (let i = 0; i < tail.length; i++) {
    const p = tail[i];
    if (i > 0) {
      const prev = tail[i - 1];
      const ief0 = iefBy.get(prev.d);
      const ief1 = iefBy.get(p.d);
      mix *= 1 + 0.6 * (p.c / prev.c - 1) + 0.4 * (ief0 && ief1 ? ief1 / ief0 - 1 : 0);
    }
    const eq = paperBy.get(p.d);
    markets.push({ date: p.d, spy: r2((p.c / tail[0].c) * 100), sixtyForty: r2(mix), paper: eq && last ? r2((eq / rebalances[0].equity) * 100) : null });
  }

  const control = controlEnd();
  const summary = {
    builtAt: new Date(now).toISOString(),
    design: last?.design || null,
    designTitle: last ? DESIGNS[last.design || 'trend']?.title : null,
    firstRebalance: rebalances[0]?.at?.slice(0, 10) ?? null,
    lastRebalance: last?.at?.slice(0, 10) ?? null,
    nextRebalance: last ? nextFirstMonday(last.at.slice(0, 10)) : null,
    dataAsOf: last?.asOf ?? null,
    equity: history.at(-1)?.equity ?? last?.equity ?? null,
    startEquity: rebalances[0]?.equity ?? null,
    sinceStart: r4(perf?.ret),
    spySince: r4(perf?.spy),
    sixtyFortySince: r4(perf?.sixtyForty),
    worstDip: r4(perf?.worst),
    gross: r4(last?.gross),
    net: r4(positions.reduce((a, p) => a + p.weight, 0)),
    longs: longs.length,
    shorts: shorts.length,
    flat: positions.length - longs.length - shorts.length,
    longWeight: r4(sum(longs)),
    shortWeight: r4(sum(shorts)),
    sleeveTrend: r4(last?.sleeves?.trend),
    sleeveMomentum: r4(last?.sleeves?.momentum),
    sleeveSpy: r4(last?.sleeves?.spy),
    momentumPicks: (last?.sleeves?.momentumPicks || []).join(', '),
    orders: last?.orders?.length ?? 0,
    ordersFailed: (last?.orders || []).filter(orderFailed).length,
    researchAt: lastRun?.ranAt ?? null,
    researchTrials: lastRun?.trials ?? null,
    researchFamilies: research.length,
    researchPassed: research.filter((f) => f.verdict === 'PASS').length,
    bestTitle: best?.title ?? null,
    bestPassed: best?.passed ?? null,
    bestGates: best?.gates ?? null,
    liveDeskRulesTotal: r4(lastRun?.liveDeskRules?.total),
    controlEnd: control.end,
    controlStopped: control.stopped,
    memeIn: meme.in,
    memeOut: meme.out,
    memeNights: meme.nights,
    cryptoIn: crypto.in,
    cryptoOut: crypto.out,
    cryptoNights: crypto.nights,
    ctAsOf: ct?.asOf ?? null,
    ctStart: ct?.start?.asOf ?? null,
    ctStartEquity: ct?.start?.equity ?? null,
    ctEquity: ct?.equity ?? null,
    ctCash: ct?.cash ?? null,
    ctSince: ct?.sinceStart ?? null,
    ctBtcSince: ct?.btcSinceStart ?? null,
    ctHeld: ct ? ct.positions.length : null,
    ctHolding: ct ? ct.positions.map((p) => `${p.symbol.replace('-USD', '')} ${Math.round(p.weight * 100)}%`).join(', ') || 'all cash' : null,
    ctDays: ctDays.length,
    terminalAt: terminal?.at ?? null,
  };
  const cryptoRows = ct
    ? Object.entries(ct.signals).map(([symbol, x]) => {
        const p = ct.positions.find((q) => q.symbol === symbol);
        return {
          symbol,
          coin: symbol.replace('-USD', ''),
          held: Boolean(p),
          weight: p ? p.weight : 0,
          value: p ? p.value : 0,
          close: x.close,
          entryHigh: x.entryHigh,
          exitLow: x.exitLow,
          toBreakout: x.entryHigh ? r4(x.close / x.entryHigh - 1) : null,
          vol: x.vol,
        };
      })
    : [];

  // ── the weekly scorecard ──
  const weekAgo = new Date(now - 7 * DAY).toISOString();
  const scorecard = [];
  if (last) {
    const hist = history;
    const start = rebalances[0].equity;
    const end = hist.at(-1)?.equity ?? last.equity;
    const before = [...hist].reverse().find((x) => x.d <= weekAgo.slice(0, 10));
    scorecard.push(scoreRow({
      desk: `Evidence desk · ${last.design || 'trend'}`, status: 'paper', since: summary.firstRebalance, sessions: rebalances.length,
      trades: rebalances.reduce((a, r) => a + (r.orders?.length || 0), 0), results: [], fees: null, start, end, startOfWeek: before?.equity ?? start,
    }));
  }
  if (ct) {
    const trades = ctDays.flatMap((d) => (d.trades || []).map((x) => ({ ...x, at: d.at })));
    const before = [...ctDays].reverse().find((d) => d.at <= weekAgo);
    scorecard.push(scoreRow({
      desk: 'Crypto trend', status: 'paper', since: ct.start.asOf, sessions: ctDays.length, trades: trades.length,
      results: roundTrips(trades).map((x) => x.pnl), fees: trades.reduce((a, x) => a + (Number(x.fee) || 0), 0),
      start: ct.start.equity, end: ct.equity, startOfWeek: before ? before.equity : ct.start.equity,
    }));
  }
  const cryptoStatus = summary.controlStopped ? `stopped${summary.controlEnd ? `, last session ${summary.controlEnd}` : ''}` : summary.controlEnd ? `control until ${summary.controlEnd}` : 'control';
  for (const [tag, status] of [['CRYPTO', cryptoStatus], ['MEME', 'retired']]) {
    const done = nights.filter((n) => (DESK_TAGS[n.desk] || n.desk.toUpperCase()) === tag && n.finished);
    if (!done.length) continue;
    const week = done.filter((n) => (nightEnd(n) || '') >= weekAgo);
    scorecard.push(scoreRow({
      desk: tag === 'CRYPTO' ? 'Crypto control (5-minute)' : 'Memecoins',
      status,
      since: done[0].date,
      sessions: done.length,
      trades: done.reduce((a, n) => a + n.trades, 0),
      results: done.flatMap((n) => (n.tradeLog || []).filter((x) => x.status === 'closed').map((x) => Number(x.pnl))),
      fees: done.reduce((a, n) => a + (n.fees || 0), 0),
      start: done.reduce((a, n) => a + n.start, 0),
      end: done.reduce((a, n) => a + n.final, 0),
      startOfWeek: done.reduce((a, n) => a + n.final, 0) - week.reduce((a, n) => a + (n.final - n.start), 0),
    }));
  }

  return {
    summary: [summary],
    scorecard,
    positions,
    orders: (last?.orders || []).map((o) => ({ symbol: o.symbol, name: FUNDS[o.symbol]?.[0] ?? o.symbol, side: o.side, qty: o.qty, why: o.why, status: o.status })),
    research,
    controls,
    log: log.slice(0, 150),
    markets,
    crypto: cryptoRows,
    tquotes: terminal?.quotes || [],
    tbtc: terminal?.btc || [],
    tnews: (terminal?.news || []).map((n, i) => ({ rank: i + 1, ...n })),
    tmeta: [{ at: terminal?.at ?? null, quotes: terminal?.quotes?.length ?? 0, headlines: terminal?.news?.length ?? 0, fearGreed: terminal?.fng?.at(-1)?.value ?? null, fearGreedLabel: terminal?.fng?.at(-1)?.label ?? null, fearGreedWeekAgo: terminal?.fng?.at(-8)?.value ?? null, errors: (terminal?.errors || []).join('; ') }],
    tfng: terminal?.fng || [],
    tderivs: terminal?.derivs || [],
  };
}

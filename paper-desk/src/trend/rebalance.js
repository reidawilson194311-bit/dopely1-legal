import { alpacaHistory, makePanel } from '../research/history.js';
import { indicators, trendTargets } from '../research/strategies.js';
import { sleeveReturns, blendTargets, BLEND_START } from '../research/blend.js';
import { limiter, SourceError, alpacaReason } from '../sources.js';

/**
 * The evidence-backed paper desk, trading one of two designs (PAPER_DESIGN in
 * settings-research.json):
 *
 *   blend  diversified trend + cross-asset momentum + SPY at equal risk,
 *          netted into one book (Asness, Moskowitz and Pedersen 2013); the
 *          research desk's blendTargets
 *   trend  diversified trend following alone, long and short, sized by risk
 *          toward a 10% volatility target (Hurst, Ooi and Pedersen 2017); the
 *          research desk's trendTargets
 *
 * Either way it is the research desk's own function, so what is traded is
 * what was tested, across stock indices, bonds, commodities and currencies.
 *
 * It is checked every Monday and rebalances on the first one of each month
 * (Hurst et al. work from monthly data; weekly re-sizing churned about the
 * whole book every month, which the turnover research says costs too much).
 * It reads daily bars up to the last finished trading day, works out target
 * weights, and moves the Alpaca PAPER account toward them with market orders
 * in whole shares. The trading URL is hard-wired to the
 * paper endpoint: this code cannot reach a live account.
 */
const PAPER_URL = 'https://paper-api.alpaca.markets';
const DAY = 86_400_000;
export const DESIGNS = {
  blend: { tag: 'BLEND', title: 'Blend: diversified trend + cross-asset momentum + SPY, equal risk' },
  trend: { tag: 'TREND', title: 'Diversified trend following, long/short, 10% volatility target' },
};
const designOf = (R) => {
  const d = R.PAPER_DESIGN || 'trend';
  if (!DESIGNS[d]) throw new Error(`PAPER_DESIGN must be one of ${Object.keys(DESIGNS).join(', ')}, not "${d}"`);
  return d;
};

export function paperAccount({ keyId, secret, gapMs = 320 }) {
  if (!keyId || !secret) throw new Error('the evidence desk needs ALPACA_API_KEY_ID and ALPACA_API_SECRET_KEY (paper keys)');
  const limit = limiter(gapMs);
  const call = (path, init = {}) =>
    limit(async () => {
      const res = await fetch(`${PAPER_URL}${path}`, {
        ...init,
        headers: { 'APCA-API-KEY-ID': keyId, 'APCA-API-SECRET-KEY': secret, 'content-type': 'application/json', ...init.headers },
      });
      const text = await res.text();
      if (!res.ok) throw new SourceError('alpaca', `HTTP ${res.status} ${alpacaReason(res.status, text)}`, res.status);
      return text ? JSON.parse(text) : null;
    });
  return {
    clock: () => call('/v2/clock'),
    account: () => call('/v2/account'),
    positions: () => call('/v2/positions'),
    asset: (s) => call(`/v2/assets/${s}`),
    order: (symbol, qty, side) => call('/v2/orders', { method: 'POST', body: JSON.stringify({ symbol, qty: String(qty), side, type: 'market', time_in_force: 'day' }) }),
    getOrder: (id) => call(`/v2/orders/${encodeURIComponent(id)}`),
    history: () => call('/v2/account/portfolio/history?period=1A&timeframe=1D'),
  };
}

/** New York's date for a time, 'YYYY-MM-DD'. */
const nyDate = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(ms));
const nyMonth = (ms) => nyDate(ms).slice(0, 7);

/**
 * Orders that move current holdings to target share counts. A position that
 * flips between long and short is closed first, then reopened, because a
 * broker will not do both in one order; the reopen is marked `flip`, and is
 * only sent once the close has filled. Changes worth less than minTradeUsd
 * are skipped, so the book is not churned over small wiggles (the
 * buy/hold-spread idea from Novy-Marx and Velikov 2016).
 */
export function planOrders({ targetQty, currentQty, prices, minTradeUsd }) {
  const orders = [];
  const skipped = [];
  for (const s of new Set([...Object.keys(targetQty), ...Object.keys(currentQty)])) {
    const want = targetQty[s] || 0;
    const have = currentQty[s] || 0;
    if (want === have) continue;
    const flips = have !== 0 && want !== 0 && Math.sign(want) !== Math.sign(have);
    if (flips) {
      orders.push({ symbol: s, qty: Math.abs(have), side: have > 0 ? 'sell' : 'buy', why: 'close before flipping' });
      orders.push({ symbol: s, qty: Math.abs(want), side: want > 0 ? 'buy' : 'sell', why: want > 0 ? 'open long' : 'open short', flip: true });
      continue;
    }
    const delta = want - have;
    // Always allowed to close a position completely; small top-ups wait.
    if (want !== 0 && Math.abs(delta) * (prices[s] || 0) < minTradeUsd) {
      skipped.push({ symbol: s, delta, why: `under $${minTradeUsd}` });
      continue;
    }
    orders.push({ symbol: s, qty: Math.abs(delta), side: delta > 0 ? 'buy' : 'sell', why: want === 0 ? 'close' : have === 0 ? (want > 0 ? 'open long' : 'open short') : 'resize' });
  }
  // Sells first, so the cash from them is there for the buys.
  orders.sort((a, b) => (a.side === b.side ? 0 : a.side === 'sell' ? -1 : 1));
  return { orders, skipped };
}

/** An order that did not go through: refused by Alpaca, or held back because the close before it never filled. */
export const orderFailed = (o) => /^(failed|not sent)/.test(o?.status || '');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** Alpaca order states after which an order will never fill. */
const DEAD = new Set(['canceled', 'expired', 'rejected', 'done_for_day', 'stopped', 'suspended']);

/**
 * Waits for an order to fill, asking Alpaca every pollMs for up to waitMs.
 * Returns Alpaca's last word on it: 'filled', a dead state, or the state it was
 * still in when time ran out.
 */
async function waitForFill(acct, id, { waitMs, pollMs, sleep }) {
  let status = 'unknown';
  for (let waited = 0; ; waited += pollMs) {
    try {
      status = (await acct.getOrder(id)).status;
    } catch (err) {
      status = `unknown (${err.message})`;
    }
    if (status === 'filled' || DEAD.has(status) || waited >= waitMs) return status;
    await sleep(pollMs);
  }
}

export async function rebalanceTrend({ settings: R, e, log = console.log, dryRun = false, force = false, lastRebalance = null, now = Date.now(), fillWaitMs = 90_000, pollMs = 2_000, sleep = wait }) {
  const design = designOf(R);
  const acct = paperAccount({ keyId: e.alpacaKeyId, secret: e.alpacaSecret });
  const clock = await acct.clock();
  if (!clock.is_open && !dryRun) {
    return { design, skipReason: 'market closed', at: new Date(now).toISOString() };
  }
  // Once a month: a weekly check between rebalances just reports where things
  // stand. Switching designs rebalances at once, so the account holds what it says.
  const sameDesign = (lastRebalance?.design || 'trend') === design;
  if (!force && !dryRun && lastRebalance && sameDesign && nyMonth(Date.parse(lastRebalance.at)) === nyMonth(now)) {
    const account = await acct.account();
    return { design, skipReason: 'holding until the first Monday of next month', at: new Date(now).toISOString(), equity: Number(account.equity) };
  }

  // Daily bars up to the last FINISHED trading day: today's bar is still forming.
  // About two years: the blend needs a year for its signals plus a risk window.
  const hist = alpacaHistory({ keyId: e.alpacaKeyId, secret: e.alpacaSecret });
  const bars = await hist.daily(R.MULTI_ASSET_SYMBOLS, now - 800 * DAY);
  const today = nyDate(now);
  for (const [s, list] of bars) bars.set(s, list.filter((b) => b.d < today));
  const panel = makePanel(bars);
  const t = panel.dates.length - 1;
  const ind = indicators(panel);
  const noShort = R.NO_SHORT || [];
  let weights;
  let sleeves = null;
  if (design === 'blend') {
    const returns = sleeveReturns(panel, { costRate: R.MULTI_ASSET_COST_RATE ?? 0.0008, borrowRate: R.SHORT_BORROW_RATE ?? 0, noShort, targetVol: R.TREND_TARGET_VOL });
    const b = blendTargets(panel, ind, t, { returns, noShort, targetVol: R.TREND_TARGET_VOL });
    if (!b) throw new Error(`the blend needs more than ${BLEND_START} trading days of history; Alpaca gave ${panel.dates.length}`);
    weights = b.weights;
    const [trend, momentum, spy] = b.sleeveWeights;
    const round = (o) => Object.fromEntries(Object.entries(o).map(([s, x]) => [s, Math.round(x * 1e5) / 1e5]));
    sleeves = {
      trend, momentum, spy,
      momentumPicks: Object.keys(b.sleeves[1]),
      trendGross: Object.values(b.sleeves[0]).reduce((a, x) => a + Math.abs(x), 0),
      // Each sleeve's own book, before the sleeve weights: what the command center's ring shows per fund.
      books: { trend: round(b.sleeves[0]), momentum: round(b.sleeves[1]), spy: round(b.sleeves[2]) },
    };
  } else {
    weights = trendTargets(panel, ind, t, { longShort: true, targetVol: R.TREND_TARGET_VOL, periodsPerYear: 252, noShort });
  }
  // What each fund's signal saw: 1-, 3- and 12-month returns and 60-day volatility, as of the last close.
  const signals = {};
  for (const s of panel.symbols) {
    const r = (n) => {
      const x = ind.ret(s, n, t);
      return x == null ? null : Math.round(x * 1e4) / 1e4;
    };
    const v = ind.vol(s, 60, t, 252);
    signals[s] = { r1m: r(21), r3m: r(63), r12m: r(252), vol: v == null ? null : Math.round(v * 1e4) / 1e4 };
  }

  const account = await acct.account();
  const equity = Number(account.equity);
  const capital = equity * R.TREND_CAPITAL_FRACTION;
  const held = await acct.positions();
  const currentQty = {};
  for (const p of held) if (R.MULTI_ASSET_SYMBOLS.includes(p.symbol)) currentQty[p.symbol] = Number(p.qty);

  const prices = {};
  const targetQty = {};
  const notes = [];
  for (const s of R.MULTI_ASSET_SYMBOLS) {
    const price = panel.close[s]?.[t];
    if (!price) continue;
    prices[s] = price;
    let w = weights[s] || 0;
    if (w < 0) {
      const a = await acct.asset(s).catch(() => null);
      if (!a?.shortable) {
        notes.push(`${s}: wanted short, but Alpaca cannot short it, so flat instead (add it to NO_SHORT so the research matches)`);
        w = 0;
        weights[s] = 0; // report what is actually held
      }
    }
    const q = Math.trunc((w * capital) / price);
    if (q !== 0) targetQty[s] = q;
  }

  const { orders, skipped } = planOrders({ targetQty, currentQty, prices, minTradeUsd: capital * R.TREND_MIN_TRADE_FRACTION });
  const placed = [];
  const send = async (o) => {
    if (dryRun) return { ...o, status: 'dry run' };
    try {
      const res = await acct.order(o.symbol, o.qty, o.side);
      return { ...o, status: res.status, id: res.id };
    } catch (err) {
      log(`order failed: ${o.side} ${o.qty} ${o.symbol}: ${err.message}`);
      return { ...o, status: `failed: ${err.message}` };
    }
  };
  // Everything but the reopen half of a flip goes first. Alpaca refuses the
  // reopen while the close is still pending (on 7 December the DBA long was
  // refused that way), so each reopen waits until its close has filled.
  for (const o of orders.filter((x) => !x.flip)) placed.push(await send(o));
  for (const o of orders.filter((x) => x.flip)) {
    if (dryRun) {
      placed.push(await send(o));
      continue;
    }
    const close = placed.find((p) => p.symbol === o.symbol && p.why === 'close before flipping');
    let state = close?.status || 'missing';
    if (close?.id && !orderFailed(close)) {
      state = await waitForFill(acct, close.id, { waitMs: fillWaitMs, pollMs, sleep });
      close.status = state;
    }
    if (state === 'filled') {
      placed.push(await send(o));
      continue;
    }
    const why = orderFailed(close) ? 'the close was refused' : `the close was still "${state}" after ${Math.round(fillWaitMs / 1000)} seconds`;
    placed.push({ ...o, status: `not sent: ${why}` });
    notes.push(`${o.symbol}: ${why}, so the ${o.why.replace('open ', '')} side was not opened. A forced run (force) finishes it.`);
    log(`order held back: ${o.side} ${o.qty} ${o.symbol}: ${why}`);
  }

  // Performance so far, from Alpaca's own record of the paper account's daily equity.
  let history = null;
  try {
    const h = await acct.history();
    history = (h.timestamp || []).map((ts, i) => ({ d: nyDate(ts * 1000), equity: h.equity[i] })).filter((x) => x.equity != null);
  } catch (err) {
    log(`portfolio history: ${err.message}`);
  }
  const spy = (panel.symbols.includes('SPY') ? panel.dates.map((d, i) => ({ d, c: panel.close.SPY[i] })) : []).filter((x) => x.c);
  const ief = (panel.symbols.includes('IEF') ? panel.dates.map((d, i) => ({ d, c: panel.close.IEF[i] })) : []).filter((x) => x.c);

  return {
    design,
    at: new Date(now).toISOString(),
    asOf: panel.dates[t],
    dryRun,
    sleeves,
    signals,
    equity,
    capital,
    weights,
    gross: Object.values(weights).reduce((a, x) => a + Math.abs(x), 0),
    targetQty,
    currentQty,
    orders: placed,
    skipped,
    notes,
    history,
    spy,
    ief,
  };
}

const pct = (x, d = 1) => (x == null || !Number.isFinite(x) ? '–' : `${x >= 0 ? '+' : ''}${(x * 100).toFixed(d)}%`);

/** Return of a benchmark between two dates, from a list of { d, c } closes. */
function retBetween(list, from, to) {
  const a = list.filter((x) => x.d >= from)[0];
  const b = [...list].reverse().find((x) => x.d <= to);
  return a && b ? b.c / a.c - 1 : null;
}

/** Summary of the desk since its first rebalance, against SPY and 60/40 over the same days. */
export function trendPerformance(rebalances) {
  const first = rebalances.filter((r) => !r.dryRun && !r.skipReason)[0];
  const last = rebalances.filter((r) => r.history?.length).at(-1);
  if (!first || !last) return null;
  const start = first.asOf;
  const hist = last.history.filter((x) => x.d >= first.at.slice(0, 10));
  if (hist.length < 1) return null;
  const startEq = first.equity;
  const endEq = hist.at(-1).equity;
  let peak = startEq;
  let worst = 0;
  for (const x of hist) {
    peak = Math.max(peak, x.equity);
    worst = Math.min(worst, x.equity / peak - 1);
  }
  const end = hist.at(-1).d;
  const spy = retBetween(last.spy || [], start, end);
  const ief = retBetween(last.ief || [], start, end);
  return { start, end, startEq, endEq, ret: endEq / startEq - 1, worst, spy, sixtyForty: spy != null && ief != null ? 0.6 * spy + 0.4 * ief : null, weeks: new Set(rebalances.filter((r) => !r.dryRun && !r.skipReason).map((r) => r.at.slice(0, 10))).size };
}

const tagOf = (r) => `[${DESIGNS[r.design || 'trend'].tag}]`;
const pct0 = (x) => `${Math.round(x * 100)}%`;
/** "trend 41%, momentum 26% (GLD, SLV, QQQ), SPY 33%" for a blend rebalance. */
const sleeveLine = (s) => `trend ${pct0(s.trend)}, momentum ${pct0(s.momentum)}${s.momentumPicks?.length ? ` (${s.momentumPicks.join(', ')})` : ''}, SPY ${pct0(s.spy)}`;

export function trendMessage(r, perf) {
  if (r.skipReason) return `${tagOf(r)} no rebalance: ${r.skipReason}.${r.equity ? ` Paper equity $${Math.round(r.equity).toLocaleString('en-US')}.` : ''}`;
  const sorted = Object.entries(r.weights).filter(([, w]) => w !== 0).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
  const longs = sorted.filter(([, w]) => w > 0).length;
  const shorts = sorted.filter(([, w]) => w < 0).length;
  const top = sorted.slice(0, 5).map(([s, w]) => `${w > 0 ? 'long' : 'short'} ${s} ${Math.round(Math.abs(w) * 100)}%`).join(', ');
  const lines = [
    `${tagOf(r)} monthly rebalance${r.dryRun ? ' (dry run, nothing sent)' : ''}, PAPER: ${longs} long, ${shorts} short, gross ${Math.round(r.gross * 100)}% of the book.`,
    ...(r.sleeves ? [`Equal-risk sleeves: ${sleeveLine(r.sleeves)}.`] : []),
    `Biggest: ${top || 'none'}.`,
    `${r.orders.length} orders${r.orders.some(orderFailed) ? ` (${r.orders.filter(orderFailed).length} failed or held back)` : ''}, ${r.skipped.length} small changes skipped. Equity $${Math.round(r.equity).toLocaleString('en-US')}.`,
  ];
  if (perf) lines.push(`Since ${perf.start}: ${pct(perf.ret)} (worst dip ${pct(perf.worst)}); SPY ${pct(perf.spy)}, 60/40 ${pct(perf.sixtyForty)} over the same days.`);
  return lines.join('\n');
}

const ABOUT = {
  blend:
    'The blend: three return sources that tend not to move together, at equal risk (Asness, Moskowitz & Pedersen 2013). **Trend**: diversified trend following, every fund long or short by the average sign of its 1-, 3- and 12-month returns, sized by its own risk, aimed at 10% volatility (Hurst, Ooi & Pedersen 2017). **Momentum**: the 3 strongest funds over the last 12 months. **SPY**: plain US stocks. Each sleeve is sized by the inverse of its own volatility over the last 63 trading days, and the three are netted into one book with no leverage. It was the strongest design in the research (6 of 7 gates), though not yet a pass.',
  trend:
    'Diversified trend following as the long-run research describes it (Hurst, Ooi & Pedersen 2017): every market is long or short by the average sign of its 1-, 3- and 12-month returns, sized by its own risk, with the book aimed at 10% volatility and no leverage.',
};

export function trendPage(rebalances) {
  const perf = trendPerformance(rebalances);
  const design = rebalances.filter((r) => !r.skipReason).at(-1)?.design || 'trend';
  const rows = rebalances
    .filter((r) => !r.skipReason)
    .map((r, i, all) => {
      // A second run the same day (a forced re-run) gets its own row and says so.
      const repeat = i > 0 && all[i - 1].at.slice(0, 10) === r.at.slice(0, 10);
      const sorted = Object.entries(r.weights).filter(([, w]) => w !== 0).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
      const how = r.sleeves ? `blend: ${sleeveLine(r.sleeves)}` : r.design || 'trend';
      return `| ${r.at.slice(0, 10)}${r.dryRun ? ' (dry run)' : ''}${repeat ? ' (repeat run)' : ''} | ${how} | $${Math.round(r.equity).toLocaleString('en-US')} | ${sorted.filter(([, w]) => w > 0).length} / ${sorted.filter(([, w]) => w < 0).length} | ${Math.round(r.gross * 100)}% | ${sorted.slice(0, 4).map(([s, w]) => `${w > 0 ? '+' : '−'}${s} ${Math.round(Math.abs(w) * 100)}%`).join(', ')} | ${r.orders.length} |`;
    });
  return [
    `# Evidence desk (paper): ${design}`,
    '',
    `${ABOUT[design]} 23 ETFs across stock indices, bonds, commodities and currencies. Rebalanced on the first Monday of each month on an Alpaca **paper** account, with pretend money; funds Alpaca cannot short are long or flat only.`,
    '',
    perf
      ? `**Since ${perf.start} (${perf.weeks} rebalance${perf.weeks === 1 ? '' : 's'}): ${pct(perf.ret)}, worst dip ${pct(perf.worst)}. Same days: SPY ${pct(perf.spy)}, 60/40 ${pct(perf.sixtyForty)}.**`
      : '**No results yet: the first rebalance is still to come.**',
    '',
    'Weeks prove little. The research says designs like this earn their keep over years and in crises, and are often flat or down in between. The research desk keeps re-testing it on history every Saturday.',
    '',
    '| Rebalance | Design | Equity | Long / short | Gross | Biggest positions | Orders |',
    '|---|---|---|---|---|---|---|',
    ...rows,
  ].join('\n');
}

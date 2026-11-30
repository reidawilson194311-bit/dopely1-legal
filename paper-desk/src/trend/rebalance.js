import { alpacaHistory, makePanel } from '../research/history.js';
import { indicators, trendTargets } from '../research/strategies.js';
import { limiter, SourceError } from '../sources.js';

/**
 * The evidence-backed paper desk: diversified trend following, long and
 * short, across stock indices, bonds, commodities and currencies, sized by
 * risk toward a 10% volatility target (Hurst, Ooi and Pedersen 2017). It uses
 * exactly the research desk's trendTargets, so what is traded is what was
 * tested.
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

export function paperAccount({ keyId, secret, gapMs = 320 }) {
  if (!keyId || !secret) throw new Error('the trend desk needs ALPACA_API_KEY_ID and ALPACA_API_SECRET_KEY (paper keys)');
  const limit = limiter(gapMs);
  const call = (path, init = {}) =>
    limit(async () => {
      const res = await fetch(`${PAPER_URL}${path}`, {
        ...init,
        headers: { 'APCA-API-KEY-ID': keyId, 'APCA-API-SECRET-KEY': secret, 'content-type': 'application/json', ...init.headers },
      });
      const text = await res.text();
      if (!res.ok) throw new SourceError('alpaca', `HTTP ${res.status} ${res.status === 401 || res.status === 403 ? 'keys refused (are they the PAPER keys?)' : text.slice(0, 200)}`, res.status);
      return text ? JSON.parse(text) : null;
    });
  return {
    clock: () => call('/v2/clock'),
    account: () => call('/v2/account'),
    positions: () => call('/v2/positions'),
    asset: (s) => call(`/v2/assets/${s}`),
    order: (symbol, qty, side) => call('/v2/orders', { method: 'POST', body: JSON.stringify({ symbol, qty: String(qty), side, type: 'market', time_in_force: 'day' }) }),
    history: () => call('/v2/account/portfolio/history?period=1A&timeframe=1D'),
  };
}

/** New York's date for a time, 'YYYY-MM-DD'. */
const nyDate = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(ms));
const nyMonth = (ms) => nyDate(ms).slice(0, 7);

/**
 * Orders that move current holdings to target share counts. A position that
 * flips between long and short is closed first, then reopened, because a
 * broker will not do both in one order. Changes worth less than minTradeUsd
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
      orders.push({ symbol: s, qty: Math.abs(want), side: want > 0 ? 'buy' : 'sell', why: want > 0 ? 'open long' : 'open short' });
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

export async function rebalanceTrend({ settings: R, e, log = console.log, dryRun = false, force = false, lastRebalance = null, now = Date.now() }) {
  const acct = paperAccount({ keyId: e.alpacaKeyId, secret: e.alpacaSecret });
  const clock = await acct.clock();
  if (!clock.is_open && !dryRun) {
    return { skipReason: 'market closed', at: new Date(now).toISOString() };
  }
  // Once a month: a weekly check between rebalances just reports where things stand.
  if (!force && !dryRun && lastRebalance && nyMonth(Date.parse(lastRebalance.at)) === nyMonth(now)) {
    const account = await acct.account();
    return { skipReason: 'holding until the first Monday of next month', at: new Date(now).toISOString(), equity: Number(account.equity) };
  }

  // Daily bars up to the last FINISHED trading day: today's bar is still forming.
  const hist = alpacaHistory({ keyId: e.alpacaKeyId, secret: e.alpacaSecret });
  const bars = await hist.daily(R.MULTI_ASSET_SYMBOLS, now - 500 * DAY);
  const today = nyDate(now);
  for (const [s, list] of bars) bars.set(s, list.filter((b) => b.d < today));
  const panel = makePanel(bars);
  const t = panel.dates.length - 1;
  const weights = trendTargets(panel, indicators(panel), t, { longShort: true, targetVol: R.TREND_TARGET_VOL, periodsPerYear: 252, noShort: R.NO_SHORT || [] });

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
  for (const o of orders) {
    if (dryRun) {
      placed.push({ ...o, status: 'dry run' });
      continue;
    }
    try {
      const res = await acct.order(o.symbol, o.qty, o.side);
      placed.push({ ...o, status: res.status, id: res.id });
    } catch (err) {
      placed.push({ ...o, status: `failed: ${err.message}` });
      log(`order failed: ${o.side} ${o.qty} ${o.symbol}: ${err.message}`);
    }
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
    at: new Date(now).toISOString(),
    asOf: panel.dates[t],
    dryRun,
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
  return { start, end, startEq, endEq, ret: endEq / startEq - 1, worst, spy, sixtyForty: spy != null && ief != null ? 0.6 * spy + 0.4 * ief : null, weeks: rebalances.filter((r) => !r.dryRun && !r.skipReason).length };
}

export function trendMessage(r, perf) {
  if (r.skipReason) return `[TREND] no rebalance: ${r.skipReason}.${r.equity ? ` Paper equity $${Math.round(r.equity).toLocaleString('en-US')}.` : ''}`;
  const sorted = Object.entries(r.weights).filter(([, w]) => w !== 0).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
  const longs = sorted.filter(([, w]) => w > 0).length;
  const shorts = sorted.filter(([, w]) => w < 0).length;
  const top = sorted.slice(0, 5).map(([s, w]) => `${w > 0 ? 'long' : 'short'} ${s} ${Math.round(Math.abs(w) * 100)}%`).join(', ');
  const lines = [
    `[TREND] monthly rebalance${r.dryRun ? ' (dry run, nothing sent)' : ''}, PAPER: ${longs} long, ${shorts} short, gross ${Math.round(r.gross * 100)}% of the book.`,
    `Biggest: ${top || 'none'}.`,
    `${r.orders.length} orders${r.orders.some((o) => o.status?.startsWith('failed')) ? ` (${r.orders.filter((o) => o.status?.startsWith('failed')).length} failed)` : ''}, ${r.skipped.length} small changes skipped. Equity $${Math.round(r.equity).toLocaleString('en-US')}.`,
  ];
  if (perf) lines.push(`Since ${perf.start}: ${pct(perf.ret)} (worst dip ${pct(perf.worst)}); SPY ${pct(perf.spy)}, 60/40 ${pct(perf.sixtyForty)} over the same days.`);
  return lines.join('\n');
}

export function trendPage(rebalances) {
  const perf = trendPerformance(rebalances);
  const rows = rebalances
    .filter((r) => !r.skipReason)
    .map((r) => {
      const sorted = Object.entries(r.weights).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
      return `| ${r.at.slice(0, 10)}${r.dryRun ? ' (dry run)' : ''} | $${Math.round(r.equity).toLocaleString('en-US')} | ${sorted.filter(([, w]) => w > 0).length} / ${sorted.filter(([, w]) => w < 0).length} | ${Math.round(r.gross * 100)}% | ${sorted.slice(0, 4).map(([s, w]) => `${w > 0 ? '+' : '−'}${s} ${Math.round(Math.abs(w) * 100)}%`).join(', ')} | ${r.orders.length} |`;
    });
  return [
    '# Trend desk (evidence-backed, paper)',
    '',
    'Diversified trend following as the long-run research describes it (Hurst, Ooi & Pedersen 2017): every market is long or short by the average sign of its 1-, 3- and 12-month returns, sized by its own risk, with the book aimed at 10% volatility and no leverage. 23 ETFs across stock indices, bonds, commodities and currencies. Rebalanced on the first Monday of each month on an Alpaca **paper** account, with pretend money; funds Alpaca cannot short are long or flat only.',
    '',
    perf
      ? `**Since ${perf.start} (${perf.weeks} rebalance${perf.weeks === 1 ? '' : 's'}): ${pct(perf.ret)}, worst dip ${pct(perf.worst)}. Same days: SPY ${pct(perf.spy)}, 60/40 ${pct(perf.sixtyForty)}.**`
      : '**No results yet: the first rebalance is still to come.**',
    '',
    'Weeks prove little. The research says this design earns its keep over years and in crises, and is often flat or down in between. The research desk keeps re-testing it on history every Saturday.',
    '',
    '| Rebalance | Equity | Long / short | Gross | Biggest positions | Orders |',
    '|---|---|---|---|---|---|',
    ...rows,
  ].join('\n');
}

import { coinbaseHistory, makePanel } from '../research/history.js';
import { indicators, breakoutMembers, weigh } from '../research/strategies.js';
import { coinbase } from '../liquid/coinbase.js';

/**
 * The daily crypto trend desk, on paper. It runs the research desk's breakout
 * rule on 12 major coins, once a day after the daily close (00:00 UTC):
 *
 *   - a coin not held comes in when it closes at or above its highest close of
 *     the N days before; one held stays in while it closes above its lowest
 *     close of the N/2 days before (Donchian; the Turtles)
 *   - each holding is sized toward the crypto volatility target, never above
 *     an equal share of the universe; the rest stays in cash
 *   - the book is rebalanced when the set of holdings changes, and every
 *     REBALANCE_DAYS anyway
 *
 * It is the same rule, sizing and rebalancing the research desk tested
 * (trend-breakout on crypto majors: 5 of 7 checks), so what trades is what was
 * tested. Fills are paper fills at Coinbase's live bid and ask less the taker
 * fee. Nothing is ever sent anywhere: there is no account and no key.
 *
 * State lives in the previous day's record: cash, coins held, the set the
 * rule holds, the last rebalance and the starting point for the comparison
 * with simply holding Bitcoin.
 */

const DAY = 86_400_000;
const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const r2 = (x) => Math.round(x * 100) / 100;

export async function runCryptoTrend({ settings: R, last = null, dryRun = false, now = Date.now(), log = console.log, history = coinbaseHistory(), market = null }) {
  const C = R.CRYPTO_TREND;
  const symbols = R.CRYPTO_SYMBOLS;
  const asOf = utcDay(now - DAY); // the last finished daily candle
  if (last && !dryRun && last.asOf >= asOf) {
    return { skipReason: `already ran for ${last.asOf}`, at: new Date(now).toISOString(), asOf: last.asOf };
  }

  // Daily closes up to the last finished day.
  const bars = new Map();
  for (const s of symbols) {
    const list = await history.daily(s, now - 150 * DAY, now);
    bars.set(s, list.filter((b) => b.d <= asOf));
  }
  const panel = makePanel(bars);
  const t = panel.dates.length - 1;
  if (t < C.N + 1) throw new Error(`the crypto trend desk needs more than ${C.N} days of history; Coinbase gave ${panel.dates.length}`);
  const notes = [];
  if (panel.dates[t] !== asOf) notes.push(`latest daily close is ${panel.dates[t]}, not ${asOf}`);
  const ind = indicators(panel);

  // What the rule wants, given what it held.
  const held = new Set(last?.held || []);
  const members = breakoutMembers(panel, ind, t, held, C.N);
  const want = new Set(members);
  const same = want.size === held.size && [...want].every((s) => held.has(s));
  const daysSince = last?.lastRebalance ? Math.round((Date.parse(asOf) - Date.parse(last.lastRebalance)) / DAY) : Infinity;
  const rebalance = !same || daysSince >= C.REBALANCE_DAYS;
  const reason = !last ? 'first day' : !same ? 'the set of coins changed' : rebalance ? `${C.REBALANCE_DAYS} days since the last rebalance` : 'no change';
  const targets = rebalance ? weigh(want, panel, t, ind, { sizing: C.SIZING, targetVol: R.CRYPTO_TARGET_VOL, periodsPerYear: 365 }) : null;

  // Live prices and the account marked at the bid.
  const mk = market || coinbase({ settings: { TAKER_FEE_PCT: C.TAKER_FEE_PCT, EXTRA_SLIPPAGE_BPS: 0, SYMBOLS: symbols, MIN_DAY_USD: 0 } });
  const holdings = { ...(last?.holdings || {}) };
  let cash = last ? last.cash : C.START_EQUITY;
  const quoted = new Set([...Object.keys(holdings), ...Object.keys(targets || {}), 'BTC-USD']);
  const quotes = await mk.quotes([...quoted]);
  const bid = (s) => quotes.get(s)?.bid || 0;
  const value = () => cash + Object.entries(holdings).reduce((a, [s, q]) => a + q * bid(s), 0);
  const equityBefore = value();

  const trades = [];
  if (rebalance) {
    const minTrade = C.MIN_TRADE_FRACTION * equityBefore;
    const plan = [...new Set([...Object.keys(holdings), ...Object.keys(targets)])].map((s) => {
      const want$ = (targets[s] || 0) * equityBefore;
      const have$ = (holdings[s] || 0) * bid(s);
      return { s, want$, have$, diff: want$ - have$ };
    });
    // Sells first, so their cash is there for the buys.
    for (const p of plan.filter((x) => x.diff < 0)) {
      const closing = !(targets[p.s] > 0);
      if (!closing && -p.diff < minTrade) continue;
      const qty = closing ? holdings[p.s] : Math.min(holdings[p.s], -p.diff / bid(p.s));
      if (!(qty > 0)) continue;
      if (dryRun) {
        trades.push({ symbol: p.s, side: 'sell', qty, price: bid(p.s), usd: r2(qty * bid(p.s)), fee: 0, why: closing ? 'exit' : 'trim', status: 'dry run' });
        continue;
      }
      const f = await mk.sell(p.s, qty);
      if (!f.sold) {
        notes.push(`${p.s}: could not sell (${f.reason})`);
        continue;
      }
      holdings[p.s] -= qty;
      if (holdings[p.s] * f.price < 0.01) delete holdings[p.s];
      cash += f.proceeds;
      trades.push({ symbol: p.s, side: 'sell', qty, price: f.price, usd: f.gross, fee: f.fee, why: closing ? 'exit' : 'trim' });
    }
    for (const p of plan.filter((x) => x.diff > 0)) {
      if (p.diff < minTrade) continue;
      const usd = r2(Math.min(p.diff, cash));
      if (!(usd > 0)) continue;
      if (dryRun) {
        trades.push({ symbol: p.s, side: 'buy', qty: usd / (quotes.get(p.s)?.ask || bid(p.s)), price: quotes.get(p.s)?.ask, usd, fee: 0, why: p.have$ > 0 ? 'add' : 'entry', status: 'dry run' });
        continue;
      }
      const f = await mk.buy(p.s, usd);
      if (!f.filled) {
        notes.push(`${p.s}: could not buy (${f.reason})`);
        continue;
      }
      holdings[p.s] = (holdings[p.s] || 0) + f.qty;
      cash -= usd;
      trades.push({ symbol: p.s, side: 'buy', qty: f.qty, price: f.price, usd, fee: f.fee, why: p.have$ > 0 ? 'add' : 'entry' });
    }
  }
  cash = r2(cash);
  const equity = r2(value());
  const btc = quotes.get('BTC-USD')?.last || bid('BTC-USD');
  const start = last?.start || { at: new Date(now).toISOString(), asOf, equity: C.START_EQUITY, btc };

  const signals = {};
  for (const s of panel.symbols) {
    const entry = ind.range(s, C.N, t);
    const exit = ind.range(s, Math.round(C.N / 2), t);
    const v = ind.vol(s, 20, t, 365);
    signals[s] = {
      close: panel.close[s][t],
      entryHigh: entry?.hi ?? null,
      exitLow: exit?.lo ?? null,
      inTrend: want.has(s),
      vol: v == null ? null : Math.round(v * 1e4) / 1e4,
    };
  }

  return {
    desk: 'crypto-trend',
    at: new Date(now).toISOString(),
    asOf,
    dryRun,
    rule: { n: C.N, exitN: Math.round(C.N / 2), sizing: C.SIZING, targetVol: R.CRYPTO_TARGET_VOL },
    held: dryRun && last ? last.held : [...want],
    lastRebalance: rebalance && !dryRun ? asOf : last?.lastRebalance ?? null,
    rebalanced: rebalance,
    reason,
    targets,
    trades,
    cash,
    holdings: dryRun ? last?.holdings || {} : holdings,
    positions: Object.entries(holdings)
      .map(([s, q]) => ({ symbol: s, qty: q, price: bid(s), value: r2(q * bid(s)), weight: equity > 0 ? Math.round(((q * bid(s)) / equity) * 1e4) / 1e4 : 0 }))
      .sort((a, b) => b.value - a.value),
    equity,
    btc,
    start,
    sinceStart: Math.round((equity / start.equity - 1) * 1e4) / 1e4,
    btcSinceStart: start.btc ? Math.round((btc / start.btc - 1) * 1e4) / 1e4 : null,
    signals,
    notes,
  };
}

const pct = (x, d = 1) => (x == null || !Number.isFinite(x) ? '–' : `${x >= 0 ? '+' : ''}${(x * 100).toFixed(d)}%`);
const usd = (x) => `$${Number(x).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const coin = (s) => s.replace('-USD', '');

export function cryptoTrendMessage(r) {
  if (r.skipReason) return `[CRYPTO TREND] no run: ${r.skipReason}.`;
  const lines = [
    `[CRYPTO TREND] ${r.asOf} close${r.dryRun ? ' (dry run, nothing traded)' : ''}, PAPER: ${usd(r.equity)} (${pct(r.sinceStart)} since ${r.start.asOf}; holding BTC ${pct(r.btcSinceStart)}).`,
    r.positions.length ? `Holding: ${r.positions.map((p) => `${coin(p.symbol)} ${Math.round(p.weight * 100)}%`).join(', ')}; cash ${usd(r.cash)}.` : `All cash: no coin is above its ${r.rule.n}-day high.`,
    r.trades.length
      ? `Trades: ${r.trades.map((x) => `${x.side} ${coin(x.symbol)} ${usd(x.usd)}${x.status === 'dry run' ? '' : ` (fee ${usd(x.fee)})`}`).join('; ')}.`
      : `No trades (${r.reason}).`,
  ];
  if (r.notes.length) lines.push(`Notes: ${r.notes.join('; ')}.`);
  return lines.join('\n');
}

/** The desk's page on the results branch, from a folder of daily records. */
export function cryptoTrendPage(days) {
  const real = days.filter((d) => !d.dryRun && !d.skipReason);
  const last = real.at(-1);
  const rows = [...real].reverse().map((d) => `| ${d.asOf} | ${usd(d.equity)} | ${pct(d.sinceStart)} | ${pct(d.btcSinceStart)} | ${d.positions.map((p) => `${coin(p.symbol)} ${Math.round(p.weight * 100)}%`).join(', ') || 'cash'} | ${d.trades.map((x) => `${x.side} ${coin(x.symbol)}`).join(', ') || '–'} |`);
  return [
    '# Crypto trend desk (paper)',
    '',
    `The research desk's breakout rule on ${last ? Object.keys(last.signals).length : 12} major coins, once a day after the 00:00 UTC close: a coin comes in when it closes at a new ${last?.rule.n ?? 20}-day high and goes out when it closes at a new ${last?.rule.exitN ?? 10}-day low, each sized by its own volatility, the rest in cash. Paper fills at Coinbase's live bid and ask with a 0.6% fee each way. No account, no key, nothing sent.`,
    '',
    last ? `**Since ${last.start.asOf}: ${usd(last.start.equity)} → ${usd(last.equity)} (${pct(last.sinceStart)}). Holding Bitcoin instead: ${pct(last.btcSinceStart)}.**` : '**No days yet.**',
    '',
    'In the research (2019 to 2026, years it was not tuned on) this rule made less than holding Bitcoin, with a much smaller worst drop. Weeks prove little.',
    '',
    '| Day (UTC close) | Equity | Since start | BTC since start | Holding | Trades |',
    '|---|---|---|---|---|---|',
    ...rows,
  ].join('\n');
}

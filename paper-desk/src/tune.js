import { replayExit } from './seats/risk.js';
import { venueFee, cents } from './fees.js';
import { money, reasonKey } from './report.js';

/**
 * The article's morning tuning prompt, answered from the log instead of by a
 * chatbot. It suggests at most one change and applies nothing.
 *
 * The what-ifs replay each trade's recorded 5-second prices under different
 * settings. They are estimates: they assume each exit fills as far from its
 * trigger as the real exit did, and they ignore that a different exit would
 * have changed the size and timing of every trade after it.
 */
export function tune(db, nightId) {
  const n = db.prepare('SELECT * FROM nights WHERE id = ?').get(nightId);
  if (!n) return `no night ${nightId}`;
  const s = JSON.parse(n.settings_json);
  const trades = db.prepare("SELECT * FROM trades WHERE night_id = ? AND status = 'closed' ORDER BY opened_at").all(nightId);
  const out = [`TUNING · night ${nightId} · ${trades.length} closed trades`];

  // 1. Which seat turned away the most coins, and its top two reasons.
  const seats = db
    .prepare('SELECT last_seat AS seat, last_reason AS reason FROM watch WHERE night_id = ? AND last_seat IS NOT NULL')
    .all(nightId);
  const bySeat = new Map();
  for (const r of seats) {
    if (r.seat === 'executor' && r.reason?.startsWith('bought')) continue;
    const m = bySeat.get(r.seat) || new Map();
    const k = reasonKey(r.reason?.split(' · not entered')[0]);
    m.set(k, (m.get(k) || 0) + 1);
    bySeat.set(r.seat, m);
  }
  const top = [...bySeat.entries()].map(([seat, m]) => [seat, [...m.values()].reduce((a, b) => a + b, 0), m]).sort((a, b) => b[1] - a[1])[0];
  out.push(
    top
      ? `1. ${top[0]} turned away the most: ${top[1]} coins. Top reasons: ${[...top[2].entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([k, v]) => `${k} (${v})`).join(', ')}`
      : '1. no coins checked',
  );

  // 2. The three worst reds.
  const reds = trades.filter((t) => t.pnl_usd <= 0).sort((a, b) => a.pnl_usd - b.pnl_usd).slice(0, 3);
  out.push(
    reds.length
      ? `2. worst reds: ${reds.map((t) => `$${t.symbol} ${money(t.pnl_usd)} (score ${t.score}, weakest ${t.weakest}, exit ${t.rule}, ${t.pnl_pct}%)`).join(' · ')}`
      : '2. no red trades',
  );

  // 3 and 4. What-ifs on the stop, the trail and the pass mark.
  const actual = cents(trades.reduce((a, t) => a + t.pnl_usd, 0));
  // Steps scale with the setting: a memecoin stop moves a point at a time, a Bitcoin stop half a point.
  const round = (v) => Math.round(v * 100) / 100;
  const stopStep = Math.abs(s.STOP_PCT) >= 3 ? 1 : 0.5;
  const trailStep = s.TRAIL_PCT >= 4 ? 2 : 0.25;
  const variants = [
    { label: `STOP_PCT ${round(s.STOP_PCT - stopStep)}`, set: { STOP_PCT: round(s.STOP_PCT - stopStep) } },
    { label: `STOP_PCT ${round(s.STOP_PCT + stopStep)}`, set: { STOP_PCT: round(s.STOP_PCT + stopStep) } },
    { label: `TRAIL_PCT ${round(s.TRAIL_PCT - trailStep)}`, set: { TRAIL_PCT: round(s.TRAIL_PCT - trailStep) } },
    { label: `TRAIL_PCT ${round(s.TRAIL_PCT + trailStep)}`, set: { TRAIL_PCT: round(s.TRAIL_PCT + trailStep) } },
  ].filter((v) => (v.set.STOP_PCT ?? -1) < 0 && (v.set.TRAIL_PCT ?? 1) > 0);

  const results = [];
  for (const v of variants) {
    const vs = { ...s, ...v.set };
    let total = 0;
    let usable = true;
    for (const t of trades) {
      const ticks = db.prepare('SELECT at, price FROM ticks WHERE trade_id = ? ORDER BY at').all(t.id);
      const est = estimatePnl(t, ticks, vs);
      if (est == null) usable = false;
      total += est ?? t.pnl_usd;
    }
    results.push({ ...v, total: cents(total), delta: cents(total - actual), usable });
  }
  const pass2 = s.ANALYST_PASS + 2;
  const dropped = trades.filter((t) => t.score < pass2);
  results.push({
    label: `ANALYST_PASS ${pass2}`,
    total: cents(actual - dropped.reduce((a, t) => a + t.pnl_usd, 0)),
    delta: cents(-dropped.reduce((a, t) => a + t.pnl_usd, 0)),
    usable: true,
    note: `skips ${dropped.length} trades`,
  });
  out.push(`3. actual closed P&L ${money(actual)}. Same night, one setting changed (estimates):`);
  for (const r of results) {
    out.push(`   ${r.label.padEnd(18)} ${money(r.total).padStart(11)}  ${r.delta >= 0 ? '+' : ''}${money(r.delta)}${r.note ? `  (${r.note})` : ''}${r.usable ? '' : '  (trades with no ticks or no sale kept as they were)'}`);
  }
  const bestChange = results.filter((r) => r.delta > 0).sort((a, b) => b.delta - a.delta)[0];
  out.push(
    bestChange
      ? `4. on this one night, ${bestChange.label} would have been worth about ${money(bestChange.delta)}. That is hindsight, not evidence.`
      : '4. none of these changes would have helped last night.',
  );
  out.push('5. nothing applied. Settings stay frozen during the test: changing them after each night is how backtests fool people. A change has to pass the research desk first.');
  return out.join('\n');
}

/** P&L a trade would have had under other exit settings, or null without ticks. */
export function estimatePnl(t, ticks, settings) {
  if (!ticks.length || !t.trigger_price || !t.exit_price) return null;
  const tokens = Number(BigInt(t.tokens_raw)) / 10 ** t.decimals;
  // How far the real exit filled from the price that triggered it.
  const fillRatio = t.exit_price / t.trigger_price;
  const hit = replayExit(ticks, t.fill_price, settings);
  const price = hit ? hit.price : ticks[ticks.length - 1].price;
  const gross = tokens * price * fillRatio;
  // Memecoins pay the venue's fee bands; the liquid desks pay a flat taker fee, or nothing for stocks.
  const fee = settings.FEE_BANDS
    ? venueFee(gross, settings.FEE_BANDS) + settings.NETWORK_FEE_USD
    : (gross * (settings.TAKER_FEE_PCT || 0)) / 100;
  const proceeds = Math.max(0, gross - fee);
  return cents(proceeds - t.ticket_usd);
}

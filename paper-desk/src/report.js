/**
 * The morning report, assembled from the db and nothing else. Same shape as
 * the article's, plus the lines it left out: what fees cost, how exits split,
 * and why coins were turned away.
 */

export const money = (v) => {
  const n = Number(v) || 0;
  const s = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${n < 0 ? '-' : ''}$${s}`;
};
const signed = (v) => `${v >= 0 ? '+' : ''}${money(v)}`;
export const hhmm = (ms) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
const dur = (ms) => `${Math.floor(ms / 3_600_000)}h ${Math.round((ms % 3_600_000) / 60_000)}m`;
const count = (n) => Number(n).toLocaleString('en-US');

/** Collapse a kill reason to its rule, so "liq $14K < $35K" and "liq $2K < $35K" count together. */
export function reasonKey(reason) {
  const r = String(reason || '');
  let m;
  if ((m = r.match(/^liq .* < (.*)$/))) return `liq < ${m[1]}`;
  if ((m = r.match(/^top10 .* > (.*)$/))) return `top10 > ${m[1]}`;
  if ((m = r.match(/^error: (\w+)/))) return `error (${m[1]})`;
  if (r.startsWith('token-2022 transfer fee')) return 'token-2022 transfer fee';
  if (r.startsWith('score ')) return 'score below pass';
  return r;
}

export function buildReport(db, nightId, now = Date.now()) {
  const n = db.prepare('SELECT * FROM nights WHERE id = ?').get(nightId);
  if (!n) return `no night ${nightId}`;
  const trades = db.prepare('SELECT * FROM trades WHERE night_id = ? ORDER BY opened_at').all(nightId);
  const closed = trades.filter((t) => t.status === 'closed').sort((a, b) => a.closed_at - b.closed_at);
  const open = trades.filter((t) => t.status === 'open');
  const pools = db.prepare('SELECT COUNT(*) AS c FROM pools WHERE night_id = ?').get(nightId).c;
  const coins = db.prepare('SELECT COUNT(*) AS c FROM watch WHERE night_id = ?').get(nightId).c;

  const green = closed.filter((t) => t.pnl_usd > 0);
  const red = closed.filter((t) => t.pnl_usd <= 0);
  const redSum = red.reduce((a, t) => a + t.pnl_usd, 0);
  const worst = red.reduce((w, t) => (!w || t.pnl_usd < w.pnl_usd ? t : w), null);
  const best = green.reduce((b, t) => (!b || t.pnl_usd > b.pnl_usd ? t : b), null);
  const fees = closed.reduce((a, t) => a + t.buy_fee_usd + (t.sell_fee_usd || 0), 0) + open.reduce((a, t) => a + t.buy_fee_usd, 0);

  // Realized stack after each close, and every new high along the way.
  let stack = n.start_stack;
  let high = stack;
  const chain = [money(stack)];
  for (const t of closed) {
    stack += t.pnl_usd;
    if (stack > high + 0.005) {
      high = stack;
      chain.push(money(stack));
    }
  }
  const finalStack = n.final_stack ?? stack;
  if (chain[chain.length - 1] !== money(finalStack)) chain.push(money(finalStack));

  const killRows = db
    .prepare("SELECT last_reason FROM watch WHERE night_id = ? AND last_seat = 'scanner'")
    .all(nightId);
  const kills = tally(killRows.map((r) => reasonKey(r.last_reason)));

  const scored = db.prepare('SELECT COUNT(DISTINCT mint) AS c FROM scores WHERE night_id = ?').get(nightId).c;
  const passed = db.prepare('SELECT COUNT(DISTINCT mint) AS c FROM scores WHERE night_id = ? AND pass = 1').get(nightId).c;
  const weakest = tally(
    db
      .prepare('SELECT weakest FROM scores s WHERE night_id = ? AND pass = 0 AND id = (SELECT MAX(id) FROM scores WHERE night_id = s.night_id AND mint = s.mint)')
      .all(nightId)
      .map((r) => r.weakest),
  );
  const exits = tally(closed.map((t) => t.rule));
  const end = Math.min(n.ended_at ?? now, n.window_end);
  const winStart = Math.max(n.window_start, n.started_at);

  const lines = [
    `NIGHT ${n.id} ${hhmm(winStart)} -> ${hhmm(end)} (${dur(Math.max(0, end - winStart))}) · PAPER · holders via ${n.holders_source}${n.ended_at ? '' : ' · IN PROGRESS'}`,
    `pools ${count(pools)} · coins ${count(coins)} · trades ${closed.length + open.length} · ${green.length} green / ${red.length} red · reds ${money(redSum)}${worst ? ` · worst ${money(worst.pnl_usd)} ($${worst.symbol})` : ''}`,
    best
      ? `best $${best.symbol} · in ${money(best.ticket_usd)} · ${hhmm(best.opened_at)} -> ${hhmm(best.closed_at)} · ${signed(best.pnl_usd)} (${best.pnl_pct >= 0 ? '+' : ''}${best.pnl_pct}%) · score ${best.score}`
      : 'best: no green trade',
    `fees paid ${money(fees)} (venue + network, both sides)${exits.length ? ` · exits ${exits.map(([k, v]) => `${k} ${v}`).join(', ')}` : ''}`,
    `scanner kills, latest reason per coin: ${kills.length ? kills.slice(0, 6).map(([k, v]) => `${k} ${count(v)}`).join(' · ') : 'none'}`,
    `analyst: ${count(scored)} coins scored · ${count(passed)} passed${weakest.length ? ` · weakest part of the rest: ${weakest.slice(0, 2).map(([k, v]) => `${k} ${v}`).join(', ')}` : ''}`,
    open.length ? `open now: ${open.map((t) => `$${t.symbol} ${money(t.ticket_usd)}`).join(', ')} (not in the chain until closed)` : null,
    `chain ${chain.join(' -> ')}`,
    `final ${money(finalStack)} · ${(finalStack / n.start_stack).toFixed(2)}x`,
  ];
  return lines.filter(Boolean).join('\n');
}

function tally(values) {
  const m = new Map();
  for (const v of values) if (v) m.set(v, (m.get(v) || 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
}

/** One night's headline numbers, for the results page. Read from the db like everything else. */
export function nightSummary(db, nightId) {
  const n = db.prepare('SELECT * FROM nights WHERE id = ?').get(nightId);
  const one = (sql) => db.prepare(sql).get(nightId);
  const t = one(
    `SELECT COUNT(*) AS trades,
            SUM(CASE WHEN status = 'closed' AND pnl_usd > 0 THEN 1 ELSE 0 END) AS green,
            SUM(CASE WHEN status = 'closed' AND pnl_usd <= 0 THEN 1 ELSE 0 END) AS red,
            COALESCE(SUM(buy_fee_usd + COALESCE(sell_fee_usd, 0)), 0) AS fees,
            COALESCE(SUM(CASE WHEN status = 'closed' THEN pnl_usd ELSE 0 END), 0) AS pnl
     FROM trades WHERE night_id = ?`,
  );
  const final = n.final_stack ?? Math.round((n.start_stack + t.pnl) * 100) / 100;
  // In the machine's own time zone (the workflow sets Pacific), labelled, so
  // nights recorded in different zones still read correctly side by side.
  const start = new Date(n.window_start);
  const pad = (v) => String(v).padStart(2, '0');
  const tz = new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' }).formatToParts(start).find((p) => p.type === 'timeZoneName')?.value;
  return {
    date: `${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}`,
    from: hhmm(n.window_start),
    to: hhmm(n.window_end),
    tz: tz || 'local',
    finished: Boolean(n.ended_at),
    holders: n.holders_source,
    start: n.start_stack,
    final,
    trades: t.trades,
    green: t.green || 0,
    red: t.red || 0,
    fees: Math.round(t.fees * 100) / 100,
    pools: one('SELECT COUNT(*) AS c FROM pools WHERE night_id = ?').c,
    scored: one('SELECT COUNT(DISTINCT mint) AS c FROM scores WHERE night_id = ?').c,
    sourceOutages: one("SELECT COUNT(*) AS c FROM events WHERE night_id = ? AND kind = 'source' AND msg LIKE '%(3 in a row)%'").c,
  };
}

/** The results page: a row a night and the running total. Unfinished nights are listed but not totalled. */
export function resultsPage(nights) {
  const done = nights.filter((x) => x.finished);
  const totalIn = done.reduce((a, x) => a + x.start, 0);
  const totalOut = done.reduce((a, x) => a + x.final, 0);
  const fees = done.reduce((a, x) => a + x.fees, 0);
  const up = done.filter((x) => x.final > x.start).length;
  const rows = nights.map((x) => {
    const notes = [!x.finished && 'did not finish', x.sourceOutages && `source down ${x.sourceOutages}x`].filter(Boolean).join(', ');
    return `| ${x.file} | ${x.from}-${x.to} ${x.tz || 'UTC'} | ${money(x.start)} | ${money(x.final)} | ${(x.final / x.start).toFixed(2)}x | ${x.trades} | ${x.green} / ${x.red} | ${money(x.fees)} | ${x.pools.toLocaleString('en-US')} | ${notes} |`;
  });
  return [
    '# Paper desk results',
    '',
    'Paper trading only: no wallet and no real money. Every night starts fresh at the same stack.',
    'Each night has its full report and tuning notes in `nights/`.',
    '',
    done.length
      ? `**${done.length} night${done.length === 1 ? '' : 's'}: ${money(totalIn)} in, ${money(totalOut)} out, ${(totalOut / totalIn).toFixed(2)}x. ${up} of ${done.length} finished above their start. Fees paid ${money(fees)}.**`
      : '**No finished nights yet.**',
    '',
    '| Night | Entries | Start | Final | x | Trades | Green / Red | Fees | Pools | Notes |',
    '|---|---|---|---|---|---|---|---|---|---|',
    ...rows,
  ].join('\n');
}

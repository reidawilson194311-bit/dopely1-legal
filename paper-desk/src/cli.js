#!/usr/bin/env node
import { join } from 'node:path';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { deskSettings, env, holdersSource, dbPath, DESKS } from './settings.js';
import { makeSources } from './sources.js';
import { openDb } from './db.js';
import { windowAround, coinAgeMin } from './desk.js';
import { makeDesk, routeCommand } from './desks.js';
import { scanCoin } from './seats/scanner.js';
import { scoreCoin } from './seats/analyst.js';
import { sizeTicket, paperBuy, paperSell } from './seats/executor.js';
import { scanSymbol, scoreSymbol, spreadBps } from './liquid/strategy.js';
import { buildReport, nightSummary, resultsPage, resultsIndex, money, hhmm, byTime } from './report.js';
import { tune } from './tune.js';
import { telegram } from './telegram.js';
import { runResearch, researchReport, researchPage } from './research/run.js';
import { rebalanceTrend, trendMessage, trendPage, trendPerformance, orderFailed } from './trend/rebalance.js';
import { buildDashboard } from './dashboard.js';
import { runCryptoTrend, cryptoTrendMessage, cryptoTrendPage } from './cryptotrend/desk.js';
import { terminalSnapshot, terminalText } from './terminal/snapshot.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { ROOT } from './settings.js';

const MIN = 60_000;
const args = process.argv.slice(2);
const cmd = args[0] || 'help';
const flag = (name) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const v = args[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
};

const e = env();
/** The desk a single-desk command is about: --desk meme|crypto|stocks, default meme. */
const deskArg = String(flag('desk') || 'meme');
if (!DESKS[deskArg]) throw new Error(`unknown desk ${deskArg}. Desks: ${Object.keys(DESKS).join(', ')}`);
const settingsPath = flag('settings') ? join(process.cwd(), flag('settings')) : undefined;

async function main() {
  switch (cmd) {
    case 'check':
      return deskArg === 'meme' ? check() : checkLiquid(deskArg);
    case 'results-index':
      return resultsIndexCmd();
    case 'research':
      return research();
    case 'trend-rebalance':
      return trendRebalance();
    case 'dashboard-data':
      return dashboardData();
    case 'crypto-trend':
      return cryptoTrend();
    case 'terminal-snapshot':
      return terminalSnapshotCmd();
    case 'crypto-trend-page':
      return console.log(cryptoTrendPage(readTrend(args[1])));
    case 'trend-page':
      return console.log(trendPage(readTrend(args[1])));
    case 'research-page':
      return console.log(researchPage(JSON.parse(readFileSync(args[1], 'utf8'))));
    case 'run':
      return run();
    case 'report':
      return report();
    case 'tune':
      return tuneCmd();
    case 'telegram':
      return telegramSetup();
    case 'night-json':
      return nightJson();
    case 'results':
      return results();
    default:
      console.log(`paper desk. Real market data, simulated fills, no wallet.

  Desks: meme (Solana memecoins), crypto (majors, Coinbase data), stocks (Alpaca paper account).
  Every command takes --desk NAME; the default is meme.

  npm run check                 proof: the 20 newest pools through every seat, right now
  npm run check -- --trending   same, on GeckoTerminal's trending pools (older, liquid coins)
  npm run check -- --desk crypto   the same proof for another desk
  npm run desk                  run every night in NIGHT_WINDOW, report after each
  npm run desk -- --desks meme,crypto --hours 2   several desks in one process, one Telegram chat
                  [--grace 5]   report this many minutes after the window
                  [--warmup 40] watch this many minutes before entries open
  npm run desk -- --desk stocks --session   today's US market session, from Alpaca's clock
  node src/cli.js night-json    the last night as one line of JSON
  node src/cli.js results DIR   a desk's results page from a folder of night-json files
  node src/cli.js results-index ROOT   the page that totals every desk
  npm run report [-- --night N] the report for the last (or Nth) night
  npm run tune   [-- --night N] which setting would have changed last night
  npm run telegram              find your chat id and send a test message
  node src/cli.js trend-rebalance [--dry-run] [--force] [--history DIR] [--out DIR]   the evidence desk's monthly paper rebalance (PAPER_DESIGN)
  node src/cli.js trend-page DIR   the evidence desk's page from a folder of rebalance files
  node src/cli.js dashboard-data RESULTS [--terminal FILE] [--out FILE]   the command center's data from a results-branch checkout
  node src/cli.js crypto-trend [--dry-run] [--history DIR] [--out DIR]   the crypto trend desk's daily paper run
  node src/cli.js crypto-trend-page DIR   the crypto trend desk's page from a folder of daily records
  node src/cli.js terminal-snapshot [--out FILE]   a market terminal snapshot (indices, stocks, FX, commodities, crypto, news)
  npm run research              backtest every written-down strategy and put it through the Validator
                  [--quick]     a few coins and a month of 5-minute bars, to try it out
                  [--out DIR]   write report.txt and result.json there`);
  }
}

/** The article's proof prompt: real responses only, errors shown instead of numbers. */
async function check() {
  const sources = makeSources(e);
  const s = deskSettings('meme', settingsPath);
  const hs = holdersSource(s, e);
  console.log(`PAPER desk check · holders via ${hs} · RPC ${e.rpcIsPublic ? 'public (no SOLANA_RPC_URL)' : 'from SOLANA_RPC_URL'}`);

  let pools;
  try {
    pools = flag('trending') ? await sources.gecko.trendingPools(1) : await sources.gecko.newPools(1);
  } catch (err) {
    console.log(`geckoterminal failed: ${err.message}`);
    process.exitCode = 1;
    return;
  }
  const seen = new Set();
  pools = pools.filter((p) => p.mint && !seen.has(p.mint) && seen.add(p.mint)).slice(0, Number(flag('n')) || 20);
  console.log(`geckoterminal ${flag('trending') ? 'trending' : 'new'} pools: ${pools.length}\n`);

  let dex;
  try {
    dex = await sources.dex.tokens(pools.map((p) => p.mint));
  } catch (err) {
    console.log(`dexscreener failed: ${err.message}`);
    process.exitCode = 1;
    return;
  }

  if (hs === 'rpc') {
    try {
      const largest = await sources.rpc.largestAccounts(pools[0].mint);
      console.log(`rpc: getTokenLargestAccounts answers (${largest.length} accounts). Holder checks are exact.\n`);
    } catch (err) {
      console.log(`! your RPC refuses getTokenLargestAccounts (${err.message}).\n  Every coin will die at the holder check. Use another SOLANA_RPC_URL, or set HOLDERS_SOURCE to geckoterminal.\n`);
      // --strict turns this into a failure, for the connection test.
      if (flag('strict')) process.exitCode = 1;
    }
  }

  const ctx = { sources, settings: s, cache: { mint: new Map(), holders: new Map() }, holdersSource: hs };
  const now = Date.now();
  const survivors = [];
  for (const p of pools) {
    const entry = dex.get(p.mint);
    const liq = entry?.best?.liquidity?.usd || 0;
    const ticketUsd = sizeTicket({ freeStack: s.START_STACK_USD, liqUsd: liq }, s).ticket || 1;
    const r = await scanCoin({ mint: p.mint, entry, ticketUsd }, ctx);
    const name = (r.data.symbol || p.name || p.mint.slice(0, 6)).toString().slice(0, 14).padEnd(14);
    const age = Math.round(coinAgeMin(entry, p.createdAt ?? now, now));
    if (!r.pass) {
      console.log(`  ${name} ${String(age).padStart(5)}m  scanner  ✗ ${r.reason}`);
      continue;
    }
    const a = scoreCoin({ pair: entry.best, top10Pct: r.data.top10Pct, ageMin: age }, s);
    const parts = Object.entries(a.parts).map(([k, v]) => `${k} ${v}`).join(' ');
    console.log(`  ${name} ${String(age).padStart(5)}m  analyst  ${a.pass ? '✓' : '✗'} ${a.score} (${parts})${a.pass ? '' : ` · ${a.reason.split(' · ')[1]}`}`);
    survivors.push({ p, entry, r, a });
  }

  const killed = pools.length - survivors.length;
  console.log(`\n${killed} of ${pools.length} died at the Scanner, ${survivors.length} reached the Analyst, ${survivors.filter((x) => x.a.pass).length} passed.`);
  if (!survivors.length) {
    console.log('Nothing to size. On the newest pools that is the normal answer: brand-new coins have almost no liquidity.');
    return;
  }
  const best = survivors.sort((x, y) => y.a.score - x.a.score)[0];
  const { ticket, cappedByPool } = sizeTicket({ freeStack: s.START_STACK_USD, liqUsd: best.entry.best.liquidity.usd }, s);
  console.log(`\nExecutor, as if the stack were ${money(s.START_STACK_USD)}: best is ${best.r.data.symbol} (score ${best.a.score})`);
  console.log(`  ticket ${money(ticket)} = ${s.POSITION_PCT}% of stack${cappedByPool ? ', capped at pool share' : ''}`);
  try {
    const fill = await paperBuy({ jupiter: sources.jupiter, mint: best.p.mint, decimals: best.r.data.decimals, ticket }, s);
    if (!fill.filled) console.log(`  no fill: ${fill.reason}`);
    else {
      console.log(`  fees ${money(fill.buyFee)} (venue + network) · swapped ${money(fill.swapUsd)} via ${fill.route}`);
      console.log(`  size impact ${fill.impactBps} bps · fill price $${fill.fillPrice.toPrecision(4)} vs DexScreener $${Number(best.entry.best.priceUsd).toPrecision(4)}`);
      console.log(`  stop at $${(fill.fillPrice * (1 + s.STOP_PCT / 100)).toPrecision(4)}. Selling right back now would return about:`);
      const sale = await paperSell({ jupiter: sources.jupiter, mint: best.p.mint, decimals: best.r.data.decimals, tokensRaw: fill.tokensRaw }, s);
      if (sale.sold) {
        const rt = sale.proceeds - ticket;
        console.log(`  ${money(sale.proceeds)} after sell fees: ${rt >= 0 ? '+' : ''}${money(rt)} (${((rt / ticket) * 100).toFixed(1)}%) just for the round trip.`);
      } else console.log(`  no route back: ${sale.reason}`);
    }
  } catch (err) {
    console.log(`  quote failed: ${err.message}`);
  }
}

async function run() {
  const names = String(flag('desks') || deskArg).split(',').map((x) => x.trim()).filter(Boolean);
  for (const n of names) if (!DESKS[n]) throw new Error(`unknown desk ${n}. Desks: ${Object.keys(DESKS).join(', ')}`);
  const tg = e.telegramToken && e.telegramChatId ? telegram({ token: e.telegramToken, chatId: e.telegramChatId }) : null;
  const desks = new Map(
    names.map((n) => [n, makeDesk(n, { e, send: tg ? (m) => tg.send(m) : null, settingsPath: names.length === 1 ? settingsPath : undefined })]),
  );
  let stopping = false;
  // One listener for every desk in this process: Telegram allows only one reader per bot at a time.
  if (tg) tg.listen((text) => routeCommand(text, desks), () => stopping);
  console.log(`PAPER · desks ${names.join(', ')} · Telegram ${tg ? 'on' : 'off (console only)'} · data ${e.dataDir}`);
  if (desks.get('meme')?.holdersSource === 'geckoterminal') {
    console.log('meme holder check uses GeckoTerminal snapshots (can be an hour old). Set SOLANA_RPC_URL for exact numbers.');
  }
  const finish = () => {
    stopping = true;
    // A Telegram long-poll can still be open; nothing is left to wait for.
    process.exit(process.exitCode ?? 0);
  };

  if (flag('session')) {
    // Stocks: the session comes from the broker's own clock and calendar, holidays and half days included.
    if (names.length !== 1 || names[0] !== 'stocks') throw new Error('--session is for the stocks desk on its own');
    const desk = desks.get('stocks');
    const s = desk.settings;
    const sess = await desk.rawMarket.session();
    if (!sess) {
      console.log('US market closed today. Nothing to do.');
      return finish();
    }
    const windowStart = Math.max(Date.now(), sess.open + s.ENTRY_AFTER_OPEN_MIN * MIN);
    const windowEnd = sess.close - s.ENTRY_STOP_BEFORE_CLOSE_MIN * MIN;
    const reportAt = sess.close - s.FLATTEN_BEFORE_CLOSE_MIN * MIN;
    if (Date.now() >= windowEnd) {
      console.log(`Too late: entries would have to stop at ${hhmm(windowEnd)}.`);
      return finish();
    }
    desk.startNight({ windowStart, windowEnd, reportAt });
    await desk.runNight();
    return finish();
  }

  const hours = flag('hours');
  if (hours !== undefined) {
    const h = Number(hours);
    const warmup = flag('warmup') !== undefined ? Number(flag('warmup')) : 0;
    if (!(h > 0)) throw new Error('--hours needs a number, e.g. --hours 2');
    if (!(warmup >= 0)) throw new Error('--warmup needs minutes, e.g. --warmup 40');
    // The feeds start now; entries open after the warmup, once the meme watchlist has coins old enough to score.
    const start = Date.now() + warmup * MIN;
    const end = start + h * 3_600_000;
    for (const desk of desks.values()) {
      const grace = flag('grace') !== undefined ? Number(flag('grace')) : desk.settings.REPORT_GRACE_MIN ?? 30;
      desk.startNight({ windowStart: start, windowEnd: end, reportAt: end + grace * MIN });
    }
    await Promise.all([...desks.values()].map((d) => d.runNight()));
    return finish();
  }

  if (desks.has('stocks')) throw new Error('the stocks desk follows market hours: run it with --desk stocks --session');
  await Promise.all([...desks.values()].map((d) => everyNight(d)));
}

/** Run one desk every night in its NIGHT_WINDOW, picking a night back up after a restart. */
async function everyNight(desk) {
  const s = desk.settings;
  for (;;) {
    if (!desk.resume()) {
      const w = windowAround(Date.now(), s.NIGHT_WINDOW);
      const warmStart = w.start - (s.WARMUP_MIN ?? 0) * MIN;
      if (Date.now() < warmStart) {
        console.log(`${hhmm(Date.now())} ${desk.tag} next window ${hhmm(w.start)} -> ${hhmm(w.end)}, watching from ${hhmm(warmStart)}`);
        await new Promise((r) => setTimeout(r, warmStart - Date.now()));
      }
      desk.startNight({ windowStart: w.start, windowEnd: w.end, reportAt: w.end + (s.REPORT_GRACE_MIN ?? 30) * MIN });
    }
    await desk.runNight();
  }
}

/**
 * The proof for a liquid desk: its universe, every symbol through the Scanner
 * and Analyst, then the best one sized. Crypto shows a paper round trip;
 * stocks shows the spread only, because a check never places an order.
 */
async function checkLiquid(name) {
  const desk = makeDesk(name, { e, settingsPath });
  const market = desk.rawMarket;
  const s = desk.settings;
  console.log(`PAPER ${name} check · ${market.venue}`);
  try {
    if (name === 'stocks') {
      const sess = await market.session();
      console.log(sess ? `market ${sess.isOpen ? 'OPEN' : 'closed right now'} · today ${hhmm(sess.open)} -> ${hhmm(sess.close)} (this machine's time)` : 'market closed all day today');
    }
    let symbols = await market.universe();
    symbols = symbols.slice(0, Number(flag('n')) || symbols.length);
    console.log(`universe: ${symbols.length} symbols\n`);
    if (!symbols.length) return;
    const bars = await market.bars(symbols);
    const quotes = await market.quotes(symbols);
    const now = Date.now();
    const scored = [];
    for (const sym of symbols) {
      const b = bars.get(sym) || [];
      const q = quotes.get(sym);
      const kill = scanSymbol({ bars: b, quote: q, now }, s);
      if (kill) {
        console.log(`  ${sym.padEnd(10)} scanner  ✗ ${kill}`);
        continue;
      }
      const a = scoreSymbol({ bars: b, quote: q }, s);
      const parts = Object.entries(a.parts).map(([k, v]) => `${k} ${v}`).join(' ');
      console.log(`  ${sym.padEnd(10)} analyst  ${a.pass ? '✓' : '✗'} ${a.score} (${parts})${a.pass ? '' : ` · ${a.reason.split(' · ')[1]}`}`);
      scored.push({ sym, a, q });
    }
    console.log(`\n${symbols.length - scored.length} of ${symbols.length} cut by the Scanner, ${scored.length} scored, ${scored.filter((x) => x.a.pass).length} passed.`);
    if (!scored.length) return;
    const best = scored.sort((x, y) => y.a.score - x.a.score)[0];
    const { ticket } = sizeTicket({ freeStack: s.START_STACK_USD, liqUsd: best.a.hourUsd }, s);
    console.log(`\nExecutor, as if the stack were ${money(s.START_STACK_USD)}: best is ${best.sym} (score ${best.a.score}), ticket ${money(ticket)}`);
    if (name === 'crypto') {
      const fill = await market.buy(best.sym, ticket);
      const sale = await market.sell(best.sym, fill.qty);
      const rt = sale.proceeds - ticket;
      console.log(`  paper buy at the ask ${fill.price}, fee ${money(fill.fee)}; sell right back at the bid ${sale.price}, fee ${money(sale.fee)}`);
      console.log(`  ${money(sale.proceeds)} back: ${rt >= 0 ? '+' : ''}${money(rt)} (${((rt / ticket) * 100).toFixed(2)}%) just for the round trip.`);
    } else {
      const sp = spreadBps(best.q);
      console.log(`  bid ${best.q.bid} / ask ${best.q.ask}: an instant round trip costs about ${sp == null ? '?' : (sp / 100).toFixed(2)}% (no commission). No order placed by a check.`);
    }
  } catch (err) {
    console.log(`${name} source failed: ${err.message}`);
    process.exitCode = 1;
  }
}

/** The last night as one JSON line, for the results branch. Exits 1 when there is no night. */
function nightJson() {
  const db = openDb(dbPath(deskArg, e));
  const id = lastNight(db);
  if (!id) {
    console.error('no nights in the db');
    process.exitCode = 1;
    return;
  }
  console.log(JSON.stringify(nightSummary(db, id)));
}

/** A results page from every night-json file in a folder: one row a night, then the totals. */
function results() {
  const dir = args[1];
  if (!dir) throw new Error('usage: results DIR');
  const nights = readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => ({ file: f.replace(/\.json$/, ''), ...JSON.parse(readFileSync(join(dir, f), 'utf8')) }));
  console.log(resultsPage(nights, deskArg));
}

/**
 * The research desk: history, every variant with costs, the Validator.
 * Stocks are skipped when there are no Alpaca keys. Telegram gets the verdicts.
 */
async function research() {
  const R = JSON.parse(readFileSync(join(ROOT, 'settings-research.json'), 'utf8'));
  const skipStocks = Boolean(flag('skip-stocks')) || !e.alpacaKeyId || !e.alpacaSecret;
  if (skipStocks && !flag('skip-stocks')) console.log('no Alpaca keys: ETFs skipped, crypto only');
  const res = await runResearch({
    settings: R,
    liveCrypto: deskSettings('crypto'),
    e,
    skipStocks,
    skipIntraday: Boolean(flag('skip-intraday')),
    quick: Boolean(flag('quick')),
  });
  const report = researchReport(res);
  console.log(`\n${report}`);
  const out = flag('out');
  if (out && out !== true) {
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'report.txt'), report + '\n');
    writeFileSync(join(out, 'result.json'), JSON.stringify(res, null, 1));
  }
  if (e.telegramToken && e.telegramChatId) {
    const passed = res.families.filter((f) => f.verdict === 'PASS');
    const lines = [
      `[RESEARCH] ${passed.length} of ${res.families.length} strategy families passed every gate (${res.trials} variants tried).`,
      ...res.families.map((f) => `${f.verdict === 'PASS' ? '✅' : '·'} ${f.title || f.family} on ${f.universe}: ${(f.oos.cagr * 100).toFixed(1)}%/yr unseen, Sharpe ${f.oos.sharpe.toFixed(2)}, ${f.gates.filter((g) => g.pass).length}/${f.gates.length} gates${f.vsBenchmark ? `, vs ${f.benchName}: ${f.vsBenchmark.label}` : ''}`),
    ];
    if (res.liveDeskRules) lines.push(`Live crypto desk settings on ${res.liveDeskRules.days} days of 5-min bars: ${res.liveDeskRules.trades} trades, ${(res.liveDeskRules.cagr * 100).toFixed(1)}%/yr.`);
    lines.push(passed.length ? 'Passes can move to paper trading.' : 'Nothing passed: no edge that survives costs, unseen data and the number of ideas tried.');
    await telegram({ token: e.telegramToken, chatId: e.telegramChatId }).send(lines.join('\n')).catch((err) => console.log(`telegram: ${err.message}`));
  }
}

/** The command center's data, one JSON file with a section per panel, from a checkout of the results branch. */
function dashboardData() {
  const root = args[1];
  if (!root || !existsSync(root)) throw new Error('usage: dashboard-data RESULTS_DIR [--terminal FILE] [--out FILE]');
  const term = flag('terminal');
  const terminal = term && term !== true && existsSync(term) ? JSON.parse(readFileSync(term, 'utf8')) : null;
  const json = JSON.stringify(buildDashboard(root, { terminal }));
  const out = flag('out');
  if (out && out !== true) writeFileSync(out, json);
  else console.log(json);
}

/**
 * The crypto trend desk: one daily paper run after the 00:00 UTC close.
 * --history DIR holds past days (the latest is the desk's state);
 * --dry-run works out the trades without making them.
 */
async function cryptoTrend() {
  const R = JSON.parse(readFileSync(join(ROOT, 'settings-research.json'), 'utf8'));
  const past = readTrend(flag('history') === true ? undefined : flag('history'));
  const last = past.filter((x) => !x.dryRun && !x.skipReason).at(-1) || null;
  const r = await runCryptoTrend({ settings: R, last, dryRun: Boolean(flag('dry-run')) });
  const msg = cryptoTrendMessage(r);
  console.log(msg);
  const out = flag('out');
  if (out && out !== true) {
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'day.json'), JSON.stringify(r));
  }
  if (e.telegramToken && e.telegramChatId) {
    await telegram({ token: e.telegramToken, chatId: e.telegramChatId }).send(msg).catch((err) => console.log(`telegram: ${err.message}`));
  }
}

/** The market terminal's snapshot: printed as text, and written as JSON with --out. */
async function terminalSnapshotCmd() {
  const snap = await terminalSnapshot({ log: console.error });
  console.log(terminalText(snap));
  const out = flag('out');
  if (out && out !== true) writeFileSync(out, JSON.stringify(snap));
  if (snap.quotes.length === 0) process.exitCode = 1;
}

/**
 * All saved records in a folder, oldest first: by their own time when every
 * one has it (a repeat run on the same day is saved as DATE-2.json, which sorts
 * before DATE.json by name), otherwise by file name.
 */
function readTrend(dir) {
  if (!dir || !existsSync(dir)) return [];
  return byTime(
    readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8'))),
  );
}

/**
 * The evidence-backed paper desk: one check of the Alpaca paper account, and
 * on the first Monday of a month a rebalance toward the design PAPER_DESIGN
 * names (blend or trend). --dry-run works out the orders without sending
 * them. --history DIR adds past rebalances, so the Telegram message can say
 * how the desk has done since it started.
 */
async function trendRebalance() {
  const R = JSON.parse(readFileSync(join(ROOT, 'settings-research.json'), 'utf8'));
  const past = readTrend(flag('history') === true ? undefined : flag('history'));
  const lastRebalance = past.filter((x) => !x.dryRun && !x.skipReason).at(-1) || null;
  const r = await rebalanceTrend({ settings: R, e, dryRun: Boolean(flag('dry-run')), force: Boolean(flag('force')), lastRebalance });
  const perf = trendPerformance([...past, r]);
  const msg = trendMessage(r, perf);
  console.log(msg);
  if (r.orders) for (const o of r.orders) console.log(`  ${o.side} ${o.qty} ${o.symbol} (${o.why}): ${o.status}`);
  for (const n of r.notes || []) console.log(`  note: ${n}`);
  const out = flag('out');
  if (out && out !== true) {
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'rebalance.json'), JSON.stringify(r));
  }
  if (e.telegramToken && e.telegramChatId) {
    await telegram({ token: e.telegramToken, chatId: e.telegramChatId }).send(msg).catch((err) => console.log(`telegram: ${err.message}`));
  }
  if (r.orders?.some(orderFailed)) process.exitCode = 1;
}

/** The front page of the results branch: one line of totals per desk. */
function resultsIndexCmd() {
  const root = args[1];
  if (!root) throw new Error('usage: results-index ROOT');
  const desks = Object.keys(DESKS).map((name) => {
    const dir = join(root, name, 'nights');
    const nights = existsSync(dir)
      ? readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')))
      : [];
    return { name, nights };
  });
  const R = JSON.parse(readFileSync(join(ROOT, 'settings-research.json'), 'utf8'));
  console.log(resultsIndex(desks, { research: existsSync(join(root, 'research')), trend: existsSync(join(root, 'trend')) && (R.PAPER_DESIGN || 'trend'), cryptoTrend: existsSync(join(root, 'crypto-trend')) }));
}

function lastNight(db) {
  const id = flag('night');
  if (id) return Number(id);
  const row = db.prepare('SELECT id FROM nights ORDER BY id DESC LIMIT 1').get();
  return row?.id;
}

function report() {
  const db = openDb(dbPath(deskArg, e));
  const id = lastNight(db);
  console.log(id ? buildReport(db, id) : 'no nights yet. Run `npm run desk` first.');
}

function tuneCmd() {
  const db = openDb(dbPath(deskArg, e));
  const id = flag('night')
    ? Number(flag('night'))
    : db.prepare('SELECT id FROM nights WHERE ended_at IS NOT NULL ORDER BY id DESC LIMIT 1').get()?.id;
  console.log(id ? tune(db, id) : 'no finished nights yet.');
}

async function telegramSetup() {
  if (!e.telegramToken) {
    console.log(`1. In Telegram, message @BotFather, send /newbot and follow it. It gives you a token.
2. Put it in .env as TELEGRAM_BOT_TOKEN=...
3. Send /start to your new bot, then run npm run telegram again.`);
    process.exitCode = 1;
    return;
  }
  const tg = telegram({ token: e.telegramToken, chatId: e.telegramChatId });
  if (!e.telegramChatId) {
    const ups = await tg.updates(0, 0);
    const chats = new Map(ups.filter((u) => u.message).map((u) => [u.message.chat.id, u.message.chat.username || u.message.chat.first_name]));
    if (!chats.size) return console.log('No messages yet. Send /start to your bot, then run this again.');
    for (const [id, who] of chats) console.log(`chat ${id} (${who}). Put TELEGRAM_CHAT_ID=${id} in .env`);
    process.exitCode = 1;
    return;
  }
  await tg.send('Paper desk connected. Alerts and the morning report will arrive here. PAPER ONLY, no real money.');
  console.log('sent a test message. Check Telegram.');
}

main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});

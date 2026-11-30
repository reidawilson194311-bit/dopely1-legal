#!/usr/bin/env node
import { join, dirname } from 'node:path';
import { loadSettings, env, holdersSource } from './settings.js';
import { makeSources } from './sources.js';
import { openDb } from './db.js';
import { Desk, windowAround, coinAgeMin } from './desk.js';
import { scanCoin } from './seats/scanner.js';
import { scoreCoin } from './seats/analyst.js';
import { sizeTicket, paperBuy, paperSell } from './seats/executor.js';
import { readdirSync, readFileSync } from 'node:fs';
import { buildReport, nightSummary, resultsPage, money, hhmm } from './report.js';
import { tune } from './tune.js';
import { telegram } from './telegram.js';

const MIN = 60_000;
const args = process.argv.slice(2);
const cmd = args[0] || 'help';
const flag = (name) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const v = args[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
};

const settings = loadSettings(flag('settings') ? join(process.cwd(), flag('settings')) : undefined);
const e = env();

async function main() {
  switch (cmd) {
    case 'check':
      return check();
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

  npm run check                 proof: the 20 newest pools through every seat, right now
  npm run check -- --trending   same, on GeckoTerminal's trending pools (older, liquid coins)
  npm run desk                  run every night in NIGHT_WINDOW, report after each
  npm run desk -- --hours 2     one session starting now, report REPORT_GRACE_MIN after it
                  [--grace 5]   ...or this many minutes after it
                  [--warmup 40] watch this many minutes before entries open
  node src/cli.js night-json    the last night as one line of JSON
  node src/cli.js results DIR   a results page from a folder of night-json files
  npm run report [-- --night N] the report for the last (or Nth) night
  npm run tune   [-- --night N] which setting would have changed last night
  npm run telegram              find your chat id and send a test message`);
  }
}

/** The article's proof prompt: real responses only, errors shown instead of numbers. */
async function check() {
  const sources = makeSources(e);
  const hs = holdersSource(settings, e);
  const s = settings;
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
  const hours = flag('hours');
  const db = openDb(e.dbPath);
  const tg = e.telegramToken && e.telegramChatId ? telegram({ token: e.telegramToken, chatId: e.telegramChatId }) : null;
  const desk = new Desk({
    db,
    sources: makeSources(e),
    settings,
    holdersSource: holdersSource(settings, e),
    send: tg ? (m) => tg.send(m) : null,
    reportDir: join(dirname(e.dbPath), 'reports'),
  });
  let stopping = false;
  if (tg) tg.listen((text) => desk.command(text), () => stopping);
  console.log(`PAPER desk · holders via ${desk.holdersSource} · Telegram ${tg ? 'on' : 'off (console only)'} · db ${e.dbPath}`);
  if (desk.holdersSource === 'geckoterminal') {
    console.log('holder check uses GeckoTerminal snapshots (can be an hour old). Set SOLANA_RPC_URL for exact numbers.');
  }

  if (hours !== undefined) {
    const h = Number(hours);
    const warmup = flag('warmup') !== undefined ? Number(flag('warmup')) : 0;
    const grace = flag('grace') !== undefined ? Number(flag('grace')) : settings.REPORT_GRACE_MIN;
    if (!(h > 0)) throw new Error('--hours needs a number, e.g. --hours 2');
    if (!(warmup >= 0) || !(grace >= 0)) throw new Error('--warmup and --grace need minutes, e.g. --warmup 40');
    // The feed starts now; entries open after the warmup, once the watchlist has coins old enough to score.
    const start = Date.now() + warmup * MIN;
    const end = start + h * 3_600_000;
    desk.startNight({ windowStart: start, windowEnd: end, reportAt: end + grace * MIN });
    if (!warmup) console.log('one session. Coins need time to age into the Analyst window, so the first hour is mostly watching.');
    await desk.runNight();
    stopping = true;
    // A Telegram long-poll can still be open; nothing is left to wait for.
    process.exit(process.exitCode ?? 0);
  }

  for (;;) {
    if (!desk.resume()) {
      const w = windowAround(Date.now(), settings.NIGHT_WINDOW);
      const warmStart = w.start - settings.WARMUP_MIN * MIN;
      if (Date.now() < warmStart) {
        console.log(`${hhmm(Date.now())} next window ${hhmm(w.start)} -> ${hhmm(w.end)}, watching from ${hhmm(warmStart)}`);
        await new Promise((r) => setTimeout(r, warmStart - Date.now()));
      }
      desk.startNight({ windowStart: w.start, windowEnd: w.end, reportAt: w.end + settings.REPORT_GRACE_MIN * MIN });
    }
    await desk.runNight();
  }
}

/** The last night as one JSON line, for the results branch. Exits 1 when there is no night. */
function nightJson() {
  const db = openDb(e.dbPath);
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
  console.log(resultsPage(nights));
}

function lastNight(db) {
  const id = flag('night');
  if (id) return Number(id);
  const row = db.prepare('SELECT id FROM nights ORDER BY id DESC LIMIT 1').get();
  return row?.id;
}

function report() {
  const db = openDb(e.dbPath);
  const id = lastNight(db);
  console.log(id ? buildReport(db, id) : 'no nights yet. Run `npm run desk` first.');
}

function tuneCmd() {
  const db = openDb(e.dbPath);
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

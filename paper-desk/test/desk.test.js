import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { Desk } from '../src/desk.js';
import { tune } from '../src/tune.js';
import { nightSummary, resultsPage } from '../src/report.js';
import { settings, fakeJupiter, pair } from './helpers.js';

const MIN = 60_000;
const T0 = new Date(2026, 10, 30, 0, 0).getTime();

/**
 * A desk on fake sources and a fake clock. `market` holds each coin's live
 * numbers; tests move prices and time and call the seats' ticks directly.
 */
function rig({ over = {}, jupiter = {} } = {}) {
  const s = { ...settings(), ...over };
  let now = T0;
  const market = new Map(); // mint -> { price, liq, ageMin, mintAuthority, top10 }
  const feed = [];
  const sent = [];
  const fail = { dex: 0 };
  const coin = (mint, o = {}) => market.set(mint, { price: 0.001, liq: 50_000, ageMin: 40, top10: 10, mintAuthority: null, ...o });
  const sources = {
    gecko: {
      newPools: async (page) => (page === 1 ? feed.splice(0) : []),
      trendingPools: async () => [],
      holders: async (mint) => ({ top10Pct: market.get(mint)?.top10 ?? null }),
    },
    dex: {
      tokens: async (mints) => {
        if (fail.dex > 0) {
          fail.dex--;
          throw Object.assign(new Error('dexscreener: HTTP 500'), { source: 'dexscreener' });
        }
        const out = new Map();
        for (const m of mints) {
          const c = market.get(m);
          if (!c) continue;
          const p = pair({
            pairAddress: `PAIR-${m}`,
            baseToken: { address: m, symbol: m },
            priceUsd: String(c.price),
            liquidity: { usd: c.liq, base: 1 },
            pairCreatedAt: now - c.ageMin * MIN,
          });
          out.set(m, { best: p, pairs: [p] });
        }
        return out;
      },
    },
    rpc: {
      getMint: async (mint) => ({ decimals: 6, supply: '1000000000000', mintAuthority: market.get(mint).mintAuthority, freezeAuthority: null, extensions: [] }),
      largestAccounts: async () => [],
      owners: async () => new Map(),
    },
    jupiter: fakeJupiter({ price: () => currentPrice, ...jupiter }),
  };
  let currentPrice = 0.001; // the fake Jupiter quotes whichever coin is "current"
  const desk = new Desk({
    db: openDb(':memory:'),
    sources,
    settings: s,
    holdersSource: 'geckoterminal',
    clock: () => now,
    send: (m) => sent.push(m),
    log: () => {},
  });
  desk.startNight({ windowStart: T0, windowEnd: T0 + 6 * 60 * MIN, reportAt: T0 + 6.5 * 60 * MIN });
  return {
    desk,
    s,
    sent,
    fail,
    market,
    coin,
    list: (mint) => feed.push({ pool: `POOL-${mint}-${feed.length}-${now}`, mint, name: mint, dex: 'pumpswap', createdAt: now }),
    advance: (ms) => (now += ms),
    price: (mint, p) => {
      market.get(mint).price = p;
      currentPrice = p;
    },
    db: desk.db,
  };
}

/** List a coin, run the feed and one scan: the usual path to a buy. */
async function buy(r, mint, o) {
  r.coin(mint, o);
  r.price(mint, o?.price ?? 0.001);
  r.list(mint);
  await r.desk.pollFeed();
  await r.desk.scanDue();
  return r.db.prepare("SELECT * FROM trades WHERE mint = ? AND status = 'open'").get(mint);
}

test('a coin goes feed -> scanner -> analyst -> executor -> risk trail -> report', async () => {
  const r = rig();
  const t = await buy(r, 'GLORP');
  assert.ok(t, 'bought');
  assert.equal(t.ticket_usd, 14.96);
  assert.equal(t.buy_fee_usd, 0.31);
  assert.equal(t.score, 100);

  r.advance(5000);
  r.price('GLORP', 0.004); // 4x
  await r.desk.riskTick();
  assert.equal(r.db.prepare('SELECT status FROM trades WHERE id = ?').get(t.id).status, 'open');

  r.advance(5000);
  r.price('GLORP', 0.0035); // 12.5% off the peak: the 12% trail fires
  await r.desk.riskTick();
  const closed = r.db.prepare('SELECT * FROM trades WHERE id = ?').get(t.id);
  assert.equal(closed.status, 'closed');
  assert.equal(closed.rule, 'trail');
  assert.ok(closed.pnl_usd > 30 && closed.pnl_usd < 40, `pnl ${closed.pnl_usd}`);
  assert.equal(r.desk.cash(), Math.round((68 + closed.pnl_usd) * 100) / 100);
  assert.equal(r.db.prepare('SELECT COUNT(*) AS c FROM ticks WHERE trade_id = ?').get(t.id).c, 2);

  const report = await (async () => {
    r.advance(6.5 * 60 * MIN);
    return r.desk.chiefTick();
  })();
  assert.match(report, /^MEME NIGHT 1 00:00 -> 06:00 \(6h 0m\) · PAPER · holders via geckoterminal\n/);
  assert.doesNotMatch(report, /IN PROGRESS/);
  assert.match(report, /trades 1 · 1 green \/ 0 red/);
  assert.match(report, /best \$GLORP · in \$14\.96/);
  assert.match(report, /exits trail 1/);
  assert.match(report, /chain \$68\.00 -> \$1\d\d\.\d\d/);
  const night = r.db.prepare('SELECT * FROM nights').get();
  assert.ok(night.ended_at);
  assert.equal(night.final_stack, r.desk.cash.call({ db: r.db, night: { id: night.id, startStack: 68 } }));
  assert.ok(r.sent.some((m) => m.startsWith('MEME NIGHT 1')), 'report goes to Telegram');
});

test('the stop loses more than 7% once fees are paid, and four in a row cool the desk down', async () => {
  const r = rig();
  for (const m of ['A', 'B', 'C', 'D']) {
    const t = await buy(r, m);
    assert.ok(t, `bought ${m}`);
    r.advance(5000);
    r.price(m, 0.00093); // just under the stop from the fill
    await r.desk.riskTick();
    const c = r.db.prepare('SELECT * FROM trades WHERE id = ?').get(t.id);
    assert.equal(c.rule, 'stop');
    assert.ok(c.pnl_pct < -7, `stop cost ${c.pnl_pct}%`);
  }
  assert.equal(r.desk.entryBlock(), 'cooldown');
  assert.equal(await buy(r, 'E'), undefined, 'no entry during cooldown');
  assert.match(r.db.prepare("SELECT last_reason FROM watch WHERE mint = 'E'").get().last_reason, /not entered: cooldown/);
  r.advance(15 * MIN);
  assert.equal(r.desk.entryBlock(), null);
});

test('a coin that cannot be sold is retried, then written off at zero', async () => {
  const r = rig();
  const t = await buy(r, 'RUG');
  r.desk.sources.jupiter.quote = async () => null; // every route gone
  r.advance(5000);
  r.price('RUG', 0.0001);
  await r.desk.riskTick();
  assert.equal(r.db.prepare('SELECT status FROM trades WHERE id = ?').get(t.id).status, 'open');
  r.advance(31 * MIN);
  await r.desk.riskTick();
  const c = r.db.prepare('SELECT * FROM trades WHERE id = ?').get(t.id);
  assert.equal(c.status, 'closed');
  assert.equal(c.rule, 'no route');
  assert.equal(c.pnl_usd, -14.96);
});

test('three failed calls to a source stop new entries until it answers', async () => {
  const r = rig();
  r.coin('X');
  r.list('X');
  await r.desk.pollFeed();
  r.fail.dex = 3;
  for (let i = 0; i < 3; i++) {
    r.advance(MIN);
    await r.desk.scanDue();
  }
  assert.equal(r.desk.entryBlock(), 'source down: dexscreener');
  assert.ok(r.sent.some((m) => m.includes('dexscreener failed 3 calls in a row')));
  r.advance(MIN);
  await r.desk.scanDue(); // answers again, and buys
  assert.equal(r.desk.down.size, 0);
  assert.ok(r.db.prepare("SELECT * FROM trades WHERE mint = 'X'").get());
});

test('the goal stops entries until "yes"', async () => {
  const r = rig({ over: { GOAL_X: 1.2 } });
  const t = await buy(r, 'MOON');
  r.advance(5000);
  r.price('MOON', 0.003);
  await r.desk.riskTick();
  r.advance(5000);
  r.price('MOON', 0.0025);
  await r.desk.riskTick();
  assert.equal(r.db.prepare('SELECT rule FROM trades WHERE id = ?').get(t.id).rule, 'trail');
  assert.ok(r.sent.includes('goal 1.2× done. keep going?'));
  assert.match(r.desk.entryBlock(), /^goal/);
  assert.equal(r.desk.command('yes'), 'ok, entries back on');
  assert.equal(r.desk.entryBlock(), null);
});

test('permanent kills stay dead; thin coins are watched, dropped, then revived by a new pool', async () => {
  const r = rig();
  r.coin('MINTY', { mintAuthority: 'DEV' });
  r.coin('THIN', { liq: 10_000 });
  r.list('MINTY');
  r.list('THIN');
  await r.desk.pollFeed();
  await r.desk.scanDue();
  const w = (m) => r.db.prepare('SELECT * FROM watch WHERE mint = ?').get(m);
  assert.equal(w('MINTY').status, 'killed');
  assert.equal(w('MINTY').last_reason, 'mint not revoked');
  assert.equal(w('THIN').status, 'watching');
  assert.equal(w('THIN').last_reason, 'liq $10K < $35K');

  r.market.get('THIN').liq = 300;
  r.advance(31 * MIN);
  await r.desk.scanDue();
  assert.equal(w('THIN').status, 'dead');

  r.market.get('THIN').liq = 60_000; // it graduated to a real pool
  r.list('THIN');
  r.list('MINTY');
  await r.desk.pollFeed();
  assert.equal(w('THIN').status, 'watching');
  assert.equal(w('MINTY').status, 'killed');
  await r.desk.scanDue();
  assert.ok(r.db.prepare("SELECT * FROM trades WHERE mint = 'THIN'").get(), 'bought after graduating');
});

test('an open position is closed at market when the night ends', async () => {
  const r = rig();
  await buy(r, 'LATE');
  r.advance(6.5 * 60 * MIN);
  const report = await r.desk.chiefTick();
  assert.match(report, /exits night end 1/);
  assert.equal(r.desk.night, null);
});

test('telegram commands change settings within bounds and refuse to go live', async () => {
  const r = rig();
  assert.equal(r.desk.command('/pass 80'), 'ANALYST_PASS 74 -> 80');
  assert.equal(r.s.ANALYST_PASS, 80);
  assert.match(r.desk.command('/stop 5'), /from -50 to -1/);
  assert.match(r.desk.command('/live'), /paper only/);
  assert.match(r.desk.command('/pause'), /paused/);
  assert.equal(r.desk.entryBlock(), 'paused');
  assert.match(r.desk.command('/status'), /PAPER · stack \$68\.00/);
});

test('tune answers from the log and applies nothing', async () => {
  const r = rig();
  for (const [m, path] of [['W', [0.002, 0.0017]], ['L', [0.0009]]]) {
    await buy(r, m);
    for (const p of path) {
      r.advance(5000);
      r.price(m, p);
      await r.desk.riskTick();
    }
  }
  r.advance(6.5 * 60 * MIN);
  await r.desk.chiefTick();
  const out = tune(r.db, 1);
  assert.match(out, /^TUNING · night 1 · 2 closed trades/);
  assert.match(out, /2\. worst reds: \$L/);
  assert.match(out, /STOP_PCT -8/);
  assert.match(out, /ANALYST_PASS 76/);
  assert.match(out, /5\. nothing applied/);
  assert.equal(r.s.STOP_PCT, -7);
});

test('a finished night becomes one results row, and only finished nights are totalled', async () => {
  const r = rig();
  await buy(r, 'W');
  for (const p of [0.002, 0.0017]) {
    r.advance(5000);
    r.price('W', p);
    await r.desk.riskTick();
  }
  r.advance(6.5 * 60 * MIN);
  await r.desk.chiefTick();
  const night = nightSummary(r.db, 1);
  assert.equal(night.finished, true);
  assert.equal(night.trades, 1);
  assert.equal(night.green, 1);
  assert.equal(night.final, r.db.prepare('SELECT final_stack FROM nights WHERE id = 1').get().final_stack);
  assert.ok(night.final > 68);
  assert.equal(night.tradeLog.length, 1);
  assert.equal(night.tradeLog[0].status, 'closed');
  assert.ok(night.tradeLog[0].pnl > 0 && night.tradeLog[0].closedAt > night.tradeLog[0].openedAt);

  const page = resultsPage([
    { file: 'a', ...night },
    { file: 'b', ...night, final: 34 },
    { file: 'c', ...night, finished: false, sourceOutages: 2 },
  ]);
  const out = (night.final + 34).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  assert.ok(page.includes(`**2 nights: $136.00 in, $${out} out`), page);
  assert.ok(page.includes('1 of 2 finished above their start'));
  assert.match(page, /\| c \|.*did not finish, source down 2x \|/);
});

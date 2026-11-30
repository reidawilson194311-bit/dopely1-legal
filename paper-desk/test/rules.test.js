import { test } from 'node:test';
import assert from 'node:assert/strict';
import { venueFee, floorCents } from '../src/fees.js';
import { scoreCoin } from '../src/seats/analyst.js';
import { decideExit, replayExit } from '../src/seats/risk.js';
import { sizeTicket, paperBuy, paperSell } from '../src/seats/executor.js';
import { checkMint, top10Share, checkLiquidity } from '../src/seats/scanner.js';
import { validate } from '../src/settings.js';
import { windowAround, coinAgeMin } from '../src/desk.js';
import { reasonKey } from '../src/report.js';
import { settings, fakeJupiter, pair } from './helpers.js';

test('venue fee follows the article bands', () => {
  const b = settings().FEE_BANDS;
  assert.equal(venueFee(4.99, b), 0.1);
  assert.equal(venueFee(14.96, b), 0.3); // 2% of the article's first ticket
  assert.equal(venueFee(47.49, b), 0.95);
  assert.equal(venueFee(100, b), 0.95);
  assert.equal(venueFee(1000, b), 5);
  assert.equal(venueFee(0, b), 0);
});

test('floorCents does not lose a cent to float noise', () => {
  assert.equal(floorCents((68 * 22) / 100), 14.96);
  assert.equal(floorCents(0.29 * 100 / 100), 0.29);
});

test('analyst: a strong coin scores 100 and passes', () => {
  const a = scoreCoin({ pair: pair(), top10Pct: 10, ageMin: 40 }, settings());
  assert.deepEqual(a.parts, { flow: 25, turnover: 20, move: 20, spread: 20, window: 15 });
  assert.equal(a.score, 100);
  assert.equal(a.pass, true);
});

test('analyst: each part follows its rule', () => {
  const s = settings();
  const sc = (over, extra = {}) => scoreCoin({ pair: pair(over), top10Pct: 10, ageMin: 40, ...extra }, s).parts;
  assert.equal(sc({ txns: { h1: { buys: 130, sells: 100 }, m5: { buys: 5, sells: 1 } } }).flow, 15);
  assert.equal(sc({ txns: { h1: { buys: 105, sells: 100 }, m5: { buys: 5, sells: 1 } } }).flow, 8);
  assert.equal(sc({ txns: { h1: { buys: 90, sells: 100 }, m5: { buys: 5, sells: 1 } } }).flow, 0);
  assert.equal(sc({ txns: { h1: { buys: 300, sells: 100 }, m5: { buys: 1, sells: 5 } } }).flow, 8, 'm5 sells cap flow at 8');
  assert.equal(sc({ volume: { h1: 400_000 } }).turnover, 10); // 8x liquidity
  assert.equal(sc({ volume: { h1: 600_000 } }).turnover, 0); // 12x
  assert.equal(sc({ volume: { h1: 10_000 } }).turnover, 5); // 0.2x
  assert.equal(sc({ priceChange: { m5: 1, h1: 10 } }).move, 10);
  assert.equal(sc({ priceChange: { m5: 40, h1: 10 } }).move, 5);
  assert.equal(sc({ priceChange: { m5: -1, h1: 10 } }).move, 0);
  assert.equal(sc({ priceChange: { m5: 5, h1: 400 } }).move, 0, 'h1 over +300% zeroes MOVE');
  assert.equal(sc({}, { top10Pct: 14 }).spread, 12);
  assert.equal(sc({}, { top10Pct: 19 }).spread, 5);
  assert.equal(sc({}, { ageMin: 10 }).window, 7);
  assert.equal(sc({ marketCap: 5_000_000 }, { ageMin: 10 }).window, 0);
});

test('analyst: a reject names its score and weakest part', () => {
  const a = scoreCoin({ pair: pair({ txns: { h1: { buys: 90, sells: 100 }, m5: { buys: 5, sells: 1 } } }), top10Pct: 19, ageMin: 40 }, settings());
  assert.equal(a.score, 60);
  assert.equal(a.pass, false);
  assert.match(a.reason, /^score 60 < 74 · flow 0\/25 \(h1 buys\/sells 0\.90\)$/);
});

test('risk: hard stop from the fill, never moved', () => {
  const s = settings(); // -7 stop, 12 trail
  assert.equal(decideExit({ fill: 1, peak: 1 }, 0.94, s).action, 'hold');
  assert.equal(decideExit({ fill: 1, peak: 1 }, 0.93, s).action, 'stop');
});

test('risk: the trail arms above the fill and follows the peak', () => {
  const s = settings();
  let p = decideExit({ fill: 1, peak: 1 }, 2, s);
  assert.equal(p.action, 'hold');
  assert.equal(p.peak, 2);
  assert.equal(decideExit({ fill: 1, peak: p.peak }, 1.77, s).action, 'hold');
  assert.equal(decideExit({ fill: 1, peak: p.peak }, 1.76, s).action, 'trail');
});

test('risk: replay finds the exit a setting would have taken', () => {
  const ticks = [1.05, 1.5, 1.4, 1.2].map((price, i) => ({ at: i, price }));
  assert.deepEqual(replayExit(ticks, 1, settings()), { action: 'trail', price: 1.2, at: 3 });
  assert.equal(replayExit(ticks, 1, { ...settings(), TRAIL_PCT: 30 }), null);
});

test('executor sizes like the article and caps at the pool share', () => {
  const s = settings();
  assert.deepEqual(sizeTicket({ freeStack: 68, liqUsd: 100_000 }, s), { ticket: 14.96, cappedByPool: false });
  // The article says $77.35 here, but its own rule rounds down: 22% of $351.58 is $77.3476.
  assert.equal(sizeTicket({ freeStack: 351.58, liqUsd: 100_000 }, s).ticket, 77.34);
  assert.deepEqual(sizeTicket({ freeStack: 10_000, liqUsd: 40_000 }, s), { ticket: 800, cappedByPool: true });
});

test('paper buy pays venue and network fees and the extra slippage', async () => {
  const s = settings();
  const jup = fakeJupiter({ price: () => 0.001, poolFeeBps: 100 });
  const fill = await paperBuy({ jupiter: jup, mint: 'M', decimals: 6, ticket: 14.96 }, s);
  assert.equal(fill.filled, true);
  assert.equal(fill.buyFee, 0.31); // $0.30 venue + $0.01 network
  assert.equal(fill.swapUsd, 14.65);
  assert.equal(fill.impactBps, 0);
  // 1% pool fee and 0.5% extra slippage push the fill above the market price.
  assert.ok(Math.abs(fill.fillPrice - 0.001 / (0.99 * 0.995)) < 1e-9);
});

test('paper buy refuses when size impact is over SLIPPAGE_BPS', async () => {
  const jup = fakeJupiter({ price: () => 0.001, impactPerUsd: 0.001 }); // 1 bp per $1 of size... at $300 that is 3%
  const fill = await paperBuy({ jupiter: jup, mint: 'M', decimals: 6, ticket: 300 }, settings());
  assert.equal(fill.filled, false);
  assert.match(fill.reason, /^impact \d+ bps > 200$/);
});

test('a round trip at an unchanged price loses money to fees', async () => {
  const s = settings();
  const jup = fakeJupiter({ price: () => 0.001, poolFeeBps: 100 });
  const fill = await paperBuy({ jupiter: jup, mint: 'M', decimals: 6, ticket: 14.96 }, s);
  const sale = await paperSell({ jupiter: jup, mint: 'M', decimals: 6, tokensRaw: fill.tokensRaw }, s);
  const pct = ((sale.proceeds - 14.96) / 14.96) * 100;
  assert.ok(pct < -6 && pct > -8, `round trip ${pct.toFixed(2)}%`);
});

test('paper sell with no route sells nothing', async () => {
  const jup = fakeJupiter({ price: () => 0.001, noRoute: true });
  const sale = await paperSell({ jupiter: jup, mint: 'M', decimals: 6, tokensRaw: '1000000' }, settings());
  assert.deepEqual(sale, { sold: false, reason: 'no route' });
});

test('scanner: authorities and dangerous Token-2022 switches kill', () => {
  const ok = { mintAuthority: null, freezeAuthority: null, extensions: [{ extension: 'tokenMetadata', state: {} }] };
  assert.equal(checkMint(ok), null);
  assert.equal(checkMint({ ...ok, mintAuthority: 'X' }), 'mint not revoked');
  assert.equal(checkMint({ ...ok, freezeAuthority: 'X' }), 'freeze auth on');
  const ext = (e) => checkMint({ ...ok, extensions: [e] });
  assert.equal(ext({ extension: 'transferFeeConfig', state: { newerTransferFee: { transferFeeBasisPoints: 300 } } }), 'token-2022 transfer fee 300 bps');
  assert.equal(ext({ extension: 'transferFeeConfig', state: { newerTransferFee: { transferFeeBasisPoints: 0 } } }), null);
  assert.equal(ext({ extension: 'permanentDelegate', state: { delegate: 'X' } }), 'token-2022 permanent delegate');
  assert.equal(ext({ extension: 'transferHook', state: { programId: 'X' } }), 'token-2022 transfer hook');
  assert.equal(ext({ extension: 'defaultAccountState', state: { accountState: 'frozen' } }), 'token-2022 frozen by default');
  assert.equal(ext({ extension: 'nonTransferable' }), 'token-2022 non-transferable');
});

test('scanner: liquidity reads null as no liquidity', () => {
  const s = settings();
  assert.equal(checkLiquidity({ liquidity: {} }, s), 'liq n/a < $35K');
  assert.equal(checkLiquidity({ liquidity: { usd: 14_200 } }, s), 'liq $14K < $35K');
  assert.equal(checkLiquidity({ liquidity: { usd: 35_000 } }, s), null);
});

test('scanner: top-10 share leaves out pool vaults and burned tokens', () => {
  const largest = [
    { address: 'vault', amount: '400', uiAmount: 400 }, // pool reserve, matched by owner
    { address: 'vault2', amount: '100', uiAmount: 100 }, // another pool, matched by its reserve
    { address: 'burn', amount: '50', uiAmount: 50 },
    ...Array.from({ length: 12 }, (_, i) => ({ address: `w${i}`, amount: '10', uiAmount: 10 })),
  ];
  const owners = new Map(largest.map((a) => [a.address, a.address === 'vault' ? 'PAIR1' : a.address === 'burn' ? '1nc1nerator11111111111111111111111111111111' : `owner-${a.address}`]));
  const pct = top10Share({ largest, owners, supply: '1000', pairs: [{ pairAddress: 'PAIR1', liquidity: { base: 400 } }, { pairAddress: 'PAIR2', liquidity: { base: 100 } }] });
  assert.equal(pct, 10); // ten wallets of 10 out of 1000
});

test('settings validation catches a positive stop and a bad window', () => {
  assert.throws(() => validate({ ...settings(), STOP_PCT: 7 }), /negative/);
  assert.throws(() => validate({ ...settings(), NIGHT_WINDOW: '11pm-6am' }), /NIGHT_WINDOW/);
  assert.doesNotThrow(() => validate(settings()));
});

test('night window wraps past midnight', () => {
  const at = (h, m) => new Date(2026, 10, 30, h, m).getTime();
  const w = windowAround(at(2, 0), '23:45-06:30');
  assert.equal(w.start, new Date(2026, 10, 29, 23, 45).getTime());
  assert.equal(w.end, at(6, 30));
  assert.equal(windowAround(at(12, 0), '23:45-06:30').start, at(23, 45));
});

test('coin age comes from its oldest pair', () => {
  const now = 1_800_000_000_000;
  assert.equal(coinAgeMin({ pairs: [{ pairCreatedAt: now - 3_600_000 }, { pairCreatedAt: now - 60_000 }] }, now, now), 60);
  assert.equal(coinAgeMin({ pairs: [] }, now - 5 * 60_000, now), 5);
});

test('report groups kill reasons by rule', () => {
  assert.equal(reasonKey('liq $14K < $35K'), 'liq < $35K');
  assert.equal(reasonKey('top10 23.1% > 20%'), 'top10 > 20%');
  assert.equal(reasonKey('error: rpc: getAccountInfo 429'), 'error (rpc)');
  assert.equal(reasonKey('mint not revoked'), 'mint not revoked');
});

test('scanner: a source error kills for now, a non-mint kills for good', async () => {
  const { scanCoin } = await import('../src/seats/scanner.js');
  const p = pair();
  const entry = { best: p, pairs: [p] };
  const ctx = (rpc) => ({
    sources: { rpc, gecko: { holders: async () => ({ top10Pct: 10 }) }, jupiter: fakeJupiter({ price: () => 0.001 }) },
    settings: settings(),
    cache: { mint: new Map(), holders: new Map() },
    holdersSource: 'geckoterminal',
  });
  const down = await scanCoin({ mint: 'MINT', entry, ticketUsd: 15 }, ctx({ getMint: async () => { throw Object.assign(new Error('rpc: HTTP 503'), { source: 'rpc' }); } }));
  assert.deepEqual([down.pass, down.permanent, down.reason], [false, false, 'error: rpc: HTTP 503']);
  const notMint = await scanCoin({ mint: 'MINT', entry, ticketUsd: 15 }, ctx({ getMint: async () => null }));
  assert.deepEqual([notMint.pass, notMint.permanent, notMint.reason], [false, true, 'not a token mint']);
  const ok = await scanCoin({ mint: 'MINT', entry, ticketUsd: 15 }, ctx({ getMint: async () => ({ decimals: 6, supply: '1', mintAuthority: null, freezeAuthority: null, extensions: [] }) }));
  assert.equal(ok.pass, true);
  assert.equal(ok.data.dev, 'unknown');
});

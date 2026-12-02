import { test } from 'node:test';
import assert from 'node:assert/strict';
import { terminalSnapshot, terminalText, WATCH } from '../src/terminal/snapshot.js';

function fakeYahoo({ failing = [] } = {}) {
  const calls = [];
  return {
    calls,
    quote: async (s) => {
      calls.push(['quote', s]);
      if (failing.includes(s)) throw new Error('HTTP 404');
      return { last: 110, prev: 100, time: '2026-12-01T21:00:00.000Z', currency: 'USD' };
    },
    series: async () => Array.from({ length: 400 }, (_, i) => ({ t: new Date(Date.UTC(2026, 11, 1) + i * 300_000).toISOString(), price: 60000 + i })),
    news: async (q) => [
      { id: 'a', time: '2026-12-01T23:50:00.000Z', source: 'Reuters', title: `Story about ${q}`, link: 'https://finance.yahoo.com/a', tickers: ['NVDA', 'XYZ'] },
      { id: `b-${q}`, time: '2026-12-01T22:00:00.000Z', source: 'Barron\'s', title: `Second ${q}`, link: 'javascript:alert(1)', tickers: [] },
    ],
  };
}

test('terminal snapshot: every watched quote, the last day of BTC, headlines with their tickers\' moves', async () => {
  const src = fakeYahoo({ failing: ['^BSESN'] });
  const crypto = {
    fearGreed: async () => Array.from({ length: 30 }, (_, i) => ({ date: `2026-11-${String(i + 1).padStart(2, '0')}`, value: 10 + i, label: i > 20 ? 'Fear' : 'Extreme Fear' })),
    perps: async () => [{ coin: 'BTC', mark: 60000, change: 0.01, funding: 0.0000125, fundingAnnual: 0.0000125 * 24 * 365, openInterestUsd: 2.1e9, volume24h: 4.5e9, premium: -0.0003, maxLeverage: 40 }],
  };
  const s = await terminalSnapshot({ source: src, crypto, now: Date.parse('2026-12-02T00:05:00Z') });
  assert.equal(s.fng.at(-1).value, 39);
  assert.deepEqual([s.derivs[0].coin, s.derivs[0].fundingAnnual, s.derivs[0].openInterestUsd], ['BTC', 0.1095, 2100000000]);
  assert.equal(s.quotes.length, WATCH.length - 1);
  assert.deepEqual(s.errors, ['^BSESN: HTTP 404']);
  const nvda = s.quotes.find((q) => q.symbol === 'NVDA');
  assert.deepEqual([nvda.group, nvda.change, nvda.pct], ['stock', 10, 0.1]);
  assert.equal(s.btc.length, 288, 'the last day in 5-minute steps');
  // One story per id, newest first; a ticker outside the watch list gets its own quote.
  const ids = s.news.map((n) => n.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(s.news[0].id, 'a');
  assert.equal(s.news[0].related, 'NVDA +10.00%  XYZ +10.00%');
  assert.equal(s.news[0].impact, 0.1);
  assert.ok(src.calls.some((c) => c[1] === 'XYZ'));
  assert.equal(s.news.find((n) => n.id.startsWith('b-')).link, null, 'only https links are kept');
  const text = terminalText(s);
  assert.match(text, /^DATA SNAPSHOT · 2026-12-02T00:05:00\.000Z/);
  assert.match(text, /NVDA\s+Nvidia\s+110\s+\+10\.00%/);
  assert.match(text, /errors: \^BSESN: HTTP 404/);
  assert.match(text, /FEAR AND GREED  39 \(Fear\); a week ago 32/);
  assert.match(text, /BTC\s+60000\s+\+10\.95%\s+\$2100M/);
  const down = await terminalSnapshot({ source: fakeYahoo(), crypto: { fearGreed: async () => { throw new Error('HTTP 503'); }, perps: async () => { throw new Error('timeout'); } } });
  assert.deepEqual([down.fng.length, down.derivs.length], [0, 0]);
  assert.ok(down.errors.includes('Fear and Greed: HTTP 503') && down.errors.includes('Hyperliquid: timeout'));
});

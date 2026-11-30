import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { alpaca } from '../src/liquid/alpaca.js';

const here = dirname(fileURLToPath(import.meta.url));
const settings = JSON.parse(readFileSync(join(here, '..', 'settings-stocks.json'), 'utf8'));

/** Stand in for Alpaca: answer each call the way the API does, and record it. */
function fakeAlpaca(routes) {
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    calls.push({ host: u.host, path: u.pathname, query: Object.fromEntries(u.searchParams), method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null, headers: init.headers });
    const key = `${init.method || 'GET'} ${u.pathname}`;
    const h = routes[key] || routes[`${init.method || 'GET'} ${u.pathname.replace(/[^/]+$/, ':id')}`];
    if (!h) return new Response(JSON.stringify({ message: `no route ${key}` }), { status: 404 });
    const { status = 200, body } = await h(u, init);
    return new Response(body === undefined ? '' : JSON.stringify(body), { status });
  };
  return { calls, restore: () => (globalThis.fetch = real) };
}

const make = () => alpaca({ settings, keyId: 'PKTEST', secret: 'SECRET', gapMs: 0 });

test('alpaca: needs keys, and only ever calls the paper trading host', async () => {
  assert.throws(() => alpaca({ settings, keyId: '', secret: '' }), /ALPACA_API_KEY_ID/);
  const f = fakeAlpaca({ 'GET /v2/clock': () => ({ body: { timestamp: '2026-11-30T10:20:00.123456789-05:00', is_open: true } }), 'GET /v2/calendar': () => ({ body: [{ date: '2026-11-30', open: '09:30', close: '16:00' }] }) });
  try {
    const s = await make().session();
    assert.equal(s.open, Date.parse('2026-11-30T14:30:00Z'));
    assert.equal(s.close, Date.parse('2026-11-30T21:00:00Z'));
    assert.equal(s.isOpen, true);
    assert.ok(f.calls.every((c) => c.host === 'paper-api.alpaca.markets'));
    assert.equal(f.calls[0].headers['APCA-API-KEY-ID'], 'PKTEST');
  } finally {
    f.restore();
  }
});

test('alpaca: a holiday has no session', async () => {
  const f = fakeAlpaca({ 'GET /v2/clock': () => ({ body: { timestamp: '2026-11-26T10:20:00-05:00', is_open: false } }), 'GET /v2/calendar': () => ({ body: [] }) });
  try {
    assert.equal(await make().session(), null);
  } finally {
    f.restore();
  }
});

test('alpaca: universe keeps tradable, fractionable, plain symbols', async () => {
  const assets = { AAPL: { tradable: true, fractionable: true, status: 'active' }, XYZ: { tradable: true, fractionable: false, status: 'active' } };
  const f = fakeAlpaca({
    'GET /v1beta1/screener/stocks/most-actives': () => ({ body: { most_actives: [{ symbol: 'AAPL' }, { symbol: 'XYZ' }, { symbol: 'BAD^W' }] } }),
    'GET /v2/assets/:id': (u) => ({ body: assets[u.pathname.split('/').pop()] }),
  });
  try {
    assert.deepEqual(await make().universe(), ['AAPL']);
    assert.equal(f.calls[0].query.top, '50');
  } finally {
    f.restore();
  }
});

test('alpaca: bars are IEX, regular session only, finished, oldest first, across pages', async () => {
  const now = Date.now();
  const bar = (iso, c) => ({ t: iso, o: c, h: c, l: c, c, v: 100 });
  const f = fakeAlpaca({
    'GET /v2/stocks/bars': (u) =>
      u.searchParams.get('page_token')
        ? { body: { bars: { AAPL: [bar('2026-11-27T20:55:00Z', 3)] }, next_page_token: null } } // 15:55 New York
        : { body: { bars: { AAPL: [bar('2026-11-27T13:00:00Z', 1), bar('2026-11-27T14:30:00Z', 2), bar(new Date(now).toISOString(), 9)] }, next_page_token: 'p2' } },
  });
  try {
    const out = await make().bars(['AAPL']);
    // 08:00 premarket dropped, 9:30 and 15:55 kept, the bar still forming dropped.
    assert.deepEqual(out.get('AAPL').map((b) => b.c), [2, 3]);
    assert.equal(f.calls[0].query.feed, 'iex');
    assert.equal(f.calls[0].query.timeframe, '5Min');
  } finally {
    f.restore();
  }
});

test('alpaca: quotes use the IEX mid, or the last trade when there is no quote', async () => {
  const f = fakeAlpaca({
    'GET /v2/stocks/quotes/latest': () => ({ body: { quotes: { AAPL: { bp: 99.9, ap: 100.1, t: '2026-11-30T15:00:00Z' }, MSFT: { bp: 0, ap: 0 } } } }),
    'GET /v2/stocks/trades/latest': () => ({ body: { trades: { AAPL: { p: 100, t: '2026-11-30T15:00:00Z' }, MSFT: { p: 400, t: '2026-11-30T15:00:00Z' } } } }),
  });
  try {
    const q = await make().quotes(['AAPL', 'MSFT']);
    assert.equal(q.get('AAPL').last, 100);
    assert.equal(q.get('MSFT').last, 400);
    assert.equal(q.get('MSFT').bid, 0);
  } finally {
    f.restore();
  }
});

test('alpaca: buy is a dollar market order; sell falls back to closing the position', async () => {
  let posted;
  const f = fakeAlpaca({
    'POST /v2/orders': (_u, init) => {
      posted = JSON.parse(init.body);
      if (posted.side === 'sell') return { status: 422, body: { message: 'insufficient qty available for order' } };
      return { body: { id: 'o1', status: 'accepted', filled_qty: '0' } };
    },
    'GET /v2/orders/:id': (u) => ({ body: { id: u.pathname.split('/').pop(), status: 'filled', filled_qty: '0.149600000', filled_avg_price: '100.00' } }),
    'DELETE /v2/positions/:id': () => ({ body: { id: 'o2', status: 'accepted', filled_qty: '0' } }),
  });
  try {
    const m = make();
    const b = await m.buy('AAPL', 14.96);
    assert.deepEqual(f.calls.find((c) => c.method === 'POST').body, { symbol: 'AAPL', notional: '14.96', side: 'buy', type: 'market', time_in_force: 'day' });
    assert.deepEqual(b, { filled: true, qty: 0.1496, price: 100, fee: 0, spent: 14.96 });
    const s = await m.sell('AAPL', 0.1496);
    assert.equal(posted.qty, '0.1496');
    assert.ok(f.calls.some((c) => c.method === 'DELETE' && c.path === '/v2/positions/AAPL'));
    assert.deepEqual(s, { sold: true, price: 100, gross: 14.96, fee: 0, proceeds: 14.96 });
  } finally {
    f.restore();
  }
});

test('alpaca: refused keys say so plainly', async () => {
  const f = fakeAlpaca({ 'GET /v2/clock': () => ({ status: 401, body: { message: 'unauthorized.' } }) });
  try {
    await assert.rejects(make().session(), /keys refused \(are they the PAPER keys\?\)/);
  } finally {
    f.restore();
  }
});

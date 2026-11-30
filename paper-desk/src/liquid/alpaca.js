import { limiter, SourceError } from '../sources.js';
import { cents } from '../fees.js';

/**
 * US stocks through an Alpaca PAPER account. Orders go to Alpaca's paper
 * trading API, which fills them against live quotes with pretend money, so
 * fills are Alpaca's, not ours. The trading URL is hard-wired to the paper
 * endpoint: this adapter cannot reach a live account.
 *
 * Market data is Alpaca's free IEX feed: real-time, but IEX is only a few
 * percent of US volume, so volumes here are IEX volumes.
 */
const PAPER_URL = 'https://paper-api.alpaca.markets';

const nyParts = (ms) => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', hour12: false, hour: '2-digit', minute: '2-digit',
  }).formatToParts(new Date(ms));
  const get = (t) => Number(parts.find((p) => p.type === t).value);
  return { h: get('hour') % 24, m: get('minute') };
};
/** True for a bar that starts inside the regular session, 9:30 to 16:00 New York. */
export const inRegularSession = (ms) => {
  const { h, m } = nyParts(ms);
  const mins = h * 60 + m;
  return mins >= 570 && mins < 960;
};

export function alpaca({ settings, keyId, secret, dataUrl = 'https://data.alpaca.markets', gapMs = 320 }) {
  if (!keyId || !secret) throw new Error('stocks desk needs ALPACA_API_KEY_ID and ALPACA_API_SECRET_KEY (paper keys)');
  const limit = limiter(gapMs); // free plan: 200 calls a minute
  const s = settings;
  const call = (base, path, init = {}) =>
    limit(async () => {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 15_000);
      try {
        const res = await fetch(`${base}${path}`, {
          ...init,
          signal: ac.signal,
          headers: { 'APCA-API-KEY-ID': keyId, 'APCA-API-SECRET-KEY': secret, 'content-type': 'application/json', ...init.headers },
        });
        const text = await res.text();
        if (!res.ok) {
          const msg = res.status === 401 || res.status === 403 ? 'keys refused (are they the PAPER keys?)' : text.slice(0, 160);
          throw new SourceError('alpaca', `HTTP ${res.status} ${msg}`, res.status);
        }
        return text ? JSON.parse(text) : null;
      } catch (err) {
        if (err instanceof SourceError) throw err;
        throw new SourceError('alpaca', err.name === 'AbortError' ? 'timeout' : err.message);
      } finally {
        clearTimeout(timer);
      }
    });
  const trade = (path, init) => call(PAPER_URL, path, init);
  const data = (path) => call(dataUrl, path);

  const assets = new Map();
  let universe = { list: [], at: 0 };

  /** Wait for an order to finish. A partial fill after 30 seconds is cancelled and kept as partial. */
  const settle = async (order) => {
    let o = order;
    for (let i = 0; i < 30 && !['filled', 'canceled', 'rejected', 'expired'].includes(o.status); i++) {
      await new Promise((r) => setTimeout(r, 1000));
      o = await trade(`/v2/orders/${o.id}`);
    }
    if (o.status !== 'filled' && !['canceled', 'rejected', 'expired'].includes(o.status)) {
      await trade(`/v2/orders/${o.id}`, { method: 'DELETE' }).catch(() => {});
      o = await trade(`/v2/orders/${o.id}`);
    }
    return { qty: Number(o.filled_qty || 0), price: Number(o.filled_avg_price || 0), status: o.status };
  };
  const qtyString = (q) => q.toFixed(9).replace(/\.?0+$/, '');

  return {
    venue: 'alpaca paper',

    /** Today's session from Alpaca's own clock and calendar, or null when the market is shut all day. */
    async session() {
      const clock = await trade('/v2/clock');
      const date = clock.timestamp.slice(0, 10);
      const offset = clock.timestamp.slice(-6); // New York's UTC offset today, e.g. -05:00
      const cal = await trade(`/v2/calendar?start=${date}&end=${date}`);
      const day = (cal || []).find((d) => d.date === date);
      if (!day) return null;
      return {
        open: Date.parse(`${date}T${day.open}:00${offset}`),
        close: Date.parse(`${date}T${day.close}:00${offset}`),
        isOpen: clock.is_open,
      };
    },

    /** The most active stocks right now, tradable and fractionable, at least MIN_PRICE. Refreshed every UNIVERSE_EVERY_MIN. */
    async universe() {
      if (universe.list.length && Date.now() - universe.at < s.UNIVERSE_EVERY_MIN * 60_000) return universe.list;
      const body = await data(`/v1beta1/screener/stocks/most-actives?by=volume&top=${s.UNIVERSE_TOP}`);
      const out = [];
      for (const { symbol } of body.most_actives || []) {
        if (!/^[A-Z.]{1,6}$/.test(symbol)) continue;
        let a = assets.get(symbol);
        if (!a) {
          a = await trade(`/v2/assets/${symbol}`).catch(() => null);
          assets.set(symbol, a);
        }
        if (a?.tradable && a?.fractionable && a?.status === 'active') out.push(symbol);
      }
      universe = { list: out, at: Date.now() };
      return out;
    },

    /** Regular-session 5-minute bars from the last few days, oldest first, finished bars only. */
    async bars(symbols) {
      const out = new Map(symbols.map((sym) => [sym, []]));
      const start = new Date(Date.now() - 4 * 86_400_000).toISOString();
      let token = '';
      for (let page = 0; page < 8; page++) {
        const body = await data(
          `/v2/stocks/bars?symbols=${symbols.join(',')}&timeframe=5Min&start=${start}&limit=10000&feed=iex&adjustment=raw&sort=asc${token ? `&page_token=${token}` : ''}`,
        );
        for (const [sym, rows] of Object.entries(body.bars || {})) {
          for (const b of rows) {
            const t0 = Date.parse(b.t);
            if (!inRegularSession(t0)) continue;
            const t = t0 + 300_000; // stamped at its end
            if (t <= Date.now()) out.get(sym)?.push({ t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v });
          }
        }
        token = body.next_page_token;
        if (!token) break;
      }
      for (const [sym, rows] of out) out.set(sym, rows.slice(-48));
      return out;
    },

    /** Best bid and ask on IEX, and the last IEX trade. */
    async quotes(symbols) {
      const list = symbols.join(',');
      const [q, tr] = [await data(`/v2/stocks/quotes/latest?symbols=${list}&feed=iex`), await data(`/v2/stocks/trades/latest?symbols=${list}&feed=iex`)];
      const out = new Map();
      for (const sym of symbols) {
        const qq = q.quotes?.[sym];
        const tt = tr.trades?.[sym];
        const bid = Number(qq?.bp) || 0;
        const ask = Number(qq?.ap) || 0;
        const mid = bid > 0 && ask > 0 ? (bid + ask) / 2 : 0;
        out.set(sym, { bid, ask, last: mid || Number(tt?.p) || 0, t: Date.parse(qq?.t || tt?.t || 0) });
      }
      return out;
    },

    /** A real market order on the paper account, for a dollar amount. Commission-free, like Alpaca's live accounts. */
    async buy(symbol, usd) {
      const order = await trade('/v2/orders', {
        method: 'POST',
        body: JSON.stringify({ symbol, notional: usd.toFixed(2), side: 'buy', type: 'market', time_in_force: 'day' }),
      });
      const f = await settle(order);
      if (!(f.qty > 0)) return { filled: false, reason: `order ${f.status}` };
      // Spend what actually filled: a partial fill leaves the rest of the ticket in cash.
      return { filled: true, qty: f.qty, price: f.price, fee: 0, spent: cents(f.qty * f.price) };
    },

    /** Sell the desk's shares. If Alpaca rounded the holding differently, close the whole position instead. */
    async sell(symbol, qty) {
      let order;
      try {
        order = await trade('/v2/orders', {
          method: 'POST',
          body: JSON.stringify({ symbol, qty: qtyString(qty), side: 'sell', type: 'market', time_in_force: 'day' }),
        });
      } catch (err) {
        if (err.status !== 403 && err.status !== 422) throw err;
        order = await trade(`/v2/positions/${symbol}`, { method: 'DELETE' });
      }
      const f = await settle(order);
      if (!(f.qty > 0)) return { sold: false, reason: `order ${f.status}` };
      const gross = cents(f.qty * f.price);
      return { sold: true, price: f.price, gross, fee: 0, proceeds: gross };
    },
  };
}

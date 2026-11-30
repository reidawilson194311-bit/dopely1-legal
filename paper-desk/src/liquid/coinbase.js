import { limiter, SourceError } from '../sources.js';
import { cents } from '../fees.js';

/**
 * Major crypto on Coinbase's public market data. No key, no account, nothing
 * is ever sent: buys and sells are paper fills at the live best ask and bid,
 * less the taker fee a small account pays (TAKER_FEE_PCT each side).
 */
export function coinbase({ settings, base = 'https://api.exchange.coinbase.com', gapMs = 150 }) {
  const limit = limiter(gapMs); // public limit is 10 calls/second
  const get = async (path) =>
    limit(async () => {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 15_000);
      try {
        const res = await fetch(`${base}${path}`, { headers: { accept: 'application/json' }, signal: ac.signal });
        const text = await res.text();
        if (!res.ok) throw new SourceError('coinbase', `HTTP ${res.status} ${res.status === 429 ? 'rate limited' : text.slice(0, 120)}`, res.status);
        return JSON.parse(text);
      } catch (err) {
        if (err instanceof SourceError) throw err;
        throw new SourceError('coinbase', err.name === 'AbortError' ? 'timeout' : err.message);
      } finally {
        clearTimeout(timer);
      }
    });

  const dayVolume = new Map(); // symbol -> { usd, at }
  const s = settings;
  const fee = (usd) => cents((usd * s.TAKER_FEE_PCT) / 100);

  const quoteOne = async (symbol) => {
    const t = await get(`/products/${symbol}/ticker`);
    return { bid: Number(t.bid), ask: Number(t.ask), last: Number(t.price), t: Date.parse(t.time) };
  };

  return {
    venue: 'coinbase',

    /** SYMBOLS that traded at least MIN_DAY_USD in the last 24 hours, refreshed every half hour. */
    async universe() {
      const out = [];
      for (const symbol of s.SYMBOLS) {
        let v = dayVolume.get(symbol);
        if (!v || Date.now() - v.at > 30 * 60_000) {
          const st = await get(`/products/${symbol}/stats`);
          v = { usd: Number(st.volume) * Number(st.last), at: Date.now() };
          dayVolume.set(symbol, v);
        }
        if (v.usd >= s.MIN_DAY_USD) out.push(symbol);
      }
      return out;
    },

    /** 5-minute candles, oldest first. Coinbase sends [time, low, high, open, close, volume], newest first. */
    async bars(symbols) {
      const out = new Map();
      for (const symbol of symbols) {
        const rows = await get(`/products/${symbol}/candles?granularity=300`);
        out.set(
          symbol,
          rows
            .slice(0, 48)
            .reverse()
            // A candle is stamped with its start; it is only final five minutes later.
            .map(([t, l, h, o, c, v]) => ({ t: t * 1000 + 300_000, o, h, l, c, v }))
            .filter((b) => b.t <= Date.now()),
        );
      }
      return out;
    },

    async quotes(symbols) {
      const out = new Map();
      for (const symbol of symbols) out.set(symbol, await quoteOne(symbol));
      return out;
    },

    /** Paper buy at the live ask, plus EXTRA_SLIPPAGE_BPS, less the taker fee. */
    async buy(symbol, usd) {
      const q = await quoteOne(symbol);
      if (!(q.ask > 0)) return { filled: false, reason: 'no ask' };
      const f = fee(usd);
      const price = q.ask * (1 + s.EXTRA_SLIPPAGE_BPS / 10_000);
      return { filled: true, qty: (usd - f) / price, price, fee: f };
    },

    /** Paper sell at the live bid, less EXTRA_SLIPPAGE_BPS and the taker fee. */
    async sell(symbol, qty) {
      const q = await quoteOne(symbol);
      if (!(q.bid > 0)) return { sold: false, reason: 'no bid' };
      const price = q.bid * (1 - s.EXTRA_SLIPPAGE_BPS / 10_000);
      const gross = qty * price;
      const f = fee(gross);
      return { sold: true, price, gross: cents(gross), fee: f, proceeds: Math.max(0, cents(gross - f)) };
    },
  };
}

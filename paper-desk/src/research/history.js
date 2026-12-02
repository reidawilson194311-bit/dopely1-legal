import { limiter, SourceError } from '../sources.js';

/**
 * Years of history for the research desk. Daily bars for crypto (Coinbase,
 * no key) and US ETFs (Alpaca, with the paper keys), and 5-minute crypto bars
 * for testing the article-style intraday rules.
 *
 * Bars are { d: 'YYYY-MM-DD', t, o, h, l, c, v }, oldest first, finished only.
 */

const DAY = 86_400_000;
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

async function getJSON(source, url, headers = {}) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 30_000);
  try {
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(url, { headers: { accept: 'application/json', ...headers }, signal: ac.signal });
      const text = await res.text();
      if (res.ok) return JSON.parse(text);
      if (res.status === 429 && attempt < 3) {
        await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
        continue;
      }
      throw new SourceError(source, `HTTP ${res.status} ${text.slice(0, 160)}`, res.status);
    }
  } catch (err) {
    if (err instanceof SourceError) throw err;
    throw new SourceError(source, err.name === 'AbortError' ? 'timeout' : err.message);
  } finally {
    clearTimeout(timer);
  }
}

/** Coinbase candles between two times, paged 300 at a time. */
export function coinbaseHistory({ base = 'https://api.exchange.coinbase.com', gapMs = 130 } = {}) {
  const limit = limiter(gapMs);
  const candles = async (symbol, granularitySec, fromMs, toMs) => {
    const step = granularitySec * 1000 * 299;
    const rows = new Map();
    for (let start = fromMs; start < toMs; start += step) {
      const end = Math.min(toMs, start + step);
      const page = await limit(() => getJSON('coinbase', `${base}/products/${symbol}/candles?granularity=${granularitySec}&start=${iso(start)}&end=${iso(end)}`));
      for (const [t, l, h, o, c, v] of page) rows.set(t, { t: t * 1000, o, h, l, c, v });
    }
    // Only finished candles: one is finished once its whole period has passed.
    return [...rows.values()].filter((b) => b.t + granularitySec * 1000 <= Date.now()).sort((a, b) => a.t - b.t);
  };
  return {
    /**
     * Daily bars. Coinbase sometimes answers a page with fewer candles than it
     * has, which leaves silent holes; a history with missing days is fetched
     * once more, and the bars carry how many days are still missing.
     */
    daily: async (symbol, fromMs, toMs = Date.now()) => {
      const fetchOnce = async () => (await candles(symbol, 86_400, fromMs, toMs)).map((b) => ({ ...b, d: iso(b.t).slice(0, 10) }));
      let bars = await fetchOnce();
      if (missingDays(bars) > 0) {
        const again = await fetchOnce();
        if (missingDays(again) < missingDays(bars)) bars = again;
      }
      bars.missing = missingDays(bars);
      return bars;
    },
    /** 5-minute bars, stamped at their END like the live desk's. */
    fiveMinute: async (symbol, fromMs, toMs = Date.now()) =>
      (await candles(symbol, 300, fromMs, toMs)).map((b) => ({ ...b, t: b.t + 300_000, d: iso(b.t).slice(0, 10) })),
  };
}

/** Calendar days missing between a symbol's first and last daily bar (crypto trades every day). */
export function missingDays(bars) {
  let n = 0;
  for (let i = 1; i < bars.length; i++) n += Math.max(0, Math.round((Date.parse(bars[i].d) - Date.parse(bars[i - 1].d)) / DAY) - 1);
  return n;
}

/**
 * Alpaca daily bars, split- and dividend-adjusted. Tries the full SIP feed
 * first (free for history older than 15 minutes) and falls back to IEX.
 */
export function alpacaHistory({ keyId, secret, base = 'https://data.alpaca.markets', gapMs = 320 }) {
  if (!keyId || !secret) throw new Error('ETF history needs ALPACA_API_KEY_ID and ALPACA_API_SECRET_KEY');
  const limit = limiter(gapMs);
  const headers = { 'APCA-API-KEY-ID': keyId, 'APCA-API-SECRET-KEY': secret };
  const fetchFeed = async (symbols, fromMs, toMs, feed) => {
    const out = new Map(symbols.map((s) => [s, []]));
    let token = '';
    for (let page = 0; page < 200; page++) {
      const url = `${base}/v2/stocks/bars?symbols=${symbols.join(',')}&timeframe=1Day&start=${iso(fromMs)}&end=${iso(toMs)}&limit=10000&adjustment=all&feed=${feed}&sort=asc${token ? `&page_token=${token}` : ''}`;
      const body = await limit(() => getJSON('alpaca', url, headers));
      for (const [sym, rows] of Object.entries(body.bars || {})) {
        for (const b of rows) {
          const t = Date.parse(b.t);
          // A daily bar is stamped at midnight New York; its date is the trading day.
          out.get(sym)?.push({ t, d: new Date(t + 12 * 3_600_000).toISOString().slice(0, 10), o: b.o, h: b.h, l: b.l, c: b.c, v: b.v });
        }
      }
      token = body.next_page_token;
      if (!token) break;
    }
    return out;
  };
  return {
    feedUsed: null,
    async daily(symbols, fromMs, toMs = Date.now() - 20 * 60_000) {
      try {
        const r = await fetchFeed(symbols, fromMs, toMs, 'sip');
        this.feedUsed = 'sip';
        return r;
      } catch (err) {
        if (![401, 403, 422].includes(err.status)) throw err;
        this.feedUsed = 'iex';
        return fetchFeed(symbols, fromMs, toMs, 'iex');
      }
    },
  };
}

/**
 * Line several symbols' daily bars up on one calendar: every date any of
 * them traded. A symbol has null before it listed or on days it did not trade.
 */
export function makePanel(barsBySymbol) {
  const symbols = [...barsBySymbol.keys()].filter((s) => barsBySymbol.get(s).length);
  const dates = [...new Set(symbols.flatMap((s) => barsBySymbol.get(s).map((b) => b.d)))].sort();
  const index = new Map(dates.map((d, i) => [d, i]));
  const empty = () => new Array(dates.length).fill(null);
  const open = {};
  const close = {};
  for (const s of symbols) {
    open[s] = empty();
    close[s] = empty();
    for (const b of barsBySymbol.get(s)) {
      const i = index.get(b.d);
      open[s][i] = b.o;
      close[s][i] = b.c;
    }
  }
  return { dates, symbols, open, close };
}

/**
 * The Crypto Fear and Greed index (alternative.me), every day since February
 * 2018, as a Map of 'YYYY-MM-DD' (UTC) to its value from 0 to 100. Free, no key.
 */
export async function fearGreedHistory({ base = 'https://api.alternative.me' } = {}) {
  const j = await getJSON('alternative.me', `${base}/fng/?limit=0&format=json`);
  const out = new Map();
  for (const x of j?.data || []) {
    const v = Number(x.value);
    if (Number.isFinite(v)) out.set(new Date(Number(x.timestamp) * 1000).toISOString().slice(0, 10), v);
  }
  return out;
}

export { DAY };

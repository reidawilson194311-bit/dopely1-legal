import { limiter, SourceError } from '../sources.js';

/**
 * A market terminal snapshot, after the Bloomberg-style screen in the X post
 * (yfinance + Rich): world indices, key US stocks, FX, commodities, crypto,
 * Bitcoin's last day in 5-minute steps, and the latest headlines with the
 * tickers they mention and how those moved.
 *
 * It reads the same public Yahoo Finance endpoints yfinance uses (chart and
 * search), with no key and no dependency. Every number is as of the snapshot
 * time; the screen built from it is not live.
 */

const YAHOO = 'https://query1.finance.yahoo.com';

export const WATCH = [
  // group, symbol, name, region
  ['index', '^GSPC', 'S&P 500', 'Americas'],
  ['index', '^IXIC', 'Nasdaq Composite', 'Americas'],
  ['index', '^DJI', 'Dow Jones Industrial Avg', 'Americas'],
  ['index', '^RUT', 'Russell 2000', 'Americas'],
  ['index', '^VIX', 'CBOE Volatility Index', 'Americas'],
  ['index', '^GSPTSE', 'S&P/TSX Composite', 'Americas'],
  ['index', '^BVSP', 'Bovespa', 'Americas'],
  ['index', '^FTSE', 'FTSE 100', 'Europe'],
  ['index', '^GDAXI', 'DAX', 'Europe'],
  ['index', '^FCHI', 'CAC 40', 'Europe'],
  ['index', '^STOXX50E', 'Euro Stoxx 50', 'Europe'],
  ['index', '^N225', 'Nikkei 225', 'Asia-Pacific'],
  ['index', '^HSI', 'Hang Seng', 'Asia-Pacific'],
  ['index', '000001.SS', 'Shanghai Composite', 'Asia-Pacific'],
  ['index', '^KS11', 'KOSPI', 'Asia-Pacific'],
  ['index', '^AXJO', 'S&P/ASX 200', 'Asia-Pacific'],
  ['index', '^BSESN', 'BSE Sensex', 'Asia-Pacific'],
  ['stock', 'NVDA', 'Nvidia', 'US'],
  ['stock', 'TSLA', 'Tesla', 'US'],
  ['stock', 'PLTR', 'Palantir', 'US'],
  ['stock', 'AMD', 'AMD', 'US'],
  ['stock', 'AAPL', 'Apple', 'US'],
  ['stock', 'MSFT', 'Microsoft', 'US'],
  ['stock', 'META', 'Meta Platforms', 'US'],
  ['stock', 'GOOGL', 'Alphabet', 'US'],
  ['stock', 'AMZN', 'Amazon', 'US'],
  ['stock', 'AVGO', 'Broadcom', 'US'],
  ['stock', 'MSTR', 'Strategy', 'US'],
  ['stock', 'COIN', 'Coinbase', 'US'],
  ['crypto', 'BTC-USD', 'Bitcoin', 'Crypto'],
  ['crypto', 'ETH-USD', 'Ethereum', 'Crypto'],
  ['crypto', 'SOL-USD', 'Solana', 'Crypto'],
  ['crypto', 'XRP-USD', 'XRP', 'Crypto'],
  ['crypto', 'DOGE-USD', 'Dogecoin', 'Crypto'],
  ['commodity', 'GC=F', 'Gold', 'Commodities'],
  ['commodity', 'SI=F', 'Silver', 'Commodities'],
  ['commodity', 'CL=F', 'WTI crude oil', 'Commodities'],
  ['commodity', 'BZ=F', 'Brent crude oil', 'Commodities'],
  ['commodity', 'NG=F', 'Natural gas', 'Commodities'],
  ['commodity', 'HG=F', 'Copper', 'Commodities'],
  ['fx', 'EURUSD=X', 'EUR / USD', 'FX'],
  ['fx', 'GBPUSD=X', 'GBP / USD', 'FX'],
  ['fx', 'JPY=X', 'USD / JPY', 'FX'],
  ['fx', 'CNY=X', 'USD / CNY', 'FX'],
  ['fx', 'DX-Y.NYB', 'US dollar index', 'FX'],
  ['rate', '^TNX', 'US 10-year yield', 'Rates'],
];

/** Perpetual futures to read on Hyperliquid (public info API, no key). */
export const PERPS = ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'HYPE'];

/**
 * Crypto sentiment and derivatives, as information beside the prices: the
 * Fear and Greed index (alternative.me) and, from Hyperliquid's public info
 * API, each perpetual's funding rate, open interest, volume and premium. The
 * 20-page desk post reads these; here they are shown, not traded.
 */
export function cryptoInfo({ fngBase = 'https://api.alternative.me', hlBase = 'https://api.hyperliquid.xyz' } = {}) {
  const fetchJSON = async (url, init) => {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 20_000);
    try {
      const res = await fetch(url, { ...init, signal: ac.signal });
      const text = await res.text();
      if (!res.ok) throw new SourceError(new URL(url).host, `HTTP ${res.status} ${text.slice(0, 120)}`, res.status);
      return JSON.parse(text);
    } catch (err) {
      if (err instanceof SourceError) throw err;
      throw new SourceError(new URL(url).host, err.name === 'AbortError' ? 'timeout' : err.message);
    } finally {
      clearTimeout(timer);
    }
  };
  return {
    async fearGreed(days = 30) {
      const j = await fetchJSON(`${fngBase}/fng/?limit=${days}&format=json`);
      return (j?.data || []).map((x) => ({ date: new Date(Number(x.timestamp) * 1000).toISOString().slice(0, 10), value: Number(x.value), label: x.value_classification })).reverse();
    },
    async perps(coins = PERPS) {
      const [meta, ctxs] = await fetchJSON(`${hlBase}/info`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'metaAndAssetCtxs' }) });
      const names = meta.universe.map((u) => u.name);
      return coins
        .map((c) => {
          const i = names.indexOf(c);
          if (i < 0) return null;
          const x = ctxs[i];
          const mark = Number(x.markPx);
          const funding = Number(x.funding);
          return {
            coin: c,
            mark,
            change: Number(x.prevDayPx) ? mark / Number(x.prevDayPx) - 1 : null,
            funding,
            fundingAnnual: funding * 24 * 365,
            openInterestUsd: Number(x.openInterest) * mark,
            volume24h: Number(x.dayNtlVlm),
            premium: Number(x.premium),
            maxLeverage: meta.universe[i].maxLeverage ?? null,
          };
        })
        .filter(Boolean);
    },
  };
}

const NEWS_QUERIES = ['stock market', 'Federal Reserve', 'NVDA', 'TSLA', 'AAPL', 'MSFT', 'AMZN', 'BTC-USD', 'COIN', 'oil prices'];

export function yahoo({ base = YAHOO, gapMs = 220 } = {}) {
  const limit = limiter(gapMs);
  const get = (path) =>
    limit(async () => {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 20_000);
      try {
        const res = await fetch(`${base}${path}`, { headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0 (paper-desk terminal)' }, signal: ac.signal });
        const text = await res.text();
        if (!res.ok) throw new SourceError('yahoo', `HTTP ${res.status} ${text.slice(0, 120)}`, res.status);
        return JSON.parse(text);
      } catch (err) {
        if (err instanceof SourceError) throw err;
        throw new SourceError('yahoo', err.name === 'AbortError' ? 'timeout' : err.message);
      } finally {
        clearTimeout(timer);
      }
    });
  return {
    /** Last price, previous close and time from the chart endpoint, as yfinance's fast_info does. */
    async quote(symbol) {
      const j = await get(`/v8/finance/chart/${encodeURIComponent(symbol)}?range=1d&interval=1d`);
      const m = j?.chart?.result?.[0]?.meta;
      if (!m || !Number.isFinite(m.regularMarketPrice)) throw new SourceError('yahoo', `no quote for ${symbol}`);
      const prev = m.previousClose ?? m.chartPreviousClose;
      return { last: m.regularMarketPrice, prev, time: m.regularMarketTime ? new Date(m.regularMarketTime * 1000).toISOString() : null, currency: m.currency || null };
    },
    /** Closes at `interval` over `range`, oldest first, gaps dropped. */
    async series(symbol, range, interval) {
      const j = await get(`/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=${interval}`);
      const r = j?.chart?.result?.[0];
      const ts = r?.timestamp || [];
      const closes = r?.indicators?.quote?.[0]?.close || [];
      return ts.map((t, i) => ({ t: new Date(t * 1000).toISOString(), price: closes[i] })).filter((x) => Number.isFinite(x.price));
    },
    /** Headlines for a search term, with the tickers Yahoo tags them with. */
    async news(q, count = 8) {
      const j = await get(`/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=0&newsCount=${count}`);
      return (j?.news || []).map((n) => ({
        id: n.uuid,
        time: n.providerPublishTime ? new Date(n.providerPublishTime * 1000).toISOString() : null,
        source: n.publisher || null,
        title: n.title,
        link: typeof n.link === 'string' && n.link.startsWith('https://') ? n.link : null,
        tickers: Array.isArray(n.relatedTickers) ? n.relatedTickers : [],
      }));
    },
  };
}

const r = (x, d = 4) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);

export async function terminalSnapshot({ source = yahoo(), crypto = cryptoInfo(), now = Date.now(), log = () => {}, maxExtra = 25 } = {}) {
  const errors = [];
  const quotes = [];
  const bySymbol = new Map();
  for (const [group, symbol, name, region] of WATCH) {
    try {
      const q = await source.quote(symbol);
      const change = q.prev ? q.last - q.prev : null;
      const row = { group, symbol, name, region, last: r(q.last), change: r(change), pct: q.prev ? r(change / q.prev, 6) : null, time: q.time, currency: q.currency };
      quotes.push(row);
      bySymbol.set(symbol, row);
    } catch (err) {
      errors.push(`${symbol}: ${err.message}`);
    }
  }

  let btc = [];
  try {
    btc = (await source.series('BTC-USD', '2d', '5m')).slice(-288).map((x) => ({ t: x.t, price: r(x.price, 2) }));
  } catch (err) {
    errors.push(`BTC intraday: ${err.message}`);
  }

  const seen = new Map();
  for (const q of NEWS_QUERIES) {
    try {
      for (const n of await source.news(q)) if (n.id && n.title && !seen.has(n.id)) seen.set(n.id, n);
    } catch (err) {
      errors.push(`news "${q}": ${err.message}`);
    }
  }
  const items = [...seen.values()].filter((n) => n.time).sort((a, b) => b.time.localeCompare(a.time)).slice(0, 40);

  // Moves for tagged tickers outside the watch list, a few at most.
  const extra = [...new Set(items.flatMap((n) => n.tickers))].filter((s) => !bySymbol.has(s)).slice(0, maxExtra);
  const moves = new Map([...bySymbol].map(([s, q]) => [s, q.pct]));
  for (const s of extra) {
    try {
      const q = await source.quote(s);
      moves.set(s, q.prev ? r(q.last / q.prev - 1, 6) : null);
    } catch {
      moves.set(s, null);
    }
  }
  const news = items.map((n) => {
    const related = n.tickers.slice(0, 4).map((s) => ({ symbol: s, pct: moves.get(s) ?? null }));
    const impact = related.reduce((a, x) => Math.max(a, Math.abs(x.pct ?? 0)), 0);
    const link = typeof n.link === 'string' && n.link.startsWith('https://') ? n.link : null; // the page links only to https
    return { id: n.id, time: n.time, source: n.source, title: n.title, link, related: related.map((x) => `${x.symbol} ${x.pct == null ? '–' : `${x.pct >= 0 ? '+' : ''}${(x.pct * 100).toFixed(2)}%`}`).join('  '), tickers: related.map((x) => x.symbol).join(' '), impact: r(impact, 6) };
  });

  let fng = [];
  try {
    fng = await crypto.fearGreed(30);
  } catch (err) {
    errors.push(`Fear and Greed: ${err.message}`);
  }
  let derivs = [];
  try {
    derivs = (await crypto.perps()).map((d) => ({
      ...d,
      change: r(d.change, 6),
      funding: r(d.funding, 8),
      fundingAnnual: r(d.fundingAnnual, 4),
      openInterestUsd: Math.round(d.openInterestUsd),
      volume24h: Math.round(d.volume24h),
      premium: r(d.premium, 6),
    }));
  } catch (err) {
    errors.push(`Hyperliquid: ${err.message}`);
  }

  log(`terminal: ${quotes.length} quotes, ${btc.length} BTC points, ${news.length} headlines, ${derivs.length} perps, Fear and Greed ${fng.at(-1)?.value ?? '–'}${errors.length ? `, ${errors.length} errors` : ''}`);
  return { at: new Date(now).toISOString(), quotes, btc, news, fng, derivs, errors };
}

/** A plain-text rendering of the snapshot for a terminal or a workflow log. */
export function terminalText(s) {
  const pct = (x) => (x == null ? '     –' : `${x >= 0 ? '+' : ''}${(x * 100).toFixed(2)}%`.padStart(7));
  const lines = [`DATA SNAPSHOT · ${s.at}`];
  for (const [group, title] of [['index', 'GLOBAL EQUITIES'], ['stock', 'KEY STOCKS (US)'], ['crypto', 'CRYPTO'], ['commodity', 'COMMODITIES'], ['fx', 'FX'], ['rate', 'RATES']]) {
    lines.push('', title);
    for (const q of s.quotes.filter((x) => x.group === group)) lines.push(`  ${q.symbol.padEnd(10)} ${q.name.padEnd(26)} ${String(q.last).padStart(12)} ${pct(q.pct)}`);
  }
  if (s.fng?.length) lines.push('', `FEAR AND GREED  ${s.fng.at(-1).value} (${s.fng.at(-1).label}); a week ago ${s.fng.at(-8)?.value ?? '–'}`);
  if (s.derivs?.length) {
    lines.push('', 'PERPS (Hyperliquid)            mark   funding/yr   open interest');
    for (const d of s.derivs) lines.push(`  ${d.coin.padEnd(6)} ${String(d.mark).padStart(12)} ${pct(d.fundingAnnual)} ${('$' + Math.round(d.openInterestUsd / 1e6) + 'M').padStart(14)}`);
  }
  lines.push('', 'LATEST NEWS');
  for (const n of s.news.slice(0, 12)) lines.push(`  ${n.time.slice(11, 16)} ${String(n.source).slice(0, 14).padEnd(14)} ${n.title.slice(0, 80)}  ${n.related}`);
  if (s.errors.length) lines.push('', `errors: ${s.errors.join('; ')}`);
  return lines.join('\n');
}

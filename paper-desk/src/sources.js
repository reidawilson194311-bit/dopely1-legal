/**
 * The four public data sources the article names, and nothing else. Each one is
 * a thin client that returns real responses or throws a SourceError naming the
 * source. Nothing here ever invents a number.
 */

export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const SOL_MINT = 'So11111111111111111111111111111111111111112';
const QUOTE_MINTS = new Set([USDC_MINT, SOL_MINT, 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB']);

export class SourceError extends Error {
  constructor(source, message, status) {
    super(`${source}: ${message}`);
    this.name = 'SourceError';
    this.source = source;
    this.status = status;
  }
}

/**
 * Alpaca's own reason for refusing a request. Alpaca also answers 403 when it
 * rejects an order (a wash-trade check, an opposite order still pending), so
 * only a bare 401 or 403 is put down to the keys; anything else shows its words.
 */
export function alpacaReason(status, text) {
  let msg = '';
  try {
    const body = JSON.parse(text);
    msg = typeof body === 'string' ? body : body?.message || '';
  } catch {
    msg = text || '';
  }
  msg = String(msg).replace(/\s+/g, ' ').trim().slice(0, 200);
  const bare = !msg || /^(forbidden|unauthorized|access denied)\.?$/i.test(msg);
  if (status === 401 || (status === 403 && bare)) return `${msg ? `${msg}: ` : ''}keys refused (are they the PAPER keys?)`;
  return msg || '(no reason given)';
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Spaces calls to one host at least gapMs apart, so the free tiers never throttle us. */
export function limiter(gapMs) {
  let next = 0;
  return async (fn) => {
    const now = Date.now();
    const at = Math.max(now, next);
    next = at + gapMs;
    if (at > now) await sleep(at - now);
    return fn();
  };
}

const RETRY = new Set([429, 500, 502, 503, 504]);

async function fetchJSON(source, url, { timeoutMs = 15_000, retries = 2, accept400 = false, ...init } = {}) {
  let last;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const res = await fetch(url, { ...init, signal: ac.signal, headers: { accept: 'application/json', ...init.headers } });
      const text = await res.text();
      if (res.ok || (accept400 && res.status === 400)) {
        try {
          return { status: res.status, body: JSON.parse(text) };
        } catch {
          throw new SourceError(source, `not JSON: ${text.slice(0, 120)}`, res.status);
        }
      }
      const detail = res.status === 429 ? 'rate limited' : text.replace(/\s+/g, ' ').slice(0, 160);
      last = new SourceError(source, `HTTP ${res.status} ${detail}`, res.status);
      // Honour the server's own wait, within reason.
      const after = Number(res.headers.get('retry-after'));
      last.waitMs = after > 0 ? Math.min(after, 30) * 1000 : null;
      if (!RETRY.has(res.status)) throw last;
    } catch (err) {
      if (err instanceof SourceError && !RETRY.has(err.status)) throw err;
      last = err instanceof SourceError ? err : new SourceError(source, err.name === 'AbortError' ? 'timeout' : err.message);
    } finally {
      clearTimeout(timer);
    }
    if (attempt < retries) await sleep(last?.waitMs ?? 1000 * 3 ** attempt);
  }
  throw last;
}

/**
 * GeckoTerminal: the new-pools feed, and a holder snapshot used when no RPC is
 * set. The free tier says ~30 calls/min, but it is counted per IP and cloud
 * hosts share IPs, so this stays well under it.
 */
export function geckoTerminal({ base = 'https://api.geckoterminal.com/api/v2', gapMs = 6000 } = {}) {
  const limit = limiter(gapMs);
  const get = (path) => limit(() => fetchJSON('geckoterminal', `${base}${path}`)).then((r) => r.body);
  const pools = (body) =>
    (body.data || []).map((p) => {
      const a = p.attributes || {};
      const baseId = p.relationships?.base_token?.data?.id || '';
      const quoteId = p.relationships?.quote_token?.data?.id || '';
      const baseMint = baseId.replace(/^solana_/, '');
      const quoteMint = quoteId.replace(/^solana_/, '');
      // The coin is whichever side is not SOL or a stablecoin.
      // A pool of two of those (SOL/USDC) has no coin in it at all.
      const coin = QUOTE_MINTS.has(baseMint) ? quoteMint : baseMint;
      const mint = QUOTE_MINTS.has(coin) ? null : coin;
      return {
        pool: a.address,
        mint,
        name: a.name,
        dex: p.relationships?.dex?.data?.id || null,
        createdAt: a.pool_created_at ? Date.parse(a.pool_created_at) : null,
        reserveUsd: a.reserve_in_usd != null ? Number(a.reserve_in_usd) : null,
      };
    });
  return {
    newPools: async (page = 1) => pools(await get(`/networks/solana/new_pools?page=${page}`)),
    trendingPools: async (page = 1) => pools(await get(`/networks/solana/trending_pools?page=${page}`)),
    /** Share of supply held by the 10 biggest holders, as GeckoTerminal last measured it. */
    holders: async (mint) => {
      const body = await get(`/networks/solana/tokens/${mint}/info`);
      const h = body.data?.attributes?.holders;
      const top10 = h?.distribution_percentage?.top_10;
      return {
        top10Pct: top10 != null ? Number(top10) : null,
        count: h?.count ?? null,
        updatedAt: h?.last_updated ? Date.parse(h.last_updated) : null,
      };
    },
  };
}

/** DexScreener: liquidity, price, volume and trade counts. Up to 30 mints a call, ~300 calls/min. */
export function dexScreener({ base = 'https://api.dexscreener.com', gapMs = 250 } = {}) {
  const limit = limiter(gapMs);
  return {
    /** Map of mint -> { best, pairs }, best being the pair with the most liquidity. Mints with no pair are absent. */
    tokens: async (mints) => {
      const out = new Map();
      for (let i = 0; i < mints.length; i += 30) {
        const batch = mints.slice(i, i + 30);
        const { body } = await limit(() => fetchJSON('dexscreener', `${base}/tokens/v1/solana/${batch.join(',')}`));
        for (const pair of Array.isArray(body) ? body : []) {
          if (pair.chainId !== 'solana') continue;
          const mint = batch.includes(pair.baseToken?.address) ? pair.baseToken.address : pair.quoteToken?.address;
          if (!batch.includes(mint)) continue;
          const entry = out.get(mint) || { pairs: [], best: null };
          entry.pairs.push(pair);
          if (!entry.best || (pair.liquidity?.usd || 0) > (entry.best.liquidity?.usd || 0)) entry.best = pair;
          out.set(mint, entry);
        }
      }
      return out;
    },
  };
}

/** Solana JSON-RPC. The public endpoint answers getAccountInfo but refuses getTokenLargestAccounts. */
export function solanaRpc({ url, gapMs = 300 }) {
  const limit = limiter(gapMs);
  let id = 0;
  const call = async (method, params) => {
    const { body } = await limit(() =>
      fetchJSON('rpc', url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
      }),
    );
    if (body.error) throw new SourceError('rpc', `${method} ${body.error.code} ${body.error.message}`, body.error.code);
    return body.result;
  };
  return {
    call,
    /** The mint's authorities, supply and Token-2022 extensions, or null if it is not a token mint. */
    getMint: async (mint) => {
      const r = await call('getAccountInfo', [mint, { encoding: 'jsonParsed' }]);
      // A missing or non-mint account is a fact about the coin, not the RPC failing.
      const v = r?.value;
      const info = v?.data?.parsed?.info;
      if (!info || v.data?.parsed?.type !== 'mint') return null;
      return {
        program: v.owner,
        decimals: info.decimals,
        supply: info.supply,
        mintAuthority: info.mintAuthority ?? null,
        freezeAuthority: info.freezeAuthority ?? null,
        extensions: info.extensions || [],
      };
    },
    largestAccounts: async (mint) => (await call('getTokenLargestAccounts', [mint])).value || [],
    /** Map of token account -> wallet that owns it. */
    owners: async (accounts) => {
      const r = await call('getMultipleAccounts', [accounts, { encoding: 'jsonParsed' }]);
      const out = new Map();
      (r?.value || []).forEach((v, i) => out.set(accounts[i], v?.data?.parsed?.info?.owner ?? null));
      return out;
    },
  };
}

/** Jupiter quotes: the sell check before every buy, and every paper fill. */
export function jupiter({ base, apiKey = '', gapMs = 1100 }) {
  const limit = limiter(gapMs);
  return {
    /** A quote, or null when Jupiter has no route (it answers 400 with an errorCode for that). */
    quote: async (inputMint, outputMint, amountRaw, slippageBps) => {
      const url = `${base}/quote?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amountRaw}&slippageBps=${slippageBps}`;
      const { status, body } = await limit(() =>
        fetchJSON('jupiter', url, { accept400: true, headers: apiKey ? { 'x-api-key': apiKey } : {} }),
      );
      if (status === 400) {
        if (body?.errorCode) return null;
        throw new SourceError('jupiter', `HTTP 400 ${JSON.stringify(body).slice(0, 160)}`, 400);
      }
      if (!body?.outAmount) throw new SourceError('jupiter', 'quote without outAmount');
      return {
        outAmount: body.outAmount,
        priceImpactPct: body.priceImpactPct != null ? Number(body.priceImpactPct) : null,
        route: (body.routePlan || []).map((r) => r.swapInfo?.label).filter(Boolean).join(' > '),
      };
    },
  };
}

export function makeSources(e) {
  return {
    gecko: geckoTerminal(),
    dex: dexScreener(),
    rpc: solanaRpc({ url: e.rpcUrl, gapMs: e.rpcIsPublic ? 300 : 100 }),
    jupiter: jupiter({ base: e.jupiterUrl, apiKey: e.jupiterKey }),
  };
}

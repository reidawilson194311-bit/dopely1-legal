/**
 * SCANNER. Counts and cuts. Never scores, sizes or buys.
 *
 * Checks run cheapest first and the first failure kills the coin with its
 * reason. Any source error on a check is a kill too, never a skip.
 *
 * Kills come in two kinds. A permanent one (a live mint authority, a token
 * that can tax or freeze your sale) ends the coin for the night. A transient
 * one (too little liquidity so far, holders too concentrated so far) leaves it
 * on the watchlist to be looked at again, because the article's own winners
 * were 39 minutes to 4 hours old when they were bought, and a feed of
 * brand-new pools only ever shows them in their first minute.
 */

import { USDC_MINT } from '../sources.js';

const INCINERATOR = '1nc1nerator11111111111111111111111111111111';

// Wallets that hold pool reserves for the big Solana AMMs. A vault is also
// recognised by its balance matching a pool's reserve, so this list is a
// backstop, not the only line.
const POOL_AUTHORITIES = new Set([
  '5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1', // Raydium AMM v4
  'GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL', // Raydium CPMM
  'HLnpSz9h2S4hiLQ43rnSD9XkcUThA7B8hQMKmDaiTLcC', // Meteora DAMM v2
]);

export const usdK = (v) =>
  v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : v >= 1000 ? `$${Math.floor(v / 1000)}K` : `$${Math.round(v)}`;

/** Liquidity, from the pair with the most of it. */
export function checkLiquidity(best, s) {
  const liq = best?.liquidity?.usd;
  // DexScreener reports no liquidity for pump.fun bonding curves. That is not $35K either.
  if (liq == null) return `liq n/a < ${usdK(s.MIN_LIQ_USD)}`;
  if (liq < s.MIN_LIQ_USD) return `liq ${usdK(liq)} < ${usdK(s.MIN_LIQ_USD)}`;
  return null;
}

/**
 * Mint and freeze authority, plus the Token-2022 switches the article does not
 * mention: a transfer fee is a sell tax, a permanent delegate can take your
 * tokens, a transfer hook or pause can block your sale. Any one of them kills.
 */
export function checkMint(info) {
  if (info.mintAuthority) return 'mint not revoked';
  if (info.freezeAuthority) return 'freeze auth on';
  for (const ext of info.extensions || []) {
    const st = ext.state || {};
    switch (ext.extension) {
      case 'transferFeeConfig': {
        const bps = Math.max(
          st.newerTransferFee?.transferFeeBasisPoints || 0,
          st.olderTransferFee?.transferFeeBasisPoints || 0,
        );
        if (bps > 0) return `token-2022 transfer fee ${bps} bps`;
        break;
      }
      case 'permanentDelegate':
        if (st.delegate) return 'token-2022 permanent delegate';
        break;
      case 'transferHook':
        if (st.programId) return 'token-2022 transfer hook';
        break;
      case 'nonTransferable':
        return 'token-2022 non-transferable';
      case 'defaultAccountState':
        if (st.accountState === 'frozen') return 'token-2022 frozen by default';
        break;
      case 'pausableConfig':
        if (st.authority) return 'token-2022 pausable';
        break;
      default:
    }
  }
  return null;
}

/**
 * Share of supply held by the 10 biggest wallets once pool vaults and burned
 * tokens are taken out. `largest` is getTokenLargestAccounts, `owners` maps
 * each of those accounts to its wallet.
 */
export function top10Share({ largest, owners, supply, pairs }) {
  const supplyN = Number(BigInt(supply));
  if (!(supplyN > 0)) return null;
  const pairAddrs = new Set(pairs.map((p) => p.pairAddress));
  const reserves = pairs.map((p) => Number(p.liquidity?.base || 0)).filter((x) => x > 0);
  const isPool = (acct) => {
    const owner = owners.get(acct.address);
    if (owner && (pairAddrs.has(owner) || POOL_AUTHORITIES.has(owner))) return true;
    const ui = Number(acct.uiAmount ?? acct.uiAmountString ?? 0);
    return reserves.some((r) => Math.abs(ui - r) / r < 0.01);
  };
  const holders = largest.filter((a) => owners.get(a.address) !== INCINERATOR && !isPool(a));
  const top = holders.slice(0, 10).reduce((sum, a) => sum + Number(BigInt(a.amount)), 0);
  return (top / supplyN) * 100;
}

/**
 * Run the Scanner on one coin. `entry` is DexScreener's { best, pairs } for it.
 * Returns { pass, reason, permanent, source?, data }.
 */
export async function scanCoin({ mint, entry, ticketUsd }, ctx) {
  const { sources, settings: s, cache, holdersSource } = ctx;
  const now = ctx.now ? ctx.now() : Date.now();
  const data = { mint, dev: 'unknown', bundles: 'unknown' };
  const kill = (reason, extra = {}) => ({ pass: false, reason, permanent: false, data, ...extra });

  // 1. CHAIN. The feed is Solana-only, but a pair can still say otherwise.
  if (!entry?.best) return kill('no pair on DexScreener yet');
  if (entry.best.chainId !== 'solana') return kill('not solana', { permanent: true });
  data.symbol = entry.best.baseToken?.address === mint ? entry.best.baseToken?.symbol : entry.best.quoteToken?.symbol;
  data.liqUsd = entry.best.liquidity?.usd || 0;
  data.priceUsd = Number(entry.best.priceUsd) || null;

  // 2. LIQUIDITY
  const liq = checkLiquidity(entry.best, s);
  if (liq) return kill(liq);

  // 3. MINT. Revoked authorities cannot come back, so a pass is cached for the night.
  let info = cache.mint.get(mint);
  if (!info) {
    try {
      info = await sources.rpc.getMint(mint);
    } catch (err) {
      return kill(`error: ${err.message}`, { source: 'rpc' });
    }
    if (!info) return kill('not a token mint', { permanent: true });
    cache.mint.set(mint, info);
  }
  data.decimals = info.decimals;
  const mintKill = checkMint(info);
  if (mintKill) return kill(mintKill, { permanent: true });

  // 4. HOLDERS
  const cached = cache.holders.get(mint);
  let top10 = cached && now - cached.at < s.HOLDERS_CACHE_MIN * 60_000 ? cached.pct : undefined;
  if (top10 === undefined) {
    try {
      if (holdersSource === 'rpc') {
        const largest = await sources.rpc.largestAccounts(mint);
        const owners = await sources.rpc.owners(largest.map((a) => a.address));
        top10 = top10Share({ largest, owners, supply: info.supply, pairs: entry.pairs });
      } else {
        top10 = (await sources.gecko.holders(mint)).top10Pct;
      }
    } catch (err) {
      return kill(`error: ${err.message}`, { source: err.source || holdersSource });
    }
    cache.holders.set(mint, { pct: top10, at: now });
  }
  if (top10 == null) return kill('top10 unknown');
  data.top10Pct = top10;
  if (top10 > s.MAX_TOP10_PCT) return kill(`top10 ${top10.toFixed(1)}% > ${s.MAX_TOP10_PCT}%`);

  // 5. DEV and 6. BUNDLES: no free source reports them, so they stay "unknown"
  // and are never guessed. The article allows the same.

  // 7. SELL CHECK. If there is no route out at the ticket size, it is not bought.
  if (!data.priceUsd) return kill('no price');
  const tokensRaw = BigInt(Math.max(1, Math.floor((ticketUsd / data.priceUsd) * 10 ** info.decimals)));
  let q;
  try {
    q = await sources.jupiter.quote(mint, USDC_MINT, String(tokensRaw), s.SLIPPAGE_BPS);
  } catch (err) {
    return kill(`error: ${err.message}`, { source: 'jupiter' });
  }
  if (!q) return kill('sell sim failed');
  data.sellRoute = q.route;
  return { pass: true, reason: 'scanner pass', permanent: false, data };
}

import { floorCents, cents, venueFee } from '../fees.js';
import { USDC_MINT } from '../sources.js';

/**
 * EXECUTOR. Sizes and fills. Never picks a coin, never reconsiders.
 * Paper only: there is no wallet and nothing is ever sent.
 */

/** Ticket = POSITION_PCT of the free stack, rounded down, capped at MAX_LIQ_SHARE of the pool. */
export function sizeTicket({ freeStack, liqUsd }, s) {
  const byStack = floorCents((freeStack * s.POSITION_PCT) / 100);
  const byPool = liqUsd > 0 ? floorCents((liqUsd * s.MAX_LIQ_SHARE) / 100) : 0;
  const ticket = Math.min(byStack, byPool);
  return { ticket, cappedByPool: byPool < byStack };
}

const toRaw = (usd) => String(Math.floor(usd * 1e6)); // USDC has 6 decimals

/**
 * Paper buy. The ticket is everything that leaves the stack: the venue fee and
 * the network fee come out of it and the rest is swapped at a real Jupiter
 * quote for that exact size, which already prices in the pool's depth and fees.
 * Then EXTRA_SLIPPAGE_BPS is taken off, for the second or two a real order
 * spends in flight.
 *
 * Size impact is measured against a $1 quote taken at the same moment, so the
 * pool's flat fee does not count as impact. Over SLIPPAGE_BPS, no fill.
 */
export async function paperBuy({ jupiter, mint, decimals, ticket }, s) {
  const venue = venueFee(ticket, s.FEE_BANDS);
  const swapUsd = cents(ticket - venue - s.NETWORK_FEE_USD);
  if (swapUsd <= 0) return { filled: false, reason: `ticket $${ticket} does not cover fees` };

  const ref = await jupiter.quote(USDC_MINT, mint, toRaw(1), s.SLIPPAGE_BPS);
  const q = await jupiter.quote(USDC_MINT, mint, toRaw(swapUsd), s.SLIPPAGE_BPS);
  if (!ref || !q) return { filled: false, reason: 'no route' };

  const perUsdRef = Number(ref.outAmount) / 1;
  const perUsd = Number(q.outAmount) / swapUsd;
  const impactBps = Math.max(0, Math.round((1 - perUsd / perUsdRef) * 10_000));
  if (impactBps > s.SLIPPAGE_BPS) return { filled: false, reason: `impact ${impactBps} bps > ${s.SLIPPAGE_BPS}` };

  const tokensRaw = BigInt(q.outAmount) * BigInt(10_000 - s.EXTRA_SLIPPAGE_BPS) / 10_000n;
  const tokens = Number(tokensRaw) / 10 ** decimals;
  return {
    filled: true,
    ticket,
    buyFee: cents(venue + s.NETWORK_FEE_USD),
    swapUsd,
    tokensRaw: String(tokensRaw),
    fillPrice: swapUsd / tokens,
    impactBps,
    route: q.route,
  };
}

/**
 * Paper sell of the whole position at a real Jupiter quote, less the same
 * extra slippage and the venue and network fees. No route means nothing can be
 * sold right now; the caller decides how long to keep trying.
 */
export async function paperSell({ jupiter, mint, decimals, tokensRaw }, s) {
  const q = await jupiter.quote(mint, USDC_MINT, tokensRaw, s.SLIPPAGE_BPS);
  if (!q) return { sold: false, reason: 'no route' };
  const grossUsd = (Number(q.outAmount) / 1e6) * (1 - s.EXTRA_SLIPPAGE_BPS / 10_000);
  const sellFee = cents(venueFee(grossUsd, s.FEE_BANDS) + s.NETWORK_FEE_USD);
  const proceeds = Math.max(0, cents(grossUsd - sellFee));
  const tokens = Number(BigInt(tokensRaw)) / 10 ** decimals;
  return { sold: true, grossUsd: cents(grossUsd), sellFee, proceeds, exitPrice: tokens > 0 ? grossUsd / tokens : 0 };
}

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { USDC_MINT } from '../src/sources.js';

const here = dirname(fileURLToPath(import.meta.url));

/** The shipped settings.json, fresh each call so a test can change it freely. */
export const settings = () => JSON.parse(readFileSync(join(here, '..', 'settings.json'), 'utf8'));

/** A DexScreener pair that passes every Analyst part, with overrides. */
export function pair(over = {}) {
  return {
    chainId: 'solana',
    pairAddress: 'PAIR',
    baseToken: { address: 'MINT', symbol: 'GOOD' },
    quoteToken: { address: 'So11111111111111111111111111111111111111112', symbol: 'SOL' },
    priceUsd: '0.001',
    txns: { h1: { buys: 300, sells: 100 }, m5: { buys: 20, sells: 5 } },
    volume: { h1: 100_000 },
    liquidity: { usd: 50_000, base: 1000 },
    priceChange: { m5: 5, h1: 40 },
    marketCap: 500_000,
    pairCreatedAt: 0,
    ...over,
  };
}

/**
 * Jupiter that quotes at `price()` (USD per token), less a pool fee, with
 * optional size impact. Tokens have 6 decimals.
 */
export function fakeJupiter({ price, poolFeeBps = 0, impactPerUsd = 0, noRoute = false, fail = null }) {
  return {
    calls: 0,
    async quote(input, output, amount) {
      this.calls++;
      if (fail?.()) throw Object.assign(new Error('jupiter: HTTP 500'), { source: 'jupiter' });
      if (noRoute) return null;
      const keep = 1 - poolFeeBps / 10_000;
      if (input === USDC_MINT) {
        const usd = Number(amount) / 1e6;
        const impact = Math.min(0.9, impactPerUsd * usd);
        return { outAmount: String(Math.floor((usd / price()) * 1e6 * keep * (1 - impact))), route: 'Fake' };
      }
      const tokens = Number(amount) / 1e6;
      return { outAmount: String(Math.floor(tokens * price() * 1e6 * keep)), route: 'Fake' };
    },
  };
}

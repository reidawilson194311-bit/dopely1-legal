/**
 * ANALYST. Scores entry quality from 0 to 100 on the article's five fixed parts.
 * Never buys, never sizes. Pure: give it a DexScreener pair and the Scanner's
 * top-10 share and it gives back the same score every time.
 */

export const PART_MAX = { flow: 25, turnover: 20, move: 20, spread: 20, window: 15 };

export function scoreCoin({ pair, top10Pct, ageMin }, settings) {
  const h1 = pair?.txns?.h1 || {};
  const m5 = pair?.txns?.m5 || {};
  const buys = h1.buys || 0;
  const sells = h1.sells || 0;

  // FLOW (25): buys/sells over the last hour. More sells than buys in the last
  // five minutes caps it, because the hour's ratio is already stale.
  const ratio = sells > 0 ? buys / sells : buys > 0 ? Infinity : 0;
  let flow = ratio >= 1.5 ? 25 : ratio >= 1.2 ? 15 : ratio >= 1.0 ? 8 : 0;
  if ((m5.sells || 0) > (m5.buys || 0)) flow = Math.min(flow, 8);

  // TURNOVER (20): hourly volume over liquidity. Too little is a dead pool, too
  // much is a pool being churned by a few wallets.
  const liq = pair?.liquidity?.usd || 0;
  const vol = pair?.volume?.h1 || 0;
  const turn = liq > 0 ? vol / liq : 0;
  const turnover = turn > 10 ? 0 : turn > 5 ? 10 : turn >= 0.5 ? 20 : 5;

  // MOVE (20): the last five minutes. Up a little is good, up a lot is chasing,
  // and a coin that already did +300% in the hour scores nothing here.
  const m5c = num(pair?.priceChange?.m5);
  const h1c = num(pair?.priceChange?.h1);
  let move = m5c == null ? 0 : m5c > 25 ? 5 : m5c >= 2 ? 20 : m5c >= 0 ? 10 : 0;
  if (h1c != null && h1c > 300) move = 0;

  // SPREAD (20): how much the ten biggest holders own.
  const spread = top10Pct == null ? 0 : top10Pct <= 12 ? 20 : top10Pct <= 16 ? 12 : top10Pct <= 20 ? 5 : 0;

  // WINDOW (15): old enough to have survived, young enough to still move.
  const mcap = num(pair?.marketCap) ?? num(pair?.fdv);
  const ageOk = ageMin != null && ageMin >= 20 && ageMin <= 360;
  const capOk = mcap != null && mcap >= 100_000 && mcap <= 1_500_000;
  const window = ageOk && capOk ? 15 : ageOk || capOk ? 7 : 0;

  const parts = { flow, turnover, move, spread, window };
  const score = flow + turnover + move + spread + window;
  const pass = score >= settings.ANALYST_PASS;

  const inputs = {
    flow: `h1 buys/sells ${fmtRatio(ratio)}${(m5.sells || 0) > (m5.buys || 0) ? ', m5 sells > buys' : ''}`,
    turnover: `vol/liq ${turn.toFixed(2)}`,
    move: `m5 ${fmtPct(m5c)}${h1c != null && h1c > 300 ? `, h1 ${fmtPct(h1c)}` : ''}`,
    spread: top10Pct == null ? 'top10 unknown' : `top10 ${top10Pct.toFixed(1)}%`,
    window: `age ${ageMin == null ? '?' : Math.round(ageMin)}m, mcap ${mcap == null ? '?' : `$${Math.round(mcap / 1000)}K`}`,
  };
  const weakest = Object.keys(parts).reduce((a, b) =>
    PART_MAX[b] - parts[b] > PART_MAX[a] - parts[a] ? b : a,
  );
  const weakestText = `${weakest} ${parts[weakest]}/${PART_MAX[weakest]} (${inputs[weakest]})`;

  return {
    score,
    parts,
    inputs,
    pass,
    weakest,
    reason: pass ? `score ${score} >= ${settings.ANALYST_PASS}` : `score ${score} < ${settings.ANALYST_PASS} · ${weakestText}`,
  };
}

function num(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
const fmtRatio = (r) => (r === Infinity ? 'all buys' : r.toFixed(2));
const fmtPct = (p) => (p == null ? '?' : `${p >= 0 ? '+' : ''}${p}%`);

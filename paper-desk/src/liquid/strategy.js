/**
 * The four seats for liquid markets (major crypto, US stocks), as pure
 * functions. Same shape as the memecoin desk: the Scanner cuts, the Analyst
 * scores 0-100 on five fixed parts, Risk exits on a stop or a trail. There is
 * nothing to rug here, so the Scanner checks data, price, volume and spread
 * instead of mints and holders.
 *
 * Bars are 5-minute candles, oldest first: { t, o, h, l, c, v }.
 */

export const PART_MAX = { flow: 25, turnover: 20, move: 20, trend: 20, spread: 15 };

/** Exponential moving average of closes; returns one value per bar. */
export function ema(values, period) {
  const k = 2 / (period + 1);
  const out = [];
  let prev = values[0];
  for (const v of values) {
    prev = out.length ? v * k + prev * (1 - k) : v;
    out.push(prev);
  }
  return out;
}

export const spreadBps = (q) => (q && q.bid > 0 && q.ask > 0 ? ((q.ask - q.bid) / ((q.ask + q.bid) / 2)) * 10_000 : null);
const dollarVolume = (bars) => bars.reduce((a, b) => a + b.v * b.c, 0);
const pct = (a, b) => (b > 0 ? (a / b - 1) * 100 : 0);
export const usdShort = (v) => (v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : v >= 1000 ? `$${Math.round(v / 1000)}K` : `$${Math.round(v)}`);

/**
 * SCANNER. First failure kills, with its reason. All kills here are
 * transient: the symbol is looked at again on the next scan.
 */
export function scanSymbol({ bars, quote, now }, s) {
  if (!bars || bars.length < 27) return `not enough bars (${bars?.length || 0} of 27)`;
  const last = bars[bars.length - 1];
  if (now - last.t > s.MAX_BAR_AGE_MIN * 60_000) return `bars stale (${Math.round((now - last.t) / 60_000)}m old)`;
  if (last.c < s.MIN_PRICE) return `price $${last.c} < $${s.MIN_PRICE}`;
  const hourUsd = dollarVolume(bars.slice(-12));
  if (hourUsd < s.MIN_HOUR_USD) return `volume ${usdShort(hourUsd)}/h < ${usdShort(s.MIN_HOUR_USD)}/h`;
  const spread = spreadBps(quote);
  if (spread == null) return 'no quote';
  if (spread > s.MAX_SPREAD_BPS) return `spread ${spread.toFixed(1)} bps > ${s.MAX_SPREAD_BPS}`;
  return null;
}

/** ANALYST. Five parts, 0-100, pass at ANALYST_PASS. Never buys. */
export function scoreSymbol({ bars, quote }, s) {
  const hour = bars.slice(-12);
  const prevHour = bars.slice(-24, -12);

  // FLOW (25): volume on up bars against volume on down bars in the last hour.
  const up = hour.filter((b) => b.c > b.o).reduce((a, b) => a + b.v, 0);
  const down = hour.filter((b) => b.c < b.o).reduce((a, b) => a + b.v, 0);
  const ratio = down > 0 ? up / down : up > 0 ? Infinity : 0;
  let flow = ratio >= 1.5 ? 25 : ratio >= 1.2 ? 15 : ratio >= 1.0 ? 8 : 0;
  const lastBar = bars[bars.length - 1];
  if (lastBar.c < lastBar.o) flow = Math.min(flow, 8);

  // TURNOVER (20): this hour's volume against the hour before. A pick-up is
  // good; four times over is a news spike that is usually already priced.
  const vNow = hour.reduce((a, b) => a + b.v, 0);
  const vPrev = prevHour.reduce((a, b) => a + b.v, 0);
  const accel = vPrev > 0 ? vNow / vPrev : 0;
  const turnover = accel > 4 ? 5 : accel >= 1.3 ? 20 : accel >= 1.0 ? 10 : 0;

  // MOVE (20): the last 15 minutes. Up a little is good, up a lot is chasing,
  // and a big hour already scores nothing.
  const close = lastBar.c;
  const m15 = pct(close, bars[bars.length - 4].c);
  const h1 = pct(close, bars[bars.length - 13].c);
  let move = m15 > s.MOVE_MAX_PCT ? 5 : m15 >= s.MOVE_MIN_PCT ? 20 : m15 >= 0 ? 10 : 0;
  if (h1 > s.MOVE_H1_MAX_PCT) move = 0;

  // TREND (20): above the 1-hour average, and that average rising.
  const e = ema(bars.map((b) => b.c), 12);
  const above = close > e[e.length - 1];
  const rising = e[e.length - 1] > e[e.length - 4];
  const trend = above && rising ? 20 : above || rising ? 10 : 0;

  // SPREAD (15): the cost of getting in and out right now.
  const sp = spreadBps(quote);
  const spread = sp == null ? 0 : sp <= s.SPREAD_TIGHT_BPS ? 15 : sp <= s.SPREAD_TIGHT_BPS * 2 ? 8 : 0;

  const parts = { flow, turnover, move, trend, spread };
  const score = flow + turnover + move + trend + spread;
  const pass = score >= s.ANALYST_PASS;
  const inputs = {
    flow: `up/down volume ${ratio === Infinity ? 'all up' : ratio.toFixed(2)}${lastBar.c < lastBar.o ? ', last bar down' : ''}`,
    turnover: `volume vs hour before ${accel.toFixed(2)}x`,
    move: `15m ${m15 >= 0 ? '+' : ''}${m15.toFixed(2)}%, 1h ${h1 >= 0 ? '+' : ''}${h1.toFixed(2)}%`,
    trend: `${above ? 'above' : 'below'} 1h average, ${rising ? 'rising' : 'falling'}`,
    spread: sp == null ? 'no quote' : `${sp.toFixed(1)} bps`,
  };
  const weakest = Object.keys(parts).reduce((a, b) => (PART_MAX[b] - parts[b] > PART_MAX[a] - parts[a] ? b : a));
  return {
    score,
    parts,
    inputs,
    pass,
    weakest,
    hourUsd: dollarVolume(hour),
    reason: pass
      ? `score ${score} >= ${s.ANALYST_PASS}`
      : `score ${score} < ${s.ANALYST_PASS} · ${weakest} ${parts[weakest]}/${PART_MAX[weakest]} (${inputs[weakest]})`,
  };
}

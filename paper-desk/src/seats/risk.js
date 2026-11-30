/**
 * RISK. Decides every exit. Nobody overrules it.
 *
 * decideExit is pure so the same rule drives the live loop, the tests and the
 * tuning replay. The stop is measured from the fill price, which already
 * includes the pool's own fees, so a coin starts a little way toward its stop
 * the moment it is bought. That is what a real fill does too.
 */
export function decideExit({ fill, peak }, price, settings) {
  const newPeak = Math.max(peak, price);
  // A hair of tolerance, so a price exactly on the level counts despite float rounding.
  const onOrUnder = (level) => price <= level * (1 + 1e-9);
  if (onOrUnder(fill * (1 + settings.STOP_PCT / 100))) return { action: 'stop', peak: newPeak };
  // The trail only arms once the coin has traded above the fill.
  if (newPeak > fill && onOrUnder(newPeak * (1 - settings.TRAIL_PCT / 100))) {
    return { action: 'trail', peak: newPeak };
  }
  return { action: 'hold', peak: newPeak };
}

/**
 * Walk a recorded price path with different settings and say where the rule
 * would have exited. Used by `tune`. It knows prices, not fills, so it answers
 * "at what price", and the caller has to say how the real exit compared.
 */
export function replayExit(ticks, fill, settings) {
  let peak = fill;
  for (const t of ticks) {
    const d = decideExit({ fill, peak }, t.price, settings);
    peak = d.peak;
    if (d.action !== 'hold') return { action: d.action, price: t.price, at: t.at };
  }
  return null;
}

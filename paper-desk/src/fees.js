/** Round to the cent, the way a venue bills. */
export const cents = (x) => Math.round(x * 100) / 100;

/** Round down to the cent. The small epsilon stops 1496.0000001 style float noise eating a cent. */
export const floorCents = (x) => Math.floor(x * 100 + 1e-6) / 100;

/**
 * The venue's fee for one side of a trade (a buy or a sell) of `usd`.
 *
 * Bands come from settings.FEE_BANDS. The defaults are the article's terminal:
 * $0.10 under $5, 2% to $47.50, flat $0.95 to $190, 0.5% above. The article's
 * own trade log never charged these, which is the main reason its numbers look
 * the way they do. Here every paper fill pays them.
 */
export function venueFee(usd, bands) {
  if (!(usd > 0)) return 0;
  for (const band of bands) {
    if (band.below == null || usd < band.below) {
      return cents(band.flatUsd != null ? band.flatUsd : (usd * band.pct) / 100);
    }
  }
  return 0;
}

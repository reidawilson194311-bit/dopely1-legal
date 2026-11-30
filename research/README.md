# Research desk: leaderboard

Latest run 2026-11-30 05:07 UTC · 90 variants tried · nothing here trades.

**Gates** (PASS or fail): a strategy passes only if it clears every one. It must be profitable after costs on data it never saw (walk-forward), up in most windows, have a deflated Sharpe that rules out luck given every variant tried, a low probability of overfitting, still make money at double costs, and have enough trades. Only a PASS moves on to paper trading.

**Vs just holding** (crypto: BTC buy and hold · etf: SPY buy and hold · crypto-5m: BTC buy and hold): *validated* beat it on growth AND Sharpe in the training and the unseen years; *trade-off* beat it on one of the two in the unseen years, usually the same growth with a smaller crash; *no edge* beat it on neither.

| Gates | Vs holding | Strategy | Market | Return/yr, unseen | Sharpe | Worst drawdown | Worst year | Holding: return / Sharpe / drawdown | Deflated Sharpe | Overfit prob. | Trades | Gates passed |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| fail | no edge | trend-average | crypto | +18.1% | 0.63 | -60% | 2022 -38% | +41.6% / 0.88 / -77% | 0.09 | 0.12 | 747 | 4/6 |
| fail | no edge | trend-breakout | crypto | +25.6% | 0.85 | -45% | 2022 -21% | +41.6% / 0.88 / -77% | 0.24 | 0.82 | 391 | 4/6 |
| fail | no edge | momentum-rotation | crypto | +22.2% | 0.66 | -79% | 2026* -66% | +41.6% / 0.88 / -77% | 0.11 | 0.58 | 55 | 3/6 |
| fail | no edge | mean-reversion | crypto | +1.4% | 0.17 | -16% | 2023 -4% | +41.6% / 0.88 / -77% | 0.00 | 0.09 | 261 | 2/6 |
| fail | no edge | Golden cross on BTC-USD *(as published)* | crypto | +22.5% | 0.66 | -66% | 2025 -30% | +41.6% / 0.88 / -77% | 0.12 | n/a | 9 | 3/6 |
| fail | no edge | Turtle System 2 (55-day in, 20-day out) *(as published)* | crypto | +26.6% | 0.79 | -58% | 2022 -30% | +41.6% / 0.88 / -77% | 0.20 | n/a | 364 | 4/6 |
| fail | no edge | trend-average | etf | +2.8% | 0.41 | -12% | 2022 -8% | +13.4% / 0.76 / -34% | 0.52 | 0.35 | 1164 | 4/6 |
| fail | no edge | trend-breakout | etf | +2.1% | 0.45 | -10% | 2022 -8% | +13.4% / 0.76 / -34% | 0.58 | 0.30 | 903 | 4/6 |
| fail | no edge | momentum-rotation | etf | +9.1% | 0.53 | -31% | 2018 -7% | +13.4% / 0.76 / -34% | 0.66 | 0.16 | 78 | 5/6 |
| fail | no edge | mean-reversion | etf | +1.6% | 0.39 | -9% | 2018 -4% | +13.4% / 0.76 / -34% | 0.50 | 0.50 | 1547 | 4/6 |
| fail | no edge | Faber 10-month timing, 5 asset classes *(as published)* | etf | +3.8% | 0.53 | -16% | 2022 -6% | +13.4% / 0.76 / -34% | 0.66 | n/a | 45 | 5/6 |
| fail | no edge | Antonacci dual momentum (GEM) *(as published)* | etf | +6.6% | 0.46 | -34% | 2022 -19% | +13.4% / 0.76 / -34% | 0.58 | n/a | 17 | 3/6 |
| fail | no edge | Connors RSI(2) on SPY *(as published)* | etf | +2.2% | 0.36 | -15% | 2018 -9% | +13.4% / 0.76 / -34% | 0.47 | n/a | 81 | 4/6 |
| fail | no edge | Golden cross on SPY *(as published)* | etf | +8.3% | 0.58 | -34% | 2022 -9% | +13.4% / 0.76 / -34% | 0.71 | n/a | 4 | 4/6 |
| fail | no edge | Turtle System 2 (55-day in, 20-day out) *(as published)* | etf | +2.4% | 0.46 | -7% | 2022 -5% | +13.4% / 0.76 / -34% | 0.58 | n/a | 498 | 4/6 |
| fail | no edge | crypto-desk-rules | crypto-5m | -95.4% in 151d | -51.93 | -95% | 2026* -95% | -6.0% / 0.04 / -32% | 0.00 | 0.02 | 3355 | 2/6 |

*as published*: run exactly as its author wrote it, untuned. \* the worst year is a part year.

The live crypto desk's own settings, on 241 days of 5-minute bars: 3877 trades, -97.2% over the period, worst drawdown -97.2%.

Full reports for every run are in `runs/`.

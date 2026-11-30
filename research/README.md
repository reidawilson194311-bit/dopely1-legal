# Research desk: leaderboard

Latest run 2026-11-30 05:35 UTC · 96 variants tried · nothing here trades.

**Gates** (PASS or fail): a strategy passes only if it clears every one. It must be profitable after costs on data it never saw (walk-forward), up in most windows, have a deflated Sharpe that rules out luck given every variant tried, a low probability of overfitting, still make money at double costs, and have enough trades. Only a PASS moves on to paper trading.

**Vs just holding** (multi-asset: 60% SPY / 40% IEF, rebalanced monthly · etf: SPY buy and hold · crypto: BTC buy and hold · crypto-5m: BTC buy and hold): *validated* beat it on growth AND Sharpe in the training and the unseen years; *trade-off* beat it on one of the two in the unseen years, usually the same growth with a smaller crash; *no edge* beat it on neither.

**Evidence** is the strength of outside research for each kind of strategy (strong, mixed, weak, contradicted), and the table is sorted by it. Evidence-backed designs are paper-traded even before they pass, because 10 years of data cannot confirm a modest edge (see *years needed*); real money needs a PASS.

| Evidence | Gates | Vs holding | Strategy | Market | Return/yr, unseen | Sharpe | Worst drawdown | Worst year | Holding: return / Sharpe / drawdown | Deflated Sharpe | Overfit prob. | Trades | Turnover/mo | Years needed | Gates passed |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **strong** | fail | no edge | Blend: diversified trend + cross-asset momentum + SPY, equal risk *(as published)* | multi-asset | +4.0% | 0.62 | -11% | 2018 -6% | +8.7% / 0.80 / -21% | 0.20 | n/a | 1548 | 65% | 12y | 5/7 |
| **strong** | fail | no edge | Diversified trend following, long/short, 10% vol target *(as published)* | multi-asset | -1.0% | -0.16 | -22% | 2023 -10% | +8.7% / 0.80 / -21% | 0.00 | n/a | 1476 | 98% | – | 2/7 |
| **strong** | fail | no edge | diversified-trend | multi-asset | +0.3% | 0.07 | -23% | 2023 -10% | +8.7% / 0.80 / -21% | 0.01 | 0.31 | 720 | 71% | 764y | 2/7 |
| mixed | fail | no edge | momentum-rotation | etf | +9.1% | 0.53 | -31% | 2018 -7% | +13.4% / 0.76 / -34% | 0.66 | 0.16 | 78 | 37% | 16y | 6/7 |
| mixed | fail | no edge | Faber 10-month timing, 5 asset classes *(as published)* | etf | +3.8% | 0.53 | -16% | 2022 -6% | +13.4% / 0.76 / -34% | 0.65 | n/a | 45 | 9% | 16y | 6/7 |
| mixed | fail | **trade-off** | trend-breakout | crypto | +27.5% | 0.88 | -45% | 2022 -20% | +41.6% / 0.88 / -77% | 0.27 | 0.88 | 390 | 40% | 7y | 5/7 |
| mixed | fail | no edge | Turtle System 2 (55-day in, 20-day out) *(as published)* | crypto | +26.4% | 0.80 | -53% | 2022 -29% | +41.6% / 0.88 / -77% | 0.20 | n/a | 245 | 29% | 8y | 5/7 |
| mixed | fail | no edge | trend-breakout | etf | +2.1% | 0.45 | -10% | 2022 -8% | +13.4% / 0.76 / -34% | 0.57 | 0.30 | 903 | 43% | 21y | 5/7 |
| mixed | fail | no edge | Turtle System 2 (55-day in, 20-day out) *(as published)* | etf | +2.4% | 0.46 | -7% | 2022 -5% | +13.4% / 0.76 / -34% | 0.58 | n/a | 498 | 25% | 20y | 5/7 |
| mixed | fail | no edge | trend-average | crypto | +18.5% | 0.63 | -60% | 2022 -39% | +41.6% / 0.88 / -77% | 0.09 | 0.11 | 746 | 72% | 11y | 4/7 |
| mixed | fail | no edge | momentum-rotation | crypto | +23.9% | 0.68 | -82% | 2026* -66% | +41.6% / 0.88 / -77% | 0.12 | 0.56 | 58 | 38% | 10y | 4/7 |
| mixed | fail | no edge | trend-average | etf | +2.8% | 0.41 | -12% | 2022 -8% | +13.4% / 0.76 / -34% | 0.52 | 0.35 | 1164 | 57% | 25y | 4/7 |
| mixed | fail | no edge | Antonacci dual momentum (GEM) *(as published)* | etf | +6.6% | 0.46 | -34% | 2022 -19% | +13.4% / 0.76 / -34% | 0.58 | n/a | 17 | 16% | 20y | 4/7 |
| weak | fail | no edge | Golden cross on SPY *(as published)* | etf | +8.3% | 0.58 | -34% | 2022 -9% | +13.4% / 0.76 / -34% | 0.71 | n/a | 4 | 4% | 13y | 5/7 |
| weak | fail | no edge | Golden cross on BTC-USD *(as published)* | crypto | +22.5% | 0.66 | -66% | 2025 -30% | +41.6% / 0.88 / -77% | 0.11 | n/a | 9 | 9% | 11y | 4/7 |
| weak | fail | no edge | mean-reversion | etf | +1.6% | 0.39 | -9% | 2018 -4% | +13.4% / 0.76 / -34% | 0.50 | 0.50 | 1547 | 74% | 27y | 4/7 |
| weak | fail | no edge | Connors RSI(2) on SPY *(as published)* | etf | +2.2% | 0.36 | -15% | 2018 -9% | +13.4% / 0.76 / -34% | 0.46 | n/a | 81 | 76% | 32y | 4/7 |
| weak | fail | no edge | mean-reversion | crypto | +1.4% | 0.17 | -16% | 2019 -4% | +41.6% / 0.88 / -77% | 0.00 | 0.09 | 257 | 30% | 130y | 3/7 |
| contradicted | fail | no edge | crypto-desk-rules | crypto-5m | -95.5% in 151d | -51.36 | -96% | 2026* -96% | -6.0% / 0.04 / -32% | 0.00 | 0.01 | 3370 | 4978% | – | 2/7 |

*as published*: run exactly as its author wrote it, untuned. \* the worst year is a part year.

The live crypto desk's own settings, on 241 days of 5-minute bars: 3887 trades, -97.2% over the period, worst drawdown -97.2%.

Full reports for every run are in `runs/`.

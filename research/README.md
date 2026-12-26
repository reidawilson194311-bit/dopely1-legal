# Research desk: leaderboard

Latest run 2026-12-26 17:38 UTC · 101 variants tried · nothing here trades.

**Gates** (PASS or fail): a strategy passes only if it clears every one. It must be profitable after costs on data it never saw (walk-forward), up in most windows, have a deflated Sharpe that rules out luck given every variant tried, a low probability of overfitting, still make money at double costs, and have enough trades. Only a PASS moves on to paper trading.

**Vs just holding** (multi-asset: 60% SPY / 40% IEF, rebalanced monthly · etf: SPY buy and hold · crypto: BTC buy and hold · crypto-5m: BTC buy and hold): *validated* beat it on growth AND Sharpe in the training and the unseen years; *trade-off* beat it on one of the two in the unseen years, usually the same growth with a smaller crash; *no edge* beat it on neither.

**Evidence** is the strength of outside research for each kind of strategy (strong, mixed, weak, contradicted), and the table is sorted by it. Evidence-backed designs are paper-traded even before they pass, because 10 years of data cannot confirm a modest edge (see *years needed*); real money needs a PASS.

| Evidence | Gates | Vs holding | Strategy | Market | Return/yr, unseen | Sharpe | Worst drawdown | Worst year | Holding: return / Sharpe / drawdown | Deflated Sharpe | Overfit prob. | Trades | Turnover/mo | Years needed | Gates passed |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **strong** | fail | no edge | Blend: diversified trend + cross-asset momentum + SPY, equal risk, monthly *(as published)* | multi-asset | +4.0% | 0.54 | -19% | 2018 -6% | +8.7% / 0.80 / -21% | 0.41 | n/a | 605 | 31% | 15y | 6/7 |
| **strong** | fail | no edge | Diversified trend following, long/short, 10% vol target *(as published)* | multi-asset | -0.7% | -0.10 | -18% | 2023 -4% | +8.7% / 0.80 / -21% | 0.02 | n/a | 684 | 43% | – | 3/7 |
| **strong** | fail | no edge | diversified-trend | multi-asset | -0.1% | 0.02 | -25% | 2023 -10% | +8.7% / 0.80 / -21% | 0.04 | 0.16 | 682 | 73% | 11297y | 2/7 |
| mixed | fail | no edge | momentum-rotation | etf | +10.9% | 0.61 | -28% | 2018 -7% | +13.6% / 0.77 / -34% | 0.74 | 0.18 | 77 | 33% | 12y | 6/7 |
| mixed | fail | no edge | trend-breakout-regime | etf | +2.3% | 0.55 | -7% | 2022 -5% | +13.6% / 0.77 / -34% | 0.68 | 0.07 | 977 | 44% | 15y | 6/7 |
| mixed | fail | no edge | Faber 10-month timing, 5 asset classes *(as published)* | etf | +3.9% | 0.53 | -16% | 2022 -6% | +13.6% / 0.77 / -34% | 0.66 | n/a | 45 | 9% | 15y | 6/7 |
| mixed | fail | **trade-off** | trend-breakout | crypto | +27.2% | 0.88 | -45% | 2022 -20% | +37.9% / 0.83 / -77% | 0.19 | 0.88 | 391 | 39% | 7y | 5/7 |
| mixed | fail | **trade-off** | trend-breakout-regime | crypto | +20.8% | 0.83 | -37% | 2022 -19% | +37.9% / 0.83 / -77% | 0.16 | 0.79 | 516 | 49% | 7y | 5/7 |
| mixed | fail | no edge | Turtle System 2 (55-day in, 20-day out) *(as published)* | crypto | +26.1% | 0.79 | -53% | 2022 -29% | +37.9% / 0.83 / -77% | 0.14 | n/a | 245 | 29% | 8y | 5/7 |
| mixed | fail | no edge | trend-breakout | etf | +2.0% | 0.43 | -10% | 2022 -8% | +13.6% / 0.77 / -34% | 0.55 | 0.18 | 903 | 42% | 22y | 5/7 |
| mixed | fail | no edge | Turtle System 2 (55-day in, 20-day out) *(as published)* | etf | +2.3% | 0.44 | -7% | 2022 -5% | +13.6% / 0.77 / -34% | 0.55 | n/a | 500 | 25% | 22y | 5/7 |
| mixed | fail | no edge | trend-average | crypto | +18.3% | 0.63 | -60% | 2022 -39% | +37.9% / 0.83 / -77% | 0.06 | 0.10 | 745 | 71% | 12y | 4/7 |
| mixed | fail | no edge | momentum-rotation | crypto | +23.7% | 0.67 | -82% | 2026* -66% | +37.9% / 0.83 / -77% | 0.07 | 0.60 | 58 | 38% | 10y | 4/7 |
| mixed | fail | no edge | trend-average | etf | +2.7% | 0.39 | -12% | 2022 -8% | +13.6% / 0.77 / -34% | 0.49 | 0.42 | 1173 | 57% | 27y | 4/7 |
| mixed | fail | no edge | Antonacci dual momentum (GEM) *(as published)* | etf | +6.6% | 0.46 | -34% | 2022 -19% | +13.6% / 0.77 / -34% | 0.58 | n/a | 17 | 16% | 20y | 4/7 |
| weak | fail | no edge | Golden cross on SPY *(as published)* | etf | +8.5% | 0.59 | -34% | 2022 -9% | +13.6% / 0.77 / -34% | 0.72 | n/a | 4 | 4% | 13y | 5/7 |
| weak | fail | no edge | Golden cross on BTC-USD *(as published)* | crypto | +18.0% | 0.59 | -66% | 2026* -43% | +37.9% / 0.83 / -77% | 0.05 | n/a | 9 | 9% | 13y | 4/7 |
| weak | fail | no edge | mean-reversion | etf | +1.7% | 0.39 | -9% | 2018 -4% | +13.6% / 0.77 / -34% | 0.49 | 0.48 | 1616 | 76% | 27y | 4/7 |
| weak | fail | no edge | Connors RSI(2) on SPY *(as published)* | etf | +2.2% | 0.36 | -15% | 2018 -9% | +13.6% / 0.77 / -34% | 0.46 | n/a | 81 | 75% | 32y | 4/7 |
| weak | fail | no edge | mean-reversion | crypto | +1.4% | 0.17 | -16% | 2019 -4% | +37.9% / 0.83 / -77% | 0.00 | 0.09 | 257 | 29% | 131y | 3/7 |
| contradicted | fail | no edge | crypto-desk-rules | crypto-5m | -96.6% in 151d | -48.43 | -97% | 2026* -97% | -45.0% / -0.84 / -50% | 0.00 | 0.04 | 3695 | 5458% | – | 2/7 |

*as published*: run exactly as its author wrote it, untuned. \* the worst year is a part year.

The live crypto desk's own settings, on 241 days of 5-minute bars: 4029 trades, -97.5% over the period, worst drawdown -97.5%.

Full reports for every run are in `runs/`.

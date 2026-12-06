# Research desk: leaderboard

Latest run 2026-12-06 00:02 UTC · 101 variants tried · nothing here trades.

**Gates** (PASS or fail): a strategy passes only if it clears every one. It must be profitable after costs on data it never saw (walk-forward), up in most windows, have a deflated Sharpe that rules out luck given every variant tried, a low probability of overfitting, still make money at double costs, and have enough trades. Only a PASS moves on to paper trading.

**Vs just holding** (multi-asset: 60% SPY / 40% IEF, rebalanced monthly · etf: SPY buy and hold · crypto: BTC buy and hold · crypto-5m: BTC buy and hold): *validated* beat it on growth AND Sharpe in the training and the unseen years; *trade-off* beat it on one of the two in the unseen years, usually the same growth with a smaller crash; *no edge* beat it on neither.

**Evidence** is the strength of outside research for each kind of strategy (strong, mixed, weak, contradicted), and the table is sorted by it. Evidence-backed designs are paper-traded even before they pass, because 10 years of data cannot confirm a modest edge (see *years needed*); real money needs a PASS.

| Evidence | Gates | Vs holding | Strategy | Market | Return/yr, unseen | Sharpe | Worst drawdown | Worst year | Holding: return / Sharpe / drawdown | Deflated Sharpe | Overfit prob. | Trades | Turnover/mo | Years needed | Gates passed |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **strong** | fail | no edge | Blend: diversified trend + cross-asset momentum + SPY, equal risk, monthly *(as published)* | multi-asset | +4.0% | 0.54 | -19% | 2018 -6% | +8.6% / 0.79 / -21% | 0.39 | n/a | 620 | 31% | 15y | 6/7 |
| **strong** | fail | no edge | Diversified trend following, long/short, 10% vol target *(as published)* | multi-asset | -0.8% | -0.12 | -19% | 2023 -5% | +8.6% / 0.79 / -21% | 0.01 | n/a | 697 | 43% | – | 3/7 |
| **strong** | fail | no edge | diversified-trend | multi-asset | -0.0% | 0.03 | -25% | 2023 -10% | +8.6% / 0.79 / -21% | 0.04 | 0.32 | 681 | 73% | 3771y | 2/7 |
| mixed | fail | no edge | momentum-rotation | etf | +9.4% | 0.54 | -31% | 2018 -7% | +13.4% / 0.76 / -34% | 0.67 | 0.16 | 78 | 37% | 15y | 6/7 |
| mixed | fail | no edge | trend-breakout-regime | etf | +2.4% | 0.56 | -7% | 2022 -5% | +13.4% / 0.76 / -34% | 0.70 | 0.25 | 969 | 44% | 14y | 6/7 |
| mixed | fail | no edge | Faber 10-month timing, 5 asset classes *(as published)* | etf | +3.9% | 0.53 | -16% | 2022 -6% | +13.4% / 0.76 / -34% | 0.66 | n/a | 45 | 9% | 16y | 6/7 |
| mixed | fail | no edge | trend-breakout | crypto | +18.9% | 0.74 | -44% | 2022 -26% | +35.7% / 0.81 / -77% | 0.11 | 0.51 | 457 | 45% | 9y | 5/7 |
| mixed | fail | **trade-off** | trend-breakout-regime | crypto | +21.0% | 0.85 | -34% | 2022 -17% | +35.7% / 0.81 / -77% | 0.18 | 0.80 | 517 | 49% | 7y | 5/7 |
| mixed | fail | no edge | trend-breakout | etf | +2.1% | 0.45 | -10% | 2022 -8% | +13.4% / 0.76 / -34% | 0.58 | 0.30 | 903 | 42% | 21y | 5/7 |
| mixed | fail | no edge | Turtle System 2 (55-day in, 20-day out) *(as published)* | etf | +2.4% | 0.46 | -7% | 2022 -5% | +13.4% / 0.76 / -34% | 0.58 | n/a | 499 | 25% | 20y | 5/7 |
| mixed | fail | no edge | trend-average | crypto | +21.3% | 0.70 | -58% | 2022 -36% | +35.7% / 0.81 / -77% | 0.09 | 0.10 | 752 | 71% | 10y | 4/7 |
| mixed | fail | no edge | momentum-rotation | crypto | +16.9% | 0.60 | -82% | 2026* -67% | +35.7% / 0.81 / -77% | 0.05 | 0.74 | 61 | 41% | 12y | 4/7 |
| mixed | fail | no edge | Turtle System 2 (55-day in, 20-day out) *(as published)* | crypto | +18.0% | 0.63 | -68% | 2022 -40% | +35.7% / 0.81 / -77% | 0.06 | n/a | 670 | 69% | 12y | 4/7 |
| mixed | fail | no edge | trend-average | etf | +2.8% | 0.41 | -12% | 2022 -8% | +13.4% / 0.76 / -34% | 0.52 | 0.35 | 1167 | 57% | 25y | 4/7 |
| mixed | fail | no edge | Antonacci dual momentum (GEM) *(as published)* | etf | +6.7% | 0.46 | -34% | 2022 -19% | +13.4% / 0.76 / -34% | 0.59 | n/a | 17 | 16% | 20y | 4/7 |
| weak | fail | no edge | Golden cross on SPY *(as published)* | etf | +8.3% | 0.58 | -34% | 2022 -9% | +13.4% / 0.76 / -34% | 0.71 | n/a | 4 | 4% | 13y | 5/7 |
| weak | fail | no edge | Golden cross on BTC-USD *(as published)* | crypto | +18.2% | 0.59 | -66% | 2026* -43% | +35.7% / 0.81 / -77% | 0.05 | n/a | 9 | 9% | 13y | 4/7 |
| weak | fail | no edge | mean-reversion | etf | +1.6% | 0.39 | -9% | 2018 -4% | +13.4% / 0.76 / -34% | 0.50 | 0.46 | 1547 | 73% | 27y | 4/7 |
| weak | fail | no edge | Connors RSI(2) on SPY *(as published)* | etf | +2.2% | 0.36 | -15% | 2018 -9% | +13.4% / 0.76 / -34% | 0.46 | n/a | 81 | 76% | 32y | 4/7 |
| weak | fail | no edge | mean-reversion | crypto | +1.3% | 0.17 | -16% | 2023 -4% | +35.7% / 0.81 / -77% | 0.00 | 0.14 | 264 | 30% | 142y | 3/7 |
| contradicted | fail | no edge | crypto-desk-rules | crypto-5m | -95.5% in 150d | -50.04 | -96% | 2026* -96% | -59.3% / -1.56 / -50% | 0.00 | 0.06 | 3376 | 5020% | – | 2/7 |

*as published*: run exactly as its author wrote it, untuned. \* the worst year is a part year.

The live crypto desk's own settings, on 240 days of 5-minute bars: 3891 trades, -97.3% over the period, worst drawdown -97.3%.

Full reports for every run are in `runs/`.

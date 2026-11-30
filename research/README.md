# Research desk: leaderboard

Latest run 2026-11-30 04:25 UTC · 83 variants tried · nothing here trades.

A family passes only if it clears every gate: profitable after costs on data it never saw (walk-forward), up in most windows, a deflated Sharpe that rules out luck given every variant tried, a low probability of overfitting, still profitable at double costs, and enough trades. Only a pass moves on to paper trading.

| Verdict | Family | Market | OOS return/yr | OOS Sharpe | Worst drawdown | Buy & hold return / Sharpe | Deflated Sharpe | Overfit prob. | Trades | Gates |
|---|---|---|---|---|---|---|---|---|---|---|
| fail | trend-average | crypto | +17.7% | 0.62 | -60% | +22.5% / 0.65 | 0.10 | 0.12 | 745 | 4/6 |
| fail | trend-breakout | crypto | +22.5% | 0.77 | -45% | +22.5% / 0.65 | 0.20 | 0.79 | 421 | 4/6 |
| fail | momentum-rotation | crypto | +23.9% | 0.68 | -82% | +22.5% / 0.65 | 0.13 | 0.61 | 58 | 3/6 |
| fail | mean-reversion | crypto | +1.3% | 0.17 | -16% | +22.5% / 0.65 | 0.01 | 0.11 | 257 | 2/6 |
| fail | trend-average | etf | +2.8% | 0.41 | -12% | +10.3% / 0.74 | 0.51 | 0.35 | 1164 | 4/6 |
| fail | trend-breakout | etf | +2.1% | 0.45 | -10% | +10.3% / 0.74 | 0.57 | 0.30 | 903 | 4/6 |
| fail | momentum-rotation | etf | +9.1% | 0.53 | -31% | +10.3% / 0.74 | 0.65 | 0.16 | 78 | 5/6 |
| fail | mean-reversion | etf | +1.6% | 0.39 | -9% | +10.3% / 0.74 | 0.49 | 0.50 | 1547 | 4/6 |
| fail | crypto-desk-rules | crypto-5m | -95.5% in 151d | -50.96 | -95% | – | 0.00 | 0.02 | 3363 | 2/6 |

The live crypto desk's own settings, on 241 days of 5-minute bars: 3871 trades, -97.2% over the period, worst drawdown -97.2%.

Full reports for every run are in `runs/`.

# Paper desk

A paper-only version of the "4-bot Grok desk" from
[this X article](https://x.com/kocer_eth/status/2117981517578203539),
built without Grok Bot. It watches real Solana memecoin pools all night,
runs every coin through the same four seats, and simulates each trade at a real
Jupiter quote, fees included. **It has no wallet and cannot place a trade.**

The point is to answer one question honestly: do these rules make money after
fees? The article's own posts say its numbers were simulated, and its trade log
charged no fees. This desk charges them on every fill.

## How the process works now: evidence first

Independent research (peer-reviewed finance journals, academic working papers
and regulator data) now decides what gets tested and what gets paper-traded,
ahead of rules from social media. The main findings that shaped this:

- **Diversification across many markets, long and short, over months** is
  where trend following works. It was profitable in every decade since 1880
  across 67 markets (Hurst, Ooi & Pedersen 2017).
- **High-turnover and day trading lose after costs** for almost everyone who
  tries them (Barber & Odean 2000; Barber, Lee, Liu & Odean 2014; Chague et al.
  2019). Strategies trading under about half the book a month survive costs;
  few faster ones do (Novy-Marx & Velikov 2016).
- **Most published edges shrink or fail** once tested properly (McLean & Pontiff
  2016; Hou, Xue & Zhang 2020). Single-market chart rules failed out of sample
  as far back as 1999 (Sullivan, Timmermann & White).
- **Ten years of data can't confirm a modest edge.** Showing a Sharpe ratio of
  0.5 isn't luck takes about 17 years (Lo 2002).

So, in order:

1. **Research desk** (weekly): every idea is tested on history with costs,
   tagged by the strength of its outside evidence (*strong, mixed, weak,
   contradicted*), and listed strongest first. The gates include low turnover.
2. **Paper trading:**
   - Evidence-backed designs are paper-traded even before they pass the gates,
     because our history is too short to confirm them. That's the **evidence
     desk**, which trades the blend for now.
   - Everything else needs a PASS first.
3. **Real money** would need a PASS *and* a paper track record. Nothing here can
   trade real money.
4. **Controls, now stopped:** the intraday crypto desk ran as a control to
   check paper results against the backtest. It was stopped on 9 December
   2026: 15 sessions, none up, 6 winning trades out of 60, $12.07 lost on $68 a
   session, $10.80 of it fees. The memecoin desk was retired on 1 December
   after three losing nights, and the intraday stocks desk before it.

| Desk | Status | What it does | Runs |
|---|---|---|---|
| evidence (`trend/`) | **Evidence-backed, primary** | The blend: diversified trend following (long and short, 10% volatility target), cross-asset momentum and SPY at equal risk, across 23 ETFs (stocks, bonds, commodities, currencies), on the Alpaca **paper** account | Checked Mondays about 7:20am Pacific; rebalances on the first Monday of each month |
| research | **Primary** | Tests every idea on history; the leaderboard is sorted by evidence | Saturdays 10:17am Pacific |
| crypto trend (`crypto-trend/`) | Paper, from 2 Dec | The research desk's breakout rule on 12 major coins, once a day: in on a new 20-day high, out on a new 10-day low, sized by risk, the rest in cash. Paper fills at Coinbase prices with a 0.6% fee | Daily, after the 00:00 UTC close |
| `meme` | Retired 1 Dec | New Solana memecoins, real Jupiter quotes plus the article's fees (~7% round trip). Three nights, all losses ($204 in, $140.30 out), most of it to coins that couldn't be sold | Manual only |
| `crypto` | Stopped 9 Dec | BTC, ETH, SOL and others at the live bid/ask with a 0.6% taker fee (~1.3% round trip). 15 sessions, none up | Manual only (workflow switched off) |
| `stocks` | Retired | Intraday most-active US stocks | Manual only |

Every desk tags its Telegram messages (`[BLEND]`, `[CRYPTO TREND]`,
`[RESEARCH]`, `[CRYPTO]`), so they share one chat.

## The crypto trend desk (paper)

`src/cryptotrend/desk.js`, using the research desk's own `breakoutMembers`
and `weigh`, so what trades is what was tested. In the research (2019 to
2026, years it wasn't tuned on) the breakout family on crypto majors passed 5
of 7 checks: +25% a year and a Sharpe of 0.84 against +42% and 0.88 for
holding Bitcoin, with a worst drop of −45% against Bitcoin's −77%. A smoother
ride than holding Bitcoin, not a better return.

Once a day after the 00:00 UTC close (`.github/workflows/paper-desk-crypto-trend.yml`):

1. It reads daily closes for the 12 coins in `CRYPTO_SYMBOLS`.
2. A coin not held comes in when it closes at or above its highest close of
   the 20 days before; one held stays while it closes above its lowest close
   of the 10 days before.
3. Each holding is sized toward the crypto volatility target, never above an
   equal share (1/12); the rest stays in cash. The book is resized when the
   set of coins changes and every 21 days.
4. Trades are paper fills at Coinbase's live bid and ask with a 0.6% fee each
   way. It starts with $10,000 of pretend money (`CRYPTO_TREND` in
   `settings-research.json`).
5. Each day is saved to `crypto-trend/days/` on the results branch; the
   latest day is the desk's state, so a second run for the same close does
   nothing. Telegram gets a `[CRYPTO TREND]` line.

## What we took from the 20-page Grok Bot desk post

[This post](https://x.com/savipww/status/2127714754101756339) claims $64 to
$6,281.81 in one night with a memecoin and leveraged-futures bot run through a
referral link. The claim can't be checked, and most of it is what this
repository already tested and dropped: new-memecoin sniping, copying
leaderboard wallets (who are chosen after they won), and short-term leveraged
futures. Its own replay of its futures trend rule lost 6R in 9 trades. What
was worth keeping:

- **"Red mode": trade less when the market bleeds.** Added as a research test,
  not a live change: the crypto trend desk's breakout rule with no new entries
  while BTC (or SPY) is under its 50- or 200-day average, or the Fear and
  Greed index is at 20 or below (`trend-breakout-regime`). Cooper, Gutierrez
  & Hameed (2004) found momentum pays after up markets, not after down ones.
  The live desk changes only if it passes.
- **A weekly scorecard per strategy** (trades, win rate, average win and
  loss, biggest loss, fees, net, last 7 days): the command center's Scorecard
  tab.
- **Funding and sentiment as information:** the terminal shows the Crypto
  Fear and Greed index and Hyperliquid's funding, open interest and volume for
  six coins. High positive funding means crowded longs. Neither is traded.
- **Rules we already follow:** paper first; settings frozen and changed only
  with evidence; every number with its source and time; no seed phrase or
  private key anywhere (this repository never holds one).

## The command center's terminal

The command center has a Terminal view after the Bloomberg-style screen in
[this X post](https://x.com/ludoonchart/status/2127876896729756097):
world indices, key US stocks, a market-impact map by region, FX,
commodities, crypto and rates, Bitcoin's last day with 100 simulated paths
for the next 6 hours, top stories and a news feed with each headline's
tickers and their moves, and a ticker command bar.

`node src/cli.js terminal-snapshot --out FILE` takes the snapshot from Yahoo
Finance's public chart and search endpoints (the ones the post's yfinance
uses), with no key and no dependency, and prints it as text.
`dashboard-data RESULTS --terminal FILE` adds it to the command center's
data. The simulated paths reshuffle the last day's 5-minute moves: a picture
of recent volatility, not a forecast. The snapshot is retaken each morning,
so the screen isn't live.

## The evidence desk (paper)

`src/trend/rebalance.js` trades the design named by `PAPER_DESIGN` in
`settings-research.json`, using the research desk's own function for it, so
what trades is what was tested:

- **`blend` (current):** three sleeves that tend not to move together, at equal
  risk (Asness, Moskowitz & Pedersen 2013). It was the strongest result in the
  research, passing 6 of 7 gates (all but the luck test), so it isn't a pass yet.
  - **Trend:** the diversified trend book below.
  - **Momentum:** the 3 strongest of the 23 funds over the last 12 months, a
    third each.
  - **SPY:** plain US stocks.

  Each sleeve is weighted by the inverse of its own volatility over the last 63
  trading days, then the three are added up fund by fund into one book. A fund
  one sleeve shorts and another holds nets to the difference. Gross exposure
  stays at or under 100%. `blendTargets` in `src/research/blend.js`.
- **`trend`:** diversified trend following alone (Hurst, Ooi & Pedersen 2017).
  `trendTargets` in `src/research/strategies.js`.

Switching `PAPER_DESIGN` rebalances at the next Monday check, even mid-month,
so the account holds what it says. It's checked every Monday after the open and
rebalances on the first Monday of each month. Hurst et al. work from monthly
data, and weekly re-sizing churned about the whole book every month in the
backtest. On the other Mondays it sends a one-line status. Each rebalance:

1. It reads about two years of daily bars, up to Friday's close, for 23 ETFs:
   US, foreign and emerging stocks; Treasuries, inflation-linked, corporate
   and foreign bonds; gold, silver, oil, agriculture and metals; the dollar,
   euro, yen, pound, Australian and Canadian dollars.
2. **The trend book:** each market's signal is the average sign of its 1-, 3-
   and 12-month returns: long if rising, short if falling, smaller if mixed.
   Each position is sized by the inverse of that market's volatility, so calm
   bond funds and wild oil funds carry similar risk. The book is aimed at 10%
   volatility, never above 100% gross exposure (no leverage).
3. **The blend** adds the momentum and SPY sleeves at equal risk, as above.
4. It moves the Alpaca **paper** account there with market orders in whole
   shares.
   - A position that flips is closed first. The reopen waits until Alpaca
     says the close has filled (up to 90 seconds), because Alpaca refuses it
     while the close is pending. If the close doesn't fill, the reopen is held
     back and the message says so; a forced run finishes it.
   - Alpaca's own reason is shown for any refused order.
   - Changes under 0.5% of the book are skipped, to avoid churning (the
     buy/hold-spread idea from Novy-Marx & Velikov).
   - Funds Alpaca can't short (`NO_SHORT` in `settings-research.json`: the
     currency and foreign-bond trusts, and DBB) are long or flat only, in the research
     and on the paper account alike.
5. It saves the rebalance to `trend/` on the results branch, with performance
   since the start against SPY and a 60/40 mix. A second run on the same day
   (a forced re-run) is saved beside the first as `DATE-2.json`, never over it. It sends a `[BLEND]` message
   (`[TREND]` for the trend design) with the sleeve weights and momentum picks.

The research says designs like this earn their keep over years and in crises,
and are often flat or down in between. A few weeks of paper results mostly
test that the orders, fills and timing work.

```
  GeckoTerminal new pools ──> watchlist (6 h) ──> SCANNER ──> ANALYST ──> EXECUTOR ──> RISK
                                   ▲                 │            │           │           │
                                   └── re-check ─────┴────────────┘     paper fill   stop / trail
                                                                                          │
                       CHIEF: window, sources, goal, Telegram, 07:00 report  <────────────┘
```

## Quick start

Node 22.13 or newer. There are no dependencies, so there is nothing to install.

```bash
cd paper-desk
npm run check                 # the article's proof: 20 newest pools through every seat, right now
npm run check -- --trending   # same on trending pools, which are old enough to reach the Analyst
npm run desk -- --hours 2     # one session starting now, report at the end
npm run desk                  # every night in NIGHT_WINDOW (23:45-06:30 local), report after each
npm run report                # the last night's report again
npm run tune                  # which one setting would have changed last night
npm test

# the other desks: add --desk crypto or --desk stocks to check, report and tune
npm run check -- --desk crypto
npm run desk -- --desks meme,crypto --hours 2     # two desks, one process, one Telegram chat
npm run desk -- --desk stocks --session           # today's US session, from Alpaca's clock
```

On the newest pools, `check` almost always shows 20 of 20 dead on liquidity.
That is the normal answer: a coin a minute old has a few thousand dollars in
its pool. `--trending` shows the rest of the path working, down to a paper fill
and what it would cost to sell straight back. On the first live check of this
build, a $14.96 ticket on a liquid coin lost **6.9% on an instant round trip**
from fees and slippage alone. With a −7% stop, a coin has almost no room before
the stop fires.

## Setup (all optional)

Copy `.env.example` to `.env`.

| Variable | Why |
|---|---|
| `SOLANA_RPC_URL` | The public RPC refuses `getTokenLargestAccounts`, so without your own RPC the holder check uses GeckoTerminal's snapshot, which can be an hour old. Helius's free plan works. |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | Alerts, commands and the morning report on your phone. Make a bot with @BotFather, then `npm run telegram` finds your chat id. |
| `ALPACA_API_KEY_ID`, `ALPACA_API_SECRET_KEY` | The stocks desk only: **paper** keys from a free Alpaca account. The code only ever calls Alpaca's paper endpoint. |
| `JUPITER_API_URL`, `JUPITER_API_KEY` | Only if the keyless lite API stops answering. |
| `DESK_DIR` | Where each desk's SQLite log lives (`meme.db`, `crypto.db`, `stocks.db`). Default `data/`. |

## The seats

All plain code, no AI. Each rule is fixed arithmetic, so the same coin always
gets the same answer, and every answer is in the log with its reason.

| Seat | Does | File |
|---|---|---|
| Scanner | Liquidity ≥ $35K, mint and freeze authority revoked, no dangerous Token-2022 switch, top 10 holders ≤ 20%, a sell route at ticket size. First failure kills, with its reason. | `src/seats/scanner.js` |
| Analyst | Scores 0–100: flow 25, turnover 20, move 20, spread 20, window 15. 74+ passes. | `src/seats/analyst.js` |
| Executor | 22% of free cash, capped at 2% of pool liquidity. Paper fill at a real Jupiter quote. | `src/seats/executor.js` |
| Risk | −7% stop from the fill, 12% trailing stop once above the fill, polled every 5 s. 4 stops in a row → 15 min cooldown. | `src/seats/risk.js` |
| Chief | Night window, data-source health, the 40× goal question, Telegram, the report. Never trades. | `src/desk.js` |

## How the paper fill works

- The **ticket** leaves the stack whole. The venue fee and a $0.01 network fee
  come out of it, and the rest is quoted on Jupiter at that exact size. The fee
  bands are the article's terminal: $0.10 under $5, 2% to $47.50, $0.95 to
  $190, then 0.5%.
- The quote already includes the pool's depth and its own fees. Another 0.5%
  (`EXTRA_SLIPPAGE_BPS`) comes off for the second or two a real order spends in
  flight.
- **Size impact** is measured against a $1 quote taken at the same moment. Over
  2% means no fill. Jupiter's own `priceImpactPct` counts the pool fee as
  impact, so it is not used.
- A **sale** is the whole position at a Jupiter quote, less the same slippage
  and fees. If there is no route, Risk retries every tick, and after 30 minutes
  the position is written off at $0. A rug shows up as a rug.
- The **stop** is measured from the fill price, and the fill already paid the
  pool fee, so the stop is closer to the market price than "−7%" sounds. After
  fees a stop usually costs 10–13% of the ticket. The report shows what
  each one actually cost.

## Where it differs from the article, and why

1. **Fees on every fill.** The article's night-4 log shows four stops at
   exactly −6.00% each, with no fee or slippage, although its own fee table
   charges $0.95 a side at that size.
2. **A 6-hour watchlist.** The article pulls "every fresh pool" but scores coins
   20–360 minutes old, and its winners were 39 minutes to 4 hours old. A
   new-pools feed shows each coin in its first minute, so the desk keeps every
   coin it sees and re-checks it: every 5 minutes for the first hour, then every
   15. Coins under $1K liquidity after 30 minutes are dropped. A pump.fun coin
   that later graduates gets a new pool, so the feed brings it back.
3. **Token-2022 checks added.** A transfer fee is a sell tax, a permanent
   delegate can take your tokens, and a transfer hook or pause can block a sale.
   The article's mint check misses all of them.
4. **Dev and bundle checks are "unknown".** No free source reports them. The
   article allows that, and nothing is guessed.
5. **No Copier.** It works by scraping fomo.family profile pages, which is
   fragile and may break their terms.
6. **No LIVE mode.** `/live` answers that this desk is paper only.
7. **Night end closes everything.** Anything still open at report time is sold
   at a real quote, so each night is a closed book.

## The crypto and stocks desks

Same four seats and the same Chief, with rules for markets that can't be
rugged (`src/liquid/`). Every scan reads 5-minute bars and the live quote:

- **Scanner** cuts on data (enough fresh bars), price (stocks: at least $5),
  the last hour's dollar volume, and the bid/ask spread.
- **Analyst** scores 0–100, 74 to pass: **flow** 25 (volume on up bars vs down
  bars in the last hour), **turnover** 20 (this hour's volume vs the hour
  before; 4x or more is a spike and scores low), **move** 20 (+0.3% to +1.5% in
  15 minutes is best; more is chasing, and +4% in the hour scores nothing),
  **trend** 20 (above a rising 1-hour average), **spread** 15.
- **Executor** sizes like the memecoin desk: 22% of free cash, one position,
  never the same symbol twice at once.
- **Risk** uses a tighter stop and trail, because majors move less than
  memecoins. Crypto: −1.5% stop, 1% trail. Stocks: −1% stop, 0.8% trail. Any
  position still open after `MAX_HOLD_MIN` (3 hours for crypto, 2 for stocks)
  is sold.

Settings are in `settings-crypto.json` and `settings-stocks.json`.

- **Crypto** trades the coins in `SYMBOLS` that did at least $5M on Coinbase in
  the last day. Fills are paper fills at the live ask and bid, less a 0.6%
  taker fee each side (`TAKER_FEE_PCT`; set it to your exchange's fee).
- **Stocks** places real market orders, for a dollar amount, on an Alpaca
  **paper** account, so the fills are Alpaca's. Bars and quotes come from
  Alpaca's free IEX feed: real time, but IEX is a few percent of US volume, so
  volumes are IEX volumes. Entries run from 30 minutes after the open to an hour
  before the close, and everything is sold 30 minutes before the close. Nothing
  is ever held overnight.

## The research desk

The three desks above test rules forward, one session at a time, which is
slow: a week of sessions can't tell skill from luck. The research desk asks
the same question of years of history first, with costs, and only a strategy
that survives it should be paper-traded. It is the "Alpha Researcher → Quant
Developer → Validator → Risk Manager" half of a one-person fund. Nothing in
it trades.

```bash
npm run research              # crypto history (no key); ETFs too with the Alpaca keys
npm run research -- --quick   # 3 coins and a month of 5-minute bars, to try it out
```

- **Hypotheses** (`src/research/strategies.js`) are written down before any
  test, each with a small grid of settings: trend (above a 50/100/200-day
  average, equal or volatility-sized), breakouts (20/55-day highs), momentum
  rotation (hold the top 1 or 3 over 3/6/12 months, with or without an
  "only if up" filter), and short-term mean reversion (RSI(2) dips in an
  uptrend). They run on 12 crypto majors since 2017 and 20 US ETFs since 2016.
  The live crypto desk's own rules are tested too, on 240 days of real
  5-minute bars.
- **Famous rules run exactly as published**, untuned, each judged on its own:
  Faber's 10-month timing on five asset classes, Antonacci's dual momentum
  (GEM), Connors' RSI(2) on SPY, the golden cross on SPY and on BTC, and the
  Turtles' System 2 (55-day in, 20-day out). Nothing is picked with hindsight,
  so the overfitting gate doesn't apply, but each still counts as a trial.
- **Evidence-backed designs**, on 23 multi-asset ETFs (stocks, bonds,
  commodities, currencies), measured against a 60/40 stocks-and-bonds mix:
  - diversified trend following as the long-run research does it (long/short,
    1-, 3- and 12-month signals, sized by risk, 10% volatility target, monthly
    as in the paper), as published and in a small grid (long-only versus
    long/short, weekly versus monthly). Funds in `NO_SHORT` are long or flat
    only, as on the paper account
  - **a blend** of that trend book, cross-asset momentum (top 3 over 12
    months) and plain SPY at equal risk (Asness, Moskowitz & Pedersen 2013).
    It is netted into one book, rebalanced monthly and charged costs on the
    combined book's turnover, exactly as the paper desk trades it
    (`src/research/blend.js`)

  Shorts pay a 1% a year borrow cost.
- **Every strategy is tagged by its outside evidence** (*strong, mixed, weak,
  contradicted*, with the reason), and the leaderboard is sorted by it.
- **The backtester** (`src/research/backtest.js`) decides at a day's close and
  trades at the next open, so it can't use a price it couldn't have traded at.
  It charges costs on every change in holdings (crypto 0.65% a side, ETFs
  0.03%), lets holdings drift, never uses leverage, and earns nothing on cash.
- **The Validator** (`src/research/validate.js`) has pass marks fixed in
  `settings-research.json`. A family passes only if it clears every gate:
  1. **Walk-forward, out of sample:** pick the best settings on two years, trade
     them on the next six months it has never seen, then roll forward. The joined
     unseen periods must have a Sharpe ratio of at least 0.5 after costs.
  2. **Most windows up:** at least 60% of those six-month windows make money.
  3. **Deflated Sharpe ≥ 0.95:** the result must beat what the luckiest of all the
     variants tried would show with no skill at all (Bailey and López de Prado).
     More variants raise this bar.
  4. **Probability of overfitting ≤ 0.5:** the settings picked on the past must
     do at least as well on unseen data as the typical setting (combinatorial
     cross-validation).
  5. **Double costs:** it must still make money with costs doubled.
  6. **At least 30 trades** out of sample.
  7. **Low turnover:** no more than 50% of the book traded a month (Novy-Marx &
     Velikov 2016).

  Every result also shows its 95% Sharpe range, and how many years of data a
  Sharpe that size would need to stand out from luck (Lo 2002).
- **The Risk Manager** sizes anything that passes: aim for 12% yearly
  volatility, never more than a quarter of the Kelly bet, never leverage. It
  also sets a 15% drawdown stop for when it trades.

- **Against just holding**, every strategy also gets one of three verdicts.
  The benchmark is buying and holding SPY for ETFs, or BTC for crypto, over the
  same days:
  - **validated:** beat it on growth *and* Sharpe, in the training years and the unseen years
  - **trade-off:** beat it on one of the two in the unseen years, usually the
    same growth with a smaller crash
  - **no edge:** beat it on neither

  A strategy can fail the gates and still be a useful trade-off, or pass the
  gates and still lose to just holding.
- **Worst calendar year and worst month** are shown for every strategy and for
  the benchmark, so "smaller crash" is a number, not a claim.

The leaderboard is `research/` on the results branch. A Telegram summary
arrives after each run, every Saturday at 10:17am Pacific. "Nothing passed" is
a real answer: it means none of these rules showed an edge that survives
costs, unseen data and the number of ideas tried.

One caution on reproducibility: Coinbase revises the last few weeks of its
candles slightly. A rule sitting right at its threshold during a big move can
flip in or out on a revision of a few cents, which can move an 8-year crypto
result by a few percent a year between runs. So far, no verdict has been close
enough to a pass mark for this to change it.

## Running it on a schedule

### On GitHub, with nothing to install

Runs are free because the repository is public. Times are Pacific. GitHub
schedules in UTC, so the overnight run moves an hour later in daylight time
(mid-March to early November). The evidence desk follows New York's clock all
year.

- **Evidence desk, Mondays** (`.github/workflows/paper-desk-trend.yml`): about
  10:20am New York, 7:20am Pacific, all year, including across clock changes.
  Rebalances the Alpaca paper account on the first Monday of each month and
  sends a status on the others. *Run workflow* with **dry run** ticked works out
  the orders without sending any; **force** rebalances even if the month is
  already done.
- **Crypto trend, daily** (`.github/workflows/paper-desk-crypto-trend.yml`):
  20 minutes after the 00:00 UTC close (4:20pm Pacific). A second run for the
  same close does nothing.
- **Research, Saturdays** (`.github/workflows/paper-desk-research.yml`): 10:17am
  Pacific.
- **Control, stopped 9 December** (`.github/workflows/paper-desk.yml`): the
  crypto desk. It has no schedule now and the workflow is switched off in
  Actions; turn it back on there to run a session by hand (40 minutes of
  watching, then 4.75 hours of entries). The memecoin desk no longer runs;
  `npm run desk -- --desks meme` still runs it by hand.
- **Stocks, retired** (`.github/workflows/paper-desk-stocks.yml`): manual only.

- **Results:** the `paper-desk-results` branch. Its README links the evidence
  desk and the research leaderboard first, then totals the control desks.
- **Run one now:** Actions → paper desk trend (or research) → Run workflow.
- **Check the connections:** Actions → paper desk connection test → Run
  workflow. In about a minute it sends one Telegram message and checks every
  desk's data sources: the memecoin sources (retired desk), Coinbase, and the
  Alpaca paper account once its keys are added.
- **Secrets** (Settings → Secrets and variables → Actions): `TELEGRAM_BOT_TOKEN`
  and `TELEGRAM_CHAT_ID` for phone alerts, `SOLANA_RPC_URL` for the retired
  memecoin desk's holder checks (no longer needed), `ALPACA_API_KEY_ID` and `ALPACA_API_SECRET_KEY` for the evidence
  desk and the ETF research.
- **Stop a desk:** Actions → its workflow → ⋯ → Disable workflow.

### On your own computer

It has to stay running through the night window, so keep the computer awake.
On a small VPS, any process manager works:

```bash
pm2 start "npm run desk" --name paper-desk --cwd /path/to/paper-desk
```

A restart picks the current night back up from the database.

## Reading the results

Each session's report is in `data/reports/<desk>-night-N.txt` and in Telegram:

```
MEME NIGHT 3 23:45 -> 06:30 (6h 45m) · PAPER · holders via rpc
pools 8,112 · coins 7,604 · trades 9 · 3 green / 6 red · reds -$9.84 · worst -$2.14 ($FOO)
best $BAR · in $15.02 · 02:11 -> 02:48 · +$6.31 (+42%) · score 81
fees paid $5.92 (venue + network, both sides) · exits stop 6, trail 3
scanner kills, latest reason per coin: liq < $35K 7,310 · top10 > 20% 152 · mint not revoked 41 · ...
analyst: 88 coins scored · 11 passed · weakest part of the rest: flow 40, window 22
chain $68.00 -> $72.41
final $64.47 · 0.95x
```

(That example shows the format only; it is not a result.)

One night proves nothing either way. Run it for at least a week, then look at
the final stacks together. If the total after fees isn't clearly above the
starting stacks, the rules don't have an edge, and no setting change found by
`tune` on a single night will give them one.

## Telegram commands

| Command | Does |
|---|---|
| `/status` | Cash, open position, last 5 closes, why entries are on or off |
| `/pause`, `/resume` | Stop or restart new entries. Risk keeps closing either way |
| `/pass 76`, `/stop -6`, `/trail 10`, `/goal 40`, `/size 20` | Change a setting for this run |
| `/report` | The report so far |
| `yes` | Answer the goal question |

When more than one desk is running, a command goes to all of them, or to one
if you add its name: `/status crypto`, `/pause meme`. A setting change must
name its desk: `/pass 76 meme`. Only messages from `TELEGRAM_CHAT_ID`, sent
while a run is going, are acted on, so a `/pause` sent at 4am won't pause the
next night.

## Settings

`settings.json` holds the article's night-5 numbers. All of them are
starting points, not advice.

| Setting | Default | Meaning |
|---|---|---|
| `START_STACK_USD` | 68 | Fresh paper stack each night |
| `NIGHT_WINDOW` | 23:45-06:30 | Local time. Entries only inside it |
| `WARMUP_MIN` | 60 | Start watching this long before the window opens |
| `REPORT_GRACE_MIN` | 30 | Report this long after the window closes |
| `MIN_LIQ_USD` | 35000 | Scanner liquidity floor |
| `MAX_TOP10_PCT` | 20 | Scanner holder ceiling |
| `ANALYST_PASS` | 74 | Analyst pass mark |
| `POSITION_PCT` | 22 | Ticket as % of free cash |
| `MAX_OPEN` | 1 | Positions at once |
| `MAX_LIQ_SHARE` | 2 | Ticket never above this % of pool liquidity |
| `SLIPPAGE_BPS` | 200 | Max size impact, and the quote's slippage setting |
| `STOP_PCT` | -7 | Hard stop from the fill price |
| `TRAIL_PCT` | 12 | Trailing stop from the peak |
| `COOLDOWN_STOPS`, `COOLDOWN_MIN` | 4, 15 | Stops in a row before a pause, and its length |
| `GOAL_X` | 40 | Chief stops and asks at this multiple |
| `FEE_BANDS`, `NETWORK_FEE_USD` | see file | Fees per side |
| `EXTRA_SLIPPAGE_BPS` | 50 | Taken off every paper fill, both sides |
| `HOLDERS_SOURCE` | auto | `rpc`, `geckoterminal`, or `auto` (RPC when `SOLANA_RPC_URL` is set) |
| `RECHECK_YOUNG_MIN`, `RECHECK_OLD_MIN`, `YOUNG_MIN` | 5, 15, 60 | Watchlist re-check pace |
| `WATCH_MAX_MIN` | 360 | How long a coin stays on the watchlist |

The polling rates (`FEED_POLL_SEC`, `SCAN_EVERY_SEC`, `RISK_POLL_SEC`) keep
every source inside its free tier. GeckoTerminal is spaced to one call every 6
seconds because its limit is counted per IP.

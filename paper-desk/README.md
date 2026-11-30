# Paper desk

A paper-only version of the "4-bot Grok desk" from
[this X article](https://x.com/kocer_eth/status/2117981517578203539),
built without Grok Bot. It watches real Solana memecoin pools all night,
runs every coin through the same four seats, and simulates each trade at a real
Jupiter quote, fees included. **It has no wallet and cannot place a trade.**

The point is to answer one question honestly: do these rules make money after
fees? The article's own posts say its numbers were simulated, and its trade log
charged no fees. This desk charges them on every fill.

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
| `JUPITER_API_URL`, `JUPITER_API_KEY` | Only if the keyless lite API stops answering. |
| `DESK_DB` | Where the SQLite log lives. Default `data/desk.db`. |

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

## Running it every night

### On GitHub, with nothing to install

`.github/workflows/paper-desk.yml` runs one night every day on Pacific time:
it starts at 11:03pm, watches for 40 minutes, takes entries from 11:45pm to
4:30am, and reports around 4:40am. That is 4¾ hours of entries instead of the
article's 6¾, because GitHub stops every job at 6 hours. GitHub schedules in
UTC, so during daylight time (mid-March to early November) everything runs an
hour later. Runs are free because the repository is public. To use another
time zone, change the cron line and `TZ` in the workflow.

- **Results:** the `paper-desk-results` branch. Its README totals every night,
  and `nights/` has each night's full report and tuning notes.
- **Run one now:** Actions → paper desk → Run workflow.
- **Check the connections:** Actions → paper desk connection test → Run
  workflow. In about a minute it sends one Telegram message and checks every
  data source, including the exact holder check if `SOLANA_RPC_URL` is set.
- **Phone alerts and exact holder checks:** add the repository secrets
  `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` and `SOLANA_RPC_URL` (Settings →
  Secrets and variables → Actions).
- **Stop it:** Actions → paper desk → ⋯ → Disable workflow.

### On your own computer

It has to stay running through the night window, so keep the computer awake.
On a small VPS, any process manager works:

```bash
pm2 start "npm run desk" --name paper-desk --cwd /path/to/paper-desk
```

A restart picks the current night back up from the database.

## Reading the results

Each morning's report is in `data/reports/night-N.txt` and in Telegram:

```
NIGHT 3 23:45 -> 06:30 (6h 45m) · PAPER · holders via rpc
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

Only messages from `TELEGRAM_CHAT_ID` are acted on.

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

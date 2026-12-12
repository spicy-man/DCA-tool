# DCA Tool

[English](README.en.md) · [中文](README.md)

> "The big money is not in the buying and the selling, but in the waiting."\
> — Charlie Munger

> "By periodically investing in an index fund, for example, the know-nothing investor can actually out-perform most investment professionals."\
> — Warren Buffett, 1993 Berkshire Hathaway Shareholder Letter

---

**DCA Tool** is an index Dollar-Cost Averaging (DCA) signal monitor and strategy backtesting workbench built for long-term investors. It comes preloaded with **SPY (S&P 500)**, **QQQ (Nasdaq 100)**, **VGT (Information Technology)**, **SMH (Semiconductors)**, and **BRK-B (Berkshire Hathaway B)**, unifying **Regular DCA**, **Weighted K Weekly Tiered DCA (Weighted Stochastic %K, recommended)**, **Dip Pyramid DCA**, **Fear & Greed Top-Ups**, and a **Log Regression Channel** workbench in one interactive application.

Built entirely on native Node.js (`>=20`) and browser-native ES Modules with **zero third-party npm runtime dependencies**. Code and historical snapshots live locally and support both local server execution and static GitHub Pages deployment.

---

## Table of Contents

- [3-Minute Quick Start](#3-minute-quick-start)
- [Feature Overview](#feature-overview)
- [Strategy Rules Summary](#strategy-rules-summary)
- [Data Sources & Developer Docs](#data-sources--developer-docs)
- [Investment Philosophy & Strategy Design](#investment-philosophy--strategy-design)
  - [1. Why These Tickers?](#1-why-these-tickers)
  - [2. Foundation: DCA Discipline](#2-foundation-dca-discipline)
  - [3. Patience Over Slow Cycles: Weighted K Weekly Tiered DCA (Recommended)](#3-patience-over-slow-cycles-weighted-k-weekly-tiered-dca-recommended)
  - [4. Navigating Sharp Pullbacks: Dip Pyramid DCA (Comparison)](#4-navigating-sharp-pullbacks-dip-pyramid-dca-comparison)
  - [5. Contrarian Sentiment Reference: Fear & Greed Top-Ups (Default 0x)](#5-contrarian-sentiment-reference-fear--greed-top-ups-default-0x)
  - [6. Why Reject "Day-One Lump Sum"?](#6-why-reject-day-one-lump-sum)
  - [7. Historical QQQ P/E Ratios During Rate-Hike Bear Markets](#7-historical-qqq-pe-ratios-during-rate-hike-bear-markets)
  - [8. Interpreting Record Index Highs with Measured Valuations](#8-interpreting-record-index-highs-with-measured-valuations)
- [Acknowledgments](#acknowledgments)
- [Disclaimer](#disclaimer)

---

## 3-Minute Quick Start

Requires only **Node.js 20+**, with no `npm install`.

### Start Local Server
- **Windows**: Double-click `start.cmd` in the project root
- **macOS**: Double-click `start.command` (opens the browser automatically; press `Ctrl+C` to stop)
- **CLI**:
  ```sh
  npm start        # equivalent to node server.mjs
  ```
- Open `http://127.0.0.1:4173` in your browser (or `http://127.0.0.1:4173/?lang=en` to force English).

> [!TIP]
> The server binds strictly to loopback `127.0.0.1` by default. Configure `HOST` / `PORT` for LAN hosting or run `npm run build` for GitHub Pages (never expose the local write endpoints to the public internet).

### Common Developer Commands

```sh
npm start                  # Start local server (supports live refresh and custom tickers)
npm test                   # Run full unit test suite (node --test test/*.test.mjs)
npm run update-data        # Manually refresh US market snapshots, F&G index, and onshore ETFs
npm run build              # Validate version metadata and build static site into dist/
```

If a standalone data directory has a corrupt `fear-greed.csv` and no valid baseline, run `npm run update-data -- --recover-sentiment <directory>` with the actual directory path. This restores sentiment only. It validates the fallback archive and saves the original as `.fear-greed.csv.<UUID>.bak` in the same directory before replacing it. A readable CSV is left intact.

---

## Feature Overview

| Module | What You Can Do |
| :--- | :--- |
| **Synced Charts & Historical Replay** | Inspect split & dividend-adjusted candlesticks (Daily / Weekly / Monthly with zoom & replay), Weighted K weekly oscillator, and CNN Fear & Greed Index (F&G) together. |
| **Log Regression Channel** | Open [channel.html](public/channel.html?lang=en) for log-linear fair-value channels, CAGR slope projection (`-4%` to `+28%`), trailing 7Y vs. full-history statistical anchors, draggable custom anchors, 6M / 12M forward entry price matrix, residual Z-score band, Weighted K subchart, and cross-ticker comparison. |
| **Automatic Bilingual UI** | Automatic 3-tier locale detection (`?lang=en\|zh` URL param > saved preference via header `EN / 中文` toggle > browser `navigator.languages`), switching labels, charts, tooltips, and strategy flowcharts between Chinese and English (English mode hides the China onshore ETF entry while keeping `funds.html` directly reachable). |
| **Built-in & Custom Tickers** | Includes `SPY`, `QQQ`, `VGT`, `SMH`, and `BRK-B` out of the box; in local server mode, click **Custom Tickers** beside the chart to add/remove up to 30 USD equities/ETFs. |
| **Signals & Multi-Asset Portfolio** | View Regular DCA, Weighted K, Dip Pyramid, and Fear Top-Up signals directly on the chart, export signals to CSV, and allocate a single monthly budget across multiple tickers by weight (**Portfolio DCA**). |
| **5-Strategy Rigorous Backtest** | Compare **Regular DCA**, **Dip Pyramid DCA**, **Dip Pyramid + Fear**, **Weighted K DCA**, and **Weighted K + Fear** under both **Independent Cash Flow** and **Unified Funding Pool (3% APY on idle cash)** views with Final Value, XIRR, Sharpe, Sortino, MAR, and Max Drawdown. |
| **Historical Funding Demand** | Summarize cumulative contributions, monthly average, single-month peak, and annual peak; **0x-fear portfolios automatically evaluate over full market history**, while fear-enabled portfolios align to the F&G start date (`2011-01-03`). |
| **Desktop PiP & Touch Gestures** | Scrolling down into the backtest table smoothly pins mini floating charts; mobile & tablet views support pinch-zoom and panning. |

---

## Strategy Rules Summary

- **Execution Day & Holiday Deferral**: Scheduled monthly from day `1–31` (clamped to month-end for shorter months). Non-trading days roll forward to the next open session; cross-month deferral never consumes next month's budget.
- **Backtest Fill Convention**: Signals confirm on closing data and fill uniformly at the **next open trading session's Open price** — zero look-ahead bias. Historical equity prices use total-return split & dividend-adjusted series reconstructed from Yahoo Finance `Adj Close`.
- **Weighted K Weekly Tiered DCA (Weighted Stochastic %K, Default)**: Computed strictly from completed calendar weeks on raw OHLC (no cash-dividend back-adjustment). Combines Monthly K (`9` months / `3`-period smoothing, default `80%` weight) and Quarterly K (`9` quarters / `3`-period smoothing, default `20%` weight). Weighted K is bucketed every `10` points (`90–100` = tier `0` up to `0–10` = tier `9`), multiplying base amount `N` by `round(factor^tier, 1 decimal)` (default factor `1.5`, scaling from `1N` to `38.4N`).
- **Dip Pyramid DCA (Optional Comparison)**: Anchored to the rolling trailing 1-month High vs. current Close: `< 5%` dip invests `1N`, `>= 5%` invests `2N`, `>= 10%` invests `4N`, adding `2N` per additional `5%` drawdown up to `38N`.
- **Fear & Greed Top-Up (Default 0x)**: Disabled (`0x`) by default. When set to a positive integer `M`, triggers an extra `M×N` buy when daily F&G closes below the threshold (default `10`) from at-or-above it, and re-arms only after recovering to `threshold + 5` (default `15`). **Note**: F&G history begins in `2011-01-03` and was not tested during 2000 or 2008. When fear top-ups are `0x`, portfolio and funding calculations use the full available market history unblocked by F&G dates.

---

## Data Sources & Developer Docs

- **Market & Sentiment Data**: US equity/ETF bars come from Yahoo Finance; Fear & Greed Index data from `2021-02-01` onward prefers the official CNN API, while `2011–2021` history comes from [whit3rabbit/fear-greed-data](https://github.com/whit3rabbit/fear-greed-data). When CNN is unreachable and fallback archive rows cover post-`2021-02-01` gaps, the tool explicitly preserves **Fallback archive** provenance in tooltips and divider markers until CNN recovers with matching values.
- **Engineering Docs**:
  - [Collaboration & Release Rules](AGENTS.md) · [Changelog](CHANGELOG.md) · [Third-Party Notices](THIRD_PARTY_NOTICES.md)

---

## Investment Philosophy & Strategy Design

In noisy financial markets, "Mr. Market" quotes wild extremes every day — intoxicating at euphoria, suffocating in panic. Yet lasting investment discipline has never been about predicting next week's headlines; it is about building rules that protect us from human emotion. This tool helps you quietly accumulate shares during calm regimes and gently step up deployments during major pullbacks or multi-year cyclical troughs.

### 1. Why These Tickers?

We discourage betting life savings on single-company fortunes. As Buffett notes, owning broad indexes means owning the most productive businesses in the economy:

- **SPY (S&P 500 ETF)**: Tracks 500 leading US large-cap companies and serves as the core compounding anchor.\
  *Why SPY instead of VOO?* VOO launched in late 2010, whereas SPY starts in early 1993 — spanning both the 2000 dot-com bust and the 2008 global financial crisis so strategies are stress-tested across genuine deep bears.
- **QQQ (Nasdaq 100 ETF)**: Focuses on non-financial innovation leaders driving secular growth.
- **VGT (Vanguard Info Tech ETF)**: Higher-purity exposure to software, hardware, and compute infrastructure.
- **SMH (Semiconductor ETF)**: Captures the global semiconductor value chain (using complete post-ETF conversion history since `2011-12-20`).
- **BRK-B (Berkshire Hathaway B)**: Diversified industrial and equity conglomerate serving as a value-tilted long-term reference.

### 2. Foundation: DCA Discipline

"Not timing the market is the best market timing."\
On a fixed day each month (e.g., the 1st or 15th after payday), invest your base unit $N$ (default `2,000 USD`). You buy fewer shares when markets are expensive and more shares when prices are depressed. Time smooths volatility and returns attention to life outside the screen.

### 3. Patience Over Slow Cycles: Weighted K Weekly Tiered DCA (Recommended)

> The primary workflow recommends **Weighted K DCA + 0x Fear Top-Ups**: stay invested gently during expansions and save major dry powder for multi-quarter cyclical lows.

Instead of reacting to daily noise or headlines, Weighted K DCA (Weighted Stochastic %K) reads completed weekly candlesticks to gauge where price sits within its medium-to-long-term cycle, executing once per month on your scheduled day:
- **Monthly K (80%) + Quarterly K (20%)**: Derived from unadjusted completed weekly highs, lows, and closes using `Period = 9`, `Signal = 3` smoothing to eliminate intra-week noise.
- **10 Smooth Multiplier Tiers**: Every `10` points maps to one tier (`90–100` = tier `0`, down to `0–10` = tier `9`), computing `N × round(factor^tier, 1 decimal)` (default `1.5`, scaling smoothly from `1N` up to `38.4N`; setting factor to `1` reduces to fixed `1N` monthly DCA).

When valuations are stretched and trends are elevated, K stays high and deployments remain calm at `1N`; after prolonged market digestion into cyclical lows, monthly contributions naturally scale up without discretionary guesswork.

### 4. Navigating Sharp Pullbacks: Dip Pyramid DCA (Comparison)

When high-quality assets suffer sharp short-term selloffs, Dip Pyramid DCA remains built in for side-by-side comparison.
It anchors against the **rolling trailing 1-month intraday High** (month-end clamped, including the trigger day):
- Drawdown `< 5%`: stay steady at $1N$;
- Drawdown `>= 5%`: step into the discount zone at $2N$;
- Drawdown `>= 10%`: invest $4N$, adding $2N$ per additional `5%` drop up to $38N$.

This strategy responds rapidly to steep 1-month declines and pairs cleanly alongside Weighted K in both signal charts and backtests.

### 5. Contrarian Sentiment Reference: Fear & Greed Top-Ups (Default 0x)

> "We simply attempt to be fearful when others are greedy and to be greedy only when others are fearful."\
> — Warren Buffett, 1986 Berkshire Hathaway Shareholder Letter

The third chart displays CNN's **Fear & Greed Index (F&G)** for market sentiment context. When daily F&G falls below an extreme fear threshold (default `10`), the rule can optionally fire an extra `M×N` buy order and requires a **+5 point hysteresis recovery** (to `15`) before re-arming.

**Fear top-ups default to `0` (disabled)** for two reasons:
1. **Reserve firepower for slow-cycle troughs**: Let monthly DCA build steady exposure and let Weighted K handle larger deployments, preventing short-lived sentiment spikes from draining cash reserves prematurely.
2. **Limited history & untested regime risk**: Public CNN F&G data only starts in **January 2011** (`2011–2021` via historical archive, `2021-02-01+` via CNN API), so this trigger **was never tested during prolonged structural bears like 2000–2002 or 2008**. In multi-year bear markets, sentiment can breach `10` repeatedly and multiply left-side cash burn; keep it `0x` by default or enable positive integers intentionally when studying sentiment overlays.

### 6. Why Reject "Day-One Lump Sum"?

> *"If you invested in a very low-cost index fund — where you don't put the money in at one time, but average in over 10 years — you'll do better than 90% of people who start investing at the same time."*\
> — Warren Buffett, 2004 Berkshire Hathaway Annual Meeting

People often ask why the backtest table does not compare against a "Day-One Buy & Hold Lump Sum":

1. **Nobody goes all-in at bubble multiples, yet anyone can start `1N` DCA**: Mechanical day-one lump-sum backtests assume investing a decade's worth of capital on Day 1 regardless of whether Day 1 is the 2000 dot-com peak, 2007 top, or late-2021 euphoria. Real investors will not bet everything at `35x–100x` P/E, whereas starting `1N` DCA keeps a baseline position if the rally continues while preserving firepower if multiples compress.
2. **Mismatch with salaried cash flows**: Most long-term investors accumulate wealth from monthly income rather than sitting on ten years of idle lump-sum cash on Day 1.
3. **Destructive downside asymmetry at peaks**: Deploying all capital right before a `-35%` to `-50%+` bear drawdown leaves zero dry powder when real bargains arrive and exposes investors to capitulation risk.
4. **Closed-loop discipline**: **Regular `1N` baseline + 3% yield on idle cash reserves + rule-based scaling in cyclical drawdowns** lets you compound with earnings while keeping liquidity ready for deep value zones across all five backtested strategies.

### 7. Historical QQQ P/E Ratios During Rate-Hike Bear Markets

Reviewing `QQQ` valuation compression in tightening-cycle bears highlights both **TTM P/E** (trailing 12-month GAAP earnings) and **Forward P/E** (consensus next-12-month earnings):

- **2022 Rapid Rate-Hike Bear (discount-rate multiple compression)**:
  - Fed Funds rose from `0%–0.25%` to `4.25%–4.50%` within 2022 (`5.25%–5.50%` in 2023), pushing 10Y Treasury yields above `4.2%`. `QQQ` fell ~**-35%** from Nov 2021 peak to Q4 2022 trough.
  - Pre-hike peak (late 2021): TTM P/E ~**35x – 38x** (~**29x – 32x** ex-special items), Forward P/E ~**28x – 30x**.
  - Trough zone (Oct–Dec 2022): TTM P/E compressed to **20x – 23x** (~**18.6x** at Dec close per Siblis Research); Forward P/E touched **16x – 18x** (`15.8x – 16.5x` intraday mid-Oct).
- **Q4 2018 Late-Tightening & QT Correction**:
  - After the 9th Fed hike to `2.25%–2.50%` alongside balance-sheet runoff, `QQQ` dropped ~**-23%** between Oct and Dec 2018.
  - Pre-selloff (Aug 2018) TTM P/E ~**25x – 27x**, Forward P/E ~**20x – 21x**; by **Christmas Eve 2018 bottom**, TTM P/E eased to **18x – 20x** and Forward P/E hit **15x – 16x**.
- **2000–2002 Dot-Com Bust (earnings falsification crash)**:
  - Top valuations reached **80x – 100x+** across speculative constituents lacking durable free cash flow — structurally distinct from today's high-ROE cash-generating index leaders.

Recent decade valuation ranges for modern `QQQ` (anchored by cash-generative tech leaders):

| Regime | TTM P/E | Forward P/E | Strategy Implication |
| :--- | :---: | :---: | :--- |
| **Loose-Liquidity / Euphoric Peak** | **33x – 38x+** | **27x – 30x+** | Avoid lump-sum chasing; stick calmly to `1N` baseline DCA |
| **10-Year Central Range** | **26x – 28x** | **21x – 23x** | Normal rate-environment fair band; maintain scheduled DCA |
| **Tightening Bear Trough Zone** | **19x – 22x** | **15.5x – 18x** | Classic discount-rate reset (e.g., Dec 2018, Oct 2022) where Weighted K enters lower tiers and dip strategies scale up |

### 8. Interpreting Record Index Highs with Measured Valuations

Breaking down $P = \text{EPS} \times \text{P/E}$ clarifies why new index highs do not automatically imply 2000-style bubbles:

1. **Earnings (denominator) grew into the price**: Unlike pure zero-rate multiple expansion in 2020–2021, megacap net income and free cash flow compounded sharply, keeping Forward P/E around **24x–27x** rather than disconnecting completely from fundamentals.
2. **Higher risk-free rate discipline**: With risk-free yields around `4%+`, capital concentrates in moats with real buybacks and cash flow, dampening speculative froth.
3. **Primary risk is growth deceleration rather than bubble collapse**: Markets closely watch **AI CapEx monetization**. Any quarterly earnings slowdown can still trigger 10%–15% multiple resets — exactly where staying invested at `1N`, earning interest on dry powder, and scaling systematically on pullbacks shines.

---

## Acknowledgments

- Thanks to [Node.js](https://github.com/nodejs/node), [curl](https://curl.se/), [whit3rabbit](https://github.com/whit3rabbit/fear-greed-data), [TradingView Lightweight Charts](https://github.com/tradingview/lightweight-charts), and open-source strategy inspiration from **labmem004** / **Liang-DCA**. Full attribution and license notes live in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

---

## Disclaimer

> "Rule No. 1: Never lose money. Rule No. 2: Never forget rule No. 1."\
> — Warren Buffett

This application, its strategy logic, historical backtests, and signals are provided strictly for educational research and personal observation and **do not constitute investment advice, trade solicitation, or return guarantees**. Past performance does not predict future results; models exclude commissions, taxes, slippage, and FX costs, and scaled drawdown buying increases capital exposure. Make independent decisions aligned with your own financial situation.

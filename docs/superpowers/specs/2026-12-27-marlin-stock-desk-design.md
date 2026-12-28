# Marlin — Torn Stock Desk: design

Approved by OGChigs on 2026-12-27 ("Build as designed").

## Intent

Stop selling Torn stocks on gut feel. Marlin reads the player's holdings and
price history, forecasts where each stock is heading, and says what to sell,
how many shares, and for how much profit. It advises only. It never clicks,
types or trades on the stock market. (The shared Report a bug flow, kept as
in every other script here, prefills the player's own report in Torn Mail
after they tap Open Torn Mail.)

## Goals

- One self-updating userscript, `marlin.user.js`, for Torn PDA and Tampermonkey / Violentmonkey.
- A badge strip above every row on the stock market page.
- A panel, opened from a small Marlin button on any Torn page, with three tabs: Sell list, All stocks, Settings.
- Honest forecasts: odds and expected moves, never certainties.

## Non-goals

- Buy advice (the same signal supports it; left for later).
- Valuing benefit blocks in dollars.
- Any automation of trades. Any request to www.torn.com.
- A server. All data comes from api.torn.com and stays on the device.

## Anti-goals

- Suggesting a sale that breaks a benefit block while protection is on.
- Suggesting a sale at a loss.
- API use while the tab is hidden, or anywhere near Torn's 100 calls/minute.

## What the forecast is (evidence)

Tested on about 4 years of daily prices for all 36 stocks (public Tornsy
history, 52,000+ stock-days). Torn stocks revert toward their 30-day average.
Trend-following does not work. The model was fitted on the first half of the
history and matched the second half within 1-3 points of probability.

- Signal: `z = (price - mean30) / sd30` over the last 30 daily closes (today's close is the live price). `gap = (price - mean30) / price`.
- Chance the price is lower in H days: `sigmoid(a + b*z)`.
- Expected return over H days: `c0 + k*gap`.

| H (days) | a | b | c0 | k |
|---|---|---|---|---|
| 3 | -0.1664 | 0.1975 | 0.000665 | -0.1274 |
| 7 | -0.2479 | 0.2958 | 0.001494 | -0.2678 |
| 14 | -0.3477 | 0.3156 | 0.002677 | -0.3726 |

Selling when `z >= 1.5` got a price 0.25% above the following 14-day average,
against 0.10% below it for a random day. The edge is small in percent and
plays out over days, not minutes.

## Rules

- Level: HIGH when `z >= 1`, LOW when `z <= -1`, otherwise MID. Fewer than 20 daily closes in the last 30 days means no signal yet.
- Sensitivity sets the sell threshold: Aggressive 1.0, Balanced 1.5 (default), Patient 2.0.
- Benefit blocks: with protection on (default), the shares needed for the increments currently held are never offered for sale. Active stocks need `R * (2^n - 1)` shares for n increments; passive stocks have one block of `R`.
- Profit is measured per purchase (API transactions), after Torn's 0.1% sell fee. Torn sells the newest purchase first (Torn wiki patch note), so Marlin walks purchases newest to oldest and proposes the stretch with the highest total profit. A sale that would lose money overall is never proposed. (Changed during the build: the first draft assumed cheapest first.)
- Verdicts for a held stock: SELL (at or over the threshold with profitable sellable shares), WATCH (within 0.5 of the threshold), WAIT (below the buy price, or LOW), HOLD (everything else, including block-only holdings).
- Each stock also shows how often "HIGH at the threshold, lower 7 days later" was true for that stock in its own stored history. Tested during the build: this per-stock record does not predict the next signal (58-61% in every bucket), so it is shown as context with a small-sample note and does not change the odds.

## Data and limits

- `GET /v2/torn/stocks` (Public) once a minute, `GET /v2/user/stocks` (Limited) every 5 minutes or every 30 seconds on the stock page, `GET /v2/torn/{id}/stocks?cat=year|month` to fill daily history.
- Only while the tab is visible. Self-imposed cap of 30 calls a minute. Stops on invalid-key errors.
- Pauses, retry times, the rejected Torn PDA key and the recent-call list are stored (`marlin_net`) so the cap and back-off hold across tabs and page loads. (Added after review.)
- Advice is paused when prices are over 5 minutes old or holdings over 15 minutes old. (Added after review.)
- If the device cannot store the full history, 60 days per stock are kept instead and the panel says so. (Added after review.)
- Daily closes are stored on the device (about 400 days per stock) and kept current from the minute polls, so history is refetched only to fill gaps.

## How it is built (my calls)

- Follows Angler, Barracuda and Shark: one IIFE, a pure `Core` exported to Node for tests, GM_* with localStorage fallback, the Torn PDA key placeholder, the shared Report a bug flow.
- Transport: GM_xmlhttpRequest, then PDA_httpGet, then fetch.
- Panel and launcher live in a shadow root. Row strips are inserted before each stock row and re-synced by a debounced observer.
- Name: Marlin. Storage keys use the `marlin_` prefix.

## Approaches considered

1. **Mean reversion on Torn's own API history (chosen).** Backed by the test above, needs no server, one file.
2. **Trend or momentum signals.** Rejected: negative correlation with future returns at every horizon tested.
3. **A hosted collector with minute-level history.** Rejected for now: adds a server and a third party for an edge that plays out over days.

## Known limit

The stock page layout and the granularity of the API's chart history could not
be checked against a live logged-in Torn session from the build environment.
Row detection follows the selectors used by the public TornTools extension, and
history is resampled to daily closes whatever its granularity.

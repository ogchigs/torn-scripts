# Marlin — Torn Stock Desk Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship `marlin.user.js`, a read-only Torn stock sell advisor with a panel and stock-row badges, for Torn PDA and Tampermonkey.

**Architecture:** One IIFE. A pure `Core` object (model, lots, verdicts, parsing, formatting, bug-report helpers) is exported through `module.exports` for Node tests and returns before any browser code runs. The browser part owns storage, the API pump, a shadow-root panel and launcher, and the row strips on the stock page.

**Tech Stack:** Plain ES2019 JavaScript, no dependencies. `node --test` for Core, Playwright (pre-installed Chromium) for a mocked-page run.

**Spec:** `docs/superpowers/specs/2026-12-27-marlin-stock-desk-design.md`

## Global Constraints

- Advice only: no clicks, no input filling, no requests to www.torn.com.
- API: GET only, api.torn.com only, only while `document.visibilityState === 'visible'`, at most 30 calls a minute, drop the key on Torn error codes 1, 2, 10, 13, 18, back off 60 s on code 5.
- Source contains no smart quotes (U+2018, U+2019, U+201C, U+201D) and compiles after Torn PDA's wrapper and key substitution.
- Header: `@updateURL` / `@downloadURL` on `main`, `@connect api.torn.com` and `@connect deepwater-discord-bot.grassyknoll.workers.dev`, `@version 1.0.0`.
- The source never contains the strings `Orca` or `orca` (enforced by `tests/bug-report.test.mjs`).
- Model constants, thresholds, fee and verdict rules are exactly those in the spec.
- Storage keys: `marlin_api_key`, `marlin_settings`, `marlin_hist`, `marlin_cache`, `marlin_ui`, `marlin_bug_report`.

## Review Focus

- A stock with fewer than 20 daily closes in the last 30 days: no signal, verdict text says history is still loading, never a SELL.
- Holdings exactly at a block boundary (`shares == R`, `shares == 3R`): zero sellable shares while protection is on.
- A purchase bought above the current price mixed with cheaper ones: only the cheaper ones are offered, and the share count never exceeds sellable shares.
- API history at any granularity (minute, hourly, daily, weekly points; unsorted; duplicates): one close per UTC day, the latest point wins.
- Torn re-rendering the stock list: strips are neither duplicated nor left orphaned, and the row's next sibling stays untouched.

---

### Task 1: Core model, holdings and verdicts

**Files:**
- Create: `marlin.user.js` (header, IIFE, `Core`, Node export)
- Test: `tests/marlin.test.mjs`

**Interfaces (produced):**
- `Core.VERSION = '1.0.0'`, `Core.MODEL`, `Core.SELL_FEE = 0.001`, `Core.SENSITIVITY = {aggressive: 1, balanced: 1.5, patient: 2}`, `Core.MIN_DAYS = 20`, `Core.WINDOW = 30`, `Core.HIST_KEEP_DAYS = 400`
- `dayOf(tsSec) -> int`
- `mergeDaily(store, points) -> store` where store is `{[day]: [tsSec, price]}` and points are `[{timestamp, price}]`; latest timestamp per day wins; prunes to `HIST_KEEP_DAYS`
- `windowCloses(store, today, livePrice) -> number[]` (closes for the 30 days ending today, missing days skipped, today's value is `livePrice` when given)
- `signal(closes) -> {z, gap, mean, sd, n} | null`
- `forecast(sig, h) -> {pDown, expReturn}`
- `trackRecord(store, sellZ, h) -> {hits, n}`
- `protectedShares(shares, requirement, passive) -> int`
- `lotPlan(transactions, price, maxShares) -> {shares, profit, proceeds, lots: [{shares, price, profit}]}`
- `advise(stock, holding, sig, settings) -> {verdict, level, shares, profit, proceeds, protectedShares, sellable, pDown7, lots, text}`; verdict is one of `SELL`, `WATCH`, `WAIT`, `HOLD`, `NODATA`, `NONE` (not held)
- `rankAdvice(list) -> list` (SELL by profit desc, then WATCH by profit desc, then the rest by value desc)
- `mergeSettings(saved) -> {sensitivity, protectBlocks, rowBadges}`
- `fmtMoney(n)`, `fmtShares(n)`, `fmtPct(x, digits)`

- [ ] **Step 1:** Write failing tests in `tests/marlin.test.mjs`: model matches the spec table (`forecast` at `z = 2`, `h = 7` gives `pDown` 0.585 ± 0.005; at `z = -2` gives 0.302 ± 0.005); `signal` returns null under 20 closes; `mergeDaily` keeps the latest point per UTC day from unsorted minute, daily and weekly inputs; `protectedShares(3_000_000, 1_000_000, false) === 3_000_000`, `(2_999_999, 1_000_000, false) === 1_000_000`, `(5_000_000, 1_000_000, true) === 1_000_000`, `(999_999, 1_000_000, false) === 0`; `lotPlan` skips a losing purchase, caps at `maxShares`, nets the 0.1% fee; `advise` yields SELL / WATCH / WAIT / HOLD / NODATA for the spec's cases and never offers protected shares; `trackRecord` counts hits on a synthetic saw-tooth series.
- [ ] **Step 2:** Run `node --test tests/marlin.test.mjs`. Expected: fails, module missing.
- [ ] **Step 3:** Implement `Core` in `marlin.user.js`.
- [ ] **Step 4:** Run the tests. Expected: pass.
- [ ] **Step 5:** Commit.

### Task 2: API parsing, pacing, row detection, bug-report helpers

**Files:**
- Modify: `marlin.user.js`
- Modify: `tests/marlin.test.mjs`, `tests/bug-report.test.mjs` (add `{ file: 'marlin.user.js', name: 'Marlin', version: '1.0.0' }`)

**Interfaces (produced):**
- `parseTornStocks(json) -> {[id]: {id, name, acronym, price, requirement, passive, benefit}}`
- `parseUserStocks(json) -> {[id]: {id, shares, increment, transactions: [{shares, price, timestamp}]}}`
- `parseHistory(json) -> [{timestamp, price}]`
- `historyNeed(store, today, lastFetchSec, nowSec) -> 'year' | 'month' | null` (`year` when the store has under 60 days; `month` when any of the last 30 days is missing and the last fetch is over 6 h old)
- `allowApiCall(history, nowMs) -> {ok, history}` (30 per 60 s)
- `shouldDropKey(code)`, `keyLooksValid(key)`
- `rowStockId(el) -> int | null` (numeric `id` attribute, else a logo `src` acronym looked up in a supplied map)
- Bug helpers copied verbatim from `gk-oc-assistant.user.js` (Core lines for `BUG_REPORT_*` through `isBugMailCompose`).

- [ ] **Step 1:** Write failing tests for each function with fixture JSON shaped like the v2 schemas (`TornStocksResponse`, `UserStocksResponse`, `TornStockDetailedResponse`), malformed and empty inputs, and add Marlin to the bug-report script list.
- [ ] **Step 2:** Run both test files. Expected: fail.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `node --test tests/marlin.test.mjs tests/bug-report.test.mjs`. Expected: pass.
- [ ] **Step 5:** Commit.

### Task 3: Browser runtime (storage, key, API pump, state)

**Files:**
- Modify: `marlin.user.js`
- Test: `tests/marlin.test.mjs` (source-level checks)

- [ ] **Step 1:** Add tests: source compiles as-is and after Torn PDA's `adaptBody` + `wrapSource` (as in `grassy-knoll-hq/tests/candle-pda-compat.test.js`); no smart quotes; header has the required `@grant`, `@connect`, `@match`, update URLs; source has no `.click(` call and no `www.torn.com` request (`fetch(` and transport calls only target `api.torn.com` or the bug-report URL).
- [ ] **Step 2:** Implement `store`, key handling (manual key, Torn PDA key when 16 alphanumerics), `apiGet(path, params)` over GM_xmlhttpRequest → PDA_httpGet → fetch with `key` as a query parameter and `comment=Marlin`, the 15 s tick (stocks 60 s, holdings 300 s or 60 s on the stock page), the history pump (one request per 2.5 s, held stocks first), shared cache in `marlin_cache`, and `recompute()` producing the advice list.
- [ ] **Step 3:** Run the tests. Expected: pass.
- [ ] **Step 4:** Commit.

### Task 4: Panel, launcher, row strips

**Files:**
- Modify: `marlin.user.js`
- Create: `tests/marlin-harness.mjs` (Playwright: mock Torn stock page, mocked `api.torn.com`, real price history fixtures in `tests/fixtures/marlin/`)

- [ ] **Step 1:** Implement the shadow-root launcher (draggable, sell-count bubble), the panel with Sell list / All stocks / Settings, the Report a bug button, and row strips inserted before each `#stockmarketroot ul[class*='stock___']`, re-synced by a 300 ms debounced observer.
- [ ] **Step 2:** Write the harness: load the mocked page at desktop (1280x800) and phone (390x844) sizes, inject the script, assert one strip per row, no duplicates after the list is re-rendered, the row's next sibling is still its dropdown, the Sell list shows the expected SELL for a fixture holding, no SELL is shown for a block-only holding, and the PDA-wrapped build starts with the injected key. Save screenshots.
- [ ] **Step 3:** Run `node tests/marlin-harness.mjs`. Expected: all checks pass.
- [ ] **Step 4:** Commit.

### Task 5: Docs and release wiring

**Files:**
- Modify: `README.md` (Marlin section: what it does, install URL, key level, tests), `SYNC.md` (not listed on Greasy Fork, updates from `main`)

- [ ] **Step 1:** Write both sections.
- [ ] **Step 2:** Run every test: `node --check marlin.user.js && node --test tests/marlin.test.mjs tests/bug-report.test.mjs && node tests/marlin-harness.mjs`.
- [ ] **Step 3:** Commit, push the branch, open a draft pull request.

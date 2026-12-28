# torn-scripts

Personal Torn userscripts. Each script is self-contained and installs from its raw GitHub URL on `main`. Deepwater Services scripts use ocean names: Angler, Barracuda, Marlin, and Shark.

## Report a bug

Every userscript has a **Report a bug** button. It copies a redacted diagnostics report, shows that report in a dialog, and lets you type an optional **What happened?** note. **Send to Discord** posts the redacted report to Deepwater Services. If send fails or is rate-limited, **Copy diagnostics** and **Open Torn Mail** to OGChigs [2133812](https://www.torn.com/messages.php#/p=compose&XID=2133812) stay available. API keys, tokens, cookies, and webhook URLs are stripped before the report is shown, copied, or sent.

```bash
node --test tests/bug-report.test.mjs
```

## Angler — Torn Warrants & Arrests

`twin.user.js` is Angler, the Deepwater Services warrant and arrest helper (formerly TWIN). Version 1.9.5 estimates Detective Agency wanted rewards on Advanced Search, player profiles, and attack pages. Saved-target **Attack** links use Torn's current `page.php?sid=attack` address. The filename stays `twin.user.js` so existing Tampermonkey and Torn PDA installs keep auto-updating. Saved API keys and settings stay on the existing `twin_*` storage keys. On Tampermonkey, click **API Key** or **Set Torn API Key**, or use the Tampermonkey menu item **Set Torn API Key**. A Public key is enough. Torn PDA can still inject its key automatically.

Install: [twin.user.js](https://raw.githubusercontent.com/ogchigs/torn-scripts/main/twin.user.js)

Tests:

```bash
node --check twin.user.js
node twin/test-model.mjs
```

## Shark - Torn Poker HUD

`poker-hud.user.js` is a strictly read-only Texas Hold'em HUD for Torn PDA and desktop Tampermonkey / Violentmonkey. Version 2.3.3 keeps every read on the visible table DOM. Shark does not use the Torn API and does not need an API key. The only network call is an optional bug report you send yourself.

- Live win equity, pot odds, clean outs, SPR, and a color-coded FOLD / CHECK / CALL / RAISE pill
- Optional on-screen glow on Torn's matching action button for the current Shark recommendation
- Profile-weighted villain ranges from VPIP, PFR, 3-bet, and AFq, preflop and postflop
- Exploitative advice vs NIT / FISH / CALLING STATION / MANIAC / LAG, with implied odds and exact dollar bet sizing
- Board-danger warnings for 4-flushes, 4-straights, paired boards, and counterfeited two pair
- Automatic showdown hand memory (last 8 revealed holdings per opponent)
- Table softness score (JUICY / SOFT / NEUTRAL / TOUGH / SHARK TANK) for table selection
- Persistent opponent profiler (VPIP, PFR, 3-bet, AFq, fold-to-bet, style tags, notes) stored on this device
- Session hand count and P&L, with a mugger reminder if the stack grows a lot
- No API key, no Torn API calls, no automated clicks

Install: [poker-hud.user.js](https://raw.githubusercontent.com/ogchigs/torn-scripts/main/poker-hud.user.js)

Tests:

```bash
node --check poker-hud.user.js
node --test tests/poker-hud.test.mjs
```

## Barracuda

`mug-desk.user.js` is the personal mugging helper. Version 1.5.13 watches Russian Roulette and Hold'em tables from the open page only, then shows a one-tap Attack banner with FFScouter battle-stat estimates. Attack links use Torn's current `page.php?sid=attack` address. On Tampermonkey, open Barracuda and click **API Key** or **Set Torn API Key**, or use the Tampermonkey menu item **Set Torn API Key**. Barracuda needs a Limited Access key. Torn PDA can still inject its key automatically. Attack and Profile stay ordinary links you tap yourself. Switching Hold'em rooms resets the exit monitor so a table change does not fire cash-out alerts. Radar access is paid by sending Xanax to OGChigs [2133812] with the message Barracuda. Settings shows subscription status, remaining time, expiry, and Xanax credited.

Tests:

```bash
node --check mug-desk.user.js
node --test tests/mug-desk.test.mjs
```

**Deepwater NPC Loot** (`deepwater-npc-loot.user.js`) — Install: [deepwater-npc-loot.user.js](https://raw.githubusercontent.com/ogchigs/torn-scripts/main/deepwater-npc-loot.user.js)

## Marlin - Torn Stock Desk

`marlin.user.js` is a buy and sell advisor for the Torn stock market, for Torn PDA and desktop Tampermonkey / Violentmonkey. Version 1.1.0 only advises: it never clicks, types or trades on the stock market. (The shared Report a bug flow can prefill your own bug report in Torn Mail after you tap Open Torn Mail.) Public prices and daily history come from Orca when that feed is fresh; otherwise Marlin falls back to the Torn API. Your holdings and cash stay on your device and are never sent to Orca.

- A badge above every row on the stock market page: **Buy**, **Sell**, **Take Profit**, **Watch**, or **Hold**, plus a one-line reason
- Marlin only runs on Torn's stock market page (`page.php?sid=stocks`). A **Marlin** button there shows sell and buy counts (for example `2S / 3B`). It opens a panel with:
  - **Buy list**: stocks ranked by expected 14-day gain after the 0.1% sell fee, with falling-knife warnings, cash-block yearly yield, and an optional budget split
  - **Sell list**: what to sell now, exactly how many shares, the profit after Torn's 0.1% fee, sell-target prices, take-profit alerts, and rotation hints
  - **All stocks**: every stock's chance of being lower in 3, 7 and 14 days, with a sort picker
  - **Settings**: API key, when to say Sell, take-profit level, benefit block protection, row badges, and whether prices came from Orca or Torn direct
- Benefit blocks are protected by default: shares a block needs are never offered for sale. If a protected block is at the sell level and in profit, Marlin still shows the sell signal so you can decide
- A sale that would lose money is never suggested
- Advice is paused, not left on screen, when the data behind it is old: prices over 5 minutes or holdings over 15 minutes

How it predicts: Torn stocks drift back toward their 30-day average. Marlin measures how far each price sits above or below that average and turns it into odds, using a model fitted on about four years of daily prices for every stock and checked on the half of that history it was not fitted on. The edge is real but small: a balanced Sell signal was followed by a lower price 7 days later about 60% of the time, and selling on it beat selling on a random day by roughly a third of a percent. It needs 20 days of price history per stock.

Marlin needs a Limited Access key to read your stocks, what you paid, and cash on hand. With a Public key the forecasts still work, without the sell list. On Tampermonkey, open Marlin and go to **Settings**, or use the Tampermonkey menu item **Set Torn API Key**. Torn PDA can inject its key automatically. The key, holdings, cash and price history stay on your device. Torn API calls go only to `api.torn.com`, only while a Torn tab is visible, and stay under 30 a minute.

Install: [marlin.user.js](https://raw.githubusercontent.com/ogchigs/torn-scripts/main/marlin.user.js)

Tests:

```bash
node --check marlin.user.js
node --test tests/marlin.test.mjs
node tests/marlin-harness.mjs
```

The harness needs Playwright with Chromium. It loads the script into a mocked stock market page (desktop, phone and the Torn PDA build) with a mocked API.

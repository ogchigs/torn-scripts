# torn-scripts

Personal Torn userscripts. Each script is self-contained and installs from its raw GitHub URL on `main`. Deepwater Services scripts use ocean names: Angler, Marlin, and Shark.

## Report a bug

Every userscript has a **Report a bug** button. It copies a redacted diagnostics report, shows that report in a dialog, and lets you type an optional **What happened?** note. **Send to Discord** posts the redacted report to Deepwater Services. If send fails or is rate-limited, **Copy diagnostics** and **Open Torn Mail** to OGChigs [2133812](https://www.torn.com/messages.php#/p=compose&XID=2133812) stay available. API keys, tokens, cookies, and webhook URLs are stripped before the report is shown, copied, or sent.

```bash
node --test tests/bug-report.test.mjs
```

## Grassy Knoll OC Assistant

`gk-oc-assistant.user.js` is the Grassy Knoll organized-crime helper for the faction Crimes tab. Version 1.4.4 keeps one CPR label on each role slot, reuses that label on later repaints, and wraps the slot header line inside the column on a narrow Torn PDA screen.

Install: [gk-oc-assistant.user.js](https://raw.githubusercontent.com/ogchigs/torn-scripts/main/gk-oc-assistant.user.js)

Tests:

```bash
node --check gk-oc-assistant.user.js
node --test tests/gk-oc-assistant.test.mjs
```

The slot tests need Playwright with Chromium or Chrome. They load the script into a mocked crimes page at 390px.

## Angler — Torn Warrants & Arrests

`twin.user.js` is Angler, the Deepwater Services warrant and arrest helper (formerly TWIN). Version 1.9.6 estimates Detective Agency wanted rewards on Advanced Search, player profiles, and attack pages. Saved-target **Attack** links use Torn's current `page.php?sid=attack` address. The filename stays `twin.user.js` so existing Tampermonkey and Torn PDA installs keep auto-updating. Saved API keys and settings stay on the existing `twin_*` storage keys. On Tampermonkey, click **API Key** or **Set Torn API Key**, or use the Tampermonkey menu item **Set Torn API Key**. A Public key is enough. Torn PDA can still inject its key automatically.

Install: [twin.user.js](https://raw.githubusercontent.com/ogchigs/torn-scripts/main/twin.user.js)

Tests:

```bash
node --check twin.user.js
node twin/test-model.mjs
```

## Shark - Torn Poker HUD

`poker-hud.user.js` is a strictly read-only Texas Hold'em HUD for Torn PDA and desktop Tampermonkey / Violentmonkey. Version 2.6.0 keeps every read on the visible table DOM. Shark does not use the Torn API and does not need an API key. Hands you play are saved on this device and sent to Deepwater so Shark can improve; turn **Share my hands to improve Shark** off in settings to stop both saving and sending. No API keys or passwords are sent. Bug reports still send only when you tap Send to Discord.

- Live win equity, pot odds, clean outs, SPR, and a color-coded FOLD / CHECK / CALL / RAISE pill
- Short reason line for the current spot, such as a 3-bet, isolation raise, small c-bet, or SPR commit
- Opening, 3-bet, 4-bet, and blind-defense charts for 2- to 9-handed tables, with unique seat labels
- Limper isolation sizing, overlimp advice in position, and big-blind checks with junk
- Postflop c-bet size and frequency by board texture, position, and opponent count, plus MDF bluff-catching
- Stack-depth plan: SPR commitment on the flop, and push/fold advice at about 20bb or less
- Optional bankroll and session stop-loss in settings, with buy-in guidance for the current table
- Optional on-screen glow on Torn's matching action button for the current Shark recommendation
- Profile-weighted villain ranges from VPIP, PFR, 3-bet, and AFq, preflop and postflop
- Exploitative advice vs NIT / FISH / CALLING STATION / MANIAC / LAG, with implied odds and exact dollar bet sizing
- Board-danger warnings for 4-flushes, 4-straights, paired boards, and counterfeited two pair
- Automatic showdown hand memory (last 8 revealed holdings per opponent)
- Table softness score (JUICY / SOFT / NEUTRAL / TOUGH / SHARK TANK) for table selection
- Persistent opponent profiler (VPIP, PFR, 3-bet, AFq, fold-to-bet, style tags, notes) stored on this device
- Opponent tells from timing, bet size versus showdowns, and a decaying tilt window, with a settings toggle that starts on
- Session hand count and P&L that survive a page reload, and reset after 6 hours away
- Hand history saved on this device (about the last 2,000 hands) and shared with Deepwater by default, with Export hands in settings
- No API key, no Torn API calls, no automated clicks

Install: [poker-hud.user.js](https://raw.githubusercontent.com/ogchigs/torn-scripts/main/poker-hud.user.js)

Tests:

```bash
node --check poker-hud.user.js
node --test tests/poker-hud.test.mjs
node tests/poker-hud-harness.mjs
```

The harness needs Playwright with Chromium. It loads Shark onto a mocked Hold'em table at phone and desktop widths.

**Deepwater NPC Loot** (`deepwater-npc-loot.user.js`) — Install: [deepwater-npc-loot.user.js](https://raw.githubusercontent.com/ogchigs/torn-scripts/main/deepwater-npc-loot.user.js)

## Marlin - Torn Stock Desk

`marlin.user.js` is a buy and sell advisor for the Torn stock market, for Torn PDA and desktop Tampermonkey / Violentmonkey. Version 1.1.1 only advises: it never clicks, types or trades on the stock market. (The shared Report a bug flow can prefill your own bug report in Torn Mail after you tap Open Torn Mail.) Public prices and daily history come from Orca when that feed is fresh; otherwise Marlin falls back to the Torn API. Your holdings and cash stay on your device and are never sent to Orca.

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

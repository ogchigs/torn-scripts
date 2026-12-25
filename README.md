# torn-scripts

Personal Torn userscripts. Each script is self-contained and installs from its raw GitHub URL on `main`.

## Shark - Torn Poker HUD

`poker-hud.user.js` is a 100% local, strictly read-only Texas Hold'em HUD for Torn PDA and desktop Tampermonkey / Violentmonkey. Version 2.1.0 keeps every read on the visible table DOM.

- Live win equity, pot odds, clean outs, SPR, and a color-coded FOLD / CHECK / CALL / RAISE pill
- Optional on-screen glow on Torn's matching action button for the current Shark recommendation
- Profile-weighted villain ranges from VPIP, PFR, 3-bet, and AFq, preflop and postflop
- Exploitative advice vs NIT / FISH / CALLING STATION / MANIAC / LAG, with implied odds and exact dollar bet sizing
- Board-danger warnings for 4-flushes, 4-straights, paired boards, and counterfeited two pair
- Automatic showdown hand memory (last 8 revealed holdings per opponent)
- Table softness score (JUICY / SOFT / NEUTRAL / TOUGH / SHARK TANK) for table selection
- Persistent opponent profiler (VPIP, PFR, 3-bet, AFq, fold-to-bet, style tags, notes) stored on this device
- Session hand count and P&L, with a mugger reminder if the stack grows a lot
- No API key, no network requests, no automated clicks

Install: [poker-hud.user.js](https://raw.githubusercontent.com/ogchigs/torn-scripts/main/poker-hud.user.js)

Tests:

```bash
node --check poker-hud.user.js
node --test tests/poker-hud.test.mjs
```

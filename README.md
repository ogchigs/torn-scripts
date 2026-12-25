# torn-scripts

Personal Torn userscripts. Each script is self-contained and installs from its raw GitHub URL on `main`.

## Shark - Torn Poker HUD

`poker-hud.user.js` is a 100% local, strictly read-only Texas Hold'em HUD for Torn PDA and desktop Tampermonkey / Violentmonkey.

- Live win equity, pot odds, clean outs, SPR, and a color-coded FOLD / CHECK / CALL / RAISE pill
- Persistent opponent profiler (VPIP, PFR, 3-bet, AFq, fold-to-bet, style tags, notes) stored on this device
- Session hand count and P&L, with a mugger reminder if the stack grows a lot
- No API key, no network requests, no automated clicks

Install: [poker-hud.user.js](https://raw.githubusercontent.com/ogchigs/torn-scripts/main/poker-hud.user.js)

Tests:

```bash
node --check poker-hud.user.js
node --test tests/poker-hud.test.mjs
```

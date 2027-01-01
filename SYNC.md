# Greasy Fork synchronization

Published userscripts are maintained in this repository on `main`. Use the raw GitHub URLs for the existing Greasy Fork listings. Webhook delivery should be verified in repository settings.

- `gk-war-targets.user.js` — Greasy Fork 608703
- `gk-oc-assistant.user.js` — Greasy Fork 608704. Version 1.4.4. Tests live in `tests/gk-oc-assistant.test.mjs`.
- `gk-company-desk.user.js` — not listed on Greasy Fork. Installs and updates directly from the raw GitHub URL (its `@updateURL`/`@downloadURL` point at `main`). Docs and tests are in `company-desk/`.
- `twin.user.js` (Angler, formerly TWIN) — not listed on Greasy Fork. Installs and updates directly from the raw GitHub URL (its `@updateURL`/`@downloadURL` point at `main`). Docs and tests are in `twin/`. Ready to link to Greasy Fork when desired.
- `poker-hud.user.js` — not listed on Greasy Fork. Installs and updates directly from the raw GitHub URL (its `@updateURL`/`@downloadURL` point at `main`). Tests live in `tests/poker-hud.test.mjs` and `tests/poker-hud-harness.mjs`.
- `marlin.user.js` (Marlin) — not listed on Greasy Fork. Installs and updates directly from the raw GitHub URL (its `@updateURL`/`@downloadURL` point at `main`). Tests live in `tests/marlin.test.mjs` and `tests/marlin-harness.mjs`.

Webhook configuration requires `application/json` and push events.

# Barracuda Radar Worker

Lightweight 24/7 Cloudflare Worker that watches Weav3r bazaar snapshots and Torn Exchange traders, scores mug targets, and posts Discord alerts. Zero runtime npm dependencies.

The cron fires every minute. Each tick rotates `ITEMS_PER_TICK` items from `WATCH_ITEMS` so Weav3r stays under its 10 requests/minute/IP limit. Torn profile and job lookups are capped per tick to stay under the 100 calls/minute API limit. Xanax subscription payments are checked at most every 5 minutes. Torn Exchange is polled at most every 5 minutes and backs off 5 → 10 → 20 → 30 minutes after a failure.

The Worker name stays `mug-radar-worker` so the live URL, KV namespace, and secrets remain unchanged.

## Prerequisites

- A Cloudflare account
- [Wrangler](https://developers.cloudflare.com/workers/wrangler/) (`npm install -g wrangler`) or Cloudflare Workers Builds connected to this repo
- A Torn API key with **Public** access for profile + job, and **Full** access if you want automatic Xanax payment checks
- A Discord channel webhook

## 1. Create a Discord webhook

1. Open the Discord channel that should receive alerts.
2. Channel settings → Integrations → Webhooks → New Webhook.
3. Copy the webhook URL. Treat it as a secret.

## 2. Create the `RADAR_KV` namespace

From `radar-worker/`:

```bash
npx wrangler kv namespace create RADAR_KV
npx wrangler kv namespace create RADAR_KV --preview
```

Paste the returned `id` and `preview_id` into `wrangler.toml`, then uncomment the `[[kv_namespaces]]` block:

```toml
[[kv_namespaces]]
binding = "RADAR_KV"
id = "REPLACE_WITH_YOUR_KV_NAMESPACE_ID"
preview_id = "REPLACE_WITH_YOUR_KV_PREVIEW_ID"
```

The worker still runs if KV is unbound, but reject cache, alert cooldown, item cursor, bazaar snapshots, billing, and sessions will not survive isolate restarts.

## 3. Set Worker secrets

Never put these values in `wrangler.toml` or source control.

```bash
npx wrangler secret put TORN_API_KEY
npx wrangler secret put DISCORD_WEBHOOK_URL
```

Optional:

```bash
npx wrangler secret put FFSCOUTER_KEY
npx wrangler secret put ADMIN_TOKEN
npx wrangler secret put FEED_TOKEN
npx wrangler secret put EXCHANGE_TORN_API_KEY
```

| Secret | Required | Purpose |
| --- | --- | --- |
| `TORN_API_KEY` | yes | Torn profile/job lookups and Xanax payment logs. Used for Torn Exchange only when `EXCHANGE_TORN_API_KEY` is unset |
| `EXCHANGE_TORN_API_KEY` | no | Separate Public Torn key for Torn Exchange `active_traders`. Prefer this so Exchange traffic does not share the Full Access payment key |
| `DISCORD_WEBHOOK_URL` | yes | Alert destination |
| `FFSCOUTER_KEY` | no | Batch Fair Fight / battle-stat estimates |
| `ADMIN_TOKEN` | no | Protects `POST /test` and `/admin/*`. If unset, those routes return 403. Also accepted by `/feed` and `/sync` |
| `FEED_TOKEN` | no | Protects `GET /feed` and `POST /sync` when subscription checks are off. Barracuda sends a session token after `/auth/verify` |

Safe defaults live in `[vars]` in `wrangler.toml` (`WATCH_ITEMS`, `MIN_SALE_VALUE`, `SKIP_FACTION_ID`, billing prices, and the rest). Change those in the dashboard or in `wrangler.toml`; they are not secrets.

`POST /auth/verify` accepts a subscriber Torn API key only long enough to read `/v2/user/basic`. The key is discarded immediately and is never stored or logged.

## 4. Deploy

```bash
cd radar-worker
npx wrangler deploy
```

Cloudflare Workers Builds: set the root directory to `radar-worker`, leave the build command empty, and use `npx wrangler deploy` as the deploy command. Add the same secrets in the Workers Builds settings.

After deploy:

- `GET /health` reports `service: "barracuda"` plus whether the Torn key, Discord webhook, KV binding, and FFScouter key are present, plus `feedItems`, `feedToken`, `paymentSyncOk`, `lastPaymentOkAt`, a safe `paymentSyncError`, and `exchangeHealth` (`lastOkAt`, `lastError`, `nextRetryAt`).
- `POST /auth/verify` with `{ "tornKey": "..." }` returns a session token and license status, including `totalXanax`, `expiresAt`, `daysLeft`, and `paymentSyncOk`. The route is rate-limited per IP and per key, and each Torn player ID keeps at most one active session.
- `GET /license`, `GET /auth/status`, and `GET /billing/status` read `Authorization: Bearer <token>` or `?token=` and return the current license. Sessions expire after 30 days on every authenticated request. `?refresh=1` asks for a Xanax payment check but still honors the 5-minute payment cooldown and is itself rate-limited.
- `GET /feed` returns the live alert list Barracuda polls for in-game pings. Optional `?since=<unixSec>` keeps only newer rows. When `REQUIRE_SUBSCRIPTION=true`, send a valid session token, `FEED_TOKEN`, or `ADMIN_TOKEN`. Unpaid callers get HTTP 402.
- `POST /sync` accepts `{ ignoreId?, muggedId?, muggedAt? }`. Ignores are stored per subscriber so one user cannot hide a target from everyone else. `muggedAt` is clamped to now. Same auth as `/feed`.
- `POST /test` with `Authorization: Bearer <ADMIN_TOKEN>` sends a sample Barracuda embed.
- `GET /admin/subscribers`, `POST /admin/grant`, and `POST /admin/revoke` require `ADMIN_TOKEN`.

CORS allows `https://www.torn.com` so the userscript can verify, read `/feed`, and post `/sync`.

```bash
curl https://mug-radar-worker.<your-subdomain>.workers.dev/health
curl -X POST https://mug-radar-worker.<your-subdomain>.workers.dev/auth/verify \
  -H "Content-Type: application/json" \
  -d '{"tornKey":"YOUR_KEY"}'
curl https://mug-radar-worker.<your-subdomain>.workers.dev/feed \
  -H "Authorization: Bearer $SESSION_TOKEN"
curl -X POST https://mug-radar-worker.<your-subdomain>.workers.dev/sync \
  -H "Authorization: Bearer $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"ignoreId":"12345"}'
curl -X POST https://mug-radar-worker.<your-subdomain>.workers.dev/test \
  -H "Authorization: Bearer $ADMIN_TOKEN"
```

## Local checks

```bash
node --check src/core.js src/index.js
node --test test/*.js
```

## Behaviour notes

- Weav3r alerts fire only on confirmed bazaar sales: a seller already in the previous snapshot whose quantity dropped by at least `MIN_SALE_VALUE`. First scans, new listings, and restocks update the snapshot and do not alert.
- Alerts fire only when status is `Okay` and Mug Score is at least `MIN_SCORE` (default 55).
- Own faction `14821`, Clothing Store employees (`HIDE_CLOTHING=true`), `MAX_FF`, and `MAX_LEVEL` are skipped and cached for `REJECT_TTL_SEC` (24h).
- The same target is not alerted again until `ALERT_COOLDOWN_SEC` (30 min) has passed.
- Qualifying Discord alerts are also stored in `alertFeed` (up to 25 rows, 30 minutes) for `GET /feed`.
- Barracuda can `POST /sync` an ignore or mug. Ignores hide that player from the ignoring subscriber's `/feed` for 24h. A mug starts a 12h cooldown, and a future `muggedAt` is clamped to now.
- Mug 2.0 range uses `MUG_MERITS` and `PLUNDER_PCT`. Clothing Store cuts the estimate to 25%.
- Barracuda Radar costs `PRICE_XANAX` Xanax every `PERIOD_DAYS` days, paid to `OWNER_NAME` [`OWNER_ID`]. Send the Xanax with the message `Barracuda` (common misspellings also credit). Blank messages, unrelated gifts, and other product names are ignored. Owner `2133812` is always licensed.
- Payment sync reads Torn v2 item-receive logs (`/v2/user/log?log=4103`). If that check fails, the Worker records the error, exposes `paymentSyncOk: false`, and sends a Discord alert at most once every 6 hours. Radar keeps running. Torn error 16 means `TORN_API_KEY` on `mug-radar-worker` needs a Full Access key.

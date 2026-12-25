# Mug Radar Worker

Lightweight 24/7 Cloudflare Worker that watches Weav3r bazaar snapshots and Torn Exchange traders, scores mug targets, and posts Discord alerts. Zero runtime npm dependencies.

The cron fires every minute. Each tick rotates `ITEMS_PER_TICK` items from `WATCH_ITEMS` so Weav3r stays under its 10 requests/minute/IP limit. Torn profile and job lookups are capped per tick to stay under the 100 calls/minute API limit.

## Prerequisites

- A Cloudflare account
- [Wrangler](https://developers.cloudflare.com/workers/wrangler/) (`npm install -g wrangler`) or Cloudflare Workers Builds connected to this repo
- A Torn API key with **Public** access (profile + job)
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

The worker still runs if KV is unbound, but reject cache, alert cooldown, item cursor, and bazaar snapshots will not survive isolate restarts.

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
```

| Secret | Required | Purpose |
| --- | --- | --- |
| `TORN_API_KEY` | yes | Torn profile/job lookups and Torn Exchange |
| `DISCORD_WEBHOOK_URL` | yes | Alert destination |
| `FFSCOUTER_KEY` | no | Batch Fair Fight / battle-stat estimates |
| `ADMIN_TOKEN` | no | Protects `POST /test`. If unset, `/test` returns 403. Also accepted by `/feed` and `/sync` |
| `FEED_TOKEN` | no | Protects `GET /feed` and `POST /sync`. Mug Desk sends it as `Authorization: Bearer …`. If unset, `/feed` is open and `/sync` returns 403 |

Safe defaults live in `[vars]` in `wrangler.toml` (`WATCH_ITEMS`, `MIN_SALE_VALUE`, `SKIP_FACTION_ID`, and the rest). Change those in the dashboard or in `wrangler.toml`; they are not secrets.

## 4. Deploy

```bash
cd radar-worker
npx wrangler deploy
```

Cloudflare Workers Builds: set the root directory to `radar-worker`, leave the build command empty, and use `npx wrangler deploy` as the deploy command. Add the same secrets in the Workers Builds settings.

After deploy:

- `GET /health` reports whether the Torn key, Discord webhook, KV binding, and FFScouter key are present, plus `feedItems` and `feedToken`.
- `GET /feed` returns the live alert list Mug Desk polls for in-game pings. Optional `?since=<unixSec>` keeps only newer rows. If `FEED_TOKEN` or `ADMIN_TOKEN` is set, send `Authorization: Bearer <token>` or `?token=<token>`.
- `POST /sync` accepts `{ ignoreId?, muggedId?, muggedAt? }` from Mug Desk so Discord skips a player Ken ignored (24h) or just mugged (12h). Requires `FEED_TOKEN` or `ADMIN_TOKEN`.
- `POST /test` with `Authorization: Bearer <ADMIN_TOKEN>` sends a sample embed.

CORS allows `https://www.torn.com` so the userscript can read `/feed` and post `/sync`.

```bash
curl https://mug-radar-worker.<your-subdomain>.workers.dev/health
curl https://mug-radar-worker.<your-subdomain>.workers.dev/feed \
  -H "Authorization: Bearer $FEED_TOKEN"
curl -X POST https://mug-radar-worker.<your-subdomain>.workers.dev/sync \
  -H "Authorization: Bearer $FEED_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"ignoreId":"12345"}'
curl -X POST https://mug-radar-worker.<your-subdomain>.workers.dev/test \
  -H "Authorization: Bearer $ADMIN_TOKEN"
```

## Local checks

```bash
node --check src/core.js src/index.js
node --test test/core.test.js
```

## Behaviour notes

- Alerts fire only when status is `Okay` and Mug Score is at least `MIN_SCORE` (default 55).
- Own faction `14821`, Clothing Store employees (`HIDE_CLOTHING=true`), `MAX_FF`, and `MAX_LEVEL` are skipped and cached for `REJECT_TTL_SEC` (24h).
- The same target is not alerted again until `ALERT_COOLDOWN_SEC` (30 min) has passed.
- Qualifying Discord alerts are also stored in `alertFeed` (up to 25 rows, 30 minutes) for `GET /feed`.
- Mug Desk can `POST /sync` an ignore or mug so the Worker stops alerting on that player.
- Mug 2.0 range uses `MUG_MERITS` and `PLUNDER_PCT`. Clothing Store cuts the estimate to 25%.

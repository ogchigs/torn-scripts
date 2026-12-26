# Angler arrest telemetry collector

Optional Cloudflare Worker + D1 collector for Angler v1.7.0 anonymous arrest calibration payloads.

Angler ships with telemetry **off**. Nothing is sent until a user turns on **Share anonymous arrest calibration data** and pastes this collector's URL in Angler Settings.

## What is stored

Only the allowlisted calibration fields:

- `target_id`
- `arrest_ts`
- `actual_payout`
- `pre_arrest_crime_deltas`
- `days_since_jail`
- `skills`
- `crime_version`
- `script_version`

The worker rejects API keys, usernames, private logs, and any extra field. Client IPs are stored only as a SHA-256 hash for rate limiting (30 requests per 60 seconds).

## Deploy on your Cloudflare account

1. Install Wrangler if needed: `npm install -g wrangler`
2. Log in: `npx wrangler login`
3. Create the D1 database:

   ```bash
   npx wrangler d1 create twin-arrest-telemetry
   ```

4. Copy `wrangler.toml.example` to `wrangler.toml` and paste the `database_id` from the create command.
5. Apply the schema:

   ```bash
   npx wrangler d1 execute twin-arrest-telemetry --remote --file=./schema.sql
   ```

6. Deploy:

   ```bash
   npx wrangler deploy
   ```

7. Copy the worker URL and append `/v1/arrests`, for example:

   `https://twin-arrest-telemetry.<your-subdomain>.workers.dev/v1/arrests`

8. In Angler Settings, paste that URL, turn on anonymous arrest sharing, and save.

## Local check

```bash
npx wrangler d1 execute twin-arrest-telemetry --local --file=./schema.sql
npx wrangler dev
```

Then POST a sample payload to `http://127.0.0.1:8787/v1/arrests`.

## Notes

- Keep `wrangler.toml` out of git if it contains account-specific ids. The example file is the template.
- The collector does not receive Torn API keys. Angler never sends the key, username, or diagnostics logs.
- Data is used solely to calibrate Angler warrant accuracy.

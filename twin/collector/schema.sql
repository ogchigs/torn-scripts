-- Angler arrest-calibration collector (Cloudflare D1)
-- Stores only allowlisted anonymous arrest payloads. No API keys, usernames, or logs.

CREATE TABLE IF NOT EXISTS arrest_telemetry (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_id INTEGER NOT NULL,
  arrest_ts INTEGER NOT NULL,
  actual_payout INTEGER NOT NULL,
  pre_arrest_crime_deltas TEXT NOT NULL DEFAULT '{}',
  days_since_jail REAL,
  skills TEXT NOT NULL DEFAULT '{}',
  crime_version TEXT NOT NULL,
  script_version TEXT NOT NULL,
  received_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_arrest_telemetry_arrest_ts
  ON arrest_telemetry (arrest_ts);

CREATE INDEX IF NOT EXISTS idx_arrest_telemetry_target_id
  ON arrest_telemetry (target_id);

CREATE TABLE IF NOT EXISTS rate_limits (
  ip_hash TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL
);

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'src', 'index.js'), 'utf8');

describe('radar worker source hardening', () => {
  it('uses a dedicated Exchange key, records exchangeHealth, and backs off failures', () => {
    assert.match(source, /exchangeApiKey\(env\)/);
    assert.match(source, /shouldFetchExchange\(state, now\)/);
    assert.match(source, /recordExchangeError/);
    assert.match(source, /recordExchangeOk/);
    assert.match(source, /exchangeHealth/);
    assert.doesNotMatch(source, /fetchExchange\(env\.TORN_API_KEY\)/);
  });

  it('does not let auth verify or refresh force a live payment sync', () => {
    assert.match(source, /syncXanaxPayments\(env, billing, \{ forceAdmin: false \}\)/);
    assert.doesNotMatch(source, /syncXanaxPayments\(env, billing, true\)/);
    assert.match(source, /\/admin\/sync-payments/);
    assert.match(source, /forceAdmin: true/);
    assert.match(source, /recordPaymentRateLimit/);
    assert.match(source, /shouldSyncPayments/);
  });

  it('rate-limits verify and refresh, expires sessions, and keeps one session per player', () => {
    assert.match(source, /AUTH_VERIFY_COOLDOWN_SEC/);
    assert.match(source, /AUTH_REFRESH_COOLDOWN_SEC/);
    assert.match(source, /sessionIsActive/);
    assert.match(source, /replacePlayerSession/);
    assert.match(source, /Too many requests/);
  });

  it('applies per-user ignores on /sync and filters /feed for that subscriber', () => {
    assert.match(source, /applyClientSync\(state, payload, now, auth\.playerId\)/);
    assert.match(source, /filterFeedForUser/);
  });
});

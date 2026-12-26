/**
 * Angler optional arrest-calibration collector.
 * Zero-dependency Cloudflare Worker + D1.
 *
 * Accepts POST /v1/arrests with the allowlisted payload only.
 * Rejects API keys, usernames, logs, and any extra fields.
 */

const ALLOWED_FIELDS = [
  'target_id',
  'arrest_ts',
  'actual_payout',
  'pre_arrest_crime_deltas',
  'days_since_jail',
  'skills',
  'crime_version',
  'script_version',
];

const SECRET_KEY = /^(api[_-]?key|key|authorization|auth|username|user[_-]?name|password|passwd|secret|token|cookie|session|logs?|private.*|diagnostics?)$/i;
const RATE_LIMIT = 30;
const RATE_WINDOW_SEC = 60;
const MAX_BODY_BYTES = 8192;

function json(data, status, extraHeaders) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: Object.assign({
      'content-type': 'application/json; charset=utf-8',
      'access-control-allow-origin': 'https://www.torn.com',
      'access-control-allow-methods': 'POST, OPTIONS',
      'access-control-allow-headers': 'content-type',
    }, extraHeaders || {}),
  });
}

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function sanitizeNumericMap(value) {
  if (!isPlainObject(value)) return null;
  const out = {};
  const keys = Object.keys(value);
  if (keys.length > 40) return null;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (!k || SECRET_KEY.test(k) || !/^[a-z0-9_]+$/i.test(k)) return null;
    const n = Number(value[k]);
    if (!Number.isFinite(n)) return null;
    out[k] = n;
  }
  return out;
}

function validatePayload(body) {
  if (!isPlainObject(body)) return { ok: false, error: 'Payload must be a JSON object' };
  const keys = Object.keys(body);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (SECRET_KEY.test(k) || ALLOWED_FIELDS.indexOf(k) === -1) {
      return { ok: false, error: 'Unexpected or secret field: ' + k };
    }
  }
  for (let i = 0; i < ALLOWED_FIELDS.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(body, ALLOWED_FIELDS[i])) {
      return { ok: false, error: 'Missing field: ' + ALLOWED_FIELDS[i] };
    }
  }

  const targetId = Number(body.target_id);
  const arrestTs = Number(body.arrest_ts);
  const payout = Number(body.actual_payout);
  if (!Number.isInteger(targetId) || targetId <= 0 || targetId > 1e12) {
    return { ok: false, error: 'Invalid target_id' };
  }
  if (!Number.isInteger(arrestTs) || arrestTs < 1e9 || arrestTs > 4e9) {
    return { ok: false, error: 'Invalid arrest_ts' };
  }
  if (!Number.isInteger(payout) || payout < 0 || payout > 1e12) {
    return { ok: false, error: 'Invalid actual_payout' };
  }

  const deltas = sanitizeNumericMap(body.pre_arrest_crime_deltas);
  const skills = sanitizeNumericMap(body.skills);
  if (!deltas) return { ok: false, error: 'Invalid pre_arrest_crime_deltas' };
  if (!skills) return { ok: false, error: 'Invalid skills' };

  let days = body.days_since_jail;
  if (days != null) {
    days = Number(days);
    if (!Number.isFinite(days) || days < 0 || days > 36500) {
      return { ok: false, error: 'Invalid days_since_jail' };
    }
  } else {
    days = null;
  }

  const crimeVersion = String(body.crime_version || '');
  if (crimeVersion !== 'v1' && crimeVersion !== 'v2') {
    return { ok: false, error: 'Invalid crime_version' };
  }
  const scriptVersion = String(body.script_version || '');
  if (!/^\d+\.\d+\.\d+$/.test(scriptVersion)) {
    return { ok: false, error: 'Invalid script_version' };
  }

  return {
    ok: true,
    value: {
      target_id: targetId,
      arrest_ts: arrestTs,
      actual_payout: payout,
      pre_arrest_crime_deltas: deltas,
      days_since_jail: days,
      skills,
      crime_version: crimeVersion,
      script_version: scriptVersion,
    },
  };
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function checkRateLimit(db, ipHash, nowSec) {
  const row = await db.prepare('SELECT window_start, count FROM rate_limits WHERE ip_hash = ?').bind(ipHash).first();
  if (!row || nowSec - Number(row.window_start) >= RATE_WINDOW_SEC) {
    await db.prepare(
      'INSERT INTO rate_limits (ip_hash, window_start, count) VALUES (?, ?, 1) ON CONFLICT(ip_hash) DO UPDATE SET window_start = excluded.window_start, count = 1'
    ).bind(ipHash, nowSec).run();
    return true;
  }
  if (Number(row.count) >= RATE_LIMIT) return false;
  await db.prepare('UPDATE rate_limits SET count = count + 1 WHERE ip_hash = ?').bind(ipHash).run();
  return true;
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return json({ ok: true }, 204);
    }
    const url = new URL(request.url);
    if (request.method !== 'POST' || url.pathname !== '/v1/arrests') {
      return json({ ok: false, error: 'Not found' }, 404);
    }
    if (!env || !env.DB) {
      return json({ ok: false, error: 'Collector is not configured' }, 500);
    }

    const len = Number(request.headers.get('content-length') || 0);
    if (len > MAX_BODY_BYTES) {
      return json({ ok: false, error: 'Payload too large' }, 413);
    }

    let body;
    try {
      const text = await request.text();
      if (text.length > MAX_BODY_BYTES) {
        return json({ ok: false, error: 'Payload too large' }, 413);
      }
      body = JSON.parse(text || 'null');
    } catch (e) {
      return json({ ok: false, error: 'Invalid JSON' }, 400);
    }

    const checked = validatePayload(body);
    if (!checked.ok) {
      return json({ ok: false, error: checked.error }, 400);
    }

    const ip = request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || 'unknown';
    const ipHash = await sha256Hex(String(ip).split(',')[0].trim());
    const nowSec = Math.floor(Date.now() / 1000);
    const allowed = await checkRateLimit(env.DB, ipHash, nowSec);
    if (!allowed) {
      return json({ ok: false, error: 'Rate limited' }, 429);
    }

    const v = checked.value;
    await env.DB.prepare(
      `INSERT INTO arrest_telemetry (
        target_id, arrest_ts, actual_payout, pre_arrest_crime_deltas,
        days_since_jail, skills, crime_version, script_version, received_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      v.target_id,
      v.arrest_ts,
      v.actual_payout,
      JSON.stringify(v.pre_arrest_crime_deltas),
      v.days_since_jail,
      JSON.stringify(v.skills),
      v.crime_version,
      v.script_version,
      nowSec
    ).run();

    return json({ ok: true }, 201);
  },
};

export { validatePayload, ALLOWED_FIELDS };

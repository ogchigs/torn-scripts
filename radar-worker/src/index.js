/**
 * 24/7 Barracuda Radar Cloudflare Worker.
 * Cron: rotate Weav3r bazaar snapshots, seed Torn Exchange traders, score
 * candidates with Torn profile/job (and optional FFScouter), post Discord embeds.
 * Xanax subscription payments are read from the owner's item-receive logs.
 */

import {
  applyClientSync,
  applyXanaxPayments,
  AUTH_REFRESH_COOLDOWN_SEC,
  AUTH_VERIFY_COOLDOWN_SEC,
  buildDiscordPayload,
  buildPaymentSyncAlertPayload,
  checkFeedAuth,
  CLIENT_MUG_COOLDOWN_SEC,
  CLIENT_REJECT_TTL_SEC,
  computeMugScore,
  diffWeav3rListings,
  emptyState,
  exchangeApiKey,
  extractExchangeTraders,
  extractXanaxReceipts,
  factionIdFromProfile,
  filterFeedForUser,
  formatPaymentSyncError,
  grantSubscription,
  hashSecret,
  hydrateBillingState,
  hydrateState,
  isClothingStore,
  isRejected,
  licenseStatus,
  markPaymentAlertSent,
  mugRange,
  onCooldown,
  parseTargetId,
  paymentSyncStatus,
  pickItemsForTick,
  pruneMap,
  pruneSessions,
  readConfig,
  readRequestToken,
  recordAlertFeed,
  recordExchangeError,
  recordExchangeOk,
  recordPaymentRateLimit,
  recordPaymentSyncError,
  recordPaymentSyncOk,
  replacePlayerSession,
  revokeSubscription,
  sessionIsActive,
  shouldFetchExchange,
  shouldSendPaymentAlert,
  shouldSkipTarget,
  shouldSyncPayments,
  subscriptionRequiredPayload,
  takeRateLimit,
} from './core.js';

const STATE_KEY = 'radar-state';
const BILLING_KEY = 'barracuda_billing';
const MAX_CANDIDATES_PER_TICK = 8;
const TORN_CALL_CAP = 20;
const WEAV3R_UA = 'Mozilla/5.0';

let memoryState = emptyState();
let memoryBilling = hydrateBillingState(null);

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': 'https://www.torn.com',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: Object.assign({ 'content-type': 'application/json; charset=utf-8' }, CORS_HEADERS),
  });
}

function corsPreflight() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

function nowSec() {
  return Math.floor(Date.now() / 1000);
}

async function readJson(res) {
  const text = await res.text();
  try {
    return { ok: res.ok, status: res.status, data: JSON.parse(text), text };
  } catch (e) {
    return { ok: false, status: res.status, data: null, text };
  }
}

async function loadState(env) {
  if (!env.RADAR_KV) {
    console.warn('RADAR_KV is unbound; using in-memory state for this isolate only.');
    return hydrateState(memoryState);
  }
  try {
    const raw = await env.RADAR_KV.get(STATE_KEY, 'json');
    return hydrateState(raw);
  } catch (e) {
    console.warn('Failed to read RADAR_KV; starting from empty state.');
    return emptyState();
  }
}

async function saveState(env, state) {
  memoryState = state;
  if (!env.RADAR_KV) return;
  try {
    await env.RADAR_KV.put(STATE_KEY, JSON.stringify(state));
  } catch (e) {
    console.warn('Failed to write RADAR_KV.');
  }
}

async function loadBilling(env) {
  if (!env.RADAR_KV) return hydrateBillingState(memoryBilling);
  try {
    const raw = await env.RADAR_KV.get(BILLING_KEY, 'json');
    return hydrateBillingState(raw);
  } catch (e) {
    console.warn('Failed to read Barracuda billing state.');
    return hydrateBillingState(null);
  }
}

async function saveBilling(env, billing) {
  memoryBilling = billing;
  if (!env.RADAR_KV) return;
  try {
    await env.RADAR_KV.put(BILLING_KEY, JSON.stringify(billing));
  } catch (e) {
    console.warn('Failed to write Barracuda billing state.');
  }
}

async function fetchWeav3r(itemId) {
  const url = 'https://weav3r.dev/api/marketplace/' + encodeURIComponent(itemId);
  const res = await fetch(url, {
    headers: { Accept: 'application/json', 'User-Agent': WEAV3R_UA },
  });
  const parsed = await readJson(res);
  if (!parsed.ok || !parsed.data || !Array.isArray(parsed.data.listings)) {
    console.warn('Weav3r marketplace ' + itemId + ' returned HTTP ' + parsed.status);
    return null;
  }
  return parsed.data;
}

async function fetchExchange(apiKey) {
  if (!apiKey) return { ok: false, error: 'Torn Exchange API key is not set' };
  const url = 'https://tornexchange.com/api/active_traders?key=' + encodeURIComponent(apiKey);
  try {
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    const parsed = await readJson(res);
    if (!parsed.data) {
      console.warn('Torn Exchange active_traders returned HTTP ' + parsed.status);
      return { ok: false, error: 'Torn Exchange returned HTTP ' + parsed.status, status: parsed.status };
    }
    if (!parsed.ok || parsed.status >= 400) {
      console.warn('Torn Exchange active_traders returned HTTP ' + parsed.status);
      return { ok: false, error: 'Torn Exchange returned HTTP ' + parsed.status, status: parsed.status };
    }
    if (parsed.data.error || parsed.data.status === 'error') {
      console.warn('Torn Exchange active_traders returned an error payload');
      return { ok: false, error: 'Torn Exchange returned an error payload', status: parsed.status };
    }
    return { ok: true, ids: extractExchangeTraders(parsed.data) };
  } catch (e) {
    console.warn('Torn Exchange active_traders could not be reached');
    return { ok: false, error: 'Could not reach Torn Exchange' };
  }
}

async function tornGet(path, apiKey) {
  const url = 'https://api.torn.com/v2' + path
    + (path.includes('?') ? '&' : '?')
    + 'comment=Barracuda&timestamp=' + nowSec();
  const res = await fetch(url, {
    headers: { Accept: 'application/json', Authorization: 'ApiKey ' + apiKey },
  });
  const parsed = await readJson(res);
  if (parsed.data && parsed.data.error) {
    const code = parsed.data.error.code != null ? parsed.data.error.code : parsed.data.error;
    console.warn('Torn API ' + path + ' error ' + code);
    return null;
  }
  if (!parsed.ok || !parsed.data) {
    console.warn('Torn API ' + path + ' returned HTTP ' + parsed.status);
    return null;
  }
  return parsed.data;
}

function tornErrorCode(data) {
  if (!data || typeof data !== 'object' || data.error == null) return null;
  if (typeof data.error === 'object' && data.error.code != null) return data.error.code;
  return data.error;
}

async function fetchItemReceiveLogs(apiKey) {
  const url = 'https://api.torn.com/v2/user/log?log=4103&limit=50';
  try {
    const res = await fetch(url, {
      headers: {
        Accept: 'application/json',
        Authorization: 'ApiKey ' + apiKey,
        'User-Agent': 'Mozilla/5.0',
      },
    });
    const parsed = await readJson(res);
    const code = tornErrorCode(parsed.data);
    if (code != null) {
      console.warn('Barracuda payment sync failed: Torn log access error ' + code);
      return { ok: false, tornCode: code, tornError: parsed.data && parsed.data.error };
    }
    if (!parsed.ok || !parsed.data) {
      console.warn('Barracuda payment sync failed: Torn log HTTP ' + parsed.status);
      return { ok: false, httpStatus: parsed.status };
    }
    return { ok: true, data: parsed.data };
  } catch (e) {
    console.warn('Barracuda payment sync failed: could not reach Torn logs.');
    return { ok: false, network: true };
  }
}

async function maybeAlertPaymentSync(env, state, now) {
  if (!env.DISCORD_WEBHOOK_URL) return state;
  if (!shouldSendPaymentAlert(state, now)) return state;
  try {
    const sent = await postDiscord(env.DISCORD_WEBHOOK_URL, buildPaymentSyncAlertPayload(state.lastPaymentError));
    if (sent) return markPaymentAlertSent(state, now);
  } catch (e) {
    console.warn('Barracuda payment sync Discord alert failed.');
  }
  return state;
}

async function failPaymentSync(env, billing, now, info) {
  const error = formatPaymentSyncError(info);
  let state = recordPaymentSyncError(billing, error, now);
  if (info && Number(info.tornCode) === 5) {
    state = recordPaymentRateLimit(state, now);
  }
  state = await maybeAlertPaymentSync(env, state, now);
  await saveBilling(env, state);
  return state;
}

async function syncXanaxPayments(env, billing, opts) {
  const now = nowSec();
  const state = hydrateBillingState(billing);
  const forceAdmin = !!(opts && opts.forceAdmin);
  if (!shouldSyncPayments(state, now, { forceAdmin })) {
    return state;
  }
  state.lastPaymentCheckAt = now;
  if (!env.TORN_API_KEY) {
    return failPaymentSync(env, state, now, { missingKey: true });
  }
  const fetched = await fetchItemReceiveLogs(env.TORN_API_KEY);
  if (!fetched || !fetched.ok) {
    return failPaymentSync(env, state, now, fetched || { network: true });
  }
  const cfg = readConfig(env);
  const receipts = extractXanaxReceipts(fetched.data, cfg.xanaxItemId);
  const applied = applyXanaxPayments(state, receipts, now, cfg.priceXanax, cfg.periodDays).state;
  return recordPaymentSyncOk(applied, now);
}

async function fetchFfStats(ids, key) {
  if (!key || !ids.length) return {};
  const url = 'https://ffscouter.com/api/v1/get-stats?key=' + encodeURIComponent(key)
    + '&targets=' + ids.map(encodeURIComponent).join(',');
  try {
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    const parsed = await readJson(res);
    if (!parsed.ok || !Array.isArray(parsed.data)) {
      console.warn('FFScouter get-stats failed.');
      return {};
    }
    const byId = {};
    parsed.data.forEach((row) => {
      if (!row || typeof row !== 'object') return;
      const id = parseTargetId(row.player_id != null ? row.player_id : row.playerId);
      if (!id) return;
      byId[id] = {
        fairFight: row.fair_fight != null ? Number(row.fair_fight) : (row.fairFight != null ? Number(row.fairFight) : null),
        bsEstimate: row.bs_estimate != null ? Number(row.bs_estimate) : null,
        bsHuman: row.bs_estimate_human || row.bsEstimateHuman || '',
      };
    });
    return byId;
  } catch (e) {
    console.warn('Could not reach FFScouter.');
    return {};
  }
}

async function postDiscord(webhook, payload) {
  const res = await fetch(webhook, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    console.warn('Discord webhook returned HTTP ' + res.status);
    return false;
  }
  return true;
}

function profileView(data, id) {
  const p = data && (data.profile || data);
  if (!p || typeof p !== 'object') return null;
  const st = p.status || {};
  const la = p.last_action || {};
  const activity = ['Online', 'Idle', 'Offline'].includes(la.status) ? la.status : '';
  return {
    id: String(id),
    name: p.name || ('Player ' + id),
    level: Number.isFinite(Number(p.level)) ? Number(p.level) : null,
    state: typeof st.state === 'string' ? st.state : '',
    activity,
    until: Number(st.until) > 0 ? Number(st.until) : 0,
    factionId: factionIdFromProfile(data),
  };
}

function rememberCandidate(map, row) {
  const id = parseTargetId(row.playerId || row.id);
  if (!id) return;
  const prev = map.get(id);
  const value = Number(row.value) || 0;
  if (prev && (Number(prev.value) || 0) >= value) return;
  map.set(id, {
    id,
    name: row.playerName || row.name || '',
    value,
    trigger: row.trigger || row.summary || '',
    source: row.source || 'Weav3r',
    kind: row.kind || '',
  });
}

function saleTrigger(event, itemName) {
  if (event.kind === 'sale') {
    return 'Sold ' + event.droppedQty + '× ' + (itemName || 'item')
      + ' (-$' + Math.round(event.value).toLocaleString('en-US') + ')';
  }
  return event.trigger || 'Radar hit';
}

async function runTick(env) {
  if (!env.TORN_API_KEY || !env.DISCORD_WEBHOOK_URL) {
    console.warn('Barracuda skipped: TORN_API_KEY and DISCORD_WEBHOOK_URL must both be set.');
    return;
  }

  const cfg = readConfig(env);
  const now = nowSec();
  const state = await loadState(env);
  state.rejected = pruneMap(state.rejected, now, cfg.rejectTtlSec);
  state.rejects = pruneMap(state.rejects, now, cfg.rejectTtlSec);
  Object.keys(state.rejects).forEach((id) => {
    if (state.rejected[id] == null) state.rejected[id] = state.rejects[id];
  });
  state.cooldown = pruneMap(state.cooldown, now, cfg.alertCooldownSec);
  state.cooldowns = pruneMap(state.cooldowns, now, CLIENT_MUG_COOLDOWN_SEC);
  state.userRejects = state.userRejects && typeof state.userRejects === 'object' ? state.userRejects : {};
  Object.keys(state.userRejects).forEach((playerId) => {
    state.userRejects[playerId] = pruneMap(state.userRejects[playerId], now, cfg.rejectTtlSec);
  });
  state.alertFeed = Array.isArray(state.alertFeed) ? state.alertFeed : [];

  const rotation = pickItemsForTick(cfg.watchItems, state.cursor, cfg.itemsPerTick);
  state.cursor = rotation.cursor;

  const candidates = new Map();

  for (let i = 0; i < rotation.items.length; i++) {
    const itemId = rotation.items[i];
    const snap = await fetchWeav3r(itemId);
    if (!snap) continue;
    const prev = state.snapshots[itemId] || {};
    const diff = diffWeav3rListings(prev, snap.listings, cfg.minSaleValue);
    state.snapshots[itemId] = diff.nextMap;
    state.ready[itemId] = true;
    const itemName = snap.item_name || ('item ' + itemId);
    diff.events.forEach((event) => {
      rememberCandidate(candidates, {
        playerId: event.playerId,
        playerName: event.playerName,
        value: event.value,
        trigger: saleTrigger(event, itemName),
        source: 'Weav3r',
        kind: event.kind,
      });
    });
  }

  if (shouldFetchExchange(state, now)) {
    const fetched = await fetchExchange(exchangeApiKey(env));
    if (fetched && fetched.ok) {
      const ids = Array.isArray(fetched.ids) ? fetched.ids : [];
      const prev = new Set(state.traders || []);
      const baseline = !state.lastExchangeAt;
      const newcomers = baseline ? ids.slice(0, 10) : ids.filter((id) => !prev.has(id));
      newcomers.forEach((id) => {
        rememberCandidate(candidates, {
          playerId: id,
          value: 0,
          trigger: 'Active on Torn Exchange',
          source: 'Torn Exchange',
          kind: 'exchange',
        });
      });
      state.traders = ids;
      recordExchangeOk(state, now);
    } else {
      recordExchangeError(state, now, fetched && fetched.error ? fetched.error : 'Torn Exchange request failed');
    }
  }

  const pending = [...candidates.values()]
    .filter((row) => !isRejected(state.rejected, row.id, now, cfg.rejectTtlSec))
    .filter((row) => !isRejected(state.rejects, row.id, now, cfg.rejectTtlSec))
    .filter((row) => !onCooldown(state.cooldown, row.id, now, cfg.alertCooldownSec))
    .filter((row) => !onCooldown(state.cooldowns, row.id, now, CLIENT_MUG_COOLDOWN_SEC))
    .sort((a, b) => (b.value - a.value) || a.id.localeCompare(b.id))
    .slice(0, MAX_CANDIDATES_PER_TICK);

  let tornCalls = 0;
  const inspected = [];
  for (let i = 0; i < pending.length; i++) {
    if (tornCalls + 2 > TORN_CALL_CAP) break;
    const row = pending[i];
    const profileData = await tornGet('/user/' + encodeURIComponent(row.id) + '/profile', env.TORN_API_KEY);
    tornCalls += 1;
    const jobData = await tornGet('/user/' + encodeURIComponent(row.id) + '/job', env.TORN_API_KEY);
    tornCalls += 1;
    const profile = profileView(profileData, row.id);
    if (!profile) {
      state.rejected[row.id] = now;
      continue;
    }
    inspected.push({
      row,
      profile,
      clothing: isClothingStore(jobData),
      companyType: jobData && jobData.job ? jobData.job.company_type : (jobData && jobData.company_type),
    });
  }

  const ffById = env.FFSCOUTER_KEY
    ? await fetchFfStats(inspected.map((x) => x.row.id), env.FFSCOUTER_KEY)
    : {};

  for (let i = 0; i < inspected.length; i++) {
    const item = inspected[i];
    const ff = ffById[item.row.id] || {};
    const target = {
      id: item.row.id,
      name: item.profile.name || item.row.name,
      level: item.profile.level,
      state: item.profile.state,
      status: item.profile.state,
      activity: item.profile.activity,
      until: item.profile.until,
      factionId: item.profile.factionId,
      clothing: item.clothing,
      companyType: item.companyType,
      fairFight: Number.isFinite(ff.fairFight) ? ff.fairFight : null,
      saleValue: item.row.value,
      detectedAt: now,
    };

    const skip = shouldSkipTarget(target, {
      hideClothing: cfg.hideClothing,
      skipFactionId: cfg.skipFactionId,
      maxFF: cfg.maxFF,
      maxLevel: cfg.maxLevel,
      cooldown: state.cooldown,
      alertCooldownSec: cfg.alertCooldownSec,
      now,
    });
    if (skip.skip) {
      if (skip.reject) state.rejected[item.row.id] = now;
      continue;
    }

    const scored = computeMugScore(target, now, {
      hideClothing: cfg.hideClothing,
      maxFF: cfg.maxFF,
      maxLevel: cfg.maxLevel,
    });

    if (scored.excluded || target.state !== 'Okay' || scored.score < cfg.minScore) {
      state.rejected[item.row.id] = now;
      continue;
    }

    const cash = item.row.value || 0;
    const range = mugRange(cash, cfg.mugMerits, cfg.plunderPct, item.clothing);
    const payload = buildDiscordPayload({
      id: target.id,
      name: target.name,
      score: scored.score,
      saleValue: cash,
      trigger: item.row.trigger,
      status: target.state,
      activity: target.activity,
      level: target.level,
      fairFight: target.fairFight,
      bsHuman: ff.bsHuman,
      bsEstimate: ff.bsEstimate,
      mugRange: range,
      merits: cfg.mugMerits,
      plunder: cfg.plunderPct,
      clothing: item.clothing,
    });

    const sent = await postDiscord(env.DISCORD_WEBHOOK_URL, payload);
    if (sent) {
      state.cooldown[item.row.id] = now;
      state.alertFeed = recordAlertFeed(state.alertFeed, {
        id: item.row.id + ':' + now,
        playerId: item.row.id,
        name: target.name,
        level: target.level,
        score: scored.score,
        trigger: item.row.trigger,
        saleValue: cash,
        status: target.state,
        activity: target.activity,
        fairFight: target.fairFight,
        bsHuman: ff.bsHuman,
        bsEstimate: ff.bsEstimate,
        mugMin: range.min,
        mugMax: range.max,
        clothing: item.clothing,
        createdAt: now,
      }, now);
    }
  }

  state.lastTickAt = now;
  await saveState(env, state);

  try {
    const billing = await syncXanaxPayments(env, await loadBilling(env), { forceAdmin: false });
    await saveBilling(env, billing);
  } catch (e) {
    console.warn('Barracuda payment sync failed without stopping Radar.');
  }
}

function bearerToken(request) {
  const header = request.headers.get('Authorization') || '';
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  return m ? m[1] : '';
}

function newSessionToken() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let hex = '';
  bytes.forEach((b) => { hex += b.toString(16).padStart(2, '0'); });
  return crypto.randomUUID() + hex;
}

function billingConfig(env) {
  const cfg = readConfig(env);
  return {
    ownerId: cfg.ownerId,
    ownerName: cfg.ownerName,
    priceXanax: cfg.priceXanax,
    periodDays: cfg.periodDays,
  };
}

function withPaymentSync(payload, billing, includeError) {
  const status = paymentSyncStatus(billing, { includeError: !!includeError });
  const out = Object.assign({}, payload, status);
  if (payload && payload.license && typeof payload.license === 'object') {
    out.license = Object.assign({}, payload.license, {
      paymentSyncOk: status.paymentSyncOk,
      lastPaymentOkAt: status.lastPaymentOkAt,
    });
    if (includeError) out.license.paymentSyncError = status.paymentSyncError;
  }
  return out;
}

function tokenMatchesSecret(token, env) {
  if (!token) return false;
  if (env.FEED_TOKEN && token === env.FEED_TOKEN) return true;
  if (env.ADMIN_TOKEN && token === env.ADMIN_TOKEN) return true;
  return false;
}

async function authorizeRadarAccess(request, env, requireToken) {
  const cfg = readConfig(env);
  const token = readRequestToken(request);
  if (tokenMatchesSecret(token, env)) return { ok: true, status: 200 };

  if (cfg.requireSubscription) {
    const billing = await loadBilling(env);
    if (token) {
      const session = billing.sessions && billing.sessions[token];
      if (sessionIsActive(session, nowSec())) {
        const license = licenseStatus(billing, session.playerId, nowSec(), billingConfig(env));
        if (license.active) return { ok: true, status: 200, license, playerId: session.playerId };
      }
    }
    return {
      ok: false,
      status: 402,
      error: 'subscription_required',
      payload: withPaymentSync(subscriptionRequiredPayload(cfg), billing, false),
    };
  }

  return checkFeedAuth(request, env, requireToken);
}

function denyAccess(auth) {
  if (auth.payload) return json(auth.payload, auth.status);
  return json({ ok: false, error: auth.error || 'Unauthorized' }, auth.status);
}

async function handleFeed(request, env, url) {
  const auth = await authorizeRadarAccess(request, env, false);
  if (!auth.ok) return denyAccess(auth);
  const state = await loadState(env);
  const sinceRaw = url.searchParams.get('since');
  const since = sinceRaw == null || sinceRaw === '' ? null : Number(sinceRaw);
  const feed = Array.isArray(state.alertFeed) ? state.alertFeed : [];
  const visible = filterFeedForUser(feed, state, auth.playerId, nowSec(), CLIENT_REJECT_TTL_SEC);
  const alerts = Number.isFinite(since)
    ? visible.filter((row) => Number(row.createdAt) > since)
    : visible;
  return json({
    ok: true,
    updatedAt: state.lastTickAt || 0,
    alerts,
  });
}

async function handleSync(request, env) {
  const auth = await authorizeRadarAccess(request, env, true);
  if (!auth.ok) return denyAccess(auth);
  let payload = null;
  try {
    payload = await request.json();
  } catch (e) {
    return json({ ok: false, error: 'Expected JSON body.' }, 400);
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return json({ ok: false, error: 'Expected JSON body.' }, 400);
  }
  const now = nowSec();
  const state = await loadState(env);
  applyClientSync(state, payload, now, auth.playerId);
  await saveState(env, state);
  return json({ ok: true });
}

function clientIp(request) {
  return String(
    request.headers.get('CF-Connecting-IP')
    || request.headers.get('X-Forwarded-For')
    || '',
  ).split(',')[0].trim();
}

function tooMany(retryAt) {
  return json({ ok: false, error: 'Too many requests', retryAt: retryAt || 0 }, 429);
}

async function handleTest(request, env) {
  if (!env.ADMIN_TOKEN) {
    return json({ ok: false, error: 'POST /test is disabled until ADMIN_TOKEN is set.' }, 403);
  }
  if (bearerToken(request) !== env.ADMIN_TOKEN) {
    return json({ ok: false, error: 'Unauthorized' }, 401);
  }
  if (!env.DISCORD_WEBHOOK_URL) {
    return json({ ok: false, error: 'DISCORD_WEBHOOK_URL is not set.' }, 503);
  }
  const payload = buildDiscordPayload({
    id: '1',
    name: 'RadarTest',
    score: 80,
    saleValue: 5000000,
    trigger: 'Barracuda manual /test ping',
    status: 'Okay',
    activity: 'Online',
    level: 50,
    mugRange: mugRange(5000000, 10, 0, false),
  });
  const sent = await postDiscord(env.DISCORD_WEBHOOK_URL, payload);
  if (!sent) return json({ ok: false, error: 'Discord webhook rejected the test embed.' }, 502);
  return json({ ok: true });
}

function basicProfile(data) {
  const p = data && (data.profile || data);
  if (!p || typeof p !== 'object') return null;
  const playerId = parseTargetId(p.id != null ? p.id : p.player_id);
  if (!playerId) return null;
  return { playerId, name: p.name || ('Player ' + playerId) };
}

async function verifyTornKey(tornKey) {
  const url = 'https://api.torn.com/v2/user/basic?comment=Barracuda&timestamp=' + nowSec();
  const res = await fetch(url, {
    headers: {
      Accept: 'application/json',
      Authorization: 'ApiKey ' + tornKey,
      'User-Agent': 'Mozilla/5.0',
    },
  });
  const parsed = await readJson(res);
  if (tornErrorCode(parsed.data) != null || !parsed.ok) return null;
  return basicProfile(parsed.data);
}

async function handleAuthVerify(request, env) {
  let payload = null;
  try {
    payload = await request.json();
  } catch (e) {
    return json({ ok: false, error: 'Expected JSON body.' }, 400);
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return json({ ok: false, error: 'Expected JSON body.' }, 400);
  }
  let tornKey = typeof payload.tornKey === 'string' ? payload.tornKey.trim() : '';
  payload.tornKey = '';
  if (!tornKey) return json({ ok: false, error: 'tornKey is required.' }, 400);

  const now = nowSec();
  let billing = await loadBilling(env);
  billing.authLimits = billing.authLimits || { verifyIp: {}, verifyKey: {}, refreshIp: {}, refreshToken: {} };
  const ipLimit = takeRateLimit(billing.authLimits.verifyIp, clientIp(request) || 'unknown', now, AUTH_VERIFY_COOLDOWN_SEC);
  const keyLimit = takeRateLimit(billing.authLimits.verifyKey, hashSecret(tornKey), now, AUTH_VERIFY_COOLDOWN_SEC);
  billing.authLimits.verifyIp = ipLimit.bucket;
  billing.authLimits.verifyKey = keyLimit.bucket;
  if (!ipLimit.ok || !keyLimit.ok) {
    tornKey = '';
    await saveBilling(env, billing);
    return tooMany(Math.max(ipLimit.retryAt || 0, keyLimit.retryAt || 0));
  }

  let profile = null;
  try {
    profile = await verifyTornKey(tornKey);
  } catch (e) {
    profile = null;
  }
  tornKey = '';
  if (!profile) {
    await saveBilling(env, billing);
    return json({ ok: false, error: 'Could not verify that Torn API key.' }, 401);
  }

  const cfg = billingConfig(env);
  billing = await syncXanaxPayments(env, billing, { forceAdmin: false });
  const license = licenseStatus(billing, profile.playerId, now, cfg);

  const token = newSessionToken();
  billing.sessions = replacePlayerSession(billing.sessions, profile.playerId, token, {
    name: profile.name,
    issuedAt: now,
  }, now);
  await saveBilling(env, billing);
  return json(withPaymentSync({ ok: true, token, license }, billing, !!license.owner));
}

async function handleLicense(request, env) {
  return handleAuthStatus(request, env);
}

async function handleAuthStatus(request, env) {
  const token = readRequestToken(request);
  if (!token) return json({ ok: false, error: 'Unauthorized' }, 401);
  let billing = await loadBilling(env);
  const session = billing.sessions && billing.sessions[token];
  if (!sessionIsActive(session, nowSec())) return json({ ok: false, error: 'Unauthorized' }, 401);
  const url = new URL(request.url);
  if (url.searchParams.get('refresh') === '1') {
    const now = nowSec();
    billing.authLimits = billing.authLimits || { verifyIp: {}, verifyKey: {}, refreshIp: {}, refreshToken: {} };
    const ipLimit = takeRateLimit(billing.authLimits.refreshIp, clientIp(request) || 'unknown', now, AUTH_REFRESH_COOLDOWN_SEC);
    const tokenLimit = takeRateLimit(billing.authLimits.refreshToken, hashSecret(token), now, AUTH_REFRESH_COOLDOWN_SEC);
    billing.authLimits.refreshIp = ipLimit.bucket;
    billing.authLimits.refreshToken = tokenLimit.bucket;
    if (!ipLimit.ok || !tokenLimit.ok) {
      await saveBilling(env, billing);
      return tooMany(Math.max(ipLimit.retryAt || 0, tokenLimit.retryAt || 0));
    }
    billing = await syncXanaxPayments(env, billing, { forceAdmin: false });
    await saveBilling(env, billing);
  }
  const license = licenseStatus(billing, session.playerId, nowSec(), billingConfig(env));
  return json(withPaymentSync({
    ok: true,
    license,
    totalXanax: license.totalXanax || 0,
    expiresAt: license.expiresAt,
    daysLeft: license.daysLeft,
    hoursLeft: license.hoursLeft,
  }, billing, !!license.owner));
}

function adminAuth(request, env) {
  if (!env.ADMIN_TOKEN) {
    return { ok: false, status: 403, error: 'Admin endpoints are disabled until ADMIN_TOKEN is set.' };
  }
  if (bearerToken(request) !== env.ADMIN_TOKEN) {
    return { ok: false, status: 401, error: 'Unauthorized' };
  }
  return { ok: true, status: 200 };
}

async function handleAdminSubscribers(request, env) {
  const auth = adminAuth(request, env);
  if (!auth.ok) return json({ ok: false, error: auth.error }, auth.status);
  const now = nowSec();
  const cfg = billingConfig(env);
  const billing = await loadBilling(env);
  const subscribers = Object.keys(billing.subscribers).map((playerId) => {
    const row = billing.subscribers[playerId] || {};
    const license = licenseStatus(billing, playerId, now, cfg);
    return {
      playerId,
      expiresAt: license.expiresAt,
      daysLeft: license.daysLeft,
      active: license.active,
      totalXanax: Number(row.totalXanax) || 0,
      lastPaidAt: Number(row.lastPaidAt) || 0,
      note: row.note || '',
    };
  }).sort((a, b) => String(a.playerId).localeCompare(String(b.playerId)));
  return json({ ok: true, subscribers });
}

async function readAdminBody(request) {
  try {
    const payload = await request.json();
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
    return payload;
  } catch (e) {
    return null;
  }
}

async function handleAdminGrant(request, env) {
  const auth = adminAuth(request, env);
  if (!auth.ok) return json({ ok: false, error: auth.error }, auth.status);
  const payload = await readAdminBody(request);
  if (!payload) return json({ ok: false, error: 'Expected JSON body.' }, 400);
  const playerId = parseTargetId(payload.playerId);
  const days = Number(payload.days);
  if (!playerId || !Number.isFinite(days) || days <= 0) {
    return json({ ok: false, error: 'playerId and days are required.' }, 400);
  }
  const now = nowSec();
  const billing = grantSubscription(await loadBilling(env), playerId, days, now, payload.note);
  await saveBilling(env, billing);
  return json({ ok: true, license: licenseStatus(billing, playerId, now, billingConfig(env)) });
}

async function handleAdminPaymentSync(request, env) {
  const auth = adminAuth(request, env);
  if (!auth.ok) return json({ ok: false, error: auth.error }, auth.status);
  const billing = await syncXanaxPayments(env, await loadBilling(env), { forceAdmin: true });
  await saveBilling(env, billing);
  return json(Object.assign({ ok: true }, paymentSyncStatus(billing, { includeError: true })));
}

async function handleAdminRevoke(request, env) {
  const auth = adminAuth(request, env);
  if (!auth.ok) return json({ ok: false, error: auth.error }, auth.status);
  const payload = await readAdminBody(request);
  if (!payload) return json({ ok: false, error: 'Expected JSON body.' }, 400);
  const playerId = parseTargetId(payload.playerId);
  if (!playerId) return json({ ok: false, error: 'playerId is required.' }, 400);
  const billing = revokeSubscription(await loadBilling(env), playerId);
  await saveBilling(env, billing);
  return json({ ok: true, playerId });
}

export default {
  async scheduled(event, env, ctx) {
    const job = runTick(env).catch((err) => {
      console.warn('Barracuda tick failed: ' + (err && err.message ? err.message : 'unknown error'));
    });
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(job);
    await job;
  },

  async fetch(request, env) {
    if (request.method === 'OPTIONS') return corsPreflight();
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/health') {
      const state = await loadState(env);
      const billing = await loadBilling(env);
      const pay = paymentSyncStatus(billing, { includeError: true });
      return json({
        ok: true,
        service: 'barracuda',
        configured: {
          tornKey: !!env.TORN_API_KEY,
          discord: !!env.DISCORD_WEBHOOK_URL,
          kv: !!env.RADAR_KV,
          ffScouter: !!env.FFSCOUTER_KEY,
        },
        feedItems: Array.isArray(state.alertFeed) ? state.alertFeed.length : 0,
        feedToken: !!(env.FEED_TOKEN || env.ADMIN_TOKEN),
        paymentSyncOk: pay.paymentSyncOk,
        lastPaymentOkAt: pay.lastPaymentOkAt,
        paymentSyncError: pay.paymentSyncError,
        exchangeHealth: state.exchangeHealth || { lastOkAt: 0, lastError: '', nextRetryAt: 0 },
      });
    }
    if (request.method === 'GET' && url.pathname === '/feed') {
      return handleFeed(request, env, url);
    }
    if (request.method === 'POST' && url.pathname === '/sync') {
      return handleSync(request, env);
    }
    if (request.method === 'POST' && url.pathname === '/test') {
      return handleTest(request, env);
    }
    if (request.method === 'POST' && url.pathname === '/auth/verify') {
      return handleAuthVerify(request, env);
    }
    if (request.method === 'GET' && url.pathname === '/license') {
      return handleLicense(request, env);
    }
    if (request.method === 'GET' && (url.pathname === '/auth/status' || url.pathname === '/billing/status')) {
      return handleAuthStatus(request, env);
    }
    if (request.method === 'GET' && url.pathname === '/admin/subscribers') {
      return handleAdminSubscribers(request, env);
    }
    if (request.method === 'POST' && url.pathname === '/admin/grant') {
      return handleAdminGrant(request, env);
    }
    if (request.method === 'POST' && url.pathname === '/admin/revoke') {
      return handleAdminRevoke(request, env);
    }
    if (request.method === 'POST' && url.pathname === '/admin/sync-payments') {
      return handleAdminPaymentSync(request, env);
    }
    return json({ ok: false, error: 'Not found' }, 404);
  },
};

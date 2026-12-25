/**
 * 24/7 Mug Radar Cloudflare Worker.
 * Cron: rotate Weav3r bazaar snapshots, seed Torn Exchange traders, score
 * candidates with Torn profile/job (and optional FFScouter), post Discord embeds.
 */

import {
  buildDiscordPayload,
  computeMugScore,
  diffWeav3rListings,
  emptyState,
  extractExchangeTraders,
  factionIdFromProfile,
  hydrateState,
  isClothingStore,
  isRejected,
  mugRange,
  onCooldown,
  parseTargetId,
  pickItemsForTick,
  pruneMap,
  readConfig,
  shouldSkipTarget,
} from './core.js';

const STATE_KEY = 'radar-state';
const EXCHANGE_INTERVAL_SEC = 300;
const MAX_CANDIDATES_PER_TICK = 8;
const TORN_CALL_CAP = 20;
const WEAV3R_UA = 'Mozilla/5.0';

let memoryState = emptyState();

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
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
  const url = 'https://tornexchange.com/api/active_traders?key=' + encodeURIComponent(apiKey);
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  const parsed = await readJson(res);
  if (!parsed.ok || !parsed.data) {
    console.warn('Torn Exchange active_traders returned HTTP ' + parsed.status);
    return null;
  }
  return extractExchangeTraders(parsed.data);
}

async function tornGet(path, apiKey) {
  const url = 'https://api.torn.com/v2' + path
    + (path.includes('?') ? '&' : '?')
    + 'comment=MugRadar&timestamp=' + nowSec();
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
    return 'Sold ' + event.droppedQty + 'x ' + (itemName || 'item') + ' (~$' + Math.round(event.value).toLocaleString('en-US') + ')';
  }
  if (event.kind === 'hot') {
    return 'Hot listing ' + (itemName || 'item') + ' (~$' + Math.round(event.value).toLocaleString('en-US') + ')';
  }
  return event.trigger || 'Radar hit';
}

async function runTick(env) {
  if (!env.TORN_API_KEY || !env.DISCORD_WEBHOOK_URL) {
    console.warn('Mug Radar skipped: TORN_API_KEY and DISCORD_WEBHOOK_URL must both be set.');
    return;
  }

  const cfg = readConfig(env);
  const now = nowSec();
  const state = await loadState(env);
  state.rejected = pruneMap(state.rejected, now, cfg.rejectTtlSec);
  state.cooldown = pruneMap(state.cooldown, now, cfg.alertCooldownSec);

  const rotation = pickItemsForTick(cfg.watchItems, state.cursor, cfg.itemsPerTick);
  state.cursor = rotation.cursor;

  const candidates = new Map();

  for (let i = 0; i < rotation.items.length; i++) {
    const itemId = rotation.items[i];
    const snap = await fetchWeav3r(itemId);
    if (!snap) continue;
    const prev = state.snapshots[itemId] || {};
    const baseline = !state.ready[itemId];
    const diff = diffWeav3rListings(prev, snap.listings, cfg.minSaleValue, { baseline });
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

  if (now - (state.lastExchangeAt || 0) >= EXCHANGE_INTERVAL_SEC) {
    const ids = await fetchExchange(env.TORN_API_KEY);
    if (ids) {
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
      state.lastExchangeAt = now;
    }
  }

  const pending = [...candidates.values()]
    .filter((row) => !isRejected(state.rejected, row.id, now, cfg.rejectTtlSec))
    .filter((row) => !onCooldown(state.cooldown, row.id, now, cfg.alertCooldownSec))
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
    if (sent) state.cooldown[item.row.id] = now;
  }

  await saveState(env, state);
}

function bearerToken(request) {
  const header = request.headers.get('Authorization') || '';
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  return m ? m[1] : '';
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
    trigger: 'Manual /test ping',
    status: 'Okay',
    activity: 'Online',
    level: 50,
    mugRange: mugRange(5000000, 10, 0, false),
  });
  const sent = await postDiscord(env.DISCORD_WEBHOOK_URL, payload);
  if (!sent) return json({ ok: false, error: 'Discord webhook rejected the test embed.' }, 502);
  return json({ ok: true });
}

export default {
  async scheduled(event, env, ctx) {
    const job = runTick(env).catch((err) => {
      console.warn('Mug Radar tick failed: ' + (err && err.message ? err.message : 'unknown error'));
    });
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(job);
    await job;
  },

  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/health') {
      return json({
        ok: true,
        configured: {
          tornKey: !!env.TORN_API_KEY,
          discord: !!env.DISCORD_WEBHOOK_URL,
          kv: !!env.RADAR_KV,
          ffScouter: !!env.FFSCOUTER_KEY,
        },
      });
    }
    if (request.method === 'POST' && url.pathname === '/test') {
      return handleTest(request, env);
    }
    return json({ ok: false, error: 'Not found' }, 404);
  },
};

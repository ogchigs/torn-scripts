/**
 * Pure Barracuda Radar logic. No network, no Worker bindings, no secrets.
 * Scoring and Mug 2.0 math follow Barracuda.
 */

export const CLOTHING_TYPE = 5;
export const CLOTHING_PENALTY = 40;
export const FF_SAFE = 2.5;
export const FF_MID = 3.5;
export const COLOR_HIGH = 0x2ecc71;
export const COLOR_MID = 0xf39c12;

const BLOCKED_STATES = ['Traveling', 'Jail', 'Federal', 'Fallen', 'Abroad'];

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

export function clamp(v, min, max, fallback) {
  const n = typeof v === 'string' && v.trim() === '' ? NaN : Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

export function parseBool(v, fallback) {
  if (v == null || v === '') return !!fallback;
  const s = String(v).trim().toLowerCase();
  if (s === 'true' || s === '1' || s === 'yes') return true;
  if (s === 'false' || s === '0' || s === 'no') return false;
  return !!fallback;
}

export function parseItemIds(text) {
  const seen = new Set();
  const out = [];
  String(text == null ? '' : text).split(/[^\d]+/).forEach((part) => {
    const n = Number(part);
    if (!part || !Number.isInteger(n) || n <= 0 || n > 999999 || seen.has(n)) return;
    seen.add(n);
    out.push(n);
  });
  return out;
}

export function parseTargetId(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!/^\d{1,10}$/.test(s)) return null;
  const n = Number(s);
  return n > 0 && n <= 2147483647 ? String(n) : null;
}

export function formatMoney(n) {
  if (!isNum(n)) return '-';
  return (n < 0 ? '-$' : '$') + Math.abs(Math.round(n)).toLocaleString('en-US');
}

export function cleanText(v, max) {
  return String(v == null ? '' : v).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim().slice(0, max || 120);
}

/**
 * Rotate `perTick` items from `items`, wrapping at the end.
 * Returns { items, cursor } where cursor is the index for the next tick.
 */
export function pickItemsForTick(items, cursor, perTick) {
  const list = Array.isArray(items) ? items.filter((id) => Number.isInteger(Number(id)) && Number(id) > 0).map(Number) : [];
  if (!list.length) return { items: [], cursor: 0 };
  const n = list.length;
  const take = Math.max(1, Math.min(n, Math.floor(Number(perTick) || 1)));
  let start = Math.floor(Number(cursor) || 0) % n;
  if (start < 0) start += n;
  const picked = [];
  for (let i = 0; i < take; i++) picked.push(list[(start + i) % n]);
  return { items: picked, cursor: (start + take) % n };
}

export function normalizeListing(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = raw.id != null && raw.id !== '' ? String(raw.id) : '';
  const playerId = parseTargetId(raw.player_id != null ? raw.player_id : raw.playerId);
  if (!id && !playerId) return null;
  const quantity = Number(raw.quantity);
  const price = Number(raw.price);
  const total = Number(raw.total_value != null ? raw.total_value : raw.totalValue);
  const qty = Number.isFinite(quantity) ? quantity : 0;
  const unit = Number.isFinite(price) ? price : 0;
  return {
    id,
    playerId: playerId || '',
    playerName: cleanText(raw.player_name != null ? raw.player_name : raw.playerName, 40),
    quantity: qty,
    price: unit,
    totalValue: Number.isFinite(total) ? total : Math.round(qty * unit),
  };
}

export function listingsToMap(listings) {
  const map = {};
  (Array.isArray(listings) ? listings : []).forEach((raw) => {
    const listing = normalizeListing(raw);
    if (!listing) return;
    const key = listing.id || ('p:' + listing.playerId);
    map[key] = listing;
  });
  return map;
}

function prevEntries(prevMap) {
  if (!prevMap) return [];
  if (prevMap instanceof Map) return [...prevMap.values()].map(normalizeListing).filter(Boolean);
  if (Array.isArray(prevMap)) return prevMap.map(normalizeListing).filter(Boolean);
  if (typeof prevMap === 'object') {
    return Object.keys(prevMap).map((k) => normalizeListing(prevMap[k])).filter(Boolean);
  }
  return [];
}

function findPrev(prevById, prevByPlayer, listing) {
  if (listing.id && prevById.has(listing.id)) return prevById.get(listing.id);
  if (listing.playerId && prevByPlayer.has(listing.playerId)) return prevByPlayer.get(listing.playerId);
  return null;
}

/**
 * Diff a Weav3r snapshot against the previous listing map.
 * Alerts fire only on confirmed sales: the player was already in prevMap
 * and quantity dropped enough that droppedQty * price >= minSaleValue.
 * First scans, brand-new listings, restocks, and unchanged quantities
 * update the snapshot and emit zero alerts.
 */
export function diffWeav3rListings(prevMap, listings, minSaleValue) {
  const minSale = Number(minSaleValue) || 0;
  const curr = (Array.isArray(listings) ? listings : []).map(normalizeListing).filter(Boolean);
  const prev = prevEntries(prevMap);
  const baseline = prev.length === 0;
  const nextMap = listingsToMap(curr);

  const prevById = new Map();
  const prevByPlayer = new Map();
  prev.forEach((row) => {
    if (row.id) prevById.set(row.id, row);
    if (row.playerId && !prevByPlayer.has(row.playerId)) prevByPlayer.set(row.playerId, row);
  });

  const events = [];
  if (baseline) return { events, nextMap, baseline };

  curr.forEach((listing) => {
    const before = findPrev(prevById, prevByPlayer, listing);
    if (!before || !listing.playerId) return;
    if (!(before.quantity > listing.quantity)) return;
    const droppedQty = before.quantity - listing.quantity;
    const unit = before.price || listing.price;
    const value = Math.round(droppedQty * unit);
    if (value >= minSale) {
      events.push({
        kind: 'sale',
        playerId: listing.playerId,
        playerName: listing.playerName || before.playerName,
        droppedQty,
        price: unit,
        value,
        listingId: listing.id || before.id,
      });
    }
  });

  return { events, nextMap, baseline };
}

export function extractExchangeTraders(payload) {
  if (!payload || typeof payload !== 'object') return [];
  let ids = [];
  if (payload.status === 'success' && payload.data && Array.isArray(payload.data.ids)) {
    ids = payload.data.ids;
  } else if (Array.isArray(payload.ids)) {
    ids = payload.ids;
  } else if (Array.isArray(payload.data)) {
    ids = payload.data;
  } else if (Array.isArray(payload)) {
    ids = payload;
  }
  const seen = new Set();
  const out = [];
  ids.forEach((raw) => {
    const id = parseTargetId(raw && typeof raw === 'object' ? (raw.id != null ? raw.id : raw.player_id) : raw);
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push(id);
  });
  return out;
}

/**
 * Mug 2.0 payout range.
 * base 5%–10% * (1 + 0.05 * merits + plunder / 100).
 * Clothing Store (company_type === 5) multiplies both ends by 0.25.
 * `plunder` is a percent (0–100). `clothing` may be a boolean or company type 5.
 */
export function mugRange(cash, merits, plunder, clothing) {
  const money = clamp(cash, 0, Number.MAX_SAFE_INTEGER, 0);
  const meritN = clamp(merits, 0, 10, 0);
  const plunderPct = clamp(plunder, 0, 100, 0);
  const isClothing = clothing === true || Number(clothing) === CLOTHING_TYPE;
  const bonus = 1 + 0.05 * meritN + plunderPct / 100;
  const cut = isClothing ? 0.25 : 1;
  const roundRate = (r) => Math.round(r * 1e6) / 1e6;
  const lowRate = roundRate(0.05 * bonus * cut);
  const highRate = roundRate(0.10 * bonus * cut);
  const min = Math.floor(money * lowRate + 1e-6);
  const max = Math.floor(money * highRate + 1e-6);
  return { min, max, low: min, high: max, lowRate, highRate, clothing: isClothing };
}

export function parseFfNumber(v) {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

export function isClothingStore(data) {
  if (data === true || Number(data) === CLOTHING_TYPE) return true;
  if (!data || typeof data !== 'object') return false;
  const jobs = [data, data.job, data.profile && data.profile.job, data.company];
  return jobs.some((job) => {
    if (!job || typeof job !== 'object') return false;
    const type = Number(job.company_type != null ? job.company_type : job.type_id);
    if (type === CLOTHING_TYPE) return true;
    const name = String(job.company_name || job.name || '').toLowerCase();
    return name.indexOf('clothing store') !== -1;
  });
}

export function factionIdFromProfile(data) {
  const p = data && (data.profile || data);
  if (!p || typeof p !== 'object') return null;
  if (p.faction_id != null && p.faction_id !== '') {
    const n = Number(p.faction_id);
    return Number.isFinite(n) ? n : null;
  }
  if (p.faction && p.faction.faction_id != null) {
    const n = Number(p.faction.faction_id);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * 0–100 Mug Score matching Barracuda:
 * Okay Offline/Idle/Online base, sale-size bonus, freshness, FF bonus/penalty,
 * Clothing Store −40.
 */
export function computeMugScore(candidate, now, options) {
  const c = candidate || {};
  const opts = options || {};
  const t = Number(now) || Math.floor(Date.now() / 1000);
  const levelCap = Number(opts.maxLevel != null ? opts.maxLevel : c.maxLevel) || 0;
  if (levelCap > 0 && isNum(Number(c.level)) && Number(c.level) > levelCap) {
    return { score: 0, tier: 'LOW', excluded: true, why: 'Above max level' };
  }
  if (BLOCKED_STATES.includes(c.state)) {
    return { score: 0, tier: 'LOW', excluded: true, why: c.state };
  }
  const clothing = !!(c.clothing || opts.clothing);
  const hideClothing = opts.hideClothing != null ? !!opts.hideClothing : !!c.hideClothing;
  if (clothing && hideClothing) {
    return { score: 0, tier: 'LOW', excluded: true, why: 'CLOTHING (-75%)' };
  }
  const maxFF = Number(opts.maxFF != null ? opts.maxFF : c.maxFF) || 0;
  const ff = parseFfNumber(c.fairFight != null ? c.fairFight : c.fair_fight);
  if (maxFF > 0 && ff != null && ff > maxFF) {
    return { score: 0, tier: 'LOW', excluded: true, why: 'Fair Fight ' + ff.toFixed(2) };
  }

  let score = 18;
  if (c.state === 'Okay') {
    if (c.activity === 'Offline') score = 84;
    else if (c.activity === 'Idle') score = 80;
    else if (c.activity === 'Online') score = 70;
    else score = 62;
  } else if (c.state === 'Hospital') {
    const until = Number(c.until) || 0;
    const left = until > 0 ? Math.max(0, until - t) : 9999;
    score = left < 300 ? 52 + Math.round((1 - left / 300) * 16) : 24;
  } else if (c.state) {
    score = 12;
  }

  const value = Number(c.saleValue != null ? c.saleValue : c.value) || 0;
  if (value >= 100000000) score += 14;
  else if (value >= 25000000) score += 10;
  else if (value >= 5000000) score += 5;

  const detectedAt = Number(c.detectedAt) || t;
  const age = Math.max(0, t - detectedAt);
  if (age <= 30) score += 8;
  else if (age <= 120) score += 4;
  else if (age > 600) score -= 14;

  if (ff != null && ff <= FF_SAFE) score += 8;
  else if (ff != null && ff > FF_MID) score -= 8;

  if (clothing) score -= CLOTHING_PENALTY;
  score = Math.max(0, Math.min(100, Math.round(score)));
  return {
    score,
    tier: score >= 70 ? 'HIGH' : score >= 40 ? 'MED' : 'LOW',
    excluded: false,
    why: clothing ? 'CLOTHING (-75%)' : '',
  };
}

export function isRejected(cache, id, now, ttlSec) {
  if (!cache || typeof cache !== 'object') return false;
  const key = parseTargetId(id) || String(id || '');
  if (!key) return false;
  const at = Number(cache[key]);
  if (!Number.isFinite(at) || at <= 0) return false;
  const ttl = Number(ttlSec);
  if (!Number.isFinite(ttl) || ttl <= 0) return false;
  return (Number(now) - at) < ttl;
}

export function pruneMap(map, now, ttlSec) {
  const out = {};
  const t = Number(now) || 0;
  const ttl = Number(ttlSec) || 0;
  if (!map || typeof map !== 'object') return out;
  Object.keys(map).forEach((key) => {
    const at = Number(map[key]);
    if (!Number.isFinite(at) || at <= 0) return;
    if (ttl > 0 && t - at >= ttl) return;
    out[key] = at;
  });
  return out;
}

export function onCooldown(cooldown, id, now, cooldownSec) {
  if (!cooldown || typeof cooldown !== 'object') return false;
  const key = parseTargetId(id) || String(id || '');
  const at = Number(cooldown[key]);
  const windowSec = Number(cooldownSec) || 0;
  if (!Number.isFinite(at) || at <= 0 || windowSec <= 0) return false;
  return (Number(now) - at) < windowSec;
}

/**
 * Skip checks used before alerting: Clothing Store, own faction, max FF,
 * max level, and the per-target alert cooldown.
 */
export function shouldSkipTarget(target, options) {
  const t = target || {};
  const o = options || {};
  const now = Number(o.now) || Math.floor(Date.now() / 1000);

  if (parseBool(o.hideClothing, false) && (t.clothing || isClothingStore(t.companyType) || isClothingStore(t))) {
    return { skip: true, reject: true, reason: 'clothing' };
  }

  const skipFaction = Number(o.skipFactionId);
  const factionId = t.factionId != null ? Number(t.factionId) : factionIdFromProfile(t);
  if (skipFaction > 0 && Number.isFinite(factionId) && factionId === skipFaction) {
    return { skip: true, reject: true, reason: 'faction' };
  }

  const maxFF = Number(o.maxFF) || 0;
  const ff = parseFfNumber(t.fairFight != null ? t.fairFight : t.fair_fight);
  if (maxFF > 0 && ff != null && ff > maxFF) {
    return { skip: true, reject: true, reason: 'fair_fight' };
  }

  const maxLevel = Number(o.maxLevel) || 0;
  if (maxLevel > 0 && t.level != null && Number(t.level) > maxLevel) {
    return { skip: true, reject: true, reason: 'level' };
  }

  const cooldownSec = Number(o.alertCooldownSec != null ? o.alertCooldownSec : o.cooldownSec) || 0;
  if (onCooldown(o.cooldown, t.id, now, cooldownSec)) {
    return { skip: true, reject: false, reason: 'cooldown' };
  }

  return { skip: false, reject: false, reason: '' };
}

function statusLine(alert) {
  const state = cleanText(alert.status || alert.state, 20) || 'Unknown';
  const activity = cleanText(alert.activity, 20);
  const level = alert.level != null && alert.level !== '' ? String(alert.level) : '?';
  const label = state === 'Okay' && activity ? activity : state;
  return label + ' · Level ' + level;
}

function ffLine(alert) {
  const ff = parseFfNumber(alert.fairFight != null ? alert.fairFight : alert.fair_fight);
  const bs = cleanText(alert.bsHuman || alert.bs_estimate_human || '', 24)
    || (parseFfNumber(alert.bsEstimate != null ? alert.bsEstimate : alert.bs_estimate) != null
      ? String(alert.bsEstimate != null ? alert.bsEstimate : alert.bs_estimate)
      : '');
  if (ff == null && !bs) return '';
  const parts = [];
  if (ff != null) parts.push('FF ' + ff.toFixed(2));
  if (bs) parts.push('BS ' + bs);
  return parts.join(' · ');
}

export function attackUrl(id) {
  return 'https://www.torn.com/page.php?sid=attack&user2ID=' + encodeURIComponent(id);
}
export function bazaarUrl(id) {
  return 'https://www.torn.com/bazaar.php?userID=' + encodeURIComponent(id) + '#/';
}
export function profileUrl(id) {
  return 'https://www.torn.com/profiles.php?XID=' + encodeURIComponent(id);
}

/**
 * Discord webhook JSON with a single embed.
 * Green at score >= 75, amber at 55–74.
 */
export function buildDiscordPayload(alert) {
  const a = alert || {};
  const id = parseTargetId(a.id) || String(a.id || '');
  const name = cleanText(a.name, 40) || ('Player ' + id);
  const score = Math.max(0, Math.min(100, Math.round(Number(a.score) || 0)));
  const sale = Number(a.saleValue != null ? a.saleValue : a.value) || 0;
  const trigger = cleanText(a.trigger || a.summary || a.kind || 'Radar hit', 120);
  const range = a.mugRange || mugRange(sale, a.merits, a.plunder, a.clothing);
  const min = range.min != null ? range.min : range.low;
  const max = range.max != null ? range.max : range.high;
  const fields = [
    { name: 'Trigger / Sale value', value: trigger + (sale ? ' · ' + formatMoney(sale) : ''), inline: false },
    { name: 'Status + Level', value: statusLine(a), inline: true },
  ];
  const ff = ffLine(a);
  if (ff) fields.push({ name: 'Fair Fight / BS', value: ff, inline: true });
  fields.push({
    name: 'Est. Mug Range',
    value: formatMoney(min) + ' – ' + formatMoney(max),
    inline: true,
  });
  fields.push({
    name: 'Direct Links',
    value: '[Attack](' + attackUrl(id) + ') · [Bazaar](' + bazaarUrl(id) + ') · [Profile](' + profileUrl(id) + ')',
    inline: false,
  });

  return {
    username: 'Barracuda',
    embeds: [{
      title: '🎯 ' + name + ' [' + id + '] — Score ' + score + '/100',
      color: score >= 75 ? COLOR_HIGH : COLOR_MID,
      fields,
      footer: { text: 'Barracuda' },
    }],
  };
}

export function readConfig(env) {
  const e = env || {};
  return {
    watchItems: parseItemIds(e.WATCH_ITEMS || '206,367,370,283,329,330,331,332'),
    itemsPerTick: Math.max(1, Math.floor(Number(e.ITEMS_PER_TICK) || 3)),
    minSaleValue: Math.max(0, Number(e.MIN_SALE_VALUE) || 1000000),
    minScore: Math.max(0, Math.min(100, Number(e.MIN_SCORE) || 55)),
    skipFactionId: Math.max(0, Number(e.SKIP_FACTION_ID) || 0),
    hideClothing: parseBool(e.HIDE_CLOTHING, true),
    maxFF: Math.max(0, Number(e.MAX_FF) || 0),
    maxLevel: Math.max(0, Number(e.MAX_LEVEL) || 0),
    mugMerits: clamp(e.MUG_MERITS, 0, 10, 10),
    plunderPct: clamp(e.PLUNDER_PCT, 0, 100, 0),
    alertCooldownSec: Math.max(0, Number(e.ALERT_COOLDOWN_SEC) || 1800),
    rejectTtlSec: Math.max(0, Number(e.REJECT_TTL_SEC) || 86400),
    ownerId: String(e.OWNER_ID || '2133812'),
    ownerName: String(e.OWNER_NAME || 'OGChigs'),
    priceXanax: Math.max(1, Number(e.PRICE_XANAX) || 1),
    periodDays: Math.max(1, Number(e.PERIOD_DAYS) || 15),
    xanaxItemId: Math.max(1, Number(e.XANAX_ITEM_ID) || 206),
    requireSubscription: parseBool(e.REQUIRE_SUBSCRIPTION, false),
  };
}

export const FEED_MAX_ITEMS = 25;
export const FEED_MAX_AGE_SEC = 1800;
export const CLIENT_REJECT_TTL_SEC = 86400;
export const CLIENT_MUG_COOLDOWN_SEC = 43200;

function asTimeMap(raw) {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

function compactFeedAlert(alert, now) {
  const a = alert && typeof alert === 'object' ? alert : {};
  const playerId = parseTargetId(a.playerId != null ? a.playerId : a.id) || '';
  const createdAt = Math.max(0, Math.floor(Number(a.createdAt) || Number(now) || 0));
  const id = cleanText(a.id, 40) || (playerId ? playerId + ':' + createdAt : String(createdAt));
  const status = cleanText(a.status || a.state, 20);
  const activity = cleanText(a.activity, 20);
  const level = a.level != null && a.level !== '' && Number.isFinite(Number(a.level)) ? Number(a.level) : null;
  const statusDesc = cleanText(a.statusDesc, 40) || statusLine({
    status,
    activity,
    level,
  });
  const range = a.mugRange && typeof a.mugRange === 'object' ? a.mugRange : null;
  const mugMin = Number(a.mugMin != null ? a.mugMin : (range && (range.min != null ? range.min : range.low)));
  const mugMax = Number(a.mugMax != null ? a.mugMax : (range && (range.max != null ? range.max : range.high)));
  const ff = parseFfNumber(a.fairFight != null ? a.fairFight : a.fair_fight);
  const bsHuman = cleanText(a.bsHuman || a.bs_estimate_human || a.bsEstimateHuman || '', 24);
  const bsEstimate = parseFfNumber(a.bsEstimate != null ? a.bsEstimate : a.bs_estimate);
  return {
    id,
    playerId,
    name: cleanText(a.name, 40) || (playerId ? 'Player ' + playerId : ''),
    level,
    score: Math.max(0, Math.min(100, Math.round(Number(a.score) || 0))),
    trigger: cleanText(a.trigger || a.summary || a.kind || 'Radar hit', 120),
    saleValue: Number(a.saleValue != null ? a.saleValue : a.value) || 0,
    status,
    statusDesc,
    fairFight: ff,
    bsHuman,
    bsEstimate,
    bs_estimate: bsEstimate,
    bs_estimate_human: bsHuman,
    mugMin: Number.isFinite(mugMin) ? mugMin : 0,
    mugMax: Number.isFinite(mugMax) ? mugMax : 0,
    clothing: !!(a.clothing),
    createdAt,
  };
}

/**
 * Keep a compact live alert feed for GET /feed.
 * Same playerId is replaced with the fresher entry, old rows are pruned, and the list is capped.
 */
export function recordAlertFeed(feed, alert, now, maxItems = FEED_MAX_ITEMS, maxAgeSec = FEED_MAX_AGE_SEC) {
  const t = Math.max(0, Math.floor(Number(now) || 0));
  const cap = Math.max(1, Math.floor(Number(maxItems) || FEED_MAX_ITEMS));
  const maxAge = Math.max(0, Number(maxAgeSec) || FEED_MAX_AGE_SEC);
  const next = compactFeedAlert(alert, t);
  const kept = [];
  (Array.isArray(feed) ? feed : []).forEach((row) => {
    const item = compactFeedAlert(row, t);
    if (!item.playerId && !item.id) return;
    if (maxAge > 0 && t - item.createdAt > maxAge) return;
    if (next.playerId && item.playerId === next.playerId) return;
    kept.push(item);
  });
  if (next.playerId || next.id) {
    if (!(maxAge > 0 && t - next.createdAt > maxAge)) kept.unshift(next);
  }
  return kept.slice(0, cap);
}

/**
 * Clamp a client-supplied mug timestamp so it cannot sit in the future and
 * lock a target on cooldown indefinitely. Missing or invalid values become `now`.
 */
export function clampMuggedAt(muggedAt, now) {
  const t = Math.max(0, Math.floor(Number(now) || 0));
  const at = Math.floor(Number(muggedAt));
  if (!Number.isFinite(at) || at <= 0) return t;
  return Math.min(at, t);
}

function asUserRejects(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  Object.keys(raw).forEach((playerId) => {
    const id = parseTargetId(playerId);
    if (!id) return;
    out[id] = asTimeMap(raw[playerId]);
  });
  return out;
}

export function userIgnoreMap(state, playerId) {
  const id = parseTargetId(playerId);
  if (!id || !state || typeof state !== 'object') return {};
  const all = asUserRejects(state.userRejects);
  return asTimeMap(all[id]);
}

export function isUserIgnored(state, playerId, targetId, now, ttlSec) {
  return isRejected(userIgnoreMap(state, playerId), targetId, now, ttlSec);
}

export function filterFeedForUser(feed, state, playerId, now, ttlSec = CLIENT_REJECT_TTL_SEC) {
  const rows = Array.isArray(feed) ? feed : [];
  if (!parseTargetId(playerId)) return rows.slice();
  return rows.filter((row) => {
    const targetId = row && (row.playerId != null ? row.playerId : row.id);
    return !isUserIgnored(state, playerId, targetId, now, ttlSec);
  });
}

/**
 * Merge client ignore / mug reports.
 * Ignores are stored per subscriber player ID so one user cannot hide a target
 * from Discord or from every other subscriber. Mug timestamps are clamped to now.
 */
export function applyClientSync(state, payload, now, playerId) {
  const next = state && typeof state === 'object' ? state : emptyState();
  const body = payload && typeof payload === 'object' ? payload : {};
  const t = Math.max(0, Math.floor(Number(now) || 0));
  next.rejected = asTimeMap(next.rejected);
  next.rejects = asTimeMap(next.rejects);
  next.cooldown = asTimeMap(next.cooldown);
  next.cooldowns = asTimeMap(next.cooldowns);
  next.userRejects = asUserRejects(next.userRejects);

  const ignoreId = parseTargetId(body.ignoreId);
  const ownerId = parseTargetId(playerId);
  if (ignoreId && ownerId) {
    const mine = asTimeMap(next.userRejects[ownerId]);
    mine[ignoreId] = t;
    next.userRejects[ownerId] = mine;
  }

  const muggedId = parseTargetId(body.muggedId);
  if (muggedId) {
    const muggedAt = clampMuggedAt(body.muggedAt, t);
    next.cooldowns[muggedId] = muggedAt;
    next.cooldown[muggedId] = muggedAt;
  }

  return next;
}

function requestToken(request) {
  if (!request) return '';
  const headers = request.headers;
  let header = '';
  if (headers && typeof headers.get === 'function') header = headers.get('Authorization') || '';
  else if (headers && typeof headers === 'object') {
    header = headers.Authorization || headers.authorization || '';
  }
  const bearer = /^Bearer\s+(.+)$/i.exec(String(header).trim());
  if (bearer) return bearer[1].trim();
  try {
    const url = new URL(request.url || '', 'https://mug-radar.local');
    return String(url.searchParams.get('token') || '').trim();
  } catch (e) {
    return '';
  }
}

/**
 * Feed/sync auth against FEED_TOKEN or ADMIN_TOKEN.
 * GET /feed (`requireToken` false) is open when no secret is configured.
 * POST /sync (`requireToken` true) returns 403 with no secret and 401 when the token is wrong.
 */
export function checkFeedAuth(request, env, requireToken) {
  const secret = String((env && (env.FEED_TOKEN || env.ADMIN_TOKEN)) || '');
  if (!secret) {
    if (requireToken) return { ok: false, status: 403, error: 'POST /sync is disabled until FEED_TOKEN or ADMIN_TOKEN is set.' };
    return { ok: true, status: 200 };
  }
  const token = requestToken(request);
  if (token && token === secret) return { ok: true, status: 200 };
  return { ok: false, status: 401, error: 'Unauthorized' };
}

export const EXCHANGE_INTERVAL_SEC = 300;
export const EXCHANGE_BACKOFF_STEPS_SEC = [300, 600, 1200, 1800];
export const PAYMENT_SYNC_COOLDOWN_SEC = 300;
export const PAYMENT_ERROR5_BACKOFF_STEPS_SEC = [300, 600, 1200, 1800];
export const AUTH_VERIFY_COOLDOWN_SEC = 15;
export const AUTH_REFRESH_COOLDOWN_SEC = 20;

export function emptyExchangeHealth() {
  return {
    lastOkAt: 0,
    lastError: '',
    nextRetryAt: 0,
    failCount: 0,
  };
}

export function hydrateExchangeHealth(raw) {
  const base = emptyExchangeHealth();
  if (!raw || typeof raw !== 'object') return base;
  base.lastOkAt = Math.max(0, Math.floor(Number(raw.lastOkAt) || 0));
  base.lastError = cleanText(raw.lastError, 140);
  base.nextRetryAt = Math.max(0, Math.floor(Number(raw.nextRetryAt) || 0));
  base.failCount = Math.max(0, Math.floor(Number(raw.failCount) || 0));
  return base;
}

export function exchangeApiKey(env) {
  const dedicated = env && env.EXCHANGE_TORN_API_KEY != null ? String(env.EXCHANGE_TORN_API_KEY).trim() : '';
  if (dedicated) return dedicated;
  return env && env.TORN_API_KEY != null ? String(env.TORN_API_KEY).trim() : '';
}

export function exchangeBackoffSec(failCount) {
  const n = Math.max(1, Math.floor(Number(failCount) || 1));
  const idx = Math.min(EXCHANGE_BACKOFF_STEPS_SEC.length, n) - 1;
  return EXCHANGE_BACKOFF_STEPS_SEC[idx];
}

export function shouldFetchExchange(state, now) {
  const t = Math.max(0, Math.floor(Number(now) || 0));
  const health = hydrateExchangeHealth(state && state.exchangeHealth);
  if (health.nextRetryAt && t < health.nextRetryAt) return false;
  const last = Math.max(0, Number(state && state.lastExchangeAt) || 0);
  return t - last >= EXCHANGE_INTERVAL_SEC;
}

export function recordExchangeOk(state, now) {
  const next = state && typeof state === 'object' ? state : emptyState();
  const t = Math.max(0, Math.floor(Number(now) || 0));
  next.lastExchangeAt = t;
  next.exchangeHealth = {
    lastOkAt: t,
    lastError: '',
    nextRetryAt: 0,
    failCount: 0,
  };
  return next;
}

export function recordExchangeError(state, now, error) {
  const next = state && typeof state === 'object' ? state : emptyState();
  const t = Math.max(0, Math.floor(Number(now) || 0));
  const prev = hydrateExchangeHealth(next.exchangeHealth);
  const failCount = prev.failCount + 1;
  next.exchangeHealth = {
    lastOkAt: prev.lastOkAt,
    lastError: cleanText(error, 140) || 'Torn Exchange request failed',
    nextRetryAt: t + exchangeBackoffSec(failCount),
    failCount,
  };
  return next;
}

export function emptyState() {
  return {
    cursor: 0,
    snapshots: {},
    ready: {},
    rejected: {},
    rejects: {},
    cooldown: {},
    cooldowns: {},
    userRejects: {},
    lastExchangeAt: 0,
    exchangeHealth: emptyExchangeHealth(),
    traders: [],
    alertFeed: [],
    lastTickAt: 0,
  };
}

export function hydrateState(raw) {
  const base = emptyState();
  if (!raw || typeof raw !== 'object') return base;
  base.cursor = Math.max(0, Math.floor(Number(raw.cursor) || 0));
  base.lastExchangeAt = Math.max(0, Number(raw.lastExchangeAt) || 0);
  base.exchangeHealth = hydrateExchangeHealth(raw.exchangeHealth);
  base.userRejects = asUserRejects(raw.userRejects);
  base.lastTickAt = Math.max(0, Number(raw.lastTickAt) || 0);
  base.traders = Array.isArray(raw.traders) ? raw.traders.map(parseTargetId).filter(Boolean) : [];
  base.rejected = asTimeMap(raw.rejected);
  base.rejects = asTimeMap(raw.rejects);
  Object.keys(base.rejects).forEach((id) => {
    if (base.rejected[id] == null) base.rejected[id] = base.rejects[id];
  });
  Object.keys(base.rejected).forEach((id) => {
    if (base.rejects[id] == null) base.rejects[id] = base.rejected[id];
  });
  base.cooldown = asTimeMap(raw.cooldown);
  base.cooldowns = asTimeMap(raw.cooldowns);
  base.ready = raw.ready && typeof raw.ready === 'object' ? raw.ready : {};
  base.alertFeed = Array.isArray(raw.alertFeed)
    ? raw.alertFeed.map((row) => compactFeedAlert(row, base.lastTickAt)).filter((row) => row.playerId)
    : [];
  const snaps = raw.snapshots && typeof raw.snapshots === 'object' ? raw.snapshots : {};
  Object.keys(snaps).forEach((itemId) => {
    base.snapshots[itemId] = listingsToMap(
      Array.isArray(snaps[itemId]) ? snaps[itemId] : Object.values(snaps[itemId] || {}),
    );
  });
  return base;
}

export const BILLING_LOG_CAP = 500;
export const SESSION_TTL_SEC = 30 * 86400;
export const SESSION_CAP = 300;
export const DAY_SEC = 86400;
export const PAYMENT_ERROR_MAX = 140;
export const PAYMENT_ALERT_INTERVAL_SEC = 6 * 3600;
export const PAYMENT_ERROR_16 = 'Torn error 16: Full Access API key required for user logs';

export function emptyBillingState() {
  return {
    subscribers: {},
    processedLogs: [],
    sessions: {},
    lastPaymentCheckAt: 0,
    lastPaymentOkAt: 0,
    lastPaymentError: '',
    lastPaymentErrorAt: 0,
    lastPaymentAlertAt: 0,
    paymentBackoffUntil: 0,
    paymentFailCount: 0,
    authLimits: { verifyIp: {}, verifyKey: {}, refreshIp: {}, refreshToken: {} },
  };
}

export function hydrateBillingState(raw) {
  const base = emptyBillingState();
  if (!raw || typeof raw !== 'object') return base;
  const subs = raw.subscribers && typeof raw.subscribers === 'object' && !Array.isArray(raw.subscribers)
    ? raw.subscribers
    : {};
  Object.keys(subs).forEach((id) => {
    const playerId = parseTargetId(id);
    const row = subs[id];
    if (!playerId || !row || typeof row !== 'object') return;
    base.subscribers[playerId] = {
      expiresAt: Math.max(0, Math.floor(Number(row.expiresAt) || 0)),
      totalXanax: Math.max(0, Number(row.totalXanax) || 0),
      lastPaidAt: Math.max(0, Math.floor(Number(row.lastPaidAt) || 0)),
      note: cleanText(row.note, 80),
    };
  });
  base.processedLogs = Array.isArray(raw.processedLogs)
    ? raw.processedLogs.map((id) => String(id)).filter(Boolean).slice(-BILLING_LOG_CAP)
    : [];
  base.sessions = raw.sessions && typeof raw.sessions === 'object' && !Array.isArray(raw.sessions)
    ? raw.sessions
    : {};
  base.lastPaymentCheckAt = Math.max(0, Math.floor(Number(raw.lastPaymentCheckAt) || 0));
  base.lastPaymentOkAt = Math.max(0, Math.floor(Number(raw.lastPaymentOkAt) || 0));
  base.paymentBackoffUntil = Math.max(0, Math.floor(Number(raw.paymentBackoffUntil) || 0));
  base.paymentFailCount = Math.max(0, Math.floor(Number(raw.paymentFailCount) || 0));
  base.authLimits = hydrateAuthLimits(raw.authLimits);
  base.lastPaymentError = cleanText(raw.lastPaymentError, PAYMENT_ERROR_MAX);
  if (base.lastPaymentError) {
    base.lastPaymentErrorAt = Math.max(0, Math.floor(Number(raw.lastPaymentErrorAt) || 0));
    base.lastPaymentAlertAt = Math.max(0, Math.floor(Number(raw.lastPaymentAlertAt) || 0));
  } else {
    base.lastPaymentError = '';
    base.lastPaymentErrorAt = 0;
    base.lastPaymentAlertAt = 0;
  }
  return base;
}

function tornErrorMessage(info) {
  const src = info && typeof info === 'object' ? info : {};
  if (typeof src.tornError === 'string') return src.tornError;
  if (src.tornError && typeof src.tornError === 'object') {
    if (typeof src.tornError.error === 'string') return src.tornError.error;
    if (typeof src.tornError.message === 'string') return src.tornError.message;
  }
  if (typeof src.message === 'string') return src.message;
  return '';
}

/**
 * Short, secret-free payment-sync error. Error 16 always uses the Full Access wording.
 */
export function formatPaymentSyncError(info) {
  const src = info && typeof info === 'object' ? info : { message: info };
  const code = src.tornCode != null ? Number(src.tornCode) : NaN;
  if (code === 16) return PAYMENT_ERROR_16;
  if (Number.isFinite(code)) {
    const detail = cleanText(tornErrorMessage(src), 80);
    return cleanText('Torn error ' + code + (detail ? ': ' + detail : ''), PAYMENT_ERROR_MAX);
  }
  if (src.missingKey) return 'TORN_API_KEY is not set on mug-radar-worker';
  if (src.httpStatus) {
    return cleanText('Torn log request failed (HTTP ' + src.httpStatus + ')', PAYMENT_ERROR_MAX);
  }
  if (src.network) return 'Could not reach Torn logs';
  return cleanText(src.message || 'Payment sync failed', PAYMENT_ERROR_MAX) || 'Payment sync failed';
}

export function recordPaymentSyncError(billingState, errorMessage, now) {
  const state = hydrateBillingState(billingState);
  const t = Math.max(0, Math.floor(Number(now) || 0));
  state.lastPaymentError = cleanText(errorMessage, PAYMENT_ERROR_MAX) || 'Payment sync failed';
  state.lastPaymentErrorAt = t;
  return state;
}

export function recordPaymentSyncOk(billingState, now) {
  const state = hydrateBillingState(billingState);
  state.lastPaymentOkAt = Math.max(0, Math.floor(Number(now) || 0));
  state.lastPaymentError = '';
  state.lastPaymentErrorAt = 0;
  state.lastPaymentAlertAt = 0;
  state.paymentBackoffUntil = 0;
  state.paymentFailCount = 0;
  return state;
}

export function paymentError5BackoffSec(failCount) {
  const n = Math.max(1, Math.floor(Number(failCount) || 1));
  const idx = Math.min(PAYMENT_ERROR5_BACKOFF_STEPS_SEC.length, n) - 1;
  return PAYMENT_ERROR5_BACKOFF_STEPS_SEC[idx];
}

export function recordPaymentRateLimit(billingState, now) {
  const state = hydrateBillingState(billingState);
  const t = Math.max(0, Math.floor(Number(now) || 0));
  state.paymentFailCount = Math.max(0, Math.floor(Number(state.paymentFailCount) || 0)) + 1;
  state.paymentBackoffUntil = t + paymentError5BackoffSec(state.paymentFailCount);
  return state;
}

/**
 * Live Torn log=4103 calls stay at least PAYMENT_SYNC_COOLDOWN_SEC apart.
 * Admin force may skip that cooldown, but never the error-5 backoff window.
 * `/auth/status?refresh=1` must pass forceAdmin false.
 */
export function shouldSyncPayments(billingState, now, opts) {
  const state = hydrateBillingState(billingState);
  const t = Math.max(0, Math.floor(Number(now) || 0));
  const forceAdmin = !!(opts && opts.forceAdmin);
  if (state.paymentBackoffUntil && t < state.paymentBackoffUntil) return false;
  if (forceAdmin) return true;
  if (state.lastPaymentCheckAt && t - state.lastPaymentCheckAt < PAYMENT_SYNC_COOLDOWN_SEC) return false;
  return true;
}

function asLimitMap(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  Object.keys(raw).forEach((key) => {
    const at = Math.max(0, Math.floor(Number(raw[key]) || 0));
    if (!key || !at) return;
    out[String(key)] = at;
  });
  return out;
}

export function hydrateAuthLimits(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    verifyIp: asLimitMap(src.verifyIp),
    verifyKey: asLimitMap(src.verifyKey),
    refreshIp: asLimitMap(src.refreshIp),
    refreshToken: asLimitMap(src.refreshToken),
  };
}

export function takeRateLimit(bucket, key, now, windowSec) {
  const map = asLimitMap(bucket);
  const id = String(key || '').trim();
  const t = Math.max(0, Math.floor(Number(now) || 0));
  const window = Math.max(1, Math.floor(Number(windowSec) || 1));
  if (!id) return { ok: true, retryAt: 0, bucket: map };
  const prev = Number(map[id]) || 0;
  if (prev && t - prev < window) {
    return { ok: false, retryAt: prev + window, bucket: map };
  }
  const next = Object.assign({}, map);
  next[id] = t;
  Object.keys(next).forEach((k) => {
    if (t - Number(next[k]) > 3600) delete next[k];
  });
  return { ok: true, retryAt: 0, bucket: next };
}

export function hashSecret(value) {
  const s = String(value || '');
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

export function sessionIsActive(session, now, ttlSec = SESSION_TTL_SEC) {
  if (!session || typeof session !== 'object') return false;
  const playerId = parseTargetId(session.playerId);
  const issuedAt = Math.max(0, Math.floor(Number(session.issuedAt) || 0));
  if (!playerId || !issuedAt) return false;
  const t = Math.max(0, Math.floor(Number(now) || 0));
  const ttl = Math.max(0, Number(ttlSec) || SESSION_TTL_SEC);
  if (ttl > 0 && t - issuedAt >= ttl) return false;
  return true;
}

export function replacePlayerSession(sessions, playerId, token, row, now) {
  const id = parseTargetId(playerId);
  const next = pruneSessions(sessions, now);
  if (!id || !token) return next;
  Object.keys(next).forEach((existing) => {
    if (next[existing] && String(next[existing].playerId) === String(id)) delete next[existing];
  });
  const issuedAt = Math.max(0, Math.floor(Number(row && row.issuedAt) || Number(now) || 0));
  next[token] = {
    playerId: id,
    name: cleanText(row && row.name, 40),
    issuedAt,
  };
  return pruneSessions(next, now);
}

export function shouldSendPaymentAlert(billingState, now, intervalSec = PAYMENT_ALERT_INTERVAL_SEC) {
  const state = hydrateBillingState(billingState);
  if (!state.lastPaymentError) return false;
  const t = Math.max(0, Math.floor(Number(now) || 0));
  const interval = Math.max(0, Number(intervalSec) || PAYMENT_ALERT_INTERVAL_SEC);
  if (!state.lastPaymentAlertAt) return true;
  return t - state.lastPaymentAlertAt >= interval;
}

export function markPaymentAlertSent(billingState, now) {
  const state = hydrateBillingState(billingState);
  state.lastPaymentAlertAt = Math.max(0, Math.floor(Number(now) || 0));
  return state;
}

export function paymentSyncStatus(billingState, opts) {
  const state = hydrateBillingState(billingState);
  const status = {
    paymentSyncOk: !state.lastPaymentError,
    lastPaymentOkAt: state.lastPaymentOkAt,
  };
  if (opts && opts.includeError) status.paymentSyncError = state.lastPaymentError;
  return status;
}

export function buildPaymentSyncAlertPayload(errorMessage) {
  const error = cleanText(errorMessage, PAYMENT_ERROR_MAX) || 'Payment sync failed';
  const fix = error === PAYMENT_ERROR_16 || /Torn error 16/.test(error)
    ? 'Update TORN_API_KEY on mug-radar-worker to a Full Access Torn key.'
    : 'Check TORN_API_KEY on mug-radar-worker and confirm the Worker can read Torn user logs (log=4103).';
  return {
    username: 'Barracuda',
    embeds: [{
      title: 'Barracuda Xanax payment sync is failing',
      color: COLOR_MID,
      description: error + '\n\n' + fix,
      footer: { text: 'Barracuda' },
    }],
  };
}

function logEntries(logPayload) {
  const src = logPayload && typeof logPayload === 'object' ? logPayload : {};
  const log = src.log != null ? src.log : src;
  if (Array.isArray(log)) {
    return log.map((entry, i) => {
      const row = entry && typeof entry === 'object' ? entry : {};
      const logId = row.id != null ? row.id : (row.logId != null ? row.logId : i);
      return { logId: String(logId), entry: row };
    });
  }
  if (log && typeof log === 'object') {
    return Object.keys(log).map((logId) => ({ logId: String(logId), entry: log[logId] }));
  }
  return [];
}

const BARRACUDA_SPELLINGS = [
  'barracuda', 'baracuda', 'barracudda', 'baracudda', 'baracooda', 'barracooda',
  'barakuda', 'barrakuda', 'barikuda', 'barrikuda', 'barrcuda', 'barracda',
  'berracuda', 'beracuda', 'barrucuda', 'barucuda', 'barracude', 'baracude',
  'barracud', 'baracud', 'barracuad', 'brracuda', 'barracuuda', 'baracudaa',
  'baracoodaa', 'barrakooda', 'barracuta', 'baracuta', 'barracudah',
  'cuda', 'kuda', 'barra',
];
const BARRACUDA_SPELLING_SET = new Set(BARRACUDA_SPELLINGS);

function levenshtein(a, b) {
  const left = String(a || '');
  const right = String(b || '');
  if (left === right) return 0;
  if (!left.length) return right.length;
  if (!right.length) return left.length;
  const prev = new Array(right.length + 1);
  const curr = new Array(right.length + 1);
  for (let j = 0; j <= right.length; j++) prev[j] = j;
  for (let i = 1; i <= left.length; i++) {
    curr[0] = i;
    const lc = left.charCodeAt(i - 1);
    for (let j = 1; j <= right.length; j++) {
      const cost = lc === right.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= right.length; j++) prev[j] = curr[j];
  }
  return prev[right.length];
}

function tokenMatchesBarracuda(token) {
  if (!token) return false;
  if (BARRACUDA_SPELLING_SET.has(token)) return true;
  if (token.length >= 6 && token.length <= 12 && levenshtein(token, 'barracuda') <= 2) return true;
  if (levenshtein(token, 'baracuda') <= 1) return true;
  if (levenshtein(token, 'barakuda') <= 1) return true;
  return false;
}

/**
 * True when a Torn item-send message is Barracuda or a common misspelling.
 * Blank, unrelated, and other-product messages return false.
 */
export function matchesBarracudaMessage(message) {
  if (typeof message !== 'string') return false;
  const trimmed = message.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  const tokens = lower.match(/[a-z]+/g) || [];
  const compact = lower.replace(/[^a-z]/g, '');
  if (!compact) return false;
  if (tokens.some(tokenMatchesBarracuda)) return true;
  if (tokenMatchesBarracuda(compact)) return true;
  for (let i = 0; i < BARRACUDA_SPELLINGS.length; i++) {
    if (compact.includes(BARRACUDA_SPELLINGS[i])) return true;
  }
  return false;
}

function xanaxQtyFromData(data, xanaxItemId) {
  if (!data || typeof data !== 'object') return 0;
  const want = Number(xanaxItemId) || 206;
  let qty = 0;
  const items = data.items;
  if (Array.isArray(items)) {
    items.forEach((item) => {
      if (!item || typeof item !== 'object') return;
      const id = Number(item.id != null ? item.id : (item.item != null ? item.item : item.item_id));
      if (id !== want) return;
      qty += Number(item.qty != null ? item.qty : (item.quantity != null ? item.quantity : 1)) || 0;
    });
  } else if (items && typeof items === 'object') {
    Object.keys(items).forEach((key) => {
      if (Number(key) !== want) return;
      const raw = items[key];
      if (Array.isArray(raw)) qty += Number(raw[0]) || 0;
      else if (raw && typeof raw === 'object') qty += Number(raw.qty != null ? raw.qty : (raw.quantity != null ? raw.quantity : 0)) || 0;
      else qty += Number(raw) || 0;
    });
  }
  if (!qty && Number(data.item) === want) {
    qty = Number(data.qty || data.quantity || 1) || 1;
  }
  return qty;
}

function senderIdFromData(data) {
  if (!data || typeof data !== 'object') return null;
  const raw = data.sender != null ? data.sender : data.from;
  if (raw && typeof raw === 'object') return parseTargetId(raw.id != null ? raw.id : raw.user_id);
  return parseTargetId(raw);
}

/**
 * Parse Torn item-receive logs into Xanax receipts.
 * Accepts Torn v2 `{ log: [...] }` and Torn v1 `{ log: { [logId]: { ... } } }`.
 * Only receipts whose send message matches Barracuda are credited.
 */
export function extractXanaxReceipts(logPayload, xanaxItemId = 206) {
  const itemId = Number(xanaxItemId) || 206;
  const out = [];
  logEntries(logPayload).forEach(({ logId, entry }) => {
    if (!entry || typeof entry !== 'object') return;
    const data = entry.data && typeof entry.data === 'object' ? entry.data : entry;
    const senderId = senderIdFromData(data);
    const qty = xanaxQtyFromData(data, itemId);
    const message = typeof data.message === 'string' ? data.message : (typeof entry.message === 'string' ? entry.message : '');
    if (!senderId || qty <= 0) return;
    if (!matchesBarracudaMessage(message)) return;
    out.push({
      logId,
      senderId,
      qty,
      timestamp: Math.max(0, Math.floor(Number(entry.timestamp) || Number(data.timestamp) || 0)),
      message,
    });
  });
  return out;
}

function subscriberRow(raw) {
  const row = raw && typeof raw === 'object' ? raw : {};
  return {
    expiresAt: Math.max(0, Math.floor(Number(row.expiresAt) || 0)),
    totalXanax: Math.max(0, Number(row.totalXanax) || 0),
    lastPaidAt: Math.max(0, Math.floor(Number(row.lastPaidAt) || 0)),
    note: cleanText(row.note, 80),
  };
}

/**
 * Credit Xanax receipts onto billing state. Dedupes by logId and keeps the latest 500 IDs.
 */
export function applyXanaxPayments(billingState, receipts, now, priceXanax = 1, periodDays = 15) {
  const state = hydrateBillingState(billingState);
  const t = Math.max(0, Math.floor(Number(now) || 0));
  const price = Math.max(1, Number(priceXanax) || 1);
  const days = Math.max(1, Number(periodDays) || 15);
  const seen = new Set(state.processedLogs);
  const credited = [];

  (Array.isArray(receipts) ? receipts : []).forEach((receipt) => {
    if (!receipt || typeof receipt !== 'object') return;
    const logId = String(receipt.logId == null ? '' : receipt.logId);
    if (!logId || seen.has(logId)) return;
    seen.add(logId);
    state.processedLogs.push(logId);
    const qty = Number(receipt.qty) || 0;
    const senderId = parseTargetId(receipt.senderId);
    if (!senderId || qty < price) return;
    const periods = qty / price;
    const addedSec = Math.floor(periods * days * DAY_SEC);
    if (addedSec <= 0) return;
    const prev = subscriberRow(state.subscribers[senderId]);
    const expiresAt = Math.max(t, prev.expiresAt) + addedSec;
    state.subscribers[senderId] = {
      expiresAt,
      totalXanax: prev.totalXanax + qty,
      lastPaidAt: t,
      note: prev.note,
    };
    credited.push({ logId, senderId, qty, addedSec, expiresAt });
  });

  if (state.processedLogs.length > BILLING_LOG_CAP) {
    state.processedLogs = state.processedLogs.slice(-BILLING_LOG_CAP);
  }
  return { state, credited };
}

export function grantSubscription(billingState, playerId, days, now, note) {
  const state = hydrateBillingState(billingState);
  const id = parseTargetId(playerId);
  if (!id) return state;
  const t = Math.max(0, Math.floor(Number(now) || 0));
  const add = Math.max(0, Number(days) || 0) * DAY_SEC;
  const prev = subscriberRow(state.subscribers[id]);
  state.subscribers[id] = {
    expiresAt: Math.max(t, prev.expiresAt) + add,
    totalXanax: prev.totalXanax,
    lastPaidAt: prev.lastPaidAt,
    note: note != null && note !== '' ? cleanText(note, 80) : prev.note,
  };
  return state;
}

export function revokeSubscription(billingState, playerId) {
  const state = hydrateBillingState(billingState);
  const id = parseTargetId(playerId);
  if (id) delete state.subscribers[id];
  return state;
}

export function subscriptionInstructions(config) {
  const cfg = config || {};
  const price = Number(cfg.priceXanax) || 1;
  const days = Number(cfg.periodDays) || 15;
  const name = cfg.ownerName || cfg.payToName || 'OGChigs';
  const id = Number(cfg.ownerId || cfg.payToId) || 2133812;
  return '1. Save your Torn API key in Barracuda (Public or Limited access is enough). '
    + '2. Send ' + price + ' Xanax to ' + name + ' [' + id + '] with Barracuda in the message ('
    + price + ' Xanax = ' + days + ' days; ' + (price * 2) + ' Xanax = ' + (days * 2)
    + ' days). Multiple Xanax stacks and common typos of Barracuda also count. '
    + '3. Wait ~1-2 minutes and tap Check Payment to unlock. '
    + '4. If it has not unlocked within 5 minutes, message ' + name + ' [' + id + '] in Torn.';
}

export function licenseStatus(billingState, playerId, now, config) {
  const cfg = config || {};
  const id = parseTargetId(playerId) || String(playerId || '');
  const t = Math.max(0, Math.floor(Number(now) || 0));
  const instructions = subscriptionInstructions(cfg);
  if (String(id) === String(cfg.ownerId || '')) {
    return {
      active: true,
      owner: true,
      playerId: id,
      expiresAt: null,
      daysLeft: null,
      hoursLeft: null,
      totalXanax: 0,
      instructions,
    };
  }
  const state = hydrateBillingState(billingState);
  const row = state.subscribers[id];
  const expiresAt = row ? Math.max(0, Math.floor(Number(row.expiresAt) || 0)) : 0;
  const remaining = Math.max(0, expiresAt - t);
  return {
    active: expiresAt > t,
    owner: false,
    playerId: id,
    expiresAt: expiresAt || null,
    daysLeft: Math.max(0, Math.ceil(remaining / DAY_SEC)),
    hoursLeft: Math.max(0, Math.floor(remaining / 3600)),
    totalXanax: row ? Math.max(0, Number(row.totalXanax) || 0) : 0,
    payToId: cfg.ownerId,
    payToName: cfg.ownerName,
    priceXanax: cfg.priceXanax,
    periodDays: cfg.periodDays,
    instructions,
  };
}

export function pruneSessions(sessions, now, ttlSec = SESSION_TTL_SEC, cap = SESSION_CAP) {
  const t = Math.max(0, Math.floor(Number(now) || 0));
  const ttl = Math.max(0, Number(ttlSec) || SESSION_TTL_SEC);
  const limit = Math.max(1, Math.floor(Number(cap) || SESSION_CAP));
  const kept = [];
  const src = sessions && typeof sessions === 'object' && !Array.isArray(sessions) ? sessions : {};
  Object.keys(src).forEach((token) => {
    const row = src[token];
    if (!token || !row || typeof row !== 'object') return;
    const playerId = parseTargetId(row.playerId);
    const issuedAt = Math.max(0, Math.floor(Number(row.issuedAt) || 0));
    if (!playerId) return;
    if (ttl > 0 && issuedAt > 0 && t - issuedAt >= ttl) return;
    kept.push({
      token,
      playerId,
      name: cleanText(row.name, 40),
      issuedAt,
    });
  });
  kept.sort((a, b) => b.issuedAt - a.issuedAt);
  const seenPlayers = new Set();
  const unique = [];
  kept.forEach((row) => {
    if (seenPlayers.has(row.playerId)) return;
    seenPlayers.add(row.playerId);
    unique.push(row);
  });
  const out = {};
  unique.slice(0, limit).forEach((row) => {
    out[row.token] = { playerId: row.playerId, name: row.name, issuedAt: row.issuedAt };
  });
  return out;
}

export function subscriptionRequiredPayload(config) {
  const cfg = config || {};
  const payload = {
    ok: false,
    error: 'subscription_required',
    payToId: Number(cfg.ownerId) || 2133812,
    payToName: cfg.ownerName || 'OGChigs',
    priceXanax: Number(cfg.priceXanax) || 1,
    periodDays: Number(cfg.periodDays) || 15,
  };
  payload.instructions = subscriptionInstructions(payload);
  return payload;
}

export function readRequestToken(request) {
  return requestToken(request);
}

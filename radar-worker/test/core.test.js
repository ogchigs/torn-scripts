import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  pickItemsForTick,
  diffWeav3rListings,
  extractExchangeTraders,
  mugRange,
  computeMugScore,
  isRejected,
  pruneMap,
  shouldSkipTarget,
  onCooldown,
  buildDiscordPayload,
  listingsToMap,
  recordAlertFeed,
  applyClientSync,
  checkFeedAuth,
  emptyState,
  COLOR_HIGH,
  COLOR_MID,
} from '../src/core.js';

const WATCH = [206, 367, 370, 283, 329, 330, 331, 332];

describe('pickItemsForTick', () => {
  it('takes ITEMS_PER_TICK items and advances the cursor', () => {
    const first = pickItemsForTick(WATCH, 0, 3);
    assert.deepEqual(first.items, [206, 367, 370]);
    assert.equal(first.cursor, 3);
  });

  it('wraps cleanly so every watch item is visited', () => {
    let cursor = 0;
    const seen = [];
    for (let i = 0; i < 8; i++) {
      const tick = pickItemsForTick(WATCH, cursor, 3);
      seen.push(...tick.items);
      cursor = tick.cursor;
    }
    WATCH.forEach((id) => assert.ok(seen.includes(id)));
    const wrap = pickItemsForTick(WATCH, 6, 3);
    assert.deepEqual(wrap.items, [331, 332, 206]);
    assert.equal(wrap.cursor, 1);
  });

  it('returns an empty pick when the watch list is empty', () => {
    assert.deepEqual(pickItemsForTick([], 4, 3), { items: [], cursor: 0 });
  });
});

describe('diffWeav3rListings', () => {
  const minSale = 1000000;

  it('detects a quantity drop whose value meets MIN_SALE_VALUE', () => {
    const prev = listingsToMap([
      { id: 1, player_id: 111, player_name: 'Seller', quantity: 10, price: 850000, total_value: 8500000 },
    ]);
    const curr = [
      { id: 1, player_id: 111, player_name: 'Seller', quantity: 8, price: 850000, total_value: 6800000 },
    ];
    const diff = diffWeav3rListings(prev, curr, minSale, { baseline: false });
    assert.equal(diff.baseline, false);
    assert.equal(diff.events.length, 1);
    assert.equal(diff.events[0].kind, 'sale');
    assert.equal(diff.events[0].playerId, '111');
    assert.equal(diff.events[0].droppedQty, 2);
    assert.equal(diff.events[0].value, 1700000);
  });

  it('ignores quantity drops below MIN_SALE_VALUE', () => {
    const prev = listingsToMap([
      { id: 1, player_id: 111, player_name: 'Seller', quantity: 3, price: 100000, total_value: 300000 },
    ]);
    const curr = [
      { id: 1, player_id: 111, player_name: 'Seller', quantity: 2, price: 100000, total_value: 200000 },
    ];
    const diff = diffWeav3rListings(prev, curr, minSale, { baseline: false });
    assert.equal(diff.events.length, 0);
  });

  it('flags brand-new hot listings at 5x MIN_SALE_VALUE', () => {
    const prev = listingsToMap([
      { id: 1, player_id: 111, player_name: 'Old', quantity: 2, price: 900000, total_value: 1800000 },
    ]);
    const curr = [
      { id: 1, player_id: 111, player_name: 'Old', quantity: 2, price: 900000, total_value: 1800000 },
      { id: 2, player_id: 222, player_name: 'Hot', quantity: 10, price: 900000, total_value: 9000000 },
      { id: 3, player_id: 333, player_name: 'Small', quantity: 1, price: 900000, total_value: 900000 },
    ];
    const diff = diffWeav3rListings(prev, curr, minSale, { baseline: false });
    const hot = diff.events.filter((e) => e.kind === 'hot');
    assert.equal(hot.length, 1);
    assert.equal(hot[0].playerId, '222');
    assert.equal(hot[0].value, 9000000);
  });

  it('caps first-run hot listings so a cold start does not spam', () => {
    const curr = [];
    for (let i = 1; i <= 8; i++) {
      curr.push({
        id: i,
        player_id: 1000 + i,
        player_name: 'P' + i,
        quantity: 20,
        price: 900000,
        total_value: 18000000 + i,
      });
    }
    const diff = diffWeav3rListings({}, curr, minSale);
    assert.equal(diff.baseline, true);
    assert.ok(diff.events.length <= 3);
    assert.ok(diff.events.every((e) => e.kind === 'hot'));
    assert.equal(Object.keys(diff.nextMap).length, 8);
  });
});

describe('extractExchangeTraders', () => {
  it('reads Torn Exchange success payloads and drops duplicates', () => {
    const ids = extractExchangeTraders({
      status: 'success',
      data: { ids: [11, '22', 11, 0, 'nope', 33] },
    });
    assert.deepEqual(ids, ['11', '22', '33']);
  });

  it('returns an empty list for unusable payloads', () => {
    assert.deepEqual(extractExchangeTraders(null), []);
    assert.deepEqual(extractExchangeTraders({ status: 'error' }), []);
  });
});

describe('mugRange Mug 2.0', () => {
  it('uses 5%–10% of cash with 10 merits and no plunder', () => {
    const range = mugRange(10000000, 10, 0, false);
    // 1 + 0.05*10 = 1.5 → 7.5%–15%
    assert.equal(range.min, 750000);
    assert.equal(range.max, 1500000);
  });

  it('adds plunder percent into the bonus', () => {
    const range = mugRange(10000000, 0, 20, false);
    // 1 + 0.20 = 1.2 → 6%–12%
    assert.equal(range.min, 600000);
    assert.equal(range.max, 1200000);
  });

  it('cuts both ends to 25% for a Clothing Store', () => {
    const plain = mugRange(10000000, 10, 0, false);
    const clothing = mugRange(10000000, 10, 0, true);
    const byType = mugRange(10000000, 10, 0, 5);
    assert.equal(clothing.min, Math.floor(plain.min * 0.25));
    assert.equal(clothing.max, Math.floor(plain.max * 0.25));
    assert.equal(byType.min, clothing.min);
    assert.equal(byType.max, clothing.max);
  });
});

describe('computeMugScore', () => {
  const now = 1_700_000_000;

  it('scores an Okay Offline seller with a large fresh sale near the top of the range', () => {
    const scored = computeMugScore({
      state: 'Okay',
      activity: 'Offline',
      saleValue: 100000000,
      detectedAt: now,
      clothing: false,
    }, now, { hideClothing: true });
    // 84 + 14 sale + 8 fresh = 106 → clamp 100
    assert.equal(scored.score, 100);
    assert.equal(scored.excluded, false);
  });

  it('applies the Clothing Store −40 penalty when clothing is not hidden', () => {
    const plain = computeMugScore({
      state: 'Okay',
      activity: 'Online',
      saleValue: 1000000,
      detectedAt: now,
    }, now, { hideClothing: false });
    const clothing = computeMugScore({
      state: 'Okay',
      activity: 'Online',
      saleValue: 1000000,
      detectedAt: now,
      clothing: true,
    }, now, { hideClothing: false });
    assert.equal(plain.score - clothing.score, 40);
  });

  it('gives a Fair Fight bonus at or below 2.5 and a penalty above 3.5', () => {
    const base = {
      state: 'Okay',
      activity: 'Online',
      saleValue: 1000000,
      detectedAt: now,
    };
    const safe = computeMugScore({ ...base, fairFight: 2.1 }, now, {});
    const mid = computeMugScore({ ...base, fairFight: 3.0 }, now, {});
    const hot = computeMugScore({ ...base, fairFight: 4.2 }, now, {});
    assert.equal(safe.score, mid.score + 8);
    assert.equal(hot.score, mid.score - 8);
  });
});

describe('reject cache, faction skip, and cooldown', () => {
  const now = 1_700_000_000;

  it('treats a target as rejected until REJECT_TTL_SEC elapses', () => {
    const cache = { 111: now - 100 };
    assert.equal(isRejected(cache, 111, now, 86400), true);
    assert.equal(isRejected(cache, 111, now + 86400, 86400), false);
    assert.equal(isRejected(cache, 222, now, 86400), false);
  });

  it('pruneMap drops entries older than the TTL', () => {
    const pruned = pruneMap({ a: now - 10, b: now - 90000, c: now }, now, 86400);
    assert.deepEqual(Object.keys(pruned).sort(), ['a', 'c']);
  });

  it('skips own-faction 14821 and records it as a reject', () => {
    const skip = shouldSkipTarget(
      { id: '9', factionId: 14821, clothing: false, level: 40 },
      { skipFactionId: 14821, hideClothing: true, now },
    );
    assert.equal(skip.skip, true);
    assert.equal(skip.reject, true);
    assert.equal(skip.reason, 'faction');
  });

  it('does not skip a different faction', () => {
    const skip = shouldSkipTarget(
      { id: '9', factionId: 99, clothing: false, level: 40 },
      { skipFactionId: 14821, hideClothing: true, now },
    );
    assert.equal(skip.skip, false);
  });

  it('skips Clothing Store targets when HIDE_CLOTHING is true', () => {
    const skip = shouldSkipTarget(
      { id: '9', clothing: true, factionId: 1 },
      { hideClothing: true, skipFactionId: 14821, now },
    );
    assert.equal(skip.skip, true);
    assert.equal(skip.reason, 'clothing');
  });

  it('honors MAX_FF and MAX_LEVEL when those caps are set', () => {
    const ff = shouldSkipTarget(
      { id: '9', fairFight: 4.1, level: 20 },
      { maxFF: 3, maxLevel: 0, now },
    );
    assert.equal(ff.reason, 'fair_fight');
    const level = shouldSkipTarget(
      { id: '9', fairFight: 1.2, level: 80 },
      { maxFF: 0, maxLevel: 50, now },
    );
    assert.equal(level.reason, 'level');
  });

  it('skips a target still inside ALERT_COOLDOWN_SEC without marking a 24h reject', () => {
    const cooldown = { 111: now - 60 };
    assert.equal(onCooldown(cooldown, 111, now, 1800), true);
    const skip = shouldSkipTarget(
      { id: '111', factionId: 1, clothing: false },
      { cooldown, alertCooldownSec: 1800, hideClothing: true, skipFactionId: 14821, now },
    );
    assert.equal(skip.skip, true);
    assert.equal(skip.reject, false);
    assert.equal(skip.reason, 'cooldown');
    assert.equal(onCooldown(cooldown, 111, now + 1800, 1800), false);
  });
});

describe('buildDiscordPayload', () => {
  it('builds the required embed title, green color, fields, and links', () => {
    const payload = buildDiscordPayload({
      id: '12345',
      name: 'SomePlayer',
      score: 82,
      saleValue: 12500000,
      trigger: 'Sold 10x Xanax',
      status: 'Okay',
      activity: 'Idle',
      level: 67,
      fairFight: 2.14,
      bsHuman: '1.2b',
      mugRange: { min: 937500, max: 1875000 },
    });
    assert.equal(payload.embeds.length, 1);
    const embed = payload.embeds[0];
    assert.equal(embed.title, '🎯 SomePlayer [12345] — Score 82/100');
    assert.equal(embed.color, COLOR_HIGH);
    const names = embed.fields.map((f) => f.name);
    assert.deepEqual(names, [
      'Trigger / Sale value',
      'Status + Level',
      'Fair Fight / BS',
      'Est. Mug Range',
      'Direct Links',
    ]);
    assert.match(embed.fields[0].value, /Sold 10x Xanax/);
    assert.match(embed.fields[0].value, /\$12,500,000/);
    assert.equal(embed.fields[1].value, 'Idle · Level 67');
    assert.match(embed.fields[2].value, /FF 2.14/);
    assert.match(embed.fields[2].value, /BS 1.2b/);
    assert.equal(embed.fields[3].value, '$937,500 – $1,875,000');
    assert.equal(
      embed.fields[4].value,
      '[Attack](https://www.torn.com/loader.php?sid=attack&user2ID=12345) · [Bazaar](https://www.torn.com/bazaar.php?userID=12345#/) · [Profile](https://www.torn.com/profiles.php?XID=12345)',
    );
  });

  it('uses amber for scores 55–74 and omits Fair Fight when missing', () => {
    const payload = buildDiscordPayload({
      id: '7',
      name: 'Mid',
      score: 60,
      saleValue: 2000000,
      trigger: 'Hot listing Xanax',
      status: 'Okay',
      activity: 'Online',
      level: 12,
      mugRange: { min: 150000, max: 300000 },
    });
    const embed = payload.embeds[0];
    assert.equal(embed.color, COLOR_MID);
    assert.equal(embed.fields.some((f) => f.name === 'Fair Fight / BS'), false);
  });
});

describe('recordAlertFeed', () => {
  const now = 1_700_000_000;
  const sample = {
    id: '111:1700000000',
    playerId: '111',
    name: 'Seller',
    level: 40,
    score: 82,
    trigger: 'Sold 10x Xanax',
    saleValue: 8500000,
    status: 'Okay',
    statusDesc: 'Idle · Level 40',
    fairFight: 2.1,
    bsHuman: '1.2b',
    mugMin: 637500,
    mugMax: 1275000,
    clothing: false,
    createdAt: now,
  };

  it('prepends a compact alert and keeps the required fields', () => {
    const feed = recordAlertFeed([], sample, now);
    assert.equal(feed.length, 1);
    assert.deepEqual(Object.keys(feed[0]).sort(), [
      'bsHuman', 'clothing', 'createdAt', 'fairFight', 'id', 'level', 'mugMax', 'mugMin',
      'name', 'playerId', 'saleValue', 'score', 'status', 'statusDesc', 'trigger',
    ].sort());
    assert.equal(feed[0].playerId, '111');
    assert.equal(feed[0].score, 82);
    assert.equal(feed[0].mugMin, 637500);
  });

  it('replaces an older entry for the same playerId with the fresher alert', () => {
    const first = recordAlertFeed([], sample, now);
    const next = recordAlertFeed(first, {
      ...sample,
      id: '111:1700000060',
      score: 90,
      createdAt: now + 60,
    }, now + 60);
    assert.equal(next.length, 1);
    assert.equal(next[0].id, '111:1700000060');
    assert.equal(next[0].score, 90);
  });

  it('prunes entries older than maxAgeSec and caps at maxItems', () => {
    let feed = [];
    for (let i = 0; i < 6; i++) {
      feed = recordAlertFeed(feed, {
        ...sample,
        id: String(200 + i) + ':' + (now + i),
        playerId: String(200 + i),
        createdAt: now + i,
      }, now + i, 4, 1800);
    }
    assert.equal(feed.length, 4);
    assert.equal(feed[0].playerId, '205');
    const pruned = recordAlertFeed(feed, {
      ...sample,
      id: '300:' + (now + 2000),
      playerId: '300',
      createdAt: now + 2000,
    }, now + 2000, 4, 100);
    assert.equal(pruned.length, 1);
    assert.equal(pruned[0].playerId, '300');
  });
});

describe('applyClientSync', () => {
  const now = 1_700_000_000;

  it('records a 24h reject for ignoreId', () => {
    const state = applyClientSync(emptyState(), { ignoreId: '111' }, now);
    assert.equal(state.rejects['111'], now);
    assert.equal(state.rejected['111'], now);
  });

  it('records a 12h cooldown for muggedId using muggedAt when given', () => {
    const state = applyClientSync(emptyState(), { muggedId: '222', muggedAt: now - 30 }, now);
    assert.equal(state.cooldowns['222'], now - 30);
    assert.equal(state.cooldown['222'], now - 30);
  });

  it('ignores invalid ids and leaves other state alone', () => {
    const start = emptyState();
    start.cursor = 3;
    const state = applyClientSync(start, { ignoreId: 'nope', muggedId: '' }, now);
    assert.equal(state.cursor, 3);
    assert.deepEqual(state.rejects, {});
    assert.deepEqual(state.cooldowns, {});
  });
});

describe('checkFeedAuth', () => {
  function req(opts) {
    const o = opts || {};
    return {
      url: o.url || 'https://mug-radar.example/feed',
      headers: {
        get(name) {
          if (String(name).toLowerCase() === 'authorization') return o.auth || '';
          return '';
        },
      },
    };
  }

  it('allows GET /feed when no token secret is configured', () => {
    const auth = checkFeedAuth(req(), {}, false);
    assert.equal(auth.ok, true);
  });

  it('returns 403 for POST /sync when no token secret is configured', () => {
    const auth = checkFeedAuth(req(), {}, true);
    assert.equal(auth.ok, false);
    assert.equal(auth.status, 403);
  });

  it('accepts a Bearer token or ?token= against FEED_TOKEN or ADMIN_TOKEN', () => {
    const env = { FEED_TOKEN: 'feed-secret' };
    assert.equal(checkFeedAuth(req({ auth: 'Bearer feed-secret' }), env, true).ok, true);
    assert.equal(checkFeedAuth(req({ url: 'https://mug-radar.example/feed?token=feed-secret' }), env, false).ok, true);
    assert.equal(checkFeedAuth(req({ auth: 'Bearer admin-secret' }), { ADMIN_TOKEN: 'admin-secret' }, true).ok, true);
  });

  it('returns 401 when a token is configured and the request token is missing or wrong', () => {
    const env = { FEED_TOKEN: 'feed-secret' };
    const missing = checkFeedAuth(req(), env, false);
    const wrong = checkFeedAuth(req({ auth: 'Bearer nope' }), env, true);
    assert.equal(missing.ok, false);
    assert.equal(missing.status, 401);
    assert.equal(wrong.ok, false);
    assert.equal(wrong.status, 401);
  });
});

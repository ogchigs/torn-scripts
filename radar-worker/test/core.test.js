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
  clampMuggedAt,
  checkFeedAuth,
  emptyState,
  exchangeApiKey,
  exchangeBackoffSec,
  filterFeedForUser,
  recordExchangeError,
  recordExchangeOk,
  replacePlayerSession,
  sessionIsActive,
  shouldFetchExchange,
  shouldSyncPayments,
  takeRateLimit,
  recordPaymentRateLimit,
  pruneSessions,
  SESSION_TTL_SEC,
  extractXanaxReceipts,
  matchesBarracudaMessage,
  applyXanaxPayments,
  grantSubscription,
  revokeSubscription,
  licenseStatus,
  subscriptionRequiredPayload,
  emptyBillingState,
  hydrateBillingState,
  recordPaymentSyncError,
  recordPaymentSyncOk,
  shouldSendPaymentAlert,
  formatPaymentSyncError,
  paymentSyncStatus,
  PAYMENT_ERROR_16,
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

  it('records a first-scan $50M listing as baseline and emits 0 alerts', () => {
    const curr = [
      { id: 1, player_id: 111, player_name: 'Whale', quantity: 50, price: 1000000, total_value: 50000000 },
    ];
    const diff = diffWeav3rListings({}, curr, minSale);
    assert.equal(diff.baseline, true);
    assert.equal(diff.events.length, 0);
    assert.equal(Object.keys(diff.nextMap).length, 1);
    assert.equal(diff.nextMap['1'].quantity, 50);
    assert.equal(diff.nextMap['1'].playerId, '111');
    assert.equal(diff.nextMap['1'].totalValue, 50000000);
  });

  it('emits 0 alerts for a brand-new $50M listing on a later scan', () => {
    const prev = listingsToMap([
      { id: 1, player_id: 111, player_name: 'Old', quantity: 2, price: 900000, total_value: 1800000 },
    ]);
    const curr = [
      { id: 1, player_id: 111, player_name: 'Old', quantity: 2, price: 900000, total_value: 1800000 },
      { id: 2, player_id: 222, player_name: 'New', quantity: 50, price: 1000000, total_value: 50000000 },
    ];
    const diff = diffWeav3rListings(prev, curr, minSale);
    assert.equal(diff.baseline, false);
    assert.equal(diff.events.length, 0);
    assert.equal(Object.keys(diff.nextMap).length, 2);
    assert.equal(diff.nextMap['2'].quantity, 50);
    assert.equal(diff.nextMap['2'].totalValue, 50000000);
  });

  it('emits 0 alerts when a seller restocks or lists more', () => {
    const prev = listingsToMap([
      { id: 1, player_id: 111, player_name: 'Seller', quantity: 8, price: 850000, total_value: 6800000 },
    ]);
    const curr = [
      { id: 1, player_id: 111, player_name: 'Seller', quantity: 20, price: 850000, total_value: 17000000 },
    ];
    const diff = diffWeav3rListings(prev, curr, minSale);
    assert.equal(diff.events.length, 0);
    assert.equal(diff.nextMap['1'].quantity, 20);
  });

  it('detects a quantity drop whose value meets MIN_SALE_VALUE', () => {
    const prev = listingsToMap([
      { id: 1, player_id: 111, player_name: 'Seller', quantity: 10, price: 850000, total_value: 8500000 },
    ]);
    const curr = [
      { id: 1, player_id: 111, player_name: 'Seller', quantity: 8, price: 850000, total_value: 6800000 },
    ];
    const diff = diffWeav3rListings(prev, curr, minSale);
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
    const diff = diffWeav3rListings(prev, curr, minSale);
    assert.equal(diff.events.length, 0);
    assert.equal(diff.nextMap['1'].quantity, 2);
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
      '[Attack](https://www.torn.com/page.php?sid=attack&user2ID=12345) · [Bazaar](https://www.torn.com/bazaar.php?userID=12345#/) · [Profile](https://www.torn.com/profiles.php?XID=12345)',
    );
  });

  it('uses amber for scores 55–74 and omits Fair Fight when missing', () => {
    const payload = buildDiscordPayload({
      id: '7',
      name: 'Mid',
      score: 60,
      saleValue: 2000000,
      trigger: 'Sold 2× Xanax (-$2,000,000)',
      status: 'Okay',
      activity: 'Online',
      level: 12,
      mugRange: { min: 150000, max: 300000 },
    });
    const embed = payload.embeds[0];
    assert.equal(embed.color, COLOR_MID);
    assert.equal(embed.fields.some((f) => f.name === 'Fair Fight / BS'), false);
  });

  it('includes a numeric battle-stat estimate when the human string is missing', () => {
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
      bsEstimate: 450000000,
      mugRange: { min: 937500, max: 1875000 },
    });
    const ff = payload.embeds[0].fields.find((f) => f.name === 'Fair Fight / BS');
    assert.ok(ff);
    assert.match(ff.value, /FF 2.14/);
    assert.match(ff.value, /BS 450000000/);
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
      'bsEstimate', 'bsHuman', 'bs_estimate', 'bs_estimate_human', 'clothing', 'createdAt', 'fairFight', 'id', 'level', 'mugMax', 'mugMin',
      'name', 'playerId', 'saleValue', 'score', 'status', 'statusDesc', 'trigger',
    ].sort());
    assert.equal(feed[0].playerId, '111');
    assert.equal(feed[0].score, 82);
    assert.equal(feed[0].mugMin, 637500);
    assert.equal(feed[0].bsHuman, '1.2b');
    assert.equal(feed[0].bs_estimate_human, '1.2b');
  });

  it('keeps numeric bs_estimate on /feed when the human string is missing', () => {
    const feed = recordAlertFeed([], {
      ...sample,
      bsHuman: '',
      bsEstimate: 1200000000,
    }, now);
    assert.equal(feed[0].bsHuman, '');
    assert.equal(feed[0].bsEstimate, 1200000000);
    assert.equal(feed[0].bs_estimate, 1200000000);
    assert.equal(feed[0].fairFight, 2.1);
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

  it('records a 24h ignore for the calling player only', () => {
    const state = applyClientSync(emptyState(), { ignoreId: '111' }, now, '555');
    assert.equal(state.userRejects['555']['111'], now);
    assert.equal(state.rejects['111'], undefined);
    assert.equal(state.rejected['111'], undefined);
    const other = applyClientSync(state, { ignoreId: '222' }, now, '777');
    assert.equal(other.userRejects['555']['111'], now);
    assert.equal(other.userRejects['777']['222'], now);
    assert.equal(other.userRejects['777']['111'], undefined);
  });

  it('does not write a global ignore when the subscriber id is missing', () => {
    const state = applyClientSync(emptyState(), { ignoreId: '111' }, now);
    assert.deepEqual(state.userRejects, {});
    assert.deepEqual(state.rejects, {});
    assert.deepEqual(state.rejected, {});
  });

  it('records a 12h cooldown for muggedId using muggedAt when given', () => {
    const state = applyClientSync(emptyState(), { muggedId: '222', muggedAt: now - 30 }, now);
    assert.equal(state.cooldowns['222'], now - 30);
    assert.equal(state.cooldown['222'], now - 30);
  });

  it('clamps a future muggedAt to now so a target cannot stay locked', () => {
    const state = applyClientSync(emptyState(), { muggedId: '222', muggedAt: now + 86400 * 30 }, now);
    assert.equal(state.cooldowns['222'], now);
    assert.equal(state.cooldown['222'], now);
    assert.equal(clampMuggedAt(now + 10, now), now);
    assert.equal(clampMuggedAt(now - 10, now), now - 10);
  });

  it('filters /feed rows using only that subscriber ignore list', () => {
    const state = applyClientSync(emptyState(), { ignoreId: '111' }, now, '555');
    const feed = [
      { playerId: '111', createdAt: now },
      { playerId: '222', createdAt: now },
    ];
    assert.deepEqual(filterFeedForUser(feed, state, '555', now).map((row) => row.playerId), ['222']);
    assert.deepEqual(filterFeedForUser(feed, state, '777', now).map((row) => row.playerId), ['111', '222']);
  });

  it('ignores invalid ids and leaves other state alone', () => {
    const start = emptyState();
    start.cursor = 3;
    const state = applyClientSync(start, { ignoreId: 'nope', muggedId: '' }, now, '555');
    assert.equal(state.cursor, 3);
    assert.deepEqual(state.rejects, {});
    assert.deepEqual(state.cooldowns, {});
    assert.deepEqual(state.userRejects, {});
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

describe('matchesBarracudaMessage', () => {
  it('accepts Barracuda, misspellings, shorthands, and spaced letters', () => {
    [
      'Barracuda', 'baracuda', 'barracudda', 'baracooda', 'barakuda', 'barrcuda',
      'barra cuda', 'for barracoda', 'cuda', 'BERACUDA', 'b a r r a c u d a',
      'bairacuda', 'varracuda', 'barracuds',
    ].forEach((message) => {
      assert.equal(matchesBarracudaMessage(message), true, message);
    });
  });

  it('rejects blank, unrelated, and other-product messages', () => {
    ['', '   ', 'thanks!', 'orca', 'orca sub', 'for war', 'merry christmas', 'here you go', 'Merry Christmas'].forEach((message) => {
      assert.equal(matchesBarracudaMessage(message), false, message);
    });
    assert.equal(matchesBarracudaMessage(null), false);
    assert.equal(matchesBarracudaMessage(12), false);
  });
});

describe('extractXanaxReceipts', () => {
  it('reads Torn v2 array logs with data.items', () => {
    const receipts = extractXanaxReceipts({
      log: [
        {
          id: 'v2-a',
          timestamp: 1700000100,
          data: { sender: 111, items: [{ id: 206, qty: 2 }], message: 'Barracuda' },
        },
        {
          id: 'v2-skip',
          timestamp: 1700000101,
          data: { sender: 222, items: [{ id: 180, qty: 1 }], message: 'Barracuda' },
        },
      ],
    });
    assert.equal(receipts.length, 1);
    assert.deepEqual(receipts[0], { logId: 'v2-a', senderId: '111', qty: 2, timestamp: 1700000100, message: 'Barracuda' });
  });

  it('reads Torn v1 object logs with data.item and data.from', () => {
    const receipts = extractXanaxReceipts({
      log: {
        abc123: {
          log: 4100,
          timestamp: 1700000200,
          data: { from: 333, item: 206, quantity: 3, message: 'Barracuda' },
        },
        def456: {
          timestamp: 1700000201,
          data: { sender: 444, item: 206 },
          message: 'Barracuda',
        },
      },
    });
    assert.equal(receipts.length, 2);
    const byId = Object.fromEntries(receipts.map((row) => [row.logId, row]));
    assert.deepEqual(byId.abc123, { logId: 'abc123', senderId: '333', qty: 3, timestamp: 1700000200, message: 'Barracuda' });
    assert.deepEqual(byId.def456, { logId: 'def456', senderId: '444', qty: 1, timestamp: 1700000201, message: 'Barracuda' });
  });

  it('reads Torn item maps keyed by item id', () => {
    const receipts = extractXanaxReceipts({
      log: {
        map1: { timestamp: 1, data: { sender: 555, items: { 206: 4 }, message: 'Barracuda' } },
      },
    }, 206);
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0].qty, 4);
    assert.equal(receipts[0].senderId, '555');
  });

  it('credits live Torn v2 log 4103 Xanax receipts with a Barracuda message', () => {
    const receipts = extractXanaxReceipts({
      log: [
        {
          id: 'ShYa6MFk4cykZDR4eh8M',
          timestamp: 1797995426,
          details: { id: 4103, title: 'Item receive', category: 'Item sending' },
          data: {
            sender: 4645931,
            items: [{ id: 206, uid: null, qty: 2 }],
            message: 'Barracuda',
          },
        },
      ],
    });
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0].qty, 2);
    assert.equal(receipts[0].senderId, '4645931');
    const paid = applyXanaxPayments(emptyBillingState(), receipts, 1797995426, 1, 15);
    assert.equal(paid.state.subscribers['4645931'].expiresAt, 1797995426 + 30 * 86400);
    assert.equal(paid.state.subscribers['4645931'].totalXanax, 2);
  });

  it('credits misspelled Barracuda messages and ignores blank or unrelated gifts', () => {
    const misspelled = extractXanaxReceipts({
      log: ['baracuda', 'barracudda', 'baracooda', 'barakuda', 'barrcuda', 'barra cuda', 'for barracoda', 'cuda', 'BERACUDA'].map((message, i) => ({
        id: 'typo-' + i,
        timestamp: 1700000300 + i,
        data: { sender: 700 + i, items: [{ id: 206, uid: null, qty: 1 }], message },
      })),
    });
    assert.equal(misspelled.length, 9);

    const ignored = extractXanaxReceipts({
      log: ['', 'orca', 'for war', 'Merry Christmas'].map((message, i) => ({
        id: 'skip-' + i,
        timestamp: 1700000400 + i,
        data: { sender: 800 + i, items: [{ id: 206, uid: null, qty: 1 }], message },
      })),
    });
    assert.equal(ignored.length, 0);
  });
});

describe('applyXanaxPayments', () => {
  const now = 1_700_000_000;

  it('credits 1 Xanax as 15 days and 2 Xanax as 30 days', () => {
    const one = applyXanaxPayments(emptyBillingState(), [
      { logId: 'p1', senderId: '111', qty: 1, timestamp: now },
    ], now, 1, 15);
    assert.equal(one.credited.length, 1);
    assert.equal(one.state.subscribers['111'].expiresAt, now + 15 * 86400);
    assert.equal(one.state.subscribers['111'].totalXanax, 1);

    const two = applyXanaxPayments(emptyBillingState(), [
      { logId: 'p2', senderId: '222', qty: 2, timestamp: now },
    ], now, 1, 15);
    assert.equal(two.state.subscribers['222'].expiresAt, now + 30 * 86400);
    assert.equal(two.state.subscribers['222'].totalXanax, 2);
  });

  it('stacks renewals from the later of now or the previous expiry', () => {
    const first = applyXanaxPayments(emptyBillingState(), [
      { logId: 's1', senderId: '111', qty: 1, timestamp: now },
    ], now, 1, 15);
    const later = now + 5 * 86400;
    const second = applyXanaxPayments(first.state, [
      { logId: 's2', senderId: '111', qty: 1, timestamp: later },
    ], later, 1, 15);
    assert.equal(second.state.subscribers['111'].expiresAt, now + 30 * 86400);
    assert.equal(second.state.subscribers['111'].totalXanax, 2);
    assert.equal(second.state.subscribers['111'].lastPaidAt, later);
  });

  it('dedupes by logId and keeps the latest 500 processed IDs', () => {
    const first = applyXanaxPayments(emptyBillingState(), [
      { logId: 'dup', senderId: '111', qty: 1, timestamp: now },
    ], now, 1, 15);
    const again = applyXanaxPayments(first.state, [
      { logId: 'dup', senderId: '111', qty: 1, timestamp: now },
    ], now + 10, 1, 15);
    assert.equal(again.credited.length, 0);
    assert.equal(again.state.subscribers['111'].expiresAt, now + 15 * 86400);

    const many = [];
    for (let i = 0; i < 510; i++) many.push({ logId: 'n' + i, senderId: '999', qty: 0, timestamp: now });
    const capped = applyXanaxPayments(emptyBillingState(), many, now, 1, 15);
    assert.equal(capped.state.processedLogs.length, 500);
    assert.equal(capped.state.processedLogs[0], 'n10');
    assert.equal(capped.state.processedLogs[499], 'n509');
  });
});

describe('grantSubscription and revokeSubscription', () => {
  const now = 1_700_000_000;

  it('grants and extends days from now or the current expiry', () => {
    const granted = grantSubscription(emptyBillingState(), '111', 15, now, 'manual');
    assert.equal(granted.subscribers['111'].expiresAt, now + 15 * 86400);
    assert.equal(granted.subscribers['111'].note, 'manual');
    const extended = grantSubscription(granted, 111, 10, now + 86400, 'again');
    assert.equal(extended.subscribers['111'].expiresAt, now + 25 * 86400);
    assert.equal(extended.subscribers['111'].note, 'again');
  });

  it('revokes a subscriber', () => {
    const granted = grantSubscription(emptyBillingState(), '111', 15, now, '');
    const revoked = revokeSubscription(granted, '111');
    assert.equal(revoked.subscribers['111'], undefined);
  });
});

describe('licenseStatus', () => {
  const now = 1_700_000_000;
  const config = {
    ownerId: '2133812',
    ownerName: 'OGChigs',
    priceXanax: 1,
    periodDays: 15,
  };

  it('lets owner 2133812 bypass payment', () => {
    const license = licenseStatus(emptyBillingState(), 2133812, now, config);
    assert.deepEqual(license, {
      active: true,
      owner: true,
      playerId: '2133812',
      expiresAt: null,
      daysLeft: null,
      hoursLeft: null,
      totalXanax: 0,
      instructions: license.instructions,
    });
    assert.match(license.instructions, /Save your Torn API key/);
    assert.match(license.instructions, /Check Payment/);
  });

  it('reports an active subscriber with days left and pay-to details', () => {
    const state = grantSubscription(emptyBillingState(), '555', 15, now, '');
    const license = licenseStatus(state, '555', now, config);
    assert.equal(license.active, true);
    assert.equal(license.owner, false);
    assert.equal(license.playerId, '555');
    assert.equal(license.expiresAt, now + 15 * 86400);
    assert.equal(license.daysLeft, 15);
    assert.equal(license.hoursLeft, 15 * 24);
    assert.equal(license.totalXanax, 0);
    assert.equal(license.payToId, '2133812');
    assert.equal(license.payToName, 'OGChigs');
    assert.equal(license.priceXanax, 1);
    assert.equal(license.periodDays, 15);
    assert.match(license.instructions, /Barracuda/);
    assert.match(license.instructions, /2 Xanax = 30 days/);
  });

  it('tells unpaid callers to send Xanax with the Barracuda message', () => {
    const payload = subscriptionRequiredPayload(config);
    assert.equal(payload.error, 'subscription_required');
    assert.equal(payload.payToId, 2133812);
    assert.match(payload.instructions, /Send 1 Xanax to OGChigs \[2133812\] with Barracuda in the message/);
    assert.match(payload.instructions, /2 Xanax = 30 days/);
    assert.match(payload.instructions, /~1-2 minutes/);
  });

  it('reports an expired subscriber as inactive', () => {
    const state = grantSubscription(emptyBillingState(), '555', 15, now, '');
    const license = licenseStatus(state, '555', now + 16 * 86400, config);
    assert.equal(license.active, false);
    assert.equal(license.daysLeft, 0);
    assert.equal(license.owner, false);
  });

  it('returns totalXanax with expiresAt and daysLeft', () => {
    const state = grantSubscription(emptyBillingState(), '555', 15, now, '');
    state.subscribers['555'].totalXanax = 2;
    const license = licenseStatus(state, '555', now, config);
    assert.equal(license.totalXanax, 2);
    assert.equal(license.expiresAt, now + 15 * 86400);
    assert.equal(license.daysLeft, 15);
  });
});

describe('payment sync health fields', () => {
  const now = 1_700_000_000;

  it('hydrates error and alert timestamps and clears them when healthy', () => {
    const hydrated = hydrateBillingState({
      lastPaymentOkAt: now - 10,
      lastPaymentError: PAYMENT_ERROR_16,
      lastPaymentErrorAt: now,
      lastPaymentAlertAt: now,
    });
    assert.equal(hydrated.lastPaymentError, PAYMENT_ERROR_16);
    assert.equal(hydrated.lastPaymentAlertAt, now);
    const healthy = hydrateBillingState({ lastPaymentError: '', lastPaymentErrorAt: 5, lastPaymentAlertAt: 6 });
    assert.equal(healthy.lastPaymentErrorAt, 0);
    assert.equal(healthy.lastPaymentAlertAt, 0);
  });

  it('records a Torn error 16 failure without advancing lastPaymentOkAt', () => {
    const failed = recordPaymentSyncError(emptyBillingState(), formatPaymentSyncError({ tornCode: 16 }), now);
    assert.equal(failed.lastPaymentError, PAYMENT_ERROR_16);
    assert.equal(failed.lastPaymentOkAt, 0);
    assert.equal(paymentSyncStatus(failed, { includeError: true }).paymentSyncOk, false);
    assert.equal(shouldSendPaymentAlert(failed, now), true);
    const recovered = recordPaymentSyncOk(failed, now + 30);
    assert.equal(recovered.lastPaymentError, '');
    assert.equal(recovered.lastPaymentOkAt, now + 30);
    assert.equal(shouldSendPaymentAlert(recovered, now + 40), false);
  });
});

describe('exchange backoff and key selection', () => {
  const now = 1_700_000_000;

  it('prefers EXCHANGE_TORN_API_KEY and falls back to TORN_API_KEY', () => {
    assert.equal(exchangeApiKey({ EXCHANGE_TORN_API_KEY: 'public-key', TORN_API_KEY: 'full-key' }), 'public-key');
    assert.equal(exchangeApiKey({ TORN_API_KEY: 'full-key' }), 'full-key');
    assert.equal(exchangeApiKey({}), '');
  });

  it('backs off 5m, 10m, 20m, then caps at 30m after failures', () => {
    assert.equal(exchangeBackoffSec(1), 300);
    assert.equal(exchangeBackoffSec(2), 600);
    assert.equal(exchangeBackoffSec(3), 1200);
    assert.equal(exchangeBackoffSec(4), 1800);
    assert.equal(exchangeBackoffSec(9), 1800);

    let state = emptyState();
    assert.equal(shouldFetchExchange(state, now), true);
    state = recordExchangeError(state, now, 'HTTP 503');
    assert.equal(state.exchangeHealth.lastError, 'HTTP 503');
    assert.equal(state.exchangeHealth.nextRetryAt, now + 300);
    assert.equal(shouldFetchExchange(state, now + 60), false);
    assert.equal(shouldFetchExchange(state, now + 300), true);

    state = recordExchangeError(state, now + 300, 'non-JSON');
    assert.equal(state.exchangeHealth.nextRetryAt, now + 300 + 600);
    state = recordExchangeOk(state, now + 1000);
    assert.equal(state.exchangeHealth.lastError, '');
    assert.equal(state.exchangeHealth.failCount, 0);
    assert.equal(state.lastExchangeAt, now + 1000);
    assert.equal(shouldFetchExchange(state, now + 1000 + 299), false);
    assert.equal(shouldFetchExchange(state, now + 1000 + 300), true);
  });
});

describe('payment sync cooldown, error 5 backoff, and auth limits', () => {
  const now = 1_700_000_000;

  it('keeps live log=4103 calls at least 5 minutes apart unless admin forces', () => {
    const recent = emptyBillingState();
    recent.lastPaymentCheckAt = now - 60;
    assert.equal(shouldSyncPayments(recent, now, { forceAdmin: false }), false);
    assert.equal(shouldSyncPayments(recent, now, { forceAdmin: true }), true);
    recent.lastPaymentCheckAt = now - 300;
    assert.equal(shouldSyncPayments(recent, now, { forceAdmin: false }), true);
  });

  it('never lets refresh bypass an error-5 backoff window', () => {
    let billing = recordPaymentRateLimit(emptyBillingState(), now);
    assert.equal(billing.paymentBackoffUntil, now + 300);
    billing.lastPaymentCheckAt = now - 1000;
    assert.equal(shouldSyncPayments(billing, now + 10, { forceAdmin: false }), false);
    assert.equal(shouldSyncPayments(billing, now + 10, { forceAdmin: true }), false);
    assert.equal(shouldSyncPayments(billing, now + 300, { forceAdmin: false }), true);
  });

  it('rate-limits repeated verify or refresh keys inside the cooldown', () => {
    const first = takeRateLimit({}, '1.2.3.4', now, 15);
    assert.equal(first.ok, true);
    const second = takeRateLimit(first.bucket, '1.2.3.4', now + 5, 15);
    assert.equal(second.ok, false);
    assert.equal(second.retryAt, now + 15);
    const later = takeRateLimit(first.bucket, '1.2.3.4', now + 15, 15);
    assert.equal(later.ok, true);
  });
});

describe('sessions expire and stay unique per player', () => {
  const now = 1_700_000_000;

  it('rejects a session once the 30-day TTL has elapsed', () => {
    const session = { playerId: '111', name: 'A', issuedAt: now };
    assert.equal(sessionIsActive(session, now + SESSION_TTL_SEC - 1), true);
    assert.equal(sessionIsActive(session, now + SESSION_TTL_SEC), false);
    assert.equal(sessionIsActive(null, now), false);
  });

  it('keeps only the newest session for a player and drops expired rows', () => {
    const sessions = {
      old: { playerId: '111', name: 'A', issuedAt: now - 10 },
      other: { playerId: '222', name: 'B', issuedAt: now - 5 },
      stale: { playerId: '333', name: 'C', issuedAt: now - SESSION_TTL_SEC },
    };
    const next = replacePlayerSession(sessions, '111', 'fresh', { name: 'A', issuedAt: now }, now);
    assert.equal(next.old, undefined);
    assert.equal(next.fresh.playerId, '111');
    assert.equal(next.other.playerId, '222');
    assert.equal(next.stale, undefined);
    const pruned = pruneSessions({
      a: { playerId: '111', name: 'A', issuedAt: now - 20 },
      b: { playerId: '111', name: 'A', issuedAt: now - 1 },
    }, now);
    assert.equal(Object.keys(pruned).length, 1);
    assert.equal(pruned.b.playerId, '111');
  });
});

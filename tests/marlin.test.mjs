import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const Core = require(path.join(root, 'marlin.user.js'));

const DAY = 86400;
const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, a + ' not within ' + tol + ' of ' + b);

// A store with one close per day for `days` days ending on `today`.
function storeFrom(today, closes) {
  const store = {};
  closes.forEach((p, i) => {
    const d = today - (closes.length - 1 - i);
    store[d] = [d * DAY + 3600, p];
  });
  return store;
}

function flatThenSpike(n, base, last) {
  const out = [];
  for (let i = 0; i < n - 1; i++) out.push(base + (i % 2 ? 0.5 : -0.5));
  out.push(last);
  return out;
}

const SETTINGS = Core.mergeSettings(null);
const STOCK = { id: 5, acronym: 'FHG', name: 'Feathery Hotels Group', price: 110, requirement: 1000000, passive: false };

// ---------------------------------------------------------------- model

test('model constants match the design table', () => {
  assert.equal(Core.VERSION, '1.1.1');
  assert.equal(Core.HIST_SEED_DAYS, 180);
  assert.deepEqual(Core.MODEL[3], { a: -0.1664, b: 0.1975, c0: 0.000665, k: -0.1274 });
  assert.deepEqual(Core.MODEL[7], { a: -0.2479, b: 0.2958, c0: 0.001494, k: -0.2678 });
  assert.deepEqual(Core.MODEL[14], { a: -0.3477, b: 0.3156, c0: 0.002677, k: -0.3726 });
  assert.equal(Core.SELL_FEE, 0.001);
  assert.deepEqual(Core.SENSITIVITY, { aggressive: 1, balanced: 1.5, patient: 2 });
});

test('forecast gives the fitted odds at z = +2 and z = -2 over 7 days', () => {
  near(Core.forecast({ z: 2, gap: 0.02 }, 7).pDown, 0.585, 0.005);
  near(Core.forecast({ z: -2, gap: -0.02 }, 7).pDown, 0.302, 0.005);
});

test('forecast expects a spike to give some of the gap back', () => {
  const f = Core.forecast({ z: 2, gap: 0.02 }, 7);
  near(f.expReturn, 0.001494 - 0.2678 * 0.02, 1e-9);
  assert.ok(f.expReturn < 0);
});

test('signal measures the last close against the 30-day window', () => {
  const closes = flatThenSpike(30, 100, 104);
  const s = Core.signal(closes);
  assert.equal(s.n, 30);
  assert.ok(s.z > 3, 'a 4% spike over a flat month is far above normal');
  near(s.gap, (104 - s.mean) / 104, 1e-12);
});

test('signal is null with fewer than 20 daily closes', () => {
  assert.equal(Core.signal(flatThenSpike(19, 100, 104)), null);
  assert.notEqual(Core.signal(flatThenSpike(20, 100, 104)), null);
});

test('signal is zero, not NaN, when the price never moved', () => {
  const s = Core.signal(new Array(30).fill(250));
  assert.equal(s.z, 0);
  assert.equal(s.gap, 0);
});

test('signal ignores non-numeric and non-positive closes', () => {
  const closes = flatThenSpike(30, 100, 104).concat([NaN, 0, -3, null]);
  assert.equal(Core.signal(closes).n, 30);
});

// ---------------------------------------------------------------- history

test('mergeDaily keeps one close per UTC day, the latest point winning', () => {
  const d = 20000;
  const points = [
    { timestamp: d * DAY + 7200, price: 101 },
    { timestamp: d * DAY + 60, price: 100 },
    { timestamp: d * DAY + 86399, price: 103 },
    { timestamp: d * DAY + 86399, price: 103 },
    { timestamp: (d + 1) * DAY, price: 105 },
  ];
  const store = Core.mergeDaily({}, points);
  assert.deepEqual(store[d], [d * DAY + 86399, 103]);
  assert.deepEqual(store[d + 1], [(d + 1) * DAY, 105]);
  assert.equal(Object.keys(store).length, 2);
});

test('mergeDaily does not let an older point overwrite a newer stored close', () => {
  const d = 20000;
  const store = Core.mergeDaily({ [d]: [d * DAY + 5000, 99] }, [{ timestamp: d * DAY + 100, price: 50 }]);
  assert.deepEqual(store[d], [d * DAY + 5000, 99]);
});

test('mergeDaily accepts weekly points, bad rows and prunes to the keep window', () => {
  const today = 21000;
  const points = [];
  for (let d = today - 700; d <= today; d += 7) points.push({ timestamp: d * DAY, price: 100 });
  points.push(null, { timestamp: 'x', price: 1 }, { timestamp: today * DAY, price: -4 });
  const store = Core.mergeDaily({}, points);
  const days = Object.keys(store).map(Number);
  assert.ok(Math.min(...days) >= today - Core.HIST_KEEP_DAYS);
  assert.ok(days.every((x) => store[x][1] > 0));
});

test('windowCloses returns the last 30 days in order with the live price as today', () => {
  const today = 20500;
  const store = storeFrom(today, Array.from({ length: 45 }, (_, i) => 100 + i));
  const w = Core.windowCloses(store, today, 999);
  assert.equal(w.length, 30);
  assert.equal(w[0], 100 + 15);
  assert.equal(w[29], 999);
});

test('windowCloses skips missing days', () => {
  const today = 20500;
  const store = storeFrom(today, Array.from({ length: 30 }, () => 100));
  delete store[today - 3];
  delete store[today - 9];
  assert.equal(Core.windowCloses(store, today, 100).length, 28);
});

test('trackRecord counts how often a high reading was followed by a lower price', () => {
  // 40 quiet days, a spike, then back down: the spike day is the only high reading.
  const today = 20600;
  const closes = [];
  for (let i = 0; i < 40; i++) closes.push(100 + (i % 2 ? 0.2 : -0.2));
  closes.push(106);
  for (let i = 0; i < 10; i++) closes.push(100);
  const rec = Core.trackRecord(storeFrom(today, closes), 1.5, 7);
  assert.ok(rec.n >= 1);
  assert.equal(rec.hits, rec.n);
});

test('trackRecord reports nothing when there is no history', () => {
  assert.deepEqual(Core.trackRecord({}, 1.5, 7), { hits: 0, n: 0 });
});

// ---------------------------------------------------------------- holdings

test('protectedShares keeps the shares needed for the increments held', () => {
  assert.equal(Core.protectedShares(3000000, 1000000, false), 3000000);
  assert.equal(Core.protectedShares(2999999, 1000000, false), 1000000);
  assert.equal(Core.protectedShares(7500000, 1000000, false), 7000000);
  assert.equal(Core.protectedShares(999999, 1000000, false), 0);
  assert.equal(Core.protectedShares(1000000, 1000000, false), 1000000);
});

test('protectedShares keeps a single block for passive stocks', () => {
  assert.equal(Core.protectedShares(5000000, 1000000, true), 1000000);
  assert.equal(Core.protectedShares(900000, 1000000, true), 0);
});

test('protectedShares is zero without a usable requirement', () => {
  assert.equal(Core.protectedShares(5000, 0, false), 0);
  assert.equal(Core.protectedShares(5000, undefined, false), 0);
});

test('lotPlan sells the newest purchases first, as Torn does, and nets the 0.1% fee', () => {
  const plan = Core.lotPlan([
    { shares: 100, price: 80, timestamp: 1 },
    { shares: 100, price: 90, timestamp: 2 },
  ], 100, 150);
  assert.equal(plan.shares, 150);
  near(plan.proceeds, 150 * 99.9, 1e-6);
  near(plan.profit, 100 * (99.9 - 90) + 50 * (99.9 - 80), 1e-6);
  assert.deepEqual(plan.lots.map((l) => [l.shares, l.price]), [[100, 90], [50, 80]]);
});

test('lotPlan stops before an older purchase that would sell at a loss', () => {
  const plan = Core.lotPlan([
    { shares: 100, price: 120, timestamp: 1 },
    { shares: 40, price: 70, timestamp: 3 },
  ], 100, 1000);
  assert.equal(plan.shares, 40);
  assert.equal(plan.lots.length, 1);
});

test('lotPlan sells through a small newer loss when the whole sale still profits', () => {
  const plan = Core.lotPlan([
    { shares: 1000, price: 70, timestamp: 1 },
    { shares: 100, price: 120, timestamp: 3 },
  ], 100, 2000);
  assert.equal(plan.shares, 1100);
  near(plan.profit, 100 * (99.9 - 120) + 1000 * (99.9 - 70), 1e-6);
  assert.ok(plan.lots[0].profit < 0 && plan.lots[1].profit > 0);
});

test('lotPlan never proposes a sale that loses money overall', () => {
  // The newest purchase must go first; with only 150 shares free the sale cannot reach enough profit.
  const capped = Core.lotPlan([
    { shares: 1000, price: 70, timestamp: 1 },
    { shares: 100, price: 120, timestamp: 3 },
  ], 100, 150);
  assert.equal(capped.shares, 0);
  assert.equal(capped.profit, 0);
  const allLosing = Core.lotPlan([{ shares: 100, price: 120, timestamp: 1 }, { shares: 100, price: 99.95, timestamp: 2 }], 100, 1000);
  assert.equal(allLosing.shares, 0);
});

test('lotPlan breaks timestamp ties by taking later-listed purchases first', () => {
  const plan = Core.lotPlan([
    { shares: 10, price: 50, timestamp: 5 },
    { shares: 10, price: 60, timestamp: 5 },
  ], 100, 10);
  assert.deepEqual(plan.lots.map((l) => l.price), [60]);
});

test('lotPlan returns nothing when no shares may be sold', () => {
  assert.equal(Core.lotPlan([{ shares: 10, price: 1, timestamp: 1 }], 100, 0).shares, 0);
  assert.equal(Core.lotPlan(null, 100, 50).shares, 0);
});

// ---------------------------------------------------------------- verdicts

const HIGH = { z: 2.2, gap: 0.02, mean: 107.8, sd: 1, n: 30 };
const NEARLY = { z: 1.2, gap: 0.01, mean: 108.9, sd: 1, n: 30 };
const MID = { z: 0.1, gap: 0.001, mean: 109.9, sd: 1, n: 30 };
const LOW = { z: -1.8, gap: -0.02, mean: 112.2, sd: 1, n: 30 };

test('advise says SELL for profitable shares above the block when the price is high', () => {
  const a = Core.advise(STOCK, { shares: 1150000, transactions: [{ shares: 1150000, price: 80, timestamp: 1 }] }, HIGH, SETTINGS);
  assert.equal(a.verdict, 'SELL');
  assert.equal(a.level, 'HIGH');
  assert.equal(a.protectedShares, 1000000);
  assert.equal(a.shares, 150000);
  near(a.profit, 150000 * (110 * 0.999 - 80), 1e-3);
  assert.match(a.text, /SELL 150,000/);
  assert.match(a.text, /chance lower in 7d/);
});

test('advise never offers a benefit block while protection is on', () => {
  const a = Core.advise(STOCK, { shares: 1000000, transactions: [{ shares: 1000000, price: 50, timestamp: 1 }] }, HIGH, SETTINGS);
  assert.equal(a.verdict, 'BLOCK_SELL');
  assert.equal(a.shares, 0);
  assert.match(a.text, /SELL SIGNAL/);
  assert.match(a.text, /block protected/);
  assert.match(a.text, /profit/);
});

test('advise keeps HOLD · block protected when the block is not in profit', () => {
  const a = Core.advise(STOCK, { shares: 1000000, transactions: [{ shares: 1000000, price: 130, timestamp: 1 }] }, HIGH, SETTINGS);
  assert.equal(a.verdict, 'HOLD');
  assert.equal(a.shares, 0);
  assert.match(a.text, /block protected/);
});

test('advise offers the block, flagged, when protection is switched off', () => {
  const s = Core.mergeSettings({ protectBlocks: false });
  const a = Core.advise(STOCK, { shares: 1000000, transactions: [{ shares: 1000000, price: 50, timestamp: 1 }] }, HIGH, s);
  assert.equal(a.verdict, 'SELL');
  assert.equal(a.shares, 1000000);
  assert.equal(a.breaksBlock, true);
  assert.match(a.text, /breaks benefit block/);
});

test('advise says WAIT rather than sell at a loss', () => {
  const a = Core.advise(STOCK, { shares: 5000, transactions: [{ shares: 5000, price: 130, timestamp: 1 }] }, HIGH, SETTINGS);
  assert.equal(a.verdict, 'WAIT');
  assert.equal(a.shares, 0);
});

test('advise says WATCH within half a step of the sell threshold', () => {
  const a = Core.advise(STOCK, { shares: 5000, transactions: [{ shares: 5000, price: 80, timestamp: 1 }] }, NEARLY, SETTINGS);
  assert.equal(a.verdict, 'WATCH');
});

test('sensitivity moves the sell threshold', () => {
  const h = { shares: 5000, transactions: [{ shares: 5000, price: 80, timestamp: 1 }] };
  assert.equal(Core.advise(STOCK, h, NEARLY, Core.mergeSettings({ sensitivity: 'aggressive' })).verdict, 'SELL');
  assert.equal(Core.advise(STOCK, h, HIGH, Core.mergeSettings({ sensitivity: 'patient' })).verdict, 'SELL');
  assert.equal(Core.advise(STOCK, h, { z: 1.7, gap: 0.015 }, Core.mergeSettings({ sensitivity: 'patient' })).verdict, 'WATCH');
});

test('advise says HOLD in the middle and WAIT with recovery odds when low', () => {
  const h = { shares: 5000, transactions: [{ shares: 5000, price: 108, timestamp: 1 }] };
  assert.equal(Core.advise(STOCK, h, MID, SETTINGS).verdict, 'HOLD');
  const low = Core.advise(STOCK, h, LOW, SETTINGS);
  assert.equal(low.verdict, 'WAIT');
  assert.equal(low.level, 'LOW');
  assert.match(low.text, /chance higher in 7d/);
});

test('advise says TAKE PROFIT when a winner is up past the profit target near its average', () => {
  const h = { shares: 5000, transactions: [{ shares: 5000, price: 80, timestamp: 1 }] };
  const a = Core.advise(STOCK, h, MID, SETTINGS);
  assert.equal(a.verdict, 'TAKE_PROFIT');
  assert.match(a.text, /TAKE PROFIT/);
  assert.ok(a.shares > 0);
});

test('advise never says SELL without enough history', () => {
  const a = Core.advise(STOCK, { shares: 5000, transactions: [{ shares: 5000, price: 1, timestamp: 1 }] }, null, SETTINGS);
  assert.equal(a.verdict, 'NODATA');
  assert.equal(a.shares, 0);
  assert.match(a.text, /history/i);
});

test('advise reports the level for a stock you do not hold', () => {
  const a = Core.advise(STOCK, null, HIGH, SETTINGS);
  assert.equal(a.verdict, 'NONE');
  assert.equal(a.level, 'HIGH');
  assert.equal(a.shares, 0);
});

test('advise still gives a sell signal when purchase records are missing', () => {
  const a = Core.advise(STOCK, { shares: 5000, transactions: [] }, HIGH, SETTINGS);
  assert.equal(a.verdict, 'SELL');
  assert.equal(a.shares, 5000);
  assert.equal(a.profit, null);
  assert.match(a.text, /profit unknown/);
});

// ---- freshness: old data is never shown as live advice ----
const sellAdvice = () => ({ id: 1, acronym: 'MSG', verdict: 'SELL', level: 'HIGH', held: 1150000, shares: 150000, profit: 4400000, proceeds: 9000000, lots: [{ shares: 150000, price: 100, profit: 4400000 }], text: 'SELL 150,000' });

test('applyFreshness leaves fresh advice alone', () => {
  const a = Core.applyFreshness(sellAdvice(), 60 * 1000, 2 * 60 * 1000);
  assert.equal(a.verdict, 'SELL');
  assert.equal(a.text, 'SELL 150,000');
  assert.equal(a.stale, '');
});

test('applyFreshness pauses every verdict when prices are old', () => {
  const a = Core.applyFreshness(sellAdvice(), 9 * 3600 * 1000, 60 * 1000);
  assert.equal(a.verdict, 'STALE');
  assert.equal(a.level, 'NA');
  assert.equal(a.stale, 'prices');
  assert.equal(a.shares, 0);
  assert.equal(a.profit, 0);
  assert.match(a.text, /Prices are 9 h old/);
  const unheld = Core.applyFreshness({ verdict: 'NONE', level: 'LOW', held: 0, text: '70% chance higher in 7d' }, Core.PRICE_STALE_MS + 1, 0);
  assert.equal(unheld.verdict, 'STALE');
});

test('applyFreshness pauses SELL and WATCH when holdings are old but prices are fresh', () => {
  const a = Core.applyFreshness(sellAdvice(), 1000, Core.HOLD_STALE_MS + 1);
  assert.equal(a.verdict, 'STALE');
  assert.equal(a.stale, 'holdings');
  assert.equal(a.level, 'HIGH');
  assert.match(a.text, /Holdings are 15 min old/);
  const hold = Core.applyFreshness({ verdict: 'HOLD', level: 'MID', held: 10, text: 'HOLD' }, 1000, Core.HOLD_STALE_MS + 1);
  assert.equal(hold.verdict, 'HOLD');
  const unheld = Core.applyFreshness({ verdict: 'NONE', level: 'HIGH', held: 0, text: 'x' }, 1000, Infinity);
  assert.equal(unheld.verdict, 'NONE');
});

test('applyFreshness treats a missing timestamp as old', () => {
  assert.equal(Core.applyFreshness(sellAdvice(), Infinity, 0).verdict, 'STALE');
  assert.equal(Core.applyFreshness(sellAdvice(), NaN, 0).verdict, 'STALE');
});

test('ageText reads as minutes, hours or days', () => {
  assert.equal(Core.ageText(7 * 60 * 1000), '7 min');
  assert.equal(Core.ageText(9 * 3600 * 1000 + 5), '9 h');
  assert.equal(Core.ageText(3 * 86400 * 1000), '3 days');
  assert.equal(Core.ageText(20 * 1000), '1 min');
});

test('rankAdvice keeps paused advice out of the SELL group', () => {
  const ranked = Core.rankAdvice([{ verdict: 'STALE', value: 9e9, profit: 0 }, { verdict: 'SELL', value: 1, profit: 5 }]);
  assert.deepEqual(ranked.map((a) => a.verdict), ['SELL', 'STALE']);
});

// ---- history housekeeping ----
test('closeChanged is true only when a day has no close or a different price', () => {
  const store = { 100: [100 * DAY + 50, 12.5] };
  assert.equal(Core.closeChanged(store, 100 * DAY + 900, 12.5), false);
  assert.equal(Core.closeChanged(store, 100 * DAY + 900, 12.6), true);
  assert.equal(Core.closeChanged(store, 101 * DAY + 5, 12.5), true);
  assert.equal(Core.closeChanged(null, 101 * DAY + 5, 12.5), true);
  assert.equal(Core.closeChanged(store, 100 * DAY + 900, 0), false);
});

test('mergeHist keeps what either tab fetched, the later point of a day winning', () => {
  const a = { 1: { d: { 100: [100 * DAY + 10, 5], 101: [101 * DAY + 10, 6] }, year: 50, month: 70 }, 2: { d: { 100: [100 * DAY, 9] } } };
  const b = { 1: { d: { 101: [101 * DAY + 99, 7], 102: [102 * DAY, 8] }, year: 60, retryAt: 5 }, 3: { d: { 100: [100 * DAY, 4] }, year: 1 } };
  const m = Core.mergeHist(a, b);
  assert.deepEqual(Object.keys(m).sort(), ['1', '2', '3']);
  assert.deepEqual(m[1].d, { 100: [100 * DAY + 10, 5], 101: [101 * DAY + 99, 7], 102: [102 * DAY, 8] });
  assert.equal(m[1].year, 60);
  assert.equal(m[1].month, 70);
  assert.equal(m[1].retryAt, 5);
  assert.deepEqual(m[3].d, { 100: [100 * DAY, 4] });
  assert.deepEqual(Core.mergeHist(null, a)[2].d, a[2].d);
  assert.deepEqual(Core.mergeHist('junk', undefined), {});
  assert.deepEqual(a[1].d[101], [101 * DAY + 10, 6], 'inputs are not modified');
});

test('trimHist keeps the newest days of every stock and its fetch stamps', () => {
  const d = {};
  for (let day = 1; day <= 100; day++) d[day] = [day * DAY, day];
  const t = Core.trimHist({ 7: { d, year: 11, month: 12 }, 8: { d: { 5: [5 * DAY, 1] } } }, 60);
  assert.equal(Object.keys(t[7].d).length, 60);
  assert.ok(t[7].d[100] && t[7].d[41] && !t[7].d[40]);
  assert.equal(t[7].year, 11);
  assert.equal(t[7].month, 12);
  assert.deepEqual(t[8].d, { 5: [5 * DAY, 1] });
});

test('rankAdvice puts SELL first by profit, then WATCH, then the rest', () => {
  const list = [
    { verdict: 'HOLD', profit: 0, value: 9e9, id: 1 },
    { verdict: 'WATCH', profit: 5, value: 1, id: 2 },
    { verdict: 'SELL', profit: 10, value: 1, id: 3 },
    { verdict: 'SELL', profit: 99, value: 1, id: 4 },
    { verdict: 'WAIT', profit: 0, value: 5, id: 5 },
  ];
  assert.deepEqual(Core.rankAdvice(list).map((a) => a.id), [4, 3, 2, 1, 5]);
});

// ---------------------------------------------------------------- settings and formatting

test('mergeSettings falls back to safe defaults', () => {
  assert.deepEqual(Core.mergeSettings(null), { sensitivity: 'balanced', protectBlocks: true, rowBadges: true, profitTarget: 0.05, budget: '' });
  assert.deepEqual(Core.mergeSettings({ sensitivity: 'yolo', protectBlocks: 'no', rowBadges: false, profitTarget: 9, budget: 3 }),
    { sensitivity: 'balanced', protectBlocks: true, rowBadges: false, profitTarget: 0.05, budget: '' });
});

test('formatters read like Torn money', () => {
  assert.equal(Core.fmtMoney(4200000), '$4.2m');
  assert.equal(Core.fmtMoney(2500000000), '$2.50b');
  assert.equal(Core.fmtMoney(1500), '$1.5k');
  assert.equal(Core.fmtMoney(950), '$950');
  assert.equal(Core.fmtMoney(-4200000), '-$4.2m');
  assert.equal(Core.fmtShares(150000), '150,000');
  assert.equal(Core.fmtPct(0.624), '62%');
  assert.equal(Core.fmtPct(-0.0025, 2), '-0.25%');
});

// ---------------------------------------------------------------- API parsing

test('parseTornStocks reads the v2 stock list', () => {
  const map = Core.parseTornStocks({ stocks: [
    { id: 5, name: 'Feathery Hotels Group', acronym: 'FHG', images: {}, market: { price: 1234.56, cap: 1, shares: 2, investors: 3 },
      bonus: { passive: false, frequency: 7, requirement: 2000000, description: '1x Feathery Hotel Coupon' } },
    { id: 9, name: 'Torn City Health Service', acronym: 'THS', market: { price: '321.5' }, bonus: { passive: true, frequency: 0, requirement: 150000, description: 'x' } },
    { id: 'bad' }, null,
  ] });
  assert.deepEqual(Object.keys(map), ['5', '9']);
  assert.deepEqual(map[5], { id: 5, name: 'Feathery Hotels Group', acronym: 'FHG', price: 1234.56, requirement: 2000000, passive: false, benefit: '1x Feathery Hotel Coupon', frequency: 7, cashValue: null });
  assert.equal(map[9].price, 321.5);
  assert.equal(map[9].passive, true);
});

test('parseTornStocks returns an empty map for junk', () => {
  assert.deepEqual(Core.parseTornStocks(null), {});
  assert.deepEqual(Core.parseTornStocks({ error: { code: 2 } }), {});
  assert.deepEqual(Core.parseTornStocks({ stocks: 'nope' }), {});
});

test('parseUserStocks reads holdings and purchases', () => {
  const map = Core.parseUserStocks({ stocks: [
    { id: 5, shares: 2150000, bonus: { available: false, increment: 1, progress: 3, frequency: 7 },
      transactions: [{ id: 11, shares: 2000000, price: 1000.5, timestamp: 1700000000 }, { id: 12, shares: 150000, price: 1100, timestamp: 1710000000 }, { id: 13, shares: 0, price: 5 }] },
    { id: 7, shares: 0, transactions: [] },
  ] });
  assert.deepEqual(Object.keys(map), ['5']);
  assert.equal(map[5].shares, 2150000);
  assert.equal(map[5].increment, 1);
  assert.deepEqual(map[5].transactions, [
    { shares: 2000000, price: 1000.5, timestamp: 1700000000 },
    { shares: 150000, price: 1100, timestamp: 1710000000 },
  ]);
});

test('parseUserStocks returns an empty map for junk', () => {
  assert.deepEqual(Core.parseUserStocks(undefined), {});
  assert.deepEqual(Core.parseUserStocks({ stocks: [null, 4, { id: 3 }] }), {});
});

test('parseHistory reads chart points and drops bad rows', () => {
  const pts = Core.parseHistory({ stocks: { id: 5, chart: { performance: {}, history: [
    { price: 100.5, change: 0.1, timestamp: 1700000000 },
    { price: 'x', timestamp: 1700000060 },
    { price: 101, timestamp: null },
    { price: 102, change: 0, timestamp: 1700000120 },
  ] } } });
  assert.deepEqual(pts, [{ timestamp: 1700000000, price: 100.5 }, { timestamp: 1700000120, price: 102 }]);
  assert.deepEqual(Core.parseHistory({}), []);
  assert.deepEqual(Core.parseHistory({ stocks: { chart: {} } }), []);
});

// ---------------------------------------------------------------- history upkeep

test('historyNeed asks for the year chart first', () => {
  assert.equal(Core.historyNeed({}, 20500, {}, 20500 * DAY), 'year');
});

test('historyNeed asks for the month chart when recent days are missing', () => {
  const today = 20500;
  const store = storeFrom(today - 1, Array.from({ length: 300 }, () => 100));
  delete store[today - 4];
  const meta = { year: today * DAY - 3600 };
  assert.equal(Core.historyNeed(store, today, meta, today * DAY), 'month');
});

test('historyNeed is quiet when the last 30 days are complete', () => {
  const today = 20500;
  const store = storeFrom(today - 1, Array.from({ length: 300 }, () => 100));
  assert.equal(Core.historyNeed(store, today, { year: today * DAY - 3600 }, today * DAY), null);
});

test('historyNeed does not hammer the API when a chart is sparse', () => {
  const today = 20500;
  const now = today * DAY;
  const sparse = storeFrom(today - 1, [100, 100, 100]);
  assert.equal(Core.historyNeed(sparse, today, { year: now - 3600 }, now), 'month');
  assert.equal(Core.historyNeed(sparse, today, { year: now - 3600, month: now - 3600 }, now), null);
  assert.equal(Core.historyNeed(sparse, today, { year: now - 3600, month: now - 7 * 3600 }, now), 'month');
  assert.equal(Core.historyNeed(sparse, today, { year: now - 8 * DAY, month: now - 3600 }, now), 'year');
});

test('historyNeed does not re-seed after Torn\'s sparse year chart (~208 days)', () => {
  const today = 20500;
  const now = today * DAY;
  const store = storeFrom(today - 1, Array.from({ length: 208 }, () => 100));
  assert.equal(Core.historyNeed(store, today, { year: now - 8 * DAY }, now), null);
});

test('historyStatus reports partial history and a waiting retry', () => {
  const today = 20500;
  const store = storeFrom(today, [100, 101, 102]);
  const st = Core.historyStatus(store, today, { retryAt: 5000 }, 1000);
  assert.equal(st.ready, false);
  assert.equal(st.partial, true);
  assert.equal(st.retrying, true);
  assert.equal(Core.historyStatus(storeFrom(today, Array.from({ length: 30 }, () => 100)), today, {}, 1000).ready, true);
});

test('thin Orca history does not suppress Torn chart fallback until 20 recent closes exist', () => {
  const today = 20500;
  const thin = Core.parseOrcaHistory({ ok: true, stocks: { 13: [[today, 551.2]] } });
  assert.equal(Object.keys(thin[13].d).length, 1);
  assert.equal(Core.recentClosesReady(thin[13].d, today), false);
  assert.equal(Core.skipTornHistory(thin[13].d, today, 'orca'), false);
  assert.equal(Core.historyNeed(thin[13].d, today, {}, today * DAY), 'year');

  const ready = storeFrom(today, Array.from({ length: 20 }, () => 100));
  assert.equal(Core.recentClosesReady(ready, today), true);
  assert.equal(Core.skipTornHistory(ready, today, 'orca'), true);
  assert.equal(Core.skipTornHistory(ready, today, 'torn'), false);
  assert.equal(Core.skipTornHistory(thin[13].d, today, 'torn'), false);
});

// ---------------------------------------------------------------- pacing and keys

test('allowApiCall caps calls at 30 a minute', () => {
  let hist = [];
  const t0 = 1000000;
  for (let i = 0; i < 30; i++) {
    const g = Core.allowApiCall(hist, t0 + i);
    assert.equal(g.ok, true);
    hist = g.history;
  }
  assert.equal(Core.allowApiCall(hist, t0 + 31).ok, false);
  assert.equal(Core.allowApiCall(hist, t0 + 60001).ok, true);
});

test('shouldDropKey matches the Torn codes that mean the key is dead', () => {
  [1, 2, 10, 13, 18].forEach((c) => assert.equal(Core.shouldDropKey(c), true));
  [5, 7, 16, 17, undefined].forEach((c) => assert.equal(Core.shouldDropKey(c), false));
});

test('keyTag fingerprints a key without revealing it', () => {
  const key = 'AbCdEfGh12345678';
  const tag = Core.keyTag(key);
  assert.equal(tag, Core.keyTag(key));
  assert.notEqual(tag, Core.keyTag('AbCdEfGh12345679'));
  assert.equal(tag.includes(key.slice(0, 4)), false);
  assert.equal(tag.includes(key.slice(-4)), false);
  assert.equal(Core.keyTag(''), '');
});

test('keyLooksValid accepts 16 letters and digits only', () => {
  assert.equal(Core.keyLooksValid('AbCdEfGh12345678'), true);
  assert.equal(Core.keyLooksValid('###PDA-APIKEY###'), false);
  assert.equal(Core.keyLooksValid('short'), false);
  assert.equal(Core.keyLooksValid(null), false);
});

// ---------------------------------------------------------------- stock rows

function rowEl(id, logoSrc) {
  return {
    getAttribute: (n) => (n === 'id' ? id : null),
    querySelector: (sel) => (logoSrc && /img/.test(sel) ? { getAttribute: (n) => (n === 'src' ? logoSrc : null) } : null),
  };
}

test('rowStockId reads the numeric row id', () => {
  assert.equal(Core.rowStockId(rowEl('25'), {}), 25);
});

test('rowStockId falls back to the logo acronym', () => {
  assert.equal(Core.rowStockId(rowEl('', '/images/v2/stock-market/logos/FHG.svg'), { FHG: 5 }), 5);
  assert.equal(Core.rowStockId(rowEl(null, '/images/v2/stock-market/logos/ZZZ.svg'), { FHG: 5 }), null);
});

test('rowStockId returns null for something that is not a stock row', () => {
  assert.equal(Core.rowStockId(rowEl('stockmarketroot'), {}), null);
  assert.equal(Core.rowStockId(null, {}), null);
});

test('isStockMarketUrl accepts Torn stock pages on www and bare hosts, with extra query or hash', () => {
  assert.equal(Core.isStockMarketUrl('https://www.torn.com/page.php?sid=stocks'), true);
  assert.equal(Core.isStockMarketUrl('https://torn.com/page.php?sid=stocks'), true);
  assert.equal(Core.isStockMarketUrl('https://www.torn.com/page.php?sid=stocks&foo=1'), true);
  assert.equal(Core.isStockMarketUrl('https://www.torn.com/page.php?bar=2&sid=stocks'), true);
  assert.equal(Core.isStockMarketUrl('https://torn.com/page.php?sid=stocks#/market'), true);
  assert.equal(Core.isStockMarketUrl('https://www.torn.com/page.php?sid=stocks#hash'), true);
});

test('isStockMarketUrl rejects profiles, forums, hospital and other Torn pages', () => {
  assert.equal(Core.isStockMarketUrl('https://www.torn.com/profiles.php?XID=1'), false);
  assert.equal(Core.isStockMarketUrl('https://www.torn.com/forums.php'), false);
  assert.equal(Core.isStockMarketUrl('https://www.torn.com/hospitalview.php'), false);
  assert.equal(Core.isStockMarketUrl('https://www.torn.com/page.php?sid=items'), false);
  assert.equal(Core.isStockMarketUrl('https://www.torn.com/'), false);
  assert.equal(Core.isStockMarketUrl('https://www.torn.com/messages.php#/p=compose&XID=2133812'), false);
  assert.equal(Core.isStockMarketUrl(''), false);
  assert.equal(Core.isStockMarketUrl(null), false);
});

test('source guards startup so Marlin never boots off the stock market page', () => {
  assert.match(source, /Core\.isStockMarketUrl\(String\(location\.href/);
  assert.match(source, /if \(!onStocksPage\(\)\) return;/);
});

// ---------------------------------------------------------------- source rules

import { Script } from 'node:vm';

const source = fs.readFileSync(path.join(root, 'marlin.user.js'), 'utf8');
const header = source.slice(0, source.indexOf('// ==/UserScript=='));

// Mirrors Torn PDA's adaptBody/_normalizeQuotes and wrapSource (Manuito83/torn-pda, userscript_model.dart).
function pdaAdapt(text) {
  return text.replaceAll('###PDA-APIKEY###', '0123456789ABCDEF')
    .replace(/[\u201c\u201d]/g, '"').replace(/[\u2018\u2019]/g, "'");
}
function pdaWrap(text) {
  return '(function() {const PDA_storage = window.__pdaStorageFactory && window.__pdaStorageFactory("test");' + text + '}());';
}

test('source compiles as-is and after Torn PDA preprocessing', () => {
  assert.doesNotThrow(() => new Script(source));
  assert.doesNotThrow(() => new Script(pdaWrap(pdaAdapt(source))));
});

test('source has no smart quotes for Torn PDA to rewrite', () => {
  assert.doesNotMatch(source, /[\u2018\u2019\u201c\u201d]/);
});

test('header installs and updates from main and declares its hosts', () => {
  assert.match(header, /@version\s+1\.1\.1/);
  assert.match(header, /@updateURL\s+https:\/\/raw\.githubusercontent\.com\/ogchigs\/torn-scripts\/main\/marlin\.user\.js/);
  assert.match(header, /@downloadURL\s+https:\/\/raw\.githubusercontent\.com\/ogchigs\/torn-scripts\/main\/marlin\.user\.js/);
  assert.match(header, /@match\s+https:\/\/www\.torn\.com\/page\.php\?sid=stocks\*/);
  assert.match(header, /@match\s+https:\/\/www\.torn\.com\/page\.php\?\*&sid=stocks\*/);
  assert.match(header, /@match\s+https:\/\/torn\.com\/page\.php\?sid=stocks\*/);
  assert.match(header, /@match\s+https:\/\/torn\.com\/page\.php\?\*&sid=stocks\*/);
  assert.doesNotMatch(header, /@match\s+https:\/\/www\.torn\.com\/\*/);
  assert.doesNotMatch(header, /@match\s+https:\/\/torn\.com\/\*/);
  assert.match(header, /@connect\s+api\.torn\.com/);
  assert.match(header, /@connect\s+orcafortorn\.com/);
  assert.match(header, /@connect\s+deepwater-discord-bot\.grassyknoll\.workers\.dev/);
  for (const g of ['GM_getValue', 'GM_setValue', 'GM_deleteValue', 'GM_xmlhttpRequest', 'GM_registerMenuCommand']) {
    assert.match(header, new RegExp('@grant\\s+' + g));
  }
  assert.match(header, /@noframes/);
});

test('every URL in the source is the Torn API, Orca stock feed, the bug-report endpoint, the update URL or a Torn Mail link', () => {
  const body = source.slice(source.indexOf('// ==/UserScript=='));
  const urls = body.match(/https?:\/\/[^\s'"`)<>]+/g) || [];
  assert.ok(urls.length > 0);
  const allowed = [
    /^https:\/\/api\.torn\.com\/v2\//,
    /^https:\/\/orcafortorn\.com\/api\/stocks(?:\/history\?days=365)?$/,
    /^https:\/\/orcafortorn\.com$/,
    /^https:\/\/deepwater-discord-bot\.grassyknoll\.workers\.dev\/api\/bug-report$/,
    /^https:\/\/www\.torn\.com\/messages\.php#\/p=compose&XID=2133812$/,
    /^https:\/\/www\.torn\.com\/$/, // base for parsing relative URLs in bug-report redaction, never requested
  ];
  for (const u of urls) assert.ok(allowed.some((re) => re.test(u)), 'unexpected URL in source: ' + u);
});

test('the source has no click, submit or synthetic-event calls (the browser harness checks the page is left untouched)', () => {
  assert.doesNotMatch(source, /\.click\(\)/);
  assert.doesNotMatch(source, /\.submit\(\)/);
  assert.doesNotMatch(source, /dispatchEvent\(/);
});

test('API calls are GET, tagged, visibility-gated and work under Torn PDA', () => {
  assert.match(source, /comment=Marlin/);
  assert.match(source, /visibilityState/);
  assert.match(source, /###PDA-APIKEY###/);
  assert.match(source, /PDA_httpGet/);
  assert.doesNotMatch(source, /PDA_httpPost/);
  for (const k of ['marlin_api_key', 'marlin_settings', 'marlin_hist', 'marlin_cache', 'marlin_net', 'marlin_ui', 'marlin_bug_report']) {
    assert.ok(source.includes("'" + k + "'"), 'missing storage key ' + k);
  }
});

// ---------------------------------------------------------------- Orca feed

const ORCA_STOCK = {
  ok: true,
  updatedAt: 1766880000,
  source: 'orca',
  stocks: [{
    id: 13, acronym: 'TCP', name: 'TC Media Productions', price: 551.89,
    benefit: { type: 'passive', frequency: 7, requirement: 1000000, description: 'a Company sales boost', blockCost: 551890000, cashValue: null, annualYield: null },
    signal: { z: -2.44, mean: 564.12, sd: 5.01, sdPct: 0.0089, level: 'LOW', days: 30, change1y: 0.052, sellTriggerPrice: 571.64,
      forecasts: { 14: { pDown: 0.25, pUp: 0.75, expReturn: 0.0112, netExpReturn: 0.0102 } } },
  }],
};

test('orcaFeedOk accepts a fresh non-empty feed and rejects stale, empty or failed ones', () => {
  assert.equal(Core.orcaFeedOk(ORCA_STOCK, 1766880000 + 60), true);
  assert.equal(Core.orcaFeedOk(ORCA_STOCK, 1766880000 + 301), false);
  assert.equal(Core.orcaFeedOk({ ok: true, updatedAt: 1766880000, stocks: [] }, 1766880000), false);
  assert.equal(Core.orcaFeedOk({ ok: false, updatedAt: 1766880000, stocks: ORCA_STOCK.stocks }, 1766880000), false);
  assert.equal(Core.orcaFeedOk(null, 1766880000), false);
});

test('parseOrcaStocks reads prices, cash blocks and signals', () => {
  const map = Core.parseOrcaStocks(ORCA_STOCK);
  assert.equal(map[13].acronym, 'TCP');
  assert.equal(map[13].price, 551.89);
  assert.equal(map[13].passive, true);
  assert.equal(map[13].requirement, 1000000);
  assert.equal(map[13].sellTriggerPrice, 571.64);
  const cash = Core.parseOrcaStocks({ stocks: [{ id: 28, acronym: 'TCT', name: 'Times', price: 330, benefit: { type: 'active', frequency: 31, requirement: 100000, description: '$1,000,000', cashValue: 1000000, annualYield: 0.356 } }] });
  assert.equal(cash[28].cashValue, 1000000);
  near(Core.blockApr(cash[28]), 0.356, 1e-9);
  assert.deepEqual(Core.parseOrcaStocks(null), {});
});

test('parseOrcaHistory turns day/close pairs into the local daily store', () => {
  const hist = Core.parseOrcaHistory({ ok: true, stocks: { 13: [[20000, 550.1], [20001, 551.2], ['x', 1], [20002, -4]] } });
  assert.equal(hist[13].d[20000][1], 550.1);
  assert.equal(hist[13].d[20001][1], 551.2);
  assert.equal(hist[13].d[20002], undefined);
  assert.deepEqual(Core.parseOrcaHistory({}), {});
});

test('parseUserMoney reads wallet cash and never needs a remote feed', () => {
  assert.equal(Core.parseUserMoney({ money: { wallet: 123456789 } }), 123456789);
  assert.equal(Core.parseUserMoney({ money: { money_onhand: 50 } }), 50);
  assert.equal(Core.parseUserMoney({}), null);
});

// ---------------------------------------------------------------- buy list, allocator, APR

test('buyAdvice ranks a dip with positive net 14-day gain and flags a falling knife', () => {
  const dip = Core.buyAdvice({ id: 13, acronym: 'TCP', name: 'TCP', price: 100, change1y: 0.04 }, { z: -2, gap: -0.02, mean: 102, sd: 1, n: 30 }, { held: 0 });
  assert.equal(dip.buyOk, true);
  assert.ok(dip.net14 > 0);
  assert.equal(dip.badge, true);
  const knife = Core.buyAdvice({ id: 13, acronym: 'TCP', name: 'TCP', price: 90, change1y: -0.08 }, { z: -2, gap: -0.02, mean: 102, sd: 1, n: 30 }, { held: 0 });
  assert.equal(knife.fallingKnife, true);
  assert.equal(knife.badge, false);
  assert.match(Core.fallingKnifeText(-0.08), /Falling knife/);
  assert.match(Core.fallingKnifeText(-0.05), /Down over 1y/);
  assert.equal(Core.fallingKnifeText(-0.04), '');
  const held = Core.buyAdvice({ id: 13, acronym: 'TCP', name: 'TCP', price: 100, change1y: 0.04 }, { z: -2, gap: -0.02, mean: 102, sd: 1, n: 30 }, { held: 2500 });
  assert.equal(held.held, 2500);
  assert.equal(held.badge, false);
  const flat = Core.buyAdvice({ id: 5, acronym: 'FHG', name: 'FHG', price: 110 }, { z: 2, gap: 0.03, mean: 107, sd: 1, n: 30 }, { held: 0 });
  assert.equal(flat.buyOk, false);
});

test('rankBuys orders by net 14-day gain and drops non-buys', () => {
  const ranked = Core.rankBuys([
    { acronym: 'B', buyOk: true, net14: 0.004, pUp14: 0.6, perDay: 0.0003 },
    { acronym: 'A', buyOk: true, net14: 0.009, pUp14: 0.7, perDay: 0.0006 },
    { acronym: 'C', buyOk: false, net14: 0.02 },
  ]);
  assert.deepEqual(ranked.map((b) => b.acronym), ['A', 'B']);
});

test('parseBudget reads Torn money shorthand', () => {
  assert.equal(Core.parseBudget('$100m'), 100000000);
  assert.equal(Core.parseBudget('$500m'), 500000000);
  assert.equal(Core.parseBudget('$1b'), 1000000000);
  assert.equal(Core.parseBudget('2500000'), 2500000);
  assert.equal(Core.parseBudget('nope'), 0);
});

test('allocateBudget splits across the top buys and never puts more than 40% in one stock', () => {
  const buys = [
    { id: 1, acronym: 'AAA', price: 100, net14: 0.02, buyOk: true, fallingKnife: false, sellTrigger: 110, holdDays: 14 },
    { id: 2, acronym: 'BBB', price: 50, net14: 0.01, buyOk: true, fallingKnife: false, sellTrigger: 55, holdDays: 7 },
    { id: 3, acronym: 'CCC', price: 20, net14: 0.008, buyOk: true, fallingKnife: false, sellTrigger: 22, holdDays: 14 },
    { id: 4, acronym: 'DDD', price: 10, net14: 0.03, buyOk: true, fallingKnife: true, sellTrigger: 12, holdDays: 14 },
  ];
  const rows = Core.allocateBudget(buys, 100000000);
  assert.ok(rows.length >= 1 && rows.length <= 3);
  rows.forEach((r) => {
    assert.ok(r.shares > 0);
    assert.ok(r.spend <= 40000000 + 1);
    assert.notEqual(r.acronym, 'DDD');
  });
  const one = Core.allocateBudget([buys[0]], 100000000);
  assert.equal(one.length, 1);
  assert.ok(one[0].spend <= 40000000 + 1);
});

test('blockApr uses cash payout, frequency and block cost', () => {
  near(Core.blockApr({ cashValue: 1000000, frequency: 31, requirement: 100000, price: 330 }), (1000000 * (365 / 31)) / (100000 * 330), 1e-12);
  assert.equal(Core.parseCashValue('$4,000,000 every 31 days'), 4000000);
  assert.equal(Core.blockApr({ benefit: '1x coupon', requirement: 1000000, price: 100, frequency: 7 }), null);
});

test('sellTriggerPrice is the price where z reaches the sell level', () => {
  near(Core.sellTriggerPrice({ mean: 100, sd: 2 }, 1.5), 103, 1e-12);
});

test('resolveSellTrigger honours sensitivity even when Orca sent a balanced trigger', () => {
  const sig = { mean: 100, sd: 2, z: 0.5 };
  const stock = { sellTriggerPrice: 103 };
  near(Core.resolveSellTrigger(stock, sig, Core.SENSITIVITY.aggressive), 102, 1e-12);
  near(Core.resolveSellTrigger(stock, sig, Core.SENSITIVITY.balanced), 103, 1e-12);
  near(Core.resolveSellTrigger(stock, sig, Core.SENSITIVITY.patient), 104, 1e-12);
  near(Core.buyAdvice({ id: 5, acronym: 'FHG', price: 110, sellTriggerPrice: 103 }, sig, { settings: { sensitivity: 'patient' } }).sellTrigger, 104, 1e-12);
  near(Core.advise({ id: 5, acronym: 'FHG', name: 'FHG', price: 110, sellTriggerPrice: 103 }, { shares: 1000, transactions: [] }, sig, Core.mergeSettings({ sensitivity: 'aggressive' })).sellTrigger, 102, 1e-12);
});

test('cash cache is tagged to the key that fetched it and cash retries back off', () => {
  const tagA = Core.keyTag('AAAAAAAAAAAAAAAA');
  const tagB = Core.keyTag('BBBBBBBBBBBBBBBB');
  assert.equal(Core.cashCacheForKey({ cash: 50, cashAt: 9, cashTag: tagA }, tagA).cash, 50);
  assert.equal(Core.cashCacheForKey({ cash: 50, cashAt: 9, cashTag: tagA }, tagB), null);
  assert.equal(Core.cashCacheForKey({ cash: 50, cashAt: 9 }, tagA), null);
  assert.equal(Core.cashRetryDelayMs(1), 10000);
  assert.equal(Core.cashRetryDelayMs(2), 20000);
  assert.equal(Core.cashRetryDelayMs(3), 40000);
  assert.equal(Core.cashRetryDelayMs(8), 300000);
});

test('rotationHint suggests a better buy when a holding is flat', () => {
  const hint = Core.rotationHint(
    { id: 1, held: 100, z: 0.1, forecasts: { 14: { expReturn: 0.0005 } } },
    [{ id: 13, acronym: 'TCP', buyOk: true, fallingKnife: false, net14: 0.012 }],
  );
  assert.match(hint, /TCP/);
  assert.equal(Core.rotationHint({ id: 1, held: 100, z: 1.2, forecasts: { 14: { expReturn: 0.0005 } } }, [{ id: 13, acronym: 'TCP', buyOk: true, net14: 0.012 }]), '');
});

test('plainAction uses player-facing labels', () => {
  assert.equal(Core.plainAction({ verdict: 'BUY' }), 'Buy');
  assert.equal(Core.plainAction({ verdict: 'SELL' }), 'Sell');
  assert.equal(Core.plainAction({ verdict: 'TAKE_PROFIT' }), 'Take Profit');
  assert.equal(Core.plainAction({ verdict: 'WATCH' }), 'Watch');
  assert.equal(Core.plainAction({ verdict: 'HOLD' }), 'Hold');
});

test('source keeps holdings local and never sends the Torn key to Orca', () => {
  assert.match(source, /orcafortorn\.com\/api\/stocks/);
  assert.match(source, /user\/money/);
  assert.match(source, /never sent to Orca/);
  assert.doesNotMatch(source, /orcafortorn\.com[^'"\n]*key=/);
  assert.match(source, /Buy list/);
  assert.match(source, /Copy shares/);
  assert.match(source, /Buy list and budget split are paused until fresh prices arrive/);
  assert.match(source, /You already hold/);
  assert.match(source, /cashTag/);
  assert.match(source, /cashRetryDelayMs/);
  assert.match(source, /resolveSellTrigger/);
  assert.match(source, /fallingKnifeText/);
  assert.match(source, /maxlength', '1000'|maxLength = 1000/);
  assert.match(source, /slice\(0, 8000\)/);
  assert.match(source, /Jump to stock/);
  assert.match(source, /skipTornHistory/);
  assert.doesNotMatch(source, /state\.feed === 'orca' && state\.orcaHistAt/);
});

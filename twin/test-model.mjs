import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Core = require('../twin.user.js');

let passed = 0;
const queuedTests = [];
function test(name, fn) {
  queuedTests.push({ name, fn });
}

// 1. Calibration dataset accuracy check (calib_clean.json)
test('Calibration samples (calib_clean.json) match profit-model.md accuracy', () => {
  const calibPath = '/workspace/wanted-reward-research/profit/calib_clean.json';
  if (!fs.existsSync(calibPath)) {
    console.log('  -> skipped: calibration dataset not present in this repo');
    return;
  }
  const calib = JSON.parse(fs.readFileSync(calibPath, 'utf8'));
  assert.ok(calib.length >= 30, 'Expected >= 30 calibration samples');

  const absErrors = [];
  let inRange = 0;
  for (const s of calib) {
    const est = Core.estimateWarrant({
      cur: s.at,
      base: s.base,
      pre: s.pre,
      jailedTimestamp: s.jt,
      nowSec: s.T,
      skills: s.skills,
      version: s.version,
      domStatus: 'Okay',
    });
    assert.equal(est.status, 'ok');
    assert.ok(est.mid > 0);
    const err = Math.abs(est.mid - s.warrant) / s.warrant;
    absErrors.push(err);
    if (s.warrant >= est.low && s.warrant <= est.high) inRange++;
  }
  absErrors.sort((a, b) => a - b);
  const medianErr = absErrors[Math.floor(absErrors.length / 2)];
  const coverage = inRange / calib.length;
  console.log(`  -> n=${calib.length}, median abs error=${(medianErr * 100).toFixed(1)}%, range coverage=${inRange}/${calib.length} (${(coverage * 100).toFixed(1)}%)`);
  assert.ok(medianErr < 0.35, 'Median error should be under 35%');
  assert.ok(coverage >= 0.70, 'Range coverage should be >= 70%');
});

// 2. Ken's live snapshot (2133812) matches profit-model.md ($2.86M mid, $1.43M-$4.86M, 728 offenses)
test('Ken (2133812) live snapshot matches profit-model.md worked example', () => {
  const examplesPath = '/workspace/wanted-reward-research/profit/current_examples.json';
  if (!fs.existsSync(examplesPath)) {
    console.log('  -> skipped: live snapshot dataset not present in this repo');
    return;
  }
  const examples = JSON.parse(fs.readFileSync(examplesPath, 'utf8'));
  const ken = examples['2133812'];
  const jailedTs = Math.floor(new Date(ken.last_jail_snap + 'T00:00:00Z').getTime() / 1000);
  const nowSec = jailedTs + Math.round(ken.days_since * 86400);

  const est = Core.estimateWarrant({
    cur: ken.cur,
    base: ken.base,
    pre: ken.pre,
    jailedTimestamp: jailedTs,
    nowSec,
    skills: ken.skills,
    version: ken.version,
    domStatus: ken.status,
  });

  console.log(`  -> Ken: offenses=${est.totalOffenses}, mid=${Core.formatMoney(est.mid)}, range=${Core.formatMoney(est.low)}–${Core.formatMoney(est.high)}, tier=${est.tierLabel}`);
  assert.equal(est.totalOffenses, 728);
  assert.ok(Math.abs(est.mid - 2860000) < 30000, `Expected ~$2.86M, got ${est.mid}`);
  assert.equal(est.tier, 'high');
  assert.equal(est.tierLabel, 'HIGH VALUE');
});

// 3. Skill tiebreaker: Graffiti vs Arson (Vandalism)
test('Skill tiebreaker leaves Graffiti vandalism out of the warrant when Arson <= 5', () => {
  const base = { vandalism: 1000, theft: 0, counterfeiting: 0, fraud: 0, illicitservices: 0, cybercrime: 0, criminaloffenses: 1000 };
  const cur = { vandalism: 1300, theft: 0, counterfeiting: 0, fraud: 0, illicitservices: 0, cybercrime: 0, criminaloffenses: 1300 };
  const nowSec = 1798000000;
  const jailedTs = nowSec - 10 * 86400;

  const noSkill = Core.estimateWarrant({ cur, base, pre: base, jailedTimestamp: jailedTs, nowSec, skills: null, version: 'v2' });
  const graffiti = Core.estimateWarrant({ cur, base, pre: base, jailedTimestamp: jailedTs, nowSec, skills: { arson: 2, graffiti: 100 }, version: 'v2' });
  const missingArson = Core.estimateWarrant({ cur, base, pre: base, jailedTimestamp: jailedTs, nowSec, skills: { graffiti: 100 }, version: 'v2' });
  const arson = Core.estimateWarrant({ cur, base, pre: base, jailedTimestamp: jailedTs, nowSec, skills: { arson: 6, graffiti: 100 }, version: 'v2' });

  // 300 * 15875 * 0.2 = 952,500. Missing skills are not treated as graffiti.
  assert.equal(noSkill.mid, 952500);
  assert.equal(missingArson.mid, 952500);
  assert.equal(graffiti.mid, 0);
  assert.equal(graffiti.tier, 'low');
  assert.ok(graffiti.notes.some((n) => n.includes('Graffiti')));
  assert.equal(arson.mid, 952500);
  assert.equal(Core.VANDALISM_GRAFFITI_WEIGHT, 0);
});

// 4. Skill tiebreaker: Forgery vs Bootlegging (Counterfeiting)
test('Skill tiebreaker adjusts Counterfeiting for Forgery vs Bootlegging', () => {
  const base = { vandalism: 0, theft: 0, counterfeiting: 500, fraud: 0, illicitservices: 0, cybercrime: 0, criminaloffenses: 500 };
  const cur = { vandalism: 0, theft: 0, counterfeiting: 700, fraud: 0, illicitservices: 0, cybercrime: 0, criminaloffenses: 700 };
  const nowSec = 1798000000;
  const jailedTs = nowSec - 15 * 86400;

  const forgery = Core.estimateWarrant({ cur, base, pre: base, jailedTimestamp: jailedTs, nowSec, skills: { forgery: 86, bootlegging: 1 }, version: 'v2' });
  const bootleg = Core.estimateWarrant({ cur, base, pre: base, jailedTimestamp: jailedTs, nowSec, skills: { forgery: 1, bootlegging: 80 }, version: 'v2' });

  // 200 * 20000 * 0.2 = 800,000 vs 200 * 800 * 0.2 = 32,000
  assert.equal(forgery.mid, 800000);
  assert.equal(bootleg.mid, 32000);
  assert.ok(forgery.notes.some((n) => n.includes('Forgery')));
  assert.ok(bootleg.notes.some((n) => n.includes('Bootlegging')));
});

// 5. Skill tiebreaker: Fraud without Scamming
test('Skill tiebreaker lowers Fraud when Scamming <= 5', () => {
  const base = { vandalism: 0, theft: 0, counterfeiting: 0, fraud: 100, illicitservices: 0, cybercrime: 0, criminaloffenses: 100 };
  const cur = { vandalism: 0, theft: 0, counterfeiting: 0, fraud: 200, illicitservices: 0, cybercrime: 0, criminaloffenses: 200 };
  const nowSec = 1798000000;
  const jailedTs = nowSec - 10 * 86400;

  const scam = Core.estimateWarrant({ cur, base, pre: base, jailedTimestamp: jailedTs, nowSec, skills: { scamming: 80 }, version: 'v2' });
  const noScam = Core.estimateWarrant({ cur, base, pre: base, jailedTimestamp: jailedTs, nowSec, skills: { scamming: 3, hustling: 90 }, version: 'v2' });

  assert.equal(scam.mid, 947300);
  assert.equal(noScam.mid, 120000);
  assert.ok(noScam.notes.some((n) => n.includes('Fraud without Scamming')));
});

// 6. Crimes 1.0 handling (legacy unmodeled assertion replaced in v1.4.0)
test('Crimes 1.0 call-1 parse still reports hasV2 false', () => {
  const parsed = Core.parsePersonalStatsArray({
    personalstats: [{ name: 'jailed', value: 120, timestamp: 1797000000 }],
  });
  assert.equal(parsed.hasV2, false);
  const est = Core.estimateWarrant({
    cur: parsed.map,
    jailedTimestamp: parsed.timestamps.jailed,
    nowSec: 1797500000,
    hasV2: parsed.hasV2,
    domStatus: 'Okay',
  });
  assert.equal(est.version, 'v1');
  assert.equal(est.v1Prior, true);
  assert.equal(est.mid, Core.V1_PRIOR_MID);
});

// 7. Recently jailed (<2d), 0 offenses, In Jail RESET, and >90d caution
test('Edge cases: 0 offenses, <2d jail, Jail RESET, >90d streak caution', () => {
  const nowSec = 1798000000;
  const zero = Core.estimateWarrant({
    cur: { criminaloffenses: 100, theft: 100 },
    base: { criminaloffenses: 100, theft: 100 },
    pre: { criminaloffenses: 100, theft: 100 },
    jailedTimestamp: nowSec - 10 * 86400,
    nowSec,
    version: 'v2',
  });
  assert.equal(zero.mid, 0);
  assert.equal(zero.tier, 'low');

  const recent = Core.estimateWarrant({
    cur: { criminaloffenses: 500, cybercrime: 500 },
    base: { criminaloffenses: 400, cybercrime: 400 },
    pre: { criminaloffenses: 400, cybercrime: 400 },
    jailedTimestamp: nowSec - 1 * 86400, // 1 day ago
    nowSec,
    version: 'v2',
  });
  assert.equal(recent.tier, 'low', 'Jailed <2d ago should be NOT WORTH IT even if mid >= $100k');

  const inJail = Core.estimateWarrant({
    cur: { criminaloffenses: 1000, cybercrime: 1000 },
    base: { criminaloffenses: 500, cybercrime: 500 },
    jailedTimestamp: nowSec - 20 * 86400,
    nowSec,
    version: 'v2',
    domStatus: 'Jail',
  });
  assert.equal(inJail.tier, 'reset');
  assert.equal(inJail.tierLabel, 'RESET');

  const longStreak = Core.estimateWarrant({
    cur: { criminaloffenses: 2000, cybercrime: 2000 },
    base: { criminaloffenses: 1000, cybercrime: 1000 },
    jailedTimestamp: nowSec - 120 * 86400,
    nowSec,
    version: 'v2',
  });
  assert.equal(longStreak.tier, 'high');
  assert.equal(longStreak.longStreakCaution, true);
  assert.ok(longStreak.notes.some((n) => n.includes('>90d')));
});

// 8. Sorting & Filtering logic for UserList
test('UserList filterAndSortRows sorts and filters accurately', () => {
  const rows = [
    { id: '1', origIdx: 0, domStatus: 'Okay', estimate: { status: 'ok', tier: 'maybe', mid: 300000, daysSinceJail: 5, totalOffenses: 90 } },
    { id: '2', origIdx: 1, domStatus: 'Hospital', estimate: { status: 'ok', tier: 'high', mid: 3500000, daysSinceJail: 40, totalOffenses: 800 } },
    { id: '3', origIdx: 2, domStatus: 'Okay', estimate: { status: 'ok', tier: 'low', mid: 40000, daysSinceJail: 1, totalOffenses: 10 } },
    { id: '4', origIdx: 3, domStatus: 'Okay', estimate: { status: 'v1', tier: 'v1', mid: null, daysSinceJail: 20, totalOffenses: 0 } },
    { id: '5', origIdx: 4, domStatus: 'Okay', estimate: null },
    { id: '6', origIdx: 5, domStatus: 'Okay', estimate: { status: 'ok', tier: 'worth', mid: 1200000, daysSinceJail: 15, totalOffenses: 350 } },
  ];

  // Sort warrant desc
  const s1 = Core.filterAndSortRows(rows, { sortBy: 'warrant_desc' });
  assert.deepEqual(s1.visible.map((r) => r.id), ['2', '6', '1', '3', '4', '5']);

  // Restore original order
  const sOrig = Core.filterAndSortRows(rows, { sortBy: 'original' });
  assert.deepEqual(sOrig.visible.map((r) => r.id), ['1', '2', '3', '4', '5', '6']);

  // Filter: minWarrant >= 500k + Okay Only
  const sFilt = Core.filterAndSortRows(rows, { sortBy: 'warrant_desc', minWarrant: 500000, okayOnly: true });
  // v1.1.0: unscanned rows stay visible under a warrant filter (row 5)
  assert.deepEqual(sFilt.visible.map((r) => r.id), ['6', '5']);

  // Filter: hideNotWorthIt + hideV1
  const sHide = Core.filterAndSortRows(rows, { hideNotWorthIt: true, hideV1: true });
  assert.deepEqual(sHide.visible.map((r) => r.id), ['1', '2', '5', '6']);

  // Sort by days_desc
  const sDays = Core.filterAndSortRows(rows, { sortBy: 'days_desc' });
  assert.deepEqual(sDays.visible.slice(0, 4).map((r) => r.id), ['2', '6', '1', '3']);
});


// 9. Min–max warrant range filtering (dual slider)
test('Range filter: $500k–$1M, $750k–$2M, $0–Any and boundaries', () => {
  const mk = (id, mid, tier, domStatus) => ({ id, origIdx: Number(id), domStatus: domStatus || 'Okay', estimate: mid == null && tier == null ? null : { status: tier === 'v1' ? 'v1' : 'ok', tier: tier || 'maybe', mid } });
  const rows = [
    mk('0', 100000, 'maybe'),
    mk('1', 499999, 'maybe'),
    mk('2', 500000, 'worth'),
    mk('3', 750000, 'worth'),
    mk('4', 1000000, 'worth'),
    mk('5', 1000001, 'worth'),
    mk('6', 2000000, 'high'),
    mk('7', 2000001, 'high'),
    mk('8', 600000, 'reset', 'Jail'),
    mk('9', null, 'v1'),
    mk('10', null, null),        // unscanned
    mk('11', 900000, 'worth', 'Hospital'),
  ];
  const ids = (r) => r.visible.map((x) => x.id);

  const a = Core.filterAndSortRows(rows, { minWarrant: 500000, maxWarrant: 1000000 });
  assert.deepEqual(ids(a), ['2', '3', '4', '10', '11'], '$500k–$1M inclusive, unscanned kept, reset/v1 hidden');

  const b = Core.filterAndSortRows(rows, { minWarrant: 750000, maxWarrant: 2000000 });
  assert.deepEqual(ids(b), ['3', '4', '5', '6', '10', '11'], '$750k–$2M inclusive');

  const c = Core.filterAndSortRows(rows, { minWarrant: 0, maxWarrant: Infinity });
  assert.deepEqual(ids(c), rows.map((r) => r.id), '$0–Any shows everyone');
  const c2 = Core.filterAndSortRows(rows, {});
  assert.deepEqual(ids(c2), rows.map((r) => r.id), 'no range options = Any');

  const d = Core.filterAndSortRows(rows, { minWarrant: 750000, maxWarrant: Infinity });
  assert.deepEqual(ids(d), ['3', '4', '5', '6', '7', '10', '11'], '$750k+ with no upper cap');

  const e = Core.filterAndSortRows(rows, { minWarrant: 0, maxWarrant: 500000 });
  assert.deepEqual(ids(e), ['0', '1', '2', '10'], 'up to $500k');

  const f = Core.filterAndSortRows(rows, { minWarrant: 750000, maxWarrant: 750000 });
  assert.deepEqual(ids(f), ['3', '10'], 'single-stop range');

  const g = Core.filterAndSortRows(rows, { minWarrant: 500000, maxWarrant: 1000000, okayOnly: true });
  assert.deepEqual(ids(g), ['2', '3', '4', '10'], 'Okay Only still applies with range (hides Hospital row 11)');

  const h = Core.filterAndSortRows(rows, { minWarrant: 750000, maxWarrant: 2000000, sortBy: 'warrant_desc' });
  assert.deepEqual(ids(h), ['6', '5', '4', '11', '3', '10'], 'range + sort high to low');
});

// 10. Slider scale, labels and thumb clamping
test('Slider scale includes $500k, $750k, $1M, $2M and labels read correctly', () => {
  const S = Core.WARRANT_SCALE;
  assert.equal(S.length, 17);
  assert.equal(S[0], 0);
  assert.equal(S[S.length - 1], Infinity);
  for (const v of [500000, 750000, 1000000, 2000000]) assert.ok(S.includes(v), 'scale has ' + v);
  for (let i = 1; i < S.length; i++) assert.ok(S[i] > S[i - 1], 'scale strictly increasing');

  const idx = (v) => S.indexOf(v);
  const r1 = Core.normalizeRangeIndices(idx(500000), idx(1000000));
  assert.equal(r1.minWarrant, 500000); assert.equal(r1.maxWarrant, 1000000);
  assert.equal(Core.formatRangeLabel(r1.minWarrant, r1.maxWarrant), 'Warrant: $500k – $1M');
  const r2 = Core.normalizeRangeIndices(idx(750000), idx(2000000));
  assert.equal(Core.formatRangeLabel(r2.minWarrant, r2.maxWarrant), 'Warrant: $750k – $2M');
  assert.equal(Core.formatRangeLabel(0, Infinity), 'Warrant: Any');
  assert.equal(Core.formatRangeLabel(750000, Infinity), 'Warrant: $750k+');
  assert.equal(Core.formatRangeLabel(0, 500000), 'Warrant: up to $500k');
  assert.equal(Core.formatScaleValue(1500000), '$1.5M');
  assert.equal(Core.formatScaleValue(7500000), '$7.5M');

  const crossed = Core.normalizeRangeIndices(12, 4);
  assert.equal(crossed.loIdx, 4); assert.equal(crossed.hiIdx, 12);
  const oob = Core.normalizeRangeIndices(-3, 99);
  assert.equal(oob.loIdx, 0); assert.equal(oob.hiIdx, S.length - 1);
});


// ---------- TWIN v1.2.0 ----------
test('Angler version is 1.9.5', () => {
  assert.equal(Core.VERSION, '1.9.5');
});
test('mergeSettings defaults autoScan on and keeps an explicit off', () => {
  assert.equal(Core.mergeSettings(null).autoScan, true);
  assert.equal(Core.mergeSettings({}).autoScan, true);
  assert.equal(Core.mergeSettings({ autoScan: false }).autoScan, false);
});
test('mergeSettings defaults hideTraveling on and keeps an explicit off', () => {
  assert.equal(Core.mergeSettings(null).hideTraveling, true);
  assert.equal(Core.mergeSettings({}).hideTraveling, true);
  assert.equal(Core.mergeSettings({ hideTraveling: false }).hideTraveling, false);
});
test('mergeSettings defaults minDaysSinceJail to any and rejects unknown values', () => {
  assert.equal(Core.mergeSettings(null).minDaysSinceJail, 'any');
  assert.equal(Core.mergeSettings({}).minDaysSinceJail, 'any');
  assert.equal(Core.mergeSettings({ minDaysSinceJail: '30' }).minDaysSinceJail, '30');
  assert.equal(Core.mergeSettings({ minDaysSinceJail: 'never' }).minDaysSinceJail, 'never');
  assert.equal(Core.mergeSettings({ minDaysSinceJail: 'nope' }).minDaysSinceJail, 'any');
});

// 11. Pre-filter: skip non-Okay rows before API calls when Okay Only is on
test('Pre-filter skips non-Okay rows before API calls (Okay Only) and always skips Jail/Federal', () => {
  const statuses = ['Okay', 'Hospital', 'Abroad', 'Jail', 'Federal', 'Okay', 'Fallen'];
  const plan = (okayOnly, hideTraveling) => {
    const scan = [];
    let skippedNonOkay = 0;
    let skippedTraveling = 0;
    let skippedJail = 0;
    statuses.forEach((st, i) => {
      const d = Core.scanSkipDecision(st, okayOnly, hideTraveling);
      if (d.skip) {
        if (d.markReset) skippedJail++;
        else if (d.reason === 'traveling') skippedTraveling++;
        else skippedNonOkay++;
      } else scan.push(i);
    });
    return { scan, skippedNonOkay, skippedTraveling, skippedJail };
  };
  const on = plan(true, true);
  assert.deepEqual(on.scan, [0, 5], 'only Okay rows reach the API when Okay Only is on');
  assert.equal(on.skippedNonOkay, 2);
  assert.equal(on.skippedTraveling, 1);
  assert.equal(on.skippedJail, 2);

  const off = plan(false, false);
  assert.deepEqual(off.scan, [0, 1, 2, 5, 6], 'Hospital/Abroad/Fallen are scanned when Okay Only and Hide Traveling are off');
  assert.equal(off.skippedNonOkay, 0);
  assert.equal(off.skippedTraveling, 0);
  assert.equal(off.skippedJail, 2, 'Jail/Federal always skipped at 0 calls');

  assert.deepEqual(Core.scanSkipDecision(undefined, true, false), { skip: false, reason: '', markReset: false });
});

test('Hide Traveling skips and hides Traveling/Abroad at 0 calls even when Okay Only is off', () => {
  assert.equal(Core.classifyTravelFromIcon('icon71_abc', '', ''), 'Traveling');
  assert.equal(Core.classifyTravelHint('Traveling'), 'Traveling');
  assert.equal(Core.classifyTravelHint('Returning to Torn'), 'Traveling');
  assert.equal(Core.classifyTravelHint('In flight'), 'Traveling');
  assert.equal(Core.classifyTravelHint('Abroad'), 'Abroad');
  assert.equal(Core.classifyTravelHint('In Mexico'), 'Abroad');
  assert.equal(Core.classifyTravelHint('Okay'), null);
  assert.equal(Core.isTravelingOrAbroad('Traveling'), true);
  assert.equal(Core.isTravelingOrAbroad('Abroad'), true);
  assert.equal(Core.isTravelingOrAbroad('Hospital'), false);

  const statuses = ['Okay', 'Traveling', 'Abroad', 'Hospital', 'Jail'];
  const scanWhen = (okayOnly, hideTraveling) => {
    const scan = [];
    statuses.forEach((st, i) => {
      const d = Core.scanSkipDecision(st, okayOnly, hideTraveling);
      if (!d.skip) scan.push(i);
      else assert.equal(d.markReset, st === 'Jail');
    });
    return scan;
  };

  assert.deepEqual(Core.scanSkipDecision('Traveling', false, true), { skip: true, reason: 'traveling', markReset: false });
  assert.deepEqual(Core.scanSkipDecision('Abroad', false, true), { skip: true, reason: 'traveling', markReset: false });
  assert.deepEqual(scanWhen(false, true), [0, 3], 'Traveling/Abroad skipped at 0 calls when Hide Traveling is on');
  assert.deepEqual(scanWhen(true, false), [0], 'Okay Only still skips Traveling/Abroad at 0 calls');
  assert.deepEqual(scanWhen(false, false), [0, 1, 2, 3], 'Traveling/Abroad are scanned only when both filters are off');

  const rows = [
    { id: '1', origIdx: 0, domStatus: 'Okay', estimate: { status: 'ok', tier: 'worth', mid: 800000 } },
    { id: '2', origIdx: 1, domStatus: 'Traveling', estimate: { status: 'ok', tier: 'worth', mid: 900000 } },
    { id: '3', origIdx: 2, domStatus: 'Abroad', estimate: null },
    { id: '4', origIdx: 3, domStatus: 'Hospital', estimate: { status: 'ok', tier: 'maybe', mid: 200000 } },
  ];
  const ids = (r) => r.visible.map((x) => x.id);

  const hidden = Core.filterAndSortRows(rows, { hideTraveling: true, okayOnly: false });
  assert.deepEqual(ids(hidden), ['1', '4'], 'Hide Traveling hides Traveling and Abroad even if Okay Only is off');
  assert.deepEqual(hidden.hidden.map((x) => x.id).sort(), ['2', '3']);

  const shown = Core.filterAndSortRows(rows, { hideTraveling: false, okayOnly: false });
  assert.deepEqual(ids(shown), ['1', '2', '3', '4'], 'Traveling and Abroad stay visible when both filters are off');

  const okay = Core.filterAndSortRows(rows, { hideTraveling: false, okayOnly: true });
  assert.deepEqual(ids(okay), ['1'], 'Okay Only still hides Traveling and Abroad');

  const diag = JSON.parse(Core.formatDiagnosticsJson({ settings: { hideTraveling: true, okayOnly: false } }));
  assert.equal(diag.settings.hideTraveling, true);
  const diagOff = JSON.parse(Core.formatDiagnosticsJson({ settings: { hideTraveling: false } }));
  assert.equal(diagOff.settings.hideTraveling, false);
  const diagDefault = JSON.parse(Core.formatDiagnosticsJson({ settings: {} }));
  assert.equal(diagDefault.settings.hideTraveling, true);
});

test('minDaysSinceJail filters scanned players and keeps unscanned rows visible', () => {
  const mk = (id, days, extra) => Object.assign({
    id,
    origIdx: Number(id),
    domStatus: 'Okay',
    estimate: days === 'unscanned' ? null : {
      status: 'ok',
      tier: extra && extra.tier ? extra.tier : 'worth',
      mid: extra && extra.mid != null ? extra.mid : 800000,
      daysSinceJail: days,
      lastJailDate: extra && extra.lastJailDate !== undefined ? extra.lastJailDate : (days == null ? null : '2026-01-01'),
    },
  }, extra && extra.domStatus ? { domStatus: extra.domStatus } : {});

  const rows = [
    mk('1', 1),
    mk('2', 2),
    mk('3', 7),
    mk('4', 30),
    mk('5', 90),
    mk('6', 120),
    mk('7', null, { lastJailDate: null }),
    mk('8', 0, { tier: 'reset', mid: 0, lastJailDate: '2026-12-22', domStatus: 'Jail' }),
    mk('9', 'unscanned'),
  ];
  const ids = (opts) => Core.filterAndSortRows(rows, Object.assign({ hideTraveling: false, okayOnly: false }, opts)).visible.map((r) => r.id);

  assert.deepEqual(ids({ minDaysSinceJail: 'any' }), ['1', '2', '3', '4', '5', '6', '7', '8', '9']);
  assert.deepEqual(ids({ minDaysSinceJail: '2' }), ['2', '3', '4', '5', '6', '7', '9']);
  assert.deepEqual(ids({ minDaysSinceJail: '7' }), ['3', '4', '5', '6', '7', '9']);
  assert.deepEqual(ids({ minDaysSinceJail: '30' }), ['4', '5', '6', '7', '9']);
  assert.deepEqual(ids({ minDaysSinceJail: '90' }), ['5', '6', '7', '9']);
  assert.deepEqual(ids({ minDaysSinceJail: 'never' }), ['7', '9']);

  assert.equal(Core.passesMinDaysSinceJail(rows[6], '90'), true, 'never-jailed pass day minimums');
  assert.equal(Core.passesMinDaysSinceJail(rows[7], '2'), false, 'currently jailed fail day minimums');
  assert.equal(Core.passesMinDaysSinceJail(rows[8], 'never'), true, 'unscanned stay visible');
  assert.equal(Core.countActiveUserListFilters({ hideTraveling: true, hideRecentArrests: false, hideInactive30d: false, hideUnder85Crimes7d: false }), 1);
  assert.equal(Core.countActiveUserListFilters({ hideTraveling: true, hideRecentArrests: false, hideInactive30d: false, hideUnder85Crimes7d: false, okayOnly: true, minDaysSinceJail: '7' }), 3);
  assert.equal(Core.countActiveUserListFilters({ hideTraveling: false, hideRecentArrests: true, hideInactive30d: false, hideUnder85Crimes7d: false }), 1);
  assert.equal(Core.countActiveUserListFilters({ hideTraveling: false, hideRecentArrests: false, hideInactive30d: true, hideUnder85Crimes7d: false }), 1);
  assert.equal(Core.countActiveUserListFilters({ hideTraveling: false, hideRecentArrests: false, hideInactive30d: false, hideUnder85Crimes7d: true }), 1);

  const diag = JSON.parse(Core.formatDiagnosticsJson({ settings: { minDaysSinceJail: '14' } }));
  assert.equal(diag.settings.minDaysSinceJail, '14');
  const diagDefault = JSON.parse(Core.formatDiagnosticsJson({ settings: {} }));
  assert.equal(diagDefault.settings.minDaysSinceJail, 'any');
});

// 12. Auto-Deep-Check trigger logic
test('Auto-Deep-Check triggers for in-range hits (Any: mid >= $100k) only', () => {
  const fast = (mid, tier) => ({ status: tier === 'v1' ? 'v1' : 'ok', tier: tier || 'maybe', mid, hasSkills: false, hasPre: false });
  const any = { enabled: true, minWarrant: 0, maxWarrant: Infinity };
  assert.equal(Core.shouldAutoDeepCheck(fast(150000), any), true);
  assert.equal(Core.shouldAutoDeepCheck(fast(100000), any), true, '$100k boundary included');
  assert.equal(Core.shouldAutoDeepCheck(fast(99999), any), false);

  const band = { enabled: true, minWarrant: 500000, maxWarrant: 1000000 };
  assert.equal(Core.shouldAutoDeepCheck(fast(600000), band), true);
  assert.equal(Core.shouldAutoDeepCheck(fast(500000), band), true);
  assert.equal(Core.shouldAutoDeepCheck(fast(1000000), band), true);
  assert.equal(Core.shouldAutoDeepCheck(fast(499999), band), false);
  assert.equal(Core.shouldAutoDeepCheck(fast(1000001), band), false, 'above max is out of range');
  assert.equal(Core.shouldAutoDeepCheck(fast(300000), band), false);

  const openTop = { enabled: true, minWarrant: 750000, maxWarrant: Infinity };
  assert.equal(Core.shouldAutoDeepCheck(fast(5000000), openTop), true);
  assert.equal(Core.shouldAutoDeepCheck(fast(700000), openTop), false);

  const capOnly = { enabled: true, minWarrant: 0, maxWarrant: 500000 };
  assert.equal(Core.shouldAutoDeepCheck(fast(400000), capOnly), true);
  assert.equal(Core.shouldAutoDeepCheck(fast(600000), capOnly), false);

  assert.equal(Core.shouldAutoDeepCheck(fast(600000), Object.assign({}, band, { enabled: false })), false, 'toggle off');
  assert.equal(Core.shouldAutoDeepCheck(fast(null, 'v1'), any), false, 'Crimes 1.0');
  assert.equal(Core.shouldAutoDeepCheck({ status: 'ok', version: 'v1', v1Prior: true, tier: 'high', mid: Core.V1_PRIOR_MID, hasSkills: false, hasPre: false }, any), false, 'Crimes 1.0 prior is never auto-deep-checked');
  assert.equal(Core.shouldAutoDeepCheck(fast(900000, 'reset'), any), false, 'Jail/Federal reset');
  assert.equal(Core.shouldAutoDeepCheck(null, any), false, 'unscanned');
  assert.equal(Core.shouldAutoDeepCheck(Object.assign(fast(600000), { hasSkills: true, hasPre: true }), band), false, 'already deep');
  assert.equal(Core.shouldAutoDeepCheck(Object.assign(fast(0), { fastSkipped: true }), any), false, 'fast-skipped recent jail');
});

test('Skill tiebreaker can drop an auto-deep-checked hit out of the slider range', () => {
  const nowSec = 1798000000;
  const base = { vandalism: 1000, theft: 0, counterfeiting: 0, fraud: 0, illicitservices: 0, cybercrime: 0, criminaloffenses: 1000 };
  const cur = { vandalism: 1300, theft: 0, counterfeiting: 0, fraud: 0, illicitservices: 0, cybercrime: 0, criminaloffenses: 1300 };
  const jailedTs = nowSec - 10 * 86400;
  const fastEst = Core.estimateWarrant({ cur, base, pre: null, jailedTimestamp: jailedTs, nowSec, skills: null, version: 'v2' });
  const band = { minWarrant: 500000, maxWarrant: 1000000 };
  assert.equal(Core.shouldAutoDeepCheck(fastEst, Object.assign({ enabled: true }, band)), true);
  const deepEst = Core.estimateWarrant({ cur, base, pre: base, jailedTimestamp: jailedTs, nowSec, skills: { arson: 2, graffiti: 90 }, version: 'v2' });
  assert.equal(deepEst.mid, 0, 'Graffiti-only vandalism is left out of the warrant');
  assert.ok(deepEst.mid < 500000, 'Graffiti-only vandalism drops below $500k');
  const rows = [{ id: '1', origIdx: 0, domStatus: 'Okay', estimate: deepEst }];
  assert.deepEqual(Core.filterAndSortRows(rows, band).visible.map((r) => r.id), [], 'row drops out of range after deep check');
});

// 13. Saved Targets
test('Saved Targets: add, dedupe, update, remove, sort, persistence round-trip', () => {
  const est = (mid, tier) => ({ tier: tier || 'worth', tierLabel: 'WORTH IT', mid, low: mid * 0.5, high: mid * 1.7, daysSinceJail: 12, totalOffenses: 300, status: 'ok' });
  let list = [];
  list = Core.addSavedTarget(list, Core.savedTargetFromEstimate('101', 'Alpha', est(600000), 'Okay', 1000));
  list = Core.addSavedTarget(list, Core.savedTargetFromEstimate('102', 'Bravo', est(2500000, 'high'), 'Okay', 2000));
  list = Core.addSavedTarget(list, Core.savedTargetFromEstimate('103', 'Charlie', est(900000), 'Hospital', 3000));
  assert.deepEqual(list.map((t) => t.id), ['102', '103', '101'], 'sorted by mid high -> low');

  // dedupe: saving Alpha again updates it instead of duplicating
  list = Core.addSavedTarget(list, Core.savedTargetFromEstimate('101', 'Alpha', est(3000000, 'high'), 'Okay', 4000));
  assert.equal(list.length, 3);
  assert.equal(list[0].id, '101');
  assert.equal(list[0].mid, 3000000);

  assert.equal(Core.isSavedTarget(list, 102), true);
  assert.equal(Core.isSavedTarget(list, '999'), false);

  // refresh keeps savedAt
  list = Core.refreshSavedTarget(list, '103', est(1200000), 'Okay');
  const charlie = list.find((t) => t.id === '103');
  assert.equal(charlie.savedAt, 3000);
  assert.equal(charlie.mid, 1200000);

  list = Core.removeSavedTarget(list, '102');
  assert.deepEqual(list.map((t) => t.id).sort(), ['101', '103']);

  // persistence round-trip (what GM storage / localStorage would hold)
  const stored = JSON.parse(JSON.stringify(list));
  const reloaded = Core.normalizeSavedTargets(stored);
  assert.deepEqual(reloaded, list);

  // corrupt / duplicate stored data is cleaned
  const dirty = Core.normalizeSavedTargets([{ id: '7', mid: 1, savedAt: 1 }, { id: '7', mid: 5, savedAt: 2 }, { id: 'abc' }, null, { mid: 3 }, { id: '8', name: '  X   Y ' }]);
  assert.equal(dirty.length, 2);
  assert.equal(dirty.find((t) => t.id === '7').mid, 5);
  assert.equal(dirty.find((t) => t.id === '8').name, 'X Y');
  assert.deepEqual(Core.normalizeSavedTargets(null), []);
});

test('Saved-target Attack links use Torn page.php', () => {
  const src = fs.readFileSync(new URL('../twin.user.js', import.meta.url), 'utf8');
  assert.match(src, /class="twin-saved-attack" href="\/page\.php\?sid=attack&amp;user2ID='/);
  assert.equal(src.includes('/loader.php?sid=attack'), false);
});

// ---------- TWIN v1.3.0 ----------
test('Rate-limit code 5 retry stays in the same task and respects abort', async () => {
  let queueBusy = false;
  let nestedEnqueue = false;
  async function fakeEnqueue(fn) {
    if (queueBusy) {
      nestedEnqueue = true;
      throw new Error('deadlock: retried onto the same queue');
    }
    queueBusy = true;
    try { return await fn(); } finally { queueBusy = false; }
  }

  let calls = 0;
  const data = await fakeEnqueue(() => Core.retryTornRequest({
    sleep: async () => {},
    request: async () => {
      calls++;
      if (calls < 3) return { error: { code: 5, error: 'Too many requests' } };
      return { ok: true };
    },
  }));
  assert.equal(nestedEnqueue, false);
  assert.equal(calls, 3);
  assert.equal(data.ok, true);

  let aborted = false;
  await assert.rejects(
    () => Core.retryTornRequest({
      sleep: async () => { aborted = true; },
      shouldAbort: () => aborted,
      request: async () => ({ error: { code: 5, error: 'Too many requests' } }),
    }),
    (err) => err && err.code === 'ABORTED'
  );
});

test('Cached player later detected as Jailed flips to RESET', () => {
  const nowSec = 1798000000;
  const raw = {
    cur: { vandalism: 1300, theft: 0, counterfeiting: 0, fraud: 0, illicitservices: 0, cybercrime: 0, criminaloffenses: 1300 },
    base: { vandalism: 1000, theft: 0, counterfeiting: 0, fraud: 0, illicitservices: 0, cybercrime: 0, criminaloffenses: 1000 },
    pre: { vandalism: 1000, theft: 0, counterfeiting: 0, fraud: 0, illicitservices: 0, cybercrime: 0, criminaloffenses: 1000 },
    jailedTimestamp: nowSec - 10 * 86400,
    nowSec,
    skills: { arson: 40 },
    version: 'v2',
    hasV2: true,
  };
  const okay = Core.estimateFromRaw(raw, 'Okay', nowSec);
  assert.equal(okay.tier, 'worth');
  const jailed = Core.estimateFromRaw(raw, 'Jail', nowSec);
  assert.equal(jailed.tier, 'reset');
  assert.equal(jailed.tierLabel, 'RESET');
});

test('Stop/abort halts mid-scan and while Auto-Deep-Check runs', async () => {
  let stop = false;
  const seen = [];
  const scan = Core.runAbortableLoop(['a', 'b', 'c', 'd'], async (id) => {
    seen.push(id);
    if (id === 'b') stop = true;
    return id;
  }, { stopRequested: () => stop, paused: () => false, sleep: async () => {} });
  const scanRes = await scan;
  assert.deepEqual(seen, ['a', 'b']);
  assert.equal(scanRes.stopped, true);

  stop = false;
  const deepSeen = [];
  const deep = Core.runAbortableLoop(['x', 'y', 'z'], async (id) => {
    deepSeen.push(id);
    if (id === 'x') stop = true;
    return id;
  }, { stopRequested: () => stop, paused: () => false, sleep: async () => {} });
  const deepRes = await deep;
  assert.deepEqual(deepSeen, ['x']);
  assert.equal(deepRes.stopped, true);

  assert.deepEqual(Core.scanButtonsEnabled({ scanning: false, deepRunning: true }), { pause: true, stop: true, scan: true });
  assert.deepEqual(Core.scanButtonsEnabled({ scanning: true, deepRunning: false }), { pause: true, stop: true, scan: false });
});

test('Stale daysSinceJail recomputes against current now', () => {
  const jailedTs = 1798000000 - 5 * 86400;
  const cachedNow = 1798000000;
  const laterNow = cachedNow + 2 * 86400;
  const raw = {
    cur: { cybercrime: 200, criminaloffenses: 200 },
    base: { cybercrime: 100, criminaloffenses: 100 },
    pre: { cybercrime: 100, criminaloffenses: 100 },
    jailedTimestamp: jailedTs,
    nowSec: cachedNow,
    version: 'v2',
    hasV2: true,
  };
  const stale = Core.estimateWarrant(Object.assign({}, raw, { domStatus: 'Okay' }));
  const fresh = Core.estimateFromRaw(raw, 'Okay', laterNow);
  assert.ok(Math.abs(stale.daysSinceJail - 5) < 0.01);
  assert.ok(Math.abs(fresh.daysSinceJail - 7) < 0.01);
  assert.equal(Core.daysSinceJailNow(jailedTs, laterNow), fresh.daysSinceJail);
});

test('Fast Scan does not overwrite a Deep Check cache entry', () => {
  const deep = { ts: 2, hasPre: true, hasSkills: true, raw: { skills: { arson: 40 } } };
  const fast = { ts: 3, hasPre: false, hasSkills: false, raw: { skills: null } };
  const kept = Core.mergeCacheEntry(deep, fast);
  assert.equal(kept.hasSkills, true);
  assert.equal(kept.raw.skills.arson, 40);
  const upgraded = Core.mergeCacheEntry(fast, deep);
  assert.equal(upgraded.hasSkills, true);
});

test('Moving the slider only filters rows and does not auto-deep hidden hits', () => {
  const hit = {
    id: '1', origIdx: 0, domStatus: 'Okay',
    estimate: { status: 'ok', tier: 'worth', mid: 600000, hasSkills: false, hasPre: false },
  };
  const hiddenByOkay = {
    id: '2', origIdx: 1, domStatus: 'Hospital',
    estimate: { status: 'ok', tier: 'worth', mid: 800000, hasSkills: false, hasPre: false },
  };
  const band = { minWarrant: 500000, maxWarrant: 1000000, okayOnly: true, hideNotWorthIt: false, hideV1: false };
  assert.equal(Core.shouldAutoDeepCheck(hit.estimate, { enabled: true, minWarrant: 500000, maxWarrant: 1000000 }), true);
  assert.equal(Core.shouldAutoDeepCheckRow(hit, { enabled: true, minWarrant: 0, maxWarrant: Infinity, filterOpts: { minWarrant: 0, maxWarrant: Infinity } }), true);
  assert.equal(Core.shouldAutoDeepCheckRow(hit, { enabled: true, minWarrant: 750000, maxWarrant: 2000000, filterOpts: { minWarrant: 750000, maxWarrant: 2000000 } }), false);
  assert.equal(Core.rowPassesFilters(hiddenByOkay, band), false);
  assert.equal(Core.shouldAutoDeepCheckRow(hiddenByOkay, { enabled: true, minWarrant: 500000, maxWarrant: 1000000, filterOpts: band }), false);
  const filtered = Core.filterAndSortRows([hit, hiddenByOkay], band);
  assert.deepEqual(filtered.visible.map((r) => r.id), ['1']);
});

test('Cross-tab rolling-minute limiter math and minimal-move DOM sort', () => {
  const now = 1_000_000;
  const stamps = [now - 59000, now - 30000, now - 1000];
  const under = Core.rollingWindowState(stamps, now, 5, 60000);
  assert.equal(under.allowed, true);
  assert.equal(under.count, 3);
  const full = Core.rollingWindowState(stamps, now, 3, 60000);
  assert.equal(full.allowed, false);
  assert.equal(full.waitMs, 1000);
  const aged = Core.rollingWindowState([now - 60001, now - 10], now, 2, 60000);
  assert.equal(aged.count, 1);
  assert.equal(aged.allowed, true);

  const moves = Core.minimalMovePlan(['a', 'b', 'c', 'd'], ['a', 'c', 'b', 'd']);
  assert.deepEqual(moves.map((m) => m.id), ['c']);
  assert.deepEqual(Core.minimalMovePlan(['a', 'b', 'c'], ['a', 'b', 'c']), []);
  assert.deepEqual(Core.minimalMovePlan(['d', 'c', 'b', 'a'], ['a', 'b', 'c', 'd']).map((m) => m.id), ['a', 'b', 'c']);
});

// ---------- TWIN v1.4.0: Crimes 1.0 ----------
test('v1 RESET when DOM status is Jail or Federal', () => {
  const nowSec = 1798000000;
  const jailedTs = nowSec - 20 * 86400;
  const jail = Core.estimateWarrant({
    cur: { jailed: 12 },
    jailedTimestamp: jailedTs,
    nowSec,
    hasV2: false,
    version: 'v1',
    domStatus: 'Jail',
  });
  assert.equal(jail.version, 'v1');
  assert.equal(jail.tier, 'reset');
  assert.equal(jail.tierLabel, 'RESET');
  assert.equal(jail.mid, 0);
  assert.equal(jail.low, 0);
  assert.equal(jail.high, 0);

  const fed = Core.estimateWarrant({
    cur: { jailed: 12 },
    jailedTimestamp: jailedTs,
    nowSec,
    hasV2: false,
    domStatus: 'Federal',
  });
  assert.equal(fed.tier, 'reset');
  assert.equal(fed.mid, 0);
});

test('v1 recent jail (<2d) is RECENT JAIL with mid 0', () => {
  const nowSec = 1798000000;
  const est = Core.estimateWarrant({
    cur: { jailed: 4 },
    jailedTimestamp: nowSec - 1 * 86400,
    nowSec,
    hasV2: false,
    version: 'v1',
    domStatus: 'Okay',
  });
  assert.equal(est.version, 'v1');
  assert.equal(est.tier, 'low');
  assert.equal(est.tierLabel, 'RECENT JAIL');
  assert.equal(est.mid, 0);
  assert.ok(est.daysSinceJail < Core.V1_MIN_DAYS);
});

test('v1 prior values, range, High value tier, and C1.0 note', () => {
  const nowSec = 1798000000;
  const est = Core.estimateWarrant({
    cur: { jailed: 40 },
    jailedTimestamp: nowSec - 12 * 86400,
    nowSec,
    hasV2: false,
    version: 'v1',
    domStatus: 'Okay',
  });
  assert.equal(est.version, 'v1');
  assert.equal(est.v1Prior, true);
  assert.equal(est.mid, 2342926);
  assert.equal(est.low, 1569760);
  assert.equal(est.high, 4053268);
  assert.equal(est.low, Math.round(est.mid * 0.67));
  assert.equal(est.tier, 'high');
  assert.equal(est.tierLabel, 'HIGH VALUE');
  assert.ok(est.notes.some((n) => n.includes('Low confidence') && n.includes('Most Wanted')));
  assert.equal(Core.v1PriorRange().mid, 2342926);
});

test('v1 cache re-estimate uses live now and live Jail status with no extra fields required', () => {
  const jailedTs = 1798000000 - 5 * 86400;
  const cachedNow = 1798000000;
  const laterNow = cachedNow + 3 * 86400;
  const raw = {
    cur: { jailed: 9 },
    base: null,
    pre: null,
    jailedTimestamp: jailedTs,
    nowSec: cachedNow,
    version: 'v1',
    hasV2: false,
    v1Crimes: null,
  };
  const stale = Core.estimateWarrant(Object.assign({}, raw, { domStatus: 'Okay' }));
  const fresh = Core.estimateFromRaw(raw, 'Okay', laterNow);
  assert.ok(Math.abs(stale.daysSinceJail - 5) < 0.01);
  assert.ok(Math.abs(fresh.daysSinceJail - 8) < 0.01);
  assert.equal(fresh.mid, Core.V1_PRIOR_MID);
  const jailed = Core.estimateFromRaw(raw, 'Jail', laterNow);
  assert.equal(jailed.tier, 'reset');
  assert.equal(jailed.mid, 0);
});

test('v1 rows with a mid take part in warrant slider and warrant sort; Hide Crimes 1.0 still works', () => {
  const v1 = Core.estimateWarrant({
    cur: { jailed: 8 },
    jailedTimestamp: 1798000000 - 10 * 86400,
    nowSec: 1798000000,
    hasV2: false,
    version: 'v1',
    domStatus: 'Okay',
  });
  const rows = [
    { id: '1', origIdx: 0, domStatus: 'Okay', estimate: { status: 'ok', version: 'v2', tier: 'maybe', mid: 300000, daysSinceJail: 5, totalOffenses: 90 } },
    { id: '2', origIdx: 1, domStatus: 'Okay', estimate: v1 },
    { id: '3', origIdx: 2, domStatus: 'Okay', estimate: { status: 'ok', version: 'v2', tier: 'worth', mid: 1200000, daysSinceJail: 15, totalOffenses: 350 } },
    { id: '4', origIdx: 3, domStatus: 'Okay', estimate: null },
  ];
  const sorted = Core.filterAndSortRows(rows, { sortBy: 'warrant_desc' });
  assert.deepEqual(sorted.visible.map((r) => r.id), ['2', '3', '1', '4']);

  const band = Core.filterAndSortRows(rows, { minWarrant: 2000000, maxWarrant: 3000000 });
  assert.deepEqual(band.visible.map((r) => r.id), ['2', '4'], 'v1 prior mid sits in $2M–$3M; unscanned stays');

  const hidden = Core.filterAndSortRows(rows, { hideV1: true, sortBy: 'warrant_desc' });
  assert.deepEqual(hidden.visible.map((r) => r.id), ['3', '1', '4']);

  const hideLow = Core.filterAndSortRows([
    { id: 'r', origIdx: 0, domStatus: 'Okay', estimate: Core.estimateWarrant({ cur: { jailed: 1 }, jailedTimestamp: 1798000000 - 86400, nowSec: 1798000000, hasV2: false, version: 'v1', domStatus: 'Okay' }) },
    { id: 'p', origIdx: 1, domStatus: 'Okay', estimate: v1 },
  ], { hideNotWorthIt: true });
  assert.deepEqual(hideLow.visible.map((r) => r.id), ['p']);
});

test('parseCrimesCat reads Crimes 1.0 lifetime category totals', () => {
  const parsed = Core.parseCrimesCat({
    personalstats: {
      crimes: {
        total: 7018,
        sell_illegal_goods: 810,
        theft: 5352,
        auto_theft: 12,
        drug_deals: 40,
        computer: 501,
        fraud: 93,
        murder: 7,
        other: 243,
        organized_crimes: 18,
        version: 'v1',
      },
    },
  });
  assert.equal(parsed.version, 'v1');
  assert.equal(parsed.skills, null);
  assert.equal(parsed.organizedCrimes, 18);
  assert.equal(parsed.v1Crimes.total, 7018);
  assert.equal(parsed.v1Crimes.sell_illegal_goods, 810);
  assert.equal(parsed.v1Crimes.theft, 5352);
  assert.equal(parsed.v1Crimes.auto_theft, 12);
  assert.equal(parsed.v1Crimes.drug_deals, 40);
  assert.equal(parsed.v1Crimes.computer, 501);
  assert.equal(parsed.v1Crimes.fraud, 93);
  assert.equal(parsed.v1Crimes.murder, 7);
  assert.equal(parsed.v1Crimes.other, 243);
  assert.equal(parsed.v1Crimes.organized_crimes, 18);

  const v2 = Core.parseCrimesCat({
    personalstats: {
      crimes: {
        version: 'v2',
        skills: { arson: 40 },
        offenses: { organized_crimes: 3, vandalism: 10 },
      },
    },
  });
  assert.equal(v2.version, 'v2');
  assert.equal(v2.skills.arson, 40);
  assert.equal(v2.organizedCrimes, 3);
  assert.equal(v2.v1Crimes, null);

  const withBreakdown = Core.estimateWarrant({
    cur: { jailed: 8 },
    jailedTimestamp: 1798000000 - 10 * 86400,
    nowSec: 1798000000,
    hasV2: false,
    version: 'v1',
    v1Crimes: parsed.v1Crimes,
    organizedCrimes: parsed.organizedCrimes,
    domStatus: 'Okay',
  });
  assert.equal(withBreakdown.totalOffenses, 7018);
  assert.equal(withBreakdown.v1Crimes.computer, 501);
  assert.equal(withBreakdown.mid, Core.V1_PRIOR_MID, 'lifetime crimes do not change the C1.0 prior');
});

test('Crimes 1.0 zero lifetime crimes is $0, missing records keep the prior, and old caches must reload the total', () => {
  const nowSec = 1798000000;
  const base = {
    cur: { jailed: 0 },
    jailedTimestamp: 0,
    nowSec,
    hasV2: false,
    version: 'v1',
    domStatus: 'Okay',
  };

  const zero = Core.estimateWarrant(Object.assign({}, base, {
    v1Crimes: { total: 0, totalKnown: true },
  }));
  assert.equal(zero.mid, 0);
  assert.equal(zero.low, 0);
  assert.equal(zero.high, 0);
  assert.equal(zero.v1Prior, false);
  assert.equal(zero.v1NoCrimes, true);
  assert.equal(zero.totalOffenses, 0);
  assert.equal(zero.tier, 'low');
  assert.ok(zero.notes.some((n) => /no crimes/i.test(n) && /no warrant/i.test(n)));

  const missing = Core.estimateWarrant(Object.assign({}, base, { v1Crimes: null }));
  assert.equal(missing.mid, Core.V1_PRIOR_MID);
  assert.equal(missing.v1Prior, true);
  assert.equal(missing.v1NoCrimes, false);

  const unreadable = Core.estimateWarrant(Object.assign({}, base, {
    v1Crimes: { theft: 0, total: 'nope' },
  }));
  assert.equal(unreadable.mid, Core.V1_PRIOR_MID);
  assert.equal(Core.readableV1CrimeTotal({ theft: 4 }), null);
  assert.equal(Core.parseCriminalRecordTotal({ criminalrecord: { version: 'v1' } }), null);
  assert.equal(Core.parseCriminalRecordTotal({ criminalrecord: { total: 0, version: 'v1' } }), 0);

  const withCrimes = Core.estimateWarrant(Object.assign({}, base, {
    v1Crimes: { total: 23662, totalKnown: true },
  }));
  assert.equal(withCrimes.mid, Core.V1_PRIOR_MID);
  assert.equal(withCrimes.v1Prior, true);
  assert.equal(withCrimes.totalOffenses, 23662);

  const rows = [
    { id: 'valuable', origIdx: 0, domStatus: 'Okay', estimate: withCrimes },
    { id: 'zero', origIdx: 1, domStatus: 'Okay', estimate: zero },
  ];
  const sorted = Core.filterAndSortRows(rows, { sortBy: 'warrant_desc', hideTraveling: false, hideInactive30d: false });
  assert.deepEqual(sorted.visible.map((r) => r.id), ['valuable', 'zero']);
  const ranged = Core.filterAndSortRows(rows, { minWarrant: 100000, hideTraveling: false, hideInactive30d: false });
  assert.deepEqual(ranged.visible.map((r) => r.id), ['valuable'], 'existing warrant filter hides the $0 estimate');
  const unfiltered = Core.filterAndSortRows(rows, { hideTraveling: false, hideInactive30d: false, hideNotWorthIt: false });
  assert.equal(unfiltered.visible.length, 2, 'zero-crime rows stay visible unless an existing value filter hides them');

  assert.equal(Core.v1CacheHasReadableCrimeTotal({ version: 'v1', hasV2: false, v1Crimes: null }), false);
  assert.equal(Core.v1CacheHasReadableCrimeTotal({ version: 'v1', v1Crimes: { total: 0, totalKnown: true } }), true);
});

test('v1 cache merge keeps a Deep Check cat=crimes breakdown over a later Fast Scan write', () => {
  const deep = { ts: 2, hasPre: false, hasSkills: false, raw: { version: 'v1', hasV2: false, v1Crimes: { total: 10 } } };
  const fast = { ts: 3, hasPre: false, hasSkills: false, raw: { version: 'v1', hasV2: false, v1Crimes: null } };
  const kept = Core.mergeCacheEntry(deep, fast);
  assert.equal(kept.raw.v1Crimes.total, 10);
});

// ---------- TWIN v1.4.0: Auto-scan ----------
test('Auto-scan starts on attach when enabled and keyed', () => {
  const decision = Core.autoScanOnAttach({
    isUserList: true,
    autoScan: true,
    hasKey: true,
    hidden: false,
    autoStoppedForView: false,
    scanning: false,
  });
  assert.equal(decision.start, true);
  assert.equal(decision.pending, false);
  assert.equal(Core.autoScanCanStart({ isUserList: true, autoScan: true, hasKey: true, hidden: false }), true);
  assert.ok(Core.AUTO_SCAN_DEBOUNCE_MS >= 600 && Core.AUTO_SCAN_DEBOUNCE_MS <= 800);
});

test('Auto-scan does not start when disabled, unkeyed, hidden, or off the User List', () => {
  assert.equal(Core.autoScanOnAttach({ isUserList: true, autoScan: false, hasKey: true, hidden: false }).start, false);
  assert.equal(Core.autoScanOnAttach({ isUserList: true, autoScan: false, hasKey: true, hidden: false }).reason, 'disabled');
  assert.equal(Core.autoScanOnAttach({ isUserList: true, autoScan: true, hasKey: false, hidden: false }).start, false);
  assert.equal(Core.autoScanOnAttach({ isUserList: true, autoScan: true, hasKey: false, hidden: false }).reason, 'unkeyed');
  const hidden = Core.autoScanOnAttach({ isUserList: true, autoScan: true, hasKey: true, hidden: true });
  assert.equal(hidden.start, false);
  assert.equal(hidden.pending, true);
  assert.equal(Core.autoScanOnAttach({ isUserList: false, autoScan: true, hasKey: true, hidden: false }).start, false);
  assert.equal(Core.apiRequestAllowed({ hidden: true }), false);
  assert.equal(Core.apiRequestAllowed({ hidden: false }), true);
});

test('Hidden tab pauses auto work and visible resumes or starts the pending scan', () => {
  const hidden = Core.autoScanOnVisibility(true, {
    isUserList: true,
    autoScan: true,
    hasKey: true,
    scanning: true,
    pending: false,
  });
  assert.equal(hidden.autoPausedByHidden, true);
  assert.equal(hidden.pending, true);
  assert.equal(Core.scanWorkPaused({ paused: false, autoPausedByHidden: true, hidden: true }), true);
  assert.equal(Core.autoScanProgressPrefix({ scanning: true, hidden: true, autoStarted: true }), 'Paused (tab in background)');

  const visibleResume = Core.autoScanOnVisibility(false, {
    isUserList: true,
    autoScan: true,
    hasKey: true,
    scanning: true,
    pending: true,
  });
  assert.equal(visibleResume.autoPausedByHidden, false);
  assert.equal(visibleResume.resume, true);
  assert.equal(Core.scanWorkPaused({ paused: false, autoPausedByHidden: false, hidden: false }), false);

  const visibleStart = Core.autoScanOnVisibility(false, {
    isUserList: true,
    autoScan: true,
    hasKey: true,
    scanning: false,
    pending: true,
    autoStoppedForView: false,
  });
  assert.equal(visibleStart.startPending, true);
  assert.equal(Core.autoScanProgressPrefix({ scanning: true, autoStarted: true, hidden: false }), 'Auto-scanning');
  assert.equal(Core.autoScanProgressPrefix({ scanning: true, autoStarted: false, hidden: false }), 'Scanning');
});

test('Stop blocks Auto-scan restart until Scan Visible or a new list', () => {
  const stopped = Core.autoScanOnStop();
  assert.equal(stopped.autoStoppedForView, true);
  assert.equal(Core.autoScanCanStart({
    isUserList: true, autoScan: true, hasKey: true, hidden: false, autoStoppedForView: true,
  }), false);
  assert.equal(Core.autoScanOnAttach({
    isUserList: true, autoScan: true, hasKey: true, hidden: false, autoStoppedForView: true,
  }).reason, 'stopped');

  const manual = Core.autoScanOnManualScan();
  assert.equal(manual.autoStoppedForView, false);
  assert.equal(Core.autoScanCanStart({
    isUserList: true, autoScan: true, hasKey: true, hidden: false, autoStoppedForView: manual.autoStoppedForView,
  }), true);

  const nextList = Core.autoScanOnListChange(['1', '2'], ['3', '4'], false);
  assert.equal(nextList.retrigger, true);
  assert.equal(nextList.autoStoppedForView, false);
});

test("TWIN's own re-sort does not retrigger Auto-scan", () => {
  const same = Core.autoScanOnListChange(['10', '11', '12'], ['12', '10', '11'], false);
  assert.equal(same.retrigger, false, 'reordering the same IDs is not a new list');
  const ownDom = Core.autoScanOnListChange(['10', '11'], ['10', '11', '99'], true);
  assert.equal(ownDom.retrigger, false, 'applyingDom mutations are ignored');
  assert.equal(Core.playerIdSetChanged(['10', '11'], ['11', '10']), false);
  assert.equal(Core.playerIdSetChanged(['10', '11'], ['10', '12']), true);
});

test('Turning Auto-scan off stops an auto-started scan and starts nothing new', () => {
  const off = Core.autoScanOnToggle(false, { autoStarted: true, scanning: true, deepRunning: false });
  assert.equal(off.autoScan, false);
  assert.equal(off.stopAutoStarted, true);
  const manual = Core.autoScanOnToggle(false, { autoStarted: false, scanning: true });
  assert.equal(manual.stopAutoStarted, false);
  assert.equal(Core.autoScanOnAttach({ isUserList: true, autoScan: false, hasKey: true, hidden: false }).start, false);
});

// ---------- TWIN v1.6.0: Feedback mail & Copy Diagnostics ----------
test('Feedback opens Torn mail compose to OGChigs [2133812]', () => {
  assert.equal(Core.VERSION, '1.9.5');
  assert.equal(Core.FEEDBACK_XID, '2133812');
  assert.equal(Core.FEEDBACK_URL, 'https://www.torn.com/messages.php#/p=compose&XID=2133812');
  assert.equal(Core.BUG_REPORT_MAIL_URL, 'https://www.torn.com/messages.php#/p=compose&XID=2133812');

  const src = fs.readFileSync(new URL('../twin.user.js', import.meta.url), 'utf8');
  assert.match(src, /@version\s+1\.9\.5/);
  assert.match(src, /@updateURL\s+https:\/\/raw\.githubusercontent\.com\/ogchigs\/torn-scripts\/main\/twin\.user\.js/);
  assert.match(src, /@downloadURL\s+https:\/\/raw\.githubusercontent\.com\/ogchigs\/torn-scripts\/main\/twin\.user\.js/);
  assert.match(src, /class="twin-btn twin-btn-sm twin-report-bug"/);
  assert.match(src, /Report a bug/);
  assert.match(src, /Open Torn Mail to OGChigs/);
  assert.match(src, /id="twin-filters-btn"/);
  assert.match(src, /Hide Traveling \/ Abroad/);
  assert.match(src, /Time since last jail/);
  assert.match(src, /id="twin-min-days-jail"/);
  assert.equal(src.includes('github.com/ogchigs/torn-scripts/issues/new'), false);
});

test('Diagnostics JSON includes the required structure and fields', () => {
  assert.equal(Core.VERSION, '1.9.5');
  assert.equal(Core.FEEDBACK_URL, 'https://www.torn.com/messages.php#/p=compose&XID=2133812');

  const json = Core.formatDiagnosticsJson({
    timestamp: '2026-12-22T18:00:00.000Z',
    env: {
      page: '/page.php?sid=UserList&sid=UserList',
      viewport: '390x844',
      userAgent: 'TestAgent',
      isPDA: true,
      storageBackend: 'GM',
      hasApiKey: true,
    },
    settings: {
      fastScan: true,
      autoScan: true,
      autoDeepCheck: true,
      reqPerMin: 45,
      cacheHours: 6,
      fastSkipRecentJail: false,
      okayOnly: true,
      hideNotWorthIt: false,
      hideV1: true,
      hideTraveling: true,
      minDaysSinceJail: '7',
      sortBy: 'warrant_desc',
      sliderRange: { minWarrant: 500000, maxWarrant: 1000000 },
    },
    dom: {
      listFound: true,
      rowCount: 6,
      visibleCount: 4,
      hiddenCount: 2,
      statusCounts: { Okay: 4, Jail: 1, Hospital: 1 },
      sampleRowClasses: ['li', 'user-info-row'],
    },
    scan: {
      scanning: false,
      paused: false,
      autoStoppedForView: false,
      autoPausedByHidden: false,
      deepRunning: false,
      cacheSize: 3,
      cacheHits: 1,
      savedCount: 2,
      rateWindowUsed: 8,
    },
    recentErrors: [{ time: '2026-12-22T17:59:00.000Z', source: 'scan', code: '5', message: 'Too many requests' }],
  });

  const obj = JSON.parse(json);
  assert.equal(obj.script, 'Angler');
  assert.equal(obj.version, '1.9.5');
  assert.equal(obj.timestamp, '2026-12-22T18:00:00.000Z');
  assert.equal(obj.env.page, '/page.php?sid=UserList&sid=UserList');
  assert.equal(obj.env.viewport, '390x844');
  assert.equal(obj.env.userAgent, 'TestAgent');
  assert.equal(obj.env.isPDA, true);
  assert.equal(obj.env.storageBackend, 'GM');
  assert.equal(obj.env.hasApiKey, true);
  assert.equal(obj.settings.fastScan, true);
  assert.equal(obj.settings.autoScan, true);
  assert.equal(obj.settings.autoDeepCheck, true);
  assert.equal(obj.settings.reqPerMin, 45);
  assert.equal(obj.settings.cacheHours, 6);
  assert.equal(obj.settings.fastSkipRecentJail, false);
  assert.equal(obj.settings.okayOnly, true);
  assert.equal(obj.settings.hideNotWorthIt, false);
  assert.equal(obj.settings.hideV1, true);
  assert.equal(obj.settings.hideTraveling, true);
  assert.equal(obj.settings.minDaysSinceJail, '7');
  assert.equal(obj.settings.sortBy, 'warrant_desc');
  assert.equal(obj.settings.sliderRange.minWarrant, 500000);
  assert.equal(obj.settings.sliderRange.maxWarrant, 1000000);
  assert.equal(obj.dom.listFound, true);
  assert.equal(obj.dom.rowCount, 6);
  assert.equal(obj.dom.visibleCount, 4);
  assert.equal(obj.dom.hiddenCount, 2);
  assert.deepEqual(obj.dom.statusCounts, { Okay: 4, Jail: 1, Hospital: 1 });
  assert.deepEqual(obj.dom.sampleRowClasses, ['li', 'user-info-row']);
  assert.equal(obj.scan.scanning, false);
  assert.equal(obj.scan.cacheSize, 3);
  assert.equal(obj.scan.cacheHits, 1);
  assert.equal(obj.scan.savedCount, 2);
  assert.equal(obj.scan.rateWindowUsed, 8);
  assert.equal(obj.recentErrors.length, 1);
  assert.equal(obj.recentErrors[0].source, 'scan');
  assert.equal(Object.prototype.hasOwnProperty.call(obj, 'apiKey'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(obj.env, 'apiKey'), false);

  const anyRange = JSON.parse(Core.formatDiagnosticsJson({
    settings: { sliderRange: { minWarrant: 0, maxWarrant: Infinity } },
  }));
  assert.equal(anyRange.settings.sliderRange.maxWarrant, null);
  assert.equal(Core.sanitizePageLocation('/page.php', '?sid=UserList&key=SHOULDSTRIP&foo=1'), '/page.php?sid=UserList&foo=1');
});

test('Diagnostics ring buffer caps at 10 entries and keeps the newest', () => {
  const ring = Core.createDiagRing();
  assert.equal(Core.DIAG_RING_MAX, 10);
  for (let i = 1; i <= 12; i++) {
    ring.push({ time: 't' + i, source: 'test', code: String(i), message: 'm' + i });
  }
  const list = ring.list();
  assert.equal(ring.size(), 10);
  assert.equal(list.length, 10);
  assert.equal(list[0].message, 'm3');
  assert.equal(list[0].code, '3');
  assert.equal(list[9].message, 'm12');
  assert.equal(list[9].code, '12');

  const built = Core.buildDiagnostics({ recentErrors: list.concat([{ time: 't13', source: 'x', code: '13', message: 'm13' }]) });
  assert.equal(built.recentErrors.length, 10);
  assert.equal(built.recentErrors[0].message, 'm4');
  assert.equal(built.recentErrors[9].message, 'm13');
});

test('Diagnostics scrubber removes API key, key= query, and Authorization ApiKey tokens', () => {
  const key = 'AbCdEfGhIjKlMnOp';
  const samples = [
    'request failed with key ' + key,
    'https://api.torn.com/user/1?selections=basic&key=' + key,
    'Authorization: ApiKey ' + key,
    'header ApiKey ' + key + ' rejected',
  ];
  for (const sample of samples) {
    const cleaned = Core.sanitizeDiagnosticsText(sample, key);
    assert.equal(cleaned.includes(key), false, 'scrubbed text still contained the key: ' + cleaned);
  }

  const nested = Core.sanitizeDiagnosticsText({
    url: 'https://api.torn.com/v2/user/1?key=' + key,
    headers: { Authorization: 'ApiKey ' + key },
    nested: ['failed ' + key],
  }, key);
  const nestedJson = JSON.stringify(nested);
  assert.equal(nestedJson.includes(key), false);

  const json = Core.formatDiagnosticsJson({
    env: {
      page: '/page.php?sid=UserList&key=' + key,
      viewport: '800x600',
      userAgent: 'UA ' + key,
      isPDA: false,
      storageBackend: 'localStorage',
      hasApiKey: true,
    },
    recentErrors: [{
      time: '2026-12-22T18:00:00.000Z',
      source: 'api',
      code: '2',
      message: 'Authorization: ApiKey ' + key + ' rejected for ?key=' + key,
    }],
  }, key);
  assert.equal(json.includes(key), false, 'diagnostics JSON leaked the API key');
  const obj = JSON.parse(json);
  assert.equal(obj.env.hasApiKey, true);
  assert.equal(obj.env.page.includes('key='), false);
  assert.equal(obj.recentErrors[0].message.includes(key), false);
  assert.match(obj.recentErrors[0].message, /ApiKey/);
});

// ---------- TWIN v1.5.0: User List sort stability ----------
test('Player-only DOM reorder ignores interleaved non-player children and is idempotent', () => {
  const start = [
    { id: null, kind: 'clear' },
    { id: '1', kind: 'player' },
    { id: null, kind: 'spacer' },
    { id: '2', kind: 'player' },
    { id: '3', kind: 'player' },
    { id: null, kind: 'ad' },
  ];
  const desired = ['3', '1', '2'];
  const first = Core.reorderPlayerNodes(start, desired);
  assert.deepEqual(Core.playerIdsFromNodes(first.nodes), desired);
  assert.ok(first.moves > 0);
  assert.equal(first.nodes[0].kind, 'clear');
  assert.equal(first.nodes.filter((n) => !n.id).map((n) => n.kind).join(','), 'clear,spacer,ad');

  const second = Core.reorderPlayerNodes(first.nodes, desired);
  assert.equal(second.moves, 0, 'repeat reorder must make 0 DOM moves');
  assert.deepEqual(Core.playerIdsFromNodes(second.nodes), desired);
  assert.deepEqual(second.nodes.map((n) => n.kind), first.nodes.map((n) => n.kind));

  const already = Core.reorderPlayerNodes(
    [{ id: '3' }, { id: null, kind: 'clear' }, { id: '1' }, { id: '2' }],
    desired
  );
  assert.equal(already.moves, 0);
});

test('Sort stays stable for tied Crimes 1.0, unscanned rows, and mixed tiers', () => {
  const v1 = {
    status: 'ok',
    version: 'v1',
    v1Prior: true,
    tier: 'high',
    mid: 2342926,
    daysSinceJail: 12,
    totalOffenses: 0,
  };
  const rows = [
    { id: '30', origIdx: 2, domStatus: 'Okay', estimate: Object.assign({}, v1) },
    { id: '10', origIdx: 0, domStatus: 'Okay', estimate: Object.assign({}, v1) },
    { id: '20', origIdx: 1, domStatus: 'Okay', estimate: null },
    { id: '40', origIdx: 3, domStatus: 'Okay', estimate: null },
    { id: '50', origIdx: 4, domStatus: 'Jail', estimate: { status: 'ok', tier: 'reset', mid: 0, daysSinceJail: 1, totalOffenses: 10 } },
    { id: '60', origIdx: 5, domStatus: 'Okay', estimate: { status: 'ok', version: 'v1', tier: 'low', mid: 0, daysSinceJail: 1, totalOffenses: 0 } },
    { id: '70', origIdx: 6, domStatus: 'Okay', estimate: { status: 'ok', version: 'v2', tier: 'worth', mid: 800000, daysSinceJail: 9, totalOffenses: 40 } },
  ];

  const modes = ['original', 'warrant_desc', 'warrant_asc', 'days_desc', 'offenses_desc'];
  for (const sortBy of modes) {
    const first = Core.filterAndSortRows(rows, { sortBy });
    const firstIds = first.visible.concat(first.hidden).map((r) => r.id);
    for (let i = 0; i < 5; i++) {
      const again = Core.filterAndSortRows(rows.slice().reverse(), { sortBy });
      assert.deepEqual(again.visible.concat(again.hidden).map((r) => r.id), firstIds, sortBy + ' must be deterministic');
    }
  }

  const warrant = Core.filterAndSortRows(rows, { sortBy: 'warrant_desc' });
  assert.deepEqual(warrant.visible.map((r) => r.id), ['10', '30', '70', '50', '60', '20', '40']);
  assert.deepEqual(warrant.hidden.map((r) => r.id), []);

  const original = Core.filterAndSortRows(rows, { sortBy: 'original' });
  assert.deepEqual(original.visible.map((r) => r.id), ['10', '20', '30', '40', '50', '60', '70']);

  const tiedOrig = Core.filterAndSortRows([
    { id: '9', origIdx: 1, estimate: Object.assign({}, v1) },
    { id: '8', origIdx: 1, estimate: Object.assign({}, v1) },
  ], { sortBy: 'warrant_desc' });
  assert.deepEqual(tiedOrig.visible.map((r) => r.id), ['8', '9'], 'id is the final tiebreaker');
});

// ---------- TWIN v1.7.0: jail guard, SFC theft, calibrated band, telemetry ----------
test('Same-day UTC jail-snapshot guard steps back when the player is not currently jailed', () => {
  const nowSec = Math.floor(new Date('2026-12-22T15:00:00Z').getTime() / 1000);
  const sameDayTs = Math.floor(new Date('2026-12-22T00:00:00Z').getTime() / 1000);
  const previousTs = Math.floor(new Date('2026-12-10T00:00:00Z').getTime() / 1000);

  assert.equal(Core.shouldStepBackSameDayJail(sameDayTs, nowSec, 'Okay'), true);
  assert.equal(Core.shouldStepBackSameDayJail(sameDayTs, nowSec, 'Hospital'), true);
  assert.equal(Core.shouldStepBackSameDayJail(sameDayTs, nowSec, 'Jail'), false);
  assert.equal(Core.shouldStepBackSameDayJail(sameDayTs, nowSec, 'Federal'), false);

  const resolved = Core.resolveJailBaseline({
    jailedTimestamp: sameDayTs,
    previousJailedTimestamp: previousTs,
    nowSec,
    domStatus: 'Okay',
  });
  assert.equal(resolved.steppedBack, true);
  assert.equal(resolved.jailedTimestamp, previousTs);

  const cur = { vandalism: 0, theft: 0, counterfeiting: 0, fraud: 0, illicitservices: 0, cybercrime: 400, criminaloffenses: 400 };
  const base = { vandalism: 0, theft: 0, counterfeiting: 0, fraud: 0, illicitservices: 0, cybercrime: 200, criminaloffenses: 200 };
  const guarded = Core.estimateWarrant({
    cur, base, pre: base,
    jailedTimestamp: sameDayTs,
    previousJailedTimestamp: previousTs,
    nowSec,
    version: 'v2',
    domStatus: 'Okay',
  });
  assert.ok(guarded.daysSinceJail >= 12, 'baseline uses the previous jail date');
  assert.ok(guarded.mid > 0);
  assert.notEqual(guarded.tierLabel, 'NOT WORTH IT');
  assert.equal(guarded.lastJailDate, '2026-12-10');

  const unguarded = Core.estimateWarrant({
    cur, base, pre: base,
    jailedTimestamp: sameDayTs,
    nowSec,
    version: 'v2',
    domStatus: 'Okay',
  });
  assert.equal(unguarded.tier, 'low');
  assert.equal(unguarded.tierLabel, 'NOT WORTH IT');
});

test('Same-day UTC jail snapshot still RESETs when the player is currently in Jail or Federal', () => {
  const nowSec = Math.floor(new Date('2026-12-22T15:00:00Z').getTime() / 1000);
  const sameDayTs = Math.floor(new Date('2026-12-22T00:00:00Z').getTime() / 1000);
  const previousTs = Math.floor(new Date('2026-12-10T00:00:00Z').getTime() / 1000);
  const cur = { vandalism: 0, theft: 0, counterfeiting: 0, fraud: 0, illicitservices: 0, cybercrime: 400, criminaloffenses: 400 };

  const jail = Core.estimateWarrant({
    cur, base: cur, pre: cur,
    jailedTimestamp: sameDayTs,
    previousJailedTimestamp: previousTs,
    nowSec,
    version: 'v2',
    domStatus: 'Jail',
  });
  assert.equal(jail.tier, 'reset');
  assert.equal(jail.tierLabel, 'RESET');
  assert.equal(jail.mid, 0);

  const fed = Core.estimateWarrant({
    cur: { jailed: 9 },
    jailedTimestamp: sameDayTs,
    previousJailedTimestamp: previousTs,
    nowSec,
    hasV2: false,
    version: 'v1',
    domStatus: 'Federal',
  });
  assert.equal(fed.tier, 'reset');
  assert.equal(fed.mid, 0);
});

test('Crimes 1.0 applies the same-day jail guard before the default prior', () => {
  const nowSec = Math.floor(new Date('2026-12-22T15:00:00Z').getTime() / 1000);
  const sameDayTs = Math.floor(new Date('2026-12-22T00:00:00Z').getTime() / 1000);
  const previousTs = Math.floor(new Date('2026-12-01T00:00:00Z').getTime() / 1000);

  const recentFalse = Core.estimateWarrant({
    cur: { jailed: 4 },
    jailedTimestamp: sameDayTs,
    nowSec,
    hasV2: false,
    version: 'v1',
    domStatus: 'Okay',
  });
  assert.equal(recentFalse.tierLabel, 'RECENT JAIL');
  assert.equal(recentFalse.mid, 0);

  const guarded = Core.estimateWarrant({
    cur: { jailed: 4 },
    jailedTimestamp: sameDayTs,
    previousJailedTimestamp: previousTs,
    nowSec,
    hasV2: false,
    version: 'v1',
    domStatus: 'Okay',
  });
  assert.equal(guarded.mid, 2342926);
  assert.equal(guarded.v1Prior, true);
  assert.equal(guarded.lastJailDate, '2026-12-01');
});

test('Search-for-Cash theft is left out of the warrant when shop/pick/burglary skills are <= 10', () => {
  const base = { vandalism: 0, theft: 100, counterfeiting: 0, fraud: 0, illicitservices: 0, cybercrime: 0, criminaloffenses: 100 };
  const cur = { vandalism: 0, theft: 300, counterfeiting: 0, fraud: 0, illicitservices: 0, cybercrime: 0, criminaloffenses: 300 };
  const nowSec = 1798000000;
  const jailedTs = nowSec - 10 * 86400;

  const sfc = Core.estimateWarrant({
    cur, base, pre: base, jailedTimestamp: jailedTs, nowSec, version: 'v2',
    skills: { shoplifting: 10, pickpocketing: 4, burglary: 0, search_for_cash: 80 },
  });
  assert.equal(sfc.mid, 0);
  assert.equal(sfc.tier, 'low');
  assert.ok(sfc.notes.some((n) => n.includes('Search for Cash')));
  assert.equal(Core.THEFT_SFC_WEIGHT, 0);
  assert.equal(Core.isSearchForCashTheftProfile({ shoplifting: 10, pickpocketing: 10, burglary: 10 }), true);
  assert.equal(Core.isSearchForCashTheftProfile({ shoplifting: 10, pickpocketing: 10 }), false);

  const skilled = Core.estimateWarrant({
    cur, base, pre: base, jailedTimestamp: jailedTs, nowSec, version: 'v2',
    skills: { shoplifting: 11, pickpocketing: 4, burglary: 2, search_for_cash: 80 },
  });
  // 200 * 10215 * 0.20 = 408,600
  assert.equal(skilled.mid, 408600);
  assert.equal(skilled.notes.some((n) => n.includes('Search for Cash')), false);
  assert.equal(Core.isSearchForCashTheftProfile({ shoplifting: 11, pickpocketing: 4, burglary: 2 }), false);

  const noSkills = Core.estimateWarrant({
    cur, base, pre: base, jailedTimestamp: jailedTs, nowSec, version: 'v2', skills: null,
  });
  assert.equal(noSkills.mid, 408600);
});

test('Crimes 2.0 calibrated band is 0.55x–2.0x around mid', () => {
  assert.equal(Core.RANGE_LOW_MULT, 0.55);
  assert.equal(Core.RANGE_HIGH_MULT, 2.0);
  const base = { vandalism: 1000, theft: 0, counterfeiting: 0, fraud: 0, illicitservices: 0, cybercrime: 0, criminaloffenses: 1000 };
  const cur = { vandalism: 1300, theft: 0, counterfeiting: 0, fraud: 0, illicitservices: 0, cybercrime: 0, criminaloffenses: 1300 };
  const nowSec = 1798000000;
  const jailedTs = nowSec - 10 * 86400;
  const est = Core.estimateWarrant({ cur, base, pre: base, jailedTimestamp: jailedTs, nowSec, skills: null, version: 'v2' });
  assert.equal(est.mid, 952500);
  assert.equal(est.low, Math.round(est.mid * 0.55));
  assert.equal(est.high, Math.round(est.mid * 2.0));
});

test('shareTelemetry defaults to false and the payload sanitizer strips secrets', () => {
  assert.equal(Core.DEFAULT_SETTINGS.shareTelemetry, false);
  assert.equal(Core.DEFAULT_SETTINGS.telemetryEndpoint, '');
  assert.equal(Core.mergeSettings(null).shareTelemetry, false);
  assert.equal(Core.mergeSettings({}).shareTelemetry, false);
  assert.equal(Core.mergeSettings({ shareTelemetry: true }).shareTelemetry, true);
  assert.equal(Core.mergeSettings({ shareTelemetry: 'yes' }).shareTelemetry, false);
  assert.equal(Core.telemetryShouldSend({ shareTelemetry: false, telemetryEndpoint: 'https://example.workers.dev/v1/arrests' }), false);
  assert.equal(Core.telemetryShouldSend({ shareTelemetry: true, telemetryEndpoint: '' }), false);
  assert.equal(Core.telemetryShouldSend({ shareTelemetry: true, telemetryEndpoint: 'https://example.workers.dev/v1/arrests' }), true);

  const clean = Core.buildTelemetryPayload({
    target_id: 2133812,
    arrest_ts: 1798000000,
    actual_payout: 1801629,
    pre_arrest_crime_deltas: { theft: 12, fraud: 3, api_key: 1 },
    days_since_jail: 14.5,
    skills: { burglary: 40, shoplifting: 8, key: 99 },
    crime_version: 'v2',
    script_version: '1.7.0',
    api_key: 'SHOULD_NOT_LEAK_KEY',
    apiKey: 'SHOULD_NOT_LEAK_KEY',
    username: 'SomePlayer',
    logs: ['private'],
    diagnostics: { hasApiKey: true },
    extra: 'drop-me',
  });
  assert.ok(clean);
  assert.equal(Core.telemetryPayloadHasOnlyAllowlistedKeys(clean), true);
  assert.deepEqual(Object.keys(clean).sort(), Core.TELEMETRY_FIELDS.slice().sort());
  assert.equal(clean.target_id, 2133812);
  assert.equal(clean.actual_payout, 1801629);
  assert.equal(JSON.stringify(clean).includes('SHOULD_NOT_LEAK_KEY'), false);
  assert.equal(JSON.stringify(clean).includes('SomePlayer'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(clean, 'api_key'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(clean, 'username'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(clean.skills, 'key'), false);
  assert.equal(clean.skills.burglary, 40);

  const src = fs.readFileSync(new URL('../twin.user.js', import.meta.url), 'utf8');
  assert.match(src, /id="twin-share-telemetry"/);
  assert.match(src, /Never your API key, username, or private logs/);
  assert.match(src, /used solely to calibrate Angler warrant accuracy/);
});

test('Angler branding keeps twin.user.js update URLs and twin_* storage keys', () => {
  const src = fs.readFileSync(new URL('../twin.user.js', import.meta.url), 'utf8');
  assert.match(src, /@name\s+Angler — Torn Warrants & Arrests/);
  assert.match(src, /@namespace\s+twin/);
  assert.match(src, /@version\s+1\.9\.5/);
  assert.match(src, /@updateURL\s+https:\/\/raw\.githubusercontent\.com\/ogchigs\/torn-scripts\/main\/twin\.user\.js/);
  assert.match(src, /@downloadURL\s+https:\/\/raw\.githubusercontent\.com\/ogchigs\/torn-scripts\/main\/twin\.user\.js/);
  assert.match(src, /<span>Angler<\/span>/);
  assert.match(src, /Deepwater Services/);
  assert.match(src, /Angler: Settings/);
  assert.match(src, /Set Torn API Key/);
  assert.match(src, /GM_registerMenuCommand\('Set Torn API Key'/);
  assert.match(src, /Public access is enough/);
  assert.match(src, /Angler: loading/);
  assert.match(src, /migrateLegacy\('twin_settings'/);
  assert.match(src, /migrateLegacy\('twin_api_key'/);
  assert.match(src, /store\.set\('twin_cache'/);
  assert.match(src, /store\.get\('twin_saved'/);
  assert.equal(src.includes('@name         TWIN'), false);
  assert.equal(src.includes('Torn Warrant Information Network'), false);
  assert.match(src, /Hide under 50 crimes in 7 days/);
  assert.match(src, /Hide inactive over 30 days/);
});

// ---------- TWIN v1.8.1: recent arrests, last active, slider, routing ----------
const SYN_NOW = 1797972600; // 2026-12-22 20:50:00 UTC
const SYN_ARREST_TS = 1797965067;

test('v1.8.1: local Arrest taps are remembered and malformed ids ignored', () => {
  let idx = Core.recordLocalArrest({}, '1001', SYN_ARREST_TS);
  idx = Core.recordLocalArrest(idx, '1001', SYN_ARREST_TS - 10);
  idx = Core.recordLocalArrest(idx, 'abc', SYN_ARREST_TS);
  idx = Core.recordLocalArrest(idx, '1002', 0);
  assert.equal(idx['1001'].ts, SYN_ARREST_TS);
  assert.equal(idx['1001'].source, 'local');
  assert.equal(idx.abc, undefined);
  assert.equal(idx['1002'], undefined);
});

test('v1.8.1: Arrest option detection is tolerant and ignores result text', () => {
  assert.equal(Core.looksLikeArrestOption({ text: 'Arrest' }), true);
  assert.equal(Core.looksLikeArrestOption({ ariaLabel: 'Arrest' }), true);
  assert.equal(Core.looksLikeArrestOption({ title: ' arrest ' }), true);
  assert.equal(Core.looksLikeArrestOption({ text: 'Arrested' }), false);
  assert.equal(Core.looksLikeArrestOption({ text: 'Mug' }), false);
  assert.equal(Core.looksLikeArrestOption({ text: 'Leave' }), false);
  assert.equal(Core.attackTargetIdFromSearch('?sid=attack&user2ID=1001'), '1001');
  assert.equal(Core.attackTargetIdFromSearch('?sid=UserList'), null);
});

test('v1.8.1: Hide Recently Arrested filters search rows and can be turned off', () => {
  const idx = Core.recordLocalArrest({}, '1001', SYN_ARREST_TS);
  const rows = [
    { id: '1001', origIdx: 0, domStatus: 'Okay', estimate: { mid: 338000, status: 'ok', tier: 'maybe', daysSinceJail: 37 } },
    { id: '1002', origIdx: 1, domStatus: 'Okay', estimate: { mid: 89100, status: 'ok', tier: 'low', daysSinceJail: 31 } },
  ];
  const hidden = Core.filterAndSortRows(rows, { recentArrests: idx, nowSec: SYN_NOW, hideTraveling: false, hideInactive30d: false });
  assert.deepEqual(hidden.visible.map((r) => r.id), ['1002']);
  const shown = Core.filterAndSortRows(rows, { recentArrests: idx, nowSec: SYN_NOW, hideRecentArrests: false, hideTraveling: false, hideInactive30d: false });
  assert.equal(shown.visible.length, 2);
});

test('v1.8.1: recorded arrest stays hidden past the next snapshot window, then expires', () => {
  const rec = { ts: SYN_ARREST_TS };
  const nextMidnight = Core.nextUtcMidnightAfter(SYN_ARREST_TS);
  assert.equal(Core.recentArrestStillActive(rec, SYN_ARREST_TS + 60), true);
  assert.equal(Core.recentArrestStillActive(rec, nextMidnight + 3600), true);
  assert.equal(Core.recentArrestStillActive(rec, nextMidnight + 86400 + 3 * 3600), false);
  assert.equal(Core.recentArrestStillActive(rec, SYN_ARREST_TS + 49 * 3600), false);
  assert.equal(Core.recentArrestStillActive(rec, SYN_ARREST_TS - 10), false);
});

test('v1.8.1: local arrest labels do not name a faction mate and expire', () => {
  const idx = Core.recordLocalArrest({}, '1001', SYN_ARREST_TS);
  assert.equal(Core.recentArrestLabel(idx['1001']).includes(' by '), false);
  assert.ok(Core.recentArrestFor(idx, 1001, SYN_NOW));
  assert.deepEqual(Core.pruneRecentArrestIndex(idx, SYN_NOW + 5 * 86400), {});
});

test('v1.8.1: last_action parses from combined profile payloads', () => {
  const parsed = Core.parseLastAction({
    profile: { last_action: { timestamp: SYN_NOW - 120, status: 'Online', relative: '2 minutes ago' } },
  });
  assert.equal(parsed.timestamp, SYN_NOW - 120);
  assert.equal(parsed.status, 'Online');
  assert.equal(Core.parseLastAction({ last_action: { timestamp: SYN_NOW - 30 } }).timestamp, SYN_NOW - 30);
  assert.equal(Core.parseLastAction({}), null);
  const stats = Core.parsePersonalStatsArray({
    personalstats: { jailed: 3, criminaloffenses: 10, theft: 10 },
    profile: { last_action: { timestamp: SYN_NOW - 9 } },
  });
  assert.equal(stats.map.criminaloffenses, 10);
  assert.equal(stats.hasV2, true);
});

test('v1.8.1: cached last-active age stays visible, and stale values do not hide anyone', () => {
  const fresh = { lastActionTs: SYN_NOW - 90, lastActionFetchedAt: SYN_NOW - 10 };
  assert.equal(Core.lastActionAgeSec(fresh, SYN_NOW), 90);
  assert.equal(Core.formatLastActiveAge(90), 'Last active: 1m ago');
  const stale = { lastActionTs: SYN_NOW - 90, lastActionFetchedAt: SYN_NOW - Core.LAST_ACTION_FRESH_SEC - 5 };
  assert.equal(Core.lastActionAgeSec(stale, SYN_NOW), 90);
  assert.equal(Core.lastActiveView(stale, SYN_NOW).label, 'Last active: 1m ago (cached)');
  assert.equal(Core.lastActionNeedsRefresh(stale, SYN_NOW), true);
  assert.equal(Core.lastActionNeedsRefresh({ lastActionTs: null }, SYN_NOW), true);

  const day = 86400;
  const rows = [
    { id: '1', origIdx: 0, estimate: { status: 'ok', tier: 'worth', mid: 800000, lastActionTs: SYN_NOW - 30, lastActionFetchedAt: SYN_NOW } },
    { id: '2', origIdx: 1, estimate: { status: 'ok', tier: 'worth', mid: 800000, lastActionTs: SYN_NOW - 31 * day, lastActionFetchedAt: SYN_NOW } },
    { id: '3', origIdx: 2, estimate: { status: 'ok', tier: 'worth', mid: 800000 } },
    { id: '4', origIdx: 3, estimate: null },
    { id: '5', origIdx: 4, estimate: { status: 'ok', tier: 'worth', mid: 800000, lastActionTs: SYN_NOW - 40 * day, lastActionFetchedAt: SYN_NOW - Core.LAST_ACTION_FRESH_SEC - 1 } },
    { id: '7', origIdx: 6, estimate: { status: 'ok', tier: 'worth', mid: 800000, lastActionTs: SYN_NOW - 40 * day, lastActionFetchedAt: SYN_NOW } },
    { id: '6', origIdx: 5, estimate: { status: 'ok', tier: 'worth', mid: 800000, lastActionTs: SYN_NOW - 30 * day, lastActionFetchedAt: SYN_NOW } },
  ];
  const on = Core.filterAndSortRows(rows, {
    hideTraveling: false, hideInactive30d: true, nowSec: SYN_NOW,
  });
  assert.deepEqual(on.visible.map((r) => r.id), ['1', '3', '4', '5', '6']);
  const off = Core.filterAndSortRows(rows, { hideTraveling: false, hideInactive30d: false, nowSec: SYN_NOW });
  assert.equal(off.visible.length, 7);
});

test('v1.8.1: Filters panel stays inside the viewport when the button is on the left', () => {
  const placed = Core.clampFiltersPanel(
    { left: 11, right: 85, bottom: 206 },
    { width: 440, height: 900 },
    { width: 340, height: 300 }
  );
  assert.ok(placed.left >= 8);
  assert.ok(placed.left + placed.width <= 440 - 8);
  assert.ok(placed.top >= 8);
  assert.ok(placed.width <= 440 - 16);
  const rightBtn = Core.clampFiltersPanel(
    { left: 350, right: 424, bottom: 180 },
    { width: 440, height: 900 },
    { width: 340, height: 300 }
  );
  assert.ok(rightBtn.left >= 8);
  assert.ok(rightBtn.left + rightBtn.width <= 432);
});

test('v1.8.1: last-active filter combines with warrant slider and other filters', () => {
  const rows = [
    { id: '1', origIdx: 0, domStatus: 'Okay', estimate: { status: 'ok', tier: 'worth', mid: 800000, lastActionTs: SYN_NOW - 30, lastActionFetchedAt: SYN_NOW } },
    { id: '2', origIdx: 1, domStatus: 'Okay', estimate: { status: 'ok', tier: 'worth', mid: 800000, lastActionTs: SYN_NOW - 40 * 86400, lastActionFetchedAt: SYN_NOW } },
    { id: '3', origIdx: 2, domStatus: 'Hospital', estimate: { status: 'ok', tier: 'worth', mid: 900000, lastActionTs: SYN_NOW - 30, lastActionFetchedAt: SYN_NOW } },
  ];
  const res = Core.filterAndSortRows(rows, {
    hideTraveling: false,
    okayOnly: true,
    minWarrant: 500000,
    maxWarrant: 1000000,
    hideInactive30d: true,
    nowSec: SYN_NOW,
  });
  assert.deepEqual(res.visible.map((r) => r.id), ['1']);
});

test('v1.8.1: last-active settings default on and migrate older modes sensibly', () => {
  assert.equal(Core.mergeSettings(null).hideInactive30d, true);
  assert.equal(Core.mergeSettings({}).hideInactive30d, true);
  assert.equal(Core.mergeSettings({ hideInactive30d: false }).hideInactive30d, false);
  assert.equal(Core.mergeSettings({ lastActiveMode: 'off' }).hideInactive30d, false);
  assert.equal(Core.mergeSettings({ lastActiveMode: 'hide_recent' }).hideInactive30d, false);
  assert.equal(Core.mergeSettings({ lastActiveMode: 'hide_inactive', lastActiveCutoff: '1h' }).hideInactive30d, true);
  assert.equal(Core.mergeSettings(null).hideRecentArrests, true);
  assert.equal(Core.mergeSettings({ hideRecentArrests: false }).hideRecentArrests, false);
});

test('v1.8.1: slider hit-testing and stacked-handle choice', () => {
  assert.equal(Core.rangeIndexFromClientX(14, 0, 280, 16, 28), 0);
  assert.equal(Core.rangeIndexFromClientX(266, 0, 280, 16, 28), 16);
  assert.equal(Core.chooseRangeHandle({ lo: 2, hi: 10, idx: 3, lastIdx: 16 }), 'min');
  assert.equal(Core.chooseRangeHandle({ lo: 2, hi: 10, idx: 9, lastIdx: 16 }), 'max');
  assert.equal(Core.chooseRangeHandle({ lo: 0, hi: 0, idx: 0, lastIdx: 16 }), 'max');
  assert.equal(Core.chooseRangeHandle({ lo: 16, hi: 16, idx: 16, lastIdx: 16 }), 'min');
  assert.equal(Core.chooseRangeHandle({ lo: 8, hi: 8, idx: 8, lastIdx: 16 }), null);
});

test('v1.8.1: routing stays inert off search, profile, and attack pages', () => {
  assert.equal(Core.twinSurfaceFromLocation('/page.php', '?sid=UserList'), 'userlist');
  assert.equal(Core.twinSurfaceFromLocation('/loader.php', '?sid=UserList&foo=1'), 'userlist');
  assert.equal(Core.twinSurfaceFromLocation('/profiles.php', '?XID=1001'), 'profile');
  assert.equal(Core.twinSurfaceFromLocation('/loader.php', '?sid=attack&user2ID=1001'), 'attack');
  assert.equal(Core.twinSurfaceFromLocation('/page.php', '?sid=attack'), 'attack');
  assert.equal(Core.twinSurfaceFromLocation('/index.php', ''), null);
  assert.equal(Core.twinSurfaceFromLocation('/gym.php', ''), null);
  assert.equal(Core.twinSurfaceFromLocation('/page.php', '?sid=crimes'), null);

  const src = fs.readFileSync(new URL('../twin.user.js', import.meta.url), 'utf8');
  assert.match(src, /@match\s+https:\/\/www\.torn\.com\/\*/);
  assert.match(src, /@match\s+https:\/\/torn\.com\/\*/);
  assert.match(src, /id="twin-hide-recent-arrests"/);
  assert.match(src, /id="twin-hide-inactive-30d"/);
  assert.equal(src.includes('twin-last-active-mode'), false);
  assert.equal(src.includes('twin-last-active-cutoff'), false);
  assert.match(src, /selections=personalstats,profile/);
  assert.equal(src.includes('/v2/user/attacks'), false);
  assert.equal(src.includes('/v2/faction/attacks'), false);
  assert.equal(src.includes('STEALTH_ARREST_NOTE'), false);
  assert.equal(src.includes('fixture-ken-attacks'), false);
});

test('v1.9.3: attack banner host prefers the content column over #mainContainer', () => {
  const nodes = {
    '#mainContainer > .content-wrapper': { id: 'content-direct' },
    '.content-wrapper': { id: 'content-any' },
    '#mainContainer': { id: 'mainContainer' },
    '[class*="playersModelWrap"], .content-wrapper, #mainContainer': { id: 'mainContainer' },
  };
  const root = {
    querySelector(sel) { return nodes[sel] || null; },
  };

  assert.deepEqual(Core.ATTACK_BANNER_HOST_SELECTORS, [
    '#mainContainer > .content-wrapper',
    '.content-wrapper',
  ]);
  assert.equal(Core.queryFirstSelector(root, Core.ATTACK_BANNER_HOST_SELECTORS).id, 'content-direct');

  const noDirect = {
    querySelector(sel) {
      if (sel === '.content-wrapper') return { id: 'content-any' };
      if (sel === '#mainContainer') return { id: 'mainContainer' };
      return null;
    },
  };
  assert.equal(Core.queryFirstSelector(noDirect, Core.ATTACK_BANNER_HOST_SELECTORS).id, 'content-any');
  assert.equal(Core.queryFirstSelector({ querySelector() { return null; } }, Core.ATTACK_BANNER_HOST_SELECTORS), null);

  // Combined selectors still follow document order, which is why the old mount
  // landed in #mainContainer and stretched into a full-height left column.
  assert.equal(root.querySelector('[class*="playersModelWrap"], .content-wrapper, #mainContainer').id, 'mainContainer');

  assert.equal(Core.isHorizontalFlexOrGrid({ display: 'flex', flexDirection: 'row' }), true);
  assert.equal(Core.isHorizontalFlexOrGrid({ display: 'flex', flexDirection: 'row-reverse' }), true);
  assert.equal(Core.isHorizontalFlexOrGrid({ display: 'flex', flexDirection: 'column' }), false);
  assert.equal(Core.isHorizontalFlexOrGrid({ display: 'block' }), false);
  assert.equal(Core.isHorizontalFlexOrGrid({ display: 'grid', gridTemplateColumns: '320px 320px' }), true);
  assert.equal(Core.isHorizontalFlexOrGrid({ display: 'grid', gridTemplateColumns: '1fr' }), false);

  const src = fs.readFileSync(new URL('../twin.user.js', import.meta.url), 'utf8');
  assert.equal(src.includes('[class*="playersModelWrap"], .content-wrapper, #mainContainer'), false);
  assert.match(src, /Core\.queryFirstSelector\(document, Core\.ATTACK_BANNER_HOST_SELECTORS\)/);
  assert.match(src, /Never mount into #mainContainer/);
  assert.match(src, /\.twin-attack-banner \{[\s\S]*?align-self: flex-start;[\s\S]*?width: 100%;[\s\S]*?height: auto;/);
  assert.match(src, /\.content-wrapper:has\(> #twin-attack-banner\)/);
  assert.match(src, /@media \(max-width: 640px\) \{\s*\.twin-attack-banner/);
  assert.match(src, /twin-report-bug/);
  assert.match(src, /twin-copy-diag/);
  assert.match(src, /data-twin-key-btn/);
});

test('v1.9.3: profile card host prefers .profile-wrapper over .content-wrapper', () => {
  const root = {
    querySelector(sel) {
      if (sel === '.profile-wrapper') return { id: 'profile-wrapper' };
      if (sel === '#profileroot') return { id: 'profileroot' };
      if (sel === '.content-wrapper') return { id: 'content' };
      return null;
    },
  };
  assert.deepEqual(Core.PROFILE_CARD_HOST_SELECTORS, [
    '.profile-wrapper',
    '#profileroot',
    '.content-wrapper',
  ]);
  assert.equal(Core.queryFirstSelector(root, Core.PROFILE_CARD_HOST_SELECTORS).id, 'profile-wrapper');
  const fallback = {
    querySelector(sel) { return sel === '.content-wrapper' ? { id: 'content' } : null; },
  };
  assert.equal(Core.queryFirstSelector(fallback, Core.PROFILE_CARD_HOST_SELECTORS).id, 'content');
});

test('Paying crimes still count when graffiti or search-for-cash is excluded', () => {
  const nowSec = 1798000000;
  const jailedTs = nowSec - 10 * 86400;
  const base = { vandalism: 100, theft: 50, counterfeiting: 0, fraud: 10, illicitservices: 0, cybercrime: 0, criminaloffenses: 160 };
  const cur = { vandalism: 400, theft: 250, counterfeiting: 0, fraud: 30, illicitservices: 0, cybercrime: 0, criminaloffenses: 680 };
  const mixed = Core.estimateWarrant({
    cur, base, pre: base, jailedTimestamp: jailedTs, nowSec, version: 'v2',
    skills: { arson: 2, graffiti: 80, shoplifting: 4, pickpocketing: 3, burglary: 2, search_for_cash: 70, scamming: 40 },
  });
  // Vandalism 300 and theft 200 are left out. Fraud 20 * 47365 * 0.20 = 189,460.
  assert.equal(mixed.mid, 189460);
  assert.equal(mixed.tier, 'maybe');

  const cached = Core.estimateFromRaw({
    cur: { vandalism: 400, theft: 0, counterfeiting: 0, fraud: 0, illicitservices: 0, cybercrime: 0, criminaloffenses: 400 },
    base: { vandalism: 100, theft: 0, counterfeiting: 0, fraud: 0, illicitservices: 0, cybercrime: 0, criminaloffenses: 100 },
    pre: { vandalism: 100, theft: 0, counterfeiting: 0, fraud: 0, illicitservices: 0, cybercrime: 0, criminaloffenses: 100 },
    jailedTimestamp: jailedTs, version: 'v2', hasV2: true,
    skills: { arson: 1, graffiti: 55 },
  }, 'Okay', nowSec);
  assert.equal(cached.mid, 0);
});

test('A $0 graffiti estimate sorts low and Hide Not Worth It can hide it', () => {
  const nowSec = 1798000000;
  const jailedTs = nowSec - 10 * 86400;
  const graffiti = Core.estimateWarrant({
    cur: { vandalism: 500, theft: 0, counterfeiting: 0, fraud: 0, illicitservices: 0, cybercrime: 0, criminaloffenses: 500 },
    base: { vandalism: 100, theft: 0, counterfeiting: 0, fraud: 0, illicitservices: 0, cybercrime: 0, criminaloffenses: 100 },
    pre: { vandalism: 100, theft: 0, counterfeiting: 0, fraud: 0, illicitservices: 0, cybercrime: 0, criminaloffenses: 100 },
    jailedTimestamp: jailedTs, nowSec, version: 'v2',
    skills: { arson: 3, graffiti: 90 },
  });
  const paying = Core.estimateWarrant({
    cur: { vandalism: 0, theft: 0, counterfeiting: 0, fraud: 40, illicitservices: 0, cybercrime: 0, criminaloffenses: 40 },
    base: { vandalism: 0, theft: 0, counterfeiting: 0, fraud: 10, illicitservices: 0, cybercrime: 0, criminaloffenses: 10 },
    pre: { vandalism: 0, theft: 0, counterfeiting: 0, fraud: 10, illicitservices: 0, cybercrime: 0, criminaloffenses: 10 },
    jailedTimestamp: jailedTs, nowSec, version: 'v2', skills: { scamming: 40 },
  });
  const rows = [
    { id: 'g', origIdx: 0, domStatus: 'Okay', estimate: graffiti },
    { id: 'p', origIdx: 1, domStatus: 'Okay', estimate: paying },
  ];
  const sorted = Core.filterAndSortRows(rows, { sortBy: 'warrant_desc', hideNotWorthIt: false, hideInactive30d: false, hideTraveling: false });
  assert.deepEqual(sorted.visible.map((r) => r.id), ['p', 'g']);
  const hidden = Core.filterAndSortRows(rows, { sortBy: 'warrant_desc', hideNotWorthIt: true, hideInactive30d: false, hideTraveling: false });
  assert.deepEqual(hidden.visible.map((r) => r.id), ['p']);
});

test('v1.8.1: hide under 50 non-vandalism crimes in 7 days', () => {
  const nowSec = 1798000000;
  const snapTs = nowSec - 7 * 86400;
  const snap = Core.parseRecentCrimesSnapshot({
    personalstats: [
      { name: 'criminaloffenses', value: 400, timestamp: snapTs },
      { name: 'vandalism', value: 40, timestamp: snapTs },
    ],
  });
  assert.equal(snap.count, 400);
  assert.equal(snap.vandalism, 40);
  assert.equal(snap.timestamp, snapTs);
  const omittedHist = Core.parseRecentCrimesSnapshot({
    personalstats: [{ name: 'criminaloffenses', value: 400, timestamp: snapTs }],
  });
  assert.equal(omittedHist.count, 400);
  assert.equal(omittedHist.vandalism, 0);
  assert.equal(Core.parseRecentCrimesSnapshot({ personalstats: [] }), null);
  assert.equal(Core.parseRecentCrimesSnapshot({ personalstats: null }), null);
  assert.equal(Core.parseRecentCrimesSnapshot({
    personalstats: [{ name: 'vandalism', value: 4, timestamp: snapTs }],
  }), null);
  assert.equal(Core.recentCrimesDelta({ criminaloffenses: 449, vandalism: 40 }, snap, nowSec), 49);
  assert.equal(Core.recentCrimesDelta({ criminaloffenses: 450, vandalism: 40 }, snap, nowSec), 50);
  assert.equal(Core.recentCrimesDelta({ criminaloffenses: 449, vandalism: 40 }, { count: 400, vandalism: 40, timestamp: nowSec - 60 }, nowSec), 49);
  assert.equal(Core.recentCrimesDelta({ criminaloffenses: 449 }, snap, nowSec), null);
  assert.equal(Core.recentCrimesDelta(null, snap, nowSec), null);

  const rows = [
    { id: '49', origIdx: 0, domStatus: 'Okay', estimate: { status: 'ok', tier: 'worth', mid: 800000, version: 'v2', offenses7d: 49 } },
    { id: '50', origIdx: 1, domStatus: 'Okay', estimate: { status: 'ok', tier: 'worth', mid: 800000, version: 'v2', offenses7d: 50 } },
    { id: 'unk', origIdx: 2, domStatus: 'Okay', estimate: { status: 'ok', tier: 'worth', mid: 800000, version: 'v2' } },
    { id: 'v1', origIdx: 3, domStatus: 'Okay', estimate: { status: 'ok', tier: 'high', mid: 2342926, version: 'v1', v1Prior: true, offenses7d: 0 } },
  ];
  const on = Core.filterAndSortRows(rows, {
    hideTraveling: false, hideInactive30d: false, hideUnder85Crimes7d: true, nowSec,
  });
  assert.deepEqual(on.visible.map((r) => r.id), ['50', 'unk', 'v1']);
  const off = Core.filterAndSortRows(rows, {
    hideTraveling: false, hideInactive30d: false, hideUnder85Crimes7d: false, nowSec,
  });
  assert.deepEqual(off.visible.map((r) => r.id), ['49', '50', 'unk', 'v1']);

  assert.equal(Core.mergeSettings(null).hideUnder85Crimes7d, true);
  assert.equal(Core.mergeSettings({ hideUnder85Crimes7d: false }).hideUnder85Crimes7d, false);

  const oldCache = {
    cur: { criminaloffenses: 500 },
    hasV2: true,
    version: 'v2',
  };
  assert.equal(Core.recentCrimesNeedsRefresh(oldCache, nowSec), true);
  const freshCache = {
    cur: { criminaloffenses: 500, vandalism: 40 },
    hasV2: true,
    version: 'v2',
    offenses7d: 100,
    offenses7dNow: 500,
    offenses7dVandalismNow: 40,
    offenses7dRule: Core.RECENT_CRIMES_RULE,
    offenses7dSnapshotTs: snapTs,
    offenses7dFetchedAt: nowSec,
  };
  assert.equal(Core.recentCrimesNeedsRefresh(freshCache, nowSec), false);
  assert.equal(Core.recentCrimesNeedsRefresh(Object.assign({}, freshCache, { offenses7dRule: 1 }), nowSec), true);
  assert.equal(Core.recentCrimesNeedsRefresh(Object.assign({}, freshCache, { cur: { criminaloffenses: 520, vandalism: 40 } }), nowSec), true);
  assert.equal(Core.recentCrimesNeedsRefresh({ hasV2: false, version: 'v1', cur: {} }, nowSec), false);

  const fromOld = Core.estimateFromRaw({
    cur: { vandalism: 10, theft: 10, counterfeiting: 0, fraud: 0, illicitservices: 0, cybercrime: 0, criminaloffenses: 20 },
    base: { vandalism: 0, theft: 0, counterfeiting: 0, fraud: 0, illicitservices: 0, cybercrime: 0, criminaloffenses: 0 },
    jailedTimestamp: nowSec - 10 * 86400,
    version: 'v2',
    hasV2: true,
  }, 'Okay', nowSec);
  assert.equal(fromOld.offenses7d, null);
  assert.equal(Core.passesRecentCrimesFilter({ estimate: fromOld }, true), true);

  const olderTs = nowSec - Math.round(8.95 * 86400);
  const older = { count: 400, vandalism: 40, timestamp: olderTs };
  assert.equal(Core.recentCrimesDelta({ criminaloffenses: 418, vandalism: 40 }, older, nowSec), 18);
  assert.equal(Core.passesRecentCrimesFilter({
    estimate: { status: 'ok', tier: 'worth', mid: 800000, version: 'v2', offenses7d: 18 },
  }, true), false);
  assert.equal(Core.recentCrimesDelta({ criminaloffenses: 450, vandalism: 40 }, older, nowSec), 50);
  assert.equal(Core.passesRecentCrimesFilter({
    estimate: { status: 'ok', tier: 'worth', mid: 800000, version: 'v2', offenses7d: 50 },
  }, true), true);
  assert.equal(Core.passesRecentCrimesFilter({
    estimate: { status: 'ok', tier: 'worth', mid: 800000, version: 'v2', offenses7d: null },
  }, true), true);

  const olderLookup = {
    cur: { criminaloffenses: 418, vandalism: 40 },
    hasV2: true,
    version: 'v2',
    offenses7d: 18,
    offenses7dNow: 418,
    offenses7dVandalismNow: 40,
    offenses7dRule: Core.RECENT_CRIMES_RULE,
    offenses7dSnapshotTs: olderTs,
    offenses7dFetchedAt: nowSec,
  };
  assert.equal(Core.recentCrimesNeedsRefresh(olderLookup, nowSec), false);
  assert.equal(Core.recentCrimesNeedsRefresh(olderLookup, nowSec + 3600), false);
  assert.equal(Core.recentCrimesNeedsRefresh(olderLookup, nowSec + 86400), true);

  const elevenDays = nowSec - 11 * 86400;
  function figure(totalRise, vandalismRise, snapTs) {
    return Core.recentCrimesDelta(
      { criminaloffenses: 1000 + totalRise, vandalism: 100 + vandalismRise },
      { count: 1000, vandalism: 100, timestamp: snapTs },
      nowSec
    );
  }
  // 2359203: +87 total, all vandalism, snapshot about 11 days old.
  assert.equal(figure(87, 87, elevenDays), 0);
  assert.equal(Core.passesRecentCrimesFilter({ estimate: { status: 'ok', version: 'v2', offenses7d: 0 } }, true), false);
  // 3794771: +17 cybercrime.
  assert.equal(figure(17, 0, snapTs), 17);
  assert.equal(Core.passesRecentCrimesFilter({ estimate: { status: 'ok', version: 'v2', offenses7d: 17 } }, true), false);
  // 3237598: +18 total, 2 vandalism.
  assert.equal(figure(18, 2, snapTs), 16);
  assert.equal(Core.passesRecentCrimesFilter({ estimate: { status: 'ok', version: 'v2', offenses7d: 16 } }, true), false);
  // 4370467: +183, no vandalism.
  assert.equal(figure(183, 0, snapTs), 183);
  assert.equal(Core.passesRecentCrimesFilter({ estimate: { status: 'ok', version: 'v2', offenses7d: 183 } }, true), true);
  // Past arrests bottomed out at 57.
  assert.equal(Core.passesRecentCrimesFilter({ estimate: { status: 'ok', version: 'v2', offenses7d: 57 } }, true), true);
});

test('v1.8.1: omitted vandalism is 0, and old last-change timestamps still count', () => {
  const nowSec = 1798000000;
  const snapTs = nowSec - 7 * 86400;
  const oldTs = nowSec - 400 * 86400;

  const currentArray = Core.parsePersonalStatsArray({
    personalstats: [{ name: 'criminaloffenses', value: 1188, timestamp: nowSec }],
  });
  assert.equal(currentArray.map.criminaloffenses, 1188);
  assert.equal(currentArray.map.vandalism, 0);
  assert.equal(currentArray.hasV2, true);

  const currentCombined = Core.parsePersonalStatsArray({
    personalstats: { criminaloffenses: 1188, theft: 20 },
    profile: { last_action: { timestamp: nowSec - 9 } },
  });
  assert.equal(currentCombined.map.criminaloffenses, 1188);
  assert.equal(currentCombined.map.vandalism, 0);
  assert.equal(currentCombined.hasV2, true);

  const crimes10 = Core.parsePersonalStatsArray({
    personalstats: [{ name: 'jailed', value: 12, timestamp: nowSec }],
  });
  assert.equal(Object.prototype.hasOwnProperty.call(crimes10.map, 'vandalism'), false);
  assert.equal(crimes10.hasV2, false);

  // 4608226: never did vandalism. Torn returns only criminaloffenses, 1188 now and 1137 seven days ago.
  const histOnlyOffenses = Core.parseRecentCrimesSnapshot({
    personalstats: [{ name: 'criminaloffenses', value: 1137, timestamp: oldTs }],
  });
  assert.equal(histOnlyOffenses.count, 1137);
  assert.equal(histOnlyOffenses.vandalism, 0);
  const rise51 = Core.recentCrimesDelta(currentArray.map, histOnlyOffenses, nowSec);
  assert.equal(rise51, 51);
  assert.equal(Core.passesRecentCrimesFilter({
    estimate: { status: 'ok', version: 'v2', offenses7d: rise51 },
  }, true), true);

  const under50Hist = Core.parseRecentCrimesSnapshot({
    personalstats: { criminaloffenses: { value: 1140, timestamp: oldTs } },
  });
  assert.equal(under50Hist.vandalism, 0);
  const rise48 = Core.recentCrimesDelta({ criminaloffenses: 1188 }, under50Hist, nowSec);
  assert.equal(rise48, 48);
  assert.equal(Core.passesRecentCrimesFilter({
    estimate: { status: 'ok', version: 'v2', offenses7d: rise48 },
  }, true), false);

  const at50 = Core.recentCrimesDelta(
    { criminaloffenses: 1188 },
    Core.parseRecentCrimesSnapshot({
      personalstats: [{ name: 'criminaloffenses', value: 1138, timestamp: oldTs }],
    }),
    nowSec
  );
  assert.equal(at50, 50);
  assert.equal(Core.passesRecentCrimesFilter({
    estimate: { status: 'ok', version: 'v2', offenses7d: at50 },
  }, true), true);

  // Vandalism absent historically, present now: rise is offenses minus the new vandalism.
  const startedVandalism = Core.recentCrimesDelta(
    { criminaloffenses: 1200, vandalism: 12 },
    Core.parseRecentCrimesSnapshot({
      personalstats: [{ name: 'criminaloffenses', value: 1140, timestamp: snapTs }],
    }),
    nowSec
  );
  assert.equal(startedVandalism, 48);
  assert.equal(Core.passesRecentCrimesFilter({
    estimate: { status: 'ok', version: 'v2', offenses7d: startedVandalism },
  }, true), false);

  const veryOld = Core.parseRecentCrimesSnapshot({
    personalstats: [
      { name: 'criminaloffenses', value: 27311, timestamp: oldTs },
      { name: 'vandalism', value: 80, timestamp: nowSec - 800 * 86400 },
    ],
  });
  assert.equal(veryOld.count, 27311);
  assert.equal(veryOld.vandalism, 80);
  assert.equal(Core.recentCrimesDelta({ criminaloffenses: 27340, vandalism: 80 }, veryOld, nowSec), 29);
  assert.equal(Core.passesRecentCrimesFilter({
    estimate: { status: 'ok', version: 'v2', offenses7d: 29 },
  }, true), false);

  assert.equal(Core.parseRecentCrimesSnapshot(null), null);
  assert.equal(Core.recentCrimesDelta({ criminaloffenses: 1188, vandalism: 0 }, null, nowSec), null);
  assert.equal(Core.recentCrimesNeedsRefresh({
    cur: { criminaloffenses: 1188 },
    hasV2: true,
    version: 'v2',
    offenses7d: 48,
    offenses7dNow: 1188,
    offenses7dVandalismNow: 0,
    offenses7dRule: Core.RECENT_CRIMES_RULE,
    offenses7dFetchedAt: nowSec,
  }, nowSec), false);
});


for (const t of queuedTests) {
  await t.fn();
  passed++;
  console.log('PASS:', t.name);
}

console.log(`\nAll ${passed} test suites passed!`);

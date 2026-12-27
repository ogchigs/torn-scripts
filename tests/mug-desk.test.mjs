import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  emptyBillingState,
  hydrateBillingState,
  recordPaymentSyncError,
  recordPaymentSyncOk,
  shouldSendPaymentAlert,
  markPaymentAlertSent,
  formatPaymentSyncError,
  paymentSyncStatus,
  licenseStatus,
  grantSubscription,
  PAYMENT_ERROR_16,
  PAYMENT_ALERT_INTERVAL_SEC,
} from '../radar-worker/src/core.js';

const require = createRequire(import.meta.url);
const Core = require('../mug-desk.user.js');
const source = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'mug-desk.user.js'), 'utf8');
const workerSource = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'radar-worker', 'src', 'index.js'), 'utf8');

function mockSeatEl(opts) {
  const href = opts.href || '';
  const anchors = href
    ? [{
      href,
      getAttribute: (name) => (name === 'href' ? href : null),
    }]
    : [];
  return {
    id: opts.id || '',
    dataset: opts.dataset || {},
    children: opts.children || anchors,
    getAttribute: (name) => {
      if (opts.attrs && opts.attrs[name] != null) return opts.attrs[name];
      if (name === 'data-user-id' && opts.dataset && opts.dataset.userId) return opts.dataset.userId;
      if (name === 'data-player-id' && opts.dataset && opts.dataset.playerId) return opts.dataset.playerId;
      return null;
    },
    querySelectorAll: () => anchors,
  };
}

function seat(partial) {
  return Object.assign({
    id: '',
    name: '',
    userId: null,
    stack: 0,
    isHero: false,
  }, partial);
}

test('Barracuda 1.5.12 stays DOM-only on RR and Hold\'em pages', () => {
  assert.equal(Core.VERSION, '1.5.12');
  assert.match(source, /@version\s+1\.5\.12/);
  assert.match(source, /VERSION = '1\.5\.12'/);
  assert.match(source, /Barracuda/);
  assert.match(source, /2 Xanax = 30 days/);
  assert.match(source, /1 Xanax = 15 days/);
  assert.match(source, /@match\s+https:\/\/www\.torn\.com\/\*/);
  assert.match(source, /sid=holdem/);
  assert.match(source, /requestAnimationFrame/);
  assert.match(source, /rrState\.rafPending/);
  assert.match(source, /mugdesk-rr-banner/);
  assert.match(source, /mugdesk-rr-attack/);
  assert.match(source, /rrAutoWatchMin/);
  assert.match(source, /pokerExitMin/);
  assert.match(source, /page\.php\?sid=attack&user2ID=/);
  assert.doesNotMatch(source, /loader\.php\?sid=attack/);
  assert.doesNotMatch(source, /\.innerHTML\s*=/);
  assert.doesNotMatch(source, /fetch\s*\(\s*['"]https:\/\/www\.torn\.com/);
  assert.match(source, /mugdesk-stat-pill/);
  assert.match(source, /mugdesk-rr-stat/);
  assert.match(source, /formatStatEstimate/);
  assert.match(source, /renderMugBanners\(\)/);
  assert.match(source, /paintRrButtons\(\)/);
  assert.match(source, /renderPokerExits\(\)/);
  assert.match(source, /hashchange/);
  assert.match(source, /popstate/);
  assert.match(source, /pokerState\.roomKey/);
  assert.match(source, /pokerState\.tracker = Core\.emptyExitTracker\(\)/);
  assert.doesNotMatch(source, /\.click\s*\(/);
});

test('Attack links use Torn page.php and JSON errors stay readable', () => {
  assert.equal(Core.attackUrl('2133812'), 'https://www.torn.com/page.php?sid=attack&user2ID=2133812');
  assert.equal(Core.profileUrl('2133812'), 'https://www.torn.com/profiles.php?XID=2133812');
  assert.doesNotMatch(source, /loader\.php/);
  assert.doesNotMatch(source, /imarket\.php|userlist\.php|hospitalview\.php|russianRouletteData\.php|casino\.php/);

  const retired = Core.describeTornJsonError({
    error: 'This endpoint is no longer available. Please use the new endpoints instead (page.php).',
  });
  assert.equal(retired.action, 'wait');
  assert.match(retired.message, /page\.php/);
  assert.doesNotMatch(retired.message, /\{/);
  assert.doesNotMatch(retired.message, /"error"/);

  const spaced = Core.describeTornJsonError({
    error: 'This endpoint is no longer available. Please use the new endpoints instead (page.php).',
  });
  assert.doesNotMatch(JSON.stringify(spaced), /This endpoint is no longer available/);

  const keyed = Core.describeTornJsonError({ error: { code: 2, error: 'Incorrect key' } });
  assert.equal(keyed.action, 'stop');
  assert.match(keyed.message, /API key/);

  const plain = Core.describeTornJsonError({ error: 'Player is in hospital' });
  assert.equal(plain.message, 'Torn said: Player is in hospital');
  assert.equal(Core.tornErrorText({ error: 'nested' }), 'nested');
});

test('formatBsEstimate prefers the human string and falls back to compact K/M/B/T', () => {
  assert.equal(Core.formatBsEstimate({ bs_estimate_human: '450M', bs_estimate: 1 }), '450M');
  assert.equal(Core.formatBsEstimate({ bsHuman: '1.2B' }), '1.2B');
  assert.equal(Core.formatBsEstimate({ bs_estimate_human: '85k' }), '85k');
  assert.equal(Core.formatBsEstimate({ bs_estimate: 450000000 }), '450M');
  assert.equal(Core.formatBsEstimate({ bsEstimate: 1200000000 }), '1.2B');
  assert.equal(Core.formatBsEstimate({ bs_estimate: 85000 }), '85K');
  assert.equal(Core.formatBsEstimate({ bs_estimate_human: '   ' }), '');
  assert.equal(Core.formatBsEstimate({}), '');
  assert.equal(Core.formatBsEstimate(null), '');
});

test('formatStatEstimate combines battle stats and Fair Fight', () => {
  assert.equal(Core.formatStatEstimate({ bs_estimate_human: '450M', fair_fight: 2.15 }), 'Est 450M · FF 2.15');
  assert.equal(Core.formatStatEstimate({ bs_estimate: 1200000000, fairFight: 3.5 }), 'Est 1.2B · FF 3.50');
  assert.equal(Core.formatStatEstimate({ bs_estimate_human: '85k' }), 'Est 85k');
  assert.equal(Core.formatStatEstimate({ fair_fight: 2.1 }), 'FF 2.10');
  assert.equal(Core.formatStatEstimate({}), '');
  assert.equal(Core.formatStatEstimate(null), '');
  assert.equal(Core.ffTier(2.1), 'safe');
  assert.equal(Core.ffTier(3.0), 'mid');
  assert.equal(Core.ffTier(4.2), 'hot');
});

test('autoWatchRrGames watches games at or above the threshold and respects Off', () => {
  const games = [
    { key: '1:20000000', id: '1', name: 'High', bet: 20000000 },
    { key: '2:10000000', id: '2', name: 'Edge', bet: 10000000 },
    { key: '3:5000000', id: '3', name: 'Low', bet: 5000000 },
  ];
  const watched = Core.autoWatchRrGames(games, [], 10000000, 50);
  assert.deepEqual(watched.map((g) => g.id), ['1', '2']);
  assert.equal(watched[0].auto, true);
  assert.equal(watched[0].seen, true);

  const again = Core.autoWatchRrGames(games, watched, 10000000, 60);
  assert.equal(again.length, 2);

  const off = Core.autoWatchRrGames(games, [], 0, 70);
  assert.deepEqual(off, []);
});

test('finishedRrGames detects departed watched games and estimates the 2x pot mug', () => {
  const auto = { key: '11:10000000', id: '11', name: 'AutoAce', bet: 10000000, seen: true, alerted: false, auto: true };
  const manual = { key: '22:5000000', id: '22', name: 'ManualMia', bet: 5000000, seen: true, alerted: false };
  const stillThere = { key: '33:10000000', id: '33', name: 'Stay', bet: 10000000, seen: true, alerted: false };
  const already = { key: '44:10000000', id: '44', name: 'Done', bet: 10000000, seen: true, alerted: true };
  const live = new Set([stillThere.key]);
  const finished = Core.finishedRrGames([auto, manual, stillThere, already], live);
  assert.deepEqual(finished.map((g) => g.id), ['11', '22']);
  assert.equal(finished[0].pot, 20000000);
  assert.equal(finished[0].mugMin, Core.mugEstimate({ cash: 20000000 }).low);
  assert.equal(finished[0].mugMax, Core.mugEstimate({ cash: 20000000 }).high);
  assert.equal(finished[1].pot, 10000000);
  assert.equal(Core.shouldDelayRrFinish(3, 0), true);
  assert.equal(Core.shouldDelayRrFinish(2, 0), false);
  assert.equal(Core.shouldDelayRrFinish(5, 1), false);
});

test('extractSeatUserId reads XID anchors, data ids, and player-<userId> while ignoring slot numbers', () => {
  assert.equal(Core.extractSeatUserId(mockSeatEl({
    id: 'player-3',
    href: 'https://www.torn.com/profiles.php?XID=2133812',
  })), '2133812');
  assert.equal(Core.extractSeatUserId(mockSeatEl({
    id: 'player-seat-left',
    attrs: { 'data-user-id': '998877' },
  })), '998877');
  assert.equal(Core.extractSeatUserId(mockSeatEl({
    id: 'player-seat-right',
    dataset: { playerId: '445566' },
  })), '445566');
  assert.equal(Core.extractSeatUserId({ id: 'player-2133812' }), '2133812');
  assert.equal(Core.extractSeatUserId({ id: 'player-3' }), null);
  assert.equal(Core.extractSeatUserId({ id: 'player-9' }), null);
  assert.equal(Core.extractSeatUserId(null), null);
});

test('detectTableExits waits two missing ticks, computes mug range and attack URL, and honors filters', () => {
  const hero = seat({ id: 'player-1', name: 'Hero', userId: '111111', stack: 9000000, isHero: true });
  const rich = seat({ id: 'player-2133812', name: 'CashoutCarl', userId: '2133812', stack: 12000000 });
  const poor = seat({ id: 'player-222', name: 'ShortStack', userId: '222222', stack: 1500000 });
  const broke = seat({ id: 'player-333', name: 'BustedBob', userId: '333333', stack: 0 });
  const table = [hero, rich, poor, broke];
  const withoutRich = [hero, poor, broke];
  const opts = {
    tracker: Core.emptyExitTracker(),
    minExitCash: 5000000,
    now: 1000,
  };

  assert.deepEqual(Core.detectTableExits([], table, opts), []);
  assert.deepEqual(Core.detectTableExits(table, withoutRich, Object.assign({}, opts, { now: 1400 })), []);
  const fired = Core.detectTableExits(withoutRich, withoutRich, Object.assign({}, opts, { now: 1800 }));
  assert.equal(fired.length, 1);
  assert.equal(fired[0].name, 'CashoutCarl');
  assert.equal(fired[0].userId, '2133812');
  assert.equal(fired[0].stack, 12000000);
  assert.equal(fired[0].mugMin, Math.round(12000000 * 0.05));
  assert.equal(fired[0].mugMax, Math.round(12000000 * 0.10));
  assert.equal(fired[0].attackUrl, 'https://www.torn.com/page.php?sid=attack&user2ID=2133812');
  assert.equal(fired[0].profileUrl, 'https://www.torn.com/profiles.php?XID=2133812');

  const heroLeave = Core.emptyExitTracker();
  const heroOpts = { tracker: heroLeave, minExitCash: 5000000, now: 2000 };
  Core.detectTableExits([], table, heroOpts);
  Core.detectTableExits(table, [rich, poor, broke], Object.assign({}, heroOpts, { now: 2400 }));
  assert.deepEqual(Core.detectTableExits([rich, poor, broke], [rich, poor, broke], Object.assign({}, heroOpts, { now: 2800 })), []);

  const bust = Core.emptyExitTracker();
  const bustOpts = { tracker: bust, minExitCash: 5000000, now: 3000 };
  Core.detectTableExits([], table, bustOpts);
  Core.detectTableExits(table, [hero, rich, poor], Object.assign({}, bustOpts, { now: 3400 }));
  assert.deepEqual(Core.detectTableExits([hero, rich, poor], [hero, rich, poor], Object.assign({}, bustOpts, { now: 3800 })), []);

  const low = Core.emptyExitTracker();
  const lowOpts = { tracker: low, minExitCash: 5000000, now: 4000 };
  Core.detectTableExits([], table, lowOpts);
  Core.detectTableExits(table, [hero, rich, broke], Object.assign({}, lowOpts, { now: 4400 }));
  assert.deepEqual(Core.detectTableExits([hero, rich, broke], [hero, rich, broke], Object.assign({}, lowOpts, { now: 4800 })), []);

  const unmount = Core.emptyExitTracker();
  const unmountOpts = { tracker: unmount, minExitCash: 5000000, now: 5000 };
  Core.detectTableExits([], table, unmountOpts);
  assert.deepEqual(Core.detectTableExits(table, [], Object.assign({}, unmountOpts, { now: 5400 })), []);
  assert.deepEqual(Core.detectTableExits([], [], Object.assign({}, unmountOpts, { now: 5800 })), []);

  const cool = Core.emptyExitTracker();
  const coolOpts = { tracker: cool, minExitCash: 5000000, now: 6000 };
  Core.detectTableExits([], table, coolOpts);
  Core.detectTableExits(table, withoutRich, Object.assign({}, coolOpts, { now: 6400 }));
  const first = Core.detectTableExits(withoutRich, withoutRich, Object.assign({}, coolOpts, { now: 6800 }));
  assert.equal(first.length, 1);
  Core.detectTableExits(withoutRich, table, Object.assign({}, coolOpts, { now: 7200 }));
  Core.detectTableExits(table, withoutRich, Object.assign({}, coolOpts, { now: 7600 }));
  const second = Core.detectTableExits(withoutRich, withoutRich, Object.assign({}, coolOpts, { now: 8000 }));
  assert.deepEqual(second, []);
  Core.detectTableExits(withoutRich, table, Object.assign({}, coolOpts, { now: 98000 }));
  Core.detectTableExits(table, withoutRich, Object.assign({}, coolOpts, { now: 98400 }));
  const afterCool = Core.detectTableExits(withoutRich, withoutRich, Object.assign({}, coolOpts, { now: 98800 }));
  assert.equal(afterCool.length, 1);

  const logged = Core.emptyExitTracker();
  const logOpts = {
    tracker: logged,
    minExitCash: 5000000,
    now: 10000,
    logLines: ['CashoutCarl left the table'],
  };
  Core.detectTableExits([], table, Object.assign({}, logOpts, { logLines: [] }));
  const instant = Core.detectTableExits(table, withoutRich, logOpts);
  assert.equal(instant.length, 1);
  assert.equal(instant[0].name, 'CashoutCarl');

  const off = Core.emptyExitTracker();
  const offOpts = { tracker: off, minExitCash: 0, now: 11000 };
  Core.detectTableExits([], table, offOpts);
  Core.detectTableExits(table, withoutRich, Object.assign({}, offOpts, { now: 11400 }));
  assert.deepEqual(Core.detectTableExits(withoutRich, withoutRich, Object.assign({}, offOpts, { now: 11800 })), []);
});

test('spectating tables still detect high-stakes poker exits', () => {
  const seats = [
    seat({ name: 'Alpha', userId: '200001', stack: 8000000 }),
    seat({ name: 'Bravo', userId: '200002', stack: 7000000 }),
    seat({ name: 'Charlie', userId: '200003', stack: 9000000 }),
    seat({ name: 'Delta', userId: '200004', stack: 6000000 }),
    seat({ name: 'Echo', userId: '200005', stack: 5000000 }),
    seat({ name: 'Foxtrot', userId: '200006', stack: 7000000 }),
  ];
  const opts = { tracker: Core.emptyExitTracker(), minExitCash: 5000000, now: 1000 };
  Core.detectTableExits([], seats, opts);
  const remaining = seats.filter((s) => s.name !== 'Charlie');
  Core.detectTableExits(seats, remaining, Object.assign({}, opts, { now: 1400 }));
  const fired = Core.detectTableExits(remaining, remaining, Object.assign({}, opts, { now: 1800 }));
  assert.equal(fired.length, 1);
  assert.equal(fired[0].name, 'Charlie');
  assert.equal(fired[0].attackUrl, 'https://www.torn.com/page.php?sid=attack&user2ID=200003');
});

test('pokerRoomKey combines href, hash, and table title text', () => {
  const high = Core.pokerRoomKey({
    href: 'https://www.torn.com/page.php?sid=holdem#/table/high',
    hash: '#/table/high',
    title: '  High  Stakes  ',
    header: 'Hold\'em',
    stakes: '$50,000 / $100,000',
  });
  const low = Core.pokerRoomKey({
    href: 'https://www.torn.com/page.php?sid=holdem#/table/low',
    hash: '#/table/low',
    title: '$200k table',
  });
  assert.match(high, /sid=holdem/);
  assert.match(high, /#\/table\/high/);
  assert.match(high, /high stakes/);
  assert.notEqual(high, low);
  assert.equal(
    Core.pokerRoomKey({ href: 'https://www.torn.com/page.php?sid=holdem', hash: '#A', title: 'Room' }),
    Core.pokerRoomKey({ href: 'https://www.torn.com/page.php?sid=holdem', hash: '#a', title: '  room  ' }),
  );
});

test('switching Hold\'em rooms emits zero poker exit alerts across multiple ticks', () => {
  const hero = seat({ name: 'Hero', userId: '111111', stack: 4000000, isHero: true });
  const highRoom = [
    hero,
    seat({ name: 'Der_Alex', userId: '310001', stack: 135000000 }),
    seat({ name: 'starczy', userId: '310002', stack: 32800000 }),
  ];
  const lowRoom = [
    seat({ name: 'Ninja3113', userId: '410001', stack: 180000 }),
    seat({ name: 'Kingodong', userId: '410002', stack: 200000 }),
    seat({ name: 'xXStumpyeeXx', userId: '410003', stack: 150000 }),
    seat({ name: 'xHomeGrownx', userId: '410004', stack: 190000 }),
  ];
  const opts = { tracker: Core.emptyExitTracker(), minExitCash: 5000000, now: 1000 };
  assert.deepEqual(Core.detectTableExits([], highRoom, opts), []);
  assert.deepEqual(Core.detectTableExits(highRoom, lowRoom, Object.assign({}, opts, { now: 1400 })), []);
  assert.deepEqual(Core.detectTableExits(lowRoom, lowRoom, Object.assign({}, opts, { now: 1800 })), []);
  assert.deepEqual(Core.detectTableExits(lowRoom, lowRoom, Object.assign({}, opts, { now: 2200 })), []);
  assert.deepEqual(opts.tracker.exits, []);
  assert.deepEqual(Core.occupiedSeatIds(lowRoom).sort(), ['u:410001', 'u:410002', 'u:410003', 'u:410004']);
});

test('leaving a Hold\'em room to an empty lobby emits zero poker exit alerts', () => {
  const table = [
    seat({ name: 'Der_Alex', userId: '310001', stack: 135000000 }),
    seat({ name: 'starczy', userId: '310002', stack: 32800000 }),
    seat({ name: 'Hero', userId: '111111', stack: 9000000, isHero: true }),
  ];
  const opts = { tracker: Core.emptyExitTracker(), minExitCash: 5000000, now: 1000 };
  assert.deepEqual(Core.detectTableExits([], table, opts), []);
  assert.deepEqual(Core.detectTableExits(table, [], Object.assign({}, opts, { now: 1400 })), []);
  assert.deepEqual(Core.detectTableExits([], [], Object.assign({}, opts, { now: 1800 })), []);
  assert.deepEqual(Core.detectTableExits([], [], Object.assign({}, opts, { now: 2200 })), []);
  assert.deepEqual(opts.tracker.exits, []);
  assert.deepEqual(opts.tracker.seated, {});
});

test('changing roomKey resets the exit tracker with zero alerts', () => {
  const highRoom = [
    seat({ name: 'Der_Alex', userId: '310001', stack: 135000000 }),
    seat({ name: 'starczy', userId: '310002', stack: 32800000 }),
  ];
  const lowRoom = [
    seat({ name: 'Ninja3113', userId: '410001', stack: 180000 }),
    seat({ name: 'Kingodong', userId: '410002', stack: 200000 }),
    seat({ name: 'xXStumpyeeXx', userId: '410003', stack: 150000 }),
    seat({ name: 'xHomeGrownx', userId: '410004', stack: 190000 }),
  ];
  const highKey = Core.pokerRoomKey({
    href: 'https://www.torn.com/page.php?sid=holdem#/high',
    hash: '#/high',
    title: 'High stakes Hold\'em',
  });
  const lowKey = Core.pokerRoomKey({
    href: 'https://www.torn.com/page.php?sid=holdem#/low',
    hash: '#/low',
    title: '$200k table',
  });
  const tracker = Core.emptyExitTracker();
  const opts = { tracker, minExitCash: 5000000, now: 1000, roomKey: highKey };
  assert.deepEqual(Core.detectTableExits([], highRoom, opts), []);
  assert.equal(tracker.roomKey, highKey);
  const switched = Core.detectTableExits(highRoom, lowRoom, Object.assign({}, opts, { now: 1400, roomKey: lowKey }));
  assert.deepEqual(switched, []);
  assert.equal(tracker.roomKey, lowKey);
  assert.deepEqual(Core.detectTableExits(lowRoom, lowRoom, Object.assign({}, opts, { now: 1800, roomKey: lowKey })), []);
  assert.deepEqual(Core.detectTableExits(lowRoom, lowRoom, Object.assign({}, opts, { now: 2200, roomKey: lowKey })), []);
  assert.deepEqual(tracker.exits, []);
  assert.equal(tracker.seated['u:310001'], undefined);
  assert.ok(tracker.seated['u:410001']);
});

test('a genuine high-stakes leave still fires after two missing ticks when others stay seated', () => {
  const table = [
    seat({ name: 'Hero', userId: '111111', stack: 8000000, isHero: true }),
    seat({ name: 'Der_Alex', userId: '310001', stack: 135000000 }),
    seat({ name: 'starczy', userId: '310002', stack: 32800000 }),
    seat({ name: 'Ninja3113', userId: '410001', stack: 200000 }),
  ];
  const withoutAlex = table.filter((s) => s.name !== 'Der_Alex');
  const opts = { tracker: Core.emptyExitTracker(), minExitCash: 5000000, now: 1000, roomKey: 'holdem|#/high|high stakes' };
  assert.deepEqual(Core.detectTableExits([], table, opts), []);
  assert.deepEqual(Core.detectTableExits(table, withoutAlex, Object.assign({}, opts, { now: 1400 })), []);
  const fired = Core.detectTableExits(withoutAlex, withoutAlex, Object.assign({}, opts, { now: 1800 }));
  assert.equal(fired.length, 1);
  assert.equal(fired[0].name, 'Der_Alex');
  assert.equal(fired[0].userId, '310001');
  assert.equal(fired[0].stack, 135000000);
  assert.equal(fired[0].attackUrl, 'https://www.torn.com/page.php?sid=attack&user2ID=310001');
});

test('a two-tick table swap with brand-new seats is treated as a room switch', () => {
  const highRoom = [
    seat({ name: 'Der_Alex', userId: '310001', stack: 135000000 }),
    seat({ name: 'starczy', userId: '310002', stack: 32800000 }),
    seat({ name: 'Hero', userId: '111111', stack: 5000000, isHero: true }),
  ];
  const lowRoom = [
    seat({ name: 'Ninja3113', userId: '410001', stack: 180000 }),
    seat({ name: 'Kingodong', userId: '410002', stack: 200000 }),
  ];
  const opts = {
    tracker: Core.emptyExitTracker(),
    minExitCash: 5000000,
    now: 1000,
    logLines: ['Der_Alex left the table', 'starczy stood up'],
  };
  assert.deepEqual(Core.detectTableExits([], highRoom, Object.assign({}, opts, { logLines: [] })), []);
  assert.deepEqual(Core.detectTableExits(highRoom, lowRoom, Object.assign({}, opts, { now: 1400 })), []);
  assert.deepEqual(Core.detectTableExits(lowRoom, lowRoom, Object.assign({}, opts, { now: 1800 })), []);
  assert.deepEqual(opts.tracker.exits, []);
});

test('Barracuda subscribe UI shows numbered activation steps and a degraded-sync notice', () => {
  assert.match(source, /Save a Limited Access Torn API key in Barracuda/);
  assert.match(source, /Create a Limited Access key/);
  assert.match(source, /1 Xanax = 15 days/);
  assert.match(source, /common typos of "Barracuda" also count/);
  assert.match(source, /https:\/\/www\.torn\.com\/profiles\.php\?XID=2133812/);
  assert.match(source, /https:\/\/www\.torn\.com\/item\.php#drugs-items/);
  assert.match(source, /Wait ~1–2 minutes and tap /);
  assert.match(source, /Check Payment/);
  assert.match(source, /within 5 minutes, message /);
  assert.match(source, /https:\/\/www\.torn\.com\/messages\.php#\/p=compose&XID=2133812/);
  assert.match(source, /subscribe-steps/);
  assert.match(source, /paymentSyncOk/);
  assert.match(source, /Auto-credit sync is temporarily offline/);
  assert.match(source, /subscribe-sync-warn/);
  assert.match(source, /\/health/);
});

test('Settings subscription balance shows status, remaining time, expiry, and totalXanax', () => {
  assert.match(source, /Subscription \/ Balance/);
  assert.match(source, /Check Payment/);
  assert.match(source, /Xanax credited/);
  assert.match(source, /with message barracuda/);
  assert.match(source, /licenseBalanceView/);
  assert.match(source, /\/auth\/status/);
  assert.match(workerSource, /\/auth\/status/);
  assert.match(workerSource, /\/billing\/status/);
  assert.match(workerSource, /totalXanax: license\.totalXanax/);

  const now = 1_700_000_000;
  const active = Core.licenseBalanceView({
    active: true,
    owner: false,
    expiresAt: now + (2 * 86400) + (5 * 3600),
    totalXanax: 3,
  }, now);
  assert.equal(active.status, 'Active');
  assert.equal(active.daysLeft, 2);
  assert.equal(active.hoursLeft, 5);
  assert.equal(active.remainingText, '2d 5h');
  assert.equal(active.totalXanax, 3);
  assert.equal(active.expiresText, Core.formatLicenseExpiry(now + (2 * 86400) + (5 * 3600)));
  assert.match(active.expiresText, /TCT$/);

  const owner = Core.licenseBalanceView({ owner: true, active: true }, now);
  assert.equal(owner.status, 'Owner');
  assert.equal(owner.remainingText, 'No expiry');

  const expired = Core.licenseBalanceView({
    active: false,
    expiresAt: now - 3600,
    totalXanax: 1,
  }, now);
  assert.equal(expired.status, 'Expired');
  assert.equal(expired.remainingText, '0d 0h');
  assert.equal(expired.totalXanax, 1);
});

test('billing state hydrates payment error and alert fields', () => {
  const empty = emptyBillingState();
  assert.equal(empty.lastPaymentOkAt, 0);
  assert.equal(empty.lastPaymentError, '');
  assert.equal(empty.lastPaymentErrorAt, 0);
  assert.equal(empty.lastPaymentAlertAt, 0);

  const hydrated = hydrateBillingState({
    lastPaymentOkAt: 1700000100,
    lastPaymentError: 'Torn error 16: Full Access API key required for user logs',
    lastPaymentErrorAt: 1700000200,
    lastPaymentAlertAt: 1700000300,
  });
  assert.equal(hydrated.lastPaymentOkAt, 1700000100);
  assert.equal(hydrated.lastPaymentError, PAYMENT_ERROR_16);
  assert.equal(hydrated.lastPaymentErrorAt, 1700000200);
  assert.equal(hydrated.lastPaymentAlertAt, 1700000300);

  const healthy = hydrateBillingState({
    lastPaymentError: '',
    lastPaymentErrorAt: 99,
    lastPaymentAlertAt: 88,
  });
  assert.equal(healthy.lastPaymentError, '');
  assert.equal(healthy.lastPaymentErrorAt, 0);
  assert.equal(healthy.lastPaymentAlertAt, 0);
});

test('payment sync records errors, recovers, and rate-limits Discord alerts', () => {
  const now = 1_700_000_000;
  assert.equal(
    formatPaymentSyncError({ tornCode: 16, tornError: { code: 16, error: 'Access level too low' } }),
    PAYMENT_ERROR_16,
  );

  let state = recordPaymentSyncError(emptyBillingState(), PAYMENT_ERROR_16, now);
  assert.equal(state.lastPaymentError, PAYMENT_ERROR_16);
  assert.equal(state.lastPaymentErrorAt, now);
  assert.equal(state.lastPaymentOkAt, 0);
  assert.equal(paymentSyncStatus(state).paymentSyncOk, false);
  assert.equal(shouldSendPaymentAlert(state, now), true);

  state = markPaymentAlertSent(state, now);
  assert.equal(state.lastPaymentAlertAt, now);
  assert.equal(shouldSendPaymentAlert(state, now + 60), false);
  assert.equal(shouldSendPaymentAlert(state, now + PAYMENT_ALERT_INTERVAL_SEC), true);

  state = recordPaymentSyncOk(state, now + 120);
  assert.equal(state.lastPaymentOkAt, now + 120);
  assert.equal(state.lastPaymentError, '');
  assert.equal(state.lastPaymentErrorAt, 0);
  assert.equal(state.lastPaymentAlertAt, 0);
  assert.equal(paymentSyncStatus(state).paymentSyncOk, true);
  assert.equal(shouldSendPaymentAlert(state, now + 180), false);
});

test('license status returns totalXanax with expiresAt and daysLeft', () => {
  const now = 1_700_000_000;
  const paid = grantSubscription(emptyBillingState(), '555', 15, now, '');
  paid.subscribers['555'].totalXanax = 4;
  const license = licenseStatus(paid, '555', now, {
    ownerId: '2133812',
    ownerName: 'OGChigs',
    priceXanax: 1,
    periodDays: 15,
  });
  assert.equal(license.totalXanax, 4);
  assert.equal(license.expiresAt, now + 15 * 86400);
  assert.equal(license.daysLeft, 15);
});

function settingsPaneSource() {
  const start = source.indexOf('panes.settings = h(\'div\', null,');
  const end = source.indexOf('function feedStatusText()');
  assert.ok(start >= 0 && end > start, 'Settings pane source should be present');
  return source.slice(start, end);
}

test('Settings puts balance and Radar feed first and has no Advanced section', () => {
  const pane = settingsPaneSource();
  const balanceAt = pane.indexOf('settingsBalance');
  const feedAt = pane.indexOf('24/7 Radar Feed');
  const alertsAt = pane.indexOf('h(\'h3\', null, \'Alerts\')');
  assert.ok(balanceAt >= 0 && balanceAt < feedAt);
  assert.ok(feedAt < alertsAt);
  assert.doesNotMatch(pane, /settingsSubscribe/);
  assert.doesNotMatch(source, /h\('summary', null, 'Advanced'\)/);
  assert.doesNotMatch(source, /class: 'advanced'/);
  assert.doesNotMatch(source, /<details[^>]*\sopen/);
  assert.doesNotMatch(pane, /Custom feed URL/);
  assert.doesNotMatch(pane, /Custom access token/);
  assert.doesNotMatch(pane, /FFScouter API key/);
  assert.doesNotMatch(pane, /Save FFScouter key/);
  assert.doesNotMatch(pane, /Remove FFScouter key/);
  assert.doesNotMatch(pane, /Change these only if you were given a custom feed/);
  assert.doesNotMatch(pane, /Worker feed URL/);
  assert.doesNotMatch(pane, /Worker token/);
  assert.doesNotMatch(pane, /Bearer/);
  assert.doesNotMatch(pane, /polls the Worker/);
  assert.match(source, /url: DEFAULTS\.workerFeedUrl/);
  assert.match(source, /workerFeedUrl: 'https:\/\/mug-radar-worker\.grassyknoll\.workers\.dev\/feed'/);
});

test('Settings, balance, and Radar feed use plain-English copy', () => {
  assert.match(source, /Subscription \/ Balance/);
  assert.match(source, /To renew, send 1 Xanax to /);
  assert.match(source, /with message barracuda/);
  assert.match(source, /24\/7 Radar Feed/);
  assert.match(source, /On while Torn is open/);
  assert.match(source, /Not subscribed/);
  assert.match(source, /Connected · updated /);
  assert.match(source, /Waiting for the first update/);
  assert.match(source, /Radar feed is off/);
  assert.match(source, /Subscribe on the Radar tab to use this feed/);
  assert.match(source, /Sound and vibration/);
  assert.match(source, /Status change alerts/);
  assert.doesNotMatch(source, /Leave blank to use Check Payment/);
  assert.doesNotMatch(source, /Optional Bearer token/);
  assert.doesNotMatch(source, /Worker feed URL/);
  assert.doesNotMatch(source, /Worker token \(optional\)/);
  assert.doesNotMatch(source, /polls the Worker/);
  assert.doesNotMatch(source, /Refresh \/ Check Payment/);
  assert.match(source, /useWorkerFeed: true/);
  assert.match(source, /workerFeedUrl: 'https:\/\/mug-radar-worker\.grassyknoll\.workers\.dev\/feed'/);
  assert.match(source, /workerToken: ''/);
});

test('Barracuda UI stays isolated and keeps every main tab', () => {
  assert.match(source, /\['targets', 'Targets'\], \['radar', 'Radar'\], \['log', 'Mug log'\], \['settings', 'Settings'\]/);
  assert.match(source, /Watch RR/);
  assert.match(source, /pokerExitMin/);
  assert.match(source, /rrAutoWatchMin/);
  assert.match(source, /Check Payment/);
  assert.doesNotMatch(source, /Orca/);
  assert.doesNotMatch(source, /orca/);
  assert.match(source, /min-height: 40px/);
  assert.match(source, /@media \(max-width: 420px\)/);
  assert.match(source, /overflow-x: hidden/);
});

test('Calculator tab and calculator-only UI are removed', () => {
  assert.doesNotMatch(source, /\['calc', 'Calculator'\]/);
  assert.doesNotMatch(source, /panes\.calc/);
  assert.doesNotMatch(source, /renderCalc/);
  assert.doesNotMatch(source, /fillBuyMug/);
  assert.doesNotMatch(source, /inspectListing/);
  assert.doesNotMatch(source, /Mug math/);
  assert.doesNotMatch(source, /Buy then mug/);
  assert.doesNotMatch(source, /mug yield calculator/);
  assert.match(source, /mugEstimate/);
  assert.match(source, /buyMugMath/);
});

test('Targets rows have a Delete button that removes the saved target', () => {
  assert.match(source, /class: 'delete'/);
  assert.match(source, /}, 'Delete'\)/);
  assert.match(source, /e\.stopPropagation\(\); removeTarget\(t\.id\)/);
  assert.match(source, /store\.set\('targets', Core\.dropTarget\(targets, id\)\)/);
  assert.match(source, /renderTargets\(\)/);
  assert.match(source, /\.target \.acts \.delete/);
  const kept = Core.dropTarget([
    { id: '111', note: 'keep' },
    { id: '222', note: 'gone' },
    { id: '333', note: 'keep too' },
  ], '222');
  assert.deepEqual(kept.map((t) => t.id), ['111', '333']);
  assert.deepEqual(Core.dropTarget(kept, '999').map((t) => t.id), ['111', '333']);
  assert.deepEqual(Core.dropTarget(null, '111'), []);
});

test('Target and Radar action buttons stay compact pills on mobile and desktop', () => {
  assert.match(source, /\.acts \{ display: flex; flex-wrap: wrap; gap: 5px;/);
  assert.match(source, /\.target \.acts a\.btn, \.target \.acts button \{[\s\S]*min-height: 30px;[\s\S]*font-size: 12px;[\s\S]*border-radius: 999px;/);
  assert.match(source, /\.target \.acts \.delete \{[\s\S]*min-height: 30px;[\s\S]*border-color: transparent;/);
  assert.match(source, /\.mug button\.plain \{ min-height: 30px;/);
  assert.match(source, /@media \(max-width: 420px\) \{[\s\S]*\.target \.acts \{ gap: 4px; \}/);
  assert.match(source, /@media \(max-width: 420px\) \{[\s\S]*min-height: 28px; padding: 3px 7px; font-size: 11\.5px;/);
  assert.match(source, /class: 'target radar-row'/);
  assert.match(source, /r\.attack\.classList\.toggle\('strong'/);
  assert.doesNotMatch(source, /flex: 1 1 calc\(50% - 6px\)/);
  assert.doesNotMatch(source, /\.target \.acts a\.btn, \.target \.acts button \{ flex: 1 1 calc\(50%/);
  assert.doesNotMatch(source, /\.target \.acts \.delete \{ min-height: 44px/);
});

test('Limited Access API key is required and Public Only keys are rejected', () => {
  assert.equal(Core.LIMITED_ACCESS_LEVEL, 3);
  assert.match(Core.LIMITED_KEY_CREATE_URL, /type=3/);
  assert.match(source, /Limited Access Torn API key/);
  assert.match(source, /\/key\/info/);
  assert.match(source, /###PDA-APIKEY###/);
  assert.match(source, /@grant\s+GM_registerMenuCommand/);
  assert.match(source, /GM_registerMenuCommand\('Set Torn API Key'/);
  assert.match(source, /Set Torn API Key/);
  assert.match(source, /typeof GM_registerMenuCommand === 'function'/);
  assert.match(source, /Your saved key was left as it was/);
  assert.doesNotMatch(source, /Public is enough/);
  assert.doesNotMatch(source, /Public or Limited access is enough/);
  assert.doesNotMatch(source, /create a Public key/);

  const publicOnly = Core.keyAccessDecision({ info: { access_level: 1, access_type: 'Public Only' } });
  assert.equal(publicOnly.ok, false);
  assert.equal(publicOnly.retry, false);
  assert.equal(publicOnly.accessLevel, 1);
  assert.match(publicOnly.message, /Limited Access/);

  const minimal = Core.keyAccessDecision({ access_level: 2, access_type: 'Minimal Access' });
  assert.equal(minimal.ok, false);
  assert.match(minimal.message, /Limited Access/);

  const limited = Core.keyAccessDecision({ info: { access_level: 3, access_type: 'Limited Access' } });
  assert.equal(limited.ok, true);
  assert.equal(limited.limited, true);
  assert.equal(limited.accessLevel, 3);

  const full = Core.keyAccessDecision({ access: { level: 4, type: 'Full Access' } });
  assert.equal(full.ok, true);
  assert.equal(full.accessLevel, 4);

  const unknown = Core.keyAccessDecision({});
  assert.equal(unknown.ok, false);
  assert.equal(unknown.retry, true);

  assert.equal(Core.parseKeyInfo({ info: { access_level: 3, access_type: 'Limited Access' } }).accessLevel, 3);
});

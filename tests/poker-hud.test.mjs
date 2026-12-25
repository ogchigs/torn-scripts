import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const Core = require('../poker-hud.user.js');
const source = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'poker-hud.user.js'), 'utf8');

test('userscript stays local, read-only, and free of innerHTML writes', () => {
  assert.match(source, /@name\s+Shark\s*$/m);
  assert.doesNotMatch(source, /@name\s+Shark - Torn Poker HUD/);
  assert.match(source, /@version\s+2\.2\.0/);
  assert.match(source, /VERSION = '2\.2\.0'/);
  assert.match(source, /@updateURL\s+https:\/\/raw\.githubusercontent\.com\/ogchigs\/torn-scripts\/main\/poker-hud\.user\.js/);
  assert.match(source, /@downloadURL\s+https:\/\/raw\.githubusercontent\.com\/ogchigs\/torn-scripts\/main\/poker-hud\.user\.js/);
  assert.doesNotMatch(source, /\bfetch\s*\(/);
  assert.doesNotMatch(source, /XMLHttpRequest/);
  assert.doesNotMatch(source, /GM_xmlhttpRequest/);
  assert.doesNotMatch(source, /\.click\s*\(/);
  assert.doesNotMatch(source, /dispatchEvent/);
  assert.doesNotMatch(source, /\.innerHTML\s*=/);
  assert.doesNotMatch(source, /\beval\s*\(/);
  assert.doesNotMatch(source, /WebSocket/);
  assert.match(source, /localStorage/);
  assert.match(source, /GM_getValue/);
});

test('7-card evaluator ranks every category, wheel, kickers, and board chop', () => {
  const royal = Core.evaluateHand(['As', 'Ks', 'Qs', 'Js', 'Ts', '2d', '3c']);
  assert.equal(royal.name, 'Royal Flush');
  assert.equal(royal.category, 9);

  const sf = Core.evaluateHand(['9h', '8h', '7h', '6h', '5h', 'Ad', 'Kc']);
  assert.equal(sf.name, 'Straight Flush');
  assert.equal(sf.kickers[0], 9);

  const wheelSf = Core.evaluateHand(['Ah', '2h', '3h', '4h', '5h', 'Kd', 'Qc']);
  assert.equal(wheelSf.name, 'Straight Flush');
  assert.equal(wheelSf.kickers[0], 5);

  const quads = Core.evaluateHand(['9c', '9d', '9h', '9s', '2c', '3d', '4h']);
  assert.equal(quads.name, 'Four of a Kind');
  assert.equal(quads.kickers[0], 9);
  assert.equal(quads.kickers[1], 4);

  const boat = Core.evaluateHand(['Kc', 'Kd', 'Kh', '2s', '2c', '3d', '9h']);
  assert.equal(boat.name, 'Full House');
  assert.deepEqual(boat.kickers.slice(0, 2), [13, 2]);

  const flush = Core.evaluateHand(['Ah', 'Jh', '9h', '4h', '2h', 'Kd', 'Qc']);
  assert.equal(flush.name, 'Flush');
  assert.deepEqual(flush.kickers, [14, 11, 9, 4, 2]);

  const broadway = Core.evaluateHand(['Ah', 'Kd', 'Qc', 'Js', 'Td', '2c', '3h']);
  assert.equal(broadway.name, 'Straight');
  assert.equal(broadway.kickers[0], 14);

  const wheel = Core.evaluateHand(['Ah', '2d', '3c', '4s', '5h', 'Kd', '9c']);
  assert.equal(wheel.name, 'Straight');
  assert.equal(wheel.kickers[0], 5);

  const sixHigh = Core.evaluateHand(['6h', '5d', '4c', '3s', '2h', 'Kd', '9c']);
  assert.ok(sixHigh.score > wheel.score, '6-high straight beats the wheel');

  const trips = Core.evaluateHand(['7c', '7d', '7h', 'Ac', 'Kd', '2s', '3h']);
  assert.equal(trips.name, 'Three of a Kind');
  assert.deepEqual(trips.kickers, [7, 14, 13]);

  const twoPair = Core.evaluateHand(['Qc', 'Qd', '9h', '9s', 'Ac', '2d', '3h']);
  assert.equal(twoPair.name, 'Two Pair');
  assert.deepEqual(twoPair.kickers, [12, 9, 14]);

  const pairAcesK = Core.evaluateHand(['Ac', 'Ad', 'Kh', '9s', '2c', '3d', '4h']);
  const pairAcesQ = Core.evaluateHand(['Ac', 'Ad', 'Qh', '9s', '2c', '3d', '4h']);
  assert.equal(pairAcesK.name, 'One Pair');
  assert.ok(pairAcesK.score > pairAcesQ.score, 'ace pair with king kicker beats queen kicker');

  const high = Core.evaluateHand(['Ac', 'Kd', '9h', '7s', '4c', '2d', '3h']);
  assert.equal(high.name, 'High Card');
  assert.deepEqual(high.kickers, [14, 13, 9, 7, 4]);

  const chop = Core.describeHand(['2c', '3d'], ['As', 'Ks', 'Qs', 'Js', 'Ts']);
  assert.equal(chop, 'Board Plays (Chop)');

  const topPair = Core.describeHand(['Ah', 'Kd'], ['As', '9c', '2d']);
  assert.equal(topPair, 'Top Pair (K kicker)');

  const twoPairDesc = Core.describeHand(['Qh', '9d'], ['Qc', '9s', '2h']);
  assert.equal(twoPairDesc, 'Two Pair, Queens & Nines');
});

test('equity engine: AA, AKs vs QQ, nut flush draw, river exact results', () => {
  Core.clearEquityCache();
  const aa = Core.computeEquity({
    hero: ['As', 'Ah'],
    board: [],
    opponents: 1,
    iterations: 4000,
    skipCache: true,
  });
  assert.ok(aa.equity > 0.80 && aa.equity < 0.90, 'AA vs random ~85%, got ' + aa.equity);

  const aksQq = Core.computeEquity({
    hero: ['As', 'Ks'],
    board: [],
    opponents: 1,
    villainHands: [['Qh', 'Qd']],
    iterations: 5000,
    skipCache: true,
  });
  assert.ok(aksQq.equity > 0.40 && aksQq.equity < 0.52, 'AKs vs QQ is a coin flip, got ' + aksQq.equity);

  const nfd = Core.computeEquity({
    hero: ['Ah', 'Kh'],
    board: ['2h', '7h', '9c'],
    opponents: 1,
    iterations: 3500,
    skipCache: true,
  });
  assert.ok(nfd.equity > 0.45 && nfd.equity < 0.78, 'nut flush draw flop equity, got ' + nfd.equity);

  const nuts = Core.computeEquity({
    hero: ['As', 'Ks'],
    board: ['Qs', 'Js', 'Ts', '2d', '3c'],
    opponents: 1,
    villainHands: [['2h', '2c']],
    skipCache: true,
  });
  assert.equal(nuts.equity, 1);
  assert.equal(nuts.method, 'exact');

  const chop = Core.computeEquity({
    hero: ['2c', '3d'],
    board: ['As', 'Ks', 'Qs', 'Js', 'Ts'],
    opponents: 1,
    villainHands: [['4c', '5d']],
    skipCache: true,
  });
  assert.equal(chop.equity, 0.5);

  const drawingDead = Core.computeEquity({
    hero: ['2c', '3d'],
    board: ['As', 'Kd', '9h', '8s', '4c'],
    opponents: 1,
    villainHands: [['Ah', 'Ad']],
    skipCache: true,
  });
  assert.equal(drawingDead.equity, 0);

  const cachedA = Core.computeEquity({ hero: ['As', 'Ah'], board: ['2c', '7d', '9h', '3s'], opponents: 1 });
  const cachedB = Core.computeEquity({ hero: ['As', 'Ah'], board: ['2c', '7d', '9h', '3s'], opponents: 1 });
  assert.equal(cachedB.cached, true);
  assert.equal(cachedA.equity, cachedB.equity);
});

test('outs calculator: flush draw, OESD, combo draw, dirty discounting', () => {
  const fd = Core.computeOuts(['Ah', 'Kh'], ['Qh', '7h', '2c']);
  assert.equal(fd.rawOuts, 9);
  assert.equal(fd.cleanOuts, 9);
  assert.ok(fd.draws.some((d) => /Flush Draw/.test(d)));
  assert.equal(fd.hitChance, 36);

  const oesd = Core.computeOuts(['9h', '8d'], ['7c', '6s', '2h']);
  assert.equal(oesd.rawOuts, 8);
  assert.equal(oesd.cleanOuts, 8);
  assert.ok(oesd.draws.includes('Open-Ended Straight Draw'));

  const combo = Core.computeOuts(['9h', '8h'], ['7h', '6h', '2d']);
  assert.equal(combo.rawOuts, 15);
  assert.equal(combo.cleanOuts, 15);

  const dirty = Core.computeOuts(['Ah', 'Kh'], ['Qh', '7h', '7c']);
  assert.equal(dirty.rawOuts, 9);
  assert.ok(dirty.cleanOuts < dirty.rawOuts, 'paired board discounts dirty flush outs');
  assert.ok(dirty.dirtyOuts > 0);

  const turn = Core.computeOuts(['Ah', 'Kh'], ['Qh', '7h', '2c', '3d']);
  assert.equal(turn.rawOuts, 9);
  assert.equal(turn.hitChance, 18);
});

test('pot odds and decision engine never folds a free check', () => {
  assert.equal(Core.potOdds(25, 75), 0.25);
  assert.ok(Core.callEV(0.64, 75, 25) > 0);
  assert.ok(Core.callEV(0.10, 75, 25) < 0);
  assert.equal(Core.spr(200, 50), 4);

  const free = Core.adviseAction({
    equity: 0.18,
    pot: 100,
    callAmount: 0,
    canCheck: true,
    street: 'flop',
    handCategory: 0,
    handDesc: 'High Card',
    mode: 'balanced',
  });
  assert.notEqual(free.action, 'FOLD');
  assert.ok(free.action === 'CHECK' || free.action === 'RAISE');

  const plusEv = Core.adviseAction({
    equity: 0.64,
    pot: 75,
    callAmount: 25,
    canCheck: false,
    street: 'flop',
    handCategory: 1,
    handDesc: 'Top Pair (A kicker)',
    mode: 'balanced',
  });
  assert.ok(plusEv.action === 'CALL' || plusEv.action === 'RAISE');
  assert.match(plusEv.reason, /Pot Odds/);

  const minusEv = Core.adviseAction({
    equity: 0.12,
    pot: 75,
    callAmount: 50,
    canCheck: false,
    street: 'river',
    handCategory: 0,
    handDesc: 'High Card',
    mode: 'balanced',
  });
  assert.equal(minusEv.action, 'FOLD');

  const nuts = Core.adviseAction({
    equity: 0.96,
    pot: 200,
    callAmount: 40,
    canCheck: false,
    street: 'river',
    handCategory: 9,
    handDesc: 'Royal Flush',
    mode: 'balanced',
  });
  assert.equal(nuts.action, 'RAISE');
  assert.match(nuts.sizing, /pot/);
});

test('Torn DOM parser helpers: currency, card classes, labels, VPIP/PFR tags', () => {
  assert.equal(Core.parseCurrency('$1.5m'), 1500000);
  assert.equal(Core.parseCurrency('$250k'), 250000);
  assert.equal(Core.parseCurrency('$1,200'), 1200);
  assert.equal(Core.parseCurrency('$1,250,000'), 1250000);
  assert.equal(Core.parseCurrency('$2.5m'), 2500000);
  assert.equal(Core.parseCurrency('$1.2b'), 1200000000);
  assert.equal(Core.parseCurrency('$50k'), 50000);
  assert.equal(Core.parseCurrency('$64.5K'), 64500);
  assert.equal(Core.parseCurrency('$145,996'), 145996);
  assert.equal(Core.parseCurrency('$1K'), 1000);
  assert.equal(Core.parseCurrency('CALL $64.5K'), 64500);

  assert.equal(Core.parseCardClass('spades-A___x1'), 'As');
  assert.equal(Core.parseCardClass('hearts-10___y2'), 'Th');
  assert.equal(Core.parseCardClass('clubs-king___z3'), 'Kc');
  assert.equal(Core.parseCardClass('diamonds-ace___aa'), 'Ad');
  assert.equal(Core.parseCardClass('spades-jack_foo'), 'Js');
  assert.equal(Core.parseCardLabel('King of diamonds'), 'Kd');
  assert.equal(Core.parseCardLabel('10 of hearts'), 'Th');
  assert.equal(Core.parseCardLabel('card face down'), null);

  const actions = Core.parseActionsFromTexts(['Fold', 'Check', 'Raise']);
  assert.equal(actions.canCheck, true);
  assert.equal(actions.callAmount, 0);
  const facing = Core.parseActionsFromTexts(['Fold', 'Call $1,250', 'Raise']);
  assert.equal(facing.canCall, true);
  assert.equal(facing.callAmount, 1250);
  const callK = Core.parseActionsFromTexts(['Fold', 'CALL $64.5K', 'Raise']);
  assert.equal(callK.callAmount, 64500);
  const callFull = Core.parseActionsFromTexts(['FOLD', 'CALL $145,996']);
  assert.equal(callFull.callAmount, 145996);
  const betK = Core.parseActionsFromTexts(['Check', 'BET $1K']);
  assert.equal(betK.hasBetBtn, true);
  assert.equal(betK.canCheck, true);

  const nit = Core.emptyPlayer('Nit');
  nit.hands = 20;
  nit.vpip = 2;
  nit.pfr = 2;
  nit.bets = 2;
  nit.raises = 2;
  nit.calls = 8;
  assert.equal(Core.classifyOpponent(nit), 'NIT');
  const nitRates = Core.opponentRates(nit);
  assert.equal(nitRates.vpip, 0.1);
  assert.equal(nitRates.pfr, 0.1);

  const station = Core.emptyPlayer('Station');
  station.hands = 20;
  station.vpip = 12;
  station.pfr = 2;
  station.bets = 1;
  station.raises = 1;
  station.calls = 16;
  station.facedBet = 10;
  station.foldToBet = 2;
  assert.equal(Core.classifyOpponent(station), 'CALLING STATION');

  const maniac = Core.emptyPlayer('Maniac');
  maniac.hands = 20;
  maniac.vpip = 12;
  maniac.pfr = 8;
  maniac.bets = 8;
  maniac.raises = 8;
  maniac.calls = 4;
  assert.equal(Core.classifyOpponent(maniac), 'MANIAC');

  const store = { players: {}, order: [] };
  for (let i = 0; i < 305; i++) {
    const key = 'p' + i;
    store.players[key] = Core.emptyPlayer(key);
    Core.lruTouch(store, key);
  }
  assert.equal(store.order.length, 300);
  assert.equal(store.players.p0, undefined);
  assert.ok(store.players.p304);

  const positions = Core.assignPositions([
    { id: 'player-1', name: 'A', isDealer: false },
    { id: 'player-2', name: 'B', isDealer: true },
    { id: 'player-3', name: 'C', isDealer: false },
  ]);
  assert.equal(positions['player-2'], 'BTN');
  assert.equal(positions['player-3'], 'SB');
  assert.equal(positions['player-1'], 'BB');

  assert.equal(Core.preflopTier(['As', 'Ah']), 'Premium');
  assert.ok(['Trash', 'Speculative'].includes(Core.preflopTier(['7c', '2d'])));
});

function seededRng(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

function trackedPlayer(name, stats) {
  const p = Core.emptyPlayer(name);
  Object.assign(p, stats);
  return p;
}

test('profile-weighted ranges: raising NIT equity is lower than limping FISH', () => {
  const nit = trackedPlayer('Nit', {
    hands: 20, vpip: 3, pfr: 2, threeBet: 1, threeBetOpp: 12, bets: 2, raises: 2, calls: 8,
  });
  const fish = trackedPlayer('Fish', {
    hands: 20, vpip: 11, pfr: 2, bets: 4, raises: 2, calls: 8,
  });
  assert.equal(Core.classifyOpponent(nit), 'NIT');
  assert.equal(Core.classifyOpponent(fish), 'FISH');

  const nitTight = Core.estimateVillainTightness(nit, 'preflop', true, false);
  const fishWide = Core.estimateVillainTightness(fish, 'preflop', false, false);
  assert.ok(nitTight.width >= 0.10 && nitTight.width <= 0.16, 'raising NIT width ~10-15%, got ' + nitTight.width);
  assert.ok(fishWide.width >= 0.55 && fishWide.width <= 0.70, 'limping FISH width ~55-70%, got ' + fishWide.width);
  assert.ok(nitTight.tightness > fishWide.tightness);

  const unknown = Core.estimateVillainTightness(Core.emptyPlayer('New'), 'preflop', false, false);
  assert.ok(unknown.weight < 1);
  const seasoned = Core.estimateVillainTightness(nit, 'preflop', false, false);
  assert.equal(seasoned.weight, 1);

  Core.clearEquityCache();
  const vsNit = Core.computeEquity({
    hero: ['Ah', 'Kd'],
    board: ['Qc', '7d', '2s'],
    opponents: 1,
    facingRaise: true,
    street: 'flop',
    villainProfiles: [nit],
    iterations: 2800,
    skipCache: true,
    rng: seededRng(21),
  });
  const vsFish = Core.computeEquity({
    hero: ['Ah', 'Kd'],
    board: ['Qc', '7d', '2s'],
    opponents: 1,
    facingRaise: false,
    street: 'flop',
    villainProfiles: [fish],
    iterations: 2800,
    skipCache: true,
    rng: seededRng(21),
  });
  assert.ok(vsNit.equity < vsFish.equity - 0.04, 'Hero equity vs raising NIT should trail limping FISH, got ' + vsNit.equity + ' vs ' + vsFish.equity);

  const vsNitPre = Core.computeEquity({
    hero: ['Ah', 'Kd'],
    board: [],
    opponents: 1,
    facingRaise: true,
    street: 'preflop',
    villainProfiles: [nit],
    iterations: 2400,
    skipCache: true,
    rng: seededRng(33),
  });
  const vsFishPre = Core.computeEquity({
    hero: ['Ah', 'Kd'],
    board: [],
    opponents: 1,
    facingRaise: false,
    street: 'preflop',
    villainProfiles: [fish],
    iterations: 2400,
    skipCache: true,
    rng: seededRng(33),
  });
  assert.ok(vsNitPre.equity < vsFishPre.equity, 'preflop AKo equity vs raising NIT should be lower than vs limping FISH');
});

test('exploitative adviseAction: NIT, station, maniac, implied odds, dollar sizing', () => {
  const steal = Core.adviseAction({
    equity: 0.46,
    pot: 15000,
    callAmount: 10000,
    canCheck: false,
    street: 'preflop',
    handCategory: 0,
    handDesc: 'King-Ten offsuit',
    tier: 'Playable',
    position: 'BTN',
    unopened: true,
    primaryVillain: { tag: 'NIT' },
    stack: 500000,
    bigBlind: 10000,
    mode: 'balanced',
  });
  assert.equal(steal.action, 'RAISE');
  assert.match(steal.reason, /vs NIT/);
  assert.match(steal.reason, /steal spot/);
  assert.match(steal.sizing, /\$/);

  const nitFold = Core.adviseAction({
    equity: 0.48,
    pot: 100,
    callAmount: 70,
    canCheck: false,
    street: 'flop',
    handCategory: 1,
    handDesc: 'Top Pair (Q kicker)',
    primaryVillain: { tag: 'NIT' },
    mode: 'balanced',
  });
  const plainCall = Core.adviseAction({
    equity: 0.48,
    pot: 100,
    callAmount: 70,
    canCheck: false,
    street: 'flop',
    handCategory: 1,
    handDesc: 'Top Pair (Q kicker)',
    mode: 'balanced',
  });
  assert.equal(plainCall.action, 'CALL');
  assert.equal(nitFold.action, 'FOLD');
  assert.match(nitFold.reason, /vs NIT/);

  const station = Core.adviseAction({
    equity: 0.58,
    pot: 100000,
    callAmount: 0,
    canCheck: true,
    street: 'flop',
    handCategory: 1,
    handDesc: 'Top Pair (A kicker)',
    primaryVillain: { tag: 'CALLING STATION' },
    stack: 1000000,
    bigBlind: 10000,
    mode: 'balanced',
  });
  assert.equal(station.action, 'RAISE');
  assert.match(station.reason, /vs STATION/);
  assert.match(station.reason, /thin value/);
  assert.match(station.sizing, /8[0-9]% pot|9[0-9]% pot|100% pot/);
  const stationPct = Number((station.sizing.match(/(\d+)% pot/) || [])[1]);
  assert.ok(stationPct >= 75 && stationPct <= 100, 'station value size 75-100% pot, got ' + station.sizing);

  const stationNoBluff = Core.adviseAction({
    equity: 0.28,
    pot: 80000,
    callAmount: 0,
    canCheck: true,
    street: 'flop',
    handCategory: 0,
    handDesc: 'High Card, Ace',
    primaryVillain: { tag: 'FISH' },
    mode: 'balanced',
  });
  assert.equal(stationNoBluff.action, 'CHECK');

  const maniac = Core.adviseAction({
    equity: 0.32,
    pot: 100,
    callAmount: 50,
    canCheck: false,
    street: 'flop',
    handCategory: 1,
    handDesc: 'Top Pair (J kicker)',
    primaryVillain: { tag: 'MANIAC' },
    mode: 'balanced',
  });
  const maniacPlain = Core.adviseAction({
    equity: 0.32,
    pot: 100,
    callAmount: 50,
    canCheck: false,
    street: 'flop',
    handCategory: 1,
    handDesc: 'Top Pair (J kicker)',
    mode: 'balanced',
  });
  assert.equal(maniacPlain.action, 'FOLD');
  assert.equal(maniac.action, 'CALL');
  assert.match(maniac.reason, /vs MANIAC/);

  const implied = Core.adviseAction({
    equity: 0.22,
    pot: 80,
    callAmount: 40,
    canCheck: false,
    street: 'preflop',
    handDesc: 'Pocket Twos',
    pocketPair: true,
    heroCards: ['2c', '2d'],
    spr: 10,
    stack: 800,
    bigBlind: 10,
    mode: 'balanced',
  });
  assert.equal(implied.action, 'CALL');
  assert.match(implied.reason, /implied odds/);

  const drawCall = Core.adviseAction({
    equity: 0.28,
    pot: 100,
    callAmount: 45,
    canCheck: false,
    street: 'flop',
    handCategory: 0,
    handDesc: 'High Card, Ace',
    cleanOuts: 9,
    spr: 8,
    mode: 'balanced',
  });
  assert.equal(drawCall.action, 'CALL');
  assert.match(drawCall.reason, /implied odds/);

  const clamped = Core.adviseAction({
    equity: 0.93,
    pot: 200000,
    callAmount: 40000,
    canCheck: false,
    street: 'river',
    handCategory: 6,
    handDesc: 'Full House, Kings full of Twos',
    stack: 80000,
    bigBlind: 10000,
    mode: 'balanced',
  });
  assert.equal(clamped.action, 'RAISE');
  assert.equal(clamped.amount, 80000);
  assert.match(clamped.sizing, /\$80k/);
  assert.ok(clamped.amount <= 80000);

  const dangerCheck = Core.adviseAction({
    equity: 0.72,
    pot: 200,
    callAmount: 0,
    canCheck: true,
    street: 'turn',
    handCategory: 1,
    handDesc: 'Top Pair (K kicker)',
    boardDanger: Core.analyzeBoardDanger(['Ad', 'Kc'], ['2h', '7h', '9h', 'Jh']),
    mode: 'balanced',
  });
  assert.equal(dangerCheck.action, 'CHECK');
});

test('analyzeBoardDanger flags 4-flush, 4-straight, paired, counterfeit, and dry boards', () => {
  const fourFlush = Core.analyzeBoardDanger(['Ac', 'Kd'], ['2h', '7h', '9h', 'Jh']);
  assert.ok(fourFlush.flags.includes('4-flush'));
  assert.ok(fourFlush.score >= 2);
  assert.match(fourFlush.warning, /4-flush/);

  const fourStraight = Core.analyzeBoardDanger(['Ah', '2d'], ['9c', '8d', '7s', '6h']);
  assert.ok(fourStraight.flags.includes('4-straight'));
  assert.ok(fourStraight.score >= 2);
  assert.match(fourStraight.warning, /4-straight/);

  const paired = Core.analyzeBoardDanger(['Ah', 'Kd'], ['Kc', '7d', '7s']);
  assert.ok(paired.flags.includes('paired'));
  assert.ok(paired.score >= 1);

  const counterfeit = Core.analyzeBoardDanger(['9h', '8d'], ['9c', '8s', 'Kh', 'Kd']);
  assert.ok(counterfeit.flags.includes('counterfeit'));
  assert.ok(counterfeit.score >= 2);
  assert.match(counterfeit.warning, /Counterfeited/);

  const dry = Core.analyzeBoardDanger(['Ah', 'Kd'], ['Kc', '7d', '2s']);
  assert.equal(dry.score, 0);
  assert.equal(dry.flags.length, 0);
  assert.equal(dry.warning, '');
});

test('showdown hand memory caps at 8 and dedupes the same holding', () => {
  const player = Core.emptyPlayer('ShowdownVillain');
  const boards = [
    ['2c', '3d', '4h', '8s', '9c'],
    ['2c', '3d', '4h', '8s', '9d'],
    ['2c', '3d', '4h', '8s', '9h'],
    ['2c', '3d', '4h', '8s', 'Tc'],
    ['2c', '3d', '4h', '8s', 'Td'],
    ['2c', '3d', '4h', '8s', 'Th'],
    ['2c', '3d', '4h', '8s', 'Jc'],
    ['2c', '3d', '4h', '8s', 'Jd'],
    ['2c', '3d', '4h', '8s', 'Jh'],
    ['2c', '3d', '4h', '8s', 'Qc'],
  ];
  boards.forEach((board, i) => {
    const added = Core.recordShowdown(player, {
      ts: i + 1,
      cards: ['Jh', '7d'],
      board,
      pot: 25000,
    });
    assert.equal(added, true);
  });
  assert.equal(player.showdowns.length, 8);
  assert.equal(player.showdowns[0].board.join(''), '2c3d4h8s9h');
  assert.equal(Core.recordShowdown(player, { cards: ['7d', 'Jh'], board: boards[9], pot: 25000 }), false);
  assert.equal(player.showdowns.length, 8);
  assert.match(Core.formatShowdownLine(player.showdowns[7]), /J7o/);

  const store = { players: { ShowdownVillain: player }, order: ['ShowdownVillain'] };
  assert.equal(store.players.ShowdownVillain.showdowns.length, 8);
  assert.equal(Core.SHOWDOWN_CAP, 8);
});

test('computeTableSoftness marks fish tables JUICY and nit tables SHARK TANK', () => {
  const juicy = { players: {}, order: [] };
  ['FishA', 'FishB', 'StatA', 'StatB'].forEach((name, i) => {
    juicy.players[name] = trackedPlayer(name, i < 2
      ? { hands: 20, vpip: 12, pfr: 2, bets: 4, raises: 2, calls: 8 }
      : { hands: 20, vpip: 12, pfr: 2, bets: 1, raises: 1, calls: 16, facedBet: 10, foldToBet: 2 });
    juicy.order.push(name);
  });
  const juicySeats = juicy.order.map((name) => ({ name, id: name, isHero: false, folded: false }));
  const juicySoft = Core.computeTableSoftness(juicySeats, juicy);
  assert.ok(juicySoft.score >= 75, 'juicy score, got ' + juicySoft.score);
  assert.equal(juicySoft.label, 'JUICY');
  assert.ok(juicySoft.fishCount >= 3);
  assert.equal(juicySoft.trackedCount, 4);
  assert.ok(juicySoft.avgVpip >= 0.5);

  const shark = { players: {}, order: [] };
  ['NitA', 'NitB', 'TagA', 'TagB'].forEach((name, i) => {
    shark.players[name] = trackedPlayer(name, i < 2
      ? { hands: 20, vpip: 2, pfr: 2, bets: 2, raises: 2, calls: 8 }
      : { hands: 20, vpip: 5, pfr: 4, bets: 4, raises: 3, calls: 6 });
    shark.order.push(name);
  });
  const sharkSeats = shark.order.map((name) => ({ name, id: name, isHero: false, folded: false }));
  const sharkSoft = Core.computeTableSoftness(sharkSeats, shark);
  assert.ok(sharkSoft.score < 25, 'shark tank score, got ' + sharkSoft.score);
  assert.equal(sharkSoft.label, 'SHARK TANK');
  assert.equal(sharkSoft.fishCount, 0);
  assert.equal(sharkSoft.trackedCount, 4);
});

test('live PDA: ALL-IN | FOLD facing shove is never a free check', () => {
  const parsed = Core.parseActionsFromTexts(['ALL-IN', 'FOLD']);
  assert.equal(parsed.hasCheckBtn, false);
  assert.equal(parsed.hasCallBtn, false);
  assert.equal(parsed.hasAllInBtn, true);
  assert.equal(parsed.hasFoldBtn, true);
  assert.equal(parsed.callAmount, 0);

  const resolved = Core.resolveActionState(parsed, { heroStack: 145996 });
  assert.equal(resolved.canCheck, false);
  assert.equal(resolved.facingAllIn, true);
  assert.equal(resolved.callAmount, 145996);

  const inferred = Core.resolveActionState(parsed, { heroStack: 0, heroBet: 0, maxOppBet: 145996 });
  assert.equal(inferred.canCheck, false);
  assert.equal(inferred.callAmount, 145996);

  Core.clearEquityCache();
  const equity = Core.computeEquity({
    hero: ['6h', '7s'],
    board: ['9h', '4c', '9c'],
    opponents: 1,
    iterations: 1800,
    skipCache: true,
    facingRaise: true,
    street: 'flop',
  });
  const outs = Core.computeOuts(['6h', '7s'], ['9h', '4c', '9c']);
  const advice = Core.adviseAction({
    equity: equity.equity,
    pot: 352631,
    callAmount: resolved.callAmount,
    canCheck: resolved.canCheck,
    facingAllIn: resolved.facingAllIn,
    street: 'flop',
    handCategory: 1,
    handDesc: 'One Pair, Nines',
    cleanOuts: outs.cleanOuts,
    stack: 145996,
    mode: 'balanced',
  });
  assert.equal(advice.canCheck, false);
  assert.notEqual(advice.action, 'CHECK');
  assert.equal(advice.action, 'FOLD');
  assert.ok(advice.odds > 0.25, 'facing a shove is not 0% pot odds');
});

test('live PDA: genuine Hero outs ignore board pairs and kicker upgrades', () => {
  const a4 = Core.computeOuts(['4s', 'As'], ['9c', 'Kh', '4h']);
  assert.equal(a4.rawOuts, 5);
  assert.deepEqual(a4.cards.slice().sort(), ['4c', '4d', 'Ac', 'Ad', 'Ah'].sort());

  const sixtySeven = Core.computeOuts(['6h', '7s'], ['9h', '4c', '9c']);
  assert.equal(sixtySeven.rawOuts, 6);
  assert.deepEqual(sixtySeven.cards.slice().sort(), ['6c', '6d', '6s', '7c', '7d', '7h'].sort());
  assert.ok(sixtySeven.cleanOuts < sixtySeven.rawOuts, 'paired board discounts dirty pair outs');

  const wheel = Core.computeOuts(['Js', '6d'], ['3c', '2s', '7h', '4d']);
  assert.equal(wheel.rawOuts, 4);
  assert.ok(wheel.cards.every((id) => id[0] === '5'));
});

test('Waiting BB and Sitting out seats are excluded from active opponents', () => {
  const waiting = { name: 'ProjectOak', textContent: 'ProjectOak Waiting BB', className: '', style: {} };
  const sitting = { name: 'Yagami_Raito', textContent: 'Yagami_Raito Sitting out', className: '', style: {} };
  const joining = { name: 'Joiner', textContent: 'Joiner Joining', className: '', style: {} };
  const away = { name: 'Afk', textContent: 'Afk Away', className: '', style: {} };
  const live = { name: 'Villain', textContent: 'Villain $12,000', className: '', style: {} };

  assert.equal(Core.seatInactive(waiting), true);
  assert.equal(Core.seatInactiveLabel(waiting), 'Waiting BB');
  assert.equal(Core.seatFolded(waiting), true);
  assert.equal(Core.seatInactive(sitting), true);
  assert.equal(Core.seatInactiveLabel(sitting), 'Sitting out');
  assert.equal(Core.seatFolded(sitting), true);
  assert.equal(Core.seatInactive(joining), true);
  assert.equal(Core.seatInactive(away), true);
  assert.equal(Core.seatInactive(live), false);
  assert.equal(Core.seatFolded(live), false);

  const seats = [
    { name: 'Hero', isHero: true, folded: false, inactive: false },
    { name: 'ProjectOak', isHero: false, folded: Core.seatFolded(waiting), inactive: Core.seatInactive(waiting) },
    { name: 'Yagami_Raito', isHero: false, folded: Core.seatFolded(sitting), inactive: Core.seatInactive(sitting) },
    { name: 'Villain', isHero: false, folded: false, inactive: false },
  ];
  const active = seats.filter((s) => !s.isHero && !s.folded && !s.inactive);
  assert.equal(active.length, 1);
  assert.equal(active[0].name, 'Villain');
});

test('action highlight mapping targets the matching Torn button', () => {
  const free = Core.parseActionsFromTexts(['Fold', 'Check', 'Bet']);
  assert.equal(Core.highlightTargetForAdvice({ action: 'FOLD' }, free), 'fold');
  assert.equal(Core.highlightTargetForAdvice({ action: 'CHECK' }, free), 'check');
  assert.equal(Core.highlightTargetForAdvice({ action: 'RAISE', amount: 2000 }, free), 'bet');
  assert.equal(Core.highlightClassForTarget('fold'), 'shark-btn-highlight-fold');
  assert.equal(Core.highlightClassForTarget('check'), 'shark-btn-highlight-check');
  assert.equal(Core.highlightClassForTarget('call'), 'shark-btn-highlight-call');
  assert.equal(Core.highlightClassForTarget('raise'), 'shark-btn-highlight-raise');

  const facing = Core.parseActionsFromTexts(['Fold', 'Call $1,250', 'Raise']);
  assert.equal(Core.highlightTargetForAdvice({ action: 'CALL' }, facing), 'call');
  assert.equal(Core.highlightTargetForAdvice({ action: 'RAISE', amount: 4000 }, facing), 'raise');

  const shove = Core.resolveActionState(Core.parseActionsFromTexts(['ALL-IN', 'FOLD']), { heroStack: 145996 });
  assert.equal(Core.highlightTargetForAdvice({ action: 'CALL' }, shove), 'allIn');
  assert.equal(Core.highlightTargetForAdvice({ action: 'FOLD' }, shove), 'fold');
  assert.equal(Core.highlightTargetForAdvice({ action: 'RAISE', amount: 145996, stack: 145996 }, Object.assign({ heroStack: 145996 }, shove)), 'allIn');
  assert.match(source, /shark-btn-highlight/);
  assert.match(source, /Highlight action button/);
});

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

function seat( partial ) {
  return Object.assign({
    id: '',
    name: '',
    userId: null,
    stack: 0,
    isHero: false,
  }, partial);
}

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
  assert.equal(fired[0].attackUrl, 'https://www.torn.com/loader.php?sid=attack&user2ID=2133812');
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
});

test('spectating mode still detects high-stakes exits and summarizes the watched table', () => {
  const seats = [
    seat({ name: 'Alpha', userId: '200001', stack: 8000000 }),
    seat({ name: 'Bravo', userId: '200002', stack: 7000000 }),
    seat({ name: 'Charlie', userId: '200003', stack: 9000000 }),
    seat({ name: 'Delta', userId: '200004', stack: 6000000 }),
    seat({ name: 'Echo', userId: '200005', stack: 5000000 }),
    seat({ name: 'Foxtrot', userId: '200006', stack: 7000000 }),
  ];
  const snap = { hero: [], seats, pot: 0 };
  assert.equal(Core.isSpectating(snap), true);
  assert.equal(Core.watchingSummary(snap), 'WATCHING · 6 seated · ' + Core.formatMoney(42000000) + ' on table');
  assert.equal(Core.seatedPlayers(snap).length, 6);

  const opts = { tracker: Core.emptyExitTracker(), minExitCash: 5000000, now: 1000 };
  Core.detectTableExits([], seats, opts);
  const remaining = seats.filter((s) => s.name !== 'Charlie');
  Core.detectTableExits(seats, remaining, Object.assign({}, opts, { now: 1400 }));
  const fired = Core.detectTableExits(remaining, remaining, Object.assign({}, opts, { now: 1800 }));
  assert.equal(fired.length, 1);
  assert.equal(fired[0].name, 'Charlie');
  assert.equal(fired[0].attackUrl, 'https://www.torn.com/loader.php?sid=attack&user2ID=200003');
  assert.equal(Core.isSpectating({ hero: ['As', 'Kd'], seats: seats.concat([seat({ name: 'Hero', isHero: true, stack: 1000000 })]) }), false);
});

test('Shark 2.2.0 source keeps exit monitor controls and Torn-legal links', () => {
  assert.match(source, /High-stakes exit alerts/);
  assert.match(source, /Exit alert chime/);
  assert.match(source, /Exit alert vibrate/);
  assert.match(source, /Clear Exits/);
  assert.match(source, /WATCHING/);
  assert.match(source, /loader\.php\?sid=attack&user2ID=/);
  assert.match(source, /profiles\.php\?XID=/);
  assert.match(source, /rel: 'noopener noreferrer'|rel="noopener noreferrer"/);
  assert.doesNotMatch(source, /\bfetch\s*\(/);
  assert.doesNotMatch(source, /XMLHttpRequest/);
  assert.doesNotMatch(source, /GM_xmlhttpRequest/);
  assert.doesNotMatch(source, /\.click\s*\(/);
  assert.doesNotMatch(source, /dispatchEvent/);
  assert.doesNotMatch(source, /\.innerHTML\s*=/);
  assert.doesNotMatch(source, /\beval\s*\(/);
  assert.doesNotMatch(source, /WebSocket/);
});

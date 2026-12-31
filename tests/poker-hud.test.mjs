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
  assert.match(source, /@version\s+2\.6\.0/);
  assert.match(source, /VERSION = '2\.6\.0'/);
  assert.match(source, /@updateURL\s+https:\/\/raw\.githubusercontent\.com\/ogchigs\/torn-scripts\/main\/poker-hud\.user\.js/);
  assert.match(source, /@downloadURL\s+https:\/\/raw\.githubusercontent\.com\/ogchigs\/torn-scripts\/main\/poker-hud\.user\.js/);
  assert.match(source, /@connect\s+deepwater-discord-bot\.grassyknoll\.workers\.dev/);
  assert.match(source, /@connect\s+orcafortorn\.com/);
  assert.match(source, /deepwater-discord-bot\.grassyknoll\.workers\.dev\/api\/bug-report/);
  assert.match(source, /https:\/\/orcafortorn\.com\/api\/shark\/hands/);
  assert.doesNotMatch(source, /api\.torn\.com/);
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
    seed: 11,
  });
  assert.ok(aa.equity > 0.80 && aa.equity < 0.90, 'AA vs random ~85%, got ' + aa.equity);

  const aksQq = Core.computeEquity({
    hero: ['As', 'Ks'],
    board: [],
    opponents: 1,
    villainHands: [['Qh', 'Qd']],
    iterations: 5000,
    skipCache: true,
    seed: 12,
  });
  assert.ok(aksQq.equity > 0.40 && aksQq.equity < 0.52, 'AKs vs QQ is a coin flip, got ' + aksQq.equity);

  const nfd = Core.computeEquity({
    hero: ['Ah', 'Kh'],
    board: ['2h', '7h', '9c'],
    opponents: 1,
    iterations: 3500,
    skipCache: true,
    seed: 13,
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
    seed: 21,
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
    seed: 21,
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
    seed: 33,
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
    seed: 33,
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
    opponents: 2,
    iterations: 1800,
    skipCache: true,
    facingRaise: true,
    street: 'flop',
    seed: 67,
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

test('Shark 2.6.0 stays a poker HUD without mug or exit-monitor controls', () => {
  assert.equal(Core.VERSION, '2.6.0');
  assert.equal(Core.detectTableExits, undefined);
  assert.equal(Core.watchingSummary, undefined);
  assert.doesNotMatch(source, /High-stakes exit alerts/);
  assert.doesNotMatch(source, /Exit alert chime/);
  assert.doesNotMatch(source, /Clear Exits/);
  assert.doesNotMatch(source, /WATCHING/);
  assert.doesNotMatch(source, /loader\.php\?sid=attack&user2ID=/);
  assert.doesNotMatch(source, /detectTableExits/);
  assert.match(source, /Highlight action button/);
  assert.match(source, /JUICY|SHARK TANK/);
  assert.match(source, /deepwater-discord-bot\.grassyknoll\.workers\.dev\/api\/bug-report/);
  assert.doesNotMatch(source, /api\.torn\.com/);
  assert.doesNotMatch(source, /\.click\s*\(/);
  assert.doesNotMatch(source, /dispatchEvent/);
  assert.doesNotMatch(source, /\.innerHTML\s*=/);
  assert.doesNotMatch(source, /\beval\s*\(/);
  assert.doesNotMatch(source, /WebSocket/);
  assert.match(source, /No Torn API key is required/);
  assert.doesNotMatch(source, /api\.torn\.com/);
  assert.doesNotMatch(source, /###PDA-APIKEY###/);
});

function seat(opts) {
  return {
    id: opts.id,
    name: opts.name,
    position: opts.position || '',
    stack: opts.stack,
    bet: opts.bet || 0,
    cards: opts.cards || [],
    isHero: !!opts.isHero,
    folded: !!opts.folded,
    inactive: !!opts.inactive,
    userId: opts.userId || null,
  };
}

function tableSnap(opts) {
  const heroCards = opts.hero || [];
  const board = opts.board || [];
  return {
    hero: heroCards,
    board,
    pot: opts.pot || 0,
    street: board.length >= 5 ? 'river' : board.length === 4 ? 'turn' : board.length === 3 ? 'flop' : 'preflop',
    seats: opts.seats,
    actions: Object.assign({
      heroTurn: false,
      callAmount: 0,
      canCheck: false,
    }, opts.actions || {}),
    activeVillains: 1,
  };
}

function baseSeats(heroStack, heroBet, heroFolded) {
  return [
    seat({ id: 'player-1', name: 'Hero', position: 'BTN', stack: heroStack, bet: heroBet || 0, isHero: true, folded: !!heroFolded, cards: ['As', 'Kh'], userId: '2133812' }),
    seat({ id: 'player-2', name: 'Villain', position: 'BB', stack: 980, bet: 20 }),
  ];
}

test('hand logger defaults, notice copy, and share toggle live in Shark UI', () => {
  assert.equal(Core.HAND_SHARE_NOTICE, 'Shark saves the hands you play and sends them to Deepwater so Shark can get smarter. No API keys or passwords are sent. You can turn this off in settings.');
  assert.match(source, /shareHands:\s*true/);
  assert.match(source, /if \(settings\.shareHands == null\) settings\.shareHands = true/);
  assert.match(source, /Share my hands to improve Shark/);
  assert.match(source, /Export hands/);
  assert.match(source, /Saved hands/);
  assert.match(source, /handShareNotice/);
  assert.match(source, /HAND_SHARE_NOTICE/);
  assert.match(source, /noticeOk/);
  assert.match(source, /anonymous:\s*true/);
  assert.match(source, /credentials:\s*'omit'/);
  assert.doesNotMatch(source, /Save my hands so Shark can learn/);
  assert.doesNotMatch(source, /Also send my hands to Deepwater/);
  const logger = Core.createHandLogger({ version: '2.4.0', now: () => 1 });
  assert.equal(logger.isEnabled(), true);
});

test('hand logger records a fold, a decision, and chip result', () => {
  let now = Date.parse('2026-12-31T12:00:00.000Z');
  const logger = Core.createHandLogger({ version: '2.4.0', now: () => now });
  const start = tableSnap({
    hero: ['As', 'Kh'],
    pot: 30,
    seats: baseSeats(1000, 0, false),
    actions: { heroTurn: true, callAmount: 20, canCheck: false },
  });
  logger.observe(start, {
    now,
    advice: { action: 'FOLD', amount: 0, reason: 'too weak', equity: 0.22, odds: 0.4, spr: 10 },
    villainTags: ['NIT'],
  });
  now += 1000;
  const folded = tableSnap({
    hero: ['As', 'Kh'],
    pot: 30,
    seats: baseSeats(1000, 0, true),
    actions: { heroTurn: false, callAmount: 0 },
  });
  logger.observe(folded, { now });
  now += 1000;
  const done = tableSnap({
    hero: [],
    board: [],
    pot: 0,
    seats: [
      seat({ id: 'player-1', name: 'Hero', position: 'BTN', stack: 980, bet: 0, isHero: true, cards: [] }),
      seat({ id: 'player-2', name: 'Villain', position: 'BB', stack: 1020, bet: 0 }),
    ],
  });
  const closed = logger.observe(done, { now });
  assert.ok(closed, 'folded preflop hand should still be saved');
  assert.equal(closed.hero.cards.join(''), 'AsKh');
  assert.equal(closed.hero.position, 'BTN');
  assert.equal(closed.script_version, '2.4.0');
  assert.equal(closed.decisions.length, 1);
  assert.equal(closed.decisions[0].rec_action, 'FOLD');
  assert.equal(closed.decisions[0].hero_action, 'fold');
  assert.equal(closed.decisions[0].villain_tags[0], 'NIT');
  assert.ok(closed.actions.some((a) => a.action === 'fold' && a.name === 'Hero'));
  assert.equal(closed.result.net, -20);
  assert.equal(closed.result.showdown, false);
  assert.equal(logger.getHands().length, 1);
  const again = logger.observe(start, { now: now + 1, advice: { action: 'WAIT' } });
  assert.equal(again, null);
});

test('hand logger result math ignores a mid-hand top-up', () => {
  assert.equal(Core.computeHandNet(1000, 1200, 0), 200);
  assert.equal(Core.computeHandNet(1000, 1700, 500), 200);
  let now = Date.parse('2026-12-31T13:00:00.000Z');
  const logger = Core.createHandLogger({ version: '2.4.0', now: () => now });
  logger.observe(tableSnap({
    hero: ['Ah', 'Ad'],
    pot: 30,
    seats: baseSeats(1000, 0, false),
  }), { now });
  now += 500;
  logger.observe(tableSnap({
    hero: ['Ah', 'Ad'],
    pot: 30,
    seats: baseSeats(1500, 0, false),
  }), { now });
  now += 500;
  logger.observe(tableSnap({
    hero: ['Ah', 'Ad'],
    board: ['2c', '7d', '9h', '3s', 'Jc'],
    pot: 200,
    seats: baseSeats(1480, 20, false),
    actions: { heroTurn: true, callAmount: 0, canCheck: true },
  }), { now, advice: { action: 'RAISE', amount: 120, reason: 'value', equity: 0.9, odds: 0, spr: 7 } });
  now += 500;
  const closed = logger.observe(tableSnap({
    hero: [],
    pot: 0,
    seats: [
      seat({ id: 'player-1', name: 'Hero', position: 'BTN', stack: 1700, bet: 0, isHero: true }),
      seat({ id: 'player-2', name: 'Villain', position: 'BB', stack: 800, bet: 0 }),
    ],
  }), { now });
  assert.ok(closed);
  assert.equal(closed.result.net, 200);
});

test('hand logger drops a mid-hand reload and marks a table change incomplete', () => {
  let now = Date.parse('2026-12-31T14:00:00.000Z');
  const reload = Core.createHandLogger({ version: '2.4.0', now: () => now });
  reload.observe(tableSnap({
    hero: ['Qc', 'Qd'],
    board: ['2c', '7d', '9h'],
    pot: 80,
    seats: baseSeats(900, 0, false),
  }), { now });
  const skipped = reload.observe(tableSnap({
    hero: [],
    pot: 0,
    seats: baseSeats(900, 0, false),
  }), { now: now + 1000 });
  assert.equal(skipped, null);
  assert.equal(reload.getHands().length, 0);

  const logger = Core.createHandLogger({ version: '2.4.0', now: () => now });
  logger.observe(tableSnap({
    hero: ['Qc', 'Qd'],
    pot: 30,
    seats: baseSeats(1000, 0, false),
  }), { now });
  const closed = logger.observe(tableSnap({
    hero: ['Qc', 'Qd'],
    pot: 30,
    seats: [
      seat({ id: 'player-8', name: 'OtherA', position: 'BTN', stack: 500, bet: 0 }),
      seat({ id: 'player-9', name: 'OtherB', position: 'BB', stack: 500, bet: 10 }),
    ],
  }), { now: now + 1000 });
  assert.ok(closed);
  assert.equal(closed.incomplete, true);
});

test('hand logger sit-out does not start a hand', () => {
  const logger = Core.createHandLogger({ version: '2.4.0', now: () => Date.parse('2026-12-31T15:00:00.000Z') });
  logger.observe(tableSnap({
    hero: [],
    pot: 0,
    seats: [
      seat({ id: 'player-1', name: 'Hero', position: 'BTN', stack: 1000, isHero: true, inactive: true }),
      seat({ id: 'player-2', name: 'Villain', position: 'BB', stack: 1000 }),
    ],
  }), {});
  assert.equal(logger.current(), null);
  assert.equal(logger.getHands().length, 0);
});

test('hand log cap evicts oldest hands and export strips sync flags', () => {
  const hands = [];
  for (let i = 0; i < 5; i++) {
    hands.push({
      hand_id: 'h' + i,
      ts: '2026-12-31T00:00:0' + i + '.000Z',
      table: { sb: 10, bb: 20, seats: 2, dealt: 2 },
      hero: { seat: 'player-1', position: 'BTN', stack: 1000, cards: ['As', 'Kh'] },
      board: { flop: [], turn: null, river: null },
      actions: [],
      decisions: [],
      showdown: [],
      result: { net: 0, showdown: false, won_without_showdown: false },
      script_version: '2.4.0',
      _synced: i < 2,
    });
  }
  const capped = Core.evictHandLog(hands, 3, 1500000);
  assert.equal(capped.length, 3);
  assert.equal(capped[0].hand_id, 'h2');
  const tiny = Core.evictHandLog(hands, 2000, 80);
  assert.ok(tiny.length < hands.length);
  const exported = Core.exportHandLog(capped, '2.4.0');
  assert.equal(exported.v, 1);
  assert.equal(exported.script_version, '2.4.0');
  assert.equal(exported.hands.length, 3);
  assert.equal(exported.hands[0]._synced, undefined);
  assert.equal(exported.hands[0].hand_id, 'h2');
  assert.ok(exported.hands[0].hero.cards);
});

test('hand sync payload, batching, backoff, and response handling', () => {
  const payload = Core.buildHandSyncPayload({
    version: '2.4.0',
    install_id: '11111111-2222-4333-8444-555555555555',
    torn_id: 2133812,
  }, [{
    hand_id: 'abc',
    ts: '2026-12-31T12:00:00.000Z',
    table: { sb: 10, bb: 20, seats: 6, dealt: 5 },
    hero: { seat: 'player-1', position: 'CO', stack: 5000, cards: ['As', 'Kd'] },
    board: { flop: ['2c', '7d', '9h'], turn: null, river: null },
    actions: [],
    decisions: [],
    showdown: [],
    result: { net: -20, showdown: false, won_without_showdown: false },
    script_version: '2.4.0',
    _synced: false,
  }]);
  assert.deepEqual(Object.keys(payload), ['v', 'client', 'hands']);
  assert.equal(payload.v, 1);
  assert.equal(payload.client.script, 'shark');
  assert.equal(payload.client.version, '2.4.0');
  assert.equal(payload.client.install_id, '11111111-2222-4333-8444-555555555555');
  assert.equal(payload.client.torn_id, 2133812);
  assert.equal(payload.hands[0]._synced, undefined);
  assert.equal(JSON.stringify(payload).includes('api'), false);

  const many = [];
  for (let i = 0; i < 51; i++) many.push({ hand_id: 'n' + i, _synced: false });
  assert.equal(Core.takeHandSyncBatch(many, 50).length, 50);
  assert.equal(Core.shouldFlushHandSync(5, 0, 'few'), true);
  assert.equal(Core.shouldFlushHandSync(1, 1000, 'timer'), false);
  assert.equal(Core.shouldFlushHandSync(1, Core.HAND_SYNC_INTERVAL_MS, 'timer'), true);
  assert.equal(Core.shouldFlushHandSync(1, 0, 'hide'), true);
  assert.equal(Core.nextHandSyncDelay(0), 2000);
  assert.equal(Core.nextHandSyncDelay(1), 4000);
  assert.ok(Core.nextHandSyncDelay(20) <= 300000);

  const ok = Core.interpretHandSyncResponse(200, '{"ok":true,"stored":2,"duplicates":1}');
  assert.equal(ok.ok, true);
  assert.equal(ok.stored, 2);
  assert.equal(ok.duplicates, 1);
  const bad = Core.interpretHandSyncResponse(400, '{"ok":false}');
  assert.equal(bad.split, true);
  assert.equal(bad.drop, false);
  assert.equal(bad.retry, false);
  const tooBig = Core.interpretHandSyncResponse(413, '{"ok":false}');
  assert.equal(tooBig.split, true);
  assert.equal(tooBig.drop, false);
  const missing = Core.interpretHandSyncResponse(404, '');
  assert.equal(missing.drop, true);
  assert.equal(missing.split, false);
  const limited = Core.interpretHandSyncResponse(429, '');
  assert.equal(limited.retry, true);
  assert.equal(limited.drop, false);
  assert.equal(limited.split, false);
  const server = Core.interpretHandSyncResponse(503, '');
  assert.equal(server.retry, true);
});

function syncHand(id, extra) {
  return Object.assign({
    hand_id: id,
    ts: '2026-12-31T12:00:00.000Z',
    table: { sb: 10, bb: 20, seats: 2, dealt: 2 },
    hero: { seat: 'player-1', position: 'BTN', stack: 1000, cards: ['As', 'Kh'] },
    board: { flop: [], turn: null, river: null },
    actions: [],
    decisions: [],
    showdown: [],
    result: { net: -20, showdown: false, won_without_showdown: false },
    script_version: '2.4.0',
  }, extra || {});
}

test('hand sync splits 400 and 413 batches and drops only rejected hands', async () => {
  assert.deepEqual(Core.splitHandSyncBatch(['a', 'b', 'c', 'd']), [['a', 'b'], ['c', 'd']]);
  assert.deepEqual(Core.splitHandSyncBatch(['a', 'b', 'c']), [['a', 'b'], ['c']]);
  assert.deepEqual(Core.splitHandSyncBatch(['only']), [['only'], []]);

  const mixed = [
    syncHand('good-1'),
    syncHand('bad', { incomplete: true }),
    syncHand('good-2'),
    syncHand('good-3'),
  ];
  const calls = [];
  const send400 = async (payload) => {
    const ids = payload.hands.map((h) => h.hand_id);
    calls.push(ids);
    if (payload.hands.some((h) => h.incomplete)) {
      return Core.interpretHandSyncResponse(400, '{"ok":false}');
    }
    return Core.interpretHandSyncResponse(200, '{"ok":true,"stored":1,"duplicates":0}');
  };
  const split400 = await Core.syncHandBatch(mixed, {
    client: { version: '2.4.0', install_id: 'install', torn_id: null },
    send: send400,
  });
  assert.equal(calls[0].join(','), 'good-1,bad,good-2,good-3');
  assert.deepEqual(split400.dropped, ['bad']);
  assert.deepEqual(split400.synced.slice().sort(), ['good-1', 'good-2', 'good-3']);
  assert.equal(split400.retry, false);
  assert.ok(calls.length > 1, 'a rejected batch should be retried in smaller pieces');
  assert.ok(calls.some((ids) => ids.length === 1 && ids[0] === 'bad'));

  const bigCalls = [];
  const send413 = async (payload) => {
    bigCalls.push(payload.hands.map((h) => h.hand_id));
    if (payload.hands.length > 1) return Core.interpretHandSyncResponse(413, '{"ok":false}');
    return Core.interpretHandSyncResponse(200, '{"ok":true,"stored":1,"duplicates":0}');
  };
  const split413 = await Core.syncHandBatch(mixed, {
    client: { version: '2.4.0', install_id: 'install', torn_id: 2133812 },
    send: send413,
  });
  assert.equal(bigCalls[0].length, 4);
  assert.deepEqual(split413.dropped, []);
  assert.deepEqual(split413.synced.slice().sort(), ['bad', 'good-1', 'good-2', 'good-3']);
  assert.equal(split413.retry, false);

  const limitedCalls = [];
  const send429 = async (payload) => {
    limitedCalls.push(payload.hands.length);
    return Core.interpretHandSyncResponse(429, '');
  };
  const limited = await Core.syncHandBatch(mixed, {
    client: { version: '2.4.0', install_id: 'install', torn_id: null },
    send: send429,
  });
  assert.equal(limited.retry, true);
  assert.deepEqual(limited.dropped, []);
  assert.deepEqual(limited.synced, []);
  assert.deepEqual(limitedCalls, [4]);
});

test('turning share off stops the logger from saving new hands', () => {
  const logger = Core.createHandLogger({ version: '2.4.0', enabled: true, now: () => Date.parse('2026-12-31T16:00:00.000Z') });
  logger.observe(tableSnap({
    hero: ['2c', '7d'],
    pot: 30,
    seats: baseSeats(1000, 0, false),
  }), {});
  logger.setEnabled(false);
  logger.observe(tableSnap({
    hero: [],
    pot: 0,
    seats: baseSeats(980, 0, true),
  }), {});
  assert.equal(logger.getHands().length, 0);
  logger.setEnabled(true);
  logger.observe(tableSnap({
    hero: ['9c', '9d'],
    pot: 30,
    seats: baseSeats(980, 0, false),
  }), {});
  logger.observe(tableSnap({
    hero: [],
    pot: 0,
    seats: baseSeats(960, 0, true),
  }), {});
  assert.equal(logger.getHands().length, 1);
});

function seatRing(count, dealerId) {
  const seats = [];
  for (let i = 1; i <= count; i++) {
    seats.push({ id: 'player-' + i, name: 'P' + i, isDealer: ('player-' + i) === dealerId });
  }
  return seats;
}

function preflopAdvice(extra) {
  return Core.adviseAction(Object.assign({
    equity: 0.45,
    pot: 15,
    callAmount: 0,
    canCheck: false,
    street: 'preflop',
    bigBlind: 10,
    stack: 1000,
    seatCount: 9,
    position: 'UTG',
    heroCards: ['As', 'Kd'],
  }, extra || {}));
}

test('seat labels stay unique and correct from 2 to 9 handed', () => {
  for (let n = 2; n <= 9; n++) {
    const labels = Core.POSITIONS_BY_COUNT[n];
    assert.equal(labels.length, n);
    assert.equal(new Set(labels).size, n, n + '-handed labels must be unique');
    const assigned = Core.assignPositions(seatRing(n, 'player-1'), 'player-1');
    const got = [];
    for (let i = 1; i <= n; i++) got.push(assigned['player-' + i]);
    assert.deepEqual(got, labels);
  }
  assert.deepEqual(Core.POSITIONS_BY_COUNT[8], ['BTN', 'SB', 'BB', 'UTG', 'UTG1', 'MP', 'HJ', 'CO']);
  assert.deepEqual(Core.POSITIONS_BY_COUNT[9], ['BTN', 'SB', 'BB', 'UTG', 'UTG1', 'MP', 'LJ', 'HJ', 'CO']);
});

test('opening charts by seat count and position match standard widths', () => {
  const utg9 = Core.rangePercent(Core.openRangeFor(9, 'UTG'));
  const sb9 = Core.rangePercent(Core.openRangeFor(9, 'SB'));
  const co6 = Core.rangePercent(Core.openRangeFor(6, 'CO'));
  const btn6 = Core.rangePercent(Core.openRangeFor(6, 'BTN'));
  assert.ok(utg9 > 0.09 && utg9 < 0.14, '9-max UTG around 11%, got ' + utg9);
  assert.ok(sb9 > 0.34 && sb9 < 0.46, 'SB around 40%, got ' + sb9);
  assert.ok(co6 > 0.24 && co6 < 0.32, 'CO around 28%, got ' + co6);
  assert.ok(btn6 > 0.37 && btn6 < 0.48, 'BTN around 42%, got ' + btn6);
  assert.equal(Core.rangeHas(Core.openRangeFor(9, 'UTG'), ['9c', '9d']), true);
  assert.equal(Core.rangeHas(Core.openRangeFor(9, 'UTG'), ['8c', '8d']), true);
  assert.equal(Core.rangeHas(Core.openRangeFor(9, 'UTG'), ['2c', '2d']), false);
  assert.equal(Core.rangeHas(Core.openRangeFor(6, 'UTG'), ['8c', '8d']), true);
  assert.equal(Core.rangeHas(Core.openRangeFor(9, 'UTG'), ['As', 'Qd']), true);
  assert.equal(Core.rangeHas(Core.openRangeFor(9, 'UTG'), ['As', 'Jd']), true);
  assert.equal(Core.rangeHas(Core.openRangeFor(9, 'UTG'), ['Ks', 'Qd']), true);
  assert.equal(Core.rangeHas(Core.openRangeFor(9, 'UTG'), ['3s', '2s']), false);
  assert.equal(Core.rangeHas(Core.openRangeFor(9, 'BTN'), ['3s', '2s']), false);
  assert.equal(Core.rangeHas(Core.openRangeFor(6, 'SB'), ['As', '2d']), true);
  for (let n = 2; n <= 9; n++) {
    assert.ok(Core.openRangeFor(n, 'BTN'), n + '-handed BTN range');
    if (n > 2) assert.ok(Core.openRangeFor(n, 'SB'), n + '-handed SB range');
  }
  const tight = Core.rangePercent(Core.openRangeFor(9, 'BTN'));
  const looseDrop = Core.adviseAction({
    equity: 0.4, pot: 15, callAmount: 0, street: 'preflop', bigBlind: 10, stack: 1000,
    seatCount: 9, position: 'BTN', heroCards: ['5s', '4s'], loosePassive: true,
  });
  const normal = preflopAdvice({ seatCount: 9, position: 'BTN', heroCards: ['5s', '4s'] });
  assert.equal(normal.action, 'RAISE');
  assert.equal(looseDrop.action, 'FOLD');
  assert.ok(tight > 0.37);
});

test('3-bet, 4-bet, and blind defense decisions follow charts', () => {
  const three = preflopAdvice({
    heroCards: ['As', 'Qs'], position: 'BB', seatCount: 6, openerPos: 'CO',
    facingRaise: true, callAmount: 25, pot: 40, canCheck: false,
  });
  assert.equal(three.action, 'RAISE');
  assert.match(three.reason, /3-bet: AQs vs CO open/);
  assert.equal(three.spot, '3bet');

  const defend = preflopAdvice({
    heroCards: ['8s', '7s'], position: 'BB', seatCount: 6, openerPos: 'BTN',
    facingRaise: true, callAmount: 25, pot: 40, canCheck: false,
  });
  assert.ok(defend.action === 'CALL' || defend.action === 'RAISE');
  assert.match(defend.reason, /BB defend|3-bet/);

  const foldOpen = preflopAdvice({
    heroCards: ['7c', '2d'], position: 'BB', seatCount: 6, openerPos: 'UTG',
    facingRaise: true, callAmount: 25, pot: 40, canCheck: false,
  });
  assert.equal(foldOpen.action, 'FOLD');

  const four = preflopAdvice({
    heroCards: ['As', 'Ah'], position: 'CO', seatCount: 6,
    facing3Bet: true, callAmount: 90, pot: 140, canCheck: false,
  });
  assert.equal(four.action, 'RAISE');
  assert.match(four.reason, /4-bet: AA/);

  const fold3 = preflopAdvice({
    heroCards: ['7c', '2d'], position: 'BTN', seatCount: 6,
    facing3Bet: true, callAmount: 90, pot: 140, canCheck: false,
  });
  assert.equal(fold3.action, 'FOLD');
  assert.match(fold3.reason, /Fold vs 3-bet/);

  const call3 = preflopAdvice({
    heroCards: ['Jh', 'Jd'], position: 'CO', seatCount: 6,
    facing3Bet: true, callAmount: 90, pot: 140, canCheck: false,
  });
  assert.equal(call3.action, 'CALL');

  const sbFold = preflopAdvice({
    heroCards: ['9c', '8c'], position: 'SB', seatCount: 6, openerPos: 'UTG',
    facingRaise: true, callAmount: 30, pot: 45, canCheck: false,
  });
  assert.equal(sbFold.action, 'FOLD');

  const noPf = preflopAdvice({
    heroCards: ['As', 'Ah'], position: 'BTN', noPreflop: true, canCheck: true,
  });
  assert.equal(noPf.action, 'CHECK');
  assert.match(noPf.reason, /No preflop raise/);
});

test('limper isolation sizes 4bb plus 1bb per limper and widens vs stations', () => {
  assert.equal(Core.isolateSizeBb(1, true), 5);
  assert.equal(Core.isolateSizeBb(2, true), 6);
  assert.equal(Core.isolateSizeBb(2, false), 7);
  const iso = preflopAdvice({
    heroCards: ['Ah', 'Qh'], position: 'CO', seatCount: 6, limpers: 2,
    inPosition: true, callAmount: 10, pot: 40,
  });
  assert.equal(iso.action, 'RAISE');
  assert.match(iso.reason, /Isolate 2 limpers: raise to 6bb/);
  const oop = preflopAdvice({
    heroCards: ['Ah', 'Qh'], position: 'MP', seatCount: 6, limpers: 2,
    inPosition: false, callAmount: 10, pot: 40,
  });
  assert.match(oop.reason, /raise to 7bb/);
  const junkBb = preflopAdvice({
    heroCards: ['7c', '2d'], position: 'BB', seatCount: 6, limpers: 1,
    canCheck: true, callAmount: 0, pot: 30,
  });
  assert.equal(junkBb.action, 'CHECK');
  const over = preflopAdvice({
    heroCards: ['8s', '7s'], position: 'BTN', seatCount: 6, limpers: 1,
    inPosition: true, callAmount: 10, pot: 30,
  });
  assert.equal(over.action, 'CALL');
  assert.match(over.reason, /Overlimp/);
  const foldUtg = preflopAdvice({
    heroCards: ['8s', '7s'], position: 'UTG', seatCount: 6, limpers: 1,
    inPosition: false, callAmount: 10, pot: 30,
  });
  assert.equal(foldUtg.action, 'FOLD');
  const wide = preflopAdvice({
    heroCards: ['Ah', '7h'], position: 'CO', seatCount: 6, limpers: 1,
    inPosition: true, stationLimpers: true, callAmount: 10, pot: 30,
  });
  assert.equal(wide.action, 'RAISE');
});

test('board texture, c-bet sizing, MDF, SPR commitment, and push/fold', () => {
  const dry = Core.classifyBoardTexture(['Kc', '7d', '2s']);
  const wet = Core.classifyBoardTexture(['9h', '8h', '7c']);
  assert.equal(dry.texture, 'dry');
  assert.equal(dry.label, 'dry K-high board');
  assert.equal(wet.texture, 'wet');
  const dryCbet = Core.cbetPlan({ board: ['Kc', '7d', '2s'], inPosition: true, opponents: 1 });
  const wetCbet = Core.cbetPlan({ board: ['9h', '8h', '7c'], inPosition: true, opponents: 1 });
  assert.ok(dryCbet.fraction >= 0.25 && dryCbet.fraction <= 0.33);
  assert.ok(wetCbet.fraction >= 0.66 && wetCbet.fraction <= 0.75);
  assert.ok(dryCbet.freq > wetCbet.freq);
  const small = Core.adviseAction({
    equity: 0.55, pot: 100, callAmount: 0, canCheck: true, street: 'flop',
    handCategory: 1, handDesc: 'Top Pair (A kicker)', boardCards: ['Kc', '7d', '2s'],
    heroIsAggressor: true, inPosition: true, opponents: 1, spr: 8, stack: 1000,
  });
  assert.equal(small.action, 'RAISE');
  assert.match(small.reason, /Small c-bet: dry K-high board/);
  const mdf = Core.mdfDefend({ pot: 100, bet: 50 });
  assert.equal(mdf.mdf, 2 / 3);
  const nitMdf = Core.mdfDefend({ pot: 100, bet: 50, tag: 'NIT', afq: 0.2 });
  assert.ok(nitMdf.defend < mdf.mdf, 'defend less vs players who rarely bluff');
  const sprLow = Core.sprPlan({ spr: 2.1, handCategory: 1, handDesc: 'Top Pair (K kicker)' });
  assert.equal(sprLow.commit, true);
  assert.match(sprLow.reason, /SPR 2.1: commit with top pair/);
  const sprHigh = Core.sprPlan({ spr: 10, handCategory: 1, handDesc: 'Top Pair (8 kicker)' });
  assert.equal(sprHigh.potControl, true);
  const shove = Core.pushFoldAdvice({ heroCards: ['As', 'Ah'], position: 'BTN', stackBb: 12, seatCount: 6 });
  assert.equal(shove.action, 'RAISE');
  const foldPush = Core.pushFoldAdvice({ heroCards: ['7c', '2d'], position: 'UTG', stackBb: 12, seatCount: 9 });
  assert.equal(foldPush.action, 'FOLD');
  const callOff = Core.pushFoldAdvice({ heroCards: ['As', 'Ah'], position: 'BB', stackBb: 12, facingShove: true });
  assert.equal(callOff.action, 'CALL');
  const short = preflopAdvice({
    heroCards: ['As', 'Ah'], position: 'BTN', stack: 120, bigBlind: 10, effectiveStack: 120,
  });
  assert.equal(short.action, 'RAISE');
  assert.match(short.reason, /Push\/fold/);
  assert.equal(Core.effectiveStack(800, [1200, 500]), 800);
  assert.equal(Core.effectiveStack(2000, [900, 700]), 900);
});

test('bankroll guidance and stop-loss math use plain words', () => {
  const fine = Core.buyInGuidance(3000000, 100000);
  assert.equal(fine.label, 'fine');
  assert.match(fine.text, /fine/);
  const risky = Core.buyInGuidance(1500000, 100000);
  assert.equal(risky.label, 'risky');
  assert.match(risky.text, /risky/);
  const stop = Core.stopLossState({ stopLossBuyIns: 3, buyIn: 100000, sessionPnl: -300000 });
  assert.equal(stop.hit, true);
  assert.match(stop.text, /stop-loss/);
  const ok = Core.stopLossState({ stopLossBuyIns: 3, buyIn: 100000, sessionPnl: -100000 });
  assert.equal(ok.hit, false);
  assert.equal(Core.sessionShouldReset(Date.now() - Core.SESSION_IDLE_MS - 1000, Date.now()), true);
  assert.equal(Core.sessionShouldReset(Date.now() - 60 * 1000, Date.now()), false);
  assert.equal(Core.detectNoPreflopText('Table rules: No Pre-flop'), true);
  assert.equal(Core.parseMaxBuyInText('Max buy-in $2,000,000', 10000), 2000000);
});

test('hand logger keeps existing top-level fields and stores spot context on decisions', () => {
  let now = Date.parse('2026-12-31T18:00:00.000Z');
  const logger = Core.createHandLogger({ version: '2.6.0', now: () => now });
  logger.observe(tableSnap({
    hero: ['As', 'Qs'],
    pot: 40,
    seats: baseSeats(1000, 0, false),
    actions: { heroTurn: true, callAmount: 25, canCheck: false },
  }), {
    advice: {
      action: 'RAISE', amount: 90, reason: '3-bet: AQs vs CO open', equity: 0.62, odds: 0.38, spr: 12,
      spot: '3bet', chart: '3bet-BB-vs-CO', texture: '',
    },
    villainTags: ['TAG'],
  });
  now += 1000;
  logger.observe(tableSnap({
    hero: [],
    pot: 0,
    seats: baseSeats(1090, 0, true),
  }), {});
  const hand = logger.getPublicHands()[0];
  assert.deepEqual(Object.keys(hand).sort(), ['actions', 'board', 'decisions', 'hand_id', 'hero', 'result', 'script_version', 'showdown', 'table', 'ts']);
  assert.equal(hand.decisions[0].spot, '3bet');
  assert.equal(hand.decisions[0].chart, '3bet-BB-vs-CO');
  assert.match(hand.decisions[0].reason, /3-bet: AQs vs CO open/);
  assert.match(source, /Bankroll \(optional\)/);
  assert.match(source, /Session stop-loss in buy-ins/);
  assert.doesNotMatch(source, /\.innerHTML\s*=/);
});

function threeBetSeats(heroBet, villainBet) {
  return [
    { id: 'player-1', name: 'Hero', position: 'BTN', bet: heroBet, isHero: true },
    { id: 'player-2', name: 'Small', position: 'SB', bet: 5 },
    { id: 'player-3', name: 'BigBlind', position: 'BB', bet: villainBet },
  ];
}

test('preflop raise count reads 3-bets, 4-bets, and 5-bet shoves from the log', () => {
  [7, 9, 10, 11, 12].forEach((bbMult) => {
    const to = bbMult * 10;
    const spot = Core.detectPreflopSpot({
      seats: threeBetSeats(25, to),
      logLines: [
        'Small posts small blind $5',
        'BigBlind posts big blind $10',
        'Hero raises $25',
        'BigBlind raises $' + to,
      ],
    }, 10);
    assert.equal(spot.raiseCount, 2, bbMult + 'bb 3-bet should count as 2 raises');
    assert.equal(spot.facing3Bet, true);
    assert.equal(spot.facing4Bet, false);
    assert.equal(spot.raiseSource, 'log');
    const ako = preflopAdvice({
      heroCards: ['As', 'Kd'], position: 'BTN', seatCount: 6,
      facing3Bet: spot.facing3Bet, facing4Bet: spot.facing4Bet,
      callAmount: to - 25, pot: 25 + to + 15, canCheck: false, inPosition: true,
    });
    assert.match(ako.reason, /4-bet: AKo/);
    const aa = preflopAdvice({
      heroCards: ['Ah', 'As'], position: 'BTN', seatCount: 6,
      facing3Bet: spot.facing3Bet, facing4Bet: spot.facing4Bet,
      callAmount: to - 25, pot: 25 + to + 15, canCheck: false, inPosition: true,
    });
    assert.match(aa.reason, /4-bet: AA/);
    assert.doesNotMatch(aa.reason, /5-bet/);
    const qq = preflopAdvice({
      heroCards: ['Qh', 'Qs'], position: 'BTN', seatCount: 6,
      facing3Bet: spot.facing3Bet, facing4Bet: spot.facing4Bet,
      callAmount: to - 25, pot: 25 + to + 15, canCheck: false, inPosition: true,
    });
    assert.equal(qq.action, 'RAISE');
    assert.match(qq.reason, /4-bet: QQ/);
    assert.doesNotMatch(qq.reason, /Call 4-bet|5-bet/);
  });

  const four = Core.detectPreflopSpot({
    seats: [
      { id: 'player-1', name: 'Hero', position: 'BTN', bet: 240, isHero: false },
      { id: 'player-3', name: 'BigBlind', position: 'BB', bet: 100, isHero: true },
    ],
    logLines: [
      'BigBlind posts big blind $10',
      'Hero raises $25',
      'BigBlind raises $100',
      'Hero raises $240',
    ],
  }, 10);
  assert.equal(four.raiseCount, 3);
  assert.equal(four.facing4Bet, true);
  assert.equal(four.facing3Bet, false);

  const five = Core.detectPreflopSpot({
    seats: threeBetSeats(100, 1000),
    logLines: [
      'Small posts small blind $5',
      'BigBlind posts big blind $10',
      'Hero raises $25',
      'BigBlind raises $100',
      'Hero raises $240',
      'BigBlind is all-in $1000',
    ],
  }, 10);
  assert.equal(five.raiseCount, 4);
  assert.equal(five.facing4Bet, true);

  const fromActions = Core.detectPreflopSpot({
    seats: threeBetSeats(25, 100),
    preflopActions: [
      { street: 'preflop', action: 'post', amount: 5, position: 'SB', name: 'Small' },
      { street: 'preflop', action: 'post', amount: 10, position: 'BB', name: 'BigBlind' },
      { street: 'preflop', action: 'raise', amount: 25, position: 'BTN', name: 'Hero', isHero: true },
      { street: 'preflop', action: 'raise', amount: 100, position: 'BB', name: 'BigBlind' },
    ],
  }, 10);
  assert.equal(fromActions.raiseCount, 2);
  assert.equal(fromActions.raiseSource, 'actions');
});

test('6-max openers fold 55-72% of opens to a 3-bet', () => {
  function cardsFromCode(code) {
    if (code.length === 2) return [code[0] + 's', code[1] + 'h'];
    if (code.endsWith('s')) return [code[0] + 's', code[1] + 's'];
    return [code[0] + 's', code[1] + 'h'];
  }
  function combos(code) {
    return code.length === 2 ? 6 : code.endsWith('s') ? 4 : 12;
  }
  ['UTG', 'MP', 'CO', 'BTN', 'SB'].forEach((pos) => {
    const open = Array.from(Core.expandRange(Core.openRangeFor(6, pos)));
    const ip = pos === 'BTN' || pos === 'CO';
    let openN = 0;
    let foldN = 0;
    open.forEach((code) => {
      const n = combos(code);
      openN += n;
      const advice = Core.adviseAction({
        equity: 0.4, pot: 140, callAmount: 90, canCheck: false, street: 'preflop',
        bigBlind: 10, stack: 1000, seatCount: 6, position: pos,
        heroCards: cardsFromCode(code), facing3Bet: true, inPosition: ip,
      });
      if (advice.action === 'FOLD') foldN += n;
    });
    const pct = (foldN / openN) * 100;
    assert.ok(pct >= 55 && pct <= 72, pos + ' fold to 3-bet ' + pct.toFixed(1) + '%');
  });
  const btnCall = preflopAdvice({
    heroCards: ['8c', '8d'], position: 'BTN', seatCount: 6,
    facing3Bet: true, inPosition: true, callAmount: 90, pot: 140,
  });
  assert.equal(btnCall.action, 'CALL');
  const btnAce = preflopAdvice({
    heroCards: ['As', '5s'], position: 'BTN', seatCount: 6,
    facing3Bet: true, inPosition: true, callAmount: 90, pot: 140,
  });
  assert.equal(btnAce.action, 'RAISE');
});

test('c-bet advice applies only when hero made the last preflop raise', () => {
  const heroOpen = Core.detectPreflopSpot({
    seats: [
      { id: 'player-1', name: 'Hero', position: 'BTN', bet: 25, isHero: true },
      { id: 'player-3', name: 'BigBlind', position: 'BB', bet: 10 },
    ],
    logLines: ['BigBlind posts big blind $10', 'Hero raises $25', 'BigBlind calls $25'],
  }, 10);
  assert.equal(heroOpen.lastRaiserIsHero, true);
  assert.equal(Core.heroWasPreflopAggressor(heroOpen, { id: 'player-1', name: 'Hero', isHero: true }), true);

  const heroCall = Core.detectPreflopSpot({
    seats: [
      { id: 'player-1', name: 'Hero', position: 'BB', bet: 25, isHero: true },
      { id: 'player-2', name: 'Button', position: 'BTN', bet: 25 },
    ],
    logLines: ['Hero posts big blind $10', 'Button raises $25', 'Hero calls $25'],
  }, 10);
  assert.equal(heroCall.lastRaiserIsHero, false);
  assert.equal(Core.heroWasPreflopAggressor(heroCall, { id: 'player-1', name: 'Hero', isHero: true }), false);

  const cbet = Core.adviseAction({
    equity: 0.42, pot: 100, callAmount: 0, canCheck: true, street: 'flop',
    handCategory: 0, handDesc: 'High Card, Ace', boardCards: ['Kc', '7d', '2s'],
    heroIsAggressor: true, inPosition: true, opponents: 1, spr: 8, stack: 1000,
  });
  assert.equal(cbet.action, 'RAISE');
  assert.match(cbet.reason, /c-bet/i);
  assert.equal(cbet.spot, 'cbet');

  const caller = Core.adviseAction({
    equity: 0.42, pot: 100, callAmount: 0, canCheck: true, street: 'flop',
    handCategory: 0, handDesc: 'High Card, Ace', boardCards: ['Kc', '7d', '2s'],
    heroIsAggressor: false, inPosition: true, opponents: 1, spr: 8, stack: 1000,
  });
  assert.equal(caller.action, 'CHECK');
  assert.doesNotMatch(caller.reason, /c-bet/i);
  assert.notEqual(caller.spot, 'cbet');
});

test('past-tense Torn log lines parse as raises, posts, calls, folds, and checks', () => {
  const seats = [
    { id: 'player-1', name: 'Ken', position: 'BTN', isHero: true },
    { id: 'player-2', name: 'Bob', position: 'BB' },
    { id: 'player-3', name: 'Sam', position: 'SB' },
  ];
  assert.equal(Core.parsePokerLogLine('Ken raised $250', seats).action, 'raise');
  assert.equal(Core.parsePokerLogLine('Bob posted big blind $100', seats).action, 'post');
  assert.equal(Core.parsePokerLogLine('Sam folded', seats).action, 'fold');
  assert.equal(Core.parsePokerLogLine('Bob called $250', seats).action, 'call');
  assert.equal(Core.parsePokerLogLine('Ken checked', seats).action, 'check');
  assert.equal(Core.parsePokerLogLine('Ken bet $400', seats).action, 'bet');
  assert.equal(Core.parsePokerLogLine('Ken raises $250', seats).action, 'raise');
  const spot = Core.detectPreflopSpot({
    seats: [
      { id: 'player-1', name: 'Ken', position: 'BTN', bet: 250, isHero: true },
      { id: 'player-2', name: 'Bob', position: 'BB', bet: 1000 },
      { id: 'player-3', name: 'Sam', position: 'SB', bet: 50, folded: true },
    ],
    logLines: [
      'Sam posted small blind $50',
      'Bob posted big blind $100',
      'Ken raised $250',
      'Sam folded',
      'Bob raised $1000',
    ],
  }, 100);
  assert.equal(spot.raiseCount, 2);
  assert.equal(spot.facing3Bet, true);
  assert.equal(spot.raiseSource, 'log');
});

test('raise log counting ignores earlier hands before the last Game started line', () => {
  const seats = [
    { id: 'player-1', name: 'Hero', position: 'BTN', bet: 10, isHero: true },
    { id: 'player-2', name: 'Cutoff', position: 'CO', bet: 25 },
    { id: 'player-3', name: 'BigBlind', position: 'BB', bet: 10 },
  ];
  const logLines = [
    'Game 1001 started',
    'BigBlind posted big blind $10',
    'Cutoff raised $25',
    'BigBlind raised $100',
    'Cutoff raised $240',
    'Game 1002 started',
    'BigBlind posted big blind $10',
    'Cutoff raised $25',
  ];
  const spot = Core.detectPreflopSpot({ seats, logLines }, 10);
  assert.equal(spot.raiseCount, 1);
  assert.equal(spot.facingRaise, true);
  assert.equal(spot.facing3Bet, false);
  assert.equal(spot.facing4Bet, false);
  assert.equal(spot.openerPos, 'CO');
  [
    ['As', 'Jd'],
    ['Th', 'Td'],
    ['Ks', 'Qd'],
    ['7s', '6s'],
  ].forEach((cards) => {
    const advice = preflopAdvice({
      heroCards: cards, position: 'BTN', seatCount: 6, openerPos: spot.openerPos,
      facingRaise: spot.facingRaise, facing3Bet: spot.facing3Bet, facing4Bet: spot.facing4Bet,
      callAmount: 25, pot: 40, canCheck: false, inPosition: true,
    });
    assert.ok(advice.action === 'CALL' || advice.action === 'RAISE', cards.join('') + ' should continue vs a CO open');
    assert.doesNotMatch(advice.reason, /Fold vs 4-bet/);
  });
});

test('bet-size fallback detects a 22bb 4-bet and keeps the original opener', () => {
  const seats = [
    { id: 'player-1', name: 'Cutoff', position: 'CO', bet: 220 },
    { id: 'player-2', name: 'Hero', position: 'BB', bet: 100, isHero: true },
    { id: 'player-3', name: 'Small', position: 'SB', bet: 5, folded: true },
  ];
  const fallback = Core.detectPreflopSpot({ seats }, 10);
  assert.equal(fallback.raiseSource, 'fallback');
  assert.equal(fallback.raiseCount, 3);
  assert.equal(fallback.facing4Bet, true);
  assert.equal(fallback.facing3Bet, false);
  assert.equal(fallback.openerPos, 'CO');

  const logged = Core.detectPreflopSpot({
    seats,
    logLines: [
      'Small posted small blind $5',
      'Hero posted big blind $10',
      'Cutoff raised $25',
      'Hero raised $100',
      'Cutoff raised $220',
    ],
  }, 10);
  assert.equal(logged.raiseCount, 3);
  assert.equal(logged.openerPos, 'CO');

  [['Qh', 'Qs'], ['As', 'Kd'], ['Jh', 'Jd'], ['As', 'Qs']].forEach((cards) => {
    const fromFallback = preflopAdvice({
      heroCards: cards, position: 'BB', seatCount: 6,
      facing3Bet: fallback.facing3Bet, facing4Bet: fallback.facing4Bet,
      callAmount: 120, pot: 340, canCheck: false, inPosition: false,
    });
    const fromLog = preflopAdvice({
      heroCards: cards, position: 'BB', seatCount: 6,
      facing3Bet: logged.facing3Bet, facing4Bet: logged.facing4Bet,
      callAmount: 120, pot: 340, canCheck: false, inPosition: false,
    });
    assert.equal(fromFallback.action, fromLog.action, cards.join(''));
    assert.equal(fromFallback.reason, fromLog.reason, cards.join(''));
  });
});

test('non-aggressor pot control is labeled as a pot-control check', () => {
  const advice = Core.adviseAction({
    equity: 0.58, pot: 100, callAmount: 0, canCheck: true, street: 'flop',
    handCategory: 1, handDesc: 'Top Pair (8 kicker)', boardCards: ['Kc', '7d', '2s'],
    heroIsAggressor: false, inPosition: false, opponents: 1, spr: 10, stack: 1000,
  });
  assert.equal(advice.action, 'CHECK');
  assert.equal(advice.spot, 'potcontrol');
  assert.match(advice.reason, /pot control/i);
});

test('timing tells need 15 samples, then tag snap-calls and tank-bets with a capped weight', () => {
  const player = Core.emptyPlayer('Snap');
  for (let i = 0; i < 14; i++) Core.recordPlayerTiming(player, 'flop', 'call', 700);
  assert.equal(Core.timingTellRead(player).ready, false);
  assert.deepEqual(Core.opponentTellTags(player), []);
  Core.recordPlayerTiming(player, 'flop', 'call', 650);
  for (let i = 0; i < 6; i++) Core.recordPlayerTiming(player, 'turn', 'bet', 11000);
  const read = Core.timingTellRead(player);
  assert.equal(read.ready, true);
  assert.ok(read.n >= Core.TIMING_SAMPLE_MIN);
  assert.ok(read.tags.indexOf('Snap-calls light') >= 0);
  assert.ok(read.tags.indexOf('Tanks then bets = strong') >= 0);
  const adj = Core.tellTightnessAdjust(player);
  assert.ok(Math.abs(adj.weight) <= Core.TELL_WEIGHT_CAP);
  assert.ok(Math.abs(adj.widthDelta) <= Core.TELL_WEIGHT_CAP);
  const tight = Core.estimateVillainTightness(player, 'flop', true, false);
  assert.ok(tight.tellWeight <= Core.TELL_WEIGHT_CAP);
  assert.match(source, /Show opponent tells/);
  assert.match(source, /showTells:\s*true/);
});

test('bet-size tells correlate small bets and overbets with showdown strength', () => {
  const player = Core.emptyPlayer('Sizer');
  for (let i = 0; i < 7; i++) {
    Core.recordPlayerBetSize(player, 'flop', 20, 100);
    Core.correlateBetSizeShowdown(player, ['7c', '2d'], ['Ah', 'Kd', '9s', '3c', 'Jh']);
    player.tells.hand.bets = [];
  }
  assert.equal(Core.sizingTellRead(player).ready, false);
  Core.recordPlayerBetSize(player, 'flop', 20, 100);
  Core.correlateBetSizeShowdown(player, ['7c', '2d'], ['Ah', 'Kd', '9s', '3c', 'Jh']);
  player.tells.hand.bets = [];
  for (let i = 0; i < 3; i++) {
    Core.recordPlayerBetSize(player, 'river', 180, 120);
    Core.correlateBetSizeShowdown(player, ['As', 'Ad'], ['Ah', 'Kd', '9s', 'Ac', '2h']);
    player.tells.hand.bets = [];
  }
  const read = Core.sizingTellRead(player);
  assert.equal(read.ready, true);
  assert.ok(read.tags.indexOf('Small bets = weak') >= 0);
  assert.ok(read.tags.indexOf('Overbets = nuts') >= 0);
  assert.ok(Math.abs(read.weight) <= Core.TELL_WEIGHT_CAP);
});

test('tilt tells flag a likely tilt after a big lost pot and then decay', () => {
  const player = Core.emptyPlayer('Tilter');
  player.hands = 20;
  player.vpip = 10;
  player.bets = 8;
  player.raises = 6;
  player.calls = 4;
  assert.equal(Core.noteBigLostPot(player, 400, 500, 1000), true);
  Core.noteTiltSignals(player, { vpipUp: true, aggressionUp: true, faster: true, rebuy: true });
  const flagged = Core.tiltTellRead(player);
  assert.equal(flagged.ready, true);
  assert.equal(flagged.tags[0], 'Likely tilt');
  assert.ok(Core.opponentTellTags(player).indexOf('Likely tilt') >= 0);
  assert.ok(Core.tellTightnessAdjust(player).widthDelta > 0);
  for (let i = 0; i < 10; i++) Core.decayTilt(player);
  assert.equal(Core.tiltTellRead(player).ready, false);
  assert.equal(player.tells.tilt.handsLeft, 0);
});

test('no-log fallback treats a 6bb open or isolation raise as one raise, and keeps the 5-bet opener', () => {
  const coOpen = Core.detectPreflopSpot({
    seats: [
      { id: 'player-1', name: 'Hero', position: 'BTN', bet: 0, isHero: true },
      { id: 'player-2', name: 'Cutoff', position: 'CO', bet: 60 },
      { id: 'player-3', name: 'Small', position: 'SB', bet: 5 },
      { id: 'player-4', name: 'BigBlind', position: 'BB', bet: 10 },
    ],
  }, 10);
  assert.equal(coOpen.raiseSource, 'fallback');
  assert.equal(coOpen.raiseCount, 1);
  assert.equal(coOpen.facing3Bet, false);
  assert.equal(coOpen.facingRaise, true);
  assert.equal(coOpen.openerPos, 'CO');

  const iso = Core.detectPreflopSpot({
    seats: [
      { id: 'player-1', name: 'Hero', position: 'BB', bet: 10, isHero: true },
      { id: 'player-2', name: 'Limpy', position: 'CO', bet: 10 },
      { id: 'player-3', name: 'Small', position: 'SB', bet: 60 },
      { id: 'player-4', name: 'Button', position: 'BTN', bet: 0, folded: true },
    ],
  }, 10);
  assert.equal(iso.raiseCount, 1);
  assert.equal(iso.facing3Bet, false);
  assert.equal(iso.limpers, 1);
  assert.equal(iso.openerPos, 'SB');

  const five = Core.detectPreflopSpot({
    seats: [
      { id: 'player-1', name: 'Cutoff', position: 'CO', bet: 220, isHero: true },
      { id: 'player-2', name: 'BigBlind', position: 'BB', bet: 500 },
      { id: 'player-3', name: 'Small', position: 'SB', bet: 5, folded: true },
    ],
  }, 10);
  assert.equal(five.raiseSource, 'fallback');
  assert.equal(five.raiseCount, 4);
  assert.equal(five.facing4Bet, true);
  assert.equal(five.openerPos, 'CO');
});

test('hand-log payload keeps only allowed top-level fields and stores timing on actions', () => {
  let now = Date.parse('2026-12-31T19:00:00.000Z');
  const logger = Core.createHandLogger({ version: '2.6.0', now: () => now });
  const startSeats = [
    seat({ id: 'player-1', name: 'Hero', position: 'BTN', stack: 1000, bet: 0, isHero: true, cards: ['As', 'Kh'] }),
    seat({ id: 'player-2', name: 'Villain', position: 'BB', stack: 980, bet: 20 }),
  ];
  startSeats[1].isTurn = true;
  logger.observe(tableSnap({
    hero: ['As', 'Kh'],
    pot: 30,
    seats: startSeats,
    actions: { heroTurn: false, callAmount: 20, canCheck: false },
  }), { now });
  now += 2400;
  const acted = [
    seat({ id: 'player-1', name: 'Hero', position: 'BTN', stack: 1000, bet: 0, isHero: true, cards: ['As', 'Kh'] }),
    seat({ id: 'player-2', name: 'Villain', position: 'BB', stack: 960, bet: 40 }),
  ];
  acted[0].isTurn = true;
  logger.observe(tableSnap({
    hero: ['As', 'Kh'],
    pot: 50,
    seats: acted,
    actions: { heroTurn: true, callAmount: 40, canCheck: false },
  }), {
    now,
    advice: { action: 'CALL', amount: 40, reason: 'call', equity: 0.5, odds: 0.4, spr: 10 },
  });
  now += 800;
  logger.observe(tableSnap({
    hero: [],
    pot: 0,
    seats: [
      seat({ id: 'player-1', name: 'Hero', position: 'BTN', stack: 960, bet: 0, isHero: true, folded: true, cards: [] }),
      seat({ id: 'player-2', name: 'Villain', position: 'BB', stack: 1020, bet: 0 }),
    ],
  }), { now });
  const hand = logger.getPublicHands()[0];
  const keys = Object.keys(hand).sort();
  keys.forEach((key) => assert.ok(Core.HAND_LOG_TOP_FIELDS.indexOf(key) >= 0, key));
  assert.deepEqual(keys, ['actions', 'board', 'decisions', 'hand_id', 'hero', 'result', 'script_version', 'showdown', 'table', 'ts']);
  assert.equal(hand.timing, undefined);
  assert.equal(hand.tells, undefined);
  const timed = (hand.actions || []).find((a) => a && a.ms);
  assert.ok(timed, 'expected an action with ms');
  assert.ok(timed.ms >= 2000);
  const payload = Core.buildHandSyncPayload({ version: '2.6.0', install_id: 'x' }, [hand]);
  Object.keys(payload.hands[0]).forEach((key) => {
    assert.ok(Core.HAND_LOG_TOP_FIELDS.indexOf(key) >= 0, key);
  });
  assert.equal(Core.MAX_PLAYERS, 300);
});

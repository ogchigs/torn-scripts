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
  assert.match(source, /@name\s+Shark - Torn Poker HUD/);
  assert.match(source, /@version\s+1\.0\.0/);
  assert.doesNotMatch(source, /\bfetch\s*\(/);
  assert.doesNotMatch(source, /XMLHttpRequest/);
  assert.doesNotMatch(source, /GM_xmlhttpRequest/);
  assert.doesNotMatch(source, /\.click\s*\(/);
  assert.doesNotMatch(source, /\.innerHTML\s*=/);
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

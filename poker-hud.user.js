// ==UserScript==
// @name         Shark - Torn Poker HUD
// @namespace    https://github.com/ogchigs/torn-scripts
// @version      1.0.0
// @description  100% local, read-only Torn PDA & desktop Texas Hold'em HUD: live win equity, pot odds, outs, decision advice, and persistent opponent profiler.
// @author       OGChigs
// @match        *://www.torn.com/page.php?sid=holdem*
// @match        *://torn.com/page.php?sid=holdem*
// @match        *://www.torn.com/loader.php?sid=holdem*
// @match        *://torn.com/loader.php?sid=holdem*
// @grant        GM_getValue
// @grant        GM_setValue
// @run-at       document-idle
// @updateURL    https://raw.githubusercontent.com/ogchigs/torn-scripts/main/poker-hud.user.js
// @downloadURL  https://raw.githubusercontent.com/ogchigs/torn-scripts/main/poker-hud.user.js
// ==/UserScript==

// Display-only Hold'em HUD. Reads the table already on screen. Never clicks, never
// talks to the network, never asks for an API key. Storage stays on this device.

(function () {
  'use strict';

  const VERSION = '1.0.0';
  const PREFIX = 'shark-poker:';
  const MAX_PLAYERS = 300;
  const RANK_CHARS = 'xx23456789TJQKA';
  const RANK_FROM = {
    '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9,
    '10': 10, t: 10, ten: 10, j: 11, jack: 11, q: 12, queen: 12,
    k: 13, king: 13, a: 14, ace: 14,
  };
  const SUIT_FROM = {
    s: 's', spade: 's', spades: 's',
    h: 'h', heart: 'h', hearts: 'h',
    d: 'd', diamond: 'd', diamonds: 'd',
    c: 'c', club: 'c', clubs: 'c',
  };
  const SUIT_ORDER = { s: 0, h: 1, d: 2, c: 3 };
  const CAT_NAMES = [
    'High Card', 'One Pair', 'Two Pair', 'Three of a Kind', 'Straight',
    'Flush', 'Full House', 'Four of a Kind', 'Straight Flush', 'Royal Flush',
  ];
  const CARD_CLASS_RE = /(spades|hearts|diamonds|clubs)-(ace|king|queen|jack|ten|10|[2-9atjqk])(?:___|_|\b|$)/i;
  const CARD_LABEL_RE = /^(10|[2-9]|jack|queen|king|ace)\s+of\s+(spades?|hearts?|diamonds?|clubs?)$/i;
  const POSITIONS_BY_COUNT = {
    2: ['BTN', 'BB'],
    3: ['BTN', 'SB', 'BB'],
    4: ['BTN', 'SB', 'BB', 'CO'],
    5: ['BTN', 'SB', 'BB', 'UTG', 'CO'],
    6: ['BTN', 'SB', 'BB', 'UTG', 'MP', 'CO'],
    7: ['BTN', 'SB', 'BB', 'UTG', 'MP', 'HJ', 'CO'],
    8: ['BTN', 'SB', 'BB', 'UTG', 'UTG', 'MP', 'HJ', 'CO'],
    9: ['BTN', 'SB', 'BB', 'UTG', 'UTG', 'MP', 'HJ', 'CO', 'CO'],
  };

  function rankValue(token) {
    if (token == null) return 0;
    const key = String(token).trim().toLowerCase();
    return RANK_FROM[key] || 0;
  }

  function suitValue(token) {
    if (token == null) return '';
    const key = String(token).trim().toLowerCase();
    return SUIT_FROM[key] || '';
  }

  function makeCard(rank, suit) {
    const r = typeof rank === 'number' ? rank : rankValue(rank);
    const s = suitValue(suit);
    if (r < 2 || r > 14 || !s) return null;
    return { rank: r, suit: s, id: RANK_CHARS[r] + s };
  }

  function parseCardId(id) {
    if (!id) return null;
    if (typeof id === 'object' && id.rank && id.suit) return makeCard(id.rank, id.suit);
    const s = String(id).trim();
    if (s.length < 2) return null;
    const suit = s.slice(-1);
    const rank = s.slice(0, -1);
    return makeCard(rank, suit);
  }

  function normalizeCards(list) {
    const out = [];
    const seen = new Set();
    (list || []).forEach((c) => {
      const card = parseCardId(c);
      if (card && !seen.has(card.id)) {
        seen.add(card.id);
        out.push(card);
      }
    });
    return out;
  }

  function cardIds(list) {
    return normalizeCards(list).map((c) => c.id).sort();
  }

  function parseCardClass(className) {
    const m = String(className || '').match(CARD_CLASS_RE);
    if (!m) return null;
    const card = makeCard(m[2], m[1]);
    return card ? card.id : null;
  }

  function parseCardLabel(label) {
    const text = String(label || '').trim();
    if (!text || /face\s*down/i.test(text)) return null;
    const m = text.match(CARD_LABEL_RE);
    if (!m) return null;
    const card = makeCard(m[1], m[2]);
    return card ? card.id : null;
  }

  function parseCurrency(text) {
    if (text == null) return null;
    const raw = String(text).replace(/,/g, '').trim();
    if (!raw) return null;
    const m = raw.match(/\$?\s*([0-9]*\.?[0-9]+)\s*([kmb])?/i);
    if (!m) return null;
    let n = parseFloat(m[1]);
    if (!Number.isFinite(n)) return null;
    const suf = (m[2] || '').toLowerCase();
    if (suf === 'k') n *= 1e3;
    else if (suf === 'm') n *= 1e6;
    else if (suf === 'b') n *= 1e9;
    return Math.round(n);
  }

  function formatMoney(n) {
    if (n == null || !Number.isFinite(n)) return '--';
    const sign = n < 0 ? '-' : '';
    const v = Math.abs(n);
    if (v >= 1e9) return sign + '$' + (v / 1e9).toFixed(v >= 1e10 ? 1 : 2).replace(/\.0+$/, '') + 'b';
    if (v >= 1e6) return sign + '$' + (v / 1e6).toFixed(v >= 1e7 ? 1 : 2).replace(/\.0+$/, '') + 'm';
    if (v >= 1e4) return sign + '$' + Math.round(v / 1e3) + 'k';
    return sign + '$' + Math.round(v).toLocaleString('en-US');
  }

  function fullDeck() {
    const deck = [];
    for (let r = 2; r <= 14; r++) {
      ['s', 'h', 'd', 'c'].forEach((s) => deck.push(makeCard(r, s)));
    }
    return deck;
  }

  function remainingDeck(known) {
    const used = new Set(normalizeCards(known).map((c) => c.id));
    return fullDeck().filter((c) => !used.has(c.id));
  }

  function straightHighFromMask(mask) {
    for (let hi = 14; hi >= 6; hi--) {
      let ok = true;
      for (let k = 0; k < 5; k++) {
        if (((mask >> (hi - k)) & 1) === 0) { ok = false; break; }
      }
      if (ok) return hi;
    }
    const wheel = (1 << 14) | (1 << 5) | (1 << 4) | (1 << 3) | (1 << 2);
    if ((mask & wheel) === wheel) return 5;
    return 0;
  }

  function packScore(category, kickers) {
    let score = category;
    for (let i = 0; i < 5; i++) score = score * 15 + (kickers[i] || 0);
    return score;
  }

  function evaluateCards(cards) {
    const list = normalizeCards(cards);
    if (list.length < 5) {
      return { category: 0, name: 'Incomplete', score: 0, kickers: [], cards: list };
    }
    const rankCount = new Array(15).fill(0);
    const suitCount = { s: 0, h: 0, d: 0, c: 0 };
    const suitMask = { s: 0, h: 0, d: 0, c: 0 };
    let rankMask = 0;
    list.forEach((c) => {
      rankCount[c.rank] += 1;
      suitCount[c.suit] += 1;
      suitMask[c.suit] |= 1 << c.rank;
      rankMask |= 1 << c.rank;
    });

    let flushSuit = '';
    ['s', 'h', 'd', 'c'].forEach((s) => { if (suitCount[s] >= 5) flushSuit = s; });

    if (flushSuit) {
      const sf = straightHighFromMask(suitMask[flushSuit]);
      if (sf) {
        const category = sf === 14 ? 9 : 8;
        return {
          category,
          name: CAT_NAMES[category],
          score: packScore(category, [sf]),
          kickers: [sf],
          cards: list,
        };
      }
    }

    const byCount = [];
    for (let r = 14; r >= 2; r--) {
      if (rankCount[r]) byCount.push({ rank: r, count: rankCount[r] });
    }
    byCount.sort((a, b) => b.count - a.count || b.rank - a.rank);

    if (byCount[0].count === 4) {
      const kicker = byCount[1].rank;
      return { category: 7, name: CAT_NAMES[7], score: packScore(7, [byCount[0].rank, kicker]), kickers: [byCount[0].rank, kicker], cards: list };
    }

    const trips = byCount.filter((x) => x.count === 3).map((x) => x.rank);
    const pairs = byCount.filter((x) => x.count === 2).map((x) => x.rank);
    if (trips.length && (pairs.length || trips.length > 1)) {
      const trip = trips[0];
      const pair = trips.length > 1 ? trips[1] : pairs[0];
      return { category: 6, name: CAT_NAMES[6], score: packScore(6, [trip, pair]), kickers: [trip, pair], cards: list };
    }

    if (flushSuit) {
      const flushRanks = list.filter((c) => c.suit === flushSuit).map((c) => c.rank).sort((a, b) => b - a).slice(0, 5);
      return { category: 5, name: CAT_NAMES[5], score: packScore(5, flushRanks), kickers: flushRanks, cards: list };
    }

    const straight = straightHighFromMask(rankMask);
    if (straight) {
      return { category: 4, name: CAT_NAMES[4], score: packScore(4, [straight]), kickers: [straight], cards: list };
    }

    if (trips.length) {
      const kickers = byCount.filter((x) => x.rank !== trips[0]).map((x) => x.rank).slice(0, 2);
      return { category: 3, name: CAT_NAMES[3], score: packScore(3, [trips[0]].concat(kickers)), kickers: [trips[0]].concat(kickers), cards: list };
    }

    if (pairs.length >= 2) {
      const hi = Math.max(pairs[0], pairs[1]);
      const lo = Math.min(pairs[0], pairs[1]);
      const kicker = byCount.find((x) => x.rank !== hi && x.rank !== lo).rank;
      return { category: 2, name: CAT_NAMES[2], score: packScore(2, [hi, lo, kicker]), kickers: [hi, lo, kicker], cards: list };
    }

    if (pairs.length === 1) {
      const kickers = byCount.filter((x) => x.rank !== pairs[0]).map((x) => x.rank).slice(0, 3);
      return { category: 1, name: CAT_NAMES[1], score: packScore(1, [pairs[0]].concat(kickers)), kickers: [pairs[0]].concat(kickers), cards: list };
    }

    const highs = byCount.map((x) => x.rank).slice(0, 5);
    return { category: 0, name: CAT_NAMES[0], score: packScore(0, highs), kickers: highs, cards: list };
  }

  function evaluateHand(cards) {
    return evaluateCards(cards);
  }

  function rankWord(rank, plural) {
    const names = { 14: 'Ace', 13: 'King', 12: 'Queen', 11: 'Jack', 10: 'Ten', 9: 'Nine', 8: 'Eight', 7: 'Seven', 6: 'Six', 5: 'Five', 4: 'Four', 3: 'Three', 2: 'Two' };
    const base = names[rank] || String(rank);
    if (!plural) return base;
    if (rank === 6) return 'Sixes';
    return base + 's';
  }

  function describeHand(heroCards, boardCards) {
    const hero = normalizeCards(heroCards);
    const board = normalizeCards(boardCards);
    if (hero.length < 2) return 'Waiting for cards';
    if (board.length < 3) {
      const a = hero[0];
      const b = hero[1];
      const pair = a.rank === b.rank;
      const suited = a.suit === b.suit;
      const hi = Math.max(a.rank, b.rank);
      const lo = Math.min(a.rank, b.rank);
      if (pair) return 'Pocket ' + rankWord(hi, true);
      return rankWord(hi) + '-' + rankWord(lo) + (suited ? ' suited' : ' offsuit');
    }
    const made = evaluateCards(hero.concat(board));
    if (board.length >= 5) {
      const boardOnly = evaluateCards(board);
      if (made.score === boardOnly.score) return 'Board Plays (Chop)';
    }
    if (made.category === 9) return 'Royal Flush';
    if (made.category === 8) return made.kickers[0] === 5 ? 'Straight Flush (wheel)' : 'Straight Flush, ' + rankWord(made.kickers[0]) + '-high';
    if (made.category === 7) return 'Four of a Kind, ' + rankWord(made.kickers[0], true);
    if (made.category === 6) return 'Full House, ' + rankWord(made.kickers[0], true) + ' full of ' + rankWord(made.kickers[1], true);
    if (made.category === 5) {
      const heroFlush = hero.some((c) => board.concat(hero).filter((x) => x.suit === c.suit).length >= 5 && made.kickers[0] === Math.max.apply(null, hero.concat(board).filter((x) => x.suit === c.suit).map((x) => x.rank)));
      return (heroFlush && hero.some((c) => c.rank === 14 && made.kickers[0] === 14) ? 'Nut Flush' : 'Flush') + ', ' + rankWord(made.kickers[0]) + '-high';
    }
    if (made.category === 4) return made.kickers[0] === 5 ? 'Straight (wheel)' : 'Straight, ' + rankWord(made.kickers[0]) + '-high';
    if (made.category === 3) {
      const set = hero[0].rank === hero[1].rank && hero[0].rank === made.kickers[0];
      return (set ? 'Set of ' : 'Three of a Kind, ') + rankWord(made.kickers[0], true);
    }
    if (made.category === 2) return 'Two Pair, ' + rankWord(made.kickers[0], true) + ' & ' + rankWord(made.kickers[1], true);
    if (made.category === 1) {
      const pair = made.kickers[0];
      const kicker = made.kickers[1];
      const boardRanks = board.map((c) => c.rank);
      const topBoard = Math.max.apply(null, boardRanks);
      const heroPair = hero[0].rank === pair || hero[1].rank === pair;
      const pocket = hero[0].rank === hero[1].rank;
      if (pocket) return 'Pocket Pair, ' + rankWord(pair, true);
      if (heroPair && pair === topBoard) return 'Top Pair (' + RANK_CHARS[kicker] + ' kicker)';
      const uniqueBoard = Array.from(new Set(boardRanks)).sort((a, b) => b - a);
      if (heroPair && uniqueBoard[1] === pair) return 'Middle Pair (' + RANK_CHARS[kicker] + ' kicker)';
      if (heroPair) return 'Bottom Pair (' + RANK_CHARS[kicker] + ' kicker)';
      return 'One Pair, ' + rankWord(pair, true);
    }
    return 'High Card, ' + rankWord(made.kickers[0]);
  }

  function chenScore(heroCards) {
    const hero = normalizeCards(heroCards);
    if (hero.length < 2) return 0;
    const hi = Math.max(hero[0].rank, hero[1].rank);
    const lo = Math.min(hero[0].rank, hero[1].rank);
    const pair = hi === lo;
    const suited = hero[0].suit === hero[1].suit;
    const gap = hi - lo - 1;
    let score = 0;
    if (hi === 14) score = 10;
    else if (hi === 13) score = 8;
    else if (hi === 12) score = 7;
    else if (hi === 11) score = 6;
    else score = hi / 2;
    if (pair) score = Math.max(5, hi);
    if (pair && hi < 5) score = 5;
    if (suited) score += 2;
    if (!pair) {
      if (gap === 1) score -= 1;
      else if (gap === 2) score -= 2;
      else if (gap === 3) score -= 4;
      else if (gap >= 4) score -= 5;
      if (gap <= 1 && hi < 12) score += 1;
    }
    return Math.round(score * 2) / 2;
  }

  function preflopTier(heroCards) {
    const score = chenScore(heroCards);
    if (score >= 10) return 'Premium';
    if (score >= 8) return 'Strong';
    if (score >= 6) return 'Playable';
    if (score >= 4) return 'Speculative';
    return 'Trash';
  }

  function positionAdjust(tier, position) {
    const order = ['Trash', 'Speculative', 'Playable', 'Strong', 'Premium'];
    let idx = order.indexOf(tier);
    if (idx < 0) idx = 0;
    if (position === 'BTN' || position === 'CO') idx = Math.min(4, idx + (tier === 'Trash' ? 0 : 1));
    if (position === 'UTG' || position === 'SB') idx = Math.max(0, idx - (tier === 'Premium' ? 0 : 1));
    return order[idx];
  }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0;
      a = a + 0x6D2B79F5 | 0;
      let t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  function shuffleInPlace(arr, rng) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  }

  function handShare(heroScore, villainScores) {
    let best = heroScore;
    for (let i = 0; i < villainScores.length; i++) if (villainScores[i] > best) best = villainScores[i];
    if (heroScore < best) return 0;
    let winners = 1;
    for (let i = 0; i < villainScores.length; i++) if (villainScores[i] === best) winners += 1;
    return 1 / winners;
  }

  function dealBoard(deck, boardNeeded, start) {
    const extra = [];
    for (let i = 0; i < boardNeeded; i++) extra.push(deck[start + i]);
    return extra;
  }

  function exactHeadsUp(hero, board) {
    const known = hero.concat(board);
    const deck = remainingDeck(known);
    const need = 5 - board.length;
    let share = 0;
    let total = 0;
    if (need === 0) {
      for (let i = 0; i < deck.length; i++) {
        for (let j = i + 1; j < deck.length; j++) {
          const villain = [deck[i], deck[j]];
          const hs = evaluateCards(hero.concat(board)).score;
          const vs = evaluateCards(villain.concat(board)).score;
          share += handShare(hs, [vs]);
          total += 1;
        }
      }
    } else if (need === 1) {
      for (let i = 0; i < deck.length; i++) {
        for (let j = i + 1; j < deck.length; j++) {
          const villain = [deck[i], deck[j]];
          for (let r = 0; r < deck.length; r++) {
            if (r === i || r === j) continue;
            const full = board.concat([deck[r]]);
            const hs = evaluateCards(hero.concat(full)).score;
            const vs = evaluateCards(villain.concat(full)).score;
            share += handShare(hs, [vs]);
            total += 1;
          }
        }
      }
    }
    return { equity: total ? share / total : 0, samples: total, method: 'exact' };
  }

  function knownVillainEquity(hero, board, villainHands) {
    const villains = villainHands.map((h) => normalizeCards(h));
    const used = hero.concat(board);
    villains.forEach((v) => used.push.apply(used, v));
    const deck = remainingDeck(used);
    const need = 5 - board.length;
    if (need === 0) {
      const hs = evaluateCards(hero.concat(board)).score;
      const vs = villains.map((v) => evaluateCards(v.concat(board)).score);
      return { equity: handShare(hs, vs), samples: 1, method: 'exact' };
    }
    if (need === 1) {
      let share = 0;
      deck.forEach((river) => {
        const full = board.concat([river]);
        const hs = evaluateCards(hero.concat(full)).score;
        const vs = villains.map((v) => evaluateCards(v.concat(full)).score);
        share += handShare(hs, vs);
      });
      return { equity: deck.length ? share / deck.length : 0, samples: deck.length, method: 'exact' };
    }
    if (need === 2 && villains.length === 1) {
      let share = 0;
      let total = 0;
      for (let i = 0; i < deck.length; i++) {
        for (let j = i + 1; j < deck.length; j++) {
          const full = board.concat([deck[i], deck[j]]);
          const hs = evaluateCards(hero.concat(full)).score;
          const vs = evaluateCards(villains[0].concat(full)).score;
          share += handShare(hs, [vs]);
          total += 1;
        }
      }
      return { equity: total ? share / total : 0, samples: total, method: 'exact' };
    }
    const iterations = 4000;
    const rng = Math.random;
    let share = 0;
    for (let n = 0; n < iterations; n++) {
      const live = deck.slice();
      shuffleInPlace(live, rng);
      const full = board.concat(live.slice(0, need));
      const hs = evaluateCards(hero.concat(full)).score;
      const vs = villains.map((v) => evaluateCards(v.concat(full)).score);
      share += handShare(hs, vs);
    }
    return { equity: share / iterations, samples: iterations, method: 'montecarlo' };
  }

  function rangeAccept(cardA, cardB, facingRaise, rng) {
    if (!facingRaise) return true;
    const score = chenScore([cardA, cardB]);
    if (score >= 7) return true;
    if (score >= 5) return rng() < 0.55;
    return rng() < 0.18;
  }

  function monteCarloEquity(hero, board, opponents, iterations, timeBudgetMs, facingRaise, rng) {
    const opps = Math.max(1, opponents | 0);
    const needBoard = Math.max(0, 5 - board.length);
    const start = Date.now();
    let share = 0;
    let samples = 0;
    const maxIter = Math.max(1, iterations | 0);
    for (let n = 0; n < maxIter; n++) {
      if (timeBudgetMs && n > 40 && (Date.now() - start) >= timeBudgetMs) break;
      const deck = remainingDeck(hero.concat(board));
      shuffleInPlace(deck, rng);
      let cursor = 0;
      const villainHands = [];
      let failed = false;
      for (let v = 0; v < opps; v++) {
        let guard = 0;
        let a;
        let b;
        do {
          if (cursor + 1 >= deck.length) { failed = true; break; }
          a = deck[cursor++];
          b = deck[cursor++];
          guard += 1;
        } while (!rangeAccept(a, b, facingRaise && board.length === 0, rng) && guard < 12);
        if (failed) break;
        villainHands.push([a, b]);
      }
      if (failed) continue;
      const extra = dealBoard(deck, needBoard, cursor);
      const fullBoard = board.concat(extra);
      const hs = evaluateCards(hero.concat(fullBoard)).score;
      const vs = villainHands.map((h) => evaluateCards(h.concat(fullBoard)).score);
      share += handShare(hs, vs);
      samples += 1;
    }
    return { equity: samples ? share / samples : 0, samples, method: 'montecarlo' };
  }

  const equityCache = new Map();

  function equityCacheKey(opts) {
    return [
      cardIds(opts.hero).join(''),
      cardIds(opts.board).join(''),
      String(opts.opponents || 1),
      opts.facingRaise ? 'r' : 'l',
      (opts.villainHands || []).map((h) => cardIds(h).join('')).join('|'),
      String(opts.iterations || 0),
    ].join('/');
  }

  function computeEquity(opts) {
    const hero = normalizeCards(opts.hero);
    const board = normalizeCards(opts.board);
    const opponents = Math.max(1, opts.opponents || 1);
    if (hero.length < 2) return { equity: 0, samples: 0, method: 'none', cached: false };
    const key = equityCacheKey({
      hero, board, opponents, facingRaise: !!opts.facingRaise,
      villainHands: opts.villainHands, iterations: opts.iterations,
    });
    if (!opts.skipCache && equityCache.has(key)) {
      const hit = equityCache.get(key);
      return { equity: hit.equity, samples: hit.samples, method: hit.method, cached: true };
    }
    let result;
    if (opts.villainHands && opts.villainHands.length) {
      result = knownVillainEquity(hero, board, opts.villainHands);
    }
    if (!result && opponents === 1 && board.length >= 4 && !opts.facingRaise) {
      result = exactHeadsUp(hero, board);
    }
    if (!result) {
      const iterations = opts.iterations || (board.length === 0 ? 2000 : 1800);
      const budget = opts.timeBudgetMs == null ? 0 : opts.timeBudgetMs;
      const rng = opts.rng || Math.random;
      result = monteCarloEquity(hero, board, opponents, iterations, budget, !!opts.facingRaise, rng);
    }
    if (!opts.skipCache) {
      equityCache.set(key, result);
      if (equityCache.size > 80) {
        const first = equityCache.keys().next().value;
        equityCache.delete(first);
      }
    }
    return { equity: result.equity, samples: result.samples, method: result.method, cached: false };
  }

  function clearEquityCache() {
    equityCache.clear();
  }

  function suitCounts(cards) {
    const out = { s: 0, h: 0, d: 0, c: 0 };
    cards.forEach((c) => { out[c.suit] += 1; });
    return out;
  }

  function isPairedBoard(board) {
    const seen = {};
    for (let i = 0; i < board.length; i++) {
      if (seen[board[i].rank]) return true;
      seen[board[i].rank] = true;
    }
    return false;
  }

  function boardFlushiness(board) {
    const counts = suitCounts(board);
    let max = 0;
    let suit = '';
    Object.keys(counts).forEach((s) => {
      if (counts[s] > max) { max = counts[s]; suit = s; }
    });
    return { max, suit, monotone: board.length >= 3 && max >= 3, fourFlush: max >= 4 };
  }

  function improvesHero(hero, board, card) {
    const before = evaluateCards(hero.concat(board));
    const after = evaluateCards(hero.concat(board).concat([card]));
    if (after.score > before.score) {
      const boardAfter = evaluateCards(board.concat([card]));
      if (after.score === boardAfter.score) return false;
      return true;
    }
    return false;
  }

  function completesFlush(hero, board, card) {
    const all = hero.concat(board);
    const counts = suitCounts(all);
    if (counts[card.suit] !== 4) return false;
    if (!hero.some((c) => c.suit === card.suit)) return false;
    return true;
  }

  function completesStraight(hero, board, card) {
    const before = evaluateCards(hero.concat(board));
    if (before.category >= 4) return false;
    const after = evaluateCards(hero.concat(board).concat([card]));
    const madeStraight = after.category === 4 || after.category === 8 || after.category === 9;
    if (!madeStraight) return false;
    const boardOnly = evaluateCards(board.concat([card]));
    if ((boardOnly.category === 4 || boardOnly.category === 8 || boardOnly.category === 9) && boardOnly.score === after.score) return false;
    return true;
  }

  function drawOutCards(hero, board) {
    const deck = remainingDeck(hero.concat(board));
    const outs = [];
    deck.forEach((card) => {
      if (completesFlush(hero, board, card) || completesStraight(hero, board, card)) outs.push(card);
    });
    return outs;
  }

  function classifyDraws(hero, board) {
    const all = hero.concat(board);
    const draws = [];
    const counts = suitCounts(all);
    const boardFlush = boardFlushiness(board);
    ['s', 'h', 'd', 'c'].forEach((s) => {
      if (counts[s] === 4 && hero.some((c) => c.suit === s)) draws.push(counts[s] && hero.filter((c) => c.suit === s).length && hero.some((c) => c.suit === s && c.rank === 14) ? 'Nut Flush Draw' : 'Flush Draw');
    });
    const ranks = Array.from(new Set(all.map((c) => c.rank))).sort((a, b) => a - b);
    const mask = ranks.reduce((m, r) => m | (1 << r), 0);
    let straightOutRanks = 0;
    for (let r = 2; r <= 14; r++) {
      if ((mask >> r) & 1) continue;
      if (straightHighFromMask(mask | (1 << r))) straightOutRanks += 1;
    }
    if (straightOutRanks >= 2) draws.push('Open-Ended Straight Draw');
    else if (straightOutRanks === 1) draws.push('Gutshot');
    if (boardFlush.monotone) draws.push('Monotone Board');
    return draws;
  }

  function computeOuts(heroCards, boardCards) {
    const hero = normalizeCards(heroCards);
    const board = normalizeCards(boardCards);
    if (hero.length < 2 || board.length < 3 || board.length > 4) {
      return {
        rawOuts: 0, cleanOuts: 0, dirtyOuts: 0, cards: [], cleanCards: [],
        draws: [], hitChance: 0, rule: board.length === 3 ? 4 : 2,
      };
    }
    const deck = remainingDeck(hero.concat(board));
    let raw = drawOutCards(hero, board);
    if (!raw.length) {
      raw = deck.filter((card) => improvesHero(hero, board, card));
    }
    const paired = isPairedBoard(board);
    const flushy = boardFlushiness(board);
    const clean = raw.filter((card) => {
      if (paired && completesFlush(hero, board, card)) return false;
      if (paired && board.some((b) => b.rank === card.rank)) return false;
      if (flushy.fourFlush && card.suit === flushy.suit && !hero.some((h) => h.suit === card.suit && h.rank >= 12)) return false;
      if (flushy.monotone && !hero.some((h) => h.suit === flushy.suit) && completesFlush(hero, board, card) === false && card.suit === flushy.suit) return false;
      return true;
    });
    const rule = board.length === 3 ? 4 : 2;
    const cleanOuts = clean.length;
    return {
      rawOuts: raw.length,
      cleanOuts,
      dirtyOuts: raw.length - cleanOuts,
      cards: raw.map((c) => c.id),
      cleanCards: clean.map((c) => c.id),
      draws: classifyDraws(hero, board),
      hitChance: Math.min(100, cleanOuts * rule),
      rule,
    };
  }

  function potOdds(callAmount, pot) {
    const call = Math.max(0, Number(callAmount) || 0);
    const p = Math.max(0, Number(pot) || 0);
    if (call <= 0) return 0;
    return call / (p + call);
  }

  function callEV(equity, pot, callAmount) {
    const eq = Math.max(0, Math.min(1, Number(equity) || 0));
    const p = Math.max(0, Number(pot) || 0);
    const call = Math.max(0, Number(callAmount) || 0);
    return eq * (p + call) - call;
  }

  function spr(stack, pot) {
    const s = Math.max(0, Number(stack) || 0);
    const p = Math.max(0, Number(pot) || 0);
    if (p <= 0) return s > 0 ? Infinity : 0;
    return s / p;
  }

  function adviseAction(input) {
    const equity = Math.max(0, Math.min(1, Number(input.equity) || 0));
    const pot = Math.max(0, Number(input.pot) || 0);
    const callAmount = Math.max(0, Number(input.callAmount) || 0);
    const canCheck = !!input.canCheck || callAmount <= 0;
    const street = input.street || (input.boardLength >= 5 ? 'river' : input.boardLength === 4 ? 'turn' : input.boardLength === 3 ? 'flop' : 'preflop');
    const mode = input.mode || 'balanced';
    const made = input.handCategory || 0;
    const tier = input.tier || '';
    const odds = potOdds(callAmount, pot);
    const ev = callEV(equity, pot, callAmount);
    const raiseEdge = mode === 'tight' ? 0.68 : mode === 'aggressive' ? 0.58 : 0.63;
    const callPad = mode === 'tight' ? 0.04 : mode === 'aggressive' ? -0.02 : 0.01;
    const desc = input.handDesc || '';

    if (canCheck) {
      const strongMade = made >= 3 || (made >= 2 && equity >= raiseEdge) || equity >= raiseEdge + 0.08;
      const preRaise = street === 'preflop' && (tier === 'Premium' || tier === 'Strong' || (tier === 'Playable' && (input.position === 'BTN' || input.position === 'CO')));
      if (strongMade || preRaise) {
        const sizing = street === 'preflop' ? '2.5x-3x' : '50-75% pot';
        return {
          action: 'RAISE',
          sizing,
          equity, odds, ev, canCheck: true,
          reason: 'Eq ' + Math.round(equity * 100) + '% · Free check available, value ' + (desc || 'strong hand'),
        };
      }
      return {
        action: 'CHECK',
        sizing: '',
        equity, odds, ev, canCheck: true,
        reason: 'Eq ' + Math.round(equity * 100) + '% · Check is free' + (desc ? ' · ' + desc : ''),
      };
    }

    if (equity + 1e-9 >= odds + callPad) {
      const nuts = made >= 6 || equity >= 0.82;
      const value = equity >= raiseEdge && (made >= 2 || street === 'preflop');
      if (nuts || value) {
        const sizing = street === 'preflop' ? '2.5x-3x' : '50-75% pot';
        return {
          action: 'RAISE',
          sizing,
          equity, odds, ev, canCheck: false,
          reason: 'Eq ' + Math.round(equity * 100) + '% > Pot Odds ' + Math.round(odds * 100) + '% · ' + (desc || 'Value raise'),
        };
      }
      return {
        action: 'CALL',
        sizing: '',
        equity, odds, ev, canCheck: false,
        reason: 'Eq ' + Math.round(equity * 100) + '% > Pot Odds ' + Math.round(odds * 100) + '% · +EV call' + (desc ? ' · ' + desc : ''),
      };
    }

    return {
      action: 'FOLD',
      sizing: '',
      equity, odds, ev, canCheck: false,
      reason: 'Eq ' + Math.round(equity * 100) + '% < Pot Odds ' + Math.round(odds * 100) + '% · -EV call' + (desc ? ' · ' + desc : ''),
    };
  }

  function opponentRates(player) {
    const hands = Math.max(0, player.hands || 0);
    const vpipN = player.vpip || 0;
    const pfrN = player.pfr || 0;
    const threeN = player.threeBet || 0;
    const threeOpp = player.threeBetOpp || 0;
    const bets = player.bets || 0;
    const raises = player.raises || 0;
    const calls = player.calls || 0;
    const foldToBet = player.foldToBet || 0;
    const facedBet = player.facedBet || 0;
    return {
      hands,
      vpip: hands ? vpipN / hands : 0,
      pfr: hands ? pfrN / hands : 0,
      threeBet: threeOpp ? threeN / threeOpp : 0,
      afq: (bets + raises + calls) ? (bets + raises) / (bets + raises + calls) : 0,
      foldToBet: facedBet ? foldToBet / facedBet : 0,
    };
  }

  function classifyOpponent(player) {
    const rates = opponentRates(player);
    if (rates.hands < 10) return '';
    const vpip = rates.vpip;
    const pfr = rates.pfr;
    const afq = rates.afq;
    const ftb = rates.foldToBet;
    if (vpip >= 0.45 && pfr >= 0.28 && afq >= 0.45) return 'MANIAC';
    if (vpip >= 0.38 && afq <= 0.28 && ftb <= 0.40) return 'CALLING STATION';
    if (vpip >= 0.38 && pfr < 0.18) return 'FISH';
    if (vpip >= 0.28 && pfr >= 0.22 && afq >= 0.38) return 'LAG';
    if (vpip <= 0.18 && pfr <= 0.15) return 'NIT';
    if (vpip <= 0.30 && pfr >= 0.14 && pfr <= vpip + 0.02) return 'TAG';
    if (vpip >= 0.32) return 'FISH';
    return 'TAG';
  }

  function emptyPlayer(name) {
    return {
      name: name || '',
      hands: 0,
      vpip: 0,
      pfr: 0,
      threeBet: 0,
      threeBetOpp: 0,
      bets: 0,
      raises: 0,
      calls: 0,
      foldToBet: 0,
      facedBet: 0,
      note: '',
      lastSeen: 0,
    };
  }

  function lruTouch(store, key) {
    if (!store.order) store.order = [];
    if (!store.players) store.players = {};
    store.order = store.order.filter((k) => k !== key);
    store.order.push(key);
    while (store.order.length > MAX_PLAYERS) {
      const old = store.order.shift();
      delete store.players[old];
    }
    return store;
  }

  function assignPositions(seats, dealerId) {
    const occupied = (seats || []).filter((s) => s && (s.name || s.id));
    if (!occupied.length) return {};
    let dealerIdx = occupied.findIndex((s) => s.isDealer || s.id === dealerId);
    if (dealerIdx < 0) dealerIdx = 0;
    const rotated = occupied.slice(dealerIdx).concat(occupied.slice(0, dealerIdx));
    const labels = POSITIONS_BY_COUNT[Math.min(9, Math.max(2, rotated.length))] || POSITIONS_BY_COUNT[6];
    const map = {};
    rotated.forEach((seat, i) => {
      map[seat.id || seat.name] = labels[i] || 'MP';
    });
    if (rotated.length === 2) {
      map[rotated[0].id || rotated[0].name] = 'BTN';
      map[rotated[1].id || rotated[1].name] = 'BB';
    }
    return map;
  }

  function parseActionsFromTexts(texts) {
    const out = { canCheck: false, canFold: false, canCall: false, canRaise: false, callAmount: 0, labels: [] };
    (texts || []).forEach((raw) => {
      const t = String(raw || '').replace(/\s+/g, ' ').trim();
      if (!t) return;
      out.labels.push(t);
      if (/^check$/i.test(t) || /\bcheck\b/i.test(t) && !/fold/i.test(t)) out.canCheck = true;
      if (/\bfold\b/i.test(t)) out.canFold = true;
      const call = t.match(/\bcall\b[^0-9$]*\$?\s*([0-9.,]+\s*[kmb]?)/i);
      if (call) {
        out.canCall = true;
        out.callAmount = parseCurrency(call[1]) || 0;
      } else if (/^call$/i.test(t)) {
        out.canCall = true;
      }
      if (/\b(raise|bet)\b/i.test(t)) out.canRaise = true;
    });
    if (out.canCheck) out.callAmount = 0;
    return out;
  }

  function streetFromBoard(board) {
    const n = (board || []).length;
    if (n >= 5) return 'river';
    if (n === 4) return 'turn';
    if (n === 3) return 'flop';
    return 'preflop';
  }

  function qs(root, sel) {
    try { return root.querySelector(sel); } catch (e) { return null; }
  }

  function qsa(root, sel) {
    try { return Array.prototype.slice.call(root.querySelectorAll(sel)); } catch (e) { return []; }
  }

  function classText(el) {
    if (!el) return '';
    return String(el.className || '') + ' ' + String(el.getAttribute && el.getAttribute('class') || '');
  }

  function isVisible(el) {
    if (!el) return false;
    if (el.hidden) return false;
    if (typeof el.getClientRects === 'function') {
      try { return el.getClientRects().length > 0; } catch (e) { return true; }
    }
    return true;
  }

  function readCardFromElement(el) {
    if (!el) return null;
    const aria = el.getAttribute && el.getAttribute('aria-label');
    const fromAria = parseCardLabel(aria);
    if (fromAria) return fromAria;
    const fromClass = parseCardClass(classText(el));
    if (fromClass) return fromClass;
    const kids = el.children ? Array.prototype.slice.call(el.children) : [];
    for (let i = 0; i < kids.length; i++) {
      const nested = parseCardClass(classText(kids[i])) || parseCardLabel(kids[i].getAttribute && kids[i].getAttribute('aria-label'));
      if (nested) return nested;
    }
    return null;
  }

  function collectCards(container, limit) {
    const found = [];
    const seen = new Set();
    if (!container) return found;
    const fronts = qsa(container, '[class*="front___"]');
    const pool = fronts.length ? fronts : [container];
    pool.forEach((front) => {
      if (/flipped___|face.?down/i.test(classText(front))) return;
      const nodes = [front].concat(qsa(front, '[class], [aria-label], [role="img"]'));
      nodes.forEach((node) => {
        if (/face\s*down/i.test((node.getAttribute && node.getAttribute('aria-label')) || '')) return;
        const id = readCardFromElement(node);
        if (id && !seen.has(id)) {
          seen.add(id);
          found.push(id);
        }
      });
    });
    if (!found.length) {
      qsa(container, '[class], [aria-label]').forEach((node) => {
        const id = readCardFromElement(node);
        if (id && !seen.has(id)) {
          seen.add(id);
          found.push(id);
        }
      });
    }
    return found.slice(0, limit || 5);
  }

  function findHeroSeat(root) {
    const selectors = [
      '[id^="player-"][class*="self___"]',
      '[class*="selfPositioner"] [id^="player-"]',
      '[class*="playerMeGateway"] [id^="player-"]',
      '[class*="Self"] [id^="player-"]',
      '[class*="playerMeGateway"]',
    ];
    for (let i = 0; i < selectors.length; i++) {
      const el = qs(root, selectors[i]);
      if (!el) continue;
      if (el.id && el.id.indexOf('player-') === 0) return el;
      const inner = qs(el, '[id^="player-"]');
      if (inner) return inner;
      return el;
    }
    return null;
  }

  function readName(seat) {
    const el = qs(seat, '[class*="name___"], [class*="playerName"], [class*="userName"]');
    const text = ((el && el.textContent) || '').trim();
    if (text) return text;
    return '';
  }

  function readStack(seat) {
    const el = qs(seat, '[class*="money___"], [class*="potString___"], [class*="stack"]');
    return parseCurrency(el ? el.textContent : '');
  }

  function readBet(seat) {
    const el = qs(seat, '[class*="betAmount___"], [class*="betValue___"], [class*="playerBet___"], [class*="currentBet___"]');
    return parseCurrency(el ? el.textContent : '') || 0;
  }

  function seatFolded(seat) {
    const cls = classText(seat).toLowerCase();
    if (/fold/.test(cls)) return true;
    const status = ((seat.textContent || '') + ' ' + cls).toLowerCase();
    if (/\bfolded\b/.test(status)) return true;
    const opacity = seat.style && parseFloat(seat.style.opacity);
    if (opacity && opacity < 0.55) return true;
    return false;
  }

  function findCommunity(root) {
    const selectors = [
      '[class*="communityCards"]',
      '[class*="community___"]',
      '[class*="boardCards"]',
      '[class*="board___"]',
      '[class*="tableCards"]',
    ];
    for (let i = 0; i < selectors.length; i++) {
      const nodes = qsa(root, selectors[i]);
      for (let j = 0; j < nodes.length; j++) {
        const cards = collectCards(nodes[j], 5);
        if (cards.length) return { el: nodes[j], cards };
      }
    }
    return { el: null, cards: [] };
  }

  function findPot(root) {
    const selectors = [
      '[class*="totalPotWrap"]',
      '[class*="potString___"]',
      '[class*="pot___"]',
      '[class*="potSize"]',
      '[class*="totalPot"]',
      '[class*="roundPot"]',
    ];
    for (let i = 0; i < selectors.length; i++) {
      const nodes = qsa(root, selectors[i]);
      for (let j = 0; j < nodes.length; j++) {
        const text = nodes[j].textContent || '';
        if (/pot/i.test(text) || i === 0) {
          const n = parseCurrency(text);
          if (n != null) return n;
        }
      }
    }
    return 0;
  }

  function readActionButtons(root) {
    const nodes = qsa(root, 'button, [role="button"], [class*="actionButton"], [class*="action-button"]');
    const texts = [];
    nodes.forEach((btn) => {
      if (!isVisible(btn)) return;
      const t = (btn.textContent || '').trim();
      if (t) texts.push(t);
    });
    return parseActionsFromTexts(texts);
  }

  function parseTable(root) {
    const doc = root || (typeof document !== 'undefined' ? document : null);
    if (!doc) {
      return { hero: [], board: [], pot: 0, seats: [], actions: parseActionsFromTexts([]), heroSeat: null };
    }
    const heroSeat = findHeroSeat(doc);
    const community = findCommunity(doc);
    const seatNodes = qsa(doc, '[id^="player-"]');
    const seats = seatNodes.map((seat) => {
      const cards = collectCards(seat, 2);
      return {
        id: seat.id || '',
        name: readName(seat),
        stack: readStack(seat),
        bet: readBet(seat),
        cards,
        isHero: heroSeat ? seat === heroSeat || seat.id === heroSeat.id : /self___/.test(classText(seat)),
        isDealer: !!qs(seat, '[class*="dealer___"]') || /dealer___/.test(classText(seat)),
        isTurn: !!qs(seat, '[class*="turn___"]') || /turn___/.test(classText(seat)),
        folded: seatFolded(seat),
        el: seat,
      };
    });
    let heroCards = [];
    if (heroSeat) heroCards = collectCards(heroSeat, 2);
    if (heroCards.length < 2) {
      const hero = seats.find((s) => s.isHero);
      if (hero) heroCards = hero.cards.slice(0, 2);
    }
    const positions = assignPositions(seats, (seats.find((s) => s.isDealer) || {}).id);
    seats.forEach((s) => { s.position = positions[s.id] || ''; });
    const activeVillains = seats.filter((s) => !s.isHero && !s.folded && (s.name || s.cards.length || s.stack != null)).length;
    return {
      hero: heroCards.slice(0, 2),
      board: community.cards.slice(0, 5),
      pot: findPot(doc),
      seats,
      actions: readActionButtons(doc),
      heroSeat,
      activeVillains: Math.max(1, activeVillains),
      street: streetFromBoard(community.cards),
    };
  }

  function readLogLines(root) {
    const nodes = qsa(root, '[class*="log___"], [class*="logList"], [class*="message___"]');
    const lines = [];
    nodes.forEach((n) => {
      const t = (n.textContent || '').trim();
      if (t) lines.push(t);
    });
    return lines;
  }

  const Core = {
    VERSION,
    parseCardClass,
    parseCardLabel,
    parseCardId: function (id) { const c = parseCardId(id); return c ? c.id : null; },
    parseCurrency,
    formatMoney,
    evaluateHand,
    describeHand,
    preflopTier,
    positionAdjust,
    chenScore,
    computeEquity,
    clearEquityCache,
    computeOuts,
    potOdds,
    callEV,
    spr,
    adviseAction,
    opponentRates,
    classifyOpponent,
    emptyPlayer,
    lruTouch,
    assignPositions,
    parseActionsFromTexts,
    parseTable,
    collectCards,
    streetFromBoard,
    remainingDeck,
    MAX_PLAYERS,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Core;
    return;
  }

  if (typeof document === 'undefined') return;
  const sid = (function () {
    try { return (new URLSearchParams(location.search).get('sid') || '').toLowerCase(); } catch (e) { return ''; }
  }());
  if (sid && sid.indexOf('holdem') === 0 && sid !== 'holdem' && sid !== 'holdemfull') return;
  if (document.getElementById('shark-poker-host')) return;

  const hasGM = (function () {
    try {
      if (typeof GM_getValue !== 'function' || typeof GM_setValue !== 'function') return false;
      const probe = GM_getValue(PREFIX + 'probe');
      return !(probe && typeof probe.then === 'function');
    } catch (e) { return false; }
  }());

  function storeGet(key, fallback) {
    try {
      if (hasGM) {
        const v = GM_getValue(PREFIX + key);
        if (v !== undefined && v !== null && v !== '') {
          if (typeof v === 'string') {
            try { return JSON.parse(v); } catch (e) { return v; }
          }
          return v;
        }
      }
    } catch (e) { /* fall through to localStorage */ }
    try {
      const raw = window.localStorage.getItem(PREFIX + key);
      if (raw == null || raw === '') return fallback;
      return JSON.parse(raw);
    } catch (e) { return fallback; }
  }

  function storeSet(key, value) {
    const raw = JSON.stringify(value);
    try { if (hasGM) GM_setValue(PREFIX + key, raw); } catch (e) { /* keep going */ }
    try { window.localStorage.setItem(PREFIX + key, raw); } catch (e) { /* quota */ }
  }

  const settings = Object.assign({
    mode: 'balanced',
    iterations: 2500,
    debug: false,
    expanded: false,
    pos: null,
  }, storeGet('settings', {}));

  let profileStore = storeGet('profiles', { players: {}, order: [] });
  if (!profileStore.players) profileStore = { players: {}, order: [] };

  const session = {
    hands: 0,
    startStack: null,
    stack: null,
    lastHeroKey: '',
    lastBoardLen: 0,
    handOpen: false,
    counted: {},
    seenLogs: {},
    dirty: false,
  };

  let lastSnap = null;
  let lastAdvice = null;
  let lastEquity = null;
  let lastOuts = null;
  let lastEval = null;
  let tickTimer = 0;
  let observer = null;

  function saveSettings() { storeSet('settings', settings); }
  function saveProfiles() { storeSet('profiles', profileStore); }

  function playerKey(seat) {
    return (seat.name || seat.id || '').trim() || seat.id;
  }

  function getPlayer(seat) {
    const key = playerKey(seat);
    if (!key) return null;
    if (!profileStore.players[key]) profileStore.players[key] = emptyPlayer(seat.name || key);
    lruTouch(profileStore, key);
    profileStore.players[key].lastSeen = Date.now();
    if (seat.name) profileStore.players[key].name = seat.name;
    return profileStore.players[key];
  }

  function inferStreetBets(snap) {
    const bets = snap.seats.map((s) => s.bet || 0);
    const maxBet = bets.length ? Math.max.apply(null, bets) : 0;
    return { maxBet };
  }

  function updateProfiles(prev, snap) {
    const boardLen = snap.board.length;
    const heroKey = snap.hero.join('');
    const newHand = heroKey && heroKey !== session.lastHeroKey && snap.hero.length === 2 && (boardLen === 0 || session.lastBoardLen > boardLen);
    if (newHand) {
      session.hands += 1;
      session.handOpen = true;
      session.counted = {};
      session.seenLogs = {};
      snap.seats.forEach((seat) => {
        if (seat.isHero) return;
        const p = getPlayer(seat);
        if (p) p.hands += 1;
      });
      session.dirty = true;
    }
    session.lastHeroKey = heroKey || session.lastHeroKey;
    session.lastBoardLen = boardLen;

    const { maxBet } = inferStreetBets(snap);
    const raisesThisStreet = snap.seats.filter((s) => (s.bet || 0) > 0 && (s.bet || 0) === maxBet).length;
    snap.seats.forEach((seat) => {
      if (seat.isHero) return;
      const p = getPlayer(seat);
      if (!p) return;
      const key = playerKey(seat);
      const mark = session.counted[key] || { vpip: false, pfr: false, threeOpp: false, threeBet: false };
      const prevSeat = prev && prev.seats.find((s) => s.id === seat.id);
      const blind = seat.position === 'SB' || seat.position === 'BB';
      if (snap.street === 'preflop' && !seat.folded && seat.bet > 0) {
        const voluntary = !blind || (prevSeat && seat.bet > (prevSeat.bet || 0) && seat.bet >= maxBet && maxBet > 0);
        if (voluntary && !mark.vpip) {
          p.vpip += 1;
          mark.vpip = true;
          session.dirty = true;
        }
        if (!mark.pfr && seat.bet === maxBet && prevSeat && seat.bet > (prevSeat.bet || 0) && seat.bet > 0) {
          const openOrRaise = !blind || seat.bet > (prevSeat.bet || 0);
          if (openOrRaise && (raisesThisStreet >= 1)) {
            p.pfr += 1;
            mark.pfr = true;
            if (!mark.vpip) { p.vpip += 1; mark.vpip = true; }
            session.dirty = true;
          }
        }
        if (prev && inferStreetBets(prev).maxBet > 0 && seat.bet === maxBet && prevSeat && seat.bet > prevSeat.bet && inferStreetBets(prev).maxBet < seat.bet) {
          if (!mark.threeOpp) { p.threeBetOpp += 1; mark.threeOpp = true; }
          if (!mark.threeBet && prev.seats.some((s) => s.id !== seat.id && (s.bet || 0) === inferStreetBets(prev).maxBet)) {
            p.threeBet += 1;
            mark.threeBet = true;
            session.dirty = true;
          }
        }
      }
      if (prevSeat) {
        if (seat.bet > prevSeat.bet && snap.street !== 'preflop') {
          if (prevSeat.bet < inferStreetBets(prev).maxBet) p.calls += 1;
          else if (seat.bet > inferStreetBets(prev).maxBet) p.raises += 1;
          else p.bets += 1;
          session.dirty = true;
        }
        if (seat.folded && !prevSeat.folded) {
          if (maxBet > (seat.bet || 0)) {
            p.facedBet += 1;
            p.foldToBet += 1;
          }
          session.dirty = true;
        } else if (!seat.folded && seat.bet > prevSeat.bet && inferStreetBets(prev).maxBet > prevSeat.bet) {
          p.facedBet += 1;
          session.dirty = true;
        }
      }
      session.counted[key] = mark;
    });

    readLogLines(document).slice(-16).forEach((line) => {
      if (session.seenLogs[line]) return;
      session.seenLogs[line] = true;
      snap.seats.forEach((seat) => {
        if (!seat.name || seat.isHero) return;
        if (line.indexOf(seat.name) === -1) return;
        const p = getPlayer(seat);
        if (!p) return;
        if (/fold/i.test(line) && /bet|raise|call/i.test(line) === false) {
          /* fold already tracked from seat state */
        }
        if (snap.street === 'preflop' && /raise|re-?raise|3-?bet/i.test(line)) {
          const mark = session.counted[playerKey(seat)] || { vpip: false, pfr: false, threeOpp: false, threeBet: false };
          if (!mark.pfr) { p.pfr += 1; mark.pfr = true; }
          if (!mark.vpip) { p.vpip += 1; mark.vpip = true; }
          session.counted[playerKey(seat)] = mark;
          session.dirty = true;
        }
      });
    });
    if (session.dirty) {
      saveProfiles();
      session.dirty = false;
    }
  }

  function updateSession(snap) {
    const hero = snap.seats.find((s) => s.isHero);
    if (hero && hero.stack != null) {
      if (session.startStack == null) session.startStack = hero.stack;
      session.stack = hero.stack;
    }
  }

  function analyze(snap) {
    if (snap.hero.length < 2) {
      lastAdvice = { action: 'WAIT', reason: 'Waiting for hole cards', equity: 0, odds: 0 };
      lastEquity = { equity: 0 };
      lastOuts = { cleanOuts: 0, rawOuts: 0, draws: [], hitChance: 0 };
      lastEval = { name: '--', desc: 'Waiting for cards' };
      return;
    }
    const heroSeat = snap.seats.find((s) => s.isHero) || {};
    const facingRaise = snap.street === 'preflop' && snap.actions.callAmount > 0 && snap.pot > snap.actions.callAmount * 2;
    lastEquity = computeEquity({
      hero: snap.hero,
      board: snap.board,
      opponents: snap.activeVillains,
      iterations: settings.iterations,
      timeBudgetMs: 40,
      facingRaise,
    });
    lastOuts = computeOuts(snap.hero, snap.board);
    const made = snap.board.length >= 3 ? evaluateHand(snap.hero.concat(snap.board)) : { category: 0, name: preflopTier(snap.hero) };
    const desc = describeHand(snap.hero, snap.board);
    lastEval = { name: made.name, desc, category: made.category };
    const tier = positionAdjust(preflopTier(snap.hero), heroSeat.position);
    lastAdvice = adviseAction({
      equity: lastEquity.equity,
      pot: snap.pot,
      callAmount: snap.actions.callAmount,
      canCheck: snap.actions.canCheck || (!snap.actions.canCall && snap.actions.callAmount <= 0),
      street: snap.street,
      boardLength: snap.board.length,
      handCategory: made.category,
      handDesc: desc,
      mode: settings.mode,
      tier,
      position: heroSeat.position,
    });
    lastAdvice.spr = spr(heroSeat.stack, snap.pot);
    lastAdvice.tier = tier;
    lastAdvice.position = heroSeat.position || '--';
  }

  function h(tag, props) {
    const node = document.createElement(tag);
    const children = Array.prototype.slice.call(arguments, 2);
    Object.keys(props || {}).forEach((k) => {
      const v = props[k];
      if (v === undefined || v === null || v === false) return;
      if (k === 'class') node.className = v;
      else if (k.indexOf('on') === 0) node.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'value' || k === 'checked') node[k] = v;
      else node.setAttribute(k, v === true ? '' : String(v));
    });
    children.forEach((c) => {
      if (c === null || c === undefined || c === false) return;
      node.append(c);
    });
    return node;
  }

  function setText(node, text) {
    if (node && node.textContent !== text) node.textContent = text;
  }

  const CSS = [
    ':host { all: initial; }',
    '* { box-sizing: border-box; }',
    '.wrap { position: fixed; z-index: 2147483000; font: 12px/1.35 system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif; color: #f4efe4; }',
    '.pill { display: flex; align-items: center; gap: 6px; min-height: 36px; max-width: calc(100vw - 12px); padding: 4px 8px; border-radius: 999px; background: #14110d; border: 1px solid #c9a227; box-shadow: 0 6px 18px rgba(0,0,0,.45); cursor: grab; touch-action: none; user-select: none; }',
    '.pill b { font-weight: 700; }',
    '.act { min-width: 58px; text-align: center; border-radius: 999px; padding: 3px 8px; font-weight: 800; letter-spacing: .03em; }',
    '.RAISE { background: #1f8a4c; color: #fff; }',
    '.CALL { background: #c9a227; color: #1a1406; }',
    '.CHECK { background: #2b6cb0; color: #fff; }',
    '.FOLD { background: #b42318; color: #fff; }',
    '.WAIT { background: #3f3a32; color: #f4efe4; }',
    '.meta { color: #e8d7a2; white-space: nowrap; }',
    '.exp { margin-left: auto; border: 0; background: transparent; color: #f4efe4; min-width: 36px; min-height: 32px; cursor: pointer; }',
    '.drawer { margin-top: 6px; width: min(390px, calc(100vw - 12px)); max-height: min(70vh, 520px); overflow: auto; background: #16130f; border: 1px solid #3d3424; border-radius: 12px; padding: 8px; }',
    '.tabs { display: flex; gap: 4px; margin-bottom: 8px; }',
    '.tabs button { flex: 1; min-height: 36px; border-radius: 8px; border: 1px solid #3d3424; background: #221c14; color: #f4efe4; cursor: pointer; }',
    '.tabs button.on { background: #c9a227; color: #1a1406; font-weight: 700; }',
    '.row { display: flex; justify-content: space-between; gap: 8px; margin: 4px 0; }',
    '.muted { color: #b7aa90; }',
    '.bar { height: 8px; background: #2a241b; border-radius: 99px; overflow: hidden; margin: 6px 0; }',
    '.bar > span { display: block; height: 100%; background: #1f8a4c; }',
    '.cards { font-size: 16px; letter-spacing: .04em; }',
    'table { width: 100%; border-collapse: collapse; font-size: 11px; }',
    'th, td { text-align: left; padding: 5px 3px; border-bottom: 1px solid #2a241b; }',
    '.tag { display: inline-block; padding: 1px 6px; border-radius: 99px; font-size: 10px; font-weight: 700; }',
    '.NIT { background: #334155; } .TAG { background: #1d4ed8; } .LAG { background: #b45309; } .FISH { background: #0f766e; } .MANIAC { background: #b42318; } .STATION { background: #6d28d9; }',
    '.warn { color: #fbbf24; margin-top: 6px; }',
    'select, input[type="text"] { width: 100%; min-height: 36px; background: #221c14; color: #f4efe4; border: 1px solid #3d3424; border-radius: 8px; padding: 0 8px; }',
    '.note { width: 100%; margin-top: 4px; }',
    '.debug { white-space: pre-wrap; font: 10px/1.3 ui-monospace, SFMono-Regular, Menlo, monospace; color: #d6c7a1; }',
    '.badges { position: fixed; inset: 0; pointer-events: none; z-index: 2147482000; }',
    '.badge { position: absolute; pointer-events: none; font: 10px/1 system-ui, sans-serif; padding: 2px 5px; border-radius: 6px; background: rgba(20,17,13,.88); color: #f4efe4; border: 1px solid #c9a227; }',
  ].join('\n');

  const host = document.createElement('div');
  host.id = 'shark-poker-host';
  const shadow = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = CSS;
  shadow.append(style);

  const wrap = h('div', { class: 'wrap' });
  const pill = h('div', { class: 'pill' });
  const actEl = h('span', { class: 'act WAIT' }, 'WAIT');
  const eqEl = h('span', { class: 'meta' }, 'Eq: --');
  const oddsEl = h('span', { class: 'meta' }, 'Pot Odds: --');
  const outsEl = h('span', { class: 'meta' }, 'Outs: --');
  const expBtn = h('button', { class: 'exp', type: 'button' }, 'Expand');
  pill.append(actEl, eqEl, oddsEl, outsEl, expBtn);
  const drawer = h('div', { class: 'drawer' });
  drawer.hidden = true;
  wrap.append(pill, drawer);
  const badges = h('div', { class: 'badges' });
  shadow.append(wrap, badges);
  document.documentElement.appendChild(host);

  let tab = 'hand';
  let drag = null;

  function placeWrap() {
    const pos = settings.pos;
    const vw = window.innerWidth || 390;
    const vh = window.innerHeight || 700;
    let left = 8;
    let top = 8;
    if (pos && Number.isFinite(pos.left) && Number.isFinite(pos.top)) {
      left = Math.max(4, Math.min(vw - 80, pos.left));
      top = Math.max(4, Math.min(vh - 40, pos.top));
    } else {
      left = Math.max(4, Math.round((vw - Math.min(390, vw - 12)) / 2));
      top = 8;
    }
    wrap.style.left = left + 'px';
    wrap.style.top = top + 'px';
  }

  function pct(n) {
    if (n == null || !Number.isFinite(n)) return '--';
    return Math.round(n * 100) + '%';
  }

  function renderBadges(snap) {
    while (badges.firstChild) badges.removeChild(badges.firstChild);
    snap.seats.forEach((seat) => {
      if (seat.isHero || !seat.el) return;
      const p = profileStore.players[playerKey(seat)];
      const tag = p ? classifyOpponent(p) : '';
      if (!tag && !(p && p.note)) return;
      const rect = seat.el.getBoundingClientRect();
      const badge = h('div', { class: 'badge' });
      badge.textContent = (tag || 'NOTE') + (p && p.hands ? ' ' + p.hands + 'h' : '');
      badge.style.left = Math.max(0, rect.left) + 'px';
      badge.style.top = Math.max(0, rect.top - 14) + 'px';
      badges.append(badge);
    });
  }

  function renderHandTab() {
    const snap = lastSnap || { hero: [], board: [], pot: 0, seats: [] };
    const box = h('div');
    box.append(h('div', { class: 'cards' }, 'Hero: ' + (snap.hero.join(' ') || '--')));
    box.append(h('div', { class: 'cards' }, 'Board: ' + (snap.board.join(' ') || '--')));
    box.append(h('div', { class: 'row' }, h('span', { class: 'muted' }, 'Hand'), h('b', {}, (lastEval && lastEval.desc) || '--')));
    const eq = lastEquity ? lastEquity.equity : 0;
    const odds = lastAdvice ? lastAdvice.odds : 0;
    box.append(h('div', { class: 'row' }, h('span', {}, 'Equity ' + pct(eq)), h('span', {}, 'Pot odds ' + pct(odds))));
    const bar = h('div', { class: 'bar' });
    const fill = h('span');
    fill.style.width = Math.max(0, Math.min(100, eq * 100)) + '%';
    bar.append(fill);
    box.append(bar);
    const outs = lastOuts || { cleanOuts: 0, rawOuts: 0, hitChance: 0, draws: [] };
    box.append(h('div', { class: 'row' }, h('span', { class: 'muted' }, 'Clean outs'), h('b', {}, String(outs.cleanOuts) + ' / raw ' + outs.rawOuts + ' · ' + (outs.hitChance || 0) + '%')));
    box.append(h('div', { class: 'muted' }, (outs.draws && outs.draws.length) ? outs.draws.join(', ') : 'No major draw'));
    box.append(h('div', { class: 'row' }, h('span', { class: 'muted' }, 'SPR'), h('b', {}, lastAdvice && Number.isFinite(lastAdvice.spr) ? lastAdvice.spr.toFixed(1) : '--')));
    box.append(h('div', { class: 'row' }, h('span', { class: 'muted' }, 'Position'), h('b', {}, (lastAdvice && lastAdvice.position) || '--')));
    box.append(h('div', { class: 'row' }, h('span', { class: 'muted' }, 'Tier'), h('b', {}, (lastAdvice && lastAdvice.tier) || '--')));
    box.append(h('div', {}, (lastAdvice && lastAdvice.reason) || ''));
    if (lastAdvice && lastAdvice.sizing) box.append(h('div', { class: 'muted' }, 'Size ' + lastAdvice.sizing));
    return box;
  }

  function renderTableTab() {
    const snap = lastSnap || { seats: [] };
    const box = h('div');
    const table = h('table');
    const head = h('tr');
    ['Player', 'H', 'VPIP', 'PFR', 'AFq', 'Tag'].forEach((t) => head.append(h('th', {}, t)));
    table.append(head);
    snap.seats.filter((s) => !s.isHero).forEach((seat) => {
      const p = profileStore.players[playerKey(seat)] || emptyPlayer(seat.name);
      const rates = opponentRates(p);
      const tag = classifyOpponent(p);
      const tr = h('tr');
      const nameTd = h('td');
      nameTd.textContent = seat.name || seat.id || 'Unknown';
      tr.append(nameTd);
      tr.append(h('td', {}, String(rates.hands)));
      tr.append(h('td', {}, pct(rates.vpip)));
      tr.append(h('td', {}, pct(rates.pfr)));
      tr.append(h('td', {}, pct(rates.afq)));
      const tagTd = h('td');
      if (tag) {
        const span = h('span', { class: 'tag ' + (tag === 'CALLING STATION' ? 'STATION' : tag) });
        span.textContent = tag;
        tagTd.append(span);
      } else tagTd.textContent = '--';
      tr.append(tagTd);
      table.append(tr);
      const noteRow = h('tr');
      const noteTd = h('td', { colspan: '6' });
      const input = h('input', { class: 'note', type: 'text', maxlength: '80', placeholder: 'Tap to add note' });
      input.value = p.note || '';
      input.addEventListener('change', function () {
        const rec = getPlayer(seat);
        if (!rec) return;
        rec.note = String(input.value || '').slice(0, 80);
        saveProfiles();
      });
      noteTd.append(input);
      noteRow.append(noteTd);
      table.append(noteRow);
    });
    box.append(table);
    return box;
  }

  function renderSettingsTab() {
    const box = h('div');
    box.append(h('div', { class: 'muted' }, 'Mode'));
    const mode = h('select');
    ['tight', 'balanced', 'aggressive'].forEach((m) => {
      const opt = h('option', { value: m }, m.charAt(0).toUpperCase() + m.slice(1));
      if (settings.mode === m) opt.selected = true;
      mode.append(opt);
    });
    mode.addEventListener('change', function () { settings.mode = mode.value; saveSettings(); tick(true); });
    box.append(mode);
    box.append(h('div', { class: 'muted' }, 'Simulation iterations'));
    const iters = h('select');
    [[1000, 'Fast mobile 1000'], [2500, 'Balanced 2500'], [5000, 'Deep 5000']].forEach((pair) => {
      const opt = h('option', { value: String(pair[0]) }, pair[1]);
      if (Number(settings.iterations) === pair[0]) opt.selected = true;
      iters.append(opt);
    });
    iters.addEventListener('change', function () { settings.iterations = Number(iters.value); saveSettings(); clearEquityCache(); tick(true); });
    box.append(iters);
    const pnl = (session.stack != null && session.startStack != null) ? session.stack - session.startStack : 0;
    box.append(h('div', { class: 'row' }, h('span', { class: 'muted' }, 'Session hands'), h('b', {}, String(session.hands))));
    box.append(h('div', { class: 'row' }, h('span', { class: 'muted' }, 'Session P&L'), h('b', {}, formatMoney(pnl))));
    if (session.startStack && session.stack && session.stack >= session.startStack * 1.5 && session.stack - session.startStack >= 100000) {
      box.append(h('div', { class: 'warn' }, 'Stack grew a lot this session. Watch for muggers when you leave the table.'));
    }
    const reset = h('button', { type: 'button' }, 'Reset Stats');
    reset.addEventListener('click', function () {
      profileStore = { players: {}, order: [] };
      session.hands = 0;
      session.startStack = session.stack;
      saveProfiles();
      renderDrawer();
    });
    box.append(reset);
    const dbgLabel = h('label');
    const dbg = h('input', { type: 'checkbox' });
    dbg.checked = !!settings.debug;
    dbg.addEventListener('change', function () { settings.debug = dbg.checked; saveSettings(); renderDrawer(); });
    dbgLabel.append(dbg, document.createTextNode(' DOM Debug'));
    box.append(dbgLabel);
    if (settings.debug) {
      const snap = lastSnap || {};
      const pre = h('div', { class: 'debug' });
      pre.textContent = [
        'hero: ' + ((snap.hero || []).join(' ') || '--'),
        'board: ' + ((snap.board || []).join(' ') || '--'),
        'pot: ' + formatMoney(snap.pot || 0),
        'call: ' + formatMoney((snap.actions && snap.actions.callAmount) || 0) + ' check=' + !!(snap.actions && snap.actions.canCheck),
        'seats: ' + ((snap.seats || []).map((s) => (s.name || s.id) + (s.isHero ? '*' : '') + (s.folded ? ' fold' : '') + ' ' + formatMoney(s.stack)).join(' | ') || '--'),
        'equity method: ' + ((lastEquity && lastEquity.method) || '--') + ' n=' + ((lastEquity && lastEquity.samples) || 0),
      ].join('\n');
      box.append(pre);
    }
    return box;
  }

  function renderDrawer() {
    while (drawer.firstChild) drawer.removeChild(drawer.firstChild);
    const tabs = h('div', { class: 'tabs' });
    [['hand', 'Live Hand'], ['table', 'Table'], ['settings', 'Settings']].forEach((pair) => {
      const btn = h('button', { type: 'button', class: tab === pair[0] ? 'on' : '' }, pair[1]);
      btn.addEventListener('click', function () { tab = pair[0]; renderDrawer(); });
      tabs.append(btn);
    });
    drawer.append(tabs);
    if (tab === 'hand') drawer.append(renderHandTab());
    else if (tab === 'table') drawer.append(renderTableTab());
    else drawer.append(renderSettingsTab());
  }

  function renderPill() {
    const action = (lastAdvice && lastAdvice.action) || 'WAIT';
    actEl.className = 'act ' + action;
    setText(actEl, action);
    setText(eqEl, 'Eq: ' + (lastEquity && lastSnap && lastSnap.hero.length === 2 ? pct(lastEquity.equity) : '--'));
    setText(oddsEl, 'Pot Odds: ' + (lastAdvice && lastAdvice.odds ? pct(lastAdvice.odds) : (lastAdvice && lastAdvice.canCheck ? '0%' : '--')));
    setText(outsEl, 'Outs: ' + (lastOuts && lastSnap && lastSnap.board.length >= 3 && lastSnap.board.length < 5 ? String(lastOuts.cleanOuts) : '--'));
    setText(expBtn, settings.expanded ? 'Close' : 'Expand');
    drawer.hidden = !settings.expanded;
    if (settings.expanded) renderDrawer();
  }

  function tick(force) {
    const snap = parseTable(document);
    const changed = force || !lastSnap || snap.hero.join() !== lastSnap.hero.join() || snap.board.join() !== lastSnap.board.join() || snap.pot !== lastSnap.pot || snap.activeVillains !== lastSnap.activeVillains || (snap.actions.callAmount !== lastSnap.actions.callAmount) || snap.actions.canCheck !== lastSnap.actions.canCheck;
    updateProfiles(lastSnap, snap);
    updateSession(snap);
    lastSnap = snap;
    if (changed) analyze(snap);
    renderPill();
    renderBadges(snap);
  }

  expBtn.addEventListener('click', function (ev) {
    ev.preventDefault();
    ev.stopPropagation();
    settings.expanded = !settings.expanded;
    saveSettings();
    renderPill();
  });

  pill.addEventListener('pointerdown', function (ev) {
    if (ev.target === expBtn) return;
    drag = { x: ev.clientX, y: ev.clientY, left: wrap.offsetLeft, top: wrap.offsetTop };
    pill.setPointerCapture(ev.pointerId);
  });
  pill.addEventListener('pointermove', function (ev) {
    if (!drag) return;
    const left = drag.left + (ev.clientX - drag.x);
    const top = drag.top + (ev.clientY - drag.y);
    wrap.style.left = left + 'px';
    wrap.style.top = top + 'px';
  });
  pill.addEventListener('pointerup', function () {
    if (!drag) return;
    settings.pos = { left: wrap.offsetLeft, top: wrap.offsetTop };
    saveSettings();
    drag = null;
  });

  placeWrap();
  window.addEventListener('resize', placeWrap);

  observer = new MutationObserver(function () {
    if (tickTimer) return;
    tickTimer = window.setTimeout(function () { tickTimer = 0; tick(false); }, 120);
  });
  observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  window.setInterval(function () { tick(false); }, 400);
  tick(true);
}());

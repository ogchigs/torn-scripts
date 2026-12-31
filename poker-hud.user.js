// ==UserScript==
// @name         Shark
// @namespace    https://github.com/ogchigs/torn-scripts
// @version      2.6.0
// @description  Read-only Torn PDA & desktop Texas Hold'em HUD: preflop charts, isolation, postflop texture, SPR and push/fold advice, bankroll guidance, opponent tells, board danger, showdown memory, table softness, and on-screen action highlighting. Hands are saved and sent to Deepwater so Shark can improve; turn that off in settings. Bug reports send only when you tap Send to Discord.
// @author       OGChigs
// @match        *://www.torn.com/page.php?sid=holdem*
// @match        *://torn.com/page.php?sid=holdem*
// @match        *://www.torn.com/loader.php?sid=holdem*
// @match        *://torn.com/loader.php?sid=holdem*
// @match        *://www.torn.com/messages.php*
// @match        *://torn.com/messages.php*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_setClipboard
// @grant        GM_xmlhttpRequest
// @connect      deepwater-discord-bot.grassyknoll.workers.dev
// @connect      orcafortorn.com
// @run-at       document-idle
// @updateURL    https://raw.githubusercontent.com/ogchigs/torn-scripts/main/poker-hud.user.js
// @downloadURL  https://raw.githubusercontent.com/ogchigs/torn-scripts/main/poker-hud.user.js
// ==/UserScript==

// Display-only Hold'em HUD. Reads the table already on screen. Never clicks, never
// asks for an API key, and never talks to the Torn API. Hand sharing is on by default
// and can be turned off in settings. No API keys or passwords are sent.

(function () {
  'use strict';

  const VERSION = '2.6.0';
  const TIMING_SAMPLE_MIN = 15;
  const TIMING_FAST_MS = 1500;
  const TIMING_TANK_MS = 8000;
  const TELL_WEIGHT_CAP = 0.06;
  const SIZING_SAMPLE_MIN = 8;
  const TILT_WINDOW_HANDS = 10;
  const HAND_LOG_TOP_FIELDS = ['hand_id', 'ts', 'table', 'hero', 'board', 'actions', 'decisions', 'showdown', 'result', 'script_version', 'incomplete'];
  const INACTIVE_SEAT_RE = /\b(fold(?:ed)?|waiting\s*bb|wait(?:ing)?\s+for\s+bb|sit(?:ting)?\s*out|away|joining|empty|open\s*seat|bust(?:ed)?|out)\b/i;
  const HIGHLIGHT_CLASSES = [
    'shark-btn-highlight',
    'shark-btn-highlight-fold',
    'shark-btn-highlight-check',
    'shark-btn-highlight-call',
    'shark-btn-highlight-raise',
  ];
  const TABLE_DEFAULTS = { vpip: 0.30, pfr: 0.16, threeBet: 0.07, afq: 0.34 };
  const SHOWDOWN_CAP = 8;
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
    8: ['BTN', 'SB', 'BB', 'UTG', 'UTG1', 'MP', 'HJ', 'CO'],
    9: ['BTN', 'SB', 'BB', 'UTG', 'UTG1', 'MP', 'LJ', 'HJ', 'CO'],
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

  function rngFromOpts(opts) {
    if (opts && typeof opts.rng === 'function') return opts.rng;
    if (opts && opts.seed != null && Number.isFinite(Number(opts.seed))) return mulberry32(Number(opts.seed));
    return Math.random;
  }

  function knownVillainEquity(hero, board, villainHands, rng) {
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
    const rand = typeof rng === 'function' ? rng : Math.random;
    let share = 0;
    for (let n = 0; n < iterations; n++) {
      const live = deck.slice();
      shuffleInPlace(live, rand);
      const full = board.concat(live.slice(0, need));
      const hs = evaluateCards(hero.concat(full)).score;
      const vs = villains.map((v) => evaluateCards(v.concat(full)).score);
      share += handShare(hs, vs);
    }
    return { equity: share / iterations, samples: iterations, method: 'montecarlo' };
  }

  function profileBlendWeight(hands) {
    const n = Math.max(0, Number(hands) || 0);
    if (n >= 15) return 1;
    return n / 15;
  }

  function blendedVillainRates(player) {
    const rates = player ? opponentRates(player) : { hands: 0, vpip: 0, pfr: 0, threeBet: 0, afq: 0 };
    const w = profileBlendWeight(rates.hands);
    const afqKnown = (player && ((player.bets || 0) + (player.raises || 0) + (player.calls || 0) > 0));
    return {
      hands: rates.hands,
      weight: w,
      vpip: w * rates.vpip + (1 - w) * TABLE_DEFAULTS.vpip,
      pfr: w * rates.pfr + (1 - w) * TABLE_DEFAULTS.pfr,
      threeBet: w * rates.threeBet + (1 - w) * TABLE_DEFAULTS.threeBet,
      afq: afqKnown ? (w * rates.afq + (1 - w) * TABLE_DEFAULTS.afq) : TABLE_DEFAULTS.afq,
    };
  }

  function estimateVillainTightness(player, street, facingRaise, facing3Bet) {
    const rates = blendedVillainRates(player);
    const st = street || 'preflop';
    let width;
    if (st === 'preflop') {
      if (facing3Bet) width = Math.max(0.035, Math.min(0.18, rates.threeBet * 1.55 + rates.pfr * 0.18));
      else if (facingRaise) width = Math.max(0.08, Math.min(0.32, rates.pfr * 1.20 + rates.threeBet * 0.20));
      else width = Math.max(0.14, Math.min(0.72, rates.vpip * 1.08));
    } else {
      const base = Math.max(0.16, Math.min(0.64, rates.vpip * 0.92 + 0.08));
      if (facingRaise) {
        const continueFrac = 0.40 + rates.afq * 0.30 + rates.vpip * 0.16;
        width = Math.max(0.10, Math.min(0.52, base * continueFrac));
      } else {
        width = base;
      }
    }
    const tellAdj = tellTightnessAdjust(player);
    width = Math.max(0.03, Math.min(0.78, width + tellAdj.widthDelta));
    return {
      tightness: Math.max(0, Math.min(1, 1 - width)),
      width,
      vpip: rates.vpip,
      pfr: rates.pfr,
      threeBet: rates.threeBet,
      afq: rates.afq,
      weight: rates.weight,
      hands: rates.hands,
      tellWeight: tellAdj.weight,
    };
  }

  function holeComboKey(cardA, cardB) {
    const a = cardA && cardA.rank ? cardA : parseCardId(cardA);
    const b = cardB && cardB.rank ? cardB : parseCardId(cardB);
    if (!a || !b) return '';
    const hi = Math.max(a.rank, b.rank);
    const lo = Math.min(a.rank, b.rank);
    if (hi === lo) return RANK_CHARS[hi] + RANK_CHARS[lo];
    return RANK_CHARS[hi] + RANK_CHARS[lo] + (a.suit === b.suit ? 's' : 'o');
  }

  const PREFLOP_CUMUL = (function () {
    const rows = [];
    for (let hi = 14; hi >= 2; hi--) {
      for (let lo = hi; lo >= 2; lo--) {
        if (hi === lo) {
          rows.push({
            key: RANK_CHARS[hi] + RANK_CHARS[lo],
            score: chenScore([makeCard(hi, 's'), makeCard(lo, 'h')]),
            combos: 6,
          });
        } else {
          rows.push({
            key: RANK_CHARS[hi] + RANK_CHARS[lo] + 's',
            score: chenScore([makeCard(hi, 's'), makeCard(lo, 's')]),
            combos: 4,
          });
          rows.push({
            key: RANK_CHARS[hi] + RANK_CHARS[lo] + 'o',
            score: chenScore([makeCard(hi, 's'), makeCard(lo, 'h')]),
            combos: 12,
          });
        }
      }
    }
    rows.sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
    const map = {};
    let seen = 0;
    rows.forEach((row) => {
      seen += row.combos;
      map[row.key] = seen / 1326;
    });
    return map;
  }());

  function preflopPercentile(cardA, cardB) {
    const key = holeComboKey(cardA, cardB);
    return PREFLOP_CUMUL[key] == null ? 1 : PREFLOP_CUMUL[key];
  }

  function uniqueRanks(cards) {
    const seen = {};
    const out = [];
    (cards || []).forEach((c) => {
      if (!c || seen[c.rank]) return;
      seen[c.rank] = true;
      out.push(c.rank);
    });
    return out;
  }

  function hasFlushDrawWithHole(cardA, cardB, board) {
    const all = [cardA, cardB].concat(board || []);
    const counts = suitCounts(all);
    return ['s', 'h', 'd', 'c'].some((s) => counts[s] === 4 && (cardA.suit === s || cardB.suit === s));
  }

  function hasStraightDrawWithHole(cardA, cardB, board) {
    const all = [cardA, cardB].concat(board || []);
    const ranks = uniqueRanks(all);
    let mask = 0;
    ranks.forEach((r) => { mask |= 1 << r; });
    if (ranks.indexOf(14) >= 0) mask |= 1 << 1;
    let outs = 0;
    for (let r = 2; r <= 14; r++) {
      if ((mask >> r) & 1) continue;
      let next = mask | (1 << r);
      if (r === 14) next |= 1 << 1;
      if (straightHighFromMask(next)) outs += 1;
    }
    return outs >= 1;
  }

  function liteMadeCategory(cardA, cardB, board) {
    const cards = [cardA, cardB].concat(board || []);
    if (cards.length < 5) return 0;
    return evaluateCards(cards).category;
  }

  function villainRangeAccept(cardA, cardB, board, profile, street, facingRaise, rng) {
    const rand = typeof rng === 'function' ? rng : Math.random;
    const a = cardA && cardA.rank ? cardA : parseCardId(cardA);
    const b = cardB && cardB.rank ? cardB : parseCardId(cardB);
    if (!a || !b) return true;
    const boardCards = normalizeCards(board);
    const st = street || (boardCards.length >= 5 ? 'river' : boardCards.length === 4 ? 'turn' : boardCards.length === 3 ? 'flop' : 'preflop');
    const facing3Bet = !!(profile && profile.facing3Bet);
    const tight = estimateVillainTightness(profile, st, facingRaise, facing3Bet);

    if (st === 'preflop' || boardCards.length < 3) {
      const pct = preflopPercentile(a, b);
      if (pct <= tight.width) return true;
      if (pct <= tight.width + 0.07) return rand() < 0.38;
      return rand() < (facingRaise || facing3Bet ? 0.03 : 0.08);
    }

    const category = liteMadeCategory(a, b, boardCards);
    const flushDraw = hasFlushDrawWithHole(a, b, boardCards);
    const straightDraw = hasStraightDrawWithHole(a, b, boardCards);
    const maxBoard = Math.max.apply(null, boardCards.map((c) => c.rank));
    const overcards = (a.rank > maxBoard ? 1 : 0) + (b.rank > maxBoard ? 1 : 0);
    const madeFlushOrBetter = category >= 5;
    const boardFlush = boardFlushiness(boardCards);

    if (facingRaise) {
      if (madeFlushOrBetter || category >= 3) return true;
      if (category === 2) return rand() < 0.94;
      if (category === 1) {
        const pairProb = 0.50 + (1 - tight.tightness) * 0.28 + tight.vpip * 0.12;
        return rand() < Math.min(0.97, pairProb);
      }
      if (flushDraw || straightDraw) {
        if (boardFlush.fourFlush && !flushDraw && category < 5) return rand() < 0.08;
        const drawProb = 0.26 + tight.afq * 0.46 + tight.vpip * 0.14;
        return rand() < Math.min(0.92, drawProb);
      }
      if (overcards >= 2) return rand() < (0.10 + tight.afq * 0.34 + tight.vpip * 0.10);
      if (overcards === 1) return rand() < (0.05 + tight.afq * 0.22 + tight.vpip * 0.06);
      return rand() < (0.025 + tight.vpip * 0.10 + tight.afq * 0.08);
    }

    if (category >= 1 || flushDraw || straightDraw) return true;
    if (overcards >= 1) return rand() < (0.42 + tight.vpip * 0.40);
    return rand() < Math.max(0.22, Math.min(0.70, tight.width + 0.08));
  }

  function rangeAccept(cardA, cardB, facingRaise, rng) {
    if (!facingRaise) return true;
    const score = chenScore([cardA, cardB]);
    if (score >= 7) return true;
    if (score >= 5) return rng() < 0.55;
    return rng() < 0.18;
  }

  function sampleVillainCombo(deck, cursor, board, profile, street, facingRaise, useProfiles, rng) {
    let a;
    let b;
    let guard = 0;
    const maxGuard = useProfiles ? 18 : 12;
    do {
      if (cursor + 1 >= deck.length) return { failed: true, cursor };
      a = deck[cursor++];
      b = deck[cursor++];
      guard += 1;
      const ok = useProfiles
        ? villainRangeAccept(a, b, board, profile, street, facingRaise, rng)
        : rangeAccept(a, b, facingRaise && board.length === 0, rng);
      if (ok) return { failed: false, cursor, hand: [a, b] };
    } while (guard < maxGuard);
    return { failed: false, cursor, hand: [a, b] };
  }

  function monteCarloEquity(hero, board, opponents, iterations, timeBudgetMs, facingRaise, rng, villainProfiles, street, facing3Bet) {
    const opps = Math.max(1, opponents | 0);
    const needBoard = Math.max(0, 5 - board.length);
    const start = Date.now();
    let share = 0;
    let samples = 0;
    const maxIter = Math.max(1, iterations | 0);
    const useProfiles = Array.isArray(villainProfiles);
    const st = street || (board.length >= 5 ? 'river' : board.length === 4 ? 'turn' : board.length === 3 ? 'flop' : 'preflop');
    for (let n = 0; n < maxIter; n++) {
      if (timeBudgetMs && n > 40 && (Date.now() - start) >= timeBudgetMs) break;
      const deck = remainingDeck(hero.concat(board));
      shuffleInPlace(deck, rng);
      let cursor = 0;
      const villainHands = [];
      let failed = false;
      for (let v = 0; v < opps; v++) {
        const rawProfile = useProfiles ? (villainProfiles[v] || villainProfiles[0] || null) : null;
        const profile = rawProfile ? Object.assign({}, rawProfile, { facing3Bet: !!facing3Bet }) : (useProfiles ? { facing3Bet: !!facing3Bet } : null);
        const sampled = sampleVillainCombo(deck, cursor, board, profile, st, facingRaise, useProfiles, rng);
        if (sampled.failed) { failed = true; break; }
        cursor = sampled.cursor;
        villainHands.push(sampled.hand);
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

  function rangeSignature(profiles) {
    if (!Array.isArray(profiles) || !profiles.length) return '';
    return profiles.map((p) => {
      if (!p) return 'd';
      const r = opponentRates(p);
      return [
        Math.min(20, r.hands | 0),
        Math.round(r.vpip * 20),
        Math.round(r.pfr * 20),
        Math.round(r.threeBet * 20),
        Math.round(r.afq * 20),
        Math.round((tellTightnessAdjust(p).widthDelta || 0) * 100),
      ].join('.');
    }).join(',');
  }

  function equityCacheKey(opts) {
    return [
      cardIds(opts.hero).join(''),
      cardIds(opts.board).join(''),
      String(opts.opponents || 1),
      opts.facingRaise ? 'r' : 'l',
      opts.facing3Bet ? '3' : 'o',
      opts.street || '',
      rangeSignature(opts.villainProfiles),
      (opts.villainHands || []).map((h) => cardIds(h).join('')).join('|'),
      String(opts.iterations || 0),
      opts.seed != null ? 's' + String(opts.seed) : '',
    ].join('/');
  }

  function computeEquity(opts) {
    const hero = normalizeCards(opts.hero);
    const board = normalizeCards(opts.board);
    const opponents = Math.max(1, opts.opponents || 1);
    if (hero.length < 2) return { equity: 0, samples: 0, method: 'none', cached: false };
    const street = opts.street || (board.length >= 5 ? 'river' : board.length === 4 ? 'turn' : board.length === 3 ? 'flop' : 'preflop');
    const key = equityCacheKey({
      hero, board, opponents, facingRaise: !!opts.facingRaise, facing3Bet: !!opts.facing3Bet,
      street, villainProfiles: opts.villainProfiles,
      villainHands: opts.villainHands, iterations: opts.iterations,
    });
    if (!opts.skipCache && equityCache.has(key)) {
      const hit = equityCache.get(key);
      return { equity: hit.equity, samples: hit.samples, method: hit.method, cached: true };
    }
    let result;
    const rng = rngFromOpts(opts);
    if (opts.villainHands && opts.villainHands.length) {
      result = knownVillainEquity(hero, board, opts.villainHands, rng);
    }
    const ranged = Array.isArray(opts.villainProfiles) && opts.villainProfiles.length > 0;
    if (!result && opponents === 1 && board.length >= 4 && !opts.facingRaise && !ranged) {
      result = exactHeadsUp(hero, board);
    }
    if (!result) {
      const iterations = opts.iterations || (board.length === 0 ? 2000 : 1800);
      const budget = opts.timeBudgetMs == null ? 0 : opts.timeBudgetMs;
      result = monteCarloEquity(
        hero, board, opponents, iterations, budget, !!opts.facingRaise, rng,
        opts.villainProfiles, street, !!opts.facing3Bet
      );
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

  function heroHoldsRank(hero, rank) {
    return (hero || []).some((c) => c.rank === rank);
  }

  function boardHasRank(board, rank) {
    return (board || []).some((c) => c.rank === rank);
  }

  function improvesHero(hero, board, card) {
    if (!card) return false;
    if (completesFlush(hero, board, card) || completesStraight(hero, board, card)) return true;
    // Pairing a board rank Hero does not hold helps villains more than Hero.
    if (boardHasRank(board, card.rank) && !heroHoldsRank(hero, card.rank)) return false;

    const beforeCards = hero.concat(board);
    if (beforeCards.length < 5) return false;
    const before = evaluateCards(beforeCards);
    const after = evaluateCards(beforeCards.concat([card]));
    if (after.score <= before.score) return false;

    if (board.concat([card]).length >= 5) {
      const boardAfter = evaluateCards(board.concat([card]));
      if (after.score === boardAfter.score) return false;
    }

    if (after.category > before.category) return true;
    // Same category: only a stronger pair that uses a Hero hole-card rank. Ignore kickers.
    if (after.category === before.category && heroHoldsRank(hero, card.rank)) {
      if (after.category === 1 && after.kickers[0] > before.kickers[0]) return true;
      if (after.category >= 2 && after.score > before.score) return true;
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
      if (paired && !completesFlush(hero, board, card) && !completesStraight(hero, board, card)) return false;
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

  function boardHasFourStraight(board) {
    const cards = normalizeCards(board);
    if (cards.length < 4) return false;
    const ranks = uniqueRanks(cards);
    const pool = ranks.indexOf(14) >= 0 ? ranks.concat([1]) : ranks.slice();
    const uniq = Array.from(new Set(pool)).sort((a, b) => a - b);
    for (let i = 0; i < uniq.length; i++) {
      let count = 1;
      for (let j = i + 1; j < uniq.length; j++) {
        if (uniq[j] - uniq[i] <= 4) count += 1;
      }
      if (count >= 4) return true;
    }
    return false;
  }

  function heroHasFlush(hero, board, suit) {
    const all = normalizeCards(hero).concat(normalizeCards(board));
    return all.filter((c) => c.suit === suit).length >= 5 && normalizeCards(hero).some((c) => c.suit === suit);
  }

  function heroFlushBlocker(hero, suit) {
    return normalizeCards(hero).some((c) => c.suit === suit && c.rank >= 13);
  }

  function isCounterfeitedTwoPair(heroCards, boardCards) {
    const hero = normalizeCards(heroCards);
    const board = normalizeCards(boardCards);
    if (hero.length < 2 || board.length < 4) return false;
    const made = evaluateCards(hero.concat(board));
    if (made.category !== 2) return false;
    const boardCount = {};
    board.forEach((c) => { boardCount[c.rank] = (boardCount[c.rank] || 0) + 1; });
    const boardPairs = Object.keys(boardCount).filter((r) => boardCount[r] >= 2).map(Number);
    if (!boardPairs.length) return false;
    const heroRanks = [hero[0].rank, hero[1].rank];
    const madePairs = [made.kickers[0], made.kickers[1]];
    const heroContributed = madePairs.filter((r) => heroRanks.indexOf(r) >= 0 || boardCount[r] === 1);
    const lower = Math.min.apply(null, heroContributed.length ? heroContributed : madePairs);
    return boardPairs.some((r) => r > lower);
  }

  function analyzeBoardDanger(heroCards, boardCards) {
    const hero = normalizeCards(heroCards);
    const board = normalizeCards(boardCards);
    const flags = [];
    let score = 0;
    if (board.length < 3) return { score: 0, flags, warning: '' };

    const flushy = boardFlushiness(board);
    const paired = isPairedBoard(board);
    const trips = (function () {
      const counts = {};
      board.forEach((c) => { counts[c.rank] = (counts[c.rank] || 0) + 1; });
      return Object.keys(counts).some((r) => counts[r] >= 3);
    }());
    const made = hero.length === 2 ? evaluateCards(hero.concat(board)) : { category: 0 };

    if (flushy.fourFlush) {
      const holdsFlush = heroHasFlush(hero, board, flushy.suit);
      const blocker = heroFlushBlocker(hero, flushy.suit);
      flags.push('4-flush');
      if (!holdsFlush) score += blocker ? 2 : 3;
      else if (!hero.some((c) => c.suit === flushy.suit && c.rank === 14)) score += 1;
    } else if (flushy.monotone) {
      flags.push('monotone');
      if (!hero.some((c) => c.suit === flushy.suit)) score += 2;
      else score += 1;
    }

    if (boardHasFourStraight(board) && made.category < 4) {
      flags.push('4-straight');
      score += 2;
    }

    if (trips) {
      flags.push('trips-board');
      score += made.category >= 6 ? 0 : 2;
    } else if (paired) {
      flags.push('paired');
      score += made.category >= 6 ? 0 : 1;
    }

    if (isCounterfeitedTwoPair(hero, board)) {
      flags.push('counterfeit');
      score += 2;
    }

    score = Math.max(0, Math.min(3, score));
    let warning = '';
    if (flags.indexOf('4-flush') >= 0) warning = '⚠ 4-flush board';
    else if (flags.indexOf('4-straight') >= 0) warning = '⚠ 4-straight board';
    else if (flags.indexOf('counterfeit') >= 0) warning = '⚠ Counterfeited two pair';
    else if (flags.indexOf('trips-board') >= 0) warning = '⚠ Trips board';
    else if (flags.indexOf('monotone') >= 0) warning = '⚠ Monotone flop';
    else if (flags.indexOf('paired') >= 0) warning = '⚠ Paired board';
    return { score, flags, warning };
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

  function primaryVillainTag(input) {
    if (input.primaryVillain) {
      if (typeof input.primaryVillain === 'string') return input.primaryVillain;
      if (input.primaryVillain.tag) return input.primaryVillain.tag;
    }
    const tags = input.villainTags || [];
    const order = ['CALLING STATION', 'FISH', 'NIT', 'MANIAC', 'LAG', 'TAG'];
    for (let i = 0; i < order.length; i++) {
      if (tags.indexOf(order[i]) >= 0) return order[i];
    }
    return tags[0] || '';
  }

  function isStationTag(tag) {
    return tag === 'CALLING STATION' || tag === 'FISH';
  }

  function isAggroTag(tag) {
    return tag === 'MANIAC' || tag === 'LAG';
  }

  function pocketPairFromInput(input) {
    if (input.pocketPair) return true;
    const cards = normalizeCards(input.heroCards || input.hero || []);
    if (cards.length === 2 && cards[0].rank === cards[1].rank) return true;
    return /Pocket/i.test(input.handDesc || '');
  }

  function impliedOddsBonus(input, street) {
    const sprVal = Number(input.spr);
    if (!(sprVal >= 6)) return 0;
    let bonus = 0;
    if (street === 'preflop' && pocketPairFromInput(input)) {
      bonus += 0.10 + Math.min(0.06, (sprVal - 6) * 0.012);
    }
    if ((street === 'flop' || street === 'turn') && (Number(input.cleanOuts) || 0) >= 8) {
      bonus += 0.06 + Math.min(0.04, (sprVal - 6) * 0.008);
    }
    return bonus;
  }

  function clampBetAmount(amount, minRaise, stack) {
    let n = Math.max(0, Math.round(Number(amount) || 0));
    const min = Math.max(0, Math.round(Number(minRaise) || 0));
    const cap = Math.max(0, Math.round(Number(stack) || 0));
    if (min > 0) n = Math.max(n, min);
    if (cap > 0) n = Math.min(n, cap);
    if (min > 0 && cap > 0 && cap < min) n = cap;
    return n;
  }

  function buildRaiseSizing(input, fraction, bbMult) {
    const pot = Math.max(0, Number(input.pot) || 0);
    const stack = Math.max(0, Number(input.stack) || 0);
    const bigBlind = Math.max(0, Number(input.bigBlind) || 0);
    const callAmount = Math.max(0, Number(input.callAmount) || 0);
    const street = input.street || 'flop';
    let minRaise = input.minRaise != null ? Number(input.minRaise) : (callAmount > 0 ? callAmount * 2 : 0);
    if (input.minRaise == null && bigBlind > 0) {
      const bbFits = street === 'preflop' || pot <= 0 || bigBlind <= Math.max(pot, callAmount, 1);
      if (bbFits) minRaise = Math.max(minRaise, street === 'preflop' ? bigBlind * 2 : bigBlind);
    }
    let amount;
    let label;
    if (street === 'preflop') {
      const mult = bbMult || 3;
      amount = bigBlind > 0 ? bigBlind * mult : Math.max(callAmount * 3, pot * 0.9, minRaise);
      const sized = clampBetAmount(amount, minRaise, stack);
      const x = bigBlind > 0 ? (Math.round((sized / bigBlind) * 10) / 10) : mult;
      label = 'RAISE ' + formatMoney(sized) + ' (' + x + 'x)';
      return { amount: sized, sizing: label, fraction: pot > 0 ? sized / pot : 0 };
    }
    amount = pot * (fraction || 0.65);
    if (callAmount > 0) amount = Math.max(amount, callAmount * 2);
    const sized = clampBetAmount(amount, minRaise, stack);
    const pct = pot > 0 ? Math.round((sized / pot) * 100) : Math.round((fraction || 0.65) * 100);
    label = 'RAISE ' + formatMoney(sized) + ' (' + pct + '% pot)';
    return { amount: sized, sizing: label, fraction: pot > 0 ? sized / pot : fraction };
  }

  function exploitNote(tag, text) {
    if (!tag) return text;
    const short = tag === 'CALLING STATION' ? 'STATION' : tag;
    return 'vs ' + short + ' · ' + text;
  }


  const SESSION_IDLE_MS = 6 * 60 * 60 * 1000;
  const RANGE_CACHE = {};

  const OPEN_RANGES = {
    2: {
      BTN: '22+,A2s+,K2s+,Q2s+,J2s+,T4s+,95s+,84s+,74s+,63s+,53s+,43s,A2o+,K2o+,Q5o+,J7o+,T7o+,97o+,86o+,76o',
      BB: '',
    },
    3: {
      BTN: '22+,A2s+,K2s+,Q4s+,J6s+,T6s+,96s+,85s+,75s+,64s+,54s,A2o+,K7o+,Q8o+,J8o+,T8o+,98o',
      SB: '22+,A2s+,K4s+,Q7s+,J8s+,T8s+,97s+,86s+,75s+,65s,54s,A2o+,K9o+,Q9o+,J9o+,T9o',
      BB: '',
    },
    4: {
      CO: '22+,A2s+,K7s+,Q8s+,J8s+,T8s+,97s+,86s+,75s+,65s,54s,A7o+,KTo+,QTo+,JTo,T9o',
      BTN: '22+,A2s+,K2s+,Q5s+,J7s+,T7s+,96s+,86s+,75s+,64s+,54s,A2o+,K8o+,Q9o+,J9o+,T8o+,98o',
      SB: '22+,A2s+,K6s+,Q8s+,J8s+,T8s+,97s+,86s+,75s+,65s,54s,A4o+,K9o+,Q9o+,J9o+,T9o',
      BB: '',
    },
    5: {
      UTG: '55+,A9s+,KTs+,QTs+,JTs,T9s,98s,ATo+,KJo+,QJo',
      CO: '22+,A2s+,K8s+,Q9s+,J9s+,T8s+,97s+,86s+,75s+,65s,54s,A8o+,KTo+,QTo+,JTo,T9o',
      BTN: '22+,A2s+,K3s+,Q6s+,J7s+,T7s+,96s+,86s+,75s+,64s+,54s,A2o+,K9o+,Q9o+,J9o+,T8o+,98o',
      SB: '22+,A2s+,K5s+,Q8s+,J8s+,T8s+,97s+,86s+,75s+,65s,54s,A2o+,K9o+,Q9o+,J9o+,T9o',
      BB: '',
    },
    6: {
      UTG: '55+,A8s+,KTs+,QTs+,JTs,T9s,98s,ATo+,KJo+,QJo',
      MP: '44+,A4s+,K9s+,Q9s+,J9s+,T8s+,98s,87s,76s,A9o+,KTo+,QTo+,JTo',
      CO: '22+,A2s+,K8s+,Q9s+,J9s+,T8s+,97s+,86s+,75s+,65s,54s,A8o+,KTo+,QTo+,JTo,T9o',
      BTN: '22+,A2s+,K2s+,Q6s+,J7s+,T7s+,96s+,86s+,75s+,64s+,54s,A2o+,K9o+,Q9o+,J9o+,T8o+,98o',
      SB: '22+,A2s+,K2s+,Q5s+,J7s+,T7s+,96s+,85s+,75s+,64s+,54s,A2o+,K8o+,Q9o+,J9o+,T9o',
      BB: '',
    },
    7: {
      UTG: '66+,A9s+,KTs+,QJs,JTs,T9s,AJo+,KQo',
      MP: '55+,A8s+,KTs+,QTs+,J9s+,T9s,98s,ATo+,KJo+,QJo',
      HJ: '44+,A3s+,K9s+,Q9s+,J9s+,T8s+,98s,87s,76s,A9o+,KTo+,QTo+,JTo',
      CO: '22+,A2s+,K8s+,Q9s+,J9s+,T8s+,97s+,86s+,75s+,65s,54s,A8o+,KTo+,QTo+,JTo,T9o',
      BTN: '22+,A2s+,K2s+,Q6s+,J7s+,T7s+,96s+,86s+,75s+,64s+,54s,A2o+,K9o+,Q9o+,J9o+,T8o+,98o',
      SB: '22+,A2s+,K3s+,Q6s+,J8s+,T8s+,97s+,86s+,75s+,65s,54s,A2o+,K9o+,Q9o+,J9o+,T9o',
      BB: '',
    },
    8: {
      UTG: '66+,ATs+,KJs+,QJs,JTs,T9s,AJo+,KQo',
      UTG1: '55+,A9s+,KTs+,QTs+,JTs,T9s,98s,ATo+,KJo+',
      MP: '55+,A7s+,KTs+,QTs+,J9s+,T9s,98s,87s,ATo+,KJo+,QJo',
      HJ: '44+,A3s+,K9s+,Q9s+,J9s+,T8s+,98s,87s,76s,A9o+,KTo+,QTo+,JTo',
      CO: '22+,A2s+,K8s+,Q9s+,J9s+,T8s+,97s+,86s+,75s+,65s,54s,A8o+,KTo+,QTo+,JTo,T9o',
      BTN: '22+,A2s+,K2s+,Q6s+,J7s+,T7s+,96s+,86s+,75s+,64s+,54s,A2o+,K9o+,Q9o+,J9o+,T8o+,98o',
      SB: '22+,A2s+,K2s+,Q6s+,J7s+,T7s+,96s+,86s+,75s+,64s+,54s,A2o+,K8o+,Q9o+,J9o+,T9o',
      BB: '',
    },
    9: {
      UTG: '66+,A9s+,KTs+,QJs,JTs,AJo+,KQo',
      UTG1: '66+,A9s+,KTs+,QTs+,JTs,T9s,ATo+,KJo+',
      MP: '55+,A8s+,KTs+,QTs+,J9s+,T9s,98s,ATo+,KJo+,QJo',
      LJ: '44+,A5s+,K9s+,Q9s+,J9s+,T8s+,98s,87s,76s,A9o+,KTo+,QTo+,JTo',
      HJ: '33+,A2s+,K9s+,Q9s+,J8s+,T8s+,97s+,86s+,76s,65s,A8o+,KTo+,QTo+,JTo,T9o',
      CO: '22+,A2s+,K8s+,Q9s+,J9s+,T8s+,97s+,86s+,75s+,65s,54s,A8o+,KTo+,QTo+,JTo,T9o',
      BTN: '22+,A2s+,K2s+,Q6s+,J7s+,T7s+,96s+,86s+,75s+,64s+,54s,A2o+,K9o+,Q9o+,J9o+,T8o+,98o',
      SB: '22+,A2s+,K2s+,Q5s+,J7s+,T7s+,96s+,85s+,75s+,64s+,54s,A2o+,K8o+,Q9o+,J9o+,T9o',
      BB: '',
    },
  };

  const THREEBET_VALUE = {
    early: 'QQ+,AKs,AKo',
    mid: 'JJ+,AQs+,AKo',
    late: 'TT+,AQs+,AKo,AJs',
    blindVsLate: '99+,AJs+,AQo+,KQs',
  };
  const THREEBET_BLUFF = 'A5s-A2s,76s,65s,54s,KJs,QJs,JTs';
  const THREEBET_BLUFF_TIGHT = 'A5s,A4s';
  const FOURBET_VALUE = 'QQ+,AKs,AKo';
  const FOURBET_BLUFF = 'A5s,A4s';
  const FIVEBET_RANGE = 'KK+,AKs';
  const CALL_VS_3BET = 'JJ-99,AQs,AJs,KQs,AQo,TT,ATs,KJs';
  const CALL_VS_3BET_BY_POS = {
    UTG: { ip: 'JJ-88,AQs,AJs,ATs,KQs,AQo', oop: 'JJ-99,AQs,AJs,KQs,AQo' },
    UTG1: { ip: 'JJ-88,AQs,AJs,ATs,KQs,AQo', oop: 'JJ-99,AQs,AJs,KQs,AQo' },
    MP: { ip: 'JJ-77,AQs-ATs,KQs,KJs,AQo,AJo', oop: 'JJ-88,AQs,AJs,KQs,AQo,AJo' },
    LJ: { ip: 'JJ-77,AQs-ATs,KQs,KJs,QJs,AQo,AJo', oop: 'JJ-88,AQs,AJs,KQs,AQo,AJo' },
    HJ: { ip: 'JJ-66,AQs-A9s,KQs,KJs,QJs,JTs,AQo,AJo,KQo', oop: 'JJ-77,AQs-ATs,KQs,KJs,AQo,AJo,KQo' },
    CO: { ip: 'JJ-66,AQs-A8s,KQs-KTs,QJs,JTs,T9s,AQo,AJo,KQo', oop: 'JJ-66,AQs-A8s,KQs,KJs,QJs,JTs,AQo,AJo,KQo' },
    BTN: { ip: 'JJ-22,AQs-A2s,KQs-K9s,QJs,QTs,JTs,T9s,98s,87s,76s,AQo,AJo,ATo,KQo,KJo', oop: 'JJ-55,AQs-A7s,KQs,KJs,QJs,JTs,T9s,AQo,AJo,KQo' },
    SB: { ip: 'JJ-22,AQs-A2s,KQs-KTs,QJs,JTs,T9s,98s,AQo,AJo,KQo', oop: 'JJ-22,AQs-A5s,KQs-KTs,QJs,JTs,T9s,98s,87s,AQo,AJo,KQo,KJo' },
    BB: { ip: 'JJ-77,AQs-ATs,KQs,AQo,AJo', oop: 'JJ-88,AQs,AJs,KQs,AQo' },
  };
  const CALL_VS_4BET = 'QQ,JJ,AKs,AKo,AQs';
  const BB_CALL_VS_LATE = '22+,A2s+,K2s+,Q4s+,J6s+,T6s+,96s+,85s+,75s+,64s+,54s,A2o+,K7o+,Q8o+,J8o+,T8o+,97o+,87o';
  const BB_CALL_VS_EARLY = '22+,A2s+,K8s+,Q9s+,J9s+,T8s+,97s+,87s,76s,65s,A8o+,KTo+,QTo+,JTo,T9o';
  const SB_CALL_VS_LATE = '55+,A8s+,KTs+,QTs+,JTs,T9s,98s,ATo+,KJo+,QJo';
  const ISO_BASE = '55+,A9s+,KTs+,QTs+,JTs,T9s,ATo+,KJo+,QJo';
  const ISO_WIDE = '22+,A2s+,K8s+,Q9s+,J9s+,T8s+,98s,87s,76s,A7o+,KTo+,QTo+,JTo';
  const OVERLIMP_RANGE = '22+,A2s+,K9s+,Q9s+,J9s+,T8s+,97s+,86s+,75s+,65s,54s,KTo,QTo,JTo';
  const PUSH_RANGES = {
    10: {
      UTG: '55+,A8s+,ATo+,KJs+,KQo',
      UTG1: '44+,A7s+,ATo+,KTs+,KJo+,QJs',
      MP: '44+,A5s+,A9o+,KTs+,KJo+,QTs+,JTs',
      LJ: '33+,A2s+,A8o+,K9s+,KTo+,QTs+,JTs,T9s',
      HJ: '22+,A2s+,A5o+,K8s+,KTo+,Q9s+,QTo+,J9s+,T9s',
      CO: '22+,A2s+,A2o+,K5s+,K9o+,Q8s+,QTo+,J8s+,JTo,T8s+,98s',
      BTN: '22+,A2s+,A2o+,K2s+,K7o+,Q4s+,Q9o+,J7s+,J9o,T7s+,T9o,97s+,87s,76s',
      SB: '22+,A2s+,A2o+,K2s+,K5o+,Q2s+,Q8o+,J5s+,J8o+,T6s+,T8o,96s+,86s+,75s+,65s',
      BB: '22+,A2s+,A4o+,K7s+,KTo+,Q9s+,J9s+,T9s',
    },
    15: {
      UTG: '66+,A9s+,AJo+,KQs',
      UTG1: '55+,A8s+,ATo+,KJs+,KQo',
      MP: '55+,A7s+,ATo+,KTs+,KJo+,QJs',
      LJ: '44+,A4s+,A9o+,K9s+,KTo+,QTs+,JTs',
      HJ: '33+,A2s+,A8o+,K8s+,KTo+,Q9s+,J9s+,T9s',
      CO: '22+,A2s+,A5o+,K7s+,KTo+,Q9s+,QTo+,J9s+,T8s+,98s',
      BTN: '22+,A2s+,A2o+,K4s+,K9o+,Q7s+,Q9o+,J8s+,JTo,T7s+,98s,87s',
      SB: '22+,A2s+,A2o+,K2s+,K8o+,Q5s+,Q9o+,J7s+,J9o,T7s+,97s+,86s+,76s',
      BB: '44+,A7s+,ATo+,KTs+,QTs+,JTs',
    },
    20: {
      UTG: '77+,ATs+,AJo+,KQs',
      UTG1: '66+,A9s+,AJo+,KQs',
      MP: '66+,A8s+,ATo+,KJs+,KQo',
      LJ: '55+,A5s+,ATo+,KTs+,KJo+,QJs',
      HJ: '44+,A2s+,A9o+,K9s+,KTo+,QTs+,JTs',
      CO: '33+,A2s+,A7o+,K8s+,KTo+,Q9s+,J9s+,T9s',
      BTN: '22+,A2s+,A4o+,K6s+,KTo+,Q8s+,QTo+,J8s+,T8s+,98s',
      SB: '22+,A2s+,A2o+,K3s+,K9o+,Q6s+,QTo+,J8s+,T8s+,97s+,87s',
      BB: '55+,A8s+,AJo+,KJs+,QJs',
    },
  };
  const CALLOFF_RANGES = {
    10: '66+,A9s+,AJo+,KQs',
    15: '77+,ATs+,AJo+,KQs',
    20: '88+,ATs+,AQo+,KQs',
  };

  function rankFromChar(ch) {
    const key = String(ch || '').toUpperCase();
    if (key === 'T') return 10;
    if (key === 'J') return 11;
    if (key === 'Q') return 12;
    if (key === 'K') return 13;
    if (key === 'A') return 14;
    const n = Number(key);
    return n >= 2 && n <= 9 ? n : 0;
  }

  function rankChar(rank) {
    return RANK_CHARS[rank] || '';
  }

  function handCode(cards) {
    return compactHoleLabel(cards);
  }

  function addPairRange(set, lo, hi) {
    for (let r = lo; r <= hi; r++) set.add(rankChar(r) + rankChar(r));
  }

  function addSuitedRange(set, hi, loFrom, loTo) {
    const a = Math.min(loFrom, loTo);
    const b = Math.max(loFrom, loTo);
    for (let lo = a; lo <= b; lo++) {
      if (lo < hi) set.add(rankChar(hi) + rankChar(lo) + 's');
    }
  }

  function addOffsuitRange(set, hi, loFrom, loTo) {
    const a = Math.min(loFrom, loTo);
    const b = Math.max(loFrom, loTo);
    for (let lo = a; lo <= b; lo++) {
      if (lo < hi) set.add(rankChar(hi) + rankChar(lo) + 'o');
    }
  }

  function expandRangeToken(token, set) {
    const raw = String(token || '').trim();
    if (!raw) return;
    const plus = raw.charAt(raw.length - 1) === '+';
    const body = plus ? raw.slice(0, -1) : raw;
    const dash = body.split('-');
    if (dash.length === 2) {
      const a = dash[0];
      const b = dash[1];
      if (a.length >= 2 && b.length >= 2 && a.charAt(0) === b.charAt(0) && a.slice(-1) === b.slice(-1) && a.charAt(0) !== a.charAt(1)) {
        const hi = rankFromChar(a.charAt(0));
        const lo1 = rankFromChar(a.charAt(1));
        const lo2 = rankFromChar(b.charAt(1));
        if (a.slice(-1) === 's') addSuitedRange(set, hi, lo1, lo2);
        else addOffsuitRange(set, hi, lo1, lo2);
        return;
      }
      if (a.length === 2 && b.length === 2 && a.charAt(0) === a.charAt(1) && b.charAt(0) === b.charAt(1)) {
        addPairRange(set, Math.min(rankFromChar(a.charAt(0)), rankFromChar(b.charAt(0))), Math.max(rankFromChar(a.charAt(0)), rankFromChar(b.charAt(0))));
        return;
      }
    }
    if (body.length === 2 && body.charAt(0) === body.charAt(1)) {
      const r = rankFromChar(body.charAt(0));
      if (plus) addPairRange(set, r, 14);
      else set.add(rankChar(r) + rankChar(r));
      return;
    }
    if (body.length === 3) {
      const hi = rankFromChar(body.charAt(0));
      const lo = rankFromChar(body.charAt(1));
      const kind = body.charAt(2);
      if (plus) {
        if (kind === 's') addSuitedRange(set, hi, lo, hi - 1);
        else addOffsuitRange(set, hi, lo, hi - 1);
      } else if (kind === 's') set.add(rankChar(hi) + rankChar(lo) + 's');
      else set.add(rankChar(hi) + rankChar(lo) + 'o');
    }
  }

  function expandRange(spec) {
    const key = String(spec || '');
    if (RANGE_CACHE[key]) return RANGE_CACHE[key];
    const set = new Set();
    key.split(',').forEach((tok) => expandRangeToken(tok, set));
    RANGE_CACHE[key] = set;
    return set;
  }

  function rangeHas(spec, cards) {
    const code = typeof cards === 'string' ? cards : handCode(cards);
    if (!code || !spec) return false;
    return expandRange(spec).has(code);
  }

  function comboCountForCode(code) {
    if (!code) return 0;
    if (code.length === 2) return 6;
    return code.charAt(2) === 's' ? 4 : 12;
  }

  function rangeCombos(spec) {
    let n = 0;
    expandRange(spec).forEach((code) => { n += comboCountForCode(code); });
    return n;
  }

  function rangePercent(spec) {
    return rangeCombos(spec) / 1326;
  }

  function unionRange() {
    const set = new Set();
    for (let i = 0; i < arguments.length; i++) {
      expandRange(arguments[i]).forEach((code) => set.add(code));
    }
    return Array.from(set).join(',');
  }

  function chartSeatCount(n) {
    const c = Math.max(2, Math.min(9, Number(n) || 6));
    return c;
  }

  function chartPosition(position, seatCount) {
    const pos = String(position || '');
    const n = chartSeatCount(seatCount);
    if (n === 6 && pos === 'MP') return 'MP';
    if (pos === 'UTG+1') return 'UTG1';
    return pos;
  }

  function openRangeFor(seatCount, position) {
    const n = chartSeatCount(seatCount);
    const table = OPEN_RANGES[n] || OPEN_RANGES[6];
    const pos = chartPosition(position, n);
    return table[pos] || table.CO || '';
  }

  function tightenOpenRange(spec) {
    const drop = expandRange('K9o,Q9o,J9o,T9o,98o,A2o,A3o,A4o,A5o,K8o,Q8o,J8o,K2s,K3s,K4s,Q5s,Q6s,J7s,T7s,96s,85s,75s,64s,54s,22,33');
    const keep = [];
    expandRange(spec).forEach((code) => {
      if (!drop.has(code)) keep.push(code);
    });
    return keep.join(',');
  }

  function openerBucket(openerPos) {
    const pos = String(openerPos || '');
    if (pos === 'UTG' || pos === 'UTG1' || pos === 'MP') return 'early';
    if (pos === 'LJ' || pos === 'HJ') return 'mid';
    return 'late';
  }

  function threeBetValueRange(heroPos, openerPos) {
    const bucket = openerBucket(openerPos);
    if ((heroPos === 'BB' || heroPos === 'SB') && bucket === 'late') return THREEBET_VALUE.blindVsLate;
    return THREEBET_VALUE[bucket] || THREEBET_VALUE.mid;
  }

  function threeBetRange(heroPos, openerPos, loosePassive) {
    const value = threeBetValueRange(heroPos, openerPos);
    if (loosePassive) return unionRange(value, THREEBET_BLUFF_TIGHT);
    const bucket = openerBucket(openerPos);
    if (bucket === 'early') return unionRange(value, 'A5s,A4s');
    return unionRange(value, THREEBET_BLUFF);
  }

  function isolateSizeBb(limpers, inPosition) {
    const n = Math.max(1, Number(limpers) || 1);
    let size = 4 + n;
    if (!inPosition) size += 1;
    return size;
  }

  function classifyBoardTexture(boardCards) {
    const board = normalizeCards(boardCards);
    if (board.length < 3) {
      return { texture: 'unknown', wet: false, dry: false, paired: false, monotone: false, highCard: 0, label: 'no board' };
    }
    const flop = board.slice(0, 3);
    const ranks = flop.map((c) => c.rank).sort((a, b) => b - a);
    const suits = suitCounts(flop);
    const maxSuit = Math.max(suits.s, suits.h, suits.d, suits.c);
    const paired = isPairedBoard(flop);
    const monotone = maxSuit >= 3;
    const twoTone = maxSuit === 2;
    const span = ranks[0] - ranks[2];
    const connected = span <= 4;
    const highCard = ranks[0];
    const broadwayHeavy = ranks.filter((r) => r >= 10).length >= 2;
    let wet = monotone || (twoTone && connected) || (connected && !paired && highCard <= 11);
    if (paired && !twoTone && !connected) wet = false;
    const dry = !wet && !monotone && (highCard >= 12 || broadwayHeavy) && !connected;
    let texture = 'medium';
    if (dry) texture = 'dry';
    else if (wet || monotone || connected) texture = 'wet';
    if (paired && texture === 'medium') texture = 'paired';
    const highName = highCard === 14 ? 'A' : highCard === 13 ? 'K' : highCard === 12 ? 'Q' : highCard === 11 ? 'J' : highCard === 10 ? 'T' : String(highCard);
    return {
      texture,
      wet: texture === 'wet',
      dry: texture === 'dry',
      paired,
      monotone,
      twoTone,
      connected,
      highCard,
      label: (texture === 'dry' ? 'dry ' : texture === 'wet' ? 'wet ' : '') + highName + '-high board',
    };
  }

  function pickSizeTier(opts) {
    const o = opts || {};
    const texture = o.texture || {};
    const sprVal = Number(o.spr);
    const station = !!o.station;
    const nuts = !!o.nuts;
    const value = !!o.value;
    if (nuts && sprVal >= 6) return { key: 'overbet', fraction: 1.25, label: 'overbet' };
    if (station && value) return { key: 'pot', fraction: 0.9, label: 'pot' };
    if (sprVal > 0 && sprVal <= 3) return { key: 'pot', fraction: 1, label: 'pot' };
    if (texture.wet) return { key: 'two-thirds', fraction: 0.7, label: '2/3 pot' };
    if (texture.dry) return { key: 'third', fraction: 0.3, label: '1/3 pot' };
    if (value) return { key: 'two-thirds', fraction: 0.66, label: '2/3 pot' };
    return { key: 'third', fraction: 0.33, label: '1/3 pot' };
  }

  function cbetPlan(opts) {
    const o = opts || {};
    const texture = o.texture || classifyBoardTexture(o.board);
    const ip = !!o.inPosition;
    const opponents = Math.max(1, Number(o.opponents) || 1);
    const station = !!o.station;
    const nit = !!o.nit;
    let freq = texture.dry ? 0.78 : texture.wet ? 0.42 : 0.58;
    let fraction = texture.dry ? 0.3 : texture.wet ? 0.7 : 0.5;
    if (!ip) {
      freq -= 0.1;
      fraction += 0.05;
    }
    if (opponents >= 2) {
      freq -= 0.18;
      fraction += 0.08;
    }
    if (station) {
      freq = o.value ? 0.85 : 0.08;
      fraction = o.value ? 0.85 : fraction;
    } else if (nit && !o.value) {
      freq += 0.12;
    }
    freq = Math.max(0.05, Math.min(0.95, freq));
    fraction = Math.max(0.25, Math.min(1.25, fraction));
    return { freq, fraction, texture, sizeLabel: fraction <= 0.4 ? 'small' : fraction <= 0.8 ? 'medium' : 'large' };
  }

  function mdfDefend(opts) {
    const o = opts || {};
    const pot = Math.max(0, Number(o.pot) || 0);
    const bet = Math.max(0, Number(o.bet) || 0);
    const mdf = bet <= 0 ? 1 : pot / (pot + bet);
    let defend = mdf;
    const afq = Number(o.afq);
    const foldToBet = Number(o.foldToBet);
    const tag = o.tag || '';
    const bluffShows = Number(o.bluffShowdowns) || 0;
    const valueShows = Number(o.valueShowdowns) || 0;
    if (tag === 'CALLING STATION' || tag === 'FISH' || (Number.isFinite(afq) && afq < 0.28)) defend *= 0.72;
    if (tag === 'NIT' || (Number.isFinite(foldToBet) && foldToBet > 0.55 && Number.isFinite(afq) && afq < 0.32)) defend *= 0.7;
    if (tag === 'MANIAC' || tag === 'LAG' || (Number.isFinite(afq) && afq > 0.48)) defend = Math.min(1, defend * 1.12);
    if (valueShows >= 3 && bluffShows === 0) defend *= 0.75;
    if (bluffShows >= 2) defend = Math.min(1, defend * 1.08);
    defend = Math.max(0.12, Math.min(1, defend));
    return { mdf, defend, pot, bet };
  }

  function sprPlan(opts) {
    const o = opts || {};
    const sprVal = Number(o.spr);
    const made = Number(o.handCategory) || 0;
    const desc = String(o.handDesc || '');
    const tptk = /Top Pair/i.test(desc) && /(A kicker|K kicker)/i.test(desc);
    const topPair = /Top Pair/i.test(desc);
    const setOrBetter = made >= 3;
    const draw = (Number(o.cleanOuts) || 0) >= 8;
    if (!(sprVal >= 0) || !Number.isFinite(sprVal)) {
      return { band: 'unknown', commit: false, potControl: false, reason: '' };
    }
    if (sprVal <= 3) {
      const commit = setOrBetter || tptk || made >= 2 || (topPair && made === 1);
      return {
        band: 'low',
        commit,
        potControl: false,
        reason: commit ? ('SPR ' + sprVal.toFixed(1) + ': commit with top pair') : ('SPR ' + sprVal.toFixed(1) + ': low, fold weak holdings'),
      };
    }
    if (sprVal >= 8) {
      const potControl = made === 1 && !setOrBetter;
      return {
        band: 'high',
        commit: false,
        potControl,
        preferSetsDraws: true,
        reason: potControl ? ('SPR ' + sprVal.toFixed(1) + ': pot control with one pair') : (draw ? ('SPR ' + sprVal.toFixed(1) + ': favor the draw') : ''),
      };
    }
    return { band: 'mid', commit: setOrBetter || tptk, potControl: made === 1, reason: 'SPR ' + sprVal.toFixed(1) };
  }

  function pushBucket(stackBb) {
    const bb = Number(stackBb) || 0;
    if (bb <= 10) return 10;
    if (bb <= 15) return 15;
    return 20;
  }

  function pushFoldAdvice(opts) {
    const o = opts || {};
    const stackBb = Number(o.stackBb) || 0;
    const pos = chartPosition(o.position, o.seatCount) || 'BTN';
    const bucket = pushBucket(stackBb);
    const table = PUSH_RANGES[bucket] || PUSH_RANGES[20];
    const shoveRange = table[pos] || table.CO || table.BTN;
    const callRange = CALLOFF_RANGES[bucket] || CALLOFF_RANGES[20];
    const code = handCode(o.heroCards || o.hero || []);
    const facing = !!o.facingShove;
    if (facing) {
      const call = rangeHas(callRange, code);
      return {
        action: call ? 'CALL' : 'FOLD',
        spot: 'push',
        chart: 'calloff-' + bucket,
        range: callRange,
        reason: (call ? 'Call shove: ' : 'Fold vs shove: ') + code + ' at ' + Math.round(stackBb) + 'bb',
      };
    }
    const shove = rangeHas(shoveRange, code);
    return {
      action: shove ? 'RAISE' : (o.canCheck ? 'CHECK' : 'FOLD'),
      spot: 'push',
      chart: 'push-' + bucket + '-' + pos,
      range: shoveRange,
      shove: shove,
      reason: shove
        ? ('Push/fold: shove ' + code + ' from ' + pos + ' at ' + Math.round(stackBb) + 'bb')
        : ('Push/fold: fold ' + code + ' from ' + pos + ' at ' + Math.round(stackBb) + 'bb'),
    };
  }

  function effectiveStack(heroStack, villainStacks) {
    const hero = Math.max(0, Number(heroStack) || 0);
    const others = (villainStacks || []).map((n) => Math.max(0, Number(n) || 0)).filter((n) => n > 0);
    if (!others.length) return hero;
    return Math.min(hero, Math.max.apply(null, others));
  }

  function buyInGuidance(bankroll, maxBuyIn) {
    const roll = Number(bankroll);
    const buy = Number(maxBuyIn);
    if (!(roll > 0) || !(buy > 0)) return { label: '', buyIns: null, text: '' };
    const buyIns = roll / buy;
    let label = 'okay';
    if (buyIns >= 30) label = 'fine';
    else if (buyIns < 20) label = 'risky';
    const text = label === 'fine'
      ? ('This table is fine for your bankroll (' + buyIns.toFixed(1) + ' buy-ins).')
      : label === 'risky'
        ? ('This table is risky for your bankroll (' + buyIns.toFixed(1) + ' buy-ins).')
        : ('This table is okay for your bankroll (' + buyIns.toFixed(1) + ' buy-ins).');
    return { label, buyIns, text };
  }

  function stopLossState(opts) {
    const o = opts || {};
    const stopBuyIns = Number(o.stopLossBuyIns);
    const buyIn = Number(o.buyIn);
    const pnl = Number(o.sessionPnl) || 0;
    if (!(stopBuyIns > 0) || !(buyIn > 0)) return { hit: false, lossBuyIns: 0, text: '' };
    const loss = pnl < 0 ? -pnl : 0;
    const lossBuyIns = loss / buyIn;
    const hit = lossBuyIns + 1e-9 >= stopBuyIns;
    return {
      hit,
      lossBuyIns,
      text: hit ? ('Session loss is past your stop-loss of ' + stopBuyIns + ' buy-ins. Consider leaving the table.') : '',
    };
  }

  function sessionShouldReset(lastActive, now) {
    const last = Number(lastActive) || 0;
    const t = Number(now) || Date.now();
    if (!last) return false;
    return (t - last) > SESSION_IDLE_MS;
  }

  function detectNoPreflopText(text) {
    return /no\s*pre-?flop/i.test(String(text || ''));
  }

  function parseMaxBuyInText(text, bigBlind) {
    const blob = String(text || '');
    const m = blob.match(/max(?:imum)?\s*buy-?in[^$0-9]{0,12}(\$?\s*[0-9][0-9,.\s]*[kmb]?)/i)
      || blob.match(/buy-?in[^$0-9]{0,18}max[^$0-9]{0,8}(\$?\s*[0-9][0-9,.\s]*[kmb]?)/i);
    if (m) {
      const n = parseCurrency(m[1]);
      if (n > 0) return n;
    }
    const bb = Number(bigBlind) || 0;
    return bb > 0 ? bb * 200 : 0;
  }

  function isBlindPostAction(entry, bigBlind) {
    if (!entry) return false;
    if (entry.action === 'post') return true;
    const amount = Number(entry.amount) || 0;
    const bb = Math.max(0, Number(bigBlind) || 0);
    if ((entry.action === 'call' || entry.action === 'bet') && bb > 0 && amount > 0 && amount <= bb
      && (entry.position === 'SB' || entry.position === 'BB')) return true;
    return false;
  }

  function raiseEventsFromActions(actions, bigBlind) {
    const events = [];
    let maxBet = Math.max(0, Number(bigBlind) || 0);
    (actions || []).forEach((entry) => {
      if (!entry || (entry.street && entry.street !== 'preflop')) return;
      if (isBlindPostAction(entry, bigBlind)) {
        maxBet = Math.max(maxBet, Number(entry.amount) || 0);
        return;
      }
      const amount = Number(entry.toAmount != null ? entry.toAmount : entry.amount) || 0;
      const raised = entry.action === 'raise' || ((entry.action === 'allin' || entry.action === 'bet') && amount > maxBet);
      if (!raised) return;
      events.push({
        seat: entry.seat || '',
        name: entry.name || '',
        position: entry.position || '',
        isHero: !!entry.isHero,
        amount: amount || maxBet,
      });
      maxBet = Math.max(maxBet, amount || maxBet);
    });
    return events;
  }

  function isGameStartLine(line) {
    return /game\b.*\bstarted\b/i.test(String(line || ''));
  }

  function currentHandLogLines(logLines) {
    const lines = logLines || [];
    let start = 0;
    for (let i = 0; i < lines.length; i++) {
      if (isGameStartLine(lines[i])) start = i + 1;
    }
    return lines.slice(start);
  }

  function raiseEventsFromLog(logLines, seats, bigBlind) {
    const events = [];
    let maxBet = Math.max(0, Number(bigBlind) || 0);
    currentHandLogLines(logLines).forEach((line) => {
      const parsed = parsePokerLogLine(line, seats);
      if (!parsed) return;
      if (isBlindPostAction(parsed, bigBlind)) {
        maxBet = Math.max(maxBet, Number(parsed.amount) || 0);
        return;
      }
      const amount = Number(parsed.amount) || 0;
      const raised = parsed.action === 'raise' || ((parsed.action === 'allin' || parsed.action === 'bet') && amount > maxBet);
      if (!raised) return;
      const seat = (seats || []).find((s) => (s.id || s.name) === parsed.seat || s.name === parsed.name) || {};
      events.push({
        seat: parsed.seat || '',
        name: parsed.name || '',
        position: parsed.position || seat.position || '',
        isHero: !!seat.isHero,
        amount: amount || maxBet,
      });
      maxBet = Math.max(maxBet, amount || maxBet);
    });
    return events;
  }

  function countTableLimpers(seats, bigBlind) {
    const bb = Math.max(0, Number(bigBlind) || 0);
    return (seats || []).filter((s) => {
      if (!s || s.folded || s.inactive) return false;
      const bet = Number(s.bet) || 0;
      return bb > 0 && bet === bb && s.position !== 'BB';
    }).length;
  }

  function fallbackRaiseLadder(seats, bigBlind) {
    const bb = Math.max(0, Number(bigBlind) || 0);
    const threeBetFloor = bb * 6;
    const fourBetFloor = bb * 18;
    const live = (seats || []).filter((s) => s && !s.inactive);
    const limpers = countTableLimpers(live, bb);
    const raisers = live.filter((s) => (Number(s && s.bet) || 0) > bb)
      .map((s) => ({ seat: s, bet: Number(s.bet) || 0 }))
      .sort((a, b) => a.bet - b.bet);
    const levels = [];
    raisers.forEach((row) => {
      if (levels.indexOf(row.bet) < 0) levels.push(row.bet);
    });
    levels.sort((a, b) => a - b);
    if (!levels.length) return { count: 0, opener: null, last: null, levels: [], limpers };
    const lastBet = levels[levels.length - 1];
    const lastRow = raisers.filter((row) => row.bet === lastBet).pop() || null;
    const atLevel = (level) => raisers.filter((row) => row.bet === level);
    let count = 0;
    let openerRow = null;
    if (levels.length === 1) {
      const only = levels[0];
      const matched = atLevel(only);
      const isoCap = bb * (isolateSizeBb(Math.max(1, limpers), false) + 1.5);
      const singleOpenOrIso = matched.length === 1 || (limpers > 0 && only <= isoCap + 1e-9);
      if (singleOpenOrIso || only + 1e-9 < bb * 7.5) {
        count = 1;
        openerRow = matched[0] || lastRow;
      } else if (matched.length >= 2 && only + 1e-9 >= threeBetFloor) {
        count = 2;
        openerRow = matched[0] || lastRow;
      } else {
        count = 1;
        openerRow = matched[0] || lastRow;
      }
    } else {
      let unseen = 0;
      if (levels[0] + 1e-9 >= threeBetFloor) unseen += 1;
      if (levels[0] + 1e-9 >= fourBetFloor && levels.length >= 2) unseen += 1;
      count = unseen + levels.length;
      if (levels[0] + 1e-9 < threeBetFloor) {
        openerRow = raisers.find((row) => row.bet === levels[0]) || null;
      } else if (unseen >= 2) {
        openerRow = raisers.find((row) => row.bet === levels[0]) || lastRow;
      } else if (count >= 3 && levels.length >= 2) {
        const threeBetLevel = levels[levels.length - 2];
        openerRow = raisers.find((row) => row.bet === lastBet && row.bet !== threeBetLevel) || lastRow;
      } else {
        openerRow = raisers.find((row) => row.bet === levels[0]) || lastRow;
      }
    }
    return {
      count,
      opener: openerRow ? openerRow.seat : null,
      last: lastRow ? lastRow.seat : null,
      levels,
      limpers,
    };
  }

  function fallbackRaiseCount(seats, bigBlind) {
    return fallbackRaiseLadder(seats, bigBlind).count;
  }

  function collectPreflopRaises(snap, bigBlind, extra) {
    const seats = ((snap && snap.seats) || []).filter((s) => s && !s.inactive);
    const actions = (extra && extra.actions) || (snap && (snap.preflopActions || snap.actionLog)) || [];
    const logLines = (extra && extra.logLines) || (snap && snap.logLines) || [];
    const fromActions = raiseEventsFromActions(actions, bigBlind);
    if (fromActions.length) return { events: fromActions, source: 'actions' };
    const fromLog = raiseEventsFromLog(logLines, seats, bigBlind);
    if (fromLog.length) return { events: fromLog, source: 'log' };
    return { events: [], source: 'fallback' };
  }

  function detectPreflopSpot(snap, bigBlind, extra) {
    const bb = Math.max(0, Number(bigBlind) || 0);
    const seats = ((snap && snap.seats) || []).filter((s) => s && !s.inactive);
    const live = seats.filter((s) => !s.folded);
    const bets = seats.map((s) => Number(s.bet) || 0);
    const maxBet = bets.length ? Math.max.apply(null, bets) : 0;
    const hero = seats.find((s) => s.isHero) || {};
    const limpers = seats.filter((s) => {
      if (s.folded || s.isHero) return false;
      const bet = Number(s.bet) || 0;
      if (bb > 0 && bet === bb && s.position !== 'BB') return true;
      return false;
    });
    const counted = collectPreflopRaises(snap, bb, extra);
    const fallback = counted.events.length ? null : fallbackRaiseLadder(seats, bb);
    let raiseCount = counted.events.length;
    if (!raiseCount && maxBet > (bb || 0)) raiseCount = fallback ? fallback.count : 0;
    const openerEvent = counted.events[0] || null;
    const lastEvent = counted.events.length ? counted.events[counted.events.length - 1] : null;
    const raisers = seats.filter((s) => (Number(s.bet) || 0) > (bb || 0) && (Number(s.bet) || 0) === maxBet && maxBet > (bb || 0));
    const opener = openerEvent
      ? (seats.find((s) => (s.id || s.name) === openerEvent.seat || s.name === openerEvent.name) || openerEvent)
      : ((fallback && fallback.opener) || null);
    const lastRaiserSeat = lastEvent
      ? (seats.find((s) => (s.id || s.name) === lastEvent.seat || s.name === lastEvent.name) || lastEvent)
      : ((fallback && fallback.last) || raisers[0] || null);
    const unopened = maxBet <= (bb || maxBet) && !limpers.length;
    const lastRaiserIsHero = !!(lastEvent ? lastEvent.isHero : (lastRaiserSeat && lastRaiserSeat.isHero));
    return {
      limpers: limpers.length,
      limperSeats: limpers,
      opener,
      openerPos: (opener && opener.position) || (openerEvent && openerEvent.position) || '',
      maxBet,
      raiseCount,
      raiseSource: counted.source,
      unopened,
      facingRaise: maxBet > (bb || 0) && (Number(hero.bet) || 0) < maxBet,
      facing3Bet: raiseCount === 2 && (Number(hero.bet) || 0) < maxBet,
      facing4Bet: raiseCount >= 3 && (Number(hero.bet) || 0) < maxBet,
      lastRaiser: lastRaiserSeat,
      lastRaiserIsHero,
      liveCount: live.length,
    };
  }

  function continueVsThreeBet(position, inPosition) {
    const pos = String(position || 'MP');
    const row = CALL_VS_3BET_BY_POS[pos] || CALL_VS_3BET_BY_POS.MP;
    return inPosition ? row.ip : row.oop;
  }

  function heroWasPreflopAggressor(spot, heroSeat) {
    if (!spot) return false;
    if (spot.lastRaiserIsHero) return true;
    const last = spot.lastRaiser;
    if (!last || !heroSeat) return false;
    if (last.isHero) return true;
    const heroKey = heroSeat.id || heroSeat.name;
    return !!(heroKey && ((last.id || last.name || last.seat) === heroKey));
  }

  function heroIsInPosition(seats, heroSeat) {
    const order = { SB: 1, BB: 2, UTG: 3, UTG1: 4, MP: 5, LJ: 6, HJ: 7, CO: 8, BTN: 9 };
    const live = (seats || []).filter((s) => s && !s.folded && !s.inactive);
    if (!live.length || !heroSeat) return false;
    let best = -1;
    live.forEach((s) => {
      const v = order[s.position] || 0;
      if (v > best) best = v;
    });
    return (order[heroSeat.position] || 0) >= best;
  }

  function tableLooksLoosePassive(softness, tags) {
    const label = softness && softness.label;
    if (label === 'JUICY' || label === 'SOFT') return true;
    const list = tags || [];
    const stations = list.filter((t) => t === 'CALLING STATION' || t === 'FISH').length;
    return list.length >= 2 && stations / list.length >= 0.5;
  }

  function mixThreeBet(code) {
    let h = 0;
    const s = String(code || '');
    for (let i = 0; i < s.length; i++) h = (h + s.charCodeAt(i) * (i + 3)) % 10;
    return h < 4;
  }

  function adviceBase(input, extra) {
    const equity = Math.max(0, Math.min(1, Number(input.equity) || 0));
    const pot = Math.max(0, Number(input.pot) || 0);
    const callAmount = Math.max(0, Number(input.callAmount) || 0);
    return Object.assign({
      equity,
      odds: potOdds(callAmount, pot),
      ev: callEV(equity, pot, callAmount),
      canCheck: extra && extra.canCheck,
      sizing: '',
      amount: 0,
    }, extra || {});
  }

  function raiseToBb(input, bbMult, reason, meta) {
    const sized = buildRaiseSizing(Object.assign({}, input, { street: 'preflop' }), 0, bbMult);
    return adviceBase(input, Object.assign({
      action: 'RAISE',
      sizing: sized.sizing,
      amount: sized.amount,
      reason,
    }, meta || {}));
  }

  function advisePreflopCharts(input) {
    const heroCards = input.heroCards || input.hero || [];
    const code = handCode(heroCards);
    const pos = input.position || 'MP';
    const seatCount = chartSeatCount(input.seatCount || input.dealt || 6);
    const bb = Math.max(0, Number(input.bigBlind) || 0);
    const stack = Math.max(0, Number(input.stack) || 0);
    const eff = Number(input.effectiveStack) > 0 ? Number(input.effectiveStack) : stack;
    const stackBb = bb > 0 ? eff / bb : 100;
    const callAmount = Math.max(0, Number(input.callAmount) || 0);
    const canCheck = !!input.canCheck || (callAmount <= 0 && pos === 'BB');
    const tag = primaryVillainTag(input);
    const loose = !!input.loosePassive || tableLooksLoosePassive(input.softness, input.villainTags);
    const noPreflop = !!input.noPreflop;
    const spotInfo = input.preflopSpot || {};
    const limpers = Number(input.limpers != null ? input.limpers : spotInfo.limpers) || 0;
    const openerPos = input.openerPos || spotInfo.openerPos || '';
    const facing3Bet = !!input.facing3Bet || !!spotInfo.facing3Bet;
    const facing4Bet = !!input.facing4Bet || !!spotInfo.facing4Bet;
    const facingRaise = !!input.facingRaise || !!spotInfo.facingRaise || ((Number(input.callAmount) || 0) > bb && bb > 0);
    const inPosition = input.inPosition != null ? !!input.inPosition : (pos === 'BTN' || pos === 'CO');
    const stationLimpers = !!input.stationLimpers || isStationTag(tag);

    if (noPreflop) {
      if (canCheck) {
        return adviceBase(input, { action: 'CHECK', canCheck: true, reason: 'No preflop raise on this table: check', spot: 'nopreflop', chart: 'no-preflop' });
      }
      const odds = potOdds(input.callAmount, input.pot);
      const eq = Number(input.equity) || 0;
      if (eq + 0.02 >= odds || rangeHas('22+,A2s+,K9s+,QTs+,JTs,ATo+,KJo+', code)) {
        return adviceBase(input, { action: 'CALL', canCheck: false, reason: 'No preflop raise on this table: call ' + code, spot: 'nopreflop', chart: 'no-preflop' });
      }
      return adviceBase(input, { action: 'FOLD', canCheck: false, reason: 'No preflop raise on this table: fold ' + code, spot: 'nopreflop', chart: 'no-preflop' });
    }

    if (stackBb > 0 && stackBb <= 20) {
      const pf = pushFoldAdvice({
        heroCards,
        position: pos,
        seatCount,
        stackBb,
        facingShove: !!input.facingAllIn || (facingRaise && (Number(input.callAmount) || 0) >= stack * 0.7),
        canCheck,
      });
      if (pf.action === 'RAISE') {
        return raiseToBb(input, Math.max(2, Math.round(stackBb * 10) / 10), pf.reason, { spot: 'push', chart: pf.chart });
      }
      return adviceBase(input, { action: pf.action, canCheck, reason: pf.reason, spot: 'push', chart: pf.chart });
    }

    if (facing4Bet) {
      if (rangeHas(FIVEBET_RANGE, code)) {
        return raiseToBb(input, Math.max(22, Math.round(((Number(input.callAmount) || 0) / (bb || 1)) * 2.2)), '5-bet: ' + code + ' vs 4-bet', { spot: '4bet', chart: 'fivebet' });
      }
      if (rangeHas(CALL_VS_4BET, code)) {
        return adviceBase(input, { action: 'CALL', canCheck: false, reason: 'Call 4-bet: ' + code, spot: '4bet', chart: 'call-4bet' });
      }
      return adviceBase(input, { action: canCheck ? 'CHECK' : 'FOLD', canCheck, reason: 'Fold vs 4-bet: ' + code, spot: '4bet', chart: 'fold-4bet' });
    }

    if (facing3Bet) {
      const lateBluff = pos === 'BTN' || pos === 'CO' || pos === 'HJ' || pos === 'SB' || pos === 'BB';
      if (rangeHas(FOURBET_VALUE, code) || (!loose && lateBluff && rangeHas(FOURBET_BLUFF, code))) {
        return raiseToBb(input, Math.max(18, Math.round(((Number(input.callAmount) || 0) / (bb || 1)) * 2.3)), '4-bet: ' + code + ' vs 3-bet', { spot: '4bet', chart: 'fourbet' });
      }
      if (rangeHas(continueVsThreeBet(pos, inPosition), code)) {
        return adviceBase(input, { action: 'CALL', canCheck: false, reason: 'Call 3-bet: ' + code, spot: '3bet', chart: 'call-3bet-' + pos + (inPosition ? '-ip' : '-oop') });
      }
      return adviceBase(input, { action: 'FOLD', canCheck: false, reason: 'Fold vs 3-bet: ' + code + ' as opener', spot: '3bet', chart: 'fold-3bet' });
    }

    if (facingRaise) {
      const three = threeBetRange(pos, openerPos || 'CO', loose);
      const vsLate = openerBucket(openerPos || 'BTN') === 'late';
      if (rangeHas(three, code)) {
        const size = inPosition ? 3 : 3.5;
        const openBb = bb > 0 ? (Number(input.callAmount) || 0) / bb + ((Number(input.heroBet) || 0) / bb) : 3;
        const mult = Math.max(7, Math.round((openBb * size) * 10) / 10);
        return raiseToBb(input, mult, '3-bet: ' + code + ' vs ' + (openerPos || 'open') + ' open', { spot: '3bet', chart: '3bet-' + pos + '-vs-' + (openerPos || 'open') });
      }
      if (pos === 'BB') {
        const defend = vsLate || !openerPos ? BB_CALL_VS_LATE : BB_CALL_VS_EARLY;
        if (rangeHas(defend, code)) {
          if (!loose && vsLate && rangeHas(THREEBET_BLUFF, code) && mixThreeBet(code)) {
            return raiseToBb(input, 9, '3-bet: ' + code + ' vs ' + (openerPos || 'late') + ' open', { spot: '3bet', chart: 'bb-defend-3bet' });
          }
          return adviceBase(input, { action: 'CALL', canCheck: false, reason: 'BB defend: call ' + code + ' vs ' + (openerPos || 'open'), spot: 'defend', chart: 'bb-defend' });
        }
      }
      if (pos === 'SB') {
        if (rangeHas(SB_CALL_VS_LATE, code) && vsLate) {
          return adviceBase(input, { action: 'CALL', canCheck: false, reason: 'SB call: ' + code + ' vs ' + (openerPos || 'late'), spot: 'defend', chart: 'sb-defend' });
        }
        return adviceBase(input, { action: 'FOLD', canCheck: false, reason: 'SB fold: ' + code + ' vs raise', spot: 'defend', chart: 'sb-fold' });
      }
      const callRange = openerBucket(openerPos) === 'early' ? 'TT-77,AQs,AJs,KQs,QJs,JTs' : '99-22,AJs,ATs,KQs,KJs,QJs,JTs,T9s,98s,AQo,AJo,KQo';
      if (rangeHas(callRange, code)) {
        return adviceBase(input, { action: 'CALL', canCheck: false, reason: 'Call open: ' + code + ' vs ' + (openerPos || 'raise'), spot: 'defend', chart: 'call-open' });
      }
      return adviceBase(input, { action: 'FOLD', canCheck: false, reason: 'Fold vs raise: ' + code, spot: 'defend', chart: 'fold-vs-raise' });
    }

    if (limpers > 0) {
      const isoRange = stationLimpers || loose ? ISO_WIDE : ISO_BASE;
      const oop = pos === 'SB' || pos === 'BB' || pos === 'UTG' || pos === 'UTG1' || pos === 'MP';
      if (pos === 'BB' && canCheck && !rangeHas(isoRange, code)) {
        return adviceBase(input, { action: 'CHECK', canCheck: true, reason: 'Check BB vs limpers: ' + code, spot: 'iso', chart: 'bb-check-limp' });
      }
      if (rangeHas(isoRange, code) || (pos === 'BB' && rangeHas(ISO_BASE, code))) {
        const size = isolateSizeBb(limpers, !oop && inPosition);
        return raiseToBb(input, size, 'Isolate ' + limpers + ' limper' + (limpers === 1 ? '' : 's') + ': raise to ' + size + 'bb', { spot: 'iso', chart: stationLimpers ? 'iso-wide' : 'iso' });
      }
      if (inPosition && pos !== 'SB' && pos !== 'BB' && rangeHas(OVERLIMP_RANGE, code)) {
        return adviceBase(input, { action: 'CALL', canCheck: false, reason: 'Overlimp in position: ' + code, spot: 'iso', chart: 'overlimp' });
      }
      if (canCheck) {
        return adviceBase(input, { action: 'CHECK', canCheck: true, reason: 'Check vs limpers: ' + code, spot: 'iso', chart: 'limp-check' });
      }
      return adviceBase(input, { action: 'FOLD', canCheck: false, reason: 'Fold vs limpers: ' + code, spot: 'iso', chart: 'iso-fold' });
    }

    let open = openRangeFor(seatCount, pos);
    if (loose) open = tightenOpenRange(open);
    if (pos === 'BB' && canCheck) {
      return adviceBase(input, { action: 'CHECK', canCheck: true, reason: 'Check BB: ' + code, spot: 'open', chart: 'bb-check' });
    }
    if (rangeHas(open, code)) {
      const steal = tag === 'NIT' && (pos === 'BTN' || pos === 'CO' || pos === 'SB');
      const reason = steal
        ? ('Open ' + code + ' from ' + pos + ' · vs NIT · steal spot')
        : ('Open ' + code + ' from ' + pos);
      return raiseToBb(input, pos === 'SB' ? 3 : 2.5, reason, { spot: 'open', chart: 'open-' + seatCount + '-' + pos });
    }
    if (canCheck) {
      return adviceBase(input, { action: 'CHECK', canCheck: true, reason: 'Check: ' + code + ' not in open range', spot: 'open', chart: 'open-' + seatCount + '-' + pos });
    }
    return adviceBase(input, { action: 'FOLD', canCheck: false, reason: 'Fold ' + code + ' from ' + pos + ': outside open range', spot: 'open', chart: 'open-' + seatCount + '-' + pos });
  }

  function postflopRaise(input, fraction, reason, meta) {
    const sized = buildRaiseSizing(Object.assign({}, input, { street: input.street || 'flop' }), fraction, 0);
    return adviceBase(input, Object.assign({
      action: 'RAISE',
      sizing: sized.sizing,
      amount: sized.amount,
      reason,
    }, meta || {}));
  }

  function advisePostflopEngine(input) {
    const equity = Math.max(0, Math.min(1, Number(input.equity) || 0));
    const pot = Math.max(0, Number(input.pot) || 0);
    const callAmount = Math.max(0, Number(input.callAmount) || 0);
    let canCheck;
    if (input.facingAllIn) canCheck = false;
    else if (input.canCheck === false) canCheck = false;
    else canCheck = !!input.canCheck || callAmount <= 0;
    const street = input.street || 'flop';
    const made = input.handCategory || 0;
    const desc = input.handDesc || '';
    const tag = primaryVillainTag(input);
    const danger = input.boardDanger || { score: 0, flags: [], warning: '' };
    const dangerScore = Number(danger.score) || 0;
    const cleanOuts = Number(input.cleanOuts) || 0;
    const sprVal = Number(input.spr);
    const texture = classifyBoardTexture(input.boardCards || input.board || []);
    const opponents = Math.max(1, Number(input.opponents) || 1);
    const ip = !!input.inPosition;
    const station = isStationTag(tag);
    const nit = tag === 'NIT';
    const aggro = isAggroTag(tag);
    const multiway = opponents >= 2;
    const topPair = /Top Pair/i.test(desc);
    const tptk = topPair && /(A kicker|K kicker)/i.test(desc);
    const onePair = made === 1;
    const strongDraw = cleanOuts >= 8;
    const valueHand = made >= 2 || tptk || (station && onePair && equity >= 0.54) || (topPair && equity >= 0.62);
    const sprInfo = sprPlan({ spr: sprVal, handCategory: made, handDesc: desc, cleanOuts });
    const plan = cbetPlan({ texture, inPosition: ip, opponents, station, nit, value: valueHand, board: input.boardCards });
    const tier = pickSizeTier({ texture, spr: sprVal, station, nuts: made >= 6 || equity >= 0.86, value: valueHand });
    const metaBase = { spot: input.heroIsAggressor ? 'cbet' : 'postflop', chart: 'postflop', texture: texture.texture, spr: sprVal };

    function finish(payload) {
      payload.texture = texture.texture;
      payload.spr = sprVal;
      if (!payload.spot) payload.spot = metaBase.spot;
      if (!payload.chart) payload.chart = metaBase.chart;
      return payload;
    }

    if (dangerScore >= 2 && street !== 'preflop' && made < 5 && made <= 2 && canCheck && (topPair || made <= 1)) {
      return finish(adviceBase(input, {
        action: 'CHECK',
        canCheck: true,
        reason: 'Eq ' + Math.round(equity * 100) + '% · ' + (danger.warning || 'Board danger') + ' · slow down with ' + (desc || 'vulnerable hand'),
        spot: 'postflop',
      }));
    }

    if (canCheck) {
      if (sprInfo.band === 'low' && sprInfo.commit) {
        return finish(postflopRaise(input, 1, sprInfo.reason, { spot: input.heroIsAggressor ? 'cbet' : 'postflop' }));
      }
      if (station && made < 1 && !valueHand) {
        return finish(adviceBase(input, { action: 'CHECK', canCheck: true, reason: 'Eq ' + Math.round(equity * 100) + '% · Check vs station, no bluff', spot: 'cbet' }));
      }
      if (multiway && made < 2 && !(station && onePair)) {
        if (strongDraw && ip && !station) {
          return finish(postflopRaise(input, 0.66, 'Semi-bluff: strong draw in position', { spot: 'cbet' }));
        }
        if (made >= 2 || (topPair && tptk && equity >= 0.62)) {
          return finish(postflopRaise(input, Math.max(0.66, tier.fraction), 'Value bet: multiway ' + (desc || 'strong hand'), { spot: 'cbet' }));
        }
        return finish(adviceBase(input, { action: 'CHECK', canCheck: true, reason: 'Check multiway: ' + (desc || 'medium hand'), spot: 'cbet' }));
      }
      if (sprInfo.potControl && onePair && !station && !tptk) {
        return finish(adviceBase(input, { action: 'CHECK', canCheck: true, reason: sprInfo.reason || 'Pot control with one pair', spot: 'potcontrol' }));
      }
      if (valueHand || made >= 3 || equity >= 0.70) {
        let frac = station ? 0.85 : (texture.dry ? 0.33 : texture.wet ? 0.7 : tier.fraction);
        if (station) frac = Math.max(frac, 0.85);
        const why = station
          ? ('Eq ' + Math.round(equity * 100) + '% · Free check available, value ' + (desc || 'strong hand') + ' · ' + exploitNote(tag, 'thin value ' + Math.round(frac * 100) + '% pot'))
          : ((input.heroIsAggressor && texture.dry ? 'Small c-bet: ' : input.heroIsAggressor && texture.wet ? 'Bigger bet: ' : 'Bet: ') + texture.label + (desc ? ' · ' + desc : ''));
        return finish(postflopRaise(input, frac, why, { spot: input.heroIsAggressor ? 'cbet' : 'postflop' }));
      }
      if (!station && !multiway && strongDraw && (ip || nit) && street !== 'river') {
        return finish(postflopRaise(input, texture.wet ? 0.66 : 0.5, 'Semi-bluff: strong draw heads-up', { spot: input.heroIsAggressor ? 'cbet' : 'postflop' }));
      }
      if (nit && !station && equity >= 0.28 && (input.heroIsAggressor || ip)) {
        return finish(postflopRaise(input, 0.33, exploitNote('NIT', input.heroIsAggressor ? 'c-bet dry board' : 'stab dry board'), { spot: input.heroIsAggressor ? 'cbet' : 'postflop' }));
      }
      if (input.heroIsAggressor && !station && !multiway && plan.freq >= 0.55 && (texture.dry || ip) && equity >= 0.30) {
        const why = (texture.dry ? 'Small c-bet: ' : 'C-bet: ') + texture.label;
        return finish(postflopRaise(input, plan.fraction, why, { spot: 'cbet' }));
      }
      return finish(adviceBase(input, {
        action: 'CHECK',
        canCheck: true,
        reason: 'Eq ' + Math.round(equity * 100) + '% · Check is free' + (desc ? ' · ' + desc : ''),
        spot: 'postflop',
      }));
    }

    const odds = potOdds(callAmount, pot);
    const mdf = mdfDefend({
      pot,
      bet: callAmount,
      tag,
      afq: input.villainAfq,
      foldToBet: input.villainFoldToBet,
      bluffShowdowns: input.bluffShowdowns,
      valueShowdowns: input.valueShowdowns,
    });
    const bonus = impliedOddsBonus(input, street);
    const adjEquity = Math.max(0, Math.min(1, equity + bonus));

    if (input.facingAllIn && made <= 1 && equity < 0.42) {
      return finish(adviceBase(input, {
        action: 'FOLD',
        canCheck: false,
        reason: 'Eq ' + Math.round(equity * 100) + '% < Pot Odds ' + Math.round(odds * 100) + '% · -EV call' + (desc ? ' · ' + desc : ''),
        spot: 'postflop',
      }));
    }

    if (sprInfo.band === 'low' && sprInfo.commit && (tptk || made >= 2 || topPair)) {
      if (equity >= 0.5 || made >= 2) {
        return finish(postflopRaise(input, 1, sprInfo.reason, { spot: 'postflop' }));
      }
      return finish(adviceBase(input, { action: 'CALL', canCheck: false, reason: sprInfo.reason, spot: 'postflop' }));
    }

    if (made >= 6 || equity >= 0.82) {
      return finish(postflopRaise(input, Math.max(0.66, tier.fraction), 'Eq ' + Math.round(equity * 100) + '% > Pot Odds ' + Math.round(odds * 100) + '% · ' + (desc || 'Value raise'), { spot: 'postflop' }));
    }

    if (station && onePair && equity >= 0.56) {
      return finish(postflopRaise(input, 0.85, 'Eq ' + Math.round(equity * 100) + '% > Pot Odds ' + Math.round(odds * 100) + '% · ' + (desc || 'Value raise') + ' · ' + exploitNote(tag, 'thin value 85% pot'), { spot: 'postflop' }));
    }

    if (nit && street !== 'preflop' && pot > 0 && callAmount / pot >= 0.55 && made <= 1) {
      return finish(adviceBase(input, {
        action: 'FOLD',
        canCheck: false,
        reason: 'Eq ' + Math.round(equity * 100) + '% · Pot Odds ' + Math.round(odds * 100) + '% · ' + exploitNote('NIT', 'tight vs big aggression') + (desc ? ' · ' + desc : ''),
        spot: 'postflop',
      }));
    }

    if (aggro && onePair && pot > 0 && callAmount / pot <= 0.50) {
      return finish(adviceBase(input, {
        action: 'CALL',
        canCheck: false,
        reason: 'Eq ' + Math.round(equity * 100) + '% · Pot Odds ' + Math.round(odds * 100) + '% · ' + exploitNote(tag, 'call down / trap'),
        spot: 'postflop',
      }));
    }

    if (strongDraw && bonus > 0 && adjEquity + 1e-9 >= odds) {
      return finish(adviceBase(input, {
        action: 'CALL',
        canCheck: false,
        reason: 'Eq ' + Math.round(equity * 100) + '% · Pot Odds ' + Math.round(odds * 100) + '% · implied odds call' + (desc ? ' · ' + desc : ''),
        spot: 'postflop',
      }));
    }

    const need = Math.max(odds, 1 - mdf.defend);
    if (adjEquity + 1e-9 >= odds && (equity >= need - 0.08 || made >= 2 || topPair || strongDraw)) {
      if ((made >= 2 || tptk) && equity >= 0.63 && dangerScore < 2) {
        const frac = station ? 0.85 : tier.fraction;
        return finish(postflopRaise(input, frac, 'Eq ' + Math.round(equity * 100) + '% > Pot Odds ' + Math.round(odds * 100) + '% · ' + (desc || 'Value raise'), { spot: 'postflop' }));
      }
      return finish(adviceBase(input, {
        action: 'CALL',
        canCheck: false,
        reason: 'Eq ' + Math.round(equity * 100) + '% > Pot Odds ' + Math.round(odds * 100) + '% · +EV call' + (desc ? ' · ' + desc : ''),
        spot: 'postflop',
      }));
    }

    if (bonus > 0 && adjEquity + 1e-9 >= odds) {
      return finish(adviceBase(input, {
        action: 'CALL',
        canCheck: false,
        reason: 'Eq ' + Math.round(equity * 100) + '% · Pot Odds ' + Math.round(odds * 100) + '% · implied odds call' + (desc ? ' · ' + desc : ''),
        spot: 'postflop',
      }));
    }

    return finish(adviceBase(input, {
      action: 'FOLD',
      canCheck: false,
      reason: 'Eq ' + Math.round(equity * 100) + '% < Pot Odds ' + Math.round(odds * 100) + '% · -EV call' + (desc ? ' · ' + desc : ''),
      spot: 'postflop',
    }));
  }


  function adviseActionLegacy(input) {
    const equity = Math.max(0, Math.min(1, Number(input.equity) || 0));
    const pot = Math.max(0, Number(input.pot) || 0);
    const callAmount = Math.max(0, Number(input.callAmount) || 0);
    let canCheck;
    if (input.facingAllIn) canCheck = false;
    else if (input.canCheck === false) canCheck = false;
    else canCheck = !!input.canCheck || callAmount <= 0;
    const street = input.street || (input.boardLength >= 5 ? 'river' : input.boardLength === 4 ? 'turn' : input.boardLength === 3 ? 'flop' : 'preflop');
    const mode = input.mode || 'balanced';
    const made = input.handCategory || 0;
    const tier = input.tier || '';
    const odds = potOdds(callAmount, pot);
    const ev = callEV(equity, pot, callAmount);
    let raiseEdge = mode === 'tight' ? 0.68 : mode === 'aggressive' ? 0.58 : 0.63;
    let callPad = mode === 'tight' ? 0.04 : mode === 'aggressive' ? -0.02 : 0.01;
    const desc = input.handDesc || '';
    const tag = primaryVillainTag(input);
    const danger = input.boardDanger || { score: 0, flags: [], warning: '' };
    const dangerScore = Number(danger.score) || 0;
    const cleanOuts = Number(input.cleanOuts) || 0;
    const sprVal = Number(input.spr);
    const bonus = impliedOddsBonus(input, street);
    const adjEquity = Math.max(0, Math.min(1, equity + bonus));
    const late = input.position === 'BTN' || input.position === 'CO' || input.position === 'SB';
    const unopened = !!input.unopened || (street === 'preflop' && (canCheck || callAmount <= (Number(input.bigBlind) || 0)));
    const bigBet = pot > 0 && callAmount / pot >= 0.55;
    const smallMedBet = pot > 0 && callAmount / pot <= 0.50;
    const topOrSecond = made === 1 && /Top Pair|Middle Pair|Pocket Pair/i.test(desc);
    let valueFrac = 0.65;
    let bbMult = 3;
    let exploit = '';

    if (isStationTag(tag)) {
      raiseEdge -= 0.05;
      valueFrac = 0.85;
      exploit = 'thin value';
    } else if (tag === 'NIT') {
      callPad += 0.03;
    } else if (isAggroTag(tag)) {
      callPad -= 0.05;
      raiseEdge += 0.03;
    }

    function raisePayload(reason, frac, mult) {
      const sized = buildRaiseSizing(Object.assign({}, input, { street }), frac, mult);
      return {
        action: 'RAISE',
        sizing: sized.sizing,
        amount: sized.amount,
        equity, odds, ev, canCheck,
        reason,
      };
    }

    function dialBackDanger(action) {
      if (dangerScore < 2 || street === 'preflop' || made >= 5) return action;
      if (made <= 2 && action === 'RAISE') return canCheck ? 'CHECK' : 'CALL';
      return action;
    }

    if (canCheck) {
      let strongMade = made >= 3 || (made >= 2 && equity >= raiseEdge) || equity >= raiseEdge + 0.08;
      if (isStationTag(tag) && made >= 1 && equity >= 0.54) strongMade = true;
      let preRaise = street === 'preflop' && (tier === 'Premium' || tier === 'Strong' || (tier === 'Playable' && (input.position === 'BTN' || input.position === 'CO')));
      const nitSteal = tag === 'NIT' && street === 'preflop' && unopened && late && tier !== 'Trash';
      const nitSemi = tag === 'NIT' && street !== 'preflop' && cleanOuts >= 8 && equity >= 0.32;
      if (isStationTag(tag) && made < 1 && equity < 0.50) {
        strongMade = false;
        preRaise = street === 'preflop' && (tier === 'Premium' || tier === 'Strong');
      }
      if (strongMade || preRaise || nitSteal || nitSemi) {
        let action = dialBackDanger('RAISE');
        if (action !== 'RAISE') {
          return {
            action,
            sizing: '',
            equity, odds, ev, canCheck: true,
            reason: 'Eq ' + Math.round(equity * 100) + '% · ' + (danger.warning || 'Board danger') + ' · slow down with ' + (desc || 'vulnerable hand'),
          };
        }
        if (nitSteal) exploit = 'steal spot';
        else if (nitSemi) exploit = 'fold-equity semi-bluff';
        else if (isStationTag(tag)) exploit = 'thin value ' + Math.round(valueFrac * 100) + '% pot';
        const reason = 'Eq ' + Math.round(equity * 100) + '% · Free check available, value ' + (desc || 'strong hand')
          + (exploit ? ' · ' + exploitNote(tag, exploit) : '');
        return raisePayload(reason, street === 'preflop' ? 0 : valueFrac, bbMult);
      }
      return {
        action: 'CHECK',
        sizing: '',
        equity, odds, ev, canCheck: true,
        reason: 'Eq ' + Math.round(equity * 100) + '% · Check is free' + (desc ? ' · ' + desc : ''),
      };
    }

    if (tag === 'NIT' && street === 'preflop' && unopened && late && tier !== 'Trash' && tier !== '') {
      const sized = buildRaiseSizing(Object.assign({}, input, { street, canCheck: false }), 0, 2.5);
      return {
        action: 'RAISE',
        sizing: sized.sizing,
        amount: sized.amount,
        equity, odds, ev, canCheck: false,
        reason: 'Eq ' + Math.round(equity * 100) + '% · ' + exploitNote('NIT', 'steal spot'),
      };
    }

    let continueEq = adjEquity;
    if (isAggroTag(tag) && topOrSecond && smallMedBet) continueEq = Math.max(continueEq, odds + 0.01);
    if (tag === 'NIT' && street !== 'preflop' && bigBet && made <= 1) continueEq -= 0.08;

    if (continueEq + 1e-9 >= odds + callPad) {
      const nuts = made >= 6 || equity >= 0.82;
      let value = equity >= raiseEdge && (made >= 2 || street === 'preflop');
      if (isStationTag(tag) && made >= 1 && equity >= 0.56) value = true;
      if (isAggroTag(tag) && made >= 1 && made < 3 && equity < 0.78) value = false;
      if (tag === 'NIT' && street !== 'preflop' && cleanOuts >= 8 && equity >= 0.34) value = true;
      if (isStationTag(tag) && made < 1 && cleanOuts < 8) value = false;
      if (nuts || value) {
        let action = dialBackDanger('RAISE');
        if (action !== 'RAISE') {
          return {
            action: 'CALL',
            sizing: '',
            equity, odds, ev, canCheck: false,
            reason: 'Eq ' + Math.round(equity * 100) + '% > Pot Odds ' + Math.round(odds * 100) + '% · ' + (danger.warning || 'Board danger') + ' · cautious call',
          };
        }
        if (isStationTag(tag)) exploit = 'thin value ' + Math.round(valueFrac * 100) + '% pot';
        else if (tag === 'NIT' && cleanOuts >= 8) exploit = 'fold-equity semi-bluff';
        const reason = 'Eq ' + Math.round(equity * 100) + '% > Pot Odds ' + Math.round(odds * 100) + '% · ' + (desc || 'Value raise')
          + (exploit ? ' · ' + exploitNote(tag, exploit) : '');
        return raisePayload(reason, valueFrac, bbMult);
      }
      const implied = bonus > 0 ? ' · implied odds' : '';
      const trap = isAggroTag(tag) && topOrSecond ? ' · ' + exploitNote(tag, 'call down / trap') : '';
      const eqLabel = bonus > 0
        ? ('Eq ' + Math.round(equity * 100) + '% + implied odds')
        : ('Eq ' + Math.round(equity * 100) + '% > Pot Odds ' + Math.round(odds * 100) + '%');
      return {
        action: 'CALL',
        sizing: '',
        equity, odds, ev, canCheck: false,
        reason: eqLabel + ' · +EV call' + (desc ? ' · ' + desc : '') + implied + trap,
      };
    }

    if (isAggroTag(tag) && topOrSecond && smallMedBet) {
      return {
        action: 'CALL',
        sizing: '',
        equity, odds, ev, canCheck: false,
        reason: 'Eq ' + Math.round(equity * 100) + '% · Pot Odds ' + Math.round(odds * 100) + '% · ' + exploitNote(tag, 'avoid folding decent pair'),
      };
    }

    if (bonus > 0 && adjEquity + 1e-9 >= odds + callPad) {
      return {
        action: 'CALL',
        sizing: '',
        equity, odds, ev, canCheck: false,
        reason: 'Eq ' + Math.round(equity * 100) + '% · Pot Odds ' + Math.round(odds * 100) + '% · implied odds call' + (desc ? ' · ' + desc : ''),
      };
    }

    const nitFold = tag === 'NIT' && street !== 'preflop' && bigBet;
    return {
      action: 'FOLD',
      sizing: '',
      equity, odds, ev, canCheck: false,
      reason: nitFold
        ? ('Eq ' + Math.round(equity * 100) + '% · Pot Odds ' + Math.round(odds * 100) + '% · ' + exploitNote('NIT', 'tight vs big aggression') + (desc ? ' · ' + desc : ''))
        : ('Eq ' + Math.round(equity * 100) + '% < Pot Odds ' + Math.round(odds * 100) + '% · -EV call' + (desc ? ' · ' + desc : '')),
    };
  }

  function adviseAction(input) {
    const street = input.street || (input.boardLength >= 5 ? 'river' : input.boardLength === 4 ? 'turn' : input.boardLength === 3 ? 'flop' : 'preflop');
    const heroCards = input.heroCards || input.hero || [];
    const hasHero = Array.isArray(heroCards) ? heroCards.length >= 2 : false;
    if (street === 'preflop' && hasHero && input.position) {
      return advisePreflopCharts(Object.assign({}, input, { street, heroCards }));
    }
    if (street !== 'preflop') {
      return advisePostflopEngine(Object.assign({}, input, { street }));
    }
    return adviseActionLegacy(input);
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
      userId: null,
      showdowns: [],
      tells: emptyTellStore(),
    };
  }

  function emptyTellStore() {
    return {
      timing: { n: 0, sumMs: 0, fast: 0, tank: 0, by: {} },
      sizing: { n: 0, show: 0, smallN: 0, smallWeak: 0, smallShow: 0, overN: 0, overNuts: 0, overShow: 0, byStreet: {} },
      tilt: { handsLeft: 0, weight: 0, reason: '', lostAtHand: 0 },
      hand: { bets: [], lastStack: null, startStack: null, vpip: false, pfr: false, timedMs: [] },
    };
  }

  function ensureTells(player) {
    if (!player) return emptyTellStore();
    if (!player.tells || typeof player.tells !== 'object') player.tells = emptyTellStore();
    if (!player.tells.timing) player.tells.timing = emptyTellStore().timing;
    if (!player.tells.timing.by) player.tells.timing.by = {};
    if (!player.tells.sizing) player.tells.sizing = emptyTellStore().sizing;
    if (!player.tells.sizing.byStreet) player.tells.sizing.byStreet = {};
    if (player.tells.sizing.smallShow == null) player.tells.sizing.smallShow = 0;
    if (player.tells.sizing.overShow == null) player.tells.sizing.overShow = 0;
    if (!player.tells.tilt) player.tells.tilt = emptyTellStore().tilt;
    if (!player.tells.hand) player.tells.hand = emptyTellStore().hand;
    if (!player.tells.hand.bets) player.tells.hand.bets = [];
    if (!player.tells.hand.timedMs) player.tells.hand.timedMs = [];
    return player.tells;
  }

  function timingBucketKey(street, action) {
    return String(street || 'preflop') + ':' + String(action || 'act');
  }

  function classifyTempo(ms) {
    const n = Math.max(0, Number(ms) || 0);
    if (n > 0 && n <= TIMING_FAST_MS) return 'fast';
    if (n >= TIMING_TANK_MS) return 'tank';
    return 'mid';
  }

  function recordPlayerTiming(player, street, action, ms) {
    if (!player) return false;
    const elapsed = Math.max(0, Math.round(Number(ms) || 0));
    if (!elapsed || elapsed > 120000) return false;
    const act = String(action || '');
    if (!act || act === 'post') return false;
    const tells = ensureTells(player);
    const key = timingBucketKey(street, act);
    if (!tells.timing.by[key]) tells.timing.by[key] = { n: 0, sumMs: 0, fast: 0, tank: 0 };
    const bucket = tells.timing.by[key];
    const tempo = classifyTempo(elapsed);
    tells.timing.n += 1;
    tells.timing.sumMs += elapsed;
    bucket.n += 1;
    bucket.sumMs += elapsed;
    if (tempo === 'fast') {
      tells.timing.fast += 1;
      bucket.fast += 1;
    } else if (tempo === 'tank') {
      tells.timing.tank += 1;
      bucket.tank += 1;
    }
    tells.hand.timedMs.push(elapsed);
    if (tells.hand.timedMs.length > 12) tells.hand.timedMs.shift();
    return true;
  }

  function timingTellRead(player) {
    const tells = player && player.tells ? ensureTells(player) : emptyTellStore();
    const n = tells.timing.n || 0;
    const tags = [];
    if (n < TIMING_SAMPLE_MIN) return { ready: false, n, tags, weight: 0, widthDelta: 0 };
    const callFast = ['preflop:call', 'flop:call', 'turn:call', 'river:call']
      .reduce((sum, key) => sum + ((tells.timing.by[key] && tells.timing.by[key].fast) || 0), 0);
    const callN = ['preflop:call', 'flop:call', 'turn:call', 'river:call']
      .reduce((sum, key) => sum + ((tells.timing.by[key] && tells.timing.by[key].n) || 0), 0);
    const betTank = ['flop:bet', 'turn:bet', 'river:bet', 'flop:raise', 'turn:raise', 'river:raise', 'preflop:raise']
      .reduce((sum, key) => sum + ((tells.timing.by[key] && tells.timing.by[key].tank) || 0), 0);
    const betN = ['flop:bet', 'turn:bet', 'river:bet', 'flop:raise', 'turn:raise', 'river:raise', 'preflop:raise']
      .reduce((sum, key) => sum + ((tells.timing.by[key] && tells.timing.by[key].n) || 0), 0);
    const checkFast = ['flop:check', 'turn:check', 'river:check']
      .reduce((sum, key) => sum + ((tells.timing.by[key] && tells.timing.by[key].fast) || 0), 0);
    const checkN = ['flop:check', 'turn:check', 'river:check']
      .reduce((sum, key) => sum + ((tells.timing.by[key] && tells.timing.by[key].n) || 0), 0);
    let widthDelta = 0;
    if (callN >= 6 && callFast / callN >= 0.55) {
      tags.push('Snap-calls light');
      widthDelta += 0.03;
    }
    if (betN >= 5 && betTank / betN >= 0.45) {
      tags.push('Tanks then bets = strong');
      widthDelta -= 0.03;
    }
    if (checkN >= 5 && checkFast / checkN >= 0.6) {
      tags.push('Fast checks = weak');
      widthDelta += 0.02;
    }
    const weight = Math.min(TELL_WEIGHT_CAP, 0.02 + (n - TIMING_SAMPLE_MIN) * 0.002);
    widthDelta = Math.max(-TELL_WEIGHT_CAP, Math.min(TELL_WEIGHT_CAP, widthDelta));
    return { ready: true, n, tags, weight, widthDelta };
  }

  function betFraction(amount, pot) {
    const a = Math.max(0, Number(amount) || 0);
    const p = Math.max(0, Number(pot) || 0);
    if (a <= 0) return 0;
    if (p <= 0) return a > 0 ? 1 : 0;
    return a / p;
  }

  function recordPlayerBetSize(player, street, amount, pot) {
    if (!player) return 0;
    const frac = betFraction(amount, pot);
    if (frac <= 0) return 0;
    const tells = ensureTells(player);
    const st = street || 'flop';
    if (!tells.sizing.byStreet[st]) tells.sizing.byStreet[st] = { n: 0, sumFrac: 0, small: 0, over: 0 };
    const bucket = tells.sizing.byStreet[st];
    tells.sizing.n += 1;
    bucket.n += 1;
    bucket.sumFrac += frac;
    if (frac <= 0.4) {
      bucket.small += 1;
      tells.sizing.smallN += 1;
    }
    if (frac >= 1.05) {
      bucket.over += 1;
      tells.sizing.overN += 1;
    }
    tells.hand.bets.push({ street: st, frac, amount: Number(amount) || 0, pot: Number(pot) || 0 });
    if (tells.hand.bets.length > 8) tells.hand.bets.shift();
    return frac;
  }

  function handStrengthBand(cards, board) {
    const hole = normalizeCards(cards);
    const boardCards = normalizeCards(board);
    if (hole.length < 2 || boardCards.length < 3) return 'unknown';
    const made = evaluateHand(hole.concat(boardCards));
    if (made.category >= 6) return 'nuts';
    if (made.category >= 3) return 'strong';
    if (made.category >= 1) return 'medium';
    return 'weak';
  }

  function correlateBetSizeShowdown(player, cards, board) {
    if (!player) return false;
    const tells = ensureTells(player);
    const band = handStrengthBand(cards, board);
    if (band === 'unknown' || !tells.hand.bets.length) return false;
    tells.sizing.show += 1;
    tells.hand.bets.forEach((bet) => {
      if (bet.frac <= 0.4) {
        tells.sizing.smallShow += 1;
        if (band === 'weak' || band === 'medium') tells.sizing.smallWeak += 1;
      }
      if (bet.frac >= 1.05) {
        tells.sizing.overShow += 1;
        if (band === 'nuts' || band === 'strong') tells.sizing.overNuts += 1;
      }
    });
    return true;
  }

  function sizingTellRead(player) {
    const tells = player && player.tells ? ensureTells(player) : emptyTellStore();
    const tags = [];
    let widthDelta = 0;
    if ((tells.sizing.show || 0) < SIZING_SAMPLE_MIN) {
      return { ready: false, n: tells.sizing.show || 0, tags, weight: 0, widthDelta: 0 };
    }
    if (tells.sizing.smallShow >= 4 && tells.sizing.smallWeak / Math.max(1, tells.sizing.smallShow) >= 0.6) {
      tags.push('Small bets = weak');
      widthDelta += 0.025;
    }
    if (tells.sizing.overShow >= 3 && tells.sizing.overNuts / Math.max(1, tells.sizing.overShow) >= 0.6) {
      tags.push('Overbets = nuts');
      widthDelta -= 0.03;
    }
    const weight = Math.min(TELL_WEIGHT_CAP, 0.02 + ((tells.sizing.show || 0) - SIZING_SAMPLE_MIN) * 0.003);
    widthDelta = Math.max(-TELL_WEIGHT_CAP, Math.min(TELL_WEIGHT_CAP, widthDelta));
    return { ready: true, n: tells.sizing.show || 0, tags, weight, widthDelta };
  }

  function noteBigLostPot(player, lost, pot, buyIn) {
    if (!player) return false;
    const loss = Math.max(0, Number(lost) || 0);
    const potSize = Math.max(0, Number(pot) || 0);
    const buy = Math.max(0, Number(buyIn) || 0);
    const big = loss >= Math.max(potSize * 0.6, buy * 0.25, 1) && (potSize <= 0 || loss >= potSize * 0.45);
    if (!big) return false;
    const tells = ensureTells(player);
    tells.tilt.handsLeft = TILT_WINDOW_HANDS;
    tells.tilt.weight = 1;
    tells.tilt.reason = 'big pot';
    tells.tilt.lostAtHand = player.hands || 0;
    return true;
  }

  function noteTiltSignals(player, signals) {
    if (!player) return false;
    const tells = ensureTells(player);
    if ((tells.tilt.handsLeft || 0) <= 0) return false;
    const s = signals || {};
    let hits = 0;
    if (s.vpipUp) hits += 1;
    if (s.aggressionUp) hits += 1;
    if (s.faster) hits += 1;
    if (s.rebuy) hits += 1;
    if (!hits) return false;
    tells.tilt.reason = s.rebuy ? 'rebuy' : (s.faster ? 'faster' : 'loose');
    tells.tilt.weight = Math.min(1, (tells.tilt.weight || 0) + 0.15 * hits);
    return true;
  }

  function decayTilt(player) {
    if (!player) return;
    const tells = ensureTells(player);
    if ((tells.tilt.handsLeft || 0) <= 0) {
      tells.tilt.weight = 0;
      tells.tilt.reason = '';
      return;
    }
    tells.tilt.handsLeft -= 1;
    tells.tilt.weight = Math.max(0, (tells.tilt.handsLeft || 0) / TILT_WINDOW_HANDS);
    if (tells.tilt.handsLeft <= 0) {
      tells.tilt.weight = 0;
      tells.tilt.reason = '';
    }
  }

  function resetHandTells(player, stack) {
    if (!player) return;
    const tells = ensureTells(player);
    tells.hand = { bets: [], lastStack: stack == null ? tells.hand.lastStack : stack, startStack: stack, vpip: false, pfr: false, timedMs: [] };
  }

  function tiltTellRead(player) {
    const tells = player && player.tells ? ensureTells(player) : emptyTellStore();
    const weight = Math.max(0, Number(tells.tilt.weight) || 0);
    if (weight < 0.2 || (tells.tilt.handsLeft || 0) <= 0) {
      return { ready: false, tags: [], weight: 0, widthDelta: 0 };
    }
    const tags = ['Likely tilt'];
    const widthDelta = Math.min(TELL_WEIGHT_CAP, 0.04 * weight);
    return { ready: true, tags, weight: Math.min(TELL_WEIGHT_CAP, 0.05 * weight), widthDelta };
  }

  function opponentTellTags(player) {
    const tags = [];
    const timing = timingTellRead(player);
    const sizing = sizingTellRead(player);
    const tilt = tiltTellRead(player);
    timing.tags.forEach((t) => tags.push(t));
    sizing.tags.forEach((t) => tags.push(t));
    tilt.tags.forEach((t) => tags.push(t));
    return tags.slice(0, 3);
  }

  function tellTightnessAdjust(player) {
    if (!player) return { weight: 0, widthDelta: 0 };
    const timing = timingTellRead(player);
    const sizing = sizingTellRead(player);
    const tilt = tiltTellRead(player);
    let widthDelta = 0;
    let weight = 0;
    if (timing.ready) {
      widthDelta += timing.widthDelta * Math.min(1, timing.weight / TELL_WEIGHT_CAP);
      weight = Math.max(weight, timing.weight);
    }
    if (sizing.ready) {
      widthDelta += sizing.widthDelta * Math.min(1, sizing.weight / TELL_WEIGHT_CAP);
      weight = Math.max(weight, sizing.weight);
    }
    if (tilt.ready) {
      widthDelta += tilt.widthDelta;
      weight = Math.max(weight, tilt.weight);
    }
    widthDelta = Math.max(-TELL_WEIGHT_CAP, Math.min(TELL_WEIGHT_CAP, widthDelta));
    weight = Math.min(TELL_WEIGHT_CAP, weight);
    return { weight, widthDelta };
  }

  function actionOrderSeats(seats, street) {
    const live = (seats || []).filter((s) => s && !s.folded && !s.inactive && (s.name || s.id));
    const rank = street === 'preflop'
      ? { UTG: 1, UTG1: 2, MP: 3, LJ: 4, HJ: 5, CO: 6, BTN: 7, SB: 8, BB: 9 }
      : { SB: 1, BB: 2, UTG: 3, UTG1: 4, MP: 5, LJ: 6, HJ: 7, CO: 8, BTN: 9 };
    return live.slice().sort((a, b) => (rank[a.position] || 5) - (rank[b.position] || 5));
  }

  function seatToAct(snap) {
    const seats = (snap && snap.seats) || [];
    const marked = seats.find((s) => s && s.isTurn && !s.folded && !s.inactive);
    if (marked) return marked;
    if (snap && snap.actions && snap.actions.heroTurn) {
      return seats.find((s) => s && s.isHero) || null;
    }
    return null;
  }

  function createActionClock() {
    let turnKey = '';
    let turnAt = 0;
    let lastKey = '';
    let lastAt = 0;
    let lastEnded = 0;
    return {
      observe: function (snap, now) {
        const actor = seatToAct(snap);
        const key = actor ? String(actor.id || actor.name || '') + '|' + String((snap && snap.street) || '') : '';
        const t = Number(now) || Date.now();
        if (key !== turnKey) {
          if (turnKey && turnAt) {
            lastKey = turnKey;
            lastAt = turnAt;
            lastEnded = t;
          }
          turnKey = key;
          turnAt = key ? t : 0;
        }
      },
      msFor: function (seat, now) {
        if (!seat) return 0;
        const prefix = String(seat.id || seat.name || '') + '|';
        const t = Number(now) || Date.now();
        if (turnKey && turnAt && turnKey.indexOf(prefix) === 0) return Math.max(0, t - turnAt);
        if (lastKey && lastAt && lastKey.indexOf(prefix) === 0) return Math.max(0, (lastEnded || t) - lastAt);
        return 0;
      },
      currentKey: function () { return turnKey; },
    };
  }

  function compactHoleLabel(cards) {
    const hero = normalizeCards(cards);
    if (hero.length < 2) return '';
    const hi = Math.max(hero[0].rank, hero[1].rank);
    const lo = Math.min(hero[0].rank, hero[1].rank);
    if (hi === lo) return RANK_CHARS[hi] + RANK_CHARS[lo];
    return RANK_CHARS[hi] + RANK_CHARS[lo] + (hero[0].suit === hero[1].suit ? 's' : 'o');
  }

  function showdownDedupeKey(entry) {
    const cards = cardIds(entry.cards || []).join('');
    const board = normalizeCards(entry.board || []).map((c) => c.id).join('');
    return cards + '/' + board;
  }

  function recordShowdown(player, entry) {
    if (!player) return false;
    if (!player.showdowns) player.showdowns = [];
    const cards = cardIds(entry.cards || []);
    const board = normalizeCards(entry.board || []).map((c) => c.id);
    if (cards.length < 2) return false;
    const packed = {
      ts: entry.ts || Date.now(),
      cards,
      board,
      handDesc: entry.handDesc || describeHand(cards, board),
      pot: entry.pot || 0,
    };
    const key = showdownDedupeKey(packed);
    if (player.showdowns.some((s) => showdownDedupeKey(s) === key)) return false;
    player.showdowns.push(packed);
    while (player.showdowns.length > SHOWDOWN_CAP) player.showdowns.shift();
    return true;
  }

  function formatShowdownLine(entry) {
    if (!entry) return '';
    const hole = compactHoleLabel(entry.cards);
    const desc = entry.handDesc || '';
    return (hole || '??') + (desc ? ' · ' + desc : '');
  }

  function computeTableSoftness(activeSeats, profileStore) {
    const players = profileStore && profileStore.players ? profileStore.players : (profileStore || {});
    const seats = (activeSeats || []).filter((s) => s && !s.isHero && !s.folded);
    let trackedCount = 0;
    let fishCount = 0;
    let vpipSum = 0;
    let vpipN = 0;
    let score = 50;
    seats.forEach((seat) => {
      const key = String(seat.name || seat.id || '').trim();
      const player = players[key] || players[seat.name] || players[seat.id] || null;
      const rates = player ? opponentRates(player) : null;
      const tag = player ? classifyOpponent(player) : '';
      if (player && rates.hands >= 10) {
        trackedCount += 1;
        vpipSum += rates.vpip;
        vpipN += 1;
        if (tag === 'FISH' || tag === 'CALLING STATION') {
          fishCount += 1;
          score += 14;
        } else if (tag === 'MANIAC') score += 8;
        else if (tag === 'LAG') score += 3;
        else if (tag === 'TAG') score -= 8;
        else if (tag === 'NIT') score -= 12;
      } else if (rates && rates.hands > 0) {
        vpipSum += rates.vpip;
        vpipN += 1;
      }
    });
    const avgVpip = vpipN ? vpipSum / vpipN : TABLE_DEFAULTS.vpip;
    score += (avgVpip - 0.28) * 70;
    if (trackedCount && fishCount / trackedCount >= 0.5) score += 8;
    score = Math.max(0, Math.min(100, Math.round(score)));
    let label = 'NEUTRAL';
    if (score >= 75) label = 'JUICY';
    else if (score >= 60) label = 'SOFT';
    else if (score >= 40) label = 'NEUTRAL';
    else if (score >= 25) label = 'TOUGH';
    else label = 'SHARK TANK';
    return { score, label, avgVpip, fishCount, trackedCount };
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

  function emptyActions() {
    return {
      canCheck: false,
      canFold: false,
      canCall: false,
      canRaise: false,
      canAllIn: false,
      hasCheckBtn: false,
      hasCallBtn: false,
      hasAllInBtn: false,
      hasFoldBtn: false,
      hasBetBtn: false,
      hasRaiseBtn: false,
      hasBetOrRaiseBtn: false,
      facingAllIn: false,
      heroTurn: false,
      callAmount: 0,
      labels: [],
      buttons: { check: null, call: null, bet: null, raise: null, allIn: null, fold: null },
    };
  }

  function classifyActionLabel(text) {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    if (!t) return '';
    if (/^check$/i.test(t) || (/\bcheck\b/i.test(t) && !/fold/i.test(t))) return 'check';
    if (/\ball[\s-]*in\b/i.test(t)) return 'allIn';
    if (/\bfold\b/i.test(t)) return 'fold';
    if (/\bcall\b/i.test(t)) return 'call';
    if (/\braise\b/i.test(t)) return 'raise';
    if (/\bbet\b/i.test(t)) return 'bet';
    return '';
  }

  function amountFromActionLabel(text) {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    const m = t.match(/\$?\s*([0-9][0-9.,]*\s*[kmb]?)/i);
    if (!m) return 0;
    return parseCurrency(m[1]) || 0;
  }

  function parseActionsFromTexts(texts) {
    const out = emptyActions();
    (texts || []).forEach((raw) => {
      const t = String(raw || '').replace(/\s+/g, ' ').trim();
      if (!t) return;
      out.labels.push(t);
      const kind = classifyActionLabel(t);
      if (kind === 'check') {
        out.canCheck = true;
        out.hasCheckBtn = true;
      }
      if (kind === 'fold') {
        out.canFold = true;
        out.hasFoldBtn = true;
      }
      if (kind === 'call') {
        out.canCall = true;
        out.hasCallBtn = true;
        const amt = amountFromActionLabel(t);
        if (amt > 0) out.callAmount = amt;
      }
      if (kind === 'allIn') {
        out.canAllIn = true;
        out.hasAllInBtn = true;
        const amt = amountFromActionLabel(t);
        if (amt > 0 && out.callAmount <= 0) out.callAmount = amt;
      }
      if (kind === 'raise') {
        out.canRaise = true;
        out.hasRaiseBtn = true;
        out.hasBetOrRaiseBtn = true;
      }
      if (kind === 'bet') {
        out.canRaise = true;
        out.hasBetBtn = true;
        out.hasBetOrRaiseBtn = true;
      }
    });
    if (out.hasCheckBtn) {
      out.canCheck = true;
      out.callAmount = 0;
    } else if (out.hasFoldBtn) {
      out.canCheck = false;
    }
    out.heroTurn = !!(out.hasCheckBtn || out.hasCallBtn || out.hasAllInBtn || out.hasFoldBtn || out.hasBetOrRaiseBtn);
    return out;
  }

  function resolveActionState(actions, ctx) {
    const out = Object.assign(emptyActions(), actions || {});
    out.buttons = Object.assign({ check: null, call: null, bet: null, raise: null, allIn: null, fold: null }, (actions && actions.buttons) || {});
    const heroStack = Math.max(0, Number(ctx && ctx.heroStack) || 0);
    const heroBet = Math.max(0, Number(ctx && ctx.heroBet) || 0);
    const maxOppBet = Math.max(0, Number(ctx && ctx.maxOppBet) || 0);
    if (out.hasCheckBtn) {
      out.canCheck = true;
      out.callAmount = 0;
      out.facingAllIn = false;
    } else if (out.hasFoldBtn && !out.hasCheckBtn) {
      out.canCheck = false;
    }
    if (!out.hasCheckBtn && out.hasFoldBtn && out.hasAllInBtn && (Number(out.callAmount) || 0) === 0) {
      out.canCheck = false;
      out.facingAllIn = true;
      out.canCall = true;
      if (heroStack > 0) out.callAmount = heroStack;
      else out.callAmount = Math.max(0, maxOppBet - heroBet);
    } else if (!out.hasCheckBtn && out.hasAllInBtn && !out.hasCallBtn && out.hasFoldBtn) {
      out.facingAllIn = true;
      out.canCheck = false;
    }
    out.heroTurn = !!(out.hasCheckBtn || out.hasCallBtn || out.hasAllInBtn || out.hasFoldBtn || out.hasBetOrRaiseBtn);
    return out;
  }

  function highlightTargetForAdvice(advice, actions) {
    if (!advice || !actions) return null;
    const action = String(advice.action || '').toUpperCase();
    if (!action || action === 'WAIT') return null;
    if (action === 'FOLD') return (actions.hasFoldBtn || (actions.buttons && actions.buttons.fold)) ? 'fold' : 'fold';
    if (action === 'CHECK') return 'check';
    if (action === 'CALL') {
      if (actions.facingAllIn || (!actions.hasCallBtn && actions.hasAllInBtn)) return 'allIn';
      return 'call';
    }
    if (action === 'RAISE') {
      const stack = Math.max(0, Number(actions.heroStack) || Number(advice.stack) || 0);
      const raisingAllIn = !!actions.hasAllInBtn && (
        !actions.hasBetOrRaiseBtn || (stack > 0 && Number(advice.amount) >= stack)
      );
      if (raisingAllIn) return 'allIn';
      if (actions.hasRaiseBtn) return 'raise';
      if (actions.hasBetBtn) return 'bet';
      if (actions.hasAllInBtn) return 'allIn';
      return 'raise';
    }
    return null;
  }

  function highlightClassForTarget(target) {
    if (target === 'fold') return 'shark-btn-highlight-fold';
    if (target === 'check') return 'shark-btn-highlight-check';
    if (target === 'call' || target === 'allIn') return 'shark-btn-highlight-call';
    if (target === 'bet' || target === 'raise') return 'shark-btn-highlight-raise';
    return '';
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

  function normalizeUserId(value) {
    const raw = String(value == null ? '' : value).trim();
    if (!/^\d+$/.test(raw)) return null;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 100) return null;
    return String(Math.round(n));
  }

  function hrefOf(el) {
    if (!el) return '';
    if (el.getAttribute) {
      const attr = el.getAttribute('href');
      if (attr) return String(attr);
    }
    return el.href ? String(el.href) : '';
  }

  function attrOf(el, name) {
    if (!el) return '';
    if (el.getAttribute) {
      const v = el.getAttribute(name);
      if (v != null && v !== '') return String(v);
    }
    if (el.dataset) {
      if (name === 'data-user-id' && el.dataset.userId) return String(el.dataset.userId);
      if (name === 'data-player-id' && el.dataset.playerId) return String(el.dataset.playerId);
    }
    if (el[name] != null && el[name] !== '') return String(el[name]);
    const camel = name.replace(/^data-/, '').replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (el[camel] != null && el[camel] !== '') return String(el[camel]);
    return '';
  }

  function collectSeatNodes(root, out) {
    if (!root) return out;
    out.push(root);
    const kids = root.children || root.childNodes || [];
    for (let i = 0; i < kids.length; i++) collectSeatNodes(kids[i], out);
    return out;
  }

  function extractSeatUserId(seatEl) {
    if (!seatEl) return null;
    const root = seatEl.el || seatEl;
    const nodes = [];
    if (typeof root.querySelectorAll === 'function') {
      try {
        Array.prototype.slice.call(root.querySelectorAll('a[href], [href], [data-user-id], [data-player-id]')).forEach((n) => nodes.push(n));
      } catch (e) { /* fall through to tree walk */ }
    }
    collectSeatNodes(root, nodes);
    for (let i = 0; i < nodes.length; i++) {
      const href = hrefOf(nodes[i]);
      const m = href.match(/[?&#]XID=(\d+)/i);
      const fromXid = m ? normalizeUserId(m[1]) : null;
      if (fromXid) return fromXid;
    }
    const dataNames = ['data-user-id', 'data-player-id'];
    for (let i = 0; i < nodes.length; i++) {
      for (let j = 0; j < dataNames.length; j++) {
        const fromData = normalizeUserId(attrOf(nodes[i], dataNames[j]));
        if (fromData) return fromData;
      }
    }
    const idMatch = String(root.id || seatEl.id || '').match(/^player-(\d+)$/);
    if (idMatch) return normalizeUserId(idMatch[1]);
    return normalizeUserId(seatEl.userId);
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

  function seatStatusBlob(seat) {
    if (!seat) return '';
    if (typeof seat === 'string') return seat;
    const cls = seat.className != null || (seat.getAttribute) ? classText(seat) : String(seat.className || '');
    return [
      seat.status || '',
      seat.text || '',
      seat.textContent || '',
      cls,
    ].join(' ');
  }

  function seatInactiveLabel(seat) {
    const blob = seatStatusBlob(seat);
    if (/\bwaiting\s*bb\b|\bwait(?:ing)?\s+for\s+bb\b/i.test(blob)) return 'Waiting BB';
    if (/\bsit(?:ting)?\s*out\b/i.test(blob)) return 'Sitting out';
    if (/\bjoining\b/i.test(blob)) return 'Joining';
    if (/\baway\b/i.test(blob)) return 'Away';
    if (/\bempty\b|\bopen\s*seat\b/i.test(blob)) return 'Empty';
    if (/\bbust(?:ed)?\b/i.test(blob)) return 'Busted';
    return '';
  }

  function seatInactive(seat) {
    if (!seat) return false;
    if (seat.inactive) return true;
    return INACTIVE_SEAT_RE.test(seatStatusBlob(seat));
  }

  function seatFolded(seat) {
    if (seatInactive(seat)) return true;
    const cls = classText(seat).toLowerCase();
    if (/fold/.test(cls)) return true;
    const status = ((seat && seat.textContent) || '') + ' ' + cls;
    if (/\bfolded\b/i.test(status)) return true;
    const opacity = seat && seat.style && parseFloat(seat.style.opacity);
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
    const buttons = { check: null, call: null, bet: null, raise: null, allIn: null, fold: null };
    nodes.forEach((btn) => {
      if (!isVisible(btn)) return;
      const t = (btn.textContent || '').replace(/\s+/g, ' ').trim();
      if (!t) return;
      texts.push(t);
      const kind = classifyActionLabel(t);
      if (kind && !buttons[kind]) buttons[kind] = btn;
    });
    const parsed = parseActionsFromTexts(texts);
    parsed.buttons = buttons;
    return parsed;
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
        userId: extractSeatUserId(seat),
        stack: readStack(seat),
        bet: readBet(seat),
        cards,
        isHero: heroSeat ? seat === heroSeat || seat.id === heroSeat.id : /self___/.test(classText(seat)),
        isDealer: !!qs(seat, '[class*="dealer___"]') || /dealer___/.test(classText(seat)),
        isTurn: !!qs(seat, '[class*="turn___"]') || /turn___/.test(classText(seat)),
        folded: seatFolded(seat),
        inactive: seatInactive(seat),
        inactiveLabel: seatInactiveLabel(seat),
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
    const heroSeatData = seats.find((s) => s.isHero) || {};
    const maxOppBet = seats.reduce((m, s) => (!s.isHero && (s.bet || 0) > m ? (s.bet || 0) : m), 0);
    const actions = resolveActionState(readActionButtons(doc), {
      heroStack: heroSeatData.stack,
      heroBet: heroSeatData.bet,
      maxOppBet,
    });
    actions.heroStack = heroSeatData.stack || 0;
    const activeVillains = seats.filter((s) => !s.isHero && !s.folded && !s.inactive && (s.name || s.cards.length || s.stack != null)).length;
    const pageText = ((doc.body && doc.body.textContent) || doc.textContent || '');
    const street = streetFromBoard(community.cards);
    const blindsGuess = inferHandBlinds({ seats, street });
    return {
      hero: heroCards.slice(0, 2),
      board: community.cards.slice(0, 5),
      pot: findPot(doc),
      seats,
      actions,
      heroSeat,
      activeVillains: Math.max(1, activeVillains),
      street,
      noPreflop: detectNoPreflopText(pageText),
      maxBuyIn: parseMaxBuyInText(pageText, blindsGuess.bb),
      dealt: dealtInSeats({ seats }).length,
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

    const BUG_REPORT_XID = '2133812';
    const BUG_REPORT_MAIL_URL = 'https://www.torn.com/messages.php#/p=compose&XID=2133812';
    const BUG_REPORT_RING_MAX = 25;
    const BUG_REPORT_STASH_MS = 3 * 60 * 1000;

    function bugSecretList(secrets) {
      if (Array.isArray(secrets)) return secrets;
      if (secrets == null || secrets === '') return [];
      return [secrets];
    }

    function redactBugText(value, secrets) {
      if (value == null) return '';
      let s;
      if (typeof value === 'string') s = value;
      else {
        try { s = JSON.stringify(value); } catch (e) { s = String(value); }
      }
      const list = bugSecretList(secrets);
      for (let i = 0; i < list.length; i++) {
        const secret = String(list[i] || '').trim();
        if (secret.length >= 8) s = s.split(secret).join('[redacted]');
      }
      s = s.replace(/([?&#])(key|api[_-]?key|apikey|token|secret|rfc|authorization)=([^&#\s]*)/gi, '$1$2=[redacted]');
      s = s.replace(/\b(key|api[_-]?key|apikey|token|secret|rfc)=([^&#\s]*)/gi, '$1=[redacted]');
      s = s.replace(/(Authorization\s*:\s*(?:ApiKey|Bearer)\s+)[^\s]+/gi, '$1[redacted]');
      s = s.replace(/\bBearer\s+[A-Za-z0-9._~+\/=-]{8,}/gi, 'Bearer [redacted]');
      s = s.replace(/\bApiKey\s+[A-Za-z0-9._~+\/=-]{8,}/g, 'ApiKey [redacted]');
      s = s.replace(/https?:\/\/[^\s"'<>]*(?:webhook|hooks\.slack\.com|discord(?:app)?\.com\/api\/webhooks)[^\s"'<>]*/gi, '[webhook redacted]');
      s = s.replace(/\b(?:cookie|set-cookie)\s*[:=]\s*[^\n;]+/gi, 'cookie=[redacted]');
      return s;
    }

    function redactBugUrl(url, secrets) {
      let raw = String(url || '');
      try {
        const parsed = new URL(raw, 'https://www.torn.com/');
        const drop = /^(key|api[_-]?key|apikey|token|secret|rfc|authorization)$/i;
        const kept = [];
        parsed.searchParams.forEach(function (val, name) {
          if (drop.test(name)) kept.push(encodeURIComponent(name) + '=[redacted]');
          else kept.push(encodeURIComponent(name) + '=' + encodeURIComponent(val));
        });
        raw = parsed.pathname + (kept.length ? '?' + kept.join('&') : '');
      } catch (e) {
        raw = raw.replace(/^https?:\/\/[^/]+/i, '');
      }
      return redactBugText(raw, secrets);
    }

    function createBugRing(limit) {
      const max = Math.max(1, Number(limit) || BUG_REPORT_RING_MAX);
      const buf = [];
      return {
        max: max,
        push: function (entry) {
          const src = entry && typeof entry === 'object' ? entry : { message: String(entry || '') };
          buf.push({
            time: src.time ? String(src.time) : new Date().toISOString(),
            kind: src.kind ? String(src.kind) : (src.source ? String(src.source) : 'event'),
            path: src.path ? String(src.path) : '',
            status: src.status == null || src.status === '' ? '' : String(src.status),
            code: src.code == null || src.code === '' ? '' : String(src.code),
            message: src.message == null ? '' : String(src.message),
          });
          while (buf.length > max) buf.shift();
        },
        list: function () { return buf.slice(); },
        size: function () { return buf.length; },
      };
    }

    function compactBugList(list, secrets) {
      const rows = Array.isArray(list) ? list.slice(-BUG_REPORT_RING_MAX) : [];
      if (!rows.length) return 'none';
      return rows.map(function (row) {
        const r = row && typeof row === 'object' ? row : { message: String(row || '') };
        const bits = [
          r.time || '',
          r.kind || r.source || '',
          r.path || '',
          r.status ? ('HTTP ' + r.status) : '',
          r.code ? ('code ' + r.code) : '',
          r.message || '',
        ];
        return redactBugText(bits.filter(Boolean).join(' | '), secrets);
      }).join(' ;; ');
    }

    function formatBugReport(input, secrets) {
      const i = input && typeof input === 'object' ? input : {};
      const name = String(i.script || 'Script');
      const version = String(i.version || '');
      const state = i.state && typeof i.state === 'object' ? i.state : {};
      let stateJson = '{}';
      try { stateJson = JSON.stringify(state); } catch (e) { stateJson = '{}'; }
      const lines = [
        '[BUG REPORT] ' + name + ' v' + version,
        'What happened: ' + (String(i.what_happened || '').trim() ? redactBugText(String(i.what_happened).trim(), secrets) : '(describe briefly here)'),
        '',
        '--- DIAGNOSTICS ---',
        'script: ' + name,
        'version: ' + version,
        'time_utc: ' + String(i.time_utc || new Date().toISOString()),
        'url: ' + redactBugUrl(i.url || '', secrets),
        'platform: ' + redactBugText(i.platform || '', secrets),
        'key_configured: ' + (i.key_configured ? 'yes' : 'no'),
        'state: ' + redactBugText(stateJson, secrets),
        'recent_errors: ' + compactBugList(i.recent_errors, secrets),
        'recent_requests: ' + compactBugList(i.recent_requests, secrets),
        '--- END DIAGNOSTICS ---',
      ];
      return redactBugText(lines.join('\n'), secrets);
    }


    const BUG_REPORT_DISCORD_URL = 'https://deepwater-discord-bot.grassyknoll.workers.dev/api/bug-report';
    const BUG_REPORT_DISCORD_HOST = 'deepwater-discord-bot.grassyknoll.workers.dev';

    function applyBugWhatHappened(report, description, secrets) {
      const text = redactBugText(description == null ? '' : String(description), secrets).trim().slice(0, 1000);
      const line = 'What happened: ' + (text || '(describe briefly here)');
      const raw = String(report || '');
      if (/^What happened: .*$/m.test(raw)) return raw.replace(/^What happened: .*$/m, line);
      return raw;
    }

    function buildBugReportPayload(input, secrets) {
      const i = input && typeof input === 'object' ? input : {};
      const description = redactBugText(i.description == null ? '' : String(i.description), secrets).trim().slice(0, 1000);
      const diagnostics = redactBugText(i.diagnostics == null ? '' : String(i.diagnostics), secrets).slice(0, 8000);
      const payload = {
        script: String(i.script || ''),
        version: String(i.version || ''),
        description: description,
        diagnostics: diagnostics,
      };
      const player = redactBugText(i.player == null ? '' : String(i.player), secrets).trim().slice(0, 80);
      if (player) payload.player = player;
      return payload;
    }

    function interpretBugReportResponse(status, bodyText) {
      let data = null;
      try { data = bodyText ? JSON.parse(String(bodyText)) : null; } catch (e) { data = null; }
      const code = Number(status) || 0;
      if (code === 200 && data && data.ok === true && data.reportId) {
        return {
          ok: true,
          status: 200,
          reportId: String(data.reportId),
          messageId: data.messageId == null ? '' : String(data.messageId),
          message: 'Bug report sent (' + String(data.reportId) + ').',
        };
      }
      if (code === 429) {
        return {
          ok: false,
          status: 429,
          message: 'Rate limited. Use Copy diagnostics or Open Torn Mail.',
        };
      }
      return {
        ok: false,
        status: code,
        message: 'Could not send the bug report. Use Copy diagnostics or Open Torn Mail.',
      };
    }

    function bugReportGmRequest() {
      if (typeof GM_xmlhttpRequest === 'function') return GM_xmlhttpRequest;
      try {
        if (typeof GM !== 'undefined' && GM) return GM.xmlHttpRequest || GM.xmlhttpRequest || null;
      } catch (e) { /* ignore */ }
      return null;
    }

    function sendBugReport(input, secrets, transports) {
      const payload = buildBugReportPayload(input, secrets);
      const body = JSON.stringify(payload);
      const url = BUG_REPORT_DISCORD_URL;
      const fetchFn = transports && Object.prototype.hasOwnProperty.call(transports, 'fetch')
        ? transports.fetch
        : (typeof fetch === 'function' ? fetch : null);
      const gmFn = transports && Object.prototype.hasOwnProperty.call(transports, 'gmRequest')
        ? transports.gmRequest
        : bugReportGmRequest();

      function viaFetch() {
        if (typeof fetchFn !== 'function') return Promise.reject(new Error('fetch unavailable'));
        return fetchFn(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: body,
          credentials: 'omit',
        }).then(function (res) {
          const read = res && typeof res.text === 'function' ? res.text() : Promise.resolve((res && res.text) || '');
          return Promise.resolve(read).then(function (text) {
            return { status: res.status, text: text };
          });
        });
      }

      function viaGm() {
        if (typeof gmFn !== 'function') return Promise.reject(new Error('GM_xmlhttpRequest unavailable'));
        return new Promise(function (resolve, reject) {
          try {
            gmFn({
              method: 'POST',
              url: url,
              headers: { 'Content-Type': 'application/json' },
              data: body,
              anonymous: true,
              timeout: 15000,
              onload: function (res) { resolve({ status: res && res.status, text: (res && res.responseText) || '' }); },
              onerror: function () { reject(new Error('network')); },
              ontimeout: function () { reject(new Error('timeout')); },
            });
          } catch (e) { reject(e); }
        });
      }

      return viaFetch().catch(function () { return viaGm(); }).then(function (res) {
        const result = interpretBugReportResponse(res.status, res.text);
        result.payload = payload;
        return result;
      }).catch(function () {
        return {
          ok: false,
          status: 0,
          payload: payload,
          message: 'Could not send the bug report. Use Copy diagnostics or Open Torn Mail.',
        };
      });
    }

    function isFreshBugStash(stash, now) {
      if (!stash || typeof stash !== 'object') return false;
      const at = Number(stash.at);
      const t = Number(now);
      const clock = Number.isFinite(t) ? t : Date.now();
      if (!Number.isFinite(at) || clock - at < 0 || clock - at >= BUG_REPORT_STASH_MS) return false;
      return typeof stash.body === 'string' && stash.body.indexOf('[BUG REPORT]') === 0;
    }

    function isBugMailCompose(href) {
      const s = String(href || '');
      return /messages\.php/i.test(s) && /(?:^|[?#&\/])XID=2133812\b/i.test(s);
    }

  const HAND_LOG_CAP = 2000;
  const HAND_LOG_BYTE_BUDGET = 1500000;
  const HAND_SYNC_BATCH = 50;
  const HAND_SYNC_FEW = 5;
  const HAND_SYNC_INTERVAL_MS = 2 * 60 * 1000;
  const HAND_SYNC_URL = 'https://orcafortorn.com/api/shark/hands';
  const HAND_SYNC_HOST = 'orcafortorn.com';
  const HAND_SHARE_NOTICE = 'Shark saves the hands you play and sends them to Deepwater so Shark can get smarter. No API keys or passwords are sent. You can turn this off in settings.';

  function fnv1a(text) {
    let h = 2166136261;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return ('00000000' + (h >>> 0).toString(16)).slice(-8);
  }

  function hashHandId(table, ts, heroCards, extra) {
    const t = table || {};
    const cards = Array.isArray(heroCards) ? heroCards.join('') : String(heroCards || '');
    const raw = [t.sb || 0, t.bb || 0, t.seats || 0, t.dealt || 0, ts || '', cards, extra || ''].join('|');
    return fnv1a(raw) + fnv1a(raw.split('').reverse().join(''));
  }

  function isoUtc(ms) {
    const n = Number(ms);
    const d = new Date(Number.isFinite(n) ? n : Date.now());
    return d.toISOString();
  }

  function heroSeatOf(snap) {
    return ((snap && snap.seats) || []).find((s) => s && s.isHero) || null;
  }

  function heroChips(seat) {
    if (!seat) return null;
    const stack = seat.stack == null || !Number.isFinite(Number(seat.stack)) ? null : Number(seat.stack);
    const bet = Number(seat.bet) || 0;
    if (stack == null) return bet || null;
    return stack + bet;
  }

  function dealtInSeats(snap) {
    return ((snap && snap.seats) || []).filter((s) => s && (s.name || s.id) && !s.inactive);
  }

  function inferHandBlinds(snap) {
    const seats = (snap && snap.seats) || [];
    const sbSeat = seats.find((s) => s.position === 'SB');
    const bbSeat = seats.find((s) => s.position === 'BB');
    let sb = 0;
    let bb = 0;
    if (snap && snap.street === 'preflop') {
      if (sbSeat && sbSeat.bet > 0) sb = Number(sbSeat.bet) || 0;
      if (bbSeat && bbSeat.bet > 0) bb = Number(bbSeat.bet) || 0;
    }
    if (!bb) {
      const posted = seats.map((s) => Number(s.bet) || 0).filter((n) => n > 0).sort((a, b) => a - b);
      if (posted.length >= 2 && posted[posted.length - 1] > posted[0]) {
        if (!sb) sb = posted[0];
        bb = posted[1] || posted[posted.length - 1];
      } else if (posted.length) {
        bb = posted[posted.length - 1];
      }
    }
    if (!sb && bb) sb = Math.round(bb / 2);
    return { sb: sb || 0, bb: bb || 0 };
  }

  function tableInfoFromSnap(snap) {
    const blinds = inferHandBlinds(snap);
    const seats = ((snap && snap.seats) || []).filter((s) => s && (s.name || s.id));
    return {
      sb: blinds.sb,
      bb: blinds.bb,
      seats: seats.length,
      dealt: dealtInSeats(snap).length,
    };
  }

  function tableKeyFromInfo(table) {
    const t = table || {};
    return [t.sb || 0, t.bb || 0, t.seats || 0].join(':');
  }

  function boardRecord(cards) {
    const board = (cards || []).slice(0, 5);
    return {
      flop: board.slice(0, 3),
      turn: board[3] || null,
      river: board[4] || null,
    };
  }

  function publicHandRecord(hand) {
    if (!hand || typeof hand !== 'object') return null;
    const out = {
      hand_id: hand.hand_id,
      ts: hand.ts,
      table: hand.table,
      hero: hand.hero,
      board: hand.board,
      actions: hand.actions || [],
      decisions: hand.decisions || [],
      showdown: hand.showdown || [],
      result: hand.result || { net: null, showdown: false, won_without_showdown: false },
      script_version: hand.script_version,
    };
    if (hand.incomplete) out.incomplete = true;
    return out;
  }

  function handLogTopFields(hand) {
    return Object.keys(publicHandRecord(hand) || {}).filter((key) => HAND_LOG_TOP_FIELDS.indexOf(key) >= 0);
  }

  function evictHandLog(hands, cap, byteBudget) {
    const list = Array.isArray(hands) ? hands.slice() : [];
    const max = Math.max(1, Number(cap) || HAND_LOG_CAP);
    const budget = Math.max(1000, Number(byteBudget) || HAND_LOG_BYTE_BUDGET);
    while (list.length > max) list.shift();
    while (list.length) {
      let size = 0;
      try { size = JSON.stringify(list).length; } catch (e) { size = budget + 1; }
      if (size <= budget) break;
      list.shift();
    }
    return list;
  }

  function exportHandLog(hands, version) {
    return {
      v: 1,
      script_version: String(version || VERSION),
      exported_at: isoUtc(Date.now()),
      hands: (hands || []).map(publicHandRecord).filter(Boolean),
    };
  }

  function buildHandSyncPayload(client, hands) {
    const c = client && typeof client === 'object' ? client : {};
    let tornId = c.torn_id;
    if (tornId == null || tornId === '') tornId = null;
    else {
      const n = Number(tornId);
      tornId = Number.isFinite(n) ? n : null;
    }
    return {
      v: 1,
      client: {
        script: 'shark',
        version: String(c.version || VERSION),
        install_id: String(c.install_id || ''),
        torn_id: tornId,
      },
      hands: (hands || []).map(publicHandRecord).filter(Boolean),
    };
  }

  function interpretHandSyncResponse(status, bodyText) {
    const code = Number(status) || 0;
    let data = null;
    try { data = bodyText ? JSON.parse(String(bodyText)) : null; } catch (e) { data = null; }
    if (code >= 200 && code < 300) {
      return {
        ok: true,
        retry: false,
        drop: false,
        status: code,
        stored: data && data.stored != null ? Number(data.stored) : 0,
        duplicates: data && data.duplicates != null ? Number(data.duplicates) : 0,
      };
    }
    if (code === 429 || code >= 500 || code === 0) {
      return { ok: false, retry: true, drop: false, split: false, status: code };
    }
    if (code === 400 || code === 413) {
      return { ok: false, retry: false, drop: false, split: true, status: code };
    }
    if (code >= 400 && code < 500) {
      return { ok: false, retry: false, drop: true, split: false, status: code };
    }
    return { ok: false, retry: true, drop: false, split: false, status: code };
  }

  function nextHandSyncDelay(failures) {
    const n = Math.max(0, Number(failures) || 0);
    return Math.min(5 * 60 * 1000, 2000 * Math.pow(2, n));
  }

  function shouldFlushHandSync(unsyncedCount, msSinceLast, reason) {
    const n = Math.max(0, Number(unsyncedCount) || 0);
    if (!n) return false;
    if (reason === 'hide' || reason === 'unload' || reason === 'manual') return true;
    if (n >= HAND_SYNC_FEW) return true;
    if (Number(msSinceLast) >= HAND_SYNC_INTERVAL_MS) return true;
    return false;
  }

  function takeHandSyncBatch(hands, limit) {
    const max = Math.max(1, Number(limit) || HAND_SYNC_BATCH);
    return (hands || []).filter((h) => h && !h._synced && !h._dropped).slice(0, max);
  }

  function handSyncIds(hands) {
    return (hands || []).map((h) => h && h.hand_id).filter(Boolean);
  }

  function splitHandSyncBatch(hands) {
    const list = Array.isArray(hands) ? hands.slice() : [];
    if (list.length <= 1) return [list, []];
    const mid = Math.ceil(list.length / 2);
    return [list.slice(0, mid), list.slice(mid)];
  }

  function syncHandBatch(hands, options) {
    const batch = Array.isArray(hands) ? hands.slice() : [];
    const opts = options && typeof options === 'object' ? options : {};
    const send = typeof opts.send === 'function' ? opts.send : sendHandSync;
    const client = opts.client && typeof opts.client === 'object' ? opts.client : {};

    function post(part) {
      return Promise.resolve(send(buildHandSyncPayload(client, part)));
    }

    function run(part) {
      if (!part.length) {
        return Promise.resolve({ synced: [], dropped: [], retry: false, status: 0 });
      }
      return post(part).then(function (result) {
        const res = result && typeof result === 'object' ? result : {};
        if (res.ok) {
          return { synced: handSyncIds(part), dropped: [], retry: false, status: res.status || 200 };
        }
        if (res.retry) {
          return { synced: [], dropped: [], retry: true, status: res.status || 0 };
        }
        if (res.split && part.length > 1) {
          const halves = splitHandSyncBatch(part);
          return run(halves[0]).then(function (left) {
            if (left.retry) return left;
            return run(halves[1]).then(function (right) {
              return {
                synced: left.synced.concat(right.synced),
                dropped: left.dropped.concat(right.dropped),
                retry: !!right.retry,
                status: right.retry ? right.status : (right.status || left.status),
              };
            });
          });
        }
        if (res.split || res.drop) {
          return { synced: [], dropped: handSyncIds(part), retry: false, status: res.status || 400 };
        }
        return { synced: [], dropped: [], retry: true, status: res.status || 0 };
      });
    }

    return run(batch);
  }

  function randomInstallId() {
    try {
      if (typeof crypto !== 'undefined' && crypto && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
      }
    } catch (e) { /* fall through */ }
    const bytes = [];
    for (let i = 0; i < 16; i++) bytes.push(Math.floor(Math.random() * 256));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = bytes.map((b) => ('0' + b.toString(16)).slice(-2)).join('');
    return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20);
  }

  function handSyncGmRequest() {
    if (typeof GM_xmlhttpRequest === 'function') return GM_xmlhttpRequest;
    try {
      if (typeof GM !== 'undefined' && GM) return GM.xmlHttpRequest || GM.xmlhttpRequest || null;
    } catch (e) { /* ignore */ }
    return null;
  }

  function sendHandSync(payload, transports) {
    const body = JSON.stringify(payload || {});
    const url = HAND_SYNC_URL;
    const gmFn = transports && Object.prototype.hasOwnProperty.call(transports, 'gmRequest')
      ? transports.gmRequest
      : handSyncGmRequest();
    const fetchFn = transports && Object.prototype.hasOwnProperty.call(transports, 'fetch')
      ? transports.fetch
      : (typeof fetch === 'function' ? fetch : null);

    function viaGm() {
      if (typeof gmFn !== 'function') return Promise.reject(new Error('GM_xmlhttpRequest unavailable'));
      return new Promise(function (resolve, reject) {
        try {
          gmFn({
            method: 'POST',
            url: url,
            headers: { 'Content-Type': 'application/json' },
            data: body,
            anonymous: true,
            timeout: 15000,
            onload: function (res) { resolve({ status: res && res.status, text: (res && res.responseText) || '' }); },
            onerror: function () { reject(new Error('network')); },
            ontimeout: function () { reject(new Error('timeout')); },
          });
        } catch (e) { reject(e); }
      });
    }

    function viaFetch() {
      if (typeof fetchFn !== 'function') return Promise.reject(new Error('fetch unavailable'));
      return fetchFn(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: body,
        credentials: 'omit',
      }).then(function (res) {
        const read = res && typeof res.text === 'function' ? res.text() : Promise.resolve((res && res.text) || '');
        return Promise.resolve(read).then(function (text) {
          return { status: res.status, text: text };
        });
      });
    }

    const first = typeof gmFn === 'function' ? viaGm : viaFetch;
    const second = first === viaGm ? viaFetch : viaGm;
    return first().catch(function () { return second(); }).then(function (res) {
      return interpretHandSyncResponse(res.status, res.text);
    }).catch(function () {
      return interpretHandSyncResponse(0, '');
    });
  }

  function parsePokerLogLine(line, seats) {
    const text = String(line || '').replace(/\s+/g, ' ').trim();
    if (!text) return null;
    const list = seats || [];
    let seat = null;
    for (let i = 0; i < list.length; i++) {
      const name = String((list[i] && list[i].name) || '').trim();
      if (name && text.indexOf(name) !== -1) {
        if (!seat || name.length > String(seat.name || '').length) seat = list[i];
      }
    }
    if (!seat) return null;
    let action = '';
    if (/\b(posts?|posted)\b/i.test(text) && /blind/i.test(text)) action = 'post';
    else if (/\ball[\s-]*in\b/i.test(text)) action = 'allin';
    else if (/\b(folds?|folded)\b/i.test(text)) action = 'fold';
    else if (/\b(checks?|checked)\b/i.test(text)) action = 'check';
    else if (/\b(raises?|raised)\b/i.test(text)) action = 'raise';
    else if (/\bbets?\b/i.test(text)) action = 'bet';
    else if (/\b(calls?|called)\b/i.test(text)) action = 'call';
    if (!action) return null;
    const amount = parseCurrency(text) || 0;
    return {
      seat: seat.id || seat.name || '',
      position: seat.position || '',
      name: seat.name || '',
      action,
      amount,
    };
  }

  function actionKey(entry) {
    return [entry.street, entry.seat, entry.action, entry.amount || 0].join('|');
  }

  function inferActionsFromSnaps(prev, snap) {
    const out = [];
    if (!snap) return out;
    const street = snap.street || streetFromBoard(snap.board);
    const potBefore = prev ? (Number(prev.pot) || 0) : (Number(snap.pot) || 0);
    const prevSeats = {};
    ((prev && prev.seats) || []).forEach((s) => { if (s && (s.id || s.name)) prevSeats[s.id || s.name] = s; });
    const prevMax = ((prev && prev.seats) || []).reduce((m, s) => Math.max(m, Number(s.bet) || 0), 0);
    const blinds = inferHandBlinds(snap);
    ((snap.seats) || []).forEach((seat) => {
      if (!seat || !(seat.name || seat.id)) return;
      const key = seat.id || seat.name;
      const before = prevSeats[key];
      const base = {
        street,
        seat: seat.id || seat.name || '',
        position: seat.position || '',
        name: seat.name || '',
        pot_before: potBefore,
      };
      if (before && !before.folded && seat.folded && !seat.inactive) {
        out.push(Object.assign({}, base, { action: 'fold', amount: 0 }));
      }
      const prevBet = before ? (Number(before.bet) || 0) : 0;
      const nextBet = Number(seat.bet) || 0;
      if (nextBet > prevBet) {
        const added = nextBet - prevBet;
        let action = 'call';
        const allIn = seat.stack === 0 || seat.stack === '0';
        if (allIn) action = 'allin';
        else if (street === 'preflop' && prevBet === 0 && (seat.position === 'SB' || seat.position === 'BB') && (nextBet === blinds.sb || nextBet === blinds.bb || nextBet <= blinds.bb)) action = 'post';
        else if (nextBet > prevMax) action = prevMax > 0 || street === 'preflop' ? 'raise' : 'bet';
        else action = 'call';
        if (street !== 'preflop' && prevMax === 0 && !allIn) action = 'bet';
        out.push(Object.assign({}, base, { action, amount: added }));
      }
    });
    if (prev && prev.street && snap.street && prev.street !== snap.street) {
      const prevStreetMax = ((prev.seats) || []).reduce((m, s) => Math.max(m, Number(s.bet) || 0), 0);
      ((prev.seats) || []).forEach((seat) => {
        if (!seat || seat.folded || seat.inactive) return;
        const now = ((snap.seats) || []).find((s) => (s.id || s.name) === (seat.id || seat.name));
        if (!now || now.folded) return;
        if ((Number(seat.bet) || 0) === 0 && prevStreetMax === 0) {
          out.push({
            street: prev.street,
            seat: seat.id || seat.name || '',
            position: seat.position || '',
            name: seat.name || '',
            action: 'check',
            amount: 0,
            pot_before: Number(prev.pot) || 0,
          });
        }
      });
    }
    return out;
  }

  function inferHeroAction(prev, snap) {
    const hero = heroSeatOf(snap);
    const prevHero = prev ? heroSeatOf(prev) : null;
    if (!hero) return { action: '', amount: 0 };
    if (hero.folded && !(prevHero && prevHero.folded)) return { action: 'fold', amount: 0 };
    const prevBet = prevHero ? (Number(prevHero.bet) || 0) : 0;
    const nextBet = Number(hero.bet) || 0;
    const toCall = prev && prev.actions ? (Number(prev.actions.callAmount) || 0) : 0;
    if (hero.stack === 0 && nextBet >= prevBet && (nextBet > prevBet || toCall > 0)) {
      return { action: 'allin', amount: Math.max(0, nextBet - prevBet) || toCall };
    }
    if (nextBet > prevBet) {
      const added = nextBet - prevBet;
      const prevMax = ((prev && prev.seats) || []).reduce((m, s) => Math.max(m, Number(s.bet) || 0), 0);
      if (toCall <= 0 && nextBet > prevMax) {
        return { action: snap.street === 'preflop' ? 'raise' : 'bet', amount: added };
      }
      if (nextBet > prevMax) return { action: 'raise', amount: added };
      return { action: 'call', amount: added };
    }
    if (prev && prev.actions && prev.actions.heroTurn && snap.actions && !snap.actions.heroTurn) {
      if (toCall <= 0) return { action: 'check', amount: 0 };
      return { action: 'call', amount: toCall };
    }
    return { action: '', amount: 0 };
  }

  function computeHandNet(startChips, endChips, topups) {
    if (startChips == null || endChips == null) return null;
    if (!Number.isFinite(Number(startChips)) || !Number.isFinite(Number(endChips))) return null;
    return Math.round(Number(endChips) - Number(startChips) - (Number(topups) || 0));
  }

  function collectShowdown(snap) {
    const board = (snap && snap.board) || [];
    const out = [];
    ((snap && snap.seats) || []).forEach((seat) => {
      if (!seat || !seat.cards || seat.cards.length < 2) return;
      out.push({
        seat: seat.id || seat.name || '',
        name: seat.name || '',
        cards: seat.cards.slice(0, 2),
        hand_desc: board.length >= 3 ? describeHand(seat.cards.slice(0, 2), board) : '',
      });
    });
    return out;
  }

  function createHandLogger(opts) {
    const options = opts && typeof opts === 'object' ? opts : {};
    const version = String(options.version || VERSION);
    const nowFn = typeof options.now === 'function' ? options.now : function () { return Date.now(); };
    let enabled = options.enabled !== false;
    let hands = evictHandLog(options.hands || [], options.cap, options.byteBudget);
    let current = null;
    let prev = null;
    let skipUntilNext = false;
    let seenLogs = {};
    let seenActions = {};
    let lastHeroKey = '';
    let lastBoardLen = 0;
    let lastTableKey = '';
    let startedThisSession = false;
    const actionClock = createActionClock();
    let lastObserveNow = 0;

    function rememberAction(entry) {
      if (!current || !entry || !entry.action) return;
      const key = actionKey(entry);
      if (seenActions[key]) return;
      seenActions[key] = true;
      const packed = Object.assign({}, entry);
      if (packed.ms == null && packed.action !== 'post') {
        const actor = { id: packed.seat, name: packed.name };
        const ms = actionClock.msFor(actor, lastObserveNow);
        if (ms > 0) packed.ms = ms;
      }
      current.actions.push(packed);
    }

    function closePending(heroMove) {
      if (!current || !current._pending || !current._pending.length) return;
      const move = heroMove || { action: '', amount: 0 };
      current._pending.forEach((idx) => {
        const d = current.decisions[idx];
        if (!d) return;
        if (!d.hero_action && move.action) {
          d.hero_action = move.action;
          d.hero_amount = move.amount || 0;
        }
      });
      current._pending = [];
    }

    function snapshotShowdown(snap) {
      if (!current || !snap) return;
      const shown = collectShowdown(snap);
      shown.forEach((row) => {
        if (!current.showdown.some((s) => s.seat === row.seat && (s.cards || []).join('') === (row.cards || []).join(''))) {
          current.showdown.push(row);
        }
      });
    }

    function trackTopup(snap) {
      if (!current) return;
      const chips = heroChips(heroSeatOf(snap));
      if (chips == null) return;
      if (current._lastChips != null && chips > current._lastChips + 1) {
        const hero = heroSeatOf(snap);
        const stillInHand = hero && snap.hero && snap.hero.length === 2 && !hero.folded;
        if (stillInHand) current._topups += chips - current._lastChips;
      }
      current._lastChips = chips;
      current._endChips = chips;
    }

    function finishHand(snap, reason) {
      if (!current) return null;
      closePending(inferHeroAction(prev, snap || prev || {}));
      if (snap) {
        snapshotShowdown(snap);
        trackTopup(snap);
        current.board = boardRecord(snap.board && snap.board.length ? snap.board : current._boardCards);
      }
      const hero = snap ? heroSeatOf(snap) : null;
      const folded = !!(current._heroFolded || (hero && hero.folded));
      const boardLen = ((snap && snap.board) || current._boardCards || []).length;
      const shown = (current.showdown || []).some((s) => s.cards && s.cards.length >= 2 && s.seat !== (current.hero && current.hero.seat));
      const wentShowdown = !folded && (boardLen >= 5 || shown);
      const endChips = current._endChips;
      const net = computeHandNet(current._startChips, endChips, current._topups);
      current.result = {
        net,
        showdown: wentShowdown,
        won_without_showdown: !folded && !wentShowdown,
      };
      if (reason === 'incomplete' || reason === 'table' || reason === 'reload') current.incomplete = true;
      const saved = publicHandRecord(current);
      saved._synced = false;
      saved._dropped = false;
      const dup = hands.some((h) => h.hand_id === saved.hand_id);
      current = null;
      seenLogs = {};
      seenActions = {};
      if (!dup && saved.hero && saved.hero.cards && saved.hero.cards.length === 2) {
        hands.push(saved);
        hands = evictHandLog(hands, options.cap, options.byteBudget);
        return saved;
      }
      return null;
    }

    function startHand(snap, tsMs) {
      const hero = heroSeatOf(snap) || {};
      const table = tableInfoFromSnap(snap);
      const ts = isoUtc(tsMs);
      const cards = (snap.hero || []).slice(0, 2);
      current = {
        hand_id: hashHandId(table, ts, cards, hero.id || hero.name || ''),
        ts,
        table,
        hero: {
          seat: hero.id || hero.name || '',
          position: hero.position || '',
          stack: hero.stack == null ? null : Number(hero.stack),
          cards,
        },
        board: boardRecord(snap.board),
        actions: [],
        decisions: [],
        showdown: [],
        result: { net: null, showdown: false, won_without_showdown: false },
        script_version: version,
        _pending: [],
        _startChips: heroChips(hero),
        _endChips: heroChips(hero),
        _lastChips: heroChips(hero),
        _topups: 0,
        _heroFolded: false,
        _boardCards: (snap.board || []).slice(),
      };
      seenLogs = {};
      seenActions = {};
      lastTableKey = tableKeyFromInfo(table);
      inferActionsFromSnaps(null, snap).forEach(rememberAction);
    }

    function maybeDecision(snap, ctx) {
      if (!current || !snap || !snap.actions || !snap.actions.heroTurn) return;
      const advice = ctx && ctx.advice;
      if (!advice || !advice.action || advice.action === 'WAIT') return;
      const hero = heroSeatOf(snap) || {};
      const rec = {
        street: snap.street || streetFromBoard(snap.board),
        pot: Number(snap.pot) || 0,
        to_call: Number(snap.actions.callAmount) || 0,
        stack: hero.stack == null ? null : Number(hero.stack),
        equity: advice.equity != null ? advice.equity : (ctx && ctx.equity),
        pot_odds: advice.odds != null ? advice.odds : 0,
        spr: advice.spr != null ? advice.spr : (ctx && ctx.spr),
        rec_action: advice.action,
        rec_amount: advice.amount == null ? 0 : advice.amount,
        reason: advice.reason || '',
        spot: advice.spot || '',
        chart: advice.chart || '',
        texture: advice.texture || '',
        villain_tags: (ctx && ctx.villainTags) ? ctx.villainTags.slice() : [],
        hero_action: '',
        hero_amount: 0,
      };
      const heroSeat = heroSeatOf(snap);
      const thinkMs = actionClock.msFor(heroSeat, lastObserveNow);
      if (thinkMs > 0) rec.ms = thinkMs;
      const last = current.decisions[current.decisions.length - 1];
      const sameTurn = last && current._pending && current._pending.length
        && last.street === rec.street && last.pot === rec.pot && last.to_call === rec.to_call
        && last.rec_action === rec.rec_action && last.rec_amount === rec.rec_amount;
      if (sameTurn) {
        current.decisions[current.decisions.length - 1] = Object.assign({}, last, rec, {
          hero_action: last.hero_action,
          hero_amount: last.hero_amount,
        });
        return;
      }
      current.decisions.push(rec);
      if (!current._pending) current._pending = [];
      current._pending.push(current.decisions.length - 1);
    }

    function observe(snap, ctx) {
      const context = ctx || {};
      lastObserveNow = context.now != null ? Number(context.now) : nowFn();
      if (!enabled) {
        if (snap) actionClock.observe(snap, lastObserveNow);
        current = null;
        prev = snap || prev;
        return null;
      }
      if (!snap) return null;
      const hero = heroSeatOf(snap);
      const heroCards = snap.hero || [];
      const heroKey = heroCards.join('');
      const boardLen = (snap.board || []).length;
      const table = tableInfoFromSnap(snap);
      const tableKey = tableKeyFromInfo(table);
      const sittingOut = !!(hero && hero.inactive && heroCards.length < 2);
      const newHand = heroKey && heroCards.length === 2 && heroKey !== lastHeroKey
        && (boardLen === 0 || lastBoardLen > boardLen);

      if (!startedThisSession && heroCards.length === 2 && boardLen > 0) {
        skipUntilNext = true;
      }
      startedThisSession = true;

      if (current) {
        if ((!current.table.bb && table.bb) || (!current.table.sb && table.sb)) {
          if (table.sb) current.table.sb = table.sb;
          if (table.bb) current.table.bb = table.bb;
          if (table.dealt) current.table.dealt = table.dealt;
        }
        const prevIds = ((prev && prev.seats) || []).map((s) => s.id || s.name).filter(Boolean);
        const nextIds = ((snap.seats) || []).map((s) => s.id || s.name).filter(Boolean);
        const overlap = nextIds.filter((id) => prevIds.indexOf(id) !== -1).length;
        const tableChanged = prevIds.length >= 2 && nextIds.length >= 2 && overlap < Math.min(prevIds.length, nextIds.length) / 2;
        const heroGone = !hero && current.hero && current.hero.cards && current.hero.cards.length === 2;
        if (tableChanged || heroGone) {
          const closed = finishHand(snap, 'table');
          lastHeroKey = heroKey || lastHeroKey;
          lastBoardLen = boardLen;
          prev = snap;
          return closed;
        }
      }

      if (current && newHand) {
        finishHand(prev || snap, 'complete');
      }

      if (!current && skipUntilNext) {
        if (newHand && boardLen === 0) skipUntilNext = false;
        else {
          lastHeroKey = heroKey || lastHeroKey;
          lastBoardLen = boardLen;
          prev = snap;
          return null;
        }
      }

      if (!current && !sittingOut && heroCards.length === 2 && (boardLen === 0 || newHand)) {
        startHand(snap, context.now != null ? context.now : nowFn());
      }

      if (current) {
        if (hero && hero.folded) current._heroFolded = true;
        if (boardLen) current._boardCards = (snap.board || []).slice();
        current.board = boardRecord(current._boardCards);
        inferActionsFromSnaps(prev, snap).forEach(rememberAction);
        (context.logLines || []).forEach((line) => {
          if (seenLogs[line]) return;
          seenLogs[line] = true;
          const parsed = parsePokerLogLine(line, snap.seats);
          if (!parsed) return;
          rememberAction({
            street: snap.street || streetFromBoard(snap.board),
            seat: parsed.seat,
            position: parsed.position,
            name: parsed.name,
            action: parsed.action,
            amount: parsed.amount,
            pot_before: prev ? (Number(prev.pot) || 0) : (Number(snap.pot) || 0),
          });
        });
        snapshotShowdown(snap);
        trackTopup(snap);
        maybeDecision(snap, context);
        if (prev && prev.actions && prev.actions.heroTurn && (!snap.actions || !snap.actions.heroTurn || (hero && hero.folded))) {
          closePending(inferHeroAction(prev, snap));
        }
      }

      let closed = null;
      const handOver = current && (
        (heroCards.length < 2 && boardLen === 0 && lastBoardLen >= 0 && lastHeroKey)
        || (hero && hero.inactive && current._heroFolded)
      );
      if (handOver && heroCards.length < 2 && boardLen === 0) {
        closed = finishHand(snap, 'complete');
      }

      lastHeroKey = heroKey || (heroCards.length < 2 && boardLen === 0 ? '' : lastHeroKey);
      lastBoardLen = boardLen;
      prev = snap;
      actionClock.observe(snap, lastObserveNow);
      return closed;
    }

    function setEnabled(next) {
      enabled = !!next;
      if (!enabled) current = null;
    }

    return {
      observe,
      setEnabled,
      isEnabled: function () { return enabled; },
      getHands: function () { return hands.slice(); },
      getPublicHands: function () { return hands.map(publicHandRecord).filter(Boolean); },
      exportPayload: function () { return exportHandLog(hands, version); },
      unsyncedHands: function () { return hands.filter((h) => h && !h._synced && !h._dropped); },
      takeBatch: function (limit) { return takeHandSyncBatch(hands, limit); },
      markSynced: function (ids) {
        const set = {};
        (ids || []).forEach((id) => { set[id] = true; });
        hands.forEach((h) => { if (h && set[h.hand_id]) h._synced = true; });
      },
      dropBatch: function (ids) {
        const set = {};
        (ids || []).forEach((id) => { set[id] = true; });
        hands.forEach((h) => { if (h && set[h.hand_id]) h._dropped = true; });
      },
      replaceHands: function (next) { hands = evictHandLog(next || [], options.cap, options.byteBudget); },
      current: function () { return current; },
      finishOpen: function (reason) { return finishHand(prev, reason || 'incomplete'); },
    };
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
    POSITIONS_BY_COUNT,
    handCode,
    expandRange,
    rangeHas,
    rangePercent,
    rangeCombos,
    openRangeFor,
    threeBetRange,
    isolateSizeBb,
    classifyBoardTexture,
    pickSizeTier,
    cbetPlan,
    mdfDefend,
    sprPlan,
    pushFoldAdvice,
    effectiveStack,
    buyInGuidance,
    stopLossState,
    sessionShouldReset,
    detectNoPreflopText,
    parseMaxBuyInText,
    detectPreflopSpot,
    fallbackRaiseLadder,
    raiseEventsFromLog,
    countTableLimpers,
    continueVsThreeBet,
    heroWasPreflopAggressor,
    heroIsInPosition,
    SESSION_IDLE_MS,
    computeEquity,
    clearEquityCache,
    computeOuts,
    analyzeBoardDanger,
    potOdds,
    callEV,
    spr,
    adviseAction,
    opponentRates,
    classifyOpponent,
    emptyPlayer,
    emptyTellStore,
    recordPlayerTiming,
    timingTellRead,
    recordPlayerBetSize,
    correlateBetSizeShowdown,
    sizingTellRead,
    noteBigLostPot,
    noteTiltSignals,
    decayTilt,
    resetHandTells,
    tiltTellRead,
    opponentTellTags,
    tellTightnessAdjust,
    createActionClock,
    seatToAct,
    TIMING_SAMPLE_MIN,
    TELL_WEIGHT_CAP,
    HAND_LOG_TOP_FIELDS,
    handLogTopFields,
    lruTouch,
    assignPositions,
    parseActionsFromTexts,
    resolveActionState,
    highlightTargetForAdvice,
    highlightClassForTarget,
    classifyActionLabel,
    seatInactive,
    seatFolded,
    seatInactiveLabel,
    parseTable,
    collectCards,
    streetFromBoard,
    remainingDeck,
    estimateVillainTightness,
    villainRangeAccept,
    recordShowdown,
    computeTableSoftness,
    compactHoleLabel,
    formatShowdownLine,
    extractSeatUserId,
    SHOWDOWN_CAP,
    MAX_PLAYERS,
    BUG_REPORT_XID, BUG_REPORT_MAIL_URL, BUG_REPORT_RING_MAX, BUG_REPORT_STASH_MS,
    BUG_REPORT_DISCORD_URL, BUG_REPORT_DISCORD_HOST,
    redactBugText, redactBugUrl, createBugRing, formatBugReport, isFreshBugStash, isBugMailCompose,
    applyBugWhatHappened, buildBugReportPayload, interpretBugReportResponse, sendBugReport,
    HAND_LOG_CAP, HAND_LOG_BYTE_BUDGET, HAND_SYNC_BATCH, HAND_SYNC_FEW, HAND_SYNC_INTERVAL_MS,
    HAND_SYNC_URL, HAND_SYNC_HOST, HAND_SHARE_NOTICE,
    hashHandId, inferHandBlinds, tableInfoFromSnap, boardRecord, publicHandRecord,
    evictHandLog, exportHandLog, buildHandSyncPayload, interpretHandSyncResponse,
    nextHandSyncDelay, shouldFlushHandSync, takeHandSyncBatch, splitHandSyncBatch, syncHandBatch,
    randomInstallId, sendHandSync,
    parsePokerLogLine, inferActionsFromSnaps, inferHeroAction, computeHandNet, collectShowdown,
    createHandLogger, readLogLines,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Core;
    return;
  }

  if (typeof document === 'undefined') return;
  const onMessagesPage = (function () {
    try { return /messages\.php/i.test(location.pathname); } catch (e) { return false; }
  }());
  const sid = (function () {
    try { return (new URLSearchParams(location.search).get('sid') || '').toLowerCase(); } catch (e) { return ''; }
  }());
  if (!onMessagesPage && sid && sid.indexOf('holdem') === 0 && sid !== 'holdem' && sid !== 'holdemfull') return;
  if (!onMessagesPage && document.getElementById('shark-poker-host')) return;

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

  function bugPlatformSummary() {
    var ua = '';
    var vw = 0;
    var vh = 0;
    try { ua = String(navigator.userAgent || ''); } catch (e) { ua = ''; }
    try { vw = Number(window.innerWidth) || 0; vh = Number(window.innerHeight) || 0; } catch (e2) { /* ignore */ }
    var pda = false;
    try { pda = !!(window.flutter_inappwebview || (typeof PDA_httpGet === 'function') || /TornPDA|tornpda/i.test(ua)); } catch (e3) { pda = false; }
    var handler = 'unknown';
    try { if (typeof GM_info !== 'undefined' && GM_info && GM_info.scriptHandler) handler = String(GM_info.scriptHandler); } catch (e4) { /* ignore */ }
    return (pda ? 'Torn PDA' : 'desktop') + '; flutter_inappwebview=' + (pda && window.flutter_inappwebview ? 'yes' : 'no') + '; handler=' + handler + '; viewport=' + vw + 'x' + vh + '; ua=' + ua.slice(0, 180);
  }

  function bugCopyText(text) {
    var value = String(text == null ? '' : text);
    try {
      if (typeof GM_setClipboard === 'function') {
        GM_setClipboard(value, 'text');
        return Promise.resolve(true);
      }
    } catch (e) { /* fall through */ }
    var clip = (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function')
      ? navigator.clipboard.writeText(value).then(function () { return true; }).catch(function () { return false; })
      : Promise.resolve(false);
    return clip.then(function (ok) {
      if (ok) return true;
      var ta = null;
      try {
        ta = document.createElement('textarea');
        ta.value = value;
        ta.setAttribute('readonly', '');
        ta.setAttribute('aria-hidden', 'true');
        ta.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;';
        (document.body || document.documentElement).appendChild(ta);
        ta.focus();
        ta.select();
        ta.setSelectionRange(0, value.length);
        return !!document.execCommand('copy');
      } catch (e2) {
        return false;
      } finally {
        if (ta && ta.parentNode) ta.parentNode.removeChild(ta);
      }
    });
  }

  function bugReadStash(cfg) {
    try {
      if (cfg.readStash) return cfg.readStash();
    } catch (e) { /* ignore */ }
    try {
      var raw = window.localStorage.getItem(cfg.stashKey);
      return raw ? JSON.parse(raw) : null;
    } catch (e2) { return null; }
  }

  function bugWriteStash(cfg, stash) {
    try { if (cfg.writeStash) cfg.writeStash(stash); } catch (e) { /* ignore */ }
    try { window.localStorage.setItem(cfg.stashKey, JSON.stringify(stash)); } catch (e2) { /* quota */ }
  }

  function bugClearStash(cfg) {
    try { if (cfg.clearStash) cfg.clearStash(); } catch (e) { /* ignore */ }
    try { window.localStorage.removeItem(cfg.stashKey); } catch (e2) { /* ignore */ }
  }

  function bugFillCompose(cfg, stash) {
    var tries = 0;
    (function poll() {
      var ed = document.querySelector('.editor-content[contenteditable="true"]') || document.querySelector('form textarea') || document.querySelector('textarea[name="message"]');
      var sub = document.querySelector('input[name="subject"]') || document.querySelector('#subject');
      if (!ed) {
        if (++tries < 40) { setTimeout(poll, 500); return; }
        return;
      }
      if (sub && !sub.value) sub.value = stash.subject || ('[BUG] ' + cfg.name + ' v' + cfg.version);
      if (ed.tagName === 'TEXTAREA') {
        if (!ed.value) ed.value = stash.body;
      } else if (!(ed.textContent || '').trim()) {
        var p = document.createElement('p');
        p.textContent = stash.body;
        ed.replaceChildren(p);
      }
      bugClearStash(cfg);
    })();
  }

  function bugMaybePrefillMail(cfg) {
    try {
      if (!cfg.core.isBugMailCompose(String(location.href || ''))) return;
    } catch (e) { return; }
    var stash = bugReadStash(cfg);
    if (!cfg.core.isFreshBugStash(stash, Date.now())) return;
    bugFillCompose(cfg, stash);
  }

  function createBugReporter(cfg) {
    var errorRing = cfg.core.createBugRing(cfg.core.BUG_REPORT_RING_MAX);
    var requestRing = cfg.core.createBugRing(cfg.core.BUG_REPORT_RING_MAX);
    var modal = null;

    function secrets() {
      try { return cfg.secrets ? cfg.secrets() : []; } catch (e) { return []; }
    }

    function recordError(kind, message, code) {
      errorRing.push({
        time: new Date().toISOString(),
        kind: kind || 'error',
        code: code == null ? '' : code,
        message: cfg.core.redactBugText(message == null ? '' : String(message), secrets()),
      });
    }

    function recordRequest(info) {
      var row = info && typeof info === 'object' ? info : {};
      requestRing.push({
        time: new Date().toISOString(),
        kind: 'request',
        path: cfg.core.redactBugUrl(row.path || row.url || '', secrets()),
        status: row.status,
        code: row.code,
        message: cfg.core.redactBugText(row.message || '', secrets()),
      });
    }

    function buildReport() {
      var state = {};
      try { state = cfg.state ? cfg.state() : {}; } catch (e) { state = { state_error: true }; }
      return cfg.core.formatBugReport({
        script: cfg.name,
        version: cfg.version,
        time_utc: new Date().toISOString(),
        url: String((typeof location !== 'undefined' && location.href) || ''),
        platform: bugPlatformSummary(),
        key_configured: cfg.keyConfigured ? !!cfg.keyConfigured() : false,
        state: state,
        recent_errors: errorRing.list(),
        recent_requests: requestRing.list(),
      }, secrets());
    }

    function closeModal() {
      if (modal && modal.parentNode) modal.parentNode.removeChild(modal);
      modal = null;
    }

    function reportWithDescription(report, description) {
      return cfg.core.applyBugWhatHappened(report, description, secrets());
    }

    function currentPlayer() {
      try {
        var value = cfg.player ? cfg.player() : '';
        return value == null ? '' : String(value);
      } catch (e) { return ''; }
    }

    function rememberReport(report) {
      bugWriteStash(cfg, {
        at: Date.now(),
        subject: '[BUG] ' + cfg.name + ' v' + cfg.version,
        body: report,
      });
    }

    function showModal(report, copied) {
      closeModal();
      var host = cfg.mount || document.body;
      modal = document.createElement('div');
      modal.setAttribute('data-bug-report-modal', cfg.id || 'bug');
      modal.setAttribute('role', 'dialog');
      modal.setAttribute('aria-modal', 'true');
      modal.setAttribute('aria-label', 'Report a bug');
      modal.style.cssText = 'position:fixed;inset:0;z-index:2147483646;background:rgba(0,0,0,.55);display:flex;align-items:flex-end;justify-content:center;padding:12px;box-sizing:border-box;';
      var box = document.createElement('div');
      box.style.cssText = 'width:min(520px,100%);max-height:min(88vh,720px);overflow:auto;background:#1b242c;color:#f4f7f8;border:1px solid #4a5f6e;border-radius:12px;padding:12px;font:14px/1.4 system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;box-sizing:border-box;';
      var title = document.createElement('strong');
      title.textContent = 'Report a bug';
      title.style.cssText = 'display:block;margin:0 0 8px;font-size:16px;';
      var note = document.createElement('p');
      note.setAttribute('role', 'status');
      note.setAttribute('aria-live', 'polite');
      note.style.cssText = 'margin:0 0 8px;';
      note.textContent = copied
        ? 'Describe what happened, then send to Discord. Copy diagnostics or Torn Mail still work if send fails.'
        : 'Clipboard copy failed. You can still send to Discord, or select the report and copy it yourself.';
      var whatLabel = document.createElement('label');
      var whatId = (cfg.id || 'bug') + '-bug-what';
      whatLabel.setAttribute('for', whatId);
      whatLabel.textContent = 'What happened?';
      whatLabel.style.cssText = 'display:block;margin:0 0 4px;font-size:13px;';
      var what = document.createElement('textarea');
      what.id = whatId;
      what.setAttribute('aria-label', 'What happened?');
      what.setAttribute('placeholder', 'Optional. Short description.');
      what.setAttribute('maxlength', '1000');
      what.maxLength = 1000;
      what.rows = 3;
      what.style.cssText = 'box-sizing:border-box;width:100%;min-height:64px;max-height:120px;margin:0 0 4px;padding:8px;font:14px/1.35 system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;background:#10161b;color:#e8eef1;border:1px solid #4a5f6e;border-radius:8px;resize:vertical;';
      var whatCount = document.createElement('div');
      whatCount.setAttribute('aria-live', 'polite');
      whatCount.style.cssText = 'margin:0 0 8px;font-size:12px;color:#9bb0bd;';
      function refreshWhatCount() {
        whatCount.textContent = String(what.value.length) + ' / 1000';
      }
      refreshWhatCount();
      what.addEventListener('input', refreshWhatCount);
      var area = document.createElement('textarea');
      area.readOnly = true;
      area.value = report;
      area.setAttribute('aria-label', 'Redacted bug report');
      area.style.cssText = 'box-sizing:border-box;width:100%;min-height:140px;margin:0 0 8px;padding:8px;font:12px/1.35 ui-monospace,SFMono-Regular,Menlo,monospace;white-space:pre-wrap;background:#10161b;color:#e8eef1;border:1px solid #4a5f6e;border-radius:8px;';
      var row = document.createElement('div');
      row.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;';
      function btn(label) {
        var b = document.createElement('button');
        b.type = 'button';
        b.textContent = label;
        b.style.cssText = 'min-height:44px;padding:0 12px;border-radius:8px;border:1px solid #4a5f6e;background:#2d3e4b;color:#f4f7f8;cursor:pointer;';
        return b;
      }
      function composedReport() {
        var next = reportWithDescription(report, what.value);
        area.value = next;
        rememberReport(next);
        return next;
      }
      var sendBtn = btn('Send to Discord');
      sendBtn.setAttribute('data-bug-report-send', cfg.id || 'bug');
      sendBtn.style.cssText = 'min-height:44px;padding:0 12px;border-radius:8px;border:1px solid #c9a227;background:#c9a227;color:#1a1406;cursor:pointer;font-weight:700;';
      sendBtn.addEventListener('click', function () {
        if (sendBtn.disabled) return;
        var diagnostics = composedReport();
        sendBtn.disabled = true;
        note.textContent = 'Sending bug report...';
        cfg.core.sendBugReport({
          script: cfg.name,
          version: cfg.version,
          description: what.value,
          diagnostics: diagnostics,
          player: currentPlayer(),
        }, secrets()).then(function (result) {
          note.textContent = result && result.message
            ? result.message
            : 'Could not send the bug report. Use Copy diagnostics or Open Torn Mail.';
          if (!(result && result.ok)) sendBtn.disabled = false;
        }).catch(function () {
          note.textContent = 'Could not send the bug report. Use Copy diagnostics or Open Torn Mail.';
          sendBtn.disabled = false;
        });
      });
      var copyBtn = btn('Copy diagnostics');
      copyBtn.addEventListener('click', function () {
        bugCopyText(composedReport()).then(function (ok) {
          note.textContent = ok ? 'Diagnostics copied.' : 'Copy failed. Select the report and copy it yourself.';
        });
      });
      var mail = document.createElement('a');
      mail.href = cfg.core.BUG_REPORT_MAIL_URL;
      mail.target = '_blank';
      mail.rel = 'noopener noreferrer';
      mail.textContent = 'Open Torn Mail to OGChigs';
      mail.style.cssText = 'min-height:44px;padding:0 12px;border-radius:8px;border:1px solid #4a5f6e;background:#2d3e4b;color:#f4f7f8;display:inline-flex;align-items:center;text-decoration:none;';
      mail.addEventListener('click', function () { composedReport(); });
      var closeBtn = btn('Close');
      closeBtn.addEventListener('click', closeModal);
      row.appendChild(sendBtn);
      row.appendChild(copyBtn);
      row.appendChild(mail);
      row.appendChild(closeBtn);
      box.appendChild(title);
      box.appendChild(note);
      box.appendChild(whatLabel);
      box.appendChild(what);
      box.appendChild(whatCount);
      box.appendChild(area);
      box.appendChild(row);
      modal.appendChild(box);
      modal.addEventListener('click', function (ev) { if (ev.target === modal) closeModal(); });
      modal.addEventListener('keydown', function (ev) { if (ev.key === 'Escape') closeModal(); });
      host.appendChild(modal);
      try { what.focus(); } catch (e) { /* ignore */ }
    }

    function openReport() {
      var report = buildReport();
      rememberReport(report);
      return bugCopyText(report).then(function (ok) {
        showModal(report, ok);
        return ok;
      });
    }

    function makeButton() {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = 'Report a bug';
      b.setAttribute('aria-label', 'Report a bug');
      b.setAttribute('data-bug-report-btn', cfg.id || 'bug');
      b.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        openReport();
      });
      return b;
    }

    try {
      window.addEventListener('error', function (ev) {
        var file = String((ev && ev.filename) || '');
        var msg = String((ev && ev.message) || 'Script error');
        if (file && /torn\.com/i.test(file) && !/user\.js|tampermonkey|violentmonkey|userscripts/i.test(file)) return;
        recordError('uncaught', msg);
      });
      window.addEventListener('unhandledrejection', function (ev) {
        var reason = ev && ev.reason;
        var msg = reason && reason.message ? reason.message : String(reason || 'Unhandled rejection');
        recordError('unhandledrejection', msg, reason && reason.code);
      });
    } catch (e) { /* ignore */ }

    bugMaybePrefillMail(cfg);
    try {
      window.addEventListener('hashchange', function () { bugMaybePrefillMail(cfg); });
      window.addEventListener('pageshow', function () { bugMaybePrefillMail(cfg); });
    } catch (e2) { /* ignore */ }

    return {
      recordError: recordError,
      recordRequest: recordRequest,
      buildReport: buildReport,
      openReport: openReport,
      makeButton: makeButton,
      prefillMail: function () { bugMaybePrefillMail(cfg); },
    };
  }

  const bugReporter = createBugReporter({
    core: Core,
    id: 'shark',
    name: 'Shark',
    version: Core.VERSION,
    stashKey: PREFIX + 'bugReport',
    secrets: function () { return []; },
    keyConfigured: function () { return false; },
    state: function () {
      return {
        mode: settings.mode,
        iterations: settings.iterations,
        highlightAction: settings.highlightAction !== false,
        shareHands: settings.shareHands !== false,
        debug: !!settings.debug,
        expanded: !!settings.expanded,
        tracked_players: profileStore && profileStore.order ? profileStore.order.length : 0,
        session_hands: session.hands,
      };
    },
    readStash: function () { return storeGet('bugReport', null); },
    writeStash: function (stash) { storeSet('bugReport', stash); },
    clearStash: function () { storeSet('bugReport', null); },
  });

  if (onMessagesPage) return;

  const settings = Object.assign({
    mode: 'balanced',
    iterations: 2500,
    debug: false,
    expanded: false,
    highlightAction: true,
    shareHands: true,
    showTells: true,
    bankroll: '',
    stopLossBuyIns: '',
    pos: null,
  }, storeGet('settings', {}));
  if (settings.highlightAction == null) settings.highlightAction = true;
  if (settings.shareHands == null) settings.shareHands = true;
  if (settings.showTells == null) settings.showTells = true;
  if (storeGet('settings', {}).shareHands == null) storeSet('settings', settings);

  let profileStore = storeGet('profiles', { players: {}, order: [] });
  if (!profileStore.players) profileStore = { players: {}, order: [] };

  function loadSession() {
    const saved = storeGet('session', null);
    const now = Date.now();
    if (saved && typeof saved === 'object' && !sessionShouldReset(saved.lastActive, now)) {
      return {
        hands: Number(saved.hands) || 0,
        startStack: saved.startStack == null ? null : Number(saved.startStack),
        stack: saved.stack == null ? null : Number(saved.stack),
        lastHeroKey: '',
        lastBoardLen: 0,
        handOpen: false,
        counted: {},
        seenLogs: {},
        dirty: false,
        lastActive: Number(saved.lastActive) || now,
      };
    }
    return {
      hands: 0,
      startStack: null,
      stack: null,
      lastHeroKey: '',
      lastBoardLen: 0,
      handOpen: false,
      counted: {},
      seenLogs: {},
      dirty: false,
      lastActive: now,
    };
  }

  const session = loadSession();

  function saveSession() {
    session.lastActive = Date.now();
    storeSet('session', {
      hands: session.hands,
      startStack: session.startStack,
      stack: session.stack,
      lastActive: session.lastActive,
    });
  }

  let installId = storeGet('installId', '');
  if (!installId || typeof installId !== 'string') {
    installId = randomInstallId();
    storeSet('installId', installId);
  }
  let noticeDismissed = !!storeGet('handShareNotice', false);
  let storedHands = storeGet('hands', []);
  if (!Array.isArray(storedHands)) storedHands = [];
  const handLogger = createHandLogger({
    version: VERSION,
    enabled: settings.shareHands !== false,
    hands: storedHands,
  });
  let syncNote = '';
  let syncTimer = 0;
  let syncInFlight = false;
  let syncFailures = 0;
  let lastSyncAt = Date.now();
  let lastHeroTornId = null;

  function saveHands() {
    const hands = evictHandLog(handLogger.getHands(), HAND_LOG_CAP, HAND_LOG_BYTE_BUDGET);
    handLogger.replaceHands(hands);
    storeSet('hands', hands);
  }

  function heroTornIdFromSnap(snap) {
    const hero = snap && (snap.seats || []).find((s) => s.isHero);
    const raw = hero && hero.userId ? Number(hero.userId) : NaN;
    if (Number.isFinite(raw) && raw >= 100) {
      lastHeroTornId = raw;
      return raw;
    }
    return lastHeroTornId;
  }

  function villainTagsFromSnap(snap) {
    return ((snap && snap.seats) || [])
      .filter((s) => !s.isHero && !s.folded && !s.inactive)
      .map((s) => classifyOpponent(profileStore.players[playerKey(s)] || emptyPlayer(s.name)))
      .filter(Boolean);
  }

  function scheduleHandSync(reason) {
    if (settings.shareHands === false) return;
    const unsynced = handLogger.unsyncedHands();
    const due = shouldFlushHandSync(unsynced.length, Date.now() - lastSyncAt, reason);
    if (!due) {
      if (!syncTimer && unsynced.length) {
        syncTimer = window.setTimeout(function () {
          syncTimer = 0;
          flushHandSync('timer');
        }, Math.max(1000, HAND_SYNC_INTERVAL_MS - (Date.now() - lastSyncAt)));
      }
      return;
    }
    flushHandSync(reason);
  }

  function flushHandSync(reason) {
    if (settings.shareHands === false) return;
    if (syncInFlight) return;
    const batch = handLogger.takeBatch(HAND_SYNC_BATCH);
    if (!batch.length) return;
    if (reason !== 'hide' && reason !== 'unload' && !shouldFlushHandSync(handLogger.unsyncedHands().length, Date.now() - lastSyncAt, reason) && reason !== 'retry') {
      return;
    }
    syncInFlight = true;
    syncHandBatch(batch, {
      client: {
        version: VERSION,
        install_id: installId,
        torn_id: lastHeroTornId,
      },
    }).then(function (result) {
      syncInFlight = false;
      lastSyncAt = Date.now();
      if (result && result.synced && result.synced.length) handLogger.markSynced(result.synced);
      if (result && result.dropped && result.dropped.length) {
        handLogger.dropBatch(result.dropped);
        syncNote = 'Some hands could not be sent. They stay on this device.';
      } else if (result && !result.retry) {
        syncNote = '';
      }
      if ((result && result.synced && result.synced.length) || (result && result.dropped && result.dropped.length)) {
        saveHands();
      }
      if (result && result.retry) {
        syncFailures += 1;
        const wait = nextHandSyncDelay(syncFailures);
        if (syncTimer) window.clearTimeout(syncTimer);
        syncTimer = window.setTimeout(function () {
          syncTimer = 0;
          flushHandSync('retry');
        }, wait);
        if (settings.expanded && tab === 'settings') renderDrawer();
        return;
      }
      syncFailures = 0;
      if (handLogger.unsyncedHands().length) scheduleHandSync('few');
      if (settings.expanded && tab === 'settings') renderDrawer();
    }).catch(function () {
      syncInFlight = false;
      syncFailures += 1;
      const wait = nextHandSyncDelay(syncFailures);
      if (syncTimer) window.clearTimeout(syncTimer);
      syncTimer = window.setTimeout(function () {
        syncTimer = 0;
        flushHandSync('retry');
      }, wait);
    });
  }

  function observeHandLog(snap) {
    heroTornIdFromSnap(snap);
    if (settings.shareHands === false) {
      handLogger.setEnabled(false);
      return;
    }
    handLogger.setEnabled(true);
    const before = handLogger.getHands().length;
    handLogger.observe(snap, {
      advice: lastAdvice,
      equity: lastEquity && lastEquity.equity,
      spr: lastAdvice && lastAdvice.spr,
      villainTags: villainTagsFromSnap(snap),
      logLines: readLogLines(document),
    });
    if (handLogger.getHands().length !== before) {
      saveHands();
      scheduleHandSync('few');
    } else if (handLogger.unsyncedHands().length) {
      scheduleHandSync('timer');
    }
  }

  let lastSnap = null;
  let lastPreflopSpot = null;
  let lastAdvice = null;
  let lastEquity = null;
  let lastOuts = null;
  let lastEval = null;
  let lastDanger = { score: 0, flags: [], warning: '' };
  let lastSoftness = { score: 50, label: 'NEUTRAL', avgVpip: 0.3, fishCount: 0, trackedCount: 0 };
  let tickTimer = 0;
  let observer = null;
  const tellClock = createActionClock();

  function saveSettings() { storeSet('settings', settings); }
  function saveProfiles() { storeSet('profiles', profileStore); }

  function playerKey(seat) {
    return (seat.name || seat.id || '').trim() || seat.id;
  }

  function getPlayer(seat) {
    const key = playerKey(seat);
    if (!key) return null;
    if (!profileStore.players[key]) profileStore.players[key] = emptyPlayer(seat.name || key);
    ensureTells(profileStore.players[key]);
    lruTouch(profileStore, key);
    profileStore.players[key].lastSeen = Date.now();
    if (seat.name) profileStore.players[key].name = seat.name;
    if (seat.userId) profileStore.players[key].userId = seat.userId;
    return profileStore.players[key];
  }

  function inferStreetBets(snap) {
    const bets = snap.seats.map((s) => s.bet || 0);
    const maxBet = bets.length ? Math.max.apply(null, bets) : 0;
    return { maxBet };
  }

  function inferBigBlind(snap) {
    const bbSeat = (snap.seats || []).find((s) => s.position === 'BB');
    if (bbSeat && bbSeat.bet > 0 && snap.street === 'preflop') return bbSeat.bet;
    const posted = (snap.seats || []).map((s) => s.bet || 0).filter((n) => n > 0).sort((a, b) => a - b);
    if (snap.street === 'preflop' && posted.length >= 2) return posted[posted.length - 1] > posted[0] ? posted[1] || posted[0] : posted[0];
    if (bbSeat && bbSeat.bet > 0) return bbSeat.bet;
    return 0;
  }

  function activeVillainProfiles(snap) {
    return (snap.seats || [])
      .filter((s) => !s.isHero && !s.folded && !s.inactive && (s.name || s.id))
      .map((s) => profileStore.players[playerKey(s)] || emptyPlayer(s.name || s.id));
  }

  function pickPrimaryVillain(snap) {
    const villains = (snap.seats || []).filter((s) => !s.isHero && !s.folded && !s.inactive && (s.name || s.id));
    if (!villains.length) return null;
    let best = villains[0];
    villains.forEach((s) => {
      if ((s.bet || 0) > (best.bet || 0)) best = s;
    });
    const player = profileStore.players[playerKey(best)] || emptyPlayer(best.name || best.id);
    return {
      name: best.name || best.id,
      tag: classifyOpponent(player),
      player,
      seat: best,
    };
  }

  function maybeRecordShowdowns(snap) {
    if (!snap || snap.board.length < 5) return;
    let wrote = false;
    (snap.seats || []).forEach((seat) => {
      if (seat.isHero || !seat.cards || seat.cards.length < 2) return;
      const player = getPlayer(seat);
      if (!player) return;
      const added = recordShowdown(player, {
        ts: Date.now(),
        cards: seat.cards.slice(0, 2),
        board: snap.board.slice(0, 5),
        handDesc: describeHand(seat.cards.slice(0, 2), snap.board),
        pot: snap.pot || 0,
      });
      if (added) {
        correlateBetSizeShowdown(player, seat.cards.slice(0, 2), snap.board.slice(0, 5));
        wrote = true;
      }
    });
    if (wrote) saveProfiles();
  }

  function updateProfiles(prev, snap) {
    const boardLen = snap.board.length;
    const heroKey = snap.hero.join('');
    const newHand = heroKey && heroKey !== session.lastHeroKey && snap.hero.length === 2 && (boardLen === 0 || session.lastBoardLen > boardLen);
    if (newHand) {
      session.hands += 1;
      saveSession();
      session.handOpen = true;
      session.counted = {};
      session.seenLogs = {};
      snap.seats.forEach((seat) => {
        if (seat.isHero || seat.folded || seat.inactive) return;
        const p = getPlayer(seat);
        if (!p) return;
        if (p.tells && p.tells.hand && p.tells.hand.startStack != null && seat.stack != null) {
          const lost = Number(p.tells.hand.startStack) - Number(seat.stack);
          const rebuy = Number(seat.stack) > Number(p.tells.hand.startStack) + Math.max(50, (Number(snap.maxBuyIn) || 0) * 0.4);
          noteBigLostPot(p, lost, prev && prev.pot, snap.maxBuyIn);
          const rates = opponentRates(p);
          const recentMs = (p.tells.hand.timedMs || []);
          const avgMs = recentMs.length ? recentMs.reduce((a, b) => a + b, 0) / recentMs.length : 0;
          noteTiltSignals(p, {
            vpipUp: rates.hands >= 12 && rates.vpip >= 0.42,
            aggressionUp: rates.afq >= 0.48,
            faster: avgMs > 0 && avgMs < TIMING_FAST_MS,
            rebuy,
          });
        }
        decayTilt(p);
        resetHandTells(p, seat.stack);
        p.hands += 1;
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
        if (prevSeat && seat.bet > (prevSeat.bet || 0) && snap.street === 'preflop') {
          const kind = seat.bet > inferStreetBets(prev).maxBet ? 'raise' : 'call';
          const timed = tellClock.msFor(seat, Date.now()) || tellClock.msFor(prevSeat, Date.now());
          if (timed) recordPlayerTiming(p, 'preflop', kind, timed);
          session.dirty = true;
        }
      }
      if (prevSeat) {
        if (seat.bet > prevSeat.bet && snap.street !== 'preflop') {
          let kind = 'call';
          if (prevSeat.bet < inferStreetBets(prev).maxBet) p.calls += 1;
          else if (seat.bet > inferStreetBets(prev).maxBet) {
            p.raises += 1;
            kind = 'raise';
          } else {
            p.bets += 1;
            kind = 'bet';
          }
          const added = (seat.bet || 0) - (prevSeat.bet || 0);
          recordPlayerBetSize(p, snap.street, added, prev.pot || snap.pot);
          const timed = tellClock.msFor(seat, Date.now()) || tellClock.msFor(prevSeat, Date.now());
          if (timed) recordPlayerTiming(p, snap.street, kind, timed);
          session.dirty = true;
        }
        if (seat.folded && !prevSeat.folded) {
          if (maxBet > (seat.bet || 0)) {
            p.facedBet += 1;
            p.foldToBet += 1;
          }
          const timedFold = tellClock.msFor(seat, Date.now()) || tellClock.msFor(prevSeat, Date.now());
          if (timedFold) recordPlayerTiming(p, snap.street, 'fold', timedFold);
          session.dirty = true;
        } else if (!seat.folded && seat.bet > prevSeat.bet && inferStreetBets(prev).maxBet > prevSeat.bet) {
          p.facedBet += 1;
          session.dirty = true;
        } else if (!seat.folded && snap.street !== 'preflop' && prev.street === snap.street
          && (seat.bet || 0) === (prevSeat.bet || 0) && prevSeat.isTurn && !seat.isTurn) {
          const timedCheck = tellClock.msFor(prevSeat, Date.now());
          if (timedCheck) recordPlayerTiming(p, snap.street, 'check', timedCheck);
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
    const now = Date.now();
    if (sessionShouldReset(session.lastActive, now)) {
      session.hands = 0;
      session.startStack = null;
      session.stack = null;
    }
    const hero = snap.seats.find((s) => s.isHero);
    if (hero && hero.stack != null) {
      if (session.startStack == null) session.startStack = hero.stack;
      session.stack = hero.stack;
      saveSession();
    }
  }

  function currentBuyIn(snap) {
    const maxBuy = Number(snap && snap.maxBuyIn) || 0;
    if (maxBuy > 0) return maxBuy;
    const bb = inferBigBlind(snap || { seats: [], street: 'preflop' });
    return bb > 0 ? bb * 200 : 0;
  }

  function sessionPnl() {
    return (session.stack != null && session.startStack != null) ? session.stack - session.startStack : 0;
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
    const facingRaise = snap.actions.callAmount > 0 && (
      (snap.street === 'preflop' && snap.pot > snap.actions.callAmount * 2) || snap.street !== 'preflop'
    );
    const facing3Bet = snap.street === 'preflop' && snap.actions.callAmount > 0 && snap.pot > snap.actions.callAmount * 3.2;
    const profiles = activeVillainProfiles(snap);
    lastEquity = computeEquity({
      hero: snap.hero,
      board: snap.board,
      opponents: snap.activeVillains,
      iterations: settings.iterations,
      timeBudgetMs: 40,
      facingRaise,
      facing3Bet,
      street: snap.street,
      villainProfiles: profiles,
    });
    lastOuts = computeOuts(snap.hero, snap.board);
    lastDanger = analyzeBoardDanger(snap.hero, snap.board);
    lastSoftness = computeTableSoftness(snap.seats, profileStore);
    const made = snap.board.length >= 3 ? evaluateHand(snap.hero.concat(snap.board)) : { category: 0, name: preflopTier(snap.hero) };
    const desc = describeHand(snap.hero, snap.board);
    lastEval = { name: made.name, desc, category: made.category };
    const tier = positionAdjust(preflopTier(snap.hero), heroSeat.position);
    const bigBlind = inferBigBlind(snap);
    const villainStacks = (snap.seats || [])
      .filter((s) => !s.isHero && !s.folded && !s.inactive)
      .map((s) => (s.stack || 0) + (s.bet || 0));
    const effStack = effectiveStack((heroSeat.stack || 0) + (heroSeat.bet || 0), villainStacks);
    const sprVal = spr(effStack, snap.pot);
    const primary = pickPrimaryVillain(snap);
    const villainTags = (snap.seats || [])
      .filter((s) => !s.isHero && !s.folded && !s.inactive)
      .map((s) => classifyOpponent(profileStore.players[playerKey(s)] || emptyPlayer(s.name)))
      .filter(Boolean);
    const maxBet = inferStreetBets(snap).maxBet;
    const logLines = (typeof document !== 'undefined') ? readLogLines(document) : (snap.logLines || []);
    let preflopSpot = detectPreflopSpot(snap, bigBlind, { logLines, actions: snap.preflopActions || snap.actionLog || [] });
    if (snap.street === 'preflop') lastPreflopSpot = preflopSpot;
    else if (lastPreflopSpot) preflopSpot = lastPreflopSpot;
    const inPosition = heroIsInPosition(snap.seats, heroSeat);
    const dealt = snap.dealt || (snap.seats || []).filter((s) => s && (s.name || s.id) && !s.inactive).length;
    const primaryPlayer = primary && primary.player ? primary.player : null;
    const primaryRates = primaryPlayer ? opponentRates(primaryPlayer) : null;
    const shows = (primaryPlayer && primaryPlayer.showdowns) || [];
    let bluffShowdowns = 0;
    let valueShowdowns = 0;
    shows.forEach((entry) => {
      const label = compactHoleLabel(entry.cards || []);
      if (!label) return;
      if (rangeHas('22+,ATs+,KJs+,QJs,AJo+,KQo', label)) valueShowdowns += 1;
      else bluffShowdowns += 1;
    });
    const stationLimpers = (preflopSpot.limperSeats || []).some((seat) => {
      const tag = classifyOpponent(profileStore.players[playerKey(seat)] || emptyPlayer(seat.name));
      return tag === 'CALLING STATION' || tag === 'FISH';
    });
    lastAdvice = adviseAction({
      equity: lastEquity.equity,
      pot: snap.pot,
      callAmount: snap.actions.callAmount,
      canCheck: !!snap.actions.canCheck && !snap.actions.facingAllIn,
      facingAllIn: !!snap.actions.facingAllIn,
      street: snap.street,
      boardLength: snap.board.length,
      board: snap.board,
      boardCards: snap.board,
      handCategory: made.category,
      handDesc: desc,
      mode: settings.mode,
      tier,
      position: heroSeat.position,
      villainTags,
      primaryVillain: primary,
      spr: sprVal,
      cleanOuts: lastOuts.cleanOuts,
      boardDanger: lastDanger,
      bigBlind,
      stack: heroSeat.stack,
      heroBet: heroSeat.bet,
      heroCards: snap.hero,
      unopened: snap.street === 'preflop' && maxBet <= (bigBlind || maxBet) && !preflopSpot.limpers,
      seatCount: dealt,
      dealt,
      effectiveStack: effStack,
      inPosition,
      opponents: snap.activeVillains,
      limpers: preflopSpot.limpers,
      openerPos: preflopSpot.openerPos,
      facingRaise: preflopSpot.facingRaise,
      facing3Bet: preflopSpot.facing3Bet,
      facing4Bet: preflopSpot.facing4Bet,
      preflopSpot,
      noPreflop: !!snap.noPreflop,
      loosePassive: tableLooksLoosePassive(lastSoftness, villainTags),
      softness: lastSoftness,
      stationLimpers,
      villainAfq: primaryRates ? primaryRates.afq : null,
      villainFoldToBet: primaryRates ? primaryRates.foldToBet : null,
      bluffShowdowns,
      valueShowdowns,
      heroIsAggressor: snap.street !== 'preflop' && heroWasPreflopAggressor(preflopSpot, heroSeat),
    });
    lastAdvice.spr = sprVal;
    lastAdvice.tier = codeOrTier(snap.hero, tier);
    lastAdvice.position = heroSeat.position || '--';
    lastAdvice.danger = lastDanger;
    lastAdvice.softness = lastSoftness;
    lastAdvice.texture = lastAdvice.texture || (snap.board.length >= 3 ? classifyBoardTexture(snap.board).texture : '');
  }

  function codeOrTier(hero, tier) {
    const code = handCode(hero);
    return code || tier || '--';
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
    '.danger { display: inline-block; margin: 6px 0; padding: 2px 8px; border-radius: 99px; font-weight: 700; font-size: 11px; background: #3f2e10; color: #fbbf24; }',
    '.danger.hot { background: #4a1512; color: #fca5a5; }',
    '.soft { display: inline-block; padding: 1px 7px; border-radius: 99px; font-size: 10px; font-weight: 800; letter-spacing: .04em; }',
    '.soft.JUICY, .soft.SOFT { background: #14532d; color: #bbf7d0; }',
    '.soft.NEUTRAL { background: #3f3a32; color: #f4efe4; }',
    '.soft.TOUGH { background: #3f2e10; color: #fbbf24; }',
    '.soft.SHARKTANK { background: #4a1512; color: #fca5a5; }',
    '.show { color: #d6c7a1; font-size: 11px; margin: 2px 0 6px; }',
    '.tell { display: block; color: #d6c7a1; font-size: 10px; line-height: 1.3; white-space: normal; margin-top: 2px; }',
    'td.tellcell { white-space: normal; }',
    '.tablehead { display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; }',
    'select, input[type="text"], input[type="number"] { width: 100%; min-height: 36px; background: #221c14; color: #f4efe4; border: 1px solid #3d3424; border-radius: 8px; padding: 0 8px; }',
    '.reason { margin-top: 6px; font-size: 13px; line-height: 1.4; }',
    '.stop { color: #fecaca; background: #4a1512; border-radius: 8px; padding: 8px; margin-top: 8px; font-weight: 700; }',
    '.note { width: 100%; margin-top: 4px; }',
    '.debug { white-space: pre-wrap; font: 10px/1.3 ui-monospace, SFMono-Regular, Menlo, monospace; color: #d6c7a1; }',
    '.drawerhead { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 8px; }',
    '.drawerhead b { font-size: 15px; letter-spacing: .04em; }',
    '.badges { position: fixed; inset: 0; pointer-events: none; z-index: 2147482000; }',
    '.badge { position: absolute; pointer-events: none; font: 10px/1 system-ui, sans-serif; padding: 2px 5px; border-radius: 6px; background: rgba(20,17,13,.88); color: #f4efe4; border: 1px solid #c9a227; }',
    '.notice { margin-top: 6px; width: min(390px, calc(100vw - 12px)); background: #16130f; border: 1px solid #c9a227; border-radius: 12px; padding: 8px; }',
    '.notice p { margin: 0 0 8px; }',
    '.notice button, .sharebtn { min-height: 40px; width: 100%; border-radius: 8px; border: 1px solid #c9a227; background: #c9a227; color: #1a1406; font-weight: 700; cursor: pointer; }',
    'label.share { display: flex; align-items: flex-start; gap: 8px; margin: 8px 0; }',
    'label.share input { margin-top: 3px; }',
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
  const softEl = h('span', { class: 'soft NEUTRAL' }, '');
  softEl.hidden = true;
  const expBtn = h('button', { class: 'exp', type: 'button' }, 'Expand');
  pill.append(actEl, eqEl, oddsEl, outsEl, softEl, expBtn);
  const drawer = h('div', { class: 'drawer' });
  drawer.hidden = true;
  const notice = h('div', { class: 'notice' });
  const noticeText = h('p');
  noticeText.textContent = HAND_SHARE_NOTICE;
  const noticeOk = h('button', { type: 'button' }, 'OK');
  notice.append(noticeText, noticeOk);
  notice.hidden = noticeDismissed;
  wrap.append(pill, notice, drawer);
  const badges = h('div', { class: 'badges' });
  shadow.append(wrap, badges);
  document.documentElement.appendChild(host);

  const PAGE_HIGHLIGHT_CSS = [
    '@keyframes shark-btn-pulse { 0%, 100% { filter: brightness(1); } 50% { filter: brightness(1.12); } }',
    '.shark-btn-highlight { outline-offset: 2px; animation: shark-btn-pulse 1.4s ease-in-out infinite; }',
    '.shark-btn-highlight-fold { outline: 2px solid #ef4444 !important; box-shadow: 0 0 0 2px rgba(239,68,68,.35), 0 0 14px rgba(239,68,68,.85) !important; }',
    '.shark-btn-highlight-check { outline: 2px solid #3b82f6 !important; box-shadow: 0 0 0 2px rgba(59,130,246,.35), 0 0 14px rgba(59,130,246,.85) !important; }',
    '.shark-btn-highlight-call { outline: 2px solid #22c55e !important; box-shadow: 0 0 0 2px rgba(34,197,94,.35), 0 0 14px rgba(34,197,94,.85) !important; }',
    '.shark-btn-highlight-raise { outline: 2px solid #f59e0b !important; box-shadow: 0 0 0 2px rgba(245,158,11,.35), 0 0 14px rgba(245,158,11,.9) !important; }',
  ].join('\n');
  let pageHighlightStyle = document.getElementById('shark-poker-highlight-style');
  if (!pageHighlightStyle) {
    pageHighlightStyle = document.createElement('style');
    pageHighlightStyle.id = 'shark-poker-highlight-style';
    pageHighlightStyle.textContent = PAGE_HIGHLIGHT_CSS;
    (document.head || document.documentElement).appendChild(pageHighlightStyle);
  }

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
      const tellTags = (settings.showTells !== false && p) ? opponentTellTags(p) : [];
      if (!tag && !(p && p.note) && !tellTags.length) return;
      const rect = seat.el.getBoundingClientRect();
      const badge = h('div', { class: 'badge' });
      badge.textContent = (tag || (tellTags[0] ? tellTags[0] : 'NOTE')) + (p && p.hands ? ' ' + p.hands + 'h' : '');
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
    if (lastDanger && lastDanger.warning) {
      const chip = h('div', { class: 'danger' + (lastDanger.score >= 3 ? ' hot' : '') });
      chip.textContent = lastDanger.warning;
      box.append(chip);
    }
    box.append(h('div', { class: 'row' }, h('span', { class: 'muted' }, 'SPR'), h('b', {}, lastAdvice && Number.isFinite(lastAdvice.spr) ? lastAdvice.spr.toFixed(1) : '--')));
    box.append(h('div', { class: 'row' }, h('span', { class: 'muted' }, 'Position'), h('b', {}, (lastAdvice && lastAdvice.position) || '--')));
    box.append(h('div', { class: 'row' }, h('span', { class: 'muted' }, 'Hole'), h('b', {}, (lastAdvice && lastAdvice.tier) || '--')));
    const reasonEl = h('div', { class: 'reason' });
    reasonEl.textContent = (lastAdvice && lastAdvice.reason) || '';
    box.append(reasonEl);
    if (lastAdvice && lastAdvice.sizing) box.append(h('div', { class: 'muted' }, 'Size ' + lastAdvice.sizing));
    if (settings.showTells !== false && lastSnap) {
      const primary = pickPrimaryVillain(lastSnap);
      const tellTags = primary && primary.player ? opponentTellTags(primary.player) : [];
      if (tellTags.length) {
        const tellEl = h('div', { class: 'tell' });
        tellEl.textContent = (primary.name || 'Villain') + ': ' + tellTags.join(' · ');
        box.append(tellEl);
      }
    }
    const buy = currentBuyIn(snap);
    const guide = buyInGuidance(parseCurrency(settings.bankroll) || Number(settings.bankroll), buy);
    if (guide.text) box.append(h('div', { class: guide.label === 'risky' ? 'warn' : 'muted' }, guide.text));
    const stop = stopLossState({
      stopLossBuyIns: Number(settings.stopLossBuyIns),
      buyIn: buy,
      sessionPnl: sessionPnl(),
    });
    if (stop.hit) {
      const warn = h('div', { class: 'stop' });
      warn.textContent = stop.text;
      box.append(warn);
    }
    return box;
  }

  function renderTableTab() {
    const snap = lastSnap || { seats: [] };
    const box = h('div');
    const softness = lastSoftness || computeTableSoftness(snap.seats, profileStore);
    const headRow = h('div', { class: 'tablehead' });
    headRow.append(h('b', {}, 'Table'));
    const badge = h('span', { class: 'soft ' + String(softness.label || 'NEUTRAL').replace(' ', '') });
    badge.textContent = (softness.label || 'NEUTRAL') + ' ' + String(softness.score);
    headRow.append(badge);
    box.append(headRow);
    box.append(h('div', { class: 'muted' }, 'Avg VPIP ' + pct(softness.avgVpip) + ' · Fish ' + softness.fishCount + ' · Tracked ' + softness.trackedCount));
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
      nameTd.textContent = (seat.name || seat.id || 'Unknown') + (seat.inactiveLabel ? ' · ' + seat.inactiveLabel : (seat.folded ? ' · Folded' : ''));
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
      if (settings.showTells !== false) {
        const tellTags = opponentTellTags(p);
        if (tellTags.length) {
          const tellEl = h('div', { class: 'tell' });
          tellEl.textContent = tellTags.join(' · ');
          tagTd.append(tellEl);
        }
      }
      tagTd.className = 'tellcell';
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
      const shows = (p.showdowns || []).slice().reverse();
      if (shows.length) {
        const showRow = h('tr');
        const showTd = h('td', { colspan: '6', class: 'show' });
        showTd.textContent = shows.map((entry) => formatShowdownLine(entry)).join('  ·  ');
        showRow.append(showTd);
        table.append(showRow);
      }
    });
    box.append(table);
    return box;
  }

  function renderSettingsTab() {
    const box = h('div');
    box.append(h('div', { class: 'note' }, 'No Torn API key is required. Shark reads only the Hold\'em table already on this page and never calls the Torn API.'));
    const shareLabel = h('label', { class: 'share' });
    const share = h('input', { type: 'checkbox' });
    share.checked = settings.shareHands !== false;
    share.addEventListener('change', function () {
      settings.shareHands = share.checked;
      saveSettings();
      handLogger.setEnabled(settings.shareHands !== false);
      if (settings.shareHands !== false) scheduleHandSync('few');
      renderDrawer();
    });
    shareLabel.append(share, document.createTextNode(' Share my hands to improve Shark'));
    box.append(shareLabel);
    box.append(h('div', { class: 'muted' }, 'When this is on, Shark saves the hands you play and sends them to Deepwater. No API keys or passwords are sent.'));
    const tellLabel = h('label', { class: 'share' });
    const tellToggle = h('input', { type: 'checkbox' });
    tellToggle.checked = settings.showTells !== false;
    tellToggle.addEventListener('change', function () {
      settings.showTells = tellToggle.checked;
      saveSettings();
      renderDrawer();
    });
    tellLabel.append(tellToggle, document.createTextNode(' Show opponent tells'));
    box.append(tellLabel);
    box.append(h('div', { class: 'muted' }, 'Timing, bet size, and tilt tags stay on this device and need a decent sample before they appear.'));
    const savedCount = handLogger.getHands().length;
    box.append(h('div', { class: 'row' }, h('span', { class: 'muted' }, 'Saved hands'), h('b', {}, String(savedCount))));
    const exportBtn = h('button', { class: 'sharebtn', type: 'button' }, 'Export hands');
    exportBtn.addEventListener('click', function () {
      const payload = JSON.stringify(handLogger.exportPayload());
      bugCopyText(payload).then(function (ok) {
        syncNote = ok ? 'Hands copied as JSON.' : 'Copy failed. Try again.';
        renderDrawer();
      });
    });
    box.append(exportBtn);
    if (syncNote) box.append(h('div', { class: 'muted' }, syncNote));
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
    box.append(h('div', { class: 'muted' }, 'Bankroll (optional)'));
    const bankroll = h('input', { type: 'text', maxlength: '16', placeholder: 'Example: 50m' });
    bankroll.value = settings.bankroll || '';
    bankroll.addEventListener('change', function () {
      settings.bankroll = String(bankroll.value || '').trim();
      saveSettings();
      renderDrawer();
    });
    box.append(bankroll);
    box.append(h('div', { class: 'muted' }, 'Session stop-loss in buy-ins (optional)'));
    const stopInput = h('input', { type: 'text', maxlength: '8', placeholder: 'Example: 3' });
    stopInput.value = settings.stopLossBuyIns || '';
    stopInput.addEventListener('change', function () {
      settings.stopLossBuyIns = String(stopInput.value || '').trim();
      saveSettings();
      renderDrawer();
    });
    box.append(stopInput);
    const buy = currentBuyIn(lastSnap);
    const guide = buyInGuidance(parseCurrency(settings.bankroll) || Number(settings.bankroll), buy);
    if (guide.text) box.append(h('div', { class: guide.label === 'risky' ? 'warn' : 'muted' }, guide.text));
    const pnl = sessionPnl();
    box.append(h('div', { class: 'row' }, h('span', { class: 'muted' }, 'Session hands'), h('b', {}, String(session.hands))));
    box.append(h('div', { class: 'row' }, h('span', { class: 'muted' }, 'Session P&L'), h('b', {}, formatMoney(pnl))));
    const stop = stopLossState({
      stopLossBuyIns: Number(settings.stopLossBuyIns),
      buyIn: buy,
      sessionPnl: pnl,
    });
    if (stop.hit) {
      const warn = h('div', { class: 'stop' });
      warn.textContent = stop.text;
      box.append(warn);
    }
    if (session.startStack && session.stack && session.stack >= session.startStack * 1.5 && session.stack - session.startStack >= 100000) {
      box.append(h('div', { class: 'warn' }, 'Stack grew a lot this session. Watch for muggers when you leave the table.'));
    }
    const reset = h('button', { type: 'button' }, 'Reset Stats');
    reset.addEventListener('click', function () {
      profileStore = { players: {}, order: [] };
      session.hands = 0;
      session.startStack = session.stack;
      saveProfiles();
      saveSession();
      renderDrawer();
    });
    box.append(reset);
    const reportBtn = bugReporter.makeButton();
    reportBtn.style.minHeight = '40px';
    box.append(reportBtn);
    const hlLabel = h('label');
    const hl = h('input', { type: 'checkbox' });
    hl.checked = settings.highlightAction !== false;
    hl.addEventListener('change', function () {
      settings.highlightAction = hl.checked;
      saveSettings();
      applyActionHighlight(lastSnap, lastAdvice);
    });
    hlLabel.append(hl, document.createTextNode(' Highlight action button'));
    box.append(hlLabel);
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

  function clearActionHighlights() {
    qsa(document, '.shark-btn-highlight').forEach((btn) => {
      HIGHLIGHT_CLASSES.forEach((cls) => btn.classList.remove(cls));
    });
  }

  function applyActionHighlight(snap, advice) {
    clearActionHighlights();
    if (!settings.highlightAction) return;
    if (!snap || !snap.actions || !snap.actions.heroTurn) return;
    if (!advice || !advice.action || advice.action === 'WAIT') return;
    if (!snap.hero || snap.hero.length < 2) return;
    const target = highlightTargetForAdvice(advice, snap.actions);
    const colorClass = highlightClassForTarget(target);
    const btn = target && snap.actions.buttons ? snap.actions.buttons[target] : null;
    if (!btn || !colorClass) return;
    btn.classList.add('shark-btn-highlight', colorClass);
  }

  function renderDrawer() {
    while (drawer.firstChild) drawer.removeChild(drawer.firstChild);
    const head = h('div', { class: 'drawerhead' });
    head.append(h('b', {}, 'Shark'), h('span', { class: 'muted' }, 'v' + VERSION), bugReporter.makeButton());
    drawer.append(head);
    const tabs = h('div', { class: 'tabs' });
    [['hand', 'Live Hand'], ['table', 'Table'], ['settings', 'Settings']].forEach((pair) => {
      const btn = h('button', { type: 'button', class: tab === pair[0] ? 'on' : '' });
      btn.append(document.createTextNode(pair[1]));
      btn.addEventListener('click', function () {
        tab = pair[0];
        renderDrawer();
      });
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
    const stop = stopLossState({
      stopLossBuyIns: Number(settings.stopLossBuyIns),
      buyIn: currentBuyIn(lastSnap),
      sessionPnl: sessionPnl(),
    });
    if (stop.hit) setText(eqEl, 'Stop-loss hit');
    setText(expBtn, settings.expanded ? 'Close' : 'Expand');
    if (settings.expanded && lastSoftness && lastSoftness.label) {
      softEl.hidden = false;
      softEl.className = 'soft ' + String(lastSoftness.label).replace(' ', '');
      setText(softEl, lastSoftness.label);
    } else {
      softEl.hidden = true;
    }
    drawer.hidden = !settings.expanded;
    if (settings.expanded) renderDrawer();
  }

  function tick(force) {
    const snap = parseTable(document);
    const changed = force || !lastSnap || snap.hero.join() !== lastSnap.hero.join() || snap.board.join() !== lastSnap.board.join() || snap.pot !== lastSnap.pot || snap.activeVillains !== lastSnap.activeVillains || (snap.actions.callAmount !== lastSnap.actions.callAmount) || snap.actions.canCheck !== lastSnap.actions.canCheck;
    updateProfiles(lastSnap, snap);
    tellClock.observe(snap, Date.now());
    updateSession(snap);
    maybeRecordShowdowns(snap);
    lastSnap = snap;
    if (changed) analyze(snap);
    else lastSoftness = computeTableSoftness(snap.seats, profileStore);
    observeHandLog(snap);
    renderPill();
    renderBadges(snap);
    applyActionHighlight(snap, lastAdvice);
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

  noticeOk.addEventListener('click', function (ev) {
    ev.preventDefault();
    ev.stopPropagation();
    noticeDismissed = true;
    notice.hidden = true;
    storeSet('handShareNotice', true);
  });

  function flushHandsOnLeave() {
    if (settings.shareHands === false) return;
    flushHandSync('hide');
  }
  window.addEventListener('pagehide', flushHandsOnLeave);
  window.addEventListener('beforeunload', flushHandsOnLeave);
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') flushHandsOnLeave();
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

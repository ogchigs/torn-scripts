// ==UserScript==
// @name         Marlin - Torn Stock Desk
// @namespace    marlin
// @version      1.0.0
// @description  Deepwater Services stock sell advisor for Torn: forecasts each stock from its own price history and tells you what to sell, how many shares, and for how much profit. Advice only, never trades.
// @author       OGChigs
// @updateURL    https://raw.githubusercontent.com/ogchigs/torn-scripts/main/marlin.user.js
// @downloadURL  https://raw.githubusercontent.com/ogchigs/torn-scripts/main/marlin.user.js
// @match        https://www.torn.com/*
// @match        https://torn.com/*
// @run-at       document-idle
// @noframes
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_setClipboard
// @grant        GM_xmlhttpRequest
// @grant        GM_registerMenuCommand
// @connect      api.torn.com
// @connect      deepwater-discord-bot.grassyknoll.workers.dev
// ==/UserScript==
//
// Marlin is display and analysis only. It never clicks, fills in an input, or trades for you.
//
// Compliance notes (Torn Scripting Abuse rule + API ToS):
//   * Data comes only from the official API (api.torn.com). No requests to the Torn website.
//   * API calls are read-only GET, made only while the tab is visible, capped at 30 a minute,
//     and stopped if the key is rejected.
//   * The API key and all history stay on this device. Bug reports go to Discord only when you tap Send.
//
// The forecast: Torn stocks drift back toward their 30-day average. Fitted on about 4 years of
// daily prices for all 36 stocks and checked on the half of the history it was not fitted on.
// It gives odds, not certainties. See docs/superpowers/specs/2026-12-27-marlin-stock-desk-design.md.
//
// Compatible with Tampermonkey / Violentmonkey and Torn PDA (GM_* shims, PDA_httpGet or fetch, localStorage).

(function () {
  'use strict';

  // =====================================================================
  // CORE: pure model, holdings maths and verdicts (Node-tested)
  // =====================================================================
  const Core = (function () {
    const VERSION = '1.0.0';
    const DAY_SEC = 86400;
    const WINDOW = 30;            // days in the "normal range" window
    const MIN_DAYS = 20;          // daily closes needed inside the window for a signal
    const HIST_KEEP_DAYS = 400;   // daily closes kept per stock
    const SELL_FEE = 0.001;       // Torn takes 0.1% of a sale
    const SENSITIVITY = { aggressive: 1, balanced: 1.5, patient: 2 };
    const WATCH_MARGIN = 0.5;     // WATCH starts this far under the sell threshold
    const LEVEL_Z = 1;            // HIGH at or above +1, LOW at or below -1
    // Chance the price is lower in H days = sigmoid(a + b*z). Expected return = c0 + k*gap.
    const MODEL = {
      3: { a: -0.1664, b: 0.1975, c0: 0.000665, k: -0.1274 },
      7: { a: -0.2479, b: 0.2958, c0: 0.001494, k: -0.2678 },
      14: { a: -0.3477, b: 0.3156, c0: 0.002677, k: -0.3726 },
    };
    const HORIZONS = [3, 7, 14];
    const DOT = ' \u00b7 ';
    const DEFAULT_SETTINGS = { sensitivity: 'balanced', protectBlocks: true, rowBadges: true };

    function num(v) {
      const n = typeof v === 'number' ? v : parseFloat(v);
      return Number.isFinite(n) ? n : NaN;
    }

    function isPlainObject(v) {
      return !!v && typeof v === 'object' && !Array.isArray(v);
    }

    // ---- settings ----
    function mergeSettings(saved) {
      const src = isPlainObject(saved) ? saved : {};
      return {
        sensitivity: Object.prototype.hasOwnProperty.call(SENSITIVITY, src.sensitivity) ? src.sensitivity : DEFAULT_SETTINGS.sensitivity,
        protectBlocks: typeof src.protectBlocks === 'boolean' ? src.protectBlocks : DEFAULT_SETTINGS.protectBlocks,
        rowBadges: typeof src.rowBadges === 'boolean' ? src.rowBadges : DEFAULT_SETTINGS.rowBadges,
      };
    }

    // ---- formatting ----
    function fmtMoney(n) {
      const v = num(n);
      if (!Number.isFinite(v)) return '$?';
      const sign = v < 0 ? '-' : '';
      const a = Math.abs(v);
      if (a >= 1e9) return sign + '$' + (a / 1e9).toFixed(2) + 'b';
      if (a >= 1e6) return sign + '$' + (a / 1e6).toFixed(1) + 'm';
      if (a >= 1e3) return sign + '$' + (a / 1e3).toFixed(1) + 'k';
      return sign + '$' + Math.round(a);
    }

    function fmtShares(n) {
      const v = num(n);
      if (!Number.isFinite(v)) return '?';
      return String(Math.round(v)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    }

    function fmtPct(x, digits) {
      const v = num(x);
      if (!Number.isFinite(v)) return '?%';
      return (v * 100).toFixed(digits || 0) + '%';
    }

    function fmtPrice(n) {
      const v = num(n);
      if (!Number.isFinite(v)) return '$?';
      return '$' + v.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    }

    // ---- daily history ----
    function dayOf(tsSec) {
      return Math.floor(num(tsSec) / DAY_SEC);
    }

    // store: { [day]: [tsSec, price] }. One close per UTC day; the latest point of the day wins.
    function mergeDaily(store, points) {
      const out = {};
      if (isPlainObject(store)) {
        Object.keys(store).forEach(function (k) {
          const row = store[k];
          if (Array.isArray(row) && Number.isFinite(num(row[0])) && num(row[1]) > 0) out[k] = [num(row[0]), num(row[1])];
        });
      }
      let newest = -Infinity;
      (Array.isArray(points) ? points : []).forEach(function (p) {
        if (!p || typeof p !== 'object') return;
        const ts = num(p.timestamp);
        const price = num(p.price);
        if (!Number.isFinite(ts) || !(price > 0)) return;
        const d = dayOf(ts);
        const cur = out[d];
        if (!cur || ts >= cur[0]) out[d] = [ts, price];
      });
      Object.keys(out).forEach(function (k) { if (Number(k) > newest) newest = Number(k); });
      if (Number.isFinite(newest)) {
        Object.keys(out).forEach(function (k) { if (Number(k) < newest - HIST_KEEP_DAYS) delete out[k]; });
      }
      return out;
    }

    // Closes for the WINDOW days ending on `today`, oldest first, missing days skipped.
    function windowCloses(store, today, livePrice) {
      const out = [];
      const src = isPlainObject(store) ? store : {};
      for (let d = today - WINDOW + 1; d <= today; d++) {
        if (d === today && num(livePrice) > 0) { out.push(num(livePrice)); continue; }
        const row = src[d];
        if (Array.isArray(row) && num(row[1]) > 0) out.push(num(row[1]));
      }
      return out;
    }

    // ---- signal and forecast ----
    function signal(closes) {
      const xs = (Array.isArray(closes) ? closes : []).map(num).filter(function (v) { return v > 0; });
      const n = xs.length;
      if (n < MIN_DAYS) return null;
      const price = xs[n - 1];
      let sum = 0;
      for (let i = 0; i < n; i++) sum += xs[i];
      const mean = sum / n;
      let sq = 0;
      for (let i = 0; i < n; i++) sq += (xs[i] - mean) * (xs[i] - mean);
      const sd = Math.sqrt(sq / n);
      const flat = !(sd > mean * 1e-9);
      return {
        z: flat ? 0 : (price - mean) / sd,
        gap: flat ? 0 : (price - mean) / price,
        mean: mean,
        sd: flat ? 0 : sd,
        n: n,
      };
    }

    function forecast(sig, h) {
      const m = MODEL[h];
      if (!m || !sig) return null;
      const z = num(sig.z);
      const gap = num(sig.gap);
      return {
        pDown: 1 / (1 + Math.exp(-(m.a + m.b * (Number.isFinite(z) ? z : 0)))),
        expReturn: m.c0 + m.k * (Number.isFinite(gap) ? gap : 0),
      };
    }

    // How often "at or above sellZ" was followed by a lower close h days later, in this stock's own history.
    function trackRecord(store, sellZ, h) {
      const src = isPlainObject(store) ? store : {};
      let hits = 0;
      let n = 0;
      Object.keys(src).forEach(function (k) {
        const d = Number(k);
        const now = src[d];
        const later = src[d + h];
        if (!Array.isArray(now) || !Array.isArray(later)) return;
        const sig = signal(windowCloses(src, d));
        if (!sig || sig.z < sellZ) return;
        n++;
        if (num(later[1]) < num(now[1])) hits++;
      });
      return { hits: hits, n: n };
    }

    // ---- holdings ----
    // Active stocks: n increments need R * (2^n - 1) shares. Passive stocks: one block of R.
    function protectedShares(shares, requirement, passive) {
      const s = Math.floor(num(shares));
      const r = Math.floor(num(requirement));
      if (!(s > 0) || !(r > 0) || s < r) return 0;
      if (passive) return r;
      let total = r;
      let step = r;
      while (total + step * 2 <= s) { step *= 2; total += step; }
      return total;
    }

    // Which purchases to sell: cheapest first, never one that would sell at a loss, at most maxShares.
    function lotPlan(transactions, price, maxShares) {
      const net = num(price) * (1 - SELL_FEE);
      const plan = { shares: 0, profit: 0, proceeds: 0, lots: [] };
      let left = Math.floor(num(maxShares));
      if (!(left > 0) || !(net > 0) || !Array.isArray(transactions)) return plan;
      const lots = transactions.filter(function (t) {
        return t && num(t.shares) > 0 && num(t.price) > 0 && num(t.price) < net;
      }).map(function (t) {
        return { shares: Math.floor(num(t.shares)), price: num(t.price), timestamp: num(t.timestamp) };
      }).sort(function (a, b) { return a.price - b.price; });
      for (let i = 0; i < lots.length && left > 0; i++) {
        const take = Math.min(lots[i].shares, left);
        const profit = take * (net - lots[i].price);
        plan.lots.push({ shares: take, price: lots[i].price, timestamp: lots[i].timestamp, profit: profit });
        plan.shares += take;
        plan.profit += profit;
        left -= take;
      }
      plan.proceeds = plan.shares * net;
      return plan;
    }

    function oddsText(f) {
      if (!f) return '';
      return f.pDown >= 0.5
        ? fmtPct(f.pDown) + ' chance lower in 7d'
        : fmtPct(1 - f.pDown) + ' chance higher in 7d';
    }

    function levelOf(sig) {
      if (!sig) return 'NA';
      if (sig.z >= LEVEL_Z) return 'HIGH';
      if (sig.z <= -LEVEL_Z) return 'LOW';
      return 'MID';
    }

    // stock: {id, acronym, name, price, requirement, passive}; holding: {shares, transactions} or null.
    function advise(stock, holding, sig, settings) {
      const st = stock || {};
      const cfg = mergeSettings(settings);
      const price = num(st.price);
      const held = holding ? Math.max(0, Math.floor(num(holding.shares)) || 0) : 0;
      const f7 = forecast(sig, 7);
      const out = {
        id: st.id, acronym: st.acronym || '', name: st.name || '', price: price,
        verdict: 'NONE', level: levelOf(sig), z: sig ? sig.z : null,
        held: held, value: held * (price > 0 ? price : 0),
        shares: 0, profit: 0, proceeds: 0, lots: [],
        protectedShares: 0, sellable: 0, breaksBlock: false,
        pDown7: f7 ? f7.pDown : null,
        forecasts: { 3: forecast(sig, 3), 7: f7, 14: forecast(sig, 14) },
        text: '',
      };
      const odds = oddsText(f7);

      if (!(held > 0)) {
        out.text = sig ? odds : 'Building price history';
        return out;
      }

      const blockNow = protectedShares(held, st.requirement, st.passive);
      out.protectedShares = cfg.protectBlocks ? blockNow : 0;
      out.sellable = held - out.protectedShares;

      if (!sig) {
        out.verdict = 'NODATA';
        out.text = 'Building price history';
        return out;
      }

      const tx = Array.isArray(holding.transactions)
        ? holding.transactions.filter(function (t) { return t && num(t.shares) > 0 && num(t.price) > 0; })
        : [];
      const costKnown = tx.length > 0;
      const plan = lotPlan(tx, price, out.sellable);
      const canSell = out.sellable > 0 && (costKnown ? plan.shares > 0 : true);
      const sellZ = SENSITIVITY[cfg.sensitivity];

      function holdOrWait() {
        if (out.sellable <= 0) {
          out.verdict = 'HOLD';
          out.text = 'HOLD' + DOT + 'block protected';
        } else if (sig.z <= -LEVEL_Z) {
          out.verdict = 'WAIT';
          out.text = 'WAIT' + DOT + odds;
        } else if (!canSell) {
          out.verdict = 'WAIT';
          out.text = 'WAIT' + DOT + 'below your buy price' + (sig.z < sellZ - WATCH_MARGIN ? DOT + odds : '');
        } else {
          out.verdict = 'HOLD';
          out.text = 'HOLD' + DOT + odds;
        }
      }

      if (sig.z >= sellZ && canSell) {
        out.verdict = 'SELL';
        if (costKnown) {
          out.shares = plan.shares;
          out.profit = plan.profit;
          out.proceeds = plan.proceeds;
          out.lots = plan.lots;
        } else {
          out.shares = out.sellable;
          out.profit = null;
          out.proceeds = out.sellable * price * (1 - SELL_FEE);
        }
        out.breaksBlock = protectedShares(held - out.shares, st.requirement, st.passive) < blockNow;
        out.text = 'SELL ' + fmtShares(out.shares) + DOT
          + (out.profit == null ? 'profit unknown' : '+' + fmtMoney(out.profit) + ' profit')
          + DOT + odds + (out.breaksBlock ? DOT + 'breaks benefit block' : '');
      } else if (sig.z >= sellZ - WATCH_MARGIN && sig.z < sellZ && canSell) {
        out.verdict = 'WATCH';
        out.shares = costKnown ? plan.shares : out.sellable;
        out.profit = costKnown ? plan.profit : null;
        out.proceeds = costKnown ? plan.proceeds : out.sellable * price * (1 - SELL_FEE);
        out.lots = plan.lots;
        out.text = 'WATCH' + DOT + 'nearly high' + DOT + odds;
      } else {
        holdOrWait();
      }
      return out;
    }

    function rankAdvice(list) {
      const order = { SELL: 0, WATCH: 1 };
      return (Array.isArray(list) ? list.slice() : []).sort(function (a, b) {
        const oa = Object.prototype.hasOwnProperty.call(order, a.verdict) ? order[a.verdict] : 2;
        const ob = Object.prototype.hasOwnProperty.call(order, b.verdict) ? order[b.verdict] : 2;
        if (oa !== ob) return oa - ob;
        if (oa < 2) return (num(b.profit) || 0) - (num(a.profit) || 0);
        return (num(b.value) || 0) - (num(a.value) || 0);
      });
    }

    return {
      VERSION, DAY_SEC, WINDOW, MIN_DAYS, HIST_KEEP_DAYS, SELL_FEE, SENSITIVITY, WATCH_MARGIN, LEVEL_Z,
      MODEL, HORIZONS, DOT, DEFAULT_SETTINGS,
      num, mergeSettings, fmtMoney, fmtShares, fmtPct, fmtPrice,
      dayOf, mergeDaily, windowCloses, signal, forecast, trackRecord,
      protectedShares, lotPlan, oddsText, levelOf, advise, rankAdvice,
    };
  })();

  // Node test hook (never true inside a userscript manager).
  if (typeof module !== 'undefined' && module.exports) { module.exports = Core; return; }
  if (typeof window === 'undefined') return;
})();

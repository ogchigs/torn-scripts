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
// Marlin is display and analysis only. It never clicks, types or trades on the stock market.
// The one thing it ever fills in is your own bug report, in Torn Mail, after you tap Open Torn Mail.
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
    const HIST_FALLBACK_DAYS = 60;  // kept instead when the device cannot store the full history
    const PRICE_STALE_MS = 5 * 60 * 1000;   // prices refresh every minute; older than this pauses advice
    const HOLD_STALE_MS = 15 * 60 * 1000;   // holdings refresh every 5 minutes at most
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
    const API_LIMIT = 30;                 // self-imposed cap, well under Torn's 100 a minute
    const API_WINDOW_MS = 60 * 1000;
    // Torn error codes that mean this key must not be used again.
    const DROP_KEY_CODES = [1, 2, 10, 13, 18];
    const HIST_SEED_DAYS = 300;           // below this many stored days, ask for the year chart
    const YEAR_REFETCH_SEC = 7 * 86400;
    const MONTH_REFETCH_SEC = 6 * 3600;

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

    // Which purchases a sale would use up. Torn sells the newest purchase first, so the plan walks
    // newest to oldest, up to maxShares, and keeps the stretch with the highest total profit.
    // A sale that would lose money overall is never proposed.
    function lotPlan(transactions, price, maxShares) {
      const net = num(price) * (1 - SELL_FEE);
      const empty = { shares: 0, profit: 0, proceeds: 0, lots: [] };
      let left = Math.floor(num(maxShares));
      if (!(left > 0) || !(net > 0) || !Array.isArray(transactions)) return empty;
      const lots = [];
      transactions.forEach(function (t, i) {
        if (!t || !(num(t.shares) > 0) || !(num(t.price) > 0)) return;
        lots.push({ shares: Math.floor(num(t.shares)), price: num(t.price), timestamp: num(t.timestamp) || 0, order: i });
      });
      lots.sort(function (a, b) { return b.timestamp - a.timestamp || b.order - a.order; });
      const taken = [];
      let total = 0;
      let best = 0;
      let bestLen = 0;
      for (let i = 0; i < lots.length && left > 0; i++) {
        const take = Math.min(lots[i].shares, left);
        const profit = take * (net - lots[i].price);
        taken.push({ shares: take, price: lots[i].price, timestamp: lots[i].timestamp, profit: profit });
        total += profit;
        left -= take;
        if (total > best) { best = total; bestLen = taken.length; }
      }
      if (!bestLen) return empty;
      const plan = { shares: 0, profit: best, proceeds: 0, lots: taken.slice(0, bestLen) };
      plan.lots.forEach(function (l) { plan.shares += l.shares; });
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

    // ---- freshness: advice is only as good as the data behind it ----
    function ageText(ms) {
      const min = Math.max(1, Math.round(num(ms) / 60000));
      if (min < 60) return min + ' min';
      const hours = Math.floor(min / 60);
      if (hours < 48) return hours + ' h';
      return Math.floor(hours / 24) + ' days';
    }

    // Old prices pause every verdict; old holdings pause SELL and WATCH. A missing age counts as old.
    function applyFreshness(advice, priceAgeMs, holdingsAgeMs) {
      const a = advice || {};
      const priceAge = Number.isFinite(priceAgeMs) ? priceAgeMs : Infinity;
      const holdAge = Number.isFinite(holdingsAgeMs) ? holdingsAgeMs : Infinity;
      a.stale = '';
      const pause = function (what, text) {
        a.stale = what;
        a.verdict = 'STALE';
        a.shares = 0;
        a.profit = 0;
        a.proceeds = 0;
        a.lots = [];
        a.breaksBlock = false;
        a.text = text;
      };
      if (priceAge > PRICE_STALE_MS) {
        pause('prices', (Number.isFinite(priceAge) ? 'Prices are ' + ageText(priceAge) + ' old' : 'Prices are out of date') + DOT + 'advice paused');
        a.level = 'NA';
      } else if (a.held > 0 && (a.verdict === 'SELL' || a.verdict === 'WATCH') && holdAge > HOLD_STALE_MS) {
        pause('holdings', (Number.isFinite(holdAge) ? 'Holdings are ' + ageText(holdAge) + ' old' : 'Holdings are out of date') + DOT + 'advice paused');
      }
      return a;
    }

    // ---- history housekeeping ----
    function closeChanged(store, tsSec, price) {
      if (!(num(price) > 0)) return false;
      const row = isPlainObject(store) ? store[dayOf(tsSec)] : null;
      return !(Array.isArray(row) && num(row[1]) === num(price));
    }

    // Union of two history maps ({ id: { d, year, month, retryAt } }); neither input is modified.
    function mergeHist(a, b) {
      const out = {};
      [a, b].forEach(function (src) {
        if (!isPlainObject(src)) return;
        Object.keys(src).forEach(function (id) {
          const h = src[id];
          if (!isPlainObject(h)) return;
          const cur = out[id] || (out[id] = { d: {} });
          const points = [];
          if (isPlainObject(h.d)) {
            Object.keys(h.d).forEach(function (k) {
              const row = h.d[k];
              if (Array.isArray(row)) points.push({ timestamp: row[0], price: row[1] });
            });
          }
          cur.d = mergeDaily(cur.d, points);
          ['year', 'month', 'retryAt'].forEach(function (k) {
            if (num(h[k]) > 0) cur[k] = Math.max(num(cur[k]) || 0, num(h[k]));
          });
        });
      });
      return out;
    }

    function trimHist(hist, keepDays) {
      const out = {};
      if (!isPlainObject(hist)) return out;
      Object.keys(hist).forEach(function (id) {
        const h = hist[id];
        if (!isPlainObject(h)) return;
        const days = Object.keys(isPlainObject(h.d) ? h.d : {}).map(Number).sort(function (x, y) { return y - x; }).slice(0, Math.max(1, keepDays));
        const d = {};
        days.forEach(function (k) { d[k] = h.d[k]; });
        out[id] = Object.assign({}, h, { d: d });
      });
      return out;
    }

    // ---- API parsing (Torn API v2) ----
    function parseTornStocks(json) {
      const out = {};
      const list = json && Array.isArray(json.stocks) ? json.stocks : [];
      list.forEach(function (s) {
        if (!s || typeof s !== 'object') return;
        const id = Math.floor(num(s.id));
        const price = num(s.market && s.market.price);
        if (!(id > 0) || !(price > 0)) return;
        const bonus = isPlainObject(s.bonus) ? s.bonus : {};
        out[id] = {
          id: id,
          name: String(s.name || ''),
          acronym: String(s.acronym || ''),
          price: price,
          requirement: Math.floor(num(bonus.requirement)) || 0,
          passive: !!bonus.passive,
          benefit: String(bonus.description || ''),
        };
      });
      return out;
    }

    function parseUserStocks(json) {
      const out = {};
      const list = json && Array.isArray(json.stocks) ? json.stocks : [];
      list.forEach(function (s) {
        if (!s || typeof s !== 'object') return;
        const id = Math.floor(num(s.id));
        const shares = Math.floor(num(s.shares));
        if (!(id > 0) || !(shares > 0)) return;
        const tx = (Array.isArray(s.transactions) ? s.transactions : []).filter(function (t) {
          return t && num(t.shares) > 0 && num(t.price) > 0;
        }).map(function (t) {
          return { shares: Math.floor(num(t.shares)), price: num(t.price), timestamp: Math.floor(num(t.timestamp)) || 0 };
        });
        out[id] = {
          id: id,
          shares: shares,
          increment: Math.floor(num(s.bonus && s.bonus.increment)) || 0,
          transactions: tx,
        };
      });
      return out;
    }

    function parseHistory(json) {
      const chart = json && json.stocks && json.stocks.chart;
      const list = chart && Array.isArray(chart.history) ? chart.history : [];
      const out = [];
      list.forEach(function (p) {
        if (!p || typeof p !== 'object') return;
        const ts = num(p.timestamp);
        const price = num(p.price);
        if (p.timestamp == null || !Number.isFinite(ts) || !(price > 0)) return;
        out.push({ timestamp: Math.floor(ts), price: price });
      });
      return out;
    }

    // ---- history upkeep ----
    // Which chart to fetch next for a stock: 'year' to seed, 'month' to fill gaps, null when nothing is due.
    // meta: { year: tsSec of the last year fetch, month: tsSec of the last month fetch }.
    function historyNeed(store, today, meta, nowSec) {
      const src = isPlainObject(store) ? store : {};
      const m = isPlainObject(meta) ? meta : {};
      const now = num(nowSec);
      const yearAge = num(m.year) > 0 ? now - num(m.year) : Infinity;
      const monthAge = num(m.month) > 0 ? now - num(m.month) : Infinity;
      if (Object.keys(src).length < HIST_SEED_DAYS && yearAge > YEAR_REFETCH_SEC) return 'year';
      let missing = false;
      for (let d = today - WINDOW + 1; d < today; d++) {
        if (!Array.isArray(src[d])) { missing = true; break; }
      }
      if (missing && monthAge > MONTH_REFETCH_SEC) return 'month';
      return null;
    }

    // ---- pacing and keys ----
    function allowApiCall(history, nowMs) {
      const recent = (Array.isArray(history) ? history : []).filter(function (t) { return nowMs - t < API_WINDOW_MS; });
      if (recent.length >= API_LIMIT) return { ok: false, history: recent };
      recent.push(nowMs);
      return { ok: true, history: recent };
    }

    function shouldDropKey(code) {
      return DROP_KEY_CODES.indexOf(Number(code)) !== -1;
    }

    // Short fingerprint so cached holdings are only reused with the key that fetched them.
    function keyTag(key) {
      const k = String(key || '');
      if (!k) return '';
      let h = 5381;
      for (let i = 0; i < k.length; i++) h = ((h * 33) ^ k.charCodeAt(i)) >>> 0;
      return h.toString(36);
    }

    function keyLooksValid(key) {
      return typeof key === 'string' && /^[A-Za-z0-9]{16}$/.test(key);
    }

    // ---- stock rows on the stock market page ----
    // Torn gives each row its stock id as the element id. The logo file name is the fallback.
    function rowStockId(el, acronymMap) {
      if (!el || typeof el.getAttribute !== 'function') return null;
      const raw = el.getAttribute('id');
      if (raw != null && /^\d+$/.test(String(raw))) return parseInt(raw, 10);
      let src = '';
      try {
        const img = typeof el.querySelector === 'function' ? el.querySelector('img[src*="logos/"]') : null;
        src = img ? String(img.getAttribute('src') || '') : '';
      } catch (e) { src = ''; }
      const m = /logos\/([A-Za-z]{2,5})\./.exec(src);
      if (!m) return null;
      const id = acronymMap && acronymMap[m[1].toUpperCase()];
      return id > 0 ? id : null;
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
      const text = redactBugText(description == null ? '' : String(description), secrets).trim();
      const line = 'What happened: ' + (text || '(describe briefly here)');
      const raw = String(report || '');
      if (/^What happened: .*$/m.test(raw)) return raw.replace(/^What happened: .*$/m, line);
      return raw;
    }

    function buildBugReportPayload(input, secrets) {
      const i = input && typeof input === 'object' ? input : {};
      const description = redactBugText(i.description == null ? '' : String(i.description), secrets).trim().slice(0, 2000);
      const diagnostics = redactBugText(i.diagnostics == null ? '' : String(i.diagnostics), secrets);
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

    return {
      VERSION, DAY_SEC, WINDOW, MIN_DAYS, HIST_KEEP_DAYS, SELL_FEE, SENSITIVITY, WATCH_MARGIN, LEVEL_Z,
      MODEL, HORIZONS, DOT, DEFAULT_SETTINGS,
      num, mergeSettings, fmtMoney, fmtShares, fmtPct, fmtPrice,
      dayOf, mergeDaily, windowCloses, signal, forecast, trackRecord,
      protectedShares, lotPlan, oddsText, levelOf, advise, rankAdvice,
      PRICE_STALE_MS, HOLD_STALE_MS, HIST_FALLBACK_DAYS, ageText, applyFreshness, closeChanged, mergeHist, trimHist,
      API_LIMIT, API_WINDOW_MS, DROP_KEY_CODES, HIST_SEED_DAYS, YEAR_REFETCH_SEC, MONTH_REFETCH_SEC,
      parseTornStocks, parseUserStocks, parseHistory, historyNeed,
      allowApiCall, shouldDropKey, keyTag, keyLooksValid, rowStockId,
      BUG_REPORT_XID, BUG_REPORT_MAIL_URL, BUG_REPORT_RING_MAX, BUG_REPORT_STASH_MS,
      BUG_REPORT_DISCORD_URL, BUG_REPORT_DISCORD_HOST,
      redactBugText, redactBugUrl, createBugRing, formatBugReport, isFreshBugStash, isBugMailCompose,
      applyBugWhatHappened, buildBugReportPayload, interpretBugReportResponse, sendBugReport,
    };
  })();

  // Node test hook (never true inside a userscript manager).
  if (typeof module !== 'undefined' && module.exports) { module.exports = Core; return; }
  if (typeof window === 'undefined') return;
  // =====================================================================
  // BROWSER PART
  // =====================================================================
  try { if (window.top !== window.self) return; } catch (eTop) { return; }
  if (window.__marlinLoaded) return;
  window.__marlinLoaded = true;

  const PDA_KEY = '###PDA-APIKEY###';
  const pdaKeyAvailable = Core.keyLooksValid(PDA_KEY);
  const gmGet = typeof GM_getValue === 'function' ? GM_getValue : null;
  const gmSet = typeof GM_setValue === 'function' ? GM_setValue : null;
  const gmDel = typeof GM_deleteValue === 'function' ? GM_deleteValue : null;
  const gmXhr = typeof GM_xmlhttpRequest === 'function' ? GM_xmlhttpRequest : null;
  const pdaGet = typeof PDA_httpGet === 'function' ? PDA_httpGet : null;
  const TAB_ID = Math.random().toString(36).slice(2, 10);

  // GM storage only when it is the classic synchronous kind; otherwise localStorage.
  let gmSync = false;
  try {
    if (gmGet && gmSet) {
      const probe = gmGet('marlin_probe');
      gmSync = !(probe && typeof probe.then === 'function');
    }
  } catch (eProbe) { gmSync = false; }

  // Everything is stored as a JSON string so both back ends behave the same.
  const store = {
    get: function (k, d) {
      let raw = null;
      if (gmSync) { try { raw = gmGet(k); } catch (e) { raw = null; } }
      if (raw == null) { try { raw = window.localStorage.getItem(k); } catch (e2) { raw = null; } }
      if (raw == null) return d;
      if (typeof raw !== 'string') return raw;
      try { return JSON.parse(raw); } catch (e3) { return d; }
    },
    set: function (k, v) {
      const raw = JSON.stringify(v);
      if (gmSync) { try { gmSet(k, raw); return true; } catch (e) { /* fall through */ } }
      try { window.localStorage.setItem(k, raw); return true; } catch (e2) { return false; /* storage full or blocked */ }
    },
    del: function (k) {
      if (gmSync && gmDel) { try { gmDel(k); } catch (e) { /* ignore */ } }
      try { window.localStorage.removeItem(k); } catch (e2) { /* ignore */ }
    },
  };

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
      what.rows = 3;
      what.style.cssText = 'box-sizing:border-box;width:100%;min-height:64px;max-height:120px;margin:0 0 8px;padding:8px;font:14px/1.35 system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;background:#10161b;color:#e8eef1;border:1px solid #4a5f6e;border-radius:8px;resize:vertical;';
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

  const state = {
    settings: Core.mergeSettings(store.get('marlin_settings', null)),
    ui: Object.assign({ open: false, tab: 'sell', x: null, y: null }, store.get('marlin_ui', null) || {}),
    torn: {},            // id -> stock
    tornAt: 0,
    tornRetryAt: 0,
    user: {},            // id -> holding
    userAt: 0,
    userRetryAt: 0,
    userErr: '',
    hist: {},            // id -> { d: {day: [ts, price]}, year: ts, month: ts, retryAt: ms }
    histRev: 0,
    histLoadedAt: 0,
    all: [],             // advice for every stock, highest first
    held: [],            // advice for held stocks, ranked
    byId: {},
    sellCount: 0,
    records: { rev: -1, sellZ: 0, map: {} },
    freshSig: '',
    priceStale: '',      // '' or how old the prices are, e.g. '9 h'
    headerAuthRejected: false,
    pdaKeyDead: false,
    keyNote: '',
    storageNote: '',
    lastError: '',
    focusId: null,
  };
  const busy = { torn: false, user: false, hist: false };
  let lastHistCall = 0;
  let lastHistSave = 0;
  let histDirty = false;

  // ---- pacing shared by every tab and page load: pauses, retry times, the rejected Torn PDA key, recent calls ----
  function loadNet() {
    const n = store.get('marlin_net', null);
    return n && typeof n === 'object' ? n : {};
  }

  function patchNet(patch) {
    const n = Object.assign(loadNet(), patch);
    store.set('marlin_net', n);
    return n;
  }

  function syncNet() {
    const n = loadNet();
    const now = Date.now();
    const dead = n.deadPda;
    const wasDead = state.pdaKeyDead;
    state.pdaKeyDead = !!(pdaKeyAvailable && dead && dead.tag === Core.keyTag(PDA_KEY) && now < dead.until);
    if (state.pdaKeyDead && !state.keyNote && !manualKey()) state.keyNote = 'Torn rejected the Torn PDA key (error ' + dead.code + '). Enter a key in Settings.';
    const tag = Core.keyTag(getApiKey());
    const blocked = !!(n.userErr && tag && n.userErrTag === tag && now < n.userRetryAt);
    const userErr = blocked ? String(n.userErr) : '';
    const changed = wasDead !== state.pdaKeyDead || userErr !== state.userErr;
    state.userErr = userErr;
    return { net: n, changed: changed };
  }

  // ---- API key ----
  function manualKey() {
    const k = store.get('marlin_api_key', '');
    return Core.keyLooksValid(k) ? k : '';
  }

  function getApiKey() {
    return manualKey() || (pdaKeyAvailable && !state.pdaKeyDead ? PDA_KEY : '');
  }

  function keySource() {
    if (manualKey()) return 'manual';
    if (pdaKeyAvailable && !state.pdaKeyDead) return 'pda';
    return '';
  }

  function setManualKey(key) {
    const k = String(key || '').trim();
    if (!k) {
      store.del('marlin_api_key');
    } else if (Core.keyLooksValid(k)) {
      store.set('marlin_api_key', k);
    } else {
      return false;
    }
    state.keyNote = '';
    state.userErr = '';
    state.user = {};
    state.userAt = 0;
    state.userRetryAt = 0;
    state.tornRetryAt = 0;
    patchNet({ userErr: '', userErrTag: '', userRetryAt: 0, tornRetryAt: 0 });
    updateCache(function (c) { c.user = {}; c.userAt = 0; c.userTag = ''; });
    recompute();
    scheduleRender();
    tick();
    return true;
  }

  const bugReporter = createBugReporter({
    core: Core,
    id: 'marlin',
    name: 'Marlin',
    version: Core.VERSION,
    stashKey: 'marlin_bug_report',
    secrets: function () { return [manualKey(), pdaKeyAvailable ? PDA_KEY : '']; },
    keyConfigured: function () { return !!getApiKey(); },
    player: function () { return ''; },
    state: function () {
      const ids = Object.keys(state.torn);
      let withSignal = 0;
      state.all.forEach(function (a) { if (a.z != null) withSignal++; });
      return {
        key_source: keySource() || 'none',
        stocks: ids.length,
        held: Object.keys(state.user).length,
        with_signal: withSignal,
        sell_count: state.sellCount,
        torn_age_s: state.tornAt ? Math.round((Date.now() - state.tornAt) / 1000) : -1,
        user_age_s: state.userAt ? Math.round((Date.now() - state.userAt) / 1000) : -1,
        user_error: state.userErr || '',
        last_error: state.lastError || '',
        sensitivity: state.settings.sensitivity,
        protect_blocks: state.settings.protectBlocks,
        row_badges: state.settings.rowBadges,
        on_stock_page: onStocksPage(),
        row_count: stockRows().length,
        storage: gmSync ? 'gm' : 'local',
        transport: gmXhr ? 'gm' : (pdaGet ? 'pda' : 'fetch'),
      };
    },
    readStash: function () { return store.get('marlin_bug_report', null); },
    writeStash: function (stash) { store.set('marlin_bug_report', stash); },
    clearStash: function () { store.del('marlin_bug_report'); },
  });

  function noteError(where, err) {
    const code = err && err.code;
    if (code === 'HIDDEN' || code === 'NO_KEY' || code === 'BACKOFF' || code === 'LIMIT') return;
    state.lastError = where + ': ' + String((err && err.message) || err);
    try { bugReporter.recordError(where, state.lastError, code); } catch (e) { /* ignore */ }
  }

  // ---- shared cache (lets several Torn tabs share one set of API calls) ----
  function updateCache(fn) {
    const c = store.get('marlin_cache', null) || {};
    fn(c);
    store.set('marlin_cache', c);
    return c;
  }

  function loadCache() {
    const c = store.get('marlin_cache', null);
    if (!c || typeof c !== 'object') return false;
    let changed = false;
    if (c.torn && c.tornAt > state.tornAt) {
      state.torn = c.torn;
      state.tornAt = c.tornAt;
      changed = true;
    }
    const tag = Core.keyTag(getApiKey());
    if (c.user && tag && c.userTag === tag && c.userAt > state.userAt) {
      state.user = c.user;
      state.userAt = c.userAt;
      changed = true;
    }
    if (c.histAt && c.histAt > state.histLoadedAt) {
      loadHist();
      changed = true;
    }
    return changed;
  }

  // Another tab may have saved since this one last looked, so stored and in-memory history are always merged.
  function loadHist() {
    const stored = store.get('marlin_hist', null);
    if (Object.keys(state.hist).length) state.hist = Core.mergeHist(stored, state.hist);
    else state.hist = stored && typeof stored === 'object' ? stored : {};
    state.histLoadedAt = Date.now();
    state.histRev++;
    absorbLivePrices();
  }

  function saveHist(force) {
    if (!histDirty) return;
    const now = Date.now();
    if (!force) {
      // At most one routine save every ten minutes across all tabs and page loads; today's close can wait that long.
      const c = store.get('marlin_cache', null) || {};
      if (now - Math.max(lastHistSave, Number(c.histAt) || 0) < 10 * 60 * 1000) return;
    }
    lastHistSave = now;
    state.hist = Core.mergeHist(store.get('marlin_hist', null), state.hist);
    let ok = store.set('marlin_hist', state.hist);
    if (ok) {
      state.storageNote = '';
    } else {
      // The device will not hold a year of prices. Keep enough for the forecast and say so.
      ok = store.set('marlin_hist', Core.trimHist(state.hist, Core.HIST_FALLBACK_DAYS));
      state.storageNote = ok
        ? 'Device storage is short: keeping ' + Core.HIST_FALLBACK_DAYS + ' days of prices, not ' + Core.HIST_KEEP_DAYS + '. Forecasts still work.'
        : 'Device storage is full: price history cannot be saved and is downloaded again on each visit.';
      scheduleRender();
    }
    if (!ok) return;
    histDirty = false;
    state.histLoadedAt = now;
    updateCache(function (c) { c.histAt = now; });
  }

  // Today's close is the live price, stamped with the time it was read.
  function absorbLivePrices() {
    if (!state.tornAt) return;
    const atSec = Math.floor(state.tornAt / 1000);
    Object.keys(state.torn).forEach(function (id) {
      const s = state.torn[id];
      const h = state.hist[id] || (state.hist[id] = { d: {} });
      if (!Core.closeChanged(h.d, atSec, s.price)) return;
      h.d = Core.mergeDaily(h.d, [{ timestamp: atSec, price: s.price }]);
      histDirty = true;
    });
  }

  // ---- network: api.torn.com only, GET only ----
  function apiError(msg, code) { const e = new Error(msg); e.code = code; return e; }

  function httpGet(url, headers) {
    if (gmXhr) {
      return new Promise(function (resolve, reject) {
        try {
          gmXhr({
            method: 'GET', url: url, headers: headers, timeout: 15000, anonymous: true,
            onload: function (res) { resolve({ status: res && res.status, text: (res && res.responseText) || '' }); },
            onerror: function () { reject(new Error('Network error')); },
            ontimeout: function () { reject(new Error('Timed out')); },
          });
        } catch (e) { reject(e); }
      });
    }
    if (pdaGet) {
      return withTimeout(Promise.resolve(pdaGet(url, headers)).then(function (res) {
        return { status: res && res.status, text: (res && (res.responseText || res.body)) || '' };
      }));
    }
    return withTimeout(fetch(url, { method: 'GET', headers: headers, credentials: 'omit', cache: 'no-store' }).then(function (res) {
      return res.text().then(function (text) { return { status: res.status, text: text }; });
    }));
  }

  // A request that never answers must not freeze the refresh that waits on it.
  function withTimeout(promise) {
    return new Promise(function (resolve, reject) {
      const timer = setTimeout(function () { reject(new Error('Timed out')); }, 20000);
      promise.then(function (v) { clearTimeout(timer); resolve(v); }, function (e) { clearTimeout(timer); reject(e); });
    });
  }

  const API_PATH = /^(torn\/stocks|user\/stocks|torn\/\d{1,4}\/stocks)$/;

  function apiGet(path, params) {
    const key = getApiKey();
    if (document.visibilityState !== 'visible') return Promise.reject(apiError('Tab not visible', 'HIDDEN'));
    if (!key) return Promise.reject(apiError('No API key set', 'NO_KEY'));
    if (!API_PATH.test(path)) return Promise.reject(apiError('Blocked path', 'BLOCKED'));
    const now = Date.now();
    const net = loadNet();
    if (now < net.backoffUntil) return Promise.reject(apiError('Backing off after a rate-limit error', 'BACKOFF'));
    const gate = Core.allowApiCall(net.calls, now);
    patchNet({ calls: gate.history });
    if (!gate.ok) return Promise.reject(apiError('Local rate limit (max ' + Core.API_LIMIT + ' a minute)', 'LIMIT'));

    const qs = Object.keys(params || {}).map(function (k) {
      return encodeURIComponent(k) + '=' + encodeURIComponent(params[k]);
    }).join('&');
    const url = 'https://api.torn.com/v2/' + path + '?' + (qs ? qs + '&' : '') + 'comment=Marlin';
    const viaHeader = function () { return httpGet(url, { Accept: 'application/json', Authorization: 'ApiKey ' + key }); };
    const viaQuery = function () { return httpGet(url + '&key=' + encodeURIComponent(key), { Accept: 'application/json' }); };
    const hasApiError = function (text) { return /"error"\s*:/.test(String(text || '')); };

    // Key goes in the Authorization header. Some webviews refuse custom headers; then it goes in the query once and stays there.
    const first = state.headerAuthRejected ? viaQuery() : viaHeader().then(function (res) {
      if ((res.status === 401 || res.status === 403) && !hasApiError(res.text)) {
        state.headerAuthRejected = true;
        return viaQuery();
      }
      return res;
    }, function () {
      state.headerAuthRejected = true;
      return viaQuery();
    });

    return first.then(function (res) {
      let json;
      try { json = JSON.parse(res.text || '{}'); } catch (e) { json = null; }
      const apiErr = json && json.error;
      try {
        bugReporter.recordRequest({
          path: path, status: res.status,
          code: apiErr ? apiErr.code : '',
          message: apiErr ? (apiErr.error || '') : (json ? '' : 'Bad JSON'),
        });
      } catch (e2) { /* ignore */ }
      if (!json) throw apiError('Bad API response', 'BAD_JSON');
      if (apiErr) {
        const code = Number(apiErr.code);
        if (Core.shouldDropKey(code)) {
          if (key === manualKey()) {
            store.del('marlin_api_key');
            state.keyNote = 'Torn rejected the saved API key (error ' + code + '). Enter a new one in Settings.';
          } else {
            // Left alone for an hour, on every page, then tried once more (a paused key or federal jail can lift).
            state.pdaKeyDead = true;
            patchNet({ deadPda: { tag: Core.keyTag(key), until: Date.now() + 3600000, code: code } });
            state.keyNote = 'Torn rejected the Torn PDA key (error ' + code + '). Enter a key in Settings.';
          }
        }
        if (code === 5) patchNet({ backoffUntil: Date.now() + 60000 });
        throw apiError('Torn API error ' + code + ': ' + String(apiErr.error || ''), code);
      }
      return json;
    }, function (err) {
      try { bugReporter.recordRequest({ path: path, status: 0, message: String((err && err.message) || 'Network error') }); } catch (e) { /* ignore */ }
      throw err;
    });
  }

  function refreshTorn() {
    if (busy.torn) return;
    busy.torn = true;
    apiGet('torn/stocks').then(function (json) {
      const map = Core.parseTornStocks(json);
      if (!Object.keys(map).length) throw apiError('No stocks in the API response', 'EMPTY');
      state.torn = map;
      state.tornAt = Date.now();
      absorbLivePrices();
      updateCache(function (c) { c.torn = map; c.tornAt = state.tornAt; });
      saveHist(false);
      recompute();
      scheduleRender();
    }).catch(function (err) {
      state.tornRetryAt = Date.now() + 30000;
      patchNet({ tornRetryAt: state.tornRetryAt });
      noteError('prices', err);
      scheduleRender();
    }).then(function () { busy.torn = false; });
  }

  function refreshUser() {
    if (busy.user) return;
    busy.user = true;
    const tag = Core.keyTag(getApiKey());
    apiGet('user/stocks').then(function (json) {
      if (!json || !Array.isArray(json.stocks)) throw apiError('No holdings in the API response', 'EMPTY');
      if (tag !== Core.keyTag(getApiKey())) return;
      state.user = Core.parseUserStocks(json);
      state.userAt = Date.now();
      state.userErr = '';
      patchNet({ userErr: '', userErrTag: '', userRetryAt: 0 });
      updateCache(function (c) { c.user = state.user; c.userAt = state.userAt; c.userTag = tag; });
      recompute();
      scheduleRender();
    }).catch(function (err) {
      const code = err && err.code;
      if (code === 16 || code === 7) {
        state.userErr = 'This key cannot read your stocks. Use a Limited Access key.';
        state.userRetryAt = Date.now() + 10 * 60 * 1000;
        patchNet({ userErr: state.userErr, userErrTag: tag, userRetryAt: state.userRetryAt });
      } else {
        state.userRetryAt = Date.now() + 30000;
        patchNet({ userRetryAt: state.userRetryAt });
      }
      noteError('holdings', err);
      scheduleRender();
    }).then(function () { busy.user = false; });
  }

  // Only one tab fills history at a time.
  function claimPump() {
    const now = Date.now();
    const c = store.get('marlin_cache', null) || {};
    if (c.pump && c.pump.tab !== TAB_ID && now - c.pump.at < 20000) return false;
    updateCache(function (cc) { cc.pump = { tab: TAB_ID, at: now }; });
    return true;
  }

  function historyQueue() {
    const nowMs = Date.now();
    const nowSec = Math.floor(nowMs / 1000);
    const today = Core.dayOf(nowSec);
    const ids = Object.keys(state.torn).map(Number).sort(function (a, b) {
      return (state.user[b] ? 1 : 0) - (state.user[a] ? 1 : 0) || a - b;
    });
    const out = [];
    ids.forEach(function (id) {
      const h = state.hist[id] || {};
      if (h.retryAt > nowMs) return;
      const need = Core.historyNeed(h.d, today, h, nowSec);
      if (need) out.push({ id: id, need: need });
    });
    return out;
  }

  function pumpHistory() {
    if (busy.hist || document.visibilityState !== 'visible' || !getApiKey()) return;
    if (Date.now() - lastHistCall < 2500) return;
    const queue = historyQueue();
    if (!queue.length) { saveHist(histDirty && state.histPending); state.histPending = false; return; }
    if (!claimPump()) return;
    const job = queue[0];
    busy.hist = true;
    lastHistCall = Date.now();
    state.histPending = true;
    const h = state.hist[job.id] || (state.hist[job.id] = { d: {} });
    apiGet('torn/' + job.id + '/stocks', { cat: job.need }).then(function (json) {
      h.d = Core.mergeDaily(h.d, Core.parseHistory(json));
      h[job.need] = Math.floor(Date.now() / 1000);
      state.histRev++;
      histDirty = true;
      if (queue.length === 1) { saveHist(true); state.histPending = false; }
      recompute();
      scheduleRender();
    }).catch(function (err) {
      const code = err && err.code;
      if (!(code === 'HIDDEN' || code === 'NO_KEY' || code === 'BACKOFF' || code === 'LIMIT')) h.retryAt = Date.now() + 10 * 60 * 1000;
      noteError('history', err);
    }).then(function () { busy.hist = false; });
  }

  function onStocksPage() {
    try { return /[?&]sid=stocks\b/i.test(String(location.search || '')); } catch (e) { return false; }
  }

  function freshnessSig() {
    const now = Date.now();
    const p = now - state.tornAt;
    const u = now - state.userAt;
    return (p > Core.PRICE_STALE_MS ? Core.ageText(p) : '') + '|' + (u > Core.HOLD_STALE_MS ? Core.ageText(u) : '');
  }

  function tick() {
    if (document.visibilityState !== 'visible') return;
    const synced = syncNet();
    // Advice is re-checked on every tick, with or without a key: data that has aged is paused, not left on screen.
    if (loadCache() || synced.changed || freshnessSig() !== state.freshSig) { recompute(); scheduleRender(); }
    if (!getApiKey()) return;
    const now = Date.now();
    const net = synced.net;
    if (now < net.backoffUntil) return;
    if (now - state.tornAt >= 60000 && now >= Math.max(state.tornRetryAt, net.tornRetryAt || 0)) refreshTorn();
    // Torn caches API answers for about 30 seconds, so this is as fresh as holdings get on the stock page.
    const userEvery = onStocksPage() ? 30000 : 300000;
    if (now - state.userAt >= userEvery && now >= Math.max(state.userRetryAt, net.userRetryAt || 0)) refreshUser();
  }

  // ---- analysis ----
  function recompute() {
    const nowMs = Date.now();
    const today = Core.dayOf(Math.floor(nowMs / 1000));
    const priceAge = state.tornAt ? nowMs - state.tornAt : Infinity;
    const holdAge = state.userAt ? nowMs - state.userAt : Infinity;
    state.freshSig = freshnessSig();
    state.priceStale = priceAge > Core.PRICE_STALE_MS ? (Number.isFinite(priceAge) ? Core.ageText(priceAge) : 'long') : '';
    const all = [];
    const byId = {};
    Object.keys(state.torn).forEach(function (id) {
      const stock = state.torn[id];
      const closes = Core.windowCloses((state.hist[id] || {}).d, today, stock.price);
      const sig = Core.signal(closes);
      const adv = Core.applyFreshness(Core.advise(stock, state.user[id] || null, sig, state.settings), priceAge, holdAge);
      adv.days = closes.length;
      adv.mean = sig ? sig.mean : null;
      adv.benefit = stock.benefit;
      adv.requirement = stock.requirement;
      adv.passive = stock.passive;
      all.push(adv);
      byId[id] = adv;
    });
    all.sort(function (a, b) {
      const za = a.z == null ? -Infinity : a.z;
      const zb = b.z == null ? -Infinity : b.z;
      return zb - za || String(a.acronym).localeCompare(String(b.acronym));
    });
    state.all = all;
    state.byId = byId;
    state.held = Core.rankAdvice(all.filter(function (a) { return a.held > 0; }));
    state.sellCount = state.held.filter(function (a) { return a.verdict === 'SELL'; }).length;
  }

  // Worked out only when the All stocks tab shows it: a year of closes per stock is too much for every page load.
  function trackRecordFor(id) {
    const sellZ = Core.SENSITIVITY[state.settings.sensitivity];
    if (state.records.rev !== state.histRev || state.records.sellZ !== sellZ) state.records = { rev: state.histRev, sellZ: sellZ, map: {} };
    const map = state.records.map;
    if (!map[id]) map[id] = Core.trackRecord((state.hist[id] || {}).d, sellZ, 7);
    return map[id];
  }

  let renderTimer = null;
  function scheduleRender() {
    if (renderTimer) return;
    renderTimer = setTimeout(function () {
      renderTimer = null;
      try { render(); } catch (e) { noteError('render', e); }
    }, 60);
  }

  // =====================================================================
  // UI: launcher and panel in a shadow root, a strip above each stock row
  // =====================================================================
  const ARROW_UP = '\u25b2';
  const ARROW_DOWN = '\u25bc';
  const TIMES = '\u00d7';
  let host = null;
  let root = null;
  let launcherEl = null;
  let countEl = null;
  let panelEl = null;
  let bodyEl = null;
  let statusEl = null;
  let bodySig = '';
  let bodyTab = '';
  let rowObserver = null;
  let observedRoot = null;
  let rowTimer = null;
  const openIds = {};

  function h(tag, attrs, children) {
    const el = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        const v = attrs[k];
        if (v == null || v === false) return;
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = v;
        else if (k.slice(0, 2) === 'on' && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else el.setAttribute(k, v === true ? '' : String(v));
      });
    }
    (Array.isArray(children) ? children : (children != null ? [children] : [])).forEach(function (c) {
      if (c == null || c === false) return;
      el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return el;
  }

  const PANEL_CSS = [
    ':host { all: initial; }',
    '* { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }',
    '.launcher { position: fixed; z-index: 2147483000; right: 10px; bottom: 96px; display: flex; align-items: center; gap: 6px; min-height: 36px; padding: 0 12px;',
    '  background: #10171d; color: #e8eef2; border: 1px solid #2bb3a3; border-radius: 18px; font: 600 13px/1 system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif;',
    '  cursor: pointer; touch-action: none; user-select: none; -webkit-user-select: none; -webkit-tap-highlight-color: transparent; box-shadow: 0 2px 10px rgba(0,0,0,.45); }',
    '.launcher .count { min-width: 20px; height: 20px; padding: 0 6px; border-radius: 10px; background: #29c48a; color: #06231a; font-size: 12px; line-height: 20px; text-align: center; }',
    '.launcher .count[data-zero] { display: none; }',
    '.launcher[data-open] { display: none; }',
    '.panel { position: fixed; z-index: 2147483001; right: 12px; bottom: 12px; width: 410px; max-width: calc(100vw - 24px); max-height: min(82vh, 760px); display: flex; flex-direction: column;',
    '  background: #10171d; color: #e8eef2; border: 1px solid #2b3a47; border-radius: 12px; font: 13px/1.4 system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif; box-shadow: 0 10px 40px rgba(0,0,0,.6); overflow: hidden; }',
    '.panel[hidden] { display: none; }',
    'header { display: flex; align-items: center; gap: 8px; padding: 10px 12px 8px; }',
    'header .title { font-size: 15px; font-weight: 700; letter-spacing: .01em; }',
    'header .title span { color: #2bb3a3; }',
    'header .status { flex: 1; min-width: 0; color: #93a4b1; font-size: 11px; text-align: right; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }',
    'button { font: inherit; color: inherit; }',
    '.close { flex: none; width: 34px; height: 34px; border: 0; border-radius: 8px; background: transparent; color: #b9c6d0; font-size: 20px; line-height: 1; cursor: pointer; }',
    '.close:hover { background: #1c2832; }',
    'nav { display: flex; gap: 4px; padding: 0 10px; border-bottom: 1px solid #2b3a47; }',
    'nav button { flex: 1; min-height: 38px; border: 0; border-bottom: 2px solid transparent; background: transparent; color: #93a4b1; font-weight: 600; cursor: pointer; }',
    'nav button[aria-selected="true"] { color: #e8eef2; border-bottom-color: #2bb3a3; }',
    '.body { flex: 1; min-height: 0; overflow-y: auto; padding: 10px 12px 14px; -webkit-overflow-scrolling: touch; overscroll-behavior: contain; }',
    '.notice { margin: 0 0 10px; padding: 9px 10px; border-radius: 8px; background: #18222b; border: 1px solid #2b3a47; color: #cfd9e0; }',
    '.notice.warn { border-color: #8a6a2a; background: #241e12; color: #f1d9a6; }',
    '.summary { margin: 0 0 10px; color: #93a4b1; }',
    '.summary b { color: #e8eef2; }',
    '.card { margin: 0 0 10px; padding: 10px 12px; border-radius: 10px; background: #18222b; border: 1px solid #2b3a47; border-left: 4px solid #44525e; }',
    '.card[data-verdict="SELL"] { border-left-color: #29c48a; background: #13261f; }',
    '.card[data-verdict="WATCH"] { border-left-color: #e0a83a; }',
    '.top { display: flex; align-items: baseline; gap: 8px; }',
    '.acr { font-weight: 700; font-size: 14px; }',
    '.nm { flex: 1; min-width: 0; color: #93a4b1; font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }',
    '.px { font-variant-numeric: tabular-nums; }',
    '.lv { flex: none; align-self: center; padding: 1px 7px; border-radius: 9px; border: 1px solid #44525e; color: #b9c6d0; font-size: 10px; font-weight: 700; letter-spacing: .04em; white-space: nowrap; }',
    '.lv[data-level="HIGH"] { color: #f0b24a; border-color: #8a6a2a; }',
    '.lv[data-level="LOW"] { color: #7fb0ea; border-color: #3f5f86; }',
    '.act { margin-top: 6px; font-size: 17px; font-weight: 700; color: #29c48a; }',
    '.card[data-verdict="WATCH"] .act { color: #e0a83a; font-size: 15px; }',
    '.money { margin-top: 2px; font-size: 14px; }',
    '.money b { color: #29c48a; }',
    '.why { margin-top: 4px; color: #b9c6d0; }',
    '.lots { margin-top: 6px; padding-top: 6px; border-top: 1px solid #2b3a47; color: #93a4b1; font-size: 12px; font-variant-numeric: tabular-nums; }',
    '.lots div { display: flex; justify-content: space-between; gap: 8px; }',
    '.flag { margin-top: 6px; color: #f1d9a6; font-weight: 600; }',
    '.asof { margin-top: 6px; color: #7d8d99; font-size: 11px; }',
    'h3 { margin: 14px 0 6px; font-size: 11px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: #93a4b1; }',
    '.rest-row { display: flex; align-items: center; gap: 8px; padding: 7px 0; border-bottom: 1px solid #1f2b35; }',
    '.rest-row .acr { flex: none; width: 44px; font-size: 13px; }',
    '.rest-row .tx { flex: 1; min-width: 0; color: #cfd9e0; }',
    '.rest-row .val { flex: none; color: #93a4b1; font-variant-numeric: tabular-nums; }',
    '.foot { margin: 14px 0 0; color: #7d8d99; font-size: 11px; }',
    'details.stock { border-bottom: 1px solid #1f2b35; }',
    'details.stock summary { display: flex; align-items: center; gap: 8px; min-height: 40px; padding: 4px 0; cursor: pointer; list-style: none; }',
    'details.stock summary::-webkit-details-marker { display: none; }',
    'details.stock .acr { flex: none; width: 48px; font-size: 13px; }',
    'details.stock .acr[data-held]::after { content: ""; display: inline-block; width: 6px; height: 6px; margin-left: 4px; border-radius: 50%; background: #2bb3a3; vertical-align: middle; }',
    'details.stock .px { flex: none; width: 84px; text-align: right; }',
    'details.stock .odds { flex: 1; min-width: 0; text-align: right; color: #b9c6d0; white-space: nowrap; }',
    'details.stock .lv { width: 78px; text-align: center; }',
    '.detail { padding: 2px 0 12px; color: #cfd9e0; }',
    'table { width: 100%; border-collapse: collapse; margin: 2px 0 8px; font-variant-numeric: tabular-nums; }',
    'th, td { padding: 4px 6px 4px 0; text-align: right; font-weight: 400; }',
    'th { color: #93a4b1; font-size: 11px; }',
    'th:first-child, td:first-child { text-align: left; }',
    '.detail p { margin: 4px 0; }',
    '.muted { color: #93a4b1; }',
    'label.row { display: flex; align-items: flex-start; gap: 8px; margin: 10px 0; cursor: pointer; }',
    'label.row input { margin-top: 2px; width: 18px; height: 18px; flex: none; accent-color: #2bb3a3; }',
    '.field { margin: 10px 0; }',
    '.field > span { display: block; margin-bottom: 4px; font-weight: 600; }',
    'input[type="password"], input[type="text"], select { width: 100%; min-height: 38px; padding: 0 10px; border-radius: 8px; border: 1px solid #3a4b59; background: #0b1116; color: #e8eef2; font: inherit; }',
    '.btns { display: flex; gap: 8px; margin-top: 8px; flex-wrap: wrap; }',
    '.btn, .bugwrap button { min-height: 36px; padding: 0 14px; border-radius: 8px; border: 1px solid #3a4b59; background: #18222b; color: #e8eef2; font-weight: 600; cursor: pointer; }',
    '.btn.primary { background: #2bb3a3; border-color: #2bb3a3; color: #06231a; }',
    '.err { margin-top: 6px; color: #f3a6a0; }',
    '.help { margin: 4px 0 0; color: #93a4b1; font-size: 12px; }',
    '@media (max-width: 600px) {',
    '  .panel { left: 0; right: 0; bottom: 0; width: auto; max-width: none; max-height: 82vh; border-radius: 14px 14px 0 0; border-left: 0; border-right: 0; border-bottom: 0; }',
    '  .body { padding-bottom: calc(14px + env(safe-area-inset-bottom, 0px)); }',
    '}',
  ].join('\n');

  const STRIP_CSS = [
    '.marlin-strip { display: flex; align-items: center; gap: 8px; min-height: 24px; padding: 4px 10px; box-sizing: border-box; background: #141d25; color: #dfe7ec;',
    '  border-left: 3px solid #44525e; font: 12px/1.3 Arial, Helvetica, sans-serif; cursor: pointer; text-align: left; }',
    '.marlin-strip[data-verdict="SELL"] { border-left-color: #29c48a; background: #12261f; }',
    '.marlin-strip[data-verdict="WATCH"] { border-left-color: #e0a83a; }',
    '.marlin-strip[data-verdict="WAIT"] { border-left-color: #6f9bd1; }',
    '.marlin-strip[data-verdict="NONE"], .marlin-strip[data-verdict="NODATA"], .marlin-strip[data-verdict="STALE"] { color: #a9b6c0; }',
    '.marlin-strip .marlin-lv { flex: none; padding: 1px 6px; border-radius: 9px; border: 1px solid #44525e; color: #b9c6d0; font-size: 10px; font-weight: 700; letter-spacing: .04em; white-space: nowrap; }',
    '.marlin-strip .marlin-lv[data-level="HIGH"] { color: #f0b24a; border-color: #8a6a2a; }',
    '.marlin-strip .marlin-lv[data-level="LOW"] { color: #7fb0ea; border-color: #3f5f86; }',
    '.marlin-strip .marlin-tx { flex: 1; min-width: 0; }',
    '.marlin-strip .marlin-tx b { color: #e8eef2; }',
    '.marlin-strip[data-verdict="SELL"] .marlin-tx b { color: #29c48a; }',
    '.marlin-strip[data-verdict="WATCH"] .marlin-tx b { color: #e0a83a; }',
  ].join('\n');

  function levelLabel(a, withZ) {
    if (a.level === 'NA') return '...';
    const z = withZ && a.z != null ? ' ' + (a.z >= 0 ? '+' : '') + a.z.toFixed(1) : '';
    if (a.level === 'HIGH') return 'HIGH ' + ARROW_UP + z;
    if (a.level === 'LOW') return 'LOW ' + ARROW_DOWN + z;
    return 'MID' + z;
  }

  function saveUi() {
    store.set('marlin_ui', { open: !!state.ui.open, tab: state.ui.tab, x: state.ui.x, y: state.ui.y });
  }

  function placeLauncher() {
    if (!launcherEl) return;
    if (typeof state.ui.x !== 'number' || typeof state.ui.y !== 'number') {
      launcherEl.style.left = '';
      launcherEl.style.top = '';
      return;
    }
    const w = launcherEl.offsetWidth || 90;
    const hgt = launcherEl.offsetHeight || 36;
    const x = Math.max(4, Math.min(window.innerWidth - w - 4, state.ui.x));
    const y = Math.max(4, Math.min(window.innerHeight - hgt - 4, state.ui.y));
    launcherEl.style.left = x + 'px';
    launcherEl.style.top = y + 'px';
    launcherEl.style.right = 'auto';
    launcherEl.style.bottom = 'auto';
  }

  function wireLauncherDrag() {
    let startX = 0;
    let startY = 0;
    let origX = 0;
    let origY = 0;
    let active = false;
    let dragged = false;
    launcherEl.addEventListener('pointerdown', function (ev) {
      const r = launcherEl.getBoundingClientRect();
      active = true;
      dragged = false;
      startX = ev.clientX;
      startY = ev.clientY;
      origX = r.left;
      origY = r.top;
      try { launcherEl.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
    });
    launcherEl.addEventListener('pointermove', function (ev) {
      if (!active) return;
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!dragged && Math.abs(dx) + Math.abs(dy) < 10) return;
      dragged = true;
      state.ui.x = origX + dx;
      state.ui.y = origY + dy;
      placeLauncher();
    });
    const end = function () {
      if (!active) return;
      active = false;
      if (dragged) saveUi();
    };
    launcherEl.addEventListener('pointerup', end);
    launcherEl.addEventListener('pointercancel', end);
    launcherEl.addEventListener('click', function (ev) {
      ev.preventDefault();
      if (dragged) { dragged = false; return; }
      if (state.ui.open) closePanel(); else openPanel(state.ui.tab || 'sell');
    });
  }

  function buildUi() {
    if (host) return;
    host = document.createElement('div');
    host.id = 'marlin-host';
    try { root = host.attachShadow({ mode: 'open' }); } catch (e) { root = host; }
    root.appendChild(h('style', { text: PANEL_CSS }));

    countEl = h('span', { class: 'count', 'data-zero': true, text: '0' });
    launcherEl = h('button', { class: 'launcher', type: 'button', 'aria-label': 'Open Marlin stock desk' }, [h('span', { text: 'Marlin' }), countEl]);
    wireLauncherDrag();

    statusEl = h('span', { class: 'status' });
    bodyEl = h('div', { class: 'body' });
    const tab = function (id, label) {
      return h('button', { type: 'button', 'data-tab': id, role: 'tab', onclick: function () { openPanel(id); } }, label);
    };
    panelEl = h('div', { class: 'panel', role: 'dialog', 'aria-label': 'Marlin stock desk', hidden: true }, [
      h('header', null, [
        h('span', { class: 'title' }, [h('span', { text: 'Marlin' }), ' Stock Desk']),
        statusEl,
        h('button', { class: 'close', type: 'button', 'aria-label': 'Close', onclick: function () { closePanel(); } }, TIMES),
      ]),
      h('nav', { role: 'tablist' }, [tab('sell', 'Sell list'), tab('all', 'All stocks'), tab('settings', 'Settings')]),
      bodyEl,
    ]);
    root.appendChild(launcherEl);
    root.appendChild(panelEl);
    (document.body || document.documentElement).appendChild(host);

    if (!document.getElementById('marlin-strip-style')) {
      (document.head || document.documentElement).appendChild(h('style', { id: 'marlin-strip-style', text: STRIP_CSS }));
    }
    placeLauncher();
    window.addEventListener('resize', placeLauncher);
    setInterval(watchRows, 1000);
    if (state.ui.open) openPanel(state.ui.tab || 'sell');
  }

  function openPanel(tabId, focusId) {
    if (!panelEl) return;
    state.ui.open = true;
    state.ui.tab = tabId === 'all' || tabId === 'settings' ? tabId : 'sell';
    if (focusId != null) { state.focusId = focusId; openIds[focusId] = true; }
    panelEl.hidden = false;
    launcherEl.setAttribute('data-open', '');
    saveUi();
    bodySig = '';
    renderPanel(true);
    tick();
  }

  function closePanel() {
    if (!panelEl) return;
    state.ui.open = false;
    panelEl.hidden = true;
    launcherEl.removeAttribute('data-open');
    saveUi();
  }

  function statusText() {
    if (!getApiKey()) return 'No API key';
    if (!state.tornAt) return state.lastError ? 'Waiting for Torn' : 'Loading prices';
    if (state.priceStale) return 'Prices ' + state.priceStale + ' old';
    let ready = 0;
    state.all.forEach(function (a) { if (a.z != null) ready++; });
    const hist = ready < state.all.length ? ' ' + Core.DOT.trim() + ' history ' + ready + '/' + state.all.length : '';
    return 'Prices ' + clock(state.tornAt) + hist;
  }

  function clock(ms) {
    const d = new Date(ms);
    const pad = function (n) { return (n < 10 ? '0' : '') + n; };
    return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }

  // Shown at the top of every tab: anything that makes the advice below it less than live.
  function commonNotices() {
    const out = [];
    if (state.keyNote) out.push(h('div', { class: 'notice warn', text: state.keyNote }));
    if (state.priceStale && state.tornAt) {
      out.push(h('div', { class: 'notice warn', 'data-note': 'stale', text: 'Prices are ' + state.priceStale + ' old. Advice is paused until fresh prices arrive'
        + (getApiKey() ? (state.lastError ? ' (Torn is not answering right now).' : '.') : '; add an API key in Settings.') }));
    } else if (state.held.some(function (a) { return a.stale === 'holdings'; })) {
      out.push(h('div', { class: 'notice warn', 'data-note': 'stale', text: 'Your holdings were last read ' + Core.ageText(Date.now() - state.userAt) + ' ago. Sell advice is paused until they refresh.' }));
    }
    if (state.storageNote) out.push(h('div', { class: 'notice', 'data-note': 'storage', text: state.storageNote }));
    return out;
  }

  function levelChip(a, withZ) {
    return h('span', { class: 'lv', 'data-level': a.level, text: levelLabel(a, withZ) });
  }

  function forecastLine(a) {
    const f = a.forecasts && a.forecasts[7];
    if (!f) return '';
    const target = a.price * (1 + f.expReturn);
    return Core.oddsText(f) + Core.DOT + 'expected move ' + (f.expReturn >= 0 ? '+' : '') + Core.fmtPct(f.expReturn, 2) + ' (to ' + Core.fmtPrice(target) + ')';
  }

  function lotRows(a) {
    if (!a.lots || !a.lots.length) return null;
    const rows = a.lots.slice(0, 4).map(function (l) {
      return h('div', null, [
        h('span', { text: Core.fmtShares(l.shares) + ' bought at ' + Core.fmtPrice(l.price) }),
        h('span', { text: (l.profit >= 0 ? '+' : '') + Core.fmtMoney(l.profit) }),
      ]);
    });
    if (a.lots.length > 4) rows.push(h('div', null, [h('span', { text: '+ ' + (a.lots.length - 4) + ' more purchases' })]));
    return h('div', { class: 'lots' }, rows);
  }

  function sellCard(a) {
    const isSell = a.verdict === 'SELL';
    const profit = a.profit == null ? 'profit unknown (no purchase records)' : null;
    return h('div', { class: 'card', 'data-stock': a.id, 'data-verdict': a.verdict }, [
      h('div', { class: 'top' }, [
        h('span', { class: 'acr', text: a.acronym }),
        h('span', { class: 'nm', text: a.name }),
        h('span', { class: 'px', text: Core.fmtPrice(a.price) }),
        levelChip(a, false),
      ]),
      h('div', { class: 'act', text: isSell ? 'SELL ' + Core.fmtShares(a.shares) + ' shares' : 'WATCH' + Core.DOT + 'nearly at your sell level' }),
      h('div', { class: 'money' }, isSell
        ? [profit ? profit : h('b', { text: '+' + Core.fmtMoney(a.profit) + ' profit' }), Core.DOT + Core.fmtMoney(a.proceeds) + ' after fee']
        : ['If it gets there: ' + Core.fmtShares(a.shares) + ' shares' + (a.profit == null ? '' : ', about +' + Core.fmtMoney(a.profit) + ' profit')]),
      h('div', { class: 'why', text: forecastLine(a) }),
      a.breaksBlock ? h('div', { class: 'flag', text: 'This sale breaks a benefit block.' }) : null,
      isSell ? lotRows(a) : null,
      isSell ? h('div', { class: 'asof', text: 'Holdings read at ' + clock(state.userAt) + Core.DOT + 'after you sell, wait for this to update before selling more' }) : null,
    ]);
  }

  function restRow(a) {
    return h('div', { class: 'rest-row', 'data-stock': a.id, 'data-verdict': a.verdict }, [
      h('span', { class: 'acr', text: a.acronym }),
      levelChip(a, false),
      h('span', { class: 'tx', text: a.text }),
      h('span', { class: 'val', text: Core.fmtMoney(a.value) }),
    ]);
  }

  function renderSell() {
    const out = commonNotices();
    if (!getApiKey()) {
      out.push(h('div', { class: 'notice' }, [
        'Add your Torn API key to see what to sell. ',
        h('div', { class: 'btns' }, [h('button', { class: 'btn primary', type: 'button', onclick: function () { openPanel('settings'); } }, 'Open Settings')]),
      ]));
      return out;
    }
    if (state.userErr) out.push(h('div', { class: 'notice warn', text: state.userErr + ' Forecasts under All stocks still work.' }));
    if (!state.tornAt) {
      out.push(h('div', { class: 'notice', text: state.lastError ? 'Could not reach the Torn API yet. Retrying.' : 'Loading prices...' }));
      return out;
    }
    const sells = state.held.filter(function (a) { return a.verdict === 'SELL'; });
    const watches = state.held.filter(function (a) { return a.verdict === 'WATCH'; });
    const rest = state.held.filter(function (a) { return a.verdict !== 'SELL' && a.verdict !== 'WATCH'; });
    let total = 0;
    let profit = 0;
    state.held.forEach(function (a) { total += a.value; });
    sells.forEach(function (a) { profit += a.profit || 0; });
    if (state.held.length) {
      out.push(h('p', { class: 'summary' }, [
        'Holdings ', h('b', { text: Core.fmtMoney(total) }), Core.DOT,
        h('b', { text: String(sells.length) }), ' to sell',
        sells.length ? Core.DOT : null,
        sells.length ? h('b', { text: '+' + Core.fmtMoney(profit) }) : null,
        sells.length ? ' profit on the table' : null,
      ]));
    } else if (state.userAt && !state.userErr) {
      out.push(h('div', { class: 'notice', text: 'You hold no stocks right now. All stocks shows where every price stands.' }));
    } else if (!state.userErr) {
      out.push(h('div', { class: 'notice', text: 'Loading your holdings...' }));
    }
    sells.forEach(function (a) { out.push(sellCard(a)); });
    watches.forEach(function (a) { out.push(sellCard(a)); });
    if (state.held.length && !sells.length && !watches.length && !state.held.some(function (a) { return a.stale; })) {
      out.push(h('div', { class: 'notice', text: 'Nothing to sell right now. Marlin flags a stock when its price runs well above its 30-day average.' }));
    }
    if (rest.length) {
      out.push(h('h3', { text: sells.length || watches.length ? 'Other holdings' : 'Your holdings' }));
      rest.forEach(function (a) { out.push(restRow(a)); });
    }
    out.push(h('p', { class: 'foot', text: 'Advice only: you place every trade yourself. The odds come from how Torn stocks have moved around their 30-day average. They are right more often than not, not every time.' }));
    return out;
  }

  function stockDetail(a) {
    const kids = [];
    if (a.z == null) {
      kids.push(h('p', { text: 'Building price history: ' + a.days + ' of ' + Core.MIN_DAYS + ' days so far.' }));
    } else {
      const rows = Core.HORIZONS.map(function (hz) {
        const f = a.forecasts[hz];
        return h('tr', null, [
          h('td', { text: hz + ' days' }),
          h('td', { text: Core.fmtPct(f.pDown) }),
          h('td', { text: (f.expReturn >= 0 ? '+' : '') + Core.fmtPct(f.expReturn, 2) }),
          h('td', { text: Core.fmtPrice(a.price * (1 + f.expReturn)) }),
        ]);
      });
      kids.push(h('table', null, [
        h('thead', null, h('tr', null, [h('th', { text: 'In' }), h('th', { text: 'Chance lower' }), h('th', { text: 'Expected move' }), h('th', { text: 'Expected price' })])),
        h('tbody', null, rows),
      ]));
      const off = a.mean > 0 ? (a.price - a.mean) / a.mean : 0;
      kids.push(h('p', { text: '30-day average ' + Core.fmtPrice(a.mean) + Core.DOT + 'price is ' + Core.fmtPct(Math.abs(off), 1) + (off >= 0 ? ' above' : ' below') }));
      const rec = trackRecordFor(a.id);
      kids.push(h('p', { class: 'muted', text: rec.n > 0
        ? 'Track record: at your sell level, this stock was lower 7 days later ' + rec.hits + ' of ' + rec.n + ' times (' + Core.fmtPct(rec.hits / rec.n) + '). Small samples swing a lot; the odds above use every stock over four years.'
        : 'Track record: this stock has not reached your sell level in the stored history yet.' }));
    }
    if (a.requirement > 0) {
      kids.push(h('p', { class: 'muted', text: 'Benefit block: ' + Core.fmtShares(a.requirement) + ' shares' + (a.passive ? ' (passive)' : '') + (a.benefit ? Core.DOT + a.benefit : '') }));
    }
    if (a.held > 0) {
      kids.push(h('p', { text: 'You hold ' + Core.fmtShares(a.held) + Core.DOT + Core.fmtShares(a.protectedShares) + ' protected' + Core.DOT + Core.fmtShares(a.sellable) + ' free to sell' }));
      kids.push(h('p', { text: a.text }));
    }
    return h('div', { class: 'detail' }, kids);
  }

  function renderAll() {
    const out = commonNotices();
    if (!state.all.length) {
      out.push(h('div', { class: 'notice', text: getApiKey() ? 'Loading prices...' : 'Add your Torn API key in Settings to load prices.' }));
      return out;
    }
    out.push(h('p', { class: 'summary', text: 'Furthest above its 30-day average first. A dot marks stocks you hold.' }));
    state.all.forEach(function (a) {
      const f = a.forecasts && a.forecasts[7];
      const odds = f ? (f.pDown >= 0.5 ? Core.fmtPct(f.pDown) + ' lower 7d' : Core.fmtPct(1 - f.pDown) + ' higher 7d') : 'loading';
      const d = h('details', { class: 'stock', 'data-stock': a.id, open: !!openIds[a.id] }, [
        h('summary', null, [
          h('span', { class: 'acr', 'data-held': a.held > 0, text: a.acronym }),
          levelChip(a, true),
          h('span', { class: 'odds', text: odds }),
          h('span', { class: 'px', text: Core.fmtPrice(a.price) }),
        ]),
        stockDetail(a),
      ]);
      d.addEventListener('toggle', function () { if (d.open) openIds[a.id] = true; else delete openIds[a.id]; });
      out.push(d);
    });
    return out;
  }

  function applySettings(patch) {
    state.settings = Core.mergeSettings(Object.assign({}, state.settings, patch));
    store.set('marlin_settings', state.settings);
    recompute();
    scheduleRender();
  }

  function renderSettings() {
    const src = keySource();
    const keyInput = h('input', { type: 'password', name: 'apikey', autocomplete: 'off', spellcheck: 'false', placeholder: 'Torn API key (Limited Access)' });
    const keyErr = h('div', { class: 'err', role: 'alert' });
    const keyState = h('p', { class: 'help', text: src === 'manual' ? 'Using your saved key.'
      : (src === 'pda' ? 'Using the key from Torn PDA. Enter one here only if you want a different key.' : 'No key yet.') });
    const sens = h('select', { name: 'sensitivity' }, [
      h('option', { value: 'aggressive', text: 'Aggressive: sell sooner, more often' }),
      h('option', { value: 'balanced', text: 'Balanced' }),
      h('option', { value: 'patient', text: 'Patient: wait for bigger spikes' }),
    ]);
    sens.value = state.settings.sensitivity;
    sens.addEventListener('change', function () { applySettings({ sensitivity: sens.value }); });
    const protect = h('input', { type: 'checkbox', name: 'protect' });
    protect.checked = state.settings.protectBlocks;
    protect.addEventListener('change', function () { applySettings({ protectBlocks: protect.checked }); });
    const badges = h('input', { type: 'checkbox', name: 'badges' });
    badges.checked = state.settings.rowBadges;
    badges.addEventListener('change', function () { applySettings({ rowBadges: badges.checked }); });

    const save = function () {
      keyErr.textContent = '';
      const v = String(keyInput.value || '').trim();
      if (!Core.keyLooksValid(v)) { keyErr.textContent = 'That does not look like a Torn API key (16 letters and digits).'; return; }
      setManualKey(v);
      keyInput.value = '';
      bodySig = '';
      renderPanel(true);
    };
    const clear = function () {
      setManualKey('');
      bodySig = '';
      renderPanel(true);
    };
    const bugWrap = h('div', { class: 'bugwrap btns' });
    try { bugWrap.appendChild(bugReporter.makeButton()); } catch (e) { /* ignore */ }

    return commonNotices().concat([
      h('div', { class: 'field' }, [
        h('span', { text: 'Torn API key' }),
        keyInput,
        keyState,
        keyErr,
        h('div', { class: 'btns' }, [
          h('button', { class: 'btn primary', type: 'button', 'data-act': 'savekey', onclick: save }, 'Save key'),
          src === 'manual' ? h('button', { class: 'btn', type: 'button', 'data-act': 'clearkey', onclick: clear }, 'Remove key') : null,
        ]),
        h('p', { class: 'help', text: 'Limited Access is needed to read your stocks and what you paid. The key stays on this device and is only ever sent to api.torn.com.' }),
      ]),
      h('div', { class: 'field' }, [
        h('span', { text: 'When to say SELL' }),
        sens,
        h('p', { class: 'help', text: 'How far above its 30-day average a price must run before Marlin says SELL.' }),
      ]),
      h('label', { class: 'row' }, [protect, h('span', { text: 'Protect benefit blocks: never suggest selling shares a block needs.' })]),
      h('label', { class: 'row' }, [badges, h('span', { text: 'Show a badge above each stock on the stock market page.' })]),
      h('h3', { text: 'How it works' }),
      h('p', { class: 'help', text: 'Torn stocks tend to drift back toward their 30-day average. Marlin measures how far each price sits above or below that average and turns it into odds, fitted on about four years of daily prices for every stock.' }),
      h('p', { class: 'help', text: 'It only advises. It never clicks, types or trades on the stock market; you place every trade yourself.' }),
      bugWrap,
      h('p', { class: 'help', text: 'Marlin v' + Core.VERSION }),
    ]);
  }

  function panelSignature() {
    const t = state.ui.tab;
    const common = keySource() + '|' + state.keyNote + '|' + state.storageNote + '|' + state.freshSig + '|';
    if (t === 'settings') return 'settings|' + common;
    if (t === 'all') {
      return 'all|' + common + state.histRev + '|' + state.settings.sensitivity + '|' + state.all.map(function (a) {
        return a.id + ':' + a.price + ':' + (a.z == null ? 'x' + a.days : a.z.toFixed(2)) + ':' + a.held + ':' + a.verdict;
      }).join(',');
    }
    return 'sell|' + common + state.userErr + '|' + state.tornAt + '|' + state.userAt + '|' + state.held.map(function (a) {
      return a.id + ':' + a.text + ':' + a.shares + ':' + Math.round(a.profit || 0) + ':' + Math.round(a.value);
    }).join(',');
  }

  function renderPanel(force) {
    if (!panelEl || !state.ui.open) return;
    statusEl.textContent = statusText();
    Array.prototype.forEach.call(panelEl.querySelectorAll('nav button'), function (b) {
      b.setAttribute('aria-selected', b.getAttribute('data-tab') === state.ui.tab ? 'true' : 'false');
    });
    const sig = panelSignature();
    if (!force && sig === bodySig) return;
    // Never rebuild the settings form under the player's fingers.
    if (!force && state.ui.tab === 'settings' && bodySig.indexOf('settings|') === 0 && root.activeElement && bodyEl.contains(root.activeElement)) return;
    bodySig = sig;
    const scroll = bodyTab === state.ui.tab ? bodyEl.scrollTop : 0;
    bodyTab = state.ui.tab;
    const kids = state.ui.tab === 'settings' ? renderSettings() : (state.ui.tab === 'all' ? renderAll() : renderSell());
    while (bodyEl.firstChild) bodyEl.removeChild(bodyEl.firstChild);
    kids.forEach(function (k) { if (k) bodyEl.appendChild(k); });
    bodyEl.scrollTop = scroll;
    if (state.focusId != null && state.ui.tab === 'all') {
      const target = bodyEl.querySelector('details.stock[data-stock="' + state.focusId + '"]');
      state.focusId = null;
      if (target && typeof target.scrollIntoView === 'function') target.scrollIntoView({ block: 'start' });
    }
  }

  // ---- strips above the rows of the stock market page ----
  function stockRows() {
    if (!onStocksPage()) return [];
    const el = document.getElementById('stockmarketroot');
    if (!el) return [];
    return Array.prototype.slice.call(el.querySelectorAll("ul[class*='stock___']"));
  }

  function paintStrip(strip, a) {
    const sig = a.verdict + '|' + a.level + '|' + a.text;
    if (strip.getAttribute('data-sig') === sig) return;
    strip.setAttribute('data-sig', sig);
    strip.setAttribute('data-verdict', a.verdict);
    strip.setAttribute('data-level', a.level);
    while (strip.firstChild) strip.removeChild(strip.firstChild);
    const text = String(a.text || '');
    const m = /^(SELL [\d,]+|WATCH|WAIT|HOLD)(.*)$/.exec(text);
    strip.appendChild(h('span', { class: 'marlin-lv', 'data-level': a.level, text: levelLabel(a, false) }));
    strip.appendChild(h('span', { class: 'marlin-tx' }, m ? [h('b', { text: m[1] }), m[2]] : [text]));
  }

  function syncRows() {
    const rows = state.settings.rowBadges ? stockRows() : [];
    const acr = {};
    Object.keys(state.torn).forEach(function (id) { acr[String(state.torn[id].acronym).toUpperCase()] = Number(id); });
    const keep = [];
    rows.forEach(function (row) {
      const id = Core.rowStockId(row, acr);
      const a = id != null ? state.byId[id] : null;
      if (!a || !row.parentNode) return;
      let strip = row.previousElementSibling;
      if (!(strip && strip.className === 'marlin-strip' && strip.getAttribute('data-marlin-stock') === String(id))) {
        strip = h('div', { class: 'marlin-strip', 'data-marlin-stock': id, title: 'Open in Marlin' });
        strip.addEventListener('click', function () { openPanel('all', id); });
        row.parentNode.insertBefore(strip, row);
      }
      paintStrip(strip, a);
      keep.push(strip);
    });
    Array.prototype.forEach.call(document.querySelectorAll('.marlin-strip'), function (s) {
      if (keep.indexOf(s) === -1 && s.parentNode) s.parentNode.removeChild(s);
    });
  }

  function queueRowSync() {
    if (rowTimer) return;
    rowTimer = setTimeout(function () {
      rowTimer = null;
      try { syncRows(); } catch (e) { noteError('rows', e); }
    }, 300);
  }

  // Torn builds the stock list after page load and re-renders it; watch the list root once it exists.
  function watchRows() {
    const el = onStocksPage() ? document.getElementById('stockmarketroot') : null;
    if (el === observedRoot) return;
    if (rowObserver) { try { rowObserver.disconnect(); } catch (e) { /* ignore */ } rowObserver = null; }
    observedRoot = el;
    if (el && typeof MutationObserver === 'function') {
      rowObserver = new MutationObserver(queueRowSync);
      rowObserver.observe(el, { childList: true, subtree: true });
    }
    queueRowSync();
  }

  function render() {
    if (countEl) {
      countEl.textContent = String(state.sellCount);
      if (state.sellCount > 0) countEl.removeAttribute('data-zero'); else countEl.setAttribute('data-zero', '');
    }
    renderPanel(false);
    syncRows();
  }

  function start() {
    loadCache();
    if (!state.histLoadedAt) loadHist();
    recompute();
    try { buildUi(); } catch (e) { noteError('ui', e); }
    scheduleRender();
    setInterval(tick, 5000);
    setInterval(pumpHistory, 2600);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') tick(); else saveHist(!!state.histPending);
    });
    // Leaving the page keeps freshly downloaded history at once; a changed close alone waits for the routine save.
    window.addEventListener('pagehide', function () { saveHist(!!state.histPending); });
    try {
      if (typeof GM_registerMenuCommand === 'function') {
        GM_registerMenuCommand('Set Torn API Key', function () { openPanel('settings'); });
      }
    } catch (e2) { /* Torn PDA may omit menu commands */ }
    tick();
  }

  start();
})();

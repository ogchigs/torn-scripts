// ==UserScript==
// @name         Barracuda
// @namespace    mug-desk
// @version      1.5.14
// @description  Personal mugging helper for Torn: a small target watchlist with hospital countdowns, an Item Market highlighter, a profit log, Russian Roulette and Hold'em exit alerts, and the 24/7 Barracuda Radar feed. Uses only your own Limited Access API key. Never attacks or clicks for you.
// @author       OGChigs
// @updateURL    https://raw.githubusercontent.com/ogchigs/torn-scripts/main/mug-desk.user.js
// @downloadURL  https://raw.githubusercontent.com/ogchigs/torn-scripts/main/mug-desk.user.js
// @match        https://www.torn.com/*
// @match        https://torn.com/*
// @run-at       document-idle
// @noframes
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_setClipboard
// @grant        GM_deleteValue
// @grant        GM_xmlhttpRequest
// @grant        GM_registerMenuCommand
// @connect      api.torn.com
// @connect      weav3r.dev
// @connect      tornexchange.com
// @connect      ffscouter.com
// @connect      mug-radar-worker.grassyknoll.workers.dev
// @connect      deepwater-discord-bot.grassyknoll.workers.dev
// ==/UserScript==

// Compliance notes
//   * Talks to api.torn.com, read-only, with your own key. Radar may also read public Weav3r bazaar
//     listings (no key) and Torn Exchange active traders (your key). Battle-stat estimates come from
//     the 24/7 Barracuda Radar feed. The feed is optional. To confirm
//     your Torn ID, Barracuda sends your saved key once to the Worker, which checks /user/basic and
//     immediately discards the key. The Worker never stores or logs subscriber keys. No request is
//     ever made to a Torn game page, and nothing is read from Torn's live data feeds.
//   * Endpoints: /v2/user/{id}/profile and /v2/user/{id}/job for players you added or Radar found,
//     /v2/user/{id}/faction when Skip Faction ID is set and the profile did not include a faction,
//     /v2/user/timestamp for the clock, /v2/user/attacks when you tap Import Muggers or Sync My Mugs,
//     and /v2/key/info to confirm the saved key is Limited Access.
//     Barracuda requires a Limited Access Torn API key.
//   * At most 40 calls in any 60 seconds per device (Torn allows 100), shared between open tabs.
//     Automatic checks are off until you turn them on, and pause while the tab is hidden.
//   * The Item Market helper only marks up listings on the page you are looking at. It stops when
//     the tab is hidden and never raises an alert about a listing. On the Russian Roulette, Hold'em,
//     People, User List, Travel and Abroad pages the script only reads player links and stacks already
//     on screen. On the attack page it only reads the result text already shown after a mug.
//   * Attack and Profile are ordinary links that you tap. Nothing is clicked or submitted for you.
//   * Targets, settings and the mug log stay on this device. After Barracuda confirms your Torn ID,
//     Ignore and auto-logged mugs are posted to the Worker so Discord can skip the same player.
//   * It has not been reviewed or approved by Torn staff.

(function () {
  'use strict';

  // =====================================================================
  // CORE: pure logic, no browser access (tested in Node)
  // =====================================================================
  const Core = (function () {
    const VERSION = '1.5.14';
    const LIMITS = {
      callsPerMinute: 40,
      windowMs: 60000,
      maxTargets: 20,
      freshSec: 10,        // a target checked this recently is not fetched again
      exitWarnSec: 15,
      exitEarlySec: 75,    // used in a background tab whose timers the browser runs only once a minute
      exitGraceSec: 60,    // a background tab still announces an exit this long after the timer ended
      exitReturnSec: 3600, // and a tab you come back to, this long
      activityMaxAge: 900, // online/idle/offline changes are announced only between checks this close together
      stateMaxAge: 43200,  // other changes (such as out of hospital) are announced within 12 hours
      clockMaxAge: 1800,
      maxLog: 5000,
      maxNote: 80,
    };
    const SOURCES = ['RR', 'Poker', 'Item Market', 'Other'];
    const INTERVALS = [0, 30, 60, 120, 300];
    const MUG = { baseLow: 0.05, baseHigh: 0.10, perMerit: 0.05, maxMerit: 10, clothingCut: 0.75, energy: 25 };
    const DAY = 86400;
    const PROT_SEC = 12 * 3600;
    const FF_CACHE_SEC = 1800;
    const CLOTHING_TYPE = 5;
    const CLOTHING_PENALTY = 40;
    const FF_SAFE = 2.5;
    const FF_MID = 3.5;
    const REJECT_TTL = 86400;
    const DEFAULT_SKIP_FACTION = 14821;
    const MARKET_FEE = 0.05;
    const LIKELY_WEIGHT = 0.35;

    const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

    function clamp(v, min, max, fallback) {
      const n = typeof v === 'string' && v.trim() === '' ? NaN : Number(v);
      return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
    }

    // "50m", "$1.2b", "750k", "1,250,000" -> dollars. Anything ambiguous ("1,5m") -> null.
    function parseMoney(text) {
      const s = String(text == null ? '' : text).trim().replace(/^\$\s*/, '');
      const m = /^(\d{1,3}(?:,\d{3})+|\d+)?(\.\d+)?\s*([kmbt])?$/i.exec(s);
      if (!m || (m[1] === undefined && m[2] === undefined)) return null;
      const mult = { k: 1e3, m: 1e6, b: 1e9, t: 1e12 }[(m[3] || '').toLowerCase()] || 1;
      const value = Math.round(Number((m[1] || '0').replace(/,/g, '') + (m[2] || '')) * mult);
      return Number.isSafeInteger(value) ? value : null;
    }

    function formatMoney(n) {
      if (!isNum(n)) return '-';
      return (n < 0 ? '-$' : '$') + Math.abs(Math.round(n)).toLocaleString('en-US');
    }

    function formatShort(n) {
      if (!isNum(n)) return '-';
      const a = Math.abs(n);
      const units = [[1e12, 't'], [1e9, 'b'], [1e6, 'm'], [1e3, 'k']];
      for (const [size, unit] of units) {
        // 999,950 and up would print as "1000k", so it belongs to the next unit.
        if (a >= size * 0.99995 && a >= 1000) {
          const v = a / size;
          return (n < 0 ? '-$' : '$') + v.toFixed(v >= 99.95 ? 0 : v >= 9.995 ? 1 : 2).replace(/\.0+$|(\.\d*?)0+$/, '$1') + unit;
        }
      }
      return formatMoney(n);
    }

    // Accepts an ID, "Name [123]", or a profile/attack link. Returns the ID as a string, or null.
    function parseTargetId(text) {
      const s = String(text == null ? '' : text).trim();
      const m = /^(\d{1,10})$/.exec(s)
        || /[?&#/](?:XID|user2ID|userId)=(\d{1,10})(?!\d)/i.exec(s)
        || /\[(\d{1,10})\]\s*$/.exec(s);
      if (!m) return null;
      const n = Number(m[1]);
      return n > 0 && n <= 2147483647 ? String(n) : null;
    }

    function attackUrl(id) { return 'https://www.torn.com/page.php?sid=attack&user2ID=' + encodeURIComponent(id); }
    function profileUrl(id) { return 'https://www.torn.com/profiles.php?XID=' + encodeURIComponent(id); }

    function cleanText(v, max) {
      return String(v == null ? '' : v).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim().slice(0, max || 120);
    }

    function jobTypeId(job) {
      if (!job || typeof job !== 'object') return null;
      const raw = job.type_id != null ? job.type_id : job.company_type;
      const n = Number(raw);
      return Number.isFinite(n) ? n : null;
    }

    // Clothing Store is company type 5. Secret Pockets (7*) cuts incoming mugs by 75%.
    function isClothingStore(data) {
      if (!data || typeof data !== 'object') return false;
      const jobs = [data.job, data.profile && data.profile.job, data.company];
      return jobs.some((job) => {
        if (!job || typeof job !== 'object') return false;
        if (jobTypeId(job) === CLOTHING_TYPE) return true;
        const name = String(job.company_name || job.name || '').toLowerCase();
        return name.indexOf('clothing store') !== -1;
      });
    }

    function clothingRating(data) {
      const jobs = [data && data.job, data && data.profile && data.profile.job];
      for (let i = 0; i < jobs.length; i++) {
        const job = jobs[i];
        if (job && isNum(Number(job.rating))) return Number(job.rating);
      }
      return null;
    }

    function factionIdOf(data) {
      if (!data || typeof data !== 'object') return null;
      const bags = [data, data.profile, data.faction, data.profile && data.profile.faction];
      for (let i = 0; i < bags.length; i++) {
        const bag = bags[i];
        if (!bag || typeof bag !== 'object') continue;
        const raw = bag.faction_id != null ? bag.faction_id
          : bag.factionId != null ? bag.factionId
            : (bag === data.faction || bag === (data.profile && data.profile.faction) ? bag.id : null);
        const id = parseTargetId(raw);
        if (id) return id;
      }
      return null;
    }

    function parseSkipFaction(value) {
      if (value == null) return String(DEFAULT_SKIP_FACTION);
      const s = String(value).trim();
      if (!s) return '';
      return parseTargetId(s) || '';
    }

    // Torn v2 user profile -> the few fields kept on this device. Null when the reply is not usable.
    function toSnapshot(data, id, fetchedAt) {
      const p = data && (data.profile || data);
      const st = p && p.status;
      if (!st || typeof st.state !== 'string' || String(p.id) !== String(id)) return null;
      const la = p.last_action || {};
      const clothing = isClothingStore(data) || isClothingStore(p);
      return {
        id: String(id),
        name: cleanText(p.name, 40) || ('Player ' + id),
        level: isNum(p.level) ? p.level : null,
        state: cleanText(st.state, 20),
        description: cleanText(st.description, 120),
        until: isNum(st.until) && st.until > 0 ? st.until : 0,
        activity: ['Online', 'Idle', 'Offline'].includes(la.status) ? la.status : '',
        lastActionAt: isNum(la.timestamp) ? la.timestamp : 0,
        clothing,
        clothingRating: clothing ? clothingRating(data) : null,
        factionId: factionIdOf(data) || factionIdOf(p) || '',
        fetchedAt,
      };
    }

    const isTimed = (snap) => !!snap && snap.until > 0 && ['Hospital', 'Jail', 'Federal'].includes(snap.state);

    // "Traveling to Mexico" already says "Traveling", so it replaces the label instead of repeating it.
    function statusLine(snap) {
      const label = statusLabel(snap);
      const about = snap && snap.state !== 'Okay' && !isTimed(snap) ? snap.description : '';
      if (!about || about === label) return { label, about: '' };
      return about.toLowerCase().startsWith(label.toLowerCase()) ? { label: about, about: '' } : { label, about };
    }

    function secondsLeft(snap, now) {
      return isTimed(snap) ? Math.max(0, Math.ceil(snap.until - now)) : null;
    }

    function formatCountdown(sec) {
      if (!isNum(sec)) return '';
      const s = Math.max(0, Math.floor(sec));
      const two = (n) => String(n).padStart(2, '0');
      const h = Math.floor(s / 3600);
      return (h ? h + ':' : '') + two(Math.floor((s % 3600) / 60)) + ':' + two(s % 60);
    }

    function formatAgo(sec) {
      const s = Math.max(0, Math.floor(sec));
      if (s < 60) return s + 's ago';
      if (s < 3600) return Math.floor(s / 60) + 'm ago';
      if (s < DAY) return Math.floor(s / 3600) + 'h ago';
      return Math.floor(s / DAY) + 'd ago';
    }

    // The one-word status: Online / Idle / Offline when they are in Torn and free, otherwise the state.
    function statusLabel(snap) {
      if (!snap) return 'Not checked yet';
      if (snap.state === 'Okay') return snap.activity || 'Okay';
      return snap.state;
    }

    // 'soon' shortly before release, 'out' after it. Once per hospital stay, except that an alert nobody
    // saw is shown when you look at Torn, and one nobody heard is repeated by a tab that can play sound.
    // record: { until, seen, heard } from the last alert for this player. tab: { visible, canSound, lead },
    // where lead is how many seconds ahead to warn.
    function exitAlert(snap, now, record, tab) {
      if (!snap || snap.state !== 'Hospital' || !snap.until) return null;
      if (record && record.until === snap.until
        && (record.seen || (!tab.visible && (record.heard || !tab.canSound)))) return null;
      const left = snap.until - now;
      if (left > tab.lead || left < -(tab.visible ? LIMITS.exitReturnSec : LIMITS.exitGraceSec)) return null;
      return left > 0 ? 'soon' : 'out';
    }

    function releaseText(snap, now) {
      const left = secondsLeft(snap, now);
      const over = now - snap.until;
      return snap.name + (left > 0 ? ' leaves hospital in ' + left + (left === 1 ? ' second' : ' seconds')
        : over < 60 ? ' should be out of hospital now' : ' should have left hospital ' + formatAgo(over));
    }

    // Sorts moments by how much they matter now: what is coming, soonest first, then what is past, latest first.
    function byMoment(a, b, now) {
      const rank = (t) => (t > now ? t - now : 1e9 + now - t);
      return rank(a) - rank(b);
    }

    // What changed between two checks of a target: { kind, text }, or null.
    function statusChange(prev, next, includeActivity) {
      if (!prev || !next) return null;
      const age = next.fetchedAt - prev.fetchedAt;
      const stateChanged = prev.state !== next.state;
      if (stateChanged ? age > LIMITS.stateMaxAge
        : !includeActivity || !prev.activity || !next.activity || prev.activity === next.activity || age > LIMITS.activityMaxAge) return null;
      const still = { Hospital: ', still in hospital', Jail: ', still in jail', Traveling: ', still traveling', Abroad: ', still abroad' };
      return stateChanged ? {
        kind: 'state',
        text: next.name + ' changed from ' + statusLabel(prev) + ' to ' + statusLabel(next)
          + (age > LIMITS.activityMaxAge ? ', last checked ' + formatAgo(age) : ''),
      } : {
        kind: 'activity',
        text: next.name + ' changed from ' + prev.activity + ' to ' + next.activity + (still[next.state] || ''),
      };
    }

    // Which targets an automatic check should fetch now, stalest first. tried holds the time of the last
    // attempt, so a check that keeps failing is not repeated any faster than one that works.
    function dueTargets(targets, snaps, now, intervalSec, tried) {
      if (!intervalSec) return [];
      const last = (id) => Math.max((snaps[id] || {}).fetchedAt || 0, (tried && tried[id]) || 0);
      return targets
        .filter((t) => {
          if (t.invalid) return false;
          const s = snaps[t.id];
          const age = now - last(t.id);
          if (age < 0) return true;
          const timerEnded = isTimed(s) && s.until + 1 <= now && s.fetchedAt <= s.until;
          return age >= intervalSec || (timerEnded && age >= LIMITS.freshSec);
        })
        .sort((a, b) => last(a.id) - last(b.id))
        .map((t) => t.id);
    }

    function rollingWindow(stamps, nowMs, cap) {
      const live = (Array.isArray(stamps) ? stamps : [])
        .filter((t) => isNum(t) && t <= nowMs && nowMs - t < LIMITS.windowMs)
        .sort((a, b) => a - b);
      const allowed = live.length < cap;
      return { live, allowed, waitMs: allowed ? 0 : live[live.length - cap] + LIMITS.windowMs - nowMs };
    }

    // What to do about a Torn API error code.
    function describeApiError(code) {
      const stop = (message) => ({ action: 'stop', waitSec: 0, message });
      const wait = (waitSec, message) => ({ action: 'wait', waitSec, message });
      switch (Number(code)) {
        case 1: case 2: return stop('Torn did not accept this API key. Enter it again in Settings.');
        case 10: return stop('Torn is refusing this key because its owner is in federal jail.');
        case 13: return stop('Torn turned this key off because its owner has been inactive. Open Torn, then save the key again.');
        case 16: return stop('This key cannot read what Barracuda needs. Create a Limited Access key and save it in Settings.');
        case 18: return stop('This API key is paused. Unpause it in Torn, then save it again in Settings.');
        case 5: return wait(60, 'Torn says too many API calls were made with your key. Checks resume in a minute.');
        case 8: return wait(300, 'Torn is temporarily blocking API calls from this connection. Checks resume in 5 minutes.');
        case 9: return wait(300, 'The Torn API is switched off right now. Checks resume in 5 minutes.');
        case 14: return wait(3600, 'Your key has reached its daily read limit. Checks resume in an hour.');
        case 6: return { action: 'badId', waitSec: 0, message: 'No player has this ID.' };
        default: return wait(30, 'The Torn API returned error ' + cleanText(code, 6) + '. Checks resume in 30 seconds.');
      }
    }

    // Torn game pages and some JSON replies use { error: "..." } instead of { error: { code } }.
    function tornErrorText(error) {
      if (error == null || error === '') return '';
      if (typeof error === 'string' || typeof error === 'number') return cleanText(error, 160);
      if (typeof error === 'object') {
        const nested = error.error || error.message || error.msg || '';
        if (nested) return tornErrorText(nested);
      }
      return '';
    }

    function describeTornJsonError(data) {
      const raw = data && typeof data === 'object' ? data.error : data;
      const text = tornErrorText(raw);
      if (/no longer available/i.test(text) && /page\.php/i.test(text)) {
        return {
          action: 'wait',
          waitSec: 30,
          message: 'Torn retired that page address. Open Attack from Barracuda again so it uses page.php. Checks resume shortly.',
        };
      }
      const code = raw && typeof raw === 'object' ? Number(raw.code) : NaN;
      if (Number.isFinite(code)) return describeApiError(code);
      if (text) return { action: 'wait', waitSec: 30, message: 'Torn said: ' + text };
      return { action: 'wait', waitSec: 30, message: 'Torn sent a reply this script could not read. Checks resume shortly.' };
    }

    // Mug 2.0: minPct = 0.05 * (1 + 0.05 * merits + plunderBonus), maxPct = 0.10 * (...).
    // Clothing Store Secret Pockets multiplies both by 0.25. `other` is an extra additive bonus
    // kept for mug math; Radar payouts pass other = 0.
    function mugEstimate(input) {
      const cash = clamp(input.cash, 0, Number.MAX_SAFE_INTEGER, 0);
      const plunderBonus = clamp(input.plunderBonus != null ? input.plunderBonus : (clamp(input.plunder, 0, 100, 0) / 100), 0, 1, 0);
      const bonus = clamp(input.merits, 0, MUG.maxMerit, 0) * MUG.perMerit
        + plunderBonus
        + clamp(input.other, 0, 100, 0) / 100;
      const cut = input.clothing ? 1 - MUG.clothingCut : 1;
      const energy = clamp(input.energy, 0, 1000, MUG.energy);
      const roundRate = (r) => Math.round(r * 1e6) / 1e6;
      const lowRate = roundRate(MUG.baseLow * (1 + bonus) * cut);
      const highRate = roundRate(MUG.baseHigh * (1 + bonus) * cut);
      const low = Math.floor(cash * lowRate + 1e-6);
      const high = Math.floor(cash * highRate + 1e-6);
      return {
        lowRate, highRate, low, high,
        lowPerEnergy: energy ? low / energy : null,
        highPerEnergy: energy ? high / energy : null,
      };
    }

    function formatMugRange(est) {
      if (!est) return '';
      return '~' + formatShort(est.low) + '\u2013' + formatShort(est.high);
    }

    // Buy-mug: spend unitPrice * qty, mug the cash just paid to the seller, then resell.
    // likelyMug uses minPct + 0.35 * (maxPct - minPct), the same Mug 2.0 rates as mugEstimate.
    function buyMugMath(input) {
      const src = input || {};
      const unitPrice = clamp(src.unitPrice, 0, Number.MAX_SAFE_INTEGER, 0);
      const qty = Math.max(1, Math.round(clamp(src.qty, 1, 1e9, 1)));
      const marketPrice = clamp(src.marketPrice, 0, Number.MAX_SAFE_INTEGER, 0);
      const totalSpend = Math.round(unitPrice * qty);
      const est = mugEstimate({
        cash: totalSpend, merits: src.merits, plunder: src.plunder, other: src.other,
        clothing: !!src.clothing, energy: MUG.energy,
      });
      const minPct = est.lowRate;
      const maxPct = est.highRate;
      const likelyPct = Math.round((minPct + LIKELY_WEIGHT * (maxPct - minPct)) * 1e6) / 1e6;
      const minMug = est.low;
      const maxMug = est.high;
      const likelyMug = Math.floor(totalSpend * likelyPct + 1e-6);
      const netSpendLikely = totalSpend - likelyMug;
      const bazaarGross = Math.round(marketPrice * qty);
      const marketNet = Math.round(bazaarGross * (1 - MARKET_FEE));
      const netProfitBazaar = bazaarGross - netSpendLikely;
      const netProfitMarket = marketNet - netSpendLikely;
      return {
        unitPrice, qty, marketPrice, totalSpend,
        minPct, maxPct, likelyPct,
        minMug, likelyMug, maxMug,
        netUnitBest: qty ? (totalSpend - maxMug) / qty : 0,
        netUnitLikely: qty ? netSpendLikely / qty : 0,
        netUnitWorst: qty ? (totalSpend - minMug) / qty : 0,
        netProfitBazaar,
        netProfitMarket,
        profitPerEnergy: netProfitBazaar / MUG.energy,
        profitPerEnergyMarket: netProfitMarket / MUG.energy,
        breakEvenPct: totalSpend > 0 ? Math.max(0, (totalSpend - bazaarGross) / totalSpend) : 0,
        breakEvenPctMarket: totalSpend > 0 ? Math.max(0, (totalSpend - marketNet) / totalSpend) : 0,
        clothing: !!src.clothing,
      };
    }

    // 12-hour mug protection decays linearly. remainingPct is 1 at the mug and 0 at 12 hours.
    function mugProtection(muggedAt, now) {
      const at = Number(muggedAt) || 0;
      const t = Number(now) || 0;
      if (!(at > 0) || !(t > 0) || t < at) {
        return { active: false, remainingSec: 0, remainingPct: 0, label: '' };
      }
      const remainingSec = Math.max(0, PROT_SEC - (t - at));
      const remainingPct = remainingSec / PROT_SEC;
      if (remainingSec <= 0) return { active: false, remainingSec: 0, remainingPct: 0, label: '' };
      const h = Math.floor(remainingSec / 3600);
      const m = Math.floor((remainingSec % 3600) / 60);
      const label = 'Prot ' + (h ? h + 'h ' : '') + m + 'm';
      return { active: true, remainingSec, remainingPct, label };
    }

    function formatProtBadge(prot) {
      if (!prot || !prot.active) return '';
      return prot.label + ' ' + Math.round(prot.remainingPct * 100) + '%';
    }

    function parseFfNumber(v) {
      if (v == null || v === '') return null;
      const n = typeof v === 'number' ? v : Number(v);
      return Number.isFinite(n) ? n : null;
    }

    // FFScouter get-stats returns an array, or { error, code } on failure.
    function parseFfStats(data) {
      if (!data) return { ok: false, error: 'empty', byId: {} };
      if (!Array.isArray(data)) {
        const err = tornErrorText(data.error) || tornErrorText(data.message) || 'FFScouter error';
        return { ok: false, error: cleanText(err, 80), byId: {} };
      }
      const byId = {};
      data.forEach((row) => {
        if (!row || typeof row !== 'object') return;
        const id = parseTargetId(row.player_id != null ? row.player_id : row.playerId);
        if (!id) return;
        byId[id] = {
          player_id: id,
          fair_fight: parseFfNumber(row.fair_fight != null ? row.fair_fight : row.fairFight),
          bs_estimate: parseFfNumber(row.bs_estimate),
          bs_estimate_human: cleanText(row.bs_estimate_human || row.bsEstimateHuman || '', 24),
          last_updated: row.last_updated || row.lastUpdated || 0,
        };
      });
      return { ok: true, error: '', byId };
    }

    function ffTier(ff) {
      const n = parseFfNumber(ff);
      if (n == null) return '';
      if (n <= FF_SAFE) return 'safe';
      if (n <= FF_MID) return 'mid';
      return 'hot';
    }

    function formatBsEstimate(ff) {
      if (!ff || typeof ff !== 'object') return '';
      const human = cleanText(ff.bs_estimate_human || ff.bsHuman || ff.bsEstimateHuman || '', 24);
      if (human) return human;
      const n = parseFfNumber(ff.bs_estimate != null ? ff.bs_estimate : ff.bsEstimate);
      if (n == null) return '';
      const short = formatShort(n);
      if (!short || short === '-') return '';
      return String(short).replace(/\$/g, '').replace(/[kmbt]/gi, (unit) => unit.toUpperCase());
    }

    function formatStatEstimate(ff) {
      const src = ff && typeof ff === 'object' ? ff : null;
      const bs = formatBsEstimate(src);
      const fair = parseFfNumber(src && (src.fair_fight != null ? src.fair_fight : src.fairFight));
      if (bs && fair != null) return 'Est ' + bs + ' · FF ' + Number(fair).toFixed(2);
      if (bs) return 'Est ' + bs;
      if (fair != null) return 'FF ' + Number(fair).toFixed(2);
      return '';
    }

    function ffCacheFresh(entry, now) {
      return !!(entry && isNum(entry.fetchedAt) && (Number(now) - entry.fetchedAt) < FF_CACHE_SEC);
    }

    function attackPartyId(side, fallback) {
      if (side && typeof side === 'object') return parseTargetId(side.id != null ? side.id : side.player_id);
      return parseTargetId(side != null ? side : fallback);
    }

    function attackPartyName(side, fallback) {
      if (side && typeof side === 'object') return cleanText(side.name, 40);
      return cleanText(fallback, 40);
    }

    function attackList(data) {
      if (!data) return [];
      if (Array.isArray(data.attacks)) return data.attacks;
      if (data.attacks && typeof data.attacks === 'object') return Object.keys(data.attacks).map((k) => data.attacks[k]);
      if (Array.isArray(data)) return data;
      return [];
    }

    function attackAmount(atk) {
      if (!atk || typeof atk !== 'object') return null;
      const bags = [atk, atk.mug, atk.result_details, atk.details];
      const keys = ['money_mugged', 'moneyMugged', 'mugged', 'amount', 'cash', 'money'];
      for (let i = 0; i < bags.length; i++) {
        const bag = bags[i];
        if (!bag || typeof bag !== 'object') continue;
        for (let k = 0; k < keys.length; k++) {
          const n = Number(bag[keys[k]]);
          if (Number.isFinite(n) && n >= 0) return Math.round(n);
        }
      }
      return null;
    }

    function attackStamp(atk) {
      return Number(atk && (atk.ended || atk.timestamp_ended || atk.started || atk.timestamp_started)) || 0;
    }

    function attackKey(atk) {
      if (!atk || typeof atk !== 'object') return '';
      if (atk.id != null && atk.id !== '') return String(atk.id);
      if (atk.code) return String(atk.code);
      return '';
    }

    // Outgoing mugs by the key owner. Works with v2 nested attacker/defender and v1 flat ids.
    function outgoingMugs(data, myId) {
      const mine = parseTargetId(myId);
      const out = [];
      const seen = new Set();
      attackList(data).forEach((atk) => {
        if (!atk || typeof atk !== 'object') return;
        const result = String(atk.result || '').toLowerCase();
        if (result !== 'mugged') return;
        const attackerId = attackPartyId(atk.attacker, atk.attacker_id);
        const defenderId = attackPartyId(atk.defender, atk.defender_id);
        if (!defenderId) return;
        if (mine && attackerId && attackerId !== mine) return;
        if (mine && defenderId === mine) return;
        const attackId = attackKey(atk);
        const at = attackStamp(atk);
        const dedupe = attackId || (defenderId + ':' + at);
        if (seen.has(dedupe)) return;
        seen.add(dedupe);
        out.push({
          attackId,
          targetId: defenderId,
          name: attackPartyName(atk.defender, atk.defender_name) || ('Player ' + defenderId),
          amount: attackAmount(atk),
          at,
        });
      });
      return out;
    }

    // Incoming mugs against the key owner. Works with v2 nested attacker/defender and v1 flat ids.
    function incomingMuggers(data, myId) {
      const mine = parseTargetId(myId);
      const seen = new Set();
      const out = [];
      attackList(data).forEach((atk) => {
        if (!atk || typeof atk !== 'object') return;
        const result = String(atk.result || '').toLowerCase();
        if (result !== 'mugged') return;
        const attackerId = attackPartyId(atk.attacker, atk.attacker_id);
        const defenderId = attackPartyId(atk.defender, atk.defender_id);
        if (!attackerId) return;
        if (mine && defenderId && defenderId !== mine) return;
        if (mine && attackerId === mine) return;
        if (seen.has(attackerId)) return;
        seen.add(attackerId);
        out.push({
          id: attackerId,
          name: attackPartyName(atk.attacker, atk.attacker_name) || ('Player ' + attackerId),
          at: Number(atk.ended || atk.timestamp_ended || atk.started || atk.timestamp_started) || 0,
        });
      });
      return out;
    }

    function rrGameKey(game) {
      if (!game || !game.id) return '';
      return String(game.id) + ':' + String(game.bet || 0);
    }

    // Visible RR lobby rows already extracted from the page. No Torn HTML is fetched.
    function parseRrGames(rows) {
      const out = [];
      const seen = new Set();
      (Array.isArray(rows) ? rows : []).forEach((row) => {
        if (!row) return;
        const id = parseTargetId(row.id || row.playerId);
        if (!id) return;
        const bet = Number(row.bet) || 0;
        const key = rrGameKey({ id, bet });
        if (seen.has(key)) return;
        seen.add(key);
        out.push({
          key,
          id,
          name: cleanText(row.name, 40) || ('Player ' + id),
          bet,
        });
      });
      return out;
    }

    const RR_AUTO_WATCH_DEFAULT = 10000000;
    const POKER_EXIT_DEFAULT = 5000000;
    const STAKE_OPTIONS = [0, 1000000, 5000000, 10000000, 25000000, 50000000, 100000000];
    const EXIT_MISSING_TICKS = 2;
    const EXIT_COOLDOWN_MS = 90000;
    const EXIT_HISTORY_CAP = 20;

    function rrPot(bet) {
      return (Number(bet) || 0) * 2;
    }

    function rrMugRange(bet) {
      const pot = rrPot(bet);
      const est = mugEstimate({ cash: pot, merits: 0, plunder: 0, other: 0 });
      return { pot, mugMin: est.low, mugMax: est.high };
    }

    function autoWatchRrGames(games, watched, minBet, now) {
      const min = Number(minBet) || 0;
      const current = Array.isArray(watched) ? watched.slice() : [];
      if (min <= 0) return current;
      const have = new Set(current.map((g) => g && g.key).filter(Boolean));
      (Array.isArray(games) ? games : []).forEach((game) => {
        if (!game || !game.key) return;
        if ((Number(game.bet) || 0) < min) return;
        if (have.has(game.key)) return;
        have.add(game.key);
        current.push({
          key: game.key,
          id: game.id,
          name: game.name,
          bet: game.bet,
          seen: true,
          alerted: false,
          at: now,
          auto: true,
        });
      });
      return current;
    }

    function finishedRrGames(watched, visibleKeys) {
      const live = visibleKeys instanceof Set ? visibleKeys : new Set(visibleKeys || []);
      return (Array.isArray(watched) ? watched : []).filter((g) => g && g.key && g.seen && !live.has(g.key) && !g.alerted)
        .map((g) => Object.assign({}, g, rrMugRange(g.bet)));
    }

    function shouldDelayRrFinish(prevCount, liveCount) {
      return Number(liveCount) === 0 && Number(prevCount) >= 3;
    }

    function normalizeSeatUserId(value) {
      const raw = String(value == null ? '' : value).trim();
      if (!/^\d+$/.test(raw)) return null;
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 100) return null;
      return String(Math.round(n));
    }

    function hrefOfSeat(el) {
      if (!el) return '';
      if (el.getAttribute) {
        const attr = el.getAttribute('href');
        if (attr) return String(attr);
      }
      return el.href ? String(el.href) : '';
    }

    function attrOfSeat(el, name) {
      if (!el) return '';
      if (el.getAttribute) {
        const v = el.getAttribute(name);
        if (v != null && v !== '') return String(v);
      }
      if (el.dataset) {
        if (name === 'data-user-id' && el.dataset.userId) return String(el.dataset.userId);
        if (name === 'data-player-id' && el.dataset.playerId) return String(el.dataset.playerId);
      }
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
        const href = hrefOfSeat(nodes[i]);
        const fromXid = parseTargetId(href);
        if (fromXid && Number(fromXid) >= 100) return fromXid;
        const m = href.match(/[?&#]XID=(\d+)/i);
        const xid = m ? normalizeSeatUserId(m[1]) : null;
        if (xid) return xid;
      }
      const dataNames = ['data-user-id', 'data-player-id'];
      for (let i = 0; i < nodes.length; i++) {
        for (let j = 0; j < dataNames.length; j++) {
          const fromData = normalizeSeatUserId(attrOfSeat(nodes[i], dataNames[j]));
          if (fromData) return fromData;
        }
      }
      const idMatch = String(root.id || seatEl.id || '').match(/^player-(\d+)$/);
      if (idMatch) return normalizeSeatUserId(idMatch[1]);
      return normalizeSeatUserId(seatEl.userId);
    }

    function parseHoldemSeats(rows) {
      const out = [];
      const seen = new Set();
      (Array.isArray(rows) ? rows : []).forEach((row) => {
        if (!row) return;
        const userId = parseTargetId(row.userId || row.id) || normalizeSeatUserId(row.userId);
        const name = cleanText(row.name, 40);
        const key = userId ? 'u:' + userId : (name ? 'n:' + name.toLowerCase() : '');
        if (!key || seen.has(key)) return;
        seen.add(key);
        out.push({
          id: row.seatId || row.id || '',
          name: name || (userId ? 'Player ' + userId : ''),
          userId: userId || null,
          stack: Number(row.stack) || 0,
          isHero: !!row.isHero,
        });
      });
      return out;
    }

    function seatOccupied(seat) {
      if (!seat) return false;
      if (seat.isHero) return true;
      return !!(seat.name || seat.userId);
    }

    function seatTrackKey(seat) {
      if (!seat) return '';
      if (seat.userId) return 'u:' + String(seat.userId);
      const name = String(seat.name || '').trim().toLowerCase();
      if (name) return 'n:' + name;
      return seat.id ? 's:' + seat.id : '';
    }

    function seatsMatch(a, b) {
      if (!a || !b) return false;
      if (a.userId && b.userId && String(a.userId) === String(b.userId)) return true;
      const an = String(a.name || '').trim().toLowerCase();
      const bn = String(b.name || '').trim().toLowerCase();
      return !!(an && bn && an === bn);
    }

    function emptyExitTracker() {
      return { seated: {}, lastAlert: {}, exits: [], roomKey: '', active: [] };
    }

    function normalizePokerRoomPart(value) {
      return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().toLowerCase();
    }

    function pokerRoomKey(parts) {
      const src = parts && typeof parts === 'object' ? parts : { href: parts };
      const href = normalizePokerRoomPart(src.href);
      const hash = normalizePokerRoomPart(src.hash);
      const label = [src.title, src.header, src.stakes]
        .map(normalizePokerRoomPart)
        .filter(Boolean)
        .join(' ');
      return [href, hash, label].filter(Boolean).join('|');
    }

    function occupiedSeatIds(seats) {
      const ids = [];
      const seen = new Set();
      (Array.isArray(seats) ? seats : []).forEach((seat) => {
        if (!seatOccupied(seat)) return;
        const id = seat.userId ? 'u:' + String(seat.userId) : seatTrackKey(seat);
        if (!id || seen.has(id)) return;
        seen.add(id);
        ids.push(id);
      });
      return ids;
    }

    function seatIdsOverlap(left, right) {
      if (!left.length || !right.length) return false;
      const seen = new Set(left);
      for (let i = 0; i < right.length; i++) {
        if (seen.has(right[i])) return true;
      }
      return false;
    }

    function trackedSeatIds(tracker, prevSeats) {
      const fromTracker = Object.keys((tracker && tracker.seated) || {}).map((key) => {
        const rec = tracker.seated[key];
        if (rec && rec.userId) return 'u:' + String(rec.userId);
        return key;
      }).filter(Boolean);
      if (fromTracker.length) return fromTracker;
      if (tracker && Array.isArray(tracker.active) && tracker.active.length) return tracker.active.slice();
      return occupiedSeatIds(prevSeats);
    }

    function resetExitTrackerSeats(tracker) {
      tracker.seated = {};
      tracker.active = [];
    }

    function primeExitTracker(tracker, seats, now) {
      resetExitTrackerSeats(tracker);
      (seats || []).filter(Boolean).forEach((seat) => {
        if (seatOccupied(seat)) rememberSeat(tracker, seat, now);
      });
      tracker.active = occupiedSeatIds(seats);
    }

    function logShowsExit(name, logLines) {
      const n = String(name || '').trim();
      if (!n) return false;
      return (logLines || []).some((line) => {
        const text = String(line || '');
        if (text.indexOf(n) === -1) return false;
        return /left the table/i.test(text) || /stood up/i.test(text);
      });
    }

    function rememberSeat(tracker, seat, now) {
      const key = seatTrackKey(seat);
      if (!key) return;
      const prev = tracker.seated[key] || {};
      const stack = seat.stack != null && Number.isFinite(Number(seat.stack)) ? Number(seat.stack) : prev.stack;
      tracker.seated[key] = {
        name: seat.name || prev.name || '',
        userId: seat.userId || prev.userId || null,
        stack: stack,
        lastSeenTs: now,
        missingTicks: 0,
        isHero: !!seat.isHero,
        id: seat.id || prev.id || '',
      };
    }

    function findTrackedKey(tracker, seat) {
      const direct = seatTrackKey(seat);
      if (direct && tracker.seated[direct]) return direct;
      const keys = Object.keys(tracker.seated);
      for (let i = 0; i < keys.length; i++) {
        if (seatsMatch(tracker.seated[keys[i]], seat)) return keys[i];
      }
      return direct;
    }

    function currHasPlayer(currSeats, rec) {
      return (currSeats || []).some((seat) => seatOccupied(seat) && seatsMatch(seat, rec));
    }

    function detectTableExits(prevSeats, currSeats, opts) {
      const options = opts || {};
      const tracker = options.tracker || emptyExitTracker();
      if (!options.tracker) options.tracker = tracker;
      if (!tracker.seated) tracker.seated = {};
      if (!tracker.lastAlert) tracker.lastAlert = {};
      if (!tracker.exits) tracker.exits = [];
      if (!Array.isArray(tracker.active)) tracker.active = [];
      const now = options.now != null ? options.now : Date.now();
      const minExitCash = options.minExitCash != null ? Number(options.minExitCash) : POKER_EXIT_DEFAULT;
      const cooldownMs = options.cooldownMs != null ? Number(options.cooldownMs) : EXIT_COOLDOWN_MS;
      const logLines = options.logLines || [];
      const curr = (currSeats || []).filter(Boolean);
      const fired = [];

      if (minExitCash <= 0) return fired;

      const roomKey = options.roomKey != null ? String(options.roomKey) : '';
      if (roomKey) {
        if (tracker.roomKey && tracker.roomKey !== roomKey) {
          primeExitTracker(tracker, curr.filter(seatOccupied), now);
          tracker.roomKey = roomKey;
          return fired;
        }
        tracker.roomKey = roomKey;
      }

      const currOccupied = curr.filter(seatOccupied);
      const currIds = occupiedSeatIds(currOccupied);

      // Empty lobby or table unmount: never treat a vanished table as a mass cash-out.
      if (!currIds.length) {
        resetExitTrackerSeats(tracker);
        return fired;
      }

      const prevIds = trackedSeatIds(tracker, prevSeats);
      if (prevIds.length >= 1 && currIds.length >= 1 && !seatIdsOverlap(prevIds, currIds)) {
        primeExitTracker(tracker, currOccupied, now);
        return fired;
      }

      (prevSeats || []).filter(Boolean).forEach((seat) => {
        if (!seatOccupied(seat)) return;
        const key = findTrackedKey(tracker, seat) || seatTrackKey(seat);
        if (!key) return;
        if (!tracker.seated[key]) rememberSeat(tracker, seat, now);
      });

      currOccupied.forEach((seat) => {
        const existingKey = findTrackedKey(tracker, seat);
        if (existingKey && existingKey !== seatTrackKey(seat) && tracker.seated[existingKey]) {
          const rec = tracker.seated[existingKey];
          delete tracker.seated[existingKey];
          rememberSeat(tracker, Object.assign({}, rec, seat, { stack: seat.stack != null ? seat.stack : rec.stack }), now);
        } else {
          rememberSeat(tracker, seat, now);
        }
      });

      const ready = [];
      Object.keys(tracker.seated).forEach((key) => {
        const rec = tracker.seated[key];
        if (currHasPlayer(currOccupied, rec)) {
          rec.missingTicks = 0;
          rec.lastSeenTs = now;
          return;
        }
        rec.missingTicks = (rec.missingTicks || 0) + 1;
        const immediate = logShowsExit(rec.name, logLines);
        if (!immediate && rec.missingTicks < EXIT_MISSING_TICKS) return;
        ready.push({ key, rec });
      });

      const priorRemaining = prevIds.filter((id) => currIds.indexOf(id) !== -1).length;
      const newcomers = currIds.filter((id) => prevIds.indexOf(id) === -1);
      if (ready.length && prevIds.length >= 2 && priorRemaining === 0 && newcomers.length >= 1) {
        primeExitTracker(tracker, currOccupied, now);
        return fired;
      }

      ready.forEach((item) => {
        const key = item.key;
        const rec = item.rec;
        delete tracker.seated[key];
        if (rec.isHero) return;
        const stack = Number(rec.stack);
        if (!Number.isFinite(stack) || stack <= 0) return;
        if (stack < minExitCash) return;
        const coolKey = rec.userId ? 'u:' + rec.userId : 'n:' + String(rec.name || key).trim().toLowerCase();
        const last = tracker.lastAlert[coolKey];
        if (last != null && now - last < cooldownMs) return;
        tracker.lastAlert[coolKey] = now;
        const userId = rec.userId ? String(rec.userId) : '';
        const exit = {
          id: coolKey + ':' + now,
          name: rec.name || 'Unknown',
          userId: userId || null,
          stack: stack,
          mugMin: Math.round(stack * 0.05),
          mugMax: Math.round(stack * 0.10),
          ts: now,
          attackUrl: userId ? attackUrl(userId) : '',
          profileUrl: userId ? profileUrl(userId) : '',
        };
        fired.push(exit);
        tracker.exits = [exit].concat(tracker.exits).slice(0, EXIT_HISTORY_CAP);
      });

      tracker.active = currIds.slice();
      return fired;
    }

    // Torn's day starts at 00:00 TCT, which is UTC. Weeks here start on Monday.
    const dayStart = (sec) => Math.floor(sec / DAY) * DAY;
    function weekStart(sec) {
      const d = dayStart(sec);
      return d - ((new Date(d * 1000).getUTCDay() + 6) % 7) * DAY;
    }

    function sum(entries) {
      const t = entries.reduce((a, e) => { a.amount += e.amount; a.energy += e.energy; a.count++; return a; },
        { amount: 0, energy: 0, count: 0 });
      t.perEnergy = t.energy ? t.amount / t.energy : null;
      return t;
    }

    function summarize(entries, now) {
      const week = entries.filter((e) => e.at >= weekStart(now) && e.at < weekStart(now) + 7 * DAY);
      return {
        today: sum(week.filter((e) => dayStart(e.at) === dayStart(now))),
        week: sum(week),
        bySource: SOURCES
          .map((source) => Object.assign({ source }, sum(week.filter((e) => e.source === source))))
          .filter((s) => s.count),
      };
    }

    function groupByDay(entries) {
      const days = new Map();
      entries.slice().sort((a, b) => b.at - a.at).forEach((e) => {
        const d = dayStart(e.at);
        if (!days.has(d)) days.set(d, []);
        days.get(d).push(e);
      });
      return [...days].map(([day, list]) => ({ day, entries: list, total: sum(list) }));
    }

    function makeLogEntry(input, at, uid) {
      const amount = parseMoney(input.amount);
      if (amount === null) return { error: 'Enter the amount as a number, such as 1,250,000 or 1.25m.' };
      const energy = clamp(input.energy, 0, 1000, null);
      if (energy === null || !Number.isInteger(energy)) return { error: 'Enter the energy spent as a whole number.' };
      const id = parseTargetId(input.target);
      const name = cleanText(String(input.target || '').replace(/\s*\[\d+\]\s*$/, ''), 40);
      const entry = {
        uid, at, amount, energy,
        targetId: id || '',
        name: id && (/^\d+$/.test(name) || /:\/\//.test(name)) ? 'Player ' + id : name || 'Unknown',
        source: SOURCES.includes(input.source) ? input.source : 'Other',
      };
      if (input.attackId) entry.attackId = String(input.attackId);
      return { entry };
    }

    function parseMugMessage(text) {
      const s = String(text == null ? '' : text).replace(/\s+/g, ' ');
      const patterns = [
        /You mugged\s+(.+?)\s+and stole\s+\$?\s*([\d,]+)/i,
        /mugged\s+(.+?)\s+for\s+\$?\s*([\d,]+)/i,
        /You mugged\s+(.+?)\s+for\s+\$?\s*([\d,]+)/i,
      ];
      for (let i = 0; i < patterns.length; i++) {
        const m = patterns[i].exec(s);
        if (!m) continue;
        const amount = parseMoney(m[2]);
        if (amount === null) continue;
        const rawName = cleanText(m[1].replace(/\s*\[\d+\]\s*$/, ''), 40);
        const id = parseTargetId(m[1]) || parseTargetId(s);
        return { name: rawName || (id ? 'Player ' + id : 'Unknown'), amount, targetId: id || '' };
      }
      return null;
    }

    function mugAlreadyLogged(log, incoming, windowSec) {
      const rows = Array.isArray(log) ? log : [];
      const win = Number(windowSec) > 0 ? Number(windowSec) : 180;
      const attackId = incoming && incoming.attackId ? String(incoming.attackId) : '';
      const targetId = incoming && incoming.targetId ? String(incoming.targetId) : '';
      const amount = incoming && Number.isFinite(Number(incoming.amount)) ? Number(incoming.amount) : null;
      const at = Number(incoming && incoming.at) || 0;
      return rows.some((e) => {
        if (!e) return false;
        if (attackId && e.attackId && String(e.attackId) === attackId) return true;
        if (!targetId || String(e.targetId) !== targetId) return false;
        if (amount !== null && Number(e.amount) !== amount) return false;
        if (at && e.at && Math.abs(Number(e.at) - at) > win) return false;
        return true;
      });
    }

    function logAnalytics(entries) {
      const rows = (Array.isArray(entries) ? entries : []).filter((e) => e && Number.isFinite(e.amount));
      const totalMugs = rows.length;
      const totalCash = rows.reduce((a, e) => a + e.amount, 0);
      const averageMug = totalMugs ? totalCash / totalMugs : 0;
      let biggest = null;
      rows.forEach((e) => { if (!biggest || e.amount > biggest.amount) biggest = e; });
      const byTarget = new Map();
      rows.forEach((e) => {
        const key = e.targetId || e.name || 'Unknown';
        const cur = byTarget.get(key) || { targetId: e.targetId || '', name: e.name || 'Unknown', amount: 0, count: 0 };
        cur.amount += e.amount;
        cur.count += 1;
        if (e.name) cur.name = e.name;
        byTarget.set(key, cur);
      });
      const topTargets = [...byTarget.values()].sort((a, b) => b.amount - a.amount || b.count - a.count).slice(0, 3);
      return {
        totalMugs,
        totalCash,
        averageMug,
        biggestMug: biggest ? biggest.amount : 0,
        biggest,
        perEnergy: totalMugs ? totalCash / (totalMugs * MUG.energy) : null,
        topTargets,
      };
    }

    function pruneRejects(map, now) {
      const src = map && typeof map === 'object' && !Array.isArray(map) ? map : {};
      const t = Number(now) || 0;
      const out = {};
      Object.keys(src).forEach((id) => {
        const pid = parseTargetId(id);
        const row = src[id];
        if (!pid || !row || typeof row !== 'object') return;
        const until = Number(row.until) || 0;
        if (until > t) out[pid] = { reason: cleanText(row.reason, 40) || 'Rejected', until };
      });
      return out;
    }

    function isRejected(map, id, now) {
      const pid = parseTargetId(id);
      const row = pid && map && map[pid];
      return !!(row && Number(row.until) > (Number(now) || 0));
    }

    function rememberReject(map, id, reason, now, ttl) {
      const pid = parseTargetId(id);
      const next = pruneRejects(map, now);
      if (!pid) return next;
      const life = Number(ttl) > 0 ? Number(ttl) : REJECT_TTL;
      next[pid] = { reason: cleanText(reason, 40) || 'Rejected', until: (Number(now) || 0) + life };
      return next;
    }

    function normalizeBlacklist(list) {
      const seen = new Set();
      const out = [];
      (Array.isArray(list) ? list : Object.keys(list || {})).forEach((raw) => {
        const id = parseTargetId(raw && raw.id != null ? raw.id : raw);
        if (!id || seen.has(id)) return;
        seen.add(id);
        out.push(id);
      });
      return out;
    }

    function isBlacklisted(list, id) {
      const pid = parseTargetId(id);
      return !!(pid && normalizeBlacklist(list).includes(pid));
    }

    function isOwnFaction(factionId, skipFactionId) {
      const skip = parseSkipFaction(skipFactionId);
      const theirs = parseTargetId(factionId);
      return !!(skip && theirs && skip === theirs);
    }

    function radarSkipReason(id, options) {
      const opts = options || {};
      const pid = parseTargetId(id);
      if (!pid) return '';
      if (isBlacklisted(opts.blacklist, pid)) return 'Blacklisted';
      if (isRejected(opts.rejects, pid, opts.now)) {
        const row = opts.rejects[pid];
        return (row && row.reason) || 'Rejected';
      }
      if (isOwnFaction(opts.factionId, opts.skipFactionId)) return 'Own faction';
      return '';
    }

    function radarRejectReason(snap, options) {
      const opts = options || {};
      const s = snap || {};
      if (isBlacklisted(opts.blacklist, s.id || opts.id)) return 'Blacklisted';
      if (isOwnFaction(s.factionId || opts.factionId, opts.skipFactionId)) return 'Own faction';
      if (opts.hideClothing && s.clothing) return 'Clothing Store';
      const maxLevel = Number(opts.maxLevel) || 0;
      if (maxLevel > 0 && isNum(s.level) && s.level > maxLevel) return 'Above max level';
      const maxFF = Number(opts.maxFF) || 0;
      const ff = parseFfNumber(opts.fairFight != null ? opts.fairFight : s.fairFight);
      if (maxFF > 0 && ff != null && ff > maxFF) return 'Fair Fight';
      return '';
    }

    function isPeoplePage(href) {
      const h = String(href || '').toLowerCase();
      return h.indexOf('index.php?page=people') !== -1
        || h.indexOf('userlist') !== -1
        || h.indexOf('travel') !== -1
        || h.indexOf('abroad') !== -1;
    }

    function sortPeopleByFf(players, ffById) {
      const cache = ffById && typeof ffById === 'object' ? ffById : {};
      return (Array.isArray(players) ? players : []).slice().sort((a, b) => {
        const fa = parseFfNumber(cache[a.id] && (cache[a.id].fair_fight != null ? cache[a.id].fair_fight : cache[a.id].fairFight));
        const fb = parseFfNumber(cache[b.id] && (cache[b.id].fair_fight != null ? cache[b.id].fair_fight : cache[b.id].fairFight));
        if (fa == null && fb == null) return String(a.name || '').localeCompare(String(b.name || ''));
        if (fa == null) return 1;
        if (fb == null) return -1;
        return fa - fb;
      });
    }

    // Item Market text helpers
    function firstPrice(text) {
      const m = /\$\s*(\d{1,3}(?:,\d{3})+|\d+)(?![\d.,]*\s*[kmbt]\b)/i.exec(String(text || ''));
      return m ? Number(m[1].replace(/,/g, '')) : null;
    }
    function firstCount(text) {
      const m = /(\d{1,3}(?:,\d{3})+|\d+)/.exec(String(text || ''));
      return m ? Number(m[1].replace(/,/g, '')) : null;
    }
    function itemNameFromHash(hash) {
      const m = /[?&/]itemName=([^&]+)/i.exec(String(hash || ''));
      if (!m) return '';
      try { return cleanText(decodeURIComponent(m[1].replace(/\+/g, ' ')), 40); } catch (e) { return ''; }
    }

    const RADAR = {
      defaultItems: [206, 367, 366, 370, 283, 818],
      itemNames: {
        206: 'Xanax',
        367: 'Feathery Hotel Coupon',
        366: 'Erotic DVD',
        370: 'Drug Pack',
        283: 'Donator Pack',
        818: 'Six Pack of Energy Drink',
      },
      weav3rSec: 7,
      exchangeSec: 60,
      minSale: 1000000,
      cooldownSec: 90,
      feedTtlSec: 1200,
      hospitalWatchSec: 300,
      snapshotTtlSec: 900,
      maxListingsPerItem: 80,
      persistFeed: 30,
      exchangeSeed: 10,
      catalogTtlSec: 86400,
      presets: [
        { id: 'liquid', label: 'Liquid', items: [206, 367, 366, 283] },
        { id: 'xanax', label: 'Xanax Only', items: [206] },
        { id: 'boosters', label: 'Boosters/Drugs', items: [206, 367, 366, 370, 818] },
        { id: 'defaults', label: 'All Defaults', items: [206, 367, 366, 370, 283, 818] },
      ],
    };
    const BLOCKED_STATES = ['Traveling', 'Jail', 'Federal', 'Fallen', 'Abroad'];

    function parseItemIds(text) {
      const seen = new Set();
      const out = [];
      String(text == null ? '' : text).split(/[^\d]+/).forEach((part) => {
        const n = Number(part);
        if (!part || !Number.isInteger(n) || n <= 0 || n > 999999 || seen.has(n)) return;
        seen.add(n);
        out.push(n);
      });
      return out.length ? out : RADAR.defaultItems.slice();
    }

    function itemLabel(id, fallback) {
      return RADAR.itemNames[id] || cleanText(fallback, 40) || ('item ' + id);
    }

    function normalizeListing(raw) {
      if (!raw || typeof raw !== 'object') return null;
      const id = raw.id != null && raw.id !== '' ? String(raw.id) : '';
      const playerId = parseTargetId(raw.player_id);
      if (!id && !playerId) return null;
      const quantity = Number(raw.quantity);
      const price = Number(raw.price);
      const total = Number(raw.total_value);
      const updated = Number(raw.content_updated != null ? raw.content_updated : raw.contentUpdated);
      const qty = Number.isFinite(quantity) ? quantity : 0;
      const unit = Number.isFinite(price) ? price : 0;
      return {
        id,
        playerId: playerId || '',
        playerName: cleanText(raw.player_name != null ? raw.player_name : raw.playerName, 40),
        quantity: qty,
        price: unit,
        totalValue: Number.isFinite(total) ? total : Math.round(qty * unit),
        contentUpdated: Number.isFinite(updated) && updated > 0 ? updated : 0,
      };
    }

    function parseWeav3r(data) {
      if (!data || typeof data !== 'object' || !Array.isArray(data.listings)) return null;
      return {
        itemId: Number(data.item_id) || 0,
        itemName: cleanText(data.item_name, 40),
        listings: data.listings.map(normalizeListing).filter(Boolean),
      };
    }

    // Consecutive Weav3r snapshots: alert only on confirmed quantity drops.
    // First scans, brand-new listings, restocks, and vanished listings emit zero alerts.
    function diffBazaar(prevSnap, currSnap, options) {
      const opts = options || {};
      const minSale = Number(opts.minSale) || 0;
      const itemId = (currSnap && currSnap.itemId) || (prevSnap && prevSnap.itemId) || 0;
      const itemName = itemLabel(itemId, (currSnap && currSnap.itemName) || (prevSnap && prevSnap.itemName));
      if (opts.baseline || !prevSnap || !currSnap) return { events: [], baseline: true };
      const prev = prevSnap.listings || [];
      const curr = currSnap.listings || [];
      const used = new Set();
      const currById = new Map();
      curr.forEach((listing, i) => { if (listing.id) currById.set(listing.id, i); });
      const events = [];
      prev.forEach((before) => {
        let idx = before.id && currById.has(before.id) ? currById.get(before.id) : -1;
        if (idx >= 0 && used.has(idx)) idx = -1;
        if (idx < 0 && before.playerId && (!before.id || curr.every((l) => !l.id))) {
          idx = curr.findIndex((listing, i) => !used.has(i) && listing.playerId === before.playerId);
        }
        if (idx < 0) return;
        used.add(idx);
        const after = curr[idx];
        if (before.quantity > after.quantity && before.playerId) {
          const deltaQty = before.quantity - after.quantity;
          const value = Math.round(deltaQty * before.price);
          if (value >= minSale) {
            events.push({
              kind: 'sale',
              playerId: before.playerId,
              playerName: after.playerName || before.playerName,
              itemId, itemName, deltaQty, value,
              summary: 'Sold ' + deltaQty.toLocaleString('en-US') + '× ' + itemName + ' (-' + formatMoney(value) + ')',
            });
          }
        }
      });
      return { events, baseline: false };
    }

    function parseActiveTraders(data) {
      if (!data || data.status !== 'success' || !data.data || !Array.isArray(data.data.ids)) return null;
      const ids = [];
      const seen = new Set();
      data.data.ids.forEach((raw) => {
        const id = parseTargetId(raw);
        if (!id || seen.has(id)) return;
        seen.add(id);
        ids.push(id);
      });
      return ids;
    }

    function diffTraders(prevIds, currIds, baseline) {
      const curr = Array.isArray(currIds) ? currIds.slice() : [];
      if (baseline || !Array.isArray(prevIds)) return { newcomers: [], ids: curr };
      const prev = new Set(prevIds);
      return { newcomers: curr.filter((id) => !prev.has(id)), ids: curr };
    }

    function mugScore(candidate, now, maxLevel, options) {
      const c = candidate || {};
      const opts = options || {};
      const levelCap = Number(maxLevel) || 0;
      if (levelCap > 0 && isNum(c.level) && c.level > levelCap) {
        return { score: 0, tier: 'LOW', excluded: true, why: 'Above max level' };
      }
      if (BLOCKED_STATES.includes(c.state)) {
        return { score: 0, tier: 'LOW', excluded: true, why: c.state };
      }
      const clothing = !!(c.clothing || opts.clothing);
      const hideClothing = opts.hideClothing != null ? !!opts.hideClothing : !!c.hideClothing;
      if (clothing && hideClothing) {
        return { score: 0, tier: 'LOW', excluded: true, why: 'CLOTHING (-75%)' };
      }
      const maxFF = Number(opts.maxFF != null ? opts.maxFF : c.maxFF) || 0;
      const ff = parseFfNumber(c.fairFight != null ? c.fairFight : c.fair_fight);
      if (maxFF > 0 && ff != null && ff > maxFF) {
        return { score: 0, tier: 'LOW', excluded: true, why: 'Fair Fight ' + ff.toFixed(2) };
      }
      let score = 18;
      if (c.state === 'Okay') {
        if (c.activity === 'Offline') score = 84;
        else if (c.activity === 'Idle') score = 80;
        else if (c.activity === 'Online') score = 70;
        else score = 62;
      } else if (c.state === 'Hospital') {
        const left = isNum(c.until) && c.until > 0 ? Math.max(0, c.until - now) : 9999;
        score = left < RADAR.hospitalWatchSec ? 52 + Math.round((1 - left / RADAR.hospitalWatchSec) * 16) : 24;
      } else if (c.state) {
        score = 12;
      }
      const value = Number(c.saleValue) || 0;
      if (value >= 100000000) score += 14;
      else if (value >= 25000000) score += 10;
      else if (value >= 5000000) score += 5;
      const age = Math.max(0, now - (Number(c.detectedAt) || now));
      if (age <= 30) score += 8;
      else if (age <= 120) score += 4;
      else if (age > 600) score -= 14;
      if (ff != null && ff <= FF_SAFE) score += 8;
      if (clothing) score -= CLOTHING_PENALTY;
      score = Math.max(0, Math.min(100, Math.round(score)));
      return { score, tier: score >= 70 ? 'HIGH' : score >= 40 ? 'MED' : 'LOW', excluded: false, why: clothing ? 'CLOTHING (-75%)' : '' };
    }

    function radarAlertWorthy(candidate, scored, minSale, options) {
      const opts = options || {};
      if (!scored || scored.excluded) return false;
      const maxFF = Number(opts.maxFF) || 0;
      const ff = parseFfNumber(candidate && (candidate.fairFight != null ? candidate.fairFight : candidate.fair_fight));
      if (maxFF > 0 && ff != null && ff > maxFF) return false;
      if (opts.hideClothing && candidate && candidate.clothing) return false;
      if (opts.protectionActive && scored.tier === 'HIGH') return false;
      if (scored.tier === 'HIGH') return true;
      if (candidate && candidate.state === 'Okay' && (Number(candidate.saleValue) || 0) >= (Number(minSale) || 0)) return true;
      const exchange = candidate && (candidate.source === 'Torn Exchange' || candidate.exchange);
      if (!exchange || !candidate || candidate.state !== 'Okay' || opts.protectionActive) return false;
      const activity = candidate.activity || '';
      return activity === 'Online' || activity === 'Idle' || activity === 'Offline' || (Number(scored.score) || 0) >= 60;
    }

    function compactListing(listing) {
      if (!listing || typeof listing !== 'object') return null;
      const id = listing.id != null && listing.id !== '' ? String(listing.id) : '';
      const playerId = parseTargetId(listing.playerId || listing.p);
      if (!id && !playerId) return null;
      return {
        id,
        p: playerId || '',
        n: cleanText(listing.playerName || listing.n, 40),
        q: Number(listing.quantity != null ? listing.quantity : listing.q) || 0,
        pr: Number(listing.price != null ? listing.price : listing.pr) || 0,
        tv: Number(listing.totalValue != null ? listing.totalValue : listing.tv) || 0,
        cu: Number(listing.contentUpdated != null ? listing.contentUpdated : listing.cu) || 0,
      };
    }

    function expandListing(row) {
      if (!row || typeof row !== 'object') return null;
      return normalizeListing({
        id: row.id,
        player_id: row.p != null ? row.p : row.playerId,
        player_name: row.n != null ? row.n : row.playerName,
        quantity: row.q != null ? row.q : row.quantity,
        price: row.pr != null ? row.pr : row.price,
        total_value: row.tv != null ? row.tv : row.totalValue,
        content_updated: row.cu != null ? row.cu : row.contentUpdated,
      });
    }

    function compactListings(listings, cap) {
      const limit = Math.max(1, Number(cap) || RADAR.maxListingsPerItem);
      return (Array.isArray(listings) ? listings : [])
        .map(compactListing)
        .filter(Boolean)
        .sort((a, b) => (b.tv - a.tv) || (b.q - a.q))
        .slice(0, limit);
    }

    function compactFeedRow(row) {
      if (!row || typeof row !== 'object') return null;
      const id = parseTargetId(row.id);
      if (!id) return null;
      const snap = row.snap && typeof row.snap === 'object' ? {
        id,
        name: cleanText(row.snap.name, 40),
        level: isNum(row.snap.level) ? row.snap.level : null,
        state: cleanText(row.snap.state, 20),
        activity: ['Online', 'Idle', 'Offline'].includes(row.snap.activity) ? row.snap.activity : '',
        until: isNum(row.snap.until) ? row.snap.until : 0,
        clothing: !!row.snap.clothing,
        factionId: parseTargetId(row.snap.factionId) || '',
        fetchedAt: Number(row.snap.fetchedAt) || 0,
      } : null;
      return {
        id,
        n: cleanText(row.name || row.n, 40),
        v: Number(row.saleValue != null ? row.saleValue : row.v) || 0,
        s: cleanText(row.summary || row.s, 120),
        src: cleanText(row.source || row.src, 24) || 'Weav3r',
        t: Number(row.detectedAt != null ? row.detectedAt : row.t) || 0,
        a: !!(row.alerted || row.a),
        snap,
      };
    }

    function expandFeedRow(row) {
      if (!row || typeof row !== 'object') return null;
      const id = parseTargetId(row.id);
      if (!id) return null;
      return {
        id,
        name: cleanText(row.n || row.name, 40) || ('Player ' + id),
        saleValue: Number(row.v != null ? row.v : row.saleValue) || 0,
        summary: cleanText(row.s || row.summary, 120),
        source: cleanText(row.src || row.source, 24) || 'Weav3r',
        detectedAt: Number(row.t != null ? row.t : row.detectedAt) || 0,
        alerted: !!(row.a || row.alerted),
        snap: row.snap && typeof row.snap === 'object' ? row.snap : null,
      };
    }

    function serializeRadarState(state, now) {
      const src = state && typeof state === 'object' ? state : {};
      const snapshots = {};
      const ready = {};
      Object.keys(src.snapshots || {}).forEach((itemId) => {
        const snap = src.snapshots[itemId];
        const listings = compactListings(snap && snap.listings ? snap.listings : snap, RADAR.maxListingsPerItem);
        if (!listings.length && !(src.ready && src.ready[itemId])) return;
        snapshots[itemId] = {
          itemId: Number(itemId) || (snap && snap.itemId) || 0,
          itemName: cleanText(snap && snap.itemName, 40),
          listings,
        };
        ready[itemId] = !!(src.ready && src.ready[itemId]);
      });
      const cooldown = {};
      Object.keys(src.cooldown || {}).forEach((id) => {
        const at = Number(src.cooldown[id]);
        if (parseTargetId(id) && Number.isFinite(at) && at > 0) cooldown[id] = at;
      });
      return {
        snapshots,
        ready,
        itemIndex: Math.max(0, Math.floor(Number(src.itemIndex) || 0)),
        traders: Array.isArray(src.traders) ? src.traders.map(parseTargetId).filter(Boolean) : null,
        feed: (Array.isArray(src.feed) ? src.feed : []).map(compactFeedRow).filter(Boolean).slice(0, RADAR.persistFeed),
        cooldown,
        seenWorkerIds: compactSeenWorkerIds(src.seenWorkerIds),
        savedAt: Number(now) || Number(src.savedAt) || 0,
      };
    }

    function hydrateRadarState(blob, now) {
      const empty = {
        snapshots: {}, ready: {}, itemIndex: 0, traders: null, feed: [], cooldown: {},
        seenWorkerIds: [], savedAt: 0, stale: true,
      };
      if (!blob || typeof blob !== 'object') return empty;
      const savedAt = Number(blob.savedAt) || 0;
      const age = (Number(now) || 0) - savedAt;
      const stale = !(savedAt > 0) || age > RADAR.snapshotTtlSec || age < -60;
      const snapshots = {};
      const ready = {};
      if (!stale) {
        Object.keys(blob.snapshots || {}).forEach((itemId) => {
          const snap = blob.snapshots[itemId] || {};
          const listings = (Array.isArray(snap.listings) ? snap.listings : Array.isArray(snap) ? snap : [])
            .map(expandListing)
            .filter(Boolean);
          snapshots[itemId] = {
            itemId: Number(snap.itemId) || Number(itemId) || 0,
            itemName: cleanText(snap.itemName, 40),
            listings,
          };
          ready[itemId] = blob.ready && blob.ready[itemId] != null ? !!blob.ready[itemId] : listings.length > 0;
        });
      }
      const cooldown = {};
      Object.keys(blob.cooldown || {}).forEach((id) => {
        const at = Number(blob.cooldown[id]);
        if (parseTargetId(id) && Number.isFinite(at) && at > 0) cooldown[id] = at;
      });
      return {
        snapshots,
        ready,
        itemIndex: Math.max(0, Math.floor(Number(blob.itemIndex) || 0)),
        traders: Array.isArray(blob.traders) ? blob.traders.map(parseTargetId).filter(Boolean) : null,
        feed: (Array.isArray(blob.feed) ? blob.feed : []).map(expandFeedRow).filter(Boolean).slice(0, RADAR.persistFeed),
        cooldown,
        seenWorkerIds: compactSeenWorkerIds(blob.seenWorkerIds),
        savedAt,
        stale,
      };
    }

    function compactSeenWorkerIds(list) {
      const seen = new Set();
      const out = [];
      (Array.isArray(list) ? list : []).forEach((raw) => {
        const id = cleanText(raw, 40);
        if (!id || seen.has(id)) return;
        seen.add(id);
        out.push(id);
      });
      return out.slice(0, 80);
    }

    function workerPingKey(row) {
      if (!row || typeof row !== 'object') return '';
      if (row.workerAlertId) return cleanText(row.workerAlertId, 40);
      if (row.alertId) return cleanText(row.alertId, 40);
      const rawId = row.id != null ? String(row.id) : '';
      if (rawId.indexOf(':') !== -1) return cleanText(rawId, 40);
      const playerId = parseTargetId(row.playerId != null ? row.playerId : row.id);
      const createdAt = Number(row.createdAt != null ? row.createdAt : row.detectedAt) || 0;
      return playerId ? playerId + ':' + createdAt : '';
    }

    function activityFromStatusDesc(status, statusDesc) {
      if (status !== 'Okay') return '';
      const text = String(statusDesc || '');
      if (/\bOffline\b/.test(text)) return 'Offline';
      if (/\bIdle\b/.test(text)) return 'Idle';
      if (/\bOnline\b/.test(text)) return 'Online';
      return '';
    }

    // Convert Worker /feed alerts into Radar rows, dropping blacklist, own-faction, and 12h mug-prot targets.
    function normalizeWorkerAlerts(payload, opts) {
      const options = opts || {};
      const now = Number(options.now) || 0;
      const src = payload && typeof payload === 'object' ? payload : {};
      const list = Array.isArray(src.alerts) ? src.alerts : Array.isArray(payload) ? payload : [];
      const prot = options.prot && typeof options.prot === 'object' ? options.prot : {};
      const seen = new Set();
      const out = [];
      list.forEach((raw) => {
        if (!raw || typeof raw !== 'object') return;
        const id = parseTargetId(raw.playerId != null ? raw.playerId : raw.id);
        if (!id || seen.has(id)) return;
        if (isBlacklisted(options.blacklist, id)) return;
        if (isOwnFaction(raw.factionId || options.factionId, options.skipFactionId)) return;
        const muggedAt = Number(prot[id]) || 0;
        if (muggedAt && mugProtection(muggedAt, now).active) return;
        seen.add(id);
        const name = cleanText(raw.name, 40) || ('Player ' + id);
        const status = cleanText(raw.status, 20);
        const createdAt = Number(raw.createdAt) || now;
        const saleValue = Number(raw.saleValue) || 0;
        const trigger = cleanText(raw.trigger, 120) || 'Radar hit';
        const mugMin = Number(raw.mugMin);
        const mugMax = Number(raw.mugMax);
        const levelN = Number(raw.level);
        out.push({
          id,
          name,
          saleValue,
          summary: trigger,
          source: '24/7 Barracuda Radar',
          detectedAt: createdAt,
          alerted: false,
          workerAlertId: workerPingKey(raw) || (id + ':' + createdAt),
          score: Math.max(0, Math.min(100, Math.round(Number(raw.score) || 0))),
          fairFight: parseFfNumber(raw.fairFight != null ? raw.fairFight : raw.fair_fight),
          bsHuman: cleanText(raw.bsHuman || raw.bs_estimate_human || raw.bsEstimateHuman || '', 24),
          bsEstimate: parseFfNumber(raw.bsEstimate != null ? raw.bsEstimate : raw.bs_estimate),
          mugMin: Number.isFinite(mugMin) ? mugMin : 0,
          mugMax: Number.isFinite(mugMax) ? mugMax : 0,
          clothing: !!raw.clothing,
          snap: {
            id,
            name,
            level: Number.isFinite(levelN) ? levelN : null,
            state: status,
            activity: activityFromStatusDesc(status, raw.statusDesc),
            until: 0,
            clothing: !!raw.clothing,
            factionId: parseTargetId(raw.factionId) || '',
            fetchedAt: createdAt,
          },
        });
      });
      return out;
    }

    function newWorkerPings(alerts, seenIds) {
      const seen = new Set(compactSeenWorkerIds(Array.isArray(seenIds) ? seenIds : Object.keys(seenIds || {}).filter((k) => seenIds[k])));
      const fresh = new Set();
      const out = [];
      (Array.isArray(alerts) ? alerts : []).forEach((row) => {
        const key = workerPingKey(row);
        if (!key || seen.has(key) || fresh.has(key)) return;
        fresh.add(key);
        out.push(row);
      });
      return out;
    }

    function seedExchangeIds(ids, cooldown, now, cap) {
      const limit = Math.max(1, Number(cap) || RADAR.exchangeSeed);
      const cool = cooldown && typeof cooldown === 'object' ? cooldown : {};
      const t = Number(now) || 0;
      const out = [];
      (Array.isArray(ids) ? ids : []).forEach((raw) => {
        if (out.length >= limit) return;
        const id = parseTargetId(raw);
        if (!id) return;
        if (cool[id] && t - cool[id] < RADAR.cooldownSec) return;
        if (!out.includes(id)) out.push(id);
      });
      return out;
    }

    function parseItemCatalog(data) {
      const rows = data && Array.isArray(data.items) ? data.items : Array.isArray(data) ? data : [];
      const seen = new Set();
      const out = [];
      rows.forEach((row) => {
        if (!row || typeof row !== 'object') return;
        const id = Number(row.item_id != null ? row.item_id : row.id);
        if (!Number.isInteger(id) || id <= 0 || id > 999999 || seen.has(id)) return;
        seen.add(id);
        const name = cleanText(row.item_name || row.name, 40);
        if (!name) return;
        out.push({
          id,
          name,
          marketPrice: Number(row.market_price) || 0,
          bazaars: Number(row.total_bazaars) || 0,
        });
      });
      return out;
    }

    function fallbackItemCatalog() {
      return Object.keys(RADAR.itemNames).map((id) => ({
        id: Number(id),
        name: RADAR.itemNames[id],
        marketPrice: 0,
        bazaars: 0,
      }));
    }

    function rememberItemNames(items) {
      (Array.isArray(items) ? items : []).forEach((row) => {
        const id = Number(row && (row.id != null ? row.id : row.item_id));
        const name = cleanText(row && (row.name || row.item_name), 40);
        if (Number.isInteger(id) && id > 0 && name) RADAR.itemNames[id] = name;
      });
    }

    function searchItemCatalog(catalog, query, limit) {
      const q = String(query == null ? '' : query).trim().toLowerCase();
      const cap = Math.max(1, Number(limit) || 8);
      const rows = Array.isArray(catalog) && catalog.length ? catalog : fallbackItemCatalog();
      if (!q) return rows.slice(0, cap);
      const scored = [];
      rows.forEach((row) => {
        const name = String(row.name || '').toLowerCase();
        const id = String(row.id);
        let rank = -1;
        if (id === q) rank = 0;
        else if (name === q) rank = 1;
        else if (name.startsWith(q)) rank = 2;
        else if (name.indexOf(q) !== -1) rank = 3;
        else if (id.startsWith(q)) rank = 4;
        if (rank >= 0) scored.push({ row, rank });
      });
      scored.sort((a, b) => a.rank - b.rank || a.row.name.localeCompare(b.row.name));
      return scored.slice(0, cap).map((s) => s.row);
    }

    function catalogFresh(entry, now) {
      return !!(entry && Array.isArray(entry.items) && entry.items.length
        && isNum(entry.savedAt) && (Number(now) - entry.savedAt) < RADAR.catalogTtlSec);
    }

    function looksLikeChallenge(text) {
      const body = String(text || '');
      return /^\s*</.test(body) && /cloudflare|cf-challenge|just a moment|attention required|cf-browser-verification/i.test(body);
    }

    function radarBackoffSec(status, text, failures) {
      if (Number(status) === 429) return 60;
      if (looksLikeChallenge(text)) return 90;
      const n = Math.max(1, Number(failures) || 1);
      return Math.min(180, 15 * Math.pow(2, n - 1));
    }

    function pad2(n) {
      return String(n).padStart(2, '0');
    }

    function formatLicenseExpiry(expiresAt) {
      const t = Math.floor(Number(expiresAt) || 0);
      if (t <= 0) return '';
      const d = new Date(t * 1000);
      return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate())
        + ' ' + pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes()) + ' TCT';
    }

    const LIMITED_ACCESS_LEVEL = 3;
    const LIMITED_KEY_CREATE_URL = 'https://www.torn.com/preferences.php#tab=api?step=addNewKey&title=Barracuda&type=3';
    const LIMITED_KEY_MESSAGE = 'Barracuda needs a Limited Access Torn API key. Create a Limited Access key and save it in Settings.';

    function parseKeyInfo(data) {
      const src = data && typeof data === 'object' ? data : {};
      const info = src.info && typeof src.info === 'object' ? src.info : src;
      const access = info.access && typeof info.access === 'object' ? info.access : {};
      const rawLevel = info.access_level != null ? info.access_level
        : access.level != null ? access.level
          : src.access_level;
      const level = Number(rawLevel);
      const accessType = cleanText(info.access_type || access.type || src.access_type || '', 40);
      return {
        accessLevel: Number.isFinite(level) ? level : null,
        accessType,
      };
    }

    function keyAccessDecision(data) {
      const parsed = parseKeyInfo(data);
      if (parsed.accessLevel == null) {
        return {
          ok: false,
          retry: true,
          limited: false,
          accessLevel: null,
          accessType: parsed.accessType,
          message: 'Torn did not say what this key can do. Try again in a moment.',
        };
      }
      if (parsed.accessLevel < LIMITED_ACCESS_LEVEL) {
        const kind = parsed.accessType || 'below Limited Access';
        return {
          ok: false,
          retry: false,
          limited: false,
          accessLevel: parsed.accessLevel,
          accessType: parsed.accessType,
          message: 'Barracuda needs a Limited Access Torn API key. This key is ' + kind + '. Create a Limited Access key and save it in Settings.',
        };
      }
      return {
        ok: true,
        retry: false,
        limited: true,
        accessLevel: parsed.accessLevel,
        accessType: parsed.accessType,
        message: 'Limited Access key saved and working.',
      };
    }

    function dropTarget(targets, id) {
      const pid = String(id || '');
      return (Array.isArray(targets) ? targets : []).filter((t) => t && String(t.id) !== pid);
    }

    function licenseBalanceView(license, now) {
      const row = license && typeof license === 'object' ? license : {};
      const t = Math.max(0, Math.floor(Number(now) || 0));
      const expiresAt = Math.max(0, Math.floor(Number(row.expiresAt) || 0));
      let status = 'Subscribe';
      if (row.owner) status = 'Owner';
      else if (row.active && (!expiresAt || expiresAt > t)) status = 'Active';
      else if (expiresAt) status = 'Expired';
      const left = row.owner ? null : Math.max(0, expiresAt - t);
      const days = left == null ? null : Math.floor(left / 86400);
      const hours = left == null ? null : Math.floor((left % 86400) / 3600);
      return {
        status,
        daysLeft: days,
        hoursLeft: hours,
        remainingText: row.owner ? 'No expiry' : (days + 'd ' + hours + 'h'),
        expiresText: row.owner ? 'Owner access does not expire' : (expiresAt ? formatLicenseExpiry(expiresAt) : 'None'),
        totalXanax: Math.max(0, Number(row.totalXanax) || 0),
      };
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

    return {
      VERSION, LIMITS, SOURCES, INTERVALS, MUG, RADAR, BLOCKED_STATES, clamp, parseMoney, formatMoney, formatShort, parseTargetId,
      attackUrl, profileUrl, cleanText, toSnapshot, isTimed, secondsLeft, formatCountdown, formatAgo, statusLabel,
      statusLine, exitAlert, releaseText, byMoment, statusChange, dueTargets, rollingWindow, describeApiError, tornErrorText, describeTornJsonError, mugEstimate, dayStart, weekStart,
      summarize, groupByDay, makeLogEntry, firstPrice, firstCount, itemNameFromHash,
      parseItemIds, itemLabel, parseWeav3r, diffBazaar, parseActiveTraders, diffTraders, mugScore, radarAlertWorthy,
      looksLikeChallenge, radarBackoffSec, compactListing, expandListing, compactListings, serializeRadarState,
      hydrateRadarState, seedExchangeIds, parseItemCatalog, fallbackItemCatalog, rememberItemNames,
      searchItemCatalog, catalogFresh,
      isClothingStore, clothingRating, formatMugRange, mugProtection, formatProtBadge,
      parseFfStats, ffTier, formatBsEstimate, formatStatEstimate, ffCacheFresh, incomingMuggers, parseRrGames, rrGameKey, finishedRrGames,
      autoWatchRrGames, rrPot, rrMugRange, shouldDelayRrFinish, extractSeatUserId, parseHoldemSeats,
      detectTableExits, emptyExitTracker, pokerRoomKey, occupiedSeatIds, RR_AUTO_WATCH_DEFAULT, POKER_EXIT_DEFAULT, STAKE_OPTIONS,
      EXIT_MISSING_TICKS, EXIT_COOLDOWN_MS, EXIT_HISTORY_CAP,
      PROT_SEC, FF_CACHE_SEC, CLOTHING_TYPE, CLOTHING_PENALTY, FF_SAFE, FF_MID,
      buyMugMath, factionIdOf, parseSkipFaction, outgoingMugs, parseMugMessage, mugAlreadyLogged,
      logAnalytics, pruneRejects, isRejected, rememberReject, normalizeBlacklist, isBlacklisted,
      isOwnFaction, radarSkipReason, radarRejectReason, isPeoplePage, sortPeopleByFf,
      REJECT_TTL, DEFAULT_SKIP_FACTION, MARKET_FEE, LIKELY_WEIGHT,
      normalizeWorkerAlerts, newWorkerPings, compactSeenWorkerIds, workerPingKey,
      formatLicenseExpiry, licenseBalanceView,
      LIMITED_ACCESS_LEVEL, LIMITED_KEY_CREATE_URL, LIMITED_KEY_MESSAGE,
      parseKeyInfo, keyAccessDecision, dropTarget,
      BUG_REPORT_XID, BUG_REPORT_MAIL_URL, BUG_REPORT_RING_MAX, BUG_REPORT_STASH_MS,
      BUG_REPORT_DISCORD_URL, BUG_REPORT_DISCORD_HOST,
      redactBugText, redactBugUrl, createBugRing, formatBugReport, isFreshBugStash, isBugMailCompose,
      applyBugWhatHappened, buildBugReportPayload, interpretBugReportResponse, sendBugReport,
    };
  })();

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Core;
    return;
  }

  if (document.getElementById('mugdesk-host')) return;

  // =====================================================================
  // STORAGE: userscript storage when present, otherwise this site's localStorage
  // =====================================================================
  const PREFIX = 'mugdesk:';
  const useGM = (function () {
    try {
      if (typeof GM_getValue !== 'function' || typeof GM_setValue !== 'function') return false;
      const probe = GM_getValue(PREFIX + 'settings');
      return !(probe && typeof probe.then === 'function');
    } catch (e) { return false; }
  })();

  // What tabs use to coordinate goes in localStorage, which every open tab sees at once.
  const SHARED = ['calls', 'alerted', 'showing', 'tried'];

  const store = {
    // Internal values that did not fit, by name. They still count, here and on this tab's next pages.
    // While there are any, automatic checks wait.
    unsaved: (() => {
      try { return JSON.parse(window.sessionStorage.getItem(PREFIX + 'unsaved')) || {}; } catch (e) { return {}; }
    })(),
    get full() { return Object.keys(this.unsaved).length > 0; },
    read(name) {
      return useGM && !SHARED.includes(name) ? GM_getValue(PREFIX + name) : window.localStorage.getItem(PREFIX + name);
    },
    get(name, fallback) {
      if (name in this.unsaved) return this.unsaved[name];
      try {
        const raw = this.read(name);
        if (raw === undefined || raw === null || raw === '') return fallback;
        const value = JSON.parse(raw);
        return value === null ? fallback : value;
      } catch (e) { return fallback; }
    },
    // Returns false when the value was not saved. Torn PDA reports no error when storage is full, so
    // the value is read back to be sure.
    set(name, value) {
      try {
        const raw = JSON.stringify(value);
        if (useGM && !SHARED.includes(name)) GM_setValue(PREFIX + name, raw);
        else window.localStorage.setItem(PREFIX + name, raw);
        if (this.read(name) !== raw) return false;
        delete this.unsaved[name];
        return true;
      } catch (e) { return false; }
    },
    // For values the script needs to behave (call times, pauses, statuses, alerts already given).
    keep(name, value) {
      const wasFull = this.full;
      this.unsaved[name] = value;
      Object.keys(this.unsaved).forEach((n) => this.set(n, this.unsaved[n]));
      if (!this.full && !wasFull) return;
      try {
        if (this.full) window.sessionStorage.setItem(PREFIX + 'unsaved', JSON.stringify(this.unsaved));
        else window.sessionStorage.removeItem(PREFIX + 'unsaved');
      } catch (e) { /* they still count on this page */ }
      if (this.full && !wasFull) say(FULL_MESSAGE, true);
      if (!this.full && messageText.textContent === FULL_MESSAGE) say('');
    },
    del(name) {
      delete this.unsaved[name];
      try {
        if (!useGM || SHARED.includes(name)) window.localStorage.removeItem(PREFIX + name);
        else if (typeof GM_deleteValue === 'function') GM_deleteValue(PREFIX + name);
        else GM_setValue(PREFIX + name, '');
      } catch (e) { /* nothing saved, nothing to remove */ }
    },
  };
  // Torn PDA, and browsers without userscript storage, keep the targets and log in that same full storage.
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

  const FULL_MESSAGE = 'Torn\'s storage on this device is full, so automatic checks are off. '
    + (!useGM || typeof PDA_httpGet === 'function'
      ? 'Delete old mugs, or data kept by other Torn scripts, then press Check all now. Clearing all of Torn\'s browser data would erase your targets and mug log.'
      : 'Delete data kept by other Torn scripts, then press Check all now. Your targets and mug log are stored separately.');

  const DEFAULTS = {
    interval: 0, sound: true, activityAlerts: true,
    market: true, threshold: 50000000, watchAll: true, usePdaKey: true,
    plunder: 0, merits: 0, other: 0,
    radar: false, radarWeav3r: true, radarExchange: true, radarAlerts: true,
    radarMinSale: Core.RADAR.minSale, radarMaxLevel: 0,
    radarItems: Core.RADAR.defaultItems.join(', '), radarPollSec: Core.RADAR.weav3rSec,
    hideClothing: true, maxFF: 0, skipFactionId: Core.DEFAULT_SKIP_FACTION,
    useWorkerFeed: true,
    workerFeedUrl: 'https://mug-radar-worker.grassyknoll.workers.dev/feed',
    workerToken: '',
    workerPollSec: 12,
    rrAutoWatchMin: Core.RR_AUTO_WATCH_DEFAULT,
    pokerExitMin: Core.POKER_EXIT_DEFAULT,
    rrVibrate: true,
  };
  const asList = (v) => (Array.isArray(v) ? v : []);
  const asMap = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  const getSettings = () => Object.assign({}, DEFAULTS, asMap(store.get('settings', {})));
  function setSetting(name, value, message) {
    const saved = store.set('settings', Object.assign(getSettings(), { [name]: value }));
    say(saved ? message || '' : 'This device would not save that setting. Its storage may be full.', !saved);
    return saved;
  }
  const getTargets = () => asList(store.get('targets', [])).filter((t) => t && /^\d+$/.test(t.id));
  const getSnaps = () => asMap(store.get('snaps', {}));
  const getLog = () => asList(store.get('log', [])).filter((e) => e && Number.isFinite(e.amount) && Number.isFinite(e.at));
  const getProt = () => asMap(store.get('prot', {}));
  const getFfCache = () => asMap(store.get('ffcache', {}));
  const getRrWatch = () => asList(store.get('rrwatch', [])).filter((g) => g && g.id && g.key);
  const getBlacklist = () => Core.normalizeBlacklist(store.get('blacklist', []));
  const getRejects = () => Core.pruneRejects(asMap(store.get('radarRejects', {})), tornNow());
  function saveRejects(map) {
    store.set('radarRejects', Core.pruneRejects(map, tornNow()));
  }
  function skipFactionId() {
    return Core.parseSkipFaction(getSettings().skipFactionId);
  }
  function addBlacklist(id) {
    const pid = Core.parseTargetId(id);
    if (!pid) return false;
    const list = getBlacklist();
    if (!list.includes(pid)) list.push(pid);
    store.set('blacklist', list);
    saveRejects(Core.rememberReject(getRejects(), pid, 'Blacklisted', tornNow()));
    radar.feed = radar.feed.filter((c) => c.id !== pid);
    persistRadar();
    return true;
  }
  function clearBlacklistAndRejects() {
    store.set('blacklist', []);
    store.set('radarRejects', {});
  }
  function radarSkipNow(id, factionId) {
    return Core.radarSkipReason(id, {
      blacklist: getBlacklist(),
      rejects: getRejects(),
      factionId,
      skipFactionId: skipFactionId(),
      now: tornNow(),
    });
  }
  function ffKey() {
    const own = store.get('ffKey', '');
    return typeof own === 'string' ? own : '';
  }
  function markMugged(id, at) {
    const pid = Core.parseTargetId(id);
    if (!pid) return;
    const prot = getProt();
    prot[pid] = Math.floor(Number(at) || tornNow());
    store.keep('prot', prot);
  }
  function protectionOf(id, now) {
    return Core.mugProtection(getProt()[id], now || tornNow());
  }
  function ffOf(id) {
    const entry = getFfCache()[id];
    return Core.ffCacheFresh(entry, localSec()) ? entry : (entry || null);
  }
  function ffRecord(id, extra) {
    const cached = id ? ffOf(id) : null;
    if (cached && Core.formatStatEstimate(cached)) return cached;
    if (!extra || typeof extra !== 'object') return cached;
    return {
      fair_fight: extra.fair_fight != null ? extra.fair_fight : extra.fairFight,
      fairFight: extra.fairFight != null ? extra.fairFight : extra.fair_fight,
      bs_estimate: extra.bs_estimate != null ? extra.bs_estimate : extra.bsEstimate,
      bsEstimate: extra.bsEstimate != null ? extra.bsEstimate : extra.bs_estimate,
      bs_estimate_human: extra.bs_estimate_human || extra.bsHuman || extra.bsEstimateHuman || '',
      bsHuman: extra.bsHuman || extra.bs_estimate_human || '',
    };
  }
  function hasCachedStat() {
    const cache = getFfCache();
    return Object.keys(cache).some((id) => !!Core.formatStatEstimate(cache[id]));
  }
  function ffHintNeeded() {
    return !ffKey() && !hasCachedStat();
  }
  function statBadge(ff, className) {
    const label = Core.formatStatEstimate(ff);
    if (!label) return null;
    const fair = ff && (ff.fair_fight != null ? ff.fair_fight : ff.fairFight);
    const tier = Core.ffTier(fair);
    return h('span', { class: className + (tier ? ' ' + tier : '') }, label);
  }
  function withStatText(id, text, extra) {
    const label = Core.formatStatEstimate(ffRecord(id, extra));
    if (!label) return text;
    const body = String(text || '');
    return body.indexOf(label) >= 0 ? body : (body ? body + ' · ' + label : label);
  }
  function hydrateFfFromWorker(rows) {
    const cache = getFfCache();
    const now = localSec();
    let changed = false;
    (Array.isArray(rows) ? rows : []).forEach((row) => {
      if (!row || !row.id) return;
      const fairFight = row.fairFight != null ? Number(row.fairFight) : (row.fair_fight != null ? Number(row.fair_fight) : null);
      const bsEstimate = row.bsEstimate != null ? Number(row.bsEstimate) : (row.bs_estimate != null ? Number(row.bs_estimate) : null);
      const human = Core.cleanText(row.bsHuman || row.bs_estimate_human || row.bsEstimateHuman || '', 24);
      const fairOk = Number.isFinite(fairFight) ? fairFight : null;
      const bsOk = Number.isFinite(bsEstimate) ? bsEstimate : null;
      if (fairOk == null && bsOk == null && !human) return;
      const existing = cache[row.id];
      if (existing && existing.source !== 'worker' && Core.ffCacheFresh(existing, now)) return;
      cache[row.id] = {
        player_id: row.id,
        fair_fight: fairOk,
        bs_estimate: bsOk,
        bs_estimate_human: human,
        last_updated: 0,
        fetchedAt: now,
        source: 'worker',
        missing: false,
      };
      changed = true;
    });
    if (changed) store.set('ffcache', cache);
  }

  // =====================================================================
  // TORN API: one queue, 40 calls per rolling minute across tabs, backs off on errors
  // =====================================================================
  const PDA_KEY = '###PDA-APIKEY###';
  const pdaKeyReady = /^[A-Za-z0-9]{16}$/.test(PDA_KEY);
  const gmRequest = typeof GM_xmlhttpRequest === 'function' ? GM_xmlhttpRequest : null;
  const pdaGet = typeof PDA_httpGet === 'function' ? PDA_httpGet : null;
  let keyInUrl = !gmRequest && !pdaGet; // a plain fetch sends the key the simple way, without a CORS preflight

  function usableApiKey(value) {
    const key = String(value || '').trim();
    if (!key || key === PDA_KEY || key === '###PDA-APIKEY###') return '';
    return key;
  }
  function apiKey() {
    const own = usableApiKey(store.get('key', ''));
    if (own) return own;
    return pdaKeyReady && getSettings().usePdaKey ? PDA_KEY : '';
  }

  const bugReporter = createBugReporter({
    core: Core,
    id: 'barracuda',
    name: 'Barracuda',
    version: Core.VERSION,
    stashKey: 'mugdesk:bugReport',
    secrets: function () {
      const s = getSettings();
      return [apiKey(), store.get('key', ''), PDA_KEY, s.workerToken, ffKey(), store.get('ffKey', ''), getSessionToken()];
    },
    keyConfigured: function () { return !!apiKey(); },
    state: function () {
      const s = getSettings();
      return {
        tab: typeof currentTab === 'string' ? currentTab : '',
        radar: !!s.radar,
        market: !!s.market,
        interval: s.interval,
        target_count: (store.get('targets', []) || []).length,
        log_count: (store.get('log', []) || []).length,
        worker_feed: s.useWorkerFeed !== false,
        last_worker_sync: radar && radar.lastWorkerSync ? radar.lastWorkerSync : 0,
      };
    },
    readStash: function () { return store.get('bugReport', null); },
    writeStash: function (stash) { store.set('bugReport', stash); },
    clearStash: function () { store.del('bugReport'); },
  });

  function savedKeyAccess() {
    return asMap(store.get('keyAccess', {}));
  }
  function rememberKeyAccess(key, decision) {
    if (!key || !decision || decision.retry) return;
    store.set('keyAccess', {
      key,
      ok: !!decision.ok,
      accessLevel: decision.accessLevel,
      accessType: decision.accessType || '',
    });
  }
  function keyAccessBlocked() {
    const rec = savedKeyAccess();
    return rec.ok === false && rec.key && rec.key === apiKey();
  }

  const localSec = () => Date.now() / 1000;
  function clockOffset() {
    const c = asMap(store.get('clock', {}));
    return Number.isFinite(c.offset) ? c.offset : 0;
  }
  const tornNow = () => localSec() + clockOffset();

  function httpGet(url, headers) {
    const timeout = 15000;
    let job;
    if (gmRequest) {
      job = new Promise((resolve, reject) => {
        gmRequest({
          method: 'GET', url, headers, timeout, anonymous: true,
          onload: (r) => resolve({ status: Number(r.status) || 0, text: r.responseText }),
          onerror: () => reject(new Error('network')),
          ontimeout: () => reject(new Error('timeout')),
          onabort: () => reject(new Error('network')),
        });
      });
    } else if (pdaGet) {
      job = Promise.resolve().then(() => pdaGet(url, headers))
        .then((r) => ({ status: Number(r && r.status) || 200, text: r && (r.responseText != null ? r.responseText : r.body) }));
    } else {
      job = window.fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer' })
        .then((r) => r.text().then((text) => ({ status: r.status, text })));
    }
    let timer;
    const limit = new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('timeout')), timeout + 1000); });
    return Promise.race([job, limit]).then((res) => {
      try {
        let code = '';
        let message = '';
        try {
          const data = JSON.parse(res && res.text);
          if (data && data.error) {
            code = data.error.code;
            message = data.error.error || data.error.message || '';
          }
        } catch (e) { /* ignore parse */ }
        bugReporter.recordRequest({ url: url, status: res && res.status, code: code, message: message });
      } catch (e) { /* ignore */ }
      return res;
    }, (err) => {
      try { bugReporter.recordRequest({ url: url, status: 0, message: err && err.message ? err.message : 'network' }); } catch (e) { /* ignore */ }
      throw err;
    }).finally(() => clearTimeout(timer));
  }

  class ApiProblem extends Error {
    constructor(info) { super(info.message); this.action = info.action; this.waitSec = info.waitSec; }
  }

  // Shared between tabs so one tab's error also pauses the others.
  const getPause = () => asMap(store.get('pause', {}));
  function pauseLeft() {
    const p = getPause();
    if (p.stopped) return Infinity;
    if (!(p.at <= localSec() + 5)) return 0; // set by a clock that has since been put back
    return Math.min(3600, Math.max(0, (Number(p.until) || 0) - localSec()));
  }

  function countCall() {
    const w = Core.rollingWindow(store.get('calls', []), Date.now(), Core.LIMITS.callsPerMinute);
    if (!w.allowed) return Math.max(50, w.waitMs);
    store.keep('calls', w.live.concat(Date.now()));
    return 0;
  }
  // One tab at a time, so two tabs cannot both take the last free slot.
  function takeCallSlot() {
    return navigator.locks ? navigator.locks.request('mugdesk-calls', countCall).catch(countCall) : countCall();
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function callTorn(path, opts) {
    const options = opts || {};
    const key = options.key || apiKey();
    if (!key) throw new ApiProblem({ action: 'stop', waitSec: 0, message: 'Add your Limited Access API key in Settings to check targets.' });
    if (!options.key && path !== '/key/info' && keyAccessBlocked()) {
      throw new ApiProblem({ action: 'stop', waitSec: 0, message: Core.LIMITED_KEY_MESSAGE });
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!options.ignorePause && pauseLeft() > 0) throw new ApiProblem({ action: 'paused', waitSec: 0, message: getPause().message || 'Checks are paused.' });
      for (let wait = await takeCallSlot(); wait; wait = await takeCallSlot()) await sleep(Math.min(wait, 2000));
      const url = 'https://api.torn.com/v2' + path + (path.includes('?') ? '&' : '?')
        + 'comment=MugDesk&timestamp=' + Math.floor(Date.now() / 1000)
        + (keyInUrl ? '&key=' + encodeURIComponent(key) : '');
      let info = null;
      try {
        const res = await httpGet(url, keyInUrl ? {} : { Authorization: 'ApiKey ' + key });
        let data = null;
        try { data = JSON.parse(res.text); } catch (e) { /* handled below */ }
        if (data && data.error) {
          const code = Number(data.error && typeof data.error === 'object' ? data.error.code : NaN);
          if (code === 1 && !keyInUrl) { keyInUrl = true; continue; } // the header was dropped on the way
          info = Core.describeTornJsonError(data);
          if (options.soft && (code === 16 || info.action === 'stop')) {
            throw new ApiProblem({ action: 'soft', waitSec: 0, message: options.softMessage || info.message });
          }
        } else if (data && res.status < 400) {
          return data;
        } else {
          info = { action: 'wait', waitSec: res.status === 429 ? 60 : 30, message: 'Torn sent a reply this script could not read. Checks resume shortly.' };
        }
      } catch (e) {
        if (e instanceof ApiProblem) throw e;
        info = { action: 'wait', waitSec: 15, message: 'Could not reach the Torn API. Check your connection; checks resume in 15 seconds.' };
      }
      // A key that was replaced while this call was running must not be marked bad.
      if (!options.soft && !options.key && info.action === 'stop' && apiKey() === key) store.keep('pause', { stopped: true, message: info.message });
      if (!options.soft && !options.key && info.action === 'wait') store.keep('pause', { at: localSec(), until: localSec() + info.waitSec, message: info.message });
      throw new ApiProblem(info);
    }
    throw new ApiProblem({ action: 'stop', waitSec: 0, message: 'Torn did not receive your API key. Enter it again in Settings.' });
  }

  async function enrichSnapshot(id, data) {
    const next = Core.toSnapshot(data, id, tornNow());
    if (!next) return null;
    if (data && (data.job || (data.profile && data.profile.job))) return next;
    try {
      const jobData = await callTorn('/user/' + encodeURIComponent(id) + '/job', { soft: true, softMessage: 'Could not read that player\'s job.' });
      next.clothing = Core.isClothingStore(jobData);
      next.clothingRating = next.clothing ? Core.clothingRating(jobData) : null;
    } catch (e) { /* profile still usable without job */ }
    if (!next.factionId && skipFactionId()) {
      try {
        const fac = await callTorn('/user/' + encodeURIComponent(id) + '/faction', { soft: true, softMessage: 'Could not read that player\'s faction.' });
        next.factionId = Core.factionIdOf(fac) || '';
      } catch (e) { /* profile still usable without faction */ }
    }
    return next;
  }

  // Hospital timers are in Torn's time, so measure how far this device's clock is off. Kept for 30 minutes,
  // or until the device's clock is seen to jump.
  let clockJob = null;
  function syncClock(force) {
    const c = asMap(store.get('clock', {}));
    if (!force && Number.isFinite(c.at) && Math.abs(localSec() - c.at) < Core.LIMITS.clockMaxAge) return Promise.resolve();
    if (clockJob && !force) return clockJob;
    const job = (async () => {
      const t0 = localSec();
      const data = await callTorn('/user/timestamp');
      const t1 = localSec();
      if (!Number.isFinite(data.timestamp)) return;
      // Waiting for a free call slot can stretch t0..t1; the reply itself is what matters.
      const offset = data.timestamp + 0.5 - (t1 - t0 < 3 ? (t0 + t1) / 2 : t1);
      store.keep('clock', { offset: Math.abs(offset) < 1.5 ? 0 : offset, at: t1 });
    })().finally(() => { if (clockJob === job) clockJob = null; });
    clockJob = job;
    return job;
  }
  let clockDrift = Date.now() - performance.now();
  function noticeClockJump() {
    const drift = Date.now() - performance.now();
    if (Math.abs(drift - clockDrift) > 1500) store.keep('clock', { offset: clockOffset(), at: 0 });
    clockDrift = drift;
  }

  // =====================================================================
  // TARGET CHECKS
  // =====================================================================
  const checking = new Set();
  let refreshing = false;
  let apiMessage = false; // the message on show is about a failed check, so a later good check clears it

  // When each target was last tried, whether or not it worked. Shared, so two open windows take turns.
  function markTried(id) {
    const before = asMap(store.get('tried', {}));
    const now = { [id]: tornNow() };
    getTargets().forEach((t) => { if (t.id !== id && before[t.id]) now[t.id] = before[t.id]; });
    store.keep('tried', now);
  }

  async function checkTarget(id) {
    if (checking.has(id)) return;
    checking.add(id);
    renderTargets();
    try {
      markTried(id);
      const offset = clockOffset();
      await syncClock(false);
      if (clockOffset() !== offset) markTried(id);
      const data = await callTorn('/user/' + encodeURIComponent(id) + '/profile?striptags=true');
      const next = await enrichSnapshot(id, data);
      if (!next) throw new ApiProblem({ action: 'retry', waitSec: 0, message: 'Torn sent a profile without a status. Try again.' });
      if (!getTargets().some((t) => t.id === id)) return; // removed while the call was running
      const snaps = getSnaps();
      const prev = snaps[id];
      snaps[id] = next;
      store.keep('snaps', snaps);
      if (apiMessage) say('');
      const change = Core.statusChange(prev, next, getSettings().activityAlerts);
      if (change) announceChange(id, change, next.state === 'Okay');
    } catch (e) {
      if (e.action === 'badId') {
        store.set('targets', getTargets().map((t) => (t.id === id ? Object.assign({}, t, { invalid: true }) : t)));
      } else {
        say(e instanceof ApiProblem ? e.message : 'Something went wrong while checking. Try again.', true);
        apiMessage = true;
      }
      throw e;
    } finally {
      checking.delete(id);
      renderTargets();
    }
  }

  async function refreshAll() {
    if (store.full) {
      store.keep('tried', store.get('tried', {})); // there may be room again
      if (store.full) say(FULL_MESSAGE, true);
    }
    const now = tornNow();
    const snaps = getSnaps();
    const todo = getTargets().filter((t) => !t.invalid
      && !(snaps[t.id] && Math.abs(now - snaps[t.id].fetchedAt) < Core.LIMITS.freshSec));
    if (!getTargets().length) return say('Add a target first.');
    if (!todo.length) return store.full ? undefined : say('Everyone was checked in the last ' + Core.LIMITS.freshSec + ' seconds.');
    refreshing = true;
    try {
      for (const t of todo) {
        try { await checkTarget(t.id); } catch (e) { if (e.action !== 'badId' && e.action !== 'retry') return; }
      }
    } finally {
      refreshing = false;
      renderTargets();
    }
  }

  function autoCheck() {
    const interval = getSettings().interval;
    if (!interval || document.hidden || checking.size >= 2 || store.full || !apiKey() || pauseLeft() > 0) return;
    const next = Core.dueTargets(getTargets(), getSnaps(), tornNow(), interval, asMap(store.get('tried', {}))).find((id) => !checking.has(id));
    if (next) checkTarget(next).catch(() => {});
  }

  // Browsers slow a background tab's timers to about once a minute. A small worker keeps the one-second
  // tick going there. It only counts time; background tabs never call the API.
  let ticker = null;
  let tickerBlocked = false; // by the browser or the site. Trying again would look like a working tick.
  let lastBeat = -Infinity;
  function startTicker() {
    if (ticker || tickerBlocked || !getTargets().length) return;
    try {
      const url = URL.createObjectURL(new Blob(['setInterval(function () { postMessage(0); }, 1000);'], { type: 'text/javascript' }));
      ticker = new Worker(url);
      lastBeat = performance.now();
      ticker.onmessage = () => { lastBeat = performance.now(); checkTimers(); };
      ticker.onerror = () => { tickerBlocked = true; stopTicker(); };
    } catch (e) { tickerBlocked = true; stopTicker(); }
  }
  function stopTicker() {
    if (ticker) ticker.terminate();
    ticker = null;
    lastBeat = -Infinity;
  }

  // The release warning runs from the stored release time, so it needs no API call.
  function checkTimers() {
    const now = tornNow();
    const snaps = getSnaps();
    const targets = getTargets();
    const visible = !document.hidden;
    // The tab you are looking at does the announcing. It says so here while a release is near.
    if (visible) {
      const near = targets.some((t) => { const left = Core.secondsLeft(snaps[t.id], now); return left > 0 && left < 90; });
      if (near) store.keep('showing', Date.now());
    } else if (Math.abs(Date.now() - (Number(store.get('showing', 0)) || 0)) < 3000) return;
    // Without the steady tick, warn early and say how long is left, because the next tick may come too late.
    const lead = visible || performance.now() - lastBeat < 5000 ? Core.LIMITS.exitWarnSec : Core.LIMITS.exitEarlySec;
    const tab = { visible, lead, canSound: canSound() };
    const alerted = asMap(store.get('alerted', {}));
    targets.map((t) => snaps[t.id])
      .filter((snap) => snap && Core.exitAlert(snap, now, alerted[snap.id], tab))
      .sort((a, b) => Core.byMoment(a.until, b.until, now))
      .forEach((snap) => {
        alerted[snap.id] = { until: snap.until, seen: visible, heard: tab.canSound };
        store.keep('alerted', alerted);
        announceRelease(snap);
      });
  }

  function addTarget(id, note, source) {
    const targets = getTargets();
    const known = targets.find((t) => t.id === id);
    if (known) return { ok: false, message: 'You are already watching this player.' };
    if (targets.length >= Core.LIMITS.maxTargets) {
      return { ok: false, message: 'The list holds ' + Core.LIMITS.maxTargets + ' targets. Remove one first.' };
    }
    const target = { id, note: Core.cleanText(note, Core.LIMITS.maxNote), source: Core.SOURCES.includes(source) ? source : 'Other', addedAt: Math.floor(localSec()) };
    if (!store.set('targets', [target].concat(targets))) return { ok: false, message: 'This device would not save the target. Its storage may be full.' };
    if (apiKey()) checkTarget(id).catch(() => {});
    return { ok: true, message: apiKey() ? 'Added.' : 'Added. Save a Limited Access API key in Settings to see their status.' };
  }

  function removeTarget(id) {
    const targets = getTargets();
    const index = targets.findIndex((t) => t.id === id);
    if (index < 0) return;
    const removed = targets[index];
    const snaps = getSnaps();
    const snap = snaps[id];
    delete snaps[id];
    store.keep('snaps', snaps);
    store.set('targets', Core.dropTarget(targets, id));
    const alerted = asMap(store.get('alerted', {}));
    const record = alerted[id];
    delete alerted[id];
    store.keep('alerted', alerted);
    dropAlerts((x) => x.id === id);
    notes = notes.filter((n) => n.id !== id);
    showAlerts();
    renderTargets();
    refreshMarket();
    say('Removed ' + (snap ? snap.name : 'player ' + id) + '.', false, () => {
      const now = getTargets();
      if (now.some((t) => t.id === id) || now.length >= Core.LIMITS.maxTargets) return;
      now.splice(Math.min(index, now.length), 0, removed);
      if (record) store.keep('alerted', Object.assign(asMap(store.get('alerted', {})), { [id]: record }));
      if (snap) store.keep('snaps', Object.assign(getSnaps(), { [id]: snap }));
      if (!store.set('targets', now)) say('This device would not save the target. Its storage may be full.', true);
      renderTargets();
      refreshMarket();
    });
  }

  // =====================================================================
  // RADAR: Weav3r bazaar sales and Torn Exchange traders, then a live Torn status check
  // =====================================================================
  const radar = {
    snapshots: {},
    ready: {},
    itemIndex: 0,
    lastWeav3r: 0,
    lastExchange: 0,
    traders: null,
    feed: [],
    cooldown: {},
    pending: [],
    checking: 0,
    checkingIds: new Set(),
    backoffUntil: 0,
    failures: 0,
    note: '',
    scanning: false,
    seenWorkerIds: [],
    lastWorkerPoll: 0,
    lastWorkerSync: 0,
    workerAlertCount: 0,
    workerNote: '',
    workerBusy: false,
  };
  const itemCatalog = { items: Core.fallbackItemCatalog(), savedAt: 0, loading: false, query: '' };

  function persistRadar() {
    store.set('radarState', Core.serializeRadarState(radar, tornNow()));
  }

  function hydrateRadar() {
    const hydrated = Core.hydrateRadarState(store.get('radarState', null), tornNow());
    radar.snapshots = hydrated.snapshots;
    radar.ready = hydrated.ready;
    radar.itemIndex = hydrated.itemIndex;
    radar.traders = hydrated.traders;
    radar.feed = hydrated.feed;
    radar.cooldown = hydrated.cooldown;
    radar.seenWorkerIds = hydrated.seenWorkerIds || [];
    radar.pending = radar.feed.filter((c) => !c.snap || Math.abs(tornNow() - (c.snap.fetchedAt || 0)) >= Core.LIMITS.freshSec).map((c) => c.id);
    if (hydrated.stale && hydrated.savedAt) radar.note = 'Radar\'s saved list expired after 15 minutes. The next scan starts fresh.';
    else if (radar.feed.length) radar.note = 'Radar restored ' + radar.feed.length + ' recent hit' + (radar.feed.length === 1 ? '' : 's') + ' from this device.';
    const cached = store.get('itemCatalog', null);
    if (Core.catalogFresh(cached, localSec())) {
      itemCatalog.items = cached.items;
      itemCatalog.savedAt = cached.savedAt;
      Core.rememberItemNames(cached.items);
    }
  }
  hydrateRadar();

  function radarSettings() {
    const s = getSettings();
    return {
      on: !!s.radar,
      weav3r: s.radarWeav3r !== false,
      exchange: s.radarExchange !== false,
      alerts: s.radarAlerts !== false,
      minSale: Core.clamp(s.radarMinSale, 0, Number.MAX_SAFE_INTEGER, Core.RADAR.minSale),
      maxLevel: Math.round(Core.clamp(s.radarMaxLevel, 0, 100, 0)),
      items: Core.parseItemIds(s.radarItems),
      pollSec: Core.clamp(s.radarPollSec, 6, 60, Core.RADAR.weav3rSec),
      hideClothing: s.hideClothing !== false,
      maxFF: Core.clamp(s.maxFF, 0, 10, 0),
      skipFactionId: skipFactionId(),
    };
  }

  function radarPaused() {
    return Date.now() < radar.backoffUntil;
  }

  function radarFail(status, text) {
    radar.failures += 1;
    const wait = Core.radarBackoffSec(status, text, radar.failures);
    radar.backoffUntil = Date.now() + wait * 1000;
    radar.note = 'Radar paused for ' + wait + 's after a failed check.';
  }

  function radarOk() {
    radar.failures = 0;
    radar.backoffUntil = 0;
  }

  async function radarGet(url) {
    const res = await httpGet(url, { Accept: 'application/json' });
    if (res.status === 429 || res.status >= 500 || Core.looksLikeChallenge(res.text)) {
      radarFail(res.status, res.text);
      return { ok: false, status: res.status, text: res.text, data: null };
    }
    let data = null;
    try { data = JSON.parse(res.text); } catch (e) { data = null; }
    if (!data || res.status >= 400) {
      radarFail(res.status, res.text);
      return { ok: false, status: res.status, text: res.text, data: null };
    }
    radarOk();
    return { ok: true, status: res.status, text: res.text, data };
  }

  function pruneRadar(now) {
    radar.feed = radar.feed.filter((c) => now - c.detectedAt <= Core.RADAR.feedTtlSec
      && !radarSkipNow(c.id, c.snap && c.snap.factionId));
    Object.keys(radar.cooldown).forEach((id) => {
      if (now - radar.cooldown[id] > Core.RADAR.cooldownSec) delete radar.cooldown[id];
    });
  }

  function scoredCandidate(c, now, maxLevel) {
    const snap = c.snap;
    const s = radarSettings();
    const ff = ffOf(c.id);
    const scored = Core.mugScore({
      state: snap && snap.state,
      activity: snap && snap.activity,
      until: snap && snap.until,
      level: snap && snap.level,
      saleValue: c.saleValue,
      detectedAt: c.detectedAt,
      clothing: !!(snap && snap.clothing),
      fairFight: ff && ff.fair_fight,
    }, now, maxLevel, { hideClothing: s.hideClothing, maxFF: s.maxFF });
    const settings = getSettings();
    const payout = (Number(c.saleValue) || 0) > 0
      ? Core.mugEstimate({
        cash: c.saleValue, merits: settings.merits, plunder: settings.plunder, other: 0,
        clothing: !!(snap && snap.clothing),
      })
      : null;
    return Object.assign({}, c, scored, {
      name: (snap && snap.name) || c.name || ('Player ' + c.id),
      level: snap && snap.level,
      clothing: !!(snap && snap.clothing),
      fairFight: ff && ff.fair_fight,
      bsHuman: ff && ff.bs_estimate_human,
      bsEstimate: ff && ff.bs_estimate,
      payout,
      protection: protectionOf(c.id, now),
    });
  }

  function rememberRadar(event, now) {
    const id = String(event.playerId || event.id || '');
    if (!id) return;
    const known = (radar.feed.find((c) => c.id === id) || {}).snap || getSnaps()[id] || null;
    if (radarSkipNow(id, known && known.factionId)) return;
    if (radar.cooldown[id] && now - radar.cooldown[id] < Core.RADAR.cooldownSec) {
      const existing = radar.feed.find((c) => c.id === id);
      if (existing) {
        existing.saleValue = Math.max(existing.saleValue || 0, event.value || 0);
        existing.summary = event.summary || existing.summary;
        existing.detectedAt = now;
        if (event.playerName) existing.name = event.playerName;
        persistRadar();
      }
      return;
    }
    radar.cooldown[id] = now;
    const prev = radar.feed.find((c) => c.id === id);
    const next = {
      id,
      name: event.playerName || (prev && prev.name) || ('Player ' + id),
      saleValue: Math.max((prev && prev.saleValue) || 0, event.value || 0),
      summary: event.summary,
      source: event.source || 'Weav3r',
      detectedAt: now,
      snap: (prev && prev.snap) || getSnaps()[id] || null,
      alerted: false,
    };
    radar.feed = [next].concat(radar.feed.filter((c) => c.id !== id)).slice(0, 40);
    if (!radar.pending.includes(id)) radar.pending.push(id);
    persistRadar();
  }

  function maybeRadarAlert(c, now) {
    const s = radarSettings();
    if (!s.alerts || c.alerted) return;
    const scored = scoredCandidate(c, now, s.maxLevel);
    const prot = protectionOf(c.id, now);
    if (radarSkipNow(c.id, c.snap && c.snap.factionId)) return;
    if (!c.snap || !Core.radarAlertWorthy({
      state: c.snap.state, activity: c.snap.activity, saleValue: c.saleValue, clothing: !!c.snap.clothing,
      fairFight: scored.fairFight, source: c.source,
    }, scored, s.minSale, { hideClothing: s.hideClothing, maxFF: s.maxFF, protectionActive: prot.active })) return;
    c.alerted = true;
    persistRadar();
    const status = c.snap.state === 'Okay'
      ? (c.snap.activity || 'Okay')
      : c.snap.state + (c.snap.state === 'Hospital' && c.snap.until ? ' ' + Core.formatCountdown(Core.secondsLeft(c.snap, now)) : '');
    const text = withStatText(c.id, scored.name + ' [' + c.id + '] ' + scored.tier + ' ' + scored.score
      + ' · ' + (c.summary || 'Radar hit') + ' · ' + status, scored);
    const alert = addAlert(c.id, text, 0);
    alert.radar = true;
  }

  function applyRadarReject(id, reason) {
    if (!reason) return;
    saveRejects(Core.rememberReject(getRejects(), id, reason, tornNow()));
    radar.feed = radar.feed.filter((c) => c.id !== id);
    radar.pending = radar.pending.filter((pid) => pid !== id);
    persistRadar();
  }

  async function checkRadarTarget(id) {
    if (!apiKey() || checking.has(id) || radar.checkingIds.has(id) || radar.checking >= 2) return;
    const skip = radarSkipNow(id, ((radar.feed.find((c) => c.id === id) || {}).snap || getSnaps()[id] || {}).factionId);
    if (skip) { applyRadarReject(id, skip); return; }
    radar.checking += 1;
    radar.checkingIds.add(id);
    try {
      await syncClock(false);
      const data = await callTorn('/user/' + encodeURIComponent(id) + '/profile?striptags=true');
      const next = await enrichSnapshot(id, data);
      if (!next) return;
      const snaps = getSnaps();
      if (getTargets().some((t) => t.id === id)) {
        snaps[id] = next;
        store.keep('snaps', snaps);
      }
      const s = radarSettings();
      const ff = ffOf(id);
      const reason = Core.radarRejectReason(next, {
        id, blacklist: getBlacklist(), skipFactionId: s.skipFactionId,
        hideClothing: s.hideClothing, maxLevel: s.maxLevel, maxFF: s.maxFF,
        fairFight: ff && ff.fair_fight,
      });
      if (reason) {
        applyRadarReject(id, reason);
        return;
      }
      const row = radar.feed.find((c) => c.id === id);
      if (row) {
        row.snap = next;
        row.name = next.name;
        maybeRadarAlert(row, tornNow());
        persistRadar();
      }
    } catch (e) {
      radar.note = e instanceof ApiProblem ? e.message : 'Could not check a Radar target.';
    } finally {
      radar.checking = Math.max(0, radar.checking - 1);
      radar.checkingIds.delete(id);
      renderRadar();
      drainRadarChecks();
    }
  }

  function drainRadarChecks() {
    if (!apiKey() || store.full || pauseLeft() > 0 || document.hidden) return;
    while (radar.checking < 2 && radar.pending.length) {
      const id = radar.pending.shift();
      if (!id) return;
      if (checking.has(id) || radar.checkingIds.has(id)) {
        radar.pending.push(id);
        if (radar.pending.every((pid) => checking.has(pid) || radar.checkingIds.has(pid))) return;
        continue;
      }
      const row = radar.feed.find((c) => c.id === id);
      const skip = radarSkipNow(id, row && row.snap && row.snap.factionId);
      if (skip) { applyRadarReject(id, skip); continue; }
      if (row && row.snap && Math.abs(tornNow() - row.snap.fetchedAt) < Core.LIMITS.freshSec) {
        maybeRadarAlert(row, tornNow());
        continue;
      }
      checkRadarTarget(id);
    }
  }

  async function pollWeav3r(force) {
    const s = radarSettings();
    if (!s.weav3r || radarPaused() || radar.weav3rBusy) return;
    radar.weav3rBusy = true;
    try {
      await pollWeav3rOnce(force);
    } finally {
      radar.weav3rBusy = false;
    }
  }

  async function pollWeav3rOnce(force) {
    const s = radarSettings();
    if (!s.weav3r || radarPaused()) return;
    const now = localSec();
    if (!force && now - radar.lastWeav3r < s.pollSec) return;
    const items = s.items;
    if (!items.length) return;
    const itemId = items[radar.itemIndex % items.length];
    radar.itemIndex = (radar.itemIndex + 1) % items.length;
    radar.lastWeav3r = now;
    try {
      const res = await radarGet('https://weav3r.dev/api/marketplace/' + encodeURIComponent(itemId));
      if (!res.ok) return;
      const snap = Core.parseWeav3r(res.data);
      if (!snap) { radarFail(res.status, res.text); return; }
      const prev = radar.snapshots[itemId];
      const baseline = !radar.ready[itemId];
      const diff = Core.diffBazaar(prev, snap, { baseline, minSale: s.minSale });
      radar.snapshots[itemId] = snap;
      radar.ready[itemId] = true;
      const detectedAt = tornNow();
      diff.events.forEach((event) => rememberRadar(Object.assign({ source: 'Weav3r' }, event), detectedAt));
      const label = Core.itemLabel(itemId, snap.itemName);
      if (diff.events.length) {
        radar.note = 'Radar checked ' + label + ', ' + diff.events.length + ' sale' + (diff.events.length === 1 ? '' : 's') + '.';
      } else {
        radar.note = baseline
          ? 'Radar saved a starting list for ' + label + '.'
          : 'Radar checked ' + label + ', no new sales.';
      }
    } catch (e) {
      radarFail(0, '');
    }
    pruneRadar(tornNow());
    persistRadar();
    drainRadarChecks();
    renderRadar();
  }

  async function pollExchange(force) {
    const s = radarSettings();
    if (!s.exchange || radarPaused() || radar.exchangeBusy) return;
    radar.exchangeBusy = true;
    try {
      await pollExchangeOnce(force);
    } finally {
      radar.exchangeBusy = false;
    }
  }

  async function pollExchangeOnce(force) {
    const s = radarSettings();
    if (!s.exchange || radarPaused()) return;
    const key = apiKey();
    if (!key) {
      radar.note = 'Save a Limited Access API key in Settings to watch Torn Exchange traders.';
      return;
    }
    const now = localSec();
    if (!force && now - radar.lastExchange < Core.RADAR.exchangeSec) return;
    radar.lastExchange = now;
    try {
      const res = await radarGet('https://tornexchange.com/api/active_traders?key=' + encodeURIComponent(key));
      if (!res.ok) return;
      const ids = Core.parseActiveTraders(res.data);
      if (!ids) { radarFail(res.status, res.text); return; }
      const baseline = radar.traders === null;
      const diff = Core.diffTraders(radar.traders, ids, baseline);
      radar.traders = diff.ids;
      const detectedAt = tornNow();
      const seeded = baseline ? Core.seedExchangeIds(ids, radar.cooldown, detectedAt, Core.RADAR.exchangeSeed) : [];
      const hits = baseline ? seeded : diff.newcomers;
      hits.forEach((id) => rememberRadar({
        playerId: id, value: 0, source: 'Torn Exchange', summary: 'Active on Torn Exchange',
      }, detectedAt));
      if (baseline) {
        radar.note = hits.length
          ? 'Radar listed ' + hits.length + ' active Torn Exchange trader' + (hits.length === 1 ? '' : 's') + '.'
          : 'Radar saved a starting list of Torn Exchange traders.';
      } else if (hits.length) {
        radar.note = 'Radar found ' + hits.length + ' new Torn Exchange trader' + (hits.length === 1 ? '' : 's') + '.';
      }
    } catch (e) {
      radarFail(0, '');
    }
    pruneRadar(tornNow());
    persistRadar();
    drainRadarChecks();
    renderRadar();
  }

  async function scanRadar(force) {
    const s = radarSettings();
    if ((!s.on && !force) || radar.scanning || document.hidden) return;
    radar.scanning = true;
    try {
      if (s.weav3r) await pollWeav3r(true);
      if (s.exchange) await pollExchange(true);
      drainRadarChecks();
    } finally {
      radar.scanning = false;
      persistRadar();
      renderRadar();
    }
  }

  function radarTick() {
    const s = radarSettings();
    pruneRadar(tornNow());
    drainRadarChecks();
    if (!s.on || document.hidden || radar.scanning || radarPaused()) {
      if (!drawer.hidden && currentTab === 'radar') renderRadar();
      return;
    }
    if (s.weav3r && localSec() - radar.lastWeav3r >= s.pollSec) pollWeav3r(false);
    if (s.exchange && localSec() - radar.lastExchange >= Core.RADAR.exchangeSec) pollExchange(false);
    if (!drawer.hidden && currentTab === 'radar') renderRadar();
    queueFfLookup();
  }

  function workerSettings() {
    const s = getSettings();
    return {
      on: s.useWorkerFeed !== false,
      url: DEFAULTS.workerFeedUrl,
      token: '',
      pollSec: Core.clamp(s.workerPollSec, 6, 60, 12),
    };
  }

  const WORKER_ORIGIN = 'https://mug-radar-worker.grassyknoll.workers.dev';
  function workerOrigin() {
    try { return new URL(workerSettings().url || WORKER_ORIGIN).origin; } catch (e) { return WORKER_ORIGIN; }
  }
  function getSessionToken() {
    const token = store.get('barracudaSessionToken', '');
    return typeof token === 'string' ? token.trim() : '';
  }
  function getLicense() { return asMap(store.get('barracudaLicense', {})); }
  function licenseActive() {
    const license = getLicense();
    if (license.owner) return true;
    if (!license.active) return false;
    if (license.expiresAt && Number(license.expiresAt) <= tornNow()) return false;
    return true;
  }
  function licenseLabel() {
    const license = getLicense();
    if (license.owner) return 'Barracuda · Owner (Free)';
    if (licenseActive()) return 'Barracuda · Active (' + (license.daysLeft != null ? license.daysLeft : '?') + 'd left)';
    if (license.expiresAt) return 'Barracuda · Expired';
    return 'Barracuda · Subscribe';
  }
  function workerAuthToken() {
    const saved = workerSettings().token;
    return saved || getSessionToken();
  }
  function saveLicense(token, license) {
    if (token) store.set('barracudaSessionToken', token);
    if (license && typeof license === 'object') store.set('barracudaLicense', license);
  }

  function workerSyncUrl(feedUrl) {
    return String(feedUrl || '').replace(/\/feed(\?.*)?$/, '/sync');
  }

  function workerHeaders(token, jsonBody) {
    const headers = { Accept: 'application/json' };
    if (jsonBody) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = 'Bearer ' + token;
    return headers;
  }

  function workerRequest(method, url, headers, body) {
    const timeout = 15000;
    if (gmRequest) {
      return new Promise((resolve, reject) => {
        gmRequest({
          method, url, headers, data: body, timeout, anonymous: true,
          onload: (r) => resolve({ status: Number(r.status) || 0, text: r.responseText }),
          onerror: () => reject(new Error('network')),
          ontimeout: () => reject(new Error('timeout')),
          onabort: () => reject(new Error('network')),
        });
      });
    }
    if (method === 'GET') return httpGet(url, headers);
    return window.fetch(url, {
      method, headers, body, credentials: 'omit', referrerPolicy: 'no-referrer',
    }).then((r) => r.text().then((text) => ({ status: r.status, text })));
  }

  function postWorkerSync(payload) {
    const s = workerSettings();
    const token = workerAuthToken();
    if (!token || !s.url) return;
    const url = workerSyncUrl(s.url);
    if (!url || url === s.url) return;
    workerRequest('POST', url, workerHeaders(token, true), JSON.stringify(payload || {})).catch(() => {});
  }

  function pingWorkerAlert(row) {
    const bits = [row.name + ' [' + row.id + ']', 'Score ' + (Number(row.score) || 0)];
    const stat = Core.formatStatEstimate(ffRecord(row.id, row));
    if (stat) bits.push(stat);
    if (row.mugMin || row.mugMax) bits.push('Mug ' + Core.formatMoney(row.mugMin) + ' – ' + Core.formatMoney(row.mugMax));
    if (row.summary) bits.push(row.summary);
    const alert = addAlert(row.id, bits.join(' · '), 0);
    alert.radar = true;
    const feedRow = radar.feed.find((c) => c.id === row.id);
    if (feedRow) feedRow.alerted = true;
  }

  function mergeWorkerAlerts(rows) {
    (Array.isArray(rows) ? rows : []).forEach((row) => {
      if (!row || !row.id) return;
      if (radarSkipNow(row.id, row.snap && row.snap.factionId)) return;
      const prev = radar.feed.find((c) => c.id === row.id);
      const next = Object.assign({}, prev || {}, row, {
        snap: (prev && prev.snap && prev.snap.fetchedAt > (row.snap && row.snap.fetchedAt || 0)) ? prev.snap : (row.snap || (prev && prev.snap) || null),
        alerted: !!(prev && prev.alerted),
        source: '24/7 Barracuda Radar',
      });
      radar.feed = [next].concat(radar.feed.filter((c) => c.id !== row.id)).slice(0, 40);
      if (!next.snap || !next.snap.state) {
        if (!radar.pending.includes(row.id)) radar.pending.push(row.id);
      }
    });
  }

  let licenseBusy = false;
  let paymentSyncOk = null;
  let paymentSyncBusy = false;
  let paymentSyncCheckedAt = 0;

  function notePaymentSync(payload) {
    if (!payload || typeof payload !== 'object') return;
    const flag = payload.paymentSyncOk != null
      ? payload.paymentSyncOk
      : (payload.license && payload.license.paymentSyncOk);
    if (flag === false) paymentSyncOk = false;
    else if (flag === true) paymentSyncOk = true;
  }

  function paymentSyncDegraded() {
    if (paymentSyncOk === false) return true;
    return getLicense().paymentSyncOk === false;
  }

  function applyLicensePayload(token, data) {
    if (!data || typeof data !== 'object') return {};
    notePaymentSync(data);
    const license = data.license && typeof data.license === 'object' ? Object.assign({}, data.license) : {};
    if (data.totalXanax != null && license.totalXanax == null) license.totalXanax = data.totalXanax;
    if (data.expiresAt != null && license.expiresAt == null) license.expiresAt = data.expiresAt;
    if (data.daysLeft != null && license.daysLeft == null) license.daysLeft = data.daysLeft;
    if (data.paymentSyncOk != null && license.paymentSyncOk == null) license.paymentSyncOk = data.paymentSyncOk;
    saveLicense(token, license);
    return license;
  }

  async function refreshPaymentSyncStatus(force) {
    const now = localSec();
    if (paymentSyncBusy) return;
    if (!force && paymentSyncCheckedAt && now - paymentSyncCheckedAt < 60) return;
    paymentSyncBusy = true;
    paymentSyncCheckedAt = now;
    try {
      const res = await workerRequest('GET', workerOrigin() + '/health', workerHeaders('', false));
      let data = null;
      try { data = JSON.parse(res.text); } catch (e) { data = null; }
      notePaymentSync(data);
    } catch (e) { /* subscribe card still works without health */ }
    paymentSyncBusy = false;
    renderLicenseUi();
  }

  async function refreshLicense() {
    const token = getSessionToken();
    if (!token) return { ok: false };
    try {
      let res = await workerRequest('GET', workerOrigin() + '/auth/status', workerHeaders(token, false));
      if (res.status === 404) {
        res = await workerRequest('GET', workerOrigin() + '/license', workerHeaders(token, false));
      }
      let data = null;
      try { data = JSON.parse(res.text); } catch (e) { data = null; }
      if (res.status === 401 || !data || !data.ok) {
        store.del('barracudaSessionToken');
        return { ok: false };
      }
      const license = applyLicensePayload(token, data);
      return { ok: true, license };
    } catch (e) {
      return { ok: false };
    }
  }

  async function refreshBarracudaBalance() {
    const verified = await verifyBarracuda(true);
    if (getSessionToken()) {
      try {
        const res = await workerRequest(
          'GET',
          workerOrigin() + '/auth/status?refresh=1',
          workerHeaders(getSessionToken(), false),
        );
        let data = null;
        try { data = JSON.parse(res.text); } catch (e) { data = null; }
        if (data && data.ok) applyLicensePayload(getSessionToken(), data);
      } catch (e) { /* verify already stored the latest license */ }
    }
    await pollWorkerFeed(true);
    renderLicenseUi();
    return verified;
  }

  async function verifyBarracuda(force) {
    const key = apiKey();
    if (!key) return { ok: false, error: 'no_key' };
    if (licenseBusy) return { ok: false, error: 'busy' };
    if (!force && getSessionToken() && licenseActive()) return { ok: true, license: getLicense() };
    licenseBusy = true;
    try {
      const res = await workerRequest(
        'POST',
        workerOrigin() + '/auth/verify',
        workerHeaders('', true),
        JSON.stringify({ tornKey: key }),
      );
      let data = null;
      try { data = JSON.parse(res.text); } catch (e) { data = null; }
      if (!data || !data.ok || !data.token) {
        radar.workerNote = 'Could not verify Barracuda access.';
        return { ok: false };
      }
      applyLicensePayload(data.token, data);
      radar.workerNote = data.license && data.license.active ? '' : radar.workerNote;
      return { ok: true, license: data.license };
    } catch (e) {
      radar.workerNote = 'Could not reach Barracuda to verify access.';
      return { ok: false };
    } finally {
      licenseBusy = false;
      renderLicenseUi();
      if (!drawer.hidden && currentTab === 'radar') renderRadar();
      if (!drawer.hidden && currentTab === 'settings') renderSettings();
    }
  }

  async function ensureBarracudaSession(force) {
    if (!apiKey()) return { ok: false, error: 'no_key' };
    if (!force && getSessionToken()) {
      const refreshed = await refreshLicense();
      if (refreshed.ok) return refreshed;
    }
    return verifyBarracuda(true);
  }

  async function pollWorkerFeed(force) {
    const s = workerSettings();
    if (!s.on || !s.url || radar.workerBusy || document.hidden) return;
    const now = localSec();
    if (!force && now - radar.lastWorkerPoll < s.pollSec) return;
    radar.workerBusy = true;
    radar.lastWorkerPoll = now;
    try {
      if (!workerAuthToken() || (!s.token && !licenseActive())) {
        await ensureBarracudaSession(false);
      }
      if (!s.token && !licenseActive()) {
        radar.workerNote = 'Subscribe on the Radar tab to use this feed.';
        renderLicenseUi();
        return;
      }
      const res = await workerRequest('GET', s.url, workerHeaders(workerAuthToken(), false));
      let data = null;
      try { data = JSON.parse(res.text); } catch (e) { data = null; }
      if (res.status === 402) {
        notePaymentSync(data);
        saveLicense(getSessionToken(), Object.assign({}, getLicense(), data && data.license ? data.license : { active: false, owner: false }));
        radar.workerNote = 'Subscribe on the Radar tab to use this feed.';
        renderLicenseUi();
        return;
      }
      if (!data || res.status >= 400 || data.ok === false) {
        radar.workerNote = res.status === 401 || res.status === 403
          ? 'Could not open the Radar feed. Tap Check Payment.'
          : 'Could not read the 24/7 Radar feed.';
        return;
      }
      const rows = Core.normalizeWorkerAlerts(data, {
        blacklist: getBlacklist(),
        skipFactionId: skipFactionId(),
        prot: getProt(),
        now: tornNow(),
      });
      radar.workerAlertCount = Array.isArray(data.alerts) ? data.alerts.length : rows.length;
      radar.lastWorkerSync = tornNow();
      radar.workerNote = '';
      mergeWorkerAlerts(rows);
      hydrateFfFromWorker(rows);
      const fresh = Core.newWorkerPings(rows, radar.seenWorkerIds);
      fresh.forEach((row) => {
        pingWorkerAlert(row);
        radar.seenWorkerIds = Core.compactSeenWorkerIds([row.workerAlertId].concat(radar.seenWorkerIds));
      });
      persistRadar();
      drainRadarChecks();
      renderRadar();
      if (!drawer.hidden && currentTab === 'settings') renderSettings();
    } catch (e) {
      radar.workerNote = 'Could not reach the 24/7 Radar feed.';
    } finally {
      radar.workerBusy = false;
    }
  }

  function workerFeedTick() {
    pollWorkerFeed(false);
  }

  // =====================================================================
  // FFSCOUTER: optional Fair Fight and battle-stat estimates, cached ~30 minutes
  // =====================================================================
  const ffState = { busy: false, pending: new Set(), note: '' };

  function queueFfLookup(ids) {
    if (!ffKey()) return;
    const now = localSec();
    const cache = getFfCache();
    const want = ids && ids.length ? ids : getTargets().map((t) => t.id)
      .concat(radar.feed.map((c) => c.id))
      .concat(rrState.games.map((g) => g.id))
      .concat(peopleState.players.map((p) => p.id))
      .concat((pokerState.seats || []).map((s) => s.userId))
      .concat((pokerState.exits || []).map((e) => e.userId));
    want.forEach((id) => {
      const pid = Core.parseTargetId(id);
      if (!pid) return;
      if (Core.ffCacheFresh(cache[pid], now) && cache[pid].source !== 'worker') return;
      ffState.pending.add(pid);
    });
    drainFfLookup();
  }

  async function drainFfLookup() {
    if (ffState.busy || !ffKey() || document.hidden) return;
    const ids = [...ffState.pending].slice(0, 50);
    if (!ids.length) return;
    ffState.busy = true;
    ids.forEach((id) => ffState.pending.delete(id));
    const key = ffKey();
    try {
      const url = 'https://ffscouter.com/api/v1/get-stats?key=' + encodeURIComponent(key)
        + '&targets=' + ids.map(encodeURIComponent).join(',');
      const res = await httpGet(url, { Accept: 'application/json' });
      let data = null;
      try { data = JSON.parse(res.text); } catch (e) { data = null; }
      const parsed = Core.parseFfStats(data);
      const cache = getFfCache();
      const now = localSec();
      ids.forEach((id) => {
        const row = parsed.byId[id];
        cache[id] = {
          player_id: id,
          fair_fight: row ? row.fair_fight : null,
          bs_estimate: row ? row.bs_estimate : null,
          bs_estimate_human: row ? row.bs_estimate_human : '',
          last_updated: row ? row.last_updated : 0,
          fetchedAt: now,
          missing: !row,
        };
      });
      store.set('ffcache', cache);
      const radarNow = radarSettings();
      if (radarNow.maxFF > 0) {
        radar.feed.slice().forEach((row) => {
          const ff = cache[row.id];
          if (ff && ff.fair_fight != null && ff.fair_fight > radarNow.maxFF) applyRadarReject(row.id, 'Fair Fight');
        });
      }
      ffState.note = parsed.ok ? '' : (parsed.error || 'FFScouter did not return stats.');
    } catch (e) {
      ffState.note = 'Could not reach FFScouter.';
    } finally {
      ffState.busy = false;
      renderTargets();
      renderRadar();
      renderRr();
      renderPeople();
      renderMugBanners();
      paintRrButtons();
      renderPokerExits();
      if (ffState.pending.size) drainFfLookup();
    }
  }

  // =====================================================================
  // RUSSIAN ROULETTE: read open games already on the page, never fetch Torn HTML
  // =====================================================================
  const onRrPage = /russianRoulette/i.test(window.location.href);
  const onPokerPage = /[?&]sid=holdem\b/i.test(window.location.search);
  const rrState = {
    games: [], observer: null, rafPending: false, primed: false, autoWatch: [],
    prevCount: 0, delayFinish: false, root: null, fallback: 0,
  };
  const pokerState = {
    seats: [], observer: null, rafPending: false, tracker: Core.emptyExitTracker(),
    root: null, fallback: 0, exits: [], roomKey: '',
  };
  const mugBanners = [];
  let mugBannerRoot = null;
  let mugBannerTick = 0;

  function isOwnMugMutation(mutation) {
    const node = mutation && mutation.target;
    const el = node && node.nodeType === 1 ? node : node && node.parentElement;
    if (!el || !el.closest) return false;
    return !!(el.closest('#mugdesk-host')
      || el.closest('.mugdesk-rr-banner')
      || el.closest('.mugdesk-rr-banner-stack')
      || el.closest('.mugdesk-rr-watch')
      || el.closest('.mugdesk-rr-attack')
      || el.closest('.mugdesk-rr-stat'));
  }

  function rrListRoot() {
    const row = document.querySelector('[class*="topSection"], [class*="gameRow"], [class*="russianRoulette"]');
    if (row) return row.closest('[class*="russianRoulette"], #russian-roulette-root, [class*="gamesList"], [class*="gameList"]')
      || row.parentElement
      || row;
    return document.getElementById('russian-roulette-root') || document.body;
  }

  function pokerTableRoot() {
    const seat = document.querySelector('[id^="player-"]');
    if (seat) return seat.closest('[class*="table"], [class*="holdem"], #holdem-root, #poker-root')
      || seat.parentElement
      || seat;
    return document.getElementById('holdem-root') || document.body;
  }

  function readRrRows() {
    if (!onRrPage) return [];
    const rows = [];
    let nodes = document.querySelectorAll('[class*="topSection"]');
    if (!nodes.length) nodes = document.querySelectorAll('[class*="gameRow"], [class*="betBlock"]');
    [...nodes].forEach((node) => {
      const row = node.closest('[class*="topSection"], [class*="gameRow"], li, tr') || node;
      if (row.closest && row.closest('#mugdesk-host')) return;
      const link = row.querySelector && row.querySelector('a[href*="profiles.php?XID="], a[href*="XID="]');
      if (!link) return;
      const id = Core.parseTargetId(link.href);
      if (!id) return;
      const betNode = row.querySelector('[class*="betBlock"], [class*="bet"]');
      const betText = betNode ? betNode.textContent : '';
      const money = Core.firstPrice(betText) || Core.parseMoney(String(betText || '').replace(/[^0-9.,kmbt$]/gi, ''));
      rows.push({ id, name: Core.cleanText(link.textContent, 40), bet: money || 0 });
    });
    return Core.parseRrGames(rows);
  }

  function combinedRrWatch() {
    const manual = getRrWatch();
    const keys = new Set(manual.map((g) => g.key));
    return manual.concat((rrState.autoWatch || []).filter((g) => g && g.key && !keys.has(g.key)));
  }

  function watchRrGame(game) {
    const watched = getRrWatch();
    if (watched.some((g) => g.key === game.key)) return;
    watched.push({ key: game.key, id: game.id, name: game.name, bet: game.bet, seen: true, alerted: false, at: tornNow() });
    store.set('rrwatch', watched);
    rrState.autoWatch = (rrState.autoWatch || []).filter((g) => g.key !== game.key);
    const added = addTarget(game.id, 'RR ' + (game.bet ? Core.formatShort(game.bet) : 'game'), 'RR');
    say(added.ok ? 'Watching that RR game.' : added.message, !added.ok && added.message.indexOf('already') === -1);
    renderRr();
    renderTargets();
    paintRrButtons();
  }

  function rrFinishText(game) {
    const name = game.name || ('Player ' + game.id);
    const bet = Number(game.bet) || 0;
    const pot = game.pot != null ? game.pot : Core.rrPot(bet);
    const mugMin = game.mugMin != null ? game.mugMin : Core.rrMugRange(bet).mugMin;
    const mugMax = game.mugMax != null ? game.mugMax : Core.rrMugRange(bet).mugMax;
    return 'RR FINISHED · ' + name + ' [' + game.id + '] · ' + Core.formatMoney(bet) + ' bet (Est. 2× pot '
      + Core.formatMoney(pot) + ', mug ' + Core.formatMoney(mugMin) + '–' + Core.formatMoney(mugMax) + ')';
  }

  function pokerExitText(exit) {
    const name = exit.name || ('Player ' + (exit.userId || ''));
    const id = exit.userId || '';
    return 'POKER EXIT · ' + name + (id ? ' [' + id + ']' : '') + ' · ' + Core.formatMoney(exit.stack)
      + ' stack · Est. mug ' + Core.formatMoney(exit.mugMin) + '–' + Core.formatMoney(exit.mugMax);
  }

  function pingMugAlert() {
    if (getSettings().rrVibrate === false) return;
    try { if (navigator.vibrate) navigator.vibrate([120, 50, 120]); } catch (e) { /* vibrate unsupported */ }
  }

  function ensureMugBannerRoot() {
    if (mugBannerRoot && mugBannerRoot.isConnected) return mugBannerRoot;
    mugBannerRoot = h('div', {
      class: 'mugdesk-rr-banner-stack',
      role: 'region',
      'aria-live': 'assertive',
      'aria-label': 'Barracuda mug alerts',
    });
    document.body.append(mugBannerRoot);
    return mugBannerRoot;
  }

  function dismissMugBanner(id) {
    const index = mugBanners.findIndex((b) => b.id === id);
    if (index >= 0) mugBanners.splice(index, 1);
    renderMugBanners();
  }

  function renderMugBanners() {
    const now = Date.now();
    for (let i = mugBanners.length - 1; i >= 0; i--) {
      if (now - mugBanners[i].shownAt >= 90000) mugBanners.splice(i, 1);
    }
    const root = mugBanners.length ? ensureMugBannerRoot() : mugBannerRoot;
    if (!root) return;
    root.replaceChildren(...mugBanners.slice(0, 3).map((banner) => {
      const ago = Math.max(0, Math.round((now - banner.shownAt) / 1000));
      const copy = h('div', { class: 'mugdesk-rr-banner-copy' },
        h('b', null, banner.title),
        h('span', { class: 'mugdesk-rr-banner-ago' }, ago + 's ago'));
      const pill = banner.userId ? statBadge(ffRecord(banner.userId), 'mugdesk-stat-pill') : null;
      if (pill) copy.append(pill);
      const acts = h('div', { class: 'mugdesk-rr-banner-acts' });
      if (banner.userId) {
        acts.append(h('a', {
          class: 'mugdesk-rr-banner-attack',
          href: Core.attackUrl(banner.userId),
          target: '_blank',
          rel: 'noopener noreferrer',
        }, 'ATTACK'));
        acts.append(h('a', {
          class: 'mugdesk-rr-banner-profile',
          href: Core.profileUrl(banner.userId),
          target: '_blank',
          rel: 'noopener noreferrer',
        }, 'Profile'));
      }
      acts.append(h('button', {
        type: 'button',
        class: 'mugdesk-rr-banner-dismiss',
        'aria-label': 'Dismiss alert',
        onclick: () => dismissMugBanner(banner.id),
      }, '×'));
      return h('div', { class: 'mugdesk-rr-banner' }, copy, acts);
    }));
    root.hidden = !mugBanners.length;
    if (!mugBannerTick) {
      mugBannerTick = setInterval(() => {
        if (!mugBanners.length) {
          clearInterval(mugBannerTick);
          mugBannerTick = 0;
          if (mugBannerRoot) mugBannerRoot.hidden = true;
          return;
        }
        renderMugBanners();
      }, 1000);
    }
  }

  function showMugBanner(entry) {
    const banner = {
      id: entry.id,
      userId: entry.userId || '',
      title: entry.title,
      shownAt: Date.now(),
    };
    const existing = mugBanners.findIndex((b) => b.id === banner.id);
    if (existing >= 0) mugBanners.splice(existing, 1);
    mugBanners.unshift(banner);
    if (mugBanners.length > 3) mugBanners.length = 3;
    renderMugBanners();
    if (banner.userId) queueFfLookup([banner.userId]);
    pingMugAlert();
  }

  function fireRrFinishes(finished) {
    finished.forEach((g) => {
      g.alerted = true;
      const text = rrFinishText(g);
      showMugBanner({
        id: 'rr:' + g.key,
        userId: g.id,
        title: text,
      });
      addAlert(g.id, withStatText(g.id, text), 0);
    });
  }

  function scanRr() {
    if (!onRrPage || document.hidden) return;
    const games = readRrRows();
    const live = new Set(games.map((g) => g.key));
    const watchedManual = getRrWatch();
    let changed = false;
    watchedManual.forEach((g) => {
      if (live.has(g.key) && !g.seen) { g.seen = true; changed = true; }
    });
    (rrState.autoWatch || []).forEach((g) => {
      if (live.has(g.key)) g.seen = true;
    });
    const minBet = Number(getSettings().rrAutoWatchMin);
    if (!(minBet > 0)) rrState.autoWatch = [];
    else {
      rrState.autoWatch = Core.autoWatchRrGames(games, combinedRrWatch(), minBet, tornNow())
        .filter((g) => g.auto && !watchedManual.some((m) => m.key === g.key));
    }
    if (games.length) rrState.primed = true;
    const watched = combinedRrWatch();
    const finished = rrState.primed ? Core.finishedRrGames(watched, live) : [];
    const delay = Core.shouldDelayRrFinish(rrState.prevCount, games.length);
    if (finished.length && delay && !rrState.delayFinish) {
      rrState.delayFinish = true;
    } else {
      if (finished.length) {
        fireRrFinishes(finished);
        finished.forEach((g) => {
          const manual = watchedManual.find((w) => w.key === g.key);
          if (manual) { manual.alerted = true; changed = true; }
          const auto = (rrState.autoWatch || []).find((w) => w.key === g.key);
          if (auto) auto.alerted = true;
        });
      }
      rrState.delayFinish = false;
    }
    rrState.games = games;
    rrState.prevCount = games.length;
    if (changed) store.set('rrwatch', watchedManual.filter((g) => !g.alerted || live.has(g.key)));
    rrState.autoWatch = (rrState.autoWatch || []).filter((g) => !g.alerted || live.has(g.key));
    queueFfLookup(games.map((g) => g.id));
    renderRr();
    paintRrButtons();
    attachRrObserver();
  }

  function scheduleRrScan() {
    if (rrState.rafPending) return;
    rrState.rafPending = true;
    const run = () => {
      rrState.rafPending = false;
      scanRr();
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else setTimeout(run, 16);
  }

  function paintRrButtons() {
    if (!onRrPage) return;
    document.querySelectorAll('[class*="topSection"]').forEach((row) => {
      const link = row.querySelector('a[href*="XID="]');
      const id = link ? Core.parseTargetId(link.href) : null;
      if (!id) return;
      let btn = row.querySelector('.mugdesk-rr-watch');
      if (!btn) {
        btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'mugdesk-rr-watch';
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          const game = rrState.games.find((g) => g.id === id) || { id, name: Core.cleanText(link.textContent, 40), bet: 0, key: Core.rrGameKey({ id, bet: 0 }) };
          watchRrGame(game);
        });
        row.append(btn);
      }
      let attack = row.querySelector('.mugdesk-rr-attack');
      if (!attack) {
        attack = document.createElement('a');
        attack.className = 'mugdesk-rr-attack';
        attack.target = '_blank';
        attack.rel = 'noopener noreferrer';
        attack.textContent = 'Attack';
        row.append(attack);
      }
      attack.href = Core.attackUrl(id);
      const watched = combinedRrWatch().some((g) => g.id === id);
      btn.disabled = watched;
      btn.textContent = watched ? 'Watching RR' : 'Watch RR';
      const ff = ffRecord(id);
      const label = Core.formatStatEstimate(ff);
      let stat = row.querySelector('.mugdesk-rr-stat');
      if (label) {
        if (!stat) {
          stat = document.createElement('span');
          row.append(stat);
        }
        const tier = Core.ffTier(ff && (ff.fair_fight != null ? ff.fair_fight : ff.fairFight));
        stat.className = 'mugdesk-rr-stat' + (tier ? ' ' + tier : '');
        stat.textContent = label;
      } else if (stat) {
        stat.remove();
      }
    });
  }

  function attachRrObserver() {
    if (!onRrPage) return;
    const root = rrListRoot();
    if (rrState.observer && rrState.root === root && root && root.isConnected) return;
    if (rrState.observer) rrState.observer.disconnect();
    rrState.root = root;
    rrState.observer = new MutationObserver((mutations) => {
      if (mutations.every(isOwnMugMutation)) return;
      scheduleRrScan();
    });
    rrState.observer.observe(root || document.body, { childList: true, subtree: true });
  }

  function startRrWatch() {
    if (!onRrPage) return;
    scanRr();
    attachRrObserver();
    if (!rrState.fallback) {
      rrState.fallback = setInterval(() => {
        if (!onRrPage || document.hidden) return;
        const root = rrListRoot();
        if (!rrState.root || !rrState.root.isConnected || rrState.root !== root) attachRrObserver();
        scanRr();
      }, 500);
    }
  }

  function readPokerMoney(text) {
    const raw = String(text || '');
    const parsed = Core.parseMoney(raw.replace(/[^0-9.,kmbt$]/gi, ''));
    if (parsed != null) return parsed;
    return Core.firstPrice(raw) || 0;
  }

  function findPokerHeroSeat(root) {
    const selectors = [
      '[id^="player-"][class*="self___"]',
      '[class*="selfPositioner"] [id^="player-"]',
      '[class*="playerMeGateway"] [id^="player-"]',
      '[class*="Self"] [id^="player-"]',
    ];
    for (let i = 0; i < selectors.length; i++) {
      const el = root.querySelector(selectors[i]);
      if (!el) continue;
      if (el.id && el.id.indexOf('player-') === 0) return el;
      const inner = el.querySelector('[id^="player-"]');
      if (inner) return inner;
    }
    return null;
  }

  function readPokerSeats() {
    if (!onPokerPage) return [];
    const heroSeat = findPokerHeroSeat(document);
    const rows = [...document.querySelectorAll('[id^="player-"]')].map((seat) => {
      if (seat.closest && seat.closest('#mugdesk-host')) return null;
      const nameNode = seat.querySelector('[class*="name___"], [class*="playerName"], [class*="userName"]');
      const stackNode = seat.querySelector('[class*="money___"], [class*="potString___"], [class*="stack"]');
      const className = String(seat.className || '');
      return {
        seatId: seat.id || '',
        name: Core.cleanText(nameNode ? nameNode.textContent : '', 40),
        userId: Core.extractSeatUserId(seat),
        stack: readPokerMoney(stackNode ? stackNode.textContent : ''),
        isHero: heroSeat ? seat === heroSeat || seat.id === heroSeat.id : /self___/.test(className),
      };
    }).filter(Boolean);
    return Core.parseHoldemSeats(rows);
  }

  function readPokerLogLines() {
    return [...document.querySelectorAll('[class*="log___"], [class*="logList"], [class*="message___"]')]
      .map((n) => Core.cleanText(n.textContent, 160))
      .filter(Boolean);
  }

  function readPokerRoomLabel() {
    const selectors = [
      '[class*="tableName"]',
      '[class*="table-name"]',
      '[class*="tableTitle"]',
      '[class*="table-title"]',
      '[class*="gameName"]',
      '[class*="stakes"]',
      '[class*="blinds"]',
      '[class*="holdem"] [class*="title"]',
      '[class*="poker"] [class*="title"]',
      '#holdem-root h1',
      '#holdem-root h2',
      '#poker-root h1',
      '#poker-root h2',
    ];
    const bits = [];
    selectors.forEach((sel) => {
      let nodes = [];
      try { nodes = [...document.querySelectorAll(sel)]; } catch (e) { nodes = []; }
      nodes.forEach((node) => {
        if (node.closest && (node.closest('#mugdesk-host') || node.closest('[id^="player-"]'))) return;
        const className = String(node.className || '');
        if (/pot|stack|money|player/i.test(className)) return;
        const text = Core.cleanText(node.textContent, 80);
        if (text && bits.indexOf(text) === -1) bits.push(text);
      });
    });
    return bits.join(' ');
  }

  function readPokerRoomKey() {
    return Core.pokerRoomKey({
      href: window.location.href,
      hash: window.location.hash,
      title: readPokerRoomLabel(),
    });
  }

  function dismissStalePokerRoomState() {
    for (let i = mugBanners.length - 1; i >= 0; i--) {
      if (String(mugBanners[i].id || '').indexOf('poker:') === 0) mugBanners.splice(i, 1);
    }
    dropAlerts((alert) => alert && alert.text && String(alert.text).indexOf('POKER EXIT') === 0);
    if (mugBanners.length) renderMugBanners();
    else if (mugBannerRoot) {
      mugBannerRoot.replaceChildren();
      mugBannerRoot.hidden = true;
    }
    renderPokerExits();
  }

  function resetPokerRoomWatch(nextKey) {
    pokerState.tracker = Core.emptyExitTracker();
    pokerState.seats = [];
    pokerState.roomKey = nextKey || '';
    dismissStalePokerRoomState();
  }

  function onPokerRoomNav() {
    if (!onPokerPage) return;
    const roomKey = readPokerRoomKey();
    if (!pokerState.roomKey || pokerState.roomKey !== roomKey) resetPokerRoomWatch(roomKey);
    scanPoker();
  }

  function scanPoker() {
    if (!onPokerPage || document.hidden) return;
    const roomKey = readPokerRoomKey();
    if (pokerState.roomKey && roomKey && pokerState.roomKey !== roomKey) resetPokerRoomWatch(roomKey);
    else if (!pokerState.roomKey) pokerState.roomKey = roomKey;
    const seats = readPokerSeats();
    const minExitCash = Number(getSettings().pokerExitMin);
    const fired = Core.detectTableExits(pokerState.seats, seats, {
      tracker: pokerState.tracker,
      minExitCash: minExitCash,
      logLines: readPokerLogLines(),
      now: Date.now(),
      roomKey: roomKey,
    });
    pokerState.seats = seats;
    queueFfLookup(seats.map((s) => s.userId).concat((pokerState.exits || []).map((e) => e.userId)));
    fired.forEach((exit) => {
      pokerState.exits = [exit].concat(pokerState.exits).slice(0, Core.EXIT_HISTORY_CAP);
      const text = pokerExitText(exit);
      showMugBanner({
        id: 'poker:' + exit.id,
        userId: exit.userId || '',
        title: text,
      });
      if (exit.userId) addAlert(exit.userId, withStatText(exit.userId, text), 0);
    });
    if (fired.length) renderPokerExits();
    attachPokerObserver();
  }

  function schedulePokerScan() {
    if (pokerState.rafPending) return;
    pokerState.rafPending = true;
    const run = () => {
      pokerState.rafPending = false;
      scanPoker();
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else setTimeout(run, 16);
  }

  function attachPokerObserver() {
    if (!onPokerPage) return;
    const root = pokerTableRoot();
    if (pokerState.observer && pokerState.root === root && root && root.isConnected) return;
    if (pokerState.observer) pokerState.observer.disconnect();
    pokerState.root = root;
    pokerState.observer = new MutationObserver((mutations) => {
      if (mutations.every(isOwnMugMutation)) return;
      schedulePokerScan();
    });
    pokerState.observer.observe(root || document.body, { childList: true, subtree: true });
  }

  function startPokerWatch() {
    if (!onPokerPage) return;
    scanPoker();
    attachPokerObserver();
    if (!pokerState.fallback) {
      pokerState.fallback = setInterval(() => {
        if (!onPokerPage || document.hidden) return;
        const root = pokerTableRoot();
        if (!pokerState.root || !pokerState.root.isConnected || pokerState.root !== root) attachPokerObserver();
        scanPoker();
      }, 500);
    }
  }

  async function importMuggers() {
    if (!apiKey()) { say('Save a Limited Access API key in Settings first.', true); return; }
    say('Reading your recent incoming attacks...');
    try {
      const data = await callTorn('/user/attacks?filters=incoming&limit=50', {
        soft: true,
        softMessage: 'Importing people who mugged you needs a Limited Access API key that can read attacks.',
      });
      let myId = '';
      try {
        const me = await callTorn('/user/profile?striptags=true', { soft: true });
        myId = me && me.profile && me.profile.id ? String(me.profile.id) : '';
      } catch (e) { /* incoming filter is enough */ }
      const muggers = Core.incomingMuggers(data, myId);
      if (!muggers.length) { say('No recent incoming mugs found.'); return; }
      let added = 0;
      let skipped = 0;
      muggers.forEach((m) => {
        const result = addTarget(m.id, 'Mugged you', 'Other');
        if (result.ok) added++;
        else skipped++;
      });
      say(added
        ? 'Added ' + added + ' mugger' + (added === 1 ? '' : 's') + ' to the watchlist.'
          + (skipped ? ' ' + skipped + ' already watched or the list is full.' : '')
        : 'Those muggers are already on the watchlist, or the list is full.');
      renderTargets();
    } catch (e) {
      say(e instanceof ApiProblem ? e.message : 'Could not import people who mugged you.', true);
    }
  }

  // =====================================================================
  // SOUND: short tones made in the browser. Browsers allow it only after you touch the page.
  // =====================================================================
  let audio = null;
  function unlockAudio() {
    if (!getSettings().sound) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      audio = audio || new Ctx();
      if (audio.state !== 'running') audio.resume().catch(() => {});
    } catch (e) { audio = null; }
  }
  function chime() {
    if (!audio || audio.state !== 'running') return false;
    [660, 880, 660].forEach((freq, i) => {
      const t = audio.currentTime + i * 0.16;
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.22, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.14);
      osc.connect(gain); gain.connect(audio.destination);
      osc.start(t); osc.stop(t + 0.15);
    });
    return true;
  }

  // With sound switched off there is nothing to hear, so no other tab needs to try.
  const canSound = () => !getSettings().sound || !!(audio && audio.state === 'running');
  let lastNoise = -Infinity;
  function makeNoise() {
    if (!getSettings().sound || performance.now() - lastNoise < 2000) return;
    lastNoise = performance.now();
    chime();
    try { if (navigator.vibrate) navigator.vibrate([120, 60, 120]); } catch (e) { /* not supported */ }
  }

  // =====================================================================
  // INTERFACE: built with createElement and text nodes only, inside a shadow root
  // =====================================================================
  function h(tag, props, ...children) {
    const node = document.createElement(tag);
    Object.entries(props || {}).forEach(([k, v]) => {
      if (v === undefined || v === null || v === false) return;
      if (k === 'class') node.className = v;
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else if (k === 'value' || k === 'checked' || k === 'htmlFor') node[k] = v;
      else node.setAttribute(k, v === true ? '' : String(v));
    });
    children.flat().forEach((c) => { if (c !== null && c !== undefined && c !== false) node.append(c); });
    return node;
  }
  function setText(node, text) { if (node.textContent !== text) node.textContent = text; }

  const CSS = `
  :host { all: initial; }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  .root {
    --ground: #22303b; --raised: #2d3e4b; --line: #4a5f6e; --text: #f0f4f5; --quiet: #b3c2cb;
    --brass: #e9b949; --brass-ink: #2b2005; --rose: #f08d94; --mint: #8fd3b4;
    font: 14px/1.4 system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif; color: var(--text);
    text-align: left; -webkit-text-size-adjust: 100%;
  }
  button, input, select { font: inherit; color: inherit; margin: 0; }
  button, a.btn {
    min-height: 40px; min-width: 40px; padding: 0 12px; border: 1px solid var(--line); border-radius: 8px; background: transparent;
    color: var(--text); cursor: pointer; text-decoration: none; display: inline-flex; align-items: center; justify-content: center;
    white-space: nowrap; touch-action: manipulation; -webkit-tap-highlight-color: transparent;
  }
  .strong, a.btn.strong { background: var(--brass); border-color: var(--brass); color: var(--brass-ink); font-weight: 650; }
  button.plain { border-color: transparent; color: var(--quiet); padding: 0 8px; }
  button:disabled { opacity: .55; cursor: default; }
  :focus-visible { outline: 2px solid var(--brass); outline-offset: 2px; }
  input, select {
    min-height: 40px; width: 100%; min-width: 0; padding: 0 10px; border: 1px solid var(--line); border-radius: 8px;
    background: #1a262f; font-size: 16px;
  }
  select { appearance: auto; }
  input[type=checkbox] { min-height: 0; width: 20px; height: 20px; flex: none; accent-color: var(--brass); }
  input::placeholder { color: #8ea1ad; }
  a { color: var(--text); }

  .pill {
    position: fixed; z-index: 99990; min-height: 40px; min-width: 56px; padding: 0 10px; background: var(--ground);
    border: 1px solid var(--line); font-weight: 650; font-variant-numeric: tabular-nums; touch-action: none; user-select: none;
    -webkit-user-select: none; box-shadow: 0 2px 6px rgba(0,0,0,.45);
  }
  .pill.left { left: 0; border-left: 0; border-radius: 0 8px 8px 0; }
  .pill.right { right: 0; border-right: 0; border-radius: 8px 0 0 8px; }
  .pill.docked { position: static; margin: 12px auto; display: flex; border: 1px solid var(--line); border-radius: 8px; box-shadow: none; }
  .pill.alerting, .pill.closing { background: var(--brass); color: var(--brass-ink); }

  .dock { position: fixed; z-index: 99991; left: 0; right: 0; bottom: 0; display: flex; flex-direction: column; pointer-events: none; }
  .drawer {
    pointer-events: auto; flex: none; max-height: min(64vh, 580px, var(--room)); display: flex; flex-direction: column;
    background: var(--ground); border-top: 2px solid var(--brass); box-shadow: 0 -4px 18px rgba(0,0,0,.5);
  }
  .tabs { display: flex; flex-wrap: nowrap; align-items: stretch; border-bottom: 1px solid var(--line); flex: none; }
  .tabs button { flex: 1 1 0; min-width: 0; min-height: 44px; padding: 6px 4px; border: 0; border-radius: 0; color: var(--quiet); white-space: nowrap; line-height: 1.2; }
  .tabs button[aria-selected=true] { color: var(--text); font-weight: 650; box-shadow: inset 0 -3px 0 var(--brass); }
  .tabs .close { flex: 0 0 52px; padding: 0 8px; border-left: 1px solid var(--line); color: var(--text); white-space: nowrap; }
  .body { overflow-x: hidden; overflow-y: auto; overscroll-behavior: contain; padding: 12px; flex: 1 1 auto; padding-bottom: max(12px, env(safe-area-inset-bottom)); }
  .message { flex: none; display: flex; gap: 8px; align-items: center; justify-content: space-between; padding: 8px 12px; background: var(--raised); }
  .message.problem { color: var(--rose); }
  .message button { min-height: 40px; flex: none; }

  form { margin: 0; }
  .grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 10px; align-items: end; }
  .wide { grid-column: 1 / -1; }
  label.field { display: grid; gap: 4px; color: var(--quiet); font-size: 13px; }
  label.check { display: flex; gap: 10px; align-items: center; min-height: 44px; padding: 2px 0; }
  .bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 10px; }
  .bar label { display: flex; align-items: center; gap: 6px; color: var(--quiet); font-size: 13px; margin-left: auto; }
  .bar select { width: auto; min-width: 5.5em; }
  .note { color: var(--quiet); font-size: 13px; margin: 8px 0; max-width: 60ch; }
  .picks { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
  .adding { padding-bottom: 12px; }
  .picks button { min-height: 40px; }
  .card { margin: 0 0 12px; padding: 12px; border: 1px solid var(--line); border-radius: 10px; background: var(--raised); }
  .card > h3:first-child, .card > p:first-child { margin-top: 0; }
  .card .note:last-child { margin-bottom: 0; }
  .stack { display: grid; gap: 8px; }

  ul { list-style: none; margin: 0; padding: 0; }
  .target { padding: 12px 0; border-top: 1px solid var(--line); }
  .head { display: flex; justify-content: space-between; align-items: baseline; gap: 10px; }
  .who { font-weight: 650; overflow-wrap: anywhere; min-width: 0; }
  .who span { font-weight: 400; color: var(--quiet); }
  .clock { font-size: 26px; line-height: 1; font-weight: 700; font-variant-numeric: tabular-nums; color: var(--rose); flex: none; }
  .clock.closing { background: var(--brass); color: var(--brass-ink); padding: 3px 6px; border-radius: 4px; }
  .state { margin-top: 2px; }
  .state b { font-weight: 650; }
  .state.free b { color: var(--mint); }
  .state.held b { color: var(--rose); }
  .state small, .memo { color: var(--quiet); font-size: 13px; }
  .memo { overflow-wrap: anywhere; }
  .acts { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 6px; align-items: center; }
  .acts .btn:first-child { flex: 0 1 auto; }
  .target .acts a.btn, .target .acts button {
    flex: 0 1 auto; min-height: 30px; min-width: 0; max-width: 100%;
    padding: 4px 8px; font-size: 12px; line-height: 1.2; border-radius: 999px;
  }
  .target .acts a.btn.strong { font-weight: 700; }
  .target .acts .delete {
    min-height: 30px; min-width: 0; flex: 0 1 auto; padding: 4px 8px;
    border-color: transparent; color: var(--quiet); background: transparent;
  }
  .mug button.plain { min-height: 30px; min-width: 0; padding: 4px 8px; font-size: 12px; line-height: 1.2; }
  table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; margin: 8px 0; }
  th, td { text-align: right; padding: 6px 4px; border-bottom: 1px solid var(--line); font-weight: 400; vertical-align: top; }
  th:first-child, td:first-child { text-align: left; }
  thead th { color: var(--quiet); font-size: 13px; }
  .terms td, .terms th { text-align: left; font-size: 13px; }
  h3 { font-size: 15px; font-weight: 650; margin: 18px 0 4px; }
  h3 span { float: right; font-weight: 400; color: var(--quiet); font-variant-numeric: tabular-nums; }
  .mug { display: flex; align-items: center; gap: 8px; border-top: 1px solid var(--line); padding: 6px 0; }
  .mug div { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }
  .mug small { color: var(--quiet); display: block; }
  .score { flex: none; font-size: 12px; font-weight: 700; padding: 2px 6px; border-radius: 4px; letter-spacing: .02em; }
  .score.high { background: var(--brass); color: var(--brass-ink); }
  .score.med { background: var(--raised); color: var(--brass); border: 1px solid var(--line); }
  .score.low { color: var(--quiet); border: 1px solid var(--line); }
  .radar-row .who { display: flex; flex-wrap: wrap; gap: 6px; align-items: baseline; }
  .radar-presets, .radar-chips, .radar-suggest { display: flex; flex-wrap: wrap; gap: 6px; margin: 8px 0; }
  .radar-presets button, .radar-chips button, .radar-suggest button { min-height: 40px; }
  .radar-suggest { display: grid; }
  .radar-suggest button { justify-content: flex-start; width: 100%; white-space: normal; text-align: left; }
  .flags { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
  .flag { font-size: 12px; font-weight: 700; padding: 2px 6px; border-radius: 4px; letter-spacing: .02em; }
  .flag.safe { background: #1f4d3a; color: var(--mint); }
  .flag.mid { background: #4a3b12; color: var(--brass); }
  .flag.hot { background: #4a2428; color: var(--rose); }
  .flag.clothing { background: #4a2428; color: var(--rose); }
  .flag.prot { border: 1px solid var(--line); color: var(--quiet); font-weight: 650; }
  .mugdesk-stat-pill { display: inline-flex; align-items: center; margin-top: 6px; padding: 2px 8px; border-radius: 999px;
    font-size: 13px; font-weight: 800; letter-spacing: .02em; background: #1f2933; color: #fff7ed; }
  .mugdesk-stat-pill.safe { background: #14532d; color: #bbf7d0; }
  .mugdesk-stat-pill.mid { background: #78350f; color: #fde68a; }
  .mugdesk-stat-pill.hot { background: #7f1d1d; color: #fecaca; }
  .rr-list, .people-list { margin: 8px 0 12px; }
  .pnl { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 8px; margin: 0 0 12px; }
  .pnl div { background: var(--raised); border: 1px solid var(--line); border-radius: 6px; padding: 8px; }
  .pnl small { display: block; color: var(--quiet); font-size: 12px; }
  .pnl strong { display: block; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
  .radar-row .head button.plain { min-height: 40px; min-width: 40px; padding: 0; }

  /* Alerts sit at the bottom, away from Torn's header and menu. Taps pass through all but their buttons. */
  .notices { flex: none; display: grid; gap: 6px; padding: 8px; justify-items: center; }
  .notices.passive { position: fixed; z-index: 99992; top: 0; left: 0; right: 0; pointer-events: none; }
  .slot { width: 100%; max-width: 420px; height: 68px; }
  .toast {
    height: 100%; display: flex; align-items: center; gap: 8px; padding: 4px 6px 4px 12px;
    background: var(--ground); border: 2px solid var(--brass); border-radius: 8px; box-shadow: 0 3px 12px rgba(0,0,0,.5);
  }
  .toast-copy { flex: 1 1 auto; min-width: 0; display: grid; gap: 1px; }
  .toast-title { font-size: 11px; font-weight: 650; color: var(--brass); letter-spacing: .02em; }
  .toast span { flex: 1 1 auto; min-width: 0; max-height: 2.6em; font-size: 13px; line-height: 1.25; overflow: hidden; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
  .panel-head { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 10px 12px 8px; font-weight: 700; letter-spacing: .02em; border-bottom: 1px solid var(--line); }
  .panel-head .key-head { min-height: 36px; padding: 0 10px; font-size: 13px; font-weight: 650; }
  .panel-head [data-bug-report-btn] { min-height: 36px; padding: 0 10px; font-size: 12px; }
  .key-banner { flex: none; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 12px; background: #4a3b12; color: #f6d98a; border-bottom: 1px solid var(--brass); }
  .key-banner span { flex: 1 1 12em; min-width: 0; font-size: 13px; line-height: 1.3; }
  .key-banner button { flex: none; }
  .license-pill, .status-badge { display: inline-flex; align-items: center; min-height: 28px; margin: 0 0 8px; padding: 0 10px; border: 1px solid var(--line); border-radius: 999px; color: var(--mint); font-size: 13px; font-weight: 650; }
  .status-badge.subscribe, .status-badge.expired { color: var(--brass); border-color: var(--brass); }
  .status-badge.owner, .status-badge.active { color: var(--mint); }
  .subscribe-card, .balance-card { margin: 0 0 12px; padding: 12px; border: 1px solid var(--brass); border-radius: 10px; background: var(--raised); }
  .subscribe-card p, .balance-card p { margin: 0 0 8px; }
  .subscribe-card .acts, .balance-card .acts { margin-top: 8px; }
  .subscribe-card a, .balance-card a { color: var(--brass); text-decoration: underline; }
  .subscribe-steps { margin: 0 0 8px; padding: 0 0 0 1.25em; }
  .subscribe-steps li { margin: 0 0 6px; overflow-wrap: anywhere; }
  .subscribe-support { color: var(--quiet); font-size: 13px; }
  .subscribe-sync-warn { margin: 0 0 8px; padding: 8px; border: 1px solid var(--brass); border-radius: 6px; background: #4a3b12; color: #f6d98a; font-size: 13px; }
  .balance-card h3 { margin: 0 0 8px; }
  .balance-card dl { display: grid; grid-template-columns: minmax(0, 7.5em) minmax(0, 1fr); gap: 6px 8px; margin: 0 0 8px; }
  .balance-card dt { color: var(--quiet); font-size: 13px; }
  .balance-card dd { margin: 0; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
  .feed-status { margin: 4px 0 0; color: var(--quiet); font-size: 13px; }
  .toast:not(.settling) a, .toast:not(.settling) button { pointer-events: auto; }
  .toast.settling a, .toast.settling button { pointer-events: none; }
  .notices.passive .toast a, .notices.passive .toast button { display: none; }
  .quiet { display: block; height: auto; max-width: 100%; max-height: 59px; overflow: hidden; padding: 4px 12px; border: 1px solid var(--line); font-size: 13px; line-height: 1.25; }
  .announcer { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }

  @media (max-width: 420px) {
    .tabs button { padding: 6px 2px; font-size: 13px; }
    .tabs .close { flex: 0 0 48px; padding: 0 6px; font-size: 13px; }
    .grid { grid-template-columns: minmax(0, 1fr); }
    .target .acts { gap: 4px; }
    .target .acts a.btn, .target .acts button { flex: 0 1 auto; min-height: 28px; padding: 3px 7px; font-size: 11.5px; }
    .target .acts .delete { min-height: 28px; padding: 3px 7px; }
    .mug button.plain { min-height: 28px; padding: 3px 7px; font-size: 11.5px; }
    .bar label { margin-left: 0; width: 100%; }
    .balance-card dl { grid-template-columns: minmax(0, 1fr); }
  }
  @media (min-width: 700px) {
    .dock { left: auto; right: 16px; bottom: 16px; width: 390px; }
    .dock.on-left { right: auto; left: 16px; }
    .drawer { max-height: min(76vh, 680px, var(--room)); border: 1px solid var(--line); border-top: 2px solid var(--brass); border-radius: 8px; }
  }
  @media (prefers-reduced-motion: no-preference) {
    .toast { animation: drop .18s ease-out; }
    @keyframes drop { from { transform: translateY(-10px); opacity: 0; } }
  }`;

  // On the attack page the button sits at the end of the page instead of floating, so it can never
  // cover a weapon or an attack button, and alerts there let taps pass through.
  const onAttackPage = /[?&]sid=attack(&|$)/i.test(window.location.search);
  const onMarketPage = /[?&]sid=ItemMarket(&|$)/i.test(window.location.search);
  const onBazaarPage = /bazaar/i.test(window.location.href);
  const onPeoplePage = Core.isPeoplePage(window.location.href);

  const host = h('div', { id: 'mugdesk-host' });
  const shadow = host.attachShadow({ mode: 'open' });
  const root = h('div', { class: 'root' });
  shadow.append(h('style', null, CSS), root);

  // ---- floating button ------------------------------------------------
  const pill = h('button', { class: 'pill', type: 'button', 'aria-expanded': 'false', 'aria-label': 'Open Barracuda' }, 'Barracuda');
  const defaultPlace = { side: 'left', top: 0.62 };
  function placePill(place) {
    if (onAttackPage) { pill.className = 'pill docked'; return; }
    const p = Object.assign({}, defaultPlace, asMap(place || store.get('pill', {})));
    pill.classList.toggle('right', p.side === 'right');
    pill.classList.toggle('left', p.side !== 'right');
    dock.classList.toggle('on-left', p.side !== 'right');
    const room = Math.max(0, window.innerHeight - 48);
    pill.style.top = Math.round(Core.clamp(p.top, 0, 1, defaultPlace.top) * room) + 'px';
    pill.style.left = pill.style.right = '';
  }
  let drag = null;
  let dragged = false;
  pill.addEventListener('pointerdown', (e) => {
    if (onAttackPage || e.button > 0) return;
    const box = pill.getBoundingClientRect();
    drag = { x: e.clientX, y: e.clientY, dx: e.clientX - box.left, dy: e.clientY - box.top };
    dragged = false;
    try { pill.setPointerCapture(e.pointerId); } catch (err) { /* capture is a nicety */ }
  });
  pill.addEventListener('pointermove', (e) => {
    if (!drag || (!dragged && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 8)) return;
    dragged = true;
    pill.style.right = 'auto';
    pill.style.left = Core.clamp(e.clientX - drag.dx, 0, Math.max(0, window.innerWidth - pill.offsetWidth), 0) + 'px';
    pill.style.top = Core.clamp(e.clientY - drag.dy, 0, Math.max(0, window.innerHeight - 48), 0) + 'px';
  });
  const endDrag = (e) => {
    if (drag && dragged) {
      const place = {
        side: e.clientX > window.innerWidth / 2 ? 'right' : 'left',
        top: Core.clamp((parseFloat(pill.style.top) || 0) / Math.max(1, window.innerHeight - 48), 0, 1, defaultPlace.top),
      };
      store.set('pill', place);
      placePill(place);
    }
    drag = null;
  };
  pill.addEventListener('pointerup', endDrag);
  pill.addEventListener('pointercancel', endDrag);
  pill.addEventListener('click', () => {
    if (dragged) { dragged = false; return; }
    toggleDrawer(drawer.hidden);
  });

  // ---- drawer ---------------------------------------------------------
  const TABS = [['targets', 'Targets'], ['radar', 'Radar'], ['log', 'Mug log'], ['settings', 'Settings']];
  const messageText = h('span', { role: 'status' });
  const undoButton = h('button', { type: 'button', hidden: true }, 'Undo');
  const message = h('div', { class: 'message', hidden: true }, messageText, undoButton);
  const panes = {};
  const tabButtons = {};
  const tabBar = h('div', { class: 'tabs' },
    TABS.map(([id, label]) => (tabButtons[id] = h('button', {
      type: 'button', 'aria-selected': 'false', onclick: () => showTab(id),
    }, label))),
    h('button', { type: 'button', class: 'close', 'aria-label': 'Close Barracuda', onclick: () => toggleDrawer(false) }, 'Close'));
  const body = h('div', { class: 'body' });
  const keyHeadBtn = h('button', {
    type: 'button', class: 'key-head', 'aria-label': 'Set Torn API Key',
    onclick: () => openApiKeySetup(),
  }, 'API Key');
  const bugHeadBtn = bugReporter.makeButton();
  bugHeadBtn.className = 'key-head';
  const panelHead = h('div', { class: 'panel-head' }, h('span', null, 'Barracuda'), bugHeadBtn, keyHeadBtn);
  const keyBannerText = h('span', null, 'No Torn API key is saved on this browser. Barracuda needs a Limited Access key.');
  const keyBannerBtn = h('button', { type: 'button', class: 'strong', onclick: () => openApiKeySetup() }, 'Set Torn API Key');
  const keyBanner = h('div', { class: 'key-banner', hidden: true, role: 'status' }, keyBannerText, keyBannerBtn);
  const drawer = h('section', { class: 'drawer', 'aria-label': 'Barracuda', hidden: true }, panelHead, keyBanner, tabBar, message, body);
  const quiet = h('div', { class: 'toast quiet', hidden: true });
  const slots = [0, 1, 2].map(() => h('div', { class: 'slot', hidden: true })); // slots[0] is the lowest
  const notices = h('div', { class: 'notices' + (onAttackPage ? ' passive' : '') }, quiet, slots.slice().reverse());
  const announcer = h('div', { class: 'announcer', role: 'alert' });
  const dock = h('div', { class: 'dock' }, onAttackPage ? null : notices, drawer);
  root.append(pill, dock, announcer, onAttackPage ? notices : '');

  let currentTab = 'targets';
  function showTab(id) {
    currentTab = id;
    TABS.forEach(([t]) => {
      panes[t].hidden = t !== id;
      tabButtons[t].setAttribute('aria-selected', String(t === id));
    });
    body.scrollTop = 0;
    drawer.style.height = '';
    if (id === 'log') renderLog();
    if (id === 'targets') { suggestTarget(); renderTargets(); scanPeople(); }
    if (id === 'radar') { loadItemCatalog(); renderRadar(); }
    if (id === 'settings') renderSettings();
    showAlerts();
  }
  function toggleDrawer(open) {
    drawer.hidden = !open;
    pill.setAttribute('aria-expanded', String(open));
    pill.hidden = open && !onAttackPage;
    if (open) {
      alertCount = 0;
      showTab(currentTab);
      tabButtons[currentTab].focus({ preventScroll: true });
      if (store.full) say(FULL_MESSAGE, true);
      if (apiKey() && !getSessionToken()) ensureBarracudaSession(true);
      else if (getSessionToken()) refreshLicense().then(() => { renderLicenseUi(); if (licenseActive()) pollWorkerFeed(true); });
      renderKeyBanner();
    }
    else { say(''); showAlerts(); pill.focus({ preventScroll: true }); }
    renderPill();
  }
  drawer.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') toggleDrawer(false);
    e.stopPropagation(); // keep typing here away from Torn's keyboard shortcuts
  });

  let undoAction = null;
  undoButton.addEventListener('click', () => { const run = undoAction; say(''); if (run) run(); });
  function say(text, problem, undo) {
    setText(messageText, text || '');
    message.hidden = !text;
    message.classList.toggle('problem', !!problem);
    apiMessage = false;
    undoAction = undo || null;
    undoButton.hidden = !undo;
  }

  // ---- alerts ---------------------------------------------------------
  // Alerts you may act on (a release, a target now free) hold a fixed place and have buttons. They never
  // move once shown, so one cannot slide under your finger. Everything else, and alerts waiting for a
  // place, share one line above them.
  let alertCount = 0;
  let alerts = []; // { id, until, at, text, ttl, near, late, place (0 is the lowest, -1 is waiting), node, span }
  let notes = []; // { id, text, ttl }
  let places = slots.length;

  // Short screens get fewer places. The drawer always leaves room for them and the line, so that nothing
  // has to shift when an alert comes or goes. Heights: a place is 56 + 6, the line up to 59, padding 16.
  function fitScreen() {
    const high = window.innerHeight - (window.innerWidth >= 700 ? 16 : 0);
    places = Core.clamp(Math.floor((high * 0.42 - 75) / 74), 1, slots.length, 1);
    dock.style.setProperty('--room', (onAttackPage ? high : Math.max(120, high - 75 - 74 * places)) + 'px');
    if (alerts.some((a) => a.place >= places)) placeAgain();
    showAlerts();
  }

  function dropAlerts(test) {
    alerts = alerts.filter((a) => { if (test(a)) a.node.remove(); return !test(a); });
  }
  function unplace(a) {
    a.place = -1;
    a.node.remove();
  }
  function placeAgain() { alerts.forEach(unplace); }

  function showAlerts() {
    const now = tornNow();
    const waiting = alerts.filter((a) => a.place < 0).sort((a, b) => Core.byMoment(a.until || a.at, b.until || b.at, now));
    for (let i = 0; i < places && waiting.length; i++) {
      if (alerts.some((a) => a.place === i)) continue;
      const a = waiting.shift();
      a.place = i;
      a.ttl = Math.max(a.ttl, 10); // long enough to use, however long it waited
      // A tap already on its way to something else must not land on a button that has just appeared.
      a.node.classList.add('settling');
      setTimeout(() => a.node.classList.remove('settling'), 500);
      slots[i].append(a.node);
    }
    slots.forEach((slot, i) => { slot.hidden = !alerts.some((a) => a.place >= i); });
    const lines = waiting.concat(notes.slice().reverse()).filter((x, i, all) => all.findIndex((y) => y.id === x.id) === i);
    quiet.hidden = !lines.length;
    if (lines.length) setText(quiet, lines[0].text + (lines.length > 1 ? ', and ' + (lines.length - 1) + ' more' : ''));
    // The alerts rest on the drawer, so it keeps its height while any are showing.
    if (drawer.hidden || !alerts.some((a) => a.place >= 0)) drawer.style.height = '';
    else if (!drawer.style.height) drawer.style.height = drawer.offsetHeight + 'px';
  }

  function announce(text) {
    const line = h('div', null, text);
    announcer.append(line);
    setTimeout(() => line.remove(), 5000);
    if (drawer.hidden || document.hidden) alertCount++;
    makeNoise();
    renderPill();
  }

  const isFresh = (moment, now) => moment > now - 60; // still to come, or no more than a minute ago

  function addAlert(id, text, until) {
    const now = tornNow();
    // News about the same player stays where it is, under the same button.
    let a = alerts.find((x) => x.id === id);
    if (!a) {
      a = { id, place: -1, span: h('span') };
      a.node = h('div', { class: 'toast' },
        h('div', { class: 'toast-copy' }, h('b', { class: 'toast-title' }, 'Barracuda'), a.span),
        h('a', { class: 'btn strong', href: Core.attackUrl(id) }, 'Attack'),
        h('button', { type: 'button', class: 'plain', onclick: () => { dropAlerts((x) => x === a); showAlerts(); } }, 'Dismiss'));
      alerts.push(a);
    }
    // late: a release that was already long past when it came up, as when you open Torn after a while.
    // Only such an alert ever gives up its place, and only to one that is not.
    Object.assign(a, { until, at: now, text, ttl: 20, near: false, late: !isFresh(until || now, now) });
    setText(a.span, withStatText(id, text));
    const shown = alerts.filter((x) => x.place >= 0);
    if (a.place < 0 && !a.late && shown.length >= places) {
      const old = shown.filter((x) => x.late).sort((x, y) => x.until - y.until)[0];
      if (old) unplace(old);
    }
    showAlerts();
    announce(text);
    return a;
  }

  function announceRelease(snap) {
    const now = tornNow();
    const near = snap.until - now <= Core.LIMITS.exitWarnSec;
    let a = alerts.find((x) => x.id === snap.id && x.until === snap.until);
    if (a) {
      a.ttl = 20;
      if (near && !a.near) announce(Core.releaseText(snap, now)); // the early warning, now at 15 seconds
    } else {
      a = addAlert(snap.id, Core.releaseText(snap, now), snap.until);
    }
    a.near = near;
  }

  function announceChange(id, change, isFree) {
    if (change.kind === 'state' && isFree) { addAlert(id, change.text, 0); return; }
    if (change.kind === 'state') dropAlerts((a) => a.id === id); // no longer true
    showNote(id, change.text);
    showAlerts();
    announce(change.text);
  }
  function showNote(id, text) { notes = notes.filter((n) => n.id !== id).concat({ id, text, ttl: 6 }); }

  // Alerts age only while you can see them, and one that waits for a place starts a minute later.
  function tickAlerts() {
    if (!alerts.length && !notes.length) return;
    const now = tornNow();
    const snaps = getSnaps();
    notes = notes.filter((n) => --n.ttl > 0);
    alerts.forEach((a) => {
      if (a.radar) {
        if (a.place >= 0 || !isFresh(a.at, now)) a.ttl--;
        return;
      }
      const snap = snaps[a.id];
      const current = snap && (a.until
        ? snap.state === 'Hospital' && snap.until === a.until && now - a.until <= Core.LIMITS.exitReturnSec
        : snap.state === 'Okay');
      if (!current) { a.ttl = 0; return; }
      if (a.place >= 0 || !isFresh(a.until || a.at, now)) a.ttl--;
      if (a.until) { a.text = Core.releaseText(snap, now); setText(a.span, a.text); }
    });
    dropAlerts((a) => a.ttl <= 0);
    showAlerts();
  }

  // ---- targets tab ----------------------------------------------------
  const sourceSelect = (attrs) => h('select', attrs, Core.SOURCES.map((s) => h('option', { value: s }, s)));
  const addId = h('input', { type: 'text', inputmode: 'text', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: 'ID or profile link' });
  const addNote = h('input', { type: 'text', maxlength: Core.LIMITS.maxNote, autocomplete: 'off', placeholder: 'RR winner, big seller' });
  const addSource = sourceSelect({ 'aria-label': 'Where you found them' });
  const picks = h('div', { class: 'picks', hidden: true });
  const addForm = h('form', {
    class: 'grid',
    onsubmit: (e) => {
      e.preventDefault();
      const id = Core.parseTargetId(addId.value);
      if (!id) { say('Enter a player ID, such as 2133812, or paste a profile link.', true); addId.focus(); return; }
      const result = addTarget(id, addNote.value, addSource.value);
      say(result.message, !result.ok);
      if (result.ok) { addId.value = ''; addNote.value = ''; picks.hidden = true; formOpen = false; }
      renderTargets();
      if (result.ok) newButton.focus({ preventScroll: true }); // the form just closed, so do not leave focus inside it
      refreshMarket();
    },
  },
  h('label', { class: 'field' }, 'Player', addId),
  h('label', { class: 'field' }, 'Found through', addSource),
  h('label', { class: 'field wide' }, 'Note', addNote),
  h('button', { type: 'submit', class: 'strong' }, 'Add target'),
  h('button', { type: 'button', onclick: () => showPagePlayers() }, 'Players on this page'));
  const adding = h('div', { class: 'adding card' }, addForm, picks);
  let formOpen = false;
  const newButton = h('button', {
    type: 'button', 'aria-expanded': 'false',
    onclick: () => { formOpen = !formOpen; renderTargets(); if (formOpen) addId.focus(); },
  }, 'New target');

  // Viewing a profile or an attack page? Offer that player.
  function suggestTarget() {
    if (addId.value) return;
    const id = Core.parseTargetId(window.location.href);
    if (id && !getTargets().some((t) => t.id === id)) { addId.value = id; formOpen = true; }
    if (/sid=(russianRoulette)/i.test(window.location.search)) addSource.value = 'RR';
    else if (/sid=(holdem|poker)/i.test(window.location.search)) addSource.value = 'Poker';
    else if (onMarketPage) addSource.value = 'Item Market';
  }

  // Lists profile links that are already on the page you are viewing. Nothing is fetched.
  function showPagePlayers() {
    const found = new Map();
    document.querySelectorAll('a[href*="XID="]').forEach((a) => {
      const id = Core.parseTargetId(a.href);
      if (!id) return;
      const name = Core.cleanText(a.textContent, 24);
      if (!found.has(id) || (!found.get(id) && name)) found.set(id, name);
    });
    getTargets().forEach((t) => found.delete(t.id));
    picks.replaceChildren(...[...found].slice(0, 30).map(([id, name]) => h('button', {
      type: 'button', onclick: () => { addId.value = id; picks.hidden = true; addNote.focus(); },
    }, name && name !== id ? name + ' [' + id + ']' : id)));
    picks.hidden = !found.size;
    say(found.size ? 'Tap a player to fill in their ID.' : 'No player links on this page. Enter the ID instead.');
  }

  const refreshButton = h('button', { type: 'button', onclick: () => { retryNow(); refreshAll(); } }, 'Check all now');
  const importButton = h('button', { type: 'button', onclick: () => { retryNow(); importMuggers(); } }, 'Import muggers');
  const rrBox = h('div', { class: 'rr-list card', hidden: true });
  const rrList = h('ul');
  const rrAutoWatchSelect = h('select', {
    'aria-label': 'Auto-watch RR games at or above',
    onchange: () => {
      const v = Number(rrAutoWatchSelect.value) || 0;
      setSetting('rrAutoWatchMin', v, v ? 'Auto-watching RR games of ' + Core.formatShort(v) + ' and up.' : 'RR auto-watch is off.');
      scanRr();
      renderRr();
    },
  }, Core.STAKE_OPTIONS.map((n) => h('option', { value: n }, n ? Core.formatShort(n) : 'Off')));
  const rrFfNote = h('p', { class: 'note' }, 'Battle-stat estimates show here when the Radar feed has them.');
  rrBox.append(
    h('h3', null, 'Russian Roulette'),
    h('p', { class: 'note' }, 'Open games on this page. Watch a game to get an alert when it ends. Auto-watch covers high-stakes games for this visit only and does not add them to your target list.'),
    h('label', { class: 'field' }, 'Auto-watch games of at least', rrAutoWatchSelect),
    rrFfNote,
    rrList);
  const pokerBox = h('div', { class: 'poker-exits card', hidden: true });
  const pokerExitList = h('ul');
  const pokerExitSelect = h('select', {
    'aria-label': 'Alert when a Hold\'em player leaves with at least',
    onchange: () => {
      const v = Number(pokerExitSelect.value) || 0;
      setSetting('pokerExitMin', v, v ? 'Poker exit alerts start at ' + Core.formatShort(v) + '.' : 'Poker exit alerts are off.');
      renderPokerExits();
    },
  }, Core.STAKE_OPTIONS.map((n) => h('option', { value: n }, n ? Core.formatShort(n) : 'Off')));
  const pokerFfNote = h('p', { class: 'note' }, 'Battle-stat estimates show here when the Radar feed has them.');
  pokerBox.append(
    h('h3', null, 'Poker exits'),
    h('p', { class: 'note' }, 'Players already seated at this Hold\'em table. When someone leaves with enough cash, Barracuda shows an Attack banner. Attack and Profile are links you tap.'),
    h('label', { class: 'field' }, 'Alert when they leave with at least', pokerExitSelect),
    pokerFfNote,
    pokerExitList);
  const peopleBox = h('div', { class: 'people-list card', hidden: true });
  const peopleList = h('ul');
  const peopleNote = h('p', { class: 'note' }, 'Players already listed on this page. Sorted by Fair Fight when battle-stat estimates are available.');
  peopleBox.append(h('h3', null, 'People'), peopleNote, peopleList);
  const intervalSelect = h('select', {
    'aria-label': 'Check targets automatically',
    onchange: () => {
      const seconds = Number(intervalSelect.value);
      setSetting('interval', seconds, seconds ? 'Automatic checks run while this tab is showing.' : 'Automatic checks are off.');
      renderTargets();
    },
  }, Core.INTERVALS.map((s) => h('option', { value: s }, s === 0 ? 'Off' : s < 60 ? s + ' sec' : s / 60 + ' min')));
  const emptyTargets = h('p', { class: 'note' }, 'No targets yet. Add someone you spotted at Russian Roulette, a poker table, or the Item Market. Their status and hospital timer will show here.');
  const targetsFfNote = h('p', { class: 'note' }, 'Battle-stat estimates show on mug targets when the Radar feed has them.');
  const targetList = h('ul');
  panes.targets = h('div', null,
    h('div', { class: 'bar card' }, newButton, refreshButton, importButton, h('label', null, 'Auto-check', intervalSelect)),
    adding, rrBox, pokerBox, peopleBox, targetsFfNote, emptyTargets, targetList);

  // Rows are kept and updated in place, in a fixed order, so a tap never lands on a different player.
  const rows = new Map();
  function buildRow(t) {
    const r = {
      name: h('a', { href: Core.profileUrl(t.id) }), sub: h('span'), clock: h('div', { class: 'clock' }),
      state: h('div', { class: 'state' }), label: h('b'), detail: h('small'), memo: h('div', { class: 'memo' }),
      attack: h('a', { class: 'btn', href: Core.attackUrl(t.id) }, 'Attack'),
      flags: h('div', { class: 'flags' }),
    };
    r.state.append(r.label, ' ', r.detail);
    r.node = h('li', { class: 'target' },
      h('div', { class: 'head' }, h('div', { class: 'who' }, r.name, ' ', r.sub), r.clock),
      r.state, r.flags, r.memo,
      h('div', { class: 'acts' }, r.attack,
        h('a', { class: 'btn', href: Core.profileUrl(t.id) }, 'Profile'),
        h('button', { type: 'button', onclick: () => startLog(t.id) }, 'Log mug'),
        h('button', { type: 'button', onclick: () => { markMugged(t.id); say('Mug protection started for 12 hours.'); renderTargets(); renderRadar(); } }, 'Mugged'),
        h('button', {
          type: 'button', class: 'delete',
          onclick: (e) => { e.preventDefault(); e.stopPropagation(); removeTarget(t.id); },
        }, 'Delete')));
    return r;
  }

  function renderTargets() {
    if (!panes.targets || drawer.hidden || currentTab !== 'targets') return;
    const targets = getTargets();
    const snaps = getSnaps();
    const ids = targets.map((t) => t.id);
    [...rows.keys()].filter((id) => !ids.includes(id)).forEach((id) => { rows.get(id).node.remove(); rows.delete(id); });
    targets.forEach((t, i) => {
      if (!rows.has(t.id)) rows.set(t.id, buildRow(t));
      if (targetList.children[i] !== rows.get(t.id).node) targetList.insertBefore(rows.get(t.id).node, targetList.children[i] || null);
      updateRow(rows.get(t.id), t, snaps[t.id]);
    });
    emptyTargets.hidden = targets.length > 0;
    targetsFfNote.hidden = !ffHintNeeded();
    adding.hidden = !(formOpen || !targets.length);
    newButton.hidden = !targets.length;
    newButton.setAttribute('aria-expanded', String(!adding.hidden));
    setText(newButton, adding.hidden ? 'New target' : 'Hide form');
    refreshButton.disabled = refreshing;
    setText(refreshButton, refreshing ? 'Checking...' : 'Check all now');
    const interval = String(getSettings().interval);
    if (intervalSelect.value !== interval && shadow.activeElement !== intervalSelect) intervalSelect.value = interval;
  }

  // ---- radar tab ------------------------------------------------------
  const radarOn = h('input', { type: 'checkbox', onchange: () => {
    setSetting('radar', radarOn.checked, radarOn.checked ? 'Radar is on while this tab is showing.' : 'Radar is off.');
    renderRadar();
  } });
  const radarWeav3r = h('input', { type: 'checkbox', onchange: () => { setSetting('radarWeav3r', radarWeav3r.checked); renderRadar(); } });
  const radarExchange = h('input', { type: 'checkbox', onchange: () => { setSetting('radarExchange', radarExchange.checked); renderRadar(); } });
  const radarAlerts = h('input', { type: 'checkbox', onchange: () => { setSetting('radarAlerts', radarAlerts.checked); renderRadar(); } });
  const radarMinSale = h('input', {
    type: 'text', autocomplete: 'off', autocapitalize: 'off',
    onchange: () => {
      const v = Core.parseMoney(radarMinSale.value);
      if (v === null) { say('Enter the minimum sale like 5m or 5,000,000.', true); return; }
      setSetting('radarMinSale', v, 'Radar watches sales worth ' + Core.formatMoney(v) + ' or more.');
      radarMinSale.value = Core.formatMoney(getSettings().radarMinSale);
      renderRadar();
    },
  });
  const radarMaxLevel = h('input', {
    type: 'number', inputmode: 'numeric', min: 0, max: 100, step: 1,
    onchange: () => {
      const v = Math.round(Core.clamp(radarMaxLevel.value, 0, 100, 0));
      setSetting('radarMaxLevel', v, v ? 'Radar ignores players above level ' + v + '.' : 'Radar has no level cap.');
      radarMaxLevel.value = String(v);
      renderRadar();
    },
  });
  const radarHideClothing = h('input', { type: 'checkbox', onchange: () => {
    setSetting('hideClothing', radarHideClothing.checked, radarHideClothing.checked ? 'Radar hides Clothing Store workers.' : 'Radar shows Clothing Store workers with a warning.');
    renderRadar();
  } });
  const radarMaxFF = h('input', {
    type: 'number', inputmode: 'decimal', min: 0, max: 10, step: 0.1,
    onchange: () => {
      const v = Core.clamp(radarMaxFF.value, 0, 10, 0);
      setSetting('maxFF', v, v ? 'Radar ignores Fair Fight above ' + v + '.' : 'Radar has no Fair Fight cap.');
      radarMaxFF.value = String(v);
      renderRadar();
    },
  });
  function applyRadarItems(ids, message) {
    const next = ids.length ? ids : Core.RADAR.defaultItems.slice();
    setSetting('radarItems', next.join(', '), message || ('Radar rotates through ' + next.length + ' item' + (next.length === 1 ? '' : 's') + '.'));
    radarItems.value = next.join(', ');
    const keep = new Set(next.map(String));
    Object.keys(radar.snapshots).forEach((id) => { if (!keep.has(String(id))) { delete radar.snapshots[id]; delete radar.ready[id]; } });
    persistRadar();
    renderRadar();
  }
  const radarItems = h('input', {
    type: 'text', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
    onchange: () => {
      applyRadarItems(Core.parseItemIds(radarItems.value));
    },
  });
  const radarPresets = h('div', { class: 'radar-presets' },
    Core.RADAR.presets.map((preset) => h('button', {
      type: 'button',
      onclick: () => applyRadarItems(preset.items.slice(), 'Radar preset: ' + preset.label + '.'),
    }, preset.label)));
  const radarItemSearch = h('input', {
    type: 'search', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
    placeholder: 'Add item by name, e.g. xanax',
    onfocus: () => { loadItemCatalog(); renderRadar(); },
    oninput: () => { itemCatalog.query = radarItemSearch.value; renderRadar(); },
  });
  const radarSuggest = h('div', { class: 'radar-suggest' });
  const radarChips = h('div', { class: 'radar-chips' });
  const radarScan = h('button', { type: 'button', onclick: () => { retryNow(); scanRadar(true); } }, 'Scan Now');
  const radarState = h('p', { class: 'note', role: 'status' });
  const radarEmpty = h('p', { class: 'note' }, 'No Radar hits yet. Turn Radar on, or tap Scan Now. The first scan lists big Weav3r sales and active Torn Exchange traders, then status checks start.');
  const radarList = h('ul');
  const OWNER_PROFILE_URL = 'https://www.torn.com/profiles.php?XID=2133812';
  const OWNER_MESSAGE_URL = 'https://www.torn.com/messages.php#/p=compose&XID=2133812';
  const ITEM_SEND_URL = 'https://www.torn.com/item.php#drugs-items';

  function subscribeSyncNotice() {
    return h('p', { class: 'subscribe-sync-warn', role: 'status', hidden: true },
      'Auto-credit sync is temporarily offline. If you already sent Xanax, message ',
      h('a', { href: OWNER_MESSAGE_URL }, 'OGChigs [2133812]'),
      ' in Torn.');
  }

  function subscribeSteps() {
    return h('ol', { class: 'subscribe-steps' },
      h('li', null, 'Save a Limited Access Torn API key in Barracuda. ',
        h('a', { href: Core.LIMITED_KEY_CREATE_URL }, 'Create a Limited Access key'), '.'),
      h('li', null,
        'Send ', h('b', null, '1 Xanax'), ' to ',
        h('a', { href: OWNER_PROFILE_URL }, 'OGChigs [2133812]'),
        ' with ', h('b', null, 'Barracuda'), ' in the message (',
        h('b', null, '1 Xanax = 15 days'),
        '; sending multiple Xanax stacks, and common typos of "Barracuda" also count). ',
        h('a', { href: ITEM_SEND_URL }, 'Open items to send Xanax'), '.'),
      h('li', null, 'Wait ~1–2 minutes and tap ', h('b', null, 'Check Payment'), ' to unlock.'));
  }

  function subscribeSupport() {
    return h('p', { class: 'subscribe-support' },
      'If it hasn\'t unlocked within 5 minutes, message ',
      h('a', { href: OWNER_MESSAGE_URL }, 'OGChigs [2133812]'),
      ' in Torn.');
  }

  function buildSubscribeCard() {
    const notice = subscribeSyncNotice();
    const card = h('div', { class: 'subscribe-card' },
      h('p', null, 'Barracuda Radar costs ', h('b', null, '1 Xanax per 15 days'), ' (2 Xanax = 30 days).'),
      notice,
      subscribeSteps(),
      subscribeSupport(),
      h('div', { class: 'acts' },
        h('a', { class: 'btn', href: OWNER_PROFILE_URL }, 'OGChigs [2133812] Profile'),
        h('a', { class: 'btn', href: ITEM_SEND_URL }, 'Your Items (Drugs)'),
        h('button', { type: 'button', class: 'strong', onclick: () => { refreshBarracudaBalance(); } }, 'Check Payment')));
    return { card, notice };
  }

  const radarLicensePill = h('p', { class: 'license-pill', role: 'status' }, 'Barracuda · Subscribe');
  const radarSubscribeUi = buildSubscribeCard();
  const radarSubscribe = radarSubscribeUi.card;
  const radarSyncNotice = radarSubscribeUi.notice;
  panes.radar = h('div', null,
    radarLicensePill, radarSubscribe,
    h('div', { class: 'card stack' },
      h('h3', null, 'Radar'),
      h('label', { class: 'check' }, radarOn, 'Radar on'),
      h('label', { class: 'check' }, radarWeav3r, 'Watch Weav3r sales'),
      h('label', { class: 'check' }, radarExchange, 'Watch Torn Exchange traders'),
      h('label', { class: 'check' }, radarAlerts, 'Alert sound and banner'),
      h('label', { class: 'check' }, radarHideClothing, 'Hide Clothing Store workers'),
      h('div', { class: 'grid' },
        h('label', { class: 'field' }, 'Minimum sale', radarMinSale),
        h('label', { class: 'field' }, 'Highest level (0 = any)', radarMaxLevel),
        h('label', { class: 'field' }, 'Highest Fair Fight (0 = off)', radarMaxFF),
        h('label', { class: 'field wide' }, 'Item IDs to watch', radarItems),
        radarScan),
      radarPresets,
      h('label', { class: 'field wide' }, 'Add item by name', radarItemSearch),
      radarSuggest, radarChips,
      radarState),
    radarEmpty, radarList,
    h('p', { class: 'note' }, 'Radar checks Weav3r sales one item at a time. Torn Exchange uses the API key saved in Settings. Attack and Profile are links you tap.'));

  async function loadItemCatalog() {
    if (itemCatalog.loading) return;
    if (Core.catalogFresh({ items: itemCatalog.items, savedAt: itemCatalog.savedAt }, localSec()) && itemCatalog.savedAt) return;
    itemCatalog.loading = true;
    try {
      const res = await httpGet('https://weav3r.dev/api/marketplace', { Accept: 'application/json' });
      let data = null;
      try { data = JSON.parse(res.text); } catch (e) { data = null; }
      const items = Core.parseItemCatalog(data);
      if (items.length) {
        itemCatalog.items = items;
        itemCatalog.savedAt = localSec();
        Core.rememberItemNames(items);
        store.set('itemCatalog', { items: items.map((row) => ({ id: row.id, name: row.name })), savedAt: itemCatalog.savedAt });
      }
    } catch (e) { /* fallback names stay in place */ }
    itemCatalog.loading = false;
    if (!drawer.hidden && currentTab === 'radar') renderRadar();
  }

  const radarRows = new Map();
  function buildRadarRow(id) {
    const r = {
      name: h('a', { href: Core.profileUrl(id) }),
      sub: h('span'),
      badge: h('span', { class: 'score' }),
      summary: h('div', { class: 'memo' }),
      flags: h('div', { class: 'flags' }),
      state: h('div', { class: 'state' }),
      label: h('b'),
      detail: h('small'),
      attack: h('a', { class: 'btn', href: Core.attackUrl(id) }, 'Attack'),
      watch: h('button', { type: 'button', onclick: () => watchRadar(id) }, '+ Watch'),
      ignore: h('button', { type: 'button', class: 'plain', 'aria-label': 'Ignore player', onclick: () => ignoreRadar(id) }, '\u00d7'),
    };
    r.state.append(r.label, ' ', r.detail);
    r.node = h('li', { class: 'target radar-row' },
      h('div', { class: 'head' }, h('div', { class: 'who' }, r.name, ' ', r.sub, r.badge), r.ignore),
      r.summary, r.flags, r.state,
      h('div', { class: 'acts' }, r.attack,
        h('a', { class: 'btn', href: Core.profileUrl(id) }, 'Profile'),
        h('button', { type: 'button', onclick: () => { markMugged(id); say('Mug protection started for 12 hours.'); renderRadar(); renderTargets(); } }, 'Mugged'),
        r.watch));
    return r;
  }

  function ignoreRadar(id) {
    if (!addBlacklist(id)) return;
    postWorkerSync({ ignoreId: id });
    say('Ignored player ' + id + '. Radar will skip them.');
    renderRadar();
    renderPeople();
  }

  function watchRadar(id) {
    const row = radar.feed.find((c) => c.id === id);
    const result = addTarget(id, row ? row.summary : 'Radar', 'Other');
    say(result.message, !result.ok);
    renderRadar();
    renderTargets();
  }

  function renderRadar() {
    if (!panes.radar) return;
    renderLicenseUi();
    const s = radarSettings();
    const settings = getSettings();
    radarOn.checked = s.on;
    radarWeav3r.checked = s.weav3r;
    radarExchange.checked = s.exchange;
    radarAlerts.checked = s.alerts;
    radarHideClothing.checked = s.hideClothing;
    if (shadow.activeElement !== radarMinSale) radarMinSale.value = Core.formatMoney(s.minSale);
    if (shadow.activeElement !== radarMaxLevel) radarMaxLevel.value = String(s.maxLevel);
    if (shadow.activeElement !== radarMaxFF) radarMaxFF.value = String(s.maxFF);
    if (shadow.activeElement !== radarItems) radarItems.value = settings.radarItems || Core.RADAR.defaultItems.join(', ');
    if (shadow.activeElement !== radarItemSearch) radarItemSearch.value = itemCatalog.query;
    const watched = Core.parseItemIds(settings.radarItems);
    radarChips.replaceChildren(...watched.map((id) => h('button', {
      type: 'button',
      onclick: () => applyRadarItems(watched.filter((n) => n !== id), 'Removed ' + Core.itemLabel(id) + ' from Radar.'),
    }, Core.itemLabel(id) + ' ×')));
    const matches = itemCatalog.query.trim()
      ? Core.searchItemCatalog(itemCatalog.items, itemCatalog.query, 8)
      : [];
    radarSuggest.replaceChildren(...matches.map((row) => {
      const on = watched.includes(row.id);
      return h('button', {
        type: 'button',
        onclick: () => {
          const next = on ? watched.filter((n) => n !== row.id) : watched.concat(row.id);
          applyRadarItems(next, (on ? 'Removed ' : 'Added ') + row.name + (on ? ' from Radar.' : ' to Radar.'));
          itemCatalog.query = '';
          radarItemSearch.value = '';
        },
      }, (on ? 'Remove ' : 'Add ') + row.name + ' (' + row.id + ')');
    }));
    radarScan.disabled = radar.scanning;
    setText(radarScan, radar.scanning ? 'Scanning...' : 'Scan Now');
    const wait = Math.max(0, Math.ceil((radar.backoffUntil - Date.now()) / 1000));
    setText(radarState, wait ? 'Radar is waiting ' + wait + 's before trying again.' : (radar.note || (s.on ? 'Radar is watching while this tab is showing.' : 'Radar is off.')));
    if (drawer.hidden || currentTab !== 'radar') return;
    const now = tornNow();
    const rows = radar.feed
      .map((c) => scoredCandidate(c, now, s.maxLevel))
      .filter((c) => !(s.hideClothing && c.clothing) && !(s.maxFF > 0 && c.fairFight != null && c.fairFight > s.maxFF)
        && !radarSkipNow(c.id, c.snap && c.snap.factionId))
      .sort((a, b) => (b.score - a.score) || (b.detectedAt - a.detectedAt));
    const ids = rows.map((c) => c.id);
    [...radarRows.keys()].filter((id) => !ids.includes(id)).forEach((id) => { radarRows.get(id).node.remove(); radarRows.delete(id); });
    rows.forEach((c, i) => {
      if (!radarRows.has(c.id)) radarRows.set(c.id, buildRadarRow(c.id));
      if (radarList.children[i] !== radarRows.get(c.id).node) radarList.insertBefore(radarRows.get(c.id).node, radarList.children[i] || null);
      updateRadarRow(radarRows.get(c.id), c, now);
    });
    radarEmpty.hidden = rows.length > 0;
  }

  const settingsSubscribeUi = buildSubscribeCard();
  const settingsSubscribe = settingsSubscribeUi.card;
  const settingsSyncNotice = settingsSubscribeUi.notice;
  const settingsBalanceBadge = h('span', { class: 'status-badge subscribe', role: 'status' }, 'Subscribe');
  const settingsBalanceRemain = h('dd');
  const settingsBalanceExpiry = h('dd');
  const settingsBalanceXanax = h('dd');
  const settingsBalanceSync = subscribeSyncNotice();
  const settingsBalance = h('div', { class: 'balance-card' },
    h('h3', null, 'Subscription / Balance'),
    settingsBalanceBadge,
    settingsBalanceSync,
    h('dl', null,
      h('dt', null, 'Time left'), settingsBalanceRemain,
      h('dt', null, 'Expires'), settingsBalanceExpiry,
      h('dt', null, 'Xanax credited'), settingsBalanceXanax),
    h('div', { class: 'acts' },
      h('button', { type: 'button', class: 'strong', onclick: () => { refreshBarracudaBalance(); } }, 'Check Payment')),
    h('p', { class: 'subscribe-support' },
      'To renew, send 1 Xanax to ',
      h('a', { href: OWNER_PROFILE_URL }, 'OGChigs [2133812]'),
      ' with message barracuda.'));
  const licenseNote = h('p', { class: 'note' }, 'Your Torn API key is checked once to confirm your Torn ID and is not stored on the server.');

  function remainingLabel(view) {
    if (!view || view.remainingText === 'No expiry') return 'No expiry';
    const days = Number(view.daysLeft) || 0;
    const hours = Number(view.hoursLeft) || 0;
    return days + (days === 1 ? ' day ' : ' days ') + hours + (hours === 1 ? ' hour' : ' hours');
  }

  function renderLicenseUi() {
    const label = licenseLabel();
    setText(radarLicensePill, label);
    const showCard = !licenseActive() && !workerSettings().token;
    radarSubscribe.hidden = !showCard;
    settingsSubscribe.hidden = !showCard;
    const degraded = paymentSyncDegraded();
    radarSyncNotice.hidden = !degraded;
    settingsSyncNotice.hidden = !degraded;
    settingsBalanceSync.hidden = !degraded;
    const view = Core.licenseBalanceView(getLicense(), tornNow());
    setText(settingsBalanceBadge, view.status === 'Subscribe' ? 'Not subscribed' : view.status);
    settingsBalanceBadge.className = 'status-badge ' + String(view.status || 'Subscribe').toLowerCase();
    setText(settingsBalanceRemain, remainingLabel(view));
    setText(settingsBalanceExpiry, view.expiresText);
    setText(settingsBalanceXanax, String(view.totalXanax));
    if (showCard || !drawer.hidden && currentTab === 'settings') refreshPaymentSyncStatus(false);
  }

  function fillFlags(node, id, snap, extra, now) {
    const flags = [];
    const ff = ffRecord(id, extra);
    const fair = ff && (ff.fairFight != null ? ff.fairFight : ff.fair_fight);
    const tier = Core.ffTier(fair);
    const stat = Core.formatStatEstimate(ff);
    if (stat) flags.push(h('span', { class: 'flag' + (tier ? ' ' + tier : '') }, stat));
    if ((snap && snap.clothing) || (extra && extra.clothing)) flags.push(h('span', { class: 'flag clothing' }, 'CLOTHING (-75%)'));
    if (extra && extra.source === '24/7 Barracuda Radar') flags.push(h('span', { class: 'flag' }, '24/7 Barracuda Radar'));
    const prot = extra && extra.protection ? extra.protection : protectionOf(id, now);
    if (prot && prot.active) flags.push(h('span', { class: 'flag prot' }, Core.formatProtBadge(prot)));
    node.replaceChildren(...flags);
    node.hidden = !flags.length;
  }

  function renderRr() {
    if (!rrBox) return;
    rrBox.hidden = !onRrPage;
    if (!onRrPage) return;
    if (shadow.activeElement !== rrAutoWatchSelect) rrAutoWatchSelect.value = String(Number(getSettings().rrAutoWatchMin) || 0);
    rrFfNote.hidden = !ffHintNeeded();
    if (drawer.hidden || currentTab !== 'targets') return;
    const now = tornNow();
    const watched = new Set(combinedRrWatch().map((g) => g.key));
    rrList.replaceChildren(...rrState.games.map((g) => {
      const snap = getSnaps()[g.id];
      const ff = ffRecord(g.id);
      const bits = [g.name + ' [' + g.id + ']'];
      if (g.bet) bits.push(Core.formatShort(g.bet));
      if (snap) bits.push(Core.statusLabel(snap));
      const who = h('div', { class: 'who' }, bits.join(' · '));
      const badge = statBadge(ff, 'flag');
      if (badge) who.append(' ', badge);
      return h('li', { class: 'target' },
        who,
        h('div', { class: 'acts' },
          h('a', { class: 'btn', href: Core.attackUrl(g.id), target: '_blank', rel: 'noopener noreferrer' }, 'Attack'),
          h('button', {
            type: 'button', disabled: watched.has(g.key),
            onclick: () => watchRrGame(g),
          }, watched.has(g.key) ? 'Watching RR' : 'Watch RR')));
    }));
    if (!rrState.games.length) rrList.replaceChildren(h('li', { class: 'note' }, 'No open RR games found on this page yet.'));
  }

  function renderPokerExits() {
    if (!pokerBox) return;
    pokerBox.hidden = !onPokerPage;
    if (!onPokerPage) return;
    if (shadow.activeElement !== pokerExitSelect) pokerExitSelect.value = String(Number(getSettings().pokerExitMin) || 0);
    pokerFfNote.hidden = !ffHintNeeded();
    if (drawer.hidden || currentTab !== 'targets') return;
    const now = Date.now();
    const rows = pokerState.exits || [];
    if (!rows.length) {
      pokerExitList.replaceChildren(h('li', { class: 'note' }, 'No qualifying poker exits yet. Barracuda watches this table while you play or spectate.'));
      return;
    }
    pokerExitList.replaceChildren(...rows.map((exit) => {
      const ago = Core.formatAgo(Math.max(0, Math.round((now - (exit.ts || now)) / 1000)));
      const bits = [(exit.name || 'Unknown') + (exit.userId ? ' [' + exit.userId + ']' : ''), Core.formatShort(exit.stack) + ' stack',
        'mug ' + Core.formatShort(exit.mugMin) + '–' + Core.formatShort(exit.mugMax), ago];
      const who = h('div', { class: 'who' }, bits.join(' · '));
      const badge = exit.userId ? statBadge(ffRecord(exit.userId), 'flag') : null;
      if (badge) who.append(' ', badge);
      const acts = [];
      if (exit.userId) {
        acts.push(h('a', { class: 'btn strong', href: Core.attackUrl(exit.userId), target: '_blank', rel: 'noopener noreferrer' }, 'Attack'));
        acts.push(h('a', { class: 'btn', href: Core.profileUrl(exit.userId), target: '_blank', rel: 'noopener noreferrer' }, 'Profile'));
      }
      return h('li', { class: 'target' }, who, h('div', { class: 'acts' }, acts));
    }));
  }

  const peopleState = { players: [] };

  function readPagePlayers() {
    if (!onPeoplePage) return [];
    const found = new Map();
    document.querySelectorAll('a[href*="profiles.php?XID="], a[href*="XID="]').forEach((a) => {
      if (a.closest && a.closest('#mugdesk-host')) return;
      const id = Core.parseTargetId(a.href);
      if (!id) return;
      const name = Core.cleanText(a.textContent, 40);
      if (!found.has(id) || (!found.get(id).name && name)) found.set(id, { id, name: name || ('Player ' + id) });
    });
    return [...found.values()];
  }

  function scanPeople() {
    if (!onPeoplePage || document.hidden) return;
    const skipFac = skipFactionId();
    const snaps = getSnaps();
    peopleState.players = readPagePlayers().filter((p) => {
      if (Core.isBlacklisted(getBlacklist(), p.id)) return false;
      const snap = snaps[p.id];
      if (snap && Core.isOwnFaction(snap.factionId, skipFac)) return false;
      return true;
    });
    queueFfLookup(peopleState.players.map((p) => p.id));
    renderPeople();
  }

  function renderPeople() {
    if (!peopleBox) return;
    peopleBox.hidden = !onPeoplePage;
    if (!onPeoplePage || drawer.hidden || currentTab !== 'targets') return;
    const ffCache = getFfCache();
    const watched = new Set(getTargets().map((t) => t.id));
    const rows = Core.sortPeopleByFf(peopleState.players, ffCache);
    peopleList.replaceChildren(...rows.map((p) => {
      const ff = ffCache[p.id];
      const bits = [p.name + ' [' + p.id + ']'];
      const who = h('div', { class: 'who' }, bits.join(' · '));
      const badge = statBadge(ff, 'flag');
      if (badge) who.append(' ', badge);
      return h('li', { class: 'target' },
        who,
        h('div', { class: 'acts' },
          h('a', { class: 'btn', href: Core.attackUrl(p.id) }, 'Attack'),
          h('button', {
            type: 'button', disabled: watched.has(p.id),
            onclick: () => {
              const result = addTarget(p.id, 'On this page', 'Other');
              say(result.message, !result.ok);
              renderPeople();
              renderTargets();
            },
          }, watched.has(p.id) ? 'Watching' : '+ Watch')));
    }));
    if (!rows.length) peopleList.replaceChildren(h('li', { class: 'note' }, 'No player links found on this page yet.'));
  }

  function updateRadarRow(r, c, now) {
    const snap = c.snap;
    const left = Core.secondsLeft(snap, now);
    setText(r.name, c.name);
    setText(r.sub, '[' + c.id + ']' + (c.level ? ' level ' + c.level : ''));
    setText(r.badge, c.tier + ' ' + c.score);
    r.badge.className = 'score ' + String(c.tier || 'LOW').toLowerCase();
    const payout = c.payout ? ' · ' + Core.formatMugRange(c.payout) : '';
    setText(r.summary, (c.summary || '') + payout);
    fillFlags(r.flags, c.id, snap, c, now);
    const free = !!snap && snap.state === 'Okay';
    r.state.className = 'state ' + (free ? 'free' : snap ? 'held' : '');
    if (!snap) {
      setText(r.label, radar.pending.includes(c.id) || radar.checkingIds.has(c.id) ? 'Checking...' : 'Not checked yet');
      setText(r.detail, Core.formatAgo(now - c.detectedAt));
    } else {
      const line = Core.statusLine(snap);
      const live = snap.state === 'Okay' ? ((snap.state + ' · ' + (snap.activity || 'Okay'))) : (left !== null ? line.label + ' ' + Core.formatCountdown(left) : line.label);
      setText(r.label, live);
      const bits = [];
      if (c.excluded && c.why) bits.push(c.why);
      bits.push(Core.formatAgo(now - c.detectedAt));
      if (snap.fetchedAt) bits.push('checked ' + Core.formatAgo(now - snap.fetchedAt));
      setText(r.detail, bits.join(', '));
    }
    r.attack.classList.toggle('strong', free || (left !== null && left <= Core.RADAR.hospitalWatchSec && snap && snap.state === 'Hospital'));
    const watching = getTargets().some((t) => t.id === c.id);
    r.watch.disabled = watching;
    setText(r.watch, watching ? 'Watching' : '+ Watch');
  }

  function updateRow(r, t, snap) {
    const now = tornNow();
    const left = Core.secondsLeft(snap, now);
    const free = !!snap && snap.state === 'Okay';
    setText(r.name, snap ? snap.name : 'Player ' + t.id);
    setText(r.sub, '[' + t.id + ']' + (snap && snap.level ? ' level ' + snap.level : ''));
    setText(r.clock, left === null ? '' : Core.formatCountdown(left));
    r.clock.classList.toggle('closing', left !== null && left <= Core.LIMITS.exitWarnSec);
    r.state.className = 'state ' + (free ? 'free' : snap ? 'held' : '');
    if (t.invalid) {
      setText(r.label, 'No player has this ID.');
      setText(r.detail, 'Remove it and check the number.');
    } else if (!snap) {
      setText(r.label, checking.has(t.id) ? 'Checking...' : 'Not checked yet');
      setText(r.detail, '');
    } else {
      const line = Core.statusLine(snap);
      setText(r.label, left === 0 ? 'Timer ended' : line.label);
      const parts = [];
      if (left > 0) parts.push('until ' + new Date((snap.until - clockOffset()) * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
      else if (left === 0) parts.push('check again to confirm');
      else if (line.about) parts.push(line.about);
      // "In a Swiss hospital" is out of reach, so say so even while the timer runs.
      if (left > 0 && snap.state === 'Hospital' && /^in an? /i.test(snap.description)) parts.push('abroad');
      const seen = snap.lastActionAt && snap.activity !== 'Online' ? Core.formatAgo(now - snap.lastActionAt) : '';
      if (free) parts.push(seen && 'active ' + seen);
      else parts.push(snap.activity && snap.activity.toLowerCase() + (seen && ' ' + seen.replace(' ago', '')));
      parts.push('checked ' + Core.formatAgo(now - snap.fetchedAt));
      setText(r.detail, parts.filter(Boolean).join(', '));
    }
    setText(r.memo, t.note ? t.source + ': ' + t.note : t.source === 'Other' ? '' : t.source);
    fillFlags(r.flags, t.id, snap, null, now);
    r.attack.classList.toggle('strong', free || (left !== null && left <= Core.LIMITS.exitWarnSec && snap && snap.state === 'Hospital'));
  }

  function renderPill() {
    const now = tornNow();
    const snaps = getSnaps();
    const next = getTargets()
      .map((t) => (snaps[t.id] && snaps[t.id].state === 'Hospital' ? Core.secondsLeft(snaps[t.id], now) : null))
      .filter((s) => s > 0).sort((a, b) => a - b)[0];
    setText(pill, next === undefined ? 'Barracuda' : Core.formatCountdown(next));
    pill.setAttribute('aria-label', next === undefined
      ? (apiKey() ? 'Open Barracuda' : 'Open Barracuda. Set Torn API Key')
      : 'Open Barracuda. Next hospital release in ' + Core.formatCountdown(next));
    pill.classList.toggle('alerting', alertCount > 0);
    pill.classList.toggle('closing', next !== undefined && next <= Core.LIMITS.exitWarnSec);
  }

  // ---- log tab --------------------------------------------------------
  const logTarget = h('input', { type: 'text', autocomplete: 'off', placeholder: 'Name or ID' });
  const logAmount = h('input', { type: 'text', autocomplete: 'off', autocapitalize: 'off', placeholder: '1,250,000' });
  const logEnergy = h('input', { type: 'number', inputmode: 'numeric', min: 0, max: 1000, step: 1, value: Core.MUG.energy });
  const logSource = sourceSelect();
  const totals = h('div');
  const pnlStrip = h('div', { class: 'pnl' });
  const logDays = h('div');
  const syncMugsButton = h('button', { type: 'button', onclick: () => { retryNow(); syncMyMugs(); } }, 'Add my recent mugs');
  let logShown = 40;
  let logDay = 0;
  panes.log = h('div', null,
    h('div', { class: 'card' }, pnlStrip, h('div', { class: 'bar' }, syncMugsButton)),
    h('form', {
      class: 'grid card',
      onsubmit: (e) => {
        e.preventDefault();
        const made = Core.makeLogEntry({ target: logTarget.value, amount: logAmount.value, energy: logEnergy.value, source: logSource.value },
          Math.floor(tornNow()), Date.now().toString(36) + Math.random().toString(36).slice(2, 7));
        if (made.error) { say(made.error, true); return; }
        const log = getLog();
        if (log.length >= Core.LIMITS.maxLog) { say('The log is full at ' + Core.LIMITS.maxLog + ' mugs. Delete some old ones first.', true); return; }
        if (!store.set('log', [made.entry].concat(log))) { say('This device would not save the mug. Its storage may be full.', true); return; }
        if (made.entry.targetId) markMugged(made.entry.targetId, made.entry.at);
        logTarget.value = ''; logAmount.value = '';
        say('Logged ' + Core.formatMoney(made.entry.amount) + '.');
        renderLog();
        renderTargets();
        renderRadar();
      },
    },
    h('label', { class: 'field' }, 'Target', logTarget),
    h('label', { class: 'field' }, 'Amount mugged', logAmount),
    h('label', { class: 'field' }, 'Energy spent', logEnergy),
    h('label', { class: 'field' }, 'Found through', logSource),
    h('button', { type: 'submit', class: 'strong wide' }, 'Log mug')),
    totals, logDays);

  function startLog(id) {
    const t = getTargets().find((x) => x.id === id);
    const snap = getSnaps()[id];
    logTarget.value = (snap ? snap.name : 'Player ' + id) + ' [' + id + ']';
    if (t) logSource.value = t.source;
    showTab('log');
    logAmount.focus();
  }

  function recordMug(input) {
    const at = Math.floor(Number(input.at) || tornNow());
    const amount = input.amount == null || input.amount === '' ? 0 : input.amount;
    const made = Core.makeLogEntry({
      target: input.targetId ? ((input.name || 'Player') + ' [' + input.targetId + ']') : (input.name || input.target || ''),
      amount, energy: input.energy != null ? input.energy : Core.MUG.energy, source: input.source || 'Other',
      attackId: input.attackId,
    }, at, Date.now().toString(36) + Math.random().toString(36).slice(2, 7));
    if (made.error) return { ok: false, message: made.error };
    const log = getLog();
    if (Core.mugAlreadyLogged(log, { attackId: input.attackId, targetId: made.entry.targetId, amount: made.entry.amount, at })) {
      if (made.entry.targetId && at && tornNow() - at <= Core.PROT_SEC) markMugged(made.entry.targetId, at);
      return { ok: true, duplicate: true, entry: made.entry };
    }
    if (log.length >= Core.LIMITS.maxLog) return { ok: false, message: 'The log is full at ' + Core.LIMITS.maxLog + ' mugs. Delete some old ones first.' };
    if (!store.set('log', [made.entry].concat(log))) return { ok: false, message: 'This device would not save the mug. Its storage may be full.' };
    if (made.entry.targetId) markMugged(made.entry.targetId, made.entry.at);
    return { ok: true, duplicate: false, entry: made.entry };
  }

  async function syncMyMugs() {
    if (!apiKey()) { say('Save a Limited Access API key in Settings first.', true); return; }
    say('Reading your recent outgoing mugs...');
    try {
      const data = await callTorn('/user/attacks?filters=outgoing&limit=50', {
        soft: true,
        softMessage: 'Adding recent mugs needs a Limited Access API key that can read attacks.',
      });
      let myId = '';
      try {
        const me = await callTorn('/user/profile?striptags=true', { soft: true });
        myId = me && me.profile && me.profile.id ? String(me.profile.id) : '';
      } catch (e) { /* outgoing filter is enough */ }
      const mugs = Core.outgoingMugs(data, myId);
      if (!mugs.length) { say('No recent outgoing mugs found.'); return; }
      let added = 0;
      let skipped = 0;
      const now = tornNow();
      mugs.forEach((m) => {
        const result = recordMug({
          targetId: m.targetId, name: m.name, amount: m.amount == null ? 0 : m.amount,
          at: m.at || now, attackId: m.attackId, source: 'Other',
        });
        if (result.ok && !result.duplicate) added++;
        else skipped++;
        if (m.targetId && m.at && now - m.at <= Core.PROT_SEC) markMugged(m.targetId, m.at);
      });
      say(added
        ? 'Added ' + added + ' mug' + (added === 1 ? '' : 's') + ' to the log.'
          + (skipped ? ' ' + skipped + ' already logged.' : '')
        : 'Those mugs are already in the log.');
      renderLog();
      renderTargets();
      renderRadar();
    } catch (e) {
      say(e instanceof ApiProblem ? e.message : 'Could not add recent mugs.', true);
    }
  }

  function renderLog() {
    const log = getLog();
    const now = tornNow();
    const s = Core.summarize(log, now);
    const a = Core.logAnalytics(log);
    logDay = Core.dayStart(now);
    const cell = (label, value) => h('div', null, h('small', null, label), h('strong', null, value));
    pnlStrip.replaceChildren(
      cell('Total mugs', String(a.totalMugs)),
      cell('Total cash', Core.formatMoney(a.totalCash)),
      cell('Average mug', Core.formatMoney(a.averageMug)),
      cell('Biggest mug', Core.formatMoney(a.biggestMug)),
      cell('Est. $ / energy', a.perEnergy === null ? '-' : Core.formatShort(a.perEnergy)),
      cell('Top targets', a.topTargets.length
        ? a.topTargets.map((t) => (t.name || 'Unknown') + ' ' + Core.formatShort(t.amount)).join(', ')
        : '-'));
    const line = (label, t) => h('tr', null, h('td', null, label), h('td', null, String(t.count)),
      h('td', null, Core.formatShort(t.amount)), h('td', null, t.perEnergy === null ? '-' : Core.formatShort(t.perEnergy)));
    totals.replaceChildren(h('table', null,
      h('thead', null, h('tr', null, h('th', null, 'Torn time'), h('th', null, 'Mugs'), h('th', null, 'Total'), h('th', null, '$ per energy'))),
      h('tbody', null, line('Today', s.today), line('This week', s.week), s.bySource.map((x) => line('Week, ' + x.source, x)))));
    let budget = logShown;
    const parts = [];
    for (const d of Core.groupByDay(log)) {
      if (budget <= 0) break;
      const name = new Date(d.day * 1000).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
      parts.push(h('h3', null, name, h('span', null, Core.formatMoney(d.total.amount))));
      d.entries.slice(0, budget).forEach((e) => parts.push(h('div', { class: 'mug' },
        h('div', null, Core.formatMoney(e.amount) + ' from ',
          e.targetId ? h('a', { href: Core.profileUrl(e.targetId) }, String(e.name)) : String(e.name),
          h('small', null, e.source + ', ' + e.energy + ' energy' + (e.energy ? ', ' + Core.formatShort(e.amount / e.energy) + ' each' : ''))),
        h('button', { type: 'button', class: 'plain', onclick: () => deleteLog(e) }, 'Delete'))));
      budget -= d.entries.length;
    }
    if (!log.length) parts.push(h('p', { class: 'note' }, 'No mugs logged yet. After a mug, enter what you took. Log a failed attempt as 0 so dollars per energy stay honest.'));
    if (log.length > logShown) parts.push(h('button', { type: 'button', onclick: () => { logShown += 40; renderLog(); } }, 'Show older mugs'));
    logDays.replaceChildren(...parts);
  }

  function deleteLog(entry) {
    store.set('log', getLog().filter((e) => e.uid !== entry.uid));
    renderLog();
    say('Deleted the ' + Core.formatMoney(entry.amount) + ' mug.', false, () => {
      if (!getLog().some((e) => e.uid === entry.uid)) store.set('log', getLog().concat(entry).sort((a, b) => b.at - a.at));
      renderLog();
    });
  }

  // ---- settings tab ---------------------------------------------------
  const keyInput = h('input', { type: 'password', autocomplete: 'off', placeholder: '16-character Limited Access key', maxlength: 32 });
  const keyState = h('p', { class: 'note', role: 'status' });
  const forgetKey = h('button', { type: 'button', onclick: () => { store.del('key'); store.del('keyAccess'); store.del('pause'); store.del('barracudaSessionToken'); store.del('barracudaLicense'); say('Key removed from this device.'); renderSettings(); renderLicenseUi(); renderKeyBanner(); } }, 'Clear');
  const settingsHideClothing = h('input', { type: 'checkbox', onchange: () => {
    setSetting('hideClothing', settingsHideClothing.checked, settingsHideClothing.checked ? 'Clothing Store workers are hidden on Radar.' : 'Clothing Store workers stay visible with a warning.');
    renderSettings(); renderRadar();
  } });
  const stakeOptionNodes = () => Core.STAKE_OPTIONS.map((n) => h('option', { value: n }, n ? Core.formatShort(n) : 'Off'));
  const settingsRrAutoWatch = h('select', {
    onchange: () => {
      const v = Number(settingsRrAutoWatch.value) || 0;
      setSetting('rrAutoWatchMin', v, v ? 'Auto-watching RR games of ' + Core.formatShort(v) + ' and up.' : 'RR auto-watch is off.');
      renderSettings();
      if (onRrPage) scanRr();
    },
  }, stakeOptionNodes());
  const settingsPokerExit = h('select', {
    onchange: () => {
      const v = Number(settingsPokerExit.value) || 0;
      setSetting('pokerExitMin', v, v ? 'Poker exit alerts start at ' + Core.formatShort(v) + '.' : 'Poker exit alerts are off.');
      renderSettings();
      renderPokerExits();
    },
  }, stakeOptionNodes());
  const settingsRrVibrate = h('input', { type: 'checkbox', onchange: () => {
    setSetting('rrVibrate', settingsRrVibrate.checked, settingsRrVibrate.checked ? 'Mug banners will vibrate when this device allows it.' : 'Mug banners stay silent.');
    renderSettings();
  } });
  const settingsMaxFF = h('input', {
    type: 'number', inputmode: 'decimal', min: 0, max: 10, step: 0.1,
    onchange: () => {
      const v = Core.clamp(settingsMaxFF.value, 0, 10, 0);
      setSetting('maxFF', v, v ? 'Radar ignores Fair Fight above ' + v + '.' : 'Radar has no Fair Fight cap.');
      settingsMaxFF.value = String(v);
      renderRadar();
    },
  });
  const settingsSkipFaction = h('input', {
    type: 'text', inputmode: 'numeric', autocomplete: 'off', placeholder: '14821, or blank to turn off',
    onchange: () => {
      const raw = settingsSkipFaction.value.trim();
      const v = raw ? Core.parseSkipFaction(raw) : '';
      if (raw && !v) { say('Enter a faction ID, or leave it blank to turn this off.', true); return; }
      setSetting('skipFactionId', v, v ? 'Radar skips faction ' + v + '.' : 'Radar no longer skips a faction.');
      settingsSkipFaction.value = v;
      renderRadar();
      renderPeople();
    },
  });
  const clearRejectsButton = h('button', {
    type: 'button',
    onclick: () => {
      clearBlacklistAndRejects();
      say('Cleared ignored players and Radar skips.');
      renderSettings();
      renderRadar();
      renderPeople();
    },
  }, 'Clear ignored players');
  const checkSetting = (name, label, after) => {
    const box = h('input', { type: 'checkbox', onchange: () => { setSetting(name, box.checked); renderSettings(); if (after) after(); } });
    return { box, node: h('label', { class: 'check' }, box, label), name };
  };
  const checks = [
    checkSetting('sound', 'Sound and vibration', () => unlockAudio()),
    checkSetting('activityAlerts', 'Status change alerts'),
    checkSetting('market', 'Highlight valuable Item Market listings', () => refreshMarket()),
    checkSetting('watchAll', 'Show Watch seller on every listing', () => refreshMarket()),
    checkSetting('usePdaKey', 'Use the Limited Access key already in Torn PDA when none is saved here', () => { renderSettings(); enforceSavedKeyAccess(); }),
  ];
  const [soundCheck, activityCheck, marketCheck, watchAllCheck, pdaCheck] = checks;
  const thresholdInput = h('input', {
    type: 'text', autocomplete: 'off', autocapitalize: 'off',
    onchange: () => {
      const v = Core.parseMoney(thresholdInput.value);
      if (!v) { say('Enter the highlight amount like 50m or 50,000,000.', true); return; }
      setSetting('threshold', v, 'Highlighting listings worth ' + Core.formatMoney(v) + ' or more.');
      thresholdInput.value = Core.formatMoney(getSettings().threshold);
      refreshMarket();
    },
  });
  const marketState = h('p', { class: 'note' });
  const workerFeedOn = h('input', { type: 'checkbox', onchange: () => {
    setSetting('useWorkerFeed', workerFeedOn.checked, workerFeedOn.checked ? '24/7 Radar feed is on while Torn is open.' : '24/7 Radar feed is off.');
    if (workerFeedOn.checked) pollWorkerFeed(true);
    renderSettings();
  } });
  const workerFeedState = h('p', { class: 'feed-status', role: 'status' });
  const term = (a, b) => h('tr', null, h('th', null, a), h('td', null, b));
  let keyCheckBusy = false;
  async function confirmLimitedKey(key) {
    const data = await callTorn('/key/info', {
      key,
      soft: true,
      ignorePause: true,
      softMessage: 'Could not check this API key.',
    });
    return Core.keyAccessDecision(data);
  }
  async function enforceSavedKeyAccess() {
    const key = apiKey();
    if (!key) return { ok: false, error: 'no_key' };
    try {
      const decision = await confirmLimitedKey(key);
      if (decision.retry) return decision;
      rememberKeyAccess(key, decision);
      if (!decision.ok) {
        store.keep('pause', { stopped: true, message: decision.message });
        if (!drawer.hidden && currentTab === 'settings') renderSettings();
        return decision;
      }
      return decision;
    } catch (e) {
      return {
        ok: false,
        retry: true,
        message: 'Could not reach Torn to check this API key. Your saved key was left as it was.',
      };
    }
  }
  const keyForm = h('form', {
    class: 'grid',
    onsubmit: (e) => {
      e.preventDefault();
      const key = keyInput.value.trim();
      if (!/^[A-Za-z0-9]{16}$/.test(key)) { say('A Torn API key is 16 letters and numbers.', true); return; }
      if (keyCheckBusy) return;
      keyCheckBusy = true;
      say('Checking that this is a Limited Access key...');
      confirmLimitedKey(key).then((decision) => {
        if (!decision.ok) { say(decision.message, true); return; }
        keyInput.value = '';
        store.del('pause');
        if (!store.set('key', key)) { say('This device would not save the key. Its storage may be full.', true); return; }
        rememberKeyAccess(key, decision);
        say(decision.message);
        syncClock(true).catch(() => {});
        refreshBarracudaBalance();
        renderSettings();
        renderKeyBanner();
      }, () => {
        say('Could not reach Torn to check this key. Your saved key was left as it was.', true);
      }).finally(() => { keyCheckBusy = false; });
    },
  },
  h('label', { class: 'field wide' }, 'Your Limited Access Torn API key', keyInput),
  h('p', { class: 'note wide' }, 'Barracuda needs a Limited Access key. ',
    h('a', { href: Core.LIMITED_KEY_CREATE_URL }, 'Create a Limited Access key'), '.'),
  h('button', { type: 'submit', class: 'strong' }, 'Save'), forgetKey);
  panes.settings = h('div', null,
    h('div', { class: 'card stack' },
      h('h3', null, 'API key'),
      h('p', { class: 'note' }, 'A Limited Access Torn API key is required.'),
      keyForm, keyState, pdaKeyReady ? pdaCheck.node : null,
      h('div', { class: 'acts' },
        h('button', { type: 'button', onclick: () => { retryNow(); importMuggers(); } }, 'Import people who mugged you'),
        h('button', { type: 'button', onclick: () => { retryNow(); syncMyMugs(); } }, 'Add my recent mugs'))),
    settingsBalance,
    h('div', { class: 'card stack' },
      h('h3', null, '24/7 Radar Feed'),
      h('label', { class: 'check' }, workerFeedOn, 'On while Torn is open'),
      workerFeedState),
    h('div', { class: 'card stack' },
      h('h3', null, 'Alerts'),
      soundCheck.node, activityCheck.node,
      h('label', { class: 'check' }, settingsRrVibrate, 'Vibrate on mug banners'),
      h('button', {
        type: 'button',
        onclick: () => {
          if (!getSettings().sound) { say('Sound is off. Turn on Sound and vibration first.'); return; }
          unlockAudio();
          setTimeout(() => say(chime() ? 'Playing the alert sound.' : 'This browser is blocking sound. On-screen alerts still work.'), 150);
        },
      }, 'Test sound'),
      h('p', { class: 'note' }, 'Sound works after you tap the page once. After opening a new Torn page, tap anywhere to turn sound back on.')),
    h('div', { class: 'card stack' },
      h('h3', null, 'Watching'),
      h('label', { class: 'check' }, settingsHideClothing, 'Hide Clothing Store workers'),
      h('label', { class: 'field' }, 'Auto-watch RR games of at least', settingsRrAutoWatch),
      h('label', { class: 'field' }, 'Alert poker exits of at least', settingsPokerExit),
      h('label', { class: 'field' }, 'Highest Fair Fight (0 = off)', settingsMaxFF)),
    h('div', { class: 'card stack' },
      h('h3', null, 'Item Market'), marketCheck.node, watchAllCheck.node,
      h('label', { class: 'field' }, 'Highlight listings worth at least', thresholdInput),
      marketState),
    h('div', { class: 'card stack' },
      h('h3', null, 'Radar filters'),
      h('label', { class: 'field' }, 'Skip faction ID (blank = off)', settingsSkipFaction),
      clearRejectsButton,
      licenseNote,
      h('table', { class: 'terms' }, h('tbody', null,
        term('Data storage', 'Only on this device, until you delete it'),
        term('Data sharing', 'Ignored players and mug IDs are sent to Barracuda Radar after your Torn ID is confirmed'),
        term('Purpose of use', 'Status and hospital timers of players you add, plus Radar sale and trader alerts'),
        term('Key storage and sharing', 'Stored on this device, sent to api.torn.com, and sent once to confirm your Torn ID. The key is discarded immediately after that check'),
        term('Key access level', 'Limited Access is required for Barracuda'))),
      h('p', { class: 'note' }, 'Barracuda ' + Core.VERSION + '. Uses up to ' + Core.LIMITS.callsPerMinute + ' of your 100 API calls per minute on each device. Other scripts on your account count toward the same 100. Radar reads Weav3r without a key and Torn Exchange with your key. Battle-stat estimates come from the 24/7 Radar feed.'),
      bugReporter.makeButton()));

  function feedStatusText() {
    const s = getSettings();
    if (s.useWorkerFeed === false) return 'Radar feed is off.';
    if (radar.workerBusy) return 'Updating…';
    if (radar.workerNote) return radar.workerNote;
    if (!radar.lastWorkerSync) return 'Waiting for the first update.';
    const ago = Core.formatAgo(Math.max(0, tornNow() - radar.lastWorkerSync));
    const n = Number(radar.workerAlertCount) || 0;
    return 'Connected · updated ' + ago + ' · ' + n + ' alert' + (n === 1 ? '' : 's');
  }

  function renderSettings() {
    const s = getSettings();
    checks.forEach((c) => { c.box.checked = !!s[c.name]; });
    if (shadow.activeElement !== thresholdInput) thresholdInput.value = Core.formatMoney(s.threshold);
    settingsHideClothing.checked = s.hideClothing !== false;
    settingsRrVibrate.checked = s.rrVibrate !== false;
    if (shadow.activeElement !== settingsRrAutoWatch) settingsRrAutoWatch.value = String(Number(s.rrAutoWatchMin) || 0);
    if (shadow.activeElement !== settingsPokerExit) settingsPokerExit.value = String(Number(s.pokerExitMin) || 0);
    if (shadow.activeElement !== settingsMaxFF) settingsMaxFF.value = String(Core.clamp(s.maxFF, 0, 10, 0));
    if (shadow.activeElement !== settingsSkipFaction) settingsSkipFaction.value = skipFactionId();
    workerFeedOn.checked = s.useWorkerFeed !== false;
    setText(workerFeedState, feedStatusText());
    renderLicenseUi();
    clearRejectsButton.disabled = !getBlacklist().length && !Object.keys(getRejects()).length;
    const own = !!store.get('key', '');
    forgetKey.disabled = !own;
    const pause = getPause();
    setText(keyState, !apiKey() ? 'No key saved yet. Create a Limited Access key in Torn, then paste it here.'
      : keyAccessBlocked() || pause.stopped ? (pause.message || Core.LIMITED_KEY_MESSAGE)
        : own ? 'A Limited Access key is saved on this device.' : 'Using the Limited Access key from Torn PDA.');
    setText(marketState, marketReport());
    renderKeyBanner();
  }

  function renderKeyBanner() {
    const ready = !!apiKey();
    keyBanner.hidden = ready;
    setText(keyHeadBtn, ready ? 'API Key · On' : 'API Key');
    keyHeadBtn.setAttribute('aria-label', ready ? 'Torn API Key is active' : 'Set Torn API Key');
  }
  function openApiKeySetup() {
    if (drawer.hidden) toggleDrawer(true);
    showTab('settings');
    renderSettings();
    try { keyInput.focus({ preventScroll: true }); } catch (e) { try { keyInput.focus(); } catch (err) { /* ignore */ } }
  }
  if (typeof GM_registerMenuCommand === 'function') {
    try { GM_registerMenuCommand('Set Torn API Key', () => openApiKeySetup()); } catch (e) { /* Torn PDA may omit menu commands */ }
    try { GM_registerMenuCommand('Barracuda: Report a bug', () => bugReporter.openReport()); } catch (e) { /* ignore */ }
  }

  // A key problem stays until you save a key or ask for a check yourself; other pauses run out alone.
  function retryNow() {
    if (getPause().stopped) store.del('pause');
    if (keyAccessBlocked()) store.keep('pause', { stopped: true, message: Core.LIMITED_KEY_MESSAGE });
  }

  // =====================================================================
  // ITEM MARKET: marks up listings on the page you are viewing. No requests, no alerts.
  // =====================================================================
  // Torn's class names end in a build hash (sellerRow___AI0m6), so only the readable part is matched.
  const ROWS = 'li[class*="rowWrapper"], [class*="sellerRow"]';
  const SELLER_LINK = 'a[href*="profiles.php?XID="]';
  const market = { rows: 0, high: 0, hidden: 0, tight: 0 };
  const noRoom = new WeakSet(); // rows too tight to hold the button
  let observer = null;
  let marketTimer = 0;

  const MARKET_CSS = `
  .mugdesk-strip { display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%; flex: 0 0 100%; grid-column: 1 / -1; box-sizing: border-box;
    padding: 2px 8px; font: 13px/1.3 system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif; color: #b3c2cb; background: #22303b; }
  .mugdesk-strip.mugdesk-high { color: #2b2005; background: #e9b949; font-weight: 650; }
  .mugdesk-strip button { font: inherit; min-height: 36px; padding: 0 10px; margin: 0 0 0 6px; border: 1px solid currentColor; border-radius: 6px;
    background: transparent; color: inherit; cursor: pointer; touch-action: manipulation; white-space: nowrap; }
  .mugdesk-strip span { flex: 1 1 auto; min-width: 0; }
  .mugdesk-strip button:disabled { opacity: .7; cursor: default; }
  .mugdesk-strip button:focus-visible { outline: 2px solid #f0f4f5; outline-offset: 1px; }
  [data-mugdesk-high] { outline: 2px solid #e9b949 !important; outline-offset: -2px; }`;
  const RR_CSS = `
  .mugdesk-rr-watch, .mugdesk-rr-attack { font: 13px/1.3 system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif; min-height: 44px;
    padding: 0 10px; margin: 4px 8px; border: 1px solid #e9b949; border-radius: 6px; background: #22303b; color: #e9b949;
    cursor: pointer; touch-action: manipulation; display: inline-flex; align-items: center; text-decoration: none; }
  .mugdesk-rr-watch:disabled { opacity: .7; cursor: default; }
  .mugdesk-rr-attack { border-color: #f08d94; background: #7f1d1d; color: #fff; font-weight: 800; }
  .mugdesk-rr-stat { font: 12px/1.3 system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif; font-weight: 800;
    display: inline-flex; align-items: center; min-height: 28px; padding: 0 8px; margin: 4px 6px; border-radius: 999px;
    background: #1f2933; color: #fff7ed; letter-spacing: .02em; }
  .mugdesk-rr-stat.safe { background: #14532d; color: #bbf7d0; }
  .mugdesk-rr-stat.mid { background: #78350f; color: #fde68a; }
  .mugdesk-rr-stat.hot { background: #7f1d1d; color: #fecaca; }
  .mugdesk-stat-pill { display: inline-flex; align-items: center; margin: 6px 0 0; padding: 2px 8px; border-radius: 999px;
    font-size: 13px; font-weight: 800; letter-spacing: .02em; background: #1f2933; color: #fff7ed; }
  .mugdesk-stat-pill.safe { background: #14532d; color: #bbf7d0; }
  .mugdesk-stat-pill.mid { background: #78350f; color: #fde68a; }
  .mugdesk-stat-pill.hot { background: #7f1d1d; color: #fecaca; }
  .mugdesk-rr-banner-stack { position: fixed; top: 8px; left: 8px; right: 8px; z-index: 2147483646; display: flex; flex-direction: column; gap: 8px;
    pointer-events: none; font: 15px/1.35 system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif; }
  .mugdesk-rr-banner { pointer-events: auto; display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: space-between;
    padding: 12px; border-radius: 12px; background: #3b0d0d; color: #fff7ed; border: 2px solid #f59e0b; box-shadow: 0 10px 28px rgba(0,0,0,.45); }
  .mugdesk-rr-banner-copy { flex: 1 1 220px; min-width: 0; }
  .mugdesk-rr-banner-copy b { display: block; font-size: 15px; }
  .mugdesk-rr-banner-ago { color: #fdba74; font-size: 13px; }
  .mugdesk-rr-banner-acts { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .mugdesk-rr-banner-attack { min-height: 44px; min-width: 96px; padding: 0 16px; border-radius: 8px; background: #dc2626; color: #fff;
    font-weight: 800; text-decoration: none; display: inline-flex; align-items: center; justify-content: center; }
  .mugdesk-rr-banner-profile, .mugdesk-rr-banner-dismiss { min-height: 44px; min-width: 44px; padding: 0 12px; border-radius: 8px;
    border: 1px solid #f59e0b; background: #3f2e10; color: #fde68a; text-decoration: none; display: inline-flex; align-items: center;
    justify-content: center; cursor: pointer; font: inherit; }
  .mugdesk-rr-banner-dismiss { background: transparent; color: #fff7ed; font-size: 22px; }`;

  // Text with a space between separate pieces, so "$950" beside "120" is never read as 950120.
  function spacedText(node) {
    const parts = [];
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) parts.push(walker.currentNode.data);
    return parts.join(' ');
  }

  function readListing(row) {
    const outside = (node) => !node.closest('.mugdesk-strip');
    // Torn's own price comes first in its cell. Other scripts may add their figures after it.
    const priceNode = [...row.querySelectorAll('[class*="price"]')]
      .find((n) => outside(n) && !n.querySelector('[class*="available"]') && Core.firstPrice(spacedText(n)) !== null);
    let unit = priceNode ? Core.firstPrice(spacedText(priceNode)) : null;
    if (unit === null) {
      const leaf = [...row.querySelectorAll('*')].find((n) => !n.children.length && outside(n) && Core.firstPrice(n.textContent) !== null);
      unit = leaf ? Core.firstPrice(leaf.textContent) : null;
    }
    if (unit === null) return null;
    const amountNode = [...row.querySelectorAll('[class*="available"]')].find((n) => outside(n) && Core.firstCount(n.textContent) !== null);
    const qty = amountNode ? Math.max(1, Core.firstCount(amountNode.textContent)) : 1;
    const link = row.querySelector(SELLER_LINK);
    return { unit, qty, total: unit * qty, sellerId: link ? Core.parseTargetId(link.href) : null };
  }

  function findRows() {
    const out = new Set();
    document.querySelectorAll(ROWS).forEach((n) => out.add(n.closest('li[class*="rowWrapper"]') || n));
    // If Torn renames those classes, fall back to any list row that has both a seller link and a price.
    if (!out.size) {
      document.querySelectorAll('#item-market-root ' + SELLER_LINK + ', #mainContainer li ' + SELLER_LINK).forEach((a) => {
        const li = a.closest('li');
        if (li && Core.firstPrice(li.textContent) !== null) out.add(li);
      });
    }
    return [...out].filter((n) => { // the outermost match only, so a listing never gets two buttons
      for (let up = n.parentElement; up; up = up.parentElement) if (out.has(up)) return false;
      return true;
    });
  }

  function clearMarket() {
    document.querySelectorAll('.mugdesk-strip').forEach((n) => n.remove());
    document.querySelectorAll('[data-mugdesk-high]').forEach((n) => n.removeAttribute('data-mugdesk-high'));
    Object.assign(market, { rows: 0, high: 0, hidden: 0, tight: 0 });
  }

  function markUpMarket() {
    const s = getSettings();
    const ownListings = /(addListing|viewListing)/i.test(window.location.hash);
    if (!s.market || ownListings) { clearMarket(); return; }
    const watched = new Set(getTargets().map((t) => t.id));
    Object.assign(market, { rows: 0, high: 0, hidden: 0, tight: 0 });
    const added = [];
    findRows().forEach((row) => {
      const listing = readListing(row);
      let strip = [...row.children].find((n) => n.classList.contains('mugdesk-strip'));
      const high = !!listing && listing.total >= s.threshold;
      if (listing) {
        market.rows++;
        if (high) market.high++;
        if (!listing.sellerId) market.hidden++;
        if (noRoom.has(row)) market.tight++;
      }
      if (row.hasAttribute('data-mugdesk-high') !== high) row.toggleAttribute('data-mugdesk-high', high);
      if (!listing || noRoom.has(row)) { if (strip) strip.remove(); return; }
      if (!strip) {
        strip = h('div', { class: 'mugdesk-strip' }, h('span'),
          h('button', { type: 'button', class: 'mugdesk-watch', onclick: (e) => { e.preventDefault(); e.stopPropagation(); watchSeller(row); } }));
        row.append(strip);
        added.push([row, strip]);
      }
      strip.classList.toggle('mugdesk-high', high);
      const settingsNow = getSettings();
      const math = listing ? Core.buyMugMath({
        unitPrice: listing.unit, qty: listing.qty, marketPrice: listing.unit,
        merits: settingsNow.merits, plunder: settingsNow.plunder, clothing: false,
      }) : null;
      const text = listing
        ? (high ? Core.formatShort(listing.total) + (listing.qty > 1 ? ' for ' + listing.qty.toLocaleString('en-US') : '') : '')
          + (math ? (high ? ' · ' : '') + 'net ' + Core.formatShort(math.netUnitLikely) + '/ea after mug' : '')
          + (listing.sellerId || !high ? '' : ', anonymous seller')
        : '';
      setText(strip.firstElementChild, text);
      const button = strip.querySelector('.mugdesk-watch') || strip.lastElementChild;
      const isWatched = watched.has(listing.sellerId);
      button.style.display = listing.sellerId ? '' : 'none';
      button.disabled = isWatched;
      setText(button, isWatched ? 'Watching' : 'Watch seller');
    });
    // A strip that sticks out of its row could sit on the next listing's Buy button. Keep the outline only.
    added.filter(([row, strip]) => {
      const a = row.getBoundingClientRect(), b = strip.getBoundingClientRect();
      return b.bottom > a.bottom + 2 || b.right > a.right + 2;
    }).forEach(([row, strip]) => { noRoom.add(row); market.tight++; strip.remove(); });
    // Item tiles show one price and no seller, so they only get an outline.
    document.querySelectorAll('[class*="itemTile"]').forEach((tile) => {
      const node = [...tile.querySelectorAll('[class*="price"]')].find((n) => Core.firstPrice(spacedText(n)) !== null);
      const high = !!node && Core.firstPrice(spacedText(node)) >= s.threshold;
      if (tile.hasAttribute('data-mugdesk-high') !== high) tile.toggleAttribute('data-mugdesk-high', high);
    });
  }

  // Torn reuses rows as listings change, so the seller is read again at the moment you tap.
  function watchSeller(row) {
    const listing = readListing(row);
    if (!listing || !listing.sellerId) return;
    const image = row.querySelector('img[src*="/images/items/"][alt]');
    const item = Core.cleanText(image ? image.alt : '', 40) || Core.itemNameFromHash(window.location.hash);
    const note = 'Selling ' + (listing.qty > 1 ? listing.qty.toLocaleString('en-US') + ' ' : '') + (item || 'items') + ', ' + Core.formatShort(listing.total);
    const result = addTarget(listing.sellerId, note, 'Item Market');
    if (!result.ok) { showNote('market', result.message); showAlerts(); }
    refreshMarket();
    renderPill();
  }

  const attackWatch = { observer: null, timer: 0, lastKey: '' };

  function captureAttackMug() {
    if (!onAttackPage || document.hidden) return;
    const nodes = document.querySelectorAll('[class*="result"], [class*="message"], [class*="outcome"], #attack-log, .attacking');
    let parsed = null;
    for (let i = 0; i < nodes.length && !parsed; i++) {
      if (nodes[i].closest && nodes[i].closest('#mugdesk-host')) continue;
      parsed = Core.parseMugMessage(nodes[i].textContent);
    }
    if (!parsed) parsed = Core.parseMugMessage(document.body ? document.body.textContent : '');
    if (!parsed) return;
    const targetId = Core.parseTargetId(window.location.href) || parsed.targetId;
    if (!targetId) return;
    const key = targetId + ':' + parsed.amount;
    if (attackWatch.lastKey === key) return;
    const result = recordMug({
      targetId, name: parsed.name, amount: parsed.amount, at: Math.floor(tornNow()), source: 'Other',
    });
    if (!result.ok) return;
    attackWatch.lastKey = key;
    markMugged(targetId, tornNow());
    postWorkerSync({ muggedId: targetId, muggedAt: Math.floor(tornNow()) });
    if (!result.duplicate) say('Logged ' + Core.formatMoney(parsed.amount) + ' from the attack result.');
    renderLog();
    renderTargets();
    renderRadar();
  }

  function startAttackWatch() {
    if (!onAttackPage) return;
    captureAttackMug();
    if (attackWatch.observer) attackWatch.observer.disconnect();
    attackWatch.observer = new MutationObserver(() => {
      clearTimeout(attackWatch.timer);
      attackWatch.timer = setTimeout(captureAttackMug, 250);
    });
    attackWatch.observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  }

  function marketReport() {
    if (!onMarketPage && !onBazaarPage) return 'Open the Item Market to see listings marked up.';
    if (!getSettings().market) return 'Item Market markup is off.';
    if (!market.rows) return 'No listings found on this page yet. Open an item to see its sellers.';
    return 'On this page: ' + market.rows + ' listings read, ' + market.high + ' highlighted, ' + market.hidden + ' from anonymous sellers.'
      + (market.tight ? ' ' + market.tight + ' had no room for a Watch seller button.' : '');
  }

  function refreshMarket() {
    clearTimeout(marketTimer);
    marketTimer = 0;
    if ((!onMarketPage && !onBazaarPage) || document.hidden) return;
    if (observer) observer.disconnect();
    markUpMarket();
    if (getSettings().market) {
      observer = observer || new MutationObserver((changes) => {
        // New listings are marked before they are drawn, so the Buy buttons do not move after you see them.
        const fresh = changes.some((c) => [...c.addedNodes].some((n) => n.nodeType === 1 && (n.matches(ROWS) || n.querySelector(ROWS))));
        if (fresh) refreshMarket();
        else if (!marketTimer) marketTimer = setTimeout(refreshMarket, 200);
      });
      observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['href'] });
    }
    if (!drawer.hidden && currentTab === 'settings') setText(marketState, marketReport());
  }

  // =====================================================================
  // START
  // =====================================================================
  body.append(...TABS.map(([id]) => panes[id]));
  document.body.append(host);
  if (onMarketPage || onBazaarPage) document.head.append(h('style', null, MARKET_CSS));
  if (onRrPage || onPokerPage) document.head.append(h('style', null, RR_CSS));
  placePill();
  renderPill();
  enforceSavedKeyAccess();
  renderLicenseUi();
  refreshMarket();
  startRrWatch();
  startPokerWatch();
  startAttackWatch();
  scanPeople();
  queueFfLookup();

  fitScreen();
  window.addEventListener('resize', () => { placePill(); fitScreen(); });
  window.addEventListener('hashchange', () => {
    refreshMarket();
    onPokerRoomNav();
  });
  window.addEventListener('popstate', () => onPokerRoomNav());
  // Touch browsers count the end of a tap, not its start, as permission to play sound.
  ['pointerup', 'touchend', 'keydown'].forEach((type) => document.addEventListener(type, unlockAudio, { capture: true, passive: true }));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !drawer.hidden) toggleDrawer(false); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (observer) observer.disconnect();
      if (rrState.observer) rrState.observer.disconnect();
      if (pokerState.observer) pokerState.observer.disconnect();
      refreshMarket(); startTicker(); return;
    }
    stopTicker();
    placeAgain(); // what matters most may have changed while you were away
    tick();
    refreshMarket();
    startRrWatch();
    startPokerWatch();
    startAttackWatch();
    scanPeople();
    if (!drawer.hidden && currentTab === 'log') renderLog();
  });
  function tick() {
    noticeClockJump();
    if (document.hidden) startTicker();
    checkTimers();
    if (document.hidden) return;
    autoCheck();
    radarTick();
    workerFeedTick();
    if (onRrPage) scanRr();
    if (onPokerPage) scanPoker();
    if (onPeoplePage) scanPeople();
    if (onAttackPage) captureAttackMug();
    tickAlerts();
    renderPill();
    renderTargets();
    if (mugBanners.length) renderMugBanners();
    if (!drawer.hidden && currentTab === 'radar') renderRadar();
    if (!drawer.hidden && currentTab === 'settings') renderSettings();
    if (!drawer.hidden) renderKeyBanner();
    if (!drawer.hidden && currentTab === 'targets') { renderRr(); renderPokerExits(); renderPeople(); }
    if (!drawer.hidden && currentTab === 'log' && logDay !== Core.dayStart(tornNow())) renderLog();
  }
  if (store.full) say(FULL_MESSAGE, true);
  setInterval(tick, 1000);
  if (document.hidden) startTicker();
})();

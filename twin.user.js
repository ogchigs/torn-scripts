// ==UserScript==
// @name         Angler — Torn Warrants & Arrests
// @namespace    twin
// @version      1.9.6
// @description  Deepwater Services warrant and arrest helper for Torn: Detective Agency wanted-reward estimates, Advanced Search range slider, auto-Deep-Check, Crimes 1.0 estimates, Auto-scan, Feedback, Copy Diagnostics, and optional arrest telemetry.
// @author       OGChigs
// @updateURL    https://raw.githubusercontent.com/ogchigs/torn-scripts/main/twin.user.js
// @downloadURL  https://raw.githubusercontent.com/ogchigs/torn-scripts/main/twin.user.js
// @match        https://www.torn.com/*
// @match        https://torn.com/*
// @include      /^https:\/\/(www\.)?torn\.com\/(page|loader)\.php\?[^#]*sid=(UserList|attack)/i
// @include      /^https:\/\/(www\.)?torn\.com\/profiles\.php/i
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_setClipboard
// @grant        GM_deleteValue
// @grant        GM_xmlhttpRequest
// @grant        GM_registerMenuCommand
// @connect      api.torn.com
// @connect      deepwater-discord-bot.grassyknoll.workers.dev
// @connect      *
// @run-at       document-idle
// ==/UserScript==

// Calibrated Detective Agency Wanted Reward (warrant) estimator.
// Display & analysis only: never clicks, attacks, or submits anything on Torn.
// Compatible with Tampermonkey / Violentmonkey and Torn PDA (GM_* shims or PDA_httpGet + localStorage).

(function () {
  'use strict';

  // =====================================================================
  // CORE: pure model, skill tiebreakers, filtering & sorting (Node-tested)
  // =====================================================================
  const Core = (function () {
    const VERSION = '1.9.6';
    const CAT_KEYS = [
      'vandalism',
      'theft',
      'counterfeiting',
      'fraud',
      'illicitservices',
      'cybercrime',
    ];
    const CAT_LABELS = {
      vandalism: 'Vandalism',
      theft: 'Theft',
      counterfeiting: 'Counterfeiting',
      fraud: 'Fraud',
      illicitservices: 'Illicit',
      cybercrime: 'Cybercrime',
    };
    const CAT_WEIGHTS = {
      vandalism: 15875,
      theft: 10215,
      counterfeiting: 10325,
      fraud: 47365,
      illicitservices: 6666,
      cybercrime: 23310,
    };
    // Search for Cash cannot be counted separately. When skills say the theft
    // record is Search for Cash, those theft offenses add $0 to the warrant.
    const THEFT_SFC_WEIGHT = 0;
    const THEFT_SFC_SKILL_MAX = 10;
    const VANDALISM_GRAFFITI_WEIGHT = 0;
    const VANDALISM_GRAFFITI_ARSON_MAX = 5;
    const THEFT_SFC_SKILLS = ['shoplifting', 'pickpocketing', 'burglary'];
    const FLAT_WEIGHT = 17761;
    const WARRANT_RATE = 0.20;
    const RANGE_LOW_MULT = 0.55;
    const RANGE_HIGH_MULT = 2.0;
    const STAT_LIST = 'jailed,criminaloffenses,vandalism,theft,counterfeiting,fraud,illicitservices,cybercrime';
    const V1_MIN_DAYS = 2;
    const V1_PRIOR_MID = 2342926;
    const V1_PRIOR_LOW_MULT = 0.67;
    const V1_PRIOR_HIGH_MULT = 1.73;
    const V1_PRIOR_LOW = 1569760;
    const V1_PRIOR_HIGH = 4053268;
    const V1_PRIOR_NOTE = "Low confidence: Torn's API has no Crimes 1.0 crime history, so this is the typical warrant of Crimes 1.0 players listed on Most Wanted (8 listings, leave-one-out median error 26%, range 0.67×–1.73×). Not based on this player's crimes.";
    const V1_CRIME_KEYS = [
      'total',
      'sell_illegal_goods',
      'theft',
      'auto_theft',
      'drug_deals',
      'computer',
      'fraud',
      'murder',
      'other',
      'organized_crimes',
    ];
    const V1_CRIME_LABELS = {
      total: 'Total',
      sell_illegal_goods: 'Sell illegal goods',
      theft: 'Theft',
      auto_theft: 'Auto theft',
      drug_deals: 'Drug deals',
      computer: 'Computer',
      fraud: 'Fraud',
      murder: 'Murder',
      other: 'Other',
      organized_crimes: 'Organized crimes',
    };
    const AUTO_SCAN_DEBOUNCE_MS = 700;

    const DEFAULT_SETTINGS = {
      usePdaKey: true,
      cacheTtlHours: 6,
      reqPerMin: 45,
      fastScan: true,
      fastSkipRecentJail: false,
      barCollapsed: false,
      autoDeepCheck: true,
      autoScan: true,
      savedOpen: false,
      hideTraveling: true,
      okayOnly: false,
      hideNotWorthIt: false,
      hideV1: false,
      minDaysSinceJail: 'any',
      hideRecentArrests: true,
      hideInactive30d: true,
      hideUnder85Crimes7d: true,
      shareTelemetry: false,
      telemetryEndpoint: '',
    };

    function mergeSettings(saved) {
      const s = Object.assign({}, DEFAULT_SETTINGS, saved && typeof saved === 'object' ? saved : {});
      s.cacheTtlHours = clampNum(s.cacheTtlHours, 0.5, 72, DEFAULT_SETTINGS.cacheTtlHours);
      s.reqPerMin = clampNum(s.reqPerMin, 10, 90, DEFAULT_SETTINGS.reqPerMin);
      s.usePdaKey = !!s.usePdaKey;
      s.fastScan = !!s.fastScan;
      s.fastSkipRecentJail = !!s.fastSkipRecentJail;
      s.barCollapsed = !!s.barCollapsed;
      s.autoDeepCheck = s.autoDeepCheck !== false;
      s.autoScan = s.autoScan !== false;
      s.savedOpen = !!s.savedOpen;
      s.hideTraveling = s.hideTraveling !== false;
      s.okayOnly = !!s.okayOnly;
      s.hideNotWorthIt = !!s.hideNotWorthIt;
      s.hideV1 = !!s.hideV1;
      s.minDaysSinceJail = normalizeMinDaysSinceJail(s.minDaysSinceJail);
      s.hideRecentArrests = s.hideRecentArrests !== false;
      s.hideInactive30d = normalizeHideInactive30d(saved);
      s.hideUnder85Crimes7d = s.hideUnder85Crimes7d !== false;
      s.shareTelemetry = s.shareTelemetry === true;
      s.telemetryEndpoint = normalizeTelemetryEndpoint(s.telemetryEndpoint);
      return s;
    }

    function normalizeTelemetryEndpoint(v) {
      const raw = String(v == null ? '' : v).trim();
      if (!raw) return '';
      if (!/^https:\/\//i.test(raw)) return '';
      if (/[\s<>'"]/.test(raw)) return '';
      return raw.replace(/\/+$/, '');
    }

    function clampNum(v, min, max, fallback) {
      const n = Number(v);
      if (!Number.isFinite(n)) return fallback;
      return Math.min(max, Math.max(min, n));
    }

    function formatMoney(n) {
      if (n == null || !Number.isFinite(n)) return '—';
      const abs = Math.abs(n);
      const sign = n < 0 ? '-' : '';
      if (abs >= 1e9) return sign + '$' + (abs / 1e9).toFixed(2) + 'B';
      if (abs >= 1e6) return sign + '$' + (abs / 1e6).toFixed(2) + 'M';
      if (abs >= 1e3) return sign + '$' + Math.round(abs / 1e3) + 'k';
      return sign + '$' + Math.round(abs);
    }

    // Stepped warrant scale for the dual-handle range slider (last stop = no upper cap).
    const WARRANT_SCALE = [0, 50000, 100000, 150000, 200000, 250000, 350000, 500000, 750000, 1000000, 1500000, 2000000, 3000000, 5000000, 7500000, 10000000, Infinity];

    function formatScaleValue(v) {
      if (v === Infinity || v == null || !Number.isFinite(Number(v))) return v === 0 ? '$0' : 'Any';
      const n = Number(v);
      if (n === 0) return '$0';
      if (n >= 1e6) return '$' + String(Math.round((n / 1e6) * 100) / 100) + 'M';
      if (n >= 1e3) return '$' + String(Math.round(n / 1e3)) + 'k';
      return '$' + Math.round(n);
    }

    /** Clamp two slider indices so 0 <= lo <= hi <= last. Returns dollar values too. */
    function normalizeRangeIndices(loIdx, hiIdx) {
      const last = WARRANT_SCALE.length - 1;
      let lo = Math.round(Number(loIdx));
      let hi = Math.round(Number(hiIdx));
      if (!Number.isFinite(lo)) lo = 0;
      if (!Number.isFinite(hi)) hi = last;
      lo = Math.min(last, Math.max(0, lo));
      hi = Math.min(last, Math.max(0, hi));
      if (lo > hi) { const t = lo; lo = hi; hi = t; }
      return { loIdx: lo, hiIdx: hi, minWarrant: WARRANT_SCALE[lo], maxWarrant: WARRANT_SCALE[hi] };
    }

    function formatRangeLabel(minWarrant, maxWarrant) {
      const lo = Number(minWarrant) > 0 ? Number(minWarrant) : 0;
      const hi = maxWarrant === Infinity || maxWarrant == null || !Number.isFinite(Number(maxWarrant)) ? Infinity : Number(maxWarrant);
      if (lo === 0 && hi === Infinity) return 'Warrant: Any';
      if (hi === Infinity) return 'Warrant: ' + formatScaleValue(lo) + '+';
      if (lo === 0) return 'Warrant: up to ' + formatScaleValue(hi);
      return 'Warrant: ' + formatScaleValue(lo) + ' – ' + formatScaleValue(hi);
    }

    function formatDays(d) {
      if (d == null || !Number.isFinite(d)) return '—';
      if (d < 1) return d.toFixed(1) + 'd';
      if (d < 10) return d.toFixed(1) + 'd';
      return Math.round(d) + 'd';
    }

    function formatNum(n) {
      if (n == null || !Number.isFinite(n)) return '0';
      const rounded = Math.round(n * 10) / 10;
      return rounded.toLocaleString('en-US');
    }

    /**
     * Parse /v2/user/{id}/personalstats?stat=... response into { map, timestamps, hasV2 }.
     */
    function parsePersonalStatsArray(resp) {
      const map = {};
      const timestamps = {};
      let list = [];
      if (resp && Array.isArray(resp.personalstats)) {
        list = resp.personalstats;
      } else if (resp && resp.personalstats && typeof resp.personalstats === 'object') {
        // Combined selections responses may return a name->value map instead of [{name,value}].
        Object.keys(resp.personalstats).forEach((name) => {
          const raw = resp.personalstats[name];
          if (raw && typeof raw === 'object' && raw.value != null) {
            list.push({ name, value: raw.value, timestamp: raw.timestamp });
          } else {
            list.push({ name, value: raw });
          }
        });
      }
      for (let i = 0; i < list.length; i++) {
        const item = list[i];
        if (!item || typeof item.name !== 'string') continue;
        map[item.name] = Number(item.value) || 0;
        if (item.timestamp != null) {
          timestamps[item.name] = Number(item.timestamp) || 0;
        }
      }
      const hasV2 = Object.prototype.hasOwnProperty.call(map, 'criminaloffenses') ||
        CAT_KEYS.some((k) => Object.prototype.hasOwnProperty.call(map, k));
      // Torn omits a requested stat when its value is 0. A successful Crimes 2.0
      // payload with criminaloffenses and no vandalism entry means vandalism is 0.
      if (Object.prototype.hasOwnProperty.call(map, 'criminaloffenses') &&
          !Object.prototype.hasOwnProperty.call(map, 'vandalism')) {
        map.vandalism = 0;
      }
      return { map, timestamps, hasV2 };
    }

    function parseV1CrimesBreakdown(crimes) {
      if (!crimes || typeof crimes !== 'object') return null;
      const looksV1 = crimes.version === 'v1' ||
        (crimes.sell_illegal_goods != null && !crimes.offenses && !crimes.skills);
      if (!looksV1) return null;
      const out = {};
      for (let i = 0; i < V1_CRIME_KEYS.length; i++) {
        const k = V1_CRIME_KEYS[i];
        if (k === 'total') {
          if (crimes.total != null && crimes.total !== '' && Number.isFinite(Number(crimes.total))) {
            out.total = Number(crimes.total);
            out.totalKnown = true;
          }
          continue;
        }
        out[k] = crimes[k] != null ? Number(crimes[k]) || 0 : 0;
      }
      return out;
    }

    function readableV1CrimeTotal(v1Crimes) {
      if (!v1Crimes || typeof v1Crimes !== 'object') return null;
      if (v1Crimes.totalKnown !== true && !Object.prototype.hasOwnProperty.call(v1Crimes, 'total')) return null;
      if (v1Crimes.total == null || v1Crimes.total === '') return null;
      const n = Number(v1Crimes.total);
      return Number.isFinite(n) ? n : null;
    }

    function parseCriminalRecordTotal(resp) {
      const rec = resp && (resp.criminalrecord || resp.criminalRecord);
      if (!rec || typeof rec !== 'object') return null;
      if (!Object.prototype.hasOwnProperty.call(rec, 'total') || rec.total == null || rec.total === '') return null;
      const n = Number(rec.total);
      return Number.isFinite(n) ? n : null;
    }

    function v1CrimesFromTotal(total) {
      if (total == null || !Number.isFinite(Number(total))) return null;
      return { total: Number(total), totalKnown: true };
    }

    function v1CacheHasReadableCrimeTotal(raw) {
      return readableV1CrimeTotal(raw && raw.v1Crimes) != null;
    }

    /**
     * Parse /v2/user/{id}/personalstats?cat=crimes response.
     * Crimes 2.0: { offenses, skills, version }.
     * Crimes 1.0: lifetime category totals on the crimes object itself.
     */
    function parseCrimesCat(resp) {
      const crimes = resp && resp.personalstats && resp.personalstats.crimes;
      if (!crimes || typeof crimes !== 'object') {
        return { version: null, skills: null, organizedCrimes: null, v1Crimes: null };
      }
      const v1Crimes = parseV1CrimesBreakdown(crimes);
      const version = crimes.version || (v1Crimes ? 'v1' : null);
      const skills = crimes.skills && typeof crimes.skills === 'object' ? Object.assign({}, crimes.skills) : null;
      let organizedCrimes = null;
      if (crimes.offenses && crimes.offenses.organized_crimes != null) {
        organizedCrimes = Number(crimes.offenses.organized_crimes);
      } else if (v1Crimes && v1Crimes.organized_crimes != null) {
        organizedCrimes = Number(v1Crimes.organized_crimes);
      } else if (crimes.organized_crimes != null) {
        organizedCrimes = Number(crimes.organized_crimes);
      }
      return { version, skills, organizedCrimes, v1Crimes };
    }

    function isCrimesV1Estimate(est) {
      return !!(est && (est.version === 'v1' || est.v1Prior || est.tier === 'v1' || est.status === 'v1'));
    }

    function v1PriorRange() {
      return {
        mid: V1_PRIOR_MID,
        low: V1_PRIOR_LOW,
        high: V1_PRIOR_HIGH,
      };
    }

    function utcDateKey(sec) {
      const n = Number(sec) || 0;
      if (n <= 0) return null;
      return new Date(n * 1000).toISOString().slice(0, 10);
    }

    function utcDayStart(sec) {
      const key = utcDateKey(sec);
      if (!key) return 0;
      return Math.floor(new Date(key + 'T00:00:00Z').getTime() / 1000);
    }

    function isSameUtcDay(a, b) {
      const da = utcDateKey(a);
      const db = utcDateKey(b);
      return !!(da && db && da === db);
    }

    function isCurrentlyJailed(domStatus) {
      return domStatus === 'Jail' || domStatus === 'Federal';
    }

    /**
     * Torn's daily jailed snapshot can increment on the current UTC day even when
     * the player is already free. That false increment would otherwise look like a
     * <2d recent jail and zero the warrant.
     */
    function shouldStepBackSameDayJail(jailedTimestamp, nowSec, domStatus) {
      const ts = Number(jailedTimestamp) || 0;
      const now = Number(nowSec) || 0;
      if (ts <= 0 || now <= 0) return false;
      if (isCurrentlyJailed(domStatus)) return false;
      return isSameUtcDay(ts, now);
    }

    function previousJailLookupTimestamp(jailedTimestamp) {
      const ts = Number(jailedTimestamp) || 0;
      return ts > 1 ? ts - 1 : 0;
    }

    function resolveJailBaseline(input) {
      const src = input && typeof input === 'object' ? input : {};
      const original = Number(src.jailedTimestamp) || 0;
      const nowSec = src.nowSec != null ? Number(src.nowSec) : Math.floor(Date.now() / 1000);
      const domStatus = src.domStatus || 'Okay';
      const hasPrev = src.previousJailedTimestamp != null && src.previousJailedTimestamp !== '';
      const prev = hasPrev ? Number(src.previousJailedTimestamp) : null;

      if (!shouldStepBackSameDayJail(original, nowSec, domStatus)) {
        return {
          jailedTimestamp: original,
          originalJailedTimestamp: original,
          previousJailedTimestamp: hasPrev && Number.isFinite(prev) ? prev : null,
          steppedBack: false,
          needsPreviousLookup: false,
        };
      }

      if (!hasPrev || !Number.isFinite(prev)) {
        return {
          jailedTimestamp: original,
          originalJailedTimestamp: original,
          previousJailedTimestamp: null,
          steppedBack: false,
          needsPreviousLookup: true,
        };
      }

      const resolved = prev > 0 ? prev : 0;
      return {
        jailedTimestamp: resolved,
        originalJailedTimestamp: original,
        previousJailedTimestamp: resolved,
        steppedBack: true,
        needsPreviousLookup: false,
      };
    }

    function isSearchForCashTheftProfile(skills) {
      if (!skills || typeof skills !== 'object') return false;
      for (let i = 0; i < THEFT_SFC_SKILLS.length; i++) {
        const key = THEFT_SFC_SKILLS[i];
        if (skills[key] == null || skills[key] === '') return false;
        const n = Number(skills[key]);
        if (!Number.isFinite(n) || n > THEFT_SFC_SKILL_MAX) return false;
      }
      return true;
    }

    const TELEMETRY_FIELDS = [
      'target_id',
      'arrest_ts',
      'actual_payout',
      'pre_arrest_crime_deltas',
      'days_since_jail',
      'skills',
      'crime_version',
      'script_version',
    ];
    const TELEMETRY_SECRET_KEY = /^(api[_-]?key|key|authorization|auth|username|user[_-]?name|password|passwd|secret|token|cookie|session|logs?|private.*|diagnostics?)$/i;

    function sanitizeNumericMap(value) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
      const out = {};
      const keys = Object.keys(value);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (!k || TELEMETRY_SECRET_KEY.test(k)) continue;
        if (!/^[a-z0-9_]+$/i.test(k)) continue;
        const n = Number(value[k]);
        if (!Number.isFinite(n)) continue;
        out[k] = n;
      }
      return out;
    }

    /**
     * Allowlist-only arrest calibration payload. Secret / identity fields are dropped.
     * Returns null when required calibration fields are missing or invalid.
     */
    function buildTelemetryPayload(input) {
      const src = input && typeof input === 'object' ? input : {};
      const targetId = Number(src.target_id != null ? src.target_id : src.targetId);
      const arrestTs = Number(src.arrest_ts != null ? src.arrest_ts : src.arrestTs);
      const payout = Number(src.actual_payout != null ? src.actual_payout : src.actualPayout);
      if (!Number.isFinite(targetId) || targetId <= 0) return null;
      if (!Number.isFinite(arrestTs) || arrestTs <= 0) return null;
      if (!Number.isFinite(payout) || payout < 0) return null;

      const crimeVersion = String(src.crime_version != null ? src.crime_version : (src.crimeVersion || '')).trim();
      const scriptVersion = String(src.script_version != null ? src.script_version : (src.scriptVersion || VERSION)).trim();
      const daysRaw = src.days_since_jail != null ? src.days_since_jail : src.daysSinceJail;
      const days = daysRaw == null || daysRaw === '' ? null : Number(daysRaw);

      const payload = {
        target_id: Math.round(targetId),
        arrest_ts: Math.round(arrestTs),
        actual_payout: Math.round(payout),
        pre_arrest_crime_deltas: sanitizeNumericMap(src.pre_arrest_crime_deltas || src.preArrestCrimeDeltas) || {},
        days_since_jail: days != null && Number.isFinite(days) ? days : null,
        skills: sanitizeNumericMap(src.skills) || {},
        crime_version: crimeVersion === 'v1' || crimeVersion === 'v2' ? crimeVersion : 'v2',
        script_version: scriptVersion || VERSION,
      };

      const leaked = Object.keys(src);
      for (let i = 0; i < leaked.length; i++) {
        if (TELEMETRY_SECRET_KEY.test(leaked[i])) {
          // stripped by allowlist; keep scanning so callers can still send a clean payload
        }
      }
      return payload;
    }

    function telemetryPayloadHasOnlyAllowlistedKeys(payload) {
      if (!payload || typeof payload !== 'object') return false;
      const keys = Object.keys(payload);
      if (keys.length !== TELEMETRY_FIELDS.length) return false;
      for (let i = 0; i < keys.length; i++) {
        if (TELEMETRY_FIELDS.indexOf(keys[i]) === -1) return false;
      }
      return true;
    }

    function telemetryShouldSend(settings) {
      const s = settings && typeof settings === 'object' ? settings : {};
      return s.shareTelemetry === true && !!normalizeTelemetryEndpoint(s.telemetryEndpoint);
    }

    function parseArrestPayout(text) {
      const s = String(text || '');
      if (!/(you (have )?arrested|arrested you|wanted reward)/i.test(s)) return null;
      const money = /\$\s*([0-9]{1,3}(?:,[0-9]{3})+|[0-9]{3,})(?:\.[0-9]+)?(?![kKmMbB])/;
      const patterns = [
        /\$\s*([0-9]{1,3}(?:,[0-9]{3})+|[0-9]{3,})(?:\.[0-9]+)?(?![kKmMbB])\s*(?:wanted\s+)?reward/i,
        /(?:wanted\s+reward|you (?:have )?arrested|arrested you)[\s\S]{0,80}?\$\s*([0-9]{1,3}(?:,[0-9]{3})+|[0-9]{3,})(?:\.[0-9]+)?(?![kKmMbB])/i,
        /claimed\s+(?:your\s+)?\$\s*([0-9]{1,3}(?:,[0-9]{3})+|[0-9]{3,})(?:\.[0-9]+)?(?![kKmMbB])/i,
      ];
      for (let i = 0; i < patterns.length; i++) {
        const m = s.match(patterns[i]);
        if (!m) continue;
        const payout = Number(String(m[1]).replace(/,/g, ''));
        if (Number.isFinite(payout) && payout > 0) {
          return { arrested: true, actual_payout: Math.round(payout) };
        }
      }
      const fallback = s.match(money);
      if (fallback && /wanted reward/i.test(s)) {
        const payout = Number(String(fallback[1]).replace(/,/g, ''));
        if (Number.isFinite(payout) && payout > 0) {
          return { arrested: true, actual_payout: Math.round(payout) };
        }
      }
      return null;
    }

    /**
     * Estimate warrant from cur, base, optional pre, jailedTimestamp, optional skills, version, domStatus.
     */
    function estimateWarrant(input) {
      const cur = (input && input.cur) || {};
      const base = (input && input.base) || null;
      const pre = (input && input.pre) || null;
      const jailedTsRaw = input && input.jailedTimestamp ? Number(input.jailedTimestamp) : 0;
      const nowSec = input && input.nowSec ? Number(input.nowSec) : Math.floor(Date.now() / 1000);
      const skills = (input && input.skills && typeof input.skills === 'object') ? input.skills : null;
      const version = (input && input.version) || null;
      const domStatus = (input && input.domStatus) || 'Okay';
      const hasV2 = input && input.hasV2 !== undefined
        ? !!input.hasV2
        : (Object.prototype.hasOwnProperty.call(cur, 'criminaloffenses') || CAT_KEYS.some((k) => Object.prototype.hasOwnProperty.call(cur, k)));

      const jailResolved = resolveJailBaseline({
        jailedTimestamp: jailedTsRaw,
        previousJailedTimestamp: input && Object.prototype.hasOwnProperty.call(input, 'previousJailedTimestamp')
          ? input.previousJailedTimestamp
          : undefined,
        nowSec,
        domStatus,
      });
      const jailedTs = jailResolved.jailedTimestamp;
      const daysSinceJail = jailedTs > 0 ? Math.max(0, (nowSec - jailedTs) / 86400) : null;
      const lastJailDate = jailedTs > 0 ? new Date(jailedTs * 1000).toISOString().slice(0, 10) : null;

      // Crimes 1.0: no v2 offense history. Estimate from jail timing + a Most Wanted prior.
      if (version === 'v1' || !hasV2) {
        const v1Crimes = input && input.v1Crimes && typeof input.v1Crimes === 'object' ? input.v1Crimes : null;
        const organizedCrimes = input && input.organizedCrimes != null
          ? Number(input.organizedCrimes)
          : (v1Crimes && v1Crimes.organized_crimes != null ? Number(v1Crimes.organized_crimes) : null);
        const notes = [V1_PRIOR_NOTE];
        let tier = 'high';
        let tierLabel = 'HIGH VALUE';
        let mid = V1_PRIOR_MID;
        let low = V1_PRIOR_LOW;
        let high = V1_PRIOR_HIGH;
        let v1Prior = true;

        if (domStatus === 'Jail' || domStatus === 'Federal') {
          tier = 'reset';
          tierLabel = 'RESET';
          mid = 0;
          low = 0;
          high = 0;
          v1Prior = false;
          notes.length = 0;
          notes.push('Player is currently in ' + domStatus + '. Warrant resets on jail.');
        } else if (daysSinceJail !== null && daysSinceJail < V1_MIN_DAYS) {
          tier = 'low';
          tierLabel = 'RECENT JAIL';
          mid = 0;
          low = 0;
          high = 0;
          v1Prior = false;
          notes.length = 0;
          notes.push('Jailed less than ' + V1_MIN_DAYS + ' days ago — warrant treated as recent jail.');
        } else if (readableV1CrimeTotal(v1Crimes) === 0) {
          tier = 'low';
          tierLabel = 'NOT WORTH IT';
          mid = 0;
          low = 0;
          high = 0;
          v1Prior = false;
          notes.length = 0;
          notes.push('No crimes / no warrant. Lifetime crime total is 0.');
        } else {
          if (mid < 100000) {
            tier = 'low';
            tierLabel = 'NOT WORTH IT';
          } else if (mid < 500000) {
            tier = 'maybe';
            tierLabel = 'MAYBE';
          } else if (mid < 2000000) {
            tier = 'worth';
            tierLabel = 'WORTH IT';
          } else {
            tier = 'high';
            tierLabel = 'HIGH VALUE';
          }
        }

        return {
          status: 'ok',
          version: 'v1',
          v1Prior,
          tier,
          tierLabel,
          mid,
          low,
          high,
          flatMid: mid,
          rawCatMid: mid,
          totalOffenses: readableV1CrimeTotal(v1Crimes) != null ? readableV1CrimeTotal(v1Crimes) : 0,
          v1NoCrimes: readableV1CrimeTotal(v1Crimes) === 0,
          byCategory: {},
          daysSinceJail,
          lastJailDate,
          domStatus,
          skills: null,
          notes,
          longStreakCaution: false,
          hasPre: false,
          hasSkills: false,
          fastSkipped: false,
          organizedCrimes,
          v1Crimes,
        };
      }

      // Fast-skip recently jailed (<1 day)
      if (input && input.fastSkipped) {
        const isReset = domStatus === 'Jail' || domStatus === 'Federal';
        return {
          status: 'ok',
          version: 'v2',
          tier: isReset ? 'reset' : 'low',
          tierLabel: isReset ? 'RESET' : 'RECENT JAIL',
          mid: 0,
          low: 0,
          high: 0,
          flatMid: 0,
          rawCatMid: 0,
          totalOffenses: 0,
          byCategory: {},
          daysSinceJail,
          lastJailDate,
          domStatus,
          skills,
          notes: ['Recently jailed (<1d) — skipped baseline call in Fast Scan'],
          longStreakCaution: false,
          hasPre: false,
          hasSkills: !!skills,
          fastSkipped: true,
          organizedCrimes: input && input.organizedCrimes != null ? Number(input.organizedCrimes) : null,
        };
      }

      const byCategory = {};
      let totalOffenses = 0;

      for (let i = 0; i < CAT_KEYS.length; i++) {
        const c = CAT_KEYS[i];
        const curVal = Number(cur[c]) || 0;
        const baseVal = base ? (Number(base[c]) || 0) : curVal;
        const preVal = pre ? (Number(pre[c]) || 0) : null;
        const delta = Math.max(0, curVal - baseVal);
        const reset = preVal !== null ? Math.max(0, baseVal - preVal) : 0;
        const n = delta + 0.5 * reset;
        byCategory[c] = n;
        totalOffenses += n;
      }

      // Skill tiebreaker adjustments
      const effWeights = Object.assign({}, CAT_WEIGHTS);
      const notes = [];

      if (skills) {
        if (byCategory.vandalism > 0 && skills.arson != null && Number(skills.arson) <= VANDALISM_GRAFFITI_ARSON_MAX) {
          effWeights.vandalism = VANDALISM_GRAFFITI_WEIGHT;
          notes.push('Vandalism looks like Graffiti (Arson skill ' + skills.arson + '); graffiti offenses are left out of the warrant estimate');
        }
        if (byCategory.counterfeiting > 0 && skills.forgery != null && skills.bootlegging != null) {
          const forg = Number(skills.forgery);
          const boot = Number(skills.bootlegging);
          if (forg >= 20 && boot <= 10) {
            effWeights.counterfeiting = 20000;
            notes.push('Counterfeiting looks like Forgery (Forgery ' + forg + ', Bootlegging ' + boot + ')');
          } else if (forg <= 5 && boot >= 20) {
            effWeights.counterfeiting = 800;
            notes.push('Counterfeiting looks like Bootlegging (Bootlegging ' + boot + ', Forgery ' + forg + ')');
          }
        }
        if (byCategory.fraud > 0 && skills.scamming != null && Number(skills.scamming) <= 5) {
          effWeights.fraud = 6000;
          notes.push('Fraud without Scamming (Scamming skill ' + skills.scamming + ')');
        }
        if (byCategory.theft > 0 && isSearchForCashTheftProfile(skills)) {
          effWeights.theft = THEFT_SFC_WEIGHT;
          notes.push('Theft looks like Search for Cash (Shoplifting, Pickpocketing, and Burglary all ≤ 10); those theft offenses are left out of the warrant estimate');
        }
      }

      let weightedProfit = 0;
      let rawWeightedProfit = 0;
      for (let i = 0; i < CAT_KEYS.length; i++) {
        const c = CAT_KEYS[i];
        weightedProfit += byCategory[c] * effWeights[c];
        rawWeightedProfit += byCategory[c] * CAT_WEIGHTS[c];
      }

      const mid = Math.round(WARRANT_RATE * weightedProfit);
      const rawCatMid = Math.round(WARRANT_RATE * rawWeightedProfit);
      const flatMid = Math.round(WARRANT_RATE * FLAT_WEIGHT * totalOffenses);
      const low = Math.round(mid * RANGE_LOW_MULT);
      const high = Math.round(mid * RANGE_HIGH_MULT);

      // Fraud-heavy spread note
      if (
        byCategory.fraud > 0 &&
        weightedProfit > 0 &&
        (byCategory.fraud * effWeights.fraud) >= 0.45 * weightedProfit &&
        Math.abs(mid - flatMid) >= 200000
      ) {
        notes.push('Fraud-heavy spread — flat model gives ' + formatMoney(flatMid));
      }

      const longStreakCaution = daysSinceJail !== null && daysSinceJail > 90;
      if (longStreakCaution) {
        notes.push('Long jail-free streak (>90d) — could have hidden crit-fail reset');
      }

      if (!pre) {
        notes.push('Fast scan (reset-day half-credit skipped)');
      }

      // Profitability / arrest-worthiness tier
      let tier = 'low';
      let tierLabel = 'NOT WORTH IT';
      if (domStatus === 'Jail' || domStatus === 'Federal') {
        tier = 'reset';
        tierLabel = 'RESET';
      } else if (mid < 100000 || (daysSinceJail !== null && daysSinceJail < 2)) {
        tier = 'low';
        tierLabel = 'NOT WORTH IT';
      } else if (mid < 500000) {
        tier = 'maybe';
        tierLabel = 'MAYBE';
      } else if (mid < 2000000) {
        tier = 'worth';
        tierLabel = 'WORTH IT';
      } else {
        tier = 'high';
        tierLabel = 'HIGH VALUE';
      }

      return {
        status: 'ok',
        version: 'v2',
        tier,
        tierLabel,
        mid,
        low,
        high,
        flatMid,
        rawCatMid,
        totalOffenses,
        byCategory,
        daysSinceJail,
        lastJailDate,
        domStatus,
        skills,
        notes,
        longStreakCaution,
        hasPre: !!pre,
        hasSkills: !!skills,
        fastSkipped: false,
        organizedCrimes: input && input.organizedCrimes != null ? Number(input.organizedCrimes) : null,
      };
    }

    /** Recompute an estimate from cached raw stats using live now + live DOM status. */
    function estimateFromRaw(raw, domStatus, nowSec) {
      const src = raw && typeof raw === 'object' ? raw : {};
      const est = estimateWarrant(Object.assign({}, src, {
        domStatus: domStatus || src.domStatus || 'Okay',
        nowSec: nowSec != null ? Number(nowSec) : Math.floor(Date.now() / 1000),
      }));
      attachRecentCrimes(est, src);
      return attachLastAction(est, src);
    }

    function attachRecentCrimes(est, src) {
      if (!est || typeof est !== 'object') return est;
      const from = src && typeof src === 'object' ? src : {};
      est.offenses7d = from.offenses7d != null && Number.isFinite(Number(from.offenses7d)) ? Number(from.offenses7d) : null;
      est.offenses7dSnapshotTs = from.offenses7dSnapshotTs != null ? Number(from.offenses7dSnapshotTs) || null : null;
      est.offenses7dNow = from.offenses7dNow != null && Number.isFinite(Number(from.offenses7dNow)) ? Number(from.offenses7dNow) : null;
      est.offenses7dVandalismNow = from.offenses7dVandalismNow != null && Number.isFinite(Number(from.offenses7dVandalismNow)) ? Number(from.offenses7dVandalismNow) : null;
      est.offenses7dRule = from.offenses7dRule != null ? Number(from.offenses7dRule) || null : null;
      est.offenses7dFetchedAt = from.offenses7dFetchedAt != null ? Number(from.offenses7dFetchedAt) || null : null;
      return est;
    }

    function attachLastAction(est, src) {
      if (!est || typeof est !== 'object') return est;
      const from = src && typeof src === 'object' ? src : {};
      est.lastActionTs = from.lastActionTs != null ? Number(from.lastActionTs) || null : (est.lastActionTs || null);
      est.lastActionFetchedAt = from.lastActionFetchedAt != null ? Number(from.lastActionFetchedAt) || null : (est.lastActionFetchedAt || null);
      est.lastActionStatus = from.lastActionStatus ? String(from.lastActionStatus) : (est.lastActionStatus || null);
      return est;
    }

    function daysSinceJailNow(jailedTimestamp, nowSec) {
      const jailedTs = Number(jailedTimestamp) || 0;
      if (jailedTs <= 0) return null;
      const now = nowSec != null ? Number(nowSec) : Math.floor(Date.now() / 1000);
      return Math.max(0, (now - jailedTs) / 86400);
    }

    const FATAL_API_CODES = [1, 2, 5, 8, 9, 10, 13, 14, 16, 17, 18];

    function isFatalApiCode(code) {
      return FATAL_API_CODES.indexOf(Number(code)) !== -1;
    }

    function fatalApiMessage(code) {
      const c = Number(code);
      if (c === 5) return 'Rate limited (code 5) — scan stopped.';
      if (c === 1 || c === 2 || c === 10 || c === 13 || c === 18) return 'Invalid API key — check ⚙ Settings.';
      if (c === 8 || c === 9) return 'Torn API IP block (code ' + c + ') — scan stopped.';
      if (c === 14 || c === 16) return 'Torn API daily limit (code ' + c + ') — scan stopped.';
      if (c === 17) return 'Backend error (code 17) — scan stopped.';
      return 'Torn API error ' + c + ' — scan stopped.';
    }

    /**
     * Retry a Torn request on code 5 inside the same task (never re-enqueue).
     * request() resolves to parsed JSON. shouldAbort() is checked before every try and backoff.
     */
    async function retryTornRequest(opts) {
      const o = opts || {};
      const request = o.request;
      const sleepFn = typeof o.sleep === 'function' ? o.sleep : (ms) => new Promise((r) => setTimeout(r, ms));
      const shouldAbort = typeof o.shouldAbort === 'function' ? o.shouldAbort : () => false;
      const maxCode5 = o.maxCode5Retries != null ? Number(o.maxCode5Retries) : 2;
      const maxNetwork = o.maxNetworkRetries != null ? Number(o.maxNetworkRetries) : 1;
      let code5Tries = 0;
      let netTries = 0;
      while (true) {
        if (shouldAbort()) {
          const err = new Error('Scan stopped');
          err.code = 'ABORTED';
          throw err;
        }
        let data;
        try {
          data = await request();
        } catch (e) {
          if (shouldAbort()) {
            const err = new Error('Scan stopped');
            err.code = 'ABORTED';
            throw err;
          }
          if (netTries < maxNetwork) {
            netTries++;
            await sleepFn(o.networkBackoffMs != null ? o.networkBackoffMs : 750);
            continue;
          }
          throw e;
        }
        if (data && data.error && Number(data.error.code) === 5) {
          if (shouldAbort()) {
            const err = new Error('Scan stopped');
            err.code = 'ABORTED';
            throw err;
          }
          if (code5Tries < maxCode5) {
            const backoffMs = Math.min(60000, 15000 * Math.pow(2, code5Tries));
            code5Tries++;
            await sleepFn(backoffMs);
            continue;
          }
          const err = new Error('Rate limited (code 5) — paused');
          err.code = 5;
          throw err;
        }
        return data;
      }
    }

    /** Rolling 60s window: prune, then either allow or wait until the oldest stamp ages out. */
    function rollingWindowState(timestamps, now, cap, windowMs) {
      const win = windowMs != null ? Number(windowMs) : 60000;
      const limit = Math.max(1, Number(cap) || 1);
      const tNow = Number(now) || 0;
      const cutoff = tNow - win;
      const live = (Array.isArray(timestamps) ? timestamps : [])
        .map((t) => Number(t))
        .filter((t) => Number.isFinite(t) && t > cutoff)
        .sort((a, b) => a - b);
      if (live.length < limit) return { allowed: true, waitMs: 0, live, count: live.length };
      const waitMs = Math.max(0, live[0] + win - tNow);
      return { allowed: waitMs <= 0, waitMs, live, count: live.length };
    }

    /**
     * Never let a Fast Scan cache write replace a Deep Check (hasSkills) entry.
     * Incoming wins when it is at least as deep, or when there is no existing entry.
     */
    function mergeCacheEntry(existing, incoming) {
      if (!incoming) return existing || null;
      if (!existing) return incoming;
      if (existing.hasSkills && !incoming.hasSkills) return mergeLastActionFields(existing, incoming);
      if (existing.hasPre && existing.hasSkills && !(incoming.hasPre && incoming.hasSkills)) {
        return mergeLastActionFields(existing, incoming);
      }
      const existingV1 = existing.raw && (existing.raw.version === 'v1' || existing.raw.hasV2 === false);
      const incomingV1 = incoming.raw && (incoming.raw.version === 'v1' || incoming.raw.hasV2 === false);
      if (existingV1 && incomingV1 && existing.raw.v1Crimes && !(incoming.raw && incoming.raw.v1Crimes)) {
        return mergeLastActionFields(existing, incoming);
      }
      return incoming;
    }

    function mergeLastActionFields(existing, incoming) {
      if (!existing) return incoming || null;
      if (!incoming || !incoming.raw) return existing;
      const src = incoming.raw;
      if (src.lastActionTs == null && src.lastActionFetchedAt == null) return existing;
      const raw = Object.assign({}, existing.raw || {});
      if (src.lastActionTs != null) raw.lastActionTs = src.lastActionTs;
      if (src.lastActionFetchedAt != null) raw.lastActionFetchedAt = src.lastActionFetchedAt;
      if (src.lastActionStatus) raw.lastActionStatus = src.lastActionStatus;
      return Object.assign({}, existing, { raw });
    }

    /**
     * Minimal DOM moves: walk the desired id order and record ids that are not already
     * in place. Runtime inserts only those nodes.
     */
    function minimalMovePlan(currentIds, desiredIds) {
      const current = Array.isArray(currentIds) ? currentIds.slice() : [];
      const desired = Array.isArray(desiredIds) ? desiredIds.slice() : [];
      const moves = [];
      for (let i = 0; i < desired.length; i++) {
        if (current[i] === desired[i]) continue;
        moves.push({ id: desired[i], toIndex: i });
        const from = current.indexOf(desired[i]);
        if (from >= 0) current.splice(from, 1);
        current.splice(i, 0, desired[i]);
      }
      return moves;
    }

    function playerIdsFromNodes(nodes) {
      const list = Array.isArray(nodes) ? nodes : [];
      const ids = [];
      for (let i = 0; i < list.length; i++) {
        if (list[i] && list[i].id) ids.push(String(list[i].id));
      }
      return ids;
    }

    /**
     * Reorder only player nodes to desiredIds. Non-player children (clear lis,
     * spacers, ads) stay in place. A second call with the same order makes 0 moves.
     */
    function reorderPlayerNodes(nodes, desiredIds) {
      const list = (Array.isArray(nodes) ? nodes : []).map((n) => Object.assign({}, n));
      const desired = (Array.isArray(desiredIds) ? desiredIds : []).map((id) => String(id));
      let moves = 0;

      function playerSlots() {
        const slots = [];
        for (let i = 0; i < list.length; i++) {
          if (list[i] && list[i].id) slots.push(i);
        }
        return slots;
      }

      for (let slot = 0; slot < desired.length; slot++) {
        const slots = playerSlots();
        const want = desired[slot];
        if (slots[slot] != null && String(list[slots[slot]].id) === want) continue;
        const from = list.findIndex((n) => n && String(n.id) === want);
        if (from < 0) continue;
        const node = list.splice(from, 1)[0];
        const slotsAfter = playerSlots();
        let insertAt;
        if (slot < slotsAfter.length) insertAt = slotsAfter[slot];
        else if (slotsAfter.length) insertAt = slotsAfter[slotsAfter.length - 1] + 1;
        else insertAt = list.length;
        list.splice(insertAt, 0, node);
        moves++;
      }
      return { nodes: list, moves };
    }

    function compareRowIds(a, b) {
      const orig = (Number(a && a.origIdx) || 0) - (Number(b && b.origIdx) || 0);
      if (orig) return orig;
      return (Number(a && a.id) || 0) - (Number(b && b.id) || 0);
    }

    function rowPassesFilters(row, opts) {
      const { visible } = filterAndSortRows([row], opts || {});
      return visible.length === 1;
    }

    /** Auto-Deep-Check is a scan/button action, never a slider side effect. Hidden rows are skipped. */
    function shouldAutoDeepCheckRow(row, opts) {
      const o = opts || {};
      if (!row || row.scanning || row.deepening || row.error || !row.estimate) return false;
      if (o.hidden) return false;
      if (o.filterOpts && !rowPassesFilters(row, o.filterOpts)) return false;
      return shouldAutoDeepCheck(row.estimate, o);
    }

    function scanButtonsEnabled(state) {
      const s = state || {};
      const busy = !!(s.scanning || s.deepRunning);
      return { pause: busy, stop: busy, scan: !s.scanning };
    }

    async function runAbortableLoop(items, worker, control) {
      const list = Array.isArray(items) ? items : [];
      const c = control || {};
      const sleepFn = typeof c.sleep === 'function' ? c.sleep : (ms) => new Promise((r) => setTimeout(r, ms));
      const done = [];
      for (let i = 0; i < list.length; i++) {
        if (c.stopRequested && c.stopRequested()) break;
        while (c.paused && c.paused() && !(c.stopRequested && c.stopRequested())) {
          await sleepFn(20);
        }
        if (c.stopRequested && c.stopRequested()) break;
        done.push(await worker(list[i], i));
      }
      return { done, stopped: !!(c.stopRequested && c.stopRequested()) };
    }

    /**
     * Pure filter & sort for UserList rows.
     * Each item: { id, origIdx, domStatus, estimate (null if unscanned) }
     */
    function filterAndSortRows(items, opts) {
      const o = Object.assign({
        sortBy: 'original',
        minWarrant: 0,
        maxWarrant: Infinity,
        hideNotWorthIt: false,
        hideV1: false,
        okayOnly: false,
        hideTraveling: true,
        minDaysSinceJail: 'any',
        hideRecentArrests: true,
        recentArrests: null,
        hideInactive30d: true,
        hideUnder85Crimes7d: true,
        nowSec: null,
      }, opts || {});
      const arrestNow = o.nowSec != null ? Number(o.nowSec) : Math.floor(Date.now() / 1000);

      const visible = [];
      const hidden = [];

      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        const est = it.estimate || null;
        let show = true;

        if (o.hideTraveling && isTravelingOrAbroad(it.domStatus)) {
          show = false;
        }
        if (show && o.okayOnly && it.domStatus && it.domStatus !== 'Okay') {
          show = false;
        }
        if (show && o.hideV1 && isCrimesV1Estimate(est)) {
          show = false;
        }
        if (show && o.hideNotWorthIt && est && (est.tier === 'low' || est.tier === 'reset')) {
          show = false;
        }
        if (show && !passesMinDaysSinceJail(it, o.minDaysSinceJail)) {
          show = false;
        }
        if (show && o.hideRecentArrests !== false && recentArrestFor(o.recentArrests, it.id, arrestNow)) {
          show = false; // arrested since the last daily jailed snapshot: warrant reset
        }
        if (show && !passesLastActiveFilter(it, o.hideInactive30d, arrestNow)) {
          show = false;
        }
        if (show && !passesRecentCrimesFilter(it, o.hideUnder85Crimes7d)) {
          show = false;
        }
        const minW = Number(o.minWarrant) > 0 ? Number(o.minWarrant) : 0;
        const maxW = o.maxWarrant == null || o.maxWarrant === Infinity || !Number.isFinite(Number(o.maxWarrant))
          ? Infinity : Number(o.maxWarrant);
        const rangeActive = minW > 0 || maxW < Infinity;
        if (show && rangeActive) {
          if (!est) {
            // Unscanned (or failed-scan) rows stay visible so they can still be scanned / deep-checked.
          } else if (est.mid == null) {
            show = false; // no warrant estimate to compare against the range
          } else if (est.tier === 'reset') {
            show = false; // currently in Jail / Federal: warrant reset
          } else {
            const mid = Number(est.mid);
            show = mid >= minW && mid <= maxW;
          }
        }

        if (show) visible.push(it);
        else hidden.push(it);
      }

      const sortBy = o.sortBy || 'original';
      const cmp = (a, b) => {
        if (sortBy === 'original') return compareRowIds(a, b);
        const ea = a.estimate;
        const eb = b.estimate;
        const aHas = ea && ea.mid != null && (ea.status === 'ok' || isCrimesV1Estimate(ea));
        const bHas = eb && eb.mid != null && (eb.status === 'ok' || isCrimesV1Estimate(eb));
        if (aHas && !bHas) return -1;
        if (!aHas && bHas) return 1;
        if (!aHas && !bHas) return compareRowIds(a, b);

        if (sortBy === 'warrant_desc') {
          const diff = (eb.mid || 0) - (ea.mid || 0);
          return diff !== 0 ? diff : compareRowIds(a, b);
        }
        if (sortBy === 'warrant_asc') {
          const diff = (ea.mid || 0) - (eb.mid || 0);
          return diff !== 0 ? diff : compareRowIds(a, b);
        }
        if (sortBy === 'days_desc') {
          const da = ea.daysSinceJail != null ? ea.daysSinceJail : -1;
          const db = eb.daysSinceJail != null ? eb.daysSinceJail : -1;
          return db !== da ? db - da : compareRowIds(a, b);
        }
        if (sortBy === 'offenses_desc') {
          const diff = (eb.totalOffenses || 0) - (ea.totalOffenses || 0);
          return diff !== 0 ? diff : compareRowIds(a, b);
        }
        return compareRowIds(a, b);
      };

      visible.sort(cmp);
      hidden.sort(compareRowIds);

      return { visible, hidden };
    }

    // ---- v1.2.0: pre-filter, auto-Deep-Check, saved targets (pure, Node-tested) ----
    const AUTO_DEEP_ANY_MIN = 100000;

    function isTravelingOrAbroad(status) {
      const st = String(status || '');
      return st === 'Traveling' || st === 'Abroad';
    }

    /**
     * Classify Torn travel/abroad labels from icon titles, classes, or status text.
     * Returns 'Traveling', 'Abroad', or null.
     */
    function classifyTravelHint(text) {
      const t = String(text || '');
      if (!t) return null;
      if (/traveling|travelling|in flight|returning(?:\s+to\s+torn)?|\bflying\b/i.test(t)) return 'Traveling';
      if (/\babroad\b|in mexico|in cayman|in canada|in hawaii|in uk\b|in argentina|in switzerland|in japan|in china|in uae|in south africa/i.test(t)) return 'Abroad';
      return null;
    }

    function classifyTravelFromIcon(id, cls, title) {
      const iconId = String(id || '');
      const iconCls = String(cls || '');
      if (/icon71/i.test(iconId) || /icon71/i.test(iconCls) || /\btraveling\b|\btravelling\b/i.test(iconCls)) return 'Traveling';
      if (/\babroad\b/i.test(iconCls)) return 'Abroad';
      return classifyTravelHint(title);
    }

    /**
     * Decide whether a bulk scan should skip a User List row BEFORE any API call.
     * Jail / Federal are always skipped (0 calls, warrant reset). When hideTraveling
     * is on, Traveling / Abroad rows are skipped at 0 calls. When okayOnly is on,
     * every non-Okay status (Hospital, Traveling, Abroad, Fallen, ...) is skipped too.
     */
    function scanSkipDecision(domStatus, okayOnly, hideTraveling) {
      const st = domStatus || 'Okay';
      if (st === 'Jail' || st === 'Federal') return { skip: true, reason: 'jail', markReset: true };
      const hideTravel = hideTraveling !== false;
      if (hideTravel && isTravelingOrAbroad(st)) return { skip: true, reason: 'traveling', markReset: false };
      if (okayOnly && st !== 'Okay') return { skip: true, reason: 'non-okay', markReset: false };
      return { skip: false, reason: '', markReset: false };
    }

    const MIN_DAYS_SINCE_JAIL_OPTIONS = ['any', '2', '7', '14', '30', '60', '90', 'never'];

    function normalizeMinDaysSinceJail(value) {
      const raw = value == null || value === '' ? 'any' : String(value);
      if (MIN_DAYS_SINCE_JAIL_OPTIONS.indexOf(raw) >= 0) return raw;
      const n = Number(raw);
      if (n === 2 || n === 7 || n === 14 || n === 30 || n === 60 || n === 90) return String(n);
      return 'any';
    }

    function isNeverJailedEstimate(est) {
      if (!est || est.tier === 'reset') return false;
      return est.daysSinceJail == null && !est.lastJailDate;
    }

    /**
     * Time-since-jail filter. Unscanned rows stay visible. Never-jailed players
     * pass every day minimum. Currently jailed / reset players fail any active
     * jail-time filter. `never` keeps only scanned never-jailed players.
     */
    function passesMinDaysSinceJail(row, minDaysSinceJail) {
      const filter = normalizeMinDaysSinceJail(minDaysSinceJail);
      if (filter === 'any') return true;
      const est = row && row.estimate;
      if (!est) return true;
      if (filter === 'never') return isNeverJailedEstimate(est);
      if (isNeverJailedEstimate(est)) return true;
      if (est.tier === 'reset' || (row && (row.domStatus === 'Jail' || row.domStatus === 'Federal'))) return false;
      const days = Number(est.daysSinceJail);
      if (!Number.isFinite(days)) return true;
      return days >= Number(filter);
    }

    function countActiveUserListFilters(opts) {
      const o = opts || {};
      let n = 0;
      if (o.okayOnly) n++;
      if (o.hideTraveling !== false) n++;
      if (o.hideNotWorthIt) n++;
      if (o.hideV1) n++;
      if (normalizeMinDaysSinceJail(o.minDaysSinceJail) !== 'any') n++;
      if (o.hideRecentArrests !== false) n++;
      if (o.hideInactive30d !== false) n++;
      if (o.hideUnder85Crimes7d !== false) n++;
      return n;
    }

    const RECENT_CRIMES_MIN = 50;
    const RECENT_CRIMES_RULE = 2;
    const RECENT_CRIMES_WINDOW_SEC = 7 * 86400;

    function recentCrimesRequestTimestamp(nowSec) {
      const now = nowSec != null ? Number(nowSec) : Math.floor(Date.now() / 1000);
      return Math.max(1, Math.floor(now - RECENT_CRIMES_WINDOW_SEC));
    }

    function snapshotStatItem(resp, name) {
      if (!resp || resp.personalstats == null) return undefined;
      if (Array.isArray(resp.personalstats)) {
        for (let i = 0; i < resp.personalstats.length; i++) {
          if (resp.personalstats[i] && resp.personalstats[i].name === name) {
            return resp.personalstats[i];
          }
        }
        return undefined;
      }
      if (typeof resp.personalstats === 'object' && Object.prototype.hasOwnProperty.call(resp.personalstats, name)) {
        const raw = resp.personalstats[name];
        return raw && typeof raw === 'object' ? raw : { value: raw };
      }
      return undefined;
    }

    function readSnapshotStat(resp, name) {
      const item = snapshotStatItem(resp, name);
      if (!item || item.value == null || item.value === '') return null;
      const count = Number(item.value);
      if (!Number.isFinite(count) || count < 0) return null;
      const timestamp = Number(item.timestamp);
      return {
        count,
        timestamp: Number.isFinite(timestamp) && timestamp > 0 ? timestamp : null,
      };
    }

    /**
     * Read criminaloffenses and vandalism from a historical now-7d lookup.
     * Torn omits a stat when its value is 0, so a successful payload with
     * criminaloffenses and no vandalism entry means vandalism is 0.
     * Missing criminaloffenses, personalstats null, or an unreadable entry stays unknown.
     */
    function parseRecentCrimesSnapshot(resp) {
      if (!resp || resp.personalstats == null) return null;
      const offenses = readSnapshotStat(resp, 'criminaloffenses');
      if (!offenses) return null;
      let vandalismCount = 0;
      let vandalismTs = null;
      if (snapshotStatItem(resp, 'vandalism') !== undefined) {
        const vandalism = readSnapshotStat(resp, 'vandalism');
        if (!vandalism) return null;
        vandalismCount = vandalism.count;
        vandalismTs = vandalism.timestamp;
      }
      const stamps = [offenses.timestamp, vandalismTs].filter((ts) => ts != null);
      return {
        count: offenses.count,
        vandalism: vandalismCount,
        timestamp: stamps.length ? Math.min.apply(null, stamps) : null,
      };
    }

    function currentStat(cur, name) {
      if (!cur || !Object.prototype.hasOwnProperty.call(cur, name) || cur[name] == null || cur[name] === '') return null;
      const n = Number(cur[name]);
      return Number.isFinite(n) ? n : null;
    }

    function currentVandalism(cur) {
      if (cur && Object.prototype.hasOwnProperty.call(cur, 'vandalism') && cur.vandalism != null && cur.vandalism !== '') {
        return currentStat(cur, 'vandalism');
      }
      // Cached or freshly parsed current stats may omit a zero vandalism count.
      if (currentStat(cur, 'criminaloffenses') != null) return 0;
      return null;
    }

    function recentCrimesDelta(cur, snapshot, nowSec) {
      const nowCount = currentStat(cur, 'criminaloffenses');
      const nowVandalism = currentVandalism(cur);
      if (nowCount == null || nowVandalism == null) return null;
      if (!snapshot || snapshot.count == null) return null;
      const snapVandalism = snapshot.vandalism != null && Number.isFinite(Number(snapshot.vandalism))
        ? Number(snapshot.vandalism)
        : 0;
      const offenseRise = nowCount - Number(snapshot.count);
      const vandalismRise = nowVandalism - snapVandalism;
      if (!Number.isFinite(offenseRise) || !Number.isFinite(vandalismRise) || offenseRise < 0 || vandalismRise < 0) return null;
      const delta = offenseRise - vandalismRise;
      if (!Number.isFinite(delta) || delta < 0) return null;
      return delta;
    }

    function recentCrimesNeedsRefresh(raw, nowSec) {
      if (!raw || raw.hasV2 === false || raw.version === 'v1') return false;
      const now = nowSec != null ? Number(nowSec) : Math.floor(Date.now() / 1000);
      const lookupDay = utcDateKey(raw.offenses7dFetchedAt);
      const today = utcDateKey(now);
      if (!lookupDay || !today || lookupDay !== today) return true;
      if (raw.offenses7dRule !== RECENT_CRIMES_RULE) return true;
      const curCount = currentStat(raw.cur, 'criminaloffenses');
      const curVandalism = currentVandalism(raw.cur);
      if (curCount == null || raw.offenses7dNow == null || Number(curCount) !== Number(raw.offenses7dNow)) return true;
      if (curVandalism == null || raw.offenses7dVandalismNow == null || Number(curVandalism) !== Number(raw.offenses7dVandalismNow)) return true;
      return false;
    }

    /**
     * Hide only Crimes 2.0 players whose known recent rise, excluding vandalism,
     * is under 50. Exactly 50 stays visible. Unknown, missing, and Crimes 1.0 stay visible.
     */
    function passesRecentCrimesFilter(row, hideUnder85) {
      if (hideUnder85 === false) return true;
      const est = row && row.estimate;
      if (!est) return true;
      if (isCrimesV1Estimate(est)) return true;
      if (est.offenses7d == null || !Number.isFinite(Number(est.offenses7d))) return true;
      return Number(est.offenses7d) >= RECENT_CRIMES_MIN;
    }

    function normalizeMax(maxWarrant) {
      return maxWarrant == null || maxWarrant === Infinity || !Number.isFinite(Number(maxWarrant)) ? Infinity : Number(maxWarrant);
    }

    /**
     * Is this estimate a hit worth spending the 2 extra Deep Check calls on?
     * Slider at Any: mid >= $100k. Otherwise: minWarrant <= mid <= maxWarrant.
     * Only scanned Crimes 2.0 players that are not already deep and not in Jail/Federal.
     */
    function shouldAutoDeepCheck(est, opts) {
      const o = opts || {};
      if (!o.enabled) return false;
      if (!est || est.status !== 'ok' || est.tier === 'reset') return false;
      if (isCrimesV1Estimate(est)) return false;
      if (est.mid == null || !Number.isFinite(Number(est.mid))) return false;
      if (est.hasSkills && est.hasPre) return false;
      if (est.fastSkipped) return false;
      const mid = Number(est.mid);
      const minW = Number(o.minWarrant) > 0 ? Number(o.minWarrant) : 0;
      const maxW = normalizeMax(o.maxWarrant);
      if (minW <= 0 && maxW === Infinity) return mid >= AUTO_DEEP_ANY_MIN;
      return mid >= minW && mid <= maxW;
    }

    function cleanSavedTarget(t) {
      if (!t || t.id == null) return null;
      const id = String(t.id);
      if (!/^\d{1,10}$/.test(id)) return null;
      const num = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Number(v));
      return {
        id,
        name: String(t.name || ('Player ' + id)).replace(/\s+/g, ' ').trim().slice(0, 40) || ('Player ' + id),
        savedAt: Number(t.savedAt) || 0,
        tier: typeof t.tier === 'string' ? t.tier : 'unscanned',
        tierLabel: typeof t.tierLabel === 'string' ? t.tierLabel : '',
        mid: num(t.mid),
        low: num(t.low),
        high: num(t.high),
        daysSinceJail: num(t.daysSinceJail),
        totalOffenses: num(t.totalOffenses),
        domStatus: typeof t.domStatus === 'string' ? t.domStatus : 'Okay',
        version: t.version === 'v1' || t.v1Prior ? 'v1' : (typeof t.version === 'string' ? t.version : ''),
        v1Prior: !!t.v1Prior,
      };
    }

    /** Validate, dedupe by id (latest savedAt wins) and sort by mid warrant high -> low. */
    function normalizeSavedTargets(list) {
      const byId = {};
      (Array.isArray(list) ? list : []).forEach((raw) => {
        const t = cleanSavedTarget(raw);
        if (!t) return;
        if (!byId[t.id] || t.savedAt >= byId[t.id].savedAt) byId[t.id] = t;
      });
      return sortSavedTargets(Object.keys(byId).map((k) => byId[k]));
    }

    function sortSavedTargets(list) {
      return list.slice().sort((a, b) => {
        const am = a.mid == null ? -1 : a.mid;
        const bm = b.mid == null ? -1 : b.mid;
        if (bm !== am) return bm - am;
        return (b.savedAt || 0) - (a.savedAt || 0);
      });
    }

    /** Build a saved-target record from a row/profile estimate. */
    function savedTargetFromEstimate(id, name, est, domStatus, savedAt) {
      return cleanSavedTarget({
        id, name, savedAt: savedAt || Date.now(),
        tier: est ? est.tier : 'unscanned',
        tierLabel: est ? est.tierLabel : '',
        mid: est ? est.mid : null,
        low: est ? est.low : null,
        high: est ? est.high : null,
        daysSinceJail: est ? est.daysSinceJail : null,
        totalOffenses: est ? est.totalOffenses : null,
        domStatus: domStatus || (est && est.domStatus) || 'Okay',
        version: est && est.version ? est.version : '',
        v1Prior: !!(est && est.v1Prior),
      });
    }

    /** Add or update (dedupe by id). Returns a new sorted list. */
    function addSavedTarget(list, target) {
      const t = cleanSavedTarget(target);
      const rest = normalizeSavedTargets(list).filter((x) => !t || x.id !== t.id);
      return normalizeSavedTargets(t ? rest.concat([t]) : rest);
    }

    function removeSavedTarget(list, id) {
      return normalizeSavedTargets(list).filter((x) => x.id !== String(id));
    }

    function isSavedTarget(list, id) {
      return normalizeSavedTargets(list).some((x) => x.id === String(id));
    }

    /** Refresh a saved target's numbers from a newer estimate (keeps savedAt). */
    function refreshSavedTarget(list, id, est, domStatus) {
      const cur = normalizeSavedTargets(list).find((x) => x.id === String(id));
      if (!cur || !est) return normalizeSavedTargets(list);
      return addSavedTarget(list, savedTargetFromEstimate(id, cur.name, est, domStatus || cur.domStatus, cur.savedAt));
    }

    // ---- v1.4.0: Auto-scan helpers (pure, Node-tested) ----
    function normalizePlayerIdSet(ids) {
      const seen = {};
      const uniq = [];
      (Array.isArray(ids) ? ids : []).forEach((id) => {
        const s = String(id == null ? '' : id);
        if (!s || seen[s]) return;
        seen[s] = true;
        uniq.push(s);
      });
      uniq.sort();
      return uniq.join(',');
    }

    function playerIdSetChanged(prevIds, nextIds) {
      return normalizePlayerIdSet(prevIds) !== normalizePlayerIdSet(nextIds);
    }

    function autoScanCanStart(opts) {
      const o = opts || {};
      if (!o.isUserList) return false;
      if (!o.autoScan) return false;
      if (!o.hasKey) return false;
      if (o.hidden) return false;
      if (o.autoStoppedForView) return false;
      if (o.scanning) return false;
      return true;
    }

    function autoScanShouldPend(opts) {
      const o = opts || {};
      return !!(o.isUserList && o.autoScan && o.hasKey && o.hidden && !o.autoStoppedForView);
    }

    function scanWorkPaused(opts) {
      const o = opts || {};
      return !!(o.paused || o.autoPausedByHidden || o.hidden);
    }

    function apiRequestAllowed(opts) {
      return !(opts && opts.hidden);
    }

    function autoScanProgressPrefix(opts) {
      const o = opts || {};
      const busy = !!(o.scanning || o.deepRunning);
      if (o.hidden && (busy || o.pending)) return 'Paused (tab in background)';
      if (o.paused && busy) return 'Paused';
      if (o.scanning) return o.autoStarted ? 'Auto-scanning' : 'Scanning';
      if (o.deepRunning) return 'Deep-checking';
      return '';
    }

    function autoScanOnAttach(opts) {
      const o = Object.assign({ isUserList: true }, opts || {});
      if (o.hidden && autoScanShouldPend(o)) {
        return { start: false, pending: true, reason: 'hidden' };
      }
      if (autoScanCanStart(o)) return { start: true, pending: false, reason: 'start' };
      let reason = 'blocked';
      if (!o.isUserList) reason = 'not-user-list';
      else if (!o.autoScan) reason = 'disabled';
      else if (!o.hasKey) reason = 'unkeyed';
      else if (o.autoStoppedForView) reason = 'stopped';
      else if (o.scanning) reason = 'busy';
      return { start: false, pending: false, reason };
    }

    function autoScanOnVisibility(hidden, state) {
      const s = state || {};
      if (hidden) {
        return {
          hidden: true,
          autoPausedByHidden: true,
          pending: !!(s.pending || s.scanning || autoScanShouldPend(Object.assign({}, s, { hidden: true, isUserList: s.isUserList !== false }))),
          resume: false,
          startPending: false,
        };
      }
      const next = Object.assign({}, s, { hidden: false, autoPausedByHidden: false });
      return {
        hidden: false,
        autoPausedByHidden: false,
        pending: false,
        resume: !!(s.scanning || s.deepRunning),
        startPending: !!(s.pending && autoScanCanStart(Object.assign({}, next, { scanning: false }))),
      };
    }

    function autoScanOnStop() {
      return { autoStoppedForView: true, pending: false, start: false };
    }

    function autoScanOnManualScan() {
      return { autoStoppedForView: false };
    }

    function autoScanOnListChange(prevIds, nextIds, applyingDom) {
      if (applyingDom) {
        return { retrigger: false, autoStoppedForViewUnchanged: true, viewKey: normalizePlayerIdSet(prevIds) };
      }
      const changed = playerIdSetChanged(prevIds, nextIds);
      return {
        retrigger: changed,
        autoStoppedForView: changed ? false : undefined,
        viewKey: normalizePlayerIdSet(nextIds),
      };
    }

    function autoScanOnToggle(enabled, state) {
      const s = state || {};
      const on = !!enabled;
      return {
        autoScan: on,
        stopAutoStarted: !on && !!s.autoStarted && !!(s.scanning || s.deepRunning),
        pending: on ? !!s.pending : false,
      };
    }

    const DIAG_RING_MAX = 10;
    const FEEDBACK_XID = '2133812';
    const FEEDBACK_URL = 'https://www.torn.com/messages.php#/p=compose&XID=2133812';

    function jsonSafeNumber(v, fallback) {
      if (v === Infinity || v === 'Infinity') return fallback;
      if (v == null || v === '') return fallback;
      const n = Number(v);
      if (!Number.isFinite(n)) return fallback;
      return n;
    }

    /**
     * Redact API secrets from a string, or recursively from arrays/objects.
     * Never returns the raw key, key= query values, or ApiKey header tokens.
     */
    function sanitizeDiagnosticsText(value, apiKey) {
      if (value == null) return value;
      if (Array.isArray(value)) {
        return value.map((item) => sanitizeDiagnosticsText(item, apiKey));
      }
      if (typeof value === 'object') {
        const out = {};
        const keys = Object.keys(value);
        for (let i = 0; i < keys.length; i++) {
          out[keys[i]] = sanitizeDiagnosticsText(value[keys[i]], apiKey);
        }
        return out;
      }
      if (typeof value !== 'string') return value;

      let s = value;
      const secret = String(apiKey || '').trim();
      if (secret) s = s.split(secret).join('[redacted]');
      s = s.replace(/([?&])key=[^&#\s]*/gi, '$1key=[redacted]');
      s = s.replace(/(^|[^A-Za-z0-9_])key=[^&#\s]*/gi, '$1key=[redacted]');
      s = s.replace(/(Authorization\s*:\s*ApiKey\s+)[^\s]+/gi, '$1[redacted]');
      s = s.replace(/\bApiKey\s+[A-Za-z0-9._~+/=-]{8,}/g, 'ApiKey [redacted]');
      return s;
    }

    /** pathname + query with any key= parameter removed entirely. */
    function sanitizePageLocation(pathname, search) {
      let path = String(pathname || '');
      let query = search == null ? '' : String(search);
      if (!query && path.indexOf('?') >= 0) {
        const idx = path.indexOf('?');
        query = path.slice(idx);
        path = path.slice(0, idx);
      }
      if (query.charAt(0) === '?') query = query.slice(1);
      const kept = [];
      if (query) {
        const parts = query.split('&');
        for (let i = 0; i < parts.length; i++) {
          const part = parts[i];
          if (!part) continue;
          let name = part.split('=')[0] || '';
          try { name = decodeURIComponent(name); } catch (e) { /* keep raw name */ }
          if (String(name).toLowerCase() === 'key') continue;
          kept.push(part);
        }
      }
      return path + (kept.length ? '?' + kept.join('&') : '');
    }

    function createDiagRing(limit) {
      const max = Math.max(1, Number(limit) || DIAG_RING_MAX);
      const buf = [];
      return {
        max,
        push(entry, apiKey) {
          const src = entry && typeof entry === 'object' ? entry : { message: String(entry || '') };
          const clean = {
            time: src.time ? String(src.time) : new Date().toISOString(),
            source: sanitizeDiagnosticsText(String(src.source || 'angler'), apiKey),
            code: src.code == null || src.code === '' ? '' : sanitizeDiagnosticsText(String(src.code), apiKey),
            message: sanitizeDiagnosticsText(String(src.message || ''), apiKey),
          };
          buf.push(clean);
          while (buf.length > max) buf.shift();
          return clean;
        },
        list() {
          return buf.slice();
        },
        size() {
          return buf.length;
        },
      };
    }

    function buildDiagnostics(input) {
      const i = input && typeof input === 'object' ? input : {};
      const envIn = i.env && typeof i.env === 'object' ? i.env : {};
      const setIn = i.settings && typeof i.settings === 'object' ? i.settings : {};
      const rangeIn = setIn.sliderRange && typeof setIn.sliderRange === 'object' ? setIn.sliderRange : {};
      const domIn = i.dom && typeof i.dom === 'object' ? i.dom : {};
      const scanIn = i.scan && typeof i.scan === 'object' ? i.scan : {};
      const statusCounts = {};
      if (domIn.statusCounts && typeof domIn.statusCounts === 'object') {
        const sk = Object.keys(domIn.statusCounts);
        for (let n = 0; n < sk.length; n++) {
          statusCounts[sk[n]] = Number(domIn.statusCounts[sk[n]]) || 0;
        }
      }
      const sample = Array.isArray(domIn.sampleRowClasses)
        ? domIn.sampleRowClasses.map((x) => String(x))
        : [];
      const recent = Array.isArray(i.recentErrors) ? i.recentErrors.slice(-DIAG_RING_MAX) : [];
      const cacheHours = setIn.cacheHours != null ? setIn.cacheHours : setIn.cacheTtlHours;
      const maxRaw = rangeIn.maxWarrant != null ? rangeIn.maxWarrant : setIn.maxWarrant;
      const minRaw = rangeIn.minWarrant != null ? rangeIn.minWarrant : setIn.minWarrant;

      return {
        script: 'Angler',
        version: VERSION,
        timestamp: i.timestamp || new Date().toISOString(),
        env: {
          page: sanitizePageLocation(envIn.page || '', ''),
          viewport: String(envIn.viewport || ''),
          userAgent: String(envIn.userAgent || ''),
          isPDA: !!envIn.isPDA,
          storageBackend: envIn.storageBackend === 'GM' ? 'GM' : 'localStorage',
          hasApiKey: !!envIn.hasApiKey,
        },
        settings: {
          fastScan: !!setIn.fastScan,
          autoScan: setIn.autoScan !== false,
          autoDeepCheck: setIn.autoDeepCheck !== false,
          reqPerMin: jsonSafeNumber(setIn.reqPerMin, DEFAULT_SETTINGS.reqPerMin),
          cacheHours: jsonSafeNumber(cacheHours, DEFAULT_SETTINGS.cacheTtlHours),
          fastSkipRecentJail: !!setIn.fastSkipRecentJail,
          okayOnly: !!setIn.okayOnly,
          hideNotWorthIt: !!setIn.hideNotWorthIt,
          hideV1: !!setIn.hideV1,
          hideTraveling: setIn.hideTraveling !== false,
          minDaysSinceJail: normalizeMinDaysSinceJail(setIn.minDaysSinceJail),
          hideRecentArrests: setIn.hideRecentArrests !== false,
          hideInactive30d: setIn.hideInactive30d !== false,
          hideUnder85Crimes7d: setIn.hideUnder85Crimes7d !== false,
          shareTelemetry: setIn.shareTelemetry === true,
          sortBy: String(setIn.sortBy || 'original'),
          sliderRange: {
            minWarrant: jsonSafeNumber(minRaw, 0),
            maxWarrant: (maxRaw === Infinity || maxRaw === 'Infinity' || maxRaw == null || maxRaw === '')
              ? null
              : jsonSafeNumber(maxRaw, null),
          },
        },
        dom: {
          listFound: !!domIn.listFound,
          rowCount: Number(domIn.rowCount) || 0,
          visibleCount: Number(domIn.visibleCount) || 0,
          hiddenCount: Number(domIn.hiddenCount) || 0,
          statusCounts,
          sampleRowClasses: sample,
        },
        scan: {
          scanning: !!scanIn.scanning,
          paused: !!scanIn.paused,
          autoStoppedForView: !!scanIn.autoStoppedForView,
          autoPausedByHidden: !!scanIn.autoPausedByHidden,
          deepRunning: !!scanIn.deepRunning,
          cacheSize: Number(scanIn.cacheSize) || 0,
          cacheHits: Number(scanIn.cacheHits) || 0,
          savedCount: Number(scanIn.savedCount) || 0,
          rateWindowUsed: Number(scanIn.rateWindowUsed) || 0,
        },
        recentErrors: recent.map((ev) => ({
          time: ev && ev.time ? String(ev.time) : '',
          source: ev && ev.source ? String(ev.source) : '',
          code: ev && ev.code != null ? String(ev.code) : '',
          message: ev && ev.message ? String(ev.message) : '',
        })),
      };
    }

    function formatDiagnosticsJson(input, apiKey) {
      const built = buildDiagnostics(input);
      const clean = sanitizeDiagnosticsText(built, apiKey);
      return JSON.stringify(clean, null, 2);
    }

    // ---- v1.7.1: last_action from the profile selection (same scan call) ----
    const LAST_ACTION_FRESH_SEC = 15 * 60;
    const HIDE_INACTIVE_SEC = 30 * 86400;

    /**
     * Last-active filter is a simple on/off, default on. Older 1.7.1 saves are
     * mapped sensibly: hide_recent becomes off (never hide active players),
     * hide_inactive becomes on, and an explicit off stays off.
     */
    function normalizeHideInactive30d(saved) {
      const s = saved && typeof saved === 'object' ? saved : null;
      if (!s) return true;
      if (s.hideInactive30d === true || s.hideInactive30d === false) return s.hideInactive30d;
      if (s.lastActiveMode === 'off' || s.lastActiveMode === 'hide_recent') return false;
      if (s.lastActiveMode === 'hide_inactive') return true;
      return true;
    }

    function parseLastAction(resp) {
      const src = (resp && resp.profile && resp.profile.last_action)
        || (resp && resp.last_action)
        || null;
      if (!src || typeof src !== 'object') return null;
      const ts = Number(src.timestamp);
      if (!Number.isFinite(ts) || ts <= 0) return null;
      return {
        timestamp: ts,
        status: src.status ? String(src.status) : null,
      };
    }

    /**
     * Live age from the stored last_action timestamp. A cached timestamp is
     * still shown. Returns null only when the timestamp itself is missing.
     */
    function lastActionAgeSec(est, nowSec) {
      if (!est || est.lastActionTs == null) return null;
      const now = nowSec != null ? Number(nowSec) : Math.floor(Date.now() / 1000);
      const ts = Number(est.lastActionTs);
      if (!Number.isFinite(ts) || ts <= 0) return null;
      if (ts > now + 60) return null;
      return Math.max(0, now - ts);
    }

    function lastActionFetchIsFresh(est, nowSec) {
      if (!est) return false;
      const fetched = Number(est.lastActionFetchedAt) || 0;
      if (!fetched) return false;
      const now = nowSec != null ? Number(nowSec) : Math.floor(Date.now() / 1000);
      return now - fetched <= LAST_ACTION_FRESH_SEC;
    }

    function lastActionNeedsRefresh(est, nowSec) {
      if (!est || est.lastActionTs == null) return true;
      return !lastActionFetchIsFresh(est, nowSec);
    }

    function formatLastActiveAge(ageSec) {
      if (ageSec == null || !Number.isFinite(Number(ageSec))) return 'Last active: unknown';
      const age = Math.max(0, Number(ageSec));
      if (age < 60) return 'Last active: just now';
      if (age < 3600) return 'Last active: ' + Math.floor(age / 60) + 'm ago';
      if (age < 86400) return 'Last active: ' + Math.floor(age / 3600) + 'h ago';
      return 'Last active: ' + Math.floor(age / 86400) + 'd ago';
    }

    function lastActiveView(est, nowSec) {
      const ageSec = lastActionAgeSec(est, nowSec);
      const fresh = lastActionFetchIsFresh(est, nowSec);
      let label = formatLastActiveAge(ageSec);
      if (ageSec != null && !fresh) label += ' (cached)';
      return {
        known: ageSec != null,
        ageSec,
        fresh,
        label,
        status: est && est.lastActionStatus ? String(est.lastActionStatus) : null,
      };
    }

    /**
     * Last-active filter. On by default. Only hides scanned players whose
     * freshly fetched last action is more than 30 days ago. Unscanned rows,
     * unknown values, and stale cached values stay visible. Active players
     * are never hidden on stale data.
     */
    function passesLastActiveFilter(row, hideInactive30d, nowSec) {
      if (hideInactive30d === false) return true;
      if (!row || !row.estimate) return true;
      if (!lastActionFetchIsFresh(row.estimate, nowSec)) return true;
      const age = lastActionAgeSec(row.estimate, nowSec);
      if (age == null) return true;
      return age <= HIDE_INACTIVE_SEC;
    }

    /**
     * Keep a Filters panel inside the viewport. `anchor` is the button box.
     * Returns fixed-position left/top/width/maxHeight in CSS pixels.
     */
    function clampFiltersPanel(anchor, viewport, panel) {
      const vw = Math.max(0, Number(viewport && viewport.width) || 0);
      const vh = Math.max(0, Number(viewport && viewport.height) || 0);
      const margin = 8;
      const width = Math.min(
        Math.max(160, Number(panel && panel.width) || 280),
        Math.max(160, vw - margin * 2)
      );
      const height = Math.max(80, Number(panel && panel.height) || 240);
      const btnLeft = Number(anchor && anchor.left) || 0;
      const btnRight = Number(anchor && anchor.right) || btnLeft;
      const btnBottom = Number(anchor && anchor.bottom) || 0;
      let left = btnRight - width;
      if (left < margin) left = margin;
      if (left + width > vw - margin) left = Math.max(margin, vw - margin - width);
      let top = btnBottom + 4;
      const maxHeight = Math.max(120, vh - margin * 2);
      if (top + Math.min(height, maxHeight) > vh - margin) {
        top = Math.max(margin, vh - margin - Math.min(height, maxHeight));
      }
      if (top < margin) top = margin;
      return { left, top, width, maxHeight };
    }

    // ---- v1.7.1: recent arrests remembered on this device after an Arrest tap ----
    const RECENT_ARREST_HIDE_SEC = 48 * 3600;

    function nextUtcMidnightAfter(sec) {
      const t = Number(sec) || 0;
      return (Math.floor(t / 86400) + 1) * 86400;
    }

    function normalizeAttacksList(attacks) {
      if (Array.isArray(attacks)) return attacks;
      if (attacks && typeof attacks === 'object') {
        return Object.keys(attacks).map((k) => attacks[k]).filter(Boolean);
      }
      return [];
    }

    function buildRecentArrestIndex(sources) {
      const index = {};
      for (const src of Array.isArray(sources) ? sources : []) {
        const list = normalizeAttacksList(src && src.attacks);
        for (let i = 0; i < list.length; i++) {
          const a = list[i];
          if (!a || a.result !== 'Arrested') continue;
          const def = a.defender || {};
          const id = def.id != null ? String(def.id) : '';
          const ts = Number(a.ended || a.started) || 0;
          if (!id || ts <= 0) continue;
          const prev = index[id];
          if (prev && prev.ts >= ts) continue;
          const att = a.attacker || {};
          index[id] = {
            ts,
            by: att.name ? String(att.name) : null,
            byId: att.id != null ? Number(att.id) : null,
            source: (src && src.source) || 'own',
          };
        }
      }
      return index;
    }

    function mergeRecentArrestIndexes(a, b) {
      const out = Object.assign({}, a || {});
      for (const [id, rec] of Object.entries(b || {})) {
        if (!rec || !rec.ts) continue;
        if (!out[id] || Number(out[id].ts) < Number(rec.ts)) out[id] = rec;
      }
      return out;
    }

    function recentArrestStillActive(rec, nowSec, graceSec) {
      if (!rec || !rec.ts) return false;
      const now = Number(nowSec) || 0;
      const grace = graceSec != null ? Number(graceSec) : 2 * 3600;
      if (now < rec.ts) return false;
      if (now - rec.ts > RECENT_ARREST_HIDE_SEC) return false;
      return now < nextUtcMidnightAfter(nextUtcMidnightAfter(rec.ts)) + grace;
    }

    function recentArrestFor(index, id, nowSec) {
      if (!index || id == null) return null;
      const rec = index[String(id)];
      return recentArrestStillActive(rec, nowSec) ? rec : null;
    }

    function pruneRecentArrestIndex(index, nowSec) {
      const out = {};
      for (const [id, rec] of Object.entries(index || {})) {
        if (recentArrestStillActive(rec, nowSec)) out[id] = rec;
      }
      return out;
    }

    function formatArrestTimeUtc(ts) {
      const d = new Date((Number(ts) || 0) * 1000);
      if (isNaN(d.getTime())) return '';
      const hh = String(d.getUTCHours()).padStart(2, '0');
      const mm = String(d.getUTCMinutes()).padStart(2, '0');
      return hh + ':' + mm + ' TCT';
    }

    function recentArrestLabel(rec) {
      if (!rec) return '';
      return 'Arrested ' + formatArrestTimeUtc(rec.ts) + ' - warrant reset';
    }

    function recordLocalArrest(index, id, ts) {
      const out = Object.assign({}, index && typeof index === 'object' ? index : {});
      const sid = String(id == null ? '' : id);
      const when = Number(ts) || 0;
      if (!/^\d{1,10}$/.test(sid) || when <= 0) return out;
      const prev = out[sid];
      if (prev && Number(prev.ts) >= when) return out;
      out[sid] = { ts: when, source: 'local' };
      return out;
    }

    function attackTargetIdFromSearch(search) {
      const m = String(search || '').match(/[?&]user2ID=(\d+)/i);
      return m ? m[1] : null;
    }

    function looksLikeArrestOption(info) {
      const src = info && typeof info === 'object' ? info : {};
      const label = String(src.ariaLabel || src.title || src.value || src.text || '')
        .replace(/\s+/g, ' ')
        .trim();
      if (!label || label.length > 32) return false;
      if (/arrested/i.test(label)) return false;
      return /^arrest$/i.test(label) || (/\barrest\b/i.test(label) && !/\b(mug|leave|hospitalize|hospitalise)\b/i.test(label));
    }

    // ---- v1.7.1: routing + slider math (Node-tested) ----
    function twinSurfaceFromLocation(pathname, search) {
      const path = String(pathname || '').replace(/\/+$/, '') || '/';
      const q = String(search || '');
      if ((path === '/page.php' || path === '/loader.php') && /[?&]sid=UserList\b/i.test(q)) return 'userlist';
      if (path === '/profiles.php') return 'profile';
      if ((path === '/loader.php' || path === '/page.php') && /[?&]sid=attack\b/i.test(q)) return 'attack';
      return null;
    }

    // querySelector('a, b, c') returns the first match in document order, so a
    // parent such as #mainContainer wins over the intended inner host. Try
    // selectors in the listed priority instead.
    const ATTACK_BANNER_HOST_SELECTORS = [
      '#mainContainer > .content-wrapper',
      '.content-wrapper',
    ];
    const PROFILE_CARD_HOST_SELECTORS = [
      '.profile-wrapper',
      '#profileroot',
      '.content-wrapper',
    ];

    function queryFirstSelector(root, selectors) {
      if (!root || typeof root.querySelector !== 'function') return null;
      const list = Array.isArray(selectors) ? selectors : [];
      for (let i = 0; i < list.length; i++) {
        try {
          const found = root.querySelector(list[i]);
          if (found) return found;
        } catch (e) { /* ignore invalid selectors */ }
      }
      return null;
    }

    function isHorizontalFlexOrGrid(style) {
      const src = style && typeof style === 'object' ? style : {};
      const display = String(src.display || '');
      if (display.indexOf('flex') !== -1) {
        const dir = String(src.flexDirection || 'row');
        return dir === 'row' || dir === 'row-reverse';
      }
      if (display.indexOf('grid') !== -1) {
        const cols = String(src.gridTemplateColumns || '').trim();
        if (!cols || cols === 'none') return false;
        return cols.split(/\s+/).filter(Boolean).length > 1;
      }
      return false;
    }

    const RANGE_THUMB_PX = 28;

    function rangeIndexFromClientX(clientX, left, width, lastIdx, thumbPx) {
      const thumb = thumbPx != null ? Number(thumbPx) : RANGE_THUMB_PX;
      const usable = Math.max(1, Number(width) - thumb);
      const ratio = Math.min(1, Math.max(0, (Number(clientX) - Number(left) - thumb / 2) / usable));
      const last = Math.max(0, Number(lastIdx) || 0);
      return Math.round(ratio * last);
    }

    function chooseRangeHandle(opts) {
      const o = opts || {};
      const lo = Math.round(Number(o.lo) || 0);
      const hi = Math.round(Number(o.hi) || 0);
      const idx = Math.round(Number(o.idx) || 0);
      const lastIdx = Math.round(Number(o.lastIdx) || 0);
      if (lo !== hi) {
        const dLo = Math.abs(idx - lo);
        const dHi = Math.abs(idx - hi);
        if (dLo < dHi) return 'min';
        if (dHi < dLo) return 'max';
        return idx < lo ? 'min' : 'max';
      }
      if (lo <= 0) return 'max';
      if (lo >= lastIdx) return 'min';
      return null;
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
      VERSION,
      AUTO_DEEP_ANY_MIN,
      AUTO_SCAN_DEBOUNCE_MS,
      V1_MIN_DAYS,
      V1_PRIOR_MID,
      V1_PRIOR_LOW,
      V1_PRIOR_HIGH,
      V1_PRIOR_LOW_MULT,
      V1_PRIOR_HIGH_MULT,
      V1_PRIOR_NOTE,
      V1_CRIME_KEYS,
      V1_CRIME_LABELS,
      RANGE_LOW_MULT,
      RANGE_HIGH_MULT,
      THEFT_SFC_WEIGHT,
      THEFT_SFC_SKILL_MAX,
      VANDALISM_GRAFFITI_WEIGHT,
      VANDALISM_GRAFFITI_ARSON_MAX,
      TELEMETRY_FIELDS,
      isCrimesV1Estimate,
      v1PriorRange,
      readableV1CrimeTotal,
      parseCriminalRecordTotal,
      v1CrimesFromTotal,
      v1CacheHasReadableCrimeTotal,
      utcDateKey,
      utcDayStart,
      isSameUtcDay,
      isCurrentlyJailed,
      shouldStepBackSameDayJail,
      previousJailLookupTimestamp,
      resolveJailBaseline,
      isSearchForCashTheftProfile,
      normalizeTelemetryEndpoint,
      sanitizeNumericMap,
      buildTelemetryPayload,
      telemetryPayloadHasOnlyAllowlistedKeys,
      telemetryShouldSend,
      parseArrestPayout,
      parseV1CrimesBreakdown,
      normalizePlayerIdSet,
      playerIdSetChanged,
      autoScanCanStart,
      autoScanShouldPend,
      scanWorkPaused,
      apiRequestAllowed,
      autoScanProgressPrefix,
      autoScanOnAttach,
      autoScanOnVisibility,
      autoScanOnStop,
      autoScanOnManualScan,
      autoScanOnListChange,
      autoScanOnToggle,
      DIAG_RING_MAX,
      FEEDBACK_XID,
      FEEDBACK_URL,
      sanitizeDiagnosticsText,
      sanitizePageLocation,
      createDiagRing,
      buildDiagnostics,
      formatDiagnosticsJson,
      scanSkipDecision,
      isTravelingOrAbroad,
      classifyTravelHint,
      classifyTravelFromIcon,
      MIN_DAYS_SINCE_JAIL_OPTIONS,
      normalizeMinDaysSinceJail,
      isNeverJailedEstimate,
      passesMinDaysSinceJail,
      countActiveUserListFilters,
      shouldAutoDeepCheck,
      shouldAutoDeepCheckRow,
      rowPassesFilters,
      estimateFromRaw,
      daysSinceJailNow,
      FATAL_API_CODES,
      isFatalApiCode,
      fatalApiMessage,
      retryTornRequest,
      rollingWindowState,
      mergeCacheEntry,
      minimalMovePlan,
      playerIdsFromNodes,
      reorderPlayerNodes,
      compareRowIds,
      scanButtonsEnabled,
      runAbortableLoop,
      normalizeSavedTargets,
      sortSavedTargets,
      savedTargetFromEstimate,
      addSavedTarget,
      removeSavedTarget,
      isSavedTarget,
      refreshSavedTarget,
      CAT_KEYS,
      CAT_LABELS,
      CAT_WEIGHTS,
      FLAT_WEIGHT,
      WARRANT_RATE,
      STAT_LIST,
      DEFAULT_SETTINGS,
      mergeSettings,
      formatMoney,
      formatDays,
      formatNum,
      parsePersonalStatsArray,
      parseCrimesCat,
      estimateWarrant,
      filterAndSortRows,
      WARRANT_SCALE,
      formatScaleValue,
      normalizeRangeIndices,
      formatRangeLabel,
      RECENT_CRIMES_MIN,
      RECENT_CRIMES_RULE,
      recentCrimesRequestTimestamp,
      parseRecentCrimesSnapshot,
      recentCrimesDelta,
      recentCrimesNeedsRefresh,
      passesRecentCrimesFilter,
      parseLastAction,
      lastActionAgeSec,
      lastActionFetchIsFresh,
      lastActionNeedsRefresh,
      formatLastActiveAge,
      lastActiveView,
      clampFiltersPanel,
      normalizeHideInactive30d,
      passesLastActiveFilter,
      HIDE_INACTIVE_SEC,
      LAST_ACTION_FRESH_SEC,
      recordLocalArrest,
      attackTargetIdFromSearch,
      looksLikeArrestOption,
      normalizeAttacksList,
      buildRecentArrestIndex,
      mergeRecentArrestIndexes,
      recentArrestStillActive,
      recentArrestFor,
      pruneRecentArrestIndex,
      recentArrestLabel,
      nextUtcMidnightAfter,
      RECENT_ARREST_HIDE_SEC,
      twinSurfaceFromLocation,
      ATTACK_BANNER_HOST_SELECTORS,
      PROFILE_CARD_HOST_SELECTORS,
      queryFirstSelector,
      isHorizontalFlexOrGrid,
      rangeIndexFromClientX,
      chooseRangeHandle,
      RANGE_THUMB_PX,
      attachLastAction,
      BUG_REPORT_XID, BUG_REPORT_MAIL_URL, BUG_REPORT_RING_MAX, BUG_REPORT_STASH_MS,
      BUG_REPORT_DISCORD_URL, BUG_REPORT_DISCORD_HOST,
      redactBugText, redactBugUrl, createBugRing, formatBugReport, isFreshBugStash, isBugMailCompose,
      applyBugWhatHappened, buildBugReportPayload, interpretBugReportResponse, sendBugReport,
    };
  })();

  // Node.js export for unit tests
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Core;
    return;
  }

  // =====================================================================
  // BROWSER RUNTIME: Storage, HTTP, Rate-Limited Queue, Cache
  // =====================================================================
  const TAG = '[Angler]';
  const LS_PREFIX = 'twin:';
  const hasGM = (function () {
    try {
      if (typeof GM_getValue !== 'function' || typeof GM_setValue !== 'function') return false;
      const probe = GM_getValue('twin_settings');
      return !(probe && typeof probe.then === 'function');
    } catch (e) { return false; }
  }());
  const gmXhr = (typeof GM_xmlhttpRequest === 'function')
    ? GM_xmlhttpRequest
    : (typeof GM !== 'undefined' && (GM.xmlHttpRequest || GM.xmlhttpRequest)) || null;
  const pdaGet = typeof PDA_httpGet === 'function' ? PDA_httpGet : null;
  const PDA_KEY = '###PDA-APIKEY###';
  const pdaKeyAvailable = /^[A-Za-z0-9]{16}$/.test(PDA_KEY);
  const REQUEST_TIMEOUT_MS = 15000;
  const CACHE_SAVE_DEBOUNCE_MS = 1000;
  const RATE_WINDOW_MS = 60000;
  const MAX_CONCURRENT = 3;
  const RPM_STORE_KEY = 'twin:rpm';
  let storageWriteFailed = false;
  let cacheSaveTimer = null;
  let scanAbortCheck = () => false;
  let headerAuthRejected = false;

  function readLocal(k, fallback) {
    try {
      const raw = window.localStorage.getItem(LS_PREFIX + k);
      return raw == null ? fallback : JSON.parse(raw);
    } catch (e) {
      return fallback;
    }
  }
  const store = {
    get(k, fallback) {
      try {
        if (hasGM && typeof GM_getValue === 'function') {
          const v = GM_getValue(k);
          if (v && typeof v.then === 'function') return readLocal(k, fallback);
          if (v !== undefined) return v;
        }
      } catch (e) { /* fall through to localStorage */ }
      return readLocal(k, fallback);
    },
    set(k, v) {
      try {
        if (hasGM && typeof GM_setValue === 'function') {
          GM_setValue(k, v);
          return true;
        }
      } catch (e) { /* fall through to localStorage */ }
      try {
        window.localStorage.setItem(LS_PREFIX + k, JSON.stringify(v));
        return true;
      } catch (e) {
        storageWriteFailed = true;
        return false;
      }
    },
    del(k) {
      try {
        if (hasGM) {
          if (typeof GM_deleteValue === 'function') GM_deleteValue(k);
          else if (typeof GM_setValue === 'function') GM_setValue(k, undefined);
        }
      } catch (e) { /* ignore */ }
      try { window.localStorage.removeItem(LS_PREFIX + k); } catch (e) { /* ignore */ }
    },
  };

  // Storage keys stay twin_* so existing TWIN installs keep their API key, settings, cache, and saved targets.
  // Older v1.x builds stored the same data under tnic_* / dawe_*; copy those once into twin_* if needed.
  function migrateLegacy(newKey, oldKey, midKey) {
    const cur = store.get(newKey, undefined);
    if (cur !== undefined && cur !== null && cur !== '') return cur;
    if (midKey) {
      const mid = store.get(midKey, undefined);
      if (mid !== undefined && mid !== null && mid !== '') { store.set(newKey, mid); return mid; }
    }
    const old = store.get(oldKey, undefined);
    if (old !== undefined && old !== null && old !== '') { store.set(newKey, old); return old; }
    // localStorage fallback (Torn PDA without GM storage): older builds used a different key prefix.
    if (!hasGM) {
      for (const legacyPrefix of ['tnic:', 'dawe:']) {
        try {
          const raw = window.localStorage.getItem(legacyPrefix + oldKey);
          if (raw != null) { const v = JSON.parse(raw); if (v !== null && v !== '') { store.set(newKey, v); return v; } }
        } catch (e) { /* ignore */ }
      }
      if (midKey) {
        try {
          const raw = window.localStorage.getItem('tnic:' + midKey);
          if (raw != null) { const v = JSON.parse(raw); if (v !== null && v !== '') { store.set(newKey, v); return v; } }
        } catch (e) { /* ignore */ }
      }
    }
    return undefined;
  }
  let settings = Core.mergeSettings(migrateLegacy('twin_settings', 'dawe_settings', 'tnic_settings') || null);
  let cacheMap = loadCache();

  function loadCache() {
    const raw = migrateLegacy('twin_cache', 'dawe_cache', 'tnic_cache') || {};
    return raw && typeof raw === 'object' ? raw : {};
  }

  function saveCacheNow() {
    cacheSaveTimer = null;
    const keys = Object.keys(cacheMap);
    if (keys.length > 500) {
      keys.sort((a, b) => ((cacheMap[a] && cacheMap[a].ts) || 0) - ((cacheMap[b] && cacheMap[b].ts) || 0));
      for (let i = 0; i < keys.length - 450; i++) {
        delete cacheMap[keys[i]];
      }
    }
    store.set('twin_cache', cacheMap);
  }

  function saveCache() {
    if (cacheSaveTimer) return;
    cacheSaveTimer = setTimeout(saveCacheNow, CACHE_SAVE_DEBOUNCE_MS);
  }

  function flushCache() {
    if (cacheSaveTimer) {
      clearTimeout(cacheSaveTimer);
      saveCacheNow();
    }
  }

  function clearCache() {
    cacheMap = {};
    if (cacheSaveTimer) {
      clearTimeout(cacheSaveTimer);
      cacheSaveTimer = null;
    }
    store.del('twin_cache');
  }

  function getCachedEntry(playerId) {
    const entry = cacheMap[String(playerId)];
    if (!entry || !entry.ts) return null;
    const ttlMs = settings.cacheTtlHours * 3600 * 1000;
    if (Date.now() - entry.ts > ttlMs) {
      delete cacheMap[String(playerId)];
      return null;
    }
    return entry;
  }

  function setCachedEntry(playerId, entry) {
    const id = String(playerId);
    const incoming = Object.assign({ ts: Date.now() }, entry);
    cacheMap[id] = Core.mergeCacheEntry(cacheMap[id], incoming);
    saveCache();
  }

  function usableApiKey(value) {
    const key = String(value || '').trim();
    if (!key || key === PDA_KEY || key === '###PDA-APIKEY###') return '';
    return key;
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
    id: 'angler',
    name: 'Angler',
    version: Core.VERSION,
    stashKey: 'twin:bugReport',
    secrets: function () { return [getApiKey(), PDA_KEY, settings && settings.telemetryEndpoint]; },
    keyConfigured: function () { return !!getApiKey(); },
    state: function () {
      return {
        surface: twinActiveSurface || '',
        autoScan: !!(settings && settings.autoScan),
        fastScan: !!(settings && settings.fastScan),
        hideTraveling: !(settings && settings.hideTraveling === false),
        cache_count: cacheMap ? Object.keys(cacheMap).length : 0,
        saved_count: Array.isArray(savedTargets) ? savedTargets.length : 0,
      };
    },
  });

  function getApiKey() {
    const manual = usableApiKey(migrateLegacy('twin_api_key', 'dawe_api_key', 'tnic_api_key'));
    if (manual) return manual;
    if (settings.usePdaKey && pdaKeyAvailable) return PDA_KEY;
    return '';
  }

  function setApiKey(key) {
    const cleaned = usableApiKey(key);
    if (!cleaned) store.del('twin_api_key');
    else store.set('twin_api_key', cleaned);
  }

  function apiKeyStatusText() {
    const manual = usableApiKey(store.get('twin_api_key', ''));
    if (manual) return 'A Public Torn API key is saved on this device.';
    if (settings.usePdaKey && pdaKeyAvailable) return 'Using the Torn API key from Torn PDA.';
    return 'No Torn API key is saved. Angler needs a Public key.';
  }

  let twinKeyRefresh = function () {};

  function keyBannerHtml() {
    return '<div class="twin-key-banner" data-twin-key-banner' + (getApiKey() ? ' hidden' : '') + '>' +
      '<span>No Torn API key is saved on this browser. Angler needs a Public key.</span>' +
      '<button type="button" class="twin-btn twin-btn-primary" data-twin-set-key>Set Torn API Key</button>' +
      '</div>';
  }

  function bindKeyUi(root) {
    if (!root) return;
    root.querySelectorAll('[data-twin-set-key]').forEach((btn) => {
      if (btn.getAttribute('data-twin-bound') === '1') return;
      btn.setAttribute('data-twin-bound', '1');
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        openApiKeyModal();
      });
    });
  }

  function refreshKeyUi() {
    injectStyles();
    document.querySelectorAll('[data-twin-key-banner]').forEach((el) => {
      el.hidden = !!getApiKey();
    });
    document.querySelectorAll('[data-twin-key-btn]').forEach((btn) => {
      btn.textContent = getApiKey() ? 'API Key · On' : 'API Key';
    });
    const status = document.getElementById('twin-key-status');
    if (status) {
      status.textContent = apiKeyStatusText();
      status.classList.toggle('on', !!getApiKey());
    }
    refreshKeyPrompt();
  }

  function refreshKeyPrompt() {
    const existing = document.getElementById('twin-key-float');
    const panelVisible = !!(document.getElementById('twin-bar') || document.getElementById('twin-profile-card') || document.getElementById('twin-attack-banner'));
    if (getApiKey() || panelVisible) {
      if (existing) existing.remove();
      return;
    }
    if (existing) return;
    if (!document.body) return;
    injectStyles();
    const box = document.createElement('div');
    box.id = 'twin-key-float';
    box.className = 'twin-key-float';
    box.innerHTML = '<p>Angler needs a Public Torn API key on this browser.</p>' +
      '<button type="button" class="twin-btn twin-btn-primary" data-twin-set-key>Set Torn API Key</button>';
    document.body.appendChild(box);
    bindKeyUi(box);
  }

  function openApiKeyModal(onSaved) {
    injectStyles();
    const existing = document.getElementById('twin-key-modal');
    if (existing) existing.remove();
    const backdrop = document.createElement('div');
    backdrop.id = 'twin-key-modal';
    backdrop.className = 'twin-modal-backdrop';
    const savedKey = usableApiKey(store.get('twin_api_key', ''));
    backdrop.innerHTML = `
      <div class="twin-modal">
        <h3>Angler · Torn API Key</h3>
        <div class="twin-field">
          <label for="twin-key-modal-in">Torn API Key (Public)</label>
          <input id="twin-key-modal-in" class="twin-input" type="password" autocomplete="off" placeholder="16-character Torn API key" value="${escapeHtml(savedKey)}" />
          <span class="twin-sub">Public access is enough. The key stays on this device and is sent only to api.torn.com.</span>
          <span id="twin-key-status" class="twin-key-status${getApiKey() ? ' on' : ''}">${escapeHtml(apiKeyStatusText())}</span>
        </div>
        <div class="twin-modal-actions">
          <button type="button" class="twin-btn twin-btn-danger" id="twin-key-clear">Clear</button>
          <button type="button" class="twin-btn" id="twin-key-cancel">Cancel</button>
          <button type="button" class="twin-btn twin-btn-primary" id="twin-key-save">Save</button>
        </div>
      </div>
    `;
    document.body.appendChild(backdrop);
    const input = backdrop.querySelector('#twin-key-modal-in');
    const close = () => backdrop.remove();
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });
    backdrop.querySelector('#twin-key-cancel').addEventListener('click', close);
    backdrop.querySelector('#twin-key-clear').addEventListener('click', () => {
      setApiKey('');
      input.value = '';
      refreshKeyUi();
      if (typeof onSaved === 'function') onSaved();
      else twinKeyRefresh();
    });
    backdrop.querySelector('#twin-key-save').addEventListener('click', () => {
      const next = usableApiKey(input.value);
      if (next && !/^[A-Za-z0-9]{16}$/.test(next)) {
        backdrop.querySelector('#twin-key-status').textContent = 'A Torn API key is 16 letters and numbers.';
        return;
      }
      setApiKey(next);
      refreshKeyUi();
      close();
      if (typeof onSaved === 'function') onSaved();
      else twinKeyRefresh();
    });
    try { input.focus(); } catch (e) { /* ignore */ }
  }

  const diagRing = Core.createDiagRing();
  let liveUserListState = null;
  let twinActiveSurface = null;
  let twinSurfaceCleanup = null;
  let twinLastHref = '';

  function recordDiagEvent(source, code, message) {
    diagRing.push({
      time: new Date().toISOString(),
      source: source || 'angler',
      code: code == null ? '' : code,
      message: message == null ? '' : String(message),
    }, getApiKey());
    try { bugReporter.recordError(source || 'angler', message, code); } catch (e) { /* ignore */ }
  }

  function withTimeout(promise, timeoutMs, label) {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(label || 'Request timed out')), timeoutMs);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
  }

  function httpGetJson(url, timeoutMs, headers) {
    const timeout = timeoutMs || REQUEST_TIMEOUT_MS;
    const hdrs = Object.assign({ Accept: 'application/json' }, headers || {});
    if (gmXhr) {
      return new Promise((resolve, reject) => {
        gmXhr({
          method: 'GET',
          url,
          timeout,
          anonymous: true,
          headers: hdrs,
          onload(res) {
            try {
              resolve({ status: res.status, data: JSON.parse(res.responseText || '{}') });
            } catch (e) {
              reject(new Error('Invalid JSON (HTTP ' + res.status + ')'));
            }
          },
          onerror: () => reject(new Error('Network error')),
          ontimeout: () => reject(new Error('Request timed out')),
        });
      });
    }
    if (pdaGet) {
      let req;
      try {
        req = Promise.resolve(pdaGet(url, hdrs));
      } catch (e) {
        req = Promise.reject(e);
      }
      return withTimeout(req, timeout, 'Request timed out').then((res) => {
        const text = String((res && (res.responseText != null ? res.responseText : res.body)) || '{}');
        return { status: Number(res && res.status) || 200, data: JSON.parse(text) };
      });
    }
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = setTimeout(() => { if (ctrl) ctrl.abort(); }, timeout);
    return window.fetch(url, { headers: hdrs, signal: ctrl ? ctrl.signal : undefined })
      .then((r) => r.json().then((data) => ({ status: r.status, data })))
      .catch((e) => {
        if (e && (e.name === 'AbortError' || /abort/i.test(String(e.message || '')))) {
          throw new Error('Request timed out');
        }
        throw e;
      })
      .finally(() => clearTimeout(timer));
  }

  const twinHttpGetJson = httpGetJson;
  httpGetJson = function (url, timeoutMs, headers) {
    return twinHttpGetJson(url, timeoutMs, headers).then((res) => {
      try {
        const err = res && res.data && res.data.error;
        bugReporter.recordRequest({
          url: url,
          status: res && res.status,
          code: err && err.code,
          message: err ? (err.error || err.message || '') : '',
        });
      } catch (e) { /* ignore */ }
      return res;
    }, (err) => {
      try { bugReporter.recordRequest({ url: url, status: 0, message: err && err.message ? err.message : 'network' }); } catch (e) { /* ignore */ }
      throw err;
    });
  };

  function httpPostJson(url, body, timeoutMs) {
    const timeout = timeoutMs || REQUEST_TIMEOUT_MS;
    const payload = typeof body === 'string' ? body : JSON.stringify(body || {});
    const hdrs = { Accept: 'application/json', 'Content-Type': 'application/json' };
    if (gmXhr) {
      return new Promise((resolve, reject) => {
        gmXhr({
          method: 'POST',
          url,
          timeout,
          anonymous: true,
          headers: hdrs,
          data: payload,
          onload(res) {
            resolve({ status: res.status, data: res.responseText || '' });
          },
          onerror: () => reject(new Error('Network error')),
          ontimeout: () => reject(new Error('Request timed out')),
        });
      });
    }
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = setTimeout(() => { if (ctrl) ctrl.abort(); }, timeout);
    return window.fetch(url, {
      method: 'POST',
      headers: hdrs,
      body: payload,
      signal: ctrl ? ctrl.signal : undefined,
      credentials: 'omit',
    })
      .then((r) => r.text().then((data) => ({ status: r.status, data })))
      .catch((e) => {
        if (e && (e.name === 'AbortError' || /abort/i.test(String(e.message || '')))) {
          throw new Error('Request timed out');
        }
        throw e;
      })
      .finally(() => clearTimeout(timer));
  }

  function readSharedRpm() {
    try {
      const raw = window.localStorage.getItem(RPM_STORE_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch (e) {
      return [];
    }
  }

  function writeSharedRpm(stamps) {
    try {
      window.localStorage.setItem(RPM_STORE_KEY, JSON.stringify(stamps));
    } catch (e) {
      storageWriteFailed = true;
    }
  }

  // Rolling-minute limiter shared across tabs, with a small concurrent pool.
  const apiQueue = {
    backoffUntil: 0,
    inflight: 0,
    waiters: [],

    currentRpm() {
      return Core.rollingWindowState(readSharedRpm(), Date.now(), settings.reqPerMin, RATE_WINDOW_MS).count;
    },

    notify() {
      const next = this.waiters.shift();
      if (next) next();
    },

    async acquireSlot() {
      while (true) {
        if (scanAbortCheck()) {
          const err = new Error('Scan stopped');
          err.code = 'ABORTED';
          throw err;
        }
        if (typeof document !== 'undefined' && document.hidden) {
          await sleep(250);
          continue;
        }
        const now = Date.now();
        if (now < this.backoffUntil) {
          await sleep(Math.min(250, this.backoffUntil - now));
          continue;
        }
        if (this.inflight >= MAX_CONCURRENT) {
          await new Promise((resolve) => this.waiters.push(resolve));
          continue;
        }
        const cap = Math.min(90, Math.max(10, Number(settings.reqPerMin) || 45));
        const state = Core.rollingWindowState(readSharedRpm(), now, cap, RATE_WINDOW_MS);
        if (!state.allowed) {
          await sleep(Math.min(250, Math.max(25, state.waitMs)));
          continue;
        }
        this.inflight++;
        const stamps = state.live.concat([Date.now()]);
        writeSharedRpm(stamps);
        return;
      }
    },

    releaseSlot() {
      this.inflight = Math.max(0, this.inflight - 1);
      this.notify();
    },

    async fetchTorn(pathWithQuery) {
      const key = getApiKey();
      if (!key) {
        const err = new Error('No Torn API key configured');
        err.code = 'NO_KEY';
        throw err;
      }

      const data = await Core.retryTornRequest({
        shouldAbort: () => scanAbortCheck(),
        sleep,
        request: async () => {
          await this.acquireSlot();
          try {
            const sep = pathWithQuery.indexOf('?') >= 0 ? '&' : '?';
            const comment = 'comment=Angler';
            let url = 'https://api.torn.com' + pathWithQuery + sep + comment;
            let headers = { Accept: 'application/json' };
            if (!headerAuthRejected) {
              headers.Authorization = 'ApiKey ' + key;
            } else {
              url += '&key=' + encodeURIComponent(key);
            }
            let res;
            try {
              res = await httpGetJson(url, REQUEST_TIMEOUT_MS, headers);
            } catch (e) {
              const msg = String(e && e.message || e);
              const headerLikelyRejected = /header|unauthorized|forbidden|not (allowed|supported)|PDA/i.test(msg);
              if (!headerAuthRejected && headerLikelyRejected) {
                headerAuthRejected = true;
                url = 'https://api.torn.com' + pathWithQuery + sep + comment + '&key=' + encodeURIComponent(key);
                res = await httpGetJson(url, REQUEST_TIMEOUT_MS, { Accept: 'application/json' });
              } else {
                throw e;
              }
            }
            if (!headerAuthRejected && res && (res.status === 401 || res.status === 403) && !(res.data && res.data.error)) {
              headerAuthRejected = true;
              const fallbackUrl = 'https://api.torn.com' + pathWithQuery + sep + comment + '&key=' + encodeURIComponent(key);
              res = await httpGetJson(fallbackUrl, REQUEST_TIMEOUT_MS, { Accept: 'application/json' });
            }
            return (res && res.data) || {};
          } finally {
            this.releaseSlot();
          }
        },
      });
      if (data.error) {
        const code = Number(data.error.code);
        const msg = String(data.error.error || 'Torn API error');
        if (code === 5) this.backoffUntil = Date.now() + 15000;
        const err = new Error(Core.isFatalApiCode(code) ? Core.fatalApiMessage(code) : ('Torn API error ' + code + ': ' + msg));
        err.code = code;
        recordDiagEvent('api', code, err.message);
        throw err;
      }
      return data;
    },
  };

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  const inflightFetches = {};

  function liveNowSec() {
    return Math.floor(Date.now() / 1000);
  }

  function throwIfAborted() {
    if (scanAbortCheck()) {
      const err = new Error('Scan stopped');
      err.code = 'ABORTED';
      throw err;
    }
  }

  function writePartialCache(id, raw, flags) {
    setCachedEntry(id, {
      hasPre: !!(flags && flags.hasPre),
      hasSkills: !!(flags && flags.hasSkills),
      raw,
    });
  }

  async function resolveScanJailBaseline(id, jailedTs, domStatus, nowSec) {
    const original = Number(jailedTs) || 0;
    if (!Core.shouldStepBackSameDayJail(original, nowSec, domStatus)) {
      return {
        jailedTimestamp: original,
        originalJailedTimestamp: original,
        previousJailedTimestamp: null,
        jailGuardApplied: false,
      };
    }
    let lookupTs = Core.previousJailLookupTimestamp(original);
    if (lookupTs <= 0) {
      return {
        jailedTimestamp: 0,
        originalJailedTimestamp: original,
        previousJailedTimestamp: 0,
        jailGuardApplied: true,
      };
    }
    throwIfAborted();
    let prevTs = 0;
    const rPrev = await apiQueue.fetchTorn('/v2/user/' + id + '/personalstats?stat=' + Core.STAT_LIST + '&timestamp=' + lookupTs);
    prevTs = Core.parsePersonalStatsArray(rPrev).timestamps.jailed || 0;
    if (prevTs > 0 && Core.isSameUtcDay(prevTs, nowSec)) {
      lookupTs = Core.previousJailLookupTimestamp(Core.utcDayStart(nowSec));
      if (lookupTs > 0) {
        throwIfAborted();
        const rOlder = await apiQueue.fetchTorn('/v2/user/' + id + '/personalstats?stat=' + Core.STAT_LIST + '&timestamp=' + lookupTs);
        prevTs = Core.parsePersonalStatsArray(rOlder).timestamps.jailed || 0;
      }
    }
    const resolved = Core.resolveJailBaseline({
      jailedTimestamp: original,
      previousJailedTimestamp: prevTs,
      nowSec,
      domStatus,
    });
    return {
      jailedTimestamp: resolved.jailedTimestamp,
      originalJailedTimestamp: original,
      previousJailedTimestamp: resolved.previousJailedTimestamp,
      jailGuardApplied: true,
    };
  }

  /**
   * Fetch & compute a player's warrant estimate, reusing cache when fresh & deep enough.
   * opts: { deep: boolean, v1Crimes: boolean, domStatus: string, forceRefresh: boolean, fastSkipRecentJail: boolean }
   */
  async function fetchPlayerEstimate(playerId, opts) {
    const id = String(playerId);
    const o = Object.assign({
      deep: false,
      v1Crimes: false,
      domStatus: 'Okay',
      forceRefresh: false,
      fastSkipRecentJail: false,
      fetchRecentCrimes: false,
    }, opts || {});

    if (inflightFetches[id]) {
      const pending = inflightFetches[id];
      if ((pending.deep || !o.deep) && (pending.v1Crimes || !o.v1Crimes)) {
        const res = await pending.promise;
        const est = Core.estimateFromRaw(
          (getCachedEntry(id) && getCachedEntry(id).raw) || {},
          o.domStatus,
          liveNowSec()
        );
        return { estimate: res.estimate && res.estimate.tier === est.tier ? est : (res.estimate || est), fromCache: res.fromCache };
      }
      try { await pending.promise; } catch (e) { /* continue to deep fetch */ }
    }

    const work = fetchPlayerEstimateUncached(id, o);
    inflightFetches[id] = { deep: !!o.deep, v1Crimes: !!o.v1Crimes, promise: work };
    try {
      return await work;
    } finally {
      if (inflightFetches[id] && inflightFetches[id].promise === work) delete inflightFetches[id];
    }
  }

  async function fetchLatestStatsAndProfile(id) {
    const fetchedAt = liveNowSec();
    try {
      const combined = await apiQueue.fetchTorn(
        '/v2/user/' + id + '?selections=personalstats,profile,criminalrecord&stat=' + Core.STAT_LIST
      );
      const parsed = Core.parsePersonalStatsArray(combined);
      if (parsed && (parsed.hasV2 || Object.keys(parsed.map || {}).length)) {
        let lastAction = Core.parseLastAction(combined);
        if (!lastAction) lastAction = await fetchProfileLastAction(id);
        return {
          parsed,
          lastAction,
          criminalRecordTotal: Core.parseCriminalRecordTotal(combined),
          fetchedAt,
        };
      }
    } catch (e) {
      if (e && (e.code === 'ABORTED' || Core.isFatalApiCode(e.code))) throw e;
      recordDiagEvent('scan', e && e.code, 'combined personalstats+profile+criminalrecord failed, falling back');
    }
    const r1 = await apiQueue.fetchTorn('/v2/user/' + id + '/personalstats?stat=' + Core.STAT_LIST);
    const lastAction = await fetchProfileLastAction(id);
    return { parsed: Core.parsePersonalStatsArray(r1), lastAction, criminalRecordTotal: null, fetchedAt };
  }

  async function fetchProfileLastAction(id) {
    try {
      const prof = await apiQueue.fetchTorn('/v2/user/' + id + '?selections=profile');
      return Core.parseLastAction(prof);
    } catch (e) {
      if (e && (e.code === 'ABORTED' || Core.isFatalApiCode(e.code))) throw e;
      recordDiagEvent('scan', e && e.code, 'profile last_action unreadable');
      return null;
    }
  }

  async function fetchPlayerEstimateUncached(id, o) {
    const cached = !o.forceRefresh ? getCachedEntry(id) : null;
    const nowSec = liveNowSec();
    if (cached && cached.raw) {
      const cachedV1 = cached.raw.version === 'v1' || cached.raw.hasV2 === false;
      const cachedV1Breakdown = !!(cached.raw.v1Crimes && (cached.raw.v1Crimes.theft != null || cached.raw.v1Crimes.sell_illegal_goods != null));
      const satisfies = cachedV1
        ? (Core.v1CacheHasReadableCrimeTotal(cached.raw) && (!o.v1Crimes || cachedV1Breakdown))
        : (!o.deep || (cached.hasPre && cached.hasSkills));
      const staleSameDay = Core.shouldStepBackSameDayJail(
        cached.raw.originalJailedTimestamp || cached.raw.jailedTimestamp,
        nowSec,
        o.domStatus
      ) && cached.raw.jailGuardApplied !== true;
      if (satisfies && !staleSameDay) {
        if (Core.lastActionNeedsRefresh(cached.raw, nowSec)) {
          await refreshCachedLastAction(id, cached);
        }
        if (o.fetchRecentCrimes && Core.recentCrimesNeedsRefresh((getCachedEntry(id) || cached).raw, nowSec)) {
          await refreshCachedRecentCrimes(id, getCachedEntry(id) || cached, nowSec);
        }
        const fresh = getCachedEntry(id) || cached;
        const est = Core.estimateFromRaw(fresh.raw, o.domStatus, nowSec);
        return { estimate: est, fromCache: true };
      }
    }

    let cur = cached && cached.raw ? cached.raw.cur : null;
    let jailedTs = cached && cached.raw ? (cached.raw.originalJailedTimestamp || cached.raw.jailedTimestamp) : 0;
    let previousJailedTs = cached && cached.raw && cached.raw.previousJailedTimestamp != null
      ? cached.raw.previousJailedTimestamp
      : null;
    let jailGuardApplied = !!(cached && cached.raw && cached.raw.jailGuardApplied);
    let originalJailedTs = jailedTs;
    let hasV2 = cached && cached.raw ? cached.raw.hasV2 : true;
    let base = cached && cached.raw ? cached.raw.base : null;
    let pre = cached && cached.raw ? cached.raw.pre : null;
    let skills = cached && cached.raw ? cached.raw.skills : null;
    let version = cached && cached.raw ? cached.raw.version : null;
    let organizedCrimes = cached && cached.raw ? cached.raw.organizedCrimes : null;
    let v1Crimes = cached && cached.raw ? cached.raw.v1Crimes : null;
    let offenses7d = cached && cached.raw ? cached.raw.offenses7d : null;
    let offenses7dSnapshotTs = cached && cached.raw ? cached.raw.offenses7dSnapshotTs : null;
    let offenses7dNow = cached && cached.raw ? cached.raw.offenses7dNow : null;
    let offenses7dVandalismNow = cached && cached.raw ? cached.raw.offenses7dVandalismNow : null;
    let offenses7dRule = cached && cached.raw ? cached.raw.offenses7dRule : null;
    let offenses7dFetchedAt = cached && cached.raw ? cached.raw.offenses7dFetchedAt : null;
    const recentCrimesBits = () => ({ offenses7d, offenses7dSnapshotTs, offenses7dNow, offenses7dVandalismNow, offenses7dRule, offenses7dFetchedAt });
    let lastActionTs = cached && cached.raw ? cached.raw.lastActionTs : null;
    let lastActionFetchedAt = cached && cached.raw ? cached.raw.lastActionFetchedAt : null;
    let lastActionStatus = cached && cached.raw ? cached.raw.lastActionStatus : null;
    const lastActionBits = () => ({ lastActionTs, lastActionFetchedAt, lastActionStatus });

    try {
      throwIfAborted();
      // Call 1: latest personalstats + profile.last_action in the same request.
      if (cur && Core.lastActionNeedsRefresh({ lastActionTs, lastActionFetchedAt }, nowSec)) {
        const refreshed = await fetchProfileLastAction(id);
        if (refreshed) {
          lastActionTs = refreshed.timestamp;
          lastActionFetchedAt = liveNowSec();
          lastActionStatus = refreshed.status;
        }
      }

      if (!cur) {
        const latest = await fetchLatestStatsAndProfile(id);
        const p1 = latest.parsed;
        cur = p1.map;
        jailedTs = p1.timestamps.jailed || 0;
        originalJailedTs = jailedTs;
        hasV2 = p1.hasV2;
        if (latest.lastAction) {
          lastActionTs = latest.lastAction.timestamp;
          lastActionFetchedAt = latest.fetchedAt;
          lastActionStatus = latest.lastAction.status;
        }
        if (!hasV2 && !v1Crimes && latest.criminalRecordTotal != null) {
          v1Crimes = Core.v1CrimesFromTotal(latest.criminalRecordTotal);
        }
        writePartialCache(id, Object.assign({
          cur, base, pre, jailedTimestamp: jailedTs, originalJailedTimestamp: originalJailedTs, nowSec, skills, version, hasV2, organizedCrimes, v1Crimes,
        }, lastActionBits()), { hasPre: !!pre, hasSkills: !!skills });
      }

      if (!jailGuardApplied) {
        const guarded = await resolveScanJailBaseline(id, originalJailedTs || jailedTs, o.domStatus, nowSec);
        jailedTs = guarded.jailedTimestamp;
        originalJailedTs = guarded.originalJailedTimestamp;
        previousJailedTs = guarded.previousJailedTimestamp;
        jailGuardApplied = guarded.jailGuardApplied;
        if (jailGuardApplied) {
          base = null;
          pre = null;
        }
      } else if (previousJailedTs != null) {
        jailedTs = Number(previousJailedTs) || 0;
      }

      // Crimes 1.0: read the lifetime crime total so a true zero is not rated as the prior.
      // A missing or unreadable record is left unknown and keeps the prior.
      if (!hasV2) {
        if (Core.readableV1CrimeTotal(v1Crimes) == null) {
          try {
            throwIfAborted();
            const rec = await apiQueue.fetchTorn('/v2/user/' + id + '/criminalrecord');
            const total = Core.parseCriminalRecordTotal(rec);
            if (total != null) v1Crimes = Core.v1CrimesFromTotal(total);
          } catch (e) {
            if (e && e.code === 'ABORTED') throw e;
            recordDiagEvent('scan', e && e.code, 'criminalrecord unreadable');
          }
        }
        if (o.v1Crimes && !(v1Crimes && (v1Crimes.theft != null || v1Crimes.sell_illegal_goods != null))) {
          throwIfAborted();
          const rV1 = await apiQueue.fetchTorn('/v2/user/' + id + '/personalstats?cat=crimes');
          const pV1 = Core.parseCrimesCat(rV1);
          if (pV1.v1Crimes) v1Crimes = pV1.v1Crimes;
          version = pV1.version || 'v1';
          if (pV1.organizedCrimes != null) organizedCrimes = pV1.organizedCrimes;
        }
        const raw = Object.assign({
          cur, base: null, pre: null, jailedTimestamp: jailedTs, originalJailedTimestamp: originalJailedTs,
          previousJailedTimestamp: previousJailedTs, jailGuardApplied, nowSec, skills: null,
          version: 'v1', hasV2: false, organizedCrimes: organizedCrimes, v1Crimes: v1Crimes || null,
        }, lastActionBits());
        const est = Core.estimateFromRaw(raw, o.domStatus, nowSec);
        setCachedEntry(id, { hasPre: false, hasSkills: false, raw });
        return { estimate: est, fromCache: false };
      }

      // Optional fast-skip if jailed within last 24h (1 call!)
      const daysSince = jailedTs > 0 ? Math.max(0, (nowSec - jailedTs) / 86400) : null;
      if (!o.deep && o.fastSkipRecentJail && daysSince !== null && daysSince < 1) {
        const raw = Object.assign({
          cur, base: null, pre: null, jailedTimestamp: jailedTs, originalJailedTimestamp: originalJailedTs,
          previousJailedTimestamp: previousJailedTs, jailGuardApplied, nowSec, skills: null, version: 'v2', hasV2: true, fastSkipped: true, organizedCrimes,
        }, lastActionBits());
        const est = Core.estimateFromRaw(raw, o.domStatus, nowSec);
        setCachedEntry(id, { hasPre: false, hasSkills: false, raw });
        return { estimate: est, fromCache: false };
      }

      throwIfAborted();
      // Call 2: baseline at last jail snapshot (J + 3600)
      if (!base && jailedTs > 0) {
        const r2 = await apiQueue.fetchTorn('/v2/user/' + id + '/personalstats?stat=' + Core.STAT_LIST + '&timestamp=' + (jailedTs + 3600));
        base = Core.parsePersonalStatsArray(r2).map;
        writePartialCache(id, Object.assign({
          cur, base, pre, jailedTimestamp: jailedTs, originalJailedTimestamp: originalJailedTs,
          previousJailedTimestamp: previousJailedTs, jailGuardApplied, nowSec, skills, version: version || 'v2', hasV2, organizedCrimes,
        }, lastActionBits()), { hasPre: !!pre, hasSkills: !!skills });
      } else if (!base) {
        base = {};
      }

      throwIfAborted();
      // Call 3 (deep mode): reset-day baseline (J - 86400 + 3600)
      if (o.deep && !pre && jailedTs > 86400) {
        const r3 = await apiQueue.fetchTorn('/v2/user/' + id + '/personalstats?stat=' + Core.STAT_LIST + '&timestamp=' + (jailedTs - 86400 + 3600));
        pre = Core.parsePersonalStatsArray(r3).map;
        writePartialCache(id, Object.assign({
          cur, base, pre, jailedTimestamp: jailedTs, originalJailedTimestamp: originalJailedTs,
          previousJailedTimestamp: previousJailedTs, jailGuardApplied, nowSec, skills, version: version || 'v2', hasV2, organizedCrimes,
        }, lastActionBits()), { hasPre: !!pre, hasSkills: !!skills });
      }

      throwIfAborted();
      // Call 4 (deep mode): Crimes 2.0 skills + version
      if (o.deep && !skills && version !== 'v1') {
        const r4 = await apiQueue.fetchTorn('/v2/user/' + id + '/personalstats?cat=crimes');
        const p4 = Core.parseCrimesCat(r4);
        version = p4.version || 'v2';
        skills = p4.skills;
        organizedCrimes = p4.organizedCrimes;
        if (p4.v1Crimes) v1Crimes = p4.v1Crimes;
      }

      if (o.fetchRecentCrimes && hasV2) {
        const recent = await fetchRecentCrimesSnapshot(id, cur, nowSec);
        offenses7d = recent.offenses7d;
        offenses7dSnapshotTs = recent.offenses7dSnapshotTs;
        offenses7dNow = recent.offenses7dNow;
        offenses7dVandalismNow = recent.offenses7dVandalismNow;
        offenses7dRule = recent.offenses7dRule;
        offenses7dFetchedAt = recent.offenses7dFetchedAt;
      }

      const raw = Object.assign({
        cur,
        base,
        pre,
        jailedTimestamp: jailedTs,
        originalJailedTimestamp: originalJailedTs,
        previousJailedTimestamp: previousJailedTs,
        jailGuardApplied,
        nowSec,
        skills,
        version: version || 'v2',
        hasV2,
        fastSkipped: false,
        organizedCrimes,
        v1Crimes,
      }, lastActionBits(), recentCrimesBits());
      const est = Core.estimateFromRaw(raw, o.domStatus, nowSec);
      setCachedEntry(id, { hasPre: !!pre, hasSkills: !!skills, raw });
      return { estimate: est, fromCache: false };
    } catch (err) {
      if (cur) {
        writePartialCache(id, Object.assign({
          cur, base, pre, jailedTimestamp: jailedTs, originalJailedTimestamp: originalJailedTs,
          previousJailedTimestamp: previousJailedTs, jailGuardApplied, nowSec, skills, version, hasV2, organizedCrimes, v1Crimes,
        }, lastActionBits()), { hasPre: !!pre, hasSkills: !!skills });
      }
      throw err;
    }
  }

  async function fetchRecentCrimesSnapshot(id, cur, nowSec) {
    const empty = { offenses7d: null, offenses7dSnapshotTs: null, offenses7dNow: null, offenses7dVandalismNow: null, offenses7dRule: Core.RECENT_CRIMES_RULE, offenses7dFetchedAt: null };
    const offenseNow = cur && Object.prototype.hasOwnProperty.call(cur, 'criminaloffenses') ? Number(cur.criminaloffenses) : null;
    let vandalismNow = null;
    if (cur && Object.prototype.hasOwnProperty.call(cur, 'vandalism') && cur.vandalism != null && cur.vandalism !== '') {
      vandalismNow = Number(cur.vandalism);
    } else if (offenseNow != null && Number.isFinite(offenseNow)) {
      vandalismNow = 0;
    }
    if (offenseNow == null || !Number.isFinite(offenseNow) || vandalismNow == null || !Number.isFinite(vandalismNow)) return empty;
    try {
      throwIfAborted();
      const ts = Core.recentCrimesRequestTimestamp(nowSec);
      const resp = await apiQueue.fetchTorn('/v2/user/' + id + '/personalstats?stat=' + Core.STAT_LIST + '&timestamp=' + ts);
      const snapshot = Core.parseRecentCrimesSnapshot(resp);
      const delta = Core.recentCrimesDelta(cur, snapshot, nowSec);
      return {
        offenses7d: delta,
        offenses7dSnapshotTs: snapshot ? snapshot.timestamp : null,
        offenses7dNow: offenseNow,
        offenses7dVandalismNow: vandalismNow,
        offenses7dRule: Core.RECENT_CRIMES_RULE,
        offenses7dFetchedAt: nowSec,
      };
    } catch (e) {
      if (e && (e.code === 'ABORTED' || Core.isFatalApiCode(e.code))) throw e;
      recordDiagEvent('scan', e && e.code, '7-day criminaloffenses snapshot unreadable');
      return empty;
    }
  }

  async function refreshCachedRecentCrimes(id, cached, nowSec) {
    const entry = cached || getCachedEntry(id);
    if (!entry || !entry.raw || entry.raw.hasV2 === false || entry.raw.version === 'v1') return;
    const at = nowSec != null ? nowSec : liveNowSec();
    const recent = await fetchRecentCrimesSnapshot(id, entry.raw.cur, at);
    const raw = Object.assign({}, entry.raw, recent);
    setCachedEntry(id, { hasPre: !!entry.hasPre, hasSkills: !!entry.hasSkills, raw });
  }

  async function refreshCachedLastAction(id, cached) {
    const entry = cached || getCachedEntry(id);
    if (!entry || !entry.raw) return;
    const lastAction = await fetchProfileLastAction(id);
    if (!lastAction) return;
    const raw = Object.assign({}, entry.raw, {
      lastActionTs: lastAction.timestamp,
      lastActionFetchedAt: liveNowSec(),
      lastActionStatus: lastAction.status,
    });
    setCachedEntry(id, { hasPre: !!entry.hasPre, hasSkills: !!entry.hasSkills, raw });
  }

  async function fetchPlayerBounties(playerId) {
    try {
      const data = await apiQueue.fetchTorn('/v2/user/' + String(playerId) + '/bounties');
      const list = Array.isArray(data && data.bounties) ? data.bounties : [];
      return list;
    } catch (e) {
      return [];
    }
  }

  function recentArrestNoteHtml(id) {
    const rec = getRecentArrest(id);
    if (!rec) return '';
    return '<span class="twin-caution" title="Arrested since the last daily jailed snapshot. The warrant reset, so Arrest will not appear until the target becomes eligible again.">&#9940; ' + escapeHtml(Core.recentArrestLabel(rec)) + '</span>';
  }

  function lastActiveHtml(est) {
    if (!est) return '';
    const view = Core.lastActiveView(est, liveNowSec());
    const title = view.known
      ? (view.fresh
        ? 'Last action from Torn profile, age recomputed from the stored timestamp'
        : 'Cached last action. The age is recomputed from the stored timestamp. A stale value is not used to hide this player.')
      : 'Last activity is unknown. Rescan to refresh.';
    return '<span class="twin-last-active" title="' + escapeHtml(title) + '">' + escapeHtml(view.label) + '</span>';
  }

  // Local only: remember Arrest taps on this device. No attack-history API calls.
  const RECENT_ARRESTS_STORE_KEY = 'twin_recent_arrests';
  let recentArrests = (function loadRecentArrests() {
    try {
      const saved = migrateLegacy(RECENT_ARRESTS_STORE_KEY, null, null);
      return Core.pruneRecentArrestIndex(saved && typeof saved === 'object' ? saved : {}, liveNowSec());
    } catch (e) {
      return {};
    }
  })();
  const recentArrestListeners = [];

  function onRecentArrestsChange(fn) { recentArrestListeners.push(fn); }

  function getRecentArrest(id) {
    return Core.recentArrestFor(recentArrests, id, liveNowSec());
  }

  function rememberLocalArrest(targetId) {
    const id = String(targetId || '');
    if (!id) return;
    recentArrests = Core.pruneRecentArrestIndex(
      Core.recordLocalArrest(recentArrests, id, liveNowSec()),
      liveNowSec()
    );
    try { store.set(RECENT_ARRESTS_STORE_KEY, recentArrests); } catch (e) { /* ignore */ }
    recentArrestListeners.forEach((fn) => { try { fn(); } catch (err) { /* ignore */ } });
  }

  function arrestOptionInfoFromNode(node) {
    if (!node || node.nodeType !== 1) return null;
    const text = String(node.textContent || '').replace(/\s+/g, ' ').trim();
    return {
      text: text.length <= 32 ? text : '',
      ariaLabel: node.getAttribute ? node.getAttribute('aria-label') : '',
      title: node.getAttribute ? node.getAttribute('title') : '',
      value: node.value || '',
    };
  }

  function findArrestOptionNode(start) {
    let node = start && start.nodeType === 1 ? start : (start && start.parentElement);
    for (let i = 0; i < 6 && node; i++) {
      if (node.id && String(node.id).indexOf('twin-') === 0) return null;
      if (node.classList && String(node.className || '').indexOf('twin-') >= 0) return null;
      if (Core.looksLikeArrestOption(arrestOptionInfoFromNode(node))) return node;
      node = node.parentElement;
    }
    return null;
  }

  function watchAttackArrestTap(targetId) {
    if (!targetId || typeof document === 'undefined') return;
    let lastTapAt = 0;
    const onTap = (e) => {
      const hit = findArrestOptionNode(e && e.target);
      if (!hit) return;
      const now = Date.now();
      if (now - lastTapAt < 800) return;
      lastTapAt = now;
      rememberLocalArrest(targetId);
    };
    document.addEventListener('click', onTap, true);
    document.addEventListener('pointerup', onTap, true);
  }

  // =====================================================================
  // STYLES (Dark Torn-native UI, responsive for desktop & Torn PDA)
  // =====================================================================
  function injectStyles() {
    if (document.getElementById('twin-styles')) return;
    const style = document.createElement('style');
    style.id = 'twin-styles';
    style.textContent = `
.twin-box {
  background: #1e2024;
  border: 1px solid #353941;
  border-radius: 6px;
  color: #e4e6eb;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
  font-size: 12px;
  line-height: 1.4;
  box-sizing: border-box;
  margin: 8px 0;
  box-shadow: 0 2px 6px rgba(0,0,0,0.35);
  max-width: 100%;
  overflow: visible;
}
.twin-box * { box-sizing: border-box; }
.twin-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  background: #262930;
  border-bottom: 1px solid #353941;
  border-radius: 6px 6px 0 0;
}
.twin-box.twin-collapsed .twin-header { border-bottom: none; border-radius: 6px; }
.twin-box.twin-collapsed .twin-body { display: none; }
.twin-title {
  font-weight: 700;
  font-size: 13px;
  color: #f3f4f6;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.twin-header .twin-sub { white-space: normal; }
.twin-sub { color: #9ca3af; font-size: 11px; font-weight: 400; }
.twin-body { padding: 8px 10px; display: flex; flex-direction: column; gap: 8px; }
.twin-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; }
.twin-btn {
  background: #323741;
  color: #f3f4f6;
  border: 1px solid #484f5c;
  border-radius: 4px;
  padding: 4px 9px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}
.twin-btn:hover { background: #3e4451; }
.twin-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.twin-btn-primary { background: #2563eb; border-color: #3b82f6; color: #fff; }
.twin-btn-primary:hover { background: #1d4ed8; }
.twin-btn-danger { background: #991b1b; border-color: #b91c1c; color: #fff; }
.twin-btn-danger:hover { background: #7f1d1d; }
.twin-btn-sm { padding: 2px 7px; font-size: 11px; }
a.twin-btn { text-decoration: none; display: inline-flex; align-items: center; }
.twin-support { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.twin-diag-status { color: #fca5a5; font-size: 11px; line-height: 1.2; }
.twin-diag-status[hidden] { display: none; }
.twin-select, .twin-input {
  background: #141619;
  color: #e4e6eb;
  border: 1px solid #434956;
  border-radius: 4px;
  padding: 3px 6px;
  font-size: 12px;
}
.twin-check {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: #d1d5db;
  font-size: 11.5px;
  cursor: pointer;
  user-select: none;
}
.twin-status-text { color: #9ca3af; font-size: 11.5px; }
.twin-count { margin-left: auto; font-weight: 600; color: #cbd5e1; font-size: 11.5px; }
.twin-filters-wrap { position: relative; display: inline-flex; align-items: center; max-width: 100%; }
.twin-filters-btn.twin-filters-active { border-color: #3b82f6; color: #dbeafe; }
.twin-filters-panel {
  position: absolute;
  top: calc(100% + 4px);
  right: 0;
  left: auto;
  z-index: 30;
  min-width: min(260px, calc(100vw - 16px));
  width: min(92vw, 340px);
  max-width: calc(100vw - 16px);
  max-height: min(70vh, 520px);
  overflow: auto;
  background: #1c1f26;
  border: 1px solid #434956;
  border-radius: 6px;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  box-shadow: 0 8px 20px rgba(0,0,0,.4);
}
.twin-filters-panel[hidden] { display: none; }
.twin-filters-panel.twin-filters-placed {
  position: fixed;
  right: auto;
  z-index: 100000;
}
.twin-filters-panel .twin-check { display: flex; width: 100%; min-height: 32px; }
.twin-filters-field { display: flex; flex-direction: column; gap: 4px; }
.twin-filters-field label { color: #d1d5db; font-size: 11.5px; font-weight: 600; }
.twin-filters-field .twin-select { width: 100%; }
.twin-filters-help { color: #9ca3af; font-size: 11px; line-height: 1.35; }
.twin-filters-reset {
  align-self: flex-start;
  background: none;
  border: none;
  color: #93c5fd;
  padding: 0;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  text-decoration: underline;
}
@media (max-width: 640px) {
  .twin-filters-panel {
    right: 0;
    left: auto;
    width: min(92vw, 340px);
    max-width: calc(100vw - 16px);
  }
}

/* Dual-handle warrant range slider */
.twin-range { display: flex; flex-direction: column; gap: 4px; flex: 1 1 260px; min-width: 220px; max-width: 520px; padding: 2px 4px 0 4px; }
.twin-range-head { display: flex; align-items: center; gap: 8px; }
.twin-range-label { font-weight: 700; color: #f3f4f6; font-size: 12px; white-space: nowrap; }
.twin-range-reset { padding: 1px 7px; font-size: 10.5px; }
.twin-range-reset[hidden] { display: none; }
.twin-range-slider { position: relative; height: 44px; margin: 0 8px; padding: 0 6px; touch-action: none; -webkit-user-select: none; user-select: none; cursor: pointer; }
.twin-range-slider.twin-range-custom input[type="range"] { pointer-events: none !important; }
.twin-range-slider.twin-range-custom input[type="range"]::-webkit-slider-thumb { pointer-events: none; }
.twin-range-slider.twin-range-custom input[type="range"]::-moz-range-thumb { pointer-events: none; }
.twin-range-track, .twin-range-fill { position: absolute; top: 17px; height: 6px; border-radius: 3px; pointer-events: none; }
.twin-range-track { left: 0; right: 0; background: #3b404b; }
.twin-range-fill { background: linear-gradient(90deg, #3b82f6, #22d3ee); }
.twin-range input[type="range"] {
  position: absolute; left: 0; top: 0; width: 100%; height: 40px; margin: 0; padding: 0;
  -webkit-appearance: none; appearance: none; background: transparent; pointer-events: none; outline: none;
}
.twin-range input[type="range"]::-webkit-slider-runnable-track { background: transparent; height: 40px; border: none; }
.twin-range input[type="range"]::-moz-range-track { background: transparent; height: 40px; border: none; }
.twin-range input[type="range"]::-webkit-slider-thumb {
  -webkit-appearance: none; appearance: none; pointer-events: auto; cursor: grab;
  width: 28px; height: 28px; border-radius: 50%; margin-top: 6px;
  background: #f8fafc; border: 3px solid #3b82f6; box-shadow: 0 1px 4px rgba(0,0,0,0.6);
}
.twin-range input[type="range"]::-moz-range-thumb {
  pointer-events: auto; cursor: grab; box-sizing: border-box;
  width: 28px; height: 28px; border-radius: 50%;
  background: #f8fafc; border: 3px solid #3b82f6; box-shadow: 0 1px 4px rgba(0,0,0,0.6);
}
.twin-range-slider.twin-range-custom input[type="range"]::-moz-range-thumb { pointer-events: none; }
.twin-range input[type="range"]:focus-visible::-webkit-slider-thumb { box-shadow: 0 0 0 4px rgba(59,130,246,0.45); }
.twin-range input[type="range"]:focus-visible::-moz-range-thumb { box-shadow: 0 0 0 4px rgba(59,130,246,0.45); }
.twin-range-ticks { position: relative; height: 14px; margin: -4px 14px 0 14px; color: #6b7280; font-size: 10px; }
.twin-range-ticks span { position: absolute; top: 0; transform: translateX(-50%); white-space: nowrap; }

/* Tier badges */
.twin-tier {
  display: inline-block;
  padding: 1px 6px;
  border-radius: 3px;
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.3px;
  text-transform: uppercase;
  white-space: nowrap;
}
.twin-tier-high { background: #0e7490; color: #ecfeff; border: 1px solid #22d3ee; }
.twin-tier-worth { background: #166534; color: #dcfce7; border: 1px solid #22c55e; }
.twin-tier-maybe { background: #92400e; color: #fef3c7; border: 1px solid #f59e0b; }
.twin-tier-low { background: #374151; color: #d1d5db; border: 1px solid #4b5563; }
.twin-tier-reset { background: #7f1d1d; color: #fecaca; border: 1px solid #ef4444; }
.twin-tier-v1 { background: #3f3f46; color: #a1a1aa; border: 1px solid #52525b; }
.twin-c10 { background: #3f3f46; color: #e4e4e7; border: 1px solid #71717a; border-radius: 3px; padding: 1px 6px; font-size: 10.5px; font-weight: 700; letter-spacing: 0.3px; }
.twin-check-auto { font-weight: 700; color: #f3f4f6; }
.twin-tier-unscanned { background: #27272a; color: #9ca3af; border: 1px solid #3f3f46; }

/* UserList inline row pill & expandable drawer */
.twin-row-wrap {
  display: flex;
  flex-direction: column;
  width: 100%;
  padding: 4px 8px 5px 8px;
  background: #1a1c20;
  border-top: 1px dashed #2e323b;
  font-size: 11.5px;
  color: #e4e6eb;
}
.twin-row-pill {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  user-select: none;
}
.twin-row-pill:hover { opacity: 0.92; }
.twin-row-val { font-weight: 700; color: #f8fafc; }
.twin-row-meta { color: #9ca3af; }
.twin-last-active { color: #cbd5e1; font-size: 11px; }
.twin-filters-panel .twin-select { width: 100%; }
.twin-caution { color: #fbbf24; font-weight: 600; font-size: 11px; }
.twin-elig { color: #6b7280; font-size: 10.5px; font-style: italic; margin-left: auto; }
.twin-row-drawer {
  display: none;
  margin-top: 6px;
  padding: 7px 8px;
  background: #131518;
  border: 1px solid #2e323b;
  border-radius: 4px;
  font-size: 11.5px;
}
.twin-row-drawer.twin-open { display: block; }
.twin-pills { display: flex; flex-wrap: wrap; gap: 4px; margin: 4px 0; }
.twin-cat-pill {
  background: #262930;
  border: 1px solid #3b404b;
  border-radius: 3px;
  padding: 1px 6px;
  font-size: 11px;
  color: #d1d5db;
}
.twin-note-list { margin: 4px 0; padding-left: 16px; color: #cbd5e1; }
.twin-note-list li { margin: 1px 0; }
.twin-hidden-row { display: none !important; }

/* Save star + Saved Targets drawer */
.twin-star { background: transparent; border: 1px solid #4b5563; color: #9ca3af; border-radius: 4px; padding: 0 6px; font-size: 14px; line-height: 20px; cursor: pointer; margin-left: 2px; }
.twin-star:hover { border-color: #fbbf24; color: #fbbf24; }
.twin-star.twin-star-on { color: #fbbf24; border-color: #fbbf24; background: rgba(251,191,36,0.12); }
.twin-row-deepening { color: #93c5fd; font-size: 10.5px; font-style: italic; }
.twin-row-skipped { color: #9ca3af; font-style: italic; }
.twin-saved-btn.twin-saved-open { border-color: #fbbf24; color: #fde68a; }
.twin-saved-drawer { border: 1px solid #353941; border-radius: 4px; background: #141619; padding: 6px 8px; display: flex; flex-direction: column; gap: 4px; }
.twin-saved-drawer[hidden] { display: none; }
.twin-saved-head { display: flex; align-items: center; gap: 8px; justify-content: space-between; }
.twin-saved-item { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; padding: 4px 0; border-top: 1px dashed #2e323b; font-size: 11.5px; }
.twin-saved-item a { color: #93c5fd; text-decoration: none; }
.twin-saved-item a:hover { text-decoration: underline; }
.twin-saved-name { font-weight: 700; }
.twin-saved-attack { background: #7f1d1d; border: 1px solid #b91c1c; color: #fee2e2 !important; border-radius: 3px; padding: 0 6px; font-weight: 700; }
.twin-saved-remove { margin-left: auto; background: transparent; border: 1px solid #4b5563; color: #d1d5db; border-radius: 3px; cursor: pointer; padding: 0 6px; line-height: 18px; }
.twin-saved-remove:hover { border-color: #ef4444; color: #fca5a5; }

/* Profile card */
.twin-profile-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
  gap: 8px;
}
.twin-stat-card {
  background: #141619;
  border: 1px solid #2e323b;
  border-radius: 4px;
  padding: 6px 8px;
}
.twin-stat-label { font-size: 10.5px; color: #9ca3af; text-transform: uppercase; }
.twin-stat-val { font-size: 14px; font-weight: 700; color: #f9fafb; margin-top: 2px; }
.twin-bounty-box {
  background: #2a1c1c;
  border: 1px solid #7f1d1d;
  border-radius: 4px;
  padding: 6px 8px;
  color: #fecaca;
  font-size: 11.5px;
}

/* Attack banner */
.twin-attack-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  align-content: flex-start;
  align-self: flex-start;
  flex: 0 0 auto;
  gap: 8px;
  padding: 6px 10px;
  background: #1e2024;
  border: 1px solid #353941;
  border-radius: 6px;
  color: #e4e6eb;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
  font-size: 12px;
  margin: 6px 0;
  width: 100%;
  max-width: 100%;
  height: auto;
  min-height: 0;
  min-width: 0;
  box-sizing: border-box;
  clear: both;
  position: relative;
  z-index: 2;
}
.twin-attack-banner * { box-sizing: border-box; }
.content-wrapper:has(> #twin-attack-banner) {
  flex-wrap: wrap;
}
@media (max-width: 640px) {
  .twin-attack-banner {
    margin: 4px 0;
    padding: 6px 8px;
    font-size: 11.5px;
    gap: 6px;
  }
}

/* Settings Modal */
.twin-modal-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(0,0,0,0.65);
  z-index: 999999;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 12px;
}
.twin-modal {
  background: #1e2024;
  border: 1px solid #434956;
  border-radius: 8px;
  color: #e4e6eb;
  width: 100%;
  max-width: 420px;
  padding: 14px;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
  font-size: 12.5px;
  box-shadow: 0 8px 30px rgba(0,0,0,0.6);
}
.twin-modal h3 { margin: 0 0 10px 0; font-size: 15px; color: #f9fafb; }
.twin-field { display: flex; flex-direction: column; gap: 4px; margin-bottom: 10px; }
.twin-field label { font-weight: 600; font-size: 12px; color: #d1d5db; }
.twin-modal-actions { display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-end; margin-top: 12px; }
.twin-tos { width: 100%; border-collapse: collapse; margin: 8px 0 4px; font-size: 11px; }
.twin-tos caption { text-align: left; font-weight: 700; color: #f3f4f6; margin-bottom: 6px; }
.twin-tos th, .twin-tos td { border: 1px solid #353941; padding: 5px 7px; vertical-align: top; text-align: left; }
.twin-tos th { width: 34%; color: #d1d5db; background: #262930; }
.twin-tos td { color: #e4e6eb; }
.twin-key-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin: 8px 0 0;
  padding: 8px 10px;
  background: #3f2e10;
  border: 1px solid #c9a227;
  border-radius: 6px;
  color: #f6d98a;
}
.twin-key-banner[hidden] { display: none; }
.twin-key-banner .twin-btn { margin-left: auto; }
.twin-key-status { color: #d1d5db; font-size: 12px; }
.twin-key-status.on { color: #86efac; }
.twin-key-float {
  position: fixed;
  z-index: 999990;
  right: 12px;
  bottom: 12px;
  max-width: min(360px, calc(100vw - 24px));
  padding: 10px 12px;
  background: #1e2024;
  border: 1px solid #c9a227;
  border-radius: 8px;
  color: #f6d98a;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
  font-size: 12.5px;
  box-shadow: 0 8px 24px rgba(0,0,0,0.55);
}
.twin-key-float p { margin: 0 0 8px; color: #f6d98a; }
.twin-input { color: #f3f4f6; background: #15171a; }
`;
    document.head.appendChild(style);
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function flushRuntime() {
    flushCache();
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', flushRuntime);
    window.addEventListener('beforeunload', flushRuntime);
  }

  function tierBadgeHtml(tier, label) {
    const cls = 'twin-tier twin-tier-' + escapeHtml(tier || 'unscanned');
    return '<span class="' + cls + '">' + escapeHtml(label || 'Unscanned') + '</span>';
  }


  // =====================================================================
  // SAVED TARGETS (persisted; shared by User List drawer and Profile card)
  // =====================================================================
  let savedTargets = Core.normalizeSavedTargets(store.get('twin_saved', []));
  const savedListeners = [];

  function persistSavedTargets() {
    store.set('twin_saved', savedTargets);
    savedListeners.forEach((fn) => { try { fn(); } catch (e) { /* ignore */ } });
  }
  function onSavedTargetsChange(fn) { savedListeners.push(fn); }
  function isTargetSaved(id) { return Core.isSavedTarget(savedTargets, id); }
  function saveTarget(id, name, est, domStatus) {
    savedTargets = Core.addSavedTarget(savedTargets, Core.savedTargetFromEstimate(id, name, est, domStatus, Date.now()));
    persistSavedTargets();
  }
  function unsaveTarget(id) {
    savedTargets = Core.removeSavedTarget(savedTargets, id);
    persistSavedTargets();
  }
  function clearSavedTargets() {
    savedTargets = [];
    persistSavedTargets();
  }
  function refreshSavedIfPresent(id, est, domStatus) {
    if (!est || !isTargetSaved(id)) return;
    savedTargets = Core.refreshSavedTarget(savedTargets, id, est, domStatus);
    persistSavedTargets();
  }
  function starButtonHtml(id) {
    const on = isTargetSaved(id);
    return '<button type="button" class="twin-star' + (on ? ' twin-star-on' : '') + '" data-twin-star="' + escapeHtml(id) + '" title="' +
      (on ? 'Remove from Saved Targets' : 'Save to Saved Targets') + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + (on ? '★' : '☆') + '</button>';
  }
  function formatSavedTime(ts) {
    if (!ts) return '';
    try {
      return new Date(ts).toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' ET';
    } catch (e) {
      return new Date(ts).toLocaleString();
    }
  }

  // =====================================================================
  // SETTINGS MODAL
  // =====================================================================
  function openSettingsModal(onSaved) {
    injectStyles();
    const existing = document.getElementById('twin-settings-modal');
    if (existing) existing.remove();

    const backdrop = document.createElement('div');
    backdrop.id = 'twin-settings-modal';
    backdrop.className = 'twin-modal-backdrop';

    const savedKey = usableApiKey(store.get('twin_api_key', ''));
    const cacheCount = Object.keys(cacheMap).length;

    backdrop.innerHTML = `
      <div class="twin-modal">
        <h3>Angler — Torn Warrants &amp; Arrests · Settings</h3>
        <div class="twin-field">
          <label for="twin-key-in">Torn API Key (Public)</label>
          <input id="twin-key-in" class="twin-input" type="password" autocomplete="off" placeholder="16-character Torn API key" value="${escapeHtml(savedKey)}" />
          <span class="twin-sub">Public access is enough. Stored locally in your browser/Torn PDA. Never sent anywhere except api.torn.com.</span>
          <span id="twin-key-status" class="twin-key-status${getApiKey() ? ' on' : ''}">${escapeHtml(apiKeyStatusText())}</span>
        </div>
        ${pdaKeyAvailable ? `
        <div class="twin-field">
          <label class="twin-check">
            <input id="twin-pda-key" type="checkbox" ${settings.usePdaKey ? 'checked' : ''} />
            Use Torn PDA injected API key when manual key is blank
          </label>
        </div>` : ''}
        <div class="twin-field">
          <label for="twin-rpm-in">Rate Limit Throttle (requests / min, 10–90)</label>
          <input id="twin-rpm-in" class="twin-input" type="number" min="10" max="90" value="${settings.reqPerMin}" />
        </div>
        <div class="twin-field">
          <label for="twin-ttl-in">Cache TTL (hours, 0.5–72)</label>
          <input id="twin-ttl-in" class="twin-input" type="number" min="0.5" max="72" step="0.5" value="${settings.cacheTtlHours}" />
          <span class="twin-sub">Currently cached players: ${cacheCount}</span>
        </div>
        <div class="twin-field">
          <label class="twin-check twin-check-auto">
            <input id="twin-auto-scan-settings" type="checkbox" ${settings.autoScan ? 'checked' : ''} />
            Auto-scan the visible User List
          </label>
          <span class="twin-sub">Starts when the list loads or the result rows change. Turn off to scan only when you click Scan Visible. Saved immediately.</span>
        </div>
        <div class="twin-field">
          <label class="twin-check">
            <input id="twin-share-telemetry" type="checkbox" ${settings.shareTelemetry ? 'checked' : ''} />
            Share anonymous arrest calibration data (off by default)
          </label>
          <span class="twin-sub">Data shared: only anonymized arrest calibration payloads (<code>target_id</code>, <code>arrest_ts</code>, <code>actual_payout</code>, <code>pre_arrest_crime_deltas</code>, <code>days_since_jail</code>, <code>skills</code>, <code>crime_version</code>, <code>script_version</code>). Never your API key, username, or private logs.</span>
          <span class="twin-sub">Data storage &amp; purpose: used solely to calibrate Angler warrant accuracy. Nothing is sent unless this is on and a collector URL is set.</span>
          <label for="twin-telemetry-endpoint">Telemetry collector URL (optional, https)</label>
          <input id="twin-telemetry-endpoint" class="twin-input" type="url" autocomplete="off" placeholder="https://your-worker.example.workers.dev/v1/arrests" value="${escapeHtml(settings.telemetryEndpoint || '')}" />
        </div>
        <table class="twin-tos">
          <caption>API Terms of Service (required when a key is stored)</caption>
          <tr><th>Data Storage</th><td>Local by default (browser/Torn PDA storage for cache &amp; saved targets). If you opt in and set a collector URL, anonymized arrest calibration payloads are stored on that collector.</td></tr>
          <tr><th>Data Sharing</th><td>Nobody by default. Optional anonymous arrest telemetry only if you turn sharing on.</td></tr>
          <tr><th>Purpose</th><td>Personal use — estimating Detective Agency warrant rewards. Optional telemetry is used solely to calibrate Angler warrant accuracy. May automatically scan the visible User List; you can turn Auto-scan off.</td></tr>
          <tr><th>Key Storage</th><td>Stored locally only; sent only to api.torn.com</td></tr>
          <tr><th>Key Access Level</th><td>Public</td></tr>
        </table>
        <div class="twin-row" style="margin: 4px 0 8px;">
          ${supportButtonsHtml()}
        </div>
        <div class="twin-modal-actions">
          <button type="button" class="twin-btn twin-btn-danger" id="twin-clear-key">Clear</button>
          <button type="button" class="twin-btn twin-btn-danger" id="twin-clear-cache">Clear Cache</button>
          <button type="button" class="twin-btn" id="twin-cancel-settings">Cancel</button>
          <button type="button" class="twin-btn twin-btn-primary" id="twin-save-settings">Save</button>
        </div>
      </div>
    `;

    document.body.appendChild(backdrop);
    bindSupportButtons(backdrop);

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) backdrop.remove();
    });
    backdrop.querySelector('#twin-cancel-settings').addEventListener('click', () => backdrop.remove());
    backdrop.querySelector('#twin-clear-cache').addEventListener('click', () => {
      clearCache();
      backdrop.querySelector('#twin-clear-cache').textContent = 'Cache Cleared';
      if (typeof onSaved === 'function') onSaved({ cacheCleared: true });
    });
    backdrop.querySelector('#twin-clear-key').addEventListener('click', () => {
      setApiKey('');
      const keyIn = backdrop.querySelector('#twin-key-in');
      if (keyIn) keyIn.value = '';
      refreshKeyUi();
      if (typeof onSaved === 'function') onSaved({ cacheCleared: false, keyCleared: true });
      else twinKeyRefresh();
    });
    const autoScanSettings = backdrop.querySelector('#twin-auto-scan-settings');
    if (autoScanSettings) {
      autoScanSettings.addEventListener('change', () => {
        applyAutoScanSetting(!!autoScanSettings.checked);
        if (typeof onSaved === 'function') onSaved({ cacheCleared: false, autoScanChanged: true });
      });
    }
    backdrop.querySelector('#twin-save-settings').addEventListener('click', () => {
      const k = backdrop.querySelector('#twin-key-in').value.trim();
      setApiKey(k);
      const pdaCb = backdrop.querySelector('#twin-pda-key');
      const autoScanCb = backdrop.querySelector('#twin-auto-scan-settings');
      const telemetryCb = backdrop.querySelector('#twin-share-telemetry');
      const telemetryIn = backdrop.querySelector('#twin-telemetry-endpoint');
      settings = Core.mergeSettings({
        usePdaKey: pdaCb ? pdaCb.checked : settings.usePdaKey,
        reqPerMin: Number(backdrop.querySelector('#twin-rpm-in').value),
        cacheTtlHours: Number(backdrop.querySelector('#twin-ttl-in').value),
        fastScan: settings.fastScan,
        fastSkipRecentJail: settings.fastSkipRecentJail,
        barCollapsed: settings.barCollapsed,
        autoDeepCheck: settings.autoDeepCheck,
        autoScan: autoScanCb ? !!autoScanCb.checked : settings.autoScan,
        savedOpen: settings.savedOpen,
        hideTraveling: settings.hideTraveling,
        okayOnly: settings.okayOnly,
        hideNotWorthIt: settings.hideNotWorthIt,
        hideV1: settings.hideV1,
        minDaysSinceJail: settings.minDaysSinceJail,
        hideRecentArrests: settings.hideRecentArrests,
        hideInactive30d: settings.hideInactive30d,
        shareTelemetry: telemetryCb ? !!telemetryCb.checked : settings.shareTelemetry,
        telemetryEndpoint: telemetryIn ? telemetryIn.value : settings.telemetryEndpoint,
      });
      store.set('twin_settings', settings);
      backdrop.remove();
      refreshKeyUi();
      if (typeof onSaved === 'function') onSaved({ cacheCleared: false });
      else twinKeyRefresh();
    });
  }

  const autoScanSettingListeners = [];
  function onAutoScanSettingChange(fn) { autoScanSettingListeners.push(fn); }
  function applyAutoScanSetting(on) {
    settings.autoScan = !!on;
    store.set('twin_settings', settings);
    const barCb = document.getElementById('twin-auto-scan');
    if (barCb) barCb.checked = settings.autoScan;
    const setCb = document.getElementById('twin-auto-scan-settings');
    if (setCb) setCb.checked = settings.autoScan;
    autoScanSettingListeners.forEach((fn) => { try { fn(settings.autoScan); } catch (e) { /* ignore */ } });
  }

  function supportButtonsHtml() {
    return (
      '<span class="twin-support">' +
        '<button type="button" class="twin-btn twin-btn-sm twin-report-bug" title="Copy redacted diagnostics and open Torn mail to OGChigs [2133812]">Report a bug</button>' +
        '<button type="button" class="twin-btn twin-btn-sm twin-copy-diag" title="Copy a sanitized diagnostics snapshot">Copy Diag</button>' +
        '<span class="twin-diag-status" hidden></span>' +
      '</span>'
    );
  }

  function collectDomSnapshot() {
    const listEl = document.querySelector('ul.user-info-list-wrap');
    const rows = liveUserListState && Array.isArray(liveUserListState.rows) ? liveUserListState.rows : [];
    const statusCounts = {};
    let visibleCount = 0;
    let hiddenCount = 0;
    let rowCount = 0;
    if (rows.length) {
      rowCount = rows.length;
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const st = row.domStatus || 'Okay';
        statusCounts[st] = (statusCounts[st] || 0) + 1;
        if (row.li && row.li.classList && row.li.classList.contains('twin-hidden-row')) hiddenCount++;
        else visibleCount++;
      }
    } else if (listEl) {
      const lis = Array.from(listEl.children).filter((el) => el.tagName === 'LI');
      rowCount = lis.length;
      for (let i = 0; i < lis.length; i++) {
        const li = lis[i];
        const hidden = li.classList.contains('twin-hidden-row');
        if (hidden) hiddenCount++;
        else visibleCount++;
        const st = detectRowDomStatus(li);
        statusCounts[st] = (statusCounts[st] || 0) + 1;
      }
    }
    const first = listEl ? listEl.querySelector('li') : null;
    const sampleRowClasses = [];
    if (first) {
      sampleRowClasses.push(String(first.tagName || 'LI').toLowerCase());
      String(first.className || '').trim().split(/\s+/).filter(Boolean).forEach((c) => sampleRowClasses.push(c));
    }
    return {
      listFound: !!listEl,
      rowCount,
      visibleCount,
      hiddenCount,
      statusCounts,
      sampleRowClasses,
    };
  }

  function collectDiagnosticsInput() {
    const ul = liveUserListState;
    const maxWarrant = ul ? ul.maxWarrant : Infinity;
    return {
      timestamp: new Date().toISOString(),
      env: {
        page: Core.sanitizePageLocation(window.location.pathname, window.location.search),
        viewport: String(window.innerWidth || 0) + 'x' + String(window.innerHeight || 0),
        userAgent: String(navigator.userAgent || ''),
        isPDA: !!(pdaGet || pdaKeyAvailable),
        storageBackend: hasGM ? 'GM' : 'localStorage',
        hasApiKey: !!getApiKey(),
      },
      settings: {
        fastScan: settings.fastScan,
        autoScan: settings.autoScan,
        autoDeepCheck: settings.autoDeepCheck,
        reqPerMin: settings.reqPerMin,
        cacheHours: settings.cacheTtlHours,
        fastSkipRecentJail: settings.fastSkipRecentJail,
        okayOnly: ul ? !!ul.okayOnly : false,
        hideNotWorthIt: ul ? !!ul.hideNotWorthIt : false,
        hideV1: ul ? !!ul.hideV1 : false,
        hideTraveling: ul ? ul.hideTraveling !== false : settings.hideTraveling !== false,
        minDaysSinceJail: ul ? ul.minDaysSinceJail : settings.minDaysSinceJail,
        hideRecentArrests: ul ? ul.hideRecentArrests !== false : settings.hideRecentArrests !== false,
        hideInactive30d: ul ? ul.hideInactive30d !== false : settings.hideInactive30d !== false,
        hideUnder85Crimes7d: ul ? ul.hideUnder85Crimes7d !== false : settings.hideUnder85Crimes7d !== false,
        shareTelemetry: settings.shareTelemetry === true,
        sortBy: ul ? ul.sortBy : 'original',
        sliderRange: {
          minWarrant: ul ? ul.minWarrant : 0,
          maxWarrant: maxWarrant,
        },
      },
      dom: collectDomSnapshot(),
      scan: {
        scanning: !!(ul && ul.scanning),
        paused: !!(ul && ul.paused),
        autoStoppedForView: !!(ul && ul.autoStoppedForView),
        autoPausedByHidden: !!(ul && ul.autoPausedByHidden),
        deepRunning: !!(ul && ul.deepRunning),
        cacheSize: Object.keys(cacheMap).length,
        cacheHits: ul ? ul.cacheHits : 0,
        savedCount: savedTargets.length,
        rateWindowUsed: apiQueue.currentRpm(),
      },
      recentErrors: diagRing.list(),
    };
  }

  function copyTextExecCommand(text) {
    const value = String(text == null ? '' : text);
    let ta = null;
    try {
      ta = document.createElement('textarea');
      ta.value = value;
      ta.setAttribute('readonly', '');
      ta.setAttribute('aria-hidden', 'true');
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      ta.setSelectionRange(0, value.length);
      return !!document.execCommand('copy');
    } catch (e) {
      return false;
    } finally {
      if (ta && ta.parentNode) ta.parentNode.removeChild(ta);
    }
  }

  function copyTextWithFallback(text) {
    const value = String(text == null ? '' : text);
    const tryClipboard = (navigator.clipboard && typeof navigator.clipboard.writeText === 'function')
      ? navigator.clipboard.writeText(value).then(() => true).catch(() => false)
      : Promise.resolve(false);

    return tryClipboard.then((ok) => {
      if (ok) return true;
      return copyTextExecCommand(value);
    });
  }

  function flashCopied(btn, copiedLabel) {
    if (!btn) return;
    const original = btn.getAttribute('data-twin-label') || btn.textContent || 'Copy Diag';
    btn.setAttribute('data-twin-label', original);
    btn.textContent = copiedLabel || 'Copied!';
    if (btn._twinCopyTimer) clearTimeout(btn._twinCopyTimer);
    btn._twinCopyTimer = setTimeout(() => {
      btn.textContent = original;
      btn._twinCopyTimer = null;
    }, 2000);
  }

  function showCopyFailure(statusEl) {
    if (!statusEl) return;
    statusEl.hidden = false;
    statusEl.textContent = 'Copy failed';
    if (statusEl._twinStatusTimer) clearTimeout(statusEl._twinStatusTimer);
    statusEl._twinStatusTimer = setTimeout(() => {
      statusEl.hidden = true;
      statusEl.textContent = '';
      statusEl._twinStatusTimer = null;
    }, 2500);
  }

  async function copyDiagnostics(btn, statusEl) {
    if (statusEl) {
      statusEl.hidden = true;
      statusEl.textContent = '';
    }
    let json = '';
    try {
      json = buildHiddenDiagnosticsJson();
    } catch (e) {
      recordDiagEvent('diag', 'BUILD', e && e.message ? e.message : 'Failed to build diagnostics');
      showCopyFailure(statusEl);
      return;
    }
    const ok = await copyTextWithFallback(json);
    if (ok) flashCopied(btn);
    else showCopyFailure(statusEl);
  }

  function buildHiddenDiagnosticsJson() {
    return Core.formatDiagnosticsJson(collectDiagnosticsInput(), getApiKey());
  }

  /**
   * Copy diagnostics during the Feedback click, without awaiting, so the
   * in-game mail tab can open from the native <a> navigation.
   */
  function copyDiagnosticsForFeedback(btn, statusEl) {
    if (statusEl) {
      statusEl.hidden = true;
      statusEl.textContent = '';
    }
    let json = '';
    try {
      json = buildHiddenDiagnosticsJson();
    } catch (e) {
      recordDiagEvent('diag', 'BUILD', e && e.message ? e.message : 'Failed to build diagnostics');
      showCopyFailure(statusEl);
      return;
    }

    const syncOk = copyTextExecCommand(json);
    const clipPromise = (navigator.clipboard && typeof navigator.clipboard.writeText === 'function')
      ? navigator.clipboard.writeText(json).then(() => true).catch(() => false)
      : Promise.resolve(false);

    if (syncOk) flashCopied(btn, 'Diag copied!');

    clipPromise.then((clipOk) => {
      if (clipOk || syncOk) {
        flashCopied(btn, 'Diag copied!');
        return;
      }
      copyTextWithFallback(json).then((ok) => {
        if (ok) flashCopied(btn, 'Diag copied!');
        else showCopyFailure(statusEl);
      });
    });
  }

  function bindSupportButtons(root) {
    if (!root) return;
    const wraps = root.classList && root.classList.contains('twin-support')
      ? [root]
      : Array.from(root.querySelectorAll('.twin-support'));
    wraps.forEach((wrap) => {
      const statusEl = wrap.querySelector('.twin-diag-status');
      const copyBtn = wrap.querySelector('.twin-copy-diag');
      if (copyBtn && copyBtn.getAttribute('data-twin-bound') !== '1') {
        copyBtn.setAttribute('data-twin-bound', '1');
        copyBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          copyDiagnostics(copyBtn, statusEl);
        });
      }
      const reportBtn = wrap.querySelector('.twin-report-bug');
      if (reportBtn && reportBtn.getAttribute('data-twin-bound') !== '1') {
        reportBtn.setAttribute('data-twin-bound', '1');
        reportBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          bugReporter.openReport();
        });
      }
    });
  }

  if (typeof GM_registerMenuCommand === 'function') {
    try { GM_registerMenuCommand('Set Torn API Key', () => openApiKeyModal()); } catch (e) { /* Torn PDA may omit menu commands */ }
    try { GM_registerMenuCommand('Angler: Settings', () => openSettingsModal()); } catch (e) { /* ignore */ }
    try { GM_registerMenuCommand('Angler: Clear Cache', () => clearCache()); } catch (e) { /* ignore */ }
    try { GM_registerMenuCommand('Angler: Report a bug', () => bugReporter.openReport()); } catch (e) { /* ignore */ }
  }

  // =====================================================================
  // DOM STATUS DETECTION HELPERS
  // =====================================================================
  function twinFreeClone(li) {
    const clone = li.cloneNode(true);
    clone.querySelectorAll('[class*="twin-"]').forEach((el) => el.remove());
    return clone;
  }

  function detectRowDomStatus(li) {
    if (!li) return 'Okay';
    const root = twinFreeClone(li);
    const html = root.innerHTML || '';
    const iconNodes = root.querySelectorAll('[id^="icon"], li[class*="icon"], .icons-wrap li, ul.big.svg li, ul.small.svg li, [class*="travel"], [class*="abroad"], [title], [aria-label]');
    for (let i = 0; i < iconNodes.length; i++) {
      const el = iconNodes[i];
      if (el.closest && el.closest('[class*="twin-"]')) continue;
      const id = el.id || '';
      const cls = String(el.className || '');
      const title = (el.getAttribute('title') || '') + ' ' + (el.getAttribute('aria-label') || '');
      if (/^icon70\b/i.test(id) || /\bicon70\b/i.test(cls) || /Federal/i.test(title)) return 'Federal';
      if (/^icon16\b/i.test(id) || /\bicon16\b/i.test(cls) || /\bIn jail\b|\bJail\b/i.test(title)) return 'Jail';
      if (/^icon15\b/i.test(id) || /\bicon15\b/i.test(cls) || /\bHospital\b/i.test(title)) return 'Hospital';
      const travel = Core.classifyTravelFromIcon(id, cls, title);
      if (travel) return travel;
      if (/^icon77\b/i.test(id) || /\bicon77\b/i.test(cls) || /\bFallen\b/i.test(title)) return 'Fallen';
    }
    if (/id="icon70/i.test(html)) return 'Federal';
    if (/id="icon16/i.test(html)) return 'Jail';
    if (/id="icon15/i.test(html)) return 'Hospital';
    if (/id="icon71/i.test(html)) return 'Traveling';
    const travelText = Core.classifyTravelHint((root.textContent || '') + ' ' + html);
    if (travelText) return travelText;
    return 'Okay';
  }

  function detectAttackDomStatus() {
    const nodes = document.querySelectorAll('.user-info-list-wrap, [class*="defender"], [class*="player"], .content-wrapper, #mainContainer');
    for (let i = 0; i < nodes.length; i++) {
      const txt = (nodes[i].textContent || '') + ' ' + (nodes[i].innerHTML || '');
      if (/federal/i.test(txt) && /jail|federal/i.test(txt)) {
        if (/federal jail|in federal/i.test(txt)) return 'Federal';
      }
      if (/\bin jail\b|\bjail\b/i.test(nodes[i].textContent || '')) return 'Jail';
      if (/\bhospital\b/i.test(nodes[i].textContent || '')) return 'Hospital';
    }
    const statusEl = document.querySelector('[class*="status"], .profile-status .main-desc');
    const txt = statusEl ? (statusEl.textContent || '') : '';
    if (/federal/i.test(txt)) return 'Federal';
    if (/in jail|\bjail\b/i.test(txt)) return 'Jail';
    if (/hospital/i.test(txt)) return 'Hospital';
    const travel = Core.classifyTravelHint(txt);
    if (travel) return travel;
    if (/fallen/i.test(txt)) return 'Fallen';
    return 'Okay';
  }

  function refreshRowLiveStatus(row) {
    if (!row || !row.li) return row;
    row.domStatus = detectRowDomStatus(row.li);
    const cached = getCachedEntry(row.id);
    const raw = cached && cached.raw ? cached.raw : null;
    if (row.domStatus === 'Jail' || row.domStatus === 'Federal') {
      row.estimate = Core.estimateWarrant({
        cur: raw && raw.cur ? raw.cur : { criminaloffenses: 0 },
        base: raw && raw.base ? raw.base : { criminaloffenses: 0 },
        pre: raw && raw.pre ? raw.pre : null,
        jailedTimestamp: raw && raw.jailedTimestamp ? raw.jailedTimestamp : Math.floor(Date.now() / 1000),
        nowSec: liveNowSec(),
        skills: raw && raw.skills ? raw.skills : null,
        version: raw && raw.version ? raw.version : (raw && raw.hasV2 === false ? 'v1' : 'v2'),
        hasV2: raw ? raw.hasV2 !== false : true,
        organizedCrimes: raw ? raw.organizedCrimes : null,
        v1Crimes: raw ? raw.v1Crimes : null,
        domStatus: row.domStatus,
      });
      Core.attachLastAction(row.estimate, raw || row.estimate);
      row.skipped = null;
    } else if (raw) {
      row.estimate = Core.estimateFromRaw(raw, row.domStatus, liveNowSec());
    } else if (row.estimate && row.estimate.lastJailDate) {
      const jailedTs = Math.floor(new Date(row.estimate.lastJailDate + 'T00:00:00Z').getTime() / 1000);
      row.estimate = Object.assign({}, row.estimate, {
        daysSinceJail: Core.daysSinceJailNow(jailedTs, liveNowSec()),
        longStreakCaution: Core.daysSinceJailNow(jailedTs, liveNowSec()) > 90,
        domStatus: row.domStatus,
      });
    }
    return row;
  }

  function detectProfileDomStatus() {
    const statusEl = document.querySelector('.profile-status .main-desc, .profile-container .status, [class*="statusDesc"]');
    const txt = statusEl ? (statusEl.textContent || '') : '';
    if (/federal/i.test(txt)) return 'Federal';
    if (/in jail/i.test(txt)) return 'Jail';
    if (/hospital/i.test(txt)) return 'Hospital';
    const travel = Core.classifyTravelHint(txt);
    if (travel) return travel;
    if (/fallen/i.test(txt)) return 'Fallen';
    return 'Okay';
  }

  function c10MarkerHtml() {
    return '<span class="twin-c10" title="Crimes 1.0 estimate">C1.0 est.</span>';
  }

  function renderV1CrimePills(v1Crimes) {
    if (!v1Crimes || typeof v1Crimes !== 'object') return '';
    const parts = [];
    for (let i = 0; i < Core.V1_CRIME_KEYS.length; i++) {
      const k = Core.V1_CRIME_KEYS[i];
      const v = v1Crimes[k] != null ? Number(v1Crimes[k]) || 0 : 0;
      parts.push('<span class="twin-cat-pill">' + Core.V1_CRIME_LABELS[k] + ': ' + Core.formatNum(v) + '</span>');
    }
    return parts.length
      ? '<div class="twin-sub" style="margin-top:4px;">Crimes 1.0 lifetime totals:</div><div class="twin-pills">' + parts.join('') + '</div>'
      : '';
  }

  function renderCategoryPills(byCategory, organizedCrimes) {
    const parts = [];
    for (let i = 0; i < Core.CAT_KEYS.length; i++) {
      const k = Core.CAT_KEYS[i];
      const v = byCategory && byCategory[k] ? byCategory[k] : 0;
      if (v > 0) {
        parts.push('<span class="twin-cat-pill">' + Core.CAT_LABELS[k] + ': ' + Core.formatNum(v) + '</span>');
      }
    }
    if (organizedCrimes != null && organizedCrimes > 0) {
      parts.push('<span class="twin-cat-pill" title="OCs are tracked separately and not added to warrant">OCs (total): ' + Core.formatNum(organizedCrimes) + '</span>');
    }
    return parts.length ? '<div class="twin-pills">' + parts.join('') + '</div>' : '<div class="twin-sub">No offenses recorded since last jail snapshot.</div>';
  }

  function renderSkillsSummary(skills) {
    if (!skills) return '';
    const labels = [
      ['arson', 'Arson'], ['graffiti', 'Graffiti'],
      ['forgery', 'Forgery'], ['bootlegging', 'Bootleg'],
      ['scamming', 'Scam'], ['hustling', 'Hustle'], ['card_skimming', 'Skim'],
      ['cracking', 'Crack'], ['disposal', 'Disposal'],
      ['burglary', 'Burglary'], ['pickpocketing', 'Pickpocket'], ['shoplifting', 'Shoplift'], ['search_for_cash', 'SFC'],
    ];
    const pills = [];
    for (let i = 0; i < labels.length; i++) {
      const [key, lbl] = labels[i];
      if (skills[key] != null) {
        pills.push('<span class="twin-cat-pill">' + lbl + ' ' + Number(skills[key]) + '</span>');
      }
    }
    return pills.length ? '<div class="twin-pills">' + pills.join('') + '</div>' : '';
  }

  // =====================================================================
  // SURFACE 1: ADVANCED SEARCH / USER LIST
  // =====================================================================
  function initUserListPage() {
    const RANGE_LAST = Core.WARRANT_SCALE.length - 1;

    const ulState = {
      rows: [],        // { id, li, origIdx, domStatus, estimate, scanning, error }
      rowById: {},
      scanning: false,
      paused: false,
      stopRequested: false,
      scannedCount: 0,
      cacheHits: 0,
      sortBy: 'original',
      minWarrant: 0,
      maxWarrant: Infinity,
      hideNotWorthIt: !!settings.hideNotWorthIt,
      hideV1: !!settings.hideV1,
      okayOnly: !!settings.okayOnly,
      hideTraveling: settings.hideTraveling !== false,
      minDaysSinceJail: Core.normalizeMinDaysSinceJail(settings.minDaysSinceJail),
      hideRecentArrests: settings.hideRecentArrests !== false,
      hideInactive30d: settings.hideInactive30d !== false,
      hideUnder85Crimes7d: settings.hideUnder85Crimes7d !== false,
      listObserver: null,
      parentObserver: null,
      applyingDom: false,
      twinDomWriteDepth: 0,
      sortTimer: null,
      lastScanSortAt: 0,
      skippedNonOkay: 0,
      skippedTraveling: 0,
      skippedJail: 0,
      deepQueue: [],
      deepQueued: {},
      deepTried: {},
      deepRunning: false,
      deepDone: 0,
      autoStarted: false,
      autoStoppedForView: false,
      autoPausedByHidden: false,
      autoScanPending: false,
      autoScanTimer: null,
      viewIdKey: '',
    };
    liveUserListState = ulState;

    function bindRangeSlider(bar) {
      const minIn = bar.querySelector('#twin-range-min');
      const maxIn = bar.querySelector('#twin-range-max');
      const fill = bar.querySelector('#twin-range-fill');
      const label = bar.querySelector('#twin-range-label');
      const resetBtn = bar.querySelector('#twin-range-reset');

      let sliderRaf = 0;
      function paintSlider(changed) {
        let a = Math.round(Number(minIn.value));
        let b = Math.round(Number(maxIn.value));
        if (a > b) {
          if (changed === 'min') a = b; else b = a;
        }
        const lo = a;
        const hi = b;
        minIn.value = String(lo);
        maxIn.value = String(hi);
        const loPct = (lo / RANGE_LAST) * 100;
        const hiPct = (hi / RANGE_LAST) * 100;
        fill.style.left = loPct + '%';
        fill.style.width = Math.max(0, hiPct - loPct) + '%';
        const minOnTop = lo >= RANGE_LAST - 1 || (lo === hi && lo > RANGE_LAST / 2);
        minIn.style.zIndex = minOnTop ? '4' : '3';
        maxIn.style.zIndex = minOnTop ? '3' : '4';
        ulState.minWarrant = Core.WARRANT_SCALE[lo];
        ulState.maxWarrant = Core.WARRANT_SCALE[hi];
        label.textContent = Core.formatRangeLabel(ulState.minWarrant, ulState.maxWarrant);
        minIn.setAttribute('aria-valuetext', Core.formatScaleValue(ulState.minWarrant));
        maxIn.setAttribute('aria-valuetext', Core.formatScaleValue(ulState.maxWarrant));
        resetBtn.hidden = !(lo > 0 || hi < RANGE_LAST);
      }
      function sync(changed) {
        paintSlider(changed);
        if (sliderRaf) return;
        sliderRaf = requestAnimationFrame(() => {
          sliderRaf = 0;
          applySortAndFilter();
        });
      }

      minIn.addEventListener('input', () => sync('min'));
      maxIn.addEventListener('input', () => sync('max'));

      // Drive both handles from the slider container so a tap on the track works
      // on phones, and stacked handles can be separated by drag direction.
      const sliderEl = bar.querySelector('.twin-range-slider');
      if (sliderEl && typeof window.PointerEvent === 'function') {
        sliderEl.classList.add('twin-range-custom');
        let drag = null;
        const idxFromEvent = (e) => {
          const r = sliderEl.getBoundingClientRect();
          return Core.rangeIndexFromClientX(e.clientX, r.left, r.width, RANGE_LAST, Core.RANGE_THUMB_PX);
        };
        const setHandle = (which, idx) => {
          const lo = Math.round(Number(minIn.value));
          const hi = Math.round(Number(maxIn.value));
          if (which === 'min') minIn.value = String(Math.min(idx, hi));
          else maxIn.value = String(Math.max(idx, lo));
          sync(which);
        };
        sliderEl.addEventListener('pointerdown', (e) => {
          if (e.pointerType === 'mouse' && e.button !== 0) return;
          if (drag) return;
          const idx = idxFromEvent(e);
          const lo = Math.round(Number(minIn.value));
          const hi = Math.round(Number(maxIn.value));
          const which = Core.chooseRangeHandle({ lo, hi, idx, lastIdx: RANGE_LAST });
          drag = { id: e.pointerId, which, startIdx: idx, stackIdx: lo };
          try { sliderEl.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
          if (which) setHandle(which, idx);
          e.preventDefault();
        });
        sliderEl.addEventListener('pointermove', (e) => {
          if (!drag || e.pointerId !== drag.id) return;
          const idx = idxFromEvent(e);
          if (!drag.which) {
            if (idx === drag.startIdx) return;
            drag.which = idx < drag.startIdx ? 'min' : 'max';
          }
          setHandle(drag.which, idx);
          e.preventDefault();
        });
        const endDrag = (e) => {
          if (!drag || e.pointerId !== drag.id) return;
          if (!drag.which && e.type === 'pointerup') {
            const idx = idxFromEvent(e);
            if (idx !== drag.stackIdx) setHandle(idx < drag.stackIdx ? 'min' : 'max', idx);
          }
          try { sliderEl.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
          drag = null;
          applySortAndFilter();
        };
        sliderEl.addEventListener('pointerup', endDrag);
        sliderEl.addEventListener('pointercancel', endDrag);
      }

      resetBtn.addEventListener('click', () => {
        minIn.value = '0';
        maxIn.value = String(RANGE_LAST);
        paintSlider('reset');
        applySortAndFilter();
      });
      paintSlider('init');
    }


    // ---------- v1.2.0: Saved Targets drawer ----------
    function rowPlayerName(row) {
      const link = row.li.querySelector('a[href*="profiles.php?XID="]');
      const txt = link ? (link.textContent || '').replace(/\s+/g, ' ').trim() : '';
      return txt || ('Player ' + row.id);
    }

    function updateStarButtons(root, id) {
      if (!root) return;
      const on = isTargetSaved(id);
      root.querySelectorAll('[data-twin-star]').forEach((btn) => {
        if (btn.getAttribute('data-twin-star') !== String(id)) return;
        btn.textContent = on ? '★' : '☆';
        btn.classList.toggle('twin-star-on', on);
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
        btn.title = on ? 'Remove from Saved Targets' : 'Save to Saved Targets';
      });
    }

    function toggleSaveRow(row) {
      if (isTargetSaved(row.id)) unsaveTarget(row.id);
      else if (row.estimate) saveTarget(row.id, rowPlayerName(row), row.estimate, row.domStatus);
    }

    function renderSavedDrawer() {
      const bar = document.getElementById('twin-bar');
      if (!bar) return;
      const list = Core.normalizeSavedTargets(savedTargets);
      const btn = bar.querySelector('#twin-saved-btn');
      const drawer = bar.querySelector('#twin-saved-drawer');
      if (btn) {
        btn.textContent = '★ Saved Targets (' + list.length + ')';
        btn.classList.toggle('twin-saved-open', !!settings.savedOpen);
      }
      if (!drawer) return;
      drawer.hidden = !settings.savedOpen;
      if (!settings.savedOpen) return;
      let html = '<div class="twin-saved-head"><strong>Saved Targets (' + list.length + ')</strong>' +
        '<span class="twin-sub">Sorted by est. warrant high → low · kept across pages &amp; reloads</span>' +
        (list.length ? '<button type="button" class="twin-btn twin-btn-sm twin-btn-danger" id="twin-saved-clear">Clear All</button>' : '') +
        '</div>';
      if (!list.length) {
        html += '<div class="twin-sub">No saved targets yet. Tap ☆ on a scanned row or on a player profile to save it.</div>';
      }
      list.forEach((t) => {
        const id = escapeHtml(t.id);
        let val;
        if (t.tier === 'reset') val = '<span class="twin-row-meta">Warrant reset (in ' + escapeHtml(t.domStatus || 'Jail') + ')</span>';
        else if (t.mid == null) val = '<span class="twin-row-meta">No estimate</span>';
        else val = '<span class="twin-row-val">' + Core.formatMoney(t.low) + '–' + Core.formatMoney(t.high) + ' (~' + Core.formatMoney(t.mid) + ')</span>';
        const c10 = (t.version === 'v1' || t.v1Prior) ? c10MarkerHtml() : '';
        html += '<div class="twin-saved-item" data-id="' + id + '">' +
          tierBadgeHtml(t.tier, t.tierLabel || 'Saved') + c10 +
          '<a class="twin-saved-name" href="/profiles.php?XID=' + id + '">' + escapeHtml(t.name) + ' [' + id + ']</a>' +
          '<a class="twin-saved-attack" href="/page.php?sid=attack&amp;user2ID=' + id + '">Attack</a>' +
          val +
          '<span class="twin-row-meta">· ' + Core.formatDays(t.daysSinceJail) + ' since jail · ' + Core.formatNum(t.totalOffenses) + ' crimes</span>' +
          '<span class="twin-sub">saved ' + escapeHtml(formatSavedTime(t.savedAt)) + '</span>' +
          recentArrestNoteHtml(t.id) +
          '<button type="button" class="twin-saved-remove" data-remove="' + id + '" title="Remove">×</button>' +
          '</div>';
      });
      drawer.innerHTML = html;
      const clearBtn = drawer.querySelector('#twin-saved-clear');
      if (clearBtn) {
        clearBtn.addEventListener('click', () => {
          if (window.confirm('Remove all ' + list.length + ' saved targets?')) clearSavedTargets();
        });
      }
      drawer.querySelectorAll('[data-remove]').forEach((b) => {
        b.addEventListener('click', () => unsaveTarget(b.getAttribute('data-remove')));
      });
    }

    // ---------- v1.2.0: Auto-Deep-Check hits ----------
    function currentFilterOpts() {
      return {
        sortBy: ulState.sortBy,
        minWarrant: ulState.minWarrant,
        maxWarrant: ulState.maxWarrant,
        hideNotWorthIt: ulState.hideNotWorthIt,
        hideV1: ulState.hideV1,
        okayOnly: ulState.okayOnly,
        hideTraveling: ulState.hideTraveling,
        minDaysSinceJail: ulState.minDaysSinceJail,
        hideRecentArrests: ulState.hideRecentArrests !== false,
        recentArrests: recentArrests,
        hideInactive30d: ulState.hideInactive30d !== false,
        hideUnder85Crimes7d: ulState.hideUnder85Crimes7d !== false,
        nowSec: liveNowSec(),
      };
    }

    function rowVisibleIgnoringRecentCrimes(row) {
      const opts = Object.assign({}, currentFilterOpts(), { hideUnder85Crimes7d: false });
      return Core.filterAndSortRows([row], opts).visible.length > 0;
    }

    async function maybeRefreshRecentCrimes(row) {
      if (!row || ulState.hideUnder85Crimes7d === false) return;
      if (!row.estimate || Core.isCrimesV1Estimate(row.estimate) || row.estimate.tier === 'reset') return;
      if (!rowVisibleIgnoringRecentCrimes(row)) return;
      const cached = getCachedEntry(row.id);
      if (!cached || !cached.raw || !Core.recentCrimesNeedsRefresh(cached.raw, liveNowSec())) return;
      await refreshCachedRecentCrimes(row.id, cached, liveNowSec());
      refreshRowLiveStatus(row);
    }

    function autoDeepEligible(row) {
      if (!row || row.scanning || row.deepening || row.error || !row.estimate) return false;
      if (ulState.deepTried[row.id]) return false;
      return Core.shouldAutoDeepCheckRow(row, {
        enabled: settings.autoDeepCheck && settings.fastScan,
        minWarrant: ulState.minWarrant,
        maxWarrant: ulState.maxWarrant,
        filterOpts: currentFilterOpts(),
      });
    }

    function queueAutoDeep(row) {
      if (!autoDeepEligible(row) || ulState.deepQueued[row.id]) return;
      ulState.deepQueued[row.id] = true;
      ulState.deepQueue.push(row.id);
      pumpDeepQueue();
    }

    function queueAutoDeepForVisible() {
      ulState.rows.forEach((r) => queueAutoDeep(r));
    }

    async function pumpDeepQueue() {
      if (ulState.deepRunning) return;
      ulState.deepRunning = true;
      scanAbortCheck = () => !!ulState.stopRequested;
      updateProgressBar();
      try {
        while (ulState.deepQueue.length) {
          while (scanHeld() && !ulState.stopRequested) await sleep(250);
          if (ulState.stopRequested) { ulState.deepQueue.length = 0; ulState.deepQueued = {}; break; }
          const id = ulState.deepQueue.shift();
          delete ulState.deepQueued[id];
          const row = ulState.rowById[id];
          if (!row || !autoDeepEligible(row)) continue;
          if (!getApiKey()) break;
          ulState.deepTried[id] = true;
          row.deepening = true;
          renderRowBadge(row);
          try {
            refreshRowLiveStatus(row);
            if (ulState.stopRequested) break;
            const res = await fetchPlayerEstimate(row.id, { deep: true, domStatus: row.domStatus, forceRefresh: false, fastSkipRecentJail: false });
            row.estimate = res.estimate;
            ulState.deepDone++;
            refreshSavedIfPresent(row.id, row.estimate, row.domStatus);
          } catch (err) {
            if (err && err.code === 'ABORTED') {
              ulState.stopRequested = true;
              ulState.deepQueue.length = 0;
            } else if (err && Core.isFatalApiCode(err.code)) {
              ulState.stopRequested = true;
              ulState.deepQueue.length = 0;
              updateProgressBar(Core.fatalApiMessage(err.code));
            }
          } finally {
            row.deepening = false;
            renderRowBadge(row);
            requestSortAndFilter();
            updateProgressBar();
          }
        }
      } finally {
        ulState.deepRunning = false;
        if (!ulState.scanning) ulState.autoStarted = false;
        flushSortAndFilter();
      }
    }

    function findListContainer() {
      const direct = document.querySelector('ul.user-info-list-wrap');
      if (direct) return direct;
      const any = document.querySelector('.userlist-wrapper .user-info-list-wrap, .content-wrapper .user-info-list-wrap');
      if (any) return any;
      const link = document.querySelector('.userlist-wrapper a[href*="profiles.php?XID="], .content-wrapper a[href*="profiles.php?XID="]');
      const li = link && link.closest ? link.closest('li') : null;
      const parent = li && li.parentElement;
      if (parent && /^(UL|OL)$/.test(parent.tagName) && parent.querySelector('a[href*="profiles.php?XID="]')) return parent;
      return null;
    }

    function ensureControlBar(listEl) {
      let bar = document.getElementById('twin-bar');
      if (bar) return bar;
      bar = document.createElement('div');
      bar.id = 'twin-bar';
      bar.className = 'twin-box' + (settings.barCollapsed ? ' twin-collapsed' : '');
      bar.innerHTML = `
        <div class="twin-header">
          <div class="twin-title">
            <span>Angler</span> <span class="twin-sub">Torn Warrants &amp; Arrests · Deepwater Services</span>
            <span class="twin-sub" id="twin-progress">Ready</span>
          </div>
          <div class="twin-row" style="gap:6px;">
            ${supportButtonsHtml()}
            <button type="button" class="twin-btn twin-btn-sm" id="twin-api-key-btn" data-twin-key-btn data-twin-set-key title="Set Torn API Key">${getApiKey() ? 'API Key · On' : 'API Key'}</button>
            <button type="button" class="twin-btn twin-btn-sm" id="twin-settings-btn" title="Settings">⚙ Settings</button>
            <button type="button" class="twin-btn twin-btn-sm" id="twin-collapse-btn" title="Collapse/Expand">${settings.barCollapsed ? '▸' : '▾'}</button>
          </div>
        </div>
        ${keyBannerHtml()}
        <div class="twin-body">
          <div class="twin-row">
            <button type="button" class="twin-btn twin-btn-primary" id="twin-scan-btn">Scan Visible</button>
            <label class="twin-check twin-check-auto" title="Automatically scan the visible User List when it loads or the result rows change. Pauses while this tab is in the background.">
              <input type="checkbox" id="twin-auto-scan" ${settings.autoScan ? 'checked' : ''} />
              Auto-scan
            </label>
            <button type="button" class="twin-btn" id="twin-pause-btn" disabled>Pause</button>
            <button type="button" class="twin-btn twin-btn-danger" id="twin-stop-btn" disabled>Stop</button>
            <label class="twin-check" title="2 calls/player (skips reset-day & skills; click any row for Deep Check)">
              <input type="checkbox" id="twin-fast-scan" ${settings.fastScan ? 'checked' : ''} />
              Fast Scan (2 calls)
            </label>
            <label class="twin-check" title="In Fast Scan, skip baseline call if jailed < 1 day ago (1 call/player)">
              <input type="checkbox" id="twin-fast-skip" ${settings.fastSkipRecentJail ? 'checked' : ''} />
              Skip &lt;1d Jail
            </label>
            <label class="twin-check" title="During Fast Scan, automatically load reset-day crimes + Crimes 2.0 skills for players whose estimate lands inside the slider range (or ≥ $100k when the slider is Any)">
              <input type="checkbox" id="twin-auto-deep" ${settings.autoDeepCheck ? 'checked' : ''} />
              Auto-Deep-Check hits
            </label>
            <button type="button" class="twin-btn twin-btn-sm twin-saved-btn" id="twin-saved-btn" title="Show / hide saved targets">★ Saved Targets (0)</button>
            <span class="twin-status-text" id="twin-api-msg"></span>
          </div>
          <div class="twin-row">
            <label class="twin-check">Sort:
              <select class="twin-select" id="twin-sort">
                <option value="original">Original order</option>
                <option value="warrant_desc">Est. Warrant (High → Low)</option>
                <option value="warrant_asc">Est. Warrant (Low → High)</option>
                <option value="days_desc">Days Since Jail (High → Low)</option>
                <option value="offenses_desc">Offenses Since Jail (High → Low)</option>
              </select>
            </label>
            <div class="twin-filters-wrap">
              <button type="button" class="twin-btn twin-btn-sm twin-filters-btn" id="twin-filters-btn" aria-expanded="false" aria-controls="twin-filters-panel">Filters ▾</button>
              <div class="twin-filters-panel" id="twin-filters-panel" hidden>
                <label class="twin-check" title="Hide Hospital, Jail, Federal, Traveling, Abroad, and Fallen. Skips those rows with 0 API calls.">
                  <input type="checkbox" id="twin-okay-only" ${settings.okayOnly ? 'checked' : ''} /> Okay Only
                </label>
                <label class="twin-check" title="Hide Traveling and Abroad players and skip them before any API call">
                  <input type="checkbox" id="twin-hide-traveling" ${settings.hideTraveling !== false ? 'checked' : ''} /> Hide Traveling / Abroad
                </label>
                <label class="twin-check">
                  <input type="checkbox" id="twin-hide-low" ${settings.hideNotWorthIt ? 'checked' : ''} /> Hide Not Worth It
                </label>
                <label class="twin-check">
                  <input type="checkbox" id="twin-hide-v1" ${settings.hideV1 ? 'checked' : ''} /> Hide Crimes 1.0
                </label>
                <label class="twin-check" title="Hide players you arrested on this device recently. Angler remembers Arrest taps on the attack page. It cannot see arrests made elsewhere.">
                  <input type="checkbox" id="twin-hide-recent-arrests" ${settings.hideRecentArrests !== false ? 'checked' : ''} /> Hide Recently Arrested
                </label>
                <div class="twin-filters-field">
                  <label for="twin-min-days-jail">Time since last jail</label>
                  <select class="twin-select" id="twin-min-days-jail">
                    <option value="any">Any (no jail-time filter)</option>
                    <option value="2">2+ days since jail (past recent-jail cutoff)</option>
                    <option value="7">7+ days since jail</option>
                    <option value="14">14+ days since jail</option>
                    <option value="30">30+ days since jail</option>
                    <option value="60">60+ days since jail</option>
                    <option value="90">90+ days since jail</option>
                    <option value="never">Never jailed only</option>
                  </select>
                  <div class="twin-filters-help">Filters scanned players by days since their last jail reset (from Torn's jailed snapshot). Never-jailed players pass all day minimums; unscanned rows stay visible until scanned.</div>
                </div>
                <label class="twin-check" title="Hide scanned players whose last action is more than 30 days ago. Active players are never hidden. Unknown or stale last-active values stay visible.">
                  <input type="checkbox" id="twin-hide-inactive-30d" ${settings.hideInactive30d !== false ? 'checked' : ''} /> Hide inactive over 30 days
                </label>
                <label class="twin-check" title="Hide Crimes 2.0 players whose crimes rose by fewer than 50 in about 7 days, not counting vandalism. Exactly 50 stays visible. Unknown snapshots and Crimes 1.0 stay visible.">
                  <input type="checkbox" id="twin-hide-under-85-7d" ${settings.hideUnder85Crimes7d !== false ? 'checked' : ''} /> Hide under 50 crimes in 7 days
                </label>
                <button type="button" class="twin-filters-reset" id="twin-reset-filters">Reset Filters</button>
              </div>
            </div>
            <span class="twin-count" id="twin-showing">Showing 0 / 0 players</span>
          </div>
          <div class="twin-row">
            <div class="twin-range" id="twin-range">
              <div class="twin-range-head">
                <span class="twin-range-label" id="twin-range-label" aria-live="polite">Warrant: Any</span>
                <button type="button" class="twin-btn twin-range-reset" id="twin-range-reset" hidden>Reset</button>
              </div>
              <div class="twin-range-slider">
                <div class="twin-range-track"></div>
                <div class="twin-range-fill" id="twin-range-fill"></div>
                <input type="range" id="twin-range-min" min="0" max="${RANGE_LAST}" step="1" value="0" aria-label="Minimum estimated warrant" />
                <input type="range" id="twin-range-max" min="0" max="${RANGE_LAST}" step="1" value="${RANGE_LAST}" aria-label="Maximum estimated warrant" />
              </div>
              <div class="twin-range-ticks" aria-hidden="true"><span style="left:0.00%">$0</span><span style="left:43.75%">$500k</span><span style="left:56.25%">$1M</span><span style="left:68.75%">$2M</span><span style="left:100.00%">Any</span></div>
            </div>
          </div>
          <div class="twin-saved-drawer" id="twin-saved-drawer" ${settings.savedOpen ? '' : 'hidden'}></div>
        </div>
      `;

      const anchor = listEl.parentNode;
      if (anchor) anchor.insertBefore(bar, listEl);
      bindKeyUi(bar);
      twinKeyRefresh = () => { refreshKeyUi(); updateProgressBar(); };
      refreshKeyUi();
      bindSupportButtons(bar);

      // Bind toolbar events
      bar.querySelector('#twin-collapse-btn').addEventListener('click', () => {
        settings.barCollapsed = !settings.barCollapsed;
        store.set('twin_settings', settings);
        bar.classList.toggle('twin-collapsed', settings.barCollapsed);
        bar.querySelector('#twin-collapse-btn').textContent = settings.barCollapsed ? '▸' : '▾';
      });

      bar.querySelector('#twin-settings-btn').addEventListener('click', () => {
        openSettingsModal((info) => {
          if (info && info.cacheCleared) {
            ulState.rows.forEach((r) => { r.estimate = null; renderRowBadge(r); });
            applySortAndFilter();
          }
          const autoCb = bar.querySelector('#twin-auto-scan');
          if (autoCb) autoCb.checked = !!settings.autoScan;
          updateProgressBar();
        });
      });

      bar.querySelector('#twin-fast-scan').addEventListener('change', (e) => {
        settings.fastScan = !!e.target.checked;
        store.set('twin_settings', settings);
      });
      bar.querySelector('#twin-fast-skip').addEventListener('change', (e) => {
        settings.fastSkipRecentJail = !!e.target.checked;
        store.set('twin_settings', settings);
      });

      bar.querySelector('#twin-scan-btn').addEventListener('click', () => {
        ulState.autoStoppedForView = false;
        startBulkScan({ auto: false });
      });
      bar.querySelector('#twin-auto-scan').addEventListener('change', (e) => {
        applyAutoScanSetting(!!e.target.checked);
      });
      bar.querySelector('#twin-pause-btn').addEventListener('click', () => {
        if (!ulState.scanning && !ulState.deepRunning) return;
        ulState.paused = !ulState.paused;
        bar.querySelector('#twin-pause-btn').textContent = ulState.paused ? 'Resume' : 'Pause';
        updateProgressBar();
      });
      bar.querySelector('#twin-stop-btn').addEventListener('click', () => {
        ulState.stopRequested = true;
        ulState.paused = false;
        ulState.autoStoppedForView = true;
        ulState.autoScanPending = false;
        if (ulState.autoScanTimer) {
          clearTimeout(ulState.autoScanTimer);
          ulState.autoScanTimer = null;
        }
        ulState.deepQueue.length = 0;
        ulState.deepQueued = {};
        updateProgressBar();
      });

      bar.querySelector('#twin-sort').addEventListener('change', (e) => {
        ulState.sortBy = e.target.value;
        applySortAndFilter();
      });
      bindRangeSlider(bar);
      bar.querySelector('#twin-auto-deep').addEventListener('change', (e) => {
        settings.autoDeepCheck = !!e.target.checked;
        store.set('twin_settings', settings);
      });
      bar.querySelector('#twin-saved-btn').addEventListener('click', () => {
        settings.savedOpen = !settings.savedOpen;
        store.set('twin_settings', settings);
        renderSavedDrawer();
      });
      onSavedTargetsChange(() => {
        renderSavedDrawer();
        ulState.rows.forEach((r) => updateStarButtons(r.li, r.id));
      });
      const filtersBtn = bar.querySelector('#twin-filters-btn');
      const filtersPanel = bar.querySelector('#twin-filters-panel');
      const minDaysSelect = bar.querySelector('#twin-min-days-jail');
      if (minDaysSelect) minDaysSelect.value = ulState.minDaysSinceJail;

      function persistFilterSettings() {
        settings.okayOnly = !!ulState.okayOnly;
        settings.hideNotWorthIt = !!ulState.hideNotWorthIt;
        settings.hideV1 = !!ulState.hideV1;
        settings.hideTraveling = ulState.hideTraveling !== false;
        settings.minDaysSinceJail = Core.normalizeMinDaysSinceJail(ulState.minDaysSinceJail);
        settings.hideRecentArrests = ulState.hideRecentArrests !== false;
        settings.hideInactive30d = ulState.hideInactive30d !== false;
        settings.hideUnder85Crimes7d = ulState.hideUnder85Crimes7d !== false;
        store.set('twin_settings', settings);
        updateFiltersButton();
      }

      function updateFiltersButton() {
        if (!filtersBtn) return;
        const n = Core.countActiveUserListFilters({
          okayOnly: ulState.okayOnly,
          hideTraveling: ulState.hideTraveling,
          hideNotWorthIt: ulState.hideNotWorthIt,
          hideV1: ulState.hideV1,
          minDaysSinceJail: ulState.minDaysSinceJail,
          hideRecentArrests: ulState.hideRecentArrests,
          hideInactive30d: ulState.hideInactive30d,
          hideUnder85Crimes7d: ulState.hideUnder85Crimes7d,
        });
        filtersBtn.textContent = n > 0 ? 'Filters (' + n + ') ▾' : 'Filters ▾';
        filtersBtn.classList.toggle('twin-filters-active', n > 0);
      }

      function placeFiltersPanel() {
        if (!filtersPanel || !filtersBtn || filtersPanel.hidden) return;
        const anchor = filtersBtn.getBoundingClientRect();
        const placed = Core.clampFiltersPanel(
          { left: anchor.left, right: anchor.right, bottom: anchor.bottom },
          { width: window.innerWidth, height: window.innerHeight },
          { width: Math.min(340, Math.max(220, window.innerWidth - 16)), height: filtersPanel.scrollHeight || 280 }
        );
        filtersPanel.classList.add('twin-filters-placed');
        filtersPanel.style.left = placed.left + 'px';
        filtersPanel.style.top = placed.top + 'px';
        filtersPanel.style.width = placed.width + 'px';
        filtersPanel.style.maxHeight = placed.maxHeight + 'px';
      }

      function setFiltersOpen(open) {
        if (!filtersPanel || !filtersBtn) return;
        filtersPanel.hidden = !open;
        filtersBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (open) placeFiltersPanel();
      }

      function syncFilterControls() {
        const okayCb = bar.querySelector('#twin-okay-only');
        const travelCb = bar.querySelector('#twin-hide-traveling');
        const lowCb = bar.querySelector('#twin-hide-low');
        const v1Cb = bar.querySelector('#twin-hide-v1');
        if (okayCb) okayCb.checked = !!ulState.okayOnly;
        if (travelCb) travelCb.checked = ulState.hideTraveling !== false;
        if (lowCb) lowCb.checked = !!ulState.hideNotWorthIt;
        if (v1Cb) v1Cb.checked = !!ulState.hideV1;
        const recentCb = bar.querySelector('#twin-hide-recent-arrests');
        if (recentCb) recentCb.checked = ulState.hideRecentArrests !== false;
        if (minDaysSelect) minDaysSelect.value = ulState.minDaysSinceJail;
        const inactiveCb = bar.querySelector('#twin-hide-inactive-30d');
        if (inactiveCb) inactiveCb.checked = ulState.hideInactive30d !== false;
        const recentCrimesCb = bar.querySelector('#twin-hide-under-85-7d');
        if (recentCrimesCb) recentCrimesCb.checked = ulState.hideUnder85Crimes7d !== false;
        updateFiltersButton();
      }

      if (filtersBtn && filtersPanel) {
        filtersBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          setFiltersOpen(filtersPanel.hidden);
        });
        filtersPanel.addEventListener('click', (e) => e.stopPropagation());
        document.addEventListener('click', () => setFiltersOpen(false));
        window.addEventListener('resize', () => placeFiltersPanel());
        window.addEventListener('scroll', () => placeFiltersPanel(), true);
      }

      bar.querySelector('#twin-hide-low').addEventListener('change', (e) => {
        ulState.hideNotWorthIt = !!e.target.checked;
        persistFilterSettings();
        applySortAndFilter();
      });
      bar.querySelector('#twin-hide-v1').addEventListener('change', (e) => {
        ulState.hideV1 = !!e.target.checked;
        persistFilterSettings();
        applySortAndFilter();
      });
      bar.querySelector('#twin-okay-only').addEventListener('change', (e) => {
        ulState.okayOnly = !!e.target.checked;
        persistFilterSettings();
        applySortAndFilter();
      });
      bar.querySelector('#twin-hide-traveling').addEventListener('change', (e) => {
        ulState.hideTraveling = !!e.target.checked;
        persistFilterSettings();
        applySortAndFilter();
      });
      if (minDaysSelect) {
        minDaysSelect.addEventListener('change', (e) => {
          ulState.minDaysSinceJail = Core.normalizeMinDaysSinceJail(e.target.value);
          persistFilterSettings();
          applySortAndFilter();
        });
      }
      const recentArrestsCb = bar.querySelector('#twin-hide-recent-arrests');
      if (recentArrestsCb) {
        recentArrestsCb.addEventListener('change', (e) => {
          ulState.hideRecentArrests = !!e.target.checked;
          persistFilterSettings();
          applySortAndFilter();
        });
      }
      const inactiveCb = bar.querySelector('#twin-hide-inactive-30d');
      if (inactiveCb) {
        inactiveCb.addEventListener('change', (e) => {
          ulState.hideInactive30d = !!e.target.checked;
          persistFilterSettings();
          applySortAndFilter();
        });
      }
      const recentCrimesCb = bar.querySelector('#twin-hide-under-85-7d');
      if (recentCrimesCb) {
        recentCrimesCb.addEventListener('change', (e) => {
          ulState.hideUnder85Crimes7d = !!e.target.checked;
          persistFilterSettings();
          applySortAndFilter();
        });
      }
      onRecentArrestsChange(() => {
        if (liveUserListState !== ulState) return;
        applySortAndFilter();
        renderSavedDrawer();
      });
      bar.querySelector('#twin-reset-filters').addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        ulState.okayOnly = false;
        ulState.hideTraveling = true;
        ulState.hideNotWorthIt = false;
        ulState.hideV1 = false;
        ulState.minDaysSinceJail = 'any';
        ulState.hideRecentArrests = true;
        ulState.hideInactive30d = true;
        ulState.hideUnder85Crimes7d = true;
        persistFilterSettings();
        syncFilterControls();
        applySortAndFilter();
      });
      updateFiltersButton();

      return bar;
    }

    function updateProgressBar(msg) {
      const bar = document.getElementById('twin-bar');
      if (!bar) return;
      const prog = bar.querySelector('#twin-progress');
      const total = ulState.rows.length;
      const scanned = ulState.rows.filter((r) => r.estimate != null && !(r.estimate.tier === 'reset' && (r.domStatus === 'Jail' || r.domStatus === 'Federal'))).length;
      const rpm = apiQueue.currentRpm();
      const busy = ulState.scanning || ulState.deepRunning;
      const prefix = Core.autoScanProgressPrefix({
        scanning: ulState.scanning,
        deepRunning: ulState.deepRunning,
        paused: ulState.paused,
        hidden: !!document.hidden,
        pending: ulState.autoScanPending,
        autoStarted: ulState.autoStarted,
      });
      const stateLabel = prefix ? prefix + ' · ' : '';
      const skipped = ulState.skippedNonOkay + ulState.skippedTraveling + ulState.skippedJail;
      const eligible = Math.max(0, total - skipped);
      const skippedTxt = (ulState.skippedNonOkay ? ' · Skipped ' + ulState.skippedNonOkay + ' non-Okay' : '') + (ulState.skippedTraveling ? ' · Skipped ' + ulState.skippedTraveling + ' Traveling' : '') + (ulState.skippedJail ? ' · Skipped ' + ulState.skippedJail + ' Jail/Fed' : '');
      const deepTxt = (ulState.deepDone ? ' · Deep-checked ' + ulState.deepDone : '') + (ulState.deepQueue.length ? ' · Deep queue ' + ulState.deepQueue.length : '');
      prog.textContent = stateLabel + 'Scanned ' + scanned + '/' + (skipped ? eligible : total) + skippedTxt + ' · ' + rpm + '/' + settings.reqPerMin + ' req/min · Cache hits: ' + ulState.cacheHits + deepTxt;

      const buttons = Core.scanButtonsEnabled(ulState);
      bar.querySelector('#twin-scan-btn').disabled = !buttons.scan || total === 0;
      bar.querySelector('#twin-pause-btn').disabled = !buttons.pause;
      bar.querySelector('#twin-pause-btn').textContent = ulState.paused ? 'Resume' : 'Pause';
      bar.querySelector('#twin-stop-btn').disabled = !buttons.stop;

      if (msg !== undefined) {
        bar.querySelector('#twin-api-msg').textContent = msg;
      } else if (storageWriteFailed) {
        bar.querySelector('#twin-api-msg').textContent = 'Storage write failed (quota). Cache or settings may not persist.';
      }
    }

    function renderRowBadge(row) {
      beginTwinDomWrite();
      try {
      let wrap = row.li.querySelector('.twin-row-wrap');
      if (!wrap) {
        wrap = document.createElement('div');
        wrap.className = 'twin-row-wrap';
        row.li.appendChild(wrap);
      }

      const wasOpen = !!wrap.querySelector('.twin-row-drawer.twin-open');
      const est = row.estimate;
      let pillHtml = '';
      let drawerHtml = '';

      if (row.scanning) {
        pillHtml = tierBadgeHtml('unscanned', 'Scanning…') + '<span class="twin-row-meta">Fetching crime &amp; jail snapshots…</span>';
      } else if (row.error) {
        pillHtml = tierBadgeHtml('reset', 'Error') + '<span class="twin-row-meta">' + escapeHtml(row.error) + '</span>';
      } else if (!est && row.skipped) {
        pillHtml = tierBadgeHtml('unscanned', 'Skipped') +
          '<span class="twin-row-skipped">Status: ' + escapeHtml(row.domStatus) + ' — skipped before API calls' + (row.skipped === 'traveling' ? ' (Hide Traveling)' : row.skipped === 'non-okay' ? ' (Okay Only)' : '') + '. Click to scan anyway.</span>';
      } else if (!est) {
        const statusNote = row.domStatus && row.domStatus !== 'Okay' ? ' · Status: ' + row.domStatus : '';
        pillHtml = tierBadgeHtml('unscanned', 'Unscanned') +
          '<span class="twin-row-meta">Click to scan player' + escapeHtml(statusNote) + '</span>' +
          '<span class="twin-elig" title="Hidden Torn eligibility check still decides whether Arrest appears">Eligibility hidden</span>';
      } else if (est.tier === 'reset') {
        pillHtml = tierBadgeHtml('reset', est.domStatus === 'Federal' ? 'Federal' : 'In Jail') +
          (Core.isCrimesV1Estimate(est) ? c10MarkerHtml() : '') +
          '<span class="twin-row-meta">Warrant reset / unavailable</span>' +
          lastActiveHtml(est);
        drawerHtml = '<div class="twin-sub">Player is currently in ' + escapeHtml(est.domStatus) + '. Warrant resets on jail.</div>' +
          renderV1CrimePills(est.v1Crimes);
      } else {
        const rangeStr = Core.formatMoney(est.low) + '–' + Core.formatMoney(est.high) + ' (~' + Core.formatMoney(est.mid) + ')';
        const cautionHtml = est.longStreakCaution ? '<span class="twin-caution" title="Long jail-free streak (>90d) — could have hidden crit-fail reset">⚠ &gt;90d streak</span>' : '';
        const isV1 = Core.isCrimesV1Estimate(est);
        const modeTag = isV1 ? c10MarkerHtml() : (est.hasSkills ? '' : '<span class="twin-sub">[fast]</span>');
        const crimeMeta = isV1
          ? (est.v1NoCrimes
            ? '· No crimes / no warrant'
            : '· ' + Core.formatDays(est.daysSinceJail) + ' since jail' + (Core.readableV1CrimeTotal(est.v1Crimes) != null ? ' · ' + Core.formatNum(est.totalOffenses) + ' crimes' : ''))
          : '· ' + Core.formatDays(est.daysSinceJail) + ' · ' + Core.formatNum(est.totalOffenses) + ' crimes';
        pillHtml = tierBadgeHtml(est.tier, est.tierLabel) +
          '<span class="twin-row-val">' + rangeStr + '</span>' +
          '<span class="twin-row-meta">' + crimeMeta + '</span>' +
          lastActiveHtml(est) +
          cautionHtml + modeTag +
          '<span class="twin-elig" title="Hidden Torn eligibility check still decides whether Arrest appears">Eligibility hidden</span>';

        const notesHtml = est.notes && est.notes.length
          ? '<ul class="twin-note-list">' + est.notes.map((n) => '<li>' + escapeHtml(n) + '</li>').join('') + '</ul>'
          : '';
        const deepLabel = isV1 ? 'Deep Check (Crimes 1.0)' : 'Deep Check (Skills + Reset Day)';
        const showDeep = isV1 ? !(est.v1Crimes && (est.v1Crimes.theft != null || est.v1Crimes.sell_illegal_goods != null)) : !est.hasSkills;
        drawerHtml = isV1 ? `
          <div class="twin-row" style="justify-content:space-between;margin-bottom:4px;">
            <span><strong>C1.0 estimate:</strong> ${Core.formatMoney(est.mid)} (${Core.formatMoney(est.low)}–${Core.formatMoney(est.high)})</span>
            <span class="twin-sub">Last jail snapshot: ${escapeHtml(est.lastJailDate || 'Never/Unknown')} (${Core.formatDays(est.daysSinceJail)})</span>
          </div>
          ${renderV1CrimePills(est.v1Crimes)}
          ${notesHtml}
          <div class="twin-row" style="margin-top:6px;">
            ${showDeep ? '<button type="button" class="twin-btn twin-btn-sm twin-btn-primary twin-deep-btn"' + ((row.scanning || row.deepening) ? ' disabled' : '') + '>' + deepLabel + '</button>' : ''}
            <button type="button" class="twin-btn twin-btn-sm twin-rescan-btn"${(row.scanning || row.deepening) ? ' disabled' : ''}>Rescan</button>
          </div>
        ` : `
          <div class="twin-row" style="justify-content:space-between;margin-bottom:4px;">
            <span><strong>Category model:</strong> ${Core.formatMoney(est.mid)} (${Core.formatMoney(est.low)}–${Core.formatMoney(est.high)}) · <strong>Flat model:</strong> ${Core.formatMoney(est.flatMid)}</span>
            <span class="twin-sub">Last jail snapshot: ${escapeHtml(est.lastJailDate || 'Never/Unknown')} (${Core.formatDays(est.daysSinceJail)})</span>
          </div>
          ${renderCategoryPills(est.byCategory, est.organizedCrimes)}
          ${est.skills ? '<div class="twin-sub" style="margin-top:4px;">Crimes 2.0 Skills:</div>' + renderSkillsSummary(est.skills) : ''}
          ${notesHtml}
          <div class="twin-row" style="margin-top:6px;">
            ${showDeep ? '<button type="button" class="twin-btn twin-btn-sm twin-btn-primary twin-deep-btn"' + ((row.scanning || row.deepening) ? ' disabled' : '') + '>' + deepLabel + '</button>' : ''}
            <button type="button" class="twin-btn twin-btn-sm twin-rescan-btn"${(row.scanning || row.deepening) ? ' disabled' : ''}>Rescan</button>
          </div>
        `;
      }

      const recentArrestHtml = est ? recentArrestNoteHtml(row.id) : '';
      const starHtml = est && !row.scanning ? starButtonHtml(row.id) : '';
      const deepTag = row.deepening ? '<span class="twin-row-deepening">Deep-checking…</span>' : '';
      const html =
        '<div class="twin-row-pill">' + pillHtml + recentArrestHtml + deepTag + starHtml + '</div>' +
        (drawerHtml ? '<div class="twin-row-drawer' + (wasOpen ? ' twin-open' : '') + '">' + drawerHtml + '</div>' : '');
      if (wrap.getAttribute('data-twin-html') === html) return;
      wrap.setAttribute('data-twin-html', html);
      wrap.innerHTML = html;
      } finally {
        endTwinDomWrite();
      }
    }

    function bindListDelegation(listEl) {
      if (!listEl || listEl.dataset.twinDelegated === '1') return;
      listEl.dataset.twinDelegated = '1';
      listEl.addEventListener('click', (e) => {
        const li = e.target && e.target.closest ? e.target.closest('li') : null;
        if (!li) return;
        const link = li.querySelector('a[href*="profiles.php?XID="]');
        const m = link && link.href ? link.href.match(/XID=(\d+)/i) : null;
        const row = m ? ulState.rowById[m[1]] : null;
        if (!row) return;
        const starBtn = e.target.closest('[data-twin-star]');
        if (starBtn) {
          e.stopPropagation();
          e.preventDefault();
          toggleSaveRow(row);
          return;
        }
        if (e.target.closest('.twin-deep-btn')) {
          e.stopPropagation();
          if (row.scanning || row.deepening) return;
          scanSingleRow(row, { deep: true, v1Crimes: true, forceRefresh: false });
          return;
        }
        if (e.target.closest('.twin-rescan-btn')) {
          e.stopPropagation();
          if (row.scanning || row.deepening) return;
          scanSingleRow(row, { deep: true, v1Crimes: true, forceRefresh: true });
          return;
        }
        if (e.target.closest('.twin-row-pill')) {
          e.stopPropagation();
          const drawerEl = li.querySelector('.twin-row-drawer');
          if (!row.estimate && !row.scanning) {
            scanSingleRow(row, { deep: !settings.fastScan, forceRefresh: false });
          } else if (drawerEl) {
            drawerEl.classList.toggle('twin-open');
          }
        }
      });
    }

    async function scanSingleRow(row, opts) {
      if (!getApiKey()) {
        updateProgressBar('Set your Torn API key first.');
        openApiKeyModal();
        return;
      }
      if (row.scanning || row.deepening) return;
      refreshRowLiveStatus(row);
      if (row.domStatus === 'Jail' || row.domStatus === 'Federal') {
        renderRowBadge(row);
        requestSortAndFilter();
        return;
      }
      row.scanning = true;
      row.deepening = !!opts.deep;
      row.error = null;
      renderRowBadge(row);
      try {
        if (ulState.stopRequested) {
          const err = new Error('Scan stopped');
          err.code = 'ABORTED';
          throw err;
        }
        const res = await fetchPlayerEstimate(row.id, {
          deep: !!opts.deep,
          v1Crimes: !!opts.v1Crimes,
          domStatus: row.domStatus,
          forceRefresh: !!opts.forceRefresh,
          fastSkipRecentJail: settings.fastSkipRecentJail,
        });
        row.estimate = res.estimate;
        row.skipped = null;
        if (res.fromCache) ulState.cacheHits++;
        await maybeRefreshRecentCrimes(row);
        refreshSavedIfPresent(row.id, row.estimate, row.domStatus);
      } catch (err) {
        if (err && err.code === 'ABORTED') {
          row.error = null;
        } else {
          row.error = err && err.message ? err.message : 'Scan failed';
          recordDiagEvent('scan', err && err.code, row.error);
        }
        if (err && Core.isFatalApiCode(err.code)) {
          ulState.stopRequested = true;
          updateProgressBar(Core.fatalApiMessage(err.code));
        }
      } finally {
        row.scanning = false;
        row.deepening = false;
        renderRowBadge(row);
        requestSortAndFilter();
        updateProgressBar();
        if (!opts.deep && ulState.scanning && !ulState.stopRequested) queueAutoDeep(row);
      }
    }

    function scanHeld() {
      return Core.scanWorkPaused({
        paused: ulState.paused,
        autoPausedByHidden: ulState.autoPausedByHidden,
        hidden: typeof document !== 'undefined' && document.hidden,
      });
    }

    async function startBulkScan(opts) {
      const auto = !!(opts && opts.auto);
      if (ulState.scanning) return;
      if (auto && document.hidden) {
        ulState.autoScanPending = true;
        updateProgressBar();
        return;
      }
      if (!getApiKey()) {
        if (auto) return;
        updateProgressBar('Set your Torn API key first.');
        openApiKeyModal();
        return;
      }
      ulState.scanning = true;
      ulState.autoStarted = auto;
      ulState.paused = false;
      ulState.stopRequested = false;
      ulState.lastScanSortAt = Date.now();
      ulState.autoScanPending = false;
      scanAbortCheck = () => !!(ulState.stopRequested);
      ulState.skippedNonOkay = 0;
      ulState.skippedTraveling = 0;
      ulState.skippedJail = 0;
      ulState.deepDone = 0;
      updateProgressBar('');

      ulState.rows.forEach((row) => {
        refreshRowLiveStatus(row);
        renderRowBadge(row);
      });
      applySortAndFilter();

      const snapshotRows = ulState.rows.slice();
      const workers = [];
      let cursor = 0;
      async function worker() {
        while (cursor < snapshotRows.length) {
          if (ulState.stopRequested) break;
          while (scanHeld() && !ulState.stopRequested) {
            await sleep(150);
          }
          if (ulState.stopRequested) break;
          const row = snapshotRows[cursor++];
          if (!row) break;
          refreshRowLiveStatus(row);
          if (row.estimate && (settings.fastScan || row.estimate.hasSkills || Core.isCrimesV1Estimate(row.estimate) || row.estimate.tier === 'reset')) {
            if (row.estimate.tier === 'reset') {
              ulState.skippedJail++;
              renderRowBadge(row);
            } else {
              try {
                if (Core.lastActionNeedsRefresh(row.estimate, liveNowSec())) {
                  await refreshCachedLastAction(row.id, getCachedEntry(row.id));
                }
                await maybeRefreshRecentCrimes(row);
                refreshRowLiveStatus(row);
                renderRowBadge(row);
              } catch (err) {
                if (err && err.code === 'ABORTED') break;
                if (err && Core.isFatalApiCode(err.code)) {
                  ulState.stopRequested = true;
                  updateProgressBar(Core.fatalApiMessage(err.code));
                  break;
                }
              }
            }
            continue;
          }
          if (ulState.hideRecentArrests !== false && getRecentArrest(row.id)) {
            row.skipped = 'recent-arrest';
            renderRowBadge(row);
            requestSortAndFilter();
            updateProgressBar();
            continue;
          }
          const decision = Core.scanSkipDecision(row.domStatus, ulState.okayOnly, ulState.hideTraveling);
          if (decision.skip) {
            if (decision.markReset) {
              ulState.skippedJail++;
              refreshRowLiveStatus(row);
            } else {
              if (decision.reason === 'traveling') ulState.skippedTraveling++;
              else ulState.skippedNonOkay++;
              if (!row.estimate) row.skipped = decision.reason;
            }
            renderRowBadge(row);
            requestSortAndFilter();
            updateProgressBar();
            continue;
          }
          row.skipped = null;
          await scanSingleRow(row, { deep: !settings.fastScan, forceRefresh: false });
        }
      }
      const n = Math.min(MAX_CONCURRENT, Math.max(1, snapshotRows.length));
      for (let i = 0; i < n; i++) workers.push(worker());
      await Promise.all(workers);

      ulState.scanning = false;
      ulState.paused = false;
      if (!ulState.stopRequested) queueAutoDeepForVisible();
      if (!ulState.deepRunning && !ulState.deepQueue.length) ulState.autoStarted = false;
      flushSortAndFilter();
      updateProgressBar(ulState.stopRequested ? 'Scan stopped.' : (auto ? 'Auto-scan complete.' : 'Scan complete.'));
    }

    const SCAN_RESORT_MS = 1100;

    function beginTwinDomWrite() {
      ulState.twinDomWriteDepth++;
      if (ulState.twinDomWriteDepth > 1) return;
      ulState.applyingDom = true;
      if (ulState.listObserver) ulState.listObserver.disconnect();
      if (ulState.parentObserver) ulState.parentObserver.disconnect();
    }

    function endTwinDomWrite() {
      ulState.twinDomWriteDepth = Math.max(0, ulState.twinDomWriteDepth - 1);
      if (ulState.twinDomWriteDepth > 0) return;
      const listEl = ulState.attachedList || findListContainer();
      const host = (listEl && listEl.parentNode) || document.body;
      if (ulState.listObserver) {
        ulState.listObserver.takeRecords();
        if (listEl) ulState.listObserver.observe(listEl, { childList: true, subtree: true });
        ulState.listObserver.takeRecords();
      }
      if (ulState.parentObserver) {
        ulState.parentObserver.takeRecords();
        ulState.parentObserver.observe(host, { childList: true });
        ulState.parentObserver.takeRecords();
      }
      ulState.applyingDom = false;
    }

    function playerListItems(listEl) {
      return Array.from(listEl.children).filter((el) => (
        el.tagName === 'LI' && el.querySelector && el.querySelector('a[href*="profiles.php?XID="]')
      ));
    }

    function applyPlayerDomOrder(listEl, desiredRows) {
      let moves = 0;
      for (let slot = 0; slot < desiredRows.length; slot++) {
        const players = playerListItems(listEl);
        const node = desiredRows[slot] && desiredRows[slot].li;
        if (!node) continue;
        if (players[slot] === node) continue;
        const anchor = players[slot] || null;
        if (anchor) listEl.insertBefore(node, anchor);
        else {
          const last = players[players.length - 1];
          if (last && last.nextSibling) listEl.insertBefore(node, last.nextSibling);
          else listEl.appendChild(node);
        }
        moves++;
      }
      return moves;
    }

    function requestSortAndFilter(opts) {
      const immediate = !!(opts && opts.immediate) || !(ulState.scanning || ulState.deepRunning);
      if (immediate) {
        flushSortAndFilter();
        return;
      }
      if (ulState.sortTimer) return;
      const wait = Math.max(0, SCAN_RESORT_MS - (Date.now() - (ulState.lastScanSortAt || 0)));
      ulState.sortTimer = setTimeout(() => {
        ulState.sortTimer = null;
        applySortAndFilter();
      }, wait);
    }

    function flushSortAndFilter() {
      if (ulState.sortTimer) {
        clearTimeout(ulState.sortTimer);
        ulState.sortTimer = null;
      }
      applySortAndFilter();
    }

    function applySortAndFilter() {
      const listEl = findListContainer();
      if (!listEl) return;

      const { visible, hidden } = Core.filterAndSortRows(ulState.rows, {
        sortBy: ulState.sortBy,
        minWarrant: ulState.minWarrant,
        maxWarrant: ulState.maxWarrant,
        hideNotWorthIt: ulState.hideNotWorthIt,
        hideV1: ulState.hideV1,
        okayOnly: ulState.okayOnly,
        hideTraveling: ulState.hideTraveling,
        minDaysSinceJail: ulState.minDaysSinceJail,
        hideRecentArrests: ulState.hideRecentArrests !== false,
        recentArrests: recentArrests,
        hideInactive30d: ulState.hideInactive30d !== false,
        hideUnder85Crimes7d: ulState.hideUnder85Crimes7d !== false,
        nowSec: liveNowSec(),
      });

      beginTwinDomWrite();
      try {
        const desired = visible.concat(hidden);
        desired.forEach((row, idx) => {
          row.li.classList.toggle('twin-hidden-row', idx >= visible.length);
        });
        applyPlayerDomOrder(listEl, desired);
        ulState.lastScanSortAt = Date.now();
      } finally {
        endTwinDomWrite();
      }

      const showingEl = document.getElementById('twin-showing');
      if (showingEl) {
        showingEl.textContent = 'Showing ' + visible.length + ' / ' + ulState.rows.length + ' players';
      }
    }

    function collectRows(listEl) {
      const lis = Array.from(listEl.children).filter((el) => el.tagName === 'LI' && el.querySelector('a[href*="profiles.php?XID="]'));
      const newRows = [];
      const newById = {};

      for (let i = 0; i < lis.length; i++) {
        const li = lis[i];
        const link = li.querySelector('a[href*="profiles.php?XID="]');
        const m = link && link.href ? link.href.match(/XID=(\d+)/i) : null;
        if (!m) continue;
        const id = m[1];
        const prev = ulState.rowById[id];
        let origIdx;
        if (prev && prev.origIdx != null) origIdx = prev.origIdx;
        else if (li.dataset.twinOrigIdx != null && li.dataset.twinOrigIdx !== '') origIdx = Number(li.dataset.twinOrigIdx);
        else origIdx = i;
        if (li.dataset.twinOrigIdx == null || li.dataset.twinOrigIdx === '') {
          li.dataset.twinOrigIdx = String(origIdx);
        }

        const row = {
          id,
          li,
          origIdx,
          domStatus: 'Okay',
          estimate: prev && prev.li === li ? prev.estimate : null,
          scanning: false,
          deepening: false,
          error: null,
          skipped: prev && prev.li === li ? (prev.skipped || null) : null,
        };
        refreshRowLiveStatus(row);
        newRows.push(row);
        newById[id] = row;
      }

      ulState.rows = newRows;
      ulState.rowById = newById;
      beginTwinDomWrite();
      try {
        for (let i = 0; i < newRows.length; i++) {
          renderRowBadge(newRows[i]);
        }
      } finally {
        endTwinDomWrite();
      }
      applySortAndFilter();
      updateProgressBar();
      renderSavedDrawer();
      noteListIdsAndMaybeAutoScan();
    }

    function noteListIdsAndMaybeAutoScan() {
      const ids = ulState.rows.map((r) => r.id);
      const firstAttach = !ulState.viewIdKey;
      const change = Core.autoScanOnListChange(
        ulState.viewIdKey ? ulState.viewIdKey.split(',') : [],
        ids,
        false
      );
      if (!firstAttach && !change.retrigger) return;
      ulState.viewIdKey = change.viewKey;
      if (change.retrigger) ulState.autoStoppedForView = false;
      if (!ids.length) return;
      scheduleAutoScan();
    }

    function scheduleAutoScan() {
      if (ulState.autoScanTimer) clearTimeout(ulState.autoScanTimer);
      ulState.autoScanTimer = setTimeout(() => {
        ulState.autoScanTimer = null;
        maybeStartAutoScan();
      }, Core.AUTO_SCAN_DEBOUNCE_MS);
    }

    function maybeStartAutoScan() {
      const hidden = typeof document !== 'undefined' && document.hidden;
      const decision = Core.autoScanOnAttach({
        isUserList: true,
        autoScan: settings.autoScan,
        hasKey: !!getApiKey(),
        hidden,
        autoStoppedForView: ulState.autoStoppedForView,
        scanning: ulState.scanning,
      });
      if (decision.pending) {
        ulState.autoScanPending = true;
        updateProgressBar();
        return;
      }
      if (!decision.start) return;
      startBulkScan({ auto: true });
    }

    function currentListIds(listEl) {
      return playerListItems(listEl)
        .map((el) => {
          const a = el.querySelector && el.querySelector('a[href*="profiles.php?XID="]');
          const m = a && a.href ? a.href.match(/XID=(\d+)/i) : null;
          return m ? m[1] : '';
        })
        .filter(Boolean);
    }

    function isTwinOnlyMutation(mutation) {
      const target = mutation && mutation.target;
      if (target && target.closest && target.closest('[class*="twin-"]')) return true;
      if (target && target.classList && (
        target.classList.contains('twin-row-wrap') ||
        target.classList.contains('twin-row-pill') ||
        target.classList.contains('twin-row-drawer')
      )) return true;
      const nodes = [];
      if (mutation.addedNodes) Array.prototype.push.apply(nodes, mutation.addedNodes);
      if (mutation.removedNodes) Array.prototype.push.apply(nodes, mutation.removedNodes);
      if (!nodes.length) return false;
      return nodes.every((n) => {
        if (!n || n.nodeType !== 1) return true;
        const cls = String(n.className || '');
        return cls.indexOf('twin-') >= 0;
      });
    }

    function attachToList() {
      const listEl = findListContainer();
      if (!listEl) return false;
      ensureControlBar(listEl);
      bindListDelegation(listEl);
      collectRows(listEl);
      ulState.attachedList = listEl;

      if (ulState.listObserver) ulState.listObserver.disconnect();
      if (ulState.parentObserver) ulState.parentObserver.disconnect();
      let debounceTimer = null;
      const host = listEl.parentNode || document.body;

      function scheduleListRefresh() {
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
          if (ulState.applyingDom) return;
          const live = findListContainer();
          if (!live) return;
          if (live !== ulState.attachedList) {
            attachToList();
            return;
          }
          const currentIds = currentListIds(live);
          const prevIds = ulState.rows.map((r) => r.id);
          const changed = currentIds.length !== prevIds.length || currentIds.some((id) => !ulState.rowById[id]);
          if (changed) {
            if (ulState.scanning || ulState.deepRunning) ulState.stopRequested = true;
            Array.from(live.children).forEach((el) => { if (el.dataset) delete el.dataset.twinOrigIdx; });
            ulState.rowById = {};
            collectRows(live);
          } else {
            ulState.rows.forEach((row) => {
              refreshRowLiveStatus(row);
              renderRowBadge(row);
            });
            requestSortAndFilter();
          }
        }, 250);
      }

      ulState.listObserver = new MutationObserver((mutations) => {
        if (ulState.applyingDom) return;
        const live = findListContainer();
        if (!live) return;
        const relevant = mutations.some((m) => !isTwinOnlyMutation(m) && (m.target === live || (live.contains && live.contains(m.target))));
        if (!relevant) return;
        scheduleListRefresh();
      });
      ulState.parentObserver = new MutationObserver((mutations) => {
        if (ulState.applyingDom) return;
        const live = findListContainer();
        if (live && live !== ulState.attachedList) {
          clearTimeout(debounceTimer);
          debounceTimer = setTimeout(() => attachToList(), 120);
          return;
        }
        if (!live) return;
        const relevant = mutations.some((m) => !isTwinOnlyMutation(m) && (m.target === host || m.target === live));
        if (!relevant) return;
        scheduleListRefresh();
      });
      ulState.listObserver.observe(listEl, { childList: true, subtree: true });
      ulState.parentObserver.observe(host, { childList: true });
      return true;
    }

    function reloadListFromNav() {
      if (ulState.scanning || ulState.deepRunning) ulState.stopRequested = true;
      setTimeout(() => {
        const listEl = findListContainer();
        if (!listEl) {
          attachToList();
          return;
        }
        Array.from(listEl.children).forEach((el) => { if (el.dataset) delete el.dataset.twinOrigIdx; });
        ulState.rowById = {};
        if (listEl !== ulState.attachedList) attachToList();
        else collectRows(listEl);
      }, 600);
    }

    // Keep watching: Torn can render the list after 18s, or replace it later.
    const bootTimer = setInterval(() => {
      const listEl = findListContainer();
      if (listEl && listEl !== ulState.attachedList) attachToList();
      else if (listEl && ulState.attachedList === listEl && !document.getElementById('twin-bar')) ensureControlBar(listEl);
    }, 500);

    window.addEventListener('hashchange', reloadListFromNav);
    window.addEventListener('popstate', reloadListFromNav);

    document.addEventListener('visibilitychange', () => {
      const vis = Core.autoScanOnVisibility(!!document.hidden, {
        isUserList: true,
        autoScan: settings.autoScan,
        hasKey: !!getApiKey(),
        autoStoppedForView: ulState.autoStoppedForView,
        scanning: ulState.scanning,
        deepRunning: ulState.deepRunning,
        pending: ulState.autoScanPending,
      });
      ulState.autoPausedByHidden = vis.autoPausedByHidden;
      if (vis.pending) ulState.autoScanPending = true;
      if (!document.hidden) {
        ulState.autoScanPending = false;
        if (vis.startPending) scheduleAutoScan();
      }
      updateProgressBar();
    });

    onAutoScanSettingChange((on) => {
      const toggle = Core.autoScanOnToggle(on, {
        autoStarted: ulState.autoStarted,
        scanning: ulState.scanning,
        deepRunning: ulState.deepRunning,
        pending: ulState.autoScanPending,
      });
      if (!toggle.autoScan) {
        ulState.autoScanPending = false;
        if (ulState.autoScanTimer) {
          clearTimeout(ulState.autoScanTimer);
          ulState.autoScanTimer = null;
        }
        if (toggle.stopAutoStarted) {
          ulState.stopRequested = true;
          ulState.paused = false;
          ulState.deepQueue.length = 0;
          ulState.deepQueued = {};
        }
      } else if (!ulState.scanning) {
        scheduleAutoScan();
      }
      updateProgressBar();
    });

    if (typeof document !== 'undefined' && document.hidden) {
      ulState.autoPausedByHidden = true;
    }
    void bootTimer;
    twinSurfaceCleanup = () => {
      ulState.stopRequested = true;
      clearInterval(bootTimer);
      if (ulState.autoScanTimer) clearTimeout(ulState.autoScanTimer);
      if (ulState.sortTimer) clearTimeout(ulState.sortTimer);
      if (ulState.listObserver) ulState.listObserver.disconnect();
      if (ulState.parentObserver) ulState.parentObserver.disconnect();
      const bar = document.getElementById('twin-bar');
      if (bar) bar.remove();
      document.querySelectorAll('.twin-row-wrap').forEach((el) => el.remove());
      document.querySelectorAll('.twin-hidden-row').forEach((el) => el.classList.remove('twin-hidden-row'));
      liveUserListState = null;
    };
  }

  // =====================================================================
  // SURFACE 2: PLAYER PROFILE (profiles.php?XID=...)
  // =====================================================================
  function initProfilePage() {
    const m = window.location.search.match(/[?&]XID=(\d+)/i);
    if (!m) return;
    const playerId = m[1];

    let profileEst = null;
    let profileDomStatus = 'Okay';
    function profilePlayerName() {
      const el = document.querySelector('.profile-container .name, [class*="profile-name"], .profile-wrapper h4, h4');
      let txt = el ? (el.textContent || '').replace(/\s+/g, ' ').trim() : '';
      txt = txt.replace(/\s*\[\d+\]\s*$/, '').trim();
      if (!txt) {
        const t = (document.title || '').replace(/\s*\|.*$/, '').trim();
        txt = t && !/^torn$/i.test(t) ? t : '';
      }
      return txt || ('Player ' + playerId);
    }
    function updateProfileStar() {
      const btn = document.getElementById('twin-prof-star');
      if (!btn) return;
      btn.hidden = !profileEst;
      const on = isTargetSaved(playerId);
      btn.textContent = on ? '★' : '☆';
      btn.classList.toggle('twin-star-on', on);
      btn.title = on ? 'Remove from Saved Targets' : 'Save to Saved Targets';
    }

    function mountCard() {
      if (document.getElementById('twin-profile-card')) return true;
      const host = Core.queryFirstSelector(document, Core.PROFILE_CARD_HOST_SELECTORS);
      if (!host) return false;

      const card = document.createElement('div');
      card.id = 'twin-profile-card';
      card.className = 'twin-box';
      card.innerHTML = `
        <div class="twin-header">
          <div class="twin-title">
            <span>Angler</span> <span class="twin-sub">Torn Warrants &amp; Arrests · Deepwater Services</span>
            <span id="twin-prof-tier"></span>
          </div>
          <div class="twin-row" style="gap:6px;">
            <span class="twin-elig" title="Hidden Torn eligibility check still decides whether Arrest appears">Eligibility hidden</span>
            ${supportButtonsHtml()}
            <button type="button" class="twin-star" id="twin-prof-star" data-twin-star="${playerId}" title="Save to Saved Targets" hidden>☆</button>
            <button type="button" class="twin-btn twin-btn-sm" id="twin-prof-refresh">Refresh</button>
            <button type="button" class="twin-btn twin-btn-sm" data-twin-key-btn data-twin-set-key title="Set Torn API Key">${getApiKey() ? 'API Key · On' : 'API Key'}</button>
            <button type="button" class="twin-btn twin-btn-sm" id="twin-prof-settings">⚙</button>
          </div>
        </div>
        ${keyBannerHtml()}
        <div class="twin-body" id="twin-prof-body">
          <div class="twin-sub">Loading warrant estimate…</div>
        </div>
      `;
      host.insertBefore(card, host.firstChild);
      bindSupportButtons(card);
      bindKeyUi(card);
      twinKeyRefresh = () => { refreshKeyUi(); loadProfileData(false); };
      refreshKeyUi();

      card.querySelector('#twin-prof-refresh').addEventListener('click', () => loadProfileData(true));
      card.querySelector('#twin-prof-star').addEventListener('click', () => {
        if (!profileEst) return;
        if (isTargetSaved(playerId)) unsaveTarget(playerId);
        else saveTarget(playerId, profilePlayerName(), profileEst, profileDomStatus);
      });
      onSavedTargetsChange(() => updateProfileStar());
      card.querySelector('#twin-prof-settings').addEventListener('click', () => openSettingsModal(() => loadProfileData(false)));

      loadProfileData(false);
      return true;
    }

    async function loadProfileData(forceRefresh) {
      const body = document.getElementById('twin-prof-body');
      const tierSlot = document.getElementById('twin-prof-tier');
      if (!body) return;

      if (!getApiKey()) {
        tierSlot.innerHTML = tierBadgeHtml('unscanned', 'No API Key');
        body.innerHTML = '<div class="twin-sub">Set a Public Torn API key to estimate warrants.</div>' +
          '<button type="button" class="twin-btn twin-btn-primary" data-twin-set-key>Set Torn API Key</button>';
        bindKeyUi(body);
        refreshKeyUi();
        return;
      }

      body.innerHTML = '<div class="twin-sub">Fetching crime history, jail snapshots, skills &amp; bounties…</div>';
      const domStatus = detectProfileDomStatus();

      try {
        const [estRes, bounties] = await Promise.all([
          fetchPlayerEstimate(playerId, { deep: true, v1Crimes: true, domStatus, forceRefresh }),
          fetchPlayerBounties(playerId),
        ]);
        const est = estRes.estimate;
        profileEst = est;
        profileDomStatus = domStatus;
        refreshSavedIfPresent(playerId, est, domStatus);
        updateProfileStar();
        tierSlot.innerHTML = tierBadgeHtml(est.tier, est.tierLabel) + (Core.isCrimesV1Estimate(est) ? c10MarkerHtml() : '');

        let html = '';
        const rangeText = Core.formatMoney(est.low) + ' – ' + Core.formatMoney(est.high);
        const isV1 = Core.isCrimesV1Estimate(est);
        html += `
            <div class="twin-profile-grid">
              <div class="twin-stat-card">
                <div class="twin-stat-label">Est. Warrant Range</div>
                <div class="twin-stat-val">${rangeText}</div>
              </div>
              <div class="twin-stat-card">
                <div class="twin-stat-label">${isV1 ? 'C1.0 Mid Estimate' : 'Mid Estimate (Flat)'}</div>
                <div class="twin-stat-val">${Core.formatMoney(est.mid)}${isV1 ? '' : ' <span class="twin-sub">(' + Core.formatMoney(est.flatMid) + ')</span>'}</div>
              </div>
              <div class="twin-stat-card">
                <div class="twin-stat-label">Days Since Last Jail</div>
                <div class="twin-stat-val">${Core.formatDays(est.daysSinceJail)} <span class="twin-sub">${escapeHtml(est.lastJailDate || '')}</span></div>
              </div>
              <div class="twin-stat-card">
                <div class="twin-stat-label">${isV1 ? 'Lifetime Crimes' : 'Offenses Since Jail'}</div>
                <div class="twin-stat-val">${Core.formatNum(est.totalOffenses)}</div>
              </div>
            </div>
          `;
        if (isV1) {
          html += renderV1CrimePills(est.v1Crimes);
        } else {
          html += '<div class="twin-sub" style="margin-top:2px;">Offenses by category since last jail:</div>';
          html += renderCategoryPills(est.byCategory, est.organizedCrimes);
          if (est.skills) {
            html += '<div class="twin-sub" style="margin-top:2px;">Crimes 2.0 Skill Clues (1–100):</div>';
            html += renderSkillsSummary(est.skills);
          }
        }

        html += '<div class="twin-sub" style="margin-top:4px;">' + lastActiveHtml(est) + '</div>';
        const recentNote = recentArrestNoteHtml(playerId);
        if (recentNote) html = '<div style="margin-bottom:6px;">' + recentNote + '</div>' + html;

        if (est.notes && est.notes.length) {
          html += '<ul class="twin-note-list">' + est.notes.map((n) => '<li>' + escapeHtml(n) + '</li>').join('') + '</ul>';
        }

        if (bounties && bounties.length > 0) {
          const totalReward = bounties.reduce((sum, b) => sum + (Number(b.reward) || 0) * (Number(b.quantity) || 1), 0);
          const maxReward = bounties.reduce((mx, b) => Math.max(mx, Number(b.reward) || 0), 0);
          const totalQty = bounties.reduce((sum, b) => sum + (Number(b.quantity) || 1), 0);
          html += `
            <div class="twin-bounty-box">
              <strong>Player Bounties (separate from Arrest Warrant):</strong>
              ${totalQty} active ${totalQty === 1 ? 'bounty' : 'bounties'} · Top: ${Core.formatMoney(maxReward)} · Total pool: ${Core.formatMoney(totalReward)}
            </div>
          `;
        }

        body.innerHTML = html;
      } catch (err) {
        const msg = err && err.message ? err.message : 'Failed to load estimate';
        recordDiagEvent('profile', err && err.code, msg);
        tierSlot.innerHTML = tierBadgeHtml('reset', 'Error');
        body.innerHTML = '<div class="twin-sub" style="color:#fca5a5;">' + escapeHtml(msg) + '</div>';
      }
    }

    let tries = 0;
    const timer = setInterval(() => {
      tries++;
      if (mountCard() || tries > 50) clearInterval(timer);
    }, 250);
    twinSurfaceCleanup = () => {
      clearInterval(timer);
      const card = document.getElementById('twin-profile-card');
      if (card) card.remove();
    };
  }

  // =====================================================================
  // SURFACE 3: ATTACK PAGE (page.php?sid=attack&user2ID=...)
  // =====================================================================
  let lastAttackEstimate = null;
  const telemetrySentKeys = {};

  function maybeSendArrestTelemetry(targetId) {
    if (!Core.telemetryShouldSend(settings)) return;
    const parsed = Core.parseArrestPayout(document.body ? document.body.innerText || document.body.textContent || '' : '');
    if (!parsed) return;
    const est = lastAttackEstimate && String(lastAttackEstimate.targetId) === String(targetId)
      ? lastAttackEstimate.estimate
      : null;
    const payload = Core.buildTelemetryPayload({
      target_id: Number(targetId),
      arrest_ts: Math.floor(Date.now() / 1000),
      actual_payout: parsed.actual_payout,
      pre_arrest_crime_deltas: est && est.byCategory ? est.byCategory : {},
      days_since_jail: est ? est.daysSinceJail : null,
      skills: est && est.skills ? est.skills : {},
      crime_version: est && est.version ? est.version : 'v2',
      script_version: Core.VERSION,
    });
    if (!payload || !Core.telemetryPayloadHasOnlyAllowlistedKeys(payload)) return;
    const dedupe = String(targetId) + ':' + String(payload.actual_payout);
    if (telemetrySentKeys[dedupe]) return;
    telemetrySentKeys[dedupe] = true;
    const endpoint = Core.normalizeTelemetryEndpoint(settings.telemetryEndpoint);
    if (!endpoint) return;
    try {
      httpPostJson(endpoint, payload, REQUEST_TIMEOUT_MS).catch(() => { /* fire-and-forget */ });
    } catch (e) { /* never block the attack page */ }
  }

  function watchAttackArrestTelemetry(targetId) {
    maybeSendArrestTelemetry(targetId);
    if (typeof MutationObserver !== 'function' || !document.body) return;
    let scheduled = false;
    const obs = new MutationObserver(() => {
      if (scheduled) return;
      scheduled = true;
      setTimeout(() => {
        scheduled = false;
        maybeSendArrestTelemetry(targetId);
      }, 250);
    });
    obs.observe(document.body, { childList: true, subtree: true, characterData: true });
  }

  function initAttackPage() {
    const m = window.location.search.match(/[?&]user2ID=(\d+)/i);
    if (!m) return;
    const targetId = m[1];
    watchAttackArrestTelemetry(targetId);
    watchAttackArrestTap(targetId);

    function readElementLayout(el) {
      try {
        const cs = window.getComputedStyle(el);
        return {
          display: cs.display,
          flexDirection: cs.flexDirection,
          flexWrap: cs.flexWrap,
          gridTemplateColumns: cs.gridTemplateColumns,
        };
      } catch (e) {
        return { display: '', flexDirection: 'row', flexWrap: 'nowrap', gridTemplateColumns: 'none' };
      }
    }

    function findAttackBannerMount() {
      const content = Core.queryFirstSelector(document, Core.ATTACK_BANNER_HOST_SELECTORS);
      if (content) return { parent: content, before: content.firstChild };

      // Fallback when Torn has not created .content-wrapper yet: sit above the
      // attack UI and lift out of fighter flex rows. Never mount into #mainContainer.
      let anchor = document.querySelector('[class*="playersModelWrap"], [class*="playersModel"], #attacker');
      if (!anchor || !anchor.parentElement) return null;
      let parent = anchor.parentElement;
      let before = anchor;
      while (parent && parent !== document.body && parent.id !== 'mainContainer') {
        if (!Core.isHorizontalFlexOrGrid(readElementLayout(parent))) break;
        before = parent;
        parent = parent.parentElement;
      }
      if (!parent || parent === document.body || parent.id === 'mainContainer') return null;
      return { parent: parent, before: before };
    }

    function mountBanner() {
      if (document.getElementById('twin-attack-banner')) return true;
      const mount = findAttackBannerMount();
      if (!mount || !mount.parent) return false;

      const banner = document.createElement('div');
      banner.id = 'twin-attack-banner';
      banner.className = 'twin-attack-banner';
      banner.innerHTML = '<span class="twin-sub">Angler: loading…</span>';
      mount.parent.insertBefore(banner, mount.before || mount.parent.firstChild);

      twinKeyRefresh = () => { refreshKeyUi(); loadAttackData(false); };
      loadAttackData(false);
      return true;
    }

    async function loadAttackData(forceRefresh) {
      const banner = document.getElementById('twin-attack-banner');
      if (!banner) return;

      if (!getApiKey()) {
        banner.innerHTML = tierBadgeHtml('unscanned', 'Angler') +
          '<span class="twin-sub">No Torn API key is saved. Angler needs a Public key.</span>' +
          supportButtonsHtml() +
          '<button type="button" class="twin-btn twin-btn-sm" data-twin-key-btn data-twin-set-key title="Set Torn API Key">API Key</button>' +
          '<button type="button" class="twin-btn twin-btn-primary twin-btn-sm" data-twin-set-key>Set Torn API Key</button>' +
          '<button type="button" class="twin-btn twin-btn-sm" id="twin-atk-settings" style="margin-left:auto;">⚙</button>';
        bindSupportButtons(banner);
        bindKeyUi(banner);
        banner.querySelector('#twin-atk-settings').addEventListener('click', () => openSettingsModal(() => loadAttackData(false)));
        refreshKeyUi();
        return;
      }

      try {
        const res = await fetchPlayerEstimate(targetId, { deep: true, domStatus: detectAttackDomStatus(), forceRefresh });
        const est = res.estimate;
        lastAttackEstimate = { targetId: String(targetId), estimate: est };
        maybeSendArrestTelemetry(targetId);
        let text = '';
        if (est.tier === 'reset') {
          text = 'Warrant reset · ' + Core.formatDays(est.daysSinceJail) + ' since jail';
        } else {
          text = 'Est. Warrant: <strong>' + Core.formatMoney(est.low) + '–' + Core.formatMoney(est.high) + '</strong> (~' + Core.formatMoney(est.mid) + ') · ' +
            Core.formatDays(est.daysSinceJail) + ' since jail' +
            (Core.isCrimesV1Estimate(est) ? '' : ' · ' + Core.formatNum(est.totalOffenses) + ' crimes');
          if (est.longStreakCaution) {
            text += ' <span class="twin-caution">⚠ &gt;90d streak</span>';
          }
        }
        banner.innerHTML = tierBadgeHtml(est.tier, est.tierLabel) +
          (Core.isCrimesV1Estimate(est) ? c10MarkerHtml() : '') +
          '<span>' + text + '</span>' +
          '<span class="twin-elig" title="Hidden Torn eligibility check still decides whether Arrest appears">Eligibility hidden</span>' +
          lastActiveHtml(est) +
          recentArrestNoteHtml(targetId) +
          supportButtonsHtml() +
          '<button type="button" class="twin-btn twin-btn-sm" data-twin-key-btn data-twin-set-key title="Set Torn API Key">API Key · On</button>' +
          '<button type="button" class="twin-btn twin-btn-sm" id="twin-atk-refresh" title="Refresh">↻</button>' +
          '<button type="button" class="twin-btn twin-btn-sm" id="twin-atk-settings" title="Settings">⚙</button>';

        bindSupportButtons(banner);
        bindKeyUi(banner);
        banner.querySelector('#twin-atk-refresh').addEventListener('click', () => loadAttackData(true));
        banner.querySelector('#twin-atk-settings').addEventListener('click', () => openSettingsModal(() => loadAttackData(false)));
      } catch (err) {
        const msg = err && err.message ? err.message : 'Error';
        recordDiagEvent('attack', err && err.code, msg);
        banner.innerHTML = tierBadgeHtml('reset', 'Angler Error') +
          '<span class="twin-sub">' + escapeHtml(msg) + '</span>' +
          supportButtonsHtml() +
          '<button type="button" class="twin-btn twin-btn-sm" data-twin-key-btn data-twin-set-key title="Set Torn API Key">' + (getApiKey() ? 'API Key · On' : 'API Key') + '</button>' +
          '<button type="button" class="twin-btn twin-btn-sm" id="twin-atk-settings" style="margin-left:auto;">⚙</button>';
        bindSupportButtons(banner);
        bindKeyUi(banner);
        banner.querySelector('#twin-atk-settings').addEventListener('click', () => openSettingsModal(() => loadAttackData(false)));
      }
    }

    let tries = 0;
    const timer = setInterval(() => {
      tries++;
      if (mountBanner() || tries > 50) clearInterval(timer);
    }, 250);
    twinSurfaceCleanup = () => {
      clearInterval(timer);
      const banner = document.getElementById('twin-attack-banner');
      if (banner) banner.remove();
    };
  }

  // =====================================================================
  // ROUTER
  // The script matches every torn.com page so Tampermonkey can still inject
  // when query-string @match rules fail, and so SPA navigations can start Angler.
  // Warrant UI stays on User List / profile / attack pages. Desktop installs still
  // get a Set Torn API Key prompt on other Torn pages until a key is saved.
  // =====================================================================
  function teardownTwinSurface() {
    if (typeof twinSurfaceCleanup === 'function') {
      try { twinSurfaceCleanup(); } catch (e) { /* ignore */ }
    }
    twinSurfaceCleanup = null;
    twinActiveSurface = null;
    twinKeyRefresh = function () {};
    const modal = document.getElementById('twin-settings-modal');
    if (modal) modal.remove();
  }

  function routeTwin() {
    const surface = Core.twinSurfaceFromLocation(window.location.pathname, window.location.search);
    if (surface === twinActiveSurface) {
      refreshKeyPrompt();
      try { bugReporter.prefillMail(); } catch (e) { /* ignore */ }
      return;
    }
    teardownTwinSurface();
    injectStyles();
    try { bugReporter.prefillMail(); } catch (e) { /* ignore */ }
    if (!surface) {
      refreshKeyPrompt();
      return;
    }
    twinActiveSurface = surface;
    if (surface === 'userlist') initUserListPage();
    else if (surface === 'profile') initProfilePage();
    else if (surface === 'attack') initAttackPage();
    refreshKeyUi();
  }

  function onTwinUrlMaybeChanged() {
    if (window.location.href === twinLastHref) return;
    twinLastHref = window.location.href;
    routeTwin();
  }

  function hookHistoryMethod(name) {
    const orig = history[name];
    if (typeof orig !== 'function') return;
    history[name] = function () {
      const ret = orig.apply(this, arguments);
      onTwinUrlMaybeChanged();
      return ret;
    };
  }

  twinLastHref = window.location.href;
  routeTwin();
  window.addEventListener('hashchange', onTwinUrlMaybeChanged);
  window.addEventListener('popstate', onTwinUrlMaybeChanged);
  hookHistoryMethod('pushState');
  hookHistoryMethod('replaceState');
  if (typeof window.addEventListener === 'function') {
    window.addEventListener('urlchange', onTwinUrlMaybeChanged);
  }
  // Cheap href check only. No DOM observers or API calls off Angler pages.
  setInterval(onTwinUrlMaybeChanged, 1000);
})();

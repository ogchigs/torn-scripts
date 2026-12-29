// ==UserScript==
// @name         Grassy Knoll OC Assistant
// @namespace    grassy-knoll-14821
// @version      1.4.4
// @updateURL    https://raw.githubusercontent.com/ogchigs/torn-scripts/main/gk-oc-assistant.user.js
// @downloadURL  https://raw.githubusercontent.com/ogchigs/torn-scripts/main/gk-oc-assistant.user.js
// @description  Grassy Knoll [14821] only: CPR vs faction minimums on OC slots, item reminders, best-seat suggestions that keep crimes filling, a faction OC pulse, a leader view, ready-time reminders, and a Join Guard. Talks to api.torn.com, plus Discord only when you send a bug report.
// @author       Grassy Knoll (faction 14821)
// @license      MIT
// @match        https://www.torn.com/factions.php*
// @match        https://www.torn.com/messages.php*
// @run-at       document-idle
// @noframes
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_setClipboard
// @grant        GM_deleteValue
// @grant        GM_xmlhttpRequest
// @grant        GM_registerMenuCommand
// @connect      api.torn.com
// @connect      deepwater-discord-bot.grassyknoll.workers.dev
// ==/UserScript==
//
// Independent implementation. Written from scratch after reviewing two public scripts:
//   * "Monarch Leviathan - OC CPR Highlighter" (Rollock) - no licence, so no code was reused.
//   * "Torn OC Join Guard & Skill Highlighter - Full Deck" (Torn UserScript Writer + Omanpx, MIT).
// Only general ideas (highlight slots by CPR, guard the Join button) were taken.
//
// Compliance notes (Torn Scripting Abuse rule + API ToS, reviewed 2 Dec 2026):
//   * Data comes only from the official API (api.torn.com) or the crimes page the user
//     has manually opened and is actively viewing. No requests to www.torn.com.
//   * API calls are read-only GET, automated only while the tab is visible, rate-limited,
//     and stopped if the key is invalid. The key is never put in a URL or logged.
//   * The script never joins a crime or clicks Join for the user. Join Guard only
//     intercepts the user's own click and, after they confirm, lets their next click through.
//   * Page highlighting is paused when the tab is hidden (not "actively viewing").
//   * No remote code and no alerts for background tabs. Bug reports go to Discord only when you tap Send.
//   * Fails closed if the key is missing, the API errors, or the player is not in 14821.
//   * v1.4.0 endpoints (all GET, all api.torn.com/v2, all cached, all inside the same
//     20 calls/minute cap): user/faction, user/organizedcrimes, user/organizedcrime,
//     user/basic, torn/organizedcrimes, faction/crimes?cat=available, faction/members,
//     faction/crimeexp. Faction endpoints are optional: if the key or the player lacks
//     faction API access, those panels say so and the user-only view keeps working.
//   * Readiness reminders are drawn in the page only while the tab is visible. No
//     browser notifications, no sounds, nothing for background tabs.
//
// Default per-seat CPR targets come from the Grassy Knoll OC playbook (2 Dec 2026).
// Leaders can edit them in Settings or import gk-cpr-targets.json (local file only).
//
// 1.4.4: slot labels are reused on every crimes-page repaint, leftover duplicates are
// removed, and the CPR line wraps inside a narrow role column.

(function () {
  'use strict';

  // =====================================================================
  // PURE LOGIC (no DOM, no network) - unit-tested in test/core.test.js
  // =====================================================================
  const Core = (function () {
    const FACTION_ID = 14821;
    const VERSION = '1.4.4';
    const MEMBERSHIP_TTL_MS = 6 * 60 * 60 * 1000;
    const OC_DATA_TTL_MS = 90 * 1000;              // refresh your slot CPRs while the tab is visible
    const OC_CATALOG_TTL_MS = 24 * 60 * 60 * 1000;
    const OVERRIDE_MS = 30 * 1000;                 // time the user has to click Join again after confirming
    const API_LIMIT = 20;                          // self-imposed cap, well under Torn's 100/min/user
    const API_WINDOW_MS = 60 * 1000;
    // Torn error codes that mean this key must not be used again (API docs: drop invalid keys).
    const DROP_KEY_CODES = [1, 2, 10, 13, 18];
    // Errors that mean "this key/player may not read faction data" (spec: 403 IncorrectIdEntityRelation / AccessLevelTooLow).
    const NO_FACTION_ACCESS_CODES = [7, 16];
    // Cache lifetimes. Every endpoint shares the API_LIMIT cap above.
    const FACTION_CRIMES_TTL_MS = 2 * 60 * 1000;
    const MY_CRIME_TTL_MS = 5 * 60 * 1000;
    const USER_STATUS_TTL_MS = 2 * 60 * 1000;
    const MEMBERS_TTL_MS = 10 * 60 * 1000;
    const CRIMEEXP_TTL_MS = 60 * 60 * 1000;
    const NO_ACCESS_RETRY_MS = 30 * 60 * 1000;     // after a permission error, do not ask again for 30 min
    const HOUR = 3600;
    const SEAT_PLAN_HOURS = 24;                    // GK history: ready_at - planning_at = 24h x seats (no gaps)
    const ACTIVE_HOURS = 72;                       // "recently active" for the leader view
    // Grassy Knoll median winning cash per crime, $M (GK API history 22 Jun - 21 Nov 2026). Ranking only.
    const DEFAULT_VALUES = {"Mob Mentality": 1.1, "Best of the Lot": 1.1, "Gaslight the Way": 6.9, "Market Forces": 4.4, "Smoke and Wing Mirrors": 3.7, "Plucking the Lotus Petal": 8.9, "Snow Blind": 10.6, "Stage Fright": 14.9, "Counter Offer": 25.5, "Guardian Angels": 8.3, "Honey Trap": 12.5, "Bidding War": 130.7, "Dish It Out": 41.2, "Leave No Trace": 23.7, "Sneaky Git Grab": 36.3, "Blast from the Past": 160.9, "Cleared for Takeoff": 177.2, "Window of Opportunity": 25.1, "Break the Bank": 301.0, "Clinical Precision": 106.2, "Ship Happens": 36.0, "Ace in the Hole": 345.9, "Hostile Takeover": 864.9};

    // Fallback by OC level if a crime/seat is missing from the playbook table.
    const DEFAULT_LEVEL_MINS = {"1":50,"2":55,"3":65,"4":70,"5":70,"6":70,"7":70,"8":65,"9":65,"10":65};
    // Per-crime, per-seat target CPR. 0 = "any" (light training seats).
    const DEFAULT_ROLE_OVERRIDES = {"First Aid and Abet":{"Pickpocket":50,"Decoy":50,"Picklock":0},"Mob Mentality":{"Looter #1":50,"Looter #2":0,"Looter #4":0,"Looter #3":0},"Pet Project":{"Picklock":50,"Muscle":50,"Kidnapper":50},"Best of the Lot":{"Muscle":60,"Picklock":50,"Car Thief":50,"Imitator":50},"Cash Me if You Can":{"Thief #1":60,"Thief #2":50,"Lookout":50},"Disorderly Conduct":{"Vandal":60,"Arsonist":60,"Muscle":60,"Looter":60},"Thou Shalt Not Steal":{"Picklock":60,"Pickpocket":60,"Thief":50},"Gaslight the Way":{"Imitator #3":75,"Imitator #2":70,"Looter #3":70,"Imitator #1":60,"Looter #1":60,"Looter #2":60},"Market Forces":{"Enforcer":70,"Negotiator":70,"Muscle":70,"Lookout":70,"Arsonist":60},"Smoke and Wing Mirrors":{"Car Thief":75,"Imitator":70,"Hustler #2":70,"Hustler #1":60},"Earn Your Stripes":{"Picklock":70,"Muscle":70,"Cat Burglar":70,"Hunter":70},"Plucking the Lotus Petal":{"Muscle":75,"Robber #2":70,"Robber #1":70,"Hustler":70},"Snow Blind":{"Hustler":75,"Imitator":75,"Muscle #1":60,"Muscle #2":60},"Stage Fright":{"Sniper":75,"Muscle #1":70,"Enforcer":70,"Muscle #3":60,"Lookout":60,"Muscle #2":60},"Counter Offer":{"Robber":75,"Engineer":70,"Picklock":70,"Hacker":70,"Looter":60},"Guardian Angels":{"Hustler":75,"Engineer":75,"Enforcer":70},"Honey Trap":{"Muscle #2":75,"Muscle #1":75,"Enforcer":70},"No Reserve":{"Techie":75,"Car Thief":75,"Engineer":75},"Bidding War":{"Robber #3":75,"Robber #2":70,"Bomber #2":70,"Driver":70,"Bomber #1":60,"Robber #1":60},"Dish It Out":{"Assassin":75,"Muscle":70,"Saboteur #1":70,"Engineer":70,"Saboteur #2":60},"Leave No Trace":{"Imitator":75,"Negotiator":75,"Techie":70},"Sneaky Git Grab":{"Pickpocket":75,"Imitator":70,"Techie":70,"Hacker":70},"Blast from the Past":{"Muscle":75,"Engineer":70,"Bomber":70,"Hacker":70,"Picklock #1":70,"Picklock #2":0},"Cleared for Takeoff":{"Imitator":75,"Interrogator":75,"Assassin":70,"Pickpocket":70,"Techie":70,"Lookout":70},"Window of Opportunity":{"Looter #2":75,"Muscle #1":70,"Looter #1":70,"Muscle #2":70,"Engineer":70},"Break the Bank":{"Muscle #3":70,"Thief #2":70,"Muscle #1":65,"Robber":65,"Muscle #2":65,"Thief #1":0},"Clinical Precision":{"Imitator":70,"Cleaner":65,"Cat Burglar":65,"Assassin":65},"Ship Happens":{"Engineer":65,"Assassin":65,"Hustler":65,"Spy":65,"Interrogator":65},"Lock Stock":{"Assassin":70,"Hacker":65,"Smuggler":65,"Muscle #1":65,"Muscle #2":65},"Manifest Cruelty":{"Reviver":70,"Interrogator":65,"Hacker":65,"Cat Burglar":65},"Stacking the Deck":{"Imitator":70,"Hacker":70,"Cat Burglar":65,"Driver":0},"Ace in the Hole":{"Hacker":70,"Muscle #2":70,"Imitator":65,"Muscle #1":65,"Driver":65},"Gone Fission":{"Hijacker":70,"Imitator":70,"Bomber":65,"Pickpocket":65,"Engineer":65},"Hostile Takeover":{"Negotiator":65,"Muscle":65,"Cat Burglar":65,"Engineer":65,"Kidnapper":65,"Hacker":65},"Crane Reaction":{"Sniper":70,"Lookout":65,"Bomber":65,"Muscle #1":65,"Engineer":65,"Muscle #2":65}};
    // Community role weights (how much a seat moves success). Used only to rank suggestions.
    const DEFAULT_WEIGHTS = {"First Aid and Abet":{"Pickpocket":43,"Decoy":31,"Picklock":26},"Mob Mentality":{"Looter #1":34,"Looter #2":26,"Looter #4":21,"Looter #3":18},"Pet Project":{"Picklock":36,"Muscle":33,"Kidnapper":31},"Best of the Lot":{"Muscle":44,"Picklock":21,"Car Thief":20,"Imitator":16},"Cash Me if You Can":{"Thief #1":54,"Thief #2":28,"Lookout":18},"Thou Shalt Not Steal":{"Picklock":50,"Pickpocket":38,"Thief":12},"Gaslight the Way":{"Imitator #3":41,"Imitator #2":27,"Looter #3":12,"Imitator #1":9,"Looter #1":9,"Looter #2":0},"Market Forces":{"Enforcer":29,"Negotiator":27,"Muscle":23,"Lookout":16,"Arsonist":4},"Smoke and Wing Mirrors":{"Car Thief":51,"Imitator":27,"Hustler #2":13,"Hustler #1":9},"Plucking the Lotus Petal":{"Muscle":48,"Robber #2":24,"Robber #1":14,"Hustler":14},"Snow Blind":{"Hustler":48,"Imitator":35,"Muscle #1":9,"Muscle #2":9},"Stage Fright":{"Sniper":46,"Muscle #1":20,"Enforcer":16,"Muscle #3":9,"Lookout":6,"Muscle #2":3},"Counter Offer":{"Robber":36,"Engineer":28,"Picklock":17,"Hacker":12,"Looter":7},"Guardian Angels":{"Hustler":42,"Engineer":30,"Enforcer":27},"Honey Trap":{"Muscle #2":42,"Muscle #1":31,"Enforcer":27},"No Reserve":{"Techie":38,"Car Thief":31,"Engineer":31},"Bidding War":{"Robber #3":32,"Robber #2":23,"Bomber #2":18,"Driver":13,"Bomber #1":8,"Robber #1":7},"Dish It Out":{"Assassin":37,"Muscle":25,"Saboteur #1":15,"Engineer":14,"Saboteur #2":9},"Leave No Trace":{"Imitator":37,"Negotiator":34,"Techie":29},"Sneaky Git Grab":{"Pickpocket":51,"Imitator":18,"Techie":17,"Hacker":14},"Blast from the Past":{"Muscle":35,"Engineer":24,"Bomber":16,"Hacker":12,"Picklock #1":11,"Picklock #2":3},"Cleared for Takeoff":{"Imitator":25,"Interrogator":25,"Assassin":18,"Pickpocket":12,"Techie":11,"Lookout":8},"Window of Opportunity":{"Looter #2":26,"Muscle #1":23,"Looter #1":20,"Muscle #2":17,"Engineer":15},"Break the Bank":{"Muscle #3":32,"Thief #2":29,"Muscle #1":14,"Robber":13,"Muscle #2":10,"Thief #1":3},"Clinical Precision":{"Imitator":43,"Cleaner":22,"Cat Burglar":19,"Assassin":16},"Lock Stock":{"Assassin":40,"Hacker":18,"Smuggler":17,"Muscle #1":12,"Muscle #2":12},"Manifest Cruelty":{"Reviver":46,"Interrogator":23,"Hacker":16,"Cat Burglar":14},"Stacking the Deck":{"Imitator":48,"Hacker":25,"Cat Burglar":23,"Driver":3},"Ace in the Hole":{"Hacker":28,"Muscle #2":25,"Imitator":21,"Muscle #1":18,"Driver":8},"Gone Fission":{"Hijacker":25,"Imitator":25,"Bomber":18,"Pickpocket":17,"Engineer":16},"Hostile Takeover":{"Negotiator":24,"Muscle":21,"Cat Burglar":16,"Engineer":15,"Kidnapper":13,"Hacker":11},"Crane Reaction":{"Sniper":41,"Lookout":17,"Bomber":16,"Muscle #1":11,"Engineer":8,"Muscle #2":8}};

    const DEFAULT_SETTINGS = {
      enabled: true,
      highlight: true,
      guard: true,
      itemReminder: true,
      betterSlotCheck: true,
      panel: true,          // on-page OC panel (crimes tab only)
      pulse: true,          // faction OC pulse (needs faction API access)
      leader: true,         // leader view (needs faction API access)
      readiness: true,      // your ready-time countdown + hospital/travel warning
      strictExpiry: false,  // treat every open seat as lost at expiry (Torn wiki wording) instead of GK history
      staggerPerDay: 3,     // leader hint: new crimes to open per day
      borderlineMargin: 5,
      levelMins: DEFAULT_LEVEL_MINS,
      roleOverrides: DEFAULT_ROLE_OVERRIDES,
      weights: DEFAULT_WEIGHTS
    };

    function norm(s) {
      return String(s == null ? '' : s)
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\u00a0/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
    }

    function toNumber(text) {
      const m = String(text == null ? '' : text).match(/-?\d+(?:\.\d+)?/);
      return m ? Number(m[0]) : NaN;
    }

    function cloneJson(obj) {
      return JSON.parse(JSON.stringify(obj));
    }

    function isPlainObject(v) {
      return !!v && typeof v === 'object' && !Array.isArray(v);
    }

    function sanitizeMins(src, fallback) {
      const out = cloneJson(fallback || {});
      if (!isPlainObject(src)) return out;
      Object.keys(src).forEach((k) => {
        const n = Number(src[k]);
        if (Number.isFinite(n) && n >= 0 && n <= 100) out[k] = n;
      });
      return out;
    }

    // Nested map crime -> role -> number (0-100). Empty input returns fallback.
    function sanitizeMap(src, fallback) {
      if (!isPlainObject(src) || !Object.keys(src).length) return cloneJson(fallback || {});
      const out = {};
      Object.keys(src).forEach((crime) => {
        if (!isPlainObject(src[crime])) return;
        const roles = {};
        Object.keys(src[crime]).forEach((role) => {
          const n = Number(src[crime][role]);
          if (Number.isFinite(n) && n >= 0 && n <= 100) roles[role] = n;
        });
        if (Object.keys(roles).length) out[crime] = roles;
      });
      return Object.keys(out).length ? out : cloneJson(fallback || {});
    }

    function mergeSettings(saved) {
      const s = cloneJson(DEFAULT_SETTINGS);
      if (!isPlainObject(saved)) return s;
      ['enabled', 'highlight', 'guard', 'itemReminder', 'betterSlotCheck', 'panel', 'pulse', 'leader', 'readiness', 'strictExpiry'].forEach((k) => {
        if (typeof saved[k] === 'boolean') s[k] = saved[k];
      });
      const spd = Number(saved.staggerPerDay);
      if (Number.isInteger(spd) && spd >= 1 && spd <= 20) s.staggerPerDay = spd;
      const m = Number(saved.borderlineMargin);
      if (Number.isFinite(m) && m >= 0 && m <= 50) s.borderlineMargin = m;
      s.levelMins = sanitizeMins(saved.levelMins, s.levelMins);
      // An empty saved table means "keep the playbook defaults" (also covers pre-1.1.0 saves).
      s.roleOverrides = sanitizeMap(saved.roleOverrides, s.roleOverrides);
      s.weights = sanitizeMap(saved.weights, s.weights);
      return s;
    }

    // Import a leader-edited table. Accepts the full file shape or just {crime:{role:n}}.
    function parseFactionTable(text) {
      let raw;
      try { raw = JSON.parse(String(text || '')); } catch (e) { return { ok: false, error: 'Not valid JSON' }; }
      if (!isPlainObject(raw)) return { ok: false, error: 'JSON must be an object' };
      const body = isPlainObject(raw.roleOverrides) ? raw : { roleOverrides: raw };
      if (!Object.keys(body.roleOverrides).length) return { ok: false, error: 'No per-seat targets found' };
      const patch = {
        roleOverrides: sanitizeMap(body.roleOverrides, null),
        weights: sanitizeMap(body.weights, DEFAULT_WEIGHTS),
        levelMins: sanitizeMins(body.levelMins, DEFAULT_LEVEL_MINS)
      };
      if (!Object.keys(patch.roleOverrides).length) return { ok: false, error: 'No valid CPR numbers (0-100)' };
      return { ok: true, patch };
    }

    function exportFactionTable(settings) {
      return {
        source: 'Grassy Knoll OC Assistant ' + VERSION + ' (local export)',
        levelMins: (settings && settings.levelMins) || DEFAULT_LEVEL_MINS,
        roleOverrides: (settings && settings.roleOverrides) || DEFAULT_ROLE_OVERRIDES,
        weights: (settings && settings.weights) || DEFAULT_WEIGHTS
      };
    }

    function lookup(map, crimeName, roleLabel) {
      if (!map) return undefined;
      const crimeKey = Object.keys(map).find((k) => norm(k) === norm(crimeName));
      if (!crimeKey || !isPlainObject(map[crimeKey])) return undefined;
      const roles = map[crimeKey];
      const roleKey = Object.keys(roles).find((k) => norm(k) === norm(roleLabel));
      if (roleKey !== undefined && Number.isFinite(Number(roles[roleKey]))) return Number(roles[roleKey]);
      if (Number.isFinite(Number(roles['*']))) return Number(roles['*']);
      return undefined;
    }

    // Minimum CPR: role override > crime-wide "*" > difficulty default. 0 means any CPR is OK.
    function requiredCpr(settings, crimeName, difficulty, roleLabel) {
      const n = lookup(settings && settings.roleOverrides, crimeName, roleLabel);
      if (n !== undefined) return n;
      const d = Number(difficulty);
      if (settings && settings.levelMins && Number.isFinite(Number(settings.levelMins[d]))) return Number(settings.levelMins[d]);
      return null;
    }

    function weightFor(settings, crimeName, roleLabel) {
      const n = lookup(settings && settings.weights, crimeName, roleLabel);
      return Number.isFinite(n) ? n : 0;
    }

    // 'good' | 'borderline' | 'low' | 'unknown'. required === 0 is "any" and always good if CPR is known.
    function classify(cpr, required, margin) {
      if (!Number.isFinite(cpr) || !Number.isFinite(required)) return 'unknown';
      if (required === 0) return 'good';
      if (cpr < required) return 'low';
      if (cpr < required + (Number(margin) || 0)) return 'borderline';
      return 'good';
    }

    function formatRequired(required) {
      if (!Number.isFinite(required)) return 'no GK min set';
      if (required === 0) return 'any';
      return required + '%';
    }

    function evaluateFaction(json) {
      if (!json || typeof json !== 'object') return { ok: false, reason: 'No response from Torn API' };
      if (json.error) return { ok: false, reason: 'Torn API error ' + (json.error.code != null ? json.error.code : '') };
      const f = json.faction;
      if (!f || typeof f !== 'object') return { ok: false, reason: 'You are not in a faction' };
      if (Number(f.id) !== FACTION_ID) return { ok: false, reason: 'Grassy Knoll members only' };
      return { ok: true, reason: 'Verified Grassy Knoll member' };
    }

    function keyTag(key) {
      let h = 0x811c9dc5;
      const s = String(key || '');
      for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
      return (h >>> 0).toString(16).slice(0, 6);
    }

    function membershipCacheValid(cache, now, tag) {
      return !!(cache && cache.ok === true && cache.tag === tag &&
        Number.isFinite(cache.checkedAt) && now - cache.checkedAt >= 0 && now - cache.checkedAt < MEMBERSHIP_TTL_MS);
    }

    function shouldDropKey(code) {
      return DROP_KEY_CODES.indexOf(Number(code)) !== -1;
    }

    // Sliding-window rate limiter. history is an array of timestamps.
    function allowApiCall(history, now, limit, windowMs) {
      const cap = limit == null ? API_LIMIT : limit;
      const win = windowMs == null ? API_WINDOW_MS : windowMs;
      const recent = (history || []).filter((t) => now - t >= 0 && now - t < win);
      if (recent.length >= cap) {
        const retryAfter = win - (now - recent[0]);
        return { ok: false, retryAfter: retryAfter > 0 ? retryAfter : win, history: recent };
      }
      return { ok: true, history: recent.concat(now) };
    }

    function buildItemCatalog(tornJson) {
      const out = {};
      const list = tornJson && Array.isArray(tornJson.organizedcrimes) ? tornJson.organizedcrimes : [];
      list.forEach((oc) => {
        const roles = {};
        const labels = [];
        (oc.slots || []).forEach((slot) => {
          const label = slot.position_info && slot.position_info.label ? slot.position_info.label : slot.name;
          labels.push(String(label));
          if (slot.required_item) roles[norm(label)] = { id: slot.required_item.id, name: slot.required_item.name, consumed: !!slot.required_item.is_used };
        });
        out[norm(oc.name)] = { name: String(oc.name), difficulty: oc.difficulty, seats: labels.length, labels, roles };
      });
      return out;
    }

    function itemName(catalog, crimeName, label, id) {
      const cat = catalog && catalog[norm(crimeName)] && catalog[norm(crimeName)].roles[norm(label)];
      return cat ? cat.name : 'Item #' + id;
    }

    function valueFor(crimeName) {
      const k = Object.keys(DEFAULT_VALUES).find((n) => norm(n) === norm(crimeName));
      return k ? DEFAULT_VALUES[k] : null;
    }

    function hoursUntil(ts, now) {
      if (!Number.isFinite(Number(ts)) || !ts || !Number.isFinite(now)) return null;
      return (Number(ts) - now) / HOUR;
    }

    function fmtHours(h) {
      if (h == null) return '?';
      if (h <= 0) return 'now';
      if (h < 1) return Math.max(1, Math.round(h * 60)) + 'm';
      if (h < 48) return Math.round(h) + 'h';
      return (Math.round(h / 24 * 10) / 10) + 'd';
    }

    // Timing facts for one crime. now is in Unix seconds.
    // emptyOnly: the crime came from user/organizedcrimes, which lists only EMPTY seats,
    //   so the seat total comes from the torn/organizedcrimes catalog.
    // Expiry model (checked against 523 finished GK crimes): every crime that expired had
    // nobody in it; crimes with members ran even after expired_at. So by default only an
    // unstarted crime is at risk. strictExpiry treats every open seat as at risk instead.
    function crimeTiming(crime, now, opts) {
      const o = opts || {};
      const slots = Array.isArray(crime && crime.slots) ? crime.slots : [];
      const open = slots.filter((x) => !x.user).length;
      const cat = o.catalog && o.catalog[norm(crime && crime.name)];
      let total = slots.length;
      if (o.emptyOnly && cat && cat.seats > total) total = cat.seats;
      const filled = Math.max(0, total - open);
      const started = filled > 0 || !!(crime && crime.planning_at);
      const hoursToExpiry = hoursUntil(crime && crime.expired_at, now);
      const expiryRisk = open > 0 && (o.strictExpiry ? true : !started) && hoursToExpiry != null && hoursToExpiry > 0;
      // While seats are open, ready_at is when the seats already filled finish planning;
      // after that planning pauses until someone joins.
      const hoursToStall = started && open > 0 ? hoursUntil(crime.ready_at, now) : null;
      const stalled = hoursToStall != null && hoursToStall <= 0;
      const hoursToReady = open === 0 ? hoursUntil(crime && crime.ready_at, now) : null;
      let urgency = 0, why = '';
      if (expiryRisk && hoursToExpiry < 24) { urgency = 3; why = (started ? 'open seats, ' : 'nobody joined, ') + 'expires in ' + fmtHours(hoursToExpiry); }
      else if (expiryRisk && hoursToExpiry < 48) { urgency = 2; why = (started ? 'open seats, ' : 'nobody joined, ') + 'expires in ' + fmtHours(hoursToExpiry); }
      else if (stalled) { urgency = 2; why = 'planning paused for ' + fmtHours(-hoursToStall) + ' waiting for a joiner'; }
      else if (hoursToStall != null && hoursToStall < 24) { urgency = 1; why = 'planning pauses in ' + fmtHours(hoursToStall) + ' without a joiner'; }
      return {
        id: crime && crime.id, name: crime && crime.name, difficulty: Number(crime && crime.difficulty),
        status: crime && crime.status, total, filled, open, started,
        expiredAt: (crime && crime.expired_at) || null, hoursToExpiry, expiryRisk,
        readyAt: (crime && crime.ready_at) || null, hoursToStall, stalled, hoursToReady,
        minDaysLeft: open * SEAT_PLAN_HOURS / 24, urgency, why
      };
    }

    function buildSlots(userOcJson, catalog, settings, ctx) {
      const crimes = userOcJson && Array.isArray(userOcJson.organizedcrimes) ? userOcJson.organizedcrimes : [];
      const c = ctx || {};
      const out = [];
      crimes.forEach((crime) => {
        if (crime.status && crime.status !== 'Recruiting') return;
        // Prefer the full faction copy of this crime (exact filled-seat count) when we have it.
        const fac = c.factionById && c.factionById[crime.id];
        const timing = Number.isFinite(c.now)
          ? (fac ? crimeTiming(fac, c.now, { strictExpiry: settings && settings.strictExpiry })
                 : crimeTiming(crime, c.now, { catalog, emptyOnly: true, strictExpiry: settings && settings.strictExpiry }))
          : null;
        (crime.slots || []).forEach((slot) => {
          if (slot.user) return;
          const label = slot.position_info && slot.position_info.label ? slot.position_info.label : slot.position;
          const cpr = Number(slot.checkpoint_pass_rate);
          const required = requiredCpr(settings, crime.name, crime.difficulty, label);
          let item = null;
          if (slot.item_requirement) {
            item = {
              id: slot.item_requirement.id,
              name: itemName(catalog, crime.name, label, slot.item_requirement.id),
              consumed: !slot.item_requirement.is_reusable,
              available: !!slot.item_requirement.is_available
            };
          }
          out.push({
            crimeId: crime.id, crimeName: crime.name, difficulty: Number(crime.difficulty),
            label, cpr, required, status: classify(cpr, required, settings.borderlineMargin),
            weight: weightFor(settings, crime.name, label),
            item, expiredAt: crime.expired_at || null,
            value: valueFor(crime.name), timing
          });
        });
      });
      return out;
    }

    // Score one seat for the current user. Higher = do this first. Every point has a reason.
    //   urgency  : save a crime expiring <24h (60) / <48h or paused (25) / pauses <24h (10)
    //   finish   : few seats left after you join; crime already planning         (0-30)
    //   fit      : CPR just above the minimum, so strong members stay free for key seats (0-12)
    //   value    : crime level x2 + GK median win (log scale)                     (2-30)
    //   weight   : seat weight / 10 (tie-break)                                   (0-5)
    function scoreSlot(slot) {
      const parts = [];
      let score = 0;
      const t = slot.timing;
      if (t) {
        const u = [0, 10, 25, 60][t.urgency] || 0; // losing a whole crime outweighs a delay
        if (u) { score += u; parts.push({ p: u, text: t.why }); }
        const left = Math.max(0, t.open - 1);
        const fin = left === 0 ? 25 : left === 1 ? 15 : left === 2 ? 8 : 0;
        const startedBonus = t.started ? 5 : 0;
        if (fin + startedBonus) {
          score += fin + startedBonus;
          parts.push({ p: fin + startedBonus, text: left === 0 ? 'you complete the crew' : (left + ' seat' + (left === 1 ? '' : 's') + ' left after you' + (t.started ? ', already planning' : '')) });
        }
      }
      const margin = slot.cpr - (slot.required || 0);
      const fit = margin <= 10 ? 12 : margin <= 20 ? 8 : margin <= 30 ? 4 : 0;
      score += fit;
      parts.push({ p: fit, text: fit >= 8 ? 'good fit: ' + slot.cpr + '% vs min ' + formatRequired(slot.required) : slot.cpr + '% vs min ' + formatRequired(slot.required) + (fit === 0 ? ' (you could carry a harder seat)' : '') });
      const v = Number.isFinite(slot.value) && slot.value > 0 ? Math.min(10, Math.round(4 * Math.log10(1 + slot.value))) : 0;
      const val = (Number(slot.difficulty) || 0) * 2 + v;
      score += val;
      parts.push({ p: val - 6, text: 'L' + slot.difficulty + (Number.isFinite(slot.value) ? ', GK median win $' + slot.value + 'M' : '') });
      score += Math.min(5, (slot.weight || 0) / 10);
      const reason = parts.filter((x) => x.p > 0).sort((a, b) => b.p - a.p).slice(0, 3).map((x) => x.text);
      return { score: Math.round(score * 10) / 10, reason: (reason.length ? reason : [parts[parts.length - 1].text]).join(' \u00b7 ') };
    }

    // Seats you meet the minimum for and can actually take (item available or not needed),
    // best first. Seats blocked only by a missing item are returned separately.
    function rankOpportunities(slots, opts) {
      const fits = (slots || []).filter((s) => s.status === 'good' || s.status === 'borderline');
      const ranked = fits.filter((s) => !(s.item && !s.item.available))
        .map((s) => Object.assign({}, s, scoreSlot(s)))
        .sort((a, b) => (b.score - a.score) || (b.difficulty - a.difficulty) || ((b.weight || 0) - (a.weight || 0)) || ((a.cpr - a.required) - (b.cpr - b.required)));
      if (opts && opts.withBlocked) return { ranked, blockedByItem: fits.filter((s) => s.item && !s.item.available) };
      return ranked;
    }

    // Faction OC Pulse from faction/crimes (cat=available: Recruiting + Planning).
    function factionPulse(crimesJson, now, settings) {
      const crimes = crimesJson && Array.isArray(crimesJson.crimes) ? crimesJson.crimes : null;
      if (!crimes) return { ok: false };
      const opts = { strictExpiry: !!(settings && settings.strictExpiry) };
      const timings = crimes.filter((c) => c.status === 'Recruiting' || c.status === 'Planning').map((c) => crimeTiming(c, now, opts));
      const recruiting = timings.filter((t) => t.open > 0);
      const at = (h) => timings.filter((t) => t.expiryRisk && t.hoursToExpiry < h);
      const exp24 = at(24), exp48 = at(48);
      return {
        ok: true, timings,
        recruiting: recruiting.length,
        planning: timings.filter((t) => t.open === 0).length,
        openSeats: recruiting.reduce((n, t) => n + t.open, 0),
        expiring24: exp24.length, expiring48: exp48.length,
        // One joiner starts an unstarted crime (GK history); strict mode counts every open seat.
        seatsToAvoidExpiry: exp48.reduce((n, t) => n + (opts.strictExpiry ? t.open : 1), 0),
        urgent: timings.filter((t) => t.urgency >= 2).sort((a, b) => (b.urgency - a.urgency) || ((a.hoursToExpiry || 0) - (b.hoursToExpiry || 0))),
        stalled: timings.filter((t) => t.stalled),
        readySoon: timings.filter((t) => t.open === 0 && t.hoursToReady != null && t.hoursToReady < 24).sort((a, b) => a.hoursToReady - b.hoursToReady)
      };
    }

    // Leader view. members = faction/members json, crimeexp = faction/crimeexp json, pulse = factionPulse().
    function leaderView(membersJson, crimeexpJson, pulse, crimesJson, now, settings, catalog) {
      const members = membersJson && Array.isArray(membersJson.members) ? membersJson.members : null;
      if (!members) return { ok: false };
      const active = (m) => m.last_action && Number.isFinite(Number(m.last_action.timestamp)) &&
        (now - Number(m.last_action.timestamp)) / HOUR <= ACTIVE_HOURS &&
        !(m.status && (m.status.state === 'Fallen' || m.status.state === 'Federal'));
      const idle = members.filter((m) => m.is_in_oc === false && active(m))
        .map((m) => ({ id: m.id, name: m.name, level: m.level, state: m.status && m.status.state }));
      // crimeexp is a ranking (best first), not a number. Bottom quarter of active members = "low".
      let lowExp = [];
      const order = crimeexpJson && Array.isArray(crimeexpJson.crimeexp) ? crimeexpJson.crimeexp.map(Number) : null;
      if (order) {
        const activeIds = new Set(members.filter(active).map((m) => Number(m.id)));
        const ranked = order.filter((id) => activeIds.has(id));
        const cut = Math.floor(ranked.length * 0.75);
        const byId = {};
        members.forEach((m) => { byId[Number(m.id)] = m; });
        lowExp = ranked.slice(cut).map((id) => ({ id, name: byId[id] && byId[id].name, rank: order.indexOf(id) + 1, inOc: !!(byId[id] && byId[id].is_in_oc) }));
      }
      const openSeats = pulse && pulse.ok ? pulse.openSeats : 0;
      const shortfall = Math.max(0, idle.length - openSeats);
      const seatsPerNew = 4; // lambda crimes in the playbook have 3-4 seats
      const crimesToStart = Math.ceil(shortfall / seatsPerNew);
      const perDay = (settings && settings.staggerPerDay) || 3;
      const days = crimesToStart ? Math.ceil(crimesToStart / perDay) : 0;
      let hint;
      if (!idle.length) hint = 'Every recently active member is in a crime.';
      else if (!shortfall) hint = idle.length + ' active member(s) not in a crime and ' + openSeats + ' open seat(s): they only need to join.';
      else hint = idle.length + ' active member(s) not in a crime vs ' + openSeats + ' open seat(s): open about ' + crimesToStart +
        ' more crime(s) (~' + seatsPerNew + ' seats each), ' + Math.min(perDay, crimesToStart) + ' per day over ' + days +
        ' day(s) so their 7-day windows do not all end together.';
      // Item shortages: open seats whose item the API marks as not available.
      const shortages = {};
      const crimes = crimesJson && Array.isArray(crimesJson.crimes) ? crimesJson.crimes : [];
      crimes.forEach((c) => (c.slots || []).forEach((sl) => {
        if (sl.user || !sl.item_requirement || sl.item_requirement.is_available) return;
        const id = sl.item_requirement.id;
        const label = sl.position_info && sl.position_info.label ? sl.position_info.label : sl.position;
        if (!shortages[id]) shortages[id] = { id, name: itemName(catalog, c.name, label, id), seats: 0, consumed: !sl.item_requirement.is_reusable, crimes: [] };
        shortages[id].seats += 1;
        if (shortages[id].crimes.indexOf(c.name) === -1) shortages[id].crimes.push(c.name);
      }));
      return {
        ok: true, idle, lowExp, hasCrimeExp: !!order, openSeats, shortfall, crimesToStart, perDay, days, hint,
        itemShortages: Object.values(shortages).sort((a, b) => b.seats - a.seats)
      };
    }

    // Your own crime (user/organizedcrime) + your status (user/basic). Display-only.
    function readiness(myCrimeJson, basicJson, now) {
      const crime = myCrimeJson && myCrimeJson.organizedCrime;
      if (!crime || typeof crime !== 'object' || crime.code != null || !crime.name) return { inCrime: false, text: 'You are not in an organized crime. Join one so no day is idle.' };
      const open = (crime.slots || []).filter((x) => !x.user).length;
      const hoursToReady = hoursUntil(crime.ready_at, now);
      const st = basicJson && (basicJson.profile ? basicJson.profile.status : basicJson.status);
      const state = st && st.state;
      const until = st && Number.isFinite(Number(st.until)) ? Number(st.until) : null;
      let text, warn = null;
      if (open > 0) text = crime.name + ': ' + open + ' seat(s) still empty. Planning of filled seats ' + (hoursToReady != null && hoursToReady > 0 ? 'ends in ' + fmtHours(hoursToReady) : 'has finished; it is waiting for joiners') + '.';
      else if (hoursToReady != null && hoursToReady > 0) text = crime.name + ' is ready in ' + fmtHours(hoursToReady) + '.';
      else text = crime.name + ' is ready now and runs when every member is available.';
      const nearReady = open === 0 && hoursToReady != null && hoursToReady <= 24;
      if (nearReady && state && state !== 'Okay') {
        const readyTs = Number(crime.ready_at);
        if (state === 'Hospital' || state === 'Jail' || state === 'Federal') {
          if (until == null || until >= readyTs) warn = 'You are in ' + state.toLowerCase() + (until ? ' until about ' + fmtHours(hoursUntil(until, now)) + ' from now' : '') + ', past your crime\'s ready time. ' +
            (state === 'Hospital' ? 'Hospital delays the crime for everyone.' : state === 'Federal' ? 'Federal jail blocks the crime.' : 'Jail may delay it (not confirmed).');
        } else if (state === 'Traveling' || state === 'Abroad') {
          warn = 'You are ' + state.toLowerCase() + '. Be back in Torn before the ready time or the crime waits for you.';
        }
      }
      return { inCrime: true, crimeId: crime.id, crimeName: crime.name, open, hoursToReady, state: state || null, warn, text };
    }

    // Season check: seats in the live catalog that are not in the faction table use level defaults.
    function seasonCheck(catalog, settings) {
      const out = [];
      Object.keys(catalog || {}).forEach((k) => {
        const c = catalog[k];
        const name = c.name || k;
        const labels = Array.isArray(c.labels) ? c.labels : [];
        const crimeKey = Object.keys((settings && settings.roleOverrides) || {}).find((n) => norm(n) === norm(name));
        const fallback = settings && settings.levelMins ? Number(settings.levelMins[Number(c.difficulty)]) : NaN;
        if (!crimeKey) { out.push({ crime: name, seat: null, fallback: Number.isFinite(fallback) ? fallback : null }); return; }
        const roles = settings.roleOverrides[crimeKey];
        if (Number.isFinite(Number(roles['*']))) return;
        labels.forEach((l) => {
          if (!Object.keys(roles).some((r) => norm(r) === norm(l))) out.push({ crime: name, seat: l, fallback: Number.isFinite(fallback) ? fallback : null });
        });
      });
      return out;
    }

    function noFactionAccess(code) {
      return NO_FACTION_ACCESS_CODES.indexOf(Number(code)) !== -1;
    }

    // Generic TTL cache check (pure). entry = {at, data} or {at, err}
    function cacheFresh(entry, now, ttl) {
      return !!(entry && Number.isFinite(entry.at) && now - entry.at >= 0 && now - entry.at < ttl);
    }

    function matchSlot(slots, crimeName, label, shownCpr) {
      const cands = (slots || []).filter((s) => norm(s.crimeName) === norm(crimeName) && norm(s.label) === norm(label));
      if (!cands.length) return null;
      return cands.find((s) => s.cpr === shownCpr) || cands[0];
    }

    function slotKey(slot) {
      if (!slot) return '';
      return [norm(slot.crimeName), norm(slot.label), slot.crimeId || '', slot.cpr].join('|');
    }

    // Join Guard: warn only. Never joins or clicks for the user.
    function guardDecision(target, allSlots, settings) {
      const reasons = [];
      if (!settings || !settings.enabled || !settings.guard || !target) return { action: 'allow', reasons };
      if (target.status === 'low') {
        reasons.push('Your CPR for ' + target.label + ' is ' + target.cpr + '%, below the Grassy Knoll minimum of ' + formatRequired(target.required) + '.');
      }
      if (target.item && !target.item.available) {
        reasons.push('This slot needs ' + target.item.name + (target.item.consumed ? ' (used up)' : ' (returned after)') + ' and you do not have it.');
      }
      if (settings.betterSlotCheck && target.status !== 'unknown') {
        const ranked = rankOpportunities(allSlots || []);
        const better = ranked.find((s) => s.difficulty > target.difficulty);
        if (better) {
          reasons.push('You qualify for a higher-level OC: ' + better.crimeName + ' (level ' + better.difficulty + ') as ' +
            better.label + ' at ' + better.cpr + '% (min ' + formatRequired(better.required) + ').');
        }
        // Keeping crimes alive beats starting new ones: point out an urgent crime you could save instead.
        const tu = target.timing ? target.timing.urgency : 0;
        const urgent = ranked.find((s) => s.timing && s.timing.urgency >= 2 && s.timing.urgency > tu && s.crimeId !== target.crimeId);
        if (urgent && urgent !== better) {
          reasons.push('A crime needs you more: ' + urgent.crimeName + ' (' + urgent.timing.why + ') as ' + urgent.label + ' at ' + urgent.cpr + '%.');
        }
      }
      return { action: reasons.length ? 'warn' : 'allow', reasons };
    }

    function overridePermitValid(permit, slot, now) {
      return !!(permit && slot && permit.key === slotKey(slot) && Number.isFinite(permit.until) && now < permit.until);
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
      FACTION_ID, VERSION, MEMBERSHIP_TTL_MS, OC_DATA_TTL_MS, OC_CATALOG_TTL_MS, OVERRIDE_MS,
      API_LIMIT, API_WINDOW_MS, DROP_KEY_CODES, DEFAULT_SETTINGS, NO_FACTION_ACCESS_CODES,
      FACTION_CRIMES_TTL_MS, MY_CRIME_TTL_MS, USER_STATUS_TTL_MS, MEMBERS_TTL_MS, CRIMEEXP_TTL_MS,
      NO_ACCESS_RETRY_MS, SEAT_PLAN_HOURS, ACTIVE_HOURS, DEFAULT_VALUES,
      fmtHours, valueFor, crimeTiming, scoreSlot, factionPulse, leaderView, readiness, seasonCheck,
      noFactionAccess, cacheFresh,
      norm, toNumber, mergeSettings, parseFactionTable, exportFactionTable,
      requiredCpr, weightFor, classify, formatRequired, evaluateFaction, keyTag,
      membershipCacheValid, shouldDropKey, allowApiCall, buildItemCatalog, buildSlots,
      rankOpportunities, matchSlot, slotKey, guardDecision, overridePermitValid,
      BUG_REPORT_XID, BUG_REPORT_MAIL_URL, BUG_REPORT_RING_MAX, BUG_REPORT_STASH_MS,
      BUG_REPORT_DISCORD_URL, BUG_REPORT_DISCORD_HOST,
      redactBugText, redactBugUrl, createBugRing, formatBugReport, isFreshBugStash, isBugMailCompose,
      applyBugWhatHappened, buildBugReportPayload, interpretBugReportResponse, sendBugReport
    };
  })();

  // Node test hook (never true inside Tampermonkey).
  if (typeof module !== 'undefined' && module.exports) { module.exports = Core; return; }
  if (typeof window === 'undefined') return;

  // =====================================================================
  // BROWSER PART
  // =====================================================================
  const TAG = '[GK OC]';
  // Prefer classic GM_* (sync). Fall back to GM.* if a manager only offers that.
  const gmGet = (typeof GM_getValue === 'function') ? GM_getValue : (typeof GM !== 'undefined' && GM.getValue);
  const gmSet = (typeof GM_setValue === 'function') ? GM_setValue : (typeof GM !== 'undefined' && GM.setValue);
  const gmDel = (typeof GM_deleteValue === 'function') ? GM_deleteValue : (typeof GM !== 'undefined' && GM.deleteValue);
  const gmXhr = (typeof GM_xmlhttpRequest === 'function') ? GM_xmlhttpRequest : (typeof GM !== 'undefined' && (GM.xmlHttpRequest || GM.xmlhttpRequest));
  if (typeof gmGet !== 'function' || typeof gmXhr !== 'function') {
    if (!(typeof location !== 'undefined' && location.pathname === '/messages.php')) {
      console.warn(TAG, 'Needs Tampermonkey (or another manager with GM storage and GM_xmlhttpRequest).');
      return;
    }
  }
  const store = {
    get: (k, d) => {
      try { if (typeof gmGet === 'function') { const v = gmGet(k); if (v !== undefined) return v; } } catch (e) { /* fall through */ }
      try { const raw = window.localStorage.getItem(k); return raw == null ? d : JSON.parse(raw); } catch (e2) { return d; }
    },
    set: (k, v) => { try { if (typeof gmSet === 'function') gmSet(k, v); } catch (e) { /* ignore */ } try { window.localStorage.setItem(k, JSON.stringify(v)); } catch (e2) { /* ignore */ } },
    del: (k) => { try { if (typeof gmDel === 'function') gmDel(k); } catch (e) { /* ignore */ } try { window.localStorage.removeItem(k); } catch (e2) { /* ignore */ } }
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
    id: 'gk-oc',
    name: 'Grassy Knoll OC Assistant',
    version: Core.VERSION,
    stashKey: 'gk_oc_bug_report',
    secrets: function () { return [store.get('gk_api_key', '')]; },
    keyConfigured: function () { return !!store.get('gk_api_key', ''); },
    player: function () {
      const basic = state.ready && state.ready.basic;
      const p = basic && (basic.profile || basic);
      if (!p || typeof p !== 'object') return '';
      const name = p.name ? String(p.name) : '';
      const id = p.id != null ? String(p.id) : (p.player_id != null ? String(p.player_id) : '');
      if (name && id) return name + ' [' + id + ']';
      return name || id;
    },
    state: function () {
      const s = state.settings || {};
      return {
        member: !!state.member,
        enabled: !!s.enabled,
        panel: !!s.panel,
        highlight: !!s.highlight,
        guard: !!s.guard,
        slot_count: Array.isArray(state.slots) ? state.slots.length : 0,
        faction_access: state.factionAccess || '',
        last_oc_fetch: state.lastOcFetch || 0,
      };
    },
    readStash: function () { return store.get('gk_oc_bug_report', null); },
    writeStash: function (stash) { store.set('gk_oc_bug_report', stash); },
    clearStash: function () { store.del('gk_oc_bug_report'); },
  });

  const state = {
    settings: Core.mergeSettings(store.get('gk_settings', null)),
    member: false,
    statusText: 'Not checked yet',
    slots: [],
    catalog: {},
    lastOcFetch: 0,
    layoutWarned: false,
    overridePermit: null,
    apiHistory: [],
    backoffUntil: 0,
    cache: {},            // name -> {at, data} | {at, err, code}
    inflight: {},
    factionAccess: 'unknown', // 'yes' | 'no' | 'unknown'
    factionAccessMsg: '',
    pulse: null,
    leader: null,
    ready: null,
    season: []
  };
  const cardInfo = new WeakMap();

  function isActivelyViewing() {
    return document.visibilityState === 'visible';
  }

  function resetKeyData(){ state.member=false; state.cache={}; state.inflight={}; state.slots=[]; state.pulse=null; state.leader=null; state.ready=null; state.lastOcFetch=0; state.overridePermit=null; state.factionAccess='unknown'; state.factionAccessMsg=''; clearDecorations(); }
  function dropStoredKey(reason) {
    resetKeyData();
    store.del('gk_api_key');
    store.del('gk_member');
    state.member = false;
    state.statusText = reason || 'API key removed';
    clearDecorations();
  }

  // ---- Network: api.torn.com only, GET only, key in header, never logged ----
  function apiError(msg, code) { const e = new Error(msg); e.code = code; return e; }

  function apiGet(path, params) {
    return new Promise((resolve, reject) => {
      const key = store.get('gk_api_key', '');
      if (!isActivelyViewing()) return reject(new Error('Tab not visible'));
      if (!key) return reject(new Error('No API key set'));
      if (!/^[a-z]+\/[a-z]+$/.test(path)) return reject(new Error('Blocked path'));
      const now = Date.now();
      if (now < state.backoffUntil) return reject(new Error('Backing off after a rate-limit error'));
      const gate = Core.allowApiCall(state.apiHistory, now);
      state.apiHistory = gate.history;
      if (!gate.ok) return reject(new Error('Local rate limit (max ' + Core.API_LIMIT + '/min)'));
      const qs = Object.entries(params || {}).map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&');
      const url = 'https://api.torn.com/v2/' + path + '?' + (qs ? qs + '&' : '') + 'comment=GKOCAssistant';
      if (new URL(url).hostname !== 'api.torn.com') return reject(new Error('Blocked host'));
      gmXhr({
        method: 'GET', url, timeout: 15000, anonymous: true,
        headers: { Accept: 'application/json', Authorization: 'ApiKey ' + key },
        onload: (res) => {
          try {
            if (key !== store.get('gk_api_key','')) return reject(new Error('Key changed'));
            const json = JSON.parse(res.responseText || '{}');
            try {
              bugReporter.recordRequest({
                path: path,
                status: res && res.status,
                code: json && json.error ? json.error.code : '',
                message: json && json.error ? (json.error.error || '') : '',
              });
            } catch (e) { /* ignore */ }
            if (json && json.error) {
              const code = json.error.code;
              if (Core.shouldDropKey(code)) {
                dropStoredKey('API key rejected (error ' + code + '). Enter a new Minimal Access key.');
              }
              if (Number(code) === 5) state.backoffUntil = Date.now() + 60000;
              if (Number(code) === 16 && !/^faction\//.test(path)) state.statusText = 'This key is not allowed to read OC data. Use a Minimal Access key (or a Custom key with user.faction, user.organizedcrimes, user.organizedcrime, user.basic and torn.organizedcrimes).';
              return reject(apiError('Torn API error ' + code, Number(code)));
            }
            resolve(json);
          } catch (e) { reject(new Error('Bad API response')); }
        },
        onerror: () => { try { bugReporter.recordRequest({ path: path, status: 0, message: 'Network error' }); } catch (e) { /* ignore */ } reject(apiError('Network error')); },
        ontimeout: () => { try { bugReporter.recordRequest({ path: path, status: 0, message: 'Timed out' }); } catch (e) { /* ignore */ } reject(new Error('Timed out')); }
      });
    });
  }

  async function verifyMembership(force) {
    const key = store.get('gk_api_key', '');
    if (!key) { state.member = false; state.statusText = 'Enter a Minimal Access API key in Settings'; return false; }
    const tag = Core.keyTag(key);
    const cache = store.get('gk_member', null);
    if (!force && Core.membershipCacheValid(cache, Date.now(), tag)) { state.member = true; state.statusText = 'Verified Grassy Knoll member'; return true; }
    try {
      const res = Core.evaluateFaction(await apiGet('user/faction'));
      state.member = res.ok;
      state.statusText = res.reason;
      if (res.ok) store.set('gk_member', { ok: true, tag, checkedAt: Date.now() });
      else store.del('gk_member');
    } catch (e) {
      state.member = false;
      if (!store.get('gk_api_key', '')) return false; // already dropped
      state.statusText = 'Could not verify membership: ' + e.message;
      store.del('gk_member');
    }
    return state.member;
  }

  // Memory cache + in-flight de-duplication. Every call still goes through apiGet's rate cap.
  async function cachedGet(name, path, params, ttl, force) {
    const now = Date.now();
    const hit = state.cache[name];
    if (!force && hit && Core.cacheFresh(hit, now, hit.err ? Math.max(ttl, Core.NO_ACCESS_RETRY_MS) : ttl)) {
      if (hit.err) throw apiError(hit.err, hit.code);
      return hit.data;
    }
    if (state.inflight[name]) return state.inflight[name];
    const originalKey=store.get('gk_api_key','');const p = apiGet(path, params).then((data) => {
      if(originalKey!==store.get('gk_api_key','')) throw new Error('Key changed');
      state.cache[name] = { at: Date.now(), data };
      return data;
    }, (e) => {
      // Remember permission errors so we do not keep asking for data we may not read.
      if (originalKey===store.get('gk_api_key','') && Core.noFactionAccess(e.code)) state.cache[name] = { at: Date.now(), err: e.message, code: e.code };
      throw e;
    }).finally(() => { if(state.inflight[name]===p) delete state.inflight[name]; });
    state.inflight[name] = p;
    return p;
  }

  let ocRefreshFlight=null;
  function refreshOcData(force){if(ocRefreshFlight)return ocRefreshFlight;const p=refreshOcDataInner(force).finally(()=>{if(ocRefreshFlight===p)ocRefreshFlight=null;});ocRefreshFlight=p;return p;}
  async function refreshOcDataInner(force) {
    if (!state.member || !state.settings.enabled || !onCrimesTab() || !isActivelyViewing()) return;
    const now = Date.now();
    if (!force && now - state.lastOcFetch < Core.OC_DATA_TTL_MS) return;
    const catCache = store.get('gk_catalog_v2', null);
    if (catCache && now - catCache.at < Core.OC_CATALOG_TTL_MS) state.catalog = catCache.data;
    else {
      try { state.catalog = Core.buildItemCatalog(await apiGet('torn/organizedcrimes')); store.set('gk_catalog_v2', { at: now, data: state.catalog }); }
      catch (e) { console.warn(TAG, 'Crime catalog unavailable:', e.message); }
    }
    state.season = Core.seasonCheck(state.catalog, state.settings);
    if (!force && now - state.lastOcFetch < Core.OC_DATA_TTL_MS) return;
    state.lastOcFetch = now;
    const s = state.settings;
    const nowSec = Math.floor(now / 1000);
    const refreshKey=store.get('gk_api_key','');
    const userRequest=apiGet('user/organizedcrimes').then(data=>({data}),error=>({error}));
    let facCrimes = null;
    if (s.panel && (s.pulse || s.leader || s.betterSlotCheck)) {
      try {
        facCrimes = await cachedGet('facCrimes', 'faction/crimes', { cat: 'available', limit: 100 }, Core.FACTION_CRIMES_TTL_MS);
        state.factionAccess = 'yes'; state.factionAccessMsg = '';
      } catch (e) {
        if (Core.noFactionAccess(e.code)) {
          state.factionAccess = 'no';
          state.factionAccessMsg = 'Faction OC data is not available to this key (Torn error ' + e.code + '). You need faction API access in game. Showing your own seats only.';
        } else state.factionAccessMsg = 'Faction OC data unavailable right now (' + e.message + '). Showing your own seats only.';
      }
    }
    const factionById = {};
    if (facCrimes && Array.isArray(facCrimes.crimes)) facCrimes.crimes.forEach((c) => { factionById[c.id] = c; });
    try {
      const result=await userRequest;if(result.error)throw result.error;const userOc=result.data;
      if(refreshKey!==store.get('gk_api_key',''))return;
      state.slots = Core.buildSlots(userOc, state.catalog, s, { now: nowSec, factionById });
    } catch (e) { if(refreshKey!==store.get('gk_api_key',''))return; state.slots=[]; clearDecorations(); console.warn(TAG, 'OC data unavailable:', e.message); }
    state.pulse = facCrimes && s.pulse ? Core.factionPulse(facCrimes, nowSec, s) : null;
    if (facCrimes && s.leader && s.panel) {
      let members = null, cexp = null;
      [members,cexp]=await Promise.all([cachedGet('members','faction/members',{},Core.MEMBERS_TTL_MS).catch(()=>null),cachedGet('crimeexp','faction/crimeexp',{},Core.CRIMEEXP_TTL_MS).catch(()=>null)]);
      const pulse = state.pulse || Core.factionPulse(facCrimes, nowSec, s);
      if(refreshKey!==store.get('gk_api_key',''))return;
      state.leader = members ? Core.leaderView(members, cexp, pulse, facCrimes, nowSec, s, state.catalog) : null;
    } else state.leader = null;
    if (s.panel && s.readiness) {
      let mine = null, basic = null;
      [mine,basic]=await Promise.all([cachedGet('myCrime','user/organizedcrime',{},Core.MY_CRIME_TTL_MS).catch(()=>null),cachedGet('basic','user/basic',{},Core.USER_STATUS_TTL_MS).catch(()=>null)]);
      if(refreshKey!==store.get('gk_api_key',''))return;
      state.ready = mine ? { mine, basic } : null;
    } else state.ready = null;
  }

  function onCrimesTab() {
    return location.pathname === '/factions.php' && /step=your/.test(location.search) && /tab=crimes/.test(location.hash);
  }

  const SEL = {
    crimeTitle: ['[class*="panelTitle___"]', '[class*="scenario"] [class*="wrapper"] p'],
    slotHeader: ['[class*="slotHeader___"]'],
    roleTitle: ['[class*="title___"]', 'span'],
    cpr: ['[class*="successChance___"]', '[class*="successChance"]'],
    joinButton: ['[class*="joinButton"]']
  };
  const first = (root, list) => { for (const s of list) { const el = root.querySelector(s); if (el) return el; } return null; };
  const all = (root, list) => { for (const s of list) { const els = root.querySelectorAll(s); if (els.length) return Array.from(els); } return []; };

  function findCrimePanels() {
    const panels = new Set();
    all(document, SEL.crimeTitle).forEach((title) => {
      let el = title.parentElement;
      while (el && el !== document.body) {
        if (all(el, SEL.slotHeader).length) { panels.add(el); break; }
        el = el.parentElement;
      }
    });
    return Array.from(panels);
  }

  function isElement(node) {
    return !!(node && node.nodeType === 1 && typeof node.tagName === 'string');
  }

  function slotCard(header) {
    if (!isElement(header)) return null;
    const parent = header.parentElement;
    if (isElement(parent)) {
      const headers = parent.querySelectorAll('[class*="slotHeader___"]');
      if (headers.length === 1) return parent;
    }
    const wrapped = header.closest('[class*="wrapper___"]');
    if (isElement(wrapped) && wrapped !== header) return wrapped;
    return isElement(parent) ? parent : null;
  }

  function readSlotCards(panel) {
    const crimeName = (first(panel, SEL.crimeTitle) || {}).textContent || '';
    return all(panel, SEL.slotHeader).map((header) => {
      const card = slotCard(header);
      const roleEl = first(header, SEL.roleTitle);
      const cprEl = first(header, SEL.cpr);
      return {
        header, card, crimeName: crimeName.trim(),
        label: roleEl ? roleEl.textContent.trim() : '',
        shownCpr: cprEl ? Core.toNumber(cprEl.textContent) : NaN,
        joinable: !!(card && (first(card, SEL.joinButton) || /\bjoin\b/i.test(card.textContent || '')))
      };
    }).filter((info) => info.card);
  }

  const LABEL_SEL = '.gk-badge, [data-gk-oc-label]';

  function slotLabels(card) {
    if (!isElement(card) || typeof card.querySelectorAll !== 'function') return [];
    return Array.from(card.querySelectorAll(LABEL_SEL)).filter(isElement);
  }

  function keepOneLabel(card) {
    const labels = slotLabels(card);
    const keep = labels[0] || null;
    for (let i = 1; i < labels.length; i++) labels[i].remove();
    return keep;
  }

  function setClass(node, name, on) {
    if (!isElement(node) || !node.classList) return;
    if (on) { if (!node.classList.contains(name)) node.classList.add(name); }
    else if (node.classList.contains(name)) node.classList.remove(name);
  }

  function labelText(slot) {
    const parts = [];
    if (state.settings.highlight) {
      parts.push('You ' + slot.cpr + '% / GK min ' + Core.formatRequired(slot.required));
    }
    if (state.settings.itemReminder && slot.item) {
      parts.push('Needs ' + slot.item.name + (slot.item.consumed ? ' (used up)' : ' (kept)') + (slot.item.available ? ' \u2713' : ' \u2717 missing'));
    }
    return parts.join(' \u00b7 ');
  }

  function decorate() {
    if (!state.member || !state.settings.enabled || !onCrimesTab() || !isActivelyViewing()) return;
    const panels = findCrimePanels();
    const liveCards = new Set();
    panels.forEach((panel) => {
      readSlotCards(panel).forEach((info) => {
        if (!info.joinable) {
          slotLabels(info.card).forEach((n) => n.remove());
          return;
        }
        const api = Core.matchSlot(state.slots, info.crimeName, info.label, info.shownCpr);
        const cpr = Number.isFinite(info.shownCpr) ? info.shownCpr : (api ? api.cpr : NaN);
        const difficulty = api ? api.difficulty : (state.catalog[Core.norm(info.crimeName)] || {}).difficulty;
        const required = Core.requiredCpr(state.settings, info.crimeName, difficulty, info.label);
        const slot = Object.assign({}, api || { crimeName: info.crimeName, label: info.label, difficulty, item: null, weight: 0 },
          { cpr, required, status: Core.classify(cpr, required, state.settings.borderlineMargin) });
        cardInfo.set(info.card, slot);
        liveCards.add(info.card);
        paintCard(info.card, slot, info.header);
      });
    });
    document.querySelectorAll(LABEL_SEL).forEach((node) => {
      if (!isElement(node)) return;
      let el = node.parentElement;
      while (el) {
        if (liveCards.has(el)) return;
        el = el.parentElement;
      }
      node.remove();
    });
    if (state.slots.length && !panels.length && !state.layoutWarned) {
      state.layoutWarned = true;
      setStatusNote('Torn page layout not recognised. Highlights paused; Join Guard cannot read slots.');
    } else if (panels.length && state.layoutWarned) { state.layoutWarned = false; setStatusNote(''); }
  }

  function paintCard(card, slot, header) {
    if (!isElement(card)) return;
    const wantLabel = !!(state.settings.highlight || (state.settings.itemReminder && slot.item));
    const text = wantLabel ? labelText(slot) : '';
    const missing = !!(slot.item && !slot.item.available);
    const statusClass = (state.settings.highlight && slot.status !== 'unknown') ? ('gk-' + slot.status) : '';
    const sig = [slot.status, slot.cpr, slot.required, slot.item ? slot.item.available : '', state.settings.highlight, state.settings.itemReminder, text].join('|');
    let badge = keepOneLabel(card);
    ['gk-good', 'gk-borderline', 'gk-low'].forEach((name) => setClass(card, name, name === statusClass));
    if (card.getAttribute('data-gk-sig') !== sig) card.setAttribute('data-gk-sig', sig);
    if (!wantLabel) {
      if (badge) badge.remove();
      return;
    }
    if (!badge) {
      badge = document.createElement('div');
      badge.className = 'gk-badge';
      badge.setAttribute('data-gk-oc-label', '1');
      if (isElement(header) && header.parentNode === card) header.insertAdjacentElement('afterend', badge);
      else card.appendChild(badge);
    } else {
      setClass(badge, 'gk-badge', true);
      if (badge.getAttribute('data-gk-oc-label') !== '1') badge.setAttribute('data-gk-oc-label', '1');
      if (isElement(header) && header.parentNode === card && badge.previousElementSibling !== header) {
        header.insertAdjacentElement('afterend', badge);
      }
    }
    if (badge.textContent !== text) badge.textContent = text;
    setClass(badge, 'gk-missing', missing);
  }

  // Intercept only. After the user confirms, they must click Join themselves within 30s.
  function onClickCapture(ev) {
    if (!state.member || !state.settings.enabled || !state.settings.guard || !onCrimesTab() || !isActivelyViewing()) return;
    const btn = ev.target.closest && ev.target.closest('button, [role="button"]');
    if (!btn) return;
    const isJoin = SEL.joinButton.some((s) => btn.matches(s) || btn.closest(s)) || /^\s*join\s*$/i.test(btn.textContent || '');
    if (!isJoin) return;
    let card = btn;
    while (card && !cardInfo.has(card)) card = card.parentElement;
    if (!card) return;
    const slot = cardInfo.get(card);
    if (Core.overridePermitValid(state.overridePermit, slot, Date.now())) {
      state.overridePermit = null;
      return; // let this click through unchanged
    }
    const decision = Core.guardDecision(slot, state.slots, state.settings);
    if (decision.action !== 'warn') return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    showGuardModal(slot, decision.reasons);
  }

  function el(tag, attrs, children) {
    const n = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([k, v]) => { if (k === 'text') n.textContent = v; else n.setAttribute(k, v); });
    (children || []).forEach((c) => n.appendChild(c));
    return n;
  }

  function showGuardModal(slot, reasons) {
    const box = el('div', { class: 'gk-modal' });
    box.appendChild(el('h3', { text: 'Grassy Knoll Join Guard' }));
    box.appendChild(el('p', { text: slot.crimeName + ' \u2014 ' + slot.label }));
    const ul = el('ul');
    reasons.forEach((r) => ul.appendChild(el('li', { text: r })));
    box.appendChild(ul);
    const check = el('input', { type: 'checkbox', id: 'gk-override' });
    box.appendChild(el('label', { for: 'gk-override' }, [check, document.createTextNode(' I understand. I will click Join myself.')]));
    const cancel = el('button', { class: 'gk-btn', type: 'button', text: 'Cancel' });
    const arm = el('button', { class: 'gk-btn', type: 'button', text: 'OK — I will click Join again' });
    arm.disabled = true;
    check.addEventListener('change', () => { arm.disabled = !check.checked; });
    const overlay = el('div', { class: 'gk-overlay' }, [box]);
    box.appendChild(el('p', { class: 'gk-hint', text: 'This script will not click Join for you. After OK you have 30 seconds to click Join again.' }));
    box.appendChild(el('div', { class: 'gk-row' }, [cancel, arm]));
    const close = () => overlay.remove();
    cancel.addEventListener('click', close);
    arm.addEventListener('click', () => {
      state.overridePermit = { key: Core.slotKey(slot), until: Date.now() + Core.OVERRIDE_MS };
      close();
    });
    document.body.appendChild(overlay);
  }


  // ---- On-page OC panel (crimes tab, visible tab only; display only, no clicks) ----
  function fmtList(items, fn, max) {
    const ul = el('ul');
    items.slice(0, max || 5).forEach((x) => ul.appendChild(el('li', { text: fn(x) })));
    if (items.length > (max || 5)) ul.appendChild(el('li', { text: '+' + (items.length - (max || 5)) + ' more' }));
    return ul;
  }

  function bestSeatsBlock(limit) {
    const wrap = el('div');
    const mine = state.ready && state.ready.mine && state.ready.mine.organizedCrime;
    const { ranked, blockedByItem } = Core.rankOpportunities(state.slots, { withBlocked: true });
    if (mine && mine.name) wrap.appendChild(el('p', { class: 'gk-hint', text: 'You are already in ' + mine.name + '. These seats are for after it finishes.' }));
    const ol = el('ol');
    ranked.slice(0, limit).forEach((x) => {
      const li = el('li');
      li.appendChild(el('b', { text: x.crimeName + ' (L' + x.difficulty + ') \u2014 ' + x.label }));
      li.appendChild(el('div', { class: 'gk-why', text: x.reason }));
      ol.appendChild(li);
    });
    if (!ol.children.length) ol.appendChild(el('li', { text: 'No open seat meets the GK minimum with the item available right now.' }));
    wrap.appendChild(ol);
    if (blockedByItem.length) wrap.appendChild(el('p', { class: 'gk-hint', text: blockedByItem.length + ' more seat(s) fit your CPR but need an item you do not have (e.g. ' + blockedByItem[0].item.name + ' for ' + blockedByItem[0].crimeName + ').' }));
    if (state.factionAccessMsg) wrap.appendChild(el('p', { class: 'gk-hint', text: state.factionAccessMsg }));
    return wrap;
  }

  let dashboardOpen=false;
  function renderPanel() {
    const old = document.getElementById('gk-panel');
    const s = state.settings;
    if (!dashboardOpen || !state.member || !s.enabled || !s.panel || !onCrimesTab() || !isActivelyViewing()) { if (old) old.remove(); return; }
    const nowSec = Math.floor(Date.now() / 1000);
    const collapsed = false;
    const p = el('div', { id: 'gk-panel', class: 'gk-panel' });
    const head = el('div', { class: 'gk-panel-head' });
    head.appendChild(el('b', { text: 'GK OC' }));
    const tgl = el('button', { class: 'gk-btn gk-mini', type: 'button', text: 'Close' });
    tgl.addEventListener('click', () => { dashboardOpen=false; renderPanel(); });
    const settingsButton=el('button',{class:'gk-btn gk-mini',type:'button',text:'Settings'});settingsButton.onclick=()=>{dashboardOpen=false;renderPanel();openSettings();};head.appendChild(settingsButton);
    const reportButton=bugReporter.makeButton();reportButton.className='gk-btn gk-mini';head.appendChild(reportButton);
    head.appendChild(tgl);
    p.appendChild(head);
    if (!collapsed) {
      if (s.readiness && state.ready) {
        const r = Core.readiness(state.ready.mine, state.ready.basic, nowSec);
        p.appendChild(el('p', { text: r.text }));
        if (r.warn) p.appendChild(el('p', { class: 'gk-missing', text: '\u26a0 ' + r.warn }));
      }
      p.appendChild(el('h4', { text: 'Best seats for you' }));
      p.appendChild(bestSeatsBlock(3));
      if (s.pulse) {
        p.appendChild(el('h4', { text: 'Faction OC pulse' }));
        const pu = state.pulse && state.pulse.ok ? Core.factionPulse(state.cache.facCrimes && state.cache.facCrimes.data, nowSec, s) : null;
        if (!pu) p.appendChild(el('p', { class: 'gk-hint', text: state.factionAccess === 'no' ? 'Needs faction API access. Ask a leader if you want this panel.' : 'No faction OC data yet.' }));
        else {
          p.appendChild(el('p', { text: pu.recruiting + ' recruiting \u00b7 ' + pu.openSeats + ' open seats \u00b7 ' + pu.planning + ' fully crewed' }));
          p.appendChild(el('p', { class: pu.seatsToAvoidExpiry ? 'gk-missing' : '', text: 'Seats needed to avoid expiry (next 48h): ' + pu.seatsToAvoidExpiry +
            ' \u00b7 expiring <24h: ' + pu.expiring24 + ', <48h: ' + pu.expiring48 }));
          if (pu.urgent.length) p.appendChild(fmtList(pu.urgent, (t) => t.name + ' (L' + t.difficulty + '): ' + t.why + ', ' + t.open + '/' + t.total + ' open'));
          if (pu.readySoon.length) {
            p.appendChild(el('p', { class: 'gk-hint', text: 'Ready soon (crew must be out of hospital and in Torn):' }));
            p.appendChild(fmtList(pu.readySoon, (t) => t.name + (t.hoursToReady > 0 ? ' in ' + Core.fmtHours(t.hoursToReady) : ': ready, waiting for its crew'), 4));
          }
        }
      }
      if (s.leader && state.leader && state.leader.ok) {
        const lv = state.leader;
        p.appendChild(el('h4', { text: 'Leader view' }));
        p.appendChild(el('p', { text: lv.hint }));
        if (lv.idle.length) p.appendChild(fmtList(lv.idle, (m) => m.name + ' [' + m.id + '] L' + m.level + (m.state && m.state !== 'Okay' ? ' (' + m.state + ')' : ''), 8));
        if (lv.itemShortages.length) {
          p.appendChild(el('p', { class: 'gk-hint', text: 'Open seats whose item the API marks unavailable:' }));
          p.appendChild(fmtList(lv.itemShortages, (x) => x.name + ' \u00d7' + x.seats + (x.consumed ? ' (used up)' : ' (kept)') + ' \u2014 ' + x.crimes.join(', '), 6));
        }
        if (lv.lowExp.length) {
          p.appendChild(el('p', { class: 'gk-hint', text: 'Lowest crime-experience ranks among active members (put them in light seats next to a veteran):' }));
          p.appendChild(fmtList(lv.lowExp, (m) => (m.name || ('#' + m.id)) + ' (rank ' + m.rank + (m.inOc ? ', in OC' : ', not in OC') + ')', 6));
        }
      }
      if (state.season.length) {
        p.appendChild(el('p', { class: 'gk-hint', text: 'Season check: ' + state.season.length + ' crime/seat(s) are not in the GK table and use the level default: ' +
          state.season.slice(0, 3).map((x) => x.crime + (x.seat ? ' \u2014 ' + x.seat : '') + ' (' + Core.formatRequired(x.fallback) + ')').join('; ') + (state.season.length > 3 ? '; \u2026' : '') }));
      }
    }
    if (old && old.textContent === p.textContent) return; // unchanged: keep scroll position, no DOM churn
    if (old) {const scroll=old.scrollTop;old.replaceWith(p);p.scrollTop=scroll;} else document.body.appendChild(p);
  }

  let noteText = '';
  function setStatusNote(t) { noteText = t; const n = document.getElementById('gk-note'); if (n) n.textContent = t; }

  function tosTable() {
    const rows = [
      ['Data Storage', 'Only locally. Userscript storage: your key, settings, membership check (6 hours) and the crime catalog (1 day). Kept only in page memory until the tab closes: your open-slot CPR (refreshed every 90s at most), your crime and status (2-5 min), and, if your key has faction access, faction crimes (2 min), member list (10 min) and crime-experience ranking (1 hour).'],
      ['Data Sharing', 'Nobody. Nothing is sent except read-only requests to api.torn.com.'],
      ['Purpose of Use', 'Other: quality-of-life for the key owner on Grassy Knoll organized crimes (CPR vs faction minimums, seat suggestions, item reminders, join warnings, faction OC status for members and leaders).'],
      ['Key Storage & Sharing', 'Stored locally / Not shared. Sent only to api.torn.com in the Authorization header. Never logged or put in a URL.'],
      ['Key Access Level', 'Minimal Access (enough). Or a Custom key with user.faction, user.organizedcrimes, user.organizedcrime, user.basic, torn.organizedcrimes, and optionally faction.crimes, faction.members and faction.crimeexp. Faction crimes also need faction API access in game; without it those panels are skipped. Do not use a Full Access key.']
    ];
    const table = el('table', { class: 'gk-tos' });
    const cap = el('caption', { text: 'API Terms of Service (required when a key is stored)' });
    table.appendChild(cap);
    rows.forEach(([k, v]) => {
      const tr = el('tr', {}, [el('th', { text: k }), el('td', { text: v })]);
      table.appendChild(tr);
    });
    const links = el('p', { class: 'gk-hint' });
    links.appendChild(document.createTextNode('See Torn\'s '));
    const a1 = el('a', { href: 'https://www.torn.com/rules.php', target: '_blank', rel: 'noopener', text: 'Game Rules (Scripting Abuse)' });
    const a2 = el('a', { href: 'https://www.torn.com/api.html', target: '_blank', rel: 'noopener', text: 'API Terms of Service' });
    links.appendChild(a1);
    links.appendChild(document.createTextNode(' and '));
    links.appendChild(a2);
    links.appendChild(document.createTextNode('. Version ' + Core.VERSION + '. Updates are manual: paste a new file; this script never loads code from the network.'));
    const wrap = el('div');
    wrap.appendChild(table);
    wrap.appendChild(links);
    return wrap;
  }

  function openSettings() {
    document.getElementById('gk-settings')?.remove();
    const s = state.settings;
    const panel = el('div', { id: 'gk-settings', class: 'gk-modal gk-settings' });
    panel.appendChild(el('h3', { text: 'Grassy Knoll OC Assistant v' + Core.VERSION }));
    panel.appendChild(bugReporter.makeButton());
    panel.appendChild(el('p', { id: 'gk-status', text: 'Status: ' + state.statusText }));
    panel.appendChild(el('p', { id: 'gk-note', class: 'gk-missing', text: noteText }));
    panel.appendChild(tosTable());

    const key = el('input', { type: 'password', placeholder: store.get('gk_api_key', '') ? 'Key saved (enter a new one to replace)' : 'Minimal Access API key', autocomplete: 'off' });
    panel.appendChild(el('label', { text: 'Torn API key (stored only in this userscript, sent only to api.torn.com)' }));
    panel.appendChild(key);

    const toggles = {};
    [['enabled', 'Assistant on'], ['highlight', 'Highlight slots'], ['guard', 'Join Guard'], ['itemReminder', 'Item reminders'],
      ['betterSlotCheck', 'Warn if a higher-level or more urgent OC fits me'], ['panel', 'On-page OC panel (crimes tab)'],
      ['readiness', 'Panel: my ready time and hospital/travel warning'], ['pulse', 'Panel: faction OC pulse (needs faction API access)'],
      ['leader', 'Panel: leader view (needs faction API access)'], ['strictExpiry', 'Strict expiry: count every open seat as lost at expiry (default uses GK history: only crimes nobody joined expired)']]
      .forEach(([k, text]) => {
        const c = el('input', { type: 'checkbox' }); c.checked = !!s[k]; toggles[k] = c;
        panel.appendChild(el('label', { class: 'gk-line' }, [c, document.createTextNode(' ' + text)]));
      });
    const margin = el('input', { type: 'number', min: '0', max: '50', value: String(s.borderlineMargin) });
    panel.appendChild(el('label', { class: 'gk-line', text: 'Borderline margin (CPR points) ' }, [margin]));
    const stagger = el('input', { type: 'number', min: '1', max: '20', value: String(s.staggerPerDay) });
    panel.appendChild(el('label', { class: 'gk-line', text: 'Leader hint: new crimes to open per day ' }, [stagger]));

    const lvlRow = el('div', { class: 'gk-levels' });
    const lvlInputs = {};
    for (let l = 1; l <= 10; l++) {
      const i = el('input', { type: 'number', min: '0', max: '100', value: String(s.levelMins[l]) });
      lvlInputs[l] = i; lvlRow.appendChild(el('label', { text: 'L' + l + ' ' }, [i]));
    }
    panel.appendChild(el('label', { text: 'Fallback minimum CPR by OC level (used only if a seat is not in the table)' }));
    panel.appendChild(lvlRow);
    const ov = el('textarea', { rows: '4', placeholder: 'Paste gk-cpr-targets.json here, or leave as-is' });
    ov.value = JSON.stringify(Core.exportFactionTable(s), null, 1);
    panel.appendChild(el('label', { text: 'Faction CPR table (JSON). Import a local file or paste; never loaded from the internet.' }));
    panel.appendChild(ov);
    const file = el('input', { type: 'file', accept: 'application/json,.json' });
    file.addEventListener('change', () => {
      const f = file.files && file.files[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => { ov.value = String(reader.result || ''); };
      reader.readAsText(f);
    });
    panel.appendChild(el('label', { class: 'gk-line', text: 'Import JSON from this computer ' }, [file]));

    if (state.member && state.slots.length) {
      panel.appendChild(el('label', { text: 'Best open seats for you (keeps crimes filling first, then fit and value)' }));
      panel.appendChild(bestSeatsBlock(5));
    }
    if (state.season.length) {
      panel.appendChild(el('p', { class: 'gk-hint', text: 'Season check: not in the GK table, using level defaults: ' +
        state.season.map((x) => x.crime + (x.seat ? ' \u2014 ' + x.seat : '') + ' (' + Core.formatRequired(x.fallback) + ')').join('; ') }));
    }

    const save = el('button', { class: 'gk-btn', type: 'button', text: 'Save' });
    const recheck = el('button', { class: 'gk-btn', type: 'button', text: 'Re-check membership' });
    const forget = el('button', { class: 'gk-btn gk-danger', type: 'button', text: 'Remove key' });
    const close = el('button', { class: 'gk-btn', type: 'button', text: 'Close' });
    const exp = el('button', { class: 'gk-btn', type: 'button', text: 'Download table' });
    panel.appendChild(el('div', { class: 'gk-row' }, [save, recheck, exp, forget, close]));
    const overlay = el('div', { class: 'gk-overlay' }, [panel]);
    close.addEventListener('click', () => overlay.remove());
    exp.addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(Core.exportFactionTable(state.settings), null, 2)], { type: 'application/json' });
      const a = el('a', { href: URL.createObjectURL(blob), download: 'gk-cpr-targets.json' });
      document.body.appendChild(a); a.click(); a.remove();
    });
    save.addEventListener('click', async () => {
      const parsed = Core.parseFactionTable(ov.value);
      if (!parsed.ok) { alert(parsed.error); return; }
      const next = {
        borderlineMargin: Number(margin.value),
        staggerPerDay: Number(stagger.value),
        levelMins: parsed.patch.levelMins,
        roleOverrides: parsed.patch.roleOverrides,
        weights: parsed.patch.weights
      };
      Object.keys(toggles).forEach((k) => { next[k] = toggles[k].checked; });
      for (let l = 1; l <= 10; l++) next.levelMins[l] = Number(lvlInputs[l].value);
      state.settings = Core.mergeSettings(next);
      store.set('gk_settings', state.settings);
      if (key.value.trim()) { const nextKey=key.value.trim(); if(!/^[A-Za-z0-9]{16}$/.test(nextKey)){alert('Enter a 16-character Torn API key.');return;} resetKeyData(); store.set('gk_api_key', nextKey); store.del('gk_member'); key.value = ''; }
      overlay.remove();
      await boot(true);
    });
    recheck.addEventListener('click', async () => { overlay.remove(); await boot(true); openSettings(); });
    forget.addEventListener('click', () => { dropStoredKey('Key removed'); overlay.remove(); });
    document.body.appendChild(overlay);
  }

  function clearDecorations() {
    document.querySelectorAll('.gk-badge, [data-gk-oc-label], #gk-panel').forEach((n) => n.remove());
    document.querySelectorAll('.gk-good, .gk-borderline, .gk-low').forEach((n) => { n.classList.remove('gk-good', 'gk-borderline', 'gk-low'); n.removeAttribute('data-gk-sig'); });
  }

  function ensureButton() {
    let b=document.getElementById('gk-fab');
    if(!onCrimesTab()){if(b)b.remove();dashboardOpen=false;document.getElementById('gk-panel')?.remove();return;}
    if(!b){
      b=el('button',{id:'gk-fab',type:'button',title:'Open Grassy Knoll OC Assistant',text:'GK OC'});
      b.onclick=()=>{if(!state.member||!state.settings.enabled||!state.settings.panel){openSettings();return;}dashboardOpen=!dashboardOpen;renderPanel();if(dashboardOpen)refreshOcData(false).then(renderPanel).catch(()=>{});};
    }
    // Anchor to the visible Crimes heading, not to the scrolling crime cards.
    const root=document.querySelector('#mainContainer')||document.querySelector('main')||document.body;
    const heading=Array.from(root.querySelectorAll('h1,h2,h3,h4,[class*="title"],[class*="header"]')).find(n=>n.textContent.trim().toLowerCase()==='crimes'&&n.getClientRects().length);
    if(heading&&heading.parentElement){
      if(b.parentElement!==heading.parentElement||b.previousElementSibling!==heading)heading.insertAdjacentElement('afterend',b);
      b.classList.add('gk-oc-inline');
    }else{
      if(!b.isConnected)document.body.appendChild(b);
      b.classList.remove('gk-oc-inline');
    }
  }

  function injectCss() {
    if (document.getElementById('gk-css')) return;
    const css = `
      .gk-good{outline:3px solid #2e9e44!important;border-radius:6px}
      .gk-borderline{outline:3px solid #e0a800!important;border-radius:6px}
      .gk-low{outline:3px solid #d93025!important;border-radius:6px}
      .gk-badge{display:block;box-sizing:border-box;max-width:100%;font:11px/1.3 Arial,sans-serif;margin:3px 4px;padding:2px 4px;border-radius:4px;background:#1f3d2b;color:#e8f5e9;white-space:normal;overflow-wrap:anywhere;word-break:break-word}
      .gk-badge.gk-missing,.gk-missing{color:#ffb4ab}
      #gk-fab{position:fixed;right:12px;bottom:70px;z-index:99998;background:#2f5d3a;color:#fff;border:1px solid #9fd3a8;border-radius:16px;padding:6px 10px;font:bold 12px Arial;cursor:pointer}
      .gk-overlay{position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:99999;display:flex;align-items:center;justify-content:center}
      .gk-modal{background:#1d2a20;color:#eee;border:2px solid #4c8a5a;border-radius:8px;padding:14px;max-width:520px;width:92%;max-height:86vh;overflow:auto;font:13px Arial,sans-serif}
      .gk-modal h3{margin:0 0 8px;color:#9fd3a8}.gk-modal label{display:block;margin-top:8px}
      .gk-modal input[type=password],.gk-modal textarea{width:100%;box-sizing:border-box}
      .gk-levels{display:flex;flex-wrap:wrap;gap:4px}.gk-levels input{width:44px}
      .gk-row{display:flex;gap:6px;flex-wrap:wrap;margin-top:12px}
      .gk-btn{padding:5px 10px;border-radius:4px;border:1px solid #777;background:#333;color:#fff;cursor:pointer}
      .gk-btn.gk-danger{background:#8b1e1e}.gk-btn:disabled{opacity:.5;cursor:not-allowed}
      .gk-hint{font-size:11px;color:#c5d6c8;margin-top:8px}
      .gk-tos{width:100%;border-collapse:collapse;margin:8px 0;font-size:11px}
      .gk-tos th,.gk-tos td{border:1px solid #4c8a5a;padding:4px 6px;text-align:left;vertical-align:top}
      .gk-tos th{width:28%;color:#9fd3a8}.gk-tos caption{text-align:left;margin-bottom:4px;color:#9fd3a8}
      .gk-tos + .gk-hint a,.gk-hint a{color:#9fd3a8}
      .gk-panel{position:fixed;right:12px;bottom:110px;z-index:99997;width:300px;max-height:60vh;overflow:auto;background:#1d2a20;color:#eee;border:1px solid #4c8a5a;border-radius:8px;padding:8px;font:12px/1.35 Arial,sans-serif}
      .gk-panel h4{margin:8px 0 2px;color:#9fd3a8;font-size:12px}.gk-panel p{margin:3px 0}.gk-panel ul,.gk-panel ol{margin:2px 0 2px 16px;padding:0}
      .gk-panel-head{display:flex;justify-content:space-between;align-items:center}.gk-mini{padding:1px 6px;font-size:11px}
      .gk-why{font-size:11px;color:#c5d6c8}`;
    document.head.appendChild(el('style', { id: 'gk-css' }));
    document.getElementById('gk-css').textContent = css + `
      @media (max-width: 820px), (pointer: coarse) {
        #gk-fab{top:calc(50% + 28px)!important;bottom:auto!important;right:max(8px,env(safe-area-inset-right))!important;transform:translateY(-50%)!important;min-height:44px!important;min-width:64px!important;z-index:100010!important;box-sizing:border-box!important;display:block!important;visibility:visible!important}
        #gk-panel{top:50%!important;bottom:auto!important;right:max(80px,calc(env(safe-area-inset-right) + 76px))!important;transform:translateY(-50%);width:min(300px,calc(100vw - 92px));max-height:60vh;z-index:100009!important}
        .gk-overlay{z-index:100020!important}
      }

      .gk-modal,.gk-panel,.gk-modal label,.gk-modal p,.gk-modal h3,.gk-modal th,.gk-modal td,.gk-panel h4{color:#e7edf0!important}
      .gk-modal,.gk-panel{background:#131d24!important;border-color:#527b69!important;font-size:14px}
      .gk-modal input:not([type=checkbox]),.gk-modal textarea,.gk-modal select,.gk-modal button{color:#eef5f1!important;background:#24343c!important;border:1px solid #617b79!important;font-size:14px}
      .gk-modal a,.gk-panel a{color:#a9e4c0!important;text-decoration:underline}
      .gk-hint,.gk-tos,.gk-why,.gk-badge{font-size:13px!important}.gk-modal .gk-missing,.gk-panel .gk-missing{color:#ffb4ab!important}
      .gk-badge{display:block!important;box-sizing:border-box!important;max-width:100%!important;white-space:normal!important;overflow-wrap:anywhere!important;word-break:break-word!important;line-height:1.25!important}
      @media (max-width: 420px) {
        .gk-badge{font-size:11px!important;margin:2px!important;padding:2px 3px!important}
      }
      .gk-modal button{min-height:36px}.gk-panel{max-width:calc(100vw - 24px);box-sizing:border-box}
      #gk-fab{position:fixed!important;top:max(8px,env(safe-area-inset-top))!important;bottom:auto!important;right:12px!important;left:auto!important;transform:none!important;z-index:100010!important;min-height:36px!important;padding:6px 12px!important;color:#fff!important;background:#2f5d3a!important}
      #gk-fab.gk-oc-inline{position:static!important;inset:auto!important;transform:none!important;display:inline-flex!important;align-items:center!important;justify-content:center!important;margin:6px 8px!important;vertical-align:middle!important;min-height:32px!important}
      #gk-panel{position:fixed!important;top:50%!important;left:50%!important;right:auto!important;bottom:auto!important;transform:translate(-50%,-50%)!important;width:min(460px,calc(100vw - 28px))!important;max-height:75vh!important;z-index:100015!important;padding:12px!important;box-shadow:0 8px 36px #0009}
      #gk-panel .gk-panel-head{position:sticky;top:0;background:#131d24;gap:8px;padding:4px 0 8px;z-index:1}
      #gk-panel .gk-panel-head b{flex:1}

    `;
  }

  let timer = null;
  let observer = null;
  const schedule = () => { clearTimeout(timer); timer = setTimeout(tick, 250); };

  async function tick() {
    if(!isActivelyViewing())return;
    ensureButton();
    if (!onCrimesTab() || !state.member || !state.settings.enabled) return;
    await refreshOcData(false);
    try { decorate(); } catch (e) { console.warn(TAG, 'Could not read the OC page:', e.message); }
    try { renderPanel(); } catch (e) { console.warn(TAG, 'Panel error:', e.message); }
  }

  function pausePageWork() {
    clearTimeout(timer);
    dashboardOpen=false;
    const pnl = document.getElementById('gk-panel');
    if (pnl) pnl.remove(); // nothing is drawn or updated for a hidden tab
    if (observer) { observer.disconnect(); observer = null; }
  }

  function resumePageWork() {
    if (observer || !document.body) return;
    observer = new MutationObserver((muts) => {
      if (!isActivelyViewing()) return;
      const OURS = '.gk-badge, [data-gk-oc-label], .gk-overlay, #gk-fab, #gk-panel, #gk-css';
      const ours = (n) => n.nodeType === 1 && ((n.matches && n.matches(OURS)) || !!(n.closest && n.closest(OURS)));
      const nodes = (m) => Array.from(m.addedNodes).concat(Array.from(m.removedNodes));
      if (muts.every((m) => (m.target && m.target.closest && m.target.closest(OURS)) || (nodes(m).length && nodes(m).every(ours)))) return;
      schedule();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    schedule();
  }

  async function boot(force) {
    if (!isActivelyViewing() && !force) return;
    await verifyMembership(force);
    if (!state.member) { clearDecorations(); console.info(TAG, 'Inactive:', state.statusText); return; }
    if (isActivelyViewing()&&onCrimesTab()&&state.settings.enabled) { await refreshOcData(force); tick(); }
  }

  function start() {
    if (location.pathname === '/messages.php') {
      try { bugReporter.prefillMail(); } catch (e) { /* ignore */ }
      window.addEventListener('hashchange', function () { try { bugReporter.prefillMail(); } catch (e) { /* ignore */ } });
      return;
    }
    if (location.pathname !== '/factions.php') return;
    injectCss();
    ensureButton();
    if (typeof GM_registerMenuCommand === 'function') GM_registerMenuCommand('Grassy Knoll OC settings', openSettings);
    if (typeof GM_registerMenuCommand === 'function') GM_registerMenuCommand('Grassy Knoll OC: Report a bug', function () { bugReporter.openReport(); });
    document.addEventListener('click', onClickCapture, true);
    window.addEventListener('hashchange', schedule);
    document.addEventListener('visibilitychange', () => {
      if (isActivelyViewing()) { resumePageWork(); boot(false); }
      else pausePageWork();
    });
    setInterval(() => {
      if (isActivelyViewing() && onCrimesTab() && state.member) verifyMembership(false).then(ok=>{if(ok)return refreshOcData(false).then(schedule);clearDecorations();});
    }, Core.OC_DATA_TTL_MS);
    // Countdown text only: redraws the panel from cached data, no API calls, visible tab only.
    setInterval(() => {
      if (isActivelyViewing() && onCrimesTab() && state.member && !document.querySelector('.gk-overlay')) { try { renderPanel(); } catch (e) { /* ignore */ } }
    }, 30 * 1000);
    if (isActivelyViewing()) resumePageWork();
    boot(false);
  }

  start();
})();

// ==UserScript==
// @name         Grassy Knoll War Targets
// @namespace    grassy-knoll-14821
// @version      2.0.6
// @updateURL    https://raw.githubusercontent.com/ogchigs/torn-scripts/main/gk-war-targets.user.js
// @downloadURL  https://raw.githubusercontent.com/ogchigs/torn-scripts/main/gk-war-targets.user.js
// @description  Grassy Knoll [14821] only: reads the leaders' war plan from Grassy Knoll HQ (or a CSV you import) and colour-codes ranked-war targets for you by estimated fair fight and win chance. Display only. Talks to api.torn.com and Grassy Knoll HQ, plus Discord only when you send a bug report.
// @author       Grassy Knoll (faction 14821)
// @license      MIT
// @match        https://www.torn.com/*
// @run-at       document-idle
// @noframes
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_setClipboard
// @grant        GM_deleteValue
// @grant        GM_xmlhttpRequest
// @grant        GM_registerMenuCommand
// @connect      api.torn.com
// @connect      grassy-knoll-hq.grassyknoll.workers.dev
// @connect      deepwater-discord-bot.grassyknoll.workers.dev
// ==/UserScript==
// Target finder independently implemented; concept inspired by Advanced Target Finder (Omanpx and Titanic_, MIT).
//
// Follows Torn's scripting rules and API Terms of Service as far as the author can tell.
// It has NOT been reviewed or approved by Torn staff.
//
// Compliance notes (Torn Scripting Abuse rule + API ToS):
//   * Data comes only from the official API (api.torn.com, read-only GET), from Grassy Knoll HQ
//     (the faction's own site, read-only GET of the war plan), from a CSV you paste in, or from
//     the page you have manually opened and are actively viewing. No requests to www.torn.com.
//   * Display only. It never clicks, attacks, joins, fills in or submits anything. It only adds
//     colours and labels. The attack page gets an information badge, nothing more.
//   * API calls are made only while the tab is visible, are cached, are capped at 20 per minute
//     (Torn allows 100), and stop if Torn says the key is bad (error codes 1, 2, 10, 13, 18).
//   * The key is sent in the Authorization header, never in a URL, and never logged.
//   * Fails closed: nothing is shown unless Torn confirms you are in faction 14821.
//   * No remote code, no notifications, no sounds, nothing for background tabs.
//   * Bug reports go to Discord only when you tap Send.
//   * Endpoints (all GET): api.torn.com/v2 user/faction, user/basic, user/battlestats (needs a
//     Limited Access key; otherwise enter your total stats by hand), faction/wars and
//     faction/{enemyId}/members. HQ: /api/script/war-plan.
//   * Torn PDA: works with PDA's GM_* shims, or falls back to PDA_httpGet + localStorage.
//
// Estimates, not facts: the plan's stat numbers are guesses, the win chance is a rough
// heuristic from a stat ratio, and fair fight here is estimated from those guesses.

(function () {
  'use strict';

  // =====================================================================
  // CORE: pure logic, no DOM, no network. Unit tested in node.
  // =====================================================================
  const Core = (function () {
    const FACTION_ID = 14821;
    const VERSION = '2.0.6';
    const HQ_ORIGIN = 'https://grassy-knoll-hq.grassyknoll.workers.dev';
    const HQ_PLAN_PATH = '/api/script/war-plan';
    const API_LIMIT = 20;                        // self-imposed cap, well under Torn's 100/min/user
    const API_WINDOW_MS = 60 * 1000;
    const DROP_KEY_CODES = [1, 2, 10, 13, 18];
    const NO_ACCESS_CODES = [7, 16];
    const MEMBERSHIP_TTL_MS = 6 * 60 * 60 * 1000;
    const BASIC_TTL_MS = 6 * 60 * 60 * 1000;
    const STATS_TTL_MS = 30 * 60 * 1000;
    const WARS_TTL_MS = 5 * 60 * 1000;
    const PLAN_TTL_MS = 10 * 60 * 1000;
    const PLAN_RETRY_MS = 60 * 1000;
    const NO_ACCESS_RETRY_MS = 30 * 60 * 1000;
    const UNAVAILABLE_STATES = ['Hospital', 'Jail', 'Federal', 'Traveling', 'Fallen'];

    const DEFAULT_SETTINGS = {
      warMode: 'war',
      enabled: true,
      planSource: 'site',          // 'site' | 'local'
      manualTotal: '',             // e.g. "1.2b"; used when the key cannot read battle stats
      preferManual: false,
      ffModel: 'score',            // 'score' (battle stat score, default) | 'total' (simplified linear on totals)
      greenFF: 2.5,                // Best: FF at least this...
      greenWin: 0.70,              // ...and win chance at least this
      yellowWin: 0.55,             // below this is Risky (orange)
      redWin: 0.35,                // below this is Avoid (red)
      steepness: 2.0,              // win-chance curve: p = 1 / (1 + (target/me)^steepness)
      downgradeUncertain: true,    // Best -> Decent when the estimate is very uncertain
      prioritizeAssigned: true,    // targets the plan assigns to you go first
      excludeUnavailable: true,    // hide hospital/jail/travelling targets from the Top list
      topN: 10,
      statusRefreshSec: 60,        // enemy status refresh while you are looking (min 30)
      highlight: true,
      compactBadges: true,         // short icon+FF pill in the name cell (default); off = slightly longer but still contained
      showOnProfiles: true,
      showOnAttack: true,
      usePdaKey: false             // Torn PDA only: use the key PDA injects instead of a saved one
    };

    const COLORS = {
      green: { label: 'Best', icon: '\u2714\u2714', bg: 'rgba(0,158,115,0.22)', border: '#009E73', style: 'solid' },
      yellow: { label: 'Decent', icon: '\u2714', bg: 'rgba(240,228,66,0.22)', border: '#F0E442', style: 'solid' },
      orange: { label: 'Risky', icon: '!', bg: 'rgba(230,159,0,0.22)', border: '#E69F00', style: 'dashed' },
      red: { label: 'Avoid', icon: '\u2716', bg: 'rgba(213,94,0,0.25)', border: '#D55E00', style: 'double' },
      gray: { label: 'Unknown', icon: '?', bg: 'rgba(153,153,153,0.20)', border: '#999999', style: 'dotted' }
    };

    const WIN_LABELS = [
      [0.85, 'Very likely win'],
      [0.65, 'Likely win'],
      [0.40, 'Toss-up'],
      [0.20, 'Unlikely win'],
      [-1, 'Very unlikely win']
    ];

    function isPlainObject(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
    function clampNum(v, min, max, fallback) {
      const n = Number(v);
      return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
    }

    function mergeSettings(saved) {
      const s = Object.assign({}, DEFAULT_SETTINGS);
      if (!isPlainObject(saved)) return s;
      for (const k of ['enabled', 'preferManual', 'downgradeUncertain', 'prioritizeAssigned', 'excludeUnavailable', 'highlight', 'compactBadges', 'showOnProfiles', 'showOnAttack', 'usePdaKey']) {
        if (typeof saved[k] === 'boolean') s[k] = saved[k];
      }
      if (['war','safe','balanced','respect','training'].includes(saved.warMode)) s.warMode=saved.warMode;
      if (saved.planSource === 'site' || saved.planSource === 'local') s.planSource = saved.planSource;
      if (saved.ffModel === 'score' || saved.ffModel === 'total') s.ffModel = saved.ffModel;
      if (typeof saved.manualTotal === 'string') s.manualTotal = saved.manualTotal.slice(0, 40);
      s.greenFF = clampNum(saved.greenFF, 1, 3, s.greenFF);
      s.greenWin = clampNum(saved.greenWin, 0.05, 0.99, s.greenWin);
      s.yellowWin = clampNum(saved.yellowWin, 0.05, 0.99, s.yellowWin);
      s.redWin = clampNum(saved.redWin, 0.01, 0.99, s.redWin);
      s.steepness = clampNum(saved.steepness, 0.5, 6, s.steepness);
      s.topN = Math.round(clampNum(saved.topN, 1, 50, s.topN));
      s.statusRefreshSec = Math.round(clampNum(saved.statusRefreshSec, 30, 600, s.statusRefreshSec));
      // Keep the win cut-offs in order: red < yellow <= green.
      if (!(s.redWin < s.yellowWin && s.yellowWin <= s.greenWin)) {
        s.greenWin = DEFAULT_SETTINGS.greenWin; s.yellowWin = DEFAULT_SETTINGS.yellowWin; s.redWin = DEFAULT_SETTINGS.redWin;
      }
      return s;
    }

    // ---- Stat parsing: "3.2b", "450m", "12k", "1,234,567", "1.2b-1.8b", "~2b", "<500m", "spy 1.1b" ----
    const SUFFIX = { k: 1e3, m: 1e6, b: 1e9, t: 1e12 };
    function suffixOf(word) {
      const w = String(word || '').toLowerCase();
      if (!w) return '';
      if (w === 'k' || w === 'thousand') return 'k';
      if (w === 'm' || w === 'mil' || w === 'mill' || w === 'million' || w === 'mm') return 'm';
      if (w === 'b' || w === 'bn' || w === 'bil' || w === 'bill' || w === 'billion') return 'b';
      if (w === 't' || w === 'tn' || w === 'tril' || w === 'trillion') return 't';
      return null;
    }
    function parseAmount(text, impliedSuffix) {
      const m = String(text).trim().match(/^(\d+(?:[.,]\d+)*)\s*([a-z]*)$/i);
      if (!m) return NaN;
      let digits = m[1];
      // "1,234,567" (thousands commas) vs "3,2" (decimal comma)
      if (/^\d{1,3}(,\d{3})+$/.test(digits)) digits = digits.replace(/,/g, '');
      else if (/^\d+,\d+$/.test(digits)) digits = digits.replace(',', '.');
      else digits = digits.replace(/,/g, '');
      const n = Number(digits);
      if (!Number.isFinite(n)) return NaN;
      let suf = suffixOf(m[2]);
      if (suf === null) return NaN;
      if (!suf && impliedSuffix) suf = impliedSuffix;
      return suf ? n * SUFFIX[suf] : n;
    }

    function parseStat(input) {
      if (input == null) return null;
      if (typeof input === 'number') return Number.isFinite(input) && input > 0 ? { value: input, low: input, high: input, uncertainty: 'medium', raw: String(input) } : null;
      const raw = String(input).trim();
      if (!raw) return null;
      let t = raw.toLowerCase().replace(/\$/g, '').replace(/\s+/g, ' ').trim();
      if (/^(n\/?a|none|unknown|\?+|-+|tbd|\u2014)$/.test(t)) return null;
      let uncertainty = 'medium';
      if (/\bspy\b|\bexact\b|\bconfirmed\b/.test(t)) uncertainty = 'low';
      if (/[~?]|\best\b|\bapprox|\babout\b|\bguess/.test(t)) uncertainty = 'high';
      t = t.replace(/\b(spy|exact|confirmed|est|estimate|approx|approximately|about|guess|bsp|tbs|total|stats?)\b[:.]?/g, ' ').replace(/[~?()]/g, ' ').replace(/\s+/g, ' ').trim();
      let open = null;
      if (/^(<|under|below|less than)\s*/.test(t)) { open = 'lt'; t = t.replace(/^(<|under|below|less than)\s*/, ''); }
      else if (/^(>|over|above|more than)\s*/.test(t)) { open = 'gt'; t = t.replace(/^(>|over|above|more than)\s*/, ''); }
      else if (/\+$/.test(t)) { open = 'gt'; t = t.replace(/\+$/, '').trim(); }
      const range = t.split(/\s*(?:-|\u2013|\bto\b)\s*/).filter(Boolean);
      if (range.length === 2) {
        const sufHi = (range[1].match(/[a-z]+$/i) || [''])[0];
        const imp = suffixOf(sufHi) || '';
        let a = parseAmount(range[0], imp);
        let b = parseAmount(range[1], '');
        if (!(a > 0) || !(b > 0)) return null;
        if (a > b) { const x = a; a = b; b = x; }
        const spread = b / a;
        return { value: (a + b) / 2, low: a, high: b, uncertainty: spread >= 2 ? 'high' : (uncertainty === 'high' ? 'high' : 'medium'), raw };
      }
      if (range.length !== 1) return null;
      const v = parseAmount(range[0], '');
      if (!(v > 0)) return null;
      if (open === 'lt') return { value: v * 0.75, low: v * 0.5, high: v, uncertainty: 'high', raw };
      if (open === 'gt') return { value: v * 1.25, low: v, high: v * 2, uncertainty: 'high', raw };
      // A single guess: widen by +-25% (medium) or +-50% (high); a spy reading by +-5%.
      const w = uncertainty === 'low' ? 0.05 : uncertainty === 'high' ? 0.5 : 0.25;
      return { value: v, low: v * (1 - w), high: v * (1 + w), uncertainty, raw };
    }

    function formatStat(n) {
      const v = Number(n);
      if (!Number.isFinite(v) || v <= 0) return '?';
      const units = [[1e12, 't'], [1e9, 'b'], [1e6, 'm'], [1e3, 'k']];
      for (const [d, u] of units) {
        if (v >= d) { const x = v / d; return (x >= 100 ? x.toFixed(0) : x >= 10 ? x.toFixed(1) : x.toFixed(2)).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '') + u; }
      }
      return String(Math.round(v));
    }

    // ---- Fair fight ----
    // Battle stat score = sqrt(str) + sqrt(def) + sqrt(spd) + sqrt(dex). From a total alone we assume
    // balanced stats (4 x sqrt(total/4) = 2 x sqrt(total)).
    function scoreFromStats(st) {
      if (!st) return NaN;
      const parts = ['strength', 'defense', 'speed', 'dexterity'].map((k) => Number(st[k]));
      if (parts.every((x) => Number.isFinite(x) && x >= 0) && parts.some((x) => x > 0)) return parts.reduce((a, x) => a + Math.sqrt(x), 0);
      return NaN;
    }
    function scoreFromTotal(total) {
      const t = Number(total);
      return Number.isFinite(t) && t > 0 ? 2 * Math.sqrt(t) : NaN;
    }
    // FF = 1 + (8/3) x (defender score / attacker score), limited to 1.00 - 3.00.
    // model 'total' uses totals in place of scores (the simplified version many sheets use).
    function fairFight(me, targetTotal, model) {
      const tt = Number(targetTotal);
      if (!me || !(tt > 0)) return NaN;
      let ratio;
      if (model === 'total') {
        if (!(me.total > 0)) return NaN;
        ratio = tt / me.total;
      } else {
        const ms = me.score > 0 ? me.score : scoreFromTotal(me.total);
        if (!(ms > 0)) return NaN;
        ratio = scoreFromTotal(tt) / ms;
      }
      const ff = 1 + (8 / 3) * ratio;
      return Math.round(Math.min(3, Math.max(1, ff)) * 100) / 100;
    }

    // ---- Win likelihood (heuristic, not Torn's fight engine) ----
    // p = 1 / (1 + (targetTotal / myTotal)^k). Equal stats -> 50%. Monotonic: a stronger target is
    // always a lower chance. k (steepness) is adjustable. Ignores weapons, armour, drugs, perks, etc.
    function winChance(myTotal, targetTotal, k) {
      const m = Number(myTotal); const t = Number(targetTotal);
      if (!(m > 0) || !(t > 0)) return NaN;
      const steep = Number.isFinite(Number(k)) && Number(k) > 0 ? Number(k) : DEFAULT_SETTINGS.steepness;
      return 1 / (1 + Math.pow(t / m, steep));
    }
    function winLabel(p) {
      if (!Number.isFinite(p)) return 'Win chance unknown';
      for (const [cut, label] of WIN_LABELS) if (p >= cut) return label;
      return WIN_LABELS[WIN_LABELS.length - 1][1];
    }

    function baseRespect(level) {
      const l = Number(level);
      return Number.isFinite(l) && l >= 1 && l <= 100 ? 1 + l / 200 : 1.25; // unknown level: mid-range guess
    }

    function isUnavailable(state) { return UNAVAILABLE_STATES.indexOf(String(state || '')) !== -1; }

    function normName(s) { return String(s || '').trim().toLowerCase(); }
    function assignedToMe(attackers, me) {
      if (!attackers || !me) return false;
      const parts = String(attackers).split(/\s*(?:[,;/&|+\n]|\band\b)\s*/i).map((x) => x.trim()).filter(Boolean);
      const myName = normName(me.name);
      const myId = me.id != null ? String(me.id) : '';
      return parts.some((p) => {
        const n = normName(p.replace(/\s*\[\d+\]\s*$/, ''));
        const id = (p.match(/\[?(\d{1,10})\]?$/) || [])[1];
        return (myName && n === myName) || (myId && id === myId) || /^(all|everyone|anyone)$/.test(n);
      });
    }

    // me = {total, score, id, name}; status = {state, description, until} | null
    function evaluateTarget(row, me, status, settings) {
      const s = settings || DEFAULT_SETTINGS;
      const stat = parseStat(row && row.bsp);
      const out = {
        row, stat, status: status || null,
        ff: NaN, ffLow: NaN, ffHigh: NaN, p: NaN, pLow: NaN, pHigh: NaN,
        winText: 'Win chance unknown', uncertainty: stat ? stat.uncertainty : 'unknown',
        color: 'gray', label: COLORS.gray.label, reason: '', value: 0,
        assigned: assignedToMe(row && row.attackers, me), unavailable: false
      };
      if (status && isUnavailable(status.state)) {
        out.unavailable = true;
        out.label = 'Unavailable';
        out.reason = (status.description || status.state) + (status.until ? '' : '');
      }
      if (!me || !(me.total > 0)) { out.reason = out.reason || 'Your battle stats are not set (Settings)'; return out; }
      if (!stat) { out.reason = out.reason || 'No stat estimate in the plan'; return out; }
      out.ff = fairFight(me, stat.value, s.ffModel);
      out.ffLow = fairFight(me, stat.low, s.ffModel);
      out.ffHigh = fairFight(me, stat.high, s.ffModel);
      out.p = winChance(me.total, stat.value, s.steepness);
      out.pLow = winChance(me.total, stat.high, s.steepness);   // stronger end of the guess
      out.pHigh = winChance(me.total, stat.low, s.steepness);
      const lo = winLabel(out.pLow); const hi = winLabel(out.pHigh);
      out.winText = lo === hi ? lo : hi + ' to ' + lo.replace(/ win$/, '').toLowerCase();
      out.value = (Number.isFinite(out.p) ? out.p : 0) * (Number.isFinite(out.ff) ? out.ff : 1) * baseRespect(row && row.level);
      if (out.unavailable) return out;   // grey, but keep the numbers for the tooltip
      let color;
      if (out.p < s.redWin) { color = 'red'; out.reason = 'Target likely stronger than you'; }
      else if (out.p < s.yellowWin) { color = 'orange'; out.reason = 'Could go either way'; }
      else if (out.ff >= s.greenFF && out.p >= s.greenWin) { color = 'green'; out.reason = 'High fair fight and a likely win'; }
      else { color = 'yellow'; out.reason = out.ff < s.greenFF ? 'Likely win but lower fair fight' : 'Decent, win chance moderate'; }
      if (color === 'green' && s.downgradeUncertain && stat.uncertainty === 'high' && out.pLow < s.greenWin) {
        color = 'yellow'; out.reason = 'Looks good, but the stat estimate is very rough';
      }
      out.color = color;
      out.label = COLORS[color].label;
      return out;
    }

    function priorityOf(row) { const n = Number(row && row.priority); return Number.isFinite(n) && n > 0 ? n : 1000; }

    // Sort: assigned to you (optional), then colour band, then value, then the plan's priority.
    const BAND = { green: 0, yellow: 1, orange: 2, red: 3, gray: 4 };
    function compareTargets(a, b, settings) {
      const s = settings || DEFAULT_SETTINGS;
      if (a.unavailable !== b.unavailable) return a.unavailable ? 1 : -1;
      if (s.prioritizeAssigned && a.assigned !== b.assigned) return a.assigned ? -1 : 1;
      if (BAND[a.color] !== BAND[b.color]) return BAND[a.color] - BAND[b.color];
      if (b.value !== a.value) return b.value - a.value;
      return priorityOf(a.row) - priorityOf(b.row);
    }

    function rankTargets(rows, me, statusById, settings) {
      const s = settings || DEFAULT_SETTINGS;
      const list = (rows || []).filter((r) => r && (r.playerId || r.name)).map((r) => evaluateTarget(r, me, statusById ? statusById[String(r.playerId)] : null, s));
      list.sort((a, b) => compareTargets(a, b, s));
      return list;
    }
    function confidentTarget(t, minimum) {
      return !!(t && t.row && Number.isSafeInteger(Number(t.row.playerId)) && Number(t.row.playerId)>0 &&
        t.stat && Number.isFinite(t.pLow) && t.pLow>=minimum && t.status && t.status.state==='Okay' && !t.unavailable);
    }
    function liveWarEligible(data,id,enemyId,at){
      const p=data&&(data.profile||data);
      if(!p||Number(p.id)!==Number(id)||Number(p.faction?.id)!==Number(enemyId)||p.status?.state!=='Okay')return false;
      if(Number(p.status.until)>at)return false;
      return true;
    }
    function rotateWarTargets(list,recent,currentId,at){
      const used=new Set((recent||[]).filter(x=>Number.isFinite(x.at)&&at-x.at>=0&&at-x.at<180000).map(x=>Number(x.id)));
      const candidates=list.filter(t=>Number(t.row.playerId)!==Number(currentId));
      return candidates.filter(t=>!used.has(Number(t.row.playerId))).concat(candidates.filter(t=>used.has(Number(t.row.playerId))));
    }
    function modeTargets(ranked,mode,settings){
      const cfg=settings||DEFAULT_SETTINGS;
      const limits={war:[Math.max(.8,cfg.greenWin),1],fair:[Math.max(.7,cfg.greenWin),cfg.greenFF],safe:[.95,1],balanced:[.85,2],respect:[.70,3],training:[cfg.greenWin,cfg.greenFF]};
      const [win,ff]=limits[mode]||limits.war;
      const out=ranked.filter(t=>confidentTarget(t,win)&&Number.isFinite(t.ffLow)&&t.ffLow>=ff);
      if(mode==='fair'||mode==='respect')out.sort((a,b)=>b.ffLow-a.ffLow||b.pLow-a.pLow||b.value-a.value);
      return out;
    }
    // A fresh official roster is the availability source. Preferences never eliminate the last available opponent.
    function availableWarTargets(planRows,statuses,me,mode,settings,recent,reserved,currentId,at){
      const rowsById=new Map((planRows||[]).filter(r=>Number.isSafeInteger(Number(r.playerId))&&Number(r.playerId)>0).map(r=>[Number(r.playerId),r]));
      const atSec=Math.floor(at/1000);
      const rows=Object.entries(statuses||{}).filter(([id,st])=>Number.isSafeInteger(Number(id))&&Number(id)>0&&st?.state==='Okay'&&!(Number(st.until)>atSec)).map(([id,st])=>rowsById.get(Number(id))||{playerId:Number(id),name:st.name||'',level:st.level,bsp:''});
      const ranked=rankTargets(rows,me,statuses,settings);
      const preferred=new Set(modeTargets(ranked,mode,settings).map(t=>Number(t.row.playerId)));
      const used=new Set((recent||[]).filter(x=>x&&Number.isFinite(x.at)&&at-x.at>=0&&at-x.at<180000).map(x=>Number(x.id)));
      const claims=new Set((reserved||[]).map(Number));
      const rank=t=>{const id=Number(t.row.playerId);return (id===Number(currentId)?100:0)+(claims.has(id)?20:0)+(preferred.has(id)?0:t.stat?5:10)+(used.has(id)?2:0);};
      return ranked.sort((a,b)=>rank(a)-rank(b)||((Number.isFinite(b.pLow)?b.pLow:-1)-(Number.isFinite(a.pLow)?a.pLow:-1))).map(t=>({target:t,preferred:preferred.has(Number(t.row.playerId)),reserved:claims.has(Number(t.row.playerId)),inPlan:rowsById.has(Number(t.row.playerId))}));
    }
    function selectFairFight(ranked, settings) {
      const cfg=settings||DEFAULT_SETTINGS;
      return (ranked||[]).filter(t=>confidentTarget(t,Math.max(0.70,cfg.greenWin)) &&
        Number.isFinite(t.ffLow) && t.ffLow>=cfg.greenFF)
        .sort((a,b)=>b.ffLow-a.ffLow || b.pLow-a.pLow || b.value-a.value)[0] || null;
    }
    function chainEligible(profile, id, enemyId, now) {
      const p=profile && (profile.profile || profile);
      if(!p || !p.status || p.status.state!=='Okay' || !p.last_action || !Object.prototype.hasOwnProperty.call(p,'faction'))return false;
      const faction=p.faction===null?0:Number(p.faction && p.faction.id),last=Number(p.last_action.timestamp);
      return Number(p.id)===Number(id) && Number.isSafeInteger(faction) && faction>=0 && faction!==FACTION_ID &&
        faction!==Number(enemyId) && Number.isFinite(last) && last>0 && now-last>365*86400;
    }
    function topTargets(ranked, settings) {
      const s = settings || DEFAULT_SETTINGS;
      const kept = ranked.filter((t) => !(s.excludeUnavailable && t.unavailable) && t.color !== 'gray');
      return { top: kept.slice(0, s.topN), excluded: ranked.filter((t) => t.unavailable).length, unknown: ranked.filter((t) => !t.unavailable && t.color === 'gray').length };
    }

    // ---- My stats ----
    function myStatsFromApi(json) {
      const b = json && json.battlestats;
      if (!b) return null;
      const val = (k) => Number(b[k] && typeof b[k] === 'object' ? b[k].value : b[k]);
      const st = { strength: val('strength'), defense: val('defense'), speed: val('speed'), dexterity: val('dexterity') };
      let total = Number(b.total);
      const sum = st.strength + st.defense + st.speed + st.dexterity;
      if (!(total > 0) && sum > 0) total = sum;
      if (!(total > 0)) return null;
      const score = scoreFromStats(st);
      return { total, score: score > 0 ? score : scoreFromTotal(total), source: 'api' };
    }
    function myStatsFromManual(text) {
      const p = parseStat(text);
      return p ? { total: p.value, score: scoreFromTotal(p.value), source: 'manual' } : null;
    }

    // ---- Plan data ----
    function cleanText(v, max) { return String(v == null ? '' : v).replace(/<[^>]*>/g, ' ').replace(/[\u0000-\u001F\u007F<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max); }
    function wholeOrNull(v, min, max) { const t = String(v == null ? '' : v).trim(); if (!/^\d+$/.test(t)) return null; const n = Number(t); return n >= min && n <= max ? n : null; }
    function cleanRow(r) {
      return {
        playerId: wholeOrNull(r.playerId, 1, 999999999), name: cleanText(r.name, 40), level: wholeOrNull(r.level, 1, 100),
        bsp: cleanText(r.bsp, 40), attackers: cleanText(r.attackers, 200), priority: wholeOrNull(r.priority, 1, 999),
        notes: cleanText(r.notes, 500), phase: cleanText(r.phase, 80)
      };
    }
    function normalizeSitePlan(json) {
      if (!json || typeof json !== 'object' || !Array.isArray(json.rows)) return { ok: false, rows: [], reason: (json && json.error) || 'HQ returned no plan' };
      const rows = json.rows.slice(0, 2000).map(cleanRow).filter((r) => r.playerId || r.name);
      return { ok: true, rows, updated: Number(json.updated) || null, source: 'site' };
    }

    // Same column names the HQ War plan import understands (CSV template headers + synonyms).
    const SYNONYMS = {
      playerId: ['id', 'player id', 'torn id', 'user id', 'target id', 'userid', 'player_id', 'torn player id'],
      name: ['name', 'target', 'target name', 'player', 'player name', 'username'],
      level: ['level', 'lvl', 'lv'],
      bsp: ['bsp', 'stats', 'stat estimate', 'battle stats', 'estimate', 'total stats', 'bs'],
      attackers: ['attacker', 'attackers', 'assigned', 'assigned to', 'assigned attackers', 'hitters', 'hitter', 'team'],
      priority: ['priority', 'order', 'rank', 'prio'],
      notes: ['notes', 'note', 'comment', 'comments'],
      phase: ['phase', 'time', 'time phase', 'wave', 'timing', 'when', 'slot', 'window']
    };
    const FIELD_ORDER = ['playerId', 'name', 'level', 'bsp', 'attackers', 'priority', 'notes', 'phase'];
    function normHeader(v) { return String(v == null ? '' : v).toLowerCase().replace(/[_./#|-]+/g, ' ').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim(); }
    function headerMatches(h, field) {
      const x = normHeader(h);
      if (!x) return false;
      return SYNONYMS[field].some((syn) => { const n = normHeader(syn); return x === n || (n.length >= 3 && (' ' + x + ' ').indexOf(' ' + n + ' ') !== -1); });
    }
    function mapHeader(row) {
      const used = new Set(); const map = {}; let score = 0;
      for (const f of FIELD_ORDER) {
        const idx = row.findIndex((c, i) => !used.has(i) && headerMatches(c, f));
        map[f] = idx;
        if (idx >= 0) { used.add(idx); score++; }
      }
      return { map, score };
    }
    function parseCsv(text) {
      const s = String(text == null ? '' : text).replace(/^\uFEFF/, '');
      if (!s.trim()) return [];
      const sample = s.slice(0, 8000);
      const count = (ch) => sample.split(ch).length - 1;
      const delim = count(';') > count(',') && count(';') >= count('\t') ? ';' : count('\t') > count(',') ? '\t' : ',';
      const rows = []; let row = []; let cell = ''; let q = false;
      for (let i = 0; i < s.length; i++) {
        const c = s[i];
        if (q) {
          if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; }
          else cell += c;
        } else if (c === '"') q = true;
        else if (c === delim) { row.push(cell); cell = ''; }
        else if (c === '\n' || c === '\r') {
          if (c === '\r' && s[i + 1] === '\n') i++;
          row.push(cell); rows.push(row); row = []; cell = '';
        } else cell += c;
      }
      if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
      return rows.filter((r) => r.some((c) => String(c).trim()));
    }
    function parsePlanCsv(text) {
      const grid = parseCsv(text);
      if (!grid.length) return { ok: false, rows: [], reason: 'The CSV is empty' };
      let best = -1; let bestMap = null; let bestScore = 0;
      for (let i = 0; i < Math.min(grid.length, 20); i++) {
        const m = mapHeader(grid[i]);
        if (m.score > bestScore) { best = i; bestMap = m.map; bestScore = m.score; }
      }
      if (best < 0 || (bestMap.playerId < 0 && bestMap.name < 0)) return { ok: false, rows: [], reason: 'No header row with a Target name or Torn player ID column' };
      const rows = grid.slice(best + 1, best + 1 + 2000).map((r) => {
        const raw = {};
        for (const f of FIELD_ORDER) raw[f] = bestMap[f] >= 0 ? r[bestMap[f]] : '';
        return cleanRow(raw);
      }).filter((r) => r.playerId || r.name);
      return rows.length ? { ok: true, rows, source: 'local', columns: bestMap } : { ok: false, rows: [], reason: 'No target rows found under the header' };
    }

    // ---- Torn API helpers ----
    function evaluateFaction(json) {
      if (!json || typeof json !== 'object') return { ok: false, reason: 'No response from Torn API' };
      if (json.error) return { ok: false, reason: 'Torn API error ' + (json.error.code != null ? json.error.code : '') };
      const f = json.faction;
      if (!f || typeof f !== 'object') return { ok: false, reason: 'You are not in a faction' };
      if (Number(f.id) !== FACTION_ID) return { ok: false, reason: 'Grassy Knoll members only' };
      return { ok: true, reason: 'Verified Grassy Knoll member' };
    }
    function enemyFromWars(json, now) {
      const r = json && json.wars && json.wars.ranked;
      if (!r || !Array.isArray(r.factions)) return null;
      const t = Math.floor((now || Date.now()) / 1000);
      if (r.end && Number(r.end) > 0 && Number(r.end) < t) return null;
      const other = r.factions.find((f) => Number(f.id) !== FACTION_ID);
      return other ? { id: Number(other.id), name: String(other.name || ''), warId: Number(r.war_id) || null, start: Number(r.start) || null } : null;
    }
    function statusMapFromMembers(json) {
      const out = {};
      let list = json && json.members;
      if (list && !Array.isArray(list) && typeof list === 'object') list = Object.keys(list).map((id) => Object.assign({ id: Number(id) }, list[id]));
      if (!Array.isArray(list)) return out;
      for (const m of list) {
        if (!m || m.id == null) continue;
        const st = m.status || {};
        out[String(m.id)] = { state: String(st.state || ''), description: String(st.description || ''), until: Number(st.until) || null, lastAction: m.last_action ? String(m.last_action.status || '') : '', name: String(m.name || ''), level: Number(m.level) || null };
      }
      return out;
    }
    function keyTag(key) {
      let h = 0x811c9dc5; const s = String(key || '');
      for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
      return (h >>> 0).toString(16).slice(0, 6);
    }
    function membershipCacheValid(cache, now, tag) {
      return !!(cache && cache.ok === true && cache.tag === tag && Number.isFinite(cache.checkedAt) && now - cache.checkedAt >= 0 && now - cache.checkedAt < MEMBERSHIP_TTL_MS);
    }
    function shouldDropKey(code) { return DROP_KEY_CODES.indexOf(Number(code)) !== -1; }
    function noAccess(code) { return NO_ACCESS_CODES.indexOf(Number(code)) !== -1; }
    function allowApiCall(history, now, limit, windowMs) {
      const cap = limit == null ? API_LIMIT : limit; const win = windowMs == null ? API_WINDOW_MS : windowMs;
      const recent = (history || []).filter((t) => now - t >= 0 && now - t < win);
      if (recent.length >= cap) { const retryAfter = win - (now - recent[0]); return { ok: false, retryAfter: retryAfter > 0 ? retryAfter : win, history: recent }; }
      return { ok: true, history: recent.concat(now) };
    }
    function cacheFresh(entry, now, ttl) { return !!(entry && Number.isFinite(entry.at) && now - entry.at >= 0 && now - entry.at < ttl); }
    // Allow-list of API paths. Anything else is refused before a request is built.
    function allowedApiPath(path) {
      return path === 'user/faction' || path === 'user/basic' || path === 'user/battlestats' || path === 'faction/wars' || /^user\/\d{1,10}\/profile$/.test(path) || /^faction\/\d{1,10}\/members$/.test(path);
    }
    // Any href containing XID=<digits> (absolute, relative, with or without /profiles.php).
    function xidFromHref(href) {
      const m = String(href || '').match(/[?&#/]XID=(\d{1,10})/i);
      return m ? m[1] : null;
    }
    // Opponent faction id from a factions.php?step=profile&ID=<id> address.
    function enemyIdFromSearch(search) {
      if (!/step=profile/i.test(String(search || ''))) return null;
      const m = String(search).match(/[?&]ID=(\d{1,10})/);
      return m && Number(m[1]) !== FACTION_ID ? Number(m[1]) : null;
    }
    // Name key for the fallback match: lower case, no "[123]" id suffix, single spaces.
    function nameKey(s) {
      return String(s == null ? '' : s).replace(/\s*\[\d+\]\s*$/, '').replace(/\s+/g, ' ').trim().toLowerCase();
    }
    // One-line status shown next to the GK War button and in Settings.
    // info: {hasKey, member, statusText, planRows, planNote, meOk, kind, found, matched, inPlan}
    function badgeText(t, compact) {
      if (t && t.unavailable) return '\u23F8 n/a';
      const c = COLORS[(t && t.color) || 'gray'] || COLORS.gray;
      const ff = Number.isFinite(t && t.ff) ? t.ff.toFixed(1) : 'n/a';
      if (compact !== false) return c.icon + ' ' + ff;
      return c.icon + ' ' + c.label + ' ' + ff + (t && t.assigned ? ' yours' : '');
    }
    function diagLine(i) {
      if (!i.hasKey) return 'no API key (open Settings)';
      if (!i.member) return i.statusText || 'not verified as faction 14821';
      if (i.planRows == null) return i.planNote || 'no plan loaded';
      const head = 'plan ' + i.planRows;
      const tail = i.meOk ? '' : ' | my stats unknown';
      if (i.kind === 'profile' || i.kind === 'attack') return head + ' | ' + (i.inPlan ? 'this player is in the plan' : 'this player is not in the plan') + tail;
      if (!i.found) {
        if (i.factionProfile && i.membersListMissing) return head + ' | open the Members list on this page' + tail;
        if (i.factionProfile || typeof i.links === 'number') return head + ' | links ' + (i.links || 0) + ' | rows 0' + tail;
        return head + ' | no enemy rows found on this page yet' + tail;
      }
      if (!i.matched) return head + ' | rows ' + i.found + ' | marked 0 (no IDs or names match the plan)' + tail;
      return head + ' | rows ' + i.found + ' | marked ' + i.matched + tail;
    }
    // Privacy-safe path for the page scan: path plus only step and ID.
    function safeScanPath(pathname, search) {
      const keep = [];
      String(search || '').replace(/^\?/, '').split('&').forEach((p) => {
        if (!p) return;
        const k = p.split('=')[0];
        if (k === 'step' || k === 'ID') keep.push(p);
      });
      return String(pathname || '') + (keep.length ? '?' + keep.join('&') : '');
    }
    function formatPageScan(info) {
      const lines = [
        'GK War Targets ' + (info.version || VERSION),
        'url: ' + (info.path || '/'),
        'hash: ' + (info.hash || '(none)'),
        'anchors: ' + info.anchors,
        'xidAnchors: ' + info.xidAnchors,
        'uniqueIds: ' + info.uniqueIds,
        'planRows: ' + (info.planRows == null ? 'none' : info.planRows),
        'matched: ' + info.matched,
        'samples:'
      ];
      (info.samples || []).forEach((s, i) => {
        lines.push((i + 1) + '. ' + s.html);
        if (s.ancestors) lines.push('   ' + s.ancestors);
      });
      return lines.join('\n');
    }
    function tooltip(t) {
      const parts = [COLORS[t.color].label + (t.unavailable ? ' (unavailable)' : '') + ': ' + (t.reason || '')];
      if (Number.isFinite(t.ff)) parts.push('Fair fight ~' + t.ff.toFixed(2) + (t.ffLow !== t.ffHigh ? ' (' + t.ffLow.toFixed(2) + '-' + t.ffHigh.toFixed(2) + ')' : ''));
      parts.push(t.winText + (Number.isFinite(t.p) ? ' (~' + Math.round(t.p * 100) + '%, heuristic)' : ''));
      if (t.stat) parts.push('Plan estimate ' + t.stat.raw + ' = ' + formatStat(t.stat.value) + ', uncertainty ' + t.uncertainty);
      if (t.row.level) parts.push('Level ' + t.row.level);
      if (t.row.priority) parts.push('Plan priority ' + t.row.priority);
      if (t.row.phase) parts.push('When: ' + t.row.phase);
      if (t.row.attackers) parts.push('Assigned: ' + t.row.attackers + (t.assigned ? ' (you)' : ''));
      if (t.row.notes) parts.push('Notes: ' + t.row.notes);
      if (t.status && t.status.description) parts.push('Status: ' + t.status.description);
      parts.push('Estimates only. Not a guarantee.');
      return parts.join('\n');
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
      FACTION_ID, VERSION, HQ_ORIGIN, HQ_PLAN_PATH, API_LIMIT, API_WINDOW_MS, DROP_KEY_CODES, NO_ACCESS_CODES,
      MEMBERSHIP_TTL_MS, BASIC_TTL_MS, STATS_TTL_MS, WARS_TTL_MS, PLAN_TTL_MS, PLAN_RETRY_MS, NO_ACCESS_RETRY_MS, DEFAULT_SETTINGS, COLORS,
      mergeSettings, parseStat, formatStat, scoreFromStats, scoreFromTotal, fairFight, winChance, winLabel, baseRespect,
      isUnavailable, assignedToMe, evaluateTarget, compareTargets, rankTargets, topTargets, myStatsFromApi, myStatsFromManual,
      confidentTarget, modeTargets, availableWarTargets, selectFairFight, liveWarEligible, rotateWarTargets, chainEligible, normalizeSitePlan, parseCsv, parsePlanCsv, evaluateFaction, enemyFromWars, statusMapFromMembers, keyTag,
      membershipCacheValid, shouldDropKey, noAccess, allowApiCall, cacheFresh, allowedApiPath, xidFromHref, enemyIdFromSearch, nameKey, badgeText, diagLine, safeScanPath, formatPageScan, tooltip,
      BUG_REPORT_XID, BUG_REPORT_MAIL_URL, BUG_REPORT_RING_MAX, BUG_REPORT_STASH_MS,
      BUG_REPORT_DISCORD_URL, BUG_REPORT_DISCORD_HOST,
      redactBugText, redactBugUrl, createBugRing, formatBugReport, isFreshBugStash, isBugMailCompose,
      applyBugWhatHappened, buildBugReportPayload, interpretBugReportResponse, sendBugReport
    };
  })();

  // Node test hook (never true inside a userscript manager).
  if (typeof module !== 'undefined' && module.exports) { module.exports = Core; return; }
  if (typeof window === 'undefined') return;

  // =====================================================================
  // BROWSER PART
  // =====================================================================
  const TAG = '[GK War]';
  // Tampermonkey / Violentmonkey: GM_* APIs. Torn PDA: uses GM_* if its userscript shims provide them,
  // otherwise falls back to localStorage (storage) and PDA_httpGet (network, GET only).
  const hasGM = typeof GM_getValue === 'function' && typeof GM_setValue === 'function';
  const gmXhr = (typeof GM_xmlhttpRequest === 'function') ? GM_xmlhttpRequest : (typeof GM !== 'undefined' && (GM.xmlHttpRequest || GM.xmlhttpRequest)) || null;
  const pdaGet = (typeof PDA_httpGet === 'function') ? PDA_httpGet : null;
  // Torn PDA replaces this placeholder with the user's PDA key. Used only if the user ticks "Use my Torn PDA key".
  const PDA_KEY = '###PDA-APIKEY###';
  const pdaKeyAvailable = /^[A-Za-z0-9]{16}$/.test(PDA_KEY);
  const networkAvailable = !!(gmXhr || pdaGet);
  const LS = 'gkw:';
  let sessionKey = ''; // PDA fallback: never persist API credentials in ordinary page storage
  if (!hasGM) { try { window.localStorage.removeItem(LS+'gkw_api_key'); } catch {} }
  const store = {
    get: (k, d) => {
      try {
        if (!hasGM && k === 'gkw_api_key') return sessionKey || d;
        if (hasGM) { const v = GM_getValue(k); return v === undefined ? d : v; }
        const raw = window.localStorage.getItem(LS + k); return raw == null ? d : JSON.parse(raw);
      } catch (e) { return d; }
    },
    set: (k, v) => { try { if (!hasGM && k === 'gkw_api_key') { sessionKey = v; return; } if (hasGM) GM_setValue(k, v); else window.localStorage.setItem(LS + k, JSON.stringify(v)); } catch (e) { /* ignore */ } },
    del: (k) => { try { if (!hasGM && k === 'gkw_api_key') sessionKey = ''; if (hasGM) { if (typeof GM_deleteValue === 'function') GM_deleteValue(k); else GM_setValue(k, undefined); } else window.localStorage.removeItem(LS + k); } catch (e) { /* ignore */ } }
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
    id: 'gk-war',
    name: 'Grassy Knoll War Targets',
    version: Core.VERSION,
    stashKey: 'gkw_bug_report',
    secrets: function () { return [currentKey(), PDA_KEY]; },
    keyConfigured: function () { return !!currentKey(); },
    player: function () {
      const me = state && state.me;
      if (!me) return '';
      const name = me.name ? String(me.name) : '';
      const id = me.id != null && me.id !== '' ? String(me.id) : '';
      if (name && id) return name + ' [' + id + ']';
      return name || id;
    },
    state: function () {
      const s = state.settings || {};
      return {
        member: !!state.member,
        enabled: !!s.enabled,
        plan_source: s.planSource || '',
        war_mode: s.warMode || '',
        plan_rows: state.plan && Array.isArray(state.plan.rows) ? state.plan.rows.length : 0,
        ranked: Array.isArray(state.ranked) ? state.ranked.length : 0,
        found: state.diag && state.diag.found,
        matched: state.diag && state.diag.matched,
      };
    },
    readStash: function () { return store.get('gkw_bug_report', null); },
    writeStash: function (stash) { store.set('gkw_bug_report', stash); },
    clearStash: function () { store.del('gkw_bug_report'); },
  });

  function currentKey() {
    const saved = store.get('gkw_api_key', '');
    if (saved) return saved;
    return (state.settings.usePdaKey && pdaKeyAvailable) ? PDA_KEY : '';
  }
  // One GET helper for both managers. Never sends cookies (anonymous) where the manager supports it.
  function httpGet(url, headers, timeout, body) {
    if (!networkAvailable) return Promise.reject(new Error('Userscript network permission unavailable'));
    if (gmXhr) {
      return new Promise((resolve, reject) => {
        gmXhr({ method: body===undefined?'GET':'POST', url, timeout, anonymous: true, headers, ...(body===undefined?{}:{data:body}),
          onload: (res) => resolve({ status: res.status, text: res.responseText || '' }),
          onerror: () => reject(new Error('Network error')),
          ontimeout: () => reject(new Error('Timed out')) });
      });
    }
    if(body!==undefined)return Promise.reject(new Error('Publishing requires a manager with GM_xmlhttpRequest'));
    return Promise.resolve(pdaGet(url, headers)).then((res) => ({ status: Number(res && res.status) || 0, text: String((res && (res.responseText != null ? res.responseText : res.body)) || '') }));
  }

  const state = {
    settings: Core.mergeSettings(store.get('gkw_settings', null)),
    member: false,
    statusText: 'Not checked yet',
    me: null,              // {id, name, total, score, source}
    statsNote: '',
    plan: null,            // {rows, updated, source}
    planNote: '',
    enemy: null,
    statusById: {},
    ranked: [],
    byId: {},
    byName: {},
    diag: { found: 0, matched: 0, inPlan: false },
    apiHistory: [],
    backoffUntil: 0,
    cache: {},
    inflight: {}
  };

  function isActivelyViewing() { return typeof document !== 'undefined' && !!document && document.visibilityState === 'visible'; }

  function dropStoredKey(reason) {
    store.del('gkw_api_key');
    store.del('gkw_member');
    if (state.settings.usePdaKey) { state.settings = Core.mergeSettings(Object.assign({}, state.settings, { usePdaKey: false })); store.set('gkw_settings', state.settings); }
    state.member = false;
    state.statusText = reason || 'API key removed';
    clearDecorations();
  }

  function apiError(msg, code) { const e = new Error(msg); e.code = code; return e; }

  // ---- api.torn.com: GET only, allow-listed paths, key in header, never logged ----
  function apiGet(path, fresh=false) {
    const key = currentKey();
    if (!key) return Promise.reject(new Error('No API key set'));
    if (!Core.allowedApiPath(path)) return Promise.reject(new Error('Blocked path'));
    if (!isActivelyViewing()) return Promise.reject(new Error('Tab not visible'));
    const now = Date.now();
    if (now < state.backoffUntil) return Promise.reject(new Error('Backing off after a rate-limit error'));
    const gate = Core.allowApiCall(state.apiHistory, now);
    state.apiHistory = gate.history;
    if (!gate.ok) return Promise.reject(new Error('Local rate limit (max ' + Core.API_LIMIT + '/min)'));
    const url = 'https://api.torn.com/v2/' + path + '?comment=GKWarTargets'+(fresh?'&timestamp='+Math.floor(Date.now()/1000):'');
    if (new URL(url).hostname !== 'api.torn.com') return Promise.reject(new Error('Blocked host'));
    return httpGet(url, { Accept: 'application/json', Authorization: 'ApiKey ' + key }, 15000).then((res) => {
      if(key!==currentKey())throw Error('Key changed');
      let json;
      try { json = JSON.parse(res.text || '{}'); } catch (e) { throw new Error('Bad API response'); }
      try {
        bugReporter.recordRequest({
          path: path,
          status: res && res.status,
          code: json && json.error ? json.error.code : '',
          message: json && json.error ? (json.error.error || '') : '',
        });
      } catch (e) { /* ignore */ }
      if (json && json.error) {
        const code = Number(json.error.code);
        if (Core.shouldDropKey(code)) dropStoredKey('Torn rejected the API key (error ' + code + '). It was removed. Enter a new key in Settings.');
        if (code === 5) state.backoffUntil = Date.now() + 60000;
        throw apiError('Torn API error ' + code, code);
      }
      return json;
    }, (err) => {
      try { bugReporter.recordRequest({ path: path, status: 0, message: err && err.message ? err.message : 'network' }); } catch (e) { /* ignore */ }
      throw err;
    });
  }

  async function cachedGet(name, path, ttl, force) {
    const now = Date.now();
    const hit = state.cache[name];
    if (!force && hit && Core.cacheFresh(hit, now, hit.err ? Math.max(ttl, Core.NO_ACCESS_RETRY_MS) : ttl)) {
      if (hit.err) throw apiError(hit.err, hit.code);
      return hit.data;
    }
    if (state.inflight[name]) return state.inflight[name];
    const originalKey=currentKey();const p = apiGet(path).then((data) => { if(originalKey!==currentKey())throw Error('Key changed');state.cache[name] = { at: Date.now(), data }; return data; }, (e) => {
      if (originalKey===currentKey()&&Core.noAccess(e.code)) state.cache[name] = { at: Date.now(), err: e.message, code: e.code };
      throw e;
    }).finally(() => { if(state.inflight[name]===p)delete state.inflight[name]; });
    state.inflight[name] = p;
    return p;
  }

  async function verifyMembership(force) {
    const key = currentKey();
    if (!key) { state.member = false; state.statusText = 'Enter your Torn API key in Settings'; return false; }
    const tag = Core.keyTag(key);
    const cache = store.get('gkw_member', null);
    if (!force && Core.membershipCacheValid(cache, Date.now(), tag)) { state.member = true; state.statusText = 'Verified Grassy Knoll member'; return true; }
    try {
      const res = Core.evaluateFaction(await cachedGet('membership-live','user/faction',60000,force));
      if(key!==currentKey())return false;
      state.member = res.ok; state.statusText = res.reason;
      if (res.ok) store.set('gkw_member', { ok: true, tag, checkedAt: Date.now() }); else store.del('gkw_member');
    } catch (e) {
      state.member = false;
      if (!currentKey()) return false;
      state.statusText = 'Could not verify membership: ' + e.message;
      store.del('gkw_member');
    }
    return state.member;
  }

  // ---- Grassy Knoll HQ: read-only GET of the shared war plan ----
  function hqGetPlan() {
    const key = currentKey();
    if (!key) return Promise.reject(new Error('No API key set'));
    if (!isActivelyViewing()) return Promise.reject(new Error('Tab not visible'));
    const url = Core.HQ_ORIGIN + Core.HQ_PLAN_PATH;
    if (new URL(url).origin !== Core.HQ_ORIGIN) return Promise.reject(new Error('Blocked host'));
    return httpGet(url, { Accept: 'application/json', Authorization: 'ApiKey ' + key }, 20000).then((res) => {
      let json = null;
      try { json = JSON.parse(res.text || '{}'); } catch (e) { throw new Error('HQ returned something unexpected (HTTP ' + res.status + ')'); }
      if (res.status !== 200) throw new Error((json && json.error) || ('HQ HTTP ' + res.status));
      return json;
    }, () => { throw new Error('Could not reach Grassy Knoll HQ'); });
  }

  async function sharedChainPool(rows){
    const key=currentKey();if(!key||!isActivelyViewing())throw Error('Enter your key and keep Torn visible.');
    const posting=rows!==undefined;
    const res=await httpGet(Core.HQ_ORIGIN+'/api/script/chain-pool',{Accept:'application/json',Authorization:'ApiKey '+key,...(posting?{'Content-Type':'application/json'}:{})},12000,posting?JSON.stringify({rows}):undefined);
    if(key!==currentKey())throw Error('Key changed');
    let data;try{data=JSON.parse(res.text);}catch{throw Error('HQ chain pool unavailable');}
    if(res.status!==200)throw Error(data.error||'HQ chain pool unavailable');
    return data;
  }
  async function loadPlan(force) {
    const s = state.settings;
    const local = store.get('gkw_local_plan', null);
    const useLocal = () => {
      if (local && Array.isArray(local.rows) && local.rows.length) {
        state.plan = { rows: local.rows, updated: local.savedAt ? Math.floor(local.savedAt / 1000) : null, source: 'local' };
        return true;
      }
      return false;
    };
    if (s.planSource === 'local') {
      if (!useLocal()) { state.plan = null; state.planNote = 'No CSV imported yet (Settings > Import CSV).'; }
      else state.planNote = 'Using your imported CSV.';
      return;
    }
    const hit = state.cache.plan;
    if (!force && hit && Core.cacheFresh(hit, Date.now(), hit.failed ? Core.PLAN_RETRY_MS : Core.PLAN_TTL_MS)) return;
    if (state.inflight.plan) return state.inflight.plan;
    state.inflight.plan = hqGetPlan().then((json) => {
      const plan = Core.normalizeSitePlan(json);
      if (!plan.ok) throw new Error(plan.reason);
      state.plan = plan; state.planNote = 'War plan from Grassy Knoll HQ.';
      state.cache.plan = { at: Date.now() };
    }).catch((e) => {
      state.cache.plan = { at: Date.now(), failed: true }; // retry after one minute
      state.planNote = 'HQ plan unavailable: ' + e.message + (useLocal() ? ' Showing your imported CSV instead.' : '');
      if (!state.plan || state.plan.source !== 'local') { if (!useLocal()) state.plan = null; }
    }).finally(() => { delete state.inflight.plan; });
    return state.inflight.plan;
  }

  async function loadMe(force) {
    const s = state.settings;
    const manual = Core.myStatsFromManual(s.manualTotal);
    const statsRequest = s.preferManual&&manual ? null : cachedGet('stats','user/battlestats',Core.STATS_TTL_MS,force).then(data=>({data}),error=>({error}));
    try {
      const basic = await cachedGet('basic', 'user/basic', Core.BASIC_TTL_MS, force);
      const p = basic && basic.profile;
      if (p) state.me = Object.assign({}, state.me || {}, { id: Number(p.id), name: String(p.name || '') });
    } catch (e) { /* name is only used for "assigned to you" */ }
    if (s.preferManual && manual) { state.me = Object.assign({}, state.me || {}, manual); state.statsNote = 'Using the total stats you entered.'; return; }
    try {
      const response=await statsRequest;if(response.error)throw response.error;
      const st = Core.myStatsFromApi(response.data);
      if (st) { state.me = Object.assign({}, state.me || {}, st); state.statsNote = 'Battle stats read from the Torn API.'; return; }
      throw new Error('No battle stats in the response');
    } catch (e) {
      if (manual) { state.me = Object.assign({}, state.me || {}, manual); state.statsNote = 'Your key cannot read battle stats (' + e.message + '). Using the total you entered.'; }
      else { if (state.me) { delete state.me.total; delete state.me.score; } state.statsNote = 'Your key cannot read battle stats (' + e.message + '). Use a Limited Access key, or enter your total stats in Settings.'; }
    }
  }

  async function loadEnemyStatus(force) {
    state.enemy = null;
    const urlId = Core.enemyIdFromSearch(location.search);
    if (urlId) state.enemy = { id: urlId, name: '', warId: null, start: null };   // opponent profile page: use its ID
    else {
      try {
        const wars = await cachedGet('wars', 'faction/wars', Core.WARS_TTL_MS, force);
        state.enemy = Core.enemyFromWars(wars, Date.now());
      } catch (e) { state.enemy = null; }
    }
    if (!state.enemy) { state.statusById = {}; return; }   // no war yet: plan rows still highlight, just without status
    try {
      const members = await cachedGet('enemy:' + state.enemy.id, 'faction/' + state.enemy.id + '/members', state.settings.statusRefreshSec * 1000, force);
      state.statusById = Core.statusMapFromMembers(members);
    } catch (e) { /* keep the last statuses we had */ }
  }

  function recompute() {
    const rows = state.plan ? state.plan.rows : [];
    state.ranked = Core.rankTargets(rows, state.me, state.statusById, state.settings);
    state.byId = {};
    state.byName = Object.create(null);
    for (const t of state.ranked) {
      if (t.row.playerId) state.byId[String(t.row.playerId)] = t;
      const k = Core.nameKey(t.row.name);
      if (k) state.byName[k] = Object.prototype.hasOwnProperty.call(state.byName,k) ? null : t;
    }
  }

  async function refresh(force) {
    if (!isActivelyViewing() || !state.member || !state.settings.enabled) return;
    await Promise.all([loadPlan(force), loadMe(force)]);
    await loadEnemyStatus(force);
    recompute();
    updateChip();
    schedule();
    if(force) [1500, 4000].forEach((ms) => setTimeout(schedule, ms));   // late-loading lists (faction profile members can be slow)
  }

  // ---- Page decoration (only what is already on the page you are viewing) ----
  const OURS = '.gkw-badge, .gkw-tint, .gkw-pop, #gkw-settings, .gkw-banner, #gkw-btn, #gkw-chip, #gkw-quick';
  const SKIP_PAGE = '#chatRoot, [class*="chat-box"], #sidebarroot, #sidebar, header, footer';
  function contentRoot() { return document.querySelector('#mainContainer .content-wrapper') || document.querySelector('.content-wrapper') || document.querySelector('#mainContainer') || document.body; }
  const REF_SEL = 'a[href*="XID="], a[href*="profiles.php"], a[class*="linkWrap"]';
  const LIST_ROW_SEL = 'li, tr, [class*="tableRow"], [class*="table-row"]';
  const ROW_SEL = LIST_ROW_SEL + ', [class*="member"], [class*="enemy"]';
  const FALLBACK_ROW_SEL = LIST_ROW_SEL + ', [class*="row"], [class*="member"], [class*="table"]';
  const MEMBER_CELL_SEL = '[class*="member"], [class*="userName"], [class*="user-name"], [class*="honor"], [class*="name"]';
  const OTHER_CELL_RE = /score|status|attack|fairfight|fair-fight|respect/i;
  function skipped(n) { return !n || (n.closest && (n.closest(OURS) || n.closest(SKIP_PAGE))); }
  function countRefs(n) {
    const ids = new Set();
    n.querySelectorAll(REF_SEL).forEach((a) => { const id = Core.xidFromHref(a.getAttribute('href')); if (id) ids.add('id:' + id); });
    n.querySelectorAll('[data-user-id], [data-userid], [data-id]').forEach((el) => {
      const v = el.getAttribute('data-user-id') || el.getAttribute('data-userid') || el.getAttribute('data-id');
      if (/^\d{1,10}$/.test(v || '')) ids.add('id:' + v);
    });
    if (ids.size) return ids.size;
    return n.querySelectorAll('.honor-text').length;
  }
  // Prefer the list row (li / tr / tableRow) so nested member wrappers are not counted separately.
  function idFromAnchor(a) {
    if (!a) return null;
    return Core.xidFromHref(a.getAttribute('href') || a.getAttribute('data-href') || a.href || '');
  }
  function listRow(el, loose) {
    const sels = loose ? FALLBACK_ROW_SEL : ROW_SEL;
    let n = el;
    for (let i = 0; n && n.parentElement && i < 14; i++, n = n.parentElement) {
      if (n === document.body || n.id === 'mainContainer') break;
      if (n.matches && n.matches(LIST_ROW_SEL) && countRefs(n) <= 1) return n;
    }
    n = el;
    for (let i = 0; n && n.parentElement && i < 12; i++, n = n.parentElement) {
      if (n === document.body || n.id === 'mainContainer') break;
      if (n.matches && n.matches(sels) && countRefs(n) <= 1) return n;
    }
    if (loose) return el.parentElement || el;
    let best = el.parentElement;
    for (let i = 0, p = el.parentElement; p && i < 6 && p !== document.body && countRefs(p) <= 1; i++, p = p.parentElement) best = p;
    return best || el;
  }
  function textsOf(el) {
    const out = [];
    ['alt', 'title', 'aria-label'].forEach((k) => { const v = el.getAttribute && el.getAttribute(k); if (v) out.push(v); });
    if (!el.children || el.children.length === 0) out.push(el.textContent);
    return out;
  }
  function memberCell(row, refEl) {
    if (!row) return refEl;
    let n = refEl;
    let best = null;
    while (n && n !== row) {
      const cls = String(n.className || '');
      if (OTHER_CELL_RE.test(cls)) return null;
      if (n.matches && (n.matches(MEMBER_CELL_SEL) || n.matches('td, th'))) {
        if (!OTHER_CELL_RE.test(n.getAttribute('aria-label') || '')) best = n;
      }
      n = n.parentElement;
    }
    if (best && best !== row) return best;
    const kids = Array.prototype.slice.call(row.children || []);
    for (let i = 0; i < kids.length; i++) {
      const c = kids[i];
      const cls = String(c.className || '');
      if (OTHER_CELL_RE.test(cls)) continue;
      if (c === refEl || (c.contains && c.contains(refEl)) || (c.querySelector && (c.querySelector(REF_SEL) || c.querySelector('.honor-text')))) {
        const inner = c.querySelector && c.querySelector(MEMBER_CELL_SEL);
        return inner && inner !== row ? inner : c;
      }
    }
    return (refEl.parentElement && row.contains(refEl.parentElement) && refEl.parentElement !== row) ? refEl.parentElement : null;
  }
  function placeBadge(row, refEl, badgeEl) {
    const cell = memberCell(row, refEl);
    if (cell && cell !== row) {
      if (cell.matches && cell.matches('a')) {
        cell.parentElement.insertBefore(badgeEl, cell.nextSibling);
        return;
      }
      cell.appendChild(badgeEl);
      return;
    }
    const anchor = (refEl.closest && refEl.closest(REF_SEL)) || refEl;
    if (anchor && anchor.parentElement) {
      anchor.parentElement.insertBefore(badgeEl, anchor.nextSibling);
      return;
    }
    row.appendChild(badgeEl);
  }
  function statusFromRow(row) {
    const canon = { hospital: 'Hospital', jail: 'Jail', federal: 'Federal', traveling: 'Traveling', travelling: 'Traveling', fallen: 'Fallen' };
    const nodes = row.querySelectorAll('[class*="status"], td, th, span, div');
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (n.closest && n.closest(OURS)) continue;
      if (n.querySelector && n.querySelector(REF_SEL)) continue;
      const text = String(n.textContent || '').replace(/\s+/g, ' ').trim();
      if (!text || text.length > 80) continue;
      const m = text.match(/\b(Hospital|Jail|Federal|Traveling|Travelling|Fallen)\b/i);
      if (m) return { state: canon[m[1].toLowerCase()] || m[1], description: text };
    }
    return null;
  }
  function collectCands(root) {
    const cands = [];
    root.querySelectorAll(REF_SEL).forEach((a) => {
      if (skipped(a)) return;
      const id = idFromAnchor(a);
      if (id) cands.push({ el: a, id: id });
    });
    root.querySelectorAll('[data-user-id], [data-userid], [data-id]').forEach((n) => {
      if (skipped(n)) return;
      const v = n.getAttribute('data-user-id') || n.getAttribute('data-userid') || n.getAttribute('data-id');
      if (/^\d{1,10}$/.test(v || '')) cands.push({ el: n, id: v });
    });
    root.querySelectorAll('.honor-text, img[alt], img[title], [class*="userName"], [class*="user-name"], [class*="name"], a.user').forEach((n) => {
      if (skipped(n)) return;
      for (const t of textsOf(n)) {
        const k = Core.nameKey(t);
        if (k && k.length >= 2 && k.length <= 40) {
          if (!state.byName[k]) continue;
          cands.push({ el: n, id: '', name: k });
          return;
        }
      }
    });
    return cands;
  }
  function rowsFromCands(cands, loose) {
    const byRow = new Map();
    cands.forEach((c) => {
      const row = listRow(c.el, loose);
      if (!row || skipped(row)) return;
      if (!loose && !(row.matches(LIST_ROW_SEL) || (row.matches && row.matches('[class*="member"], [class*="enemy"]')))) return;
      let rec = byRow.get(row);
      if (!rec) { rec = { row: row, ids: new Set(), names: new Set(), el: c.el }; byRow.set(row, rec); }
      if (c.id) rec.ids.add(c.id);
      if (c.name) rec.names.add(c.name);
    });
    if (loose && state.byName) {
      byRow.forEach((rec) => {
        if (rec.ids.size) return;
        const text = Core.nameKey(rec.row.textContent || '');
        if(text.length>=2 && state.byName[text])rec.names.add(text);
      });
    }
    const raw = Array.from(byRow.values());
    const collapsed = raw.filter(r=>{for(let p=r.row.parentElement;p;p=p.parentElement){if(byRow.has(p))return false;}return true;});
    const seenId = new Set();
    const out = [];
    collapsed.forEach((r) => {
      const id = Array.from(r.ids)[0] || '';
      if (id && seenId.has(id)) return;
      if (id) seenId.add(id);
      out.push(r);
    });
    return out;
  }
  function uniquePlayerRows(root) {
    const primary = rowsFromCands(collectCands(root || contentRoot()), false);
    if (primary.length) return primary;
    return rowsFromCands(collectCands(document), true);
  }
  function countXidAnchors(root) {
    let n = 0;
    const ids = new Set();
    (root || document).querySelectorAll(REF_SEL).forEach((a) => {
      if (skipped(a)) return;
      n++;
      const id = idFromAnchor(a);
      if (id) ids.add(id);
    });
    return { anchors: (root || document).querySelectorAll('a').length, xidAnchors: n, uniqueIds: ids.size };
  }
  function isFactionProfilePage() {
    return pageKind() === 'factions' && /[?&]step=profile\b/i.test(location.search || '');
  }
  function membersListMissing() {
    if (!isFactionProfilePage()) return false;
    const containers = document.querySelectorAll('#faction-info-members, #react-root-faction-info, .faction-info-wrap .members-list, .f-war-list.members-list, .members-list .table-body');
    if (!containers.length) return true;
    for (let i = 0; i < containers.length; i++) {
      if (containers[i].querySelector('a[href*="XID="], a[href*="profiles.php"], li.table-row, .table-row')) return false;
    }
    return true;
  }
  function trimHtml(n, max) {
    let html = '';
    try { html = n.outerHTML || ''; } catch (e) { html = ''; }
    if (html.length <= max) return html;
    return html.slice(0, max) + '…';
  }
  function ancestorChain(el, depth) {
    const parts = [];
    let n = el && el.parentElement;
    for (let i = 0; n && i < depth; i++, n = n.parentElement) {
      const tag = n.tagName || '';
      const id = n.id ? '#' + n.id : '';
      const raw = typeof n.className === 'string' ? n.className : '';
      const cls = raw.split(/\s+/).filter(Boolean).slice(0, 5);
      parts.push(tag + id + (cls.length ? '.' + cls.join('.') : ''));
    }
    return parts.join(' > ');
  }
  function buildPageScan() {
    const counts = countXidAnchors(document);
    const samples = [];
    const seen = new Set();
    document.querySelectorAll(REF_SEL).forEach((a) => {
      if (samples.length >= 8 || skipped(a)) return;
      const id = idFromAnchor(a);
      if (!id || seen.has(id)) return;
      seen.add(id);
      samples.push({ html: trimHtml(a, 200), ancestors: ancestorChain(a, 4) });
    });
    return Core.formatPageScan({
      version: Core.VERSION,
      path: Core.safeScanPath(location.pathname, location.search),
      hash: location.hash || '(none)',
      anchors: counts.anchors,
      xidAnchors: counts.xidAnchors,
      uniqueIds: counts.uniqueIds,
      planRows: state.plan ? state.plan.rows.length : null,
      matched: state.diag.matched || 0,
      samples: samples
    });
  }
  function closePop() {
    document.querySelectorAll('.gkw-pop').forEach((n) => n.remove());
    document.removeEventListener('pointerdown', onPopDoc, true);
  }
  function onPopDoc(ev) {
    const pop = document.querySelector('.gkw-pop');
    if (!pop) return;
    if (pop.contains(ev.target) || (ev.target.closest && ev.target.closest('.gkw-badge'))) return;
    closePop();
  }
  function openPop(badgeEl, t, ev) {
    if (ev) { ev.preventDefault(); ev.stopPropagation(); }
    closePop();
    const pop = el('div', { class: 'gkw-pop', role: 'dialog', 'aria-label': 'Target details' });
    const close = el('button', { type: 'button', class: 'gkw-pop-x', title: 'Close', text: '\u00d7' });
    close.onclick = (e) => { e.preventDefault(); e.stopPropagation(); closePop(); };
    pop.appendChild(close);
    pop.appendChild(el('div', { text: Core.tooltip(t) }));
    document.body.appendChild(pop);
    const r = badgeEl.getBoundingClientRect();
    const w = pop.offsetWidth || 200;
    const h = pop.offsetHeight || 120;
    let top = r.bottom + 4;
    let left = r.left;
    if (left + w > window.innerWidth - 8) left = Math.max(8, window.innerWidth - w - 8);
    if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 4);
    pop.style.top = top + 'px';
    pop.style.left = left + 'px';
    document.addEventListener('pointerdown', onPopDoc, true);
  }
  function badge(t) {
    const color = t.unavailable ? 'gray' : t.color;
    const compact = state.settings.compactBadges !== false;
    const span = document.createElement('span');
    span.className = 'gkw-badge gkw-' + color + (compact ? ' gkw-compact' : ' gkw-full');
    const tip = Core.tooltip(t);
    span.title = tip;
    span.setAttribute('aria-label', tip);
    span.setAttribute('role', 'button');
    span.tabIndex = 0;
    span.textContent = Core.badgeText(t, compact);
    span.addEventListener('click', (ev) => { ev.preventDefault(); ev.stopPropagation(); openPop(span, t, ev); });
    span.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); ev.stopPropagation(); openPop(span, t, ev); } });
    return span;
  }
  function applyTint(row, t, mark) {
    const c = Core.COLORS[t.unavailable ? 'gray' : t.color];
    row.classList.add('gkw-row');
    row.setAttribute('data-gkw', mark);
    row.style.setProperty('--gkw-border', c.border);
    row.style.setProperty('--gkw-bg', c.bg);
    row.style.setProperty('--gkw-line', c.style);
    const tint = document.createElement('span');
    tint.className = 'gkw-tint';
    tint.setAttribute('aria-hidden', 'true');
    row.insertBefore(tint, row.firstChild);
  }
  function clearDecorations() {
    closePop();
    document.querySelectorAll('.gkw-badge, .gkw-banner, .gkw-tint, .gkw-pop').forEach((n) => n.remove());
    document.querySelectorAll('[data-gkw], .gkw-row').forEach((n) => {
      n.removeAttribute('data-gkw');
      n.classList.remove('gkw-row');
      n.style.removeProperty('--gkw-border');
      n.style.removeProperty('--gkw-bg');
      n.style.removeProperty('--gkw-line');
      n.style.removeProperty('box-shadow');
      n.style.removeProperty('background-color');
      n.style.removeProperty('outline');
    });
  }
  function decorateLinks() {
    const root = contentRoot();
    let rows = uniquePlayerRows(root);
    if (!rows.length) rows = uniquePlayerRows(document);
    const doneRows = new Set();
    const doneIds = new Set();
    let matched = 0;
    rows.forEach((r) => {
      let t = null;
      r.ids.forEach((id) => { if (!t && state.byId[id]) t = state.byId[id]; });
      if (!t) { const candidates = Array.from(r.names).map(name=>state.byName[name]).filter(Boolean); const unique = Array.from(new Set(candidates)); if(unique.length===1 && (!unique[0].row.playerId || !r.ids.size || r.ids.has(String(unique[0].row.playerId)))) t=unique[0]; }
      if (!t) return;
      const pageStatus = statusFromRow(r.row);
      if (pageStatus && Core.isUnavailable(pageStatus.state) && !t.unavailable) {
        t = Core.evaluateTarget(t.row, state.me, pageStatus, state.settings);
      }
      const idKey = t.row && t.row.playerId ? String(t.row.playerId) : '';
      if ((idKey && doneIds.has(idKey)) || doneRows.has(r.row)) return;
      let nested = false;
      doneRows.forEach((d) => { if (d.contains(r.row) || r.row.contains(d)) nested = true; });
      if (nested) return;
      doneRows.add(r.row);
      if (idKey) doneIds.add(idKey);
      matched++;
      if (!state.settings.highlight) return;
      const mark = [t.row.playerId,t.color,t.unavailable,t.ff,t.p,Core.tooltip(t),state.settings.compactBadges].join('|');
      const hasTint = Array.prototype.some.call(r.row.querySelectorAll('.gkw-tint'), (n) => n.parentElement === r.row);
      if (r.row.getAttribute('data-gkw') === mark && hasTint && r.row.querySelector('.gkw-badge')) return;
      r.row.querySelectorAll('.gkw-badge, .gkw-tint').forEach((n) => n.remove());
      applyTint(r.row, t, mark);
      placeBadge(r.row, r.el, badge(t));
    });
    const counts = countXidAnchors(document);
    state.diag = { found: rows.length, matched: matched, inPlan: false, links: counts.xidAnchors, membersListMissing: membersListMissing(), factionProfile: isFactionProfilePage() };
    updateChip();
  }
  function bannerFor(id, where) {
    if(where==='attack'){document.querySelectorAll('.gkw-banner').forEach(n=>n.remove());return;}
    const t = state.byId[id];
    document.querySelectorAll('.gkw-banner').forEach((n) => { if (n.getAttribute('data-id') !== id) n.remove(); });
    if (!t || document.querySelector('.gkw-banner[data-id="' + id + '"]')) return;
    const c = Core.COLORS[t.unavailable ? 'gray' : t.color];
    const div = document.createElement('div');
    div.className = 'gkw-banner';
    div.setAttribute('data-id', id);
    div.setAttribute('role', 'note');
    div.style.cssText = 'border:2px ' + c.style + ' ' + c.border + ';background:' + c.bg + ';';
    const title = document.createElement('strong');
    title.textContent = 'GK war plan: ';
    div.appendChild(title);
    div.appendChild(badge(t));
    const why = document.createElement('div');
    why.className = 'gkw-why';
    why.textContent = Core.tooltip(t);
    div.appendChild(why);
    if(where==='attack'){const next=el('button',{type:'button',text:'Find Next Target'});next.onclick=()=>{if(!document.getElementById('gkw-quick'))toggleQuickMenu();quickFind(store.get('gkw_last_mode','war'));};div.appendChild(next);}
    const host = where === 'attack' ? (document.querySelector('[class*="playersModelWrap"]') || contentRoot()) : contentRoot();
    host.insertBefore(div, host.firstChild);
  }

  function pageKind() {
    if (location.pathname === '/factions.php') return 'factions';
    if (location.pathname === '/profiles.php') return 'profile';
    if (['/loader.php','/page.php'].includes(location.pathname) && /[?&]sid=attack\b/.test(location.search)) return 'attack';
    return '';
  }

  let scheduled = null;
  function schedule() {
    if (scheduled || !isActivelyViewing()) return;
    scheduled = setTimeout(() => { scheduled = null; try { paint(); } catch (e) { console.warn(TAG, 'Paint failed', e && e.message); } }, 250);
  }
  function paint() {
    if (!isActivelyViewing()) return;
    if (!state.member || !state.settings.enabled) { updateChip(); return; }
    const kind = pageKind();
    if (kind === 'factions') { decorateLinks(); }
    else if (kind === 'profile' && state.settings.showOnProfiles) { const id = (location.search.match(/[?&]XID=(\d+)/i) || [])[1]; if (id) { bannerFor(id, 'profile'); state.diag = { found: 0, matched: 0, inPlan: !!state.byId[id] }; updateChip(); } }
    else if (kind === 'attack' && state.settings.showOnAttack) { const id = (location.search.match(/[?&]user2ID=(\d+)/i) || [])[1]; if (id) { bannerFor(id, 'attack'); state.diag = { found: 0, matched: 0, inPlan: !!state.byId[id] }; updateChip(); } }
  }

  function el(tag, attrs, children) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) { if (k === 'text') n.textContent = v; else if (k === 'class') n.className = v; else n.setAttribute(k, v); }
    (children || []).forEach((c) => n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c));
    return n;
  }

  function formatShort(t) { return Core.formatStat(t.stat.value) + (t.uncertainty === 'high' ? ' (rough)' : t.uncertainty === 'low' ? ' (spy)' : ' (est.)'); }
  function legend() {
    const wrap = el('div', { class: 'gkw-legend' });
    ['green', 'yellow', 'orange', 'red', 'gray'].forEach((k) => {
      const c = Core.COLORS[k];
      const sw = el('span', { class: 'gkw-sw', text: c.icon + ' ' + c.label });
      sw.style.cssText = 'border:2px ' + c.style + ' ' + c.border + ';background:' + c.bg;
      wrap.appendChild(sw);
    });
    return wrap;
  }

  function tosTable() {
    const rows = [
      ['Data Storage', 'Only locally, in userscript storage: your key, settings, the membership check (6 hours), and any CSV you import. Kept in page memory only until the tab closes: the HQ war plan (10 min), your name (6 h), your battle stats (30 min), the current ranked war (5 min) and the enemy members\' status (1 min by default).'],
      ['Data Sharing', 'Your key is also sent to Grassy Knoll HQ (grassy-knoll-hq.grassyknoll.workers.dev, the faction\'s own site) so HQ can confirm with Torn that you are in faction 14821 before giving you the war plan. HQ does not store the key. Nothing else is shared.'],
      ['Purpose of Use', 'Other: quality-of-life for the key owner in Grassy Knoll ranked wars (colour-coding war-plan targets by estimated fair fight and win chance).'],
      ['Key Storage & Sharing', 'Stored in userscript storage when available; otherwise memory only until the page closes. Sent only to api.torn.com and to Grassy Knoll HQ (for the membership check, not stored there), in the Authorization header. Never logged or put in a URL.'],
      ['Key Access Level', 'Limited Access lets the script read your battle stats (user/battlestats). Minimal Access also works if you type your total stats in Settings. Endpoints used: user/faction, user/basic, user/battlestats, faction/wars, faction/{id}/members, user/{id}/profile for Chain Save. HQ /api/script/chain-pool shares administrator-imported candidate IDs and estimates with faction members. Do not use a Full Access key.']
    ];
    const table = el('table', { class: 'gkw-tos' });
    table.appendChild(el('caption', { text: 'API Terms of Service (required when a key is stored)' }));
    rows.forEach(([k, v]) => table.appendChild(el('tr', {}, [el('th', { text: k }), el('td', { text: v })])));
    const links = el('p', { class: 'gkw-hint' });
    links.appendChild(document.createTextNode('See Torn\'s '));
    links.appendChild(el('a', { href: 'https://www.torn.com/rules.php', target: '_blank', rel: 'noopener', text: 'Game Rules (Scripting Abuse)' }));
    links.appendChild(document.createTextNode(' and '));
    links.appendChild(el('a', { href: 'https://www.torn.com/api.html', target: '_blank', rel: 'noopener', text: 'API Terms of Service' }));
    links.appendChild(document.createTextNode('. Follows Torn\'s scripting rules as far as the author can tell; not reviewed or approved by Torn staff. Version ' + Core.VERSION + '. Updates are distributed through Greasy Fork. Quick actions open an attack page only after a user click; they never start combat. Chain candidates are imported locally or shared by the HQ administrator. Publishing sends candidate IDs and estimated stats to HQ for faction use; HQ receives your key for verification, not storage.'));
    return el('div', {}, [table, links]);
  }

  function numInput(id, label, value, step, min, max) {
    const input = el('input', { id, type: 'number', step: String(step), min: String(min), max: String(max), value: String(value) });
    return { input, wrap: el('label', { class: 'gkw-field', for: id }, [label + ' ', input]) };
  }

  function openSettings() {
    document.getElementById('gkw-settings')?.remove();
    const s = state.settings;
    const panel = el('div', { id: 'gkw-settings', class: 'gkw-modal', role: 'dialog', 'aria-label': 'Grassy Knoll War Targets settings' });
    const xBtn = el('button', { type: 'button', class: 'gkw-x', title: 'Close', 'aria-label': 'Close settings', text: '\u00d7' });
    xBtn.onclick = (e) => { e.preventDefault(); panel.remove(); };
    panel.appendChild(xBtn);
    panel.appendChild(el('h3', { text: 'Grassy Knoll War Targets v' + Core.VERSION }));
    panel.appendChild(bugReporter.makeButton());
    panel.appendChild(el('p', { text: 'Status: ' + state.statusText }));
    panel.appendChild(el('p', { id: 'gkw-diag', class: 'gkw-note', text: 'Now: ' + diagText() }));
    panel.appendChild(el('p', { class: 'gkw-note', text: [state.planNote, state.statsNote].filter(Boolean).join(' ') }));
    const resetPosition=el('button',{type:'button',text:'Reset GK War button position'});
    resetPosition.onclick=()=>{store.del('gkw_button_position');const b=document.getElementById('gkw-btn');if(b){for(const k of ['left','top','transform','right','bottom'])b.style.removeProperty(k);positionQuickMenu();}};
    panel.appendChild(resetPosition);
    const warMode=el('select',{'aria-label':'Find War Target preference'});
    for(const [value,label] of [['war','Default · high confidence'],['safe','Safe Hit · 95%'],['balanced','Balanced · 85% / 2× FF'],['respect','Maximum Respect · 70% / 3× FF'],['training','Custom · your configured thresholds']])warMode.appendChild(el('option',{value,text:label}));
    warMode.value=s.warMode;
    panel.appendChild(el('label',{class:'gkw-field'},['Find War Target preference ',warMode]));
    panel.appendChild(el('p',{class:'gkw-note',text:'These are preferences, not hard exclusions. Available opponents remain eligible as fallback. Find Fair Fight and Chain Save retain their own rules.'}));
    const intel=el('p',{class:'gkw-note',role:'status',text:'Target Intel is available on demand.'});
    const intelButton=el('button',{type:'button',text:'Refresh Target Intel'});intelButton.onclick=()=>showTargetIntel(intel);
    panel.appendChild(intelButton);panel.appendChild(intel);
    panel.appendChild(tosTable());
    const key = el('input', { type: 'password', autocomplete: 'off', placeholder: store.get('gkw_api_key', '') ? 'Key saved (enter a new one to replace)' : 'Limited or Minimal Access API key' });
    panel.appendChild(el('label', { class: 'gkw-field' }, ['Torn API key ', key]));
    if (pdaKeyAvailable) {
      const cbPda = el('input', { type: 'checkbox' }); cbPda.checked = !!s.usePdaKey;
      cbPda.onchange = () => { state.settings = Core.mergeSettings(Object.assign({}, state.settings, { usePdaKey: cbPda.checked })); store.set('gkw_settings', state.settings); };
      panel.appendChild(el('label', { class: 'gkw-check' }, [cbPda, ' Use my Torn PDA key (not stored by this script; also sent to Grassy Knoll HQ for the membership check)']));
    }
    const removeKey = el('button', { type: 'button', text: 'Remove saved key' });
    removeKey.onclick = () => { dropStoredKey('API key removed'); openSettings(); };
    panel.appendChild(removeKey);

    const source = el('select', { id: 'gkw-source' }, [el('option', { value: 'site', text: 'Grassy Knoll HQ war plan' }), el('option', { value: 'local', text: 'A CSV I import here' })]);
    source.value = s.planSource;
    panel.appendChild(el('label', { class: 'gkw-field', for: 'gkw-source' }, ['Plan source ', source]));
    const csv = el('textarea', { rows: '4', placeholder: 'Paste the war plan CSV (same columns as the HQ template: Torn player ID, Target name, Level, BSP, Assigned attackers, Priority, Notes, Time / phase)' });
    const file = el('input', { type: 'file', accept: '.csv,text/csv' });
    file.onchange = () => { const f = file.files && file.files[0]; if (!f) return; const r = new FileReader(); r.onload = () => { csv.value = String(r.result || ''); }; r.readAsText(f); };
    const importBtn = el('button', { type: 'button', text: 'Import CSV' });
    const importMsg = el('span', { class: 'gkw-note' });
    importBtn.onclick = () => {
      const res = Core.parsePlanCsv(csv.value);
      if (!res.ok) { importMsg.textContent = res.reason; return; }
      store.set('gkw_local_plan', { rows: res.rows, savedAt: Date.now() });
      importMsg.textContent = 'Imported ' + res.rows.length + ' targets.';
    };
    const clearBtn = el('button', { type: 'button', text: 'Clear imported CSV' });
    clearBtn.onclick = () => { store.del('gkw_local_plan'); importMsg.textContent = 'Cleared.'; };
    panel.appendChild(el('div', { class: 'gkw-box' }, [el('strong', { text: 'Local CSV (works without HQ)' }), csv, file, importBtn, clearBtn, importMsg]));

    const chainBox=el('div',{class:'gkw-box'});
    chainBox.appendChild(el('strong',{text:'Chain Save candidates'}));
    chainBox.appendChild(el('p',{class:'gkw-note',text:'Paste a CSV with Torn player ID and estimated battle stats (BSP). Searches require >365 days inactive, Okay status, outside GK and the current enemy, and estimated upper stats no higher than 1m or 10% of yours, whichever is lower.'}));
    const chainText=el('textarea',{rows:'4',placeholder:'Torn player ID,BSP'});
    const chainInfo=el('p',{class:'gkw-note',text:'Saved candidates: '+store.get('gkw_chain_pool',[]).length});
    const chainImport=el('button',{type:'button',text:'Import Chain Save CSV'});
    chainImport.onclick=()=>{const p=Core.parsePlanCsv(chainText.value);if(!p.ok){chainInfo.textContent=p.reason;return;}const rows=p.rows.filter(x=>x.playerId&&Core.parseStat(x.bsp));store.set('gkw_chain_pool',rows);chainInfo.textContent='Saved candidates: '+rows.length;};
    const publish=el('button',{type:'button',text:'Publish imported pool to HQ (admin only)'});
    publish.onclick=async()=>{const rows=store.get('gkw_chain_pool',[]);if(!rows.length||!confirm('Replace the shared faction Chain Save pool with '+rows.length+' candidates?'))return;publish.disabled=true;try{const data=await sharedChainPool(rows.map(x=>({playerId:x.playerId,bsp:x.bsp})));chainInfo.textContent='Published '+data.count+' shared candidates.';}catch(e){chainInfo.textContent=e.message;}finally{publish.disabled=false;}};
    const ffAction=async(mode,button)=>{
      const key=currentKey();if(!key){chainInfo.textContent='Save your administrator Torn API key first.';return;}
      button.disabled=true;chainInfo.textContent=mode==='test'?'Testing FFScouter…':'Discovering low-stat candidates…';
      try{
        const res=await httpGet(Core.HQ_ORIGIN+'/api/script/ffscouter?mode='+mode,{Accept:'application/json',Authorization:'ApiKey '+key,'Content-Type':'application/json'},35000,'{}');
        if(key!==currentKey())throw Error('Key changed');
        let data;try{data=JSON.parse(res.text);}catch{throw Error('HQ returned an unexpected response');}
        if(res.status!==200||!data.ok)throw Error(data.error||'FFScouter operation failed');
        chainInfo.textContent=mode==='test'?'FFScouter connected. Found '+data.discovered+' candidates.':'Level '+(data.levelBand||'?')+' | Discovered '+data.discovered+' | Low-stat '+data.estimatedLowStats+' | Missing estimates '+(data.missing??'?')+' | Too strong '+(data.excessive??'?')+' | New '+(data.added??'?')+' | Shared pool '+data.count+'. Live checks still required.';
      }catch(e){chainInfo.textContent=e.message;}finally{button.disabled=false;}
    };
    const ffTest=el('button',{type:'button',text:'Test FFScouter (admin)'});
    const ffRefresh=el('button',{type:'button',text:'Gather FFScouter candidates (admin)'});
    ffTest.onclick=()=>ffAction('test',ffTest);ffRefresh.onclick=()=>ffAction('refresh',ffRefresh);
    const chainClear=el('button',{type:'button',text:'Clear candidates'});chainClear.onclick=()=>{store.del('gkw_chain_pool');chainInfo.textContent='Saved candidates: 0';};
    chainBox.append(chainText,chainImport,publish,ffTest,ffRefresh,chainClear,chainInfo);panel.appendChild(chainBox);
    const scanBox = el('div', { class: 'gkw-box' });
    scanBox.appendChild(el('strong', { text: 'Page scan (for troubleshooting)' }));
    scanBox.appendChild(el('p', { class: 'gkw-note', text: 'If highlights are missing, copy this and send it. It lists link counts and a few anonymised tag chains, not your API key.' }));
    const scanTa = el('textarea', { id: 'gkw-scan', rows: '8', readonly: 'readonly' });
    scanTa.setAttribute('readonly', 'readonly');
    const scanMsg = el('span', { class: 'gkw-note' });
    const scanBtn = el('button', { type: 'button', text: 'Copy page scan' });
    scanBtn.onclick = () => {
      const text = buildPageScan();
      scanTa.value = text;
      const done = (ok) => { scanMsg.textContent = ok ? 'Copied. Paste it in a message.' : 'Copy failed — select the text below and copy it yourself.'; };
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(() => done(true), () => done(false));
          return;
        }
      } catch (e) {}
      try { scanTa.focus(); scanTa.select(); } catch (e2) {}
      done(false);
    };
    scanBox.appendChild(scanBtn);
    scanBox.appendChild(scanMsg);
    scanBox.appendChild(scanTa);
    panel.appendChild(scanBox);

    const manual = el('input', { type: 'text', value: s.manualTotal, placeholder: 'e.g. 1.2b' });
    panel.appendChild(el('label', { class: 'gkw-field' }, ['My total battle stats (if the key cannot read them) ', manual]));
    const toggles = {};
    [['enabled', 'Script on'], ['preferManual', 'Always use the total I typed'], ['highlight', 'Highlight names on faction pages'],
      ['compactBadges', 'Compact badges (icon and fair fight only, so they stay in the name cell)'],
      ['showOnProfiles', 'Badge on profile pages'], ['showOnAttack', 'Badge on the attack page (information only)'], ['prioritizeAssigned', 'Put targets assigned to me first'],
      ['excludeUnavailable', 'Hide hospital/jail/travelling targets from the Top list'], ['downgradeUncertain', 'Do not mark very rough estimates as Best']].forEach(([k, label]) => {
      const cb = el('input', { type: 'checkbox' });
      cb.checked = !!s[k]; toggles[k] = cb;
      panel.appendChild(el('label', { class: 'gkw-check' }, [cb, ' ' + label]));
    });
    const ffModel = el('select', {}, [el('option', { value: 'score', text: 'Battle stat score (recommended)' }), el('option', { value: 'total', text: 'Simple total-stats ratio' })]);
    ffModel.value = s.ffModel;
    panel.appendChild(el('label', { class: 'gkw-field' }, ['Fair fight estimate ', ffModel]));
    const nums = {
      greenFF: numInput('gkw-gff', 'Best needs FF at least', s.greenFF, 0.05, 1, 3),
      greenWin: numInput('gkw-gw', 'Best needs win chance at least (0-1)', s.greenWin, 0.01, 0.05, 0.99),
      yellowWin: numInput('gkw-yw', 'Below this win chance is Risky (0-1)', s.yellowWin, 0.01, 0.05, 0.99),
      redWin: numInput('gkw-rw', 'Below this win chance is Avoid (0-1)', s.redWin, 0.01, 0.01, 0.99),
      steepness: numInput('gkw-k', 'Win-chance curve steepness', s.steepness, 0.1, 0.5, 6),
      statusRefreshSec: numInput('gkw-r', 'Enemy status refresh, seconds (30+)', s.statusRefreshSec, 5, 30, 600)
    };
    Object.values(nums).forEach((n) => panel.appendChild(n.wrap));
    const save = el('button', { type: 'button', class: 'gkw-primary', text: 'Save' });
    const close = el('button', { type: 'button', text: 'Close' });
    close.onclick = () => panel.remove();
    save.onclick = async () => {
      const next = { warMode: warMode.value, planSource: source.value, manualTotal: manual.value.trim(), ffModel: ffModel.value, usePdaKey: state.settings.usePdaKey };
      Object.keys(toggles).forEach((k) => { next[k] = toggles[k].checked; });
      Object.keys(nums).forEach((k) => { next[k] = Number(nums[k].input.value); });
      state.settings = Core.mergeSettings(next);
      store.set('gkw_settings', state.settings);
      const newKey = key.value.trim();
      if (newKey) {
        if (!/^[A-Za-z0-9]{16}$/.test(newKey)) { alertInline(panel, 'That does not look like a 16-character Torn API key.'); return; }
        store.set('gkw_api_key', newKey); store.del('gkw_member'); state.cache = {};
      }
      panel.remove();
      clearDecorations();
      await boot(true);
    };
    panel.appendChild(el('div', { class: 'gkw-actions' }, [save, close]));
    document.body.appendChild(panel);
    const onKey = (e) => { if (e.key === 'Escape') { panel.remove(); } if (!panel.isConnected) document.removeEventListener('keydown', onKey, true); };
    document.addEventListener('keydown', onKey, true);
  }
  function alertInline(panel, text) { let n = panel.querySelector('.gkw-err'); if (!n) { n = el('p', { class: 'gkw-err', role: 'alert' }); panel.appendChild(n); } n.textContent = text; }

  function diagText() {
    return Core.diagLine({
      hasKey: !!currentKey(), member: state.member, statusText: state.statusText,
      planRows: state.plan ? state.plan.rows.length : null,
      planNote: state.planNote, meOk: !!(state.me && state.me.total > 0), kind: pageKind(),
      found: state.diag.found, matched: state.diag.matched, inPlan: state.diag.inPlan,
      links: state.diag.links, factionProfile: state.diag.factionProfile || isFactionProfilePage(),
      membersListMissing: state.diag.membersListMissing
    });
  }
  function updateChip() {
    const c = document.getElementById('gkw-chip');
    const t = diagText();
    if (c) { c.textContent = t; c.title = t; }
    const s = document.getElementById('gkw-diag');
    if (s) s.textContent = 'Now: ' + t;
  }
  let quickBusy=false;
  function quickMessage(msg){const n=document.getElementById('gkw-quick-note');if(n)n.textContent=msg;}
  function toggleQuickMenu(){
    const existing=document.getElementById('gkw-quick');if(existing){existing.remove();return;}
    const menu=el('div',{id:'gkw-quick',role:'dialog','aria-label':'GK War quick actions'});
    const head=el('div',{class:'gkw-quick-head'});
    head.appendChild(el('strong',{text:'GK WAR COMMAND'}));
    const settingsButton=el('button',{type:'button',class:'gkw-gear',title:'Settings','aria-label':'Settings',text:'⚙'});
    settingsButton.onclick=()=>{menu.remove();openSettings();};head.appendChild(settingsButton);menu.appendChild(head);
    menu.appendChild(bugReporter.makeButton());
    const last=store.get('gkw_last_selection',null);const attackId=Number(new URLSearchParams(location.search).get('user2ID'));if(last&&last.id===attackId&&!last.preferred)menu.appendChild(el('p',{class:'gkw-note',text:last.known?'Current target is below your preferred thresholds.':'Current target has unknown battle stats. Use caution.'}));
    const actions=[['Find War Target',()=>quickFind(state.settings.warMode||'war')],['Find Fair Fight',()=>quickFind('fair')],['Chain Save',()=>quickFind('chain')]];
    for(const [label,action] of actions){
      const b=el('button',{type:'button',text:label});b.onclick=action;menu.appendChild(b);
    }
    menu.appendChild(el('p',{id:'gkw-quick-note',role:'status',text:'Targets are estimates. You start the fight manually.'}));
    document.body.appendChild(menu);
    positionQuickMenu();
  }
  function positionQuickMenu(){
    const menu=document.getElementById('gkw-quick'),button=document.getElementById('gkw-btn');
    if(!menu||!button)return;
    const r=button.getBoundingClientRect(),v=window.visualViewport;
    const left=v?v.offsetLeft:0,top=v?v.offsetTop:0,w=v?v.width:window.innerWidth,h=v?v.height:window.innerHeight;
    const mw=Math.min(250,Math.max(100,w-16));
    menu.style.setProperty('width',mw+'px','important');menu.style.setProperty('max-height',Math.max(80,h-16)+'px','important');
    const mh=menu.getBoundingClientRect().height;
    const x=r.left-left>=mw+12?r.left-mw-8:r.right+8<=left+w-mw-8?r.right+8:Math.max(left+8,Math.min(r.left,left+w-mw-8));
    let y=r.top+(r.height-mh)/2;
    if(x<r.right&&x+mw>r.left)y=r.bottom+mh+8<=top+h?r.bottom+8:r.top-mh-8;
    for(const [k,val] of Object.entries({left:Math.max(left+8,Math.min(x,left+w-mw-8))+'px',top:Math.max(top+8,Math.min(y,top+h-mh-8))+'px',right:'auto',bottom:'auto',transform:'none'}))menu.style.setProperty(k,val,'important');
  }
  async function commandRequest(mode,id){
    const key=currentKey();if(!key||!isActivelyViewing())throw Error('HQ unavailable');
    const posting=id!==undefined;
    const url=Core.HQ_ORIGIN+'/api/script/war-command'+(posting?'?target='+Number(id)+'&mode='+encodeURIComponent(mode):'');
    const res=await httpGet(url,{Accept:'application/json',Authorization:'ApiKey '+key,...(posting?{'Content-Type':'application/json'}:{})},5000,posting?'{}':undefined);
    if(key!==currentKey())throw Error('Key changed');
    if(res.status===409)return {reserved:true};
    if(res.status!==200)throw Error('HQ reservations unavailable');
    const data=JSON.parse(res.text);return data;
  }
  async function tryClaim(mode,id){
    try{const x=await commandRequest(mode,id);return x.reserved!==true;}catch{return true;} // advisory, never blocks combat during HQ outage
  }
  async function showTargetIntel(node){
    if(!isActivelyViewing()||!currentKey())return;
    node.textContent='Checking HQ…';
    try{if(!await verifyMembership(true))throw Error(state.statusText);const data=await commandRequest();
      const available=state.ranked.filter(t=>Core.confidentTarget(t,.8)&&!data.reserved.includes(Number(t.row.playerId))).length;
      const now=Math.floor(Date.now()/1000),hosp=state.ranked.filter(t=>t.status?.state==='Hospital'&&Number(t.status.until)>now).sort((a,b)=>a.status.until-b.status.until)[0];
      node.textContent='Shared chain pool: '+data.poolCount+' · Active claims: '+data.reserved.length+' · Cached suitable war targets: '+available+(hosp?' · Next hospital exit: '+Math.ceil((hosp.status.until-now)/60)+'m':'');
    }catch(e){node.textContent=e.message;}
  }
  let quickPool=null,quickPoolFlight=null;
  function getQuickPool(key){
    if(quickPool&&quickPool.key===key&&Date.now()-quickPool.at<60000)return Promise.resolve(quickPool.data);
    if(quickPoolFlight&&quickPoolFlight.key===key)return quickPoolFlight.promise;
    const promise=sharedChainPool().then(data=>{if(currentKey()===key)quickPool={key,at:Date.now(),data};return data;}).catch(()=>null).finally(()=>{if(quickPoolFlight?.promise===promise)quickPoolFlight=null;});
    quickPoolFlight={key,promise};return promise;
  }
  // Resolve as soon as an eligible response arrives, not when the slowest request finishes.
  function firstEligible(batch,enemyId){
    return new Promise(resolve=>{let remaining=batch.length,errors=0,done=false;
      for(const row of batch)apiGet('user/'+row.playerId+'/profile',true).then(profile=>{
        if(!done&&Core.chainEligible(profile,row.playerId,enemyId,Math.floor(Date.now()/1000))){done=true;resolve({id:row.playerId});}
      }).catch(()=>{errors++;}).finally(()=>{if(--remaining===0&&!done){done=true;resolve({id:null,allFailed:errors===batch.length});}});
    });
  }
  async function quickFind(mode){
    if(quickBusy)return;quickBusy=true;const key=currentKey();const started=performance.now();
    try{
      if(!state.settings.enabled)throw Error('Enable War Targets in Settings.');
      if(!key)throw Error('Set your Torn API key in Settings.');
      quickMessage('Checking membership and targets…');
      const verified=store.get('gkw_member',null);
      const recent=verified&&verified.tag===Core.keyTag(key)&&Date.now()-verified.checkedAt>=0&&Date.now()-verified.checkedAt<60000;
      if(!await verifyMembership(!recent))throw Error(state.statusText);
      // Independent reads in parallel; reuse recent personal stats, never stale target availability.
      const warRequest=cachedGet('wars','faction/wars',15000,false);
      const personal=loadMe(false);
      const planRequest=mode==='chain'?Promise.resolve():loadPlan(false);
      const poolRequest=mode==='chain'?getQuickPool(key):Promise.resolve(null);
      const rosterRequest=warRequest.then(wars=>{
        const enemy=Core.enemyFromWars(wars,Date.now());
        if(!enemy||!Number.isSafeInteger(enemy.id)||enemy.id<=0)throw Error('No current ranked-war opponent verified.');
        return mode==='chain'?{enemy}:{enemy,roster: null,request:apiGet('faction/'+enemy.id+'/members',true)};
      }).then(async result=>{if(result.request)result.roster=await result.request;return result;});
      const claimsRequest=commandRequest().catch(()=>({reserved:[]}));
      const [result,,,shared,claims]=await Promise.all([rosterRequest,personal,planRequest,poolRequest,claimsRequest]);
      const reserved=new Set(Array.isArray(claims.reserved)?claims.reserved.map(Number):[]);
      if(mode==='chain'&&!(state.me&&state.me.total>0))throw Error('Set your battle stats in Settings.');
      const enemy=result.enemy;
      if(!enemy||!Number.isSafeInteger(enemy.id)||enemy.id<=0)throw Error('No current ranked-war opponent verified.');
      let id=null;
      if(mode==='chain'){
        const pool=shared&&Array.isArray(shared.rows)&&shared.rows.length?shared.rows:store.get('gkw_chain_pool',[]);
        if(!Array.isArray(pool)||!pool.length)throw Error('HQ has no shared candidates yet. Ask leadership to publish a pool or import a local CSV.');
        const cap=Math.min(1000000,state.me.total*0.1);
        const chainHistoryKey='gkw_recent_chain_'+(state.me.id||Core.keyTag(key));
        const chainHistory=store.get(chainHistoryKey,[]);
        const used=new Set((Array.isArray(chainHistory)?chainHistory:[]).filter(x=>Date.now()-x.at<180000&&Date.now()>=x.at).map(x=>Number(x.id)));
        const candidates=pool.map(row=>({row,stat:Core.parseStat(row.bsp)})).filter(x=>x.row.playerId&&x.stat&&x.stat.high<=cap&&!used.has(Number(x.row.playerId))&&!reserved.has(Number(x.row.playerId))).sort((a,b)=>a.stat.high-b.stat.high).map(x=>x.row);
        // Rotate the weakest eligible candidates so members do not always start at the same ID.
        if(candidates.length>1){const offset=Math.floor(Math.random()*Math.min(candidates.length,20));candidates.push(...candidates.splice(0,offset));}
        for(let i=0;i<Math.min(8,candidates.length);i+=3){
          const batch=candidates.slice(i,Math.min(i+3,8));
          const outcome=await firstEligible(batch,enemy.id);
          if(outcome.id&&await tryClaim('chain',outcome.id)){id=outcome.id;break;}
          if(outcome.allFailed)throw Error('Could not verify chain candidates. Check API access or rate limit.');
        }
        if(!id)throw Error('No verified inactive, low-stat candidate in this search. Try again or ask leadership to expand the pool.');
        store.set(chainHistoryKey,[...(Array.isArray(chainHistory)?chainHistory:[]).filter(x=>Date.now()-x.at<180000).slice(-49),{id:Number(id),at:Date.now()}]);
      }else{
        const statuses=Core.statusMapFromMembers(result.roster);
        if(!Object.keys(statuses).length)throw Error('Torn returned no readable enemy roster. Retry shortly.');
        const recentKey='gkw_recent_war_'+enemy.id+'_'+(state.me?.id||Core.keyTag(key));
        const recent=store.get(recentKey,[]);
        const currentId=new URLSearchParams(location.search).get('user2ID');
        const candidates=Core.availableWarTargets(state.plan?.rows||[],statuses,state.me,mode,state.settings,Array.isArray(recent)?recent:[],Array.from(reserved),currentId,Date.now());
        if(!candidates.length)throw Error('No available enemy in the fresh Torn roster (hospital, travel, jail, fallen or other unavailable status).');
        // Reservations are advisory. If all targets are claimed, still offer an available opponent.
        let chosen=null;
        for(const entry of candidates.filter(x=>!x.reserved).slice(0,2)){
          if(!entry.inPlan||await tryClaim(mode,entry.target.row.playerId)){chosen=entry;break;}
        }
        if(!chosen)chosen=candidates[0];
        // If HQ coordination took time, refresh once before navigation; the roster itself is a live official status check.
        if(performance.now()-started>4000){
          const fresh=Core.statusMapFromMembers(await apiGet('faction/'+enemy.id+'/members',true));
          if(!Object.keys(fresh).length)throw Error('Could not confirm fresh enemy availability.');
          const updated=Core.availableWarTargets(state.plan?.rows||[],fresh,state.me,mode,state.settings,Array.isArray(recent)?recent:[],Array.from(reserved),currentId,Date.now());
          if(!updated.length)throw Error('No available enemy in the refreshed Torn roster.');
          chosen=updated.find(x=>Number(x.target.row.playerId)===Number(chosen.target.row.playerId))||updated[0];
        }
        id=chosen.target.row.playerId;
        store.set('gkw_last_selection',{id:Number(id),preferred:chosen.preferred,known:!!chosen.target.stat,at:Date.now()});
        if(key!==currentKey()||!state.member||!isActivelyViewing())throw Error('Search cancelled.');
        const history=(Array.isArray(recent)?recent:[]).filter(x=>Date.now()-x.at<180000).slice(-49);
        history.push({id:Number(id),at:Date.now()});store.set(recentKey,history);
      }
      if(!isActivelyViewing()||key!==currentKey()||!state.member||!state.settings.enabled)throw Error('Search cancelled.');
      if(!Number.isSafeInteger(Number(id))||Number(id)<=0)throw Error('Invalid target ID.');
      store.set('gkw_last_mode',mode);store.set('gkw_last_latency',Math.round(performance.now()-started));
      const selection=mode==='chain'?null:store.get('gkw_last_selection',null);
      quickMessage((selection&&!selection.preferred?(selection.known?'Fallback target — below preferred threshold. ':'Fallback target — stats unknown. '):'Target found. ')+Math.round(performance.now()-started)+' ms. Opening attack page…');
      location.assign('https://www.torn.com/page.php?sid=attack&user2ID='+Number(id));
    }catch(e){quickMessage(e.message||'Target search failed.');}finally{quickBusy=false;}
  }
  function viewportBounds(){const v=window.visualViewport;return {x:v?v.offsetLeft:0,y:v?v.offsetTop:0,w:v?v.width:window.innerWidth,h:v?v.height:window.innerHeight};}
  function moveWarButton(button,x,y){
    const v=viewportBounds(),r=button.getBoundingClientRect();
    x=Math.max(v.x+4,Math.min(x,v.x+v.w-r.width-4));y=Math.max(v.y+4,Math.min(y,v.y+v.h-r.height-4));
    for(const [k,val] of Object.entries({left:x+'px',top:y+'px',right:'auto',bottom:'auto',transform:'none'}))button.style.setProperty(k,val,'important');
    return {x,y};
  }
  function restoreWarButton(button){
    const saved=store.get('gkw_button_position',null);
    if(saved&&Number.isFinite(saved.x)&&Number.isFinite(saved.y)){
      const v=viewportBounds(),r=button.getBoundingClientRect();
      moveWarButton(button,v.x+saved.x*Math.max(0,v.w-r.width),v.y+saved.y*Math.max(0,v.h-r.height));
    }
    positionQuickMenu();
  }
  function enableWarDrag(button){
    let drag=null,suppressUntil=0;
    button.style.setProperty('touch-action','none','important');
    button.style.setProperty('user-select','none','important');
    button.style.setProperty('-webkit-user-select','none','important');
    const start=(id,x,y)=>{const r=button.getBoundingClientRect();drag={id,x,y,left:r.left,top:r.top,moved:false};};
    const move=(id,x,y,event)=>{if(!drag||drag.id!==id)return;const dx=x-drag.x,dy=y-drag.y;if(!drag.moved&&Math.hypot(dx,dy)<7)return;drag.moved=true;if(event.cancelable)event.preventDefault();document.getElementById('gkw-quick')?.remove();moveWarButton(button,drag.left+dx,drag.top+dy);};
    const end=(id)=>{if(!drag||drag.id!==id)return;if(drag.moved){const v=viewportBounds(),r=button.getBoundingClientRect();store.set('gkw_button_position',{x:Math.max(0,Math.min(1,(r.left-v.x)/Math.max(1,v.w-r.width))),y:Math.max(0,Math.min(1,(r.top-v.y)/Math.max(1,v.h-r.height)))});suppressUntil=Date.now()+500;}drag=null;};
    if(typeof window.PointerEvent==='function'){
      button.addEventListener('pointerdown',e=>{if(e.isPrimary===false||e.button!==0)return;start(e.pointerId,e.clientX,e.clientY);try{button.setPointerCapture(e.pointerId);}catch{}});
      button.addEventListener('pointermove',e=>move(e.pointerId,e.clientX,e.clientY,e));
      button.addEventListener('pointerup',e=>end(e.pointerId));button.addEventListener('pointercancel',e=>end(e.pointerId));button.addEventListener('lostpointercapture',e=>end(e.pointerId));
    }else{
      button.addEventListener('touchstart',e=>{const t=e.changedTouches[0];if(t)start(t.identifier,t.clientX,t.clientY);},{passive:true});
      button.addEventListener('touchmove',e=>{for(const t of e.changedTouches)move(t.identifier,t.clientX,t.clientY,e);},{passive:false});
      for(const name of ['touchend','touchcancel'])button.addEventListener(name,e=>{for(const t of e.changedTouches)end(t.identifier);});
    }
    button.onclick=e=>{if(Date.now()<suppressUntil){e.preventDefault();return;}toggleQuickMenu();};
    window.addEventListener('resize',()=>restoreWarButton(button));
    if(window.visualViewport)window.visualViewport.addEventListener('resize',()=>restoreWarButton(button));
  }
  function ensureButton() {
    if (document.getElementById('gkw-btn')) return;
    const b = el('button', { id: 'gkw-btn', type: 'button', title: 'Grassy Knoll War Targets settings', text: 'GK War' });
    b.style.cssText='position:fixed!important;right:10px;bottom:10px;z-index:99999;display:block!important;visibility:visible!important;background:#2f5d3a!important;color:#fff!important;padding:6px 10px!important;border:1px solid #4c8a5a!important;border-radius:4px!important;';
    enableWarDrag(b);
    b.title='Tap for GK War menu; drag to move';
    // Diagnostics remain available in Settings; no floating status chip.
    document.body.appendChild(b);
    requestAnimationFrame(()=>restoreWarButton(b));
    updateChip();
  }

  function injectCss() {
    const css = `
      .gkw-row,.gkw-row[data-gkw]{position:relative;box-shadow:inset 4px 0 0 var(--gkw-border,#999);outline:1px var(--gkw-line,dotted) var(--gkw-border,#999);outline-offset:-1px}
      .gkw-tint{position:absolute;inset:0;background:var(--gkw-bg,rgba(153,153,153,.2));pointer-events:none;z-index:0}
      .gkw-row>:not(.gkw-tint){position:relative;z-index:1}
      .gkw-badge{display:inline-flex;align-items:center;justify-content:center;position:relative;flex:0 0 auto;margin-left:4px;padding:0 4px;border-radius:8px;font-size:12px;line-height:18px;font-weight:bold;color:#111;white-space:nowrap;max-width:64px;overflow:hidden;text-overflow:ellipsis;vertical-align:middle;pointer-events:auto;cursor:pointer;z-index:2}
      .gkw-badge.gkw-full{max-width:100%}
      .gkw-badge.gkw-green{background:#006b50;color:#fff}.gkw-badge.gkw-yellow{background:#F0E442;color:#111}.gkw-badge.gkw-orange{background:#E69F00;color:#111}
      .gkw-badge.gkw-red{background:#a74400;color:#fff}.gkw-badge.gkw-gray{background:#999;color:#111}
      .gkw-pop{position:fixed;z-index:100001;max-width:min(240px,70vw);background:#1d1f21;color:#eee;border:1px solid #4c8a5a;border-radius:6px;padding:8px 24px 8px 10px;font:11px/1.35 Arial,sans-serif;white-space:pre-line;box-shadow:0 2px 10px rgba(0,0,0,.4);pointer-events:auto}
      .gkw-pop-x{position:absolute;top:2px;right:4px;background:transparent;color:#eee;border:0;font-size:16px;line-height:1;cursor:pointer;padding:2px 4px}
      .gkw-mini{font-size:11px;padding:1px 6px;cursor:pointer}
      .gkw-list{margin:6px 0;padding-left:20px}.gkw-list li{margin:3px 0;padding:3px 5px;border-radius:3px}
      .gkw-tag{display:inline-block;min-width:62px;font-weight:bold;margin-right:4px}.gkw-sub{font-size:11px;opacity:.9}
      .gkw-note{font-size:11px;opacity:.85;margin:4px 0}.gkw-legend{display:flex;flex-wrap:wrap;gap:4px;margin-top:4px}
      .gkw-sw{font-size:10px;padding:0 4px;border-radius:3px;color:#eee}
      .gkw-banner{margin:6px 0;padding:6px 8px;border-radius:4px;font:12px/1.4 Arial,sans-serif;color:inherit}
      .gkw-why{white-space:pre-line;font-size:11px;margin-top:4px;opacity:.9}
      #gkw-chip{position:fixed;right:76px;bottom:10px;z-index:99999;max-width:min(56vw,260px);background:#1d1f21;color:#cfd8d2;border:1px solid #4c8a5a;border-radius:4px;padding:4px 6px;font:10px Arial,sans-serif;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      #gkw-btn{position:fixed;right:10px;bottom:10px;z-index:99999;background:#2f5d3a;color:#fff;border:1px solid #4c8a5a;border-radius:4px;padding:4px 8px;font:12px Arial,sans-serif;cursor:pointer}
      .gkw-modal{position:fixed;top:5vh;left:50%;transform:translateX(-50%);z-index:100000;width:min(640px,94vw);max-height:90vh;overflow:auto;background:#1d1f21;color:#eee;border:1px solid #4c8a5a;border-radius:6px;padding:12px;font:12px/1.4 Arial,sans-serif}
      .gkw-x{position:sticky;top:0;float:right;z-index:2;width:44px;height:44px;font-size:26px;line-height:1;background:#4c8a5a;color:#fff;border:0;border-radius:6px;cursor:pointer}
      .gkw-actions{position:sticky;bottom:-12px;background:#1d1f21;padding:8px 0;display:flex;gap:8px}
      .gkw-modal input,.gkw-modal select,.gkw-modal textarea{background:#2a2c2e;color:#eee;border:1px solid #555;padding:2px 4px;max-width:100%}
      .gkw-modal textarea{width:100%;box-sizing:border-box}#gkw-scan{font:11px/1.35 monospace;min-height:8em;background:#111;color:#cfd8d2}
      .gkw-field,.gkw-check{display:block;margin:5px 0}.gkw-box{border:1px solid #444;padding:6px;margin:8px 0}
      .gkw-tos{width:100%;border-collapse:collapse;margin:8px 0;font-size:11px}
      .gkw-tos th,.gkw-tos td{border:1px solid #4c8a5a;padding:4px 6px;text-align:left;vertical-align:top}
      .gkw-tos th{width:28%;color:#9fd3a8}.gkw-tos caption{text-align:left;margin-bottom:4px;color:#9fd3a8}
      .gkw-hint a{color:#9fd3a8}.gkw-actions{margin-top:8px;display:flex;gap:8px}.gkw-err{color:#ffb4a2}`;
    const st = document.createElement('style');
    st.textContent = css + `
      @media (max-width: 820px), (pointer: coarse) {
        #gkw-btn{top:calc(50% - 24px)!important;bottom:auto!important;right:max(8px,env(safe-area-inset-right))!important;transform:translateY(-50%)!important;min-height:44px!important;min-width:64px!important;z-index:100010!important;box-sizing:border-box!important}
        #gkw-quick{top:50%!important;bottom:auto!important;right:max(80px,calc(env(safe-area-inset-right) + 76px))!important;transform:translateY(-50%);width:min(240px,calc(100vw - 92px));max-height:80vh;overflow:auto;z-index:100011!important}
        #gkw-settings{z-index:100020!important}
      }

      #gkw-quick{position:fixed;right:10px;bottom:48px;z-index:100000;width:min(250px,85vw);box-sizing:border-box;padding:10px;background:#131d24!important;color:#eef5f1!important;border:1px solid #527b69;border-radius:8px;font:13px/1.4 Arial,sans-serif;display:grid;gap:6px}#gkw-quick button{background:#29483b!important;color:#fff!important;border:1px solid #617b79!important;border-radius:4px;padding:8px;min-height:36px;cursor:pointer}#gkw-quick p,#gkw-quick strong{color:#eef5f1!important;margin:0}#gkw-quick .gkw-quick-head{display:flex;align-items:center;justify-content:space-between;gap:8px}#gkw-quick .gkw-gear{flex:0 0 34px;min-height:34px;padding:3px;font-size:19px;line-height:1}
      #gkw-settings,#gkw-settings label,#gkw-settings h3,#gkw-settings strong,#gkw-settings p,#gkw-settings th,#gkw-settings td{color:#e7edf0!important}
      #gkw-settings{background:#131d24!important;border-color:#527b69!important;font-size:14px}
      #gkw-settings button,#gkw-settings input,#gkw-settings select,#gkw-settings textarea{color:#eef5f1!important;background:#24343c!important;border:1px solid #617b79!important;font-size:14px}
      #gkw-settings a{color:#a9e4c0!important;text-decoration:underline}
      #gkw-settings button{min-height:36px;padding:6px 10px}#gkw-settings .gkw-x{min-height:44px}
      .gkw-note,.gkw-hint,.gkw-why,.gkw-tos,.gkw-sub,.gkw-pop{font-size:13px!important;opacity:1!important}
      .gkw-pop{color:#f1f5f4!important}.gkw-badge{max-width:84px}.gkw-badge.gkw-full{max-width:100%}
      .gkw-row[data-gkw^="yellow"],.gkw-row[data-gkw*="|yellow|"]{outline-color:#b7a300!important}
      .gkw-row[data-gkw*="|yellow|"] .gkw-tint{background:rgba(240,228,66,.10)!important}
      #gkw-chip{font-size:12px;max-width:min(50vw,300px)}
      @media(max-width:420px){#gkw-chip{right:10px;bottom:48px;max-width:calc(100vw - 20px)}#gkw-settings{width:94vw;box-sizing:border-box}.gkw-pop{max-width:80vw}}
    `;
    document.head.appendChild(st);
  }

  let observer = null;
  function resumePageWork() {
    if (observer) return;
    observer = new MutationObserver((muts) => {
      const ours = (n) => n.nodeType === 1 && n.matches && (n.matches(OURS) || n.closest(OURS));
      const nodes = (m) => Array.from(m.addedNodes).concat(Array.from(m.removedNodes));
      if (muts.every((m) => (m.target.closest && m.target.closest(OURS)) || (nodes(m).length && nodes(m).every(ours)))) return;
      schedule();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    schedule();
  }
  function pausePageWork() {
    if (observer) { observer.disconnect(); observer = null; }
    if (scheduled) { clearTimeout(scheduled); scheduled = null; }
  }

  async function boot(force) {
    if (!isActivelyViewing() && !force) return;
    if (!state.settings.enabled) { clearDecorations(); updateChip(); return; }
    await verifyMembership(force);
    if (!state.member) { clearDecorations(); updateChip(); console.info(TAG, 'Inactive:', state.statusText); return; }
    await refresh(force);
  }

  function start() {
    ensureButton();
    try { injectCss(); } catch (e) { console.warn(TAG, 'Styles unavailable'); }
    try { bugReporter.prefillMail(); } catch (e) { /* ignore */ }
    if (!networkAvailable) { state.statusText='Userscript network permission unavailable'; updateChip(); return; }
    if (typeof GM_registerMenuCommand === 'function') GM_registerMenuCommand('Grassy Knoll War Targets settings', openSettings);
    if (typeof GM_registerMenuCommand === 'function') GM_registerMenuCommand('Grassy Knoll War Targets: Report a bug', function () { bugReporter.openReport(); });
    try { bugReporter.prefillMail(); } catch (e) { /* ignore */ }
    window.addEventListener('hashchange', function () { try { bugReporter.prefillMail(); } catch (e) { /* ignore */ } schedule(); });
    // Mutation observer handles newly rendered rows; scrolling alone does not require a full scan.
    document.addEventListener('click', (ev) => {
      if (ev.target && ev.target.closest && ev.target.closest(OURS)) return;
      schedule();
      setTimeout(schedule, 800);
      setTimeout(schedule, 2500);
    }, true);
    document.addEventListener('visibilitychange', () => {
      if (isActivelyViewing() && pageKind()) { resumePageWork(); boot(false); } else pausePageWork();
    });
    // Status refresh only while you are looking at the page; every call is cached and capped.
    setInterval(() => { if (isActivelyViewing() && pageKind() && state.member) boot(false); }, Math.max(30, state.settings.statusRefreshSec) * 1000);
    if (!pageKind()) return; // quick menu searches are user-initiated on other pages
    if (isActivelyViewing()) resumePageWork();
    boot(false).catch(()=>{state.statusText='Startup failed; open GK War settings and save to retry';updateChip();});
  }

  if(document.body) start(); else document.addEventListener('DOMContentLoaded',start,{once:true});
})();

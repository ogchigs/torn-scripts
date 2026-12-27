// ==UserScript==
// @name         Deepwater NPC Loot
// @namespace    https://github.com/ogchigs/torn-scripts
// @version      1.0.0
// @description  Live synced NPC Loot timers, in-game alerts, and pop-up attack menu for Torn City.
// @author       OGChigs
// @match        https://www.torn.com/*
// @match        https://torn.com/*
// @downloadURL  https://raw.githubusercontent.com/ogchigs/torn-scripts/main/deepwater-npc-loot.user.js
// @updateURL    https://raw.githubusercontent.com/ogchigs/torn-scripts/main/deepwater-npc-loot.user.js
// @connect      deepwater-discord-bot.grassyknoll.workers.dev
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_setClipboard
// @grant        GM_registerMenuCommand
// @run-at       document-idle
// ==/UserScript==

// Deepwater NPC Loot: shows the same NPC Loot timers as the Deepwater Services #npc-loot-timers board.
// No Torn API key is needed. Display and alerts only: it never clicks, attacks, or submits anything on Torn.
// Works with Tampermonkey, Violentmonkey, and Torn PDA (GM_* shims, PDA_httpGet, or fetch + localStorage).

(function () {
  'use strict';

  // =====================================================================
  // CORE: pure helpers (also loaded by the Node verification test)
  // =====================================================================
  var Core = (function () {
    var VERSION = '1.0.0';
    var SCRIPT_NAME = 'Deepwater NPC Loot';
    var FEED_URL = 'https://deepwater-discord-bot.grassyknoll.workers.dev/api/npc-loot/public';
    var BUG_REPORT_URL = 'https://deepwater-discord-bot.grassyknoll.workers.dev/api/bug-report';
    var BUG_REPORT_MAIL_URL = 'https://www.torn.com/messages.php#/p=compose&XID=2133812';
    var ROMAN = { 1: 'I', 2: 'II', 3: 'III', 4: 'IV', 5: 'V' };
    var LEVEL_START_MIN = { 1: 0, 2: 30, 3: 90, 4: 210, 5: 450 };
    var KNOWN_IDS = [4, 15, 19, 20, 21, 10, 17, 23, 100, 101, 102, 103, 104];
    var LEAD_CHOICES = [
      { value: 600, label: '10 min' },
      { value: 300, label: '5 min' },
      { value: 120, label: '2 min' },
      { value: 0, label: 'Level IV only' },
      { value: -1, label: 'Off' },
    ];
    var DEFAULT_SETTINGS = {
      lead: 600,
      autoOpen: true,
      chime: false,
      newTab: false,
      muted: {},
      collapsed: false,
      pos: null,
    };
    // How long after Loot Level IV starts an "at Level IV" alert may still fire (late page loads stay quiet).
    var AT4_GRACE_SECONDS = 10 * 60;

    function toNum(v) {
      var n = Number(v);
      return isFinite(n) && n > 0 ? Math.floor(n) : null;
    }

    function attackUrl(id) {
      return 'https://www.torn.com/loader.php?sid=attack&user2ID=' + Number(id);
    }
    function profileUrl(id) {
      return 'https://www.torn.com/profiles.php?XID=' + Number(id);
    }

    // Validates and normalizes the public feed. Returns null when the payload is not usable.
    function parseFeed(data) {
      if (typeof data === 'string') {
        try { data = JSON.parse(data); } catch (e) { return null; }
      }
      if (!data || typeof data !== 'object' || data.ok !== true || !Array.isArray(data.npcs)) return null;
      var npcs = [];
      for (var i = 0; i < data.npcs.length && i < 20; i++) {
        var n = data.npcs[i];
        if (!n || typeof n !== 'object') continue;
        var id = Number(n.id);
        if (KNOWN_IDS.indexOf(id) === -1) continue;
        var hospital = n.state === 'Hospital';
        var level = !hospital && Number(n.level) >= 1 && Number(n.level) <= 5 ? Number(n.level) : null;
        var clearTs = toNum(n.clearTs);
        var level4Ts = toNum(n.level4Ts) || (clearTs ? clearTs + LEVEL_START_MIN[4] * 60 : null);
        var level5Ts = toNum(n.level5Ts) || (clearTs ? clearTs + LEVEL_START_MIN[5] * 60 : null);
        npcs.push({
          id: id,
          name: String(n.name || ('NPC ' + id)).slice(0, 40),
          hospital: hospital,
          level: level,
          clearTs: clearTs,
          nextLevel: Number(n.nextLevel) >= 1 && Number(n.nextLevel) <= 5 ? Number(n.nextLevel) : null,
          nextLevelTs: toNum(n.nextLevelTs),
          level4Ts: level4Ts,
          level5Ts: level5Ts,
        });
      }
      // Keep the synced attack order (soonest Loot Level IV first), same as the Discord board.
      npcs.sort(function (a, b) {
        var ka = a.level4Ts || Number.MAX_SAFE_INTEGER;
        var kb = b.level4Ts || Number.MAX_SAFE_INTEGER;
        return ka - kb || a.id - b.id;
      });
      var nextId = Number(data.nextTargetId);
      if (!npcs.some(function (n) { return n.id === nextId; })) nextId = npcs.length ? npcs[0].id : null;
      return {
        updatedAt: toNum(data.updatedAt) || 0,
        serverTime: toNum(data.serverTime) || 0,
        stale: data.stale === true,
        nextTargetId: nextId || null,
        npcs: npcs,
      };
    }

    // Current loot level, advanced locally between feed refreshes.
    function currentLevel(npc, now) {
      if (!npc) return null;
      if (npc.hospital) {
        if (npc.clearTs && now >= npc.clearTs) return levelFromClear(npc.clearTs, now);
        return null;
      }
      if (npc.clearTs && npc.level) return Math.max(npc.level, levelFromClear(npc.clearTs, now) || npc.level);
      return npc.level;
    }

    function levelFromClear(clearTs, now) {
      if (!clearTs || now < clearTs) return null;
      var mins = (now - clearTs) / 60;
      if (mins < 30) return 1;
      if (mins < 90) return 2;
      if (mins < 210) return 3;
      if (mins < 450) return 4;
      return 5;
    }

    function inHospitalNow(npc, now) {
      return !!(npc && npc.hospital && !(npc.clearTs && now >= npc.clearTs));
    }

    function levelLabel(npc, now) {
      if (inHospitalNow(npc, now)) return 'Hospital';
      var lvl = currentLevel(npc, now);
      return lvl ? 'Level ' + ROMAN[lvl] : 'Okay';
    }

    // Next level change for this NPC: { level, at } or null.
    function nextChange(npc, now) {
      if (!npc) return null;
      if (inHospitalNow(npc, now)) return npc.clearTs ? { level: 1, at: npc.clearTs } : null;
      if (!npc.clearTs) return null;
      var lvl = currentLevel(npc, now) || 1;
      if (lvl >= 5) return null;
      return { level: lvl + 1, at: npc.clearTs + LEVEL_START_MIN[lvl + 1] * 60 };
    }

    function isReady(npc, now) {
      var lvl = currentLevel(npc, now);
      return !inHospitalNow(npc, now) && lvl >= 4;
    }

    // Next NPC to go for: one already at Level IV/V (first in attack order), otherwise the soonest upcoming Level IV.
    function nextTarget(feed, now) {
      if (!feed || !feed.npcs.length) return null;
      for (var i = 0; i < feed.npcs.length; i++) if (isReady(feed.npcs[i], now)) return feed.npcs[i];
      var best = null;
      for (var j = 0; j < feed.npcs.length; j++) {
        var n = feed.npcs[j];
        if (n.level4Ts && n.level4Ts > now && (!best || n.level4Ts < best.level4Ts)) best = n;
      }
      return best || feed.npcs[0];
    }

    function formatDuration(seconds) {
      var s = Math.max(0, Math.floor(Number(seconds) || 0));
      var h = Math.floor(s / 3600);
      var m = Math.floor((s % 3600) / 60);
      var sec = s % 60;
      var pad = function (x) { return (x < 10 ? '0' : '') + x; };
      if (h > 0) return h + ':' + pad(m) + ':' + pad(sec);
      return m + ':' + pad(sec);
    }

    function formatClock(ts) {
      if (!ts) return '';
      try {
        return new Date(ts * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      } catch (e) {
        return '';
      }
    }

    function cycleKey(npc) {
      return npc.id + ':' + (npc.clearTs || npc.level4Ts || 0);
    }

    // Works out which alerts are due now. fired is a map of alert keys already shown (shared across tabs).
    // Returns [{ key, kind: 'pre4' | 'at4', npc }].
    function dueAlerts(feed, settings, now, fired) {
      var out = [];
      if (!feed || !settings || settings.lead === -1) return out;
      fired = fired || {};
      var lead = Number(settings.lead) || 0;
      for (var i = 0; i < feed.npcs.length; i++) {
        var npc = feed.npcs[i];
        if (!npc.level4Ts) continue;
        if (settings.muted && settings.muted[npc.id]) continue;
        var cycle = cycleKey(npc);
        var preKey = cycle + ':pre4';
        var atKey = cycle + ':at4';
        var l4 = npc.level4Ts;
        if (lead > 0 && !fired[preKey] && now >= l4 - lead && now < l4 && !isReady(npc, now)) {
          out.push({ key: preKey, kind: 'pre4', npc: npc });
        }
        if (!fired[atKey] && now >= l4 && now - l4 <= AT4_GRACE_SECONDS && !inHospitalNow(npc, now)) {
          out.push({ key: atKey, kind: 'at4', npc: npc });
        }
      }
      return out;
    }

    // Removes fired-alert records older than 3 days.
    function pruneFired(fired, now) {
      var out = {};
      fired = fired && typeof fired === 'object' ? fired : {};
      for (var k in fired) {
        if (Object.prototype.hasOwnProperty.call(fired, k) && now - Number(fired[k]) < 3 * 24 * 3600) out[k] = fired[k];
      }
      return out;
    }

    function normalizeSettings(raw) {
      var s = raw && typeof raw === 'object' ? raw : {};
      var lead = Number(s.lead);
      var okLead = LEAD_CHOICES.some(function (c) { return c.value === lead; });
      var muted = {};
      if (s.muted && typeof s.muted === 'object') {
        for (var k in s.muted) if (Object.prototype.hasOwnProperty.call(s.muted, k) && s.muted[k]) muted[Number(k)] = true;
      }
      var pos = null;
      if (s.pos && isFinite(Number(s.pos.left)) && isFinite(Number(s.pos.top))) pos = { left: Number(s.pos.left), top: Number(s.pos.top) };
      return {
        lead: okLead ? lead : DEFAULT_SETTINGS.lead,
        autoOpen: s.autoOpen === undefined ? DEFAULT_SETTINGS.autoOpen : !!s.autoOpen,
        chime: !!s.chime,
        newTab: !!s.newTab,
        muted: muted,
        collapsed: !!s.collapsed,
        pos: pos,
      };
    }

    function redactBugText(value) {
      var s;
      if (value == null) return '';
      if (typeof value === 'string') s = value;
      else { try { s = JSON.stringify(value); } catch (e) { s = String(value); } }
      s = s.replace(/([?&#])(key|api[_-]?key|apikey|token|secret|rfc|authorization)=([^&#\s]*)/gi, '$1$2=[redacted]');
      s = s.replace(/\b(key|api[_-]?key|apikey|token|secret|rfc)=([^&#\s]*)/gi, '$1=[redacted]');
      s = s.replace(/(Authorization\s*:\s*(?:ApiKey|Bearer)\s+)[^\s]+/gi, '$1[redacted]');
      s = s.replace(/\bBearer\s+[A-Za-z0-9._~+\/=-]{8,}/gi, 'Bearer [redacted]');
      s = s.replace(/\bApiKey\s+[A-Za-z0-9._~+\/=-]{8,}/g, 'ApiKey [redacted]');
      s = s.replace(/https?:\/\/[^\s"'<>]*(?:webhook|hooks\.slack\.com|discord(?:app)?\.com\/api\/webhooks)[^\s"'<>]*/gi, '[webhook redacted]');
      s = s.replace(/\b(?:cookie|set-cookie)\s*[:=]\s*[^\n;]+/gi, 'cookie=[redacted]');
      s = s.replace(/\b[A-Za-z0-9]{16}\b/g, function (m) { return /\d/.test(m) && /[A-Za-z]/.test(m) ? '[redacted]' : m; });
      return s;
    }

    function buildDiagnostics(info) {
      var i = info || {};
      var lines = [
        '--- ' + SCRIPT_NAME + ' DIAGNOSTICS ---',
        'What happened: ' + (i.description ? String(i.description) : '(describe briefly here)'),
        'script: ' + SCRIPT_NAME + ' v' + VERSION,
        'time: ' + new Date().toISOString(),
        'page: ' + redactBugText(i.page || ''),
        'browser: ' + redactBugText(i.userAgent || ''),
        'platform: ' + (i.pda ? 'Torn PDA' : 'browser') + ', storage: ' + (i.storageBackend || 'unknown'),
        'viewport: ' + (i.viewport || ''),
        'feed: ' + (i.feedSummary || 'not loaded'),
        'settings: ' + redactBugText(i.settings || {}),
        'recent_errors: ' + redactBugText((i.recentErrors || []).slice(-8)),
        '--- END DIAGNOSTICS ---',
      ];
      return redactBugText(lines.join('\n'));
    }

    function buildBugReportPayload(input) {
      var i = input || {};
      var payload = {
        script: SCRIPT_NAME,
        version: VERSION,
        description: redactBugText(i.description || '').trim().slice(0, 1000),
        diagnostics: redactBugText(i.diagnostics || '').slice(0, 8000),
      };
      var player = redactBugText(i.player || '').trim().slice(0, 80);
      if (player) payload.player = player;
      return payload;
    }

    function interpretBugReportResponse(status, bodyText) {
      var data = null;
      try { data = bodyText ? JSON.parse(String(bodyText)) : null; } catch (e) { data = null; }
      var code = Number(status) || 0;
      if (code === 200 && data && data.ok === true && data.reportId) {
        return { ok: true, message: 'Bug report sent (' + String(data.reportId) + '). Thank you!' };
      }
      if (code === 429) return { ok: false, message: 'Too many reports right now. Use Copy or Torn Mail instead.' };
      return { ok: false, message: 'Could not send the bug report. Use Copy or Torn Mail instead.' };
    }

    return {
      VERSION: VERSION,
      SCRIPT_NAME: SCRIPT_NAME,
      FEED_URL: FEED_URL,
      BUG_REPORT_URL: BUG_REPORT_URL,
      BUG_REPORT_MAIL_URL: BUG_REPORT_MAIL_URL,
      ROMAN: ROMAN,
      LEAD_CHOICES: LEAD_CHOICES,
      DEFAULT_SETTINGS: DEFAULT_SETTINGS,
      attackUrl: attackUrl,
      profileUrl: profileUrl,
      parseFeed: parseFeed,
      currentLevel: currentLevel,
      inHospitalNow: inHospitalNow,
      levelLabel: levelLabel,
      nextChange: nextChange,
      isReady: isReady,
      nextTarget: nextTarget,
      formatDuration: formatDuration,
      formatClock: formatClock,
      cycleKey: cycleKey,
      dueAlerts: dueAlerts,
      pruneFired: pruneFired,
      normalizeSettings: normalizeSettings,
      redactBugText: redactBugText,
      buildDiagnostics: buildDiagnostics,
      buildBugReportPayload: buildBugReportPayload,
      interpretBugReportResponse: interpretBugReportResponse,
    };
  })();

  if (typeof module !== 'undefined' && module.exports) module.exports = Core;
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  // =====================================================================
  // STORAGE (GM_* with localStorage fallback for Torn PDA)
  // =====================================================================
  var PREFIX = 'dw-loot:';
  var storageBackend = 'localStorage';
  function lsGet(key) {
    try {
      var raw = window.localStorage.getItem(PREFIX + key);
      return raw == null ? undefined : JSON.parse(raw);
    } catch (e) { return undefined; }
  }
  function lsSet(key, value) {
    try { window.localStorage.setItem(PREFIX + key, JSON.stringify(value)); } catch (e) { /* quota */ }
  }
  function storeGet(key, fallback) {
    try {
      if (typeof GM_getValue === 'function') {
        storageBackend = 'GM';
        var v = GM_getValue(PREFIX + key, undefined);
        if (v !== undefined) return v;
      }
    } catch (e) { /* fall through */ }
    var lv = lsGet(key);
    return lv === undefined ? fallback : lv;
  }
  function storeSet(key, value) {
    lsSet(key, value); // mirrored so other tabs can dedupe alerts through localStorage
    try {
      if (typeof GM_setValue === 'function') { GM_setValue(PREFIX + key, value); storageBackend = 'GM'; }
    } catch (e) { /* ignore */ }
  }
  // Alert dedupe is always read from localStorage so every open tab sees the same record.
  function firedGet() {
    var v = lsGet('fired');
    if (v === undefined) v = storeGet('fired', {});
    return v && typeof v === 'object' ? v : {};
  }
  function firedSet(v) { storeSet('fired', v); }

  // =====================================================================
  // NETWORK (GM_xmlhttpRequest, then PDA_httpGet, then fetch)
  // =====================================================================
  function gmRequest() {
    if (typeof GM_xmlhttpRequest === 'function') return GM_xmlhttpRequest;
    try { if (typeof GM !== 'undefined' && GM) return GM.xmlHttpRequest || GM.xmlhttpRequest || null; } catch (e) { /* ignore */ }
    return null;
  }

  function httpRequest(method, url, body) {
    var gm = gmRequest();
    if (gm) {
      return new Promise(function (resolve, reject) {
        try {
          gm({
            method: method,
            url: url,
            headers: body ? { 'Content-Type': 'application/json', Accept: 'application/json' } : { Accept: 'application/json' },
            data: body || undefined,
            timeout: 15000,
            anonymous: true,
            onload: function (res) { resolve({ status: res.status, text: res.responseText }); },
            onerror: function () { reject(new Error('network error')); },
            ontimeout: function () { reject(new Error('timeout')); },
          });
        } catch (e) { reject(e); }
      }).catch(function (err) { return httpFallback(method, url, body, err); });
    }
    return httpFallback(method, url, body, null);
  }

  function httpFallback(method, url, body, priorErr) {
    if (method === 'GET' && typeof PDA_httpGet === 'function') {
      return new Promise(function (resolve, reject) {
        try {
          PDA_httpGet({
            url: url,
            headers: { Accept: 'application/json' },
            onload: function (res) { resolve({ status: res.status || 200, text: typeof res.responseText === 'string' ? res.responseText : JSON.stringify(res.responseText || res) }); },
            onerror: function () { reject(new Error('network error')); },
          });
        } catch (e) { reject(e); }
      }).catch(function () { return httpFetch(method, url, body, priorErr); });
    }
    return httpFetch(method, url, body, priorErr);
  }

  function httpFetch(method, url, body, priorErr) {
    if (typeof fetch !== 'function') return Promise.reject(priorErr || new Error('no network method'));
    return fetch(url, {
      method: method,
      headers: body ? { 'Content-Type': 'application/json' } : { Accept: 'application/json' },
      body: body || undefined,
      credentials: 'omit',
      cache: 'no-store',
    }).then(function (res) {
      return res.text().then(function (text) { return { status: res.status, text: text }; });
    });
  }

  // =====================================================================
  // UI
  // =====================================================================
  var CSS = [
    '.dw-loot-pill,.dw-loot-menu,.dw-loot-toast,.dw-loot-bug{font-family:Arial,Helvetica,sans-serif;box-sizing:border-box;color:#f3f4f6}',
    '.dw-loot-pill *,.dw-loot-menu *,.dw-loot-toast *,.dw-loot-bug *{box-sizing:border-box}',
    '.dw-loot-pill{position:fixed;z-index:99990;right:12px;bottom:84px;display:flex;align-items:center;gap:8px;padding:8px 12px;border-radius:999px;background:#141a21;border:1px solid #b7791f;box-shadow:0 4px 14px rgba(0,0,0,.45);cursor:pointer;user-select:none;-webkit-user-select:none;touch-action:none;font-size:13px;line-height:1.2;max-width:calc(100vw - 24px)}',
    '.dw-loot-pill.dw-loot-soon{border-color:#f59e0b;background:#2a1f0c}',
    '.dw-loot-pill.dw-loot-ready{border-color:#22c55e;background:#0d2417;animation:dw-loot-pulse 1.6s ease-in-out infinite}',
    '@keyframes dw-loot-pulse{0%,100%{box-shadow:0 0 0 0 rgba(34,197,94,.55)}50%{box-shadow:0 0 0 7px rgba(34,197,94,0)}}',
    '.dw-loot-pill .dw-loot-dot{width:9px;height:9px;border-radius:50%;background:#f59e0b;flex:none}',
    '.dw-loot-pill.dw-loot-ready .dw-loot-dot{background:#22c55e}',
    '.dw-loot-pill .dw-loot-pill-name{font-weight:bold;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:120px}',
    '.dw-loot-pill .dw-loot-pill-time{font-variant-numeric:tabular-nums;color:#fcd34d;white-space:nowrap}',
    '.dw-loot-pill.dw-loot-ready .dw-loot-pill-time{color:#86efac}',
    '.dw-loot-pill .dw-loot-pill-hide{background:none;border:none;color:#9ca3af;font-size:14px;padding:0 0 0 4px;cursor:pointer;line-height:1}',
    '.dw-loot-pill.dw-loot-collapsed{padding:8px 10px}',
    '.dw-loot-pill.dw-loot-collapsed .dw-loot-pill-name,.dw-loot-pill.dw-loot-collapsed .dw-loot-pill-time,.dw-loot-pill.dw-loot-collapsed .dw-loot-pill-hide{display:none}',
    '.dw-loot-backdrop{position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:99991}',
    '.dw-loot-menu{position:fixed;z-index:99992;top:50%;left:50%;transform:translate(-50%,-50%);width:min(520px,calc(100vw - 16px));max-height:calc(100vh - 32px);overflow:auto;background:#11161c;border:1px solid #b7791f;border-radius:12px;box-shadow:0 10px 30px rgba(0,0,0,.6);font-size:13px}',
    '.dw-loot-head{display:flex;align-items:center;justify-content:space-between;padding:12px 14px;border-bottom:1px solid #2a323c;position:sticky;top:0;background:#11161c;z-index:1}',
    '.dw-loot-title{font-size:16px;font-weight:bold;color:#fbbf24;margin:0}',
    '.dw-loot-x{background:none;border:none;color:#d1d5db;font-size:22px;cursor:pointer;line-height:1;padding:4px 6px}',
    '.dw-loot-callout{margin:12px 14px 4px;padding:10px 12px;border-radius:10px;background:#1d2530;border-left:4px solid #f59e0b}',
    '.dw-loot-callout.dw-loot-ready{border-left-color:#22c55e}',
    '.dw-loot-callout-label{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:#9ca3af}',
    '.dw-loot-callout-main{font-size:16px;font-weight:bold;margin-top:2px}',
    '.dw-loot-callout-sub{color:#d1d5db;margin-top:2px;font-variant-numeric:tabular-nums}',
    '.dw-loot-list{padding:6px 14px}',
    '.dw-loot-row{display:flex;align-items:center;gap:10px;padding:9px 0;border-bottom:1px solid #232b34}',
    '.dw-loot-row:last-child{border-bottom:none}',
    '.dw-loot-row.dw-loot-muted{opacity:.5}',
    '.dw-loot-order{width:20px;color:#9ca3af;text-align:center;flex:none}',
    '.dw-loot-info{flex:1;min-width:0}',
    '.dw-loot-name{font-weight:bold;font-size:14px}',
    '.dw-loot-id{color:#9ca3af;font-weight:normal}',
    '.dw-loot-badge{display:inline-block;margin-left:6px;padding:1px 7px;border-radius:999px;font-size:11px;background:#374151;color:#e5e7eb;vertical-align:middle}',
    '.dw-loot-badge.dw-loot-hosp{background:#3b2a4a;color:#e9d5ff}',
    '.dw-loot-badge.dw-loot-ready{background:#14532d;color:#bbf7d0}',
    '.dw-loot-times{color:#cbd5e1;margin-top:3px;font-variant-numeric:tabular-nums;font-size:12px}',
    '.dw-loot-attack{flex:none;display:inline-flex;align-items:center;justify-content:center;min-height:40px;min-width:84px;padding:0 14px;border-radius:8px;background:#d97706;color:#111!important;font-weight:bold;text-decoration:none!important;border:none;cursor:pointer}',
    '.dw-loot-attack:hover{background:#f59e0b}',
    '.dw-loot-row.dw-loot-ready .dw-loot-attack{background:#16a34a;color:#fff!important}',
    '.dw-loot-profile{flex:none;display:inline-flex;align-items:center;justify-content:center;width:36px;height:40px;border-radius:8px;border:1px solid #3b4654;color:#d1d5db!important;text-decoration:none!important;font-size:16px}',
    '.dw-loot-foot{padding:8px 14px 12px;color:#9ca3af;font-size:11px;display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap}',
    '.dw-loot-settings{margin:6px 14px 10px;border:1px solid #2a323c;border-radius:10px}',
    '.dw-loot-settings>summary{cursor:pointer;padding:10px 12px;font-weight:bold;color:#fcd34d;list-style:none}',
    '.dw-loot-settings>summary::-webkit-details-marker{display:none}',
    '.dw-loot-settings-body{padding:0 12px 12px;display:flex;flex-direction:column;gap:10px}',
    '.dw-loot-field{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}',
    '.dw-loot-field label,.dw-loot-check{display:flex;align-items:center;gap:8px;cursor:pointer}',
    '.dw-loot-check input{width:18px;height:18px}',
    '.dw-loot-select{background:#1d2530;color:#f3f4f6;border:1px solid #3b4654;border-radius:6px;padding:6px 8px;font-size:13px}',
    '.dw-loot-watch{display:flex;flex-wrap:wrap;gap:6px 14px}',
    '.dw-loot-btn{min-height:36px;padding:0 12px;border-radius:8px;border:1px solid #4a5f6e;background:#2d3e4b;color:#f4f7f8;cursor:pointer;font-size:13px;display:inline-flex;align-items:center;text-decoration:none!important}',
    '.dw-loot-btn-primary{background:#d97706;border-color:#d97706;color:#111;font-weight:bold}',
    '.dw-loot-toast{position:fixed;z-index:99993;top:12px;left:50%;transform:translateX(-50%);width:min(460px,calc(100vw - 16px));background:#1c1608;border:1px solid #f59e0b;border-radius:12px;padding:12px 14px;box-shadow:0 8px 24px rgba(0,0,0,.55);font-size:13px}',
    '.dw-loot-toast.dw-loot-ready{background:#0d2417;border-color:#22c55e}',
    '.dw-loot-toast-title{font-weight:bold;font-size:14px;cursor:pointer}',
    '.dw-loot-toast-sub{margin-top:3px;color:#e5e7eb;font-variant-numeric:tabular-nums}',
    '.dw-loot-toast-actions{display:flex;gap:8px;margin-top:10px;flex-wrap:wrap}',
    '.dw-loot-bug{position:fixed;inset:0;z-index:99995;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;padding:10px}',
    '.dw-loot-bug-box{width:min(520px,100%);max-height:calc(100vh - 20px);overflow:auto;background:#11161c;border:1px solid #4a5f6e;border-radius:12px;padding:14px;display:flex;flex-direction:column;gap:10px;font-size:13px}',
    '.dw-loot-bug textarea{width:100%;background:#1d2530;color:#f3f4f6;border:1px solid #3b4654;border-radius:8px;padding:8px;font-size:13px;font-family:inherit}',
    '.dw-loot-bug-report{font-family:Consolas,Menlo,monospace!important;font-size:11px!important}',
    '.dw-loot-bug-row{display:flex;gap:8px;flex-wrap:wrap}',
    '@media (max-width:600px){.dw-loot-pill{right:8px;bottom:72px;padding:7px 10px;font-size:12px}.dw-loot-menu{top:auto;bottom:8px;transform:translate(-50%,0);max-height:calc(100vh - 24px)}.dw-loot-attack{min-width:74px;padding:0 10px}}',
  ].join('\n');

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = String(text);
    return e;
  }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }

  var isPda = false;
  try { isPda = !!(window.flutter_inappwebview || typeof PDA_httpGet === 'function' || /TornPDA|tornpda/i.test(navigator.userAgent || '')); } catch (e) { isPda = false; }
  function isMobile() { return isPda || window.innerWidth <= 600 || ('ontouchstart' in window && window.innerWidth <= 900); }

  var settings = Core.normalizeSettings(storeGet('settings', {}));
  var feed = Core.parseFeed(storeGet('feed', null));
  var clockOffset = 0; // server seconds minus local seconds
  var lastFetchOk = feed ? true : null;
  var lastError = '';
  var recentErrors = [];
  var pill, menu, backdrop, toast;
  var menuOpen = false;
  var toastState = null; // { alert, auto }
  var audioCtx = null;

  function nowSec() { return Math.floor(Date.now() / 1000) + clockOffset; }

  function saveSettings() { storeSet('settings', settings); }

  function noteError(msg) {
    recentErrors.push(new Date().toISOString() + ' ' + Core.redactBugText(String(msg || '')).slice(0, 200));
    if (recentErrors.length > 12) recentErrors.shift();
  }

  function injectCss() {
    if (document.getElementById('dw-loot-style')) return;
    var s = el('style');
    s.id = 'dw-loot-style';
    s.textContent = CSS;
    (document.head || document.documentElement).appendChild(s);
  }

  function applyLinkTarget(a) {
    if (settings.newTab) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
    else { a.removeAttribute('target'); a.removeAttribute('rel'); }
  }

  // ---------- pill ----------
  function buildPill() {
    pill = el('div', 'dw-loot-pill');
    pill.setAttribute('role', 'button');
    pill.setAttribute('tabindex', '0');
    pill.setAttribute('aria-label', 'Open NPC Loot Attack Menu');
    pill.appendChild(el('span', 'dw-loot-dot'));
    pill.appendChild(el('span', 'dw-loot-pill-name', 'NPC Loot'));
    pill.appendChild(el('span', 'dw-loot-pill-time', ''));
    var hide = el('button', 'dw-loot-pill-hide', '\u2013');
    hide.type = 'button';
    hide.title = 'Shrink';
    hide.setAttribute('aria-label', 'Shrink NPC Loot pill');
    hide.addEventListener('click', function (ev) {
      ev.stopPropagation();
      settings.collapsed = true;
      saveSettings();
      renderPill();
    });
    pill.appendChild(hide);
    document.body.appendChild(pill);
    placePill();
    enableDrag();
    pill.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); pillActivate(); }
    });
  }

  function pillActivate() {
    if (settings.collapsed) {
      settings.collapsed = false;
      saveSettings();
      renderPill();
      return;
    }
    openMenu();
  }

  function placePill() {
    if (!pill) return;
    pill.classList.toggle('dw-loot-collapsed', !!settings.collapsed);
    if (settings.pos && !isMobile()) {
      var maxLeft = Math.max(0, window.innerWidth - pill.offsetWidth - 4);
      var maxTop = Math.max(0, window.innerHeight - pill.offsetHeight - 4);
      pill.style.left = Math.min(Math.max(0, settings.pos.left), maxLeft) + 'px';
      pill.style.top = Math.min(Math.max(0, settings.pos.top), maxTop) + 'px';
      pill.style.right = 'auto';
      pill.style.bottom = 'auto';
    } else {
      pill.style.left = '';
      pill.style.top = '';
      pill.style.right = '';
      pill.style.bottom = '';
    }
  }

  function enableDrag() {
    var start = null;
    var moved = false;
    pill.addEventListener('pointerdown', function (ev) {
      if (isMobile() || ev.button !== 0) return;
      var r = pill.getBoundingClientRect();
      start = { x: ev.clientX, y: ev.clientY, left: r.left, top: r.top };
      moved = false;
    });
    window.addEventListener('pointermove', function (ev) {
      if (!start) return;
      var dx = ev.clientX - start.x;
      var dy = ev.clientY - start.y;
      if (!moved && Math.abs(dx) + Math.abs(dy) < 5) return;
      moved = true;
      settings.pos = { left: start.left + dx, top: start.top + dy };
      placePill();
    });
    window.addEventListener('pointerup', function () {
      if (!start) return;
      start = null;
      if (moved) saveSettings();
    });
    pill.addEventListener('click', function (ev) {
      if (moved) { moved = false; ev.preventDefault(); return; }
      pillActivate();
    });
    window.addEventListener('resize', placePill);
  }

  function renderPill() {
    if (!pill) return;
    var now = nowSec();
    var nameEl = pill.querySelector('.dw-loot-pill-name');
    var timeEl = pill.querySelector('.dw-loot-pill-time');
    pill.classList.remove('dw-loot-soon', 'dw-loot-ready');
    pill.classList.toggle('dw-loot-collapsed', !!settings.collapsed);
    if (!feed || !feed.npcs.length) {
      nameEl.textContent = 'NPC Loot';
      timeEl.textContent = lastFetchOk === false ? 'offline' : '\u2026';
      return;
    }
    var t = Core.nextTarget(feed, now);
    nameEl.textContent = t.name;
    if (Core.isReady(t, now)) {
      pill.classList.add('dw-loot-ready');
      timeEl.textContent = 'Loot ' + Core.levelLabel(t, now).replace('Level', 'Lvl');
    } else if (t.level4Ts) {
      var left = t.level4Ts - now;
      timeEl.textContent = 'L4 in ' + Core.formatDuration(left);
      if (settings.lead > 0 && left <= settings.lead) pill.classList.add('dw-loot-soon');
    } else {
      timeEl.textContent = Core.levelLabel(t, now);
    }
    pill.title = 'NPC Loot: ' + t.name + ' [' + t.id + ']. Click for the attack menu.';
  }

  // ---------- attack menu ----------
  function buildMenu() {
    backdrop = el('div', 'dw-loot-backdrop');
    backdrop.hidden = true;
    backdrop.addEventListener('click', closeMenu);
    document.body.appendChild(backdrop);

    menu = el('div', 'dw-loot-menu');
    menu.hidden = true;
    menu.setAttribute('role', 'dialog');
    menu.setAttribute('aria-label', 'NPC Loot Attack Menu');

    var head = el('div', 'dw-loot-head');
    head.appendChild(el('div', 'dw-loot-title', 'NPC Loot Attack Menu'));
    var x = el('button', 'dw-loot-x', '\u00d7');
    x.type = 'button';
    x.setAttribute('aria-label', 'Close');
    x.addEventListener('click', closeMenu);
    head.appendChild(x);
    menu.appendChild(head);

    var callout = el('div', 'dw-loot-callout');
    callout.setAttribute('data-dw', 'callout');
    callout.appendChild(el('div', 'dw-loot-callout-label', 'Next target'));
    callout.appendChild(el('div', 'dw-loot-callout-main', ''));
    callout.appendChild(el('div', 'dw-loot-callout-sub', ''));
    menu.appendChild(callout);

    var list = el('div', 'dw-loot-list');
    list.setAttribute('data-dw', 'list');
    menu.appendChild(list);

    menu.appendChild(buildSettings());

    var foot = el('div', 'dw-loot-foot');
    var sync = el('span');
    sync.setAttribute('data-dw', 'sync');
    foot.appendChild(sync);
    foot.appendChild(el('span', 'dw-loot-brand', 'Deepwater Services'));
    menu.appendChild(foot);

    document.body.appendChild(menu);
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && menuOpen) closeMenu();
    });
  }

  function buildSettings() {
    var d = el('details', 'dw-loot-settings');
    d.appendChild(el('summary', null, '\u2699 Alerts & Settings'));
    var body = el('div', 'dw-loot-settings-body');

    var leadField = el('div', 'dw-loot-field');
    var leadLabel = el('label', null, 'Warn me before Loot Level IV');
    var sel = el('select', 'dw-loot-select');
    sel.id = 'dw-loot-lead';
    leadLabel.htmlFor = sel.id;
    Core.LEAD_CHOICES.forEach(function (c) {
      var o = el('option', null, c.label);
      o.value = String(c.value);
      sel.appendChild(o);
    });
    sel.value = String(settings.lead);
    sel.addEventListener('change', function () {
      settings.lead = Number(sel.value);
      saveSettings();
      renderPill();
    });
    leadField.appendChild(leadLabel);
    leadField.appendChild(sel);
    body.appendChild(leadField);

    body.appendChild(checkRow('Auto-open this menu when an NPC enters my alert window', settings.autoOpen, function (v) { settings.autoOpen = v; }));
    body.appendChild(checkRow('Play a gentle chime with alerts', settings.chime, function (v) { settings.chime = v; if (v) chime(); }));
    body.appendChild(checkRow('Open Attack links in a new tab', settings.newTab, function (v) { settings.newTab = v; renderMenu(); }));

    var watch = el('div');
    watch.appendChild(el('div', null, 'Watch list (untick to mute an NPC)'));
    var wl = el('div', 'dw-loot-watch');
    wl.style.marginTop = '6px';
    wl.setAttribute('data-dw', 'watch');
    watch.appendChild(wl);
    body.appendChild(watch);

    var actions = el('div', 'dw-loot-field');
    var reset = el('button', 'dw-loot-btn', 'Reset pill position');
    reset.type = 'button';
    reset.addEventListener('click', function () { settings.pos = null; saveSettings(); placePill(); });
    var bug = el('button', 'dw-loot-btn', 'Report a bug');
    bug.type = 'button';
    bug.setAttribute('data-bug-report-btn', 'npc-loot');
    bug.addEventListener('click', openBugReport);
    actions.appendChild(reset);
    actions.appendChild(bug);
    body.appendChild(actions);

    d.appendChild(body);
    return d;
  }

  function checkRow(label, checked, onChange) {
    var l = el('label', 'dw-loot-check');
    var c = el('input');
    c.type = 'checkbox';
    c.checked = !!checked;
    c.addEventListener('change', function () { onChange(c.checked); saveSettings(); });
    l.appendChild(c);
    l.appendChild(el('span', null, label));
    return l;
  }

  function renderWatchList() {
    var wl = menu.querySelector('[data-dw="watch"]');
    if (!wl) return;
    var ids = feed ? feed.npcs.map(function (n) { return n.id + ':' + n.name; }).join('|') : '';
    if (wl.getAttribute('data-ids') === ids) return;
    wl.setAttribute('data-ids', ids);
    clear(wl);
    if (!feed) return;
    feed.npcs.forEach(function (n) {
      var l = el('label', 'dw-loot-check');
      var c = el('input');
      c.type = 'checkbox';
      c.checked = !settings.muted[n.id];
      c.addEventListener('change', function () {
        if (c.checked) delete settings.muted[n.id];
        else settings.muted[n.id] = true;
        saveSettings();
        renderMenu();
      });
      l.appendChild(c);
      l.appendChild(el('span', null, n.name));
      wl.appendChild(l);
    });
  }

  function attackLink(npc, cls, text) {
    var a = el('a', cls, text);
    a.href = Core.attackUrl(npc.id);
    applyLinkTarget(a);
    return a;
  }

  function renderMenu() {
    if (!menu || !menuOpen) return;
    var now = nowSec();
    var callout = menu.querySelector('[data-dw="callout"]');
    var main = callout.querySelector('.dw-loot-callout-main');
    var sub = callout.querySelector('.dw-loot-callout-sub');
    callout.classList.remove('dw-loot-ready');
    if (!feed || !feed.npcs.length) {
      main.textContent = lastFetchOk === false ? 'Timers are not available right now' : 'Loading timers\u2026';
      sub.textContent = lastFetchOk === false ? 'Trying again shortly.' : '';
    } else {
      var t = Core.nextTarget(feed, now);
      main.textContent = t.name + ' [' + t.id + ']';
      if (Core.isReady(t, now)) {
        callout.classList.add('dw-loot-ready');
        sub.textContent = 'Ready now: ' + Core.levelLabel(t, now).replace('Level', 'Loot Level');
      } else if (t.level4Ts) {
        sub.textContent = 'Loot Level IV in ' + Core.formatDuration(t.level4Ts - now) + ' (' + Core.formatClock(t.level4Ts) + ')';
      } else {
        sub.textContent = 'Loot Level IV time not known yet';
      }
    }

    var list = menu.querySelector('[data-dw="list"]');
    var npcs = feed ? feed.npcs : [];
    var sig = npcs.map(function (n) { return n.id; }).join(',');
    if (list.getAttribute('data-sig') !== sig) {
      list.setAttribute('data-sig', sig);
      clear(list);
      npcs.forEach(function (n, i) {
        var row = el('div', 'dw-loot-row');
        row.setAttribute('data-id', String(n.id));
        row.appendChild(el('div', 'dw-loot-order', String(i + 1)));
        var info = el('div', 'dw-loot-info');
        var name = el('div', 'dw-loot-name', n.name + ' ');
        name.appendChild(el('span', 'dw-loot-id', '[' + n.id + ']'));
        name.appendChild(el('span', 'dw-loot-badge', ''));
        info.appendChild(name);
        info.appendChild(el('div', 'dw-loot-times', ''));
        row.appendChild(info);
        row.appendChild(attackLink(n, 'dw-loot-attack', 'Attack'));
        var p = el('a', 'dw-loot-profile', '\u{1F464}');
        p.href = Core.profileUrl(n.id);
        p.target = '_blank';
        p.rel = 'noopener noreferrer';
        p.title = 'Profile: ' + n.name;
        p.setAttribute('aria-label', 'Profile: ' + n.name);
        row.appendChild(p);
        list.appendChild(row);
      });
      if (!npcs.length) list.appendChild(el('div', 'dw-loot-times', 'No lootable NPCs are showing right now.'));
    }
    npcs.forEach(function (n) {
      var row = list.querySelector('[data-id="' + n.id + '"]');
      if (!row) return;
      var ready = Core.isReady(n, now);
      row.classList.toggle('dw-loot-ready', ready);
      row.classList.toggle('dw-loot-muted', !!settings.muted[n.id]);
      var badge = row.querySelector('.dw-loot-badge');
      badge.textContent = Core.levelLabel(n, now);
      badge.classList.toggle('dw-loot-hosp', Core.inHospitalNow(n, now));
      badge.classList.toggle('dw-loot-ready', ready);
      var parts = [];
      var nc = Core.nextChange(n, now);
      if (nc && nc.level !== 4) parts.push((Core.inHospitalNow(n, now) ? 'Out in ' : 'Level ' + Core.ROMAN[nc.level] + ' in ') + Core.formatDuration(nc.at - now));
      else if (!n.clearTs && !Core.inHospitalNow(n, now)) parts.push('Next level: time not known yet');
      else if (Core.currentLevel(n, now) >= 5) parts.push('Highest loot level');
      if (n.level4Ts) parts.push(now >= n.level4Ts && !Core.inHospitalNow(n, now) ? 'L4 reached ' + Core.formatClock(n.level4Ts) : 'L4 in ' + Core.formatDuration(n.level4Ts - now));
      if (n.level5Ts) parts.push(now >= n.level5Ts && !Core.inHospitalNow(n, now) ? 'L5 reached ' + Core.formatClock(n.level5Ts) : 'L5 in ' + Core.formatDuration(n.level5Ts - now));
      row.querySelector('.dw-loot-times').textContent = parts.join(' \u00b7 ');
      applyLinkTarget(row.querySelector('.dw-loot-attack'));
    });

    renderWatchList();
    var sync = menu.querySelector('[data-dw="sync"]');
    if (feed && feed.updatedAt) {
      var age = Math.max(0, now - feed.updatedAt);
      sync.textContent = (feed.stale || age > 300 ? 'Timers may be out of date. ' : '') + 'Synced with the Discord loot board \u00b7 updated ' + Core.formatDuration(age) + ' ago';
    } else {
      sync.textContent = lastFetchOk === false ? 'Could not load timers' : 'Loading\u2026';
    }
  }

  function openMenu() {
    if (!menu) buildMenu();
    menuOpen = true;
    menu.hidden = false;
    backdrop.hidden = false;
    hideToast(false);
    renderMenu();
    refresh(true);
  }

  function closeMenu() {
    menuOpen = false;
    if (menu) menu.hidden = true;
    if (backdrop) backdrop.hidden = true;
  }

  // ---------- alert toast ----------
  function showToast(alert, auto) {
    if (!toast) {
      toast = el('div', 'dw-loot-toast');
      toast.setAttribute('role', 'status');
      document.body.appendChild(toast);
    }
    toastState = { alert: alert, auto: !!auto };
    clear(toast);
    var n = alert.npc;
    toast.classList.toggle('dw-loot-ready', alert.kind === 'at4');
    var title = el('div', 'dw-loot-toast-title');
    title.addEventListener('click', function () { openMenu(); });
    toast.appendChild(title);
    var sub = el('div', 'dw-loot-toast-sub');
    toast.appendChild(sub);
    var actions = el('div', 'dw-loot-toast-actions');
    actions.appendChild(attackLink(n, 'dw-loot-attack', 'Attack Now'));
    var open = el('button', 'dw-loot-btn', 'Open Menu');
    open.type = 'button';
    open.addEventListener('click', openMenu);
    actions.appendChild(open);
    var dismiss = el('button', 'dw-loot-btn', auto ? 'Snooze' : 'Dismiss');
    dismiss.type = 'button';
    dismiss.title = auto ? 'Close until this NPC\u2019s next alert' : 'Close';
    dismiss.addEventListener('click', function () { hideToast(true); });
    actions.appendChild(dismiss);
    toast.appendChild(actions);
    toast.hidden = false;
    renderToast();
    if (settings.chime) chime();
    if (auto && settings.autoOpen && !menuOpen) openMenu();
  }

  function renderToast() {
    if (!toast || toast.hidden || !toastState) return;
    var now = nowSec();
    var a = toastState.alert;
    // Use the freshest copy of this NPC from the feed.
    var n = a.npc;
    if (feed) for (var i = 0; i < feed.npcs.length; i++) if (feed.npcs[i].id === n.id) n = feed.npcs[i];
    var title = toast.querySelector('.dw-loot-toast-title');
    var sub = toast.querySelector('.dw-loot-toast-sub');
    if (a.kind === 'at4' || Core.isReady(n, now)) {
      title.textContent = n.name + ' [' + n.id + '] is at ' + Core.levelLabel(n, now).replace('Level', 'Loot Level');
      sub.textContent = 'The loot window is open. Wait for your group before you hit.';
      toast.classList.add('dw-loot-ready');
    } else {
      title.textContent = n.name + ' [' + n.id + '] reaches Loot Level IV soon';
      sub.textContent = 'Loot Level IV in ' + Core.formatDuration(n.level4Ts - now) + ' (' + Core.formatClock(n.level4Ts) + ')';
    }
    applyLinkTarget(toast.querySelector('.dw-loot-attack'));
  }

  function hideToast() {
    toastState = null;
    if (toast) toast.hidden = true;
  }

  function chime() {
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      audioCtx = audioCtx || new Ctx();
      var t0 = audioCtx.currentTime;
      [880, 1175].forEach(function (freq, i) {
        var o = audioCtx.createOscillator();
        var g = audioCtx.createGain();
        o.type = 'sine';
        o.frequency.value = freq;
        g.gain.setValueAtTime(0.0001, t0 + i * 0.18);
        g.gain.exponentialRampToValueAtTime(0.12, t0 + i * 0.18 + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + i * 0.18 + 0.35);
        o.connect(g);
        g.connect(audioCtx.destination);
        o.start(t0 + i * 0.18);
        o.stop(t0 + i * 0.18 + 0.4);
      });
    } catch (e) { /* audio blocked */ }
  }

  function checkAlerts() {
    if (!feed) return;
    var now = nowSec();
    var fired = Core.pruneFired(firedGet(), now);
    var due = Core.dueAlerts(feed, settings, now, fired);
    if (!due.length) return;
    // Mark every due alert as fired before showing, so other tabs stay quiet.
    due.forEach(function (a) { fired[a.key] = now; });
    // Once Level IV starts, the earlier heads-up is moot.
    due.forEach(function (a) { if (a.kind === 'at4') fired[Core.cycleKey(a.npc) + ':pre4'] = fired[Core.cycleKey(a.npc) + ':pre4'] || now; });
    firedSet(fired);
    var pick = due.filter(function (a) { return a.kind === 'at4'; })[0] || due[0];
    showToast(pick, true);
  }

  // ---------- bug report ----------
  function playerName() {
    try {
      var a = document.querySelector('#top-page-links-list a[href*="profiles.php?XID="], a.profile-link[href*="profiles.php?XID="]');
      var m = a && /XID=(\d+)/.exec(a.getAttribute('href') || '');
      return m ? 'Torn ID ' + m[1] : '';
    } catch (e) { return ''; }
  }

  function diagnostics(description) {
    var summary = 'not loaded';
    if (feed) summary = feed.npcs.length + ' NPCs, updatedAt ' + feed.updatedAt + ', stale ' + feed.stale + ', next ' + feed.nextTargetId + ', last fetch ok ' + lastFetchOk + (lastError ? ', last error ' + lastError : '');
    else if (lastError) summary = 'not loaded, last error ' + lastError;
    return Core.buildDiagnostics({
      description: description,
      page: location.pathname + location.search,
      userAgent: navigator.userAgent,
      pda: isPda,
      storageBackend: storageBackend,
      viewport: window.innerWidth + 'x' + window.innerHeight,
      feedSummary: summary,
      settings: { lead: settings.lead, autoOpen: settings.autoOpen, chime: settings.chime, newTab: settings.newTab, muted: Object.keys(settings.muted) },
      recentErrors: recentErrors,
    });
  }

  function copyText(text) {
    return new Promise(function (resolve) {
      try {
        if (typeof GM_setClipboard === 'function') { GM_setClipboard(text, 'text'); resolve(true); return; }
      } catch (e) { /* fall through */ }
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(function () { resolve(true); }, function () { resolve(fallbackCopy(text)); });
          return;
        }
      } catch (e) { /* fall through */ }
      resolve(fallbackCopy(text));
    });
  }

  function fallbackCopy(text) {
    try {
      var ta = el('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (e) { return false; }
  }

  function openBugReport() {
    if (document.querySelector('.dw-loot-bug')) return;
    var modal = el('div', 'dw-loot-bug');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-label', 'Report a bug');
    var box = el('div', 'dw-loot-bug-box');
    box.appendChild(el('div', 'dw-loot-title', 'Report a bug'));
    var note = el('div', null, 'Describe what went wrong, then press Send. Diagnostics are cleaned of keys and tokens before they are sent. If sending fails, use Copy or Torn Mail.');
    box.appendChild(note);
    var what = el('textarea');
    what.rows = 3;
    what.maxLength = 1000;
    what.placeholder = 'What happened?';
    what.setAttribute('aria-label', 'What happened?');
    box.appendChild(what);
    var report = el('textarea', 'dw-loot-bug-report');
    report.rows = 8;
    report.readOnly = true;
    report.value = diagnostics('');
    box.appendChild(report);
    what.addEventListener('input', function () { report.value = diagnostics(what.value); });
    var status = el('div');
    var row = el('div', 'dw-loot-bug-row');
    var send = el('button', 'dw-loot-btn dw-loot-btn-primary', 'Send');
    send.type = 'button';
    send.addEventListener('click', function () {
      send.disabled = true;
      status.textContent = 'Sending\u2026';
      var payload = Core.buildBugReportPayload({ description: what.value, diagnostics: report.value, player: playerName() });
      httpRequest('POST', Core.BUG_REPORT_URL, JSON.stringify(payload)).then(function (res) {
        var r = Core.interpretBugReportResponse(res.status, res.text);
        status.textContent = r.message;
        send.disabled = r.ok;
      }, function () {
        status.textContent = 'Could not send the bug report. Use Copy or Torn Mail instead.';
        send.disabled = false;
      });
    });
    var copy = el('button', 'dw-loot-btn', 'Copy');
    copy.type = 'button';
    copy.addEventListener('click', function () {
      copyText(report.value).then(function (ok) { status.textContent = ok ? 'Copied. Paste it into Torn Mail if you like.' : 'Copy failed. Select the text and copy it yourself.'; });
    });
    var mail = el('a', 'dw-loot-btn', 'Open Torn Mail to OGChigs');
    mail.href = Core.BUG_REPORT_MAIL_URL;
    mail.target = '_blank';
    mail.rel = 'noopener noreferrer';
    var close = el('button', 'dw-loot-btn', 'Close');
    close.type = 'button';
    close.addEventListener('click', function () { document.body.removeChild(modal); });
    row.appendChild(send);
    row.appendChild(copy);
    row.appendChild(mail);
    row.appendChild(close);
    box.appendChild(row);
    box.appendChild(status);
    modal.appendChild(box);
    modal.addEventListener('click', function (ev) { if (ev.target === modal) document.body.removeChild(modal); });
    document.body.appendChild(modal);
    copyText(report.value);
    try { what.focus(); } catch (e) { /* ignore */ }
  }

  // ---------- feed ----------
  var fetching = false;
  var lastFetchAt = 0;
  function refresh(force) {
    var t = Date.now();
    if (fetching || (!force && t - lastFetchAt < 15000)) return;
    fetching = true;
    lastFetchAt = t;
    httpRequest('GET', Core.FEED_URL).then(function (res) {
      var parsed = res.status === 200 ? Core.parseFeed(res.text) : null;
      if (!parsed) throw new Error('feed HTTP ' + res.status);
      feed = parsed;
      lastFetchOk = true;
      lastError = '';
      if (parsed.serverTime) clockOffset = parsed.serverTime - Math.floor(Date.now() / 1000);
      storeSet('feed', { ok: true, updatedAt: parsed.updatedAt, serverTime: parsed.serverTime, stale: parsed.stale, nextTargetId: parsed.nextTargetId, npcs: parsed.npcs.map(function (n) {
        return { id: n.id, name: n.name, state: n.hospital ? 'Hospital' : 'Okay', level: n.level, clearTs: n.clearTs, nextLevel: n.nextLevel, nextLevelTs: n.nextLevelTs, level4Ts: n.level4Ts, level5Ts: n.level5Ts };
      }) });
      renderPill();
      renderMenu();
      renderToast();
      checkAlerts();
    }).catch(function (err) {
      lastFetchOk = false;
      lastError = String((err && err.message) || err);
      noteError('feed: ' + lastError);
      renderPill();
      renderMenu();
    }).then(function () { fetching = false; });
  }

  function tick() {
    renderPill();
    renderMenu();
    renderToast();
    checkAlerts();
  }

  function start() {
    if (!document.body || document.getElementById('dw-loot-style')) return;
    injectCss();
    buildPill();
    renderPill();
    refresh(true);
    setInterval(tick, 1000);
    setInterval(function () { refresh(false); }, 60000);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) refresh(false); });
    window.addEventListener('error', function (ev) {
      var file = String((ev && ev.filename) || '');
      if (/deepwater-npc-loot/i.test(file) || !file) noteError((ev && ev.message) || 'error');
    });
    try { if (typeof GM_registerMenuCommand === 'function') GM_registerMenuCommand('NPC Loot: Report a bug', openBugReport); } catch (e) { /* ignore */ }
    try { if (typeof GM_registerMenuCommand === 'function') GM_registerMenuCommand('NPC Loot: Open attack menu', openMenu); } catch (e) { /* ignore */ }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();

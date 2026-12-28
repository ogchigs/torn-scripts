// ==UserScript==
// @name         Grassy Knoll Company Desk
// @namespace    grassyknoll.company.desk
// @version      4.7.3
// @description  Grassy Knoll [14821] only: a daily company brief for directors (staff, hiring, stock, prices, advertising, train sales and debts) and public company info for members. Official Torn API reads only; you make every change in Torn.
// @author       Grassy Knoll (faction 14821)
// @license      MIT
// @homepageURL  https://github.com/ogchigs/torn-scripts
// @updateURL    https://raw.githubusercontent.com/ogchigs/torn-scripts/main/gk-company-desk.user.js
// @downloadURL  https://raw.githubusercontent.com/ogchigs/torn-scripts/main/gk-company-desk.user.js
// @match        https://www.torn.com/*
// @run-at       document-idle
// @noframes
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_setClipboard
// @grant        GM_deleteValue
// @connect      api.torn.com
// @connect      deepwater-discord-bot.grassyknoll.workers.dev
// ==/UserScript==
(function(){'use strict';
var advisor=null,MAIL_KEY='gk-company-desk:mail';
  var pdaTabState = null;
  function rememberTabState(value) {
    if (value && typeof value.isActiveTab === 'boolean' && typeof value.isWebViewVisible === 'boolean') {
      pdaTabState = value;
    }
  }
  function networkActive() {
    var state = pdaTabState;
    if (!state) {
      try { state = window.__tornpda && window.__tornpda.tab && window.__tornpda.tab.state; } catch (_) {}
    }
    if (state && typeof state.isActiveTab === 'boolean' && typeof state.isWebViewVisible === 'boolean') {
      return state.isActiveTab && state.isWebViewVisible && state.isOnScreen !== false;
    }
    return !document.hidden;
  }
  async function checkTabState() {
    var timer;
    try {
      var bridge = window.flutter_inappwebview;
      if (!bridge || typeof bridge.callHandler !== 'function') return;
      var value = await Promise.race([
        Promise.resolve(bridge.callHandler('PDA_getTabState')),
        new Promise(function(resolve) { timer = setTimeout(function() { resolve(null); }, 1500); })
      ]);
      rememberTabState(value);
    } catch (_) { /* Older PDA: retain the normal visibility fallback. */ }
    finally { clearTimeout(timer); }
  }
  function reportControlError(error) {
    var message = 'This control could not complete (' + (error && error.name || 'Error') + '). No company action was submitted.';
    var note = document.getElementById('gk-company-status');
    if (note) note.textContent = message;
    else {
      var b = document.getElementById('gk-company-launch');
      if (b) b.textContent = 'GK Company: tap to retry';
    }
    console.warn('[GK Company] UI action failed');
  }
  function wireControl(button, action) {
    button.addEventListener('click', function(event) {
      event.preventDefault();
      event.stopPropagation();
      try { if(advisor && !advisor.guard())return; Promise.resolve(action(event)).catch(reportControlError); }
      catch (error) { reportControlError(error); }
    });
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

  const bugReportCore = {
    BUG_REPORT_XID, BUG_REPORT_MAIL_URL, BUG_REPORT_RING_MAX, BUG_REPORT_STASH_MS,
    BUG_REPORT_DISCORD_URL, BUG_REPORT_DISCORD_HOST,
    redactBugText, redactBugUrl, createBugRing, formatBugReport, isFreshBugStash, isBugMailCompose,
    applyBugWhatHappened, buildBugReportPayload, interpretBugReportResponse, sendBugReport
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

  var companyBugReporter = null;
  function ensureCompanyBugReporter() {
    if (companyBugReporter) return companyBugReporter;
    companyBugReporter = createBugReporter({
      core: bugReportCore,
      id: 'gk-company',
      name: 'Grassy Knoll Company Desk',
      version: '4.7.3',
      stashKey: 'gk-company-desk:bugReport',
      secrets: function () {
        var secrets = [];
        try { if (typeof PDA_KEY === 'string') secrets.push(PDA_KEY); } catch (e) { /* advisor not ready */ }
        try { if (advisor && advisor.bugSecrets) secrets = secrets.concat(advisor.bugSecrets()); } catch (e2) { /* ignore */ }
        return secrets;
      },
      keyConfigured: function () {
        try { return !!(advisor && advisor.bugKeyConfigured && advisor.bugKeyConfigured()); } catch (e) { return false; }
      },
      player: function () {
        try { return advisor && advisor.bugPlayer ? advisor.bugPlayer() : ''; } catch (e) { return ''; }
      },
      state: function () {
        try { return advisor && advisor.bugState ? advisor.bugState() : { desk_open: !!document.getElementById('gk-company-desk') }; }
        catch (e) { return { desk_open: false }; }
      },
    });
    return companyBugReporter;
  }

function makeAdvisor(){
// An industry has no defaults until its type has been selected from Torn's catalogue.
const VERSION='4.7.3',GK=14821, own=(o,k)=>Object.prototype.hasOwnProperty.call(o||{},k), dict=()=>Object.create(null);
let catalogOK=false;
let category={name:'Unknown',products:dict(),roles:dict(),abilities:dict(),gains:dict(),tied:dict(),specials:[]},TYPE=null,P=category.products,R=category.roles;
function number(v){if(typeof v!=='number'&&!(typeof v==='string'&&/^\d+(?:\.\d+)?$/.test(v.trim())))return null;const n=Number(v);return Number.isFinite(n)&&n>=0?n:null;}
const num=number,strictNonneg=number,pick=(o,...ks)=>{for(const k of ks){const v=number(o?.[k]);if(v!==null)return v;}return null;};
const idOf=v=>{const n=number(v);return Number.isSafeInteger(n)&&n>0?n:null;};
const arr=o=>Array.isArray(o)?o:(o&&typeof o==='object'?Object.entries(o).filter(([,v])=>v&&typeof v==='object').map(([k,v])=>({...v,id:v.id??k})):[]);
const money=x=>Number.isFinite(x)?'$'+Math.round(x).toLocaleString():'Unknown',sum=a=>a.length&&a.every(Number.isFinite)?a.reduce((p,q)=>p+q,0):null,avg=a=>a.length&&sum(a)!==null?sum(a)/a.length:null;
const dictEntries=o=>Array.isArray(o)?o.filter(v=>v&&typeof v==='object'&&typeof v.name==='string').map(v=>[v.name,v]):o&&typeof o==='object'?Object.entries(o):[],safeName=x=>typeof x==='string'&&x.length>0&&x.length<=128&&!['__proto__','constructor','prototype'].includes(x);
function identity(u){const actor=idOf(u?.player_id);if(!actor||idOf(u?.faction?.faction_id)!==GK)throw Object.assign(Error('Access requires a verified Grassy Knoll [14821] member.'),{forgetKey:true});return {actor,company:idOf(u.job?.company_id),type:idOf(u.job?.company_type),job:String(u.job?.job||''),position:String(u.job?.position||''),name:String(u.name||actor)};}
function profileFor(i,d){const c=d?.company;if(!c||idOf(c.ID??c.id)!==i.company||!idOf(c.company_type)||!idOf(c.director)||i.type&&i.type!==idOf(c.company_type))throw Error('Company or director could not be verified. No private data was opened.');return c;}
// Torn's company profile names the director. Profile job text is display-only and never grants access.
function selectTier(i,c){return idOf(c?.director)===i.actor?'director':'member';}
function loadCatalog(raw,type){catalogOK=false;if(!idOf(type))throw Error('Unknown company type.');const list=raw?.companies,src=Array.isArray(list)?list.find(c=>idOf(c?.id)===idOf(type)):list?.[String(type)];if(!src||!safeName(src.name))throw Error('Torn did not return this company type. No industry defaults were applied.');
 const roles=dict(),products=dict(),abilities=dict(),gains=dict(),tied=dict(),specials=[];
 for(const [role,s] of dictEntries(src.positions)){if(!safeName(role)||!s)continue;const ab=s.special_ability??(typeof s.ability==='string'?s.ability:s.ability?.name);abilities[role]=String(ab||'unknown').trim().toLowerCase();const ws=s.working_stats||{};const axes=[['man','manual_labor'],['int','intelligence'],['end','endurance']].map(([a,n])=>({stat:n,req:number(s[a+'_required']??ws.required?.[n]),gain:number(s[a+'_gain']??ws.daily_gains?.[n])}));if(axes.some(p=>p.req===null))continue;if(axes.some(p=>p.gain>0))gains[role]=Object.fromEntries(axes.map(p=>[p.stat,p.gain>0?p.gain:0]));const v=axes.filter(x=>x.req>0).sort((a,b)=>b.req-a.req||(b.gain||0)-(a.gain||0));if(v.length===2){roles[role]=[v[0].req,v[1].req,v[0].stat,v[1].stat];if(v[0].req===v[1].req&&!(v[0].gain>v[1].gain))tied[role]=true;}}
 for(const [name,s] of dictEntries(src.stock)){if(safeName(name)&&s)products[name]=[number(s.cost),number(s.rrp)];}
 for(const [name,s] of dictEntries(src.specials))if(safeName(name)&&s)specials.push([number(s.rating_required??s.rating),name,number(s.cost),String(s.effect||'')]);
 catalogOK=!!(src.positions&&typeof src.positions==='object'&&src.stock&&typeof src.stock==='object');TYPE=idOf(type);category={name:src.name,roles,products,abilities,gains,tied,specials:specials.sort((a,b)=>a[0]-b[0])};P=products;R=roles;return category;}
const norm=x=>String(x??'').trim().replace(/\s+/g,' ').toLowerCase();
function roleName(x){let n=norm(x);const keys=Object.keys(category.abilities),direct=keys.find(k=>norm(k)===n);if(direct)return direct;if(TYPE===8&&['quality control','quality controller'].includes(n))return keys.find(k=>['quality control','quality controller'].includes(norm(k)))||null;return null;}
function completeProducts(list){const names=Object.keys(P);return Array.isArray(list)&&names.length>0&&list.length===names.length&&new Set(list.map(s=>s?.name)).size===names.length&&list.every(s=>s&&own(P,s.name));}
// Hungarian minimum-cost perfect matching; null means forbidden. O(n^3), no exponential bit mask.
function assign(weights){const n=weights.length;if(!n||weights.some(row=>row.length!==n))return null;const big=1e12, u=Array(n+1).fill(0),v=[...u],p=[...u],way=[...u];
 for(let i=1;i<=n;i++){p[0]=i;let j0=0;const min=Array(n+1).fill(Infinity),used=Array(n+1).fill(false);do{used[j0]=true;const i0=p[j0];let delta=Infinity,j1=0;for(let j=1;j<=n;j++)if(!used[j]){const w=weights[i0-1][j-1],cur=(w===null?big:-w)-u[i0]-v[j];if(cur<min[j]){min[j]=cur;way[j]=j0;}if(min[j]<delta){delta=min[j];j1=j;}}for(let j=0;j<=n;j++){if(used[j]){u[p[j]]+=delta;v[j]-=delta;}else min[j]-=delta;}j0=j1;}while(p[j0]!==0);do{const j1=way[j0];p[j0]=p[j1];j0=j1;}while(j0);}
 const result=Array(n);for(let j=1;j<=n;j++)result[p[j]-1]=j-1;return result.some((j,i)=>weights[i][j]===null)?null:result;}
function staffing(m,targetCounts=null){const es=m.employees||[],roles=es.map(e=>roleName(e.position)),n=es.length;const check={ok:false,factor:1,mode:'floor-each',sub:true,basis:'formula'};const audit=es.map((e,i)=>{const sc=roleStatScore(e,roles[i],1,'floor-each',true);return {employee:e,role:roles[i],torn:number(e.effectiveness?.working_stats),score:sc,base:roleStatScore(e,roles[i]),total:number(e.effectiveness?.total)};});
 let reason=null;const issues=[];
 if(!n||n>150||idOf(m.c?.employees_hired)!==n||new Set(es.map(e=>idOf(e.id))).size!==n||es.some(e=>!idOf(e.id)))reason='The employee list ('+n+') does not match Torn\'s reported headcount ('+(m.c?.employees_hired??'?')+'), is empty, or exceeds 150. Keep the current lineup.';
 else{for(const a of audit){const e=a.employee,who=String(e.name||e.id),pos=String(e.position||'').trim();let why=null;
  if(!a.role)why=!pos||/^unassigned$/i.test(pos)?'is Unassigned. Give them a position in Torn first.':'has position "'+pos+'", which is not in Torn\'s list for '+category.name+'.';
  else if(a.torn===null)why='has no working-stat score from Torn.';
  else if(!R[a.role])why='is a '+a.role+'. This desk can only model positions with exactly two required stats, and Torn lists a different number for this one.';
  else if(a.score===null)why='is missing manual labor, intelligence or endurance.';
  if(why)issues.push({id:e.id,name:who,why});}
  // Torn and the formula disagree: use a documented variant or a fit only if it reproduces Torn for
  // everyone comparable; otherwise report gaps against the best documented variant, and if Torn is at
  // or above it for everyone (and nothing else blocks), treat it as a minimum; otherwise pause.
  const cmp=audit.filter(a=>a.role&&R[a.role]&&a.torn!==null&&a.score!==null&&!issues.some(x=>idOf(x.id)===idOf(a.employee.id))),rows=cmp.map(a=>({e:a.employee,role:a.role,torn:a.torn})),gapIssue=a=>({id:a.employee.id,name:String(a.employee.name||a.employee.id),why:'shows '+a.torn+' working-stat points in Torn but '+a.score+' in this model.'});
  const use=(f,basis,fit=null)=>{Object.assign(check,{factor:f[0],mode:f[1],sub:f[2],basis,fit});for(const a of audit)if(a.score!==null)a.score=roleStatScore(a.employee,a.role,f[0],f[1],f[2]);};
  if(cmp.some(a=>Math.abs(a.torn-a.score)>1)){const fit=fitScores(rows);if(fit)use([fit.factor,fit.mode,fit.sub],fit.bus2110?'bus2110':fit.documented?'formula':'fitted',fit);else use(bestDocumented(rows),'formula');}
  const gaps=cmp.filter(a=>Math.abs(a.torn-a.score)>1);
  if(issues.length)issues.push(...gaps.map(gapIssue));
  else if(gaps.length){const diff=cmp.map(a=>a.torn-a.score);
   if(diff.every(d=>d>=-1)&&Math.max(...diff)<=LOWER_BOUND_GAP)Object.assign(check,{basis:'minimum',minGap:Math.min(...diff),maxGap:Math.max(...diff)});
   else issues.push(...gaps.map(gapIssue));}
  if(issues.length)reason='Suggestions paused until this is resolved: '+issues.map(x=>x.name+' '+x.why).join(' ')+' Keep the current lineup.';}
 if(reason)return {check,audit,moves:[],reason,issues};check.ok=true;
 let seats=roles;if(targetCounts){const entries=Object.entries(targetCounts);if(entries.some(([r,n])=>!own(R,r)||!Number.isSafeInteger(n)||n<0||n>es.length)||entries.reduce((a,p)=>a+p[1],0)!==es.length||roles.some(r=>category.abilities[r]!=='none'&&(targetCounts[r]||0)<roles.filter(x=>x===r).length))return {check,audit,moves:[],issues,reason:'Unsafe or invalid seat counts.'};seats=entries.flatMap(([r,n])=>Array(n).fill(r));}
 const score=(e,r)=>roleStatScore(e,r,check.factor,check.mode,check.sub),now=a=>a.torn??a.score;
 const weights=es.map((e,i)=>seats.map(r=>{const sc=score(e,r);if(sc===null)return null;const keep=r===roles[i];if(!keep&&(!own(category.abilities,r)||category.abilities[r]==='unknown'||sc<=Math.max(audit[i].torn,audit[i].score)+2))return null;
 // Protect the weakest incumbent in each specialist role. Do not infer a dollar value for special abilities.
 if(!keep&&category.abilities[r]!=='none'){const incumbents=audit.filter(a=>a.role===r);if(!incumbents.length||incumbents.some(a=>a.total===null)||audit[i].total===null||audit[i].total+sc-now(audit[i])<Math.min(...incumbents.map(a=>a.total)))return null;}
 return sc*(n+1)+(keep?1:0);}));const allocation=assign(weights);if(!allocation)return {check,audit,moves:[],issues,reason:'No safe complete assignment.'};
 const moves=allocation.flatMap((j,i)=>seats[j]===roles[i]?[]:[{id:es[i].id,name:es[i].name,from:roles[i],to:seats[j],before:now(audit[i]),after:score(es[i],seats[j])}]);return {check,audit,moves,issues,reason:moves.length?'Apply only as a complete reassignment. Role counts stay unchanged.':'Keep the current positions. No verified improvement meets the employee and specialist safeguards.'};}
// Allocates only actually orderable products. A blank catalogue cost means NOT purchasable, never free.
function planOrder(m,cfg){const stock=m.stock||[];if(!catalogOK)return {error:'Torn\'s company catalogue was not loaded. No order prepared.'};if(!Object.keys(P).length)return {none:true,error:'This industry has no purchasable stock. Nothing to order.'};if(!completeProducts(stock)||m.ledgerStatus==='Unverified')return {error:'Product totals are incomplete or not reconciled. No order prepared.'};const buy=stock.filter(x=>P[x.name][0]>0);
 if(!buy.length)return {error:'No catalogue product in this company can be ordered.'};const required=[m.funds,m.payroll,m.ad,cfg.reserve];if(!required.every(x=>Number.isFinite(x)&&x>=0)||cfg.reserve<1||buy.some(x=>!Number.isSafeInteger(x.order)||x.order<0||!Number.isSafeInteger(x.cost)||x.cost<=0||![x.stock,x.ordered,x.demand].every(v=>Number.isFinite(v)&&v>=0)))return {error:'Missing order, cost, cash or payroll data. No order prepared.'};
 // Storage: Torn reports a storage figure; it is treated as total capacity. If it is really free
 // space, this cap is stricter than needed, which errs toward a smaller order, never an overfull one.
 // If stock already held exceeds the figure, it cannot be total capacity, so it is read as free space.
 const held=stock.reduce((a,x)=>a+(Number.isFinite(x.stock)?x.stock:NaN)+(Number.isFinite(x.ordered)?x.ordered:NaN),0),hasRoom=Number.isFinite(m.storage)&&m.storage>0&&Number.isFinite(held),storageMeaning=hasRoom?(held>m.storage?'free':'capacity'):null,room=hasRoom?(storageMeaning==='free'?Math.floor(m.storage):Math.max(0,Math.floor(m.storage-held))):null;
 const reserve=Math.ceil((m.ad+m.payroll)*cfg.reserve),budget=Math.max(0,Math.floor(m.funds-reserve));const cost=rows=>rows.reduce((v,x)=>v+x.order*x.cost,0),units=rows=>rows.reduce((v,x)=>v+x.order,0),fits=rows=>cost(rows)<=budget&&(room===null||units(rows)<=room);if(!Number.isSafeInteger(cost(buy)))return {error:'Order exceeds safe numeric range.'};
 const info={reserve,budget,room,storage:Number.isFinite(m.storage)?m.storage:null,storageMeaning};
 if(fits(buy))return {rows:buy,total:cost(buy),units:units(buy),...info,limited:false};const byDays=d=>buy.map(x=>({...x,order:Math.max(0,Math.min(x.order,Math.floor(d*x.demand-x.stock-x.ordered)))}));let lo=0,hi=cfg.days;for(let k=0;k<52;k++){const mid=(lo+hi)/2;if(fits(byDays(mid)))lo=mid;else hi=mid;}const rows=byDays(lo);let total=cost(rows),count=units(rows);for(const x of [...rows].sort((a,b)=>(a.stock+a.ordered+a.order)/Math.max(1,a.demand)-(b.stock+b.ordered+b.order)/Math.max(1,b.demand))){const cap=buy.find(y=>y.name===x.name).order;if(x.order<cap&&total+x.cost<=budget&&(room===null||count+1<=room)){x.order++;total+=x.cost;count++;}}return {rows,total,units:count,...info,limited:true,limitedBy:cost(buy)>budget?'cash':'storage'};}

function employeeStats(e) {
  const sources=[e?.working_stats,e?.stats,e].filter(x=>x&&typeof x==='object'&&!Array.isArray(x));
  const stat=(...keys)=>{for(const src of sources)for(const k of keys){const v=src[k];if((typeof v==='number'||(typeof v==='string'&&v.trim()!==''))&&Number.isFinite(Number(v))&&Number(v)>=0)return Number(v);}return null;};
  return {manual_labor:stat('manual_labor','manual','man'),intelligence:stat('intelligence','int'),endurance:stat('endurance','end')};
}
// Torn wiki (Company, Employee Effectiveness): per required stat,
// FLOOR(MIN(45, 45/required*stat) + MAX(0, 5*LOG2(stat/required))), the two parts added.
// The wiki's worked example also multiplies stats by 1.2 for a director with BUS2110 and
// subtracts the employee's daily working-stat gain (Torn scores the stats from before the close).
function statPart(stat, required) {
  if (!Number.isFinite(stat) || stat < 0 || !(required > 0)) return null;
  if (stat === 0) return 0;
  const ratio = stat / required;
  return Math.min(45, 45 * ratio) + Math.max(0, 5 * Math.log2(ratio));
}
function statComponent(stat, required) {const v=statPart(stat,required);return v===null?null:Math.floor(v);}
// How the two stat parts are rounded. Torn does not publish this, so the desk tests each against
// Torn's own working-stat numbers (fitScores) instead of assuming one.
const SCORE_MODES={'floor-each':'each stat rounded down','floor-total':'total rounded down','round-total':'total rounded to nearest'};
// sub=true removes today's daily gain for the employee's CURRENT position (catalogue daily_gains).
function roleStatScore(e, role, factor=1, mode='floor-each', sub=false) {
  const r = R[roleName(role)], s = employeeStats(e);
  if (!r) return null;
  if (![s[r[2]],s[r[3]],factor].every(Number.isFinite)||factor<=0)return null;
  const g=sub?category.gains[roleName(e?.position)]||{}:{},at=k=>Math.max(0,s[k]-(g[k]||0));
  const a = statPart(at(r[2])*factor, r[0]), b = statPart(at(r[3])*factor, r[1]);
  if (a === null || b === null) return null;
  return mode==='floor-total'?Math.floor(a+b):mode==='round-total'?Math.round(a+b):Math.floor(a)+Math.floor(b);
}
// Searches one company-wide stat multiplier (0.5x to 2.5x) and rounding rule that reproduces Torn's
// working-stat score for EVERY employee within 1 point. Needs at least 3 employees. Returns the fit
// closest to the plain formula, or null when nothing fits everyone.
// Documented variants are tried first: the wiki formula, with and without the BUS2110 ×1.2 bonus,
// with and without today's daily gain removed. Only if none fits everyone is a free fit searched.
const BUS2110=1.2,DOCUMENTED_FITS=[[1,'floor-each',true],[1,'floor-each',false],[BUS2110,'floor-each',true],[BUS2110,'floor-each',false]];
const FIT_FACTORS=Array.from({length:401},(_,i)=>Math.round((0.5+i*0.005)*1000)/1000).sort((a,b)=>Math.abs(a-1)-Math.abs(b-1)||a-b);
// The documented variant that matches the most employees (then the smallest total gap).
function bestDocumented(rows){let best=DOCUMENTED_FITS[0],score=null;for(const f of DOCUMENTED_FITS){let hit=0,err=0;for(const x of rows){const v=roleStatScore(x.e,x.role,f[0],f[1],f[2]);if(v===null)continue;const d=Math.abs(v-x.torn);if(d<=1)hit++;err+=d;}if(!score||hit>score[0]||(hit===score[0]&&err<score[1])){best=f;score=[hit,err];}}return best;}
// Documented variants need one comparable employee; a free fit needs at least 3.
function fitScores(rows){if(!Array.isArray(rows)||!rows.length)return null;const tryFit=(factor,mode,sub)=>{let err=0;for(const x of rows){const v=roleStatScore(x.e,x.role,factor,mode,sub);if(v===null||!Number.isFinite(x.torn)||Math.abs(v-x.torn)>1)return null;err+=Math.abs(v-x.torn);}return {factor,mode,sub,err,n:rows.length};};
 let best=null;for(const [f,m,sb] of DOCUMENTED_FITS){const r=tryFit(f,m,sb);if(r&&(!best||r.err<best.err))best=r;}if(best)return {...best,documented:true,bus2110:best.factor===BUS2110};if(rows.length<3)return null;
 const modes=Object.keys(SCORE_MODES);for(const factor of FIT_FACTORS)for(const mode of modes)for(const sub of [true,false]){const r=tryFit(factor,mode,sub);if(r&&(!best||r.err<best.err))best=r;}
 return best?{...best,documented:false,bus2110:false}:null;}
// Largest gap tolerated in "minimum" mode, where Torn scores everyone at or above this model.
const LOWER_BOUND_GAP=6;
// Per-train gain: +50 primary / +25 secondary (Torn wiki, Company). Torn's catalogue lists each
// position's *daily* working-stat gains (from working the job), which are a different thing.
// A measurement from the director's own logs replaces it when 3+ samples agree.
const TRAIN_GAIN={primary:50,secondary:25,measured:0};
const TRAIN_ASSUMED={primary:50,secondary:25};
// Measures the per-train gain from the director's own records: an employee's stats at the last
// recorded close before the training day and at the first recorded close after it was logged, minus
// Torn's catalogue *daily* gains for that position for each close in between. Only training logged
// against that employee counts; the result is the median of the samples.
function measureTrainGain(history,uses,gains=category.gains,roles=R){const rows=(Array.isArray(history)?history:[]).filter(h=>Array.isArray(h?.staffStats)&&Number.isFinite(h.at)).sort((a,b)=>a.at-b.at),samples=[];
 const logged=(Array.isArray(uses)?uses:[]).filter(u=>u&&!u.void&&idOf(u.who)&&Number.isInteger(u.n)&&u.n>0&&Number.isFinite(u.at)&&/^\d{4}-\d{2}-\d{2}$/.test(u.day||''));
 for(const u of logged){const from=Date.parse(u.day+'T00:00:00Z'),p=[...rows].reverse().find(h=>h.at<from),q=rows.find(h=>h.at>u.at);if(!p||!q)continue;
  const id=String(u.who),a=p.staffStats.find(x=>x[0]===id),b=q.staffStats.find(x=>x[0]===id);if(!a||!b||a[1]!==b[1]||!a[1])continue;const role=a[1],r=roles[role],g=gains[role];if(!r||!g||category.tied?.[role])continue;
  const n=logged.filter(x=>String(x.who)===id&&x.at>p.at&&Date.parse(x.day+'T00:00:00Z')<q.at).reduce((t,x)=>t+x.n,0),closes=closesBetween(p.at,q.at),col={manual_labor:2,intelligence:3,endurance:4};
  const delta=stat=>{const i=col[stat],v=b[i]-a[i]-closes*(g[stat]||0);return Number.isFinite(v)?v/n:null;},pri=delta(r[2]),sec=delta(r[3]);if(pri===null||sec===null||!(n>0))continue;
  if(!samples.some(x=>x.key===id+':'+p.at))samples.push({key:id+':'+p.at,primary:pri,secondary:sec,closes,n});}
 const med=a=>{const v=[...a].sort((x,y)=>x-y),m=v.length>>1;return v.length?(v.length%2?v[m]:(v[m-1]+v[m])/2):null;};
 return {n:samples.length,primary:med(samples.map(x=>x.primary)),secondary:med(samples.map(x=>x.secondary)),samples};}
// Uses a measured gain only with 3+ samples that agree within 20%; otherwise keeps the assumption.
function applyTrainGain(m){const ok=m&&m.n>=3&&m.samples.every(x=>Math.abs(x.primary-m.primary)<=0.2*Math.abs(m.primary)&&Math.abs(x.secondary-m.secondary)<=0.2*Math.abs(m.secondary))&&m.primary>0&&m.secondary>=0;
 Object.assign(TRAIN_GAIN,ok?{primary:Math.round(m.primary),secondary:Math.round(m.secondary),measured:m.n}:{...TRAIN_ASSUMED,measured:0});return ok;}
function trainedStats(e,role,n){const r=R[roleName(role)],s=employeeStats(e);if(!r||!Number.isInteger(n)||n<0||!Number.isFinite(s[r[2]])||!Number.isFinite(s[r[3]]))return null;return {...s,[r[2]]:s[r[2]]+TRAIN_GAIN.primary*n,[r[3]]:s[r[3]]+TRAIN_GAIN.secondary*n};}
// Torn locks director trains for a new hire for 72 hours ("Recruit" status, Torn wiki); GK keeps the
// same 3-day hold. days_in_company counts whole days, so under 3 means still a recruit.
const NEW_HIRE_HOLD_DAYS=3;
function trainingPlan(m,staff){
 const reported=num(m.trains),B=reported===null?0:Math.min(20,Math.max(0,Math.floor(reported)));
 const ret={allocations:[],bank:B,known:reported!==null,used:0,gain:0,excluded:[]};if(!staff.check?.ok)return ret;
 const opts=[];for(const e of m.employees){const label=e.name||String(e.id),role=roleName(e.position),r=R[role],before=roleStatScore(e,role,staff.check.factor,staff.check.mode,staff.check.sub),days=pick(e,'days_in_company');
  const skip=reason=>ret.excluded.push({name:label,reason});
  if(!r||before===null){skip('Role or working stats not verified.');continue;}
  if(category.tied[role]){skip(role+' requires two stats equally, so the +'+TRAIN_GAIN.primary+'/+'+TRAIN_GAIN.secondary+' split per train is unknown.');continue;}
  if(days===null){skip('Days in company not reported.');continue;}
  if(days<NEW_HIRE_HOLD_DAYS){skip('Joined '+days+' day(s) ago. Held '+NEW_HIRE_HOLD_DAYS+' days: Torn locks training for 72 hours after hiring (Recruit status).');continue;}
  const scores=Array.from({length:B+1},(_,n)=>roleStatScore({position:e.position,working_stats:trainedStats(e,role,n)},role,staff.check.factor,staff.check.mode,staff.check.sub)-before);
  opts.push({name:label,role,scores});
 }
 let dp=Array(B+1).fill(null);dp[0]={g:0,a:[]};for(const o of opts){const next=Array(B+1).fill(null);for(let j=0;j<=B;j++)if(dp[j])for(let n=0;j+n<=B;n++){const g=dp[j].g+o.scores[n];if(!next[j+n]||g>next[j+n].g)next[j+n]={g,a:[...dp[j].a,n]};}dp=next;}
 // Prefer the fewest trains for the same modelled gain: unused trains can still be sold.
 let best=0;for(let j=1;j<=B;j++)if(dp[j]&&dp[j].g>dp[best].g)best=j;
 ret.used=best;ret.gain=dp[best].g;ret.allocations=dp[best].a.flatMap((n,i)=>n?[{name:opts[i].name,role:opts[i].role,units:n,gain:opts[i].scores[n]}]:[]);return ret;
}
function median(a){if(!a.length)return null;const x=[...a].sort((a,b)=>a-b),i=x.length>>1;return x.length%2?x[i]:(x[i-1]+x[i])/2;}
function qtile(sorted,p){if(!sorted.length)return null;const i=(sorted.length-1)*p,lo=Math.floor(i);return sorted[lo]+(sorted[Math.ceil(i)]-sorted[lo])*(i-lo);}
// CSV from Torn only. Never use column positions as a fallback; reject ambiguous,
// truncated, inconsistent, duplicate, or insufficient data instead of guessing.
function snapshotCohorts(text,ownId){
 if(typeof text!=='string'||text.length>12000000||text.length===0)throw Error('Invalid snapshot size.');
 text=text.replace(/^\ufeff/,'');const header=text.split(/[\r\n]/,1)[0];
 const delim=[',',';','\t'].sort((a,b)=>header.split(b).length-header.split(a).length)[0];
 let row=[],field='',quoted=false,closed=false,cols=null,idx={},groups=Array.from({length:11},()=>[]),seen=new Set(),nrows=0;
 const col=(keys,optional=false)=>{const a=cols.map((v,i)=>keys.includes(v)?i:-1).filter(i=>i>=0);if(a.length!==1){if(optional)return null;throw Error('Snapshot layout not recognized. No benchmark calculated.');}return a[0];};
 function finish(){row.push(field);field='';closed=false;const r=row;row=[];if(r.length===1&&r[0]==='')return;
  if(!cols){cols=r.map(x=>x.trim().toLowerCase().replace(/[^a-z0-9]/g,''));idx.id=col(['id','companyid']);idx.type=col(cols.includes('companytypeid')?['companytypeid']:cols.includes('typeid')?['typeid']:['type','companytype']);idx.star=col(['rating','stars','starrating','companyrating']);idx.week=col(['weeklyincome','incomeweekly','companyweeklyincome','weeklyrevenue']);idx.cust=col(['weeklycustomers','customersweekly'],true);return;}
  if(r.length!==cols.length||++nrows>100000)throw Error('Incomplete or oversized company snapshot.');
  const t=String(r[idx.type]).trim().toLowerCase();if(t!==String(TYPE)&&t!==category.name.toLowerCase())return;
  const id=strictNonneg(r[idx.id]),stars=strictNonneg(r[idx.star]),week=strictNonneg(r[idx.week]);
  if(!Number.isSafeInteger(id)||id<1||!Number.isInteger(stars)||stars>10||!Number.isSafeInteger(week)||seen.has(id))throw Error('Invalid or duplicate peer record.');seen.add(id);const cust=idx.cust===null?null:strictNonneg(r[idx.cust]);if(id!==Number(ownId))groups[stars].push({week,id,cust:Number.isSafeInteger(cust)?cust:null});
 }
 for(let i=0;i<text.length;i++){const c=text[i];if(quoted){if(c==='"'){if(text[i+1]==='"'){field+='"';i++;}else{quoted=false;closed=true;}}else field+=c;}
  else if(c===delim){row.push(field);field='';closed=false;}else if(c==='\n'||c==='\r'){if(c==='\r'&&text[i+1]==='\n')i++;finish();}else if(closed||(c==='"'&&field.length))throw Error('Malformed snapshot quoting.');else if(c==='"')quoted=true;else field+=c;
 }
 if(quoted)throw Error('Incomplete quoted snapshot field.');if(field.length||row.length||closed)finish();
 if(!seen.has(Number(ownId)))throw Error('Snapshot does not identify your shop. No live comparison.');
 return groups.map((grp,star)=>{grp.sort((a,b)=>a.week-b.week||a.id-b.id);const g=grp.map(x=>x.week),c=grp.map(x=>x.cust).filter(v=>v!==null);return {n:g.length,p25:qtile(g,.25),median:qtile(g,.5),p75:qtile(g,.75),customers:c.length>=5?median(c):null,sampleIds:star===10&&g.length>=10?[.25,.5,.75].map(p=>grp[Math.round((g.length-1)*p)].id):[]};});
}
function shopEvidence(a,b){
 const byDay=list=>{const d=Array.from({length:7},()=>[]);for(const r of list){if(!r||!Number.isFinite(r.shop)||!/^\d{4}-\d{2}-\d{2}$/.test(r.day||''))continue;const i=new Date(r.day+'T12:00:00Z').getUTCDay();if(Number.isInteger(i))d[i].push(r.shop);}return d;};
 const x=byDay(a),y=byDay(b),gains=[];let base=0;
 for(let i=0;i<7;i++){if(!x[i].length||!y[i].length)return {ok:false,complete:false};const before=median(x[i]);base+=before;gains.push(median(y[i])-before);}
 const diff=median(gains),mad=median(gains.map(x=>Math.abs(x-diff))),threshold=Math.max(1,Math.abs(base/7)*.03,mad);
 return {ok:diff>threshold&&gains.filter(g=>g>0).length>=5,complete:true,delta:diff,threshold};
}
function fullShelf(st){return completeProducts(st)&&st.every(x=>number(x.stock)>0);}

function isoDay(ms) {return new Date(ms).toISOString().slice(0, 10);}
function reportWindow(ms = Date.now()) {
  const d = new Date(ms), minutes = d.getUTCHours() * 60 + d.getUTCMinutes();
  // Company closing is around 18:00 TCT; do not interpret its settling window as a completed report.
  return {day: isoDay(ms - (minutes < 1080 ? 86400000 : 0)), settled: minutes < 1065 || minutes >= 1100};
}
function firstFullReportDay(ms) {
  const d = new Date(ms), afterClose = d.getUTCHours()*60+d.getUTCMinutes() >= 1065;
  return isoDay(ms + (afterClose ? 2 : 1) * 86400000);
}
function rosterSignature(employees) {
  return (employees || []).map(e => [String(e.id), roleName(e.position) || String(e.position || ''), pick(e, 'wage', 'salary')].join(':')).sort().join('|');
}
function trustedReports(history, now = Date.now()) {
  const limit = reportWindow(now).day, byDay = new Map();
  for (const h of Array.isArray(history) ? history : []) {
    if (h && h.schema === 2 && h.reportSettled && Number.isFinite(h.at) && reportWindow(h.at).settled && reportWindow(h.at).day===h.reportDay && !h.contextChanged && /^\d{4}-\d{2}-\d{2}$/.test(h.reportDay || '') && h.reportDay <= limit && h.reportDay >= isoDay(now - 30 * 86400000) && reconciledHistory(h)) byDay.set(h.reportDay, h);
  }
  return [...byDay.values()].sort((a, b) => a.reportDay.localeCompare(b.reportDay));
}
function near(a, b, tolerance = 5) {
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= tolerance;
}
function sameContext(h, m, kind, product, settings) {
  if (h.roster !== rosterSignature(m.employees) || h.rating !== m.rating || h.pricingEducation !== !!settings.pricingEducation || !!h.productEducation !== !!settings.productEducation) return false;
  if (!near(h.efficiency, m.efficiency) || !near(h.environment, m.environment)) return false;
  if (kind !== 'Advertising' && h.ad !== m.ad) return false;
  return m.stock.every(s => {
    if (kind === 'Price' && s.name === product) return true;
    const old = h.stock.find(x => x.name === s.name);
    return old && old.currentPrice === s.price && old.price === s.price && old.cost === s.cost;
  });
}
function priceBaseline(s, settings) {
  const rrp = num(s.rrp), cost = num(s.cost);
  if (!(rrp > 0) || cost === null || cost < 0) return null;
  return Math.max(Math.floor(cost) + 1, Math.floor(rrp * (100+(settings.pricingEducation?10:0)+(settings.productEducation?5:0))/100));
}
// A zero-sales close has no unit price. Only assign it to a known price
// if the prior calendar close confirms the same posted price and controls.
function observedUnitPrice(x,h,prev,product){
  if(!x || !Number.isFinite(x.cost)||!Number.isInteger(x.currentPrice)||!(x.stock>0)||!Number.isFinite(x.sold)||x.sold<0||!Number.isFinite(x.worth)||x.worth<0)return null;
  if(x.sold>0)return x.price===x.currentPrice && Math.abs(x.worth/x.sold-x.currentPrice)<0.001?x.currentPrice:null;
  const last=prev?.stock?.find(v=>v.name===product);
  if(x.worth!==0 || !last || !prev.context || prev.context!==h.context || last.currentPrice!==x.currentPrice || last.cost!==x.cost)return null;
  return x.currentPrice;
}
function productSamples(history, m, s, settings, now) {
  const reports=trustedReports(history,now), dates=new Map(reports.map(h=>[h.reportDay,h]));
  return reports.filter(h => sameContext(h, m, 'Price', s.name, settings)).map(h => {
    const x = h.stock.find(v => v.name === s.name);
    const price=observedUnitPrice(x,h,dates.get(isoDay(Date.parse(h.reportDay+'T12:00:00Z')-86400000)),s.name);
    if(price===null || price<=s.cost || x.cost!==s.cost || !fullShelf(h.stock))return null;
    return {day: h.reportDay, price, sold: x.sold, worth: x.worth, contribution: x.worth - x.sold * x.cost,shop:settings.mode==='Profit'?h.profit:h.revenue};
  }).filter(Boolean);
}
// Every closed trial counts as tried, including inconclusive, interrupted or early-archived ones.
// This prevents the same price or budget step from being suggested again week after week.
const TRIAL_MEMORY_DAYS=90;
function triedValues(log,kind,product,now=Date.now()){const out=new Set();for(const t of Array.isArray(log)?log:[]){if(!t||t.kind!==kind||(kind==='Price'&&t.product!==product)||!Number.isFinite(t.closedAt)||now-t.closedAt>TRIAL_MEMORY_DAYS*86400000||now<t.closedAt)continue;for(const v of [t.from,t.to])if(Number.isFinite(v))out.add(v);}return out;}
function pricingAdvice(m, history, settings, test = null, now = Date.now(), log=[], explore=false) {
  const reports = trustedReports(history, now), results = [];
  if(m.ledgerStatus==='Unverified')return m.stock.map(s=>({name:s.name,current:s.price,target:s.price,baseline:priceBaseline(s,settings),kind:'Hold',reason:'Daily product sales are not verified against daily shop income.',evidence:'Insufficient',samples:0,proposal:null}));
  for (const s of m.stock) {
    const baseline = priceBaseline(s, settings), current = num(s.price), samples = productSamples(history, m, s, settings, now);
    let target=current, kind='Hold', reason='No other observed price has shown a clear advantage under comparable conditions.';
    let evidence = 'Limited', proposal = null;
    if (baseline === null) {results.push({name: s.name, current, target: null, baseline, kind: 'Check data', reason: 'Missing cost or retail reference.', evidence, samples: 0}); continue;}
    if(current===null){results.push({name:s.name,current,target:null,baseline,kind:'Check data',reason:'Missing live selling price. Refresh before making a change.',evidence:'Unavailable',samples:0});continue;}
    if (current <= s.cost) {
      target = current; kind = 'Review margin'; evidence='Replacement cost only'; reason='At or below the listed replacement cost of '+money(s.cost)+'. Review actual production costs; this is not evidence to raise to retail.';
    } else if (test) {
      target=current;kind='Hold for test';reason='A saved experiment is open. See its separate instruction and results in Reports. No new price is recommended.';
    } else if (reports.length < 3) {
      target = current; kind = 'Hold';
      reason = 'Keep your positive-margin price while collecting evidence. Reference '+money(baseline)+'; not a reason to undercut an existing price.';
    } else {
      const groups = new Map();
      samples.forEach(x => {if (!groups.has(x.price)) groups.set(x.price, []); groups.get(x.price).push(x);});
      const metric = settings.mode === 'Profit' ? 'contribution' : 'worth';
      const here = (groups.get(current) || []).slice(-7);
      const tested=[...groups.entries()].filter(([,list])=>list.length>=3).map(([price,list])=>{const values=list.slice(-7).map(x=>x[metric]),value=median(values);return {price,n:values.length,value,mad:median(values.map(v=>Math.abs(v-value)))};}).sort((a,b)=>b.value-a.value||a.price-b.price);
      const currentValue = here.length >= 3 ? median(here.map(x => x[metric])) : null;
      if (tested.length && tested[0].price !== current && currentValue !== null && fullShelf(m.stock) && shopEvidence(groups.get(current)||[],groups.get(tested[0].price)||[]).ok && tested[0].value-currentValue>Math.max(1,Math.abs(currentValue)*.05,tested[0].mad+median(here.map(x=>Math.abs(x[metric]-currentValue))))) {
        target = tested[0].price; kind = 'Best observed'; evidence = 'Observed, not causal';
        reason = 'Matched weekday observations also support a whole-shop gain. For this product, the price had higher ' + (metric === 'worth' ? 'reported revenue' : 'replacement-cost contribution') + '. The median difference cleared both a 5% guardrail and observed dispersion. This is not proof the price caused the change.';
      } else if (explore && fullShelf(m.stock) && new Set(here.map(z=>new Date(z.day+'T12:00:00Z').getUTCDay())).size===7 && !log.some(t=>t?.kind==='Price'&&Number.isFinite(t.closedAt)&&now-t.closedAt>=0&&now-t.closedAt<7*86400000) && here.length >= 3 && s.cover !== null && s.cover >= 2 && m.environment !== null && m.environment >= 90 && m.efficiency !== null && m.efficiency >= 90) {
        const step=Math.max(1,Math.round(current*0.05));
        const tried=new Set([...samples.map(r=>r.price),...triedValues(log,'Price',s.name,now)]);tried.delete(current);
        const dirs=current>baseline?[current-step,current+step]:[current+step,current-step];
        const testPrice=dirs.find(v=>v>s.cost&&((v>=Math.floor(baseline*.7)&&v<=Math.max(baseline,Math.floor(baseline*1.5)))||Math.abs(v-baseline)<Math.abs(current-baseline))&&!tried.has(v));
        if (Number.isFinite(testPrice)) {
          proposal = {kind: 'Price', product: s.name, from: current, to: testPrice, before: here.slice(-7), objective: settings.mode === 'Profit' ? 'contribution' : 'worth'};
          evidence = 'Test suggestion'; reason = 'Test one unmeasured price close to today\'s price; the direction is a trial, not a forecast.';
        } else reason = 'No unmeasured neighboring price within the trial limits. Hold and compare completed reports.';
      } else if (s.cover !== null && s.cover < 2) reason = 'Replenish inventory first; shortages make price comparisons misleading.';
    }
    results.push({name: s.name, current, target, baseline, kind, reason, evidence, samples: samples.length, proposal});
  }
  // Do not propose several observed price switches on the same day. Repairs to a
  // nonpositive margin are displayed separately and take precedence over trials.
  const required=results.some(r=>r.kind==='Review margin');
  let changed=false;for(const r of results)if(r.kind==='Best observed'){if(required||changed){r.kind='Hold';r.target=r.current;r.reason='Review this previously observed price after the other change is measured.';}else changed=true;}
  // Suggest only one price experiment. Do not mix baseline changes with experiments.
  if (!test && !required && !results.some(r => r.target !== null && r.target !== r.current)) {
    const next = results.filter(r => r.proposal).sort((a, b) => {
      const value = r => avg(r.proposal.before.map(x => x[r.proposal.objective])) / Math.max(0.01, Math.abs(r.proposal.to - r.proposal.from) / r.proposal.from);
      return value(b) - value(a) || a.name.localeCompare(b.name);
    })[0];
    // A trial is never promoted to a price target. Return it only on demand.
    if(next)next.reason='No proven change. The optional experiment is separate from your selling-price recommendation.';
    results.forEach(r => {if (r !== next) r.proposal = null;});
  } else results.forEach(r => r.proposal = null);
  return results;
}
function advertisingAdvice(m, history, settings, priceRows, test = null, now = Date.now(), log = []) {
  const current = num(m.ad);
  if (current === null) return {current, target: null, kind: 'Check data', reason: 'Advertising budget is not available.', proposal: null};
  let target = current, kind = 'Hold', reason = 'No competing advertising budgets or exact demand response are available.', proposal = null;
  const samples = trustedReports(history, now).filter(h => sameContext(h, m, 'Advertising', null, settings) && h.ad === current && h.revenue !== null && h.profit !== null && completeProducts(h.stock) && h.stock.every(s => s.stock > 0 && s.currentPrice === s.price)).slice(-7);
  const affordable = m.funds !== null && m.payroll !== null && m.cost !== null ? Math.max(0, Math.floor(m.funds / settings.reserve - m.payroll - m.cost)) : null;
  const cap = m.revenue !== null ? Math.max(0, Math.floor(m.revenue * settings.adCapPercent / 100)) : null;
  if (affordable !== null && affordable < current) {
    target = affordable; kind = 'Protect cash'; reason = 'Cash reserve guardrail: wages and estimated replacement stock costs leave this daily advertising amount. This is not an optimal-demand estimate.';
  } else if (test) {
    target = current; kind = 'Hold for test'; reason = 'Do not change advertising during another variable\'s test.';
  } else if (priceRows.some(r => r.target !== null && r.target !== r.current)) reason = 'Apply or measure the price recommendation first. Do not change advertising at the same time.';
  else if (m.stock.some(s => s.cover === null || s.cover < 2)) reason = 'Resolve inventory uncertainty or low stock before spending more to attract customers.';
  else if (new Set(samples.map(h=>new Date(h.reportDay+'T12:00:00Z').getUTCDay())).size===7 && affordable !== null && cap !== null && m.efficiency >= 90 && m.environment >= 90) {
    const step = Math.max(100, Math.round(current * 0.1));
    const next = m.profit < 0 ? Math.max(0, current - step) : Math.min(current + step, cap, affordable);
    if (next !== current && triedValues(log,'Advertising',null,now).has(next)) reason = 'Hold. A trial at '+money(next)+' closed within the last '+TRIAL_MEMORY_DAYS+' days; it is not suggested again so soon.';
    else if (next !== current) {
      target = current; kind = 'Hold';
      reason = 'Hold your current budget. Optional trial only: '+money(current)+' -> '+money(next)+' per day. Spending more is not evidence of more sales.';
      proposal = {kind: 'Advertising', product: null, from: current, to: next, before: samples.slice(-7).map(h => ({day: h.reportDay, shop:settings.mode==='Profit'?h.profit:h.revenue,worth:h.revenue,contribution:h.profit})), objective: settings.mode === 'Profit' ? 'contribution' : 'worth'};
    } else reason = 'Your budget is at the selected cash / revenue-share guardrail; do not increase it without evidence.';
  } else reason = 'Hold ' + money(current) + ' per day while collecting comparable completed reports for seven weekdays.';
  return {current, target, kind, reason, proposal, cap, affordable, samples: samples.length};
}
function reconcileLedger(list,revenue,history,at){
 const D=86400000,W=reportWindow(at),id=x=>String(x.name||x.id||''),valid=n=>Number.isSafeInteger(n)&&n>=0;
 const prevDay=isoDay(Date.parse(W.day+'T12:00:00Z')-D);
 const previous=(history||[]).filter(h=>h?.reportDay===prevDay&&Number.isFinite(h.at)&&reportWindow(h.at).settled&&reportWindow(h.at).day===prevDay&&h.reportSettled&&Array.isArray(h.stock)).sort((a,b)=>b.at-a.at)[0];
 const raw=list.map(s=>({name:id(s),qty:pick(s,'sold_amount','sold','daily_sold'),worth:pick(s,'sold_worth'),price:pick(s,'price','sale_price')}));
 const prior=new Map((previous?.stock||[]).map(s=>[s.name,s]));const out=(label,data)=>({label,data,raw});
 if(catalogOK&&!Object.keys(P).length&&!raw.length)return out('Not applicable: no stock lines in this industry',null);
 if(!W.settled||!valid(revenue)||!completeProducts(raw)||!raw.every(x=>Object.prototype.hasOwnProperty.call(P,x.name)&&valid(x.qty)&&valid(x.worth)&&valid(x.price)))return out('Unverified',null);
 let choices=new Map();for(const [dn,dw,label] of [[false,false,'Reported totals reconciled'],[true,true,'Adjacent-close differences reconciled'],[false,true,'Daily units and adjacent receipt differences reconciled'],[true,false,'Adjacent unit differences and daily receipts reconciled']]){
  if((dn||dw)&&(!previous||prior.size!==raw.length))continue;
  const data=raw.map(x=>{const old=prior.get(x.name);const n=dn?(valid(old?.rawQty)?x.qty-old.rawQty:NaN):x.qty,v=dw?(valid(old?.rawWorth)?x.worth-old.rawWorth:NaN):x.worth;
   // A price may have just changed after the reporting close. Both posted values are admissible here;
   // separate price-evidence filters require the realized price to equal the setting under test.
   const prices=[x.price,old?.currentPrice].filter(valid);return valid(n)&&valid(v)&&prices.some(p=>Number.isSafeInteger(p*n)&&v===n*p)?{n,v}:null;});
  if(data.some(x=>!x)||data.reduce((a,x)=>a+x.v,0)!==revenue)continue;
  const key=JSON.stringify(data);if(!choices.has(key))choices.set(key,out(label,data));
 }
 return choices.size===1?[...choices.values()][0]:out('Unverified',null);
}
function reconciledHistory(h){return Array.isArray(h?.stock)&&completeProducts(h.stock)&&Number.isSafeInteger(h.revenue)&&h.revenue>=0&&h.stock.every(s=>s&&Object.prototype.hasOwnProperty.call(P,s.name)&&Number.isSafeInteger(s.sold)&&s.sold>=0&&Number.isSafeInteger(s.worth)&&s.worth>=0&&(s.sold===0?s.worth===0:Number.isSafeInteger(s.price)&&s.price>=0&&s.price*s.sold===s.worth))&&h.stock.reduce((a,s)=>a+s.worth,0)===h.revenue;}

function stockRow(s, history, days, now = Date.now()) {
  const name = s.name || String(s.id), base = P[name] || [];
  const stock = pick(s, 'in_stock', 'stock', 'quantity'), sold = pick(s, 'sold_amount', 'sold', 'daily_sold');
  const ordered = pick(s, 'on_order', 'ordered'), price = pick(s, 'price', 'sale_price');
  const cost = base[0]>0 ? (pick(s, 'cost', 'buy_price') ?? base[0]) : null, rrp = pick(s, 'rrp') ?? base[1] ?? null;
  const worth = pick(s, 'sold_worth');
  const realized = sold > 0 && worth !== null ? worth / sold : null;
  const realizedPrice = realized !== null && Math.abs(realized - Math.round(realized)) < 0.001 ? Math.round(realized) : null;
  const window = reportWindow(now);
  const previous = trustedReports(history, now).filter(h => h.reportDay !== window.day).slice(-6).map(h => h.stock.find(x => x.name === name)?.sold).filter(v => Number.isFinite(v) && v >= 0);
  const readings = [...previous]; if (window.settled && sold !== null && sold >= 0) readings.push(sold);
  const demand = avg(readings), safeDays = Math.max(1, Math.min(14, Number(days) || 3));
  return {name, stock, sold, ordered, price, cost, rrp, worth, realizedPrice, demand, cover: demand > 0 && stock !== null ? stock / demand : null, order: [stock, ordered, demand].every(v => Number.isFinite(v) && v >= 0) ? Math.max(0, Math.ceil(safeDays * demand - stock - ordered)) : null};
}
function normalize(data, history, settings, now = Date.now()) {
  const c = data.company || {}, d = data.company_detailed || data.company_details || {};
  const employees = arr(data.company_employees).filter(e => e && typeof e === 'object' && idOf(e.id)!==idOf(c.director));
  const list=arr(data.company_stock),ledger=reconcileLedger(list,pick(c,'daily_income'),history,now);
  const stock=list.map((s,i)=>{const hit=ledger.data?.[i],out=stockRow({...s,sold_amount:hit?.n??null,sold:null,daily_sold:null,sold_worth:hit?.v??null},history,settings.days,now);out.rawQty=ledger.raw[i]?.qty;out.rawWorth=ledger.raw[i]?.worth;if(!hit){out.demand=out.cover=out.order=null;}return out;});
  const revenue = pick(c, 'daily_income'), ad = pick(d, 'advertising_budget', 'advertising'), storage = pick(d.upgrades, 'storage_space', 'storage_capacity') ?? pick(d, 'storage_space', 'storage_capacity');
  const payroll = employees.length===0 && number(c.employees_hired)===0 && data.company_employees && typeof data.company_employees==='object' ? 0 : employees.length ? sum(employees.map(e => pick(e, 'wage', 'salary'))) : null;
  const cost = sum(stock.map(s => s.cost !== null && s.sold !== null ? s.cost * s.sold : null));
  const expenses = [ad, payroll, cost].every(v => v !== null) ? ad + payroll + cost : null;
  return {c, d, employees, stock, ledgerStatus:ledger.label,salesCheck:salesCheckDetail(list,revenue,now),revenue, ad, payroll, cost, expenses, rawStock: list[0] || null, profit: revenue !== null && expenses !== null ? revenue - expenses : null,
    storage, funds: pick(d, 'company_funds', 'funds'), rating: pick(c, 'rating'), cap: pick(c, 'employees_capacity', 'capacity'), customers: pick(c, 'daily_customers'), trains: pick(d, 'trains_available', 'trains'), efficiency: pick(d, 'efficiency'), environment: pick(d, 'environment'), observedAt: now};
}
function makeObservation(m, settings, at = Date.now()) {
  const window = reportWindow(at);
  const stock = m.stock.map(s => ({name: s.name, sold: s.sold, price: s.realizedPrice, currentPrice: s.price, stock: s.stock, ordered: s.ordered, cost: s.cost, worth: s.worth, rawQty:s.rawQty,rawWorth:s.rawWorth}));
  const context = JSON.stringify({roster: rosterSignature(m.employees), productEducation:!!settings.productEducation, ad: m.ad, prices: stock.map(s => [s.name, s.currentPrice]), rating: m.rating, pricingEducation: !!settings.pricingEducation});
  return {schema: 2, productEducation:!!settings.productEducation,  day: window.day, reportDay: window.day, reportSettled: window.settled, at, context,
    roster: rosterSignature(m.employees), pricingEducation: !!settings.pricingEducation, revenue: m.revenue, profit: m.profit, ad: m.ad, payroll: m.payroll, cost: m.cost, funds: m.funds, rating: m.rating, customers: m.customers, efficiency: m.efficiency, environment: m.environment, staff: m.employees.length, stock, staffStats:(m.employees||[]).map(e=>{const s=employeeStats(e);return [String(e.id),roleName(e.position)||'',s.manual_labor,s.intelligence,s.endurance];})};
}
// A service/manufactured line may have observable sales but no replacement cost.
// Never substitute zero cost into Profit mode. Evaluate revenue only in Growth mode.
function decisions(m,h,s,test=null,now=Date.now()){
 const rows=pricingAdvice(m,h,s,test,now);if(test||s.mode==='Profit'||m.ledgerStatus==='Unverified'||!fullShelf(m.stock))return rows;
 const reports=trustedReports(h,now),dates=new Map(reports.map(x=>[x.reportDay,x]));let changed=rows.some(x=>x.kind==='Best observed');
 for(const r of rows){const item=m.stock.find(x=>x.name===r.name);if(!item||item.cost!==null||!own(P,item.name)||P[item.name][0]>0)continue;
  r.kind='Hold';r.target=item.price;r.reason='Not orderable. Production cost is unknown; no profit estimate. A revenue comparison requires all weekdays at both settings.';
  if(changed||!Number.isFinite(item.price)||item.price<=0)continue;const groups=new Map();
  for(const v of reports){if(!fullShelf(v.stock)||!sameContext(v,m,'Price',item.name,s))continue;const x=v.stock.find(x=>x.name===item.name);if(!x||!Number.isSafeInteger(x.currentPrice)||x.currentPrice<=0)continue;
   const prev=dates.get(isoDay(Date.parse(v.reportDay+'T12:00:00Z')-86400000));if(!((x.sold>0&&x.price===x.currentPrice)||(x.sold===0&&x.worth===0&&prev?.context===v.context&&v.context)))continue;
   if(!groups.has(x.currentPrice))groups.set(x.currentPrice,[]);groups.get(x.currentPrice).push({day:v.reportDay,shop:v.revenue,worth:x.worth});}
  const baseline=groups.get(item.price)||[];const options=[];for(const [p,observed] of groups){if(p===item.price||!shopEvidence(baseline,observed).ok)continue;const a=median(baseline.map(v=>v.worth)),b=median(observed.map(v=>v.worth));if(b-a>Math.max(1,Math.abs(a)*.05))options.push({p,gain:b-a});}options.sort((x,y)=>y.gain-x.gain);
  if(options.length){r.kind='Best observed';r.target=options[0].p;r.reason='Higher observed product revenue and a matched-weekday whole-company gain. Not a margin estimate or causal proof.';changed=true;}}
 return rows;
}
// Buyers with trains still owed, oldest booking first (first booked, first delivered).
// Buyer reminders for Today: money unpaid for 2+ days, and weekly or monthly deals ending within 3 days
// (unless the buyer already has a newer sale).
function tlChase(b,now=Date.now()){const today=tlDay(now),old=tlDay(now-2*86400000),soon=tlDay(now+3*86400000),out=[],live=(b?.sales||[]).filter(s=>!s.void);
 for(const s of live){const t=tlTotals(s);if(t.due>0&&s.day<=old)out.push({kind:'unpaid',id:s.id,buyer:s.buyer,due:t.due,since:s.day});
  if(['week','month'].includes(s.term)&&tlCalendar(s.start)){const end=tlPeriod(s.term,s.start).end;if(end>=today&&end<=soon&&!live.some(x=>x!==s&&x.buyer===s.buyer&&x.player===s.player&&x.day>s.day))out.push({kind:'ending',id:s.id,buyer:s.buyer,end,owed:t.owed});}}
 return out.sort((a,b)=>(a.kind===b.kind?0:a.kind==='unpaid'?-1:1)||String(a.since||a.end).localeCompare(String(b.since||b.end)));}
function tlRenewMessage(s){const t=tlTotals(s),w=tlPeriod(s.term,s.start);return 'Your '+TL_TERMS[s.term].toLowerCase()+' train deal ('+w.start+' to '+w.end+') ends '+w.end+'. '+t.given+' of '+s.qty+' trains delivered'+(t.owed?', '+t.owed+' still owed':'')+(t.due>0?', '+money(t.due)+' unpaid':'')+'. Would you like to renew?';}
function tlOwedList(b){return (b?.sales||[]).filter(s=>!s.void&&tlTotals(s).owed>0).sort((x,y)=>x.day.localeCompare(y.day)||x.at-y.at).map(s=>({buyer:s.buyer+(s.player?' ['+s.player+']':''),owed:tlTotals(s).owed,due:tlTotals(s).due,day:s.day}));}
// Median price per train across this director's own sales in the last 60 days (unit or flat packages).
function tlUnitValue(b,now=Date.now()){const since=tlDay(now-60*86400000),v=(b?.sales||[]).filter(s=>!s.void&&s.day>=since&&s.qty>0).map(s=>s.pricing==='flat'?s.flat/s.qty:s.unit).filter(Number.isFinite);return v.length?median(v):null;}
// Reported effectiveness penalties (Torn's own numbers). No thresholds are invented: any penalty is listed.
// Days of stock and overstock. Torn counts stock in hand plus stock on its way against storage. A product
// holding more than 30 days of sales (or 4x your coverage setting, if larger) is overstocked: the extra
// is cash on a shelf and storage a faster seller may need. "Tied up" values stock beyond your coverage
// setting at cost.
const OVERSTOCK_DAYS=30;
function stockHealth(m,settings){const keep=Math.max(1,Math.min(14,Number(settings?.days)||3)),limit=Math.max(OVERSTOCK_DAYS,keep*4);
 const rows=(m.stock||[]).filter(s=>own(P,s.name)&&P[s.name][0]>0&&s.demand>0&&Number.isFinite(s.stock)).map(s=>{const held=s.stock+(Number.isFinite(s.ordered)?s.ordered:0),days=held/s.demand,over=days>limit;
  return {name:s.name,days,over,tied:over&&Number.isFinite(s.cost)?Math.round(Math.max(0,held-keep*s.demand)*s.cost):0};});
 const sb=storageBasis(m),over=rows.filter(r=>r.over);
 return {rows,keep,limit,full:sb.basis==='capacity'&&sb.share>=0.98,share:sb.share,low:rows.filter(r=>r.days<2),over,tied:over.reduce((a,r)=>a+r.tied,0)};}
const dayCount=d=>d<1?'under a day':d<10?Math.round(d*10)/10+' days':Math.round(d).toLocaleString()+' days';
function employeeAlerts(es){const out=[];for(const e of es||[]){const f=e?.effectiveness||{};for(const [k,label] of [['addiction','addiction'],['inactivity','inactivity']]){const v=Number(f[k]);if(Number.isFinite(v)&&v<0)out.push({name:String(e.name||e.id),kind:label,points:v});}}return out.sort((a,b)=>a.points-b.points);}
// The director's daily brief. Every item says where its number comes from:
// Reported = Torn's figure; Your ledger / Your reports = recorded on this device; Estimate = this script's model.
function todayPlan(m,x){const items=[],add=(level,tag,title,detail,tab,act)=>items.push({level,tag,title,detail:detail||'',tab:tab||null,...(act?{act}:{})});
 if(Number.isFinite(m.funds)&&Number.isFinite(m.payroll)&&Number.isFinite(m.ad)&&m.funds<m.payroll+m.ad)add('urgent','Reported','Funds do not cover one day of wages and advertising','Funds '+money(m.funds)+' against '+money(m.payroll+m.ad)+' per day. Add funds or lower advertising before anything else.','Reports');
 const empty=(m.stock||[]).filter(s=>own(P,s.name)&&P[s.name][0]>0&&s.stock===0);if(empty.length)add('urgent','Reported','Out of stock: '+empty.map(s=>s.name).join(', '),'Products with no stock earn nothing today. See the order below.','Stock');
 const h=x.health;if(h){const over=h.over.map(r=>r.name+' '+dayCount(r.days)).join(', '),tied=h.tied>0?' ('+money(h.tied)+' of stock beyond '+h.keep+' days)':'';
  if(h.full&&h.low.length)add('urgent','Reported','Storage full: '+h.low.map(r=>r.name+' runs out in '+dayCount(r.days)).join(', '),(over?'Most of the room is held by '+over+tied+'. ':'')+'There is no room to order more until stock sells.','Stock');
  else if(h.over.length)add('info','Estimate','Overstocked: '+over,'Stock in hand and on order'+tied+'. The order list skips it until it sells down.'+(h.full?' Storage is full.':''),'Stock');}
 if(x.bankCheck?.exceeded)add('info','Reported','Train bank reads '+x.bankCheck.bank+', above the assumed '+TL_BANK_CAP+' cap','The 20-train cap is evidently wrong for your company, so bank tracking and the full-bank warning are off. Paste Diagnostics to the desk maintainer.','Trains');
 if(x.backup)add('do','Your records','Back up your records',x.backup,'Reports');
 for(const c of (x.chase||[]).slice(0,4))if(c.kind==='unpaid')add('do','Your ledger','Collect '+money(c.due)+' from '+c.buyer,'Unpaid since '+profitLabel(c.since)+'.','Trains',{label:'Message '+c.buyer,sale:c.id,kind:'status'});
  else add('do','Your ledger',c.buyer+'\'s deal ends '+profitLabel(c.end),(c.owed?c.owed+' train(s) still owed. ':'')+'Ask whether they want to renew.','Trains',{label:'Message '+c.buyer,sale:c.id,kind:'renew'});
 const cap=x.trains;if(cap){const owed=x.owedList||[];
  if(cap.full)add('urgent','Reported bank','Train bank is full ('+TL_BANK_CAP+'/'+TL_BANK_CAP+')','Trains generated at the next close are lost unless some are delivered or used first.','Trains');
  if(cap.deliverNow>0){let left=cap.deliverNow;const plan=[];for(const o of owed){if(!left)break;const n=Math.min(left,o.owed);plan.push(o.buyer+': '+n);left-=n;}add('do','Your ledger','Deliver '+cap.deliverNow+' owed train(s)',plan.join(' · ')+'. Oldest bookings first. Training a buyer is logged as their delivery from company news.','Trains');}
  if(cap.short>0)add('info','Your ledger',cap.short+' promised train(s) are not in the bank yet','They will come from future generation. Do not train staff until buyers are covered.','Trains');}
 else add('info','Your ledger','Train bank not verified','No train commitments can be checked. Do not promise or spend trains from this screen.','Trains');
 const st=x.staff;if(x.trial)add('keep','Your reports','Keep staffing unchanged','A price or advertising trial is running.','Team');
 else if(st?.moves?.length)add('do','Estimate','Move '+st.moves.length+' employee(s) together',st.moves.map(v=>v.name+': '+v.from+' → '+v.to+' ('+v.before+' → '+v.after+' work pts)').join(' · ')+'. Every mover gains points; seat counts unchanged.','Team');
 else if(st?.issues?.length)add('do','Reported','Check '+st.issues.length+' employee record(s)',st.issues.map(v=>v.name+' '+v.why).join(' '),'Team');
 else add('keep','Estimate','Keep current positions',st?.reason||'','Team');
 for(const a of x.alerts||[])add('do','Reported',a.name+': '+a.points+' effectiveness from '+a.kind,a.kind==='addiction'?'Torn reports an addiction penalty. Consider talking with them about rehab.':'Torn reports an inactivity penalty. Check in with them.','Team');
 const o=x.order;if(o&&!o.error&&o.total>0)add('do','Estimate','Order stock: '+money(o.total),o.rows.filter(r=>r.order>0).map(r=>r.name+' × '+r.order.toLocaleString()).join(' · ')+'. Keeps '+money(o.reserve)+' for wages and advertising'+(o.limited?'; limited by '+o.limitedBy:'')+'.','Stock');
 else if(o?.none)add('keep','Reported','No stock to order','This industry has no purchasable stock.','Stock');
 else if(o?.error)add('info','Estimate','No order prepared',o.error,'Stock');
 else add('keep','Estimate','No stock order needed','Stock on hand and on order covers the selected days.','Stock');
 const pr=(x.prices||[]).filter(r=>r.kind==='Best observed'||r.kind==='Review margin');if(pr.length)for(const r of pr)add('do','Your reports',r.kind==='Review margin'?r.name+': price is at or below cost':r.name+': '+money(r.current)+' → '+money(r.target),r.reason,'Stock');
 else if((x.prices||[]).length)add('keep','Your reports','Hold all prices','No other price has shown a whole-company gain under matched weekdays.','Stock');
 if(x.ads?.kind==='Protect cash')add('do','Reported','Lower advertising to '+money(x.ads.target)+' per day',x.ads.reason,'Reports');else if(x.ads)add('keep','Your reports','Hold advertising at '+money(x.ads.current)+' per day',x.ads.reason,'Reports');
 if(x.trial&&x.review)add('info','Your reports','Trial: '+(x.trial.product||'advertising')+' '+money(x.trial.from)+' → '+money(x.trial.to),x.review.text,'Reports');
 if(x.missed>0)add('info','Your reports',x.missed+' close(s) missed in the last 7 days',(bgPref?'Closes are recorded by themselves when Torn is open after 18:20 TCT, so visit Torn once a day.':'Open the desk once a day after 18:20 TCT.')+' Price evidence needs every weekday.','Reports');
 const order={urgent:0,do:1,info:2,keep:3};items.sort((a,b)=>order[a.level]-order[b.level]);const acts=items.filter(i=>i.level==='urgent'||i.level==='do').length;
 return {headline:acts?acts+(acts===1?' thing':' things')+' to do today':'Keep your current setup today',items};}
function captureMix(m){const roster=m.employees,counts=dict();for(const e of roster){const r=roleName(e.position);if(!r||!own(R,r)||!idOf(e.id)||number(e.wage??e.salary)===null)return null;counts[r]=(counts[r]||0)+1;}if(!roster.length||!completeProducts(m.stock)||!Number.isFinite(m.ad)||m.stock.some(s=>!Number.isFinite(s.price)))return null;
 return {counts,layout:JSON.stringify(Object.entries(counts).sort()),controls:JSON.stringify([m.rating,m.ad,roster.map(e=>[String(e.id),number(e.wage??e.salary)]).sort(),m.stock.map(x=>[x.name,x.price,x.cost]).sort()])};}
function layoutEvidence(m,h,cfg,now=Date.now()){
 const cur=captureMix(m);if(!cur||!fullShelf(m.stock))return null;const rows=trustedReports(h,now),dates=new Map(rows.map(v=>[v.reportDay,v])),bins=new Map();for(const v of rows){const x=v.layoutEvidence,prior=dates.get(isoDay(Date.parse(v.reportDay+'T12:00:00Z')-86400000));if(!x||!prior?.layoutEvidence||x.controls!==cur.controls||prior.layoutEvidence.controls!==cur.controls||prior.layoutEvidence.layout!==x.layout||!fullShelf(v.stock)||!fullShelf(prior.stock)||!near(v.environment,m.environment)||!near(v.efficiency,m.efficiency))continue;const y=cfg.mode==='Profit'?v.profit:v.revenue;if(!Number.isFinite(y))continue;if(!bins.has(x.layout))bins.set(x.layout,{counts:x.counts,rows:[]});bins.get(x.layout).rows.push({day:v.reportDay,shop:y});}
 const baseline=bins.get(cur.layout)?.rows||[];let best=null;for(const [mix,g] of bins){if(mix===cur.layout)continue;const evidence=shopEvidence(baseline,g.rows);if(!evidence.ok||best&&evidence.delta<=best.delta)continue;const proposal=staffing(m,g.counts);if(!proposal.moves.length)continue;best={...evidence,moves:proposal.moves,counts:g.counts,n0:baseline.length,n1:g.rows.length};}return best;
}

function inspectTest(test, m, history, settings, now = Date.now()) {
  if (!test) return null;
  if(m.ledgerStatus==='Unverified')return {phase:'measuring',text:'Waiting for reconciled daily product sales; no new recommendation.'};
  const current = test.kind === 'Price' ? m.stock.find(s => s.name === test.product)?.price : m.ad;
  if (test.status === 'planned') return {phase: 'planned', current, text: 'Set ' + (test.product || 'daily advertising') + ' to ' + money(test.to) + ' using Torn, then refresh. No change has been made by this script.'};
  if (current !== test.to) return {phase: 'interrupted', text: 'The tested setting changed. Cancel this test or restore its planned value before drawing conclusions.'};
  const initial=test.controls;
  if(!initial||rosterSignature(m.employees)!==initial.roster||m.rating!==initial.rating||!!settings.pricingEducation!==initial.pricingEducation||!!settings.productEducation!==!!initial.productEducation||!near(m.efficiency,initial.efficiency)||!near(m.environment,initial.environment)||(test.kind==='Price'&&m.ad!==initial.ad)||!initial.prices.every(([name,price])=>(test.kind==='Price'&&name===test.product)||m.stock.find(s=>s.name===name)?.price===price))return {phase:'interrupted',text:'Staffing, other prices, advertising, rating, or operating conditions changed. Close this experiment and establish a new baseline.'};
  const allReports=trustedReports(history,now),dates=new Map(allReports.map(h=>[h.reportDay,h]));
  const reports = allReports.filter(h => h.reportDay >= test.firstFullDay && sameContext(h, m, test.kind, test.product, settings));
  // Compare against the recorded starting controls, not only against today's settings.
  const accepted = reports.filter(h => {
    const controls = test.controls;
    if (!controls || h.roster !== controls.roster || h.rating !== controls.rating || h.pricingEducation !== controls.pricingEducation || !near(h.efficiency, controls.efficiency) || !near(h.environment, controls.environment)) return false;
    if (test.kind === 'Price' && h.ad !== controls.ad) return false;
    return controls.prices.every(([name, price]) => test.kind === 'Price' && name === test.product || h.stock.find(s => s.name === name)?.currentPrice === price);
  }).map(h => {
    if (test.kind === 'Advertising') {
      if (h.ad !== test.to || h.revenue === null || h.profit === null || h.stock.some(s => !(s.stock > 0) || s.price !== s.currentPrice)) return null;
      return {day:h.reportDay,shop:test.objective==='contribution'?h.profit:h.revenue,worth:h.revenue,contribution:h.profit};
    }
    const s = h.stock.find(x => x.name === test.product);
    if(observedUnitPrice(s,h,dates.get(isoDay(Date.parse(h.reportDay+'T12:00:00Z')-86400000)),test.product)!==test.to)return null;
    if(!fullShelf(h.stock))return null;return {day:h.reportDay,shop:test.objective==='contribution'?h.profit:h.revenue,worth: s.worth, contribution: s.worth - s.sold * s.cost};
  }).filter(Boolean);
  if (accepted.length < 3) return {phase: 'measuring', n: accepted.length, text: accepted.length + ' comparable full report(s); need all seven weekdays. The change day and mixed-setting reports are excluded.'};
  const objective=test.objective, pre=test.before.map(s=>s[objective]), post=accepted.slice(0,7).map(s=>s[objective]);if(![...pre,...post].every(Number.isFinite))return {phase:'interrupted',text:'Missing comparable objective values.'};const before=median(pre),after=median(post);
  if (!Number.isFinite(before) || !Number.isFinite(after)) return {phase: 'interrupted', text: 'Missing baseline totals; do not infer an improvement.'};
  const threshold = Math.max(1, Math.abs(before) * 0.03,median(pre.map(v=>Math.abs(v-before)))+median(post.map(v=>Math.abs(v-after)))), delta = after - before;
  if (Math.abs(delta) <= threshold && accepted.length < 6) return {phase: 'measuring', n: accepted.length, text: 'The median change has not cleared the noise and 3% guardrails. Hold until six comparable reports.'};
  if(test.kind==='Price'||test.kind==='Advertising'){
    const liveShelf=fullShelf(m.stock);if(!liveShelf)return {phase:'interrupted',text:'Out-of-stock or incomplete current inventory; no experiment decision.'};
    if(!shopEvidence(test.before,test.before).complete || test.before.some(r=>!Number.isFinite(r.shop)))return {phase:'inconclusive',text:'Legacy trial lacks a whole-shop weekday baseline. Archive without a new recommendation.'};
    const comparison=shopEvidence(test.before,accepted);if(!comparison.complete)return {phase:'measuring',n:accepted.length,text:'Collect comparable reports for all seven weekdays at both settings. No change recommended yet.'};
    if(delta>threshold&&!comparison.ok)return {phase:'inconclusive',text:'The whole-shop objective did not clear the matched-weekday checks. No change recommended.'};
    if(Math.abs(delta)<=threshold)return {phase:'inconclusive',text:'Comparable prices are within the observed noise. No change recommended.'};
    if(delta < -threshold && !shopEvidence(accepted,test.before).ok)return {phase:'inconclusive',text:'The shop-wide evidence does not support reverting this setting. No change recommended.'};
  }
  const keep = delta > threshold;
  return {phase: 'complete', n: accepted.length, keep, target: keep ? test.to : test.from, delta, before, after,
    text: (keep ? 'Keep ' : 'Return to ') + money(keep ? test.to : test.from) + '. Median observed daily ' + (objective === 'worth' ? 'revenue' : 'replacement-cost contribution') + ' changed by ' + money(delta) + '; this is observational evidence, not causal proof.'};
}

// Train sales: separate local, company-scoped accounting. No payments or gameplay requests.
const TL_SCHEMA=2;
const tlDay=(ms=Date.now())=>new Date(ms).toISOString().slice(0,10);
const tlOK=(test,text)=>{if(!test)throw Error(text);};
const tlNum=(v,max,min=0)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
const tlDate=d=>typeof d==='string'&&/^20\d\d-\d\d-\d\d$/.test(d)&&Number.isFinite(Date.parse(d+'T00:00:00Z'))&&tlDay(Date.parse(d+'T00:00:00Z'))===d&&d<=tlDay();
const tlId=id=>typeof id==='string'&&/^[A-Za-z0-9_-]{8,80}$/.test(id);
const tlNewId=()=>typeof crypto.randomUUID==='function'?crypto.randomUUID():Array.from(crypto.getRandomValues(new Uint8Array(16)),x=>x.toString(16).padStart(2,'0')).join('');
const tlEmpty=id=>({schema:TL_SCHEMA,company:id,rev:0,sales:[],days:{},uses:[]});
const TL_BANK_CAP=20;
// A term is one booked package. It never posts an automatic renewal, payment or delivery.
const TL_TERMS=Object.freeze({once:'One-time',week:'Weekly',month:'Monthly'});
function tlCalendar(d){return typeof d==='string'&&/^20\d\d-\d\d-\d\d$/.test(d)&&Number.isFinite(Date.parse(d+'T00:00:00Z'))&&tlDay(Date.parse(d+'T00:00:00Z'))===d;}
function tlPeriod(term,start){
 tlOK(['week','month'].includes(term)&&tlCalendar(start),'Enter a valid package start date (TCT).');
 const [y,m,d]=start.split('-').map(Number);
 // Last day inclusive. If the anniversary does not exist next month, include its final day.
 const last=term==='week'?Date.UTC(y,m-1,d+6):Date.UTC(y,m,Math.min(d-1,new Date(Date.UTC(y,m+1,0)).getUTCDate()));
 return {start,end:tlDay(last)};
}
function tlTerms(s){return s.term===undefined?'Unspecified (older sale)':TL_TERMS[s.term];}
function tlWindow(s){if(!['week','month'].includes(s.term))return '';const a=tlPeriod(s.term,s.start);return a.start+' to '+a.end;}
const tlAmount=s=>s.pricing==='flat'?s.flat:s.qty*s.unit;
const tlRate=s=>s.pricing==='flat'?money(s.flat)+' per package':money(s.unit)+' per train';
// A plain status message the director can paste to a buyer. Built from this device's ledger only.
function tlBuyerMessage(s){const t=tlTotals(s);return 'Train sale booked '+s.day+' ('+tlTerms(s)+'): '+t.given+' of '+s.qty+' trains delivered, '+t.owed+' still owed. Paid '+money(tlAmount(s)-t.due)+' of '+money(tlAmount(s))+(t.due>0?', '+money(t.due)+' outstanding.':', fully paid.');}
function tlTotals(s){let given=0,paid=0;for(const e of s.events)if(!e.void){if(e.kind==='delivery')given+=e.n;else paid+=e.n;}return {given,paid,owed:s.void?0:s.qty-given,due:s.void?0:tlAmount(s)-paid};}
function tlValidate(b,id){
 // Earlier sales contain no term. Retain the original IDs, amounts and events rather than guessing.
 if(b&&b.schema===1){tlOK(Array.isArray(b.sales)&&b.sales.every(s=>s&&s.term===undefined&&s.pricing===undefined&&s.flat===undefined&&s.start===undefined),'Unrecognized version 1 ledger.');b={...b,schema:TL_SCHEMA};}
 tlOK(b&&b.schema===TL_SCHEMA&&tlNum(id,9999999999,1)&&b.company===id&&tlNum(b.rev,1e12)&&Array.isArray(b.sales)&&b.sales.length<=20000&&b.days&&Object.getPrototypeOf(b.days)===Object.prototype,'Invalid train ledger or wrong company.');
 const ids=new Set();let combinedValue=0;const unique=k=>{tlOK(tlId(k)&&!ids.has(k),'Duplicate or invalid train entry ID.');ids.add(k);};
 for(const s of b.sales){tlOK(s&&typeof s==='object','Invalid sale.');unique(s.id);tlOK(tlDate(s.day)&&typeof s.buyer==='string'&&s.buyer.trim()===s.buyer&&s.buyer.length>=1&&s.buyer.length<=64&&!/[\u0000-\u001f\u007f]/.test(s.buyer)&&typeof s.player==='string'&&/^(?:[1-9]\d{0,9})?$/.test(s.player),'Check the sale date, buyer name or player ID.');
 const period=['week','month'].includes(s.term);
 tlOK((s.term===undefined||(typeof s.term==='string'&&Object.prototype.hasOwnProperty.call(TL_TERMS,s.term)))&&(period?tlCalendar(s.start):s.start==null),'Invalid train sale term or coverage date.');
 tlOK(s.pricing===undefined||s.pricing==='unit'||s.pricing==='flat','Invalid train price basis.');
 const validPrice=s.pricing==='flat'?s.unit==null&&tlNum(s.flat,1e13,1):tlNum(s.unit,1e9,1)&&s.flat==null;
 tlOK(tlNum(s.qty,10000,1)&&validPrice&&tlNum(s.at,Date.now()+300000,1)&&typeof s.void==='boolean'&&Array.isArray(s.events)&&s.events.length<=20000,'Invalid quantity, unit price or sale record.');combinedValue+=tlAmount(s);tlOK(Number.isSafeInteger(combinedValue),'Ledger amount is too large.');
 for(const e of s.events){unique(e.id);tlOK(tlDate(e.day)&&e.day>=s.day&&['delivery','payment'].includes(e.kind)&&tlNum(e.n,e.kind==='delivery'?s.qty:tlAmount(s),1)&&tlNum(e.at,Date.now()+300000,1)&&typeof e.void==='boolean'&&(e.src===undefined||(e.src==='news'&&e.kind==='delivery'&&idOf(e.who)&&(e.name===undefined||(typeof e.name==='string'&&e.name.length<=64)))),'Invalid payment/delivery amount or date.');}
 const t=tlTotals(s);tlOK(t.given<=s.qty&&t.paid<=tlAmount(s),'Cannot record more than the remaining quantity or amount.');tlOK(!s.void||(!t.given&&!t.paid),'Reverse deliveries and payments before voiding their sale.');}
 if(b.uses===undefined)b.uses=[];tlOK(Array.isArray(b.uses)&&b.uses.length<=20000,'Invalid staff-training log.');
 for(const u of b.uses){tlOK(u&&typeof u==='object','Invalid staff-training entry.');unique(u.id);tlOK(tlDate(u.day)&&tlNum(u.n,TL_BANK_CAP,1)&&tlNum(u.at,Date.now()+300000,1)&&typeof u.void==='boolean'&&(u.who===undefined||idOf(u.who))&&(u.role===undefined||(typeof u.role==='string'&&u.role.length<=128))&&(u.src===undefined||u.src==='news')&&(u.name===undefined||(typeof u.name==='string'&&u.name.length<=64))&&(u.keep===undefined||u.keep===true)&&(u.moved===undefined||(u.void===true&&['sale','manual'].includes(u.moved))),'Invalid staff-training entry.');}tlOK(b.newsTrainAt===undefined||(Number.isFinite(b.newsTrainAt)&&b.newsTrainAt>=0),'Invalid news import mark.');
 for(const [d,o] of Object.entries(b.days)){tlOK(tlDate(d)&&o&&Array.isArray(o)&&o.length>=1&&o.length<=2,'Invalid bank history.');for(const s of o)tlOK(tlNum(s.at,Date.now()+300000,1)&&tlDay(s.at)===d&&tlNum(s.bank,20)&&(s.expected===null||tlNum(s.expected,100)),'Invalid bank observation.');tlOK(o.length<2||o[0].at<o[1].at,'Invalid bank observation order.');}return b;
}
function tlGain(m){const base=number(m.rating);if(!m.c||number(m.c.employees_hired)!==m.employees?.length)return {base,bonus:null,total:null};if(!tlNum(base,10))return {base:null,bonus:null,total:null};let ee=0;for(const e of m.employees){const a=category.abilities[roleName(e.position)];if((!a||a==='unknown')&&!/^unassigned$/i.test(e.position||''))return {base,bonus:null,total:null};if(a!=='trainer')continue;const n=number(e.effectiveness?.total);if(n===null)return {base,bonus:null,total:null};ee+=n;}const bonus=Math.round(ee/100);return {base,bonus,total:base+bonus};}
function tlObserve(b,m,at){if(!tlNum(m.trains,20))return false;const d=tlDay(at),a=[...(b.days[d]||[]),{at,bank:m.trains,expected:tlGain(m).total}].sort((x,y)=>x.at-y.at);b.days[d]=a[0].at===a.at(-1).at?[a.at(-1)]:[a[0],a.at(-1)];return true;}
// Train sales in the operating picture: payments actually received (cash) and sales booked
// (commitments) by TCT date, from this device's ledger. Torn does not count either in company income.
function tlIncome(b,now=Date.now(),days=7){const from=tlDay(now-(days-1)*86400000),to=tlDay(now);let received=0,booked=0,units=0,owedUnits=0,due=0;const byDay={};
 for(const s of b?.sales||[]){if(s.void)continue;const t=tlTotals(s);owedUnits+=t.owed;due+=t.due;if(s.day>=from&&s.day<=to){booked+=tlAmount(s);units+=s.qty;}
  for(const e of s.events||[])if(!e.void&&e.kind!=='delivery'){byDay[e.day]=(byDay[e.day]||0)+e.n;if(e.day>=from&&e.day<=to)received+=e.n;}}
 return {days,received,booked,units,owedUnits,due,perDay:received/days,byDay};}
// Profit tracker, stored compactly per director and company. Days are TCT close dates. Daily rows are
// kept only for the current Monday-Sunday week; finished weeks fold into week totals (a week that
// crosses a month boundary becomes two parts, so every month adds up exactly). Week totals are kept for
// this month and last month; older ones fold into month totals, kept for this calendar year and last
// year; older months fold into year totals (the last 10 years are kept).
// Gross profit = sales - stock replacement cost of the units sold. Net also takes off wages and ads.
// Train receipts are not stored here: they are read live from the train ledger, which keeps every payment.
const PROFIT_YEARS=10;
function dayAdd(d,n){return isoDay(Date.parse(d+'T00:00:00Z')+n*86400000);}
function weekStart(d){const t=Date.parse(d+'T00:00:00Z');return isoDay(t-((new Date(t).getUTCDay()+6)%7)*86400000);}
function monthBefore(m){const [y,mo]=m.split('-').map(Number);return mo===1?(y-1)+'-12':y+'-'+String(mo-1).padStart(2,'0');}
function monthEnd(m){const [y,mo]=m.split('-').map(Number);return isoDay(Date.UTC(y,mo,0));}
function profitDay(h){if(!h||!/^\d{4}-\d{2}-\d{2}$/.test(h.reportDay||'')||!h.reportSettled||!Number.isSafeInteger(h.revenue)||h.revenue<0)return null;
 const gross=Number.isFinite(h.cost)?h.revenue-h.cost:null;return {sales:h.revenue,gross,net:gross!==null&&Number.isFinite(h.profit)?h.profit:null};}
function profitBucket(x){return x&&x.n!==undefined?{n:x.n,sales:x.sales,gross:x.gross,gN:x.gN,net:x.net,nN:x.nN}:{n:1,sales:x.sales,gross:x.gross??0,gN:x.gross===null?0:1,net:x.net??0,nN:x.net===null?0:1};}
function profitAdd(a,x){const b=profitBucket(x);if(!a)return b;for(const k of ['n','sales','gross','gN','net','nN'])a[k]+=b[k];return a;}
function profitFold(L,now=Date.now()){const last=reportWindow(now).day,cur=weekStart(last),keep=monthBefore(last.slice(0,7));
 for(const d of Object.keys(L.days))if(weekStart(d)<cur){const k=d.slice(0,7)+'|'+weekStart(d);L.weeks[k]=profitAdd(L.weeks[k],L.days[d]);delete L.days[d];}
 for(const k of Object.keys(L.weeks)){const m=k.slice(0,7);if(m<keep){L.months[m]=profitAdd(L.months[m],L.weeks[k]);delete L.weeks[k];}}
 const lastYear=String(Number(last.slice(0,4))-1);for(const m of Object.keys(L.months))if(m.slice(0,4)<lastYear){const y=m.slice(0,4);L.years[y]=profitAdd(L.years[y],L.months[m]);delete L.months[m];}
 for(const y of Object.keys(L.years).sort().slice(0,-PROFIT_YEARS))delete L.years[y];return L;}
// Seeds once from saved closes, then records each new close (the same reading the report history keeps).
function profitUpdate(old,history,now=Date.now()){const ok=old&&old.v===1&&old.days&&old.weeks&&old.months,L=ok?{v:1,days:{...old.days},weeks:{...old.weeks},months:{...old.months},years:{...(old.years||{})}}:{v:1,days:{},weeks:{},months:{},years:{}};
 const cur=weekStart(reportWindow(now).day);
 if(ok&&/^\d{4}-\d{2}-\d{2}$/.test(old.since||''))L.since=old.since;
 for(const h of Array.isArray(history)?history:[]){const x=profitDay(h);if(!x)continue;if(!ok||(weekStart(h.reportDay)>=cur))L.days[h.reportDay]=x;if(!L.since||h.reportDay<L.since)L.since=h.reportDay;}
 return profitFold(L,now);}
function profitRange(byDay,from,to){if(!byDay)return null;let n=0;for(const [d,v] of Object.entries(byDay))if(d>=from&&d<=to)n+=v;return n;}
function profitLabel(d){return new Date(d+'T12:00:00Z').toLocaleDateString('en-GB',{weekday:'short',day:'numeric',month:'short',timeZone:'UTC'});}
function spanLabel(a,b){const f=d=>new Date(d+'T12:00:00Z').toLocaleDateString('en-GB',{day:'numeric',month:'short',timeZone:'UTC'});return a===b?f(a):f(a)+' – '+f(b);}
function monthLabel(m){return new Date(m+'-15T12:00:00Z').toLocaleDateString('en-GB',{month:'long',year:'numeric',timeZone:'UTC'});}
// kind 'week': each close this week, then week totals. 'month': each week of this month, then month totals.
// 'year': each month of this calendar year, then year totals, with earlier years as totals.
function profitView(L,kind,byDay=null,now=Date.now()){const last=reportWindow(now).day,today=isoDay(now),cur=weekStart(last),m=last.slice(0,7),pm=monthBefore(m),rows=[];
 // Coverage counts closes from the first one the tracker holds, so a new tracker is not measured against the whole year.
 const since=L?.since||null,span=(a,z)=>Math.round((Date.parse(z)-Date.parse(a))/86400000)+1,line=(label,b,from,to,note='',closeTo=to)=>{const a=since&&since>from?since:from,early=since&&since>closeTo;
  return {label,note:note||(early&&!b?'before tracking began':b&&b.n&&!early&&b.n<span(a,closeTo)?b.n+' of '+span(a,closeTo)+' closes recorded':''),b:b||null,train:profitRange(byDay,from,to),from,to};};
 const days=Object.keys(L?.days||{}).sort(),weeks=Object.entries(L?.weeks||{});
 const sumOf=list=>list.reduce((a,x)=>profitAdd(a,x),null);
 // A month's total wherever its parts are stored (each close lives in exactly one place).
 const monthSum=x=>sumOf([...(L?.months?.[x]?[L.months[x]]:[]),...weeks.filter(([k])=>k.startsWith(x+'|')).map(([,b])=>b),...days.filter(d=>d.startsWith(x)).map(d=>L.days[d])]);
 if(kind==='year'){const y=last.slice(0,4),py=String(Number(y)-1),first=since&&since.slice(0,7)>y+'-01'?since.slice(0,7):y+'-01';for(let x=first;x<=m;x=dayAdd(monthEnd(x),1).slice(0,7)){const live=x===m;rows.push(line(monthLabel(x)+(live?' (so far)':''),monthSum(x),x+'-01',live?today:monthEnd(x),'',live?last:monthEnd(x)));}
  const yearSum=yy=>sumOf([...(L?.years?.[yy]?[L.years[yy]]:[]),...Array.from({length:12},(_,i)=>yy+'-'+String(i+1).padStart(2,'0')).map(monthSum).filter(Boolean)]);
  return {rows,total:line('This year',yearSum(y),y+'-01-01',today,'',last),before:line('Last year',yearSum(py),py+'-01-01',py+'-12-31'),earlier:Object.keys(L?.years||{}).filter(x=>x<py).sort().reverse().map(x=>line(x,L.years[x],x+'-01-01',x+'-12-31'))};}
 if(kind==='week'){for(let d=cur;d<=last;d=dayAdd(d,1))rows.push(line(profitLabel(d),L?.days?.[d]?profitBucket(L.days[d]):null,d,d));
  const prev=dayAdd(cur,-7);return {rows,total:line('This week',sumOf(days.map(d=>L.days[d])),cur,today,'',last),before:line('Last week',sumOf(weeks.filter(([k])=>k.slice(8)===prev).map(([,b])=>b)),prev,dayAdd(prev,6)),earlier:[]};}
 for(const [k,b] of weeks.filter(([k])=>k.startsWith(m+'|')).sort(([a],[b])=>a.localeCompare(b))){const w=k.slice(8),from=w<m+'-01'?m+'-01':w,to=dayAdd(w,6)>monthEnd(m)?monthEnd(m):dayAdd(w,6);rows.push(line(spanLabel(from,to),b,from,to));}
 const live=days.filter(d=>d.startsWith(m));{const from=cur<m+'-01'?m+'-01':cur;rows.push(line(spanLabel(from,last)+' (this week)',sumOf(live.map(d=>L.days[d])),from,today,'',last));}
 const monthTotal=sumOf([...weeks.filter(([k])=>k.startsWith(m+'|')).map(([,b])=>b),...live.map(d=>L.days[d])]);
 const prevTotal=sumOf([...weeks.filter(([k])=>k.startsWith(pm+'|')).map(([,b])=>b),...days.filter(d=>d.startsWith(pm)).map(d=>L.days[d])]);
 return {rows,total:line('This month',monthTotal,m+'-01',today,'',last),before:line('Last month',prevTotal,pm+'-01',monthEnd(pm)),earlier:[]};}
// Company news (Torn API v2 company/news, Limited key): {news:[{id,text,timestamp}]}, newest first,
// 100 a page. Text carries HTML links to profiles (XID). Torn keeps news with the company, so it
// includes days before the current director. Read-only: nothing here acts on the company.
const NEWS_CATS=['main','training','employees','funds'];
function newsText(html){return String(html||'').replace(/<[^>]*>/g,'').replace(/&amp;/g,'&').replace(/&#0?39;|&apos;/g,"'").replace(/&quot;/g,'"').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&nbsp;/g,' ').replace(/\s+/g,' ').trim();}
function newsLinks(html){const out=[];for(const m of String(html||'').matchAll(/<a\b[^>]*XID=(\d{1,10})[^>]*>([^<]*)<\/a>/gi))out.push({id:Number(m[1]),name:newsText(m[2])});return out;}
const intOf=x=>{const n=Number(String(x).replace(/,/g,''));return Number.isSafeInteger(n)&&n>=0?n:null;};
function parseNews(item){if(!item||typeof item.text!=='string'||!Number.isSafeInteger(item.timestamp)||item.timestamp<=0)return null;
 const at=item.timestamp*1000,day=isoDay(at),t=newsText(item.text),links=newsLinks(item.text),first=links[0]||null;let m;
 if((m=t.match(/^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday) report: We had a total of ([\d,]+) customers? and made a gross income of \$([\d,]+)/i)))return {kind:'report',at,day,customers:intOf(m[2]),income:intOf(m[3])};
 if(/has been trained by the director/i.test(t)&&first){const role=t.slice(0,t.indexOf(first.name)).trim();return {kind:'trained',at,day,who:first.id,name:first.name,role};}
 if(/has been made the new director/i.test(t))return {kind:'director',at,day,who:first?.id??null,name:first?.name??''};
 if((m=t.match(/has been fired from the company(?::\s*(.*))?$/i))&&first)return {kind:'fired',at,day,who:first.id,name:first.name,role:t.slice(0,t.indexOf(first.name)).trim(),reason:(m[1]||'').slice(0,120)};
 if(/has left the company/i.test(t)&&first)return {kind:'left',at,day,who:first.id,name:first.name,role:t.slice(0,t.indexOf(first.name)).trim()};
 if(/has accepted .*application to join the company/i.test(t)&&links[1])return {kind:'joined',at,day,who:links[1].id,name:links[1].name};
 if(/has applied to join the company/i.test(t)&&first)return {kind:'applied',at,day,who:first.id,name:first.name};
 if((m=t.match(/has made a deposit of \$([\d,]+) to the company funds/i))&&first)return {kind:'deposit',at,day,who:first.id,name:first.name,amount:intOf(m[1])};
 if((m=t.match(/has withdrawn \$([\d,]+) from the company funds/i))&&first)return {kind:'withdrawal',at,day,who:first.id,name:first.name,amount:intOf(m[1])};
 return {kind:'other',at,day};}
// Kept per director and company: the last read, how far back daily reports go, and 45 days of staff and
// funds movements. Daily reports are folded into the profit tracker and not kept twice.
function newsMerge(old,cat,items,now=Date.now()){const S=old&&old.v===1?{...old,staff:[...(old.staff||[])],funds:[...(old.funds||[])],reports:{...(old.reports||{})},seen:{...(old.seen||{})}}:{v:1,staff:[],funds:[],reports:{},seen:{},at:0};
 const cut=now-45*86400000,parsed=items.map(parseNews).filter(Boolean),keyOf=x=>x.kind+':'+x.at+':'+(x.who??'');
 for(const x of parsed){if(x.kind==='report'&&x.income!==null)S.reports[x.day]={customers:x.customers,income:x.income};
  if(['fired','left','joined','director'].includes(x.kind)&&x.at>=cut&&!S.staff.some(y=>keyOf(y)===keyOf(x)))S.staff.push({kind:x.kind,at:x.at,day:x.day,who:x.who,name:x.name,role:x.role||'',reason:x.reason||''});
  if(['deposit','withdrawal'].includes(x.kind)&&x.at>=cut&&x.amount!==null&&!S.funds.some(y=>keyOf(y)===keyOf(x)))S.funds.push({kind:x.kind,at:x.at,day:x.day,who:x.who,name:x.name,amount:x.amount});}
 S.staff=S.staff.filter(x=>x.at>=cut).sort((a,b)=>b.at-a.at);S.funds=S.funds.filter(x=>x.at>=cut).sort((a,b)=>b.at-a.at);
 const ts=parsed.map(x=>x.at);if(ts.length){const lo=Math.min(...ts);S.seen[cat]={lo:Math.min(S.seen[cat]?.lo??lo,lo),hi:Math.max(S.seen[cat]?.hi??0,...ts),n:(S.seen[cat]?.n||0)+parsed.length};}
 return {state:S,trained:parsed.filter(x=>x.kind==='trained')};}
// Daily reports fill the profit tracker where the desk has no reading: days before tracking began and
// gaps in the current week. Sales only: gross and net stay unknown for these days.
function profitAddReports(L,reports,now=Date.now()){const out=L?{...L,days:{...L.days},weeks:{...L.weeks},months:{...L.months},years:{...(L.years||{})}}:{v:1,days:{},weeks:{},months:{},years:{}};
 const last=reportWindow(now).day,cur=weekStart(last);let added=0,lo=out.since||null;
 for(const [d,r] of Object.entries(reports||{})){if(!/^\d{4}-\d{2}-\d{2}$/.test(d)||d>last||!Number.isSafeInteger(r?.income))continue;
  const before=!out.since||d<out.since,gap=d>=cur&&!out.days[d]&&!before&&d>=out.since;if(!before&&!gap)continue;
  out.days[d]={sales:r.income,gross:null,net:null,src:'news'};added++;if(!lo||d<lo)lo=d;}
 if(lo)out.since=lo;return {ledger:profitFold(out,now),added};}
// Training read from news becomes train-ledger entries, grouped per person per day. A day that already has
// a manual staff-training entry is left alone (counting both would double it). Then tlMatchNews moves
// training given to a buyer on an open sale over to that sale as a delivery.
function tlImportTraining(b,trained,now=Date.now()){const since=Number.isFinite(b.newsTrainAt)?b.newsTrainAt:0,manual=new Set((b.uses||[]).filter(u=>!u.void&&u.src!=='news').map(u=>u.day));
 if(!Array.isArray(b.uses))b.uses=[];
 const fresh=(trained||[]).filter(x=>x.at>since&&x.at<=now+300000&&idOf(x.who)),groups=new Map();let skipped=0,added=0,hi=since;
 for(const x of fresh){hi=Math.max(hi,x.at);if(manual.has(x.day)){skipped++;continue;}const k=x.day+'|'+x.who;if(!groups.has(k))groups.set(k,{day:x.day,who:x.who,role:x.role,name:tlNewsName(x.name),n:0,at:0});const g=groups.get(k);g.n++;g.at=Math.max(g.at,x.at);}
 for(const g of groups.values())for(let left=g.n;left>0;left-=TL_BANK_CAP){const n=Math.min(TL_BANK_CAP,left);b.uses.push({id:tlNewId(),day:g.day,n,at:g.at,void:false,who:g.who,...(g.role?{role:g.role.slice(0,128)}:{}),...(g.name?{name:g.name}:{}),src:'news'});added+=n;}
 b.newsTrainAt=hi;const m=tlMatchNews(b);return {added,skipped,delivered:m.moved,covered:m.covered};}
function tlNewsName(x){return typeof x==='string'?x.replace(/[\u0000-\u001f\u007f]/g,'').trim().slice(0,64):'';}
// Training from news given to the buyer of an open sale is that buyer's delivery, not staff training.
// The buyer is matched by Torn ID, or by exact name when the sale has no ID, and the sale must be booked
// on or before the training day. Oldest open sale first; trains beyond what is owed stay as staff
// training (and match a sale booked later). If you logged a delivery to that buyer by hand on that
// day, the news entry is dropped so nothing is counted twice. Entries you moved back to staff
// training (keep) are not matched again.
function tlMatchNews(b){let moved=0,covered=0;
 for(const u of (b.uses||[]).filter(u=>!u.void&&u.src==='news'&&!u.keep&&idOf(u.who)).sort((x,y)=>x.at-y.at)){
  const same=s=>!s.void&&s.day<=u.day&&(s.player?s.player===String(u.who):!!u.name&&s.buyer.toLowerCase()===u.name.toLowerCase()),theirs=(b.sales||[]).filter(same);if(!theirs.length)continue;
  if(theirs.some(s=>s.events.some(e=>!e.void&&e.kind==='delivery'&&e.src!=='news'&&e.day===u.day))){u.void=true;u.moved='manual';covered+=u.n;continue;}
  const open=theirs.filter(s=>tlTotals(s).owed>0).sort((x,y)=>x.day.localeCompare(y.day)||x.at-y.at);if(!open.length)continue;
  let left=u.n;for(const s of open){if(!left)break;const k=Math.min(left,tlTotals(s).owed);s.events.push({id:tlNewId(),kind:'delivery',n:k,day:u.day,at:u.at,void:false,src:'news',who:u.who,...(u.name?{name:u.name}:{})});left-=k;moved+=k;}
  u.void=true;u.moved='sale';if(left>0)b.uses.push({id:tlNewId(),day:u.day,n:left,at:u.at,void:false,who:u.who,...(u.role?{role:u.role}:{}),...(u.name?{name:u.name}:{}),src:'news'});}
 return {moved,covered};}
// Backups. One file holds everything this director keeps for this company on this device. Loading a
// backup merges it with what is already here, so it both restores a lost device and joins records
// from a second device (for example Torn PDA and a PC). Entries are matched by their IDs or dates;
// nothing already here is lost, and a reversal made on either device stays reversed.
const byKey=(a,b,key,pick)=>{const m=new Map();for(const x of a||[])m.set(key(x),x);for(const x of b||[]){const k=key(x);m.set(k,m.has(k)?pick(m.get(k),x):x);}return [...m.values()];};
function mergeBook(a,b){const union=(x,y)=>byKey(x,y,e=>e.id,(p,q)=>({...p,void:p.void||q.void}));
 const sales=byKey(a.sales,b.sales,s=>s.id,(p,q)=>({...p,void:p.void||q.void,events:union(p.events,q.events)}));
 const days={...(b.days||{})};for(const [d,o] of Object.entries(a.days||{})){const all=[...(days[d]||[]),...o].sort((x,y)=>x.at-y.at);days[d]=all[0].at===all.at(-1).at?[all.at(-1)]:[all[0],all.at(-1)];}
 return {...a,sales,uses:union(a.uses,b.uses),days,newsTrainAt:Math.max(a.newsTrainAt||0,b.newsTrainAt||0)||undefined,rev:Math.max(a.rev||0,b.rev||0)};}
function mergeReports(a,b){return byKey(a,b,h=>h.reportDay,p=>p).filter(h=>h&&typeof h.reportDay==='string').sort((x,y)=>x.reportDay.localeCompare(y.reportDay)).slice(-90);}
function mergeProfit(a,b,now=Date.now()){if(!a||!b)return a||b||null;const pick=(x,y)=>{const o={...x};for(const [k,v] of Object.entries(y||{}))if(!o[k]||(v?.n||0)>(o[k]?.n||0))o[k]=v;return o;};
 return profitFold({v:1,days:pick(a.days,b.days),weeks:pick(a.weeks,b.weeks),months:pick(a.months,b.months),years:pick(a.years,b.years),since:[a.since,b.since].filter(Boolean).sort()[0]||null},now);}
function mergeNews(a,b){if(!a||!b)return a||b||null;const k=x=>x.kind+':'+x.at+':'+(x.who??'');
 return {...a,v:1,staff:byKey(a.staff,b.staff,k,p=>p).sort((x,y)=>y.at-x.at),funds:byKey(a.funds,b.funds,k,p=>p).sort((x,y)=>y.at-x.at),reports:{...(b.reports||{}),...(a.reports||{})},seen:{...(b.seen||{}),...(a.seen||{})},earliest:[a.earliest,b.earliest].filter(Boolean).sort()[0]||null,at:Math.max(a.at||0,b.at||0)};}
function mergeForecast(a,b){if(!a||!b)return a||b||null;return {v:1,next:a.next||b.next||null,scored:byKey(a.scored,b.scored,x=>x.day,p=>p).sort((x,y)=>x.day.localeCompare(y.day)).slice(-20)};}
function mergeTrials(a,b){if(!a||!b)return a||b||null;return {current:a.current||b.current||null,log:byKey(a.log,b.log,x=>JSON.stringify([x.kind,x.product||'',x.from,x.to,x.createdAt||x.closedAt||0]),p=>p),rev:Math.max(a.rev||0,b.rev||0)};}
function backupParts(j,company){if(j?.app==='gkc-train-ledger')return {book:j.book};
 if(j?.app!=='gkc-backup'||j.v!==1||j.company!==company)throw Error('This is not a backup of this company.');return j;}

// Price forecast (Estimate). Torn publishes no formula for how price changes sales. Documented inputs:
// customers come from employee effectiveness, environment and advertising; popularity has no effect on
// income. So the forecast has two parts, both learned from this company's own reconciled closes:
//  1. customers at the next close, from closes with similar efficiency (±5), environment (±5) and ads (±10%);
//  2. units bought per customer for each product at each price (closes where it sold out are left out).
// Price response comes only from prices this company actually charged: a log-log fit across at least two
// prices with two closes each, used no further than 10% outside the measured range. It is never invented.
const FORECAST_PROVEN={closes:5,miss:0.10};
function nextCloseDay(now=Date.now()){const d=new Date(now);return d.getUTCHours()*60+d.getUTCMinutes()<1080?isoDay(now):isoDay(now+86400000);}
function forecastRows(history,now=Date.now()){const from=isoDay(now-60*86400000);return (Array.isArray(history)?history:[]).filter(h=>h&&h.reportSettled&&h.reportDay>=from&&Number.isSafeInteger(h.customers)&&h.customers>0&&reconciledHistory(h)).sort((a,b)=>a.reportDay.localeCompare(b.reportDay));}
// Customers at the next close. Torn's daily reports (company news) give up to 120 days of customer
// counts, so each weekday's usual share is known from the start (the Torn Stats director guide notes
// some company types do far better on some days). Every count is put on the same weekday footing
// before taking a median. Closes read at similar efficiency, environment and advertising are used
// first; otherwise the last 14 daily reports; otherwise the last 7 closes the desk read.
const weekday=d=>new Date(d+'T12:00:00Z').getUTCDay();
function weekdayFactors(days,now=Date.now()){const from=isoDay(now-56*86400000),rows=Object.entries(days||{}).filter(([d,r])=>d>=from&&Number.isSafeInteger(r?.customers)&&r.customers>0);
 const by=Array.from({length:7},()=>[]);for(const [d,r] of rows)by[weekday(d)].push(r.customers);if(by.some(v=>v.length<3))return null;
 const all=median(rows.map(([,r])=>r.customers));return all>0?by.map(v=>median(v)/all):null;}
function customerForecast(rows,m,ctx={}){const sameAd=(a,b)=>Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<=Math.max(1,0.1*Math.max(a,b));
 const day=ctx.day||null,f=day?weekdayFactors(ctx.days,ctx.now):null,adj=(c,d)=>f?c/f[weekday(d)]*f[weekday(day)]:c;
 const similar=rows.filter(h=>near(h.efficiency,m.efficiency,5)&&near(h.environment,m.environment,5)&&sameAd(h.ad,m.ad)).slice(-14);
 const reports=Object.entries(ctx.days||{}).filter(([d,r])=>(!day||d<day)&&Number.isSafeInteger(r?.customers)&&r.customers>0).sort((a,b)=>a[0].localeCompare(b[0])).slice(-14);
 let use,basis;if(similar.length>=3){use=similar.map(h=>adj(h.customers,h.reportDay));basis='similar';}else if(f&&reports.length>=7){use=reports.map(([d,r])=>adj(r.customers,d));basis='reports';}else{use=rows.slice(-7).map(h=>adj(h.customers,h.reportDay));basis='recent';}
 if(use.length<3)return null;const med=median(use),spread=Math.max(med*0.05,1.5*median(use.map(x=>Math.abs(x-med))));
 return {customers:med,lo:Math.max(0,Math.round(med-spread)),hi:Math.round(med+spread),n:use.length,basis,weekday:!!f};}
function priceResponse(rows,name){const pts=[];for(const h of rows){const s=h.stock.find(x=>x.name===name);if(!s||!(s.sold>0)||!Number.isSafeInteger(s.price)||s.price<=0||s.stock===0)continue;pts.push({price:s.price,upc:s.sold/h.customers});}
 const by=new Map();for(const x of pts){if(!by.has(x.price))by.set(x.price,[]);by.get(x.price).push(x.upc);}
 const groups=[...by].map(([price,v])=>({price,n:v.length,upc:median(v)})).sort((a,b)=>a.price-b.price),measured=groups.filter(g=>g.n>=2);let fit=null;
 if(measured.length>=2){const use=pts.filter(x=>measured.some(g=>g.price===x.price)),X=use.map(x=>Math.log(x.price)),Y=use.map(x=>Math.log(x.upc)),mx=X.reduce((a,b)=>a+b,0)/X.length,my=Y.reduce((a,b)=>a+b,0)/Y.length,sxx=X.reduce((a,x)=>a+(x-mx)**2,0);
  if(sxx>0){const b=X.reduce((a,x,i)=>a+(x-mx)*(Y[i]-my),0)/sxx;fit={b,a:my-b*mx,lo:measured[0].price,hi:measured.at(-1).price,n:use.length};}}
 return {groups,fit,points:pts.length};}
function unitsPerCustomer(resp,price){const g=resp.groups.find(x=>x.price===price&&x.n>=2);if(g)return {upc:g.upc,how:'measured'};
 const f=resp.fit;if(f&&price>=f.lo*0.9&&price<=f.hi*1.1)return {upc:Math.exp(f.a+f.b*Math.log(price)),how:'fitted'};return null;}
// One row per product: forecast at today's price and the best forecast price among measured or fitted prices.
function priceForecast(m,history,settings,now=Date.now(),days=null){const rows=forecastRows(history,now),cust=customerForecast(rows,m,{days,day:nextCloseDay(now),now});if(!cust)return {cust:null,rows:[],closes:rows.length};
 const metric=(p,units,cost)=>settings.mode==='Profit'?(Number.isFinite(cost)?units*(p-cost):null):units*p;
 const out=(m.stock||[]).map(s=>{const resp=priceResponse(rows,s.name),p0=s.price;if(!Number.isSafeInteger(p0)||p0<=0)return {name:s.name,price:p0,units:null,why:'No live price.'};
  const now0=unitsPerCustomer(resp,p0);if(!now0)return {name:s.name,price:p0,units:null,why:resp.groups.find(g=>g.price===p0)?'Only one close at this price so far.':'No closes at this price yet.',prices:resp.groups.length};
  const units=cust.customers*now0.upc,base=metric(p0,units,s.cost);const cands=new Set([...resp.groups.filter(g=>g.n>=2).map(g=>g.price),...(resp.fit?[0.9,0.95,1.05,1.1].map(k=>Math.round(p0*k)):[])]);
  let best={price:p0,units,value:base,how:now0.how};for(const p of cands){if(p===p0||p<=(s.cost||0))continue;const u=unitsPerCustomer(resp,p);if(!u)continue;const v=metric(p,cust.customers*u.upc,s.cost);if(v!==null&&base!==null&&v>best.value)best={price:p,units:cust.customers*u.upc,value:v,how:u.how};}
  return {name:s.name,price:p0,units,value:base,best,measuredPrices:resp.groups.filter(g=>g.n>=2).length,fit:resp.fit,how:now0.how};});
 return {cust,rows:out,closes:rows.length,sales:out.every(r=>Number.isFinite(r.units))?out.reduce((a,r)=>a+r.units*r.price,0):null};}
// Track record: the forecast for the next close is saved and scored when that close is read. Only closes
// where every product kept the forecast price are scored, so a price change never counts as a miss.
function forecastState(old,m,history,settings,now=Date.now(),days=null){const S=old&&old.v===1?{v:1,next:old.next||null,scored:[...(old.scored||[])]}:{v:1,next:null,scored:[]};
 if(S.next){const row=(history||[]).find(h=>h&&h.reportDay===S.next.day&&h.reportSettled);
  if(row){let res;if(!reconciledHistory(row))res={day:row.reportDay,skipped:'sales not reconciled'};
   else if(S.next.items.some(([n,p])=>{const x=row.stock.find(v=>v.name===n);return !x||(x.sold>0&&x.price!==p);}))res={day:row.reportDay,skipped:'a price changed before the close'};
   else res={day:row.reportDay,forecast:Math.round(S.next.sales),actual:row.revenue,miss:row.revenue>0?Math.abs(row.revenue-S.next.sales)/row.revenue:null,customers:S.next.customers,actualCustomers:row.customers};
   if(!S.scored.some(x=>x.day===res.day))S.scored.push(res);S.next=null;}
  else if(S.next.day<reportWindow(now).day)S.next=null;}
 const f=priceForecast(m,history,settings,now,days);if(f.cust&&f.sales!==null)S.next={day:nextCloseDay(now),at:now,customers:Math.round(f.cust.customers),sales:f.sales,items:f.rows.map(r=>[r.name,r.price,Math.round(r.units*10)/10])};
 S.scored=S.scored.slice(-20);return S;}
function forecastRecord(S){const done=(S?.scored||[]).filter(x=>Number.isFinite(x.miss)),miss=done.length?median(done.slice(-10).map(x=>x.miss)):null;
 return {n:done.length,miss,proven:done.length>=FORECAST_PROVEN.closes&&miss!==null&&miss<=FORECAST_PROVEN.miss,skipped:(S?.scored||[]).filter(x=>x.skipped).length};}
// Once forecasts are proven, the largest forecast gain becomes one small test (at most 5% from today's
// price, toward the forecast best), through the same controlled-trial checks as any other test.
function forecastProposal(f,record,m,history,settings,log=[],now=Date.now()){if(!record.proven||!f?.rows)return null;
 const tried=name=>new Set(triedValues(log,'Price',name,now));const c=f.rows.filter(r=>r.best&&r.best.price!==r.price&&Number.isFinite(r.value)&&r.best.value-r.value>Math.max(1,record.miss*Math.abs(r.value))).sort((a,b)=>(b.best.value-b.value)-(a.best.value-a.value));
 for(const r of c){const s=m.stock.find(x=>x.name===r.name);if(!s)continue;const step=Math.max(1,Math.round(r.price*0.05)),to=r.best.price>r.price?Math.min(r.best.price,r.price+step):Math.max(r.best.price,r.price-step);
  if(to<=(s.cost||0)||tried(r.name).has(to))continue;const before=productSamples(history,m,s,settings,now).filter(x=>x.price===r.price).slice(-7);if(before.length<3)continue;
  return {kind:'Price',product:r.name,from:r.price,to,before,objective:settings.mode==='Profit'?'contribution':'worth',forecast:{gain:Math.round(r.best.value-r.value),miss:record.miss}};}
 return null;}
// Complete weeks (7 recorded closes) from the profit tracker, with month parts joined back together.
function profitWeeks(L){const w={};for(const [k,b] of Object.entries(L?.weeks||{})){const x=k.slice(8);w[x]=profitAdd(w[x]?{...w[x]}:null,b);}
 return Object.keys(w).sort().filter(x=>w[x].n===7).map(x=>({week:x,sales:w[x].sales}));}
// Complete Monday-to-Sunday weeks of sales from Torn's daily reports (company news), joined with the
// profit tracker's complete weeks. Daily reports reach back before the desk was installed, so the trend
// is known from the first read.
function salesWeeks(days,L){const w={};for(const [d,r] of Object.entries(days||{})){if(!Number.isSafeInteger(r?.income))continue;const k=weekStart(d);(w[k]||(w[k]={n:0,sales:0})).n++;w[k].sales+=r.income;}
 const out=new Map(profitWeeks(L).map(x=>[x.week,x.sales]));for(const [k,v] of Object.entries(w))if(v.n===7)out.set(k,v.sales);
 return [...out].sort((a,b)=>a[0].localeCompare(b[0])).map(([week,sales])=>({week,sales}));}
// Weekly growth as the slope of log sales over up to 8 complete weeks: one odd week moves it far less
// than comparing the first and last week.
function weeklyGrowth(weeks){const s=weeks.slice(-8).map(x=>x.sales).filter(v=>v>0);if(s.length<3)return null;
 const X=s.map((_,i)=>i),Y=s.map(Math.log),mx=X.reduce((a,b)=>a+b,0)/X.length,my=Y.reduce((a,b)=>a+b,0)/Y.length;
 return {g:Math.exp(X.reduce((a,x,i)=>a+(x-mx)*(Y[i]-my),0)/X.reduce((a,x)=>a+(x-mx)**2,0))-1,n:s.length};}
// Next-star estimate. What is known (Torn wiki and community guides): stars are reviewed once a week,
// Sunday at about 18:00 TCT; a company moves at most one star per review; ranking compares weekly
// results with companies of the same type; a lifetime-revenue requirement is widely reported but not
// published. So the target is the weekly sales of companies of your type one star up (lower range =
// their 25th percentile, middle = median), read live from Torn, and the pace is your weekly trend.
function nextSunday(now=Date.now()){const d=new Date(now),dow=d.getUTCDay(),afterClose=d.getUTCHours()*60+d.getUTCMinutes()>=1080;const add=dow===0&&!afterClose?0:(7-dow)%7||7;return isoDay(Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate())+add*86400000);}
function starEstimate({rating,weekly,bench,weeks=[],now=Date.now()}){const sunday=nextSunday(now),toSunday=Math.max(0,Math.ceil((Date.parse(sunday+'T18:00:00Z')-now)/86400000));
 if(!Number.isInteger(rating)||rating<0||rating>10)return {state:'unknown',text:'Star rating not reported.'};
 if(rating===10)return {state:'top',text:'10 stars: the highest rating.'};
 if(!Number.isFinite(weekly))return {state:'unknown',text:'Weekly sales not reported.'};
 const up=Array.isArray(bench)?bench[rating+1]:null;if(!up)return {state:'nobench',text:'Comparison with other companies loads automatically once a week.'};
 if(!(up.n>=5))return {state:'thin',text:'Fewer than five '+(rating+1)+'-star companies of your type to compare with.'};
 const target=up.p25,gap=Math.max(0,target-weekly),tr=weeklyGrowth(weeks),growth=tr?Math.round(tr.g*1000)/10:undefined,base={target,gap,sunday,median:up.median,n:up.n,growth,trendWeeks:tr?.n||0};
 const reach=goal=>{if(weekly>=goal)return 0;if(!tr||!(tr.g>0.001))return null;const w=Math.ceil(Math.log(goal/weekly)/Math.log(1+tr.g));return w>52?Infinity:toSunday+(w-1)*7;};
 const mid=reach(up.median),midText=mid===0?' You are already at their middle ('+money(up.median)+').':Number.isFinite(mid)?' The middle ('+money(up.median)+') is about '+mid+' days away on this trend.':'';
 if(weekly>=target)return {...base,state:'ready',days:toSunday,midDays:mid,text:'Your weekly sales already reach the lower range of '+(rating+1)+'-star companies ('+money(target)+'). Earliest chance: Sunday '+profitLabel(sunday)+' ('+toSunday+' days). Not guaranteed: Torn also looks at your history.'+midText};
 const perDay=' You need '+money(gap)+' more a week ('+money(gap/7)+' a day) to reach '+money(target)+', the lower range of '+(rating+1)+'-star companies.';
 if(!tr)return {...base,state:'noTrend',text:perDay.trim()+' Pace unknown until 3 complete weeks of sales are known.'};
 if(!(tr.g>0.001))return {...base,state:'flat',text:perDay.trim()+' Weekly sales are '+(tr.g<0?'falling':'flat')+' ('+growth+'% a week), so no date on this trend.'};
 const days=reach(target);if(!Number.isFinite(days))return {...base,state:'far',text:'At '+growth+'% a week it would take more than a year to reach '+money(target)+'.'};
 const date=isoDay(Date.parse(sunday+'T12:00:00Z')+Math.round((days-toSunday)/7)*7*86400000);
 return {...base,state:'trend',days,date,midDays:mid,weeks:Math.round((days-toSunday)/7)+1,text:'About '+days+' days (Sunday '+profitLabel(date)+') at '+growth+'% weekly growth over '+tr.n+' weeks, to reach '+money(target)+', the lower range of '+(rating+1)+'-star companies.'+midText};}
// One table row: gross/net are marked when some closes lacked a stock cost; totals add train receipts.
function profitCells(r){const b=r.b;if(!b||!b.n)return [r.label,r.note||'not recorded','—','—',r.train===null?'—':money(r.train),r.train?money(r.train)+' (trains only)':'—'];
 const part=(v,k)=>b[k]===b.n?money(v):b[k]?money(v)+' ('+b[k]+'/'+b.n+' closes)':'Unknown';const tot=b.nN===b.n?(r.train===null?money(b.net):money(b.net+r.train)):'Unknown';
 return [r.label+(r.note?' · '+r.note:''),money(b.sales),part(b.gross,'gN'),part(b.net,'nN'),r.train===null?'—':money(r.train),tot];}
function tlSummary(b,date){const rows=b.sales.filter(s=>!s.void);let units=0,booked=0,receipts=0,deliveries=0,owed=0,due=0;for(const s of rows){const z=tlTotals(s);owed+=z.owed;due+=z.due;if(s.day===date){units+=s.qty;booked+=tlAmount(s);}for(const e of s.events)if(!e.void&&e.day===date){if(e.kind==='delivery')deliveries+=e.n;else receipts+=e.n;}}return {units,booked,receipts,deliveries,owed,due,observation:b.days[date]?.at(-1)||null};}
function tlCapacity(b,bank,at){if(!b||!tlNum(bank,TL_BANK_CAP)||!Number.isFinite(at)||at<=0)return null;let owed=0,after=0,usedAfter=0;const since=e=>!e.void&&e.at>at&&e.day>=tlDay(at);for(const s of b.sales)if(!s.void){owed+=tlTotals(s).owed;for(const e of s.events)if(e.kind==='delivery'&&since(e))after+=e.n;}for(const u of b.uses||[])if(since(u))usedAfter+=u.n;
 const now=Math.max(0,bank-after-usedAfter);return {bank,owed,after,usedAfter,now,free:Math.max(0,now-owed),short:Math.max(0,owed-now),deliverNow:Math.min(owed,now),full:now>=TL_BANK_CAP};}
// Measured generation: consecutive bank readings that straddle exactly one company close,
// adjusted for deliveries and staff training logged in between. A reading at the cap is a lower bound.
function closesBetween(a,b){let n=0;for(let d=Date.UTC(new Date(a).getUTCFullYear(),new Date(a).getUTCMonth(),new Date(a).getUTCDate(),18);d<=b;d+=86400000)if(d>a)n++;return n;}
function tlGeneration(b){const reads=Object.values(b?.days||{}).flat().filter(o=>reportWindow(o.at).settled).sort((x,y)=>x.at-y.at),out=[];
 for(let i=1;i<reads.length;i++){const p=reads[i-1],q=reads[i];if(closesBetween(p.at,q.at)!==1)continue;let moved=0;const inside=e=>!e.void&&e.at>p.at&&e.at<=q.at;for(const s of b.sales)if(!s.void)for(const e of s.events)if(e.kind==='delivery'&&inside(e))moved+=e.n;for(const u of b.uses||[])if(inside(u))moved+=u.n;
  const n=q.bank-p.bank+moved;if(n<0)continue;out.push({close:reportWindow(q.at).day,generated:n,capped:q.bank>=TL_BANK_CAP||p.bank>=TL_BANK_CAP,expected:q.expected});}
 const clean=out.filter(x=>!x.capped).slice(-7);return {rows:out.slice(-10),median:clean.length?median(clean.map(x=>x.generated)):null,n:clean.length};}
function tlEntry(kind,n,day){return {id:tlNewId(),kind,n,day,at:Date.now(),void:false};}
function tlCsv(b){const lines=[['TCT date','Record','Sale ID','Buyer','Torn ID','Quantity','Price per train (Torn $)','Booked value (Torn $)','Payment received (Torn $)','Bank observed','Expected daily gain','Observed UTC','Void','Sale term','Coverage start TCT','Coverage end TCT (inclusive)','Price basis','Flat package price (Torn $)']];for(const [date,obs] of Object.entries(b.days))for(const o of obs)lines.push([date,'API observation','','','','','','','',o.bank,o.expected,new Date(o.at).toISOString(),'','','','','','']);for(const u of b.uses||[])lines.push([u.day,'Staff training','','','',u.n,'','','','','','',u.void?'Yes':'No','','','','','']);for(const s of b.sales){const end=['week','month'].includes(s.term)?tlPeriod(s.term,s.start).end:'';const terms=[tlTerms(s),s.start||'',end,s.pricing==='flat'?'Per package':'Per train',s.flat??''];lines.push([s.day,'Sale',s.id,s.buyer,s.player,s.qty,s.unit,tlAmount(s),'','','','',s.void?'Yes':'No',...terms]);for(const e of s.events)lines.push([e.day,e.kind,s.id,s.buyer,s.player,e.kind==='delivery'?e.n:'',s.unit,'',e.kind==='payment'?e.n:'','','','',e.void?'Yes':'No',...terms]);}const h=lines.shift();lines.sort((a,z)=>String(a[0]).localeCompare(z[0]));const q=v=>{let text=v==null?'':String(v);if(typeof v==='string'&&/^\s*[=+@-]/.test(text))text="'"+text;return '"'+text.replace(/"/g,'""')+'"';};return '\ufeff'+[h,...lines].map(row=>row.map(q).join(',')).join('\r\n')+'\r\n';}
// Serialize each update against the latest committed revision. A stale tab can never overwrite another sale.
let tlDbFlight=null,tlBook=null,tlError='',tlPicked=null,tlDraftSale=false;
async function tlAccess(id,modify=null,expected=null){const token=session;assertDirector(token,id);const db=await getDb();assertDirector(token,id);return new Promise((resolve,reject)=>{const tx=db.transaction('books',modify?'readwrite':'readonly'),store=tx.objectStore('books');let result,issue;const q=store.get(scope(token));q.onsuccess=()=>{try{assertDirector(token,id);result=tlValidate(q.result??tlEmpty(id),id);if(!modify)return;if(expected!==null&&result.rev!==expected)throw Error('Ledger changed in another tab. Reload the ledger before editing.');if(modify(result)!==false){result.rev++;tlValidate(result,id);store.put(result,scope(token));}}catch(e){issue=e;tx.abort();}};tx.oncomplete=()=>resolve(result);tx.onabort=()=>reject(issue||Error('Ledger write failed; nothing was committed.'));});}
async function tlLoad(id,observation=null){const token=session;try{const b=await tlAccess(id,observation?x=>tlObserve(x,observation.model,observation.at):null);if(session===token){tlBook=b;tlError='';}}catch(e){if(session===token){tlBook=null;tlError=e.message;}}}
async function tlCommit(button,change,msg,revision){if(button.disabled||!tlBook||!isDirector())return;const token=session,id=companyId;button.disabled=true;try{const b=await tlAccess(id,change,revision);if(session===token){tlBook=b;tlDraftSale=false;draw();status.textContent=typeof msg==='function'?msg():msg;}}catch(e){if(session===token){await tlLoad(id);draw();status.textContent=e.message;}}finally{button.disabled=false;}}
function tlInt(text,max,min=1){const str=String(text).trim();if(!/^\d+$/.test(str)||!tlNum(Number(str),max,min))throw Error('Enter a whole number between '+min+' and '+max.toLocaleString()+'.');return Number(str);}
function tlRowInput(box,title,val,type='text'){const field=input(box,title,val,type);field.autocomplete='off';if(type==='date')field.max=tlDay();return field;}
function tlDo(box,label,fn,style){let button=action(box,label,async()=>{try{await fn(button);}catch(e){status.textContent=e.message;}},style);return button;}
function tlTermFields(parent,existing,defaultStart){
 const term=select(parent,'Sale term',Object.values(TL_TERMS),existing?.term?TL_TERMS[existing.term]:'One-time');
 const box=el('div',null,parent),start=tlRowInput(box,'Package starts (TCT)',existing?.start||defaultStart,'date');
 start.removeAttribute('max');const hint=note(box,'');
 const value=()=>Object.keys(TL_TERMS).find(k=>TL_TERMS[k]===term.value);
 function paint(){const k=value();box.hidden=k==='once';if(!box.hidden){try{const range=tlPeriod(k,start.value);hint.textContent='Covers '+range.start+' through '+range.end+' (inclusive, TCT).';}catch{hint.textContent='Choose the first day covered.';}}}
 term.addEventListener('change',paint);start.addEventListener('input',paint);paint();
 return {term,start,read:()=>{const k=value();tlOK(k,'Choose a sale term.');if(k==='once')return {term:k,start:null};return {term:k,start:tlPeriod(k,start.value).start};},paint};
}
function tlScreen(){
 const book=tlBook&&tlBook.company===companyId?tlBook:null;
 const hero=section(body,'Train desk','SALES & DELIVERY');if(!book){note(hero,tlError||'Ledger not yet loaded. No train balances are assumed.','warning');action(hero,'Reload ledger',async()=>{await tlLoad(companyId);draw();});return;}
 const revision=book.rev,today=tlDay(),selected=tlPicked||today,summary=tlSummary(book,selected),calc=tlGain(model),cap=tlCapacity(book,model.trains,observedAt);
 const gen=tlGeneration(book),top=cls('div','gkc-metrics',null,hero);metric(top,'Bank now',cap?String(cap.now)+'/'+TL_BANK_CAP:'Unknown');metric(top,'Owed to buyers',summary.owed.toLocaleString());metric(top,'Free for staff',cap?String(cap.free):'Unknown');metric(top,gen.median!==null?'Measured / close':'Estimate / close',gen.median!==null?String(gen.median):calc.total===null?'Unknown':'~'+calc.total);
 if(cap&&cap.full)note(hero,'Bank is full. Trains generated at the next close (about 18:00 TCT) are lost unless some are delivered or used first.','warning');
 if(cap&&cap.deliverNow){let left=cap.deliverNow;const plan=[];for(const o of tlOwedList(book)){if(!left)break;const n=Math.min(left,o.owed);plan.push(o.buyer+' ('+n+')');left-=n;}note(hero,'You can deliver '+cap.deliverNow+' owed train(s) now, oldest bookings first: '+plan.join(', ')+'.');}
 note(hero,'Bank last read from Torn: '+(cap?cap.bank:'?')+' at '+new Date(observedAt).toISOString().slice(0,16).replace('T',' ')+' TCT. "Bank now" subtracts deliveries and staff training you logged since then.');
 note(hero,gen.median!==null?'Measured from '+gen.n+' clean close(s): bank readings either side of a close, plus logged deliveries and staff training. Estimate for comparison: '+(calc.total??'?')+'.':'Estimate only: '+(calc.base??'?')+' stars + '+(calc.bonus??'?')+' Trainer bonus. Published director tools disagree on how the Trainer bonus works, so this gets replaced by a measured figure once you have a reading before and after a close with all deliveries and staff training logged.');
 if(cap&&cap.short)note(hero,cap.short+' committed train(s) are not covered by the last observed bank after logged deliveries.','warning');
 if(cap&&cap.after)note(hero,cap.after+' train(s) logged as delivered since this reading. Refresh to reconcile the bank.');
 note(hero,'No money is moved and no employee is trained here. Record what you agreed and what actually happened in Torn.');
 const create=action(hero,tlDraftSale?'Close sale form':'Record a sale',()=>{tlDraftSale=!tlDraftSale;draw();},'primary');
 if(tlDraftSale){const box=section(body,'Record a train sale','LOCAL BOOKING');const roster=el('select',null,el('label','Roster buyer ',box));roster.appendChild(el('option','Choose employee or type a name'));for(const e of model.employees){const o=el('option',e.name+' ['+e.id+']',roster);o.value=String(e.id);}
 const buyer=tlRowInput(box,'Buyer name',''),player=tlRowInput(box,'Torn ID (optional)','');
 const date=tlRowInput(box,'Purchase date (TCT)',selected,'date'),terms=tlTermFields(box,null,date.value);
 let customStart=false;terms.start.addEventListener('input',()=>{customStart=true;});date.onchange=()=>{if(!customStart){terms.start.value=date.value;terms.paint();}};
 const qty=tlRowInput(box,'Trains bought',1,'number');qty.min=1;qty.step=1;
 note(box,'Enter the total trains promised for this one booking, not a daily quantity. Book another sale to renew.');
 const basis=select(box,'Charge by',['Per train','Flat package price'],'Per train');
 const unitBox=el('div',null,box),flatBox=el('div',null,box);
 const unit=tlRowInput(unitBox,'Price per train (Torn $)','','number'),flat=tlRowInput(flatBox,'Total package price (Torn $)','','number');unit.min=flat.min=1;unit.step=flat.step=1;
 roster.onchange=()=>{const e=model.employees.find(x=>String(x.id)===roster.value);if(e){buyer.value=e.name;player.value=String(e.id);}};
 const check=(text)=>{const l=el('label',null,box),c=el('input',null,l);c.type='checkbox';l.appendChild(document.createTextNode(' '+text));return c;};const paid=check('Already paid in full on the purchase date'),given=check('Already delivered in full on the purchase date');
 const quote=note(box,'');function prices(){return basis.value==='Flat package price'?{pricing:'flat',unit:null,flat:tlInt(flat.value,1e13)}:{pricing:'unit',unit:tlInt(unit.value,1e9)};}
 function preview(){const pkg=basis.value==='Flat package price';unitBox.hidden=pkg;flatBox.hidden=!pkg;try{const q=tlInt(qty.value,10000),amount=tlAmount({qty:q,...prices()});quote.textContent='Sale total: '+money(amount)+(cap&&q>cap.free?' • Part or all of this order is a future commitment.':'');}catch{quote.textContent=pkg?'Enter the total charge for the whole package.':'Enter a valid quantity and price per train.';}}
 qty.oninput=unit.oninput=flat.oninput=basis.onchange=preview;preview();
 tlDo(box,'Save sale',async button=>{const q=tlInt(qty.value,10000),d=date.value;const s={id:tlNewId(),buyer:buyer.value.trim(),player:player.value.trim(),qty:q,...prices(),...terms.read(),day:d,at:Date.now(),void:false,events:[]};if(paid.checked)s.events.push(tlEntry('payment',tlAmount(s),d));if(given.checked)s.events.push(tlEntry('delivery',q,d));let found=0;await tlCommit(button,b=>{b.sales.push(s);found=tlMatchNews(b).moved;},()=>'Sale saved: '+q+' train(s) for '+s.buyer+' • '+tlTerms(s)+' • '+money(tlAmount(s))+' total.'+(found?' '+found+' train(s) already given to this buyer (from company news) counted as delivered.':''),revision);},'primary');}
 const useBox=disclosure(body,'Trains used on your own staff');note(useBox,'Training shown in your company news is logged automatically a few seconds after the desk opens. Training given to a buyer with an open sale (matched by Torn ID, or by name if the sale has no ID) is logged on that sale as a delivery; everyone else counts as your own staff. Use this form only for training the news does not show. This keeps "Bank now" honest and lets the desk measure daily generation. Nothing is trained from here.');const useN=tlRowInput(useBox,'Trains used',1,'number');useN.min=1;useN.max=TL_BANK_CAP;const useDay=tlRowInput(useBox,'Date (TCT)',today,'date');const whoL=el('label','Employee trained (optional, lets the desk measure the gain per train) ',useBox),useWho=el('select',null,whoL);el('option','Not recorded',useWho).value='';for(const e of model?.employees||[]){const o=el('option',String(e.name||e.id),useWho);o.value=String(e.id);}
 tlDo(useBox,'Log staff training',async btn=>{const n=tlInt(useN.value,TL_BANK_CAP),d=useDay.value;tlOK(tlDate(d),'Choose a date that is not in the future.');const who=idOf(useWho.value),emp=who?(model?.employees||[]).find(e=>idOf(e.id)===who):null;await tlCommit(btn,b=>{tlOK(!b.uses.some(u=>!u.void&&u.src==='news'&&u.day===d),'Training on that day was already logged from company news. Void those entries first if they are wrong.');b.uses.push({id:tlNewId(),day:d,n,at:Date.now(),void:false,...(emp?{who,role:roleName(emp.position)||String(emp.position||'')}:{})});},'Logged '+n+' train(s) used on staff. No employee was trained by this script.',revision);});
 for(const u of (book.uses||[]).filter(u=>!u.void).slice(-10).reverse()){const row=el('div',null,useBox),who=u.name||String((model?.employees||[]).find(e=>idOf(e.id)===idOf(u.who))?.name||'');note(row,u.day+' • '+u.n+' used on '+(who?who+(u.role?' ('+u.role+')':''):'staff')+(u.src==='news'?' • from company news':''));tlDo(row,'Reverse',btn=>{if(confirm('Reverse this ledger entry only? No Torn action will be reversed.'))return tlCommit(btn,b=>{b.uses.find(x=>x.id===u.id).void=true;},'Entry reversed.',revision);});}
 if(gen.rows.length)table(useBox,['Close (TCT)','Generated','Note'],gen.rows.slice().reverse().map(r=>[r.close,String(r.generated),r.capped?'Bank at cap: at least this many':'Measured']));
 const sectionDay=disclosure(body,'Daily activity (pick a date)');const picker=tlRowInput(sectionDay,'View date',selected,'date');picker.onchange=()=>{if(tlDate(picker.value)){tlPicked=picker.value;tlDraftSale=false;draw();}};
 const g=cls('div','gkc-metrics',null,sectionDay);metric(g,'Trains bought',summary.units);metric(g,'Sales booked',money(summary.booked));metric(g,'Money received',money(summary.receipts));metric(g,'Delivered (logged)',summary.deliveries);
 const obs=book.days[selected];note(sectionDay,obs?'Bank: first read '+obs[0].bank+' at '+new Date(obs[0].at).toISOString().slice(11,16)+' TCT; last read '+obs.at(-1).bank+' at '+new Date(obs.at(-1).at).toISOString().slice(11,16)+' TCT. These are readings, not opening/closing balances.':'No API bank reading was saved for this date.');
 if(obs)note(sectionDay,'Expected generation at the last reading: '+(obs.at(-1).expected??'Unknown')+' trains per close before the cap.');
 const sold=book.sales.filter(s=>!s.void&&s.day===selected);if(sold.length)table(sectionDay,['Buyer','Term / coverage (TCT)','Qty','Rate','Total'],sold.map(s=>[s.buyer+(s.player?' ['+s.player+']':''),[tlTerms(s),tlWindow(s)].filter(Boolean).join(' · '),s.qty,tlRate(s),money(tlAmount(s))]));else note(sectionDay,'No sales recorded for this date.');
 const cash=book.sales.flatMap(s=>s.void?[]:s.events.filter(e=>!e.void&&e.day===selected).map(e=>[s.buyer,e.kind==='delivery'?'Delivered':'Payment',e.kind==='delivery'?String(e.n)+' train(s)':money(e.n)]));if(cash.length)table(sectionDay,['Buyer','Activity','Quantity / cash'],cash);
 const work=section(body,'Buyer balances','ALL DATES');note(work,summary.owed+' train(s) still owed • '+money(summary.due)+' still to collect. Sale proceeds stay separate from company sales.');
 const rows=[...book.sales].reverse().filter(s=>!s.void);const open=rows.filter(s=>{const t=tlTotals(s);return t.due||t.owed;});if(!open.length)note(work,'No outstanding sales.');
 function saleCard(parent,s){const t=tlTotals(s),card=disclosure(parent,s.buyer+(s.player?' ['+s.player+']':'')+' · '+tlTerms(s)+' · '+t.owed+' owed · '+money(t.due)+' unpaid');action(card,'Message buyer',()=>messageBuyer(s));note(card,'Booked '+s.day+' · '+s.qty+' trains · '+tlRate(s)+' · '+money(tlAmount(s))+' total'+' · '+t.given+' delivered · '+money(t.paid)+' received.');if(tlWindow(s))note(card,'Coverage: '+tlWindow(s)+' (inclusive, TCT). Unfulfilled trains remain owed after the term ends.');
 const edit=disclosure(card,'Edit sale term');note(edit,'Change the term or coverage dates only. Quantity, charges, payments and deliveries stay unchanged.');
 edit.addEventListener('toggle',()=>{if(!edit.open||edit.dataset.ready)return;edit.dataset.ready='1';const f=tlTermFields(edit,s,s.day);tlDo(edit,'Save sale term',async btn=>{const change=f.read();await tlCommit(btn,b=>Object.assign(b.sales.find(x=>x.id===s.id),change),'Sale term updated. Amounts unchanged.',revision);});});
 if(t.due||t.owed){const dates=tlRowInput(card,'Activity date (TCT)',today,'date');dates.min=s.day;
 for(const [kind,remaining,label] of [['delivery',t.owed,'Trains delivered'],['payment',t.due,'Payment received ($)']]){if(!remaining)continue;const field=tlRowInput(card,label,kind==='delivery'?1:remaining,'number');field.min=1;field.max=remaining;tlDo(card,kind==='delivery'?'Log delivery':'Log payment',async btn=>{const n=tlInt(field.value,remaining),d=dates.value;tlOK(tlDate(d)&&d>=s.day,'Activity date must be on or after purchase and not in the future.');await tlCommit(btn,b=>{b.sales.find(x=>x.id===s.id).events.push(tlEntry(kind,n,d));},kind==='delivery'?'Delivery logged. No in-game train was issued.':'Payment logged. No in-game transfer was made.',revision);});}}
 for(const e of s.events.filter(e=>!e.void)){const row=el('div',null,card);note(row,e.day+' • '+(e.kind==='delivery'?e.n+' delivered'+(e.src==='news'?' (from company news)':''):money(e.n)+' received'));tlDo(row,'Reverse '+e.kind,btn=>{if(confirm(e.src==='news'?'This delivery was read from company news. Reverse it and count these '+e.n+' train(s) as training on your own staff instead? No Torn action will be reversed.':'Reverse this ledger entry only? No Torn action will be reversed.'))return tlCommit(btn,b=>{b.sales.find(x=>x.id===s.id).events.find(x=>x.id===e.id).void=true;if(e.src==='news')b.uses.push({id:tlNewId(),day:e.day,n:Math.min(e.n,TL_BANK_CAP),at:e.at,void:false,who:e.who,...(e.name?{name:e.name}:{}),src:'news',keep:true});},e.src==='news'?'Delivery reversed and counted as staff training.':'Entry reversed.',revision);});}
 if(!t.paid&&!t.given)tlDo(card,'Void mistaken sale',btn=>{if(confirm('Void this sale and remove it from totals?'))return tlCommit(btn,b=>{b.sales.find(x=>x.id===s.id).void=true;},'Sale voided.',revision);});}
 for(const s of open)saleCard(work,s);const closed=disclosure(work,'Completed sales for selected date');for(const s of rows.filter(s=>s.day===selected&&!tlTotals(s).owed&&!tlTotals(s).due))saleCard(closed,s);
 const hist=disclosure(body,'History and private exports');const days=[...new Set([today,...Object.keys(book.days),...rows.flatMap(s=>[s.day,...s.events.filter(e=>!e.void).map(e=>e.day)])])].sort().reverse();table(hist,['TCT day','Last bank','Bought','Booked $','Received $'],days.slice(0,30).map(d=>{const x=tlSummary(book,d);return [d,x.observation?.bank??'—',x.units,money(x.booked),money(x.receipts)];}));note(hist,'Latest 30 recorded dates above. Use View date for older records. Export contains the complete ledger.');
 action(hist,'Export train ledger CSV',()=>downloadText(tlCsv(book),'company-'+companyId+'-train-sales.csv','text/csv;charset=utf-8'));
 note(hist,'Backups of everything, this ledger included, are in Reports, Backup and exports.');
 tlDo(hist,'Erase this train ledger',btn=>{if(confirm('Erase ALL sales, payments, deliveries, staff training and bank readings for this company on this device? Back up first.'))return tlCommit(btn,b=>{b.sales=[];b.days={};b.uses=[];},'Train ledger erased.',revision);});
 note(hist,'Local to this Torn browser profile (IndexedDB), not synced across devices. Back up here before clearing site data. No key is exported.');
}


const PDA_KEY='###PDA-APIKEY###', validKey=k=>typeof k==='string'&&/^[A-Za-z0-9]{16}$/.test(k);
const active=networkActive,gmXhr=typeof GM_xmlhttpRequest==='function'?GM_xmlhttpRequest:typeof GM!=='undefined'&&GM?(GM.xmlHttpRequest||GM.xmlhttpRequest):null;
let root=null,body=null,status=null,tab='Today',key='',session=null,epoch=0,companyId=null,model=null,observedAt=0,busy=false,warning='',tabTimer=null,bench=null,benchAt=0,history=[],cacheCatalog=null,profit=null,profitKind='week',news=null,newsBusy=false,newsNote='',forecast=null;
const defaults={mode:'Growth',days:3,reserve:7,pricingEducation:false,productEducation:false,adCapPercent:10};let cfg={...defaults};
let trial=null,trialLog=[],savedTrialRev=0;
let dbFlight=null;function getDb(){if(dbFlight)return dbFlight;dbFlight=new Promise((resolve,reject)=>{const req=indexedDB.open('gk-company-desk-v4',1);req.onupgradeneeded=()=>{req.result.createObjectStore('books');req.result.createObjectStore('reports');req.result.createObjectStore('settings');req.result.createObjectStore('trials');};req.onblocked=req.onerror=()=>reject(Error('Local storage unavailable. Close competing tabs or check device storage.'));req.onsuccess=()=>{req.result.onversionchange=()=>{req.result.close();dbFlight=null;};resolve(req.result);};}).catch(e=>{dbFlight=null;throw e;});return dbFlight;}
const scope=t=>t.actor+':'+t.company+':'+t.type;
const isDirector=()=>session?.tier==='director'&&session.expires>Date.now();
function assertDirector(t,id){if(!t||session!==t||!isDirector()||t.company!==id)throw Error('This director session expired. Verify your key again.');}
async function records(t,storeName,change=null,suffix=''){assertDirector(t,t.company);const db=await getDb();assertDirector(t,t.company);return new Promise((resolve,reject)=>{const tx=db.transaction(storeName,change?'readwrite':'readonly'),os=tx.objectStore(storeName),q=os.get(scope(t)+suffix);let v,e;q.onsuccess=()=>{try{assertDirector(t,t.company);v=q.result;if(change){v=change(v);os.put(v,scope(t)+suffix);}}catch(err){e=err;tx.abort();}};tx.oncomplete=()=>resolve(v);tx.onabort=()=>reject(e||Error('Local save failed.'));});}
// One record per close. The FIRST settled reading after a close is kept: any setting changed after it
// was changed after the close, so it cannot have produced that close's results. A later reading
// replaces it only if the first could not be reconciled and the later one can. (4.0-4.2 kept the last
// reading and set the day aside when settings differed; such stored days stay set aside.)
function appendReport(rows,row){const items=Array.isArray(rows)?rows:[];if(!row.reportSettled)return items;const old=items.find(h=>h.reportDay===row.reportDay);
 if(old&&!(row.at<old.at||(!reconciledHistory(old)&&reconciledHistory(row))))return items;
 if(old&&row.at<old.at)row.contextChanged=!!old.contextChanged;
 return [...items.filter(h=>h.reportDay!==row.reportDay),row].sort((a,b)=>a.reportDay.localeCompare(b.reportDay)).slice(-90);}
const calls=[];let retryAt=0;
// Torn API error codes (api.html) in plain language. Unknown codes fall back to the number.
const API_ERRORS={1:'No key was sent. Enter your 16-character Torn API key.',2:'Torn says this key is incorrect. Check you copied all 16 characters.',5:'Too many requests on your account right now. Wait a minute, then refresh.',7:'Torn would not return private data for that company with this key.',8:'Torn has temporarily blocked requests from this connection. Try again later.',9:'Torn\'s API is temporarily disabled. Try again later.',10:'This key\'s owner is in federal jail, so Torn has paused the key.',13:'Torn disabled this key because its owner has been inactive.',16:'This key\'s access level is too low. Directors need a Limited key; members can use a Public key.',18:'This key is paused. Unpause it in Torn\'s API key settings.'};
function apiErrorText(code){return (API_ERRORS[code]||'Torn API error '+code+'. Check the key, or retry after a minute.')+' No company action was taken.';}
function request(path,k){const ok=/^(?:user\/\?selections=profile|torn\/\?selections=companies|company\/[1-9]\d{0,9}\?selections=(?:profile|profile,detailed,employees,stock)|v2\/company\/snapshot|v2\/company\/applications|v2\/company\/news\?cat=(?:main|training|employees|funds)&limit=100(?:&to=[1-9]\d{0,9})?)$/.test(path);if(!ok||!active()||!validKey(k))return Promise.reject(Error('Use a valid key in the foreground Torn tab.'));
 const now=Date.now();while(calls.length&&calls[0]<=now-60000)calls.shift();if(now<retryAt||calls.length>=12)return Promise.reject(Error('Request budget reached. Retry in one minute.'));calls.push(now);
 // v1 documents only the key= query form; v2 documents the Authorization header. Use each as documented.
 const v2=path.startsWith('v2/'),csv=path==='v2/company/snapshot',url='https://api.torn.com/'+path+(v2?(path.includes('?')?'&':'?')+'comment=GKCompanyDesk':'&comment=GKCompanyDesk&key='+encodeURIComponent(k)),headers=v2?{Accept:csv?'text/csv':'application/json',Authorization:'ApiKey '+k}:{Accept:'application/json'};
 return new Promise((resolve,reject)=>{let handle,done=false;const finish=(err,val)=>{if(done)return;done=true;clearTimeout(timer);err?reject(err):resolve(val);};const timer=setTimeout(()=>{finish(Error('Torn API timed out.'));try{handle?.abort?.();}catch{}},16000);
 const fail=()=>{try{if(companyBugReporter)companyBugReporter.recordRequest({path:path,status:0,message:'Torn API connection failed.'});}catch(_){}finish(Error('Torn API connection failed.'));};const receive=r=>{if(done)return;try{if(r?.finalUrl&&new URL(r.finalUrl).origin!=='https://api.torn.com')throw Error('Unexpected API origin.');const http=Number(r?.status),raw=r?.responseText??r?.body;if(http===429){retryAt=Date.now()+60000;throw Error('Torn rate limit. Retry in one minute.');}if(csv&&http===200&&typeof raw==='string'&&!/^\s*[\[{]/.test(raw)){try{if(companyBugReporter)companyBugReporter.recordRequest({path:path,status:http});}catch(_){}finish(null,raw);return;}let d=typeof raw==='string'?JSON.parse(raw):raw;if(d?.error){const code=Number(d.error.code);try{if(companyBugReporter)companyBugReporter.recordRequest({path:path,status:http,code:code,message:d.error.error||''});}catch(_){}if(code===5)retryAt=Date.now()+60000;throw Object.assign(Error(apiErrorText(code)),{tornCode:code});}if(http!==200||!d||Array.isArray(d)||typeof d!=='object')throw Error('Unexpected Torn response.');try{if(companyBugReporter)companyBugReporter.recordRequest({path:path,status:http});}catch(_){}finish(null,d);}catch(e){try{if(companyBugReporter)companyBugReporter.recordRequest({path:path,status:Number(r?.status)||0,code:e.tornCode||'',message:e.message||''});}catch(_){}finish(Object.assign(Error(e instanceof SyntaxError?'Torn did not return a readable response.':e.message),e.tornCode?{tornCode:e.tornCode}:{}));}};
 try{if(gmXhr){handle=gmXhr({method:'GET',url,headers,timeout:15000,anonymous:true,redirect:'error',onload:receive,onerror:fail,ontimeout:fail,onabort:fail});handle?.catch?.(fail);}else if(typeof PDA_httpGet==='function')Promise.resolve(PDA_httpGet(url,headers)).then(receive,fail);else finish(Error('No Torn PDA / userscript network permission.'));}catch{fail();}});}
// Remembered key: kept in the userscript manager's storage (site storage only if the manager has none)
// so the desk signs in by itself. Removed by Forget key, by unticking Remember, or when Torn rejects it.
const KEY_STORE='gk-company-desk:key',AUTO_STORE='gk-company-desk:auto';let savedKey=null,rememberPref=true;
const hasGM=()=>typeof GM_getValue==='function'&&typeof GM_setValue==='function';
async function storeGet(k){try{if(hasGM()){const v=await GM_getValue(k,null);return v==null?null:String(v);}}catch{}try{return window.localStorage.getItem(k);}catch{return null;}}
function storeSet(k,v){try{if(hasGM()){const r=v===null?(typeof GM_deleteValue==='function'?GM_deleteValue(k):GM_setValue(k,'')):GM_setValue(k,v);r?.catch?.(()=>{});return;}}catch{}try{if(v===null)window.localStorage.removeItem(k);else window.localStorage.setItem(k,v);}catch{}}
async function loadSavedKey(){if(savedKey===null){const v=await storeGet(KEY_STORE);savedKey=validKey(v)?v:'';}return savedKey;}
function storeKey(k){savedKey=validKey(k)?k:'';storeSet(KEY_STORE,savedKey||null);}
const renewKey=()=>[savedKey,key,PDA_KEY].find(validKey)||'';
async function autoConnect(){if(bgBusy&&busy)clearSession();storeGet(BG_STORE).then(v=>{bgPref=v!=='0';},()=>{});storeGet(PROFIT_KIND).then(v=>{if(v==='week'||v==='month'||v==='year')profitKind=v;},()=>{});if(session||busy||!root?.isConnected)return;if(await storeGet(AUTO_STORE)==='0')return;const k=(await loadSavedKey())||[key,PDA_KEY].find(validKey);if(validKey(k)&&!session&&!busy&&root?.isConnected)await connect(k,{auto:true});}
// Daily close, recorded in the background: once per TCT day, after the close has settled, while a
// Torn tab is in front and the desk is closed. Same reads and checks as opening the desk (about 4
// calls), then the session is dropped. Never changes anything in Torn. Off: Reports > Preferences.
const BG_STORE='gk-company-desk:bg',BG_DAY='gk-company-desk:bg-day',PROFIT_KIND='gk-company-desk:profit-view',BENCH_STORE='gk-company-desk:bench:';let bgBusy=false,bgTried=0,bgPref=true;
async function background(){if(bgBusy||session||busy||root?.isConnected||!active())return;const now=Date.now(),w=reportWindow(now);if(!w.settled||now-bgTried<15*60000)return;
 bgBusy=true;try{bgPref=(await storeGet(BG_STORE))!=='0';if(!bgPref||await storeGet(AUTO_STORE)==='0'||await storeGet(BG_DAY)===w.day)return;const k=(await loadSavedKey())||(validKey(PDA_KEY)?PDA_KEY:'');if(!validKey(k)||session||busy||root?.isConnected)return;bgTried=now;await connect(k,{background:true});}catch{}finally{bgBusy=false;}}
// Train-ledger backup reminder: weekly while the ledger holds anything.
const BACKUP_STORE='gk-company-desk:backup-at:';let backupAt=0;
function backupDue(now=Date.now()){const b=tlBook,has=(b&&((b.sales||[]).some(x=>!x.void)||(b.uses||[]).some(x=>!x.void)))||history.length>=3;if(!has||(backupAt&&now-backupAt<7*86400000))return null;
 return (backupAt?'Last backup was '+Math.floor((now-backupAt)/86400000)+' days ago.':'Never backed up from this device.')+' Train debts, recorded closes, profit history and price evidence live only on this device. Reports, Backup and exports.';}
function renew(){const k=renewKey(),keep=tab;if(!busy&&validKey(k))connect(k,{keepTab:keep,renewing:true});}
let trainMeasure=null,apps=null;
async function loadApplications(){if(busy||!isDirector())return;const t=session;busy=true;drawHeaders();try{await checkTabState();if(session!==t)return;const d=await request('v2/company/applications',key);if(session!==t)return;apps={at:Date.now(),list:Array.isArray(d?.applications)?d.applications:[]};draw();status.textContent=hiringAdvice(apps.list,model,staffing(model)).rows.length+' active application(s) read. Nothing was accepted or declined.';}catch(e){if(t===session)status.textContent=e.message;}finally{if(t===session){busy=false;drawHeaders();}}}
function hiringBox(a){const box=disclosure(body,'Job applications (hiring help)');if(apps)box.open=true;note(box,'Reads your active applications from Torn (1 API read) and scores each applicant with the same working-stat basis as your staff. Hiring and firing are done by you in Torn.');action(box,apps?'Check applications again':'Check applications',loadApplications);if(!apps)return;
 const h=hiringAdvice(apps.list,model,a);if(!h.rows.length){note(box,'No active applications.');return;}note(box,(h.open===null?'Open seats: unknown.':h.open>0?h.open+' open seat(s).':'No open seats: an applicant only helps if they beat someone you already have.')+(h.basis==='minimum'?' Scores are minimums (see the note above).':h.basis==='fitted'?' Scores use the fit to Torn shown above. (Estimate)':''));
 const left=x=>{const hrs=Math.floor((x*1000-Date.now())/3600000);return Number.isFinite(hrs)&&x?' · expires in '+(hrs<1?'under 1h':hrs+'h'):'';};table(box,['Applicant','Best position','Work points','Verdict'],h.rows.map(r=>[r.name+(r.level!==null?' (lv '+r.level+')':'')+left(r.expires),r.best?.role||'—',r.best?String(r.best.points):'—',r.verdict]));note(box,'Work points are only one part of effectiveness. A new hire starts without settled-in, merit or education bonuses, and the GK house rule holds training for 3 days.');}
function clearSession(){apps=null;trainMeasure=null;Object.assign(TRAIN_GAIN,{...TRAIN_ASSUMED,measured:0});backupAt=0;epoch++;clearTimeout(tabTimer);session=null;companyId=null;model=null;observedAt=0;bench=null;history=[];profit=null;news=null;newsNote='';forecast=null;trial=null;trialLog=[];savedTrialRev=0;tlBook=null;tlError='';tlDraftSale=false;tlPicked=null;busy=false;cfg={...defaults};warning='';tab='Today';}
function lock(msg){clearSession();draw();if(status)status.textContent=msg;}
function validateRoster(m){return Number.isSafeInteger(number(m.c.employees_hired))&&number(m.c.employees_hired)===m.employees.length&&m.employees.every(e=>idOf(e.id))&&new Set(m.employees.map(e=>idOf(e.id))).size===m.employees.length;}
async function connect(k,opts={}){if(busy||!validKey(k)){if(status)status.textContent=busy?'A request is running.':'Use a 16-character Torn API key.';return;}
 clearSession();key=k;busy=true;const generation=epoch,bg=!!opts.background,say=x=>{if(status&&!bg)status.textContent=x;};draw();say(opts.renewing?'Refreshing your company data...':opts.auto?'Signing you in...':'Verifying faction and company with Torn...');const alive=()=>{if(epoch!==generation||key!==k||(bg?root?.isConnected:!root?.isConnected)||!active())throw Error('Session changed. Reconnect to continue.');};
 try{await checkTabState();alive();const ident=identity(await request('user/?selections=profile',k));alive();if(bg&&!ident.company){storeSet(BG_DAY,reportWindow(Date.now()).day);clearSession();return;}const all=cacheCatalog&&Date.now()-cacheCatalog.at<86400000?cacheCatalog.data:await request('torn/?selections=companies',k);alive();cacheCatalog={data:all,at:Date.now()};
 let profile=null,details=null,tier='member',catOK=false;if(ident.company){profile=profileFor(ident,await request('company/'+ident.company+'?selections=profile',k));alive();ident.type=idOf(profile.company_type);tier=selectTier(ident,profile);
 try{loadCatalog(all,ident.type);catOK=true;}catch{loadCatalog({companies:{[ident.type]:{name:'Uncatalogued type '+ident.type}}},ident.type);warning='Missing company catalogue. Role, price and order recommendations are paused.';}
 if(tier==='director'){details=await request('company/'+ident.company+'?selections=profile,detailed,employees,stock',k);alive();const final=profileFor(ident,details);if(selectTier(ident,final)!=='director'||!details.company_detailed||typeof details.company_detailed!=='object'||(details.company_detailed.ID!=null&&idOf(details.company_detailed.ID)!==ident.company))throw Error('Torn did not confirm director access to this company.');profile=final;}}
 const t={...ident,tier,expires:Date.now()+10*60000,profile,catOK};session=t;companyId=t.company;
 if(tier==='director'){try{history=await records(t,'reports')||[];const saved=await records(t,'settings');if(saved)cfg=preferences(saved);}catch{warning+=' Local history unavailable; use fresh figures only.';}alive();assertDirector(t,companyId);observedAt=Date.now();model=normalize(details,history,cfg,observedAt);
 if(!validateRoster(model)){model.payroll=model.cost=model.expenses=model.profit=null;warning+=' Roster incomplete: no staffing, cost or order plan.';}
 const row=makeObservation(model,cfg,observedAt);row.layoutEvidence=captureMix(model);try{if(row.reportSettled){history=await records(t,'reports',h=>appendReport(h,row));storeSet(BG_DAY,row.reportDay);}}catch{warning+=' This report could not be saved.';}alive();try{profit=await records(t,'reports',v=>profitUpdate(v,history,observedAt),':profit');}catch{profit=null;warning+=' Profit tracker unavailable.';}alive();try{news=await records(t,'reports',null,':news')||null;}catch{news=null;}alive();try{forecast=await records(t,'reports',v=>forecastState(v,model,history,cfg,observedAt,news?.reports),':forecast');}catch{forecast=null;}alive();await tlLoad(t.company,{model,at:observedAt});alive();trainMeasure=measureTrainGain(history,tlBook?.uses);applyTrainGain(trainMeasure);backupAt=Number(await storeGet(BACKUP_STORE+t.company))||0;try{const j=JSON.parse(await storeGet(BENCH_STORE+t.company)||'null');if(!bench&&j&&Date.now()-j.at<7*86400000&&Array.isArray(j.bench)&&j.bench.length===11&&j.bench.every(r=>r&&Number.isInteger(r.n))){bench=j.bench;benchAt=j.at;}}catch{}alive();try{const trials=await records(t,'trials',v=>advanceTrial(v,model));alive();applyTrial(trials);}catch{warning+=' Trial history unavailable.';}alive();}
 if(bg){if(tier!=='director')storeSet(BG_DAY,reportWindow(Date.now()).day);clearSession();return;}
 tab=opts.keepTab&&sections.includes(opts.keepTab)?opts.keepTab:'Today';if(k!==PDA_KEY||savedKey===PDA_KEY){if(rememberPref)storeKey(k);else storeKey(null);}storeSet(AUTO_STORE,'1');
 tabTimer=setTimeout(()=>{if(session!==t)return;if(validKey(renewKey())){if(active())renew();/* otherwise renewed on the next tap or when the tab is visible */}else lock('Session expired. Verify again to view company records.');},Math.max(0,t.expires-Date.now()));draw();say(tier==='director'?'Verified director · reported figures are a snapshot, not live orders.':'Verified GK member · public information only.');if(tier==='director')setTimeout(()=>newsSync(t),2500);if(benchDue())setTimeout(()=>{if(session===t&&benchDue())peers(true);},9000);
 }catch(e){if(epoch===generation){const drop=(e.forgetKey||e.tornCode===2||e.tornCode===13)&&k===savedKey;if(drop)storeKey(null);clearSession();draw();say(e.message+(drop?' The saved key was removed from this device; enter a new one.':''));}}finally{if(generation===epoch){busy=false;drawHeaders();}}}
function preferences(s){const bounded=(v,lo,hi,d)=>Number.isFinite(number(v))?Math.max(lo,Math.min(hi,Math.round(number(v)))):d;return {...defaults,mode:s.mode==='Profit'?'Profit':'Growth',days:bounded(s.days,1,14,3),reserve:bounded(s.reserve,1,30,7),adCapPercent:bounded(s.adCapPercent,1,50,10),pricingEducation:s.pricingEducation===true,productEducation:s.productEducation===true};}
// Reads company news at most every 3 hours (and after each close), in the background of an open desk.
// First read pages back through daily reports to fill the profit tracker; later reads take one page per
// category. Stops quietly on the request budget and continues next time.
function staffNews(box){const since=Date.now()-3*86400000,list=(news?.staff||[]).filter(x=>x.at>=since);if(!list.length)return;
 const what={fired:'fired',left:'left',joined:'joined',director:'became director'};
 note(box,'Staff changes, last 3 days (company news): '+list.slice(0,6).map(x=>(x.role?x.role+' ':'')+x.name+' '+what[x.kind]+' '+profitLabel(x.day)+(x.kind==='joined'?' (recruit hold until '+profitLabel(isoDay(x.at+72*3600000))+' '+new Date(x.at+72*3600000).toISOString().slice(11,16)+' TCT)':'')).join(' · ')+'.');}
function newsBox(parent){const d=disclosure(parent,'Company news: staff and money movements');const n=news;
 if(!n){note(d,'Not read yet. The desk reads company news a few seconds after it opens (needs a Limited key).');}
 else{note(d,'Read '+ageLabel(n.at)+(n.earliest?'. Daily reports found back to '+n.earliest+'; earlier days were added to the profit tracker as sales only.':'.')+(n.err?' Last attempt: '+n.err:''));
  const f=n.funds||[],sumIn=(k,days)=>f.filter(x=>x.kind===k&&x.at>=Date.now()-days*86400000).reduce((a,x)=>a+x.amount,0);
  table(d,['Money moved by people (not profit)','Last 7 days','Last 30 days'],[['Deposits into company funds',money(sumIn('deposit',7)),money(sumIn('deposit',30))],['Withdrawals from company funds',money(sumIn('withdrawal',7)),money(sumIn('withdrawal',30))]]);
  if(f.length)table(d,['When (TCT)','Who','Movement'],f.slice(0,10).map(x=>[profitLabel(x.day),x.name,(x.kind==='deposit'?'+':'−')+money(x.amount)]));
  const st=n.staff||[];if(st.length)table(d,['When (TCT)','Staff change'],st.slice(0,12).map(x=>[profitLabel(x.day),(x.role?x.role+' ':'')+x.name+' '+({fired:'fired'+(x.reason?': '+x.reason:''),left:'left',joined:'joined',director:'became director'})[x.kind]]));}
 note(d,'Deposits and withdrawals are money people moved in or out. They are never counted as sales or profit. Staff training shown in company news is logged into the train ledger automatically; days you logged by hand are left as you logged them.');
 action(d,'Read company news now',()=>newsSync(session,true)).disabled=newsBusy;}
async function newsSync(t,force=false){if(newsBusy||!isDirector()||session!==t)return;const now=Date.now(),day=reportWindow(now).day;
 if(!force&&news?.at&&now-news.at<3*3600000&&news.lastDay===day)return;newsBusy=true;let state=news,trained=[],stop='';
 try{for(const cat of NEWS_CATS){let to=null;const pages=cat==='main'&&!state?.deep?4:cat==='training'?3:1;
   for(let i=0;i<pages;i++){await checkTabState();if(session!==t)return;const d=await request('v2/company/news?cat='+cat+'&limit=100'+(to?'&to='+to:''),key);if(session!==t)return;
    const items=Array.isArray(d?.news)?d.news:[],r=newsMerge(state,cat,items,Date.now());state=r.state;trained.push(...r.trained);
    if(items.length<100)break;const lo=Math.min(...items.map(x=>Number(x.timestamp)).filter(Number.isSafeInteger));if(!Number.isSafeInteger(lo))break;
    if(cat==='training'&&lo*1000<=(tlBook?.newsTrainAt||0))break;to=lo-1;}
   if(cat==='main')state={...state,deep:true};}
  state={...state,at:Date.now(),lastDay:day,err:''};}
 catch(e){stop=e.tornCode===16?'Company news needs a Limited key (or higher).':e.message;state={...(state||{v:1,staff:[],funds:[],reports:{},seen:{}}),err:stop,...(e.tornCode===16?{at:Date.now(),lastDay:day}:{})};}
 try{if(session!==t)return;const days=Object.keys(state.reports||{}).sort();state.earliest=[state.earliest,days[0]].filter(Boolean).sort()[0]||null;
  const fill=profitAddReports(profit||profitUpdate(null,history,Date.now()),state.reports,Date.now());if(fill.added)profit=await records(t,'reports',L=>profitAddReports(L||profitUpdate(null,history,Date.now()),state.reports,Date.now()).ledger,':profit');
  const keep=isoDay(Date.now()-120*86400000);state.reports=Object.fromEntries(Object.entries(state.reports||{}).filter(([d])=>d>=keep));
  news=await records(t,'reports',()=>state,':news');let imported=null;
  if(tlBook){await tlAccess(companyId,b=>{imported=tlImportTraining(b,trained);return imported.added>0||imported.delivered>0||imported.covered>0||b.newsTrainAt!==tlBook.newsTrainAt;});await tlLoad(companyId);trainMeasure=measureTrainGain(history,tlBook?.uses);applyTrainGain(trainMeasure);}
  newsNote=[fill.added?fill.added+' earlier daily report(s) added to the profit tracker':'',imported?.added?imported.added+' train(s) logged from company news':'',imported?.delivered?imported.delivered+' counted as delivered to buyers':'',imported?.added&&imported.added>imported.delivered+imported.covered?imported.added-imported.delivered-imported.covered+' on your own staff':'',imported?.skipped?imported.skipped+' left out (days you logged by hand)':'',imported?.covered?imported.covered+' already logged by hand as deliveries':''].filter(Boolean).join(' · ');
  if(session===t){const f=document.activeElement;if(!(f&&root?.contains(f)&&/^(INPUT|SELECT|TEXTAREA)$/.test(f.tagName)))draw();if(newsNote||stop)status.textContent=stop?'Company news: '+stop:'Company news read: '+newsNote+'.';}}
 catch(e){if(session===t)status.textContent='Company news not saved: '+e.message;}finally{newsBusy=false;}}
async function peers(quiet=false){if(busy||!session?.company||session.expires<=Date.now())return;const t=session;busy=true;drawHeaders();try{await checkTabState();if(session!==t)return;const text=await request('v2/company/snapshot',key);if(session!==t||t.expires<=Date.now()||!root?.isConnected)return;bench=snapshotCohorts(text,companyId);benchAt=Date.now();storeSet(BENCH_STORE+companyId,JSON.stringify({at:benchAt,bench}));const f=document.activeElement;if(!(quiet&&f&&root?.contains(f)&&/^(INPUT|SELECT|TEXTAREA)$/.test(f.tagName)))draw();if(quiet!==true)status.textContent='Same-type companies read from Torn.';}catch(e){if(t===session&&quiet!==true)status.textContent=e.message;}finally{if(t===session){busy=false;drawHeaders();}}}
// Same-type companies are re-read once a week (one call), a few seconds after the desk opens.
function benchDue(){return !bench||Date.now()-benchAt>=7*86400000;}
const el=(tag,text,parent)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;if(parent)parent.appendChild(n);return n;},btn=(parent,text,fn)=>{const b=el('button',text,parent);b.type='button';wireControl(b,fn);return b;},heading=(p,t)=>el('h3',t,p);

function advanceTrial(value,m){const v=value||{current:null,log:[],rev:0},x=v.current;if(!x||x.status!=='planned')return v;const actual=x.kind==='Price'?m.stock.find(s=>s.name===x.product)?.price:m.ad;if(actual!==x.to)return v;return {...v,rev:v.rev+1,current:{...x,status:'running',firstFullDay:firstFullReportDay(Date.now())}};}
function applyTrial(v){trial=v?.current||null;trialLog=Array.isArray(v?.log)?v.log:[];savedTrialRev=v?.rev||0;}
async function writeTrial(change){const t=session,rev=savedTrialRev;assertDirector(t,t.company);try{const val=await records(t,'trials',old=>{const v=old||{current:null,log:[],rev:0};if(v.rev!==rev)throw Error('Trial changed in another tab. Refresh before editing.');return {...change(v),rev:v.rev+1};});if(session!==t)return;applyTrial(val);draw();status.textContent='Trial record saved locally. No Torn setting was changed.';}catch(e){if(session===t)status.textContent=e.message;}}
function trialsUI(parent){const box=disclosure(parent,'Controlled price or advertising trial');if(trial){const review=inspectTest(trial,model,history,cfg);note(box,(trial.product||'Advertising')+': '+money(trial.from)+' → '+money(trial.to));note(box,review.text);action(box,'Archive / cancel this trial',()=>writeTrial(v=>({current:null,log:[...v.log,{...v.current,closedAt:Date.now(),result:review}].slice(-50)})));return;}
 note(box,'Optional. One change at a time. Nothing is submitted. Compare like weekdays and whole-company results, not just one product.');action(box,'Look for one measurable trial',()=>{if(Date.now()-observedAt>120000){status.textContent='Refresh the company before planning a test.';return;}const prices=pricingAdvice(model,history,cfg,null,Date.now(),trialLog,true),ads=advertisingAdvice(model,history,cfg,prices,null,Date.now(),trialLog),fp=forecastProposal(priceForecast(model,history,cfg,Date.now(),news?.reports),forecastRecord(forecast),model,history,cfg,trialLog,Date.now()),one=fp||prices.find(p=>p.proposal)?.proposal||ads.proposal;if(!one){status.textContent='No supported trial: keep settings unchanged and collect comparable closed reports.';return;}note(box,'Optional '+(one.product||'advertising')+' trial: '+money(one.from)+' → '+money(one.to)+'.'+(one.forecast?' Suggested by the proven price forecast (about +'+money(one.forecast.gain)+' a day, typical miss '+Math.round(one.forecast.miss*1000)/10+'%). The trial is still judged on completed reports.':''));action(box,'Save this trial (manual changes only)',()=>writeTrial(v=>{if(v.current)throw Error('Archive your existing trial first.');return {...v,current:{...one,createdAt:Date.now(),status:'planned',controls:{roster:rosterSignature(model.employees),rating:model.rating,pricingEducation:!!cfg.pricingEducation,productEducation:!!cfg.productEducation,environment:model.environment,efficiency:model.efficiency,ad:model.ad,prices:model.stock.map(s=>[s.name,s.price])}}};}));});}

function table(root,hs,rs){const w=el('div',null,root);w.style.overflowX='auto';const t=el('table',null,w);const h=el('tr',null,t);hs.forEach(x=>el('th',x,h));rs.forEach(r=>{const tr=el('tr',null,t);r.forEach(x=>el('td',x??'—',tr));});}
function input(root,label,value,type='number'){const l=el('label',label+' ',root),i=el('input',null,l);i.type=type;i.value=value??'';return i;}
function select(root,label,values,value){const l=el('label',label+' ',root),s=el('select',null,l);s.setAttribute('aria-label',label);values.forEach(v=>{const o=el('option',v,s);o.value=v;});s.value=value;return s;}
function cls(tag,className,text,parent){const node=el(tag,text,parent);node.className=className;return node;}
function action(parent,label,fn,kind='secondary'){const node=btn(parent,label,fn);node.className='gkc-button gkc-'+kind;return node;}
function note(parent,text,kind='muted'){return cls('p','gkc-note gkc-'+kind,text,parent);}
function section(parent,title,kicker){const box=cls('section','gkc-section',null,parent);if(kicker)cls('span','gkc-eyebrow',kicker,box);heading(box,title);return box;}
function disclosure(parent,title){const box=cls('details','gkc-disclosure',null,parent);el('summary',title,box);return box;}
function metric(parent,label,value){const card=cls('div','gkc-metric',null,parent);cls('span','gkc-metric-label',label,card);cls('strong','gkc-metric-value',value,card);return card;}
function ageLabel(at){const minutes=Math.max(0,Math.floor((Date.now()-at)/60000));return minutes<1?'just now':minutes<60?minutes+'m ago':minutes<1440?Math.floor(minutes/60)+'h ago':Math.floor(minutes/1440)+'d ago';}
function injectCss(){
 let style=document.getElementById('gk-company-css');if(!style){style=document.createElement('style');style.id='gk-company-css';(document.head||document.documentElement).appendChild(style);}
 style.textContent=`
 #gk-company-desk{--gkc-bg:#0b1719;--gkc-card:#112326;--gkc-line:#294346;--gkc-text:#edf6f2;--gkc-dim:#a4bbb8;--gkc-accent:#e5c080;position:fixed!important;top:12px!important;bottom:12px!important;left:50%!important;right:auto!important;transform:translateX(-50%)!important;width:min(720px,calc(100vw - 24px))!important;max-height:calc(100dvh - 24px)!important;min-height:0!important;box-sizing:border-box!important;display:flex!important;flex-direction:column!important;background:var(--gkc-bg)!important;color:var(--gkc-text)!important;border:1px solid #476064!important;border-radius:20px!important;box-shadow:0 24px 80px #000b!important;padding:0!important;overflow:hidden!important;z-index:2147483646!important;font:14px/1.5 Arial,sans-serif!important;text-align:left!important;pointer-events:auto!important;isolation:isolate;overscroll-behavior:contain}
 #gk-company-desk *,#gk-company-desk *:before,#gk-company-desk *:after{box-sizing:border-box!important;text-shadow:none!important}
 #gk-company-desk [hidden]{display:none!important}
 #gk-company-desk h3,#gk-company-desk h4,#gk-company-desk p,#gk-company-desk strong,#gk-company-desk span,#gk-company-desk label,#gk-company-desk td,#gk-company-desk th,#gk-company-desk summary{color:inherit!important;background:none;max-width:100%;overflow-wrap:anywhere}
 #gk-company-desk h3{font-size:21px!important;line-height:1.25!important;letter-spacing:-.5px;margin:7px 0 10px!important;font-weight:700!important}
 #gk-company-desk p{margin:6px 0 12px!important;line-height:1.5!important}
 #gk-company-desk button{font:inherit!important;touch-action:manipulation!important;cursor:pointer!important;pointer-events:auto!important;text-align:center!important;letter-spacing:0!important;text-transform:none!important;white-space:normal!important;box-shadow:none!important;min-width:0!important;opacity:1}
 #gk-company-desk button:disabled{opacity:.45!important;cursor:not-allowed!important}
 #gk-company-desk .gkc-button{border:1px solid #446266!important;border-radius:10px!important;color:#eaf5f1!important;background:#193236!important;padding:10px 14px!important;margin:4px 0!important;min-height:44px!important;font-weight:600!important}
 #gk-company-desk .gkc-primary{background:#e5c080!important;color:#19282b!important;border-color:#e5c080!important}
 #gk-company-desk .gkc-icon{width:44px!important;height:44px!important;padding:4px!important;font-size:24px!important;background:transparent!important;border-color:transparent!important}
 #gk-company-desk button:focus-visible,#gk-company-desk summary:focus-visible,#gk-company-desk input:focus-visible,#gk-company-desk select:focus-visible{outline:2px solid #e5c080!important;outline-offset:2px!important}
 #gk-company-desk .gkc-header{display:flex!important;align-items:center;justify-content:space-between;gap:8px;flex:none;padding:15px 18px 9px;border-bottom:1px solid #20393d;background:#102024!important}
 #gk-company-desk .gkc-brand{display:flex;align-items:center;gap:10px;min-width:0}
 #gk-company-desk .gkc-emblem{display:grid;place-items:center;border:1px solid #6b7765;border-radius:10px;color:#e5c080!important;font:bold 23px Georgia,serif;width:42px;height:42px;flex:0 0 42px;background:#203335!important}
 #gk-company-desk .gkc-eyebrow{display:block;color:#afc2bd!important;font-size:10px!important;letter-spacing:1.7px;font-weight:bold}
 #gk-company-desk .gkc-wordmark{display:block;font-size:19px!important;letter-spacing:-.4px}
 #gk-company-desk .gkc-header-actions{display:flex;gap:0;align-items:center;flex:none}
 #gk-company-desk .gkc-toolbar{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:10px 18px 5px;flex:none}
 #gk-company-desk .gkc-freshness{display:block;font-weight:bold;font-size:12px!important}
 #gk-company-desk .gkc-save-indicator{display:block;font-size:11px!important;color:#a6c7ba!important;margin-top:2px}
 #gk-company-desk .gkc-save-indicator[data-state=error]{color:#ffb4a2!important}
 #gk-company-desk .gkc-save-indicator[data-state=pending]{color:#e5c080!important}
 #gk-company-desk .gkc-viewbar{display:flex;justify-content:space-between;align-items:center;padding:10px 20px 4px;flex:none}
 #gk-company-desk .gkc-build{font-size:10px!important;color:#93aaa7!important}
 #gk-company-desk .gkc-body{flex:1 1 0%;overflow-y:auto!important;overflow-x:hidden!important;min-height:0;padding:5px 18px 20px;overscroll-behavior:contain;touch-action:pan-y;-webkit-overflow-scrolling:touch}
 #gk-company-desk .gkc-section{margin:8px 0 20px}
 #gk-company-desk .gkc-note{font-size:12px!important;color:var(--gkc-dim)!important;line-height:1.55!important}
 #gk-company-desk .gkc-warning{color:#f4d6a0!important;background:#392e1b!important;border:1px solid #766144;border-radius:10px;padding:10px}
 #gk-company-desk .gkc-context{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:7px 0 12px}
 #gk-company-desk .gkc-context-name{font-weight:bold;font-size:13px!important}
 #gk-company-desk .gkc-tag{display:inline-block;border:1px solid #375b5c;border-radius:6px;padding:3px 7px;font-size:10px!important;font-weight:bold;white-space:nowrap;color:#b8d6cd!important;background:#163032!important}
 #gk-company-desk .gkc-tag-change{color:#f3d49e!important;border-color:#716142;background:#372f21!important}
 #gk-company-desk .gkc-metrics{display:grid;grid-template-columns:1fr 1fr;gap:9px;margin:15px 0}
 #gk-company-desk .gkc-metric{padding:13px 12px;border:1px solid #2e4c4e;border-radius:12px;background:#12272a!important;min-width:0}
 #gk-company-desk .gkc-metric-label{font-size:11px!important;color:#a3bdb8!important;display:block}
 #gk-company-desk .gkc-metric-value{font-size:23px!important;line-height:1.5!important;display:block;font-weight:700;letter-spacing:-.5px}
 #gk-company-desk .gkc-action-card,#gk-company-desk .gkc-person,#gk-company-desk .gkc-product,#gk-company-desk .gkc-advice{background:var(--gkc-card)!important;border:1px solid var(--gkc-line);border-radius:13px;padding:14px;margin:10px 0 14px}
 #gk-company-desk .gkc-card-title{display:flex;gap:10px;align-items:flex-start;margin-bottom:10px}
 #gk-company-desk .gkc-index{border-radius:6px;background:#233a38!important;color:#e5c080!important;min-width:28px;text-align:center;font-size:11px!important;padding:4px 5px;flex:0 0 28px}
 #gk-company-desk .gkc-card-title strong{font-size:16px!important;line-height:1.4}
 #gk-company-desk .gkc-action-card .gkc-button{width:100%;background:transparent!important;font-size:12px!important;min-height:40px!important}
 #gk-company-desk .gkc-card-actions{display:flex;gap:8px}
 #gk-company-desk .gkc-card-actions .gkc-button{flex:1 1 0}
 #gk-company-desk .gkc-action-card .gkc-button.gkc-primary{background:#e5c080!important;color:#1b1406!important;border-color:#e5c080!important}
 #gk-company-desk .gkc-row-between{display:flex;align-items:center;justify-content:space-between;gap:10px}
 #gk-company-desk .gkc-role-change{font-size:17px!important;font-weight:bold;color:#e5c080!important}
 #gk-company-desk .gkc-price-line{display:flex;align-items:baseline;gap:12px;margin-top:10px}
 #gk-company-desk .gkc-old-price{font-size:19px!important;color:#acc2bb!important}
 #gk-company-desk .gkc-new-price{font-size:29px!important;color:#f3d298!important;letter-spacing:-.5px}
 #gk-company-desk .gkc-arrow{color:#94aaa2!important}
 #gk-company-desk .gkc-stock-line{display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px;font-size:11px!important;border-top:1px solid #2c4447;padding-top:10px;margin-top:10px}
 #gk-company-desk .gkc-disclosure{padding:10px 0;margin:8px 0;border-top:1px solid #2c4447}
 #gk-company-desk summary{font-weight:bold;font-size:12px!important;cursor:pointer;padding:7px 0}
 #gk-company-desk .gkc-order-total{display:block;font-size:30px!important;color:#e5c080!important}
 #gk-company-desk .gkc-ledger-row{display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #274044;padding:10px 0;gap:12px;font-size:12px}
 #gk-company-desk label{display:block!important;margin:13px 0!important;font-size:12px!important;font-weight:600}
 #gk-company-desk input:not([type=checkbox]),#gk-company-desk select,#gk-company-desk textarea{display:block!important;width:100%!important;max-width:100%!important;border:1px solid #4b6867!important;border-radius:9px!important;background:#142e30!important;color:#f0f6f3!important;padding:11px!important;margin:6px 0!important;min-height:44px!important;font:14px Arial,sans-serif!important;box-shadow:none!important;pointer-events:auto!important}
 #gk-company-desk input[type=checkbox]{appearance:auto!important;position:static!important;width:19px!important;height:19px!important;vertical-align:middle!important;margin-right:7px!important;display:inline-block!important;opacity:1!important;accent-color:#e5c080;pointer-events:auto!important}
 #gk-company-desk table{width:100%;border-collapse:collapse;font-size:11px!important}
 #gk-company-desk th,#gk-company-desk td{border-bottom:1px solid #365252;padding:9px 5px;white-space:normal!important;min-width:0!important;text-align:left;overflow-wrap:normal!important;word-break:normal!important;hyphens:auto}
 #gk-company-desk .gkc-status{flex:none;border-top:1px solid #284347;color:#b8cec6!important;background:#0d1c1f!important;font-size:11px!important;padding:8px 18px!important;margin:0!important;max-height:86px;overflow:auto}
 #gk-company-desk .gkc-nav{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:4px;flex:none;padding:7px 10px 10px;background:#102428!important;border-top:1px solid #284347}
 #gk-company-desk .gkc-tab{background:transparent!important;border:0!important;color:#b6cdc8!important;font-size:12px!important;min-height:43px!important;padding:8px 2px!important;margin:0!important;border-radius:9px!important}
 #gk-company-desk .gkc-tab[aria-pressed=true]{background:#2b4845!important;color:#f2d39d!important}
 #gk-company-desk .gkc-storage-issue{padding:8px 12px;background:#462b21!important;color:#ffe3cb!important;font-size:12px!important;max-height:130px;overflow:auto}
 #gk-company-desk .gkc-storage-issue .gkc-button{margin:6px 0 0!important;min-height:34px!important}
 @media(min-width:650px){#gk-company-desk .gkc-body{padding:10px 25px 24px}#gk-company-desk .gkc-header{padding:18px 25px}#gk-company-desk .gkc-toolbar{padding:10px 25px}#gk-company-desk .gkc-metric-value{font-size:29px!important}}
 @media(max-width:360px){#gk-company-desk{width:calc(100vw - 12px)!important;top:6px!important;bottom:6px!important;border-radius:14px!important}#gk-company-desk .gkc-header{padding:10px}.gkc-emblem{display:none!important}#gk-company-desk .gkc-body{padding:6px 12px 15px}#gk-company-desk .gkc-wordmark{font-size:16px!important}#gk-company-desk .gkc-metric-value{font-size:20px!important}}
 `;
}

let refreshButton,viewHeading,nav;const sections=['Today','Team','Stock','Trains','Reports'];
function drawHeaders(){if(!root?.isConnected)return;refreshButton.hidden=!session;refreshButton.disabled=busy;nav.hidden=!session;nav.querySelectorAll('button').forEach(b=>{b.hidden=session?.tier!=='director'&&['Stock','Trains'].includes(b.textContent);b.setAttribute('aria-pressed',String(b.textContent===tab));});nav.style.setProperty('grid-template-columns','repeat('+[...nav.querySelectorAll('button')].filter(b=>!b.hidden).length+',minmax(0,1fr))','important');viewHeading.textContent=session?(session.profile?.name||'Member directory')+' · '+(session.tier==='director'?'Director':'Member view'):'Private workspace';}
const TERMS=[['Data storage','Only in this browser (IndexedDB): your settings, up to 90 closed company reports, a compact profit tracker, price forecasts and their record, 45 days of company news (staff and funds movements) and 120 days of Torn\'s daily reports, trial records and the train ledger, kept separately per director and company. Not encrypted or synced. Erase from Trains, History and private exports. Once a day, after the company close and only while a Torn tab is open in front, the desk makes the same reads as opening it (about 4 calls) to save that close here; turn this off in Reports, Planning preferences. While the desk is open it also reads company news (up to about 9 calls, at most every 3 hours) and, once a week, the same-type company list (1 call). Back up everything writes one file to your device; loading it only adds to what is stored here. Message buyer keeps the prepared message in this browser tab for up to 10 minutes, until Torn\'s message page opens.'],['Data sharing','Nobody. The only server contacted is api.torn.com. Exports go to a file on your device.'],['Purpose','Company analysis for Grassy Knoll directors; public company information for members. No purchases, training, money transfers, messages or company-setting changes are made: Message buyer only fills in Torn\'s message page, and you press Send.'],['Key storage','With Remember ticked (the default), saved on this device in your userscript manager\'s storage so the desk signs in by itself; not encrypted. Untick Remember or press Forget key to remove it. Never exported and never sent anywhere except api.torn.com.'],['Key access level','Directors: Limited key (or a custom key with user profile, company profile, detailed, employees, stock, applications and news, and torn companies). Members: Public is enough.']];
const GATE_NOTE='The Grassy Knoll check runs inside this script as a courtesy. What protects a company\'s private data is Torn\'s own key permissions and the fact that records stay on the director\'s device.';
function draw(){if(!root?.isConnected)return;if(session&&session.expires<=Date.now()&&!validKey(renewKey()))clearSession();drawHeaders();body.replaceChildren();if(!session){const box=section(body,'Open your company workspace','GRASSY KNOLL · 14821');note(box,'Use your own Torn key. We verify faction membership first. Directors see their own company finances; employees see public company information. No data or keys go to faction HQ.');const field=input(box,'Torn API key', '', 'password');field.autocomplete='off';const remL=el('label',null,box),rem=el('input',null,remL);rem.type='checkbox';rem.checked=rememberPref;remL.appendChild(document.createTextNode(' Remember my key on this device (sign in automatically next time)'));rem.onchange=()=>{rememberPref=rem.checked;if(!rem.checked)storeKey(null);};action(box,'Verify and open',()=>{const k=field.value.trim();field.value='';return connect(k);},'primary').disabled=busy;if(validKey(PDA_KEY))action(box,'Use Torn PDA key',()=>connect(PDA_KEY)).disabled=busy;else if(validKey(key))action(box,'Reverify this session',()=>connect(key)).disabled=busy;
 const terms=disclosure(box,'Torn API terms: what this script does with your key');table(terms,['Topic','This script'],TERMS);note(box,GATE_NOTE);return;}
 if(warning)note(body,warning,'warning');if(session.tier!=='director'){memberScreen();return;}
 if(tab==='Trains')tlScreen();else if(tab==='Stock')stockScreen();else if(tab==='Team')teamScreen();else if(tab==='Reports')reports();else today();}
function memberScreen(){const t=session,box=section(body,t.profile?.name||'Company reference','GK MEMBER');note(box,t.name+' · '+(t.position||t.job||'No company position reported'));if(t.profile){const c=t.profile;table(box,['Public metric','Reported'],[['Type',category.name],['Stars',c.rating??'Unknown'],['Weekly sales',money(number(c.weekly_income))],['Staff',String(c.employees_hired??'?')+' / '+String(c.employees_capacity??'?')]]);if(tab==='Reports'){starLadder(box,number(c.rating));if(!bench)action(box,'Load same-type companies',peers).disabled=busy;}if(tab==='Team')table(box,['Employee','Public position'],arr(c.employees).map(e=>[e.name,e.position]));catalogBox(box,category);}else{note(box,'There is no player-run company on this Torn profile. You can still look up jobs and specials.');const list=dictEntries(cacheCatalog?.data?.companies).filter(([,v])=>safeName(v?.name)).sort((a,b)=>a[1].name.localeCompare(b[1].name));if(list.length){const select=el('select',null,box);for(const [id,c] of list){const o=el('option',c.name,select);o.value=id;}const output=el('div',null,box);const render=()=>{output.replaceChildren();catalogBox(output,loadCatalog(cacheCatalog.data,select.value));};select.onchange=render;render();}}
 note(box,'Director-only reports, employee stats, train buyers and prices are never loaded in member view.');note(box,GATE_NOTE);}
function catalogBox(parent,cat){const d=disclosure(parent,'Company roles and specials · '+cat.name);table(d,['Position','Primary / secondary requirement','Special ability'],Object.entries(cat.abilities).map(([r,a])=>{const v=cat.roles[r];return [r,v?v[0]+' '+v[2]+' / '+v[1]+' '+v[3]:'Not comparable',a];}));table(d,['Stars','Special','JP','Effect'],cat.specials);}
// Closes in the last 7 TCT days: saved at all, versus usable as price/advertising evidence, with the
// reason any saved close was set aside. Counts only (safe for Diagnostics).
function closesSummary(rows,now=Date.now()){const end=Date.parse(reportWindow(now).day+'T12:00:00Z'),week=new Set(Array.from({length:7},(_,i)=>isoDay(end-i*86400000)));
 const saved=(Array.isArray(rows)?rows:[]).filter(h=>h&&h.reportSettled&&week.has(h.reportDay)),trusted=new Set(trustedReports(rows,now).map(h=>h.reportDay));
 const out={saved:new Set(saved.map(h=>h.reportDay)).size,usable:[...week].filter(d=>trusted.has(d)).length,changed:0,unreconciled:0,other:0};
 for(const h of saved){if(trusted.has(h.reportDay))continue;if(h.contextChanged)out.changed++;else if(!reconciledHistory(h))out.unreconciled++;else out.other++;}return out;}
// Closes in the last 7 days that the desk did not read, counting only days since it started recording.
function missedCloses(rows,now=Date.now()){const first=(rows||[])[0]?.reportDay,end=reportWindow(now).day,have=new Set((rows||[]).map(h=>h.reportDay));if(!first)return 0;let n=0;for(let i=0;i<7;i++){const d=isoDay(Date.parse(end+'T12:00:00Z')-i*86400000);if(d>=first&&!have.has(d))n++;}return n;}
function recordedThisWeek(){return closesSummary(history).saved;}
function briefing(){const staff=staffing(model);if(trial)staff.moves=[];const prices=decisions(model,history,cfg,trial),ads=advertisingAdvice(model,history,cfg,prices,trial,Date.now(),trialLog);return todayPlan(model,{staff,order:planOrder(model,cfg),health:stockHealth(model,cfg),chase:tlBook?tlChase(tlBook):[],missed:missedCloses(history),prices,ads,trains:tlCapacity(tlBook,model.trains,observedAt),owedList:tlOwedList(tlBook),alerts:employeeAlerts(model.employees),trial,review:trial?inspectTest(trial,model,history,cfg):null,bankCheck:bankCapCheck(model),backup:backupDue()});}
function today(){const box=section(body,model.c.name,'DIRECTOR BRIEF · '+category.name),g=cls('div','gkc-metrics',null,box);metric(g,'Stars',model.rating??'?');metric(g,'Weekly sales',money(number(model.c.weekly_income)));metric(g,'Daily sales',money(model.revenue));metric(g,'Funds',money(model.funds));{const st=starEstimate(starInputs()),r=number(model.rating);const line=st.state==='ready'?'in range for Sunday\'s review':Number.isFinite(st.days)?'about '+st.days+' days':st.gap>0?money(st.gap)+' a week short of the '+(r+1)+'-star lower range':null;if(line)note(box,'Next star (estimate): '+line+'. Details in Reports.');}staffNews(box);
 const plan=briefing(),act=section(body,plan.headline,'TODAY');let k=0;const active=plan.items.filter(i=>i.level!=='keep'),kept=plan.items.filter(i=>i.level==='keep');
 if(!active.length)note(act,'Nothing clears the evidence bar for a change. Doing nothing is the recommendation.');
 for(const it of active){const card=cls('div','gkc-action-card',null,act),head=cls('div','gkc-card-title',null,card);cls('span','gkc-index',it.level==='urgent'?'!':it.level==='info'?'i':String(++k),head);const w=el('div',null,head);cls('span','gkc-tag'+(it.level==='info'?'':' gkc-tag-change'),it.tag,w);el('div',null,w).appendChild(el('strong',it.title));if(it.detail)note(card,it.detail);const row=cls('div','gkc-card-actions',null,card);if(it.act){const sale=(tlBook?.sales||[]).find(v=>v.id===it.act.sale);if(sale)action(row,it.act.label,()=>messageBuyer(sale,it.act.kind),'primary');}if(it.tab&&it.tab!=='Today')action(row,'Open '+it.tab,()=>{tab=it.tab;draw();});}
 if(kept.length){const d=disclosure(act,'Checked and unchanged ('+kept.length+')');for(const it of kept)note(d,'['+it.tag+'] '+it.title+(it.detail?' · '+it.detail:''));}
}
function howTo(parent){const d=disclosure(parent,'How to use this desk');for(const t of ['Visit Torn once a day after 18:20 TCT: the desk records each company close by itself (or open the desk if automatic recording is off). Price and advertising evidence needs every weekday.','Today lists what to do, most urgent first. "Keep your current setup" is a real answer, not a missing one.','Tags show the source: Reported is Torn\'s number, Your ledger and Your reports are what you recorded here, Estimate is this desk\'s model.','Record each train sale and payment on the Trains tab. Training you give buyers and staff is logged from company news.','Back up everything from Reports, Backup and exports, before clearing browser data or changing phones. Loading a backup adds to what is there, so it also joins a phone and a PC.','Nothing here acts in Torn. You make every change yourself.'])note(d,t);}
function teamScreen(){const box=section(body,'Staff','WORKFORCE');const a=staffing(model);if(trial){a.moves=[];a.reason="Keep staffing unchanged during the recorded price or advertising trial.";}note(box,a.reason,a.check.ok?'muted':'warning');const basis=scoreBasisText(a);if(basis)note(box,basis,'muted');const wage=e=>number(pick(e,'wage','salary'));table(box,['Employee','Role','Work','Effect.','Wage a day'],a.audit.map(x=>{const w=wage(x.employee),t=number(x.total);return [x.employee.name??x.employee.id,x.role||x.employee.position||'Unknown',(x.torn??'?')+(x.score!==null&&x.torn!==x.score?' / '+x.score:'')+(x.torn!==null&&x.score!==null&&Math.abs(x.torn-x.score)>1?(a.check.basis==='minimum'?' ▲':' ⚠'):''),x.total??'?',Number.isFinite(w)?money(w)+(t>0?' ('+money(w/t)+'/pt)':''):'?'];}));
 note(box,'Work is Torn\'s working-stat score (a second number is this desk\'s model where they differ; ⚠ pauses suggestions, ▲ means Torn scores higher). Wage per effectiveness point is for comparison only: never a reason to weaken someone.'+(Number.isFinite(model.payroll)&&model.revenue>0?' Wages are '+money(model.payroll)+' a day, '+Math.round(model.payroll/model.revenue*100)+'% of daily sales.':''));const al=employeeAlerts(model.employees);if(al.length)table(box,['Employee','Penalty (Torn)','Points'],al.map(x=>[x.name,x.kind,String(x.points)]));if(a.moves.length){table(box,['Employee','Current → suggested','Work points'],a.moves.map(x=>[x.name,x.from+' → '+x.to,x.before+' → '+x.after]));note(box,'This preserves seat counts. The solver maximizes working-stat points, not predicted income. Current-role checks are not a guarantee about other modifiers.');}
 const alt=trial?null:layoutEvidence(model,history,cfg);if(alt){const panel=section(body,'One previously observed layout to review','NOT A GUARANTEE');note(panel,'Comparable reports: '+alt.n0+' on current layout, '+alt.n1+' on alternative. Median matched-weekday difference '+money(alt.delta)+' per day. This is an association, not the value of moving employees.');table(panel,['Employee','From','To','Modeled work gain'],alt.moves.map(x=>[x.name,x.from,x.to,x.after-x.before]));}
 hiringBox(a);
 const d=section(body,'Train after covering buyers','TRAINING');const cap=tlCapacity(tlBook,model.trains,observedAt);if(!cap||!a.check.ok){note(d,'No train allocation: a verified roster, matching scores and a loaded train ledger are required.');return;}
 if(trial){note(d,'Training changes working stats and could spoil the running trial. Wait until it closes.');return;}
 const tr=trainingPlan({...model,trains:cap.free},a);note(d,'Bank now '+cap.now+' · owed to buyers '+cap.owed+' · free for staff '+cap.free+'. Buyers are covered first.');
 note(d,TRAIN_GAIN.measured?'Uses your measured +'+TRAIN_GAIN.primary+' main / +'+TRAIN_GAIN.secondary+' second stat per train (median of '+TRAIN_GAIN.measured+' logged trainings, Torn\'s daily working gains subtracted). (Measured)':'Uses +'+TRAIN_GAIN.primary+' to the position\'s main stat and +'+TRAIN_GAIN.secondary+' to its second stat per train (Torn wiki). Logging staff training with the employee picked lets the desk confirm it from your own stats.');
 const unit=tlUnitValue(tlBook);if(unit!==null&&cap.free>0)note(d,'Your recent train sales average '+money(unit)+' per train. Training staff with '+cap.free+' free train(s) gives up about '+money(unit*cap.free)+' in possible sales.');
 if(tr.allocations.length)table(d,['Employee','Role','Trains','Modelled work pts'],tr.allocations.map(x=>[x.name,x.role,x.units,'+'+x.gain]));else note(d,'No modelled work-point gain within the free trains. Do not spend trains just to follow a recommendation.');
 if(tr.excluded.length){const x=disclosure(d,'Not modelled ('+tr.excluded.length+')');table(x,['Employee','Reason'],tr.excluded.map(v=>[v.name,v.reason]));}}
function forecastBox(parent){const w=cls('div','gkc-forecast',null,parent);el('h4','Price forecast (Estimate)',w);const f=priceForecast(model,history,cfg,Date.now(),news?.reports),rec=forecastRecord(forecast);
 if(!f.cust){note(w,'Starts once the desk has read a few closes ('+f.closes+' so far).');return;}
 note(w,'Next close, '+profitLabel(nextCloseDay())+': about '+Math.round(f.cust.customers).toLocaleString()+' customers (likely '+f.cust.lo.toLocaleString()+' to '+f.cust.hi.toLocaleString()+')'+(f.cust.weekday?', adjusted for the weekday':'')+'.');
 const metricName=cfg.mode==='Profit'?'Gross profit':'Sales';
 table(w,['Item','Units','Price','Best price',metricName+' gain a day'],f.rows.map(r=>Number.isFinite(r.units)?[r.name,Math.round(r.units).toLocaleString(),money(r.price),r.best.price!==r.price?money(r.best.price):'Current',r.best.price!==r.price?'+'+money(r.best.value-r.value):'—']:[r.name,'—',money(r.price),r.why,'—']));
 note(w,'Track record: '+(rec.n?'typical miss '+Math.round(rec.miss*1000)/10+'% over '+rec.n+' close(s)':'no closes scored yet')+'. '+(rec.proven?'Proven, so it may suggest one small price test at a time.':'Shown for comparison until '+FORECAST_PROVEN.closes+' closes land within '+FORECAST_PROVEN.miss*100+'%.')+' Price effects come only from prices you have charged.');}
function stockScreen(){const box=section(body,'Stock and prices','SUPPLY');const plan=planOrder(model,cfg),h=stockHealth(model,cfg);
 if(plan.none||!model.stock.length){note(box,plan.none?'This industry sells services and has no stock to order.':'Torn returned no stock lines.');return;}
 if(model.ledgerStatus==='Unverified')note(box,'Daily product sales could not be verified against Torn\'s daily income, so the order and price advice are paused.','warning');
 const advice=decisions(model,history,cfg,trial),orders=new Map((plan.rows||[]).map(x=>[x.name,x.order])),cover=new Map(h.rows.map(r=>[r.name,r])),n=v=>Number.isFinite(v)?Math.round(v).toLocaleString():'?';
 table(box,['Item','Stock (days)','Sold a day','Price','Order'],model.stock.map((x,i)=>{const d=cover.get(x.name),t=advice[i]?.target;
  return [x.name,n(x.stock)+(x.ordered>0?' +'+n(x.ordered)+' coming':'')+(d?' ('+dayCount(d.days)+(d.over?', too much':'')+')':''),n(x.demand),money(x.price)+(Number.isFinite(t)&&t!==x.price?' → '+money(t):''),!own(P,x.name)?'—':!(P[x.name][0]>0)?'Made here':orders.get(x.name)>0?n(orders.get(x.name)):'—'];}));
 for(const p of advice.filter(x=>x.kind==='Best observed'||x.kind==='Review margin'))note(box,p.name+': '+p.reason);
 const allow=cfg.pricingEducation?0.10:0;for(const x of model.stock)if(Number.isFinite(x.rrp)&&x.rrp>0&&Number.isFinite(x.price)&&x.price>x.rrp*(1+allow)*1.005)note(box,x.name+' is '+Math.round((x.price/x.rrp-1)*100)+'% above its retail price ('+money(x.rrp)+'). Guides report customers fall above it'+(allow?' (plus your 10% from Pricing Strategy)':' unless you have Pricing Strategy (BUS2700, +10%) or Product Management (BUS2900, +5%)')+'.');
 if(Number.isFinite(plan.storage)){const held=storageBasis(model).held;note(box,plan.storageMeaning==='free'?'Free storage: '+n(plan.storage)+'.':'Storage: '+n(held)+' of '+n(plan.storage)+' used ('+Math.round(held/plan.storage*100)+'%), counting stock on its way.'+(h.tied>0?' About '+money(h.tied)+' is in stock beyond '+h.keep+' days of sales.':''));}
 if(plan.error)note(box,plan.error);else if(plan.total>0){note(box,'Order total '+money(plan.total)+'. Keeps '+money(plan.reserve)+' for wages and advertising'+(plan.limited?'; cut down to fit your '+plan.limitedBy:'')+'.');action(box,'Copy order list',()=>copyText(plan.rows.filter(x=>x.order>0).map(x=>x.name+': '+x.order).join('\n')));}else note(box,'No order needed: stock covers '+cfg.days+' days.');
 forecastBox(box);}
function starInputs(){return {rating:number(model?.rating),weekly:number(model?.c?.weekly_income),bench,weeks:salesWeeks(news?.reports,profit)};}
// Weekly sales and customers at each star for your company type, read live from Torn (median of the
// other companies of your type at that star; five or more needed).
function starLadder(parent,rating){if(!bench)return;const rows=bench.flatMap((r,i)=>r.n>=5?[[(i===rating?'▶ ':'')+i,r.n.toLocaleString(),money(r.median),r.customers!=null?Math.round(r.customers).toLocaleString():'—']]:[]);
 if(rows.length)table(parent,['Stars','Companies','Typical weekly sales','Weekly customers'],rows);}
function starBox(box){const w=cls('div','gkc-star',null,box);el('h4','Next star',w);const st=starEstimate(starInputs());
 if(Number.isFinite(st.days))metric(cls('div','gkc-metrics',null,w),'Days to next star (estimate)',String(st.days));note(w,st.text);starLadder(w,number(model.rating));
 if(!bench)action(w,'Load same-type companies',peers).disabled=busy;
 note(w,'Stars are reviewed every Sunday at about 18:00 TCT, one star at a time, against companies of your type. Torn does not publish the rule, and a lifetime-sales requirement is widely reported, so this is an estimate.'+(benchAt?' Companies read '+ageLabel(benchAt)+'; refreshed weekly.':''));}
function profitBox(box,inc){const w=cls('div','gkc-profit',null,box);el('h4','Profit tracker',w);
 const v=profitView(profit,profitKind,inc?inc.byDay:null),row=r=>profitCells(r);
 const bar=el('div',null,w);for(const [k,label] of [['week','Week · by day'],['month','Month · by week'],['year','Year · by month']]){const b=action(bar,label,()=>{profitKind=k;storeSet(PROFIT_KIND,k);draw();},profitKind===k?'primary':'secondary');b.setAttribute('aria-pressed',String(profitKind===k));}
 if(!profit){note(w,'No profit records yet. They start with the next close the desk reads (around 18:00 TCT).');return;}
 table(w,[{week:'Close (TCT)',month:'Week',year:'Month'}[profitKind]||'Period','Sales','Gross profit','Net','Train $ received','Net + trains'],[...v.rows.map(row),row(v.total),row(v.before)]);
 if(v.earlier.length){const d=disclosure(w,'Earlier years (totals)');table(d,['Year','Sales','Gross profit','Net','Train $ received','Net + trains'],v.earlier.map(row));}
 note(w,'Gross profit is sales minus the cost of the stock sold; net also takes off wages and advertising. Days before the desk was installed come from Torn\'s daily reports and show sales only.');
 action(w,'Export this view (CSV)',()=>downloadText(['Period,Sales,Gross profit,Net,Train received,Net plus trains',...[...v.rows,v.total,v.before,...v.earlier].map(r=>{const b=r.b,ok=b&&b.n;return [r.label+(r.note?' ('+r.note+')':''),ok?b.sales:'',ok&&b.gN===b.n?b.gross:'',ok&&b.nN===b.n?b.net:'',r.train??'',ok&&b.nN===b.n?b.net+(r.train||0):''].map(x=>/[",]/.test(String(x))?'"'+String(x).replace(/"/g,'""')+'"':x).join(',');})].join('\r\n'),'gk-company-'+companyId+'-profit-'+profitKind+'.csv','text/csv'));}
function reports(){const box=section(body,'Operating picture','REPORTS');const ads=advertisingAdvice(model,history,cfg,pricingAdvice(model,history,cfg,trial),trial,Date.now(),trialLog);const inc=tlBook?tlIncome(tlBook):null;
 table(box,['Today','Amount'],[['Sales',money(model.revenue)],['Stock cost of what sold',money(model.cost)],['Gross profit',Number.isFinite(model.revenue)&&Number.isFinite(model.cost)?money(model.revenue-model.cost):'Unknown'],['Wages',money(model.payroll)],['Advertising',money(model.ad)],['Net',money(model.profit)],
  ...(inc?[['Train payments, last 7 days',money(inc.received)],...(inc.due?[['Unpaid by buyers',money(inc.due)]]:[]),...(inc.owedUnits?[['Trains owed to buyers',inc.owedUnits.toLocaleString()]]:[])]:[]),['Efficiency / environment',(model.efficiency??'?')+' / '+(model.environment??'?')]]);
 note(box,'Torn leaves train sales out of company income, so they do not count toward stars. Advertising: '+ads.reason);
 profitBox(box,inc);starBox(box);newsBox(box);trialsUI(box);backupBox(box,inc);
 const d=disclosure(box,'Planning preferences');const mode=select(d,'Objective',['Growth','Profit'],cfg.mode),days=input(d,'Stock coverage in days',cfg.days),reserve=input(d,'Payroll / ad reserve in days',cfg.reserve),adCap=input(d,'Advertising trial cap (% of daily sales)',cfg.adCapPercent),eduL=el('label',null,d),edu=el('input',null,eduL);edu.type='checkbox';edu.checked=!!cfg.pricingEducation;eduL.appendChild(document.createTextNode(' I completed the Pricing Strategy education course'));note(d,'Only moves the retail reference price shown (+10%, carried over from the Candle Director). It never creates a price recommendation by itself.');const bgL=el('label',null,d),bgC=el('input',null,bgL);bgC.type='checkbox';bgC.checked=bgPref;bgL.appendChild(document.createTextNode(' Record each daily close automatically while Torn is open (about 4 API reads once a day; saves immediately)'));bgC.onchange=()=>{bgPref=bgC.checked;storeSet(BG_STORE,bgC.checked?'1':'0');status.textContent=bgC.checked?'Automatic daily recording is on.':'Automatic daily recording is off. Open the desk once a day instead.';};action(d,'Save preferences',async()=>{const t=session;const x=number(days.value),y=number(reserve.value),z=number(adCap.value);if(!Number.isInteger(x)||x<1||x>14||!Number.isInteger(y)||y<1||y>30||!Number.isInteger(z)||z<1||z>50){status.textContent='Use 1–14 stock days, 1–30 reserve days and a 1–50% advertising cap.';return;}const next=preferences({...cfg,mode:mode.value,days:x,reserve:y,adCapPercent:z,pricingEducation:edu.checked});await records(t,'settings',()=>next);if(session!==t)return;cfg=next;for(const x of model.stock)x.order=Number.isFinite(x.demand)&&x.stock!==null&&x.ordered!==null?Math.max(0,Math.ceil(cfg.days*x.demand-x.stock-x.ordered)):null;draw();status.textContent='Preferences saved for this director and company.';});
 const help=disclosure(box,'Help and company reference');howTo(help);catalogBox(help,category);diagnosticsBox(box);}
// One file for everything (see mergeBook). Loading a backup adds to what is here; nothing is deleted.
async function backupAll(){const t=session;assertDirector(t,companyId);const get=(st,suf='')=>records(t,st,null,suf);
 const data={app:'gkc-backup',v:1,version:VERSION,owner:t.actor,company:companyId,at:Date.now(),book:await tlAccess(companyId),reports:await get('reports')||[],profit:await get('reports',':profit')||null,news:await get('reports',':news')||null,forecast:await get('reports',':forecast')||null,trials:await get('trials')||null,settings:await get('settings')||null};
 if(session!==t)return;downloadText(JSON.stringify(data),'gk-company-'+companyId+'-backup-'+tlDay()+'.json');backupAt=Date.now();storeSet(BACKUP_STORE+companyId,String(backupAt));draw();status.textContent='Backup saved to this device\'s downloads.';}
async function loadBackup(input){const t=session;try{const file=input.files[0];if(!file)return;tlOK(file.size<=20000000,'File too large.');const j=JSON.parse(await file.text());tlOK(j&&j.owner===t.actor,'This backup belongs to another director.');const x=backupParts(j,companyId);
 if(!confirm('Add this backup to the records on this device? Nothing here is deleted.'))return;
 if(x.book){const ib=tlValidate(x.book,companyId);await tlAccess(companyId,b=>{Object.assign(b,mergeBook(b,ib));});await tlLoad(companyId);}
 const okRow=h=>h&&typeof h==='object'&&/^\d{4}-\d{2}-\d{2}$/.test(h.reportDay)&&Array.isArray(h.stock);
 if(Array.isArray(x.reports))history=await records(t,'reports',v=>mergeReports(v||[],x.reports.filter(okRow)));
 if(x.profit&&typeof x.profit==='object')profit=await records(t,'reports',v=>mergeProfit(v,x.profit),':profit');
 if(x.news&&x.news.v===1)news=await records(t,'reports',v=>mergeNews(v,x.news),':news');
 if(x.forecast&&x.forecast.v===1)forecast=await records(t,'reports',v=>mergeForecast(v,x.forecast),':forecast');
 if(x.trials&&Array.isArray(x.trials.log))applyTrial(await records(t,'trials',v=>mergeTrials(v,x.trials)));
 if(session!==t)return;trainMeasure=measureTrainGain(history,tlBook?.uses);applyTrainGain(trainMeasure);draw();status.textContent='Backup added. Nothing on this device was deleted.';}
 catch(e){if(session===t)status.textContent=e instanceof SyntaxError?'That file is not a desk backup.':e.message;}finally{input.value='';}}
function backupBox(parent,inc){const d=disclosure(parent,'Backup and exports');note(d,(backupAt?'Last backup '+ageLabel(backupAt)+'.':'Not backed up from this device yet.')+' Everything the desk records lives only on this device: train debts, closes, profit history, news, forecasts and trials. One file holds it all.');
 action(d,'Back up everything',backupAll,'primary');
 const f=el('input',null,el('label','Load a backup. It adds to what is here, so use it to restore a device or to join a phone and a PC. ',d));f.type='file';f.accept='.json,application/json';f.onchange=()=>loadBackup(f);
 const trainDay=x=>inc?inc.byDay[x]||0:'';action(d,'Export recorded closes (CSV)',()=>downloadText('Close TCT,Stars,Customers,Sales,Est Net,Train Received\r\n'+history.map(r=>[r.reportDay,r.rating,r.customers,r.revenue,r.profit,trainDay(r.reportDay)].map(v=>v??'').join(',')).join('\r\n'),'gk-company-'+companyId+'-closes.csv','text/csv'));}
// Evidence checks on two assumptions. Counts and percentages only (safe for Diagnostics).
function bankCapCheck(m){const t=number(m?.trains);if(t===null)return {read:false};return {read:true,bank:t,exceeded:t>TL_BANK_CAP};}
function storageBasis(m){const held=(m?.stock||[]).reduce((a,x)=>a+(Number.isFinite(x.stock)?x.stock:0)+(Number.isFinite(x.ordered)?x.ordered:0),0),st=Number.isFinite(m?.storage)&&m.storage>0?m.storage:null;
 if(st===null)return {basis:'unknown',held,share:null};return {basis:held>st?'free':'capacity',held,share:held/st};}
// Hiring help: scores each active applicant (Torn API v2 company/applications, which includes their
// manual labor, intelligence and endurance) in every comparable position, using the same basis as
// the Team tab, and compares the best fit with your weakest current employee in that position.
function hiringAdvice(list,m,staff){const c=staff?.check||{},hired=number(m?.c?.employees_hired)??(m?.employees||[]).length,cap=number(m?.cap??m?.c?.employees_capacity),open=cap===null?null:Math.max(0,cap-hired),cur={};
 for(const a of staff?.audit||[])if(a.role&&R[a.role]){const v=a.torn??a.score;if(v!==null&&(!cur[a.role]||v<cur[a.role].points))cur[a.role]={name:String(a.employee.name||a.employee.id),points:v};}
 const rows=[];for(const x of Array.isArray(list)?list:[]){if(!x||typeof x!=='object'||(x.status&&x.status!=='active'))continue;const p=x.player||{},st=p.stats||{},e={working_stats:{manual_labor:number(st.manual_labor),intelligence:number(st.intelligence),endurance:number(st.endurance)}};
  let best=null;for(const role of Object.keys(R)){const v=roleStatScore(e,role,c.factor||1,c.mode||'floor-each');if(v!==null&&(!best||v>best.points))best={role,points:v};}
  const weakest=best?cur[best.role]||null:null;rows.push({id:idOf(p.id),name:String(p.name||p.id||'?'),level:number(p.level),best,weakest,margin:best&&weakest?best.points-weakest.points:null,expires:number(x.expires_at)});}
 rows.sort((a,b)=>(b.best?.points??-1)-(a.best?.points??-1));
 for(const [i,r] of rows.entries()){const seat=open>0&&i<open,vs=r.weakest?r.weakest.name+', '+r.weakest.points:'';
  r.verdict=!r.best?'Stats not readable':r.margin===null?(seat?'Could fill an open seat; no current '+r.best.role+' to compare':'No current '+r.best.role+' to compare'):r.margin>2?(seat?'Could fill an open seat; ':'')+'beats your weakest '+r.best.role+' ('+vs+') by '+r.margin:seat?'Could fill an open seat, but '+(r.margin<0?-r.margin+' points below':'level with')+' your weakest '+r.best.role+' ('+vs+')':'Not better than your current '+r.best.role+'s';
  r.verdict=r.verdict.charAt(0).toUpperCase()+r.verdict.slice(1);}
 return {open,rows,basis:c.basis||'formula',ok:!!c.ok};}
// Plain-language account of which working-stat basis the Team tab is using and why.
function scoreBasisText(a){const c=a?.check||{},n=(a?.audit||[]).length;
 if(c.basis==='bus2110')return 'Torn\'s numbers match the Torn wiki formula with the director\'s BUS2110 education bonus (employee working stats ×1.2) for all '+n+' employees, so suggestions use it. (Torn wiki)';
 if(c.basis==='fitted')return 'Model fitted to Torn: stats ×'+c.factor+', '+SCORE_MODES[c.mode]+'. This reproduces Torn\'s working-stat score within 1 point for all '+n+' employees, so suggestions use it. Torn does not publish its formula; the fit is re-checked at every refresh. (Estimate)';
 if(c.basis==='minimum')return 'Torn scores every employee '+(c.minGap===c.maxGap?c.maxGap:Math.max(0,c.minGap)+' to '+c.maxGap)+' point(s) above this desk\'s formula, and no single adjustment explains it. The formula is treated as a minimum: a move is shown only if its minimum beats the employee\'s current Torn score by more than 2 points. (Estimate)';
 return '';}
// Sales check detail for Diagnostics: counts and a ratio only, never money.
function salesCheckDetail(list,revenue,at){const raw=(list||[]).map(x=>({name:String(x.name||x.id||''),q:pick(x,'sold_amount','sold','daily_sold'),w:pick(x,'sold_worth'),p:pick(x,'price','sale_price')})),total=raw.reduce((a,x)=>a+(x.w??0),0);
 return {settled:reportWindow(at).settled,lines:raw.length,inCatalogue:raw.filter(x=>own(P,x.name)).length,consistent:raw.filter(x=>x.q!==null&&x.w!==null&&x.p!==null&&x.q*x.p===x.w).length,revenueRead:Number.isFinite(revenue),ratio:Number.isFinite(revenue)&&revenue>0?total/revenue:null};}
function salesCheckLine(d){if(!d)return 'Sales check: not run';return 'Sales check: read '+(d.settled?'outside':'INSIDE')+' the 17:45–18:20 TCT close window · lines in catalogue '+d.inCatalogue+'/'+d.lines+' · sold value = units × price on '+d.consistent+'/'+d.lines+' · daily income '+(d.revenueRead?'read':'NOT read')+(d.ratio===null?'':' · product sales = '+(d.ratio*100).toFixed(1)+'% of daily income');}
function workGapLine(a){const by={};for(const x of a?.audit||[])if(x.torn!==null&&x.base!==null&&x.role){(by[x.role]=by[x.role]||[]).push(x.torn-x.base);}
 const parts=Object.entries(by).map(([r,g])=>r+' '+g.sort((p,q)=>p-q).map(d=>(d>0?'+':'')+d).join(' '));return 'Working-stat gap (Torn − plain wiki formula, no bonus) by position: '+(parts.length?parts.join(' · '):'none to compare');}
function workBasisLine(a){const c=a?.check||{};return 'Working-stat basis: '+(c.basis==='bus2110'?'wiki formula with BUS2110 ×1.2'+(c.sub?', daily gain removed':'')+' · matches '+c.fit.n+'/'+c.fit.n:c.basis==='formula'&&c.fit?'wiki formula'+(c.sub?', daily gain removed':'')+' · matches '+c.fit.n+'/'+c.fit.n:c.basis==='fitted'?'fitted · stats ×'+c.factor+', '+SCORE_MODES[c.mode]+(c.sub?', daily gain removed':'')+' · matches '+c.fit.n+'/'+c.fit.n:c.basis==='minimum'?'formula as minimum (Torn '+(c.minGap>0?'+':'')+c.minGap+' to +'+c.maxGap+' above)':c.ok?'formula matches Torn':'paused');}
// Diagnostics list which Torn fields arrived. Field names, counts and checks only:
// no names, IDs, money, stats or ledger entries, so it is safe to paste in faction chat.
// (Gaps are listed by position, and the sales check as a percentage.)
function newsDiag(n){if(!n)return 'not read yet (read automatically a few seconds after the desk opens)';if(n.err&&!n.at)return n.err;
 const seen=NEWS_CATS.map(c=>c+' '+(n.seen?.[c]?.n?'read':'none')).join(', ');return 'read '+ageLabel(n.at)+' · '+seen+(n.earliest?' · daily reports back to '+n.earliest:'')+(n.err?' · last attempt: '+n.err:'');}
function diagnosticLines(m,info={}){const has=(o,k)=>{const v=k.split('.').reduce((a,p)=>a==null?a:a[p],o);return v!==undefined&&v!==null;},check=(label,o,keys)=>{const miss=keys.filter(k=>!has(o,k));return label+': '+(o?keys.length-miss.length+'/'+keys.length+' present'+(miss.length?' · missing '+miss.join(', '):''):'not returned');};
 const st=info.staff||{check:{}};return ['GK Company Desk '+VERSION,'Company type '+TYPE+' ('+category.name+') · catalogue '+(catalogOK?'loaded':'NOT loaded')+' · positions '+Object.keys(category.abilities).length+' (comparable '+Object.keys(R).length+') · products '+Object.keys(P).length,
  'Roster: '+(m.employees||[]).length+' listed (director excluded) · Torn reports '+(m.c?.employees_hired??'?')+' hired','Daily sales basis: '+m.ledgerStatus,salesCheckLine(m.salesCheck),'Staffing check: '+(st.check.ok?'passed':'paused · '+(st.issues?.length||0)+' employee issue(s)'),workBasisLine(st),workGapLine(st),(info.closes?'Closes in the last 7 days: saved '+info.closes.saved+' · usable as price evidence '+info.closes.usable+(info.closes.changed||info.closes.unreconciled||info.closes.other?' · set aside: '+[info.closes.changed&&info.closes.changed+' set aside by an older version (settings changed between two openings)',info.closes.unreconciled&&info.closes.unreconciled+' sales not reconciled',info.closes.other&&info.closes.other+' other'].filter(Boolean).join(', '):''):'Closes recorded in the last 7 days: '+(info.recorded??'?')),
  check('Company',m.c,['rating','director','employees_hired','employees_capacity','daily_income','weekly_income','daily_customers']),
  check('Detailed',m.d,['company_funds','trains_available','advertising_budget','efficiency','environment','popularity','upgrades']),
  check('Employee',(m.employees||[])[0],['position','wage','days_in_company','manual_labor','intelligence','endurance','effectiveness.working_stats','effectiveness.total','effectiveness.addiction','effectiveness.inactivity']),
  check('Stock line',m.rawStock,['in_stock','on_order','price','cost','rrp','sold_amount','sold_worth']),
  'Storage figure: '+(Number.isFinite(m.storage)?'read · stock held is '+Math.round(storageBasis(m).share*100)+'% of it'+(storageBasis(m).basis==='free'?' (so it is free space, not capacity)':''):'not read')+' · train bank: '+(bankCapCheck(m).read?bankCapCheck(m).bank+(bankCapCheck(m).exceeded?' (ABOVE the assumed 20 cap)':' (assumed cap 20)'):'not read'),
  'Per-train gain: '+(TRAIN_GAIN.measured?'measured +'+TRAIN_GAIN.primary+'/+'+TRAIN_GAIN.secondary+' from '+TRAIN_GAIN.measured+' logs':'wiki +'+TRAIN_ASSUMED.primary+'/+'+TRAIN_ASSUMED.secondary+(info.trainSamples?' · '+info.trainSamples+' measurement(s) so far':'')),'Company news: '+newsDiag(info.news)];}
function diagnosticsBox(parent){const d=disclosure(parent,'Diagnostics (safe to share)');const lines=diagnosticLines(model,{staff:staffing(model),recorded:recordedThisWeek(),closes:closesSummary(history),trainSamples:trainMeasure?.n||0,news});for(const l of lines)note(d,l);note(d,'Field names, counts, gaps by position and percentages only. No names, IDs, money or ledger entries.');action(d,'Copy diagnostics',()=>copyText(lines.join('\n')));}
function downloadText(text,name,type='application/json'){assertDirector(session,companyId);const url=URL.createObjectURL(new Blob([text],{type})),a=el('a',null,document.body);a.href=url;a.download=name;a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);}
// Message buyer: Torn's API cannot send mail, and a script must not send it for you. This copies the
// status message, keeps it in this tab for up to 10 minutes, and opens Torn's compose page addressed to
// the buyer's Torn ID. The page part of this script fills in the subject and text; you tap Send.
async function messageBuyer(s,kind='status'){const renew=kind==='renew'&&['week','month'].includes(s.term),text=renew?tlRenewMessage(s):tlBuyerMessage(s),to=idOf(s.player);await copyText(text);
 try{sessionStorage.setItem(MAIL_KEY,JSON.stringify({to:to||null,name:s.buyer,subject:renew?'Train deal renewal':'Train sale update',body:text,at:Date.now()}));}catch{status.textContent='Message copied. Open Torn messages and paste it.';return;}
 location.assign('https://www.torn.com/messages.php#/p=compose'+(to?'&XID='+to:''));}
async function copyText(text){try{await navigator.clipboard.writeText(text);status.textContent='Copied.';}catch{const f=el('textarea',null,body);f.readOnly=true;f.value=text;f.focus();f.select();status.textContent='Select and copy the text.';}}
function closeDesk(){clearSession();if(root?.isConnected){root.replaceChildren();root.remove();}root=null;body=null;status=null;showLauncher();}
function open(){if(root?.isConnected){root.focus();return;}injectCss();root=el('section',null,document.body);root.id='gk-company-desk';root.setAttribute('role','dialog');root.setAttribute('aria-label','Grassy Knoll Company Desk');root.tabIndex=-1;
 const head=cls('header','gkc-header',null,root),brand=cls('div','gkc-brand',null,head);cls('span','gkc-emblem','GK',brand);const mark=el('div',null,brand);cls('span','gkc-eyebrow','GRASSY KNOLL  /  DIRECTOR TOOLS',mark);cls('strong','gkc-wordmark','Company Desk',mark);const x=action(head,'×',closeDesk,'icon');x.setAttribute('aria-label','Close Company Desk');x.title='Close';
 const bar=cls('div','gkc-toolbar',null,root);viewHeading=cls('strong','gkc-freshness','',bar);refreshButton=action(bar,'Refresh',()=>connect(key,{keepTab:tab}),'primary');try{const reportBtn=ensureCompanyBugReporter().makeButton();reportBtn.className='gkc-report-bug';bar.appendChild(reportBtn);}catch(_){}body=cls('main','gkc-body',null,root);status=cls('p','gkc-status','Official API only · no automatic game actions.',root);status.id='gk-company-status';status.setAttribute('role','status');nav=cls('nav','gkc-nav',null,root);for(const t of sections)action(nav,t,async()=>{if(session?.expires<=Date.now()){if(validKey(renewKey())){tab=t;renew();}else lock('Session expired.');return;}tab=t;tlDraftSale=false;draw();if(isDirector()&&['Today','Team','Trains'].includes(t)){const token=session,rev=tlBook?.rev;await tlLoad(companyId);if(token===session&&tab===t&&rev!==tlBook?.rev&&!tlDraftSale)draw();}},'tab');action(bar,'Forget key',()=>{key='';storeKey(null);storeSet(AUTO_STORE,'0');lock('Signed out. Your key was removed from this device.');});root.addEventListener('keydown',e=>{if(e.key==='Escape')closeDesk();});hideLauncher();draw();root.focus();if(!session)autoConnect();}

return {open,background,bugSecrets:function(){return [key,savedKey,PDA_KEY];},bugKeyConfigured:function(){return !!renewKey();},bugState:function(){return {desk_open:!!root,tab:tab,director:!!isDirector(),busy:!!busy,history_count:Array.isArray(history)?history.length:0,observed_at:observedAt||0};},bugPlayer:function(){if(!session)return '';const name=String(session.name||'').trim();const id=session.actor?String(session.actor):'';if(name&&id)return name+' ['+id+']';return name||id;},guard:function(){if(session&&session.expires<=Date.now()){if(validKey(renewKey())){renew();return false;}lock("Session expired. Verify again.");return false;}return true;},test:{tlMatchNews,stockHealth,tlChase,tlRenewMessage,mergeBook,mergeReports,mergeProfit,mergeNews,mergeForecast,mergeTrials,backupParts,weekdayFactors,salesWeeks,weeklyGrowth,priceForecast,priceResponse,customerForecast,forecastState,forecastRecord,forecastProposal,nextCloseDay,parseNews,newsMerge,profitAddReports,tlImportTraining,newsText,starEstimate,nextSunday,profitWeeks,profitUpdate,profitFold,profitView,profitCells,profitDay,weekStart,closesSummary,tlIncome,hiringAdvice,measureTrainGain,applyTrainGain,TRAIN_GAIN,bankCapCheck,storageBasis,tlBuyerMessage,fitScores,scoreBasisText,salesCheckDetail,salesCheckLine,workGapLine,workBasisLine,apiErrorText,TERMS,tlUnitValue,diagnosticLines,todayPlan,employeeAlerts,tlOwedList,tlGeneration,triedValues,trainedStats,number,identity,loadCatalog,assign,staffing,roleStatScore,trainingPlan,statComponent,planOrder,normalize,tlEmpty,tlAmount,tlPeriod,tlValidate,tlTotals,tlSummary,tlCapacity,tlGain,tlCsv,pricingAdvice,snapshotCohorts,reportWindow,makeObservation,decisions,captureMix,layoutEvidence,appendReport,inspectTest,firstFullReportDay,shopEvidence,reconcileLedger,completeProducts,profileFor,selectTier}};
}  function el(tag, attrs, children) {
    var n = document.createElement(tag);
    Object.entries(attrs || {}).forEach(function(entry) { if(entry[0]==='text')n.textContent=entry[1];else n.setAttribute(entry[0],entry[1]); });
    (children || []).forEach(function(c){n.appendChild(typeof c==='string'?document.createTextNode(c):c);});
    return n;
  }
  // Only non-sensitive button coordinates are stored here; keys remain in the advisor.
  var position = null, suppressClickUntil = 0, layoutFrame = 0;
  var positionKey = 'gk-desk:launcher-position-v1';
  function validPosition(value) {
    return value && Number.isFinite(value.x) && Number.isFinite(value.y) && value.x>=0 && value.x<=1 && value.y>=0 && value.y<=1;
  }
  function readPosition() {
    
    try {
      var value = typeof GM_getValue==='function' ? GM_getValue(positionKey,null) : null;
      if(validPosition(value))return value;
      value=JSON.parse(window.localStorage.getItem(positionKey)||'null');
      if(validPosition(value))return value;
    }catch(_){}
    return null;
  }
  function savePosition(value) {
    position=value;
    
    try{if(typeof GM_setValue==='function'){var result=GM_setValue(positionKey,value);if(result&&typeof result.catch==='function')result.catch(function(){});}}catch(_){}
    try{window.localStorage.setItem(positionKey,JSON.stringify(value));}catch(_){}
  }
  function bounds() {
    var v=window.visualViewport;
    return {x:v?v.offsetLeft:0,y:v?v.offsetTop:0,w:v?v.width:window.innerWidth,h:v?v.height:window.innerHeight};
  }
  function placeButton(b,x,y) {
    var v=bounds(),r=b.getBoundingClientRect(),maxX=Math.max(v.x+8,v.x+v.w-r.width-8),maxY=Math.max(v.y+8,v.y+v.h-r.height-8);
    x=Math.max(v.x+8,Math.min(x,maxX));y=Math.max(v.y+8,Math.min(y,maxY));
    b.style.setProperty('left',x+'px','important');b.style.setProperty('top',y+'px','important');
    b.style.setProperty('right','auto','important');b.style.setProperty('bottom','auto','important');b.style.setProperty('transform','none','important');
  }
  function layoutLauncher() {
    var b=document.getElementById('gk-company-launch');if(!b||b.style.display==='none')return;
    var v=bounds(),r=b.getBoundingClientRect(),saved=validPosition(position)?position:{x:0.5,y:0.5};
    placeButton(b,v.x+saved.x*Math.max(0,v.w-r.width),v.y+saved.y*Math.max(0,v.h-r.height));
  }
  function queueLayout() {
    if(layoutFrame)return;layoutFrame=requestAnimationFrame(function(){layoutFrame=0;layoutLauncher();});
  }
  function hideLauncher(){var b=document.getElementById('gk-company-launch');if(b)b.style.setProperty('display','none','important');}
  function showLauncher(){ensureButton();var b=document.getElementById('gk-company-launch');if(b){b.style.setProperty('display','block','important');layoutLauncher();}}
  function openDirector() {
    try { if(!advisor)advisor=makeAdvisor();advisor.open(); }
    catch(error) {
      var partial=document.getElementById('gk-company-desk');if(partial)partial.remove();
      advisor=null;showLauncher();reportControlError(error);
    }
  }
  function wireDrag(button) {
    var drag=null;
    function begin(id,x,y){if(drag)return;var r=button.getBoundingClientRect();drag={id:id,x:x,y:y,left:r.left,top:r.top,moved:false};}
    function move(id,x,y,event){
      if(!drag||drag.id!==id)return;
      var dx=x-drag.x,dy=y-drag.y;
      if(!drag.moved&&Math.hypot(dx,dy)<8)return;
      drag.moved=true;if(event.cancelable)event.preventDefault();event.stopPropagation();
      button.style.setProperty('cursor','grabbing','important');placeButton(button,drag.left+dx,drag.top+dy);
    }
    function end(id,event){
      if(!drag||drag.id!==id)return;
      var tapped=!drag.moved;
      if(drag.moved){
        var v=bounds(),r=button.getBoundingClientRect();
        savePosition({x:Math.max(0,Math.min(1,(r.left-v.x)/Math.max(1,v.w-r.width))),y:Math.max(0,Math.min(1,(r.top-v.y)/Math.max(1,v.h-r.height)))});
        suppressClickUntil=Date.now()+500;
        if(event&&event.cancelable)event.preventDefault();
      }
      drag=null;button.style.setProperty('cursor','grab','important');
      // Some WebViews omit the compatibility click after a drag. Activate a real
      // touch tap on release and consume its later click, never on cancel/drag.
      if(tapped&&event&&(event.type==='touchend'||(event.type==='pointerup'&&event.pointerType!=='mouse'))){
        suppressClickUntil=Date.now()+600;
        if(event.cancelable)event.preventDefault();event.stopPropagation();openDirector();
      }
    }
    if(typeof window.PointerEvent==='function'){
      button.addEventListener('pointerdown',function(e){if(e.isPrimary===false||e.button!==0)return;begin(e.pointerId,e.clientX,e.clientY);try{button.setPointerCapture(e.pointerId);}catch(_){};});
      button.addEventListener('pointermove',function(e){move(e.pointerId,e.clientX,e.clientY,e);});
      button.addEventListener('pointerup',function(e){end(e.pointerId,e);});
      button.addEventListener('pointercancel',function(e){end(e.pointerId,e);});
      button.addEventListener('lostpointercapture',function(e){end(e.pointerId,e);});
    }else{
      button.addEventListener('touchstart',function(e){var t=e.changedTouches[0];if(t)begin(t.identifier,t.clientX,t.clientY);},{passive:true});
      button.addEventListener('touchmove',function(e){Array.from(e.changedTouches).forEach(function(t){move(t.identifier,t.clientX,t.clientY,e);});},{passive:false});
      ['touchend','touchcancel'].forEach(function(name){button.addEventListener(name,function(e){Array.from(e.changedTouches).forEach(function(t){end(t.identifier,e);});},{passive:false});});
      button.addEventListener('mousedown',function(e){if(e.button===0)begin('mouse',e.clientX,e.clientY);});
      document.addEventListener('mousemove',function(e){move('mouse',e.clientX,e.clientY,e);});
      document.addEventListener('mouseup',function(e){end('mouse',e);});
    }
    wireControl(button,function(){if(Date.now()<suppressClickUntil)return;openDirector();});
  }
  function ensureButton() {
    if(!document.body||document.getElementById('gk-company-launch'))return;
    var b=el('button',{id:'gk-company-launch',type:'button',title:'Tap to open; drag to move. GK Company Desk v4.7.3','aria-label':'Open Company Desk. Drag to reposition.',text:'GK Co.'});
    b.style.cssText='position:fixed!important;left:50%!important;top:50%!important;right:auto!important;bottom:auto!important;transform:translate(-50%,-50%)!important;z-index:2147483645!important;display:block!important;visibility:visible!important;opacity:1!important;pointer-events:auto!important;touch-action:none!important;user-select:none!important;-webkit-user-select:none!important;-webkit-touch-callout:none!important;cursor:grab!important;background:#102b2b!important;color:#eef8f4!important;padding:11px 16px!important;min-height:44px!important;max-width:90vw!important;box-sizing:border-box!important;border:1px solid #4c8a5a!important;border-radius:8px!important;font:600 14px Arial,sans-serif!important;';
    wireDrag(b);document.body.appendChild(b);
    if(position===null)position=readPosition();
    if(document.getElementById('gk-company-desk'))hideLauncher();else layoutLauncher();
  }
  // Fills Torn's compose page with a message the desk prepared (Message buyer). It never presses Send.
  var mailBusy=false;
  function mailBanner(text){var n=document.getElementById('gk-company-mail');if(!n){n=document.createElement('div');n.id='gk-company-mail';n.setAttribute('role','status');n.style.cssText='position:fixed!important;left:8px!important;right:8px!important;bottom:8px!important;z-index:2147483646!important;padding:10px 12px!important;border-radius:8px!important;background:#1f4d2b!important;color:#fff!important;font:14px/1.35 Arial,sans-serif!important;box-shadow:0 2px 8px rgba(0,0,0,.4)!important;';n.onclick=function(){n.remove();};document.body.appendChild(n);}n.textContent=text+' (Tap to close.)';setTimeout(function(){if(n.isConnected)n.remove();},30000);}
  function fillMail(){if(mailBusy||location.pathname!=='/messages.php'||!/p=compose/.test(location.hash))return;try{if(bugReportCore.isBugMailCompose(location.href)){ensureCompanyBugReporter().prefillMail();return;}}catch(_){}var job=null;try{job=JSON.parse(sessionStorage.getItem(MAIL_KEY)||'null');}catch(_){job=null;}
    if(!job||typeof job.body!=='string'||!(Date.now()-job.at<600000)){return;}mailBusy=true;var tries=0;
    (function poll(){var ed=document.querySelector('.editor-content[contenteditable="true"]')||document.querySelector('form textarea'),sub=document.querySelector('input[name="subject"]');
      if(!ed){if(++tries<40){setTimeout(poll,500);return;}mailBusy=false;try{sessionStorage.removeItem(MAIL_KEY);}catch(_){}mailBanner('GK Company Desk could not find the message box. The message is on your clipboard: paste it, check it, then tap Send.');return;}
      try{sessionStorage.removeItem(MAIL_KEY);}catch(_){}
      var who=document.querySelector('#ac-search-0');if(who&&!who.value&&job.to&&typeof job.name==='string'){who.value=job.name+' ['+job.to+']';}
      if(sub&&!sub.value){sub.value=String(job.subject||'');}
      if(ed.tagName==='TEXTAREA'){ed.value=job.body;}else{var p=document.createElement('p');p.textContent=job.body;ed.replaceChildren(p);}
      mailBusy=false;mailBanner('GK Company Desk filled in this message'+(job.to?'':' (pick the buyer as recipient)')+'. Check it, then tap Send yourself. If the text box looks empty, paste: the message is on your clipboard.');})();}
  function ensureCompanyReportButton(){if(!document.body||document.getElementById('gk-company-report'))return;try{var b=ensureCompanyBugReporter().makeButton();b.id='gk-company-report';b.style.cssText='position:fixed!important;left:8px!important;bottom:8px!important;z-index:2147483644!important;min-height:44px!important;padding:8px 12px!important;border-radius:8px!important;border:1px solid #4c8a5a!important;background:#102b2b!important;color:#eef8f4!important;font:600 13px Arial,sans-serif!important;';document.body.appendChild(b);}catch(_){}}
  function start(){try{ensureCompanyBugReporter();}catch(_){}fillMail();ensureButton();ensureCompanyReportButton();if(!advisor){try{advisor=makeAdvisor();}catch(_){advisor=null;}}if(advisor){advisor.guard();Promise.resolve(advisor.background()).catch(function(){});}}
  if(typeof document==='undefined'){if(typeof module!=='undefined'&&module.exports)module.exports=Object.assign(makeAdvisor().test, bugReportCore);return;}
  try{rememberTabState(window.__tornpda&&window.__tornpda.tab&&window.__tornpda.tab.state);}catch(_){}
  window.addEventListener('tornpda:tabState',function(e){rememberTabState(e.detail);});
  if(document.body)start();else document.addEventListener('DOMContentLoaded',start,{once:true});
  window.addEventListener('pageshow',function(){if(document.body)start();queueLayout();});
  window.addEventListener('hashchange',function(){if(document.body)start();});
  window.addEventListener('resize',queueLayout);
  if(window.visualViewport){window.visualViewport.addEventListener('resize',queueLayout);window.visualViewport.addEventListener('scroll',queueLayout);}
  document.addEventListener('visibilitychange',function(){if(!document.hidden&&document.body){start();queueLayout();}});
  document.addEventListener('click',function(){if(!document.hidden&&document.body&&!document.getElementById('gk-company-launch'))start();},true);
})();

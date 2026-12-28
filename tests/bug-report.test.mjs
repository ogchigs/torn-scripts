import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const DISCORD_URL = 'https://deepwater-discord-bot.grassyknoll.workers.dev/api/bug-report';
const DISCORD_HOST = 'deepwater-discord-bot.grassyknoll.workers.dev';

const scripts = [
  { file: 'mug-desk.user.js', name: 'Barracuda', version: '1.5.14' },
  { file: 'poker-hud.user.js', name: 'Shark', version: '2.3.4' },
  { file: 'twin.user.js', name: 'Angler', version: '1.9.6' },
  { file: 'gk-company-desk.user.js', name: 'Grassy Knoll Company Desk', version: '4.7.3' },
  { file: 'gk-oc-assistant.user.js', name: 'Grassy Knoll OC Assistant', version: '1.4.3' },
  { file: 'gk-war-targets.user.js', name: 'Grassy Knoll War Targets', version: '2.0.6' },
  { file: 'marlin.user.js', name: 'Marlin', version: '1.1.1' },
];

function loadCore(file) {
  return require(path.join(root, file));
}

function sourceOf(file) {
  return fs.readFileSync(path.join(root, file), 'utf8');
}

function headerOf(src) {
  return src.slice(0, src.indexOf('// ==/UserScript=='));
}

function jsonResponse(status, body) {
  return {
    status,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

for (const script of scripts) {
  test(script.name + ' exposes bug-report helpers and Torn Mail URL', () => {
    const Core = loadCore(script.file);
    const src = sourceOf(script.file);
    assert.equal(Core.BUG_REPORT_XID, '2133812');
    assert.equal(Core.BUG_REPORT_MAIL_URL, 'https://www.torn.com/messages.php#/p=compose&XID=2133812');
    assert.equal(Core.BUG_REPORT_RING_MAX, 25);
    assert.equal(Core.BUG_REPORT_DISCORD_URL, DISCORD_URL);
    assert.equal(Core.BUG_REPORT_DISCORD_HOST, DISCORD_HOST);
    assert.equal(typeof Core.formatBugReport, 'function');
    assert.equal(typeof Core.redactBugText, 'function');
    assert.equal(typeof Core.createBugRing, 'function');
    assert.equal(typeof Core.buildBugReportPayload, 'function');
    assert.equal(typeof Core.interpretBugReportResponse, 'function');
    assert.equal(typeof Core.sendBugReport, 'function');
    assert.match(src, /Report a bug/);
    assert.match(src, /What happened\?/);
    assert.match(src, /Send to Discord/);
    assert.match(src, /Copy diagnostics/);
    assert.match(src, /Open Torn Mail to OGChigs/);
    assert.match(src, /messages\.php#\/p=compose&XID=2133812/);
    assert.match(src, /@version\s+/);
    assert.match(src, new RegExp('@version\\s+' + script.version.replace(/\./g, '\\.')));
    assert.match(headerOf(src), new RegExp('@connect\\s+' + DISCORD_HOST.replace(/\./g, '\\.')));
    assert.match(src, /deepwater-discord-bot\.grassyknoll\.workers\.dev\/api\/bug-report/);
    assert.match(src, /GM_xmlhttpRequest/);
    if (script.file !== 'marlin.user.js') {
      assert.doesNotMatch(src, /Orca/);
      assert.doesNotMatch(src, /orca/);
    } else {
      assert.match(src, /orcafortorn\.com/);
    }
  });

  test(script.name + ' formats a delimited redacted bug report', () => {
    const Core = loadCore(script.file);
    const key = 'AbCdEfGhIjKlMnOp';
    const report = Core.formatBugReport({
      script: script.name,
      version: script.version,
      time_utc: '2026-12-27T03:00:00.000Z',
      url: 'https://www.torn.com/page.php?sid=UserList&key=' + key + '&token=SECRETTOKEN&rfc=RFCONLY',
      platform: 'Torn PDA; handler=Torn PDA; viewport=390x844',
      key_configured: true,
      state: { tab: 'settings', cache_count: 3, api_note: 'key=' + key },
      recent_errors: [{ time: '2026-12-27T02:59:00.000Z', kind: 'uncaught', message: 'Authorization: ApiKey ' + key + ' rejected' }],
      recent_requests: [{ time: '2026-12-27T02:59:10.000Z', kind: 'request', path: '/v2/user/basic?key=' + key, status: 200, code: '', message: 'Bearer abcdefghijklmnop' }],
    }, [key, 'SECRETTOKEN']);

    assert.match(report, new RegExp('\\[BUG REPORT\\] ' + script.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' v' + script.version.replace(/\./g, '\\.')));
    assert.match(report, /What happened: \(describe briefly here\)/);
    assert.match(report, /--- DIAGNOSTICS ---/);
    assert.match(report, /--- END DIAGNOSTICS ---/);
    assert.match(report, /script: /);
    assert.match(report, /version: /);
    assert.match(report, /time_utc: 2026-12-27T03:00:00.000Z/);
    assert.match(report, /key_configured: yes/);
    assert.equal(report.includes(key), false, 'report leaked the API key');
    assert.equal(report.includes('SECRETTOKEN'), false, 'report leaked a token');
    assert.match(report, /key=\[redacted\]/);
    assert.match(report, /token=\[redacted\]/);
    assert.match(report, /rfc=\[redacted\]/);
    assert.equal(report.includes('abcdefghijklmnop'), false, 'report leaked a Bearer token');
  });

  test(script.name + ' ring buffer caps at 25 and keeps the newest', () => {
    const Core = loadCore(script.file);
    const ring = Core.createBugRing();
    for (let i = 1; i <= 30; i++) {
      ring.push({ time: 't' + i, kind: 'error', message: 'm' + i, code: String(i) });
    }
    assert.equal(ring.size(), 25);
    const list = ring.list();
    assert.equal(list.length, 25);
    assert.equal(list[0].message, 'm6');
    assert.equal(list[24].message, 'm30');
  });

  test(script.name + ' redacts stored secrets, query params, cookies, and webhook URLs', () => {
    const Core = loadCore(script.file);
    const key = 'ZxYwVuTsRqPoNmLk';
    const samples = [
      'saved key ' + key,
      'https://api.torn.com/user/?selections=basic&key=' + key,
      'apiKey=' + key,
      'token=abc123456789',
      'secret=hunter2hunter2',
      'rfc=deadbeefdeadbeef',
      'Authorization: Bearer tok_live_1234567890',
      'Cookie: PHPSESSID=abcdef123456',
      'https://discord.com/api/webhooks/123/abc-secret-hook',
    ];
    for (const sample of samples) {
      const cleaned = Core.redactBugText(sample, [key]);
      assert.equal(cleaned.includes(key), false, 'scrubbed text still contained the key: ' + cleaned);
      assert.equal(/discord\.com\/api\/webhooks\/123/.test(cleaned), false);
    }
    const url = Core.redactBugUrl('https://www.torn.com/profiles.php?XID=1&key=' + key + '&apiKey=nope&token=zzz&secret=sss&rfc=rrr', [key]);
    assert.equal(url.includes(key), false);
    assert.match(url, /key=\[redacted\]/);
    assert.match(url, /apiKey=\[redacted\]|apikey=\[redacted\]/i);
    assert.match(url, /token=\[redacted\]/);
    assert.match(url, /secret=\[redacted\]/);
    assert.match(url, /rfc=\[redacted\]/);
  });

  test(script.name + ' accepts only a fresh OGChigs compose stash', () => {
    const Core = loadCore(script.file);
    const now = Date.parse('2026-12-27T03:00:00.000Z');
    const body = '[BUG REPORT] ' + script.name + ' v' + script.version + '\nWhat happened: (describe briefly here)\n';
    assert.equal(Core.isBugMailCompose('https://www.torn.com/messages.php#/p=compose&XID=2133812'), true);
    assert.equal(Core.isBugMailCompose('https://www.torn.com/messages.php#/p=compose&XID=1'), false);
    assert.equal(Core.isFreshBugStash({ at: now - 60 * 1000, body }, now), true);
    assert.equal(Core.isFreshBugStash({ at: now - 4 * 60 * 1000, body }, now), false);
    assert.equal(Core.isFreshBugStash({ at: now - 1000, body: 'hello' }, now), false);
  });

  test(script.name + ' builds a redacted Discord bug-report payload', () => {
    const Core = loadCore(script.file);
    const key = 'AbCdEfGhIjKlMnOp';
    const payload = Core.buildBugReportPayload({
      script: script.name,
      version: script.version,
      description: 'HUD froze after key=' + key,
      diagnostics: '[BUG REPORT] ' + script.name + ' v' + script.version + '\nstate: token=SECRETTOKEN99\n',
      player: 'Ken [2133812] key=' + key,
    }, [key, 'SECRETTOKEN99']);

    assert.equal(payload.script, script.name);
    assert.equal(payload.version, script.version);
    assert.equal(payload.description.includes(key), false);
    assert.match(payload.description, /key=\[redacted\]/);
    assert.equal(payload.diagnostics.includes('SECRETTOKEN99'), false);
    assert.match(payload.diagnostics, /token=\[redacted\]/);
    assert.equal(payload.player.includes(key), false);
    assert.match(payload.player, /Ken \[2133812\]/);
    assert.deepEqual(Object.keys(payload).sort(), ['description', 'diagnostics', 'player', 'script', 'version']);
  });

  test(script.name + ' caps description at 1000 and diagnostics at 8000', () => {
    const Core = loadCore(script.file);
    const src = sourceOf(script.file);
    const payload = Core.buildBugReportPayload({
      script: script.name,
      version: script.version,
      description: 'D'.repeat(1500),
      diagnostics: 'G'.repeat(9000),
    }, []);
    assert.equal(payload.description.length, 1000);
    assert.equal(payload.diagnostics.length, 8000);
    assert.match(src, /maxlength['"]?\s*[:=]\s*['"]1000['"]|maxLength = 1000/);
    assert.match(src, /\/ 1000/);
  });

  test(script.name + ' treats Discord 200 as success and 429 as a fallback error', () => {
    const Core = loadCore(script.file);
    const ok = Core.interpretBugReportResponse(200, JSON.stringify({ ok: true, reportId: 'BUG-ABC123', messageId: '99' }));
    assert.equal(ok.ok, true);
    assert.equal(ok.reportId, 'BUG-ABC123');
    assert.equal(ok.message, 'Bug report sent (BUG-ABC123).');

    const limited = Core.interpretBugReportResponse(429, JSON.stringify({ ok: false }));
    assert.equal(limited.ok, false);
    assert.equal(limited.status, 429);
    assert.match(limited.message, /Copy diagnostics or Open Torn Mail/);

    const failed = Core.interpretBugReportResponse(500, 'nope');
    assert.equal(failed.ok, false);
    assert.match(failed.message, /Copy diagnostics or Open Torn Mail/);
  });

  test(script.name + ' POSTs the Discord payload and falls back after a network error', async () => {
    const Core = loadCore(script.file);
    const key = 'AbCdEfGhIjKlMnOp';
    const calls = [];
    const input = {
      script: script.name,
      version: script.version,
      description: 'Table froze with key=' + key,
      diagnostics: 'diagnostics key=' + key,
      player: 'Ken',
    };

    const sent = await Core.sendBugReport(input, [key], {
      fetch: async (url, init) => {
        calls.push({ via: 'fetch', url, init });
        return jsonResponse(200, { ok: true, reportId: 'BUG-SEND01', messageId: 'm1' });
      },
      gmRequest: () => { throw new Error('GM should not run after fetch success'); },
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, DISCORD_URL);
    assert.equal(calls[0].init.method, 'POST');
    assert.equal(calls[0].init.headers['Content-Type'], 'application/json');
    const body = JSON.parse(calls[0].init.body);
    assert.equal(body.script, script.name);
    assert.equal(body.version, script.version);
    assert.equal(body.description.includes(key), false);
    assert.equal(body.diagnostics.includes(key), false);
    assert.equal(body.player, 'Ken');
    assert.equal(sent.ok, true);
    assert.equal(sent.reportId, 'BUG-SEND01');
    assert.equal(sent.message, 'Bug report sent (BUG-SEND01).');

    const limited = await Core.sendBugReport(input, [key], {
      fetch: async () => jsonResponse(429, { ok: false }),
      gmRequest: () => { throw new Error('GM should not run after HTTP 429'); },
    });
    assert.equal(limited.ok, false);
    assert.equal(limited.status, 429);
    assert.match(limited.message, /Copy diagnostics or Open Torn Mail/);

    const gmCalls = [];
    const fallback = await Core.sendBugReport(input, [key], {
      fetch: async () => { throw new Error('offline'); },
      gmRequest: (opts) => {
        gmCalls.push(opts);
        opts.onload({ status: 200, responseText: JSON.stringify({ ok: true, reportId: 'BUG-GM0001', messageId: 'm2' }) });
      },
    });
    assert.equal(gmCalls.length, 1);
    assert.equal(gmCalls[0].method, 'POST');
    assert.equal(gmCalls[0].url, DISCORD_URL);
    assert.equal(gmCalls[0].headers['Content-Type'], 'application/json');
    const gmBody = JSON.parse(gmCalls[0].data);
    assert.equal(gmBody.script, script.name);
    assert.equal(fallback.ok, true);
    assert.equal(fallback.reportId, 'BUG-GM0001');

    const network = await Core.sendBugReport(input, [key], {
      fetch: async () => { throw new Error('offline'); },
      gmRequest: (opts) => { opts.onerror(); },
    });
    assert.equal(network.ok, false);
    assert.equal(network.status, 0);
    assert.match(network.message, /Copy diagnostics or Open Torn Mail/);
  });
}

test('Barracuda bug reporting stays isolated from other Deepwater scripts', () => {
  const src = sourceOf('mug-desk.user.js');
  assert.doesNotMatch(src, /Orca/);
  assert.doesNotMatch(src, /orca/);
  assert.match(src, /Report a bug/);
  assert.match(src, /Send to Discord/);
  assert.match(src, /ffKey\(\)/);
  assert.match(src, /getSessionToken\(\)/);
  assert.doesNotMatch(src, /@connect\s+workers\.dev/);
});

test('Shark bug reporting stays a poker HUD with no Torn API calls', () => {
  const src = sourceOf('poker-hud.user.js');
  assert.doesNotMatch(src, /api\.torn\.com/);
  assert.match(src, /messages\.php/);
  assert.match(src, /Report a bug/);
  assert.match(src, /Send to Discord/);
  assert.match(src, /deepwater-discord-bot\.grassyknoll\.workers\.dev\/api\/bug-report/);
});

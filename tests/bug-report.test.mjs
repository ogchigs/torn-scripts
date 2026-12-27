import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const scripts = [
  { file: 'mug-desk.user.js', name: 'Barracuda', version: '1.5.12' },
  { file: 'poker-hud.user.js', name: 'Shark', version: '2.3.2' },
  { file: 'twin.user.js', name: 'Angler', version: '1.9.2' },
  { file: 'gk-company-desk.user.js', name: 'Grassy Knoll Company Desk', version: '4.7.1' },
  { file: 'gk-oc-assistant.user.js', name: 'Grassy Knoll OC Assistant', version: '1.4.1' },
  { file: 'gk-war-targets.user.js', name: 'Grassy Knoll War Targets', version: '2.0.4' },
];

function loadCore(file) {
  return require(path.join(root, file));
}

function sourceOf(file) {
  return fs.readFileSync(path.join(root, file), 'utf8');
}

for (const script of scripts) {
  test(script.name + ' exposes bug-report helpers and Torn Mail URL', () => {
    const Core = loadCore(script.file);
    const src = sourceOf(script.file);
    assert.equal(Core.BUG_REPORT_XID, '2133812');
    assert.equal(Core.BUG_REPORT_MAIL_URL, 'https://www.torn.com/messages.php#/p=compose&XID=2133812');
    assert.equal(Core.BUG_REPORT_RING_MAX, 25);
    assert.equal(typeof Core.formatBugReport, 'function');
    assert.equal(typeof Core.redactBugText, 'function');
    assert.equal(typeof Core.createBugRing, 'function');
    assert.match(src, /Report a bug/);
    assert.match(src, /Open Torn Mail to OGChigs/);
    assert.match(src, /messages\.php#\/p=compose&XID=2133812/);
    assert.match(src, /@version\s+/);
    assert.match(src, new RegExp('@version\\s+' + script.version.replace(/\./g, '\\.')));
    assert.doesNotMatch(src, /Orca/);
    assert.doesNotMatch(src, /orca/);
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
}

test('Barracuda bug reporting stays isolated from other Deepwater scripts', () => {
  const src = sourceOf('mug-desk.user.js');
  assert.doesNotMatch(src, /Orca/);
  assert.doesNotMatch(src, /orca/);
  assert.match(src, /Report a bug/);
});

test('Shark bug reporting stays a poker HUD with no Torn API calls', () => {
  const src = sourceOf('poker-hud.user.js');
  assert.doesNotMatch(src, /\bfetch\s*\(/);
  assert.doesNotMatch(src, /XMLHttpRequest/);
  assert.doesNotMatch(src, /GM_xmlhttpRequest/);
  assert.doesNotMatch(src, /api\.torn\.com/);
  assert.match(src, /messages\.php/);
  assert.match(src, /Report a bug/);
});

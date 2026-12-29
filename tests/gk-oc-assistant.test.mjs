// Loads gk-oc-assistant.user.js into a mocked Torn Organized Crimes page in headless Chrome.
// Nothing here talks to Torn. Usage: node --test tests/gk-oc-assistant.test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'gk-oc-assistant.user.js'), 'utf8');
const KEY = 'AbCdEfGhIjKlMnOp';
const PDA_KEY = '0123456789ABCDEF';

function chromeBin() {
  const candidates = [
    process.env.CHROME_PATH,
    'google-chrome',
    'google-chrome-stable',
    'chromium',
    'chromium-browser',
  ].filter(Boolean);
  for (const bin of candidates) {
    if (bin.includes('/') && fs.existsSync(bin)) return bin;
    if (!bin.includes('/')) return bin;
  }
  return 'google-chrome';
}

function pdaBuild(text) {
  const body = text.replaceAll('###PDA-APIKEY###', PDA_KEY).replace(/[\u201c\u201d]/g, '"').replace(/[\u2018\u2019]/g, "'");
  return '(function(){const PDA_storage=window.__pdaStorageFactory&&window.__pdaStorageFactory("test");' + body + '}());';
}

function pageHtml() {
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Organized Crimes</title>
  <style>
    html, body { margin: 0; background: #1c1c1c; color: #ddd; font: 13px Arial, sans-serif; }
    #mainContainer { width: 390px; max-width: 390px; }
    .slots { display: flex; width: 100%; }
    .wrapper___slot { flex: 1 1 0; min-width: 0; overflow: hidden; border: 1px solid #444; }
    .slotHeader___x { padding: 4px; background: #333; white-space: nowrap; overflow: hidden; }
    .title___x, .successChance___x { display: block; }
    button { width: 100%; }
  </style>
</head>
<body>
  <div id="mainContainer">
    <h4>Crimes</h4>
    <div class="wrapper___crime" data-oc-id="11">
      <p class="panelTitle___x">No Reserve</p>
      <div class="contentLayer___x">
        <div class="wrapper___row slots" id="slots-reserve"></div>
      </div>
    </div>
    <div class="wrapper___crime" data-oc-id="12">
      <p class="panelTitle___x">Mystery Job</p>
      <div class="contentLayer___x">
        <div class="wrapper___row slots" id="slots-mystery"></div>
      </div>
    </div>
  </div>
  <script>
    function addSlot(rootId, name, cpr) {
      const card = document.createElement('div');
      card.className = 'wrapper___slot';
      card.innerHTML = '<div class="slotHeader___x"><span class="title___x">' + name +
        '</span><span class="successChance___x">' + cpr + '</span></div><button class="joinButton___x">Join</button>';
      document.getElementById(rootId).appendChild(card);
    }
    addSlot('slots-reserve', 'CAR THIEF', '85%');
    addSlot('slots-reserve', 'ENGINEER', '85%');
    addSlot('slots-reserve', 'TECHIE', '85%');
    addSlot('slots-mystery', 'LOOKOUT', '85%');

    const store = {
      gk_api_key: ${JSON.stringify(KEY)},
      gk_settings: {
        enabled: true, highlight: true, itemReminder: false, panel: false,
        pulse: false, leader: false, readiness: false, betterSlotCheck: false, guard: false
      }
    };
    window.GM_getValue = (k, d) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : d);
    window.GM_setValue = (k, v) => { store[k] = v; };
    window.GM_deleteValue = (k) => { delete store[k]; };
    window.GM_setClipboard = () => {};
    window.GM_registerMenuCommand = () => {};
    window.GM_xmlhttpRequest = (opts) => {
      const url = String(opts.url || '');
      let body = {};
      if (url.indexOf('user/faction') !== -1) body = { faction: { id: 14821, name: 'Grassy Knoll' } };
      else if (url.indexOf('torn/organizedcrimes') !== -1) {
        body = { organizedcrimes: [{ name: 'No Reserve', difficulty: 5, slots: [
          { name: 'Car Thief', position_info: { label: 'Car Thief' } },
          { name: 'Engineer', position_info: { label: 'Engineer' } },
          { name: 'Techie', position_info: { label: 'Techie' } }
        ]}]};
      } else if (url.indexOf('user/organizedcrimes') !== -1) {
        body = { organizedcrimes: [
          { id: 11, name: 'No Reserve', difficulty: 5, status: 'Recruiting', slots: [
            { position: 'Car Thief', position_info: { label: 'Car Thief' }, checkpoint_pass_rate: 85 },
            { position: 'Engineer', position_info: { label: 'Engineer' }, checkpoint_pass_rate: 85 },
            { position: 'Techie', position_info: { label: 'Techie' }, checkpoint_pass_rate: 85 }
          ]},
          { id: 12, name: 'Mystery Job', status: 'Recruiting', slots: [
            { position: 'Lookout', position_info: { label: 'Lookout' }, checkpoint_pass_rate: 85 }
          ]}
        ]};
      } else if (url.indexOf('faction/') !== -1) body = url.indexOf('members') !== -1 ? { members: [] } : (url.indexOf('crimeexp') !== -1 ? { crimeexp: [] } : { crimes: [] });
      else if (url.indexOf('user/basic') !== -1) body = { profile: { status: { state: 'Okay' } } };
      setTimeout(() => opts.onload({ status: 200, responseText: JSON.stringify(body) }), 5);
    };

    window.__slotState = function () {
      return Array.from(document.querySelectorAll('.wrapper___slot')).map((card) => {
        const labels = Array.from(card.querySelectorAll('.gk-badge, [data-gk-oc-label]'));
        const header = card.querySelector('[class*="slotHeader___"]');
        return {
          role: (card.querySelector('[class*="title___"]') || {}).textContent || '',
          labels: labels.length,
          marked: labels.filter((n) => n.getAttribute('data-gk-oc-label') === '1' && n.classList.contains('gk-badge')).length,
          text: labels[0] ? labels[0].textContent : '',
          tag: labels[0] ? labels[0].tagName : '',
          afterHeader: !!(labels[0] && header && labels[0].previousElementSibling === header)
        };
      });
    };
    window.__seedDuplicates = function (n) {
      document.querySelectorAll('.wrapper___slot').forEach((card) => {
        for (let i = 0; i < n; i++) {
          const extra = document.createElement('div');
          extra.className = 'gk-badge';
          extra.setAttribute('data-gk-oc-label', '1');
          extra.textContent = 'dup ' + i;
          card.appendChild(extra);
        }
      });
    };
    window.__rebuildHeaders = function () {
      document.querySelectorAll('.wrapper___slot').forEach((card) => {
        const header = card.querySelector('[class*="slotHeader___"]');
        if (!header) return;
        const clone = header.cloneNode(true);
        header.replaceWith(clone);
      });
    };
    window.__nudge = function () {
      document.body.appendChild(document.createComment('nudge-' + Date.now()));
    };
    window.__watchSlotMutations = function () {
      window.__slotMutations = 0;
      if (window.__slotObs) window.__slotObs.disconnect();
      window.__slotObs = new MutationObserver((muts) => { window.__slotMutations += muts.length; });
      document.querySelectorAll('.wrapper___slot').forEach((card) => {
        window.__slotObs.observe(card, { childList: true, subtree: true, characterData: true, attributes: true });
      });
    };
    window.__labelBox = function () {
      return Array.from(document.querySelectorAll('.wrapper___slot')).map((card) => {
        const badge = card.querySelector('.gk-badge');
        const cardBox = card.getBoundingClientRect();
        const badgeBox = badge ? badge.getBoundingClientRect() : null;
        const style = badge ? getComputedStyle(badge) : null;
        return {
          role: (card.querySelector('[class*="title___"]') || {}).textContent || '',
          text: badge ? badge.textContent : '',
          cardWidth: cardBox.width,
          badgeWidth: badgeBox ? badgeBox.width : 0,
          fits: !!(badgeBox && badgeBox.left >= cardBox.left - 0.5 && badgeBox.right <= cardBox.right + 0.5),
          wraps: !!(badge && badge.scrollWidth <= badge.clientWidth + 1),
          whiteSpace: style ? style.whiteSpace : '',
          overflowWrap: style ? style.overflowWrap : ''
        };
      });
    };
  </script>
  <script src="/gk-oc-assistant.user.js"></script>
</body>
</html>`;
}

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

async function withPage(scriptText, fn) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/factions.php') {
      const html = pageHtml();
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }
    if (url.pathname === '/gk-oc-assistant.user.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(scriptText);
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });
  const port = await listen(server);
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gk-oc-chrome-'));
  const debugPort = 9200 + Math.floor(Math.random() * 500);
  const chrome = spawn(chromeBin(), [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--window-size=390,844',
    '--remote-debugging-port=' + debugPort,
    '--user-data-dir=' + userDir,
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

  const started = Date.now();
  let version = null;
  while (Date.now() - started < 10000) {
    try {
      version = await fetch('http://127.0.0.1:' + debugPort + '/json/version').then((r) => r.json());
      break;
    } catch (e) {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  if (!version) {
    chrome.kill('SIGKILL');
    server.close();
    throw new Error('Headless Chrome did not start');
  }

  const target = await fetch('http://127.0.0.1:' + debugPort + '/json/new?http://127.0.0.1:' + port + '/factions.php?step=your%23tab=crimes', { method: 'PUT' }).then((r) => r.json());
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  let nextId = 0;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('error', reject);
  });
  const send = (method, params = {}) => {
    const id = ++nextId;
    ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
  };
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });

  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || 'evaluate failed');
    return result.result.value;
  };
  const waitFor = async (expression, timeoutMs = 8000) => {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const value = await evaluate(expression);
      if (value) return value;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('Timed out waiting for ' + expression);
  };

  try {
    await waitFor('window.__slotState && window.__slotState().every((s) => s.labels === 1)');
    await fn({ evaluate, waitFor });
  } finally {
    try { ws.close(); } catch (e) { /* ignore */ }
    try { await fetch('http://127.0.0.1:' + debugPort + '/json/close/' + target.id); } catch (e) { /* ignore */ }
    chrome.kill('SIGKILL');
    server.close();
    fs.rmSync(userDir, { recursive: true, force: true });
  }
}

function assertOneLabelPerSlot(slots) {
  assert.equal(slots.length, 4);
  for (const slot of slots) {
    assert.equal(slot.labels, 1, slot.role + ' should have exactly one label');
    assert.equal(slot.marked, 1, slot.role + ' label should be marked');
    assert.equal(slot.tag, 'DIV');
    assert.equal(slot.afterHeader, true, slot.role + ' label should sit under the role header');
    assert.match(slot.text, /^You 85% \/ GK min /);
  }
}

test('userscript version is 1.4.4', () => {
  assert.match(source, /@version\s+1\.4\.4/);
  assert.match(source, /const VERSION = '1\.4\.4'/);
});

test('repeated crimes-page repaints keep exactly one label per slot', async () => {
  await withPage(source, async ({ evaluate }) => {
    assertOneLabelPerSlot(await evaluate('window.__slotState()'));
    for (let i = 0; i < 8; i++) {
      await evaluate('window.__nudge()');
      await new Promise((r) => setTimeout(r, 350));
    }
    assertOneLabelPerSlot(await evaluate('window.__slotState()'));
    const mystery = (await evaluate('window.__slotState()')).find((s) => s.role === 'LOOKOUT');
    assert.match(mystery.text, /no GK min set/);
  });
});

test('duplicate labels already on a slot are collapsed to one', async () => {
  await withPage(source, async ({ evaluate, waitFor }) => {
    await evaluate('window.__seedDuplicates(19)');
    const stacked = await evaluate('window.__slotState()');
    assert.ok(stacked.every((s) => s.labels === 20));
    await evaluate('window.__nudge()');
    await waitFor('window.__slotState().every((s) => s.labels === 1)');
    assertOneLabelPerSlot(await evaluate('window.__slotState()'));
  });
});

test('rebuilding slot headers still leaves one label per slot', async () => {
  await withPage(source, async ({ evaluate, waitFor }) => {
    await evaluate('window.__rebuildHeaders()');
    await evaluate('window.__nudge()');
    await waitFor('window.__slotState().every((s) => s.labels === 1 && s.afterHeader)');
    assertOneLabelPerSlot(await evaluate('window.__slotState()'));
  });
});

test('a no-op repaint writes nothing into the slot DOM', async () => {
  await withPage(source, async ({ evaluate }) => {
    await evaluate('window.__watchSlotMutations()');
    await evaluate('window.__nudge()');
    await new Promise((r) => setTimeout(r, 500));
    const mutations = await evaluate('window.__slotMutations');
    assert.equal(mutations, 0);
    assertOneLabelPerSlot(await evaluate('window.__slotState()'));
  });
});

test('CPR line fits or wraps inside a 390px role column', async () => {
  await withPage(source, async ({ evaluate }) => {
    const boxes = await evaluate('window.__labelBox()');
    assert.equal(boxes.length, 4);
    for (const box of boxes) {
      assert.equal(box.fits, true, box.role + ' label overflowed its column: ' + JSON.stringify(box));
      assert.equal(box.wraps, true, box.role + ' label text was clipped: ' + JSON.stringify(box));
      assert.equal(box.whiteSpace, 'normal');
    }
    const mystery = boxes.find((b) => b.role === 'LOOKOUT');
    assert.match(mystery.text, /You 85% \/ GK min no GK min set/);
  });
});

test('Torn PDA wrapper still paints one label per slot after repaints', async () => {
  await withPage(pdaBuild(source), async ({ evaluate }) => {
    for (let i = 0; i < 5; i++) {
      await evaluate('window.__nudge()');
      await new Promise((r) => setTimeout(r, 350));
    }
    assertOneLabelPerSlot(await evaluate('window.__slotState()'));
  });
});

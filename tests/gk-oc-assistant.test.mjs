import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'gk-oc-assistant.user.js'), 'utf8');
const Core = require(path.join(root, 'gk-oc-assistant.user.js'));
const KEY = 'AbCdEfGhIjKlMnOp';

function slotHtml(role, cpr) {
  return (
    '<div class="wrapper___slot">'
    + '<div class="wrapper___inner">'
    + '<button class="slotHeader___abc" type="button">'
    + '<span class="title___abc">' + role + '</span>'
    + '<div class="successChance___abc">' + cpr + '%</div>'
    + '</button>'
    + '</div>'
    + '<button class="joinButton___abc" type="button">Join</button>'
    + '</div>'
  );
}

function pageHtml(crimeName) {
  return '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<style>'
    + 'body{margin:0;font:13px Arial,sans-serif;background:#222;color:#ddd}'
    + '.wrapper___crime{width:390px}'
    + '.slots{display:flex}'
    + '.wrapper___slot{flex:1;min-width:0;overflow:hidden}'
    + '.slotHeader___abc{display:block;width:100%;white-space:nowrap;overflow:hidden}'
    + '</style></head><body><div id="mainContainer"><h4>Crimes</h4>'
    + '<div class="wrapper___crime" data-oc-id="1">'
    + '<p class="panelTitle___abc">' + crimeName + '</p>'
    + '<div class="slots">'
    + slotHtml('CAR THIEF', 85)
    + slotHtml('ENGINEER', 85)
    + slotHtml('TECHIE', 85)
    + '</div></div></div></body></html>';
}

async function launchBrowser() {
  try {
    return await chromium.launch({ headless: true, channel: 'chrome' });
  } catch (e) {
    return await chromium.launch({ headless: true });
  }
}

async function openOcPage(crimeName) {
  const browser = await launchBrowser();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const tag = Core.keyTag(KEY);
  await page.route('https://www.torn.com/**', (route) => route.fulfill({ contentType: 'text/html', body: pageHtml(crimeName) }));
  await page.addInitScript(({ key, tag, source }) => {
    const store = {
      gk_api_key: key,
      gk_member: { ok: true, tag, checkedAt: Date.now() },
      gk_settings: { panel: false, pulse: false, leader: false, readiness: false, betterSlotCheck: false },
    };
    window.GM_getValue = (k, d) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : d);
    window.GM_setValue = (k, v) => { store[k] = v; };
    window.GM_deleteValue = (k) => { delete store[k]; };
    window.GM_setClipboard = () => {};
    window.GM_registerMenuCommand = () => {};
    window.GM_xmlhttpRequest = (opts) => {
      const url = String(opts.url || '');
      let body = {};
      if (url.includes('user/faction')) body = { faction: { id: 14821, name: 'Grassy Knoll' } };
      else if (url.includes('user/organizedcrimes')) body = { organizedcrimes: [] };
      else if (url.includes('torn/organizedcrimes')) body = { organizedcrimes: [] };
      else if (url.includes('faction/')) body = { error: { code: 7, error: 'no access' } };
      else if (url.includes('user/organizedcrime')) body = { organizedCrime: null };
      else if (url.includes('user/basic')) body = { profile: { id: 1, name: 'Tester' } };
      setTimeout(() => opts.onload({ status: 200, responseText: JSON.stringify(body) }), 0);
    };
    window.__inject = () => { (0, eval)(source); };
  }, { key: KEY, tag, source });
  await page.goto('https://www.torn.com/factions.php?step=your#/tab=crimes');
  await page.evaluate(() => window.__inject());
  await page.waitForFunction(() => document.querySelectorAll('.gk-badge').length >= 3);
  return { browser, page };
}

async function slotState(page) {
  return page.evaluate(() => Array.from(document.querySelectorAll('.wrapper___slot')).map((slot) => {
    const badges = Array.from(slot.querySelectorAll('.gk-badge'));
    const badge = badges[0];
    return {
      role: slot.querySelector('[class*="title___"]').textContent,
      tagName: badge ? badge.tagName : '',
      marked: badge ? badge.getAttribute('data-gk-slot-label') : '',
      count: badges.length,
      text: badge ? badge.textContent : '',
      scrollWidth: badge ? badge.scrollWidth : 0,
      clientWidth: badge ? badge.clientWidth : 0,
      slotWidth: slot.clientWidth,
    };
  }));
}

async function repaint(page, times) {
  for (let i = 0; i < times; i++) {
    await page.evaluate((i) => {
      document.querySelector('.slots').appendChild(document.createComment('repaint-' + i));
    }, i);
    await page.waitForTimeout(280);
  }
}

test('OC Assistant version is 1.4.4', () => {
  assert.equal(Core.VERSION, '1.4.4');
  assert.match(source, /@version\s+1\.4\.4/);
});

test('repainting the crimes tab keeps exactly one marked label per role slot', async () => {
  const { browser, page } = await openOcPage('No Reserve');
  try {
    await repaint(page, 8);
    const slots = await slotState(page);
    assert.equal(slots.length, 3);
    slots.forEach((slot) => {
      assert.equal(slot.count, 1, slot.role + ' should keep one label');
      assert.equal(slot.tagName, 'DIV');
      assert.equal(slot.marked, '1');
      assert.match(slot.text, /^You 85% \/ GK min /);
    });
    assert.equal(await page.locator('.gk-badge').count(), 3);
  } finally {
    await browser.close();
  }
});

test('duplicate labels already in a slot are collapsed to one', async () => {
  const { browser, page } = await openOcPage('No Reserve');
  try {
    await page.evaluate(() => {
      document.querySelectorAll('.wrapper___slot').forEach((slot) => {
        for (let i = 0; i < 20; i++) {
          const dup = document.createElement('div');
          dup.className = 'gk-badge';
          dup.textContent = 'You 85% / GK min 75%';
          slot.appendChild(dup);
        }
      });
    });
    await repaint(page, 2);
    const slots = await slotState(page);
    slots.forEach((slot) => assert.equal(slot.count, 1, slot.role + ' still has stacked labels'));
  } finally {
    await browser.close();
  }
});

test('a no-op repaint writes nothing into the slot DOM', async () => {
  const { browser, page } = await openOcPage('No Reserve');
  try {
    await page.evaluate(() => {
      window.__slotMuts = 0;
      window.__slotObs = new MutationObserver((muts) => {
        muts.forEach((m) => {
          const node = m.target && m.target.nodeType === 3 ? m.target.parentElement : m.target;
          if (node && node.closest && node.closest('.wrapper___slot')) window.__slotMuts += 1;
        });
      });
      window.__slotObs.observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
    });
    await repaint(page, 3);
    const muts = await page.evaluate(() => window.__slotMuts);
    assert.equal(muts, 0);
    const slots = await slotState(page);
    slots.forEach((slot) => assert.equal(slot.count, 1));
  } finally {
    await browser.close();
  }
});

test('the slot header line wraps inside a 390px crimes layout', async () => {
  const { browser, page } = await openOcPage('Unknown PDA Crime');
  try {
    const slots = await slotState(page);
    slots.forEach((slot) => {
      assert.equal(slot.count, 1);
      assert.match(slot.text, /no GK min set/);
      assert.ok(slot.clientWidth > 0);
      assert.ok(slot.scrollWidth <= slot.clientWidth + 1, slot.role + ' label overflows its column: ' + slot.scrollWidth + ' > ' + slot.clientWidth);
      assert.ok(slot.clientWidth <= slot.slotWidth);
    });
  } finally {
    await browser.close();
  }
});

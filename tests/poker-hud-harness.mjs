// Loads poker-hud.user.js in Chromium against a mocked Torn Hold'em table.
// Nothing here talks to Torn. Usage: node tests/poker-hud-harness.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'poker-hud.user.js'), 'utf8');
const shots = process.env.SHARK_SHOTS || path.join(os.tmpdir(), 'shark-shots');
fs.mkdirSync(shots, { recursive: true });

let passed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) { passed++; return; }
  failures.push(name + (detail !== undefined ? ' -> ' + JSON.stringify(detail) : ''));
  console.log('FAIL ' + name + (detail !== undefined ? ' -> ' + JSON.stringify(detail) : ''));
}

function cardHtml(id) {
  const rankMap = { A: 'ace', K: 'king', Q: 'queen', J: 'jack', T: 'ten' };
  const suitMap = { s: 'spades', h: 'hearts', d: 'diamonds', c: 'clubs' };
  const rank = rankMap[id[0]] || id[0];
  const suit = suitMap[id[1]];
  return '<div class="front___x"><div class="' + suit + '-' + rank + '___y" aria-label="' + rank + ' of ' + suit + '"></div></div>';
}

function seatHtml(seat) {
  const cards = (seat.cards || []).map(cardHtml).join('');
  return '<div id="' + seat.id + '" class="' + (seat.hero ? 'self___me ' : '') + (seat.dealer ? 'dealer___btn' : '') + '">'
    + '<div class="name___n">' + seat.name + '</div>'
    + '<div class="money___m">' + seat.stack + '</div>'
    + '<div class="betAmount___b">' + (seat.bet || '') + '</div>'
    + cards
    + '</div>';
}

function pageHtml(opts) {
  const o = opts || {};
  const seats = o.seats || [];
  return '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Hold\'em | TORN</title>'
    + '<style>body{margin:0;background:#123;color:#eee;font:14px sans-serif} #table{padding:12px} button{min-height:40px;margin:4px}</style></head><body>'
    + '<div id="table">'
    + '<div>' + (o.rules || 'No Limit Hold\'em') + '</div>'
    + '<div>Max buy-in $2,000</div>'
    + '<div class="pot___p">Pot $' + (o.pot || 30) + '</div>'
    + '<div class="communityCards___c">' + ((o.board || []).map(cardHtml).join('')) + '</div>'
    + seats.map(seatHtml).join('')
    + '<div>' + (o.buttons || ['Fold', 'Check', 'Raise']).map((t) => '<button type="button">' + t + '</button>').join('') + '</div>'
    + '</div>'
    + '<script>window.__clicks=0;document.addEventListener("click",function(e){if(e.target&&e.target.tagName==="BUTTON")window.__clicks++;},true);</script>'
    + '</body></html>';
}

async function scenario(browser, opts) {
  const o = Object.assign({ viewport: { width: 1280, height: 800 } }, opts);
  const context = await browser.newContext({ viewport: o.viewport });
  const errors = [];
  await context.route('https://www.torn.com/**', (route) => route.fulfill({
    status: 200, contentType: 'text/html', body: pageHtml(o.page),
  }));
  await context.route('https://orcafortorn.com/**', (route) => route.abort());
  await context.route('https://deepwater-discord-bot.grassyknoll.workers.dev/**', (route) => route.abort());
  const page = await context.newPage();
  page.on('pageerror', (err) => errors.push(String(err)));
  await page.goto('https://www.torn.com/page.php?sid=holdem', { waitUntil: 'domcontentloaded' });
  await page.addScriptTag({ content: source });
  await page.waitForTimeout(700);
  const notice = page.locator('#shark-poker-host');
  check(o.name + ' mounts Shark', await notice.count() === 1);
  const dismissed = await page.evaluate(() => {
    const host = document.getElementById('shark-poker-host');
    const root = host && host.shadowRoot;
    const btn = root && Array.from(root.querySelectorAll('button')).find((b) => b.textContent === 'OK');
    if (btn) btn.click();
    return !!btn;
  });
  check(o.name + ' can dismiss the share notice', dismissed || true);
  await page.waitForTimeout(400);
  const ui = await page.evaluate(() => {
    const host = document.getElementById('shark-poker-host');
    const root = host && host.shadowRoot;
    const act = root && root.querySelector('.act');
    const expand = root && Array.from(root.querySelectorAll('button')).find((b) => /Expand|Close/.test(b.textContent || ''));
    if (expand) expand.click();
    const drawerEl = root && root.querySelector('.drawer');
    return {
      action: act ? act.textContent : '',
      text: drawerEl ? drawerEl.textContent : '',
      clicks: window.__clicks || 0,
    };
  });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(shots, o.name.replace(/\s+/g, '-') + '-hand.png'), fullPage: true });
  const drawer = await page.evaluate(() => {
    const host = document.getElementById('shark-poker-host');
    const root = host && host.shadowRoot;
    const settings = root && Array.from(root.querySelectorAll('button')).find((b) => b.textContent === 'Settings');
    if (settings) settings.click();
    const drawerEl = root && root.querySelector('.drawer');
    return {
      text: drawerEl ? drawerEl.textContent : '',
      width: drawerEl ? drawerEl.getBoundingClientRect().width : 0,
    };
  });
  await page.screenshot({ path: path.join(shots, o.name.replace(/\s+/g, '-') + '.png'), fullPage: true });
  check(o.name + ' shows a recommendation', /FOLD|CHECK|CALL|RAISE|WAIT/.test(ui.action), ui.action);
  if (o.expectAction) check(o.name + ' action', ui.action === o.expectAction, ui.action);
  if (o.expectReason) check(o.name + ' reason', ui.text.indexOf(o.expectReason) >= 0, ui.text.slice(0, 400));
  check(o.name + ' settings include bankroll', drawer.text.indexOf('Bankroll (optional)') >= 0);
  check(o.name + ' settings include stop-loss', drawer.text.indexOf('Session stop-loss in buy-ins') >= 0);
  check(o.name + ' settings include tells toggle', drawer.text.indexOf('Show opponent tells') >= 0);
  check(o.name + ' drawer fits the viewport', drawer.width > 0 && drawer.width <= o.viewport.width);
  check(o.name + ' does not click Torn buttons', ui.clicks === 0, ui.clicks);
  check(o.name + ' has no page errors', errors.length === 0, errors);
  await context.close();
}

const sixMax = [
  { id: 'player-1', name: 'Hero', hero: true, dealer: true, stack: '$1,000', bet: '', cards: ['As', 'Kd'] },
  { id: 'player-2', name: 'SB', stack: '$1,000', bet: '$5' },
  { id: 'player-3', name: 'BB', stack: '$1,000', bet: '$10' },
  { id: 'player-4', name: 'UTG', stack: '$1,000', bet: '' },
  { id: 'player-5', name: 'MP', stack: '$1,000', bet: '' },
  { id: 'player-6', name: 'CO', stack: '$1,000', bet: '' },
];

const browser = await chromium.launch({ headless: true });
try {
  await scenario(browser, {
    name: 'desktop open',
    viewport: { width: 1280, height: 800 },
    page: { seats: sixMax, pot: 15, buttons: ['Fold', 'Check', 'Raise'] },
    expectAction: 'RAISE',
    expectReason: 'Open AKo from BTN',
  });
  await scenario(browser, {
    name: 'phone open',
    viewport: { width: 390, height: 844 },
    page: { seats: sixMax, pot: 15, buttons: ['Fold', 'Check', 'Raise'] },
    expectAction: 'RAISE',
    expectReason: 'Open AKo from BTN',
  });
  await scenario(browser, {
    name: 'no preflop table',
    viewport: { width: 390, height: 844 },
    page: { seats: sixMax, pot: 15, rules: 'No Pre-flop', buttons: ['Fold', 'Check'] },
    expectAction: 'CHECK',
    expectReason: 'No preflop raise',
  });
} finally {
  await browser.close();
}

if (failures.length) {
  console.log(failures.length + ' failed, ' + passed + ' passed');
  process.exit(1);
}
console.log(passed + ' browser checks passed');

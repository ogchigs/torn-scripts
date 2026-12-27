// Runs marlin.user.js in real Chromium against a mocked Torn stock page and a mocked api.torn.com.
// Nothing here talks to Torn. Usage: node tests/marlin-harness.mjs
// Screenshots go to $MARLIN_SHOTS (default: the system temp folder).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

// Playwright is resolved the CommonJS way so a global install (NODE_PATH) works too.
const { chromium } = createRequire(import.meta.url)('playwright');

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'marlin.user.js'), 'utf8');
const fixture = JSON.parse(fs.readFileSync(path.join(root, 'tests', 'fixtures', 'marlin', 'stocks.json'), 'utf8')).stocks;
const shots = process.env.MARLIN_SHOTS || path.join(os.tmpdir(), 'marlin-shots');
fs.mkdirSync(shots, { recursive: true });

const KEY = 'AbCdEfGh12345678';
const PDA_KEY = '0123456789ABCDEF';
const DAY = 86400;
const today = Math.floor(Date.now() / 1000 / DAY);
const byAcr = Object.fromEntries(fixture.map((s) => [s.acronym, s]));
const last = (s) => s.closes[s.closes.length - 1];

let passed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) { passed++; return; }
  failures.push(name + (detail !== undefined ? ' -> ' + JSON.stringify(detail) : ''));
  console.log('FAIL ' + name + (detail !== undefined ? ' -> ' + JSON.stringify(detail) : ''));
}

// Mirrors Torn PDA's source preprocessing (Manuito83/torn-pda, userscript_model.dart).
function pdaBuild(text) {
  const body = text.replaceAll('###PDA-APIKEY###', PDA_KEY).replace(/[\u201c\u201d]/g, '"').replace(/[\u2018\u2019]/g, "'");
  return '(function() {const PDA_storage = window.__pdaStorageFactory && window.__pdaStorageFactory("test");' + body + '}());';
}

// Holdings chosen so each verdict has one known case (see the z-scores of the fixture's last day).
function holdings() {
  const h = (acr, lots) => ({
    id: byAcr[acr].id,
    shares: lots.reduce((n, l) => n + l[0], 0),
    bonus: { available: false, increment: 0, progress: 0, frequency: 7 },
    transactions: lots.map((l, i) => ({ id: byAcr[acr].id * 100 + i, shares: l[0], price: +(last(byAcr[acr]) * l[1]).toFixed(2), timestamp: 1700000000 + i })),
  });
  return [
    h('MSG', [[1000000, 0.6], [150000, 0.9]]), // high, 150k above the block  -> SELL 150,000
    h('HRG', [[1000000, 0.5]]),                 // high, exactly one block      -> HOLD, block protected
    h('MUN', [[5000, 1.2]]),                    // high, bought dearer          -> WAIT
    h('TCP', [[10000, 0.8]]),                   // low                          -> WAIT with recovery odds
    h('CBD', [[20000, 0.8]]),                   // middle                       -> HOLD
    h('BAG', [[8000, 0.8]]),                    // nearly high                  -> WATCH
  ];
}

function pageHtml() {
  const rows = fixture.map((s) => (
    '<ul class="stock___ElSDB" id="' + s.id + '">'
    + '<li class="stockName___tyUrN" aria-label="Stock: ' + s.name.replace(/&/g, '&amp;') + '"><img src="/images/v2/stock-market/logos/' + s.acronym + '.svg" alt="">' + s.name.replace(/&/g, '&amp;') + '</li>'
    + '<li class="stockPrice___WCQuw"><span class="price___CTjJE">$' + last(s).toFixed(2) + '</span></li>'
    + '<li class="stockOwned___eXJed"><p class="count___rsAWM">None</p></li>'
    + '<li class="stockDividend___u5vPF">-</li></ul>'
    + '<div class="stockDropdown___Y4Jzi" hidden></div>'
  )).join('');
  return '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Stock Market | TORN</title><style>'
    + 'body{margin:0;background:#191919;color:#ddd;font:13px Arial,sans-serif}#mainContainer{max-width:976px;margin:0 auto;padding:10px}'
    + 'h4{font-size:18px;margin:8px 0 12px}ul[class*=stock___]{display:flex;list-style:none;margin:0;padding:0 10px;height:44px;align-items:center;background:#333;border-bottom:1px solid #222}'
    + 'ul[class*=stock___] li{flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}li[class*=stockName___]{flex:2}img{width:0;height:0}'
    + '</style></head><body class="dark-mode"><div id="mainContainer"><h4>Stock Market</h4><div id="stockmarketroot"><div class="stockMarket___iB18v" id="list">'
    + rows + '</div></div></div><script>window.__listHtml=document.getElementById("list").innerHTML;'
    + 'window.__rerender=function(){document.getElementById("list").innerHTML=window.__listHtml;};</script></body></html>';
}

async function scenario(browser, opts) {
  const o = Object.assign({ viewport: { width: 1280, height: 800 }, key: KEY, pda: false, hidden: false, api: null, mobile: false, scale: 1 }, opts);
  const context = await browser.newContext({ viewport: o.viewport, deviceScaleFactor: o.scale, isMobile: o.mobile, hasTouch: o.mobile });
  const calls = [];
  const errors = [];
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'content-type': 'application/json' };

  await context.route('https://www.torn.com/**', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: pageHtml() }));
  await context.route('https://api.torn.com/**', (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const url = new URL(req.url());
    const call = { method: req.method(), path: url.pathname, search: url.search, auth: req.headers().authorization || '' };
    calls.push(call);
    let body;
    if (o.api) body = o.api(call);
    if (body === undefined) {
      const m = /^\/v2\/torn\/(\d+)\/stocks$/.exec(url.pathname);
      if (url.pathname === '/v2/torn/stocks') {
        body = { stocks: fixture.map((s) => ({ id: s.id, name: s.name, acronym: s.acronym, images: {}, market: { price: last(s), cap: 1, shares: 1, investors: 1 },
          bonus: { passive: s.passive, frequency: 7, requirement: s.requirement, description: s.benefit } })) };
      } else if (url.pathname === '/v2/user/stocks') {
        body = { stocks: holdings() };
      } else if (m) {
        const s = fixture.find((x) => x.id === Number(m[1]));
        const n = s.closes.length;
        body = { stocks: { id: s.id, chart: { performance: {}, history: s.closes.map((p, i) => ({ price: p, change: 0, timestamp: (today - (n - 1 - i)) * DAY + 60 })) } } };
      } else {
        body = { error: { code: 23, error: 'Unknown endpoint in harness' } };
      }
    }
    return route.fulfill({ status: 200, headers: cors, body: JSON.stringify(body) });
  });
  await context.route('https://deepwater-discord-bot.grassyknoll.workers.dev/**', (route) => route.abort());

  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(String(e && e.message)));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|net::ERR/.test(m.text())) errors.push(m.text()); });
  await page.addInitScript(({ key, hidden, pda }) => {
    if (key) localStorage.setItem('marlin_api_key', JSON.stringify(key));
    if (hidden) Object.defineProperty(Document.prototype, 'visibilityState', { get: () => 'hidden' });
    if (pda) {
      window.PDA_httpGet = (url, headers) => fetch(url, { headers: headers || {} })
        .then((r) => r.text().then((t) => ({ status: r.status, responseText: t })));
    }
  }, { key: o.key, hidden: o.hidden, pda: o.pda });
  await page.goto('https://www.torn.com/page.php?sid=stocks');
  await page.clock.install();
  await page.addScriptTag({ content: o.pda ? pdaBuild(source) : source });

  const advance = async (ms) => {
    for (let t = 0; t < ms; t += 2700) {
      await page.clock.runFor(2700);
      await page.waitForTimeout(25);
    }
  };
  const strips = () => page.$$eval('.marlin-strip', (els) => els.map((e) => ({
    id: Number(e.getAttribute('data-marlin-stock')), verdict: e.getAttribute('data-verdict'), level: e.getAttribute('data-level'), text: e.textContent,
    nextIsRow: !!e.nextElementSibling && e.nextElementSibling.id === e.getAttribute('data-marlin-stock'),
  })));
  return { context, page, calls, errors, advance, strips };
}

const stripFor = (list, acr) => list.find((s) => s.id === byAcr[acr].id) || {};

const browser = await chromium.launch();
try {
  // ------------------------------------------------------------ A: desktop, Tampermonkey-like (fetch transport)
  {
    const s = await scenario(browser, { scale: 2 });
    await s.advance(110000);
    const calls = s.calls;
    check('A every API call is a GET', calls.length > 0 && calls.every((c) => c.method === 'GET'), calls.filter((c) => c.method !== 'GET'));
    check('A every API call is tagged comment=Marlin', calls.every((c) => /[?&]comment=Marlin\b/.test(c.search)));
    check('A the key travels in the Authorization header, not the URL', calls.every((c) => c.auth === 'ApiKey ' + KEY && !/key=/.test(c.search)), calls[0]);
    const hist = calls.filter((c) => /^\/v2\/torn\/\d+\/stocks$/.test(c.path));
    check('A one history call per stock', hist.length === fixture.length, hist.length);
    check('A history asks for the year chart', hist.every((c) => /cat=year/.test(c.search)));
    check('A prices and holdings were fetched', calls.some((c) => c.path === '/v2/torn/stocks') && calls.some((c) => c.path === '/v2/user/stocks'));
    check('A stays under 30 calls a minute overall', calls.length <= 30 * 2 + 5, calls.length);

    let st = await s.strips();
    check('A one strip per stock row', st.length === fixture.length && new Set(st.map((x) => x.id)).size === fixture.length, st.length);
    check('A each strip sits directly above its row', st.every((x) => x.nextIsRow));
    const rowsOk = await s.page.$$eval("#stockmarketroot ul[class*='stock___']", (rows) => rows.every((r) => r.nextElementSibling && /stockDropdown___/.test(r.nextElementSibling.className)));
    check('A each row is still followed by its own dropdown', rowsOk);

    check('A MSG says SELL 150,000', stripFor(st, 'MSG').verdict === 'SELL' && /SELL 150,000/.test(stripFor(st, 'MSG').text), stripFor(st, 'MSG'));
    check('A MSG shows the profit', /\+\$[\d.]+m profit/.test(stripFor(st, 'MSG').text || ''), stripFor(st, 'MSG').text);
    check('A HRG block is protected', stripFor(st, 'HRG').verdict === 'HOLD' && /block protected/.test(stripFor(st, 'HRG').text), stripFor(st, 'HRG'));
    check('A MUN waits instead of selling at a loss', stripFor(st, 'MUN').verdict === 'WAIT', stripFor(st, 'MUN'));
    check('A TCP is low and waits with recovery odds', stripFor(st, 'TCP').verdict === 'WAIT' && stripFor(st, 'TCP').level === 'LOW' && /chance higher in 7d/.test(stripFor(st, 'TCP').text), stripFor(st, 'TCP'));
    check('A CBD holds', stripFor(st, 'CBD').verdict === 'HOLD', stripFor(st, 'CBD'));
    check('A BAG is on watch', stripFor(st, 'BAG').verdict === 'WATCH', stripFor(st, 'BAG'));
    check('A a stock you do not hold shows its level only', stripFor(st, 'PRN').verdict === 'NONE' && stripFor(st, 'PRN').level === 'HIGH', stripFor(st, 'PRN'));

    check('A launcher shows one sell signal', (await s.page.textContent('#marlin-host .launcher .count')).trim() === '1');
    check('A panel starts closed', await s.page.$eval('#marlin-host .panel', (p) => p.hidden));
    await s.page.screenshot({ path: path.join(shots, 'desktop-rows.png') });
    await s.page.click('#marlin-host .launcher');
    check('A launcher opens the panel', await s.page.$eval('#marlin-host .panel', (p) => !p.hidden));
    const sellCards = await s.page.$$eval('#marlin-host .card[data-verdict="SELL"]', (els) => els.map((e) => ({ id: Number(e.getAttribute('data-stock')), text: e.textContent })));
    check('A sell list has exactly the MSG card', sellCards.length === 1 && sellCards[0].id === byAcr.MSG.id, sellCards.map((c) => c.id));
    check('A sell card states shares, profit and proceeds', /150,000/.test(sellCards[0].text) && /profit/.test(sellCards[0].text) && /after fee/.test(sellCards[0].text), sellCards[0].text);
    check('A profit is worked out on the newest purchase, which Torn sells first', sellCards[0].text.includes('bought at $' + (last(byAcr.MSG) * 0.9).toFixed(2)), sellCards[0].text);
    check('A the launcher steps aside while the panel is open', !(await s.page.isVisible('#marlin-host .launcher')));
    check('A watch card for BAG', await s.page.$('#marlin-host .card[data-verdict="WATCH"][data-stock="' + byAcr.BAG.id + '"]') !== null);
    const rest = await s.page.$$eval('#marlin-host .rest-row', (els) => els.map((e) => Number(e.getAttribute('data-stock'))));
    check('A the other holdings are listed', [byAcr.HRG.id, byAcr.MUN.id, byAcr.TCP.id, byAcr.CBD.id].every((id) => rest.includes(id)), rest);
    await s.page.screenshot({ path: path.join(shots, 'desktop-sell-list.png') });

    await s.page.click('#marlin-host button[data-tab="all"]');
    check('A all-stocks tab lists every stock', (await s.page.$$('#marlin-host details.stock')).length === fixture.length);
    await s.page.click('#marlin-host details.stock[data-stock="' + byAcr.MSG.id + '"] summary');
    const detail = await s.page.textContent('#marlin-host details.stock[data-stock="' + byAcr.MSG.id + '"]');
    check('A stock detail shows 3, 7 and 14 day forecasts and the track record', /3 days/.test(detail) && /7 days/.test(detail) && /14 days/.test(detail) && /times/.test(detail), detail);
    await s.page.screenshot({ path: path.join(shots, 'desktop-all-stocks.png') });

    // Torn re-renders the list: strips must come back once each.
    await s.page.evaluate(() => window.__rerender());
    check('A re-render wipes the strips', (await s.strips()).length === 0);
    await s.advance(2700);
    st = await s.strips();
    check('A strips return after a re-render, one per row', st.length === fixture.length && st.every((x) => x.nextIsRow), st.length);
    await s.page.evaluate(() => { const r = document.getElementById('3'); r.parentNode.appendChild(r); });
    await s.advance(2700);
    st = await s.strips();
    check('A a moved row keeps one strip and leaves no orphan', st.length === fixture.length && st.every((x) => x.nextIsRow), st.filter((x) => !x.nextIsRow));

    // Clicking a strip opens that stock.
    await s.page.click('#marlin-host .close');
    await s.page.click('.marlin-strip[data-marlin-stock="' + byAcr.HRG.id + '"]');
    check('A clicking a strip opens that stock in the panel', await s.page.$eval('#marlin-host details.stock[data-stock="' + byAcr.HRG.id + '"]', (d) => d.open));

    // Settings.
    await s.page.$eval('#marlin-host .body', (b) => { b.scrollTop = 400; });
    await s.page.click('#marlin-host button[data-tab="settings"]');
    await s.page.uncheck('#marlin-host input[name="protect"]');
    await s.advance(2700);
    st = await s.strips();
    check('A with protection off the block is offered and flagged', stripFor(st, 'HRG').verdict === 'SELL' && /breaks benefit block/.test(stripFor(st, 'HRG').text), stripFor(st, 'HRG'));
    await s.page.check('#marlin-host input[name="protect"]');
    await s.page.selectOption('#marlin-host select[name="sensitivity"]', 'aggressive');
    await s.advance(2700);
    st = await s.strips();
    check('A aggressive sensitivity turns the BAG watch into a sell', stripFor(st, 'BAG').verdict === 'SELL', stripFor(st, 'BAG'));
    check('A protection is back on', stripFor(st, 'HRG').verdict === 'HOLD', stripFor(st, 'HRG'));
    await s.page.uncheck('#marlin-host input[name="badges"]');
    await s.advance(2700);
    check('A row badges can be switched off', (await s.strips()).length === 0);
    const saved = await s.page.evaluate(() => JSON.parse(localStorage.getItem('marlin_settings')));
    check('A settings are saved', saved && saved.sensitivity === 'aggressive' && saved.protectBlocks === true && saved.rowBadges === false, saved);
    check('A a new tab starts scrolled to its top', await s.page.$eval('#marlin-host .body', (b) => b.scrollTop) === 0);
    check('A settings tab has a Report a bug button', await s.page.$('#marlin-host [data-bug-report-btn]') !== null);
    await s.page.screenshot({ path: path.join(shots, 'desktop-settings.png') });
    check('A no script errors', s.errors.length === 0, s.errors);
    await s.context.close();
  }

  // ------------------------------------------------------------ B: phone
  {
    const s = await scenario(browser, { viewport: { width: 390, height: 844 }, mobile: true, scale: 2 });
    await s.advance(110000);
    check('B strips on a phone', (await s.strips()).length === fixture.length);
    check('B no sideways scroll from the strips', await s.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await s.page.screenshot({ path: path.join(shots, 'phone-rows.png') });
    await s.page.tap('#marlin-host .launcher');
    const box = await s.page.$eval('#marlin-host .panel', (p) => { const r = p.getBoundingClientRect(); return { hidden: p.hidden, left: r.left, right: r.right, bottom: r.bottom, top: r.top }; });
    check('B panel opens as a full-width sheet inside the screen', !box.hidden && box.left >= 0 && box.right <= 390.5 && box.bottom <= 844.5 && box.top >= 0, box);
    check('B sell card is visible', await s.page.isVisible('#marlin-host .card[data-verdict="SELL"]'));
    await s.page.screenshot({ path: path.join(shots, 'phone-sell-list.png') });
    await s.page.tap('#marlin-host button[data-tab="all"]');
    await s.page.screenshot({ path: path.join(shots, 'phone-all-stocks.png') });
    check('B no script errors', s.errors.length === 0, s.errors);
    await s.context.close();
  }

  // ------------------------------------------------------------ C: hidden tab makes no calls
  {
    const s = await scenario(browser, { hidden: true });
    await s.advance(30000);
    check('C no API calls while the tab is hidden', s.calls.length === 0, s.calls.length);
    check('C no script errors', s.errors.length === 0, s.errors);
    await s.context.close();
  }

  // ------------------------------------------------------------ D: rejected key is dropped
  {
    const s = await scenario(browser, { api: () => ({ error: { code: 2, error: 'Incorrect key' } }) });
    await s.advance(60000);
    check('D a rejected key is deleted', await s.page.evaluate(() => localStorage.getItem('marlin_api_key')) === null);
    check('D calls stop after the key is rejected', s.calls.length <= 2, s.calls.length);
    await s.page.click('#marlin-host .launcher');
    check('D the panel says the key was rejected', /rejected/i.test(await s.page.textContent('#marlin-host .panel')));
    check('D no script errors', s.errors.length === 0, s.errors);
    await s.context.close();
  }

  // ------------------------------------------------------------ E: Torn PDA build with the injected key
  {
    const s = await scenario(browser, { key: '', pda: true, viewport: { width: 390, height: 844 }, mobile: true });
    await s.advance(110000);
    check('E Torn PDA build starts and uses the injected key', s.calls.length > 0 && s.calls.every((c) => c.auth === 'ApiKey ' + PDA_KEY), s.calls[0]);
    const st = await s.strips();
    check('E Torn PDA build draws strips and the sell signal', st.length === fixture.length && stripFor(st, 'MSG').verdict === 'SELL', st.length);
    check('E no script errors', s.errors.length === 0, s.errors);
    await s.context.close();
  }

  // ------------------------------------------------------------ F: no key, then the player saves one
  {
    const s = await scenario(browser, { key: '' });
    await s.advance(15000);
    check('F no key, no calls', s.calls.length === 0, s.calls.length);
    await s.page.click('#marlin-host .launcher');
    check('F the panel asks for a key', /API key/i.test(await s.page.textContent('#marlin-host .panel .body')));
    await s.page.click('#marlin-host button[data-tab="settings"]');
    await s.page.fill('#marlin-host input[name="apikey"]', 'not a key');
    await s.page.click('#marlin-host button[data-act="savekey"]');
    check('F a malformed key is refused', await s.page.evaluate(() => localStorage.getItem('marlin_api_key')) === null && s.calls.length === 0);
    await s.page.fill('#marlin-host input[name="apikey"]', KEY);
    await s.page.click('#marlin-host button[data-act="savekey"]');
    await s.advance(110000);
    check('F saving a key starts the data', s.calls.length > 0 && (await s.strips()).length === fixture.length, s.calls.length);
    check('F no script errors', s.errors.length === 0, s.errors);
    await s.context.close();
  }

  // ------------------------------------------------------------ G: Public-only key
  {
    const s = await scenario(browser, { api: (c) => (c.path === '/v2/user/stocks' ? { error: { code: 16, error: 'Access level of this key is not high enough' } } : undefined) });
    await s.advance(110000);
    await s.page.click('#marlin-host .launcher');
    check('G a Public key gets a clear message', /Limited Access/.test(await s.page.textContent('#marlin-host .panel .body')));
    const st = await s.strips();
    check('G forecasts still work without holdings', st.length === fixture.length && stripFor(st, 'MSG').level === 'HIGH' && stripFor(st, 'MSG').verdict === 'NONE', stripFor(st, 'MSG'));
    check('G holdings are not retried every minute', s.calls.filter((c) => c.path === '/v2/user/stocks').length <= 2);
    check('G no script errors', s.errors.length === 0, s.errors);
    await s.context.close();
  }
} finally {
  await browser.close();
}

console.log('\n' + passed + ' checks passed, ' + failures.length + ' failed. Screenshots: ' + shots);
if (failures.length) process.exit(1);

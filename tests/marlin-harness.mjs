// Runs marlin.user.js in real Chromium against a mocked Torn stock page and a mocked api.torn.com.
// Nothing here talks to Torn. Usage: node tests/marlin-harness.mjs
// Screenshots go to $MARLIN_SHOTS (default: the system temp folder).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

// Playwright is resolved the CommonJS way so a global install (NODE_PATH) works too.
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'marlin.user.js'), 'utf8');
const Core = require(path.join(root, 'marlin.user.js'));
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
    + '</style></head><body class="dark-mode"><div id="mainContainer"><h4>Stock Market</h4>'
    + '<input id="sellAmount" value=""><button id="sellBtn" type="button">Sell</button>'
    + '<div id="stockmarketroot"><div class="stockMarket___iB18v" id="list">'
    + rows + '</div></div></div><script>window.__listHtml=document.getElementById("list").innerHTML;'
    + 'window.__rerender=function(){document.getElementById("list").innerHTML=window.__listHtml;};'
    + 'window.__clicks=0;document.addEventListener("click",function(e){if(e.target&&e.target.id==="sellBtn")window.__clicks++;},true);</script></body></html>';
}

async function scenario(browser, opts) {
  const o = Object.assign({ viewport: { width: 1280, height: 800 }, key: KEY, pda: false, hidden: false, api: null, mobile: false, scale: 1, seed: null, histLimit: 0 }, opts);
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
    if (body === 'ABORT') return route.abort();
    if (body === undefined) {
      const m = /^\/v2\/torn\/(\d+)\/stocks$/.exec(url.pathname);
      if (url.pathname === '/v2/torn/stocks') {
        body = { stocks: fixture.map((s) => ({ id: s.id, name: s.name, acronym: s.acronym, images: {}, market: { price: last(s), cap: 1, shares: 1, investors: 1 },
          bonus: { passive: s.passive, frequency: 7, requirement: s.requirement, description: s.benefit } })) };
      } else if (url.pathname === '/v2/user/stocks') {
        body = { stocks: holdings() };
      } else if (url.pathname === '/v2/user/money') {
        body = { money: { wallet: 250000000 } };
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
  await context.route('https://orcafortorn.com/**', (route) => {
    if (o.orca) return o.orca(route);
    return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ ok: false }) });
  });

  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(String(e && e.message)));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|net::ERR/.test(m.text())) errors.push(m.text()); });
  await page.addInitScript(({ key, hidden, pda, seed, histLimit }) => {
    if (!localStorage.getItem('harness_seeded')) {
      localStorage.setItem('harness_seeded', '1');
      if (key) localStorage.setItem('marlin_api_key', JSON.stringify(key));
      Object.keys(seed || {}).forEach((k) => localStorage.setItem(k, JSON.stringify(seed[k])));
    }
    if (histLimit) {
      const real = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) {
        if (k === 'marlin_hist' && String(v).length > histLimit) throw new DOMException('Quota exceeded', 'QuotaExceededError');
        return real.call(this, k, v);
      };
    }
    if (hidden) Object.defineProperty(Document.prototype, 'visibilityState', { get: () => 'hidden' });
    if (pda) {
      window.PDA_httpGet = (url, headers) => fetch(url, { headers: headers || {} })
        .then((r) => r.text().then((t) => ({ status: r.status, responseText: t })));
    }
  }, { key: o.key, hidden: o.hidden, pda: o.pda, seed: o.seed, histLimit: o.histLimit });
  await page.goto('https://www.torn.com/page.php?sid=stocks');
  await page.clock.install();
  await page.addScriptTag({ content: o.pda ? pdaBuild(source) : source });
  // A fresh page load, as when the player moves to another Torn page. Storage and the clock carry over.
  const reload = async () => {
    await page.goto('https://www.torn.com/page.php?sid=stocks&r=' + Math.random().toString(36).slice(2));
    await page.addScriptTag({ content: o.pda ? pdaBuild(source) : source });
  };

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
  return { context, page, calls, errors, advance, strips, reload };
}

const stripFor = (list, acr) => list.find((s) => s.id === byAcr[acr].id) || {};

// What a previous visit would have left in storage: prices, holdings and a full price history.
function cachedVisit(ageMs, userTag) {
  const at = Date.now() - ageMs;
  const nowSec = Math.floor(Date.now() / 1000);
  const torn = {};
  const hist = {};
  fixture.forEach((s) => {
    torn[s.id] = { id: s.id, name: s.name, acronym: s.acronym, price: last(s), requirement: s.requirement, passive: s.passive, benefit: s.benefit };
    const d = {};
    s.closes.forEach((p, i) => { const day = today - (s.closes.length - 1 - i); d[day] = [day * DAY + 60, p]; });
    hist[s.id] = { d, year: nowSec, month: nowSec };
  });
  const user = Core.parseUserStocks({ stocks: holdings() });
  return {
    marlin_cache: { torn, tornAt: at, user, userAt: at, userTag: userTag || Core.keyTag(KEY), histAt: at },
    marlin_hist: hist,
  };
}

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
    check('A HRG block is protected but shows the sell signal and profit', stripFor(st, 'HRG').verdict === 'BLOCK_SELL' && /block protected/.test(stripFor(st, 'HRG').text) && /SELL SIGNAL/.test(stripFor(st, 'HRG').text), stripFor(st, 'HRG'));
    check('A MUN waits instead of selling at a loss', stripFor(st, 'MUN').verdict === 'WAIT', stripFor(st, 'MUN'));
    check('A TCP is low and waits with recovery odds', stripFor(st, 'TCP').verdict === 'WAIT' && stripFor(st, 'TCP').level === 'LOW' && /chance higher in 7d/.test(stripFor(st, 'TCP').text), stripFor(st, 'TCP'));
    check('A CBD takes profit or holds', stripFor(st, 'CBD').verdict === 'TAKE_PROFIT' || stripFor(st, 'CBD').verdict === 'HOLD', stripFor(st, 'CBD'));
    check('A BAG is on watch', stripFor(st, 'BAG').verdict === 'WATCH', stripFor(st, 'BAG'));
    check('A a stock you do not hold shows Buy or Hold, not a raw HIGH/MID/LOW badge', /^(BUY|NONE)$/.test(stripFor(st, 'PRN').verdict) && !/HIGH|MID|LOW/.test(stripFor(st, 'PRN').text), stripFor(st, 'PRN'));

    check('A launcher shows sell and buy counts', /^\d+S \/ \d+B$/.test((await s.page.textContent('#marlin-host .launcher .count')).trim()), await s.page.textContent('#marlin-host .launcher .count'));
    check('A panel starts closed', await s.page.$eval('#marlin-host .panel', (p) => p.hidden));
    await s.page.screenshot({ path: path.join(shots, 'desktop-rows.png') });
    await s.page.click('#marlin-host .launcher');
    check('A launcher opens the panel', await s.page.$eval('#marlin-host .panel', (p) => !p.hidden));
    check('A buy list tab is present', await s.page.$('#marlin-host button[data-tab="buy"]') !== null);
    check('A feed badge says Torn direct after Orca fallback', /Torn direct/.test(await s.page.textContent('#marlin-host .feed')), await s.page.textContent('#marlin-host .feed'));
    await s.page.click('#marlin-host button[data-tab="buy"]');
    check('A buy list has a budget splitter', await s.page.$('#marlin-host input[name="budget"]') !== null);
    await s.page.click('#marlin-host button[data-tab="sell"]');
    const sellCards = await s.page.$$eval('#marlin-host .card[data-verdict="SELL"]', (els) => els.map((e) => ({ id: Number(e.getAttribute('data-stock')), text: e.textContent })));
    check('A sell list has exactly the MSG card', sellCards.length === 1 && sellCards[0].id === byAcr.MSG.id, sellCards.map((c) => c.id));
    check('A sell card states shares, profit and proceeds', /150,000/.test(sellCards[0].text) && /profit/.test(sellCards[0].text) && /after fee/.test(sellCards[0].text), sellCards[0].text);
    check('A profit is worked out on the newest purchase, which Torn sells first', sellCards[0].text.includes('bought at $' + (last(byAcr.MSG) * 0.9).toFixed(2)), sellCards[0].text);
    check('A the launcher steps aside while the panel is open', !(await s.page.isVisible('#marlin-host .launcher')));
    check('A watch card for BAG', await s.page.$('#marlin-host .card[data-verdict="WATCH"][data-stock="' + byAcr.BAG.id + '"]') !== null);
    const rest = await s.page.$$eval('#marlin-host .rest-row', (els) => els.map((e) => Number(e.getAttribute('data-stock'))));
    check('A the other holdings are listed', [byAcr.MUN.id, byAcr.TCP.id].every((id) => rest.includes(id)), rest);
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
    check('A protection is back on', stripFor(st, 'HRG').verdict === 'BLOCK_SELL' || stripFor(st, 'HRG').verdict === 'HOLD', stripFor(st, 'HRG'));
    await s.page.uncheck('#marlin-host input[name="badges"]');
    await s.advance(2700);
    check('A row badges can be switched off', (await s.strips()).length === 0);
    const saved = await s.page.evaluate(() => JSON.parse(localStorage.getItem('marlin_settings')));
    check('A settings are saved', saved && saved.sensitivity === 'aggressive' && saved.protectBlocks === true && saved.rowBadges === false, saved);
    check('A a new tab starts scrolled to its top', await s.page.$eval('#marlin-host .body', (b) => b.scrollTop) === 0);
    check('A settings tab has a Report a bug button', await s.page.$('#marlin-host [data-bug-report-btn]') !== null);
    await s.page.screenshot({ path: path.join(shots, 'desktop-settings.png') });
    check('A no script errors', s.errors.length === 0, s.errors);
    check('A the page\'s own sell box and button are never touched', await s.page.evaluate(() => document.getElementById('sellAmount').value === '' && window.__clicks === 0));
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
    check('B four tabs fit the phone sheet', (await s.page.$$('#marlin-host nav button')).length === 4);
    await s.page.tap('#marlin-host button[data-tab="sell"]');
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
    check('D calls stop after the key is rejected', s.calls.length <= 3, s.calls.length);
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
    check('G forecasts still work without holdings', st.length === fixture.length && stripFor(st, 'MSG').level === 'HIGH' && /^(BUY|NONE)$/.test(stripFor(st, 'MSG').verdict), stripFor(st, 'MSG'));
    check('G holdings are not retried every minute', s.calls.filter((c) => c.path === '/v2/user/stocks').length <= 2);
    check('G no script errors', s.errors.length === 0, s.errors);
    await s.context.close();
  }

  // ------------------------------------------------------------ H: old cached data is never shown as live advice
  {
    const s = await scenario(browser, { seed: cachedVisit(9 * 3600 * 1000), api: () => 'ABORT' });
    await s.advance(20000);
    const st = await s.strips();
    check('H strips come from the cache', st.length === fixture.length, st.length);
    check('H no SELL or WATCH from 9-hour-old prices', st.every((x) => x.verdict === 'STALE'), st.filter((x) => x.verdict !== 'STALE').slice(0, 3));
    check('H the strip says how old the prices are', /9 h old/.test(stripFor(st, 'MSG').text || ''), stripFor(st, 'MSG').text);
    check('H the launcher shows nothing to sell', !(await s.page.isVisible('#marlin-host .launcher .count')));
    await s.page.click('#marlin-host .launcher');
    check('H the sell list has no SELL card', (await s.page.$$('#marlin-host .card[data-verdict="SELL"]')).length === 0);
    check('H a paused sell list does not claim there is nothing to sell', !/Nothing to sell/.test(await s.page.textContent('#marlin-host .panel .body')));
    check('H the panel explains that advice is paused', /9 h old/.test(await s.page.textContent('#marlin-host .panel .body')), await s.page.textContent('#marlin-host .panel .body'));
    await s.page.screenshot({ path: path.join(shots, 'stale-prices.png') });
    check('H no script errors', s.errors.length === 0, s.errors);
    await s.context.close();
  }

  // ------------------------------------------------------------ I: fresh cache is used at once; another key's holdings are not
  {
    const s = await scenario(browser, { seed: cachedVisit(20000), api: () => 'ABORT' });
    await s.advance(6000);
    check('I a recent visit paints the sell signal before any API answer', stripFor(await s.strips(), 'MSG').verdict === 'SELL', stripFor(await s.strips(), 'MSG'));
    await s.context.close();
    const o = await scenario(browser, { seed: cachedVisit(20000, 'someone-else'), api: () => 'ABORT' });
    await o.advance(6000);
    const st = await o.strips();
    check('I holdings cached under another key are ignored', st.length === fixture.length && st.every((x) => x.verdict !== 'SELL' && x.verdict !== 'WATCH'), stripFor(st, 'MSG'));
    await o.context.close();
  }

  // ------------------------------------------------------------ J: a rate-limit answer is honoured across page loads
  {
    const s = await scenario(browser, { api: () => ({ error: { code: 5, error: 'Too many requests' } }) });
    await s.advance(8000);
    for (let i = 0; i < 4; i++) { await s.reload(); await s.advance(8000); }
    check('J code 5 stops calls for a minute, also on later page loads', s.calls.length <= 3, s.calls.length);
    await s.advance(70000);
    check('J calls resume after the pause', s.calls.length > 2, s.calls.length);
    check('J no script errors', s.errors.length === 0, s.errors);
    await s.context.close();
  }

  // ------------------------------------------------------------ K: a rejected Torn PDA key is not retried on every page
  {
    const s = await scenario(browser, { key: '', pda: true, api: () => ({ error: { code: 2, error: 'Incorrect key' } }) });
    await s.advance(8000);
    for (let i = 0; i < 4; i++) { await s.reload(); await s.advance(8000); }
    check('K the rejected Torn PDA key is left alone on later page loads', s.calls.length <= 3, s.calls.length);
    await s.page.click('#marlin-host .launcher');
    check('K the panel still says the key was rejected', /rejected/i.test(await s.page.textContent('#marlin-host .panel')));
    check('K no script errors', s.errors.length === 0, s.errors);
    await s.context.close();
  }

  // ------------------------------------------------------------ L: a Public key's failed holdings read is not repeated on every page
  {
    const s = await scenario(browser, { api: (c) => (c.path === '/v2/user/stocks' ? { error: { code: 16, error: 'Access level of this key is not high enough' } } : undefined) });
    await s.advance(8000);
    for (let i = 0; i < 4; i++) { await s.reload(); await s.advance(8000); }
    check('L holdings are asked for once, not on every page load', s.calls.filter((c) => c.path === '/v2/user/stocks').length === 1, s.calls.filter((c) => c.path === '/v2/user/stocks').length);
    await s.page.click('#marlin-host .launcher');
    check('L the Limited Access message survives the page load', /Limited Access/.test(await s.page.textContent('#marlin-host .panel .body')));
    await s.context.close();
  }

  // ------------------------------------------------------------ M: the 30-a-minute cap is shared by tabs and page loads
  {
    const now = Date.now();
    const s = await scenario(browser, { seed: { marlin_net: { calls: Array.from({ length: 30 }, (_, i) => now - i * 100) } } });
    await s.advance(30000);
    check('M no calls while 30 were made in the last minute', s.calls.length === 0, s.calls.length);
    await s.advance(45000);
    check('M calls start again once the minute has passed', s.calls.length > 0, s.calls.length);
    await s.context.close();
  }

  // ------------------------------------------------------------ N: a device that cannot store the full history
  {
    const s = await scenario(browser, { histLimit: 80000 });
    await s.advance(125000);
    const stored = await s.page.evaluate(() => localStorage.getItem('marlin_hist'));
    check('N a shorter history is saved when the full one does not fit', !!stored && stored.length <= 80000 && Object.keys(JSON.parse(stored)).length === fixture.length, stored ? stored.length : null);
    await s.page.click('#marlin-host .launcher');
    check('N the panel says storage is short', /storage/i.test(await s.page.textContent('#marlin-host .panel')), await s.page.textContent('#marlin-host .panel header'));
    const before = s.calls.length;
    await s.reload();
    await s.advance(40000);
    const again = s.calls.slice(before).filter((c) => /^\/v2\/torn\/\d+\/stocks$/.test(c.path)).length;
    check('N the history is not downloaded again on the next page', again === 0, again);
    check('N the sell signal still works', stripFor(await s.strips(), 'MSG').verdict === 'SELL', stripFor(await s.strips(), 'MSG'));
    check('N no script errors', s.errors.length === 0, s.errors);
    await s.context.close();
  }

  // ------------------------------------------------------------ O: a held stock with too little price history
  {
    const id = byAcr.MSG.id;
    const s = await scenario(browser, { api: (c) => (c.path === '/v2/torn/' + id + '/stocks'
      ? { stocks: { id, chart: { performance: {}, history: byAcr.MSG.closes.slice(-10).map((p, i) => ({ price: p, change: 0, timestamp: (today - (9 - i)) * DAY + 60 })) } } }
      : undefined) });
    await s.advance(110000);
    const msg = stripFor(await s.strips(), 'MSG');
    check('O ten days of history gives no signal and no SELL', msg.verdict === 'NODATA' && /history/i.test(msg.text), msg);
    check('O MSG itself is not counted as a sell', stripFor(await s.strips(), 'MSG').verdict === 'NODATA');
    await s.context.close();
  }

  // ------------------------------------------------------------ P: moving between pages does not rewrite the stored history
  {
    const seed = cachedVisit(20000);
    const s = await scenario(browser, { seed, api: (c) => (c.path === '/v2/torn/stocks'
      ? { stocks: fixture.map((x) => ({ id: x.id, name: x.name, acronym: x.acronym, market: { price: Math.round(last(x) * 100.1) / 100 }, bonus: { passive: x.passive, frequency: 7, requirement: x.requirement, description: x.benefit } })) }
      : undefined) });
    const before = await s.page.evaluate(() => localStorage.getItem('marlin_hist'));
    await s.advance(70000);
    check('P new prices arrived', s.calls.some((c) => c.path === '/v2/torn/stocks'));
    await s.reload();
    await s.advance(6000);
    check('P leaving a page does not rewrite the history saved a moment ago', await s.page.evaluate(() => localStorage.getItem('marlin_hist')) === before);
    await s.advance(11 * 60 * 1000);
    const after = JSON.parse(await s.page.evaluate(() => localStorage.getItem('marlin_hist')));
    check('P the new close is saved within ten minutes', after[byAcr.MSG.id].d[today][1] === Math.round(last(byAcr.MSG) * 100.1) / 100, after[byAcr.MSG.id].d[today]);
    check('P no script errors', s.errors.length === 0, s.errors);
    await s.context.close();
  }

  // ------------------------------------------------------------ Q: a fresh Orca feed replaces the 70 Torn chart downloads
  {
    const nowSec = Math.floor(Date.now() / 1000);
    const orcaCalls = [];
    const s = await scenario(browser, {
      orca: (route) => {
        const req = route.request();
        orcaCalls.push({ url: req.url(), auth: req.headers().authorization || '', key: /[?&]key=/.test(req.url()) });
        const url = new URL(req.url());
        const cors = { 'access-control-allow-origin': '*', 'content-type': 'application/json' };
        if (url.pathname === '/api/stocks') {
          return route.fulfill({ status: 200, headers: cors, body: JSON.stringify({
            ok: true, updatedAt: nowSec, source: 'orca',
            stocks: fixture.map((x) => ({
              id: x.id, acronym: x.acronym, name: x.name, price: last(x),
              benefit: { type: x.passive ? 'passive' : 'active', frequency: 7, requirement: x.requirement, description: x.benefit, blockCost: last(x) * x.requirement, cashValue: null, annualYield: null },
              signal: { z: 0, mean: last(x), sd: 1, days: 30, change1y: 0.01, sellTriggerPrice: last(x) * 1.02 },
            })),
          }) });
        }
        if (url.pathname === '/api/stocks/history') {
          const stocks = {};
          fixture.forEach((x) => {
            stocks[x.id] = x.closes.map((p, i) => [today - (x.closes.length - 1 - i), p]);
          });
          return route.fulfill({ status: 200, headers: cors, body: JSON.stringify({ ok: true, updatedAt: nowSec, days: 365, stocks }) });
        }
        return route.fulfill({ status: 404, headers: cors, body: '{}' });
      },
    });
    await s.advance(20000);
    check('Q Orca prices skip Torn chart downloads', s.calls.filter((c) => /^\/v2\/torn\/\d+\/stocks$/.test(c.path)).length === 0, s.calls.filter((c) => /^\/v2\/torn\/\d+\/stocks$/.test(c.path)).length);
    check('Q holdings still come from Torn with the player key', s.calls.some((c) => c.path === '/v2/user/stocks' && c.auth === 'ApiKey ' + KEY));
    check('Q Orca requests never carry the Torn key', orcaCalls.length > 0 && orcaCalls.every((c) => !c.auth && !c.key), orcaCalls);
    await s.page.click('#marlin-host .launcher');
    check('Q feed badge says Orca', /Orca/.test(await s.page.textContent('#marlin-host .feed')), await s.page.textContent('#marlin-host .feed'));
    check('Q no script errors', s.errors.length === 0, s.errors);
    await s.context.close();
  }

  // ------------------------------------------------------------ S: thin Orca history still falls back to Torn charts
  {
    const nowSec = Math.floor(Date.now() / 1000);
    const s = await scenario(browser, {
      orca: (route) => {
        const url = new URL(route.request().url());
        const cors = { 'access-control-allow-origin': '*', 'content-type': 'application/json' };
        if (url.pathname === '/api/stocks') {
          return route.fulfill({ status: 200, headers: cors, body: JSON.stringify({
            ok: true, updatedAt: nowSec, source: 'orca',
            stocks: fixture.map((x) => ({
              id: x.id, acronym: x.acronym, name: x.name, price: last(x),
              benefit: { type: x.passive ? 'passive' : 'active', frequency: 7, requirement: x.requirement, description: x.benefit, blockCost: last(x) * x.requirement, cashValue: null, annualYield: null },
            })),
          }) });
        }
        if (url.pathname === '/api/stocks/history') {
          const stocks = {};
          fixture.forEach((x) => { stocks[x.id] = [[today, last(x)]]; });
          return route.fulfill({ status: 200, headers: cors, body: JSON.stringify({ ok: true, updatedAt: nowSec, days: 365, stocks }) });
        }
        return route.fulfill({ status: 404, headers: cors, body: '{}' });
      },
    });
    await s.advance(20000);
    const hist = s.calls.filter((c) => /^\/v2\/torn\/\d+\/stocks$/.test(c.path));
    check('S one-day Orca history still downloads Torn charts', hist.length > 0, hist.length);
    check('S no script errors', s.errors.length === 0, s.errors);
    await s.context.close();
  }

  // ------------------------------------------------------------ R: Marlin stays off every page except the stock market
  {
    const s = await scenario(browser, {});
    await s.page.goto('https://www.torn.com/profiles.php?XID=1');
    const callsBeforeProfile = s.calls.length;
    await s.page.addScriptTag({ content: source });
    await s.advance(8000);
    check('R no launcher on a profile page', await s.page.$('#marlin-host') === null);
    check('R no Torn API calls from a profile page', s.calls.length === callsBeforeProfile, s.calls.length - callsBeforeProfile);
    await s.page.goto('https://www.torn.com/page.php?sid=stocks&from=profile#top');
    await s.page.addScriptTag({ content: source });
    await s.advance(8000);
    check('R launcher appears on the stock page with extra query and hash', await s.page.$('#marlin-host .launcher') !== null);
    check('R no script errors', s.errors.length === 0, s.errors);
    await s.context.close();
  }
} finally {
  await browser.close();
}

console.log('\n' + passed + ' checks passed, ' + failures.length + ' failed. Screenshots: ' + shots);
if (failures.length) process.exit(1);

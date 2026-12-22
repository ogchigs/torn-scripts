// Checks the remembered-key flow in Chromium with simulated Torn responses (invented data):
// type the key once, reload the page, reopen: the desk must sign in without typing.
// Also checks that the 10-minute session renews itself, that Forget key removes the key,
// and that a key Torn rejects is dropped. Usage: node tests/key-check.js [gm|local|pda]
'use strict';
const fs = require('fs'), path = require('path');
const { chromium } = require('playwright');
const { catalog } = require('./fixtures');
const MODE = process.argv[2] || 'gm';
const script = fs.readFileSync(path.join(__dirname, '..', '..', 'gk-company-desk.user.js'), 'utf8')
  .replace(/###PDA-APIKEY###/g, MODE === 'pda' ? 'abcdefghABCDEFGH' : '###PDA-APIKEY###'); // what Torn PDA does
const company = { ID: 5, name: 'Test Candles', company_type: 8, director: 1, rating: 6, employees_hired: 0, employees_capacity: 10, daily_income: 0, weekly_income: 0, employees: {} };
let rejectKey = false, calls = 0;
const api = {
  'user/?selections=profile': { player_id: 1, name: 'Director', faction: { faction_id: 14821 }, job: { position: 'Director', company_id: 5, company_type: 8 } },
  'torn/?selections=companies': catalog,
  'company/5?selections=profile&': { company },
  'company/5?selections=profile,detailed,employees,stock': { company, company_detailed: { ID: 5, company_funds: 1, trains_available: 0 }, company_employees: {}, company_stock: {} },
};
const statusIs = (page, re) => page.waitForFunction(r => new RegExp(r).test(document.getElementById('gk-company-status')?.textContent || ''), re.source, { timeout: 8000 });
let PAGE, STEP = 0; const fail = async m => { const s = PAGE ? await PAGE.textContent('#gk-company-status').catch(() => '?') : ''; console.error('KEY CHECK FAILED (' + MODE + '): step ' + STEP + ': ' + m + ' / status: ' + s); process.exit(1); };

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage(); PAGE = page;
  await page.clock.install({ time: new Date('2026-12-06T20:00:00Z') }); // after the close has settled
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('https://www.torn.com/**', r => r.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body><p>Torn</p></body></html>' }));
  await page.exposeFunction('__api', url => {
    calls++;
    if (rejectKey) return JSON.stringify({ error: { code: 2, error: 'Incorrect key' } });
    const k = Object.keys(api).sort((a, b) => b.length - a.length).find(p => url.includes(p));
    return JSON.stringify(k ? api[k] : { error: { code: 99, error: 'unmocked' } });
  });
  await page.addInitScript(mode => {
    window.GM_xmlhttpRequest = o => { window.__api(o.url).then(body => o.onload({ status: 200, responseText: body, finalUrl: o.url })); return { abort() {} }; };
    if (mode === 'gm') { // manager storage, kept apart from the page's own storage
      const P = '__gm:';
      window.GM_getValue = (k, d) => { const v = localStorage.getItem(P + k); return v === null ? d : v; };
      window.GM_setValue = (k, v) => localStorage.setItem(P + k, v);
      window.GM_deleteValue = k => localStorage.removeItem(P + k);
    }
  }, MODE);
  const boot = async () => { await page.goto('https://www.torn.com/companies.php'); await page.addScriptTag({ content: script }); };
  const stored = () => page.evaluate(m => localStorage.getItem((m === 'gm' ? '__gm:' : '') + 'gk-company-desk:key'), MODE);
  const KEY = 'abcdefghABCDEFGH';

  if (MODE === 'pda') { // PDA supplies the key: the very first open signs in, nothing stored by the desk.
    await boot();
    // With the desk closed, the settled close is recorded in the background (same 4 reads).
    await page.waitForFunction(() => /^\d{4}-\d{2}-\d{2}$/.test(localStorage.getItem('gk-company-desk:bg-day') || ''), null, { timeout: 8000 }).catch(() => fail('background run did not record the close'));
    await page.waitForTimeout(500);
    if (calls !== 4) await fail('background run made ' + calls + ' calls, expected 4');
    const bgCalls = calls;
    await page.click('#gk-company-launch');
    await statusIs(page, /Verified director/);
    if (await stored()) fail('PDA key was copied into storage');
    if (calls - bgCalls > 3) await fail('opening after a background run re-read the catalogue (' + (calls - bgCalls) + ' calls)');
    // Same TCT day: a new page load does not read again.
    await page.click('#gk-company-desk button:has-text("×")').catch(() => {});
    const before = calls; await boot(); await page.waitForTimeout(1500);
    if (calls !== before) await fail('background read twice on the same day');
    if (errors.length) fail('page errors: ' + errors.join(' | '));
    console.log(JSON.stringify({ mode: MODE, ok: true }));
    await browser.close(); return;
  }
  STEP = 1; // 1. First use: type the key once.
  await boot();
  await page.click('#gk-company-launch');
  if (!(await page.isChecked('#gk-company-desk input[type=checkbox]'))) fail('Remember is not ticked by default');
  await page.fill('#gk-company-desk input[type=password]', KEY);
  await page.click('text=Verify and open');
  await statusIs(page, /Verified director/);
  if (await stored() !== KEY) fail('key was not saved after verifying');

  STEP = 2; // 2. New page load, open the desk: no typing.
  await boot();
  await page.click('#gk-company-launch');
  await statusIs(page, /Verified director/);
  if (await page.$('#gk-company-desk input[type=password]')) fail('key screen shown on second open');

  STEP = 3; // 3. Session renews itself instead of locking.
  await page.click('#gk-company-desk .gkc-nav button:has-text("Reports")');
  const before = calls;
  await page.clock.fastForward(11 * 60 * 1000);
  await statusIs(page, /Verified director/);
  if (calls <= before) fail('session did not renew');
  if (await page.$('#gk-company-desk input[type=password]')) fail('locked instead of renewing');
  const tabAfter = await page.$eval('#gk-company-desk .gkc-nav button[aria-pressed="true"]', b => b.textContent);
  if (tabAfter !== 'Reports') fail('renewal moved the desk to ' + tabAfter);
  // A tap after expiry (timer missed, e.g. tab was in the background) renews too.
  const before2 = calls;
  await page.clock.fastForward(11 * 60 * 1000);
  await page.click('#gk-company-desk .gkc-nav button:has-text("Team")');
  await statusIs(page, /Verified director/);
  if (calls <= before2 || await page.$('#gk-company-desk input[type=password]')) fail('tap after expiry did not renew');

  STEP = 4; // 4. Forget key removes it and stops automatic sign-in.
  await page.click('#gk-company-desk button:has-text("Forget key")');
  await statusIs(page, /removed from this device/);
  if (await stored()) fail('Forget key left the key stored');
  await boot();
  await page.click('#gk-company-launch');
  await page.waitForSelector('#gk-company-desk input[type=password]');
  await page.waitForTimeout(300);
  if (/Verified/.test(await page.textContent('#gk-company-status'))) fail('signed in after Forget key');

  STEP = 5; // 5. Sign in again, then Torn rejects the saved key: it is dropped.
  await page.fill('#gk-company-desk input[type=password]', KEY);
  await page.click('text=Verify and open');
  await statusIs(page, /Verified director/);
  rejectKey = true;
  await boot();
  await page.click('#gk-company-launch');
  await statusIs(page, /saved key was removed/);
  if (await stored()) fail('rejected key still stored');
  rejectKey = false;

  STEP = 6; // 6. Unticking Remember: verify works but nothing is stored.
  await page.uncheck('#gk-company-desk input[type=checkbox]');
  await page.fill('#gk-company-desk input[type=password]', KEY);
  await page.click('text=Verify and open');
  await statusIs(page, /Verified director/);
  if (await stored()) fail('key stored with Remember unticked');

  if (errors.length) fail('page errors: ' + errors.join(' | '));
  console.log(JSON.stringify({ mode: MODE, ok: true, tabAfterRenew: tabAfter }));
  await browser.close();
})().catch(e => fail(e.message));

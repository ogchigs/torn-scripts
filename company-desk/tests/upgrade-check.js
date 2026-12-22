// Records a train sale with the original 4.0.0 script, then opens the same browser
// profile with the current script and checks the debt and payment are intact.
'use strict';
const fs = require('fs'), path = require('path'), os = require('os');
const { chromium } = require('playwright');
const oldScript = fs.readFileSync(path.join(__dirname, 'legacy', 'gk-company-desk-4.0.0.legacy.js'), 'utf8');
const newScript = fs.readFileSync(path.join(__dirname, '..', '..', 'gk-company-desk.user.js'), 'utf8');

(async () => {
  // Reuse the harness mock data by evaluating its definitions.
  const { load, catalog } = require('./fixtures'); const t = load(); t.loadCatalog(catalog, 8);
  const staff = [{ id: 101, name: 'Avery', position: 'Quality Controller', manual_labor: 300, intelligence: 1400, endurance: 900, days_in_company: 40, wage: 2500, effectiveness: { total: 95 } }];
  for (const e of staff) e.effectiveness.working_stats = t.roleStatScore(e, e.position);
  const stock = { 'Scented Candle': { cost: 100, rrp: 300, price: 320, in_stock: 40, on_order: 0, sold_amount: 30, sold_worth: 9600 }, 'Tea Light': { cost: 20, rrp: 60, price: 60, in_stock: 10, on_order: 0, sold_amount: 50, sold_worth: 3000 } };
  const company = { ID: 5, name: 'Upgrade Test', company_type: 8, director: 1, rating: 6, employees_hired: 1, employees_capacity: 10, daily_income: 12600, weekly_income: 1 };
  const api = { 'user/?selections=profile': { player_id: 1, name: 'D', faction: { faction_id: 14821 }, job: { job: 'Director', position: 'Director', company_id: 5, company_type: 8 } },
    'torn/?selections=companies': catalog, 'company/5?selections=profile&': { company }, 'company/5?selections=profile,detailed,employees,stock': { company,
      company_detailed: { ID: 5, company_funds: 900000, trains_available: 9, advertising_budget: 1000, efficiency: 95, environment: 96 }, company_employees: { 101: staff[0] }, company_stock: stock } };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gk-profile-'));
  const ctx = await chromium.launchPersistentContext(dir, { viewport: { width: 390, height: 844 } });
  const page = ctx.pages()[0] || await ctx.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.route('https://www.torn.com/**', r => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }));
  await page.exposeFunction('__api', url => { const k = Object.keys(api).sort((a, b) => b.length - a.length).find(p => url.includes(p)); return JSON.stringify(api[k] || { error: { code: 99 } }); });
  await ctx.addInitScript(() => { window.GM_xmlhttpRequest = o => { window.__api(o.url).then(b => o.onload({ status: 200, responseText: b, finalUrl: o.url })); return { abort() {} }; }; });
  const open = async script => {
    await page.goto('https://www.torn.com/companies.php'); await page.addScriptTag({ content: script });
    await page.click('#gk-company-launch'); await page.fill('#gk-company-desk input[type=password]', 'abcdefghABCDEFGH'); await page.click('text=Verify and open');
    await page.waitForFunction(() => /Verified director/.test(document.getElementById('gk-company-status')?.textContent || ''), null, { timeout: 8000 });
    await page.click('#gk-company-desk .gkc-nav button:has-text("Trains")');
  };
  await open(oldScript);
  await page.click('text=Record a sale');
  await page.fill('#gk-company-desk label:has-text("Buyer name") input', 'Legacy Buyer');
  await page.fill('#gk-company-desk label:has-text("Trains bought") input', '12');
  await page.fill('#gk-company-desk label:has-text("Price per train") input', '400000');
  await page.click('#gk-company-desk button:has-text("Save sale")');
  await page.waitForFunction(() => /Sale saved/.test(document.getElementById('gk-company-status')?.textContent || ''));
  await page.click('#gk-company-desk summary:has-text("Legacy Buyer")');
  await page.fill('#gk-company-desk label:has-text("Payment received") input', '1000000');
  await page.click('#gk-company-desk button:has-text("Log payment")');
  await page.waitForFunction(() => /Payment logged/.test(document.getElementById('gk-company-status')?.textContent || ''));
  const card = () => page.$$eval('#gk-company-desk summary', ns => ns.map(n => n.innerText).find(t => t.startsWith('Legacy Buyer')) || 'MISSING');
  const before = await card();
  await open(newScript);
  const after = await card();
  console.log(JSON.stringify({ before, after, errors }, null, 1));
  await ctx.close();
  process.exit(before === after && after.includes('12 owed') && after.includes('$3,800,000 unpaid') ? 0 : 1);
})().catch(e => { console.error('FAILED', e.message); process.exit(1); });

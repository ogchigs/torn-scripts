// Drives the real userscript in Chromium at phone size against simulated Torn API
// responses (invented data). Usage: node test/ui-harness.js <outDir>
'use strict';
const fs = require('fs'), path = require('path');
const { chromium } = require('playwright');
const { load, catalog } = require('./fixtures');
const out = process.argv[2] || '/tmp/gk-ui';
fs.mkdirSync(out, { recursive: true });

// SERVICE=1: a Law Firm (no stock lines) instead of the Candle Shop, to check another industry.
const SERVICE = process.env.SERVICE === '1', TYPE = SERVICE ? 2 : 8;
const t = load(); t.loadCatalog(catalog, TYPE);
const staff = [
  { id: 101, name: 'Avery', position: 'Quality Control', manual_labor: 300, intelligence: 1400, endurance: 900, days_in_company: 40, wage: 2500, effectiveness: { total: 95, addiction: -4 } },
  { id: 102, name: 'Blake', position: 'Sales Assistant', manual_labor: 900, intelligence: 200, endurance: 1600, days_in_company: 12, wage: 2000, effectiveness: { total: 101 } },
  { id: 103, name: 'Casey', position: 'Trainer', manual_labor: 1300, intelligence: 1100, endurance: 100, days_in_company: 2, wage: 3000, effectiveness: { total: 98 } },
];
if (SERVICE) for (const e of staff) { e.position = 'Lawyer'; e.manual_labor = 100; e.intelligence = 1500 + e.id; e.endurance = 900; }
for (const e of staff) e.effectiveness.working_stats = t.roleStatScore(e, e.position);
const stock = SERVICE ? {} : { 'Scented Candle': { cost: 100, rrp: 300, price: 320, in_stock: 40, on_order: 0, sold_amount: 30, sold_worth: 9600 },
  'Tea Light': { cost: 20, rrp: 60, price: 60, in_stock: 0, on_order: 0, sold_amount: 50, sold_worth: 3000 } };
const MEMBER = process.env.MEMBER === '1';
const company = { ID: 5, name: 'Magic Test Candles', company_type: TYPE, director: MEMBER ? 2 : 1, rating: 6, employees_hired: 3, employees_capacity: 10,
  daily_income: 12600, weekly_income: 88000, daily_customers: 80, employees: Object.fromEntries(staff.map(e => [e.id, { name: e.name, position: e.position }])) };
const api = {
  'user/?selections=profile': { player_id: 1, name: 'Director', faction: { faction_id: 14821 }, job: { position: 'Director', company_id: 5, company_type: TYPE } },
  'torn/?selections=companies': catalog,
  'company/5?selections=profile&': { company },
  'company/5?selections=profile,detailed,employees,stock': { company, company_detailed: { ID: 5, company_funds: 900000, trains_available: 20, advertising_budget: 1000, efficiency: 95, environment: 96, popularity: 90, upgrades: { storage_space: 600 } },
    company_employees: Object.fromEntries(staff.map(e => [e.id, e])), company_stock: stock },
  // Company news (v2), timestamps relative to now: daily reports for the last 12 days, training, staff and funds.
  'v2/company/news?cat=main': { news: Array.from({ length: 12 }, (_, i) => { const d = new Date(Date.now() - (i + 1) * 86400000); d.setUTCHours(18, 8, 0, 0);
    return { id: 'r' + i, timestamp: Math.floor(d / 1000), text: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d.getUTCDay()] + ' report: We had a total of 80 customers and made a gross income of $' + (11000 + i * 100).toLocaleString('en-US') + '.' }; }), _metadata: { links: {} } },
  'v2/company/news?cat=training': { news: [1, 2, 3].map(i => ({ id: 't' + i, timestamp: Math.floor(Date.now() / 1000) - 3600 - i, text: 'Cleaner <a href = "http://www.torn.com/profiles.php?XID=12">Blake</a> has been trained by the director' })), _metadata: { links: {} } },
  'v2/company/news?cat=employees': { news: [{ id: 'e1', timestamp: Math.floor(Date.now() / 1000) - 7200, text: '<a href = "http://www.torn.com/profiles.php?XID=1">Director</a> has accepted <a href = "http://www.torn.com/profiles.php?XID=13">Casey</a>\'s application to join the Company' }], _metadata: { links: {} } },
  'v2/company/news?cat=funds': { news: [{ id: 'f1', timestamp: Math.floor(Date.now() / 1000) - 9000, text: '<a href = "http://www.torn.com/profiles.php?XID=1">Director</a> has made a deposit of $250,000 to the company funds' }], _metadata: { links: {} } },
  'v2/company/applications': { applications: [
    { player: { id: 301, name: 'Applicant One', level: 40, stats: { manual_labor: 2600, intelligence: 300, endurance: 3200 } }, message: 'Hi', expires_at: 1767225600, status: 'active' },
    { player: { id: 302, name: 'Applicant Two', level: 12, stats: { manual_labor: 400, intelligence: 900, endurance: 500 } }, message: null, expires_at: 1767225600, status: 'active' } ] },
  'v2/company/snapshot': ['id,name,created_at,days_old,image,type,rating,director_id,employees_hired,employees_capacity,daily_income,daily_customers,weekly_income,weekly_customers,applications_allowed',
    '5,"Magic Test Candles",0,1,,8,6,1,3,10,12600,80,88000,500,1',
    ...[1, 2, 3, 4, 5, 6].map(i => `${100 + i},"Peer ${i}",0,1,,8,6,9,5,10,1,1,${60000 + i * 10000},1,1`), ...[1, 2, 3, 4, 5, 6].map(i => `${300 + i},"Up ${i}",0,1,,8,7,9,5,10,1,1,${80000 + i * 10000},1,1`), '200,"Other type",0,1,,2,6,9,5,10,1,1,999999,1,1'].join('\n'),
};
const script = fs.readFileSync(path.join(__dirname, '..', '..', 'gk-company-desk.user.js'), 'utf8');

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  await page.route('https://www.torn.com/**', r => r.fulfill({ contentType: 'text/html', body: '<!doctype html><html><head><meta name="viewport" content="width=device-width"></head><body style="background:#222"><p>Torn page</p></body></html>' }));
  await page.exposeFunction('__api', url => {
    const k = Object.keys(api).sort((a, b) => b.length - a.length).find(p => url.includes(p));
    return typeof api[k] === 'string' ? api[k] : JSON.stringify(k ? api[k] : { error: { code: 99, error: 'unmocked ' + url.replace(/key=[^&]+/, 'key=…') } });
  });
  await page.addInitScript(() => {
    window.GM_xmlhttpRequest = o => { window.__api(o.url).then(body => o.onload({ status: 200, responseText: body, finalUrl: o.url })); return { abort() {} }; };
  });
  await page.goto('https://www.torn.com/companies.php');
  await page.addScriptTag({ content: script });
  await page.click('#gk-company-launch');
  await page.fill('#gk-company-desk input[type=password]', 'abcdefghABCDEFGH');
  await page.click('text=Verify and open');
  if (MEMBER) {
    await page.waitForFunction(() => /Verified GK member/.test(document.getElementById('gk-company-status')?.textContent || ''), null, { timeout: 8000 });
    const shotM = async name => { await page.screenshot({ path: path.join(out, name + '.png') }); fs.writeFileSync(path.join(out, name + '.txt'), await page.$eval('#gk-company-desk', n => n.innerText)); };
    await shotM('m1-member');
    await page.click('#gk-company-desk .gkc-nav button:has-text("Reports")');
    await page.click('text=Load same-type companies');
    await page.waitForFunction(() => /Same-type companies read/.test(document.getElementById('gk-company-status')?.textContent || ''), null, { timeout: 5000 });
    await shotM('m2-member-reports');
    const leaked = await page.$eval('#gk-company-desk', n => /900,000|Avery|addiction|Trains|Funds/.test(n.innerText));
    console.log(JSON.stringify({ errors, privateTextVisible: leaked }));
    await browser.close(); return;
  }
  await page.waitForFunction(() => /Verified director/.test(document.getElementById('gk-company-status')?.textContent || ''), null, { timeout: 8000 });
  const shot = async name => { await page.screenshot({ path: path.join(out, name + '.png'), fullPage: false }); };
  const dump = async name => fs.writeFileSync(path.join(out, name + '.txt'), await page.$eval('#gk-company-desk .gkc-body', n => n.innerText));
  await shot('1-today'); await dump('1-today');
  // Company news is read a few seconds after opening; Today then lists staff changes.
  await page.waitForFunction(() => /Company news/.test(document.getElementById('gk-company-status')?.textContent || ''), null, { timeout: 10000 }).catch(() => errors.push('company news not read'));
  await page.waitForTimeout(200);
  await dump('1b-today-news');
  const newsStatus = await page.$eval('#gk-company-status', n => n.textContent);
  fs.writeFileSync(path.join(out, '1b-news-status.txt'), newsStatus);
  if (!SERVICE && !/3 train\(s\) logged from company news · 3 on your own staff/.test(newsStatus)) errors.push('training not imported from news: ' + newsStatus);
  if (!SERVICE && !/joined/.test(fs.readFileSync(path.join(out, '1b-today-news.txt'), 'utf8'))) errors.push('staff change from news not shown on Today');
  for (const [i, tab] of ['Team', 'Stock', 'Trains', 'Reports'].entries()) {
    await page.click(`#gk-company-desk .gkc-nav button:has-text("${tab}")`);
    await page.waitForTimeout(150);
    await shot((SERVICE ? 's' : '') + (i + 2) + '-' + tab.toLowerCase()); await dump((SERVICE ? 's' : '') + (i + 2) + '-' + tab.toLowerCase());
  }
  if (SERVICE) { await shot('s1-today'); console.log(JSON.stringify({ service: true, errors, horizontalOverflow: await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth) })); await browser.close(); return; }
  await page.click('#gk-company-desk .gkc-nav button:has-text("Reports")');
  await page.click('#gk-company-desk summary:has-text("Diagnostics")');
  await page.click('#gk-company-desk summary:has-text("Company news: staff and money movements")');
  await page.$eval('#gk-company-desk details:has(summary:has-text("Company news"))', n => n.scrollIntoView());
  await shot('5c-company-news'); fs.writeFileSync(path.join(out, '5c-company-news.txt'), await page.$eval('#gk-company-desk details:has(summary:has-text("Company news"))', n => n.innerText));
  fs.writeFileSync(path.join(out, '5b-diagnostics.txt'), await page.$eval('#gk-company-desk details:has(summary:has-text("Diagnostics"))', n => n.innerText));
  // Hiring help: read applications (one v2 call) and show the comparison.
  await page.click('#gk-company-desk .gkc-nav button:has-text("Team")');
  await page.click('#gk-company-desk summary:has-text("Job applications")');
  await page.click('#gk-company-desk button:has-text("Check applications")');
  await page.waitForFunction(() => /application\(s\) read/.test(document.getElementById('gk-company-status')?.textContent || ''), null, { timeout: 5000 });
  await page.$eval('#gk-company-desk summary:has-text("Job applications")', n => n.scrollIntoView());
  await shot('3b-team-hiring'); await dump('3b-team-hiring');
  // Record a 25-train monthly package through the real form, for Blake [12], whom company news shows
  // was trained 3 times: those 3 must move from staff training to deliveries on this sale.
  await page.click('#gk-company-desk .gkc-nav button:has-text("Trains")');
  await page.click('text=Record a sale');
  await page.fill('#gk-company-desk label:has-text("Buyer name") input', 'Blake');
  await page.fill('#gk-company-desk label:has-text("Torn ID") input', '12');
  await page.fill('#gk-company-desk label:has-text("Purchase date") input', new Date(Date.now() - 86400000).toISOString().slice(0, 10));
  await page.selectOption('#gk-company-desk label:has-text("Sale term") select', 'Monthly');
  await page.fill('#gk-company-desk label:has-text("Trains bought") input', '25');
  await page.fill('#gk-company-desk label:has-text("Price per train") input', '450000');
  await page.click('#gk-company-desk button:has-text("Save sale")');
  await page.waitForFunction(() => /Sale saved/.test(document.getElementById('gk-company-status')?.textContent || ''), null, { timeout: 5000 });
  const saleStatus = await page.$eval('#gk-company-status', n => n.textContent);
  if (!/3 train\(s\) already given to this buyer/.test(saleStatus)) errors.push('news training not matched to the sale: ' + saleStatus);
  await shot('6-trains-after-sale'); await dump('6-trains-after-sale');
  if (!/Blake \[12\] · Monthly · 22 owed/.test(fs.readFileSync(path.join(out, '6-trains-after-sale.txt'), 'utf8'))) errors.push('delivery not shown on the sale');
  await page.click('#gk-company-desk summary:has-text("Blake [12]")');
  if (!/3 delivered \(from company news\)/.test(await page.$eval('#gk-company-desk details:has(summary:has-text("Blake [12]"))', n => n.innerText))) errors.push('news delivery line missing on the sale card');
  await page.click('#gk-company-desk summary:has-text("Trains used on your own staff")');
  if (/used on Blake/.test(await page.$eval('#gk-company-desk details:has(summary:has-text("Trains used on your own staff"))', n => n.innerText))) errors.push('buyer training still listed as staff training');
  await page.$eval('#gk-company-desk details:has(summary:has-text("Blake [12]"))', n => n.scrollIntoView());
  await shot('6b-sale-card');
  await page.click('#gk-company-desk .gkc-nav button:has-text("Today")');
  await page.waitForTimeout(200);
  await shot('7-today-after-sale'); await dump('7-today-after-sale');
  await page.click('#gk-company-desk .gkc-nav button:has-text("Reports")');
  await page.waitForTimeout(150);
  await shot('8-reports-after-sale'); await dump('8-reports-after-sale');
  await page.click('#gk-company-desk button:has-text("Month · by week")');
  await page.waitForTimeout(150);
  await page.$eval('#gk-company-desk .gkc-profit', n => n.scrollIntoView());
  await shot('9-profit-month'); await dump('9-profit-month');
  if (!/This month/.test(fs.readFileSync(path.join(out, '9-profit-month.txt'), 'utf8'))) errors.push('month view missing');
  if (await page.$('#gk-company-desk .gkc-star button:has-text("Load same-type companies")')) {
    await page.click('#gk-company-desk .gkc-star button:has-text("Load same-type companies")');
    await page.waitForFunction(() => /Same-type companies read/.test(document.getElementById('gk-company-status')?.textContent || ''), null, { timeout: 5000 });
  }
  await page.waitForTimeout(150);
  await page.$eval('#gk-company-desk .gkc-star', n => n.scrollIntoView());
  await shot('11-next-star'); await dump('11-next-star');
  if (!/lower range of 7-star companies[\s\S]*Typical weekly sales/.test(fs.readFileSync(path.join(out, '11-next-star.txt'), 'utf8'))) errors.push('star estimate missing');
  await page.click('#gk-company-desk button:has-text("Year · by month")');
  await page.waitForTimeout(150);
  await page.$eval('#gk-company-desk .gkc-profit', n => n.scrollIntoView());
  await shot('10-profit-year'); await dump('10-profit-year');
  if (!/This year/.test(fs.readFileSync(path.join(out, '10-profit-year.txt'), 'utf8'))) errors.push('year view missing');
  // Back up everything, then load the same file back: it merges, so nothing is lost or doubled.
  await page.click('#gk-company-desk .gkc-nav button:has-text("Reports")');
  await page.click('#gk-company-desk summary:has-text("Backup and exports")');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#gk-company-desk button:has-text("Back up everything")')]);
  const backupFile = path.join(out, 'backup.json');
  await dl.saveAs(backupFile);
  const bj = JSON.parse(fs.readFileSync(backupFile, 'utf8'));
  if (bj.app !== 'gkc-backup' || !bj.book?.sales?.length || !bj.reports?.length || !bj.news || !bj.profit) errors.push('backup incomplete: ' + Object.keys(bj).join(','));
  await page.click('#gk-company-desk summary:has-text("Backup and exports")');
  page.once('dialog', d => d.accept());
  await page.setInputFiles('#gk-company-desk details:has(summary:has-text("Backup and exports")) input[type=file]', backupFile);
  await page.waitForFunction(() => /Backup added/.test(document.getElementById('gk-company-status')?.textContent || ''), null, { timeout: 5000 }).catch(() => errors.push('backup not loaded'));
  if (!/Trains owed to buyers\t22\b/.test(await page.$eval('#gk-company-desk .gkc-body', n => n.innerText))) errors.push('backup load changed the ledger totals');
  await shot('13-backup');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  // Message buyer: opens Torn's compose page for Blake [12] and fills it in. It must never press Send.
  await page.route('https://www.torn.com/messages.php**', r => r.fulfill({ contentType: 'text/html', body: '<!doctype html><html><head><meta name="viewport" content="width=device-width"></head><body style="background:#222;color:#ddd"><form onsubmit="window.__sent=1;return false"><input id="ac-search-0"><input name="subject"><div class="editor-content mce-content-body" contenteditable="true"><p><br></p></div><button id="send">Send</button></form></body></html>' }));
  await page.click('#gk-company-desk .gkc-nav button:has-text("Trains")');
  await page.$eval('#gk-company-desk details:has(summary:has-text("Blake [12]"))', n => { n.open = true; });
  await page.click('#gk-company-desk details:has(summary:has-text("Blake [12]")) button:has-text("Message buyer")');
  await page.waitForURL(/messages\.php#\/p=compose&XID=12$/, { timeout: 5000 }).catch(() => errors.push('compose page not opened for XID 12: ' + page.url()));
  await page.addScriptTag({ content: script });
  await page.waitForFunction(() => /Train sale booked/.test(document.querySelector('.editor-content')?.textContent || ''), null, { timeout: 5000 }).catch(() => errors.push('message text not filled'));
  const mail = await page.evaluate(() => ({ to: document.querySelector('#ac-search-0').value, subject: document.querySelector('input[name=subject]').value, body: document.querySelector('.editor-content').textContent, sent: !!window.__sent, banner: document.getElementById('gk-company-mail')?.textContent || '' }));
  fs.writeFileSync(path.join(out, '12-message-buyer.txt'), JSON.stringify(mail, null, 1));
  await shot('12-message-buyer');
  if (mail.sent) errors.push('message was sent by the script');
  if (mail.to !== 'Blake [12]' || mail.subject !== 'Train sale update' || !/3 of 25 trains delivered, 22 still owed/.test(mail.body) || !/tap Send yourself/.test(mail.banner)) errors.push('compose fill wrong: ' + JSON.stringify(mail));
  console.log(JSON.stringify({ errors, horizontalOverflow: overflow }, null, 1));
  await browser.close();
})().catch(e => { console.error('HARNESS FAILED:', e.message); process.exit(1); });

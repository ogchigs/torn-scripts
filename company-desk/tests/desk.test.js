'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { load, catalog, employee } = require('./fixtures');

const DAY = 86400000;

function candle() {
  const t = load();
  t.loadCatalog(catalog, 8);
  return t;
}
function scored(t, e) {
  e.effectiveness.working_stats = t.roleStatScore(e, e.position);
  return e;
}

test('director tier comes from the company director field, not profile job text', () => {
  const t = load();
  const ident = t.identity({ player_id: 7, name: 'K', faction: { faction_id: 14821 }, job: { position: 'Director', company_id: 5, company_type: 8 } });
  assert.equal(t.selectTier(ident, { director: 7 }), 'director');
  assert.equal(t.selectTier(ident, { director: 8 }), 'member');
  const employeeIdent = t.identity({ player_id: 9, name: 'E', faction: { faction_id: 14821 }, job: { job: 'Director', position: 'Director', company_id: 5, company_type: 8 } });
  assert.equal(t.selectTier(employeeIdent, { director: 7 }), 'member', 'job text alone never grants director');
});

test('non-GK players are refused', () => {
  const t = load();
  assert.throws(() => t.identity({ player_id: 7, faction: { faction_id: 1 }, job: {} }), /Grassy Knoll/);
});

test('any closed price trial blocks both of its prices for 90 days, whatever the outcome', () => {
  const t = candle();
  const now = Date.UTC(2026, 11, 6, 12);
  const log = [
    { kind: 'Price', product: 'Tea Light', from: 60, to: 63, closedAt: now - 20 * DAY, result: { phase: 'inconclusive' } },
    { kind: 'Price', product: 'Tea Light', from: 60, to: 57, closedAt: now - 5 * DAY, result: { phase: 'measuring' } },
    { kind: 'Price', product: 'Tea Light', from: 60, to: 66, closedAt: now - 120 * DAY, result: { phase: 'complete' } },
    { kind: 'Price', product: 'Scented Candle', from: 300, to: 315, closedAt: now - 2 * DAY, result: { phase: 'complete' } },
  ];
  const tried = t.triedValues(log, 'Price', 'Tea Light', now);
  assert.ok(tried.has(63) && tried.has(57));
  assert.ok(!tried.has(66), 'older than 90 days');
  assert.ok(!tried.has(315), 'other product');
  const ads = t.triedValues([{ kind: 'Advertising', product: null, from: 1000, to: 1100, closedAt: now - DAY, result: { phase: 'interrupted' } }], 'Advertising', null, now);
  assert.ok(ads.has(1100));
});

test('per-train gain is the labelled +50 primary / +25 secondary assumption', () => {
  const t = candle();
  const e = employee(1, 'A', 'Quality Controller', [0, 1500, 1000]);
  const after = t.trainedStats(e, 'Quality Controller', 2);
  assert.equal(after.intelligence, 1600, 'primary = highest requirement');
  assert.equal(after.endurance, 1050);
  assert.equal(after.manual_labor, 0);
});

test('catalogue loads from the v2 shape as well as v1', () => {
  const t = load();
  const v2 = { companies: { 8: { name: 'Candle Shop', stock: { 'Tea Light': { cost: 20, rrp: 60 } }, specials: {}, positions: {
    'Quality Controller': { ability: 'None', working_stats: { required: { manual_labor: 0, intelligence: 1500, endurance: 1000 }, daily_gains: { manual_labor: 0, intelligence: 4, endurance: 2 } } } } } } };
  const cat = t.loadCatalog(v2, 8);
  assert.deepEqual(cat.roles['Quality Controller'], [1500, 1000, 'intelligence', 'endurance']);
  assert.equal(cat.abilities['Quality Controller'], 'none');
});

test('training plan only spends uncommitted trains and reports exclusions with reasons', () => {
  const t = candle();
  const a = scored(t, employee(1, 'A', 'Quality Controller', [0, 1200, 900]));
  const b = scored(t, employee(2, 'B', 'Sales Assistant', [900, 0, 1200], { days_in_company: 1 }));
  const m = { employees: [a, b], trains: 3, c: { employees_hired: 2 } };
  const staff = t.staffing(m);
  assert.ok(staff.check.ok, staff.reason);
  const plan = t.trainingPlan(m, staff);
  assert.ok(plan.used <= 3);
  assert.ok(plan.allocations.every(x => x.name === 'A'));
  assert.match(plan.excluded.find(x => x.name === 'B').reason, /72 hours/);
});

test('service industry with no stock says there is nothing to order', () => {
  const t = load();
  t.loadCatalog(catalog, 2);
  const m = { stock: [], ledgerStatus: 'Not applicable', funds: 1e6, payroll: 1000, ad: 0 };
  const plan = t.planOrder(m, { reserve: 7, days: 3 });
  assert.equal(plan.none, true);
  assert.match(plan.error, /no purchasable stock/i);
});

test('staffing explains exactly which employee blocks suggestions', () => {
  const t = candle();
  const a = scored(t, employee(1, 'Alice', 'Quality Controller', [0, 1500, 1000]));
  const b = employee(2, 'Bob', 'Unassigned', [100, 100, 100]);
  const c = scored(t, employee(3, 'Cara', 'Sales Assistant', [1000, 0, 1500]));
  c.effectiveness.working_stats += 5;
  const r = t.staffing({ employees: [a, b, c], c: { employees_hired: 3 } });
  assert.equal(r.moves.length, 0);
  assert.match(r.reason, /Bob/);
  assert.match(r.reason, /unassigned/i);
  assert.match(r.reason, /Cara/);
  assert.deepEqual(r.issues.map(x => x.name).sort(), ['Bob', 'Cara']);
});

test('Quality Control and Quality Controller are the same Candle Shop job', () => {
  const t = candle();
  const e = scored(t, employee(1, 'A', 'Quality Controller', [0, 1500, 1000]));
  const alias = Object.assign({}, e, { position: 'Quality Control' });
  assert.equal(t.roleStatScore(alias, alias.position), e.effectiveness.working_stats);
});

test('no move ever lowers an employee score', () => {
  const t = candle();
  const es = [
    scored(t, employee(1, 'A', 'Sales Assistant', [0, 3000, 2000])),
    scored(t, employee(2, 'B', 'Quality Controller', [2000, 0, 3000])),
  ];
  const r = t.staffing({ employees: es, c: { employees_hired: 2 } });
  assert.equal(r.moves.length, 2);
  for (const mv of r.moves) assert.ok(mv.after > mv.before);
});

test('train bank: full bank and package obligations are reported', () => {
  const t = candle();
  const book = t.tlEmpty(5);
  book.sales.push({ id: 'sale-0001', buyer: 'X', player: '', qty: 30, unit: 1000, term: 'month', start: '2026-12-01', day: '2026-12-01', at: 1, void: false, events: [] });
  const cap = t.tlCapacity(book, 20, Date.now());
  assert.equal(cap.full, true);
  assert.equal(cap.owed, 30);
  assert.equal(cap.free, 0);
  assert.equal(cap.deliverNow, 20);
});

test('legacy (schema 1) ledgers keep every sale and event on load', () => {
  const t = load();
  const v1 = { schema: 1, company: 5, rev: 3, days: {}, sales: [{ id: 'legacy-sale-1', day: '2025-01-02', buyer: 'Old Buyer', player: '123', qty: 10, unit: 500, at: 1, void: false,
    events: [{ id: 'legacy-evt-1', kind: 'payment', n: 2000, day: '2025-01-03', at: 2, void: false }, { id: 'legacy-evt-2', kind: 'delivery', n: 4, day: '2025-01-03', at: 3, void: false }] }] };
  const b = t.tlValidate(JSON.parse(JSON.stringify(v1)), 5);
  assert.equal(b.sales.length, 1);
  const tot = t.tlTotals(b.sales[0]);
  assert.deepEqual(tot, { given: 4, paid: 2000, owed: 6, due: 3000 });
});

test('prices hold by default with fewer than three closed reports', () => {
  const t = candle();
  const m = { ledgerStatus: 'Reported totals reconciled', stock: [
    { name: 'Scented Candle', price: 320, cost: 100, rrp: 300, cover: 5 },
    { name: 'Tea Light', price: 60, cost: 20, rrp: 60, cover: 5 }], ad: 0, employees: [] };
  const rows = t.pricingAdvice(m, [], { mode: 'Growth' });
  assert.ok(rows.every(r => r.kind === 'Hold' && r.target === r.current));
});

test('orders respect cash reserve and reported storage capacity', () => {
  const t = candle();
  const row = (name, cost, stock, demand, order) => ({ name, cost, stock, ordered: 0, demand, order });
  const m = { ledgerStatus: 'Reported totals reconciled', funds: 1e7, payroll: 1000, ad: 1000,
    stock: [row('Scented Candle', 100, 50, 100, 250), row('Tea Light', 20, 50, 100, 250)] };
  const free = t.planOrder(m, { reserve: 7, days: 3 });
  assert.equal(free.limited, false);
  assert.equal(free.units, 500);
  const tight = t.planOrder({ ...m, storage: 400 }, { reserve: 7, days: 3 });
  assert.equal(tight.limitedBy, 'storage');
  assert.ok(tight.units <= 300, 'never exceeds capacity minus stock on hand');
  const poor = t.planOrder({ ...m, funds: 14000 + 5000 }, { reserve: 7, days: 3 });
  assert.equal(poor.reserve, 14000);
  assert.ok(poor.total <= 5000, 'never spends the wage/ad reserve');
});

test('Today says keep your current setup when nothing clears the evidence bar', () => {
  const t = candle();
  const m = { funds: 1e6, payroll: 1000, ad: 100, stock: [{ name: 'Tea Light', stock: 50 }] };
  const plan = t.todayPlan(m, { trains: { full: false, deliverNow: 0, short: 0 }, staff: { moves: [], issues: [], reason: 'ok' },
    order: { rows: [], total: 0 }, prices: [{ kind: 'Hold' }], ads: { kind: 'Hold', current: 100, reason: '' }, recorded: 7 });
  assert.equal(plan.headline, 'Keep your current setup today');
  assert.ok(plan.items.every(i => ['keep', 'info'].includes(i.level)));
});

test('Today ranks urgent items first and names buyers oldest-first for deliveries', () => {
  const t = candle();
  const book = t.tlEmpty(5);
  book.sales.push({ id: 'sale-new-01', buyer: 'Newer', player: '', qty: 5, unit: 1, day: '2026-12-05', at: 2, void: false, events: [] });
  book.sales.push({ id: 'sale-old-01', buyer: 'Older', player: '', qty: 3, unit: 1, day: '2026-12-01', at: 1, void: false, events: [] });
  const m = { funds: 10, payroll: 1000, ad: 0, stock: [{ name: 'Tea Light', stock: 0 }],
    employees: [{ name: 'Zed', effectiveness: { addiction: -6 } }] };
  const cap = t.tlCapacity(book, 20, Date.now());
  const plan = t.todayPlan(m, { trains: cap, owedList: t.tlOwedList(book), staff: { moves: [], issues: [] }, alerts: t.employeeAlerts(m.employees) });
  assert.equal(plan.items[0].level, 'urgent');
  const deliver = plan.items.find(i => /Deliver 8/.test(i.title));
  assert.match(deliver.detail, /^Older: 3 · Newer: 5/);
  assert.ok(plan.items.some(i => /Zed: -6 effectiveness from addiction/.test(i.title)));
});

test('bug report helpers redact secrets and point at OGChigs mail', () => {
  const t = load();
  assert.equal(t.BUG_REPORT_MAIL_URL, 'https://www.torn.com/messages.php#/p=compose&XID=2133812');
  const key = 'AbCdEfGhIjKlMnOp';
  const report = t.formatBugReport({
    script: 'Grassy Knoll Company Desk',
    version: '4.7.1',
    url: 'https://www.torn.com/companies.php?key=' + key,
    key_configured: true,
    state: { tab: 'Today' },
  }, [key]);
  assert.match(report, /\[BUG REPORT\] Grassy Knoll Company Desk v4\.7\.1/);
  assert.equal(report.includes(key), false);
  const ring = t.createBugRing();
  for (let i = 0; i < 28; i++) ring.push({ message: 'e' + i });
  assert.equal(ring.size(), 25);
});

test('diagnostics never include names, IDs or money', () => {
  const t = candle();
  const m = { c: { name: 'Secret Shop', rating: 5, director: 777, employees_hired: 1, daily_income: 123456, weekly_income: 999999 },
    d: { company_funds: 5555555, trains_available: 7 }, employees: [{ id: 4242, name: 'Hidden Person', position: 'Trainer', wage: 31337 }],
    rawStock: { price: 271828 }, ledgerStatus: 'Unverified', trains: 7 };
  const text = t.diagnosticLines(m, { staff: { check: { ok: false }, issues: [] }, recorded: 3 }).join('\n');
  for (const secret of ['Secret Shop', 'Hidden Person', '4242', '777', '123456', '5555555', '31337', '271828', '999999'])
    assert.ok(!text.includes(secret), 'leaked ' + secret);
  assert.match(text, /missing .*advertising_budget/);
});

test('train sale value uses recent unit and flat-package sales', () => {
  const t = candle();
  const now = Date.UTC(2026, 11, 6);
  const b = t.tlEmpty(5);
  b.sales.push({ day: '2026-12-01', qty: 10, unit: 1000, pricing: 'unit', void: false });
  b.sales.push({ day: '2026-12-02', qty: 4, flat: 6000, pricing: 'flat', void: false });
  b.sales.push({ day: '2026-01-01', qty: 1, unit: 99999, void: false });
  assert.equal(t.tlUnitValue(b, now), 1250);
});

test('positions with two equal stat requirements are scored but not trained', () => {
  const t = candle();
  const e = scored(t, employee(9, 'Tie', 'Trainer', [1300, 1100, 100]));
  assert.ok(Number.isFinite(e.effectiveness.working_stats));
  const m = { employees: [e], trains: 5, c: { employees_hired: 1 } };
  const staff = t.staffing(m);
  assert.ok(staff.check.ok, staff.reason);
  const plan = t.trainingPlan(m, staff);
  assert.equal(plan.used, 0);
  assert.match(plan.excluded[0].reason, /split per train is unknown/);
});

test('star trend: weekly sales from daily reports, growth from the slope, not one odd week', () => {
  const t = candle();
  // 3 complete Monday-Sunday weeks of daily reports plus 3 days of a fourth week (incomplete, ignored).
  const days = {};
  const start = Date.UTC(2026, 10, 9); // Monday 9 Nov
  for (let i = 0; i < 24; i++) days[new Date(start + i * 86400000).toISOString().slice(0, 10)] = { customers: 100, income: 1000 * (1 + Math.floor(i / 7)) };
  const w = t.salesWeeks(days, null);
  assert.deepEqual(w.map(x => [x.week, x.sales]), [['2026-11-09', 7000], ['2026-11-16', 14000], ['2026-11-23', 21000]]);
  // A tracker week for the same Monday is replaced by the complete daily-report week.
  assert.equal(t.salesWeeks(days, { weeks: { '2026-11|2026-11-09': { n: 7, sales: 1 } } })[0].sales, 7000);
  // Steady 5% a week with one bad week in the middle: the slope stays close to 5%.
  const g = [100, 105, 110.25, 60, 121.55, 127.63].map(sales => ({ sales }));
  const r = t.weeklyGrowth(g);
  assert.equal(r.n, 6);
  assert.ok(r.g > 0 && r.g < 0.12, 'growth ' + r.g);
  assert.equal(t.weeklyGrowth(g.slice(0, 2)), null);
});

test('Torn API errors read as plain language and never imply an action happened', () => {
  const t = load();
  assert.match(t.apiErrorText(16), /Limited key/);
  assert.match(t.apiErrorText(2), /incorrect/);
  assert.match(t.apiErrorText(999), /Torn API error 999/);
  for (const c of [1, 2, 5, 16, 999]) assert.match(t.apiErrorText(c), /No company action was taken/);
});

test('API terms disclosure covers the five topics Torn asks tools to state', () => {
  const t = load();
  assert.deepEqual(t.TERMS.map(r => r[0]), ['Data storage', 'Data sharing', 'Purpose', 'Key storage', 'Key access level']);
  assert.match(t.TERMS[1][1], /api\.torn\.com/);
});

// Live report (Candle Shop, 4.1.1): Torn scored all 9 staff 1-4 points above the formula.
test('a hidden company-wide stat boost is fitted only when it reproduces Torn for everyone', () => {
  const t = candle();
  const staff = [
    employee(1, 'A', 'Quality Controller', [0, 2600, 1900]),
    employee(2, 'B', 'Sales Assistant', [1700, 0, 3100]),
    employee(3, 'C', 'Sales Assistant', [2300, 0, 2600]),
    employee(4, 'D', 'Trainer', [2500, 2900, 0]),
    employee(5, 'E', 'Quality Controller', [0, 4100, 1300]),
  ];
  for (const e of staff) e.effectiveness.working_stats = t.roleStatScore(e, e.position, 1.3, 'floor-total');
  const r = t.staffing({ employees: staff, c: { employees_hired: 5 } });
  assert.equal(r.check.ok, true);
  assert.equal(r.check.basis, 'fitted');
  for (const a of r.audit) assert.ok(Math.abs(a.torn - a.score) <= 1, 'fitted model within 1 of Torn');
  assert.match(t.scoreBasisText(r), /fitted to Torn/);
  assert.match(t.workGapLine(r), /^Working-stat gap \(Torn − plain wiki formula, no bonus\) by position: /);
  assert.doesNotMatch(t.workGapLine(r) + t.workBasisLine(r), /\bA\b|\bB\b/, 'no employee names');
});

test('when no fit exists but Torn is never below the formula, the formula is used as a minimum', () => {
  const t = candle();
  const staff = [
    scored(t, employee(1, 'A', 'Quality Controller', [0, 2600, 1900])),
    scored(t, employee(2, 'B', 'Sales Assistant', [1700, 0, 3100])),
    scored(t, employee(3, 'C', 'Sales Assistant', [2300, 0, 2600])),
  ];
  // Inconsistent boosts: +6, +2, +4 cannot come from one multiplier on these stats.
  staff[0].effectiveness.working_stats += 6; staff[1].effectiveness.working_stats += 2; staff[2].effectiveness.working_stats += 4;
  const fit = t.fitScores(staff.map(e => ({ e, role: e.position, torn: e.effectiveness.working_stats })));
  const r = t.staffing({ employees: staff, c: { employees_hired: 3 } });
  assert.equal(fit, null);
  assert.equal(r.check.ok, true);
  assert.equal(r.check.basis, 'minimum');
  for (const m of r.moves) assert.ok(m.after > m.before + 2, 'a move must beat the Torn score by more than 2');
  assert.match(t.scoreBasisText(r), /minimum/);
});

test('Torn below the formula, or a large gap, still pauses with names', () => {
  const t = candle();
  const staff = [
    scored(t, employee(1, 'A', 'Quality Controller', [0, 2600, 1900])),
    scored(t, employee(2, 'B', 'Sales Assistant', [1700, 0, 3100])),
    scored(t, employee(3, 'C', 'Sales Assistant', [2300, 0, 2600])),
  ];
  staff[0].effectiveness.working_stats -= 9; staff[1].effectiveness.working_stats += 9;
  const r = t.staffing({ employees: staff, c: { employees_hired: 3 } });
  assert.equal(r.check.ok, false);
  assert.deepEqual(r.issues.map(x => x.name).sort(), ['A', 'B']);
});

test('sales check detail explains an unverified day with counts and a ratio only', () => {
  const t = candle();
  const list = [{ name: 'Scented Candle', sold_amount: 10, price: 300, sold_worth: 3000 }, { name: 'Tea Light', sold_amount: 5, price: 60, sold_worth: 290 }];
  const d = t.salesCheckDetail(list, 3300, Date.UTC(2026, 11, 6, 12));
  assert.equal(d.settled, true);
  assert.equal(d.consistent, 1);
  assert.equal(d.inCatalogue, 2);
  const line = t.salesCheckLine(d);
  assert.match(line, /1\/2/);
  assert.match(line, /99\.7% of daily income/);
  assert.doesNotMatch(line, /\$|3,?300/);
  assert.match(t.salesCheckLine(t.salesCheckDetail(list, 3300, Date.UTC(2026, 11, 6, 17, 50))), /INSIDE/);
});

test('per-train gain is measured from close-to-close stats minus Torn daily gains', () => {
  const t = candle();
  const p = Date.UTC(2026, 11, 1, 19), q = Date.UTC(2026, 11, 2, 19);
  // Quality Controller: main intelligence, second endurance; catalogue daily gains +40 / +20.
  const ids = ['7', '8', '9'];
  const history = [
    { at: p, staffStats: ids.map(id => [id, 'Quality Controller', 0, 1500, 1000]) },
    { at: q, staffStats: ids.map(id => [id, 'Quality Controller', 0, 1500 + 2 * 60 + 40, 1000 + 2 * 30 + 20]) },
  ];
  const uses = ids.map((id, i) => ({ id: 'u' + i, day: '2026-12-02', n: 2, at: Date.UTC(2026, 11, 2, 10), void: false, who: Number(id), role: 'Quality Controller' }));
  const m = t.measureTrainGain(history, uses);
  assert.equal(m.n, 3);
  assert.equal(m.primary, 60);
  assert.equal(m.secondary, 30);
  assert.equal(t.applyTrainGain(m), true);
  assert.equal(t.TRAIN_GAIN.primary, 60);
  assert.equal(t.TRAIN_GAIN.measured, 3);
  // Two samples are not enough: back to the labelled assumption.
  assert.equal(t.applyTrainGain(t.measureTrainGain(history, uses.slice(0, 2))), false);
  assert.equal(t.TRAIN_GAIN.primary, 50);
  // Training not tied to an employee is never measured.
  assert.equal(t.measureTrainGain(history, uses.map(u => ({ ...u, who: undefined }))).n, 0);
});

test('a storage figure smaller than the stock already held is read as free space', () => {
  const t = candle();
  const base = { funds: 10_000_000, payroll: 1000, ad: 1000, ledgerStatus: 'Reported totals reconciled' };
  const stock = [{ name: 'Scented Candle', order: 50, cost: 100, stock: 300, ordered: 0, demand: 100 }, { name: 'Tea Light', order: 50, cost: 20, stock: 300, ordered: 0, demand: 100 }];
  const asFree = t.planOrder({ ...base, storage: 80, stock: stock.map(x => ({ ...x })) }, { reserve: 7, days: 3 });
  assert.equal(asFree.storageMeaning, 'free');
  assert.ok(asFree.units <= 80);
  assert.ok(asFree.units > 0, 'free space still allows an order');
  const asCap = t.planOrder({ ...base, storage: 650, stock: stock.map(x => ({ ...x })) }, { reserve: 7, days: 3 });
  assert.equal(asCap.storageMeaning, 'capacity');
  assert.ok(asCap.units <= 50);
});

test('bank above 20 is reported as evidence against the cap; buyer message adds up', () => {
  const t = candle();
  assert.deepEqual(t.bankCapCheck({ trains: 24 }), { read: true, bank: 24, exceeded: true });
  assert.equal(t.bankCapCheck({ trains: 20 }).exceeded, false);
  const sale = { id: 's', day: '2026-12-01', buyer: 'Buyer', qty: 10, unit: 400000, pricing: 'unit', term: 'once', events: [{ kind: 'delivery', n: 4, day: '2026-12-02', at: 1, void: false }, { kind: 'payment', n: 1600000, day: '2026-12-02', at: 1, void: false }], void: false };
  const msg = t.tlBuyerMessage(sale);
  assert.match(msg, /4 of 10 trains delivered, 6 still owed/);
  assert.match(msg, /Paid \$1,600,000 of \$4,000,000, \$2,400,000 outstanding/);
});

test('hiring help scores applicants with the staff basis and compares the weakest incumbent', () => {
  const t = candle();
  const staff = [scored(t, employee(1, 'Weak', 'Sales Assistant', [1000, 0, 1500])), scored(t, employee(2, 'Strong', 'Sales Assistant', [3000, 0, 4000]))];
  const m = { employees: staff, c: { employees_hired: 2, employees_capacity: 2 }, cap: 2 };
  const s = t.staffing(m);
  const list = [
    { player: { id: 50, name: 'Good', level: 30, stats: { manual_labor: 2500, intelligence: 100, endurance: 3500 } }, message: null, expires_at: 1, status: 'active' },
    { player: { id: 51, name: 'Gone', level: 9, stats: { manual_labor: 9000, intelligence: 9000, endurance: 9000 } }, message: null, expires_at: 1, status: 'withdrawn' },
    { player: { id: 52, name: 'Meh', level: 5, stats: { manual_labor: 900, intelligence: 50, endurance: 1400 } }, message: null, expires_at: 1, status: 'active' },
  ];
  const h = t.hiringAdvice(list, m, s);
  assert.equal(h.open, 0);
  assert.deepEqual(h.rows.map(r => r.name), ['Good', 'Meh'], 'withdrawn applications are ignored, best first');
  assert.equal(h.rows[0].best.role, 'Sales Assistant');
  assert.equal(h.rows[0].weakest.name, 'Weak');
  assert.match(h.rows[0].verdict, /Beats your weakest Sales Assistant \(Weak, \d+\) by \d+/);
  assert.match(h.rows[1].verdict, /Not better/);
  const withSeat = t.hiringAdvice(list, { ...m, cap: 3, c: { employees_hired: 2, employees_capacity: 3 } }, s);
  assert.equal(withSeat.open, 1);
  assert.match(withSeat.rows[0].verdict, /^Could fill an open seat; beats your weakest/);
  assert.match(withSeat.rows[1].verdict, /Not better/, 'only as many seat suggestions as open seats');
});

// Torn wiki (Company), reference [3]: a Driver with BUS2110, daily gain removed, scores
// 90 + floor(5*log2(1.2*(133447-63)/57500)) + floor(5*log2(1.2*(64487-32)/28750)) = 104.
test('working-stat formula reproduces the Torn wiki worked example', () => {
  const t = load();
  t.loadCatalog({ companies: { 99: { name: 'Wiki Example', positions: { Driver: { man_required: 28750, int_required: 0, end_required: 57500, man_gain: 32, int_gain: 0, end_gain: 63, special_ability: 'None' } }, stock: {} } } }, 99);
  const e = { id: 1585625, name: 'Example', position: 'Driver', manual_labor: 64487, intelligence: 70968, endurance: 133447 };
  assert.equal(t.roleStatScore(e, 'Driver', 1.2, 'floor-each', true), 104);
  assert.equal(t.roleStatScore(e, 'Driver'), 101, 'plain formula, no bonus');
});

test('a director BUS2110 bonus is recognised as documented, not as a free fit', () => {
  const t = candle();
  const staff = [
    employee(1, 'A', 'Quality Controller', [0, 2600, 1900]),
    employee(2, 'B', 'Sales Assistant', [1700, 0, 3100]),
    employee(3, 'C', 'Sales Assistant', [2300, 0, 2600]),
    employee(4, 'D', 'Trainer', [2500, 2900, 0]),
  ];
  for (const e of staff) e.effectiveness.working_stats = t.roleStatScore(e, e.position, 1.2, 'floor-each', true);
  const r = t.staffing({ employees: staff, c: { employees_hired: 4 } });
  assert.equal(r.check.ok, true);
  assert.equal(r.check.basis, 'bus2110');
  assert.match(t.scoreBasisText(r), /BUS2110/);
  assert.match(t.workBasisLine(r), /BUS2110 ×1\.2, daily gain removed · matches 4\/4/);
  // Gaps against the plain formula look like the live report: 1-4 points, Torn always higher.
  const gaps = staff.map(e => e.effectiveness.working_stats - t.roleStatScore(e, e.position));
  for (const g of gaps) assert.ok(g >= 1 && g <= 4, 'gap ' + g);
});

test('operating picture train income counts received payments by TCT date, never twice', () => {
  const t = candle();
  const now = Date.UTC(2026, 11, 10, 12), D = 86400000, day = ms => new Date(ms).toISOString().slice(0, 10);
  const ev = (kind, n, ms) => ({ id: kind + ms, kind, n, day: day(ms), at: ms, void: false });
  const b = t.tlEmpty(5);
  b.sales.push({ id: 'a', day: day(now - 2 * D), buyer: 'A', qty: 10, unit: 100000, pricing: 'unit', term: 'once', void: false, events: [ev('payment', 600000, now - 2 * D), ev('delivery', 5, now - D)] });
  b.sales.push({ id: 'b', day: day(now - 20 * D), buyer: 'B', qty: 4, flat: 1000000, pricing: 'flat', term: 'once', void: false, events: [ev('payment', 1000000, now - 20 * D), ev('payment', 0, now)] });
  b.sales.push({ id: 'c', day: day(now - D), buyer: 'C', qty: 3, unit: 100000, pricing: 'unit', term: 'once', void: true, events: [] });
  const w = t.tlIncome(b, now, 7), m = t.tlIncome(b, now, 30);
  assert.equal(w.received, 600000);
  assert.equal(w.booked, 1000000, 'only sale A was booked in the last 7 days; voided sale C is ignored');
  assert.equal(w.units, 10);
  assert.equal(m.received, 1600000);
  assert.equal(w.due, 400000);
  assert.equal(w.owedUnits, 5 + 4);
  assert.equal(w.byDay[day(now - 2 * D)], 600000);
  assert.ok(Math.abs(w.perDay - 600000 / 7) < 1e-6);
});

test('the first settled reading of a close is kept; later setting changes do not discard the day', () => {
  const t = candle();
  const stock = [{ name: 'Scented Candle', sold: 10, price: 300, worth: 3000, currentPrice: 300 }, { name: 'Tea Light', sold: 5, price: 60, worth: 300, currentPrice: 60 }];
  const at1 = Date.UTC(2026, 11, 6, 18, 30), at2 = Date.UTC(2026, 11, 6, 21, 0);
  const row = (at, context) => ({ schema: 2, reportDay: '2026-12-06', day: '2026-12-06', reportSettled: true, at, context, revenue: 3300, stock: stock.map(x => ({ ...x })) });
  let h = t.appendReport([], row(at1, 'A'));
  h = t.appendReport(h, row(at2, 'B: price raised after the close'));
  assert.equal(h.length, 1);
  assert.equal(h[0].context, 'A');
  assert.ok(!h[0].contextChanged);
  const c = t.closesSummary(h, Date.UTC(2026, 11, 6, 22));
  assert.equal(c.saved, 1);
  assert.equal(c.usable, 1);
  // A later reading replaces an unreconciled first one.
  const bad = row(at1, 'A'); bad.revenue = 9999;
  h = t.appendReport(t.appendReport([], bad), row(at2, 'B'));
  assert.equal(h[0].revenue, 3300);
  // Days already set aside by older versions are reported as such.
  const old = { ...row(at1, 'A'), contextChanged: true };
  const s = t.closesSummary([old], Date.UTC(2026, 11, 6, 22));
  assert.deepEqual([s.saved, s.usable, s.changed], [1, 0, 1]);
});

test('profit tracker keeps this week by day, months by week, years by month, older years as totals', () => {
  const t = candle();
  const days = [];
  for (let d = Date.UTC(2026, 9, 20); d <= Date.UTC(2026, 11, 6); d += 86400000) days.push(new Date(d).toISOString().slice(0, 10));
  const row = (day, extra = {}) => ({ reportDay: day, reportSettled: true, at: Date.parse(day + 'T19:00:00Z'), revenue: 1000, cost: 400, profit: 300, ...extra });
  const hist = days.map(d => row(d, d === '2026-12-02' ? { cost: null, profit: null } : {}));
  const now = Date.UTC(2026, 11, 6, 20); // Sunday after the close
  assert.equal(t.weekStart('2026-12-06'), '2026-11-30');
  const L = t.profitUpdate(null, hist, now);
  assert.deepEqual(Object.keys(L.days).sort(), ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']);
  assert.deepEqual(Object.keys(L.months), ['2026-10']);
  assert.equal(L.months['2026-10'].n, 12);
  assert.equal(L.weeks['2026-11|2026-10-26'].n, 1); // 1 Nov, the November part of a week that began in October
  const all = [...Object.values(L.days).map(x => x.sales), ...Object.values(L.weeks).map(x => x.sales), ...Object.values(L.months).map(x => x.sales)].reduce((a, b) => a + b, 0);
  assert.equal(all, hist.length * 1000);
  // Week view: every close this week, the week total (gross known on 6 of 7) and last week.
  const w = t.profitView(L, 'week', { '2026-12-02': 500000, '2026-11-20': 7 }, now);
  assert.equal(w.rows.length, 7);
  assert.deepEqual([w.total.b.n, w.total.b.sales, w.total.b.gN, w.total.b.gross, w.total.train], [7, 7000, 6, 3600, 500000]);
  assert.equal(w.before.b.n, 7);
  const cells = t.profitCells(w.total);
  assert.match(cells[2], /6\/7 closes/);
  assert.equal(cells[5], 'Unknown');
  assert.deepEqual(t.profitCells(w.rows[0]).slice(1), ['$1,000', '$600', '$300', '$0', '$300']);
  // Month view: December so far, and November complete.
  const m = t.profitView(L, 'month', null, now);
  assert.equal(m.total.b.n, 6);
  assert.equal(m.before.b.n, 30);
  assert.equal(m.earlier.length, 0); // earlier months now live in the year view
  // Reading the same closes again changes nothing.
  assert.deepEqual(t.profitUpdate(L, hist, now), L);
  // Monday's close starts a new week: last week folds into two month parts.
  const now2 = Date.UTC(2026, 11, 7, 20), L2 = t.profitUpdate(L, [...hist, row('2026-12-07')], now2);
  assert.deepEqual(Object.keys(L2.days), ['2026-12-07']);
  assert.equal(L2.weeks['2026-11|2026-11-30'].n, 1);
  assert.equal(L2.weeks['2026-12|2026-11-30'].n, 6);
  const m2 = t.profitView(L2, 'month', null, now2);
  assert.equal(m2.rows.length, 2);
  assert.equal(m2.total.b.n, 7);
  assert.equal(t.profitView(L2, 'week', null, now2).before.b.n, 7);
  // Year view: each month of this year from wherever it is stored, then this year and last year.
  const y = t.profitView(L, 'year', null, now);
  // Months are listed from the first tracked close (20 Oct), and coverage counts from it too.
  assert.equal(L.since, '2026-10-20');
  assert.equal(y.rows.length, 3);
  assert.deepEqual(y.rows.map(r => r.b.n), [12, 30, 6]); // October (month total), November (weeks + 30 Nov), December so far
  assert.match(y.rows[2].label, /so far/);
  assert.deepEqual(y.rows.map(r => r.note), ['', '', '']);
  assert.deepEqual([y.total.b.n, y.total.b.sales, y.total.note], [48, 48000, '']);
  assert.equal(y.before.note, 'before tracking began');
  // Months are kept for this year and last year; older months fold into year totals.
  const B = { n: 1, sales: 1, gross: 0, gN: 0, net: 0, nN: 0 };
  const many = { v: 1, days: {}, weeks: {}, months: {} };
  for (const yr of ['2023', '2024', '2025']) for (let i = 1; i <= 12; i++) many.months[yr + '-' + String(i).padStart(2, '0')] = { ...B };
  const kept = t.profitUpdate(many, [], now);
  assert.equal(Object.keys(kept.months).length, 12);
  assert.ok(Object.keys(kept.months).every(m => m.startsWith('2025')));
  assert.deepEqual(Object.keys(kept.years).sort(), ['2023', '2024']);
  assert.equal(kept.years['2023'].n, 12);
  assert.equal(kept.since, undefined); // no closes seen, so no start date and every month is listed
  const ky = t.profitView(kept, 'year', null, now);
  assert.equal(ky.rows.length, 12);
  assert.equal(ky.before.b.n, 12);
  assert.deepEqual(ky.earlier.map(r => r.label), ['2024', '2023']);
});

test('next-star estimate: Sunday reviews, peer lower range, and growth in complete weeks', () => {
  const t = candle();
  const bench = Array.from({ length: 11 }, () => ({ n: 0 }));
  bench[8] = { n: 20, p25: 7000000, median: 9000000, p75: 11000000 };
  const now = Date.UTC(2026, 11, 7, 12); // Monday
  assert.equal(t.nextSunday(now), '2026-12-13');
  assert.equal(t.nextSunday(Date.UTC(2026, 11, 6, 12)), '2026-12-06'); // Sunday before the close
  assert.equal(t.nextSunday(Date.UTC(2026, 11, 6, 19)), '2026-12-13'); // Sunday after the close
  assert.equal(t.starEstimate({ rating: 10, weekly: 1, bench, now }).state, 'top');
  assert.equal(t.starEstimate({ rating: 7, weekly: 6000000, bench: null, now }).state, 'nobench');
  assert.equal(t.starEstimate({ rating: 6, weekly: 6000000, bench, now }).state, 'thin');
  const ready = t.starEstimate({ rating: 7, weekly: 7500000, bench, now });
  assert.deepEqual([ready.state, ready.days], ['ready', 7]);
  const noTrend = t.starEstimate({ rating: 7, weekly: 6000000, bench, weeks: [{ sales: 6e6 }], now });
  assert.deepEqual([noTrend.state, noTrend.gap], ['noTrend', 1000000]);
  const flat = t.starEstimate({ rating: 7, weekly: 6000000, bench, weeks: [{ sales: 6e6 }, { sales: 5.9e6 }, { sales: 5.8e6 }], now });
  assert.equal(flat.state, 'flat');
  assert.match(flat.text, /falling/);
  // 5% a week: 6.0m -> 7.0m needs ln(7/6)/ln(1.05) = 3.16 -> 4 weeks; reviewed on the 4th Sunday.
  const g = [6e6 / 1.05 ** 2, 6e6 / 1.05, 6e6].map(sales => ({ sales }));
  const trend = t.starEstimate({ rating: 7, weekly: 6000000, bench, weeks: g, now });
  assert.deepEqual([trend.state, trend.weeks, trend.date, trend.days, trend.growth], ['trend', 4, '2027-01-03', 28, 5]);
  // The middle of the next star (median 9.0m) is also given: ln(9/6)/ln(1.05) = 8.3 -> 9 weeks.
  assert.equal(trend.midDays, 7 + 8 * 7);
  assert.match(trend.text, /middle/);
  // Complete weeks only, with month parts joined back together.
  const L = { weeks: { '2026-11|2026-11-30': { n: 1, sales: 100 }, '2026-12|2026-11-30': { n: 6, sales: 600 }, '2026-11|2026-11-23': { n: 5, sales: 500 } } };
  assert.deepEqual(t.profitWeeks(L), [{ week: '2026-11-30', sales: 700 }]);
});

test('company news: daily reports, training, staff and funds lines parse as Torn writes them', () => {
  const t = candle();
  const ts = (d, h = 18, m = 8) => Date.UTC(2026, 11, d, h, m) / 1000;
  const a = (id, name) => `<a href = "http://www.torn.com/profiles.php?XID=${id}">${name}</a>`;
  const items = [
    { id: '1', timestamp: ts(6), text: 'Sunday report: We had a total of 2,750 customers and made a gross income of $1,022,941.' },
    { id: '2', timestamp: ts(5, 21, 3), text: `${a(11, 'OGChigs')} has been made the new director` },
    { id: '3', timestamp: ts(6, 18, 56), text: `Trainer ${a(22, 'Madrfakr')} has been trained by the director` },
    { id: '4', timestamp: ts(6, 14, 18), text: `Salesperson ${a(33, 'zozovilla')} has been fired from the company: Too inactive` },
    { id: '5', timestamp: ts(6, 14, 18), text: `${a(11, 'OGChigs')} has accepted ${a(44, 'TheSaint83')}'s application to join the Company` },
    { id: '6', timestamp: ts(6, 6, 13), text: `Salesperson ${a(55, 'Depthelement')} has left the company` },
    { id: '7', timestamp: ts(6, 1, 12), text: `${a(11, 'OGChigs')} has made a deposit of $51,510,000 to the company funds` },
    { id: '8', timestamp: ts(5, 20, 57), text: `${a(22, 'Madrfakr')} has withdrawn $60,000,000 from the company funds` },
    { id: '9', timestamp: ts(6, 14, 8), text: `${a(44, 'TheSaint83')} has applied to join the company` },
  ];
  const p = items.map(t.parseNews);
  assert.deepEqual(p[0], { kind: 'report', at: ts(6) * 1000, day: '2026-12-06', customers: 2750, income: 1022941 });
  assert.deepEqual([p[1].kind, p[1].who], ['director', 11]);
  assert.deepEqual([p[2].kind, p[2].who, p[2].role, p[2].day], ['trained', 22, 'Trainer', '2026-12-06']);
  assert.deepEqual([p[3].kind, p[3].who, p[3].role, p[3].reason], ['fired', 33, 'Salesperson', 'Too inactive']);
  assert.deepEqual([p[4].kind, p[4].who, p[4].name], ['joined', 44, 'TheSaint83']);
  assert.deepEqual([p[5].kind, p[5].role], ['left', 'Salesperson']);
  assert.deepEqual([p[6].kind, p[6].amount], ['deposit', 51510000]);
  assert.deepEqual([p[7].kind, p[7].amount], ['withdrawal', 60000000]);
  assert.equal(p[8].kind, 'applied');
  assert.equal(t.parseNews({ text: 'x', timestamp: -1 }), null);
  const now = Date.UTC(2026, 11, 6, 22);
  const m = t.newsMerge(null, 'all', items, now);
  assert.deepEqual(m.state.reports['2026-12-06'], { customers: 2750, income: 1022941 });
  assert.deepEqual(m.state.staff.map(x => x.kind).sort(), ['director', 'fired', 'joined', 'left']);
  assert.equal(m.state.funds.length, 2);
  assert.equal(m.trained.length, 1);
  // Merging the same page again adds nothing twice.
  const again = t.newsMerge(m.state, 'all', items, now);
  assert.equal(again.state.staff.length, 4);
  assert.equal(again.state.funds.length, 2);
});

test('daily reports from news fill the profit tracker only where the desk has no reading', () => {
  const t = candle();
  const now = Date.UTC(2026, 11, 6, 22);
  const L = t.profitUpdate(null, [{ reportDay: '2026-12-06', reportSettled: true, at: now, revenue: 1022941, cost: 600000, profit: 100000 }], now);
  const reports = { '2026-11-29': { income: 865415 }, '2026-11-30': { income: 920146 }, '2026-12-04': { income: 875676 }, '2026-12-05': { income: 921161 }, '2026-12-06': { income: 999 } };
  const r = t.profitAddReports(L, reports, now);
  assert.equal(r.added, 4);
  assert.equal(r.ledger.since, '2026-11-29');
  assert.equal(r.ledger.days['2026-12-06'].sales, 1022941); // the desk's own reading is kept
  assert.equal(r.ledger.days['2026-12-05'].gross, null); // sales only
  assert.equal(r.ledger.weeks['2026-11|2026-11-23'].sales, 865415); // last week folded
  const w = t.profitView(r.ledger, 'week', null, now);
  assert.deepEqual([w.total.b.n, w.total.b.gN], [4, 1]);
  assert.match(t.profitCells(w.total)[2], /1\/4 closes/);
  // Running it again adds nothing.
  assert.equal(t.profitAddReports(r.ledger, reports, now).added, 0);
});

test('training from news is logged once per person per day, never on top of manual entries', () => {
  const t = candle();
  const at = (h, m) => Date.UTC(2026, 11, 6, h, m);
  const trained = [...Array.from({ length: 23 }, (_, i) => ({ kind: 'trained', at: at(18, 30 + i), day: '2026-12-06', who: 22, role: 'Trainer' })),
    { kind: 'trained', at: Date.UTC(2026, 11, 5, 19), day: '2026-12-05', who: 33, role: 'Salesperson' }];
  const b = { uses: [{ id: 'm1', day: '2026-12-05', n: 1, at: Date.UTC(2026, 11, 5, 20), void: false }] };
  const r = t.tlImportTraining(b, trained, at(23, 0));
  assert.deepEqual([r.added, r.skipped], [23, 1]);
  assert.deepEqual(b.uses.filter(u => u.src === 'news').map(u => u.n), [20, 3]);
  assert.ok(b.uses.filter(u => u.src === 'news').every(u => u.who === 22 && u.role === 'Trainer' && u.day === '2026-12-06'));
  assert.equal(b.newsTrainAt, at(18, 52));
  // A second read of the same news imports nothing.
  assert.equal(t.tlImportTraining(b, trained, at(23, 0)).added, 0);
});

test('training a buyer is logged as a delivery on their open sale, not as staff training', () => {
  const t = candle();
  const at = h => Date.UTC(2026, 11, 7, h);
  const sale = (id, player, buyer, qty, day, events = []) => ({ id, buyer, player, qty, unit: 400000, pricing: 'unit', day, at: Date.parse(day + 'T12:00:00Z'), void: false, events, term: 'once' });
  const b = { sales: [sale('s1', '12', 'Blake', 2, '2026-12-06'), sale('s2', '12', 'Blake', 5, '2026-12-07'), sale('s3', '', 'Dana', 4, '2026-12-07')], uses: [] };
  const trained = [...[1, 2, 3, 4].map(i => ({ kind: 'trained', at: at(10) + i, day: '2026-12-07', who: 12, name: 'Blake', role: 'Cleaner' })),
    ...[1, 2].map(i => ({ kind: 'trained', at: at(11) + i, day: '2026-12-07', who: 44, name: 'Dana', role: 'Cleaner' })),
    { kind: 'trained', at: at(12), day: '2026-12-07', who: 22, name: 'Avery', role: 'Trainer' }];
  const r = t.tlImportTraining(b, trained, at(20));
  assert.deepEqual([r.added, r.delivered, r.covered], [7, 6, 0]);
  // Oldest open sale first: 2 to s1, then 2 to s2. Dana's sale has no Torn ID, so she is matched by name.
  const given = id => b.sales.find(s => s.id === id).events.filter(e => !e.void && e.kind === 'delivery').reduce((a, e) => a + e.n, 0);
  assert.deepEqual([given('s1'), given('s2'), given('s3')], [2, 2, 2]);
  assert.ok(b.sales[0].events.every(e => e.src === 'news' && e.who === 12 && e.name === 'Blake'));
  // Only Avery (not a buyer) stays as staff training, with a name.
  const staff = b.uses.filter(u => !u.void);
  assert.deepEqual(staff.map(u => [u.who, u.n, u.name]), [[22, 1, 'Avery']]);
  assert.equal(b.uses.filter(u => u.void && u.moved === 'sale').length, 2);
  // Bank arithmetic is unchanged: every train is either delivered or used, once.
  assert.equal(staff.reduce((a, u) => a + u.n, 0) + given('s1') + given('s2') + given('s3'), 7);
  // A sale recorded after the training was imported picks it up.
  b.sales.push(sale('s4', '22', 'Avery', 3, '2026-12-07'));
  assert.equal(t.tlMatchNews(b).moved, 1);
  assert.equal(b.uses.filter(u => !u.void).length, 0);
  // Running again changes nothing.
  assert.deepEqual(t.tlMatchNews(b), { moved: 0, covered: 0 });
});

test('trains beyond what a buyer is owed stay as staff training; a hand-logged delivery that day wins', () => {
  const t = candle();
  const at = h => Date.UTC(2026, 11, 7, h);
  const b = { sales: [{ id: 's1', buyer: 'Blake', player: '12', qty: 2, unit: 1, pricing: 'unit', day: '2026-12-07', at: at(9), void: false, term: 'once', events: [] },
    { id: 's2', buyer: 'Casey', player: '13', qty: 5, unit: 1, pricing: 'unit', day: '2026-12-07', at: at(9), void: false, term: 'once', events: [{ id: 'm1', kind: 'delivery', n: 3, day: '2026-12-07', at: at(9), void: false }] }], uses: [] };
  const trained = [...[1, 2, 3].map(i => ({ kind: 'trained', at: at(10) + i, day: '2026-12-07', who: 12, name: 'Blake', role: 'Cleaner' })),
    ...[1, 2, 3].map(i => ({ kind: 'trained', at: at(11) + i, day: '2026-12-07', who: 13, name: 'Casey', role: 'Cleaner' }))];
  const r = t.tlImportTraining(b, trained, at(20));
  assert.deepEqual([r.added, r.delivered, r.covered], [6, 2, 3]);
  assert.deepEqual(b.uses.filter(u => !u.void).map(u => [u.who, u.n]), [[12, 1]]);
  assert.equal(b.sales[1].events.length, 1);
  // A sale booked after the training day does not claim it.
  const c = { sales: [{ id: 's9', buyer: 'Blake', player: '12', qty: 2, unit: 1, pricing: 'unit', day: '2026-12-08', at: at(30), void: false, term: 'once', events: [] }], uses: [] };
  assert.equal(t.tlImportTraining(c, trained.slice(0, 1), at(20)).delivered, 0);
});

test('price forecast: customers from similar conditions, units per customer from prices actually charged', () => {
  const t = candle();
  const D = 86400000, base = Date.UTC(2026, 10, 1, 19);
  // 12 closes: Scented Candle at $300 for 6 days (0.20 per customer), then $330 for 6 days (0.16 per customer).
  // Tea Light always $60 (0.5 per customer). Customers 1000 on good days; two low-efficiency days with 600.
  const rows = Array.from({ length: 12 }, (_, i) => {
    const at = base + i * D, cust = i === 3 || i === 9 ? 600 : 1000, eff = i === 3 || i === 9 ? 70 : 98, sp = i < 6 ? 300 : 330, su = Math.round(cust * (i < 6 ? 0.2 : 0.16)), tu = cust * 0.5;
    const stock = [{ name: 'Scented Candle', sold: su, price: sp, currentPrice: sp, worth: su * sp, stock: 500, cost: 100 }, { name: 'Tea Light', sold: tu, price: 60, currentPrice: 60, worth: tu * 60, stock: 900, cost: 20 }];
    return { schema: 2, reportDay: new Date(at).toISOString().slice(0, 10), reportSettled: true, at, customers: cust, efficiency: eff, environment: 100, ad: 1000, revenue: su * sp + tu * 60, stock };
  });
  const now = base + 12 * D;
  const m = { efficiency: 98, environment: 100, ad: 1000, stock: [{ name: 'Scented Candle', price: 330, cost: 100 }, { name: 'Tea Light', price: 60, cost: 20 }] };
  const c = t.customerForecast(rows, m);
  assert.deepEqual([c.customers, c.basis], [1000, 'similar']); // the two low-efficiency days are left out
  const r = t.priceResponse(rows, 'Scented Candle');
  assert.equal(r.groups.length, 2);
  assert.ok(r.fit && r.fit.b < -2 && r.fit.b > -2.5); // ln(0.16/0.20)/ln(330/300) = -2.34
  const f = t.priceForecast(m, rows, { mode: 'Growth' }, now);
  const sc = f.rows.find(x => x.name === 'Scented Candle'), tl = f.rows.find(x => x.name === 'Tea Light');
  assert.equal(Math.round(sc.units), 160);
  // Measured: $300 sold more value than $330 (200 x 300 > 160 x 330). With that steep response, the fit
  // prefers $297, 1% below the lowest measured price (inside the 10% limit); nothing beyond 10% is used.
  assert.deepEqual([sc.best.price, sc.best.how], [297, 'fitted']);
  assert.ok(sc.best.value > 60000 && sc.value < 53000);
  assert.equal(tl.best.price, 60); // one price only: no response is invented
  assert.equal(tl.measuredPrices, 1);
  // Profit mode ranks by gross profit, using cost: 160 x (330 - 100) = 36,800 at today's price.
  const pf = t.priceForecast(m, rows, { mode: 'Profit' }, now).rows[0];
  assert.equal(Math.round(pf.value), 36800);
  assert.ok(pf.best.value > 40000); // $297: about 204.8 x 197
  // Track record: the saved forecast is scored when its close is read; a changed price is not scored.
  let S = t.forecastState(null, m, rows, { mode: 'Growth' }, now);
  assert.equal(S.next.day, t.nextCloseDay(now));
  const day = S.next.day, actual = { ...rows[11], reportDay: day, at: Date.parse(day + 'T19:00:00Z') };
  S = t.forecastState(S, m, [...rows, actual], { mode: 'Growth' }, Date.parse(day + 'T19:00:00Z'));
  assert.equal(S.scored.length, 1);
  assert.ok(S.scored[0].miss < 0.01);
  const changed = { ...actual, reportDay: S.next.day, stock: actual.stock.map(x => x.name === 'Tea Light' ? { ...x, price: 61, currentPrice: 61, worth: x.sold * 61 } : x) };
  changed.revenue = changed.stock.reduce((a, x) => a + x.worth, 0);
  const S2 = t.forecastState(S, m, [...rows, actual, changed], { mode: 'Growth' }, Date.parse(changed.reportDay + 'T19:00:00Z'));
  assert.equal(S2.scored.at(-1).skipped, 'a price changed before the close');
  const rec = t.forecastRecord(S2);
  assert.deepEqual([rec.n, rec.skipped, rec.proven], [1, 1, false]);
  assert.equal(t.forecastRecord({ scored: Array.from({ length: 5 }, (_, i) => ({ day: 'd' + i, miss: 0.04 })) }).proven, true);
  assert.equal(t.forecastRecord({ scored: Array.from({ length: 5 }, (_, i) => ({ day: 'd' + i, miss: 0.2 })) }).proven, false);
  // Not proven: no forecast-led test.
  assert.equal(t.forecastProposal(f, rec, m, rows, { mode: 'Growth' }, [], now), null);
});

test('stock health: days of stock, overstock and a full warehouse (the 499,997 of 500,000 case)', () => {
  const t = candle();
  const row = (name, cost, stock, ordered, demand) => ({ name, cost, stock, ordered, demand });
  const m = { storage: 500000, stock: [row('Scented Candle', 100, 273787, 226200, 5000), row('Tea Light', 20, 10, 0, 100)] };
  const h = t.stockHealth(m, { days: 3 });
  assert.equal(h.full, true);
  assert.deepEqual(h.over.map(r => [r.name, Math.round(r.days)]), [['Scented Candle', 100]]);
  assert.deepEqual(h.low.map(r => r.name), ['Tea Light']);
  // Tied up: stock beyond 3 days of sales, at cost.
  assert.equal(h.tied, (499987 - 15000) * 100);
  const plan = t.todayPlan({ stock: m.stock, funds: 1e9, payroll: 1, ad: 1 }, { health: h, trains: null });
  const item = plan.items.find(i => /Storage full/.test(i.title));
  assert.ok(item && item.level === 'urgent', JSON.stringify(plan.items.map(i => i.title)));
  assert.match(item.title, /Tea Light runs out in under a day/);
  assert.match(item.detail, /Scented Candle 100 days/);
  // Room left: overstock is information, not urgent.
  const roomy = t.stockHealth({ ...m, storage: 2000000 }, { days: 3 });
  const p2 = t.todayPlan({ stock: m.stock, funds: 1e9, payroll: 1, ad: 1 }, { health: roomy, trains: null });
  assert.equal(p2.items.find(i => /Overstocked/.test(i.title)).level, 'info');
});

test('buyer reminders: unpaid for 2+ days and weekly/monthly deals ending soon', () => {
  const t = candle();
  const now = Date.UTC(2026, 11, 7, 12);
  const sale = (id, buyer, day, extra = {}) => ({ id, buyer, player: '', day, qty: 10, unit: 100, pricing: 'unit', at: Date.parse(day), void: false, events: [], term: 'once', ...extra });
  const b = { sales: [
    sale('a', 'Old', '2026-12-04'),
    sale('b', 'New', '2026-12-07'),
    sale('c', 'Paid', '2026-12-01', { events: [{ id: 'p', kind: 'payment', n: 1000, day: '2026-12-01', at: 1, void: false }] }),
    sale('d', 'Weekly', '2026-12-03', { term: 'week', start: '2026-12-03', events: [{ id: 'q', kind: 'payment', n: 1000, day: '2026-12-03', at: 1, void: false }] }),
    sale('e', 'Renewed', '2026-12-03', { term: 'week', start: '2026-12-03', events: [{ id: 'r', kind: 'payment', n: 1000, day: '2026-12-03', at: 1, void: false }] }),
    sale('f', 'Renewed', '2026-12-06', { events: [{ id: 's', kind: 'payment', n: 1000, day: '2026-12-06', at: 1, void: false }] }),
  ] };
  const c = t.tlChase(b, now);
  assert.deepEqual(c.map(x => [x.kind, x.buyer]), [['unpaid', 'Old'], ['ending', 'Weekly']]);
  assert.equal(c[1].end, '2026-12-09');
  assert.match(t.tlRenewMessage(b.sales[3]), /weekly train deal \(2026-12-03 to 2026-12-09\) ends 2026-12-09\. 0 of 10 trains delivered, 10 still owed\. Would you like to renew\?/);
  const plan = t.todayPlan({ stock: [], funds: 1e9, payroll: 1, ad: 1 }, { chase: c, trains: null });
  const collect = plan.items.find(i => /Collect/.test(i.title));
  assert.deepEqual(collect.act, { label: 'Message Old', sale: 'a', kind: 'status' });
  assert.equal(plan.items.find(i => /deal ends/.test(i.title)).act.kind, 'renew');
});

test('backup merge joins two devices without losing or duplicating anything', () => {
  const t = candle();
  const ev = (id, kind, n, extra = {}) => ({ id, kind, n, day: '2026-12-05', at: 1, void: false, ...extra });
  const sale = (id, events) => ({ id, buyer: 'B', player: '12', day: '2026-12-05', qty: 10, unit: 100, pricing: 'unit', at: 1, void: false, events, term: 'once' });
  const phone = { schema: 2, company: 5, rev: 4, days: { '2026-12-05': [{ at: 10, bank: 3, expected: null }] }, uses: [{ id: 'u1', day: '2026-12-05', n: 1, at: 1, void: false }],
    sales: [sale('s1', [ev('e1', 'payment', 500)])] };
  const pc = { schema: 2, company: 5, rev: 9, days: { '2026-12-05': [{ at: 20, bank: 5, expected: null }] }, uses: [{ id: 'u1', day: '2026-12-05', n: 1, at: 1, void: true }, { id: 'u2', day: '2026-12-05', n: 2, at: 2, void: false }],
    sales: [sale('s1', [ev('e1', 'payment', 500), ev('e2', 'delivery', 3)]), sale('s2', [])] };
  const m = t.mergeBook(phone, pc);
  assert.deepEqual(m.sales.map(s => [s.id, s.events.map(e => e.id).join('+')]), [['s1', 'e1+e2'], ['s2', '']]);
  assert.deepEqual(m.uses.map(u => [u.id, u.void]), [['u1', true], ['u2', false]], 'a reversal on either device stays reversed');
  assert.deepEqual(m.days['2026-12-05'].map(o => o.at), [10, 20]);
  assert.equal(m.rev, 9);
  // Merging the same backup again changes nothing.
  assert.deepEqual(t.mergeBook(m, pc).sales, m.sales);
  // Closes: one per day, existing kept, sorted.
  const r = t.mergeReports([{ reportDay: '2026-12-05', stock: [], v: 'here' }], [{ reportDay: '2026-12-05', stock: [], v: 'there' }, { reportDay: '2026-12-04', stock: [] }]);
  assert.deepEqual(r.map(x => [x.reportDay, x.v]), [['2026-12-04', undefined], ['2026-12-05', 'here']]);
  // Forecast record: scored closes joined by day.
  assert.equal(t.mergeForecast({ v: 1, scored: [{ day: 'a' }] }, { v: 1, scored: [{ day: 'a' }, { day: 'b' }] }).scored.length, 2);
  // Only backups of this company are accepted; old train-only backups still load.
  assert.throws(() => t.backupParts({ app: 'gkc-backup', v: 1, company: 6 }, 5), /not a backup of this company/);
  assert.deepEqual(Object.keys(t.backupParts({ app: 'gkc-train-ledger', book: phone }, 5)), ['book']);
});

test('customer forecast uses daily reports and the weekday pattern', () => {
  const t = candle();
  // 8 weeks of daily reports: Saturdays get 1,500 customers, other days 1,000.
  const days = {};
  const start = Date.UTC(2026, 9, 12); // Monday 12 Oct
  for (let i = 0; i < 56; i++) { const d = new Date(start + i * 86400000); days[d.toISOString().slice(0, 10)] = { customers: d.getUTCDay() === 6 ? 1500 : 1000, income: 1 }; }
  const now = Date.UTC(2026, 11, 5, 12); // Saturday 5 Dec, before the close
  const f = t.weekdayFactors(days, now);
  assert.ok(Math.abs(f[6] - 1.5) < 1e-9 && Math.abs(f[1] - 1) < 1e-9);
  const sat = t.customerForecast([], {}, { days, day: '2026-12-05', now });
  assert.deepEqual([sat.basis, sat.weekday, Math.round(sat.customers)], ['reports', true, 1500]);
  const mon = t.customerForecast([], {}, { days, day: '2026-12-07', now });
  assert.equal(Math.round(mon.customers), 1000);
  // Without reports and with fewer than 3 closes there is no forecast.
  assert.equal(t.customerForecast([], {}, {}), null);
});

test('same-type snapshot also gives weekly customers per star when Torn includes them', () => {
  const t = candle();
  const rows = ['id,type,rating,weekly_income,weekly_customers', '5,8,6,100,10', ...[1, 2, 3, 4, 5].map(i => `${10 + i},8,7,${1000 * i},${100 * i}`)];
  const b = t.snapshotCohorts(rows.join('\n'), 5);
  assert.deepEqual([b[7].n, b[7].median, b[7].customers], [5, 3000, 300]);
  const noCust = t.snapshotCohorts(['id,type,rating,weekly_income', '5,8,6,100', '9,8,7,5'].join('\n'), 5);
  assert.equal(noCust[7].customers, null);
});

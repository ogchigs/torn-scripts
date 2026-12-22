// Synthetic Torn-shaped data for offline tests. Field names follow the v1 API
// as the script reads them; values are invented and are not live Torn data.
'use strict';
const path = require('path');

function load() {
  // Fresh module instance per call so catalogue state does not leak between tests.
  const file = path.join(__dirname, '..', '..', 'gk-company-desk.user.js');
  delete require.cache[require.resolve(file)];
  return require(file);
}

const catalog = {
  companies: {
    8: {
      name: 'Candle Shop',
      positions: {
        'Quality Controller': { man_required: 0, int_required: 1500, end_required: 1000, man_gain: 0, int_gain: 40, end_gain: 20, special_ability: 'None' },
        'Sales Assistant': { man_required: 1000, int_required: 0, end_required: 1500, man_gain: 20, int_gain: 0, end_gain: 40, special_ability: 'None' },
        'Trainer': { man_required: 1200, int_required: 1200, end_required: 0, man_gain: 30, int_gain: 30, end_gain: 0, special_ability: 'Trainer' },
      },
      stock: { 'Scented Candle': { cost: 100, rrp: 300 }, 'Tea Light': { cost: 20, rrp: 60 } },
      specials: { 'Warm Glow': { rating_required: 1, cost: 1, effect: 'Example' } },
    },
    2: {
      name: 'Law Firm',
      positions: {
        'Lawyer': { man_required: 0, int_required: 2000, end_required: 1000, man_gain: 0, int_gain: 50, end_gain: 25, special_ability: 'None' },
      },
      stock: {},
      specials: {},
    },
  },
};

function employee(id, name, position, stats, extra = {}) {
  return Object.assign({ id, name, position, wage: 1000, days_in_company: 30,
    manual_labor: stats[0], intelligence: stats[1], endurance: stats[2],
    effectiveness: { working_stats: null, total: 100 } }, extra);
}

module.exports = { load, catalog, employee };

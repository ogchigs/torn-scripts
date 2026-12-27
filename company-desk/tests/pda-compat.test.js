'use strict';
// Mirrors Torn PDA's userscript preprocessing (adaptBody/_normalizeQuotes and wrapSource in
// Manuito83/torn-pda lib/models/userscript_model.dart), as grassy-knoll-hq's Candle test does.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path'), { Script } = require('vm');
const source = fs.readFileSync(path.join(__dirname, '..', '..', 'gk-company-desk.user.js'), 'utf8');
const adaptBody = text => text.replaceAll('###PDA-APIKEY###', '0123456789ABCDEF').replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
const wrapSource = text => '(function() {const PDA_storage = window.__pdaStorageFactory && window.__pdaStorageFactory("test");' + text + '}());';

test('Company Desk compiles before and after Torn PDA preprocessing', () => {
  assert.doesNotThrow(() => new Script(source));
  assert.doesNotThrow(() => new Script(wrapSource(adaptBody(source))));
});
test('no literal smart quotes for PDA to rewrite', () => {
  assert.doesNotMatch(source, /[‘’“”]/);
});
test('the PDA key placeholder appears exactly once, in the PDA key constant', () => {
  assert.equal(source.split('###PDA-APIKEY###').length - 1, 1);
  assert.match(source, /const PDA_KEY='###PDA-APIKEY###'/);
});
test('header declares api.torn.com plus the Discord bug-report host and no automatic-action permissions', () => {
  const header = source.slice(0, source.indexOf('// ==/UserScript=='));
  assert.deepEqual([...header.matchAll(/@connect\s+(\S+)/g)].map(m => m[1]), ['api.torn.com', 'deepwater-discord-bot.grassyknoll.workers.dev']);
  assert.doesNotMatch(source, /\.submit\(|\.click\(\)(?!;a\.remove)|dispatchEvent/);
});

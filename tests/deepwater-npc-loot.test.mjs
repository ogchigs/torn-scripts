import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const Core = require(path.join(root, 'deepwater-npc-loot.user.js'));
const source = fs.readFileSync(path.join(root, 'deepwater-npc-loot.user.js'), 'utf8');

test('Deepwater NPC Loot 1.0.1 uses Torn page.php attack links', () => {
  assert.equal(Core.VERSION, '1.0.1');
  assert.match(source, /@version\s+1\.0\.1/);
  assert.equal(Core.attackUrl(4), 'https://www.torn.com/page.php?sid=attack&user2ID=4');
  assert.doesNotMatch(source, /loader\.php\?sid=attack/);
});

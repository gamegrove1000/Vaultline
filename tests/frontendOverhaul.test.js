import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseHashRoute } from '../src/spaRouter.js';
import { getSavedTheme } from '../src/theme.js';

test('Overhaul Check 1: index.html has zero duplicate HTML IDs', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  const counts = new Map();
  for (const id of ids) counts.set(id, (counts.get(id) || 0) + 1);
  const duplicates = [...counts.entries()].filter(([, c]) => c > 1);
  assert.deepEqual(duplicates, []);
});

test('Overhaul Check 2: 4 primary routes and repaired family/legacy routes resolve cleanly', () => {
  assert.deepEqual(parseHashRoute('#/home'), { route: 'home', subRoute: '' });
  assert.deepEqual(parseHashRoute('#/photos'), { route: 'photos', subRoute: '' });
  assert.deepEqual(parseHashRoute('#/devices'), { route: 'devices', subRoute: '' });
  assert.deepEqual(parseHashRoute('#/storage'), { route: 'settings', subRoute: 'advanced' });
  assert.deepEqual(parseHashRoute('#/settings'), { route: 'settings', subRoute: '' });
  assert.deepEqual(parseHashRoute('#/family'), { route: 'devices', subRoute: 'family' });
  assert.deepEqual(parseHashRoute('#/family/join'), { route: 'devices', subRoute: 'family-join' });
  assert.deepEqual(parseHashRoute('#/laptop'), { route: 'devices', subRoute: 'personal' });
  assert.deepEqual(parseHashRoute('#/keys'), { route: 'settings', subRoute: 'keys' });
});

test('Overhaul Check 3: Light and dark themes defined in tokens.css and persisted in theme.js', () => {
  const tokens = fs.readFileSync('src/styles/tokens.css', 'utf8');
  assert.match(tokens, /\[data-theme='dark'\]/);
  assert.match(tokens, /\[data-theme='light'\]/);
  assert.equal(getSavedTheme(), 'dark');
});

test('Overhaul Check 4: Non-blocking startup attaches router before async runtime init', () => {
  const shell = fs.readFileSync('src/appShell.js', 'utf8');
  const routerIdx = shell.indexOf('router.init()');
  const runtimeIdx = shell.indexOf('await initSharedRuntime()');
  assert.ok(routerIdx > 0 && runtimeIdx > routerIdx, 'router.init() must run before await initSharedRuntime()');
  assert.match(shell, /finally\s*\{\s*await hideSplashWhenReady\(\)/);
});

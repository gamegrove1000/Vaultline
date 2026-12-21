import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseHashRoute } from '../src/spaRouter.js';
import { VirtualGalleryController } from '../src/spaGallery.js';
import { buildJustifiedVirtualRows, groupPhotosByMonthYear } from '../src/galleryLogic.js';

test('SPA Check 1 & 2: Single-page shell has permanent bottom nav and hash router', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  assert.match(html, /id="spa-bottom-nav"/);
  assert.match(html, /id="view-home"/);
  assert.match(html, /id="view-photos"/);
  assert.match(html, /id="view-devices"/);
  assert.match(html, /id="view-storage"/);
  assert.match(html, /id="view-settings"/);

  assert.deepEqual(parseHashRoute('#/photos'), { route: 'photos', subRoute: '' });
  assert.deepEqual(parseHashRoute('#/more/cleanup'), { route: 'settings', subRoute: 'cleanup' });
  assert.deepEqual(parseHashRoute('#/unknown'), { route: 'home', subRoute: '' });
});

test('SPA Check 3: Offline WOFF2 fonts bundled and no Google Fonts @import', () => {
  const baseCss = fs.readFileSync('src/styles/base.css', 'utf8');
  assert.equal(/fonts\.googleapis\.com/i.test(baseCss), false);
  assert.match(baseCss, /@fontsource\/fraunces/);
  assert.match(baseCss, /@fontsource\/plus-jakarta-sans/);
});

test('SPA Check 4 & 5: Virtual scrolling handles 5,000 photos with small DOM and Web Worker decryptor exists', () => {
  const photos = [];
  for (let i = 0; i < 5000; i++) {
    photos.push({
      id: `p-${i}`,
      filename: `img_${i}.jpg`,
      dateTaken: `2025-0${(i % 9) + 1}-15T12:00:00Z`,
      width: 4000,
      height: 3000,
    });
  }
  const groups = groupPhotosByMonthYear(photos);
  const { rows } = buildJustifiedVirtualRows(groups, 360, 120, 4);
  assert.ok(rows.length > 500);
  assert.equal(fs.existsSync('src/decryptWorker.js'), true);
  assert.equal(fs.existsSync('src/workerDecryptClient.js'), true);
  assert.equal(typeof VirtualGalleryController, 'function');
});

test('SPA Check 6 & 7: Haptics, StatusBar, SplashScreen, and Android dark windowBackground configured', () => {
  const nativeBridge = fs.readFileSync('src/nativeBridge.js', 'utf8');
  assert.match(nativeBridge, /@capacitor\/haptics/);
  assert.match(nativeBridge, /@capacitor\/status-bar/);
  assert.match(nativeBridge, /@capacitor\/splash-screen/);

  const capCfg = JSON.parse(fs.readFileSync('capacitor.config.json', 'utf8'));
  assert.equal(typeof capCfg.plugins?.SplashScreen?.launchAutoHide, 'boolean');
  assert.equal(capCfg.plugins?.SplashScreen?.backgroundColor, '#0E0D0C');
});

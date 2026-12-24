import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('Exhaustive Audit 1: Every button, input, and select with an ID in index.html is wired in appShell.js or familyUi.js', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  const jsCombined =
    fs.readFileSync('src/appShell.js', 'utf8') +
    '\n' +
    fs.readFileSync('src/familyUi.js', 'utf8') +
    '\n' +
    fs.readFileSync('src/welcomeMoment.js', 'utf8');

  const controlMatches = [...html.matchAll(/<(button|input|select)\b[^>]*\bid="([^"]+)"[^>]*>/g)];
  assert.ok(controlMatches.length >= 40, `Expected >=40 controls, found ${controlMatches.length}`);

  const unwired = [];
  for (const [, tag, id] of controlMatches) {
    const hasInlineHandler = new RegExp(`id="${id}"[^>]*onclick=`).test(html);
    const referencedInJs = jsCombined.includes(id);
    if (!hasInlineHandler && !referencedInJs) {
      unwired.push(`${tag}#${id}`);
    }
  }
  assert.deepEqual(unwired, [], `Unwired controls found: ${unwired.join(', ')}`);
});

test('Exhaustive Audit 2: Every <a href="/..."> link in index.html points to an existing built page', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  const hrefs = [...html.matchAll(/href="\/([^"]+\.html)"/g)].map((m) => m[1]);
  assert.ok(hrefs.length > 0);
  for (const file of hrefs) {
    assert.equal(fs.existsSync(file), true, `Missing target page: ${file}`);
  }
});

test('Exhaustive Audit 3: Every modal/sheet and viewer has both open and close wiring', () => {
  const js = fs.readFileSync('src/appShell.js', 'utf8');
  for (const modalId of ['spa-upload-modal', 'spa-perm-modal', 'spa-battery-modal', 'spa-free-space-modal', 'spa-viewer']) {
    assert.equal(js.includes(modalId), true, `Missing modal/viewer wiring for ${modalId}`);
  }
  assert.match(js, /onCloseOverlay/);
});

test('Exhaustive Audit 4: CSS has no WebView scroll-locking rules and strictly tier-gates backdrop blur', () => {
  const css = fs.readFileSync('src/styles/base.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const htmlBodySection = css.split('.v-display-xl')[0];
  assert.equal(/overflow-x:\s*hidden/i.test(htmlBodySection), false, 'html/body must not use overflow-x: hidden');
  assert.match(css, /\[data-glass-tier='low'\][\s\S]*backdrop-filter:\s*none/i, 'LOW tier must disable backdrop-filter');
  assert.match(css, /-webkit-overflow-scrolling:\s*touch/);
  assert.match(css, /overscroll-behavior-y:\s*contain/);
});

test('Exhaustive Audit 5: Laptop app (host-app) buttons are all wired in renderer.js', () => {
  const hostHtml = fs.readFileSync('host-app/index.html', 'utf8');
  const hostJs = fs.readFileSync('host-app/renderer.js', 'utf8');
  const ids = [...hostHtml.matchAll(/<(button|input)\b[^>]*\bid="([^"]+)"/g)].map((m) => m[2]);
  const missing = ids.filter((id) => !hostJs.includes(id));
  assert.deepEqual(missing, [], `Unwired host-app controls: ${missing.join(', ')}`);
});

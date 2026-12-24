import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

console.log('=== SUBERN RELEASE GATE (release:check) ===');

// 1. Run full unit test suite
console.log('[1/6] Running unit test suite (npm test)...');
execSync('npm test', { stdio: 'inherit' });

// 2. Build production release bundle (excludes design.html and admin.html)
console.log('[2/6] Building production release web bundle (VITE_RELEASE_BUILD=true)...');
execSync('npx vite build', {
  stdio: 'inherit',
  env: { ...process.env, VITE_RELEASE_BUILD: 'true' },
});

// 3. Scan dist/ for banned artifacts, secrets, localStorage account mirror, in-memory family class, and old nav bar
console.log('[3/6] Scanning dist/ bundle for security, navigation, and plain-language invariants...');
if (fs.existsSync('dist/design.html') || fs.existsSync('dist/admin.html')) {
  throw new Error('RELEASE GATE FAILED: design.html or admin.html found in dist/');
}
if (!fs.existsSync('dist/reset-password.html')) {
  throw new Error('RELEASE GATE FAILED: dist/reset-password.html missing from production bundle');
}
if (fs.existsSync('src/familyHub.js')) {
  throw new Error('RELEASE GATE FAILED: in-memory src/familyHub.js still exists in src/');
}

function walk(dir) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

const leakedSecrets = [];
if (fs.existsSync('.env.test')) {
  for (const line of fs.readFileSync('.env.test', 'utf8').split(/\r?\n/)) {
    const m = line.match(/^SUPABASE_SERVICE_ROLE_KEY=(.+)$/);
    if (m && m[1].trim().length > 8) leakedSecrets.push(m[1].trim());
  }
}

const distFiles = walk('dist').filter((f) => /\.(js|html|css)$/i.test(f));
for (const file of distFiles) {
  const txt = fs.readFileSync(file, 'utf8');
  if (/InMemoryFamilyHubTestHelper|FamilyHubService/.test(txt)) {
    throw new Error(`RELEASE GATE FAILED: In-memory family class found in ${file}`);
  }
  if (/localStorage\.setItem\([^)]*accounts_v1/.test(txt)) {
    throw new Error(`RELEASE GATE FAILED: localStorage account mirror write found in ${file}`);
  }
  if (/sb_secret_[A-Za-z0-9_-]{8,}|SUPABASE_SERVICE_ROLE_KEY|CODE_HMAC_SECRET|EASY_RECOVERY_SECRET|VITE_WORKER_TOKEN|WORKER_AUTH_TOKEN|"role"\s*:\s*"service_role"|eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9\.[A-Za-z0-9_-]*c2VydmljZV9yb2xl/i.test(txt)) {
    throw new Error(`RELEASE GATE FAILED: Secret/service_role/worker-token pattern found in ${file}`);
  }
  for (const sec of leakedSecrets) {
    if (txt.includes(sec)) {
      throw new Error(`RELEASE GATE FAILED: Actual .env.test secret value found in ${file}`);
    }
  }
}

// Confirm legacy standalone pages only redirect and contain NO old bottom nav bar ("My photos" + "Keys" nav)
for (const legacy of ['devices.html', 'gallery.html', 'account.html', 'cleanup.html', 'files.html', 'memories.html', 'share.html']) {
  const content = fs.readFileSync(path.join('dist', legacy), 'utf8');
  if (/<nav/i.test(content)) {
    throw new Error(`RELEASE GATE FAILED: Old <nav> bar found in dist/${legacy}`);
  }
}

// 4. Plain-language scan on visible main-screen text of dist/index.html
const distIndex = fs.readFileSync('dist/index.html', 'utf8');
// Remove <script>, <style>, <svg>, and collapsed <details> Advanced blocks, then strip HTML tags to inspect visible user copy
const visibleMainHtml = distIndex
  .replace(/<script[\s\S]*?<\/script>/gi, ' ')
  .replace(/<style[\s\S]*?<\/style>/gi, ' ')
  .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
  .replace(/<details[\s\S]*?<\/details>/gi, ' ');

// Also check placeholder="..." attributes + visible text nodes
const placeholders = [...visibleMainHtml.matchAll(/placeholder="([^"]*)"/gi)].map((m) => m[1]).join(' ');
const textOnly = `${visibleMainHtml.replace(/<[^>]+>/g, ' ')} ${placeholders}`;

// Banned words on normal screens: vault, queue, hub, hash, sha, host, pairing, encrypt, argon, presigned, RLS
const bannedChecks = [
  { name: 'vault', re: /\bvault\b/i },
  { name: 'queue', re: /\bqueue\b/i },
  { name: 'hub', re: /\bhub\b/i },
  { name: 'hash', re: /\bhash\b/i },
  { name: 'sha', re: /\bsha(?:-?256)?\b/i },
  { name: 'host', re: /\bhost\b/i },
  { name: 'pairing', re: /\bpairing\b/i },
  { name: 'encrypt', re: /\bencrypt(?:ed|ion|ing)?\b/i },
  { name: 'argon', re: /\bargon(?:2|2id)?\b/i },
  { name: 'presigned', re: /\bpresigned\b/i },
  { name: 'RLS', re: /\brls\b/i },
];

for (const b of bannedChecks) {
  const m = textOnly.match(b.re);
  if (m) {
    throw new Error(`RELEASE GATE FAILED: Banned jargon word "${m[0]}" found on main screens of index.html`);
  }
}
console.log('[PASS] Bundle security, single-nav, and plain-language checks passed!');

// 4b. Run Upload Pipeline & Worker Auth verification checks
console.log('[3b/6] Running Upload Pipeline & Worker Auth verification suite...');
execSync('node scripts/verify-worker-auth.mjs', { stdio: 'inherit' });
execSync('node --test tests/uploadPipelineAndAuth.test.js', { stdio: 'inherit' });

// 5. Run live backend E2E verifications (Auth/DB/Forgot-Password/Delete-Account + 3-Account Family)
console.log('[4/6] Running live Auth, DB Registration, Forgot Password & Delete Account E2E test...');
execSync('node scripts/e2e-real-auth.mjs', { stdio: 'inherit' });

console.log('[5/6] Running live 3-account Family E2E test against real Supabase + Cloudflare R2...');
execSync('node scripts/e2e-real-family.mjs', { stdio: 'inherit' });

console.log('[6/6] RELEASE GATE PASSED — safe to build Release APK!');

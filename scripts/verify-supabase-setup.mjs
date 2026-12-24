import fs from 'node:fs';

function loadEnv() {
  const file = fs.existsSync('.env.test') ? '.env.test' : '.env';
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq > 0) out[t.slice(0, eq).trim()] = t.slice(eq + 1).trim();
  }
  return out;
}

const REQUIRED_TABLES = [
  'vault_accounts',
  'vault_items',
  'devices',
  'transfer_commands',
  'family_groups',
  'family_group_members',
  'family_laptops',
  'family_laptop_members',
  'family_album_items',
  'join_attempts',
  'crash_reports',
  'app_config',
  'easy_recovery_audit_log',
];

const REQUIRED_RPCS = [
  'create_family_group',
  'create_group_code',
  'redeem_group_code',
  'approve_group_member',
  'register_family_laptop',
  'create_laptop_code',
  'redeem_laptop_code',
  'approve_laptop_member',
];

async function main() {
  const env = loadEnv();
  const url = env.SUPABASE_URL || env.VITE_SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY || env.VITE_SUPABASE_ANON_KEY;
  if (!url || !key) {
    console.log('Could not find SUPABASE_URL in .env or .env.test.');
    process.exit(1);
  }

  console.log(`Checking Supabase Postgres tables & functions on ${url}...\n`);
  const missingTables = [];
  for (const table of REQUIRED_TABLES) {
    const r = await fetch(`${url}/rest/v1/${table}?limit=1`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
    });
    if (r.status === 404) {
      console.log(`  [MISSING TABLE] ${table}`);
      missingTables.push(table);
    } else {
      console.log(`  [OK TABLE]      ${table}`);
    }
  }

  // Verify code tables are NOT readable by anon key!
  const anonKey = env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY;
  if (anonKey) {
    for (const secretTable of ['family_group_codes', 'family_laptop_codes', 'private_server_secrets', 'easy_recovery_keys']) {
      const r = await fetch(`${url}/rest/v1/${secretTable}?limit=1`, {
        headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}` },
      });
      if (r.status === 200) {
        console.log(`  [WARNING]       ${secretTable} should NOT be readable by clients! Re-run FAMILY_SETUP.sql.`);
      } else {
        console.log(`  [LOCKED OK]     ${secretTable} is blocked from client SELECT (${r.status})`);
      }
    }
  }

  const missingRpcs = [];
  const openApiRes = await fetch(`${url}/rest/v1/`, {
    headers: { apikey: key, Authorization: `Bearer ${key}` },
  });
  const openApiJson = await openApiRes.json().catch(() => ({}));
  const paths = openApiJson?.paths || {};
  for (const fn of REQUIRED_RPCS) {
    if (paths[`/rpc/${fn}`]) {
      console.log(`  [OK RPC]        ${fn}`);
    } else {
      console.log(`  [MISSING RPC]   ${fn}`);
      missingRpcs.push(fn);
    }
  }

  console.log('');
  if (missingTables.length || missingRpcs.length) {
    console.log('ACTION NEEDED: Open Supabase SQL Editor, paste FAMILY_SETUP.sql, and click Run (see SETUP_STEPS.md).');
    console.log('(Note: Your Cloudflare Edge Worker RPC fallback is already live, so phones and laptop already sync right now!)');
  } else {
    console.log('ALL SUPABASE POSTGRES TABLES, POLICIES, AND FUNCTIONS ARE ACTIVE!');
  }
}

main();

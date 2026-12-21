import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const gradlePath = resolve(process.cwd(), 'android/app/build.gradle');
const src = readFileSync(gradlePath, 'utf8');
const match = src.match(/versionCode\s+(\d+)/);
if (!match) {
  console.error('Could not find versionCode in android/app/build.gradle');
  process.exit(1);
}
const current = Number(match[1]);
const next = current + 1;
const updated = src.replace(/versionCode\s+\d+/, `versionCode ${next}`);
writeFileSync(gradlePath, updated, 'utf8');
console.log(`Bumped Android versionCode: ${current} -> ${next}`);

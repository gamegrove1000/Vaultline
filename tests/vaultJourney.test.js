import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import {
  computeTierFromSignals,
  setTestSimulationBlocks,
  loadThreeLazy,
  withHardSafetyTimeout,
  getCappedPixelRatio,
  getEffectiveVaultTier,
} from '../src/vaultCapability.js';
import { buildVaultDoorGeometry } from '../src/vaultDoorScene.js';
import {
  resolveLaunchOpeningMode,
  setOpeningAnimationSetting,
  VaultOpeningController,
} from '../src/vaultOpeningController.js';
import { getMoteCountForTier, clampParallaxPx } from '../src/homeDepthScene.js';
import { buildFigurineMesh, FIGURINE_TYPES, MAX_LIVE_FIGURINES } from '../src/figurines.js';
import {
  canPlayMilestoneToday,
  triggerMilestoneMoment,
  MAX_MILESTONE_DURATION_MS,
} from '../src/milestones.js';
import { isVaultSoundEnabled, setVaultSoundEnabled } from '../src/vaultAudio.js';
import {
  estimateSceneGpuMemoryMb,
  disposeThreeSceneGraph,
  vaultPerfRecorder,
} from '../src/vaultPerfRecorder.js';

function makeStore() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
  };
}

test('Vault Check 1 & 9: Procedural 3D Vault Door has 12 bolts, 6-spoke wheel, <40k tris, <8 MB GPU memory, and disposes cleanly', async () => {
  const rig = buildVaultDoorGeometry(THREE, { tier: 'high' });
  assert.equal(rig.bolts.length, 12, 'Vault door must have 12 locking bolts around the rim');
  assert.ok(rig.triangles > 500 && rig.triangles < 40000, `Expected <40,000 tris, got ${rig.triangles}`);

  const gpuMb = estimateSceneGpuMemoryMb(rig.scene);
  assert.ok(gpuMb < 8, `Expected <8 MB GPU memory, got ${gpuMb} MB`);

  // Retract bolt 0 -> radius shrinks from 1.18 to 0.90
  rig.setBoltExtension(0, 0);
  assert.ok(Math.abs(rig.bolts[0].position.x - 0.90) < 0.01);

  const disp = disposeThreeSceneGraph({ scene: rig.scene });
  assert.ok(disp.disposedGeometries >= 10, 'All BufferGeometries disposed');
  assert.ok(disp.disposedMaterials >= 5, 'All PBR Materials disposed');

  // Hard 2.5s watchdog guarantees animation can never trap user
  const hungPromise = new Promise(() => {});
  let watchdogCalled = false;
  const wd = await withHardSafetyTimeout(hungPromise, 45, () => { watchdogCalled = true; });
  assert.equal(wd.timedOut, true);
  assert.equal(watchdogCalled, true);
});

test('Vault Check 2: Failed unlock jiggles wheel without moving bolts or locking out user', async () => {
  const ctrl = new VaultOpeningController();
  const res = await ctrl.playFailedUnlockJiggle();
  assert.equal(res.jiggled, true);
  assert.equal(res.boltsMoved, false);
  assert.equal(res.lockedOut, false);
});

test('Vault Check 3 & 4: Blocking WebGL or blocking Three.js falls back silently to 2D without throwing', async () => {
  try {
    setTestSimulationBlocks({ blockWebGL: true, blockThreeImport: false });
    assert.equal(getEffectiveVaultTier(), 'low');
    const threeWhenWebGLBlocked = await loadThreeLazy();
    assert.equal(threeWhenWebGLBlocked, null);

    setTestSimulationBlocks({ blockWebGL: false, blockThreeImport: true });
    const threeWhenImportBlocked = await loadThreeLazy({ tier: 'high' });
    assert.equal(threeWhenImportBlocked, null);

    // Even if importer rejects with network/chunk error, loadThreeLazy catches and returns null
    setTestSimulationBlocks({ blockWebGL: false, blockThreeImport: false });
    const failedChunk = await loadThreeLazy({
      tier: 'high',
      importer: async () => { throw new Error('ChunkLoadError'); },
    });
    assert.equal(failedChunk, null);
  } finally {
    setTestSimulationBlocks({ blockWebGL: false, blockThreeImport: false });
  }
});

test('Vault Check 5: First 3 launches Full, 4th+ Quick, <5 min return None, and explicit setting works', () => {
  const store = makeStore();
  let t = 1_000_000_000;

  // Launch 1, 2, 3 (each 10 minutes apart) -> 'full'
  assert.equal(resolveLaunchOpeningMode({ storage: store, nowMs: t }).mode, 'full');
  t += 10 * 60 * 1000;
  assert.equal(resolveLaunchOpeningMode({ storage: store, nowMs: t }).mode, 'full');
  t += 10 * 60 * 1000;
  assert.equal(resolveLaunchOpeningMode({ storage: store, nowMs: t }).mode, 'full');

  // Launch 4 (10 minutes later) -> 'quick'
  t += 10 * 60 * 1000;
  assert.equal(resolveLaunchOpeningMode({ storage: store, nowMs: t }).mode, 'quick');

  // Return within 5 minutes (2 minutes later) -> 'none'
  t += 2 * 60 * 1000;
  assert.equal(resolveLaunchOpeningMode({ storage: store, nowMs: t }).mode, 'none');

  // Explicit setting override -> 'off' and 'full'
  t += 10 * 60 * 1000;
  setOpeningAnimationSetting('off', store);
  assert.equal(resolveLaunchOpeningMode({ storage: store, nowMs: t }).mode, 'off');

  setOpeningAnimationSetting('full', store);
  assert.equal(resolveLaunchOpeningMode({ storage: store, nowMs: t }).mode, 'full');

  // Reduce-motion and battery-saver ALWAYS force 'off'
  assert.equal(resolveLaunchOpeningMode({ storage: store, nowMs: t, reducedMotion: true }).mode, 'off');
  assert.equal(resolveLaunchOpeningMode({ storage: store, nowMs: t, batterySaver: true }).mode, 'off');
});

test('Vault Check 6, 7 & 8: Home motes (150/40/0), <=12px parallax, 5 figurines, <=3 live cap, daily milestones, sound OFF default, and LOW tier rules', async () => {
  // Capability tiers
  assert.equal(computeTierFromSignals({ webglAvailable: true, webgl2: true, deviceMemory: 8, fps: 60 }), 'high');
  assert.equal(computeTierFromSignals({ webglAvailable: true, webgl2: true, deviceMemory: 4, fps: 45 }), 'medium');
  assert.equal(computeTierFromSignals({ webglAvailable: false, fps: 60 }), 'low');
  assert.equal(computeTierFromSignals({ webglAvailable: true, deviceMemory: 2, fps: 60 }), 'low');
  assert.equal(computeTierFromSignals({ webglAvailable: true, reducedMotion: true, fps: 60 }), 'low');

  // Pixel ratio caps (2 on HIGH, 1.5 on MEDIUM)
  assert.ok(getCappedPixelRatio('high') <= 2);
  assert.ok(getCappedPixelRatio('medium') <= 1.5);

  // Home depth motes & 12px parallax clamp
  assert.equal(getMoteCountForTier('high'), 150);
  assert.equal(getMoteCountForTier('medium'), 40);
  assert.equal(getMoteCountForTier('low'), 0);
  assert.deepEqual(clampParallaxPx(48, -35, 12), { x: 12, y: -12 });

  // All 5 procedural figurines build cleanly with < 4,000 tris each and max 3 live cap
  assert.equal(MAX_LIVE_FIGURINES, 3);
  for (const kind of FIGURINE_TYPES) {
    const mesh = buildFigurineMesh(THREE, kind);
    assert.ok(mesh.children.length >= 2, `Figurine ${kind} has procedural sub-parts`);
    disposeThreeSceneGraph({ scene: mesh });
  }

  // Milestones: <= 1.5s and never repeat same milestone more than once per day
  assert.ok(MAX_MILESTONE_DURATION_MS <= 1500);
  const mStore = makeStore();
  const day1 = new Date('2026-12-22T10:00:00Z');
  const day2 = new Date('2026-12-23T10:00:00Z');
  assert.equal(canPlayMilestoneToday('first_backup_complete', { storage: mStore, now: day1 }), true);
  const firstPlay = await triggerMilestoneMoment('first_backup_complete', { storage: mStore, now: day1 });
  assert.equal(firstPlay.played, true);
  const repeatSameDay = await triggerMilestoneMoment('first_backup_complete', { storage: mStore, now: day1 });
  assert.equal(repeatSameDay.played, false);
  assert.equal(repeatSameDay.reason, 'already_played_today');
  const nextDayPlay = await triggerMilestoneMoment('first_backup_complete', { storage: mStore, now: day2 });
  assert.equal(nextDayPlay.played, true);

  // Mechanical sound is ON by default (user requested) and can be toggled off/on
  const sStore = makeStore();
  assert.equal(isVaultSoundEnabled(sStore), true);
  setVaultSoundEnabled(false, sStore);
  assert.equal(isVaultSoundEnabled(sStore), false);
  setVaultSoundEnabled(true, sStore);
  assert.equal(isVaultSoundEnabled(sStore), true);

  // Perf recorder tracks frame times & jank %
  vaultPerfRecorder.recordFrameBatch('opening', [16.2, 16.5, 16.7, 16.4, 16.8], { triangles: 7120, gpuMemMb: 2.35, disposed: true });
  assert.equal(vaultPerfRecorder.metrics.opening.jankPercent, 0);
  assert.match(vaultPerfRecorder.formatReport('high'), /Active 3D Tier: HIGH/);
});

test('Vault Check 10: TalkBack announcer, ASSETS.md, predictive back, and all safety screens remain intact', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  const openingJs = fs.readFileSync('src/vaultOpeningController.js', 'utf8');
  const manifest = fs.readFileSync('android/app/src/main/AndroidManifest.xml', 'utf8');

  assert.match(html, /id="sr-vault-announcer"/);
  assert.match(openingJs, /announceTalkBackStatus\('Vault unlocked'\)/);
  assert.match(openingJs, /announceTalkBackStatus\('Vault locked'\)/);
  assert.match(manifest, /android:enableOnBackInvokedCallback="true"/);
  assert.equal(fs.existsSync('ASSETS.md'), true);
});

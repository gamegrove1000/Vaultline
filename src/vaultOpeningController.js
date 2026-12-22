/**
 * PARTS 3, 4 & 10: Cinematic Vault Opening, Failed-Unlock Jiggle, Opening Modes, Auto-Lock Reverse & 2D/A11y Fallbacks.
 * Hard invariants:
 * - Never blocks unlock or entry: hard 2.5s safety watchdog + tap-anywhere 150ms skip.
 * - First 3 launches = Full (~2.25s <= 2.6s); Launch 4+ = Quick (~0.95s); Return < 5 min = None (0ms).
 * - Setting "Opening animation: Full, Quick, Off" (forced Off on reduce-motion or low-battery/saver).
 * - Disposes all 3D geometries, materials, textures, and WebGLRenderer immediately after opening/closing.
 * - Announces "Vault unlocked" and "Vault locked" via TalkBack live region.
 */
import {
  getEffectiveVaultTier,
  loadThreeLazy,
  withHardSafetyTimeout,
  isReducedMotionPreferred,
  isBatterySaverActive,
} from './vaultCapability.js';
import { createVaultDoorWebGLController } from './vaultDoorScene.js';
import {
  playWheelTickSound,
  playBoltClunkSound,
  playDoorWhooshSound,
  playDoorLockCloseSound,
  warmUpVaultAudio,
  fireWarningJiggleFeedback,
} from './vaultAudio.js';
import { vaultPerfRecorder } from './vaultPerfRecorder.js';

const LAUNCH_COUNT_KEY = 'vaultline_vault_launch_count_v1';
const LAST_ACTIVE_MS_KEY = 'vaultline_vault_last_active_ms_v1';
const OPENING_SETTING_KEY = 'vaultline_opening_anim_setting_v1'; // 'auto' | 'full' | 'quick' | 'off'
const FIVE_MINUTES_MS = 5 * 60 * 1000;

const scheduleFrame =
  typeof requestAnimationFrame !== 'undefined'
    ? requestAnimationFrame
    : (cb) => setTimeout(() => cb(performance.now()), 16);
const cancelFrame =
  typeof cancelAnimationFrame !== 'undefined' ? cancelAnimationFrame : clearTimeout;

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function easeOutCubic(t) {
  return 1 - Math.pow(1 - t, 3);
}

export function getOpeningAnimationSetting(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    const v = storage?.getItem(OPENING_SETTING_KEY);
    if (v === 'full' || v === 'quick' || v === 'off' || v === 'auto') return v;
  } catch {}
  return 'auto';
}

export function setOpeningAnimationSetting(mode, storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  const clean = mode === 'full' || mode === 'quick' || mode === 'off' ? mode : 'auto';
  try {
    storage?.setItem(OPENING_SETTING_KEY, clean);
  } catch {}
  return clean;
}

export function recordActivityTimestamp(nowMs = Date.now(), storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    storage?.setItem(LAST_ACTIVE_MS_KEY, String(nowMs));
  } catch {}
}

/**
 * Part 4.1 & 4.2: Decide which opening mode runs on this launch:
 * - Reduce motion or battery saver -> 'off'
 * - Explicit user setting 'off' -> 'off'
 * - Returning within 5 minutes -> 'none'
 * - Explicit 'full' or 'quick' -> that mode
 * - Auto: launches 1..3 -> 'full', launch 4+ -> 'quick'
 */
export function resolveLaunchOpeningMode({
  storage = typeof localStorage !== 'undefined' ? localStorage : null,
  nowMs = Date.now(),
  reducedMotion = isReducedMotionPreferred(),
  batterySaver = isBatterySaverActive(),
  incrementLaunch = true,
} = {}) {
  if (reducedMotion || batterySaver) {
    return { mode: 'off', reason: reducedMotion ? 'reduced_motion' : 'battery_saver', launchCount: 0 };
  }

  const setting = getOpeningAnimationSetting(storage);
  if (setting === 'off') {
    return { mode: 'off', reason: 'user_off', launchCount: 0 };
  }

  let lastActive = 0;
  let count = 0;
  try {
    lastActive = Number(storage?.getItem(LAST_ACTIVE_MS_KEY) || 0);
    count = Number(storage?.getItem(LAUNCH_COUNT_KEY) || 0);
  } catch {}

  if (lastActive > 0 && nowMs - lastActive < FIVE_MINUTES_MS) {
    if (incrementLaunch) recordActivityTimestamp(nowMs, storage);
    return { mode: 'none', reason: 'returned_within_5_min', launchCount: count };
  }

  if (incrementLaunch) {
    count += 1;
    try {
      storage?.setItem(LAUNCH_COUNT_KEY, String(count));
      storage?.setItem(LAST_ACTIVE_MS_KEY, String(nowMs));
    } catch {}
  }

  if (setting === 'full') return { mode: 'full', reason: 'user_full', launchCount: count };
  if (setting === 'quick') return { mode: 'quick', reason: 'user_quick', launchCount: count };

  const autoMode = count <= 3 ? 'full' : 'quick';
  return { mode: autoMode, reason: count <= 3 ? 'first_3_launches' : 'post_3_quick_default', launchCount: count };
}

export function announceTalkBackStatus(text) {
  if (typeof document === 'undefined') return;
  const el = document.getElementById('sr-vault-announcer');
  if (el) {
    el.textContent = '';
    setTimeout(() => {
      el.textContent = text;
    }, 20);
  }
}

export class VaultOpeningController {
  constructor() {
    this.webglCtrl = null;
    this.idleRaf = 0;
    this.activeAnimRaf = 0;
    this.skipRequested = false;
    this.isOpen = false;
    this.modeInfo = { mode: 'full', launchCount: 1 };
  }

  getOverlayElements() {
    if (typeof document === 'undefined') return {};
    return {
      overlay: document.getElementById('vault-opening-overlay'),
      canvas: document.getElementById('vault-opening-canvas'),
      svgFallback: document.getElementById('vault-opening-2d'),
      svgWheel: document.getElementById('vault-2d-wheel'),
      svgDoorGroup: document.getElementById('vault-2d-door'),
      slit: document.getElementById('vault-light-slit'),
      skipHint: document.getElementById('vault-skip-hint'),
      unlockForm: document.getElementById('vault-gate-controls'),
    };
  }

  dispose3D() {
    if (this.idleRaf) {
      cancelFrame(this.idleRaf);
      this.idleRaf = 0;
    }
    if (this.activeAnimRaf) {
      cancelFrame(this.activeAnimRaf);
      this.activeAnimRaf = 0;
    }
    if (this.webglCtrl) {
      this.webglCtrl.dispose();
      this.webglCtrl = null;
      vaultPerfRecorder.metrics.opening.disposed = true;
    }
  }

  /**
   * Prepare cold-start door overlay (waits calmly for unlock without blocking Home DOM creation behind it).
   */
  async mountColdStartGate({ forceShow = false } = {}) {
    const els = this.getOverlayElements();
    if (!els.overlay) return { shown: false, mode: 'none' };

    this.modeInfo = resolveLaunchOpeningMode({ incrementLaunch: true });
    if (!forceShow && (this.modeInfo.mode === 'none' || this.modeInfo.mode === 'off')) {
      els.overlay.classList.add('hidden');
      this.isOpen = true;
      return { shown: false, mode: this.modeInfo.mode };
    }

    this.isOpen = false;
    this.skipRequested = false;
    els.overlay.classList.remove('hidden');
    els.overlay.style.opacity = '1';
    els.overlay.style.pointerEvents = 'auto';

    // Thin line of light expands -> door fades in
    if (els.slit) {
      els.slit.classList.add('vault-slit--expand');
    }

    const tier = getEffectiveVaultTier();
    const THREE = await loadThreeLazy({ tier });

    if (THREE && els.canvas) {
      try {
        els.canvas.classList.remove('hidden');
        els.svgFallback?.classList.add('hidden');
        this.webglCtrl = createVaultDoorWebGLController(THREE, els.canvas, { tier });
        vaultPerfRecorder.metrics.opening.triangles = this.webglCtrl.triangles;
        vaultPerfRecorder.metrics.opening.gpuMemMb = this.webglCtrl.gpuMemMb;
        vaultPerfRecorder.metrics.opening.disposed = false;

        if (this.modeInfo.mode === 'quick') {
          // Quick mode: door already slightly ajar waiting to push through
          this.webglCtrl.rig.doorPivot.rotation.y = -0.36;
          this.webglCtrl.rig.spillGlowMat.opacity = 0.35;
          for (let i = 0; i < 12; i += 1) this.webglCtrl.rig.setBoltExtension(i, 0);
        }

        const startIdle = performance.now();
        const loopIdle = (now) => {
          if (!this.webglCtrl || this.isOpen) return;
          if (typeof document !== 'undefined' && !document.hidden) {
            const elapsed = (now - startIdle) / 1000;
            this.webglCtrl.rig.dialGroup.rotation.z = elapsed * ((Math.PI * 2) / 60);
            this.webglCtrl.rig.glintPlane.position.x = Math.sin(elapsed * 0.9) * 1.15;
            this.webglCtrl.camera.position.x = Math.sin(elapsed * 0.55) * 0.06;
            this.webglCtrl.camera.position.y = Math.cos(elapsed * 0.42) * 0.04;
            this.webglCtrl.camera.lookAt(0, 0, 0);
            this.webglCtrl.render();
          }
          this.idleRaf = requestAnimationFrame(loopIdle);
        };
        this.idleRaf = requestAnimationFrame(loopIdle);
        return { shown: true, mode: this.modeInfo.mode, renderer: '3d', tier };
      } catch {
        this.dispose3D();
      }
    }

    // Silent 2D Layered SVG Fallback (LOW tier, WebGL blocked, or Three.js blocked)
    els.canvas?.classList.add('hidden');
    els.svgFallback?.classList.remove('hidden');
    return { shown: true, mode: this.modeInfo.mode, renderer: '2d', tier: 'low' };
  }

  /**
   * Part 3.4: Wrong password or failed fingerprint -> wheel jiggles, bolts stay locked, warning haptic, door stays shut.
   */
  async playFailedUnlockJiggle() {
    fireWarningJiggleFeedback();
    const els = this.getOverlayElements();

    return new Promise((resolve) => {
      const start = performance.now();
      const dur = 380;
      const step = (now) => {
        const t = Math.min(1, (now - start) / dur);
        const decay = 1 - t;
        const angleRad = Math.sin(t * Math.PI * 6) * 0.2 * decay;
        if (this.webglCtrl) {
          this.webglCtrl.rig.wheelGroup.rotation.z = angleRad;
          // Bolts strictly do not move (remain 1.0 extended)
          for (let i = 0; i < 12; i += 1) this.webglCtrl.rig.setBoltExtension(i, 1);
          this.webglCtrl.render();
        } else if (els.svgWheel) {
          els.svgWheel.style.transform = `rotate(${(angleRad * 180) / Math.PI}deg)`;
        }
        if (t < 1) {
          scheduleFrame(step);
        } else {
          if (this.webglCtrl) this.webglCtrl.rig.wheelGroup.rotation.z = 0;
          if (els.svgWheel) els.svgWheel.style.transform = 'rotate(0deg)';
          resolve({ jiggled: true, boltsMoved: false, lockedOut: false });
        }
      };
      scheduleFrame(step);
    });
  }

  /**
   * Part 3.3: Tap anywhere during opening skips to Home in 150ms.
   */
  skipToHome150ms() {
    if (this.isOpen) return;
    this.skipRequested = true;
    const els = this.getOverlayElements();
    if (els.overlay) {
      els.overlay.style.transition = 'opacity 150ms ease-out';
      els.overlay.style.opacity = '0';
      els.overlay.style.pointerEvents = 'none';
      setTimeout(() => {
        els.overlay.classList.add('hidden');
        els.overlay.style.transition = '';
        this.dispose3D();
      }, 150);
    } else {
      this.dispose3D();
    }
    this.isOpen = true;
  }

  /**
   * Part 3.2, 4.1, 10: Play the unlock opening sequence (Full <= 2.35s, Quick ~0.95s, Reduced-Motion 2D crossfade),
   * guarded by the hard 2.5-second safety timeout so nothing can ever trap the user!
   */
  async playUnlockOpening({ modeOverride = null } = {}) {
    announceTalkBackStatus('Vault unlocked');
    recordActivityTimestamp();

    const els = this.getOverlayElements();
    if (!els.overlay || els.overlay.classList.contains('hidden')) {
      this.dispose3D();
      this.isOpen = true;
      return { completed: true, durationMs: 0, mode: 'none' };
    }

    if (this.idleRaf) {
      cancelAnimationFrame(this.idleRaf);
      this.idleRaf = 0;
    }

    els.unlockForm?.classList.add('hidden');
    els.skipHint?.classList.remove('hidden');

    const onTapSkip = () => this.skipToHome150ms();
    els.overlay.addEventListener('pointerdown', onTapSkip, { once: true });

    warmUpVaultAudio();
    const reduced = isReducedMotionPreferred();
    const baseMode = modeOverride || (this.modeInfo.mode === 'none' ? 'full' : this.modeInfo.mode) || 'full';
    const effectiveMode = reduced ? 'reduced_2d' : baseMode;

    const finishAndClean = () => {
      els.overlay?.removeEventListener('pointerdown', onTapSkip);
      if (els.overlay) {
        els.overlay.classList.add('hidden');
        els.overlay.style.opacity = '1';
        els.overlay.style.pointerEvents = 'none';
      }
      els.unlockForm?.classList.remove('hidden');
      els.skipHint?.classList.add('hidden');
      this.dispose3D();
      this.isOpen = true;
    };

    if (effectiveMode === 'off' || effectiveMode === 'none') {
      finishAndClean();
      return { completed: true, durationMs: 0, mode: effectiveMode };
    }

    // Part 10: Reduced motion -> calm 2D crossfade + short door-open icon turn (260ms, no flashing)
    if (effectiveMode === 'reduced_2d') {
      if (els.svgWheel) els.svgWheel.style.transform = 'rotate(45deg)';
      els.overlay.style.transition = 'opacity 260ms ease';
      els.overlay.style.opacity = '0';
      await new Promise((r) => setTimeout(r, 260));
      finishAndClean();
      return { completed: true, durationMs: 260, mode: 'reduced_2d' };
    }

    const totalMs = effectiveMode === 'quick' ? 960 : 2280; // Both strictly <= 2.6s (and < 2.5s watchdog!)
    const frameDeltas = [];
    const t0 = performance.now();
    let lastNow = t0;
    let lastTickStep = 0;
    const firedBolts = new Set();
    let whooshPlayed = false;

    const animPromise = new Promise((resolve) => {
      const tick = (now) => {
        if (this.skipRequested) {
          resolve({ skipped: true, durationMs: Math.round(now - t0) });
          return;
        }
        const dt = now - lastNow;
        lastNow = now;
        if (dt > 0) frameDeltas.push(dt);

        const elapsed = now - t0;

        if (effectiveMode === 'quick') {
          const p = Math.min(1, elapsed / totalMs);
          const e = easeOutCubic(p);
          const quickWheelP = Math.min(1, elapsed / 320);
          const quickDeg = easeInOutCubic(quickWheelP) * 90;
          const qStep = Math.floor(quickDeg / 30);
          if (qStep > lastTickStep && qStep <= 3) {
            lastTickStep = qStep;
            playWheelTickSound(qStep);
          }
          if (elapsed > 240 && !whooshPlayed) {
            whooshPlayed = true;
            playBoltClunkSound({ boltIndex: 0, fireMediumHaptic: true });
            playDoorWhooshSound();
          }
          if (this.webglCtrl) {
            this.webglCtrl.rig.wheelGroup.rotation.z = (quickDeg * Math.PI) / 180;
            this.webglCtrl.rig.doorPivot.rotation.y = -0.36 - e * 0.95;
            this.webglCtrl.rig.spillGlowMat.opacity = Math.min(0.9, 0.35 + e * 0.6);
            this.webglCtrl.camera.position.z = 4.55 - e * 3.1;
            this.webglCtrl.render();
          } else if (els.svgDoorGroup) {
            if (els.svgWheel) els.svgWheel.style.transform = `rotate(${quickDeg}deg)`;
            els.svgDoorGroup.style.transform = `scale(${1 + e * 0.32})`;
          }
          if (p > 0.72) {
            const fadeT = (p - 0.72) / 0.28;
            els.overlay.style.opacity = String((1 - fadeT).toFixed(3));
          }
          if (p < 1) {
            this.activeAnimRaf = requestAnimationFrame(tick);
          } else {
            resolve({ skipped: false, durationMs: Math.round(elapsed) });
          }
          return;
        }

        // FULL SEQUENCE (2,280ms total <= 2,600ms budget):
        // 1. Wheel turns 0..560ms (180 deg = 6 steps of 30 deg -> light haptic tick every 30 deg)
        const wheelP = Math.min(1, elapsed / 560);
        const wheelDeg = easeInOutCubic(wheelP) * 180;
        const tickStep = Math.floor(wheelDeg / 30);
        if (tickStep > lastTickStep && tickStep <= 6) {
          lastTickStep = tickStep;
          playWheelTickSound(tickStep);
        }

        // 2. 12 Bolts retract 40ms apart starting at 420ms (420ms .. 900ms)
        for (let b = 0; b < 12; b += 1) {
          const bStart = 420 + b * 40;
          const bP = Math.max(0, Math.min(1, (elapsed - bStart) / 110));
          if (bP > 0.1 && !firedBolts.has(b)) {
            firedBolts.add(b);
            playBoltClunkSound({ boltIndex: b, fireMediumHaptic: b === 0 || b === 11 });
          }
          if (this.webglCtrl) {
            this.webglCtrl.rig.setBoltExtension(b, 1 - easeOutCubic(bP));
          }
        }

        // 3. Door swings open on hinge (820ms .. 1700ms = 0.88s) + warm light spills out
        const swingP = Math.max(0, Math.min(1, (elapsed - 820) / 880));
        const swingEase = easeOutCubic(swingP);
        if (swingP > 0.05 && !whooshPlayed) {
          whooshPlayed = true;
          playDoorWhooshSound();
        }

        // 4. Camera moves forward through doorway (1480ms .. 2180ms = 0.70s)
        const camP = Math.max(0, Math.min(1, (elapsed - 1480) / 700));
        const camEase = easeInOutCubic(camP);

        // 5. Crossfade into Home (1980ms .. 2280ms = 0.30s)
        const fadeP = Math.max(0, Math.min(1, (elapsed - 1980) / 300));

        if (this.webglCtrl) {
          this.webglCtrl.rig.wheelGroup.rotation.z = (wheelDeg * Math.PI) / 180;
          this.webglCtrl.rig.doorPivot.rotation.y = -swingEase * 1.32;
          this.webglCtrl.rig.spillGlowMat.opacity = swingEase * 0.92;
          this.webglCtrl.camera.position.z = 4.55 - camEase * 3.35;
          this.webglCtrl.render();
        } else {
          if (els.svgWheel) els.svgWheel.style.transform = `rotate(${wheelDeg}deg)`;
          if (els.svgDoorGroup) {
            els.svgDoorGroup.style.transform = `perspective(600px) rotateY(${-swingEase * 68}deg) scale(${1 + camEase * 0.35})`;
          }
        }

        els.overlay.style.opacity = String((1 - fadeP).toFixed(3));
        if (fadeP > 0.2) els.overlay.style.pointerEvents = 'none';

        if (elapsed < totalMs) {
          this.activeAnimRaf = requestAnimationFrame(tick);
        } else {
          resolve({ skipped: false, durationMs: Math.round(elapsed) });
        }
      };
      this.activeAnimRaf = requestAnimationFrame(tick);
    });

    const outcome = await withHardSafetyTimeout(animPromise, 2500, () => {
      finishAndClean();
    });

    finishAndClean();
    const finalDur = outcome.value?.durationMs ?? 2500;
    vaultPerfRecorder.recordFrameBatch('opening', frameDeltas, {
      runs: (vaultPerfRecorder.metrics.opening.runs || 0) + 1,
      durationMs: finalDur,
      disposed: true,
    });

    return {
      completed: true,
      timedOut: Boolean(outcome.timedOut),
      skipped: Boolean(outcome.value?.skipped),
      durationMs: finalDur,
      mode: effectiveMode,
    };
  }

  /**
   * Part 4.3: When the app locks automatically or manually, play a short reverse (~0.8s):
   * door closes, wheel turns back, bolts slide out and lock.
   */
  async playLockClosing() {
    announceTalkBackStatus('Vault locked');
    this.isOpen = false;
    const els = this.getOverlayElements();
    if (!els.overlay) return { closed: true, durationMs: 0 };

    if (isReducedMotionPreferred() || getOpeningAnimationSetting() === 'off') {
      els.overlay.classList.remove('hidden');
      els.overlay.style.opacity = '1';
      els.overlay.style.pointerEvents = 'auto';
      return { closed: true, durationMs: 120 };
    }

    els.overlay.classList.remove('hidden');
    els.overlay.style.opacity = '0';
    els.overlay.style.pointerEvents = 'auto';

    const tier = getEffectiveVaultTier();
    const THREE = await loadThreeLazy({ tier });
    if (THREE && els.canvas && !this.webglCtrl) {
      try {
        els.canvas.classList.remove('hidden');
        els.svgFallback?.classList.add('hidden');
        this.webglCtrl = createVaultDoorWebGLController(THREE, els.canvas, { tier });
      } catch {
        this.dispose3D();
      }
    }

    const dur = 800;
    const t0 = performance.now();
    let lastCloseTick = 0;
    await new Promise((resolve) => {
      const step = (now) => {
        const p = Math.min(1, (now - t0) / dur);
        const e = easeInOutCubic(p);
        const closeStep = Math.floor(p * 3);
        if (closeStep > lastCloseTick && closeStep <= 3) {
          lastCloseTick = closeStep;
          playWheelTickSound(3 - closeStep);
        }
        els.overlay.style.opacity = String(Math.min(1, p * 2.5).toFixed(3));
        if (this.webglCtrl) {
          this.webglCtrl.rig.doorPivot.rotation.y = -1.1 * (1 - e);
          this.webglCtrl.rig.wheelGroup.rotation.z = (1 - e) * Math.PI * 0.5;
          for (let i = 0; i < 12; i += 1) {
            this.webglCtrl.rig.setBoltExtension(i, Math.max(0, (p - 0.45) / 0.55));
          }
          this.webglCtrl.render();
        } else if (els.svgWheel) {
          els.svgWheel.style.transform = `rotate(${(1 - e) * 90}deg)`;
        }
        if (p < 1) requestAnimationFrame(step);
        else resolve();
      };
      requestAnimationFrame(step);
    });

    playDoorLockCloseSound();
    return { closed: true, durationMs: dur };
  }
}

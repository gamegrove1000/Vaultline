/**
 * PART 3: Single-Timeline 3D & 2D Vault Door Opening, Lock Screen, Haptic Score & Modes.
 *
 * FULL TIMELINE (0.00s .. 3.60s):
 * - 0.00 to 0.35s ARRIVE:   fade up from black, light sweep, small camera settle
 * - 0.35 to 1.55s SPIN:     wheel makes EXACTLY 720 deg (2 full turns, ease-in-out), dial counter-rotates 360 deg, spoke trails
 * - 1.55 to 2.15s COLLAPSE: spokes shorten, rim shrinks, balls slide in, hub sinks, ticks fade, shockwave & dust puff,
 *                           12 bolts retract 35ms apart, camera pushes in 4%
 * - 2.15 to 3.05s OPEN:     left-hinge inward (+Y) swing with spring & small overshoot, warm light spills, shafts bloom, dust motes drift
 * - 3.05 to 3.60s ENTER:    camera moves through doorway while bright interior light fills screen & resolves into Home (light IS the transition)
 * - Home is loaded & tappable from 2.60s. Tap anywhere skips in 150ms. Hard 4.5s watchdog.
 *
 * QUICK TIMELINE (0.00s .. 1.80s):
 * - 0.00 to 0.60s SPIN (360 deg), 0.60 to 0.95s COLLAPSE, 0.95 to 1.45s OPEN, 1.45 to 1.80s ENTER.
 *
 * AUTO-LOCK REVERSE: ~0.9s.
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
  VaultHapticScore,
  playWheelTickSound,
  playBoltClunkSound,
  playDoorWhooshSound,
  playDoorLockCloseSound,
  warmUpVaultAudio,
  fireWarningJiggleFeedback,
} from './vaultAudio.js';
import { vaultPerfRecorder } from './vaultPerfRecorder.js';

const LAUNCH_COUNT_KEY = 'subern_vault_launch_count_v1';
const LAST_ACTIVE_MS_KEY = 'subern_vault_last_active_ms_v1';
const OPENING_SETTING_KEY = 'subern_opening_anim_setting_v1'; // 'auto' | 'full' | 'quick' | 'off'
const FIVE_MINUTES_MS = 5 * 60 * 1000;

export const FULL_DURATION_SEC = 3.6;
export const QUICK_DURATION_SEC = 1.8;
export const FULL_WATCHDOG_MS = 4500;
export const HOME_TAPPABLE_SEC = 2.6;
export const MAX_IDLE_TILT_RAD = (6 * Math.PI) / 180; // <= 6 degrees

const scheduleFrame =
  typeof requestAnimationFrame !== 'undefined'
    ? requestAnimationFrame
    : (cb) => setTimeout(() => cb(performance.now()), 16);
const cancelFrame =
  typeof cancelAnimationFrame !== 'undefined' ? cancelAnimationFrame : clearTimeout;

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

function easeInOutCubic(t) {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

function easeOutCubic(t) {
  const x = clamp01(t);
  return 1 - Math.pow(1 - x, 3);
}

/**
 * Underdamped spring curve (0 -> 1 with a small ~4.5% overshoot around p=0.72, settling cleanly to 1.0 at p=1.0).
 */
function springOpenOvershoot(t) {
  const p = clamp01(t);
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  const raw = 1 - Math.exp(-5.4 * p) * (Math.cos(4.8 * p) + 0.35 * Math.sin(4.8 * p));
  // Normalize endpoint cleanly to 1.0 at p=1
  const endVal = 1 - Math.exp(-5.4) * (Math.cos(4.8) + 0.35 * Math.sin(4.8));
  return raw / endVal;
}

/**
 * Pure deterministic evaluator for the single opening timeline at exact time `tSec` (seconds).
 * Drives live playback, Settings > Advanced scrubber, LOW 2D SVG, and Playwright debug route identically.
 */
export function evaluateOpeningTimeline(tSec, mode = 'full') {
  const isQuick = mode === 'quick';
  const totalSec = isQuick ? QUICK_DURATION_SEC : FULL_DURATION_SEC;
  const t = Math.max(0, Math.min(totalSec, Number(tSec) || 0));

  // Phase boundaries
  const arriveEnd = isQuick ? 0.0 : 0.35;
  const spinStart = arriveEnd;
  const spinEnd = isQuick ? 0.60 : 1.55;
  const collapseStart = spinEnd;
  const collapseEnd = isQuick ? 0.95 : 2.15;
  const openStart = collapseEnd;
  const openEnd = isQuick ? 1.45 : 3.05;
  const enterStart = openEnd;
  const enterEnd = totalSec;

  // 1. ARRIVE (0.00..0.35s in Full): door emerges face-on from dark (0.28 -> 1.0) with light sweep & settle
  const arriveP = arriveEnd > 0 ? clamp01(t / arriveEnd) : 1;
  const arriveFade = 0.28 + 0.72 * easeOutCubic(arriveP); // Visible silhouette at t=0.00 -> full brightness at 0.35s
  const glintX = -1.6 + easeInOutCubic(arriveP) * 3.2;
  const arriveCamSettle = (1 - easeOutCubic(arriveP)) * 0.22;

  // 2. SPIN (0.35..1.55s in Full -> EXACTLY 720 deg; 0.00..0.60s in Quick -> 360 deg)
  const spinP = clamp01((t - spinStart) / Math.max(0.001, spinEnd - spinStart));
  const spinEase = easeInOutCubic(spinP);
  const wheelDeg = spinEase * (isQuick ? 360 : 720);
  const dialDeg = -spinEase * (isQuick ? 180 : 360);
  const spinBlur = t >= spinStart && t <= spinEnd ? Math.sin(spinP * Math.PI) : 0;

  // 3. COLLAPSE (1.55..2.15s in Full, 0.60..0.95s in Quick)
  const collapseP = clamp01((t - collapseStart) / Math.max(0.001, collapseEnd - collapseStart));
  const collapse = easeInOutCubic(collapseP);
  const burst = t >= collapseStart && t <= collapseEnd ? collapseP : 0;
  const boltStepSec = isQuick ? 0.02 : 0.035; // 35ms apart in Full
  const boltTravelSec = isQuick ? 0.08 : 0.12;
  const bolts = [];
  for (let i = 0; i < 12; i += 1) {
    const bStart = collapseStart + i * boltStepSec;
    const bP = clamp01((t - bStart) / boltTravelSec);
    bolts.push(1 - easeOutCubic(bP)); // 1 = extended, 0 = fully retracted
  }
  const boltsRetractedCount = bolts.filter((b) => b <= 0.01).length;
  const cameraPushFactor = 1 - 0.04 * easeOutCubic(collapseP); // 4% push-in during COLLAPSE

  // 4. OPEN (2.15..3.05s in Full, 0.95..1.45s in Quick) — inward (+Y) left hinge with spring overshoot
  const openP = clamp01((t - openStart) / Math.max(0.001, openEnd - openStart));
  const openSpring = springOpenOvershoot(openP);
  const doorOpenRad = openSpring * 1.44; // ~82.5 deg inward (+Y), peaks ~86 deg with overshoot
  const portalBloom = easeOutCubic(openP);

  // 5. ENTER (3.05..3.60s in Full, 1.45..1.80s in Quick) — camera flies through doorway, light IS the transition
  const enterP = clamp01((t - enterStart) / Math.max(0.001, enterEnd - enterStart));
  const enterEase = easeInOutCubic(enterP);
  // Warm bright interior light rises to 1.0 as camera crosses doorway, then dissolves cleanly into Home
  let enterLightOpacity = 0;
  let doorCanvasOpacity = arriveFade;
  let overlayBgOpacity = 1;
  if (enterP > 0) {
    if (enterP < 0.55) {
      const rise = easeInOutCubic(enterP / 0.55);
      enterLightOpacity = rise;
      doorCanvasOpacity = 1 - rise * 0.45;
      overlayBgOpacity = 1 - rise * 0.35;
    } else {
      const resolveP = easeOutCubic((enterP - 0.55) / 0.45);
      enterLightOpacity = 1 - resolveP;
      doorCanvasOpacity = Math.max(0, 0.55 * (1 - resolveP * 1.5));
      overlayBgOpacity = 1 - resolveP;
    }
  }

  let phase = 'arrive';
  if (t >= enterStart) phase = 'enter';
  else if (t >= openStart) phase = 'open';
  else if (t >= collapseStart) phase = 'collapse';
  else if (t >= spinStart) phase = 'spin';

  const tappableThreshold = isQuick ? 1.25 : HOME_TAPPABLE_SEC;
  const homeTappable = t >= tappableThreshold;
  const homeVisible = t >= enterStart + (enterEnd - enterStart) * 0.55 || t >= totalSec;

  return {
    tSec: Number(t.toFixed(4)),
    totalSec,
    mode: isQuick ? 'quick' : 'full',
    phase,
    arriveFade,
    glintX,
    arriveCamSettle,
    wheelDeg: Number(wheelDeg.toFixed(3)),
    dialDeg: Number(dialDeg.toFixed(3)),
    spinBlur,
    collapse,
    burst,
    bolts,
    boltsRetractedCount,
    cameraPushFactor,
    doorOpenRad: Number(doorOpenRad.toFixed(4)),
    portalBloom,
    enterP,
    enterEase,
    enterLightOpacity: Number(clamp01(enterLightOpacity).toFixed(4)),
    doorCanvasOpacity: Number(clamp01(doorCanvasOpacity).toFixed(4)),
    overlayBgOpacity: Number(clamp01(overlayBgOpacity).toFixed(4)),
    homeTappable,
    homeVisible,
    done: t >= totalSec - 0.0005,
  };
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
 * Decide which opening mode runs on this launch:
 * - Reduce motion or battery saver -> 'off' (handled as simple 2D door-open fade with no spinning)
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
    this.hapticScore = new VaultHapticScore();
  }

  getOverlayElements() {
    if (typeof document === 'undefined') return {};
    return {
      overlay: document.getElementById('vault-opening-overlay'),
      canvas: document.getElementById('vault-opening-canvas'),
      enterLight: document.getElementById('vault-enter-light'),
      svgFallback: document.getElementById('vault-opening-2d'),
      svgDoorGroup: document.getElementById('vault-2d-door'),
      svgDialGroup: document.getElementById('vault-2d-dial'),
      svgWheel: document.getElementById('vault-2d-wheel'),
      svgWheelRim: document.getElementById('vault-2d-wheel-rim'),
      svgWheelSpokes: document.getElementById('vault-2d-spokes'),
      svgShockwave: document.getElementById('vault-2d-shockwave'),
      svgPortalGlow: document.getElementById('vault-2d-portal-glow'),
      svgBoltsGroup: document.getElementById('vault-2d-bolts'),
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
   * Apply a single evaluated timeline state to either 3D WebGL or 2D SVG (same story on every tier).
   */
  applyTimelineState(state) {
    const els = this.getOverlayElements();
    if (!els.overlay) return;

    if (els.enterLight) {
      els.enterLight.style.opacity = String(state.enterLightOpacity);
    }

    if (this.webglCtrl) {
      const { rig, camera } = this.webglCtrl;
      const baseZ = this.webglCtrl.getBaseCameraZ();

      rig.rootGroup.rotation.set(0, 0, 0);
      rig.wheelGroup.rotation.z = (state.wheelDeg * Math.PI) / 180;
      rig.dialGroup.rotation.z = (state.dialDeg * Math.PI) / 180;
      rig.setSpinMotionBlur(state.spinBlur);
      rig.setMechanismCollapse(state.collapse);
      rig.setCollapseBurst(state.burst);
      for (let i = 0; i < 12; i += 1) {
        rig.setBoltExtension(i, state.bolts[i]);
      }
      // Left-hinge inward (+Y) swing!
      rig.doorPivot.rotation.y = state.doorOpenRad;
      rig.setPortalBloom(state.portalBloom, state.tSec);
      rig.glintPlane.position.x = state.glintX;
      rig.glintMat.opacity = state.phase === 'arrive' ? 0.32 * state.arriveFade : 0.14 * (1 - state.portalBloom);

      // Camera: arrive settle -> 4% collapse push-in -> ENTER flight through doorway
      const pushZ = baseZ * state.cameraPushFactor + state.arriveCamSettle;
      const enterTargetZ = 0.18;
      camera.position.set(0, 0, pushZ - (pushZ - enterTargetZ) * state.enterEase);
      camera.lookAt(0, 0, 0);

      if (els.canvas) els.canvas.style.opacity = String(state.doorCanvasOpacity);
      this.webglCtrl.render();
    } else if (els.svgFallback) {
      // 2D SVG tells the EXACT SAME story on LOW tier / WebGL blocked
      els.svgFallback.style.opacity = String(state.doorCanvasOpacity);
      if (els.svgWheel) {
        const s = 1 - state.collapse * 0.62;
        els.svgWheel.style.transformOrigin = '130px 130px';
        els.svgWheel.style.transform = `rotate(${state.wheelDeg.toFixed(1)}deg) scale(${s.toFixed(3)})`;
      }
      if (els.svgDialGroup) {
        els.svgDialGroup.style.transformOrigin = '130px 130px';
        els.svgDialGroup.style.transform = `rotate(${state.dialDeg.toFixed(1)}deg)`;
        els.svgDialGroup.style.opacity = String((1 - state.collapse * 0.85).toFixed(3));
      }
      if (els.svgShockwave) {
        const rs = 0.3 + state.burst * 1.1;
        els.svgShockwave.style.transformOrigin = '130px 130px';
        els.svgShockwave.style.transform = `scale(${rs.toFixed(3)})`;
        els.svgShockwave.style.opacity = String((Math.sin(state.burst * Math.PI) * 0.85).toFixed(3));
      }
      if (els.svgBoltsGroup) {
        const children = els.svgBoltsGroup.children;
        for (let i = 0; i < Math.min(12, children.length); i += 1) {
          const ext = state.bolts[i];
          const a = (i / 12) * Math.PI * 2;
          const r = 82 + ext * 16;
          children[i].setAttribute('cx', (130 + Math.cos(a) * r).toFixed(1));
          children[i].setAttribute('cy', (130 + Math.sin(a) * r).toFixed(1));
        }
      }
      if (els.svgPortalGlow) {
        els.svgPortalGlow.style.opacity = String(state.portalBloom.toFixed(3));
      }
      if (els.svgDoorGroup) {
        const openDeg = (state.doorOpenRad * 180) / Math.PI;
        const scale = 1 + state.enterEase * 0.45;
        els.svgDoorGroup.style.transformOrigin = '22px 130px';
        els.svgDoorGroup.style.transform = `perspective(560px) rotateY(${openDeg.toFixed(1)}deg) scale(${scale.toFixed(3)})`;
      }
    }

    // Light IS the transition into Home: background fades as warm portal light resolves
    els.overlay.style.background =
      state.enterP > 0
        ? `rgba(7, 9, 20, ${state.overlayBgOpacity.toFixed(3)})`
        : '';

    // Home becomes tappable from 2.60s!
    if (state.homeTappable) {
      els.overlay.style.pointerEvents = 'none';
    }
  }

  /**
   * Prepare Lock screen / cold-start door overlay (face-on, closed, idle tilt <= 6 deg).
   */
  async mountColdStartGate({ forceShow = false, tierOverride = null, hideControls = false } = {}) {
    const els = this.getOverlayElements();
    if (!els.overlay) return { shown: false, mode: 'none' };

    this.modeInfo = resolveLaunchOpeningMode({ incrementLaunch: !forceShow });
    if (!forceShow && (this.modeInfo.mode === 'none' || this.modeInfo.mode === 'off')) {
      els.overlay.classList.add('hidden');
      this.isOpen = true;
      return { shown: false, mode: this.modeInfo.mode };
    }

    this.isOpen = false;
    this.skipRequested = false;
    els.overlay.classList.remove('hidden');
    els.overlay.style.opacity = '1';
    els.overlay.style.background = '';
    els.overlay.style.pointerEvents = 'auto';
    if (els.enterLight) els.enterLight.style.opacity = '0';
    els.unlockForm?.classList.toggle('hidden', hideControls);

    if (els.slit) {
      els.slit.classList.remove('vault-slit--expand');
      void els.slit.offsetWidth;
      els.slit.classList.add('vault-slit--expand');
    }

    const tier = tierOverride || getEffectiveVaultTier();
    const THREE = tier === 'low' ? null : await loadThreeLazy({ tier });

    if (THREE && els.canvas) {
      try {
        this.dispose3D();
        // Always mount a brand-new <canvas> element so previous forceContextLoss() never leaves a dead/blank WebGL context on Android WebView
        const freshCanvas = document.createElement('canvas');
        freshCanvas.id = 'vault-opening-canvas';
        freshCanvas.style.opacity = '1';
        els.canvas.replaceWith(freshCanvas);
        els.canvas = freshCanvas;
        els.svgFallback?.classList.add('hidden');
        this.webglCtrl = createVaultDoorWebGLController(THREE, freshCanvas, { tier });
        const gl = this.webglCtrl.renderer?.getContext?.();
        if (!gl || gl.isContextLost?.()) {
          throw new Error('WebGL context unavailable or lost');
        }
        this.webglCtrl.rig.resetToFaceOn();
        this.webglCtrl.render();

        vaultPerfRecorder.metrics.opening.triangles = this.webglCtrl.triangles;
        vaultPerfRecorder.metrics.opening.gpuMemMb = this.webglCtrl.gpuMemMb;
        vaultPerfRecorder.metrics.opening.disposed = false;

        // Idle: face-on with <= 6 deg tilt, slow dial turn, and gentle light glint
        const startIdle = performance.now();
        const loopIdle = (now) => {
          if (!this.webglCtrl || this.isOpen) return;
          if (typeof document !== 'undefined' && !document.hidden) {
            const elapsed = (now - startIdle) / 1000;
            this.webglCtrl.rig.rootGroup.rotation.y = Math.sin(elapsed * 0.5) * (MAX_IDLE_TILT_RAD * 0.7);
            this.webglCtrl.rig.rootGroup.rotation.x = Math.cos(elapsed * 0.4) * (MAX_IDLE_TILT_RAD * 0.45);
            this.webglCtrl.rig.dialGroup.rotation.z = elapsed * ((Math.PI * 2) / 60);
            this.webglCtrl.rig.glintPlane.position.x = Math.sin(elapsed * 0.85) * 1.25;
            this.webglCtrl.camera.position.set(0, 0, this.webglCtrl.getBaseCameraZ());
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
    this.applyTimelineState(evaluateOpeningTimeline(0, 'full'));
    return { shown: true, mode: this.modeInfo.mode, renderer: '2d', tier: 'low' };
  }

  /**
   * Part 5.2 & Scrubber: Mount and render exact timestamp `tSec` deterministically (no RAF loop).
   */
  async renderExactTime(tSec, { mode = 'full', tier = null } = {}) {
    const els = this.getOverlayElements();
    if (!els.overlay) return null;

    const effectiveTier = tier || getEffectiveVaultTier();
    if (!this.webglCtrl && effectiveTier !== 'low') {
      await this.mountColdStartGate({ forceShow: true, tierOverride: effectiveTier, hideControls: true });
    } else if (effectiveTier === 'low') {
      this.dispose3D();
      els.overlay.classList.remove('hidden');
      els.overlay.style.opacity = '1';
      els.canvas?.classList.add('hidden');
      els.svgFallback?.classList.remove('hidden');
      els.unlockForm?.classList.add('hidden');
    }

    if (this.idleRaf) {
      cancelFrame(this.idleRaf);
      this.idleRaf = 0;
    }

    const state = evaluateOpeningTimeline(tSec, mode);
    if (state.done) {
      els.overlay.classList.add('hidden');
      els.overlay.style.pointerEvents = 'none';
    } else {
      els.overlay.classList.remove('hidden');
      this.applyTimelineState(state);
    }

    const bounds = this.webglCtrl ? this.webglCtrl.measureProjectedDoorBounds() : null;
    const debugState = {
      ...state,
      tier: effectiveTier,
      renderer: this.webglCtrl ? '3d' : '2d',
      doorBounds: bounds,
      doorRatio: bounds ? bounds.ratio : 1.0,
    };
    if (typeof window !== 'undefined') {
      window.__VAULT_DEBUG_STATE__ = debugState;
    }
    return debugState;
  }

  /**
   * Failed unlock: wheel jiggles, bolts stay shut, warning haptic fires, door stays closed.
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
          for (let i = 0; i < 12; i += 1) this.webglCtrl.rig.setBoltExtension(i, 1);
          this.webglCtrl.render();
        } else if (els.svgWheel) {
          const deg = (angleRad * 180) / Math.PI;
          els.svgWheel.setAttribute('transform', `translate(130 130) rotate(${deg.toFixed(1)}) translate(-130 -130)`);
        }
        if (t < 1) {
          scheduleFrame(step);
        } else {
          if (this.webglCtrl) this.webglCtrl.rig.wheelGroup.rotation.z = 0;
          if (els.svgWheel) els.svgWheel.setAttribute('transform', 'translate(130 130) rotate(0) translate(-130 -130)');
          resolve({ jiggled: true, boltsMoved: false, lockedOut: false });
        }
      };
      scheduleFrame(step);
    });
  }

  /**
   * Tap anywhere during opening skips to Home in 150ms.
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
        els.overlay.style.background = '';
        if (els.enterLight) els.enterLight.style.opacity = '0';
        this.dispose3D();
      }, 150);
    } else {
      this.dispose3D();
    }
    this.isOpen = true;
  }

  /**
   * Play the full (3.60s) or quick (1.80s) opening sequence on one timeline with capped haptic score,
   * optional speed multiplier (for Settings > Advanced preview), and 4.5s hard safety watchdog.
   */
  async playUnlockOpening({ modeOverride = null, speed = 1, keepAfterPreview = false } = {}) {
    announceTalkBackStatus('Vault unlocked');
    recordActivityTimestamp();

    const els = this.getOverlayElements();
    if (!els.overlay || els.overlay.classList.contains('hidden')) {
      this.dispose3D();
      this.isOpen = true;
      return { completed: true, durationMs: 0, mode: 'none' };
    }

    if (this.idleRaf) {
      cancelFrame(this.idleRaf);
      this.idleRaf = 0;
    }

    els.unlockForm?.classList.add('hidden');
    els.skipHint?.classList.remove('hidden');

    const onTapSkip = () => this.skipToHome150ms();
    const skipBindTimer = setTimeout(() => {
      if (!this.isOpen && !this.skipRequested) {
        els.overlay.addEventListener('pointerdown', onTapSkip, { once: true });
      }
    }, 280);

    warmUpVaultAudio();
    const reduced = isReducedMotionPreferred() || isBatterySaverActive();
    const baseMode = modeOverride || (this.modeInfo.mode === 'none' ? 'full' : this.modeInfo.mode) || 'full';
    const effectiveMode = reduced && !modeOverride ? 'reduced_2d' : baseMode;

    const finishAndClean = () => {
      clearTimeout(skipBindTimer);
      els.overlay?.removeEventListener('pointerdown', onTapSkip);
      if (els.overlay) {
        els.overlay.classList.add('hidden');
        els.overlay.style.opacity = '1';
        els.overlay.style.background = '';
        els.overlay.style.pointerEvents = 'none';
      }
      if (els.enterLight) els.enterLight.style.opacity = '0';
      els.unlockForm?.classList.remove('hidden');
      els.skipHint?.classList.add('hidden');
      if (!keepAfterPreview) this.dispose3D();
      this.isOpen = true;
    };

    if (effectiveMode === 'off' || effectiveMode === 'none') {
      finishAndClean();
      return { completed: true, durationMs: 0, mode: effectiveMode };
    }

    // Reduce motion / low battery: simple 2D door-open fade with NO spinning
    if (effectiveMode === 'reduced_2d') {
      els.canvas?.classList.add('hidden');
      els.svgFallback?.classList.remove('hidden');
      if (els.svgDoorGroup) {
        els.svgDoorGroup.style.transformOrigin = '22px 130px';
        els.svgDoorGroup.style.transform = 'perspective(560px) rotateY(32deg)';
      }
      els.overlay.style.transition = 'opacity 260ms ease';
      els.overlay.style.opacity = '0';
      await new Promise((r) => setTimeout(r, 260));
      finishAndClean();
      return { completed: true, durationMs: 260, mode: 'reduced_2d' };
    }

    const totalSec = effectiveMode === 'quick' ? QUICK_DURATION_SEC : FULL_DURATION_SEC;
    const safeSpeed = Math.max(0.25, Math.min(2, Number(speed) || 1));
    const watchdogMs = Math.round((FULL_WATCHDOG_MS / safeSpeed));

    this.hapticScore.reset();
    const frameDeltas = [];
    const t0 = performance.now();
    let lastNow = t0;
    let lastSpinTickStep = 0;
    let collapseThudFired = false;
    const firedBolts = new Set();
    let openStartFired = false;
    let openFullFired = false;
    let enterSuccessFired = false;

    const animPromise = new Promise((resolve) => {
      const tick = (now) => {
        if (this.skipRequested) {
          resolve({ skipped: true, durationMs: Math.round(now - t0) });
          return;
        }
        const dt = now - lastNow;
        lastNow = now;
        if (dt > 0) frameDeltas.push(dt);

        const tSec = ((now - t0) / 1000) * safeSpeed;
        const state = evaluateOpeningTimeline(tSec, effectiveMode);

        // HAPTIC SCORE & OPTIONAL SOFT SOUNDS
        const spinStep = Math.floor(state.wheelDeg / 60); // 12 ticks over 720 deg
        if (spinStep > lastSpinTickStep && spinStep <= 12) {
          lastSpinTickStep = spinStep;
          this.hapticScore.fireSpinTick(spinStep, now);
          playWheelTickSound(spinStep, { skipHaptic: true });
        }

        if (state.phase === 'collapse' && !collapseThudFired) {
          collapseThudFired = true;
          this.hapticScore.fireCollapseStartThud(now);
          playBoltClunkSound({ boltIndex: 0, fireMediumHaptic: true, skipHaptic: true });
        }

        for (let b = 0; b < 12; b += 1) {
          if (state.bolts[b] < 0.85 && !firedBolts.has(b)) {
            firedBolts.add(b);
            const isLast = b === 11;
            this.hapticScore.fireBoltTick(b, isLast, now);
            playBoltClunkSound({ boltIndex: b, fireMediumHaptic: isLast, skipHaptic: true });
          }
        }

        if (state.phase === 'open' && !openStartFired) {
          openStartFired = true;
          this.hapticScore.fireOpenStartPulse(now);
          playDoorWhooshSound({ skipHaptic: true });
        }

        if (state.doorOpenRad >= 1.38 && !openFullFired) {
          openFullFired = true;
          this.hapticScore.fireOpenFullyThud(now);
          playDoorLockCloseSound({ skipHaptic: true });
        }

        if (state.phase === 'enter' && state.enterP > 0.35 && !enterSuccessFired) {
          enterSuccessFired = true;
          this.hapticScore.fireEnterSuccessTap(now);
        }

        this.applyTimelineState(state);

        if (tSec < totalSec) {
          this.activeAnimRaf = scheduleFrame(tick);
        } else {
          resolve({ skipped: false, durationMs: Math.round(now - t0) });
        }
      };
      this.activeAnimRaf = scheduleFrame(tick);
    });

    const outcome = await withHardSafetyTimeout(animPromise, watchdogMs, () => {
      finishAndClean();
    });

    finishAndClean();
    const finalDur = outcome.value?.durationMs ?? Math.round(totalSec * 1000);
    vaultPerfRecorder.recordFrameBatch('opening', frameDeltas, {
      runs: (vaultPerfRecorder.metrics.opening.runs || 0) + 1,
      durationMs: finalDur,
      disposed: !keepAfterPreview,
    });

    return {
      completed: true,
      timedOut: Boolean(outcome.timedOut),
      skipped: Boolean(outcome.value?.skipped),
      durationMs: finalDur,
      mode: effectiveMode,
      hapticCalls: this.hapticScore.callCount,
    };
  }

  /**
   * Auto-lock reverse closing sequence (~0.9s): door closes, wheel turns back, bolts extend & lock.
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
    if (els.enterLight) els.enterLight.style.opacity = '0';

    const tier = getEffectiveVaultTier();
    const THREE = tier === 'low' ? null : await loadThreeLazy({ tier });
    if (THREE && els.canvas && !this.webglCtrl) {
      try {
        els.canvas.classList.remove('hidden');
        els.svgFallback?.classList.add('hidden');
        this.webglCtrl = createVaultDoorWebGLController(THREE, els.canvas, { tier });
      } catch {
        this.dispose3D();
      }
    }

    const dur = 900;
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
          this.webglCtrl.rig.doorPivot.rotation.y = 1.25 * (1 - e);
          this.webglCtrl.rig.setMechanismCollapse(Math.max(0, 1 - p * 1.4));
          this.webglCtrl.rig.wheelGroup.rotation.z = (1 - e) * Math.PI * 0.5;
          for (let i = 0; i < 12; i += 1) {
            this.webglCtrl.rig.setBoltExtension(i, Math.max(0, (p - 0.45) / 0.55));
          }
          this.webglCtrl.render();
        } else if (els.svgDoorGroup) {
          els.svgDoorGroup.style.transformOrigin = '22px 130px';
          els.svgDoorGroup.style.transform = `perspective(560px) rotateY(${((1 - e) * 65).toFixed(1)}deg)`;
        }
        if (p < 1) scheduleFrame(step);
        else resolve();
      };
      scheduleFrame(step);
    });

    playDoorLockCloseSound();
    return { closed: true, durationMs: dur };
  }
}

/**
 * PART 1: Vault 3D Capability Probe & Hard Safety Net.
 * - Probes WebGL2/WebGL, device memory, Android version, battery saver, reduced motion, and a 300ms FPS test.
 * - Selects HIGH (real-time 3D), MEDIUM (lighter 3D), or LOW (2D layered SVG & CSS).
 * - Lazily imports Three.js ONLY on HIGH or MEDIUM; falls back silently to 2D if WebGL or import fails.
 * - Enforces a hard 2.5-second watchdog timeout so animations can NEVER block entry to the app.
 */

const DETECTED_TIER_KEY = 'vaultline_vault3d_detected_tier_v1';
const OVERRIDE_TIER_KEY = 'vaultline_vault3d_tier_override_v1'; // 'auto' | 'high' | 'medium' | 'low'

let cachedThreeModule = null;
let webglForcedBlockedForTest = false;
let threeImportForcedBlockedForTest = false;
let batteryLowOrSaverState = false;

export function setTestSimulationBlocks({ blockWebGL = false, blockThreeImport = false } = {}) {
  webglForcedBlockedForTest = Boolean(blockWebGL);
  threeImportForcedBlockedForTest = Boolean(blockThreeImport);
  if (blockThreeImport) cachedThreeModule = null;
}

export function isReducedMotionPreferred() {
  return (
    typeof window !== 'undefined' &&
    Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches)
  );
}

export function isBatterySaverActive() {
  if (batteryLowOrSaverState) return true;
  if (typeof navigator !== 'undefined' && navigator.connection?.saveData) return true;
  return false;
}

export function probeWebGLAvailability({ forceBlock = webglForcedBlockedForTest } = {}) {
  if (forceBlock) return { available: false, webgl2: false };
  if (typeof document === 'undefined') return { available: false, webgl2: false };
  try {
    const canvas = document.createElement('canvas');
    const gl2 = canvas.getContext('webgl2', { powerPreference: 'low-power' });
    if (gl2) {
      gl2.getExtension('WEBGL_lose_context')?.loseContext();
      return { available: true, webgl2: true };
    }
    const gl1 = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
    if (gl1) {
      gl1.getExtension('WEBGL_lose_context')?.loseContext();
      return { available: true, webgl2: false };
    }
  } catch {
    // Silent fallback per Hard Rule
  }
  return { available: false, webgl2: false };
}

export function parseAndroidMajorVersion(ua = typeof navigator !== 'undefined' ? navigator.userAgent : '') {
  const m = String(ua || '').match(/Android\s+(\d+)/i);
  return m ? Number(m[1]) : null;
}

/**
 * Quick 300ms frame-rate test using requestAnimationFrame without assuming 16ms fixed rate (supports 60/90/120Hz).
 */
export function runFrameRateProbe300ms(durationMs = 300) {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'undefined' || typeof performance === 'undefined') {
      resolve({ fps: 60, avgFrameMs: 16.6, worstFrameMs: 16.6, frames: 18 });
      return;
    }
    const deltas = [];
    const start = performance.now();
    let last = start;

    function tick(now) {
      const dt = now - last;
      last = now;
      if (dt > 0 && dt < 250) deltas.push(dt);
      if (now - start < durationMs) {
        requestAnimationFrame(tick);
      } else {
        const avg = deltas.length ? deltas.reduce((a, b) => a + b, 0) / deltas.length : 16.6;
        const worst = deltas.length ? Math.max(...deltas) : 16.6;
        const fps = avg > 0 ? Math.round(1000 / avg) : 60;
        resolve({
          fps,
          avgFrameMs: Number(avg.toFixed(2)),
          worstFrameMs: Number(worst.toFixed(2)),
          frames: deltas.length,
        });
      }
    }
    requestAnimationFrame(tick);
  });
}

export function computeTierFromSignals({
  webgl2 = true,
  webglAvailable = true,
  deviceMemory = typeof navigator !== 'undefined' ? navigator.deviceMemory : undefined,
  hardwareConcurrency = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : undefined,
  androidVersion = parseAndroidMajorVersion(),
  batterySaver = isBatterySaverActive(),
  reducedMotion = isReducedMotionPreferred(),
  fps = 60,
} = {}) {
  if (!webglAvailable || batterySaver || reducedMotion) return 'low';
  if (androidVersion !== null && androidVersion <= 10) return 'low';
  if (typeof deviceMemory === 'number' && deviceMemory <= 2) return 'low';
  if (typeof hardwareConcurrency === 'number' && hardwareConcurrency <= 2) return 'low';
  if (fps < 36) return 'low';

  if (
    !webgl2 ||
    fps < 50 ||
    (typeof deviceMemory === 'number' && deviceMemory <= 4) ||
    (typeof hardwareConcurrency === 'number' && hardwareConcurrency <= 4) ||
    (androidVersion !== null && androidVersion <= 12)
  ) {
    return 'medium';
  }
  return 'high';
}

export function getTierOverride(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    const v = storage?.getItem(OVERRIDE_TIER_KEY);
    if (v === 'high' || v === 'medium' || v === 'low' || v === 'auto') return v;
  } catch {
    // ignore
  }
  return 'auto';
}

export function setTierOverride(tier, storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  const clean = tier === 'high' || tier === 'medium' || tier === 'low' ? tier : 'auto';
  try {
    storage?.setItem(OVERRIDE_TIER_KEY, clean);
  } catch {
    // ignore
  }
  applyTierAttributes();
  return clean;
}

export function getEffectiveVaultTier(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  if (webglForcedBlockedForTest || isReducedMotionPreferred() || isBatterySaverActive()) {
    return 'low';
  }
  const override = getTierOverride(storage);
  if (override !== 'auto') {
    if (override !== 'low' && !probeWebGLAvailability().available) return 'low';
    return override;
  }
  try {
    const saved = storage?.getItem(DETECTED_TIER_KEY);
    if (saved === 'high' || saved === 'medium' || saved === 'low') {
      if (saved !== 'low' && !probeWebGLAvailability().available) return 'low';
      return saved;
    }
  } catch {
    // ignore
  }
  const gl = probeWebGLAvailability();
  return computeTierFromSignals({ webglAvailable: gl.available, webgl2: gl.webgl2, fps: 60 });
}

export function applyTierAttributes(tier = getEffectiveVaultTier()) {
  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute('data-vault-tier', tier);
    document.documentElement.setAttribute('data-glass-tier', tier);
  }
  return tier;
}

export async function initVaultCapabilityProbe() {
  if (typeof navigator !== 'undefined' && typeof navigator.getBattery === 'function') {
    try {
      const bat = await navigator.getBattery();
      const syncBat = () => {
        batteryLowOrSaverState = !bat.charging && bat.level <= 0.2;
        applyTierAttributes();
      };
      syncBat();
      bat.addEventListener?.('levelchange', syncBat);
      bat.addEventListener?.('chargingchange', syncBat);
    } catch {
      // ignore
    }
  }

  const gl = probeWebGLAvailability();
  const probe = await runFrameRateProbe300ms(300);
  const detected = computeTierFromSignals({
    webglAvailable: gl.available,
    webgl2: gl.webgl2,
    fps: probe.fps,
  });

  try {
    localStorage.setItem(DETECTED_TIER_KEY, detected);
  } catch {
    // ignore
  }

  const effective = applyTierAttributes();
  return { detected, effective, probe, webgl: gl };
}

/**
 * Lazy Three.js loader: ONLY loads for HIGH and MEDIUM tiers.
 * Silently returns null on LOW tier or if Three.js fails to load/throws.
 */
export async function loadThreeLazy({
  tier = getEffectiveVaultTier(),
  importer = () => import('three'),
} = {}) {
  if (tier === 'low' || threeImportForcedBlockedForTest || webglForcedBlockedForTest) {
    return null;
  }
  if (cachedThreeModule) return cachedThreeModule;
  try {
    const mod = await importer();
    cachedThreeModule = mod;
    return mod;
  } catch {
    // Silent fallback to 2D per Part 1.2
    applyTierAttributes('low');
    return null;
  }
}

/**
 * Hard 2.5-second safety watchdog: resolves cleanly to { timedOut: true } if any opening
 * animation takes longer than maxMs (default 2500ms), guaranteeing the user is NEVER blocked.
 */
export function withHardSafetyTimeout(promise, maxMs = 2500, onTimeout = () => {}) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { onTimeout(); } catch {}
      resolve({ timedOut: true });
    }, maxMs);

    Promise.resolve(promise)
      .then((value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ timedOut: false, value });
      })
      .catch(() => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { onTimeout(); } catch {}
        resolve({ timedOut: false, fallback2D: true });
      });
  });
}

/**
 * Pixel ratio cap per Part 9.1: max 2.0 on HIGH, max 1.5 on MEDIUM.
 */
export function getCappedPixelRatio(tier = getEffectiveVaultTier()) {
  const raw = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
  const max = tier === 'high' ? 2 : 1.5;
  return Math.min(raw, max);
}

/**
 * PART 3.5: Vault Haptic Score (Capped <= 30 calls/sequence, >= 40ms spacing)
 * & Optional Soft Mechanical Sounds (OFF by default, silent-mode aware).
 */
import {
  hapticLight,
  hapticSuccess,
  hapticHeavy,
  hapticWarning,
  vibrateMechanicalTick,
} from './nativeBridge.js';

const SOUND_ENABLED_KEY = 'subern_vault_sound_v3';
const HAPTICS_ENABLED_KEY = 'vaultline_vault_haptics_v1';

export const MAX_HAPTIC_CALLS_PER_SEQUENCE = 30;
export const MIN_HAPTIC_INTERVAL_MS = 40;
export const MIN_SPIN_TICK_INTERVAL_MS = 70;

let audioCtx = null;
let gestureHookBound = false;

/**
 * Optional soft mechanical sounds — OFF by default per Part 3.5.
 */
export function isVaultSoundEnabled(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    const v = storage?.getItem(SOUND_ENABLED_KEY);
    return v === '1';
  } catch {
    return false;
  }
}

export function setVaultSoundEnabled(enabled, storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    storage?.setItem(SOUND_ENABLED_KEY, enabled ? '1' : '0');
  } catch {
    // ignore
  }
  if (enabled) warmUpVaultAudio();
  return Boolean(enabled);
}

export function isVaultHapticsEnabled(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    const v = storage?.getItem(HAPTICS_ENABLED_KEY);
    return v === null ? true : v === '1';
  } catch {
    return true;
  }
}

export function setVaultHapticsEnabled(enabled, storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    storage?.setItem(HAPTICS_ENABLED_KEY, enabled ? '1' : '0');
  } catch {
    // ignore
  }
  return Boolean(enabled);
}

/**
 * Capped Haptic Score dispatcher for a single opening sequence:
 * - Hard cap: 30 calls max per sequence
 * - Hard spacing: never more than 1 call per 40ms
 * - Respects the user's Haptic feedback switch
 */
export class VaultHapticScore {
  constructor({
    enabledFn = () => isVaultHapticsEnabled(),
    nowFn = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
    dispatchFn = null,
  } = {}) {
    this.enabledFn = enabledFn;
    this.nowFn = nowFn;
    this.dispatchFn = dispatchFn;
    this.callCount = 0;
    this.lastCallMs = -Infinity;
    this.lastSpinTickMs = -Infinity;
    this.history = [];
  }

  reset() {
    this.callCount = 0;
    this.lastCallMs = -Infinity;
    this.lastSpinTickMs = -Infinity;
    this.history = [];
  }

  fire(kind, { minGapMs = MIN_HAPTIC_INTERVAL_MS, isSpinTick = false, nowMs = this.nowFn() } = {}) {
    if (!this.enabledFn()) return false;
    if (this.callCount >= MAX_HAPTIC_CALLS_PER_SEQUENCE) return false;
    const requiredGap = Math.max(MIN_HAPTIC_INTERVAL_MS, minGapMs);
    if (nowMs - this.lastCallMs < requiredGap) return false;
    if (isSpinTick && nowMs - this.lastSpinTickMs < MIN_SPIN_TICK_INTERVAL_MS) return false;

    this.callCount += 1;
    this.lastCallMs = nowMs;
    if (isSpinTick) this.lastSpinTickMs = nowMs;
    this.history.push({ kind, atMs: nowMs });

    if (this.dispatchFn) {
      this.dispatchFn(kind);
      return true;
    }

    if (kind === 'tick') vibrateMechanicalTick(12);
    else if (kind === 'light') hapticLight();
    else if (kind === 'medium') hapticSuccess();
    else if (kind === 'heavy') hapticHeavy();
    else if (kind === 'warning') hapticWarning();
    else if (kind === 'success') hapticLight();
    return true;
  }

  /**
   * SPIN: 12 ticks (1 per 60 degrees, >=70ms apart) ramping light -> medium -> light.
   */
  fireSpinTick(stepIndex1To12, nowMs = this.nowFn()) {
    const kind = stepIndex1To12 >= 5 && stepIndex1To12 <= 8 ? 'medium' : 'light';
    return this.fire(kind, { minGapMs: MIN_SPIN_TICK_INTERVAL_MS, isSpinTick: true, nowMs });
  }

  fireCollapseStartThud(nowMs = this.nowFn()) {
    return this.fire('medium', { nowMs });
  }

  fireBoltTick(boltIndex, isLastBolt = false, nowMs = this.nowFn()) {
    if (isLastBolt) {
      return this.fire('heavy', { nowMs });
    }
    return this.fire('tick', { nowMs });
  }

  fireOpenStartPulse(nowMs = this.nowFn()) {
    return this.fire('medium', { nowMs });
  }

  fireOpenFullyThud(nowMs = this.nowFn()) {
    return this.fire('heavy', { nowMs });
  }

  fireEnterSuccessTap(nowMs = this.nowFn()) {
    return this.fire('success', { nowMs });
  }
}

export function warmUpVaultAudio() {
  if (!isVaultSoundEnabled()) return null;
  if (typeof document !== 'undefined' && document.hidden) return null;
  const Ctx = typeof window !== 'undefined' ? window.AudioContext || window.webkitAudioContext : null;
  if (!Ctx) return null;
  if (!audioCtx) {
    try {
      audioCtx = new Ctx();
    } catch {
      return null;
    }
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

export function bindVaultAudioGestureUnlock() {
  if (gestureHookBound || typeof window === 'undefined') return;
  gestureHookBound = true;
  const unlock = () => {
    warmUpVaultAudio();
  };
  window.addEventListener('pointerdown', unlock, { passive: true });
  window.addEventListener('touchstart', unlock, { passive: true });
  window.addEventListener('keydown', unlock, { passive: true });
}

function getAudioContext() {
  return warmUpVaultAudio();
}

export function playWheelTickSound(stepIndex = 0, { skipHaptic = false } = {}) {
  if (!skipHaptic && isVaultHapticsEnabled()) {
    vibrateMechanicalTick(16);
  }
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    const pitchBoost = 1 + Math.min(6, Math.max(0, stepIndex)) * 0.03;
    const clickOsc = ctx.createOscillator();
    const clickGain = ctx.createGain();
    clickOsc.type = 'triangle';
    clickOsc.frequency.setValueAtTime(1180 * pitchBoost, now);
    clickOsc.frequency.exponentialRampToValueAtTime(340 * pitchBoost, now + 0.032);
    clickGain.gain.setValueAtTime(0.14, now);
    clickGain.gain.exponentialRampToValueAtTime(0.001, now + 0.036);
    clickOsc.connect(clickGain).connect(ctx.destination);
    clickOsc.start(now);
    clickOsc.stop(now + 0.038);
  } catch {}
}

export function playBoltClunkSound({ boltIndex = 0, fireMediumHaptic = false, skipHaptic = false } = {}) {
  if (!skipHaptic && isVaultHapticsEnabled()) {
    if (fireMediumHaptic) hapticHeavy();
    else if (boltIndex % 2 === 0) vibrateMechanicalTick(12);
  }
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    const thudOsc = ctx.createOscillator();
    const thudGain = ctx.createGain();
    thudOsc.type = 'sine';
    thudOsc.frequency.setValueAtTime(165, now);
    thudOsc.frequency.exponentialRampToValueAtTime(52, now + 0.085);
    thudGain.gain.setValueAtTime(fireMediumHaptic ? 0.24 : 0.14, now);
    thudGain.gain.exponentialRampToValueAtTime(0.001, now + 0.092);
    thudOsc.connect(thudGain).connect(ctx.destination);
    thudOsc.start(now);
    thudOsc.stop(now + 0.095);
  } catch {}
}

export function playLatchClickSound({ skipHaptic = false } = {}) {
  if (!skipHaptic && isVaultHapticsEnabled()) {
    vibrateMechanicalTick(14);
  }
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(1020, now);
    osc.frequency.exponentialRampToValueAtTime(360, now + 0.025);
    gain.gain.setValueAtTime(0.1, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.028);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.03);
  } catch {}
}

export function playDoorWhooshSound({ skipHaptic = false } = {}) {
  if (!skipHaptic && isVaultHapticsEnabled()) {
    hapticSuccess();
  }
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    const subOsc = ctx.createOscillator();
    const subGain = ctx.createGain();
    subOsc.type = 'sine';
    subOsc.frequency.setValueAtTime(92, now);
    subOsc.frequency.exponentialRampToValueAtTime(38, now + 0.38);
    subGain.gain.setValueAtTime(0.001, now);
    subGain.gain.linearRampToValueAtTime(0.22, now + 0.05);
    subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.42);
    subOsc.connect(subGain).connect(ctx.destination);
    subOsc.start(now);
    subOsc.stop(now + 0.44);
  } catch {}
}

export function playDoorLockCloseSound({ skipHaptic = false } = {}) {
  if (!skipHaptic && isVaultHapticsEnabled()) {
    hapticHeavy();
  }
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(135, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.16);
    gain.gain.setValueAtTime(0.24, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.19);
  } catch {}
}

export function fireWarningJiggleFeedback() {
  if (isVaultHapticsEnabled()) hapticWarning();
  playLatchClickSound({ skipHaptic: true });
}

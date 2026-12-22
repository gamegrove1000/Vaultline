/**
 * PART 8: Mechanical Vault Audio & Synced Tactile Vibration.
 * - Synthesizes rich mechanical sounds via Web Audio API (0 KB external audio files):
 *   metallic wheel ratchet ticks, heavy steel bolt retraction clunks, latch click, and deep vault door swing/seal.
 * - Pre-warms AudioContext on first user touch so Android WebView never blocks playback after async unlock.
 * - ON by default per user request; user can toggle both "Mechanical sounds" and "Haptic feedback" in Settings.
 */
import {
  hapticWarning,
  vibrateMechanicalTick,
  vibrateMechanicalClunk,
  vibrateMechanicalPattern,
} from './nativeBridge.js';

const SOUND_ENABLED_KEY = 'vaultline_vault_sound_v2';
const HAPTICS_ENABLED_KEY = 'vaultline_vault_haptics_v1';

let audioCtx = null;
let gestureHookBound = false;

export function isVaultSoundEnabled(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    const v = storage?.getItem(SOUND_ENABLED_KEY);
    return v === null ? true : v === '1';
  } catch {
    return true;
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

/**
 * Crisp brass & steel ratchet click + 20ms vibration pulse as the 6-spoke wheel rotates.
 */
export function playWheelTickSound(stepIndex = 0) {
  if (isVaultHapticsEnabled()) {
    vibrateMechanicalTick(20);
  }
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    const pitchBoost = 1 + Math.min(6, Math.max(0, stepIndex)) * 0.035;

    // Layer 1: High metallic ratchet tooth click
    const clickOsc = ctx.createOscillator();
    const clickGain = ctx.createGain();
    clickOsc.type = 'triangle';
    clickOsc.frequency.setValueAtTime(1280 * pitchBoost, now);
    clickOsc.frequency.exponentialRampToValueAtTime(340 * pitchBoost, now + 0.036);
    clickGain.gain.setValueAtTime(0.24, now);
    clickGain.gain.exponentialRampToValueAtTime(0.001, now + 0.04);
    clickOsc.connect(clickGain).connect(ctx.destination);
    clickOsc.start(now);
    clickOsc.stop(now + 0.042);

    // Layer 2: Warm mechanical wheel hub body
    const bodyOsc = ctx.createOscillator();
    const bodyGain = ctx.createGain();
    bodyOsc.type = 'sine';
    bodyOsc.frequency.setValueAtTime(270 * pitchBoost, now);
    bodyOsc.frequency.exponentialRampToValueAtTime(120, now + 0.048);
    bodyGain.gain.setValueAtTime(0.18, now);
    bodyGain.gain.exponentialRampToValueAtTime(0.001, now + 0.052);
    bodyOsc.connect(bodyGain).connect(ctx.destination);
    bodyOsc.start(now);
    bodyOsc.stop(now + 0.055);
  } catch {}
}

/**
 * Heavy steel locking bolt slide + clunk + tactile vibration pulse.
 */
export function playBoltClunkSound({ boltIndex = 0, fireMediumHaptic = false } = {}) {
  if (isVaultHapticsEnabled()) {
    if (fireMediumHaptic) {
      vibrateMechanicalClunk(42);
    } else if (boltIndex % 2 === 0) {
      vibrateMechanicalTick(16);
    }
  }
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;

    // Deep steel bolt thud
    const thudOsc = ctx.createOscillator();
    const thudGain = ctx.createGain();
    thudOsc.type = 'sine';
    thudOsc.frequency.setValueAtTime(175, now);
    thudOsc.frequency.exponentialRampToValueAtTime(52, now + 0.095);
    thudGain.gain.setValueAtTime(fireMediumHaptic ? 0.34 : 0.22, now);
    thudGain.gain.exponentialRampToValueAtTime(0.001, now + 0.105);
    thudOsc.connect(thudGain).connect(ctx.destination);
    thudOsc.start(now);
    thudOsc.stop(now + 0.11);

    // Metallic bolt sleeve slide transient
    const len = Math.floor(ctx.sampleRate * 0.042);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < len; i += 1) {
      ch[i] = (Math.random() * 2 - 1) * Math.exp(-i / (len * 0.35));
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(920 + (boltIndex % 4) * 70, now);
    bp.Q.setValueAtTime(2.4, now);
    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(0.15, now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.042);
    noise.connect(bp).connect(nGain).connect(ctx.destination);
    noise.start(now);
  } catch {}
}

/**
 * Crisp precision latch click (milestones, figurine tap, lock catch).
 */
export function playLatchClickSound() {
  if (isVaultHapticsEnabled()) {
    vibrateMechanicalTick(18);
  }
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(1080, now);
    osc.frequency.exponentialRampToValueAtTime(360, now + 0.028);
    gain.gain.setValueAtTime(0.14, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.032);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.035);
  } catch {}
}

/**
 * Heavy vault door seal release + hinge swing + tactile vibration rumble as the door opens.
 */
export function playDoorWhooshSound() {
  if (isVaultHapticsEnabled()) {
    vibrateMechanicalPattern([26, 28, 38, 28, 58]);
  }
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;

    // 1. Heavy vault door seal release sub-bass swell
    const subOsc = ctx.createOscillator();
    const subGain = ctx.createGain();
    subOsc.type = 'sine';
    subOsc.frequency.setValueAtTime(96, now);
    subOsc.frequency.exponentialRampToValueAtTime(36, now + 0.44);
    subGain.gain.setValueAtTime(0.001, now);
    subGain.gain.linearRampToValueAtTime(0.32, now + 0.05);
    subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.46);
    subOsc.connect(subGain).connect(ctx.destination);
    subOsc.start(now);
    subOsc.stop(now + 0.48);

    // 2. Filtered pneumatic air & heavy hinge sweep
    const durSec = 0.52;
    const len = Math.floor(ctx.sampleRate * durSec);
    const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < len; i += 1) {
      data[i] = (Math.random() * 2 - 1) * Math.sin((i / len) * Math.PI);
    }
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(680, now);
    filter.frequency.exponentialRampToValueAtTime(175, now + durSec);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.22, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + durSec);
    src.connect(filter).connect(gain).connect(ctx.destination);
    src.start(now);
  } catch {}
}

/**
 * Heavy vault door closing seal + lock thud + firm double-pulse vibration.
 */
export function playDoorLockCloseSound() {
  if (isVaultHapticsEnabled()) {
    vibrateMechanicalPattern([30, 32, 52]);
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
    gain.gain.setValueAtTime(0.34, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.19);
  } catch {}
}

export function fireWarningJiggleFeedback() {
  if (isVaultHapticsEnabled()) hapticWarning();
  playLatchClickSound();
}

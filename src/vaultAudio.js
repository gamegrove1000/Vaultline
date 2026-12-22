/**
 * PART 8: Mechanical Vault Audio & Synced Haptics.
 * - Synthesizes crisp, ultra-light mechanical sounds via Web Audio API (0 KB external audio files, < 3 KB code).
 * - OFF by default; user toggle in Settings ("Mechanical sounds").
 * - Respects silent/hidden state and optional Haptics toggle.
 */
import { hapticLight, hapticSuccess, hapticWarning } from './nativeBridge.js';

const SOUND_ENABLED_KEY = 'vaultline_vault_sound_v1';
const HAPTICS_ENABLED_KEY = 'vaultline_vault_haptics_v1';

let audioCtx = null;

export function isVaultSoundEnabled(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    return storage?.getItem(SOUND_ENABLED_KEY) === '1';
  } catch {
    return false; // OFF by default per Part 8
  }
}

export function setVaultSoundEnabled(enabled, storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    storage?.setItem(SOUND_ENABLED_KEY, enabled ? '1' : '0');
  } catch {
    // ignore
  }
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

function getAudioContext() {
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

export function playWheelTickSound() {
  if (isVaultHapticsEnabled()) hapticLight();
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(620, now);
    osc.frequency.exponentialRampToValueAtTime(210, now + 0.032);
    gain.gain.setValueAtTime(0.055, now);
    gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.035);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.038);
  } catch {}
}

export function playBoltClunkSound({ fireMediumHaptic = false } = {}) {
  if (fireMediumHaptic && isVaultHapticsEnabled()) hapticSuccess();
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(145, now);
    osc.frequency.exponentialRampToValueAtTime(52, now + 0.085);
    gain.gain.setValueAtTime(0.09, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.095);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.1);
  } catch {}
}

export function playLatchClickSound() {
  if (isVaultHapticsEnabled()) hapticLight();
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(980, now);
    osc.frequency.exponentialRampToValueAtTime(340, now + 0.025);
    gain.gain.setValueAtTime(0.035, now);
    gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.03);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.032);
  } catch {}
}

export function playDoorWhooshSound() {
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    const len = Math.floor(ctx.sampleRate * 0.18);
    const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < len; i += 1) {
      data[i] = (Math.random() * 2 - 1) * Math.sin((i / len) * Math.PI);
    }
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(420, now);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.045, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    src.connect(filter).connect(gain).connect(ctx.destination);
    src.start(now);
  } catch {}
}

export function fireWarningJiggleFeedback() {
  if (isVaultHapticsEnabled()) hapticWarning();
  playLatchClickSound();
}

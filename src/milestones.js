/**
 * PART 7: Rare, Skippable 3D Milestone Moments (<= 1.5s, Max Once Per Day Per Milestone).
 * Milestones:
 * 1. 'first_backup_complete'  — Deposit box drops into place, lid closes with click & tiny dust puff
 * 2. 'free_up_space_done'     — Brass latch clicks into place and warm light sweeps across
 * 3. 'family_member_approved' — Miniature deposit box door opens welcomingly
 * 4. 'keys_confirmed'         — Warm-brass key turns 90 degrees with a golden glint
 */
import {
  getEffectiveVaultTier,
  loadThreeLazy,
  getCappedPixelRatio,
  isReducedMotionPreferred,
} from './vaultCapability.js';
import { buildFigurineMesh } from './figurines.js';
import { playLatchClickSound, playBoltClunkSound } from './vaultAudio.js';
import { disposeThreeSceneGraph } from './vaultPerfRecorder.js';

const MILESTONE_DAILY_KEY = 'vaultline_milestones_daily_v1';
export const MAX_MILESTONE_DURATION_MS = 1400; // Strictly <= 1.5s (1500ms)

export const MILESTONE_CAPTIONS = {
  first_backup_complete: 'First backup safely stored',
  free_up_space_done: 'Phone space freed safely',
  family_member_approved: 'Family space ready',
  keys_confirmed: 'Your 12 Keys are verified',
};

function todayKey(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

export function canPlayMilestoneToday(
  milestoneId,
  { storage = typeof localStorage !== 'undefined' ? localStorage : null, now = new Date() } = {}
) {
  try {
    const map = JSON.parse(storage?.getItem(MILESTONE_DAILY_KEY) || '{}');
    return map[milestoneId] !== todayKey(now);
  } catch {
    return true;
  }
}

export function markMilestonePlayedToday(
  milestoneId,
  { storage = typeof localStorage !== 'undefined' ? localStorage : null, now = new Date() } = {}
) {
  try {
    const map = JSON.parse(storage?.getItem(MILESTONE_DAILY_KEY) || '{}');
    map[milestoneId] = todayKey(now);
    storage?.setItem(MILESTONE_DAILY_KEY, JSON.stringify(map));
  } catch {}
}

export async function triggerMilestoneMoment(
  milestoneId,
  { storage = typeof localStorage !== 'undefined' ? localStorage : null, now = new Date() } = {}
) {
  if (!MILESTONE_CAPTIONS[milestoneId]) return { played: false, reason: 'unknown_milestone' };
  if (!canPlayMilestoneToday(milestoneId, { storage, now })) {
    return { played: false, reason: 'already_played_today' };
  }
  markMilestonePlayedToday(milestoneId, { storage, now });

  if (typeof document === 'undefined') {
    return { played: true, durationMs: MAX_MILESTONE_DURATION_MS, mode: 'headless' };
  }

  const toastOverlay = document.getElementById('vault-milestone-overlay');
  const canvas = document.getElementById('vault-milestone-canvas');
  const labelEl = document.getElementById('vault-milestone-label');
  if (!toastOverlay) return { played: true, durationMs: 0, mode: 'no_dom' };

  if (labelEl) labelEl.textContent = MILESTONE_CAPTIONS[milestoneId];
  toastOverlay.classList.remove('hidden');
  toastOverlay.style.opacity = '1';

  let skipped = false;
  const onSkip = () => {
    skipped = true;
    toastOverlay.classList.add('hidden');
  };
  toastOverlay.addEventListener('pointerdown', onSkip, { once: true });

  const tier = getEffectiveVaultTier();
  const THREE = !isReducedMotionPreferred() && tier !== 'low' ? await loadThreeLazy({ tier }) : null;

  let renderer = null;
  let scene = null;

  if (THREE && canvas) {
    try {
      canvas.classList.remove('hidden');
      renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: tier === 'high' });
      renderer.setPixelRatio(getCappedPixelRatio(tier));
      renderer.setSize(160, 160, false);

      scene = new THREE.Scene();
      const cam = new THREE.PerspectiveCamera(38, 1, 0.1, 10);
      cam.position.set(0, 0.25, 2.7);
      cam.lookAt(0, 0, 0);

      const l1 = new THREE.DirectionalLight(0xffe6bd, 2.4);
      l1.position.set(2, 3, 3);
      scene.add(l1, new THREE.AmbientLight(0x303656, 1.3));

      const figKind =
        milestoneId === 'keys_confirmed'
          ? 'key'
          : milestoneId === 'free_up_space_done'
          ? 'shield'
          : 'depositBox';
      const mesh = buildFigurineMesh(THREE, figKind);
      scene.add(mesh);

      playLatchClickSound();
      const t0 = performance.now();

      await new Promise((resolve) => {
        let clunked = false;
        const step = (ts) => {
          if (skipped) {
            resolve();
            return;
          }
          const p = Math.min(1, (ts - t0) / MAX_MILESTONE_DURATION_MS);
          const ease = 1 - Math.pow(1 - p, 3);

          if (milestoneId === 'first_backup_complete') {
            mesh.position.y = (1 - ease) * 0.65;
            if (mesh.userData.lid) mesh.userData.lid.rotation.x = -(1 - Math.min(1, p * 1.6)) * 0.7;
            if (p > 0.55 && !clunked) {
              clunked = true;
              playBoltClunkSound({ fireMediumHaptic: true });
            }
          } else if (milestoneId === 'family_member_approved') {
            if (mesh.userData.lid) mesh.userData.lid.rotation.x = -ease * 0.75;
            mesh.rotation.y = ease * 0.45;
          } else if (milestoneId === 'keys_confirmed') {
            mesh.rotation.z = -0.35 + ease * (Math.PI / 2);
            mesh.rotation.y = ease * 0.5;
          } else {
            // free_up_space_done
            mesh.rotation.y = ease * Math.PI * 0.65;
          }

          if (p > 0.78) {
            toastOverlay.style.opacity = String(((1 - p) / 0.22).toFixed(2));
          }
          renderer.render(scene, cam);
          if (p < 1) requestAnimationFrame(step);
          else resolve();
        };
        requestAnimationFrame(step);
      });
    } catch {
      // silent fallback
    } finally {
      disposeThreeSceneGraph({ scene, renderer });
    }
  } else {
    canvas?.classList.add('hidden');
    playLatchClickSound();
    await new Promise((r) => setTimeout(r, 900));
  }

  toastOverlay.removeEventListener('pointerdown', onSkip);
  toastOverlay.classList.add('hidden');
  toastOverlay.style.opacity = '1';
  return { played: true, skipped, durationMs: MAX_MILESTONE_DURATION_MS };
}

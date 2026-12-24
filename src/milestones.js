/**
 * PART 4.3: Rare, Skippable 3D Milestone Moments & Welcome to the Family (~2.5s, once per join).
 * Milestones (never repeat same milestone more than once per day):
 * 1. 'first_backup_complete'  — Deposit box drops into place, lid closes with click & dust puff
 * 2. 'free_up_space_done'     — Brass latch clicks into place and warm light sweeps across
 * 3. 'keys_confirmed'         — Warm-brass key turns 90 degrees with a golden glint
 * 4. 'family_member_approved' — Miniature doorway opens welcomingly
 *
 * Welcome to the Family (once per joinId, ~2.5s, skippable, supports Settings > Advanced preview & scrubber):
 * - Smaller vault doorway opens into a warm bright room
 * - Family figures & little laptop figurine arrive
 * - Family name + "You're in" appear with a success haptic
 */
import {
  getEffectiveVaultTier,
  loadThreeLazy,
  getCappedPixelRatio,
  isReducedMotionPreferred,
} from './vaultCapability.js';
import { buildFigurineMesh } from './figurines.js';
import { playLatchClickSound, playBoltClunkSound, playDoorWhooshSound } from './vaultAudio.js';
import { hapticSuccess } from './nativeBridge.js';
import { disposeThreeSceneGraph } from './vaultPerfRecorder.js';

const MILESTONE_DAILY_KEY = 'vaultline_milestones_daily_v1';
const WELCOME_JOIN_KEY = 'subern_welcome_family_joins_v1';

export const MAX_MILESTONE_DURATION_MS = 1400; // Strictly <= 1.5s
export const WELCOME_FAMILY_DURATION_MS = 2500; // ~2.5s

export const MILESTONE_CAPTIONS = {
  first_backup_complete: 'First upload safely stored',
  free_up_space_done: 'Phone space freed safely',
  family_member_approved: 'Family space ready',
  keys_confirmed: 'Your 12 Keys are verified',
};

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

function easeOutCubic(t) {
  const x = clamp01(t);
  return 1 - Math.pow(1 - x, 3);
}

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

export function hasPlayedWelcomeForJoin(
  joinId,
  { storage = typeof localStorage !== 'undefined' ? localStorage : null } = {}
) {
  if (!joinId) return false;
  try {
    const set = JSON.parse(storage?.getItem(WELCOME_JOIN_KEY) || '{}');
    return Boolean(set[String(joinId)]);
  } catch {
    return false;
  }
}

export function markWelcomePlayedForJoin(
  joinId,
  { storage = typeof localStorage !== 'undefined' ? localStorage : null } = {}
) {
  if (!joinId) return;
  try {
    const set = JSON.parse(storage?.getItem(WELCOME_JOIN_KEY) || '{}');
    set[String(joinId)] = Date.now();
    storage?.setItem(WELCOME_JOIN_KEY, JSON.stringify(set));
  } catch {}
}

/**
 * Pure deterministic evaluator for Welcome to the Family (0.00s .. 2.50s).
 */
export function evaluateWelcomeTimeline(tSec) {
  const totalSec = WELCOME_FAMILY_DURATION_MS / 1000;
  const t = Math.max(0, Math.min(totalSec, Number(tSec) || 0));
  const doorP = easeOutCubic(clamp01(t / 0.85));
  const arriveP = easeOutCubic(clamp01((t - 0.72) / 0.85));
  const textP = easeOutCubic(clamp01((t - 1.45) / 0.55));
  const fadeOutP = clamp01((t - 2.18) / 0.32);

  return {
    tSec: Number(t.toFixed(3)),
    totalSec,
    doorOpenRad: Number((doorP * 1.38).toFixed(4)),
    roomGlow: Number(doorP.toFixed(3)),
    figuresArriveP: Number(arriveP.toFixed(3)),
    textOpacity: Number(textP.toFixed(3)),
    overlayOpacity: Number((1 - fadeOutP).toFixed(3)),
    done: t >= totalSec - 0.001,
  };
}

function buildWelcomeRoomScene(THREE) {
  const scene = new THREE.Scene();
  const key = new THREE.DirectionalLight(0xffe8c2, 2.3);
  key.position.set(2.2, 2.8, 3.6);
  scene.add(key, new THREE.AmbientLight(0x3a3248, 1.45));

  // Warm bright room interior backdrop
  const roomMat = new THREE.MeshBasicMaterial({
    color: 0xfff0d4,
    transparent: true,
    opacity: 0,
  });
  const roomBackdrop = new THREE.Mesh(new THREE.CircleGeometry(1.15, 32), roomMat);
  roomBackdrop.position.z = -0.35;
  scene.add(roomBackdrop);

  // Smaller doorway frame + hinged door
  const frameMat = new THREE.MeshStandardMaterial({ color: 0xdccfbe, metalness: 0.5, roughness: 0.35 });
  const frame = new THREE.Mesh(new THREE.TorusGeometry(0.95, 0.09, 14, 36), frameMat);
  frame.position.z = 0.02;
  scene.add(frame);

  const doorPivot = new THREE.Group();
  doorPivot.position.set(-0.88, 0, 0.04);
  scene.add(doorPivot);

  const doorDisc = new THREE.Mesh(
    new THREE.CylinderGeometry(0.84, 0.86, 0.12, 32),
    new THREE.MeshStandardMaterial({ color: 0xf4ece1, metalness: 0.38, roughness: 0.38 })
  );
  doorDisc.rotation.x = Math.PI / 2;
  doorDisc.position.set(0.88, 0, 0);
  doorPivot.add(doorDisc);

  // Family figures + little laptop figurine arriving inside the warm room
  const familyFigs = buildFigurineMesh(THREE, 'familyFigures');
  familyFigs.scale.set(0.58, 0.58, 0.58);
  familyFigs.position.set(-0.34, -0.55, 0.1);
  scene.add(familyFigs);

  const laptopFig = buildFigurineMesh(THREE, 'laptop');
  laptopFig.scale.set(0.52, 0.52, 0.52);
  laptopFig.position.set(0.42, -0.55, 0.14);
  scene.add(laptopFig);

  return { scene, doorPivot, roomMat, familyFigs, laptopFig };
}

/**
 * PART 4.3: Welcome to the Family (~2.5s, once per join, skippable, supports preview & speed).
 */
export async function playWelcomeToTheFamily({
  joinId = 'default-family-join',
  familyName = 'Your Family',
  previewMode = false,
  speed = 1,
  storage = typeof localStorage !== 'undefined' ? localStorage : null,
} = {}) {
  if (!previewMode && hasPlayedWelcomeForJoin(joinId, { storage })) {
    return { played: false, reason: 'already_played_for_join' };
  }
  if (!previewMode) {
    markWelcomePlayedForJoin(joinId, { storage });
  }

  if (typeof document === 'undefined') {
    return { played: true, durationMs: WELCOME_FAMILY_DURATION_MS, familyName, caption: "You're in" };
  }

  const overlay = document.getElementById('vault-milestone-overlay');
  const canvas = document.getElementById('vault-milestone-canvas');
  const labelEl = document.getElementById('vault-milestone-label');
  if (!overlay) return { played: true, durationMs: 0, familyName };

  if (labelEl) labelEl.textContent = `${familyName} — You're in`;
  overlay.classList.remove('hidden');
  overlay.style.opacity = '1';

  let skipped = false;
  const onSkip = () => {
    skipped = true;
    overlay.classList.add('hidden');
  };
  overlay.addEventListener('pointerdown', onSkip, { once: true });

  const tier = getEffectiveVaultTier();
  const THREE = !isReducedMotionPreferred() && tier !== 'low' ? await loadThreeLazy({ tier }) : null;
  let renderer = null;
  let room = null;
  const safeSpeed = Math.max(0.25, Math.min(2, Number(speed) || 1));

  if (THREE && canvas) {
    try {
      canvas.classList.remove('hidden');
      renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: tier === 'high' });
      renderer.setPixelRatio(getCappedPixelRatio(tier));
      renderer.setSize(160, 160, false);

      const cam = new THREE.PerspectiveCamera(38, 1, 0.1, 12);
      cam.position.set(0, 0.1, 3.2);
      cam.lookAt(0, 0, 0);

      room = buildWelcomeRoomScene(THREE);
      playDoorWhooshSound({ skipHaptic: true });

      const t0 = performance.now();
      let hapticFired = false;

      await new Promise((resolve) => {
        const step = (ts) => {
          if (skipped) {
            resolve();
            return;
          }
          const tSec = ((ts - t0) / 1000) * safeSpeed;
          const st = evaluateWelcomeTimeline(tSec);

          room.doorPivot.rotation.y = st.doorOpenRad;
          room.roomMat.opacity = st.roomGlow * 0.92;
          room.familyFigs.position.y = -0.65 + st.figuresArriveP * 0.55;
          room.laptopFig.position.y = -0.65 + st.figuresArriveP * 0.55;
          room.familyFigs.rotation.y = (1 - st.figuresArriveP) * -0.5;
          room.laptopFig.rotation.y = (1 - st.figuresArriveP) * 0.5;

          if (labelEl) labelEl.style.opacity = String(st.textOpacity);
          overlay.style.opacity = String(st.overlayOpacity);

          if (st.textOpacity > 0.2 && !hapticFired) {
            hapticFired = true;
            hapticSuccess();
          }

          renderer.render(room.scene, cam);
          if (!st.done) requestAnimationFrame(step);
          else resolve();
        };
        requestAnimationFrame(step);
      });
    } catch {
      // silent fallback
    } finally {
      disposeThreeSceneGraph({ scene: room?.scene, renderer });
    }
  } else {
    canvas?.classList.add('hidden');
    hapticSuccess();
    await new Promise((r) => setTimeout(r, Math.round(1100 / safeSpeed)));
  }

  overlay.removeEventListener('pointerdown', onSkip);
  if (labelEl) labelEl.style.opacity = '1';
  overlay.classList.add('hidden');
  overlay.style.opacity = '1';
  return { played: true, skipped, durationMs: WELCOME_FAMILY_DURATION_MS, familyName };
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

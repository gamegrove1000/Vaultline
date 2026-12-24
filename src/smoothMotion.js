import { animate, stagger } from 'motion';
import { hapticLight, hapticSuccess, hapticWarning, vibrateMechanicalTick } from './nativeBridge.js';

/**
 * PART 2.6: Motion Language Spring Presets & Helpers.
 * - Springs: standard (300, 30), gentle (170, 26), snappy (500, 35)
 * - Press feedback: scale(0.97)
 * - Tab switch: crossfade with 8px slide (interruptible)
 * - List stagger: 30ms for at most 8 items on first appearance
 * - Haptics: tick, light, medium, warning
 * - Reduce motion: simple opacity fades only
 */
export const SPRING_PRESETS = {
  standard: { stiffness: 300, damping: 30 },
  gentle: { stiffness: 170, damping: 26 },
  snappy: { stiffness: 500, damping: 35 },
};

export const HAPTIC_LANGUAGE = {
  tick: () => vibrateMechanicalTick(12),
  light: () => hapticLight(),
  medium: () => hapticSuccess(),
  warning: () => hapticWarning(),
};

let activeTabAnimation = null;

export function prefersReducedMotion() {
  return typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
}

export function initFriendlyInteractions() {
  if (typeof document === 'undefined') return;

  document.addEventListener(
    'pointerdown',
    (e) => {
      const btn = e.target.closest?.('.v-btn, .v-tag, .tile-btn, .quick-chip, .v-bottom-nav button, .v-bottom-nav a');
      if (!btn || btn.disabled) return;
      hapticLight();
    },
    { passive: true }
  );
}

/**
 * Tab switch: interruptible crossfade with an 8px slide (transform + opacity only).
 */
export function animateTabTransition(el, direction = 1) {
  if (!el) return;
  if (activeTabAnimation && typeof activeTabAnimation.stop === 'function') {
    activeTabAnimation.stop();
  }
  if (prefersReducedMotion()) {
    activeTabAnimation = animate(el, { opacity: [0, 1] }, { duration: 0.14 });
    return;
  }
  activeTabAnimation = animate(
    el,
    { opacity: [0, 1], x: [direction * 8, 0] },
    { duration: 0.24, easing: [0.22, 1, 0.36, 1] }
  );
}

/**
 * Cards & lists float up & fade in with a 30ms stagger for at most 8 items ONLY on first appearance.
 */
export function animateCardsFirstTime(container) {
  if (!container || container.dataset.entered === '1') return;
  container.dataset.entered = '1';
  const cards = [...container.querySelectorAll('.v-stagger')].slice(0, 8);
  if (!cards.length) return;

  if (prefersReducedMotion()) {
    animate(cards, { opacity: [0, 1] }, { duration: 0.15 });
    return;
  }
  animate(
    cards,
    { opacity: [0, 1], y: [10, 0] },
    { duration: 0.28, delay: stagger(0.03), easing: [0.22, 1, 0.36, 1] }
  );
}

/**
 * Shared-element style photo open: grows smoothly from thumbnail rect into full screen.
 */
export function animatePhotoOpen(imgEl, thumbRect) {
  if (!imgEl || prefersReducedMotion() || !thumbRect) return;
  const cx = window.innerWidth / 2;
  const cy = window.innerHeight / 2;
  const tx = thumbRect.left + thumbRect.width / 2 - cx;
  const ty = thumbRect.top + thumbRect.height / 2 - cy;
  const scale = Math.max(0.2, Math.min(0.85, thumbRect.width / Math.max(1, window.innerWidth)));
  animate(
    imgEl,
    { opacity: [0.5, 1], x: [tx, 0], y: [ty, 0], scale: [scale, 1] },
    { duration: 0.26, easing: [0.22, 1, 0.36, 1] }
  );
}

/**
 * Shared-element style photo close: shrinks back toward thumbnail rect.
 */
export async function animatePhotoClose(imgEl, thumbRect) {
  if (!imgEl || prefersReducedMotion() || !thumbRect) return;
  const cx = window.innerWidth / 2;
  const cy = window.innerHeight / 2;
  const tx = thumbRect.left + thumbRect.width / 2 - cx;
  const ty = thumbRect.top + thumbRect.height / 2 - cy;
  const scale = Math.max(0.2, Math.min(0.85, thumbRect.width / Math.max(1, window.innerWidth)));
  await animate(
    imgEl,
    { opacity: [1, 0], x: [0, tx], y: [0, ty], scale: [1, scale] },
    { duration: 0.2, easing: [0.22, 1, 0.36, 1] }
  ).finished;
}

export function animateCountNumber(el, target, suffix = '') {
  if (!el) return;
  const end = Number(target) || 0;
  if (prefersReducedMotion()) {
    el.textContent = `${end}${suffix}`;
    return;
  }
  const start = performance.now();
  const dur = 420;
  function tick(now) {
    const t = Math.min(1, (now - start) / dur);
    const eased = 1 - Math.pow(1 - t, 3);
    el.textContent = `${Math.round(end * eased)}${suffix}`;
    if (t < 1) requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}

export function animateSuccessCheck(pathEl) {
  if (!pathEl) return;
  if (prefersReducedMotion()) {
    pathEl.style.strokeDashoffset = '0';
    return;
  }
  animate(
    pathEl,
    { strokeDashoffset: [48, 0] },
    { duration: 0.4, easing: [0.22, 1, 0.36, 1] }
  );
}

export function animateCloudPulse(el) {
  if (!el || prefersReducedMotion()) return;
  animate(el, { scale: [1, 1.08, 1] }, { duration: 0.45, easing: [0.22, 1, 0.36, 1] });
}

export function animateScreenEntrance(selector = '.v-stagger') {
  if (typeof document === 'undefined') return;
  animateCardsFirstTime(document.body);
}

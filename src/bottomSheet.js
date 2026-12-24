/**
 * PART 2.4: Spring-Driven Bottom Sheets with Half & Full Detents,
 * Drag Handle, Rubber-Band, Velocity Snapping, Swipe-Down to Close & Full Interruptibility.
 * Animates ONLY transform and opacity (60/90/120Hz safe).
 */
import { SPRING_PRESETS, prefersReducedMotion } from './smoothMotion.js';
import { hapticLight } from './nativeBridge.js';

export const SHEET_DETENTS = {
  CLOSED: 'closed',
  HALF: 'half',
  FULL: 'full',
};

/**
 * Compute rubber-band displacement when dragging above full detent (dy < 0).
 */
export function applyRubberBand(offsetPx, limitPx = 120) {
  if (offsetPx >= 0) return offsetPx;
  const abs = Math.abs(offsetPx);
  const damped = (abs * limitPx) / (abs + limitPx);
  return -damped;
}

/**
 * Choose target detent from current translateY, halfOffsetY, fullHeight, and vertical velocity (px/ms).
 */
export function resolveSheetTargetDetent({ translateY, halfOffsetY, sheetHeight, velocityY }) {
  // Fast downward flick -> close or step down
  if (velocityY > 0.55) {
    return translateY > halfOffsetY * 0.5 ? SHEET_DETENTS.CLOSED : SHEET_DETENTS.HALF;
  }
  // Fast upward flick -> snap to full
  if (velocityY < -0.55) {
    return SHEET_DETENTS.FULL;
  }
  // Positional thresholds
  if (translateY > halfOffsetY + (sheetHeight - halfOffsetY) * 0.42) {
    return SHEET_DETENTS.CLOSED;
  }
  if (translateY > halfOffsetY * 0.5) {
    return SHEET_DETENTS.HALF;
  }
  return SHEET_DETENTS.FULL;
}

/**
 * Simple critically/lightly damped spring integrator (interruptible on next pointerdown).
 */
function runSpring({ from, to, velocity = 0, stiffness = 300, damping = 30, onUpdate, onComplete }) {
  if (prefersReducedMotion() || typeof requestAnimationFrame === 'undefined') {
    onUpdate(to);
    onComplete?.();
    return () => {};
  }
  let pos = from;
  let vel = velocity;
  let lastTs = performance.now();
  let rafId = 0;
  let cancelled = false;

  const step = (ts) => {
    if (cancelled) return;
    const dt = Math.min(0.032, Math.max(0.001, (ts - lastTs) / 1000));
    lastTs = ts;
    const force = -stiffness * (pos - to) - damping * vel;
    vel += force * dt;
    pos += vel * dt;
    onUpdate(pos);
    if (Math.abs(pos - to) < 0.5 && Math.abs(vel) < 8) {
      onUpdate(to);
      onComplete?.();
      return;
    }
    rafId = requestAnimationFrame(step);
  };
  rafId = requestAnimationFrame(step);
  return () => {
    cancelled = true;
    if (rafId) cancelAnimationFrame(rafId);
  };
}

/**
 * Enhance all `.v-modal-backdrop > .v-sheet` bottom sheets in the document with:
 * - Drag handle
 * - Half & Full detents
 * - Rubber-band & velocity snapping
 * - Interruptible spring animations
 * - Swipe-down & backdrop-tap to close
 */
export function initSpringBottomSheets() {
  if (typeof document === 'undefined') return { attachedCount: 0 };
  const backdrops = [...document.querySelectorAll('.v-modal-backdrop')];
  let attachedCount = 0;

  for (const backdrop of backdrops) {
    const sheet = backdrop.querySelector('.v-sheet');
    if (!sheet || sheet.dataset.springSheet === '1') continue;
    sheet.dataset.springSheet = '1';
    attachedCount += 1;

    // Insert drag handle at top of sheet if missing
    let handle = sheet.querySelector('.v-sheet-handle');
    if (!handle) {
      handle = document.createElement('div');
      handle.className = 'v-sheet-handle';
      handle.setAttribute('role', 'slider');
      handle.setAttribute('aria-label', 'Drag sheet up or down');
      handle.setAttribute('aria-valuetext', 'Half open');
      handle.innerHTML = '<span class="v-sheet-handle__bar" aria-hidden="true"></span>';
      sheet.prepend(handle);
    }

    let currentY = 0;
    let cancelSpring = null;
    let dragging = false;
    let startY = 0;
    let startTranslateY = 0;
    let lastY = 0;
    let lastTime = 0;
    let velocityY = 0;

    const getMetrics = () => {
      const rect = sheet.getBoundingClientRect();
      const sheetHeight = Math.max(240, rect.height || window.innerHeight * 0.72);
      const halfOffsetY = Math.round(sheetHeight * 0.36);
      return { sheetHeight, halfOffsetY };
    };

    const setTranslate = (y) => {
      currentY = y;
      sheet.style.transform = `translate3d(0, ${y.toFixed(1)}px, 0)`;
    };

    const closeSheet = (fromVelocityPxPerSec = 0) => {
      if (cancelSpring) cancelSpring();
      const { sheetHeight } = getMetrics();
      const { stiffness, damping } = SPRING_PRESETS.snappy;
      cancelSpring = runSpring({
        from: currentY,
        to: sheetHeight + 40,
        velocity: fromVelocityPxPerSec,
        stiffness,
        damping,
        onUpdate: (y) => {
          setTranslate(y);
          const ratio = Math.max(0, 1 - y / (sheetHeight + 40));
          backdrop.style.opacity = String(ratio.toFixed(3));
        },
        onComplete: () => {
          backdrop.classList.add('hidden');
          backdrop.style.opacity = '';
          sheet.style.transform = '';
          currentY = 0;
        },
      });
    };

    const snapTo = (detent, fromVelocityPxPerSec = 0) => {
      if (detent === SHEET_DETENTS.CLOSED) {
        hapticLight();
        closeSheet(fromVelocityPxPerSec);
        return;
      }
      if (cancelSpring) cancelSpring();
      const { halfOffsetY } = getMetrics();
      const targetY = detent === SHEET_DETENTS.HALF ? halfOffsetY : 0;
      handle.setAttribute('aria-valuetext', detent === SHEET_DETENTS.HALF ? 'Half open' : 'Fully open');
      const { stiffness, damping } = SPRING_PRESETS.standard;
      cancelSpring = runSpring({
        from: currentY,
        to: targetY,
        velocity: fromVelocityPxPerSec,
        stiffness,
        damping,
        onUpdate: setTranslate,
      });
    };

    // Backdrop tap dismisses
    backdrop.addEventListener('pointerdown', (e) => {
      if (e.target === backdrop) {
        closeSheet(0);
      }
    });

    const onPointerDown = (e) => {
      // Allow dragging from handle or top 44px when scrolled to top
      const isHandle = e.target.closest?.('.v-sheet-handle');
      if (!isHandle && sheet.scrollTop > 2) return;
      if (!isHandle && e.target.closest?.('input, button, select, textarea, a, label')) return;

      // Interrupt any active spring immediately!
      if (cancelSpring) {
        cancelSpring();
        cancelSpring = null;
      }
      dragging = true;
      startY = e.clientY;
      startTranslateY = currentY;
      lastY = e.clientY;
      lastTime = performance.now();
      velocityY = 0;
      handle.setPointerCapture?.(e.pointerId);
    };

    const onPointerMove = (e) => {
      if (!dragging) return;
      const now = performance.now();
      const dt = Math.max(1, now - lastTime);
      velocityY = (e.clientY - lastY) / dt; // px/ms
      lastY = e.clientY;
      lastTime = now;

      const rawY = startTranslateY + (e.clientY - startY);
      const nextY = rawY < 0 ? applyRubberBand(rawY, 96) : rawY;
      setTranslate(nextY);
    };

    const onPointerUp = () => {
      if (!dragging) return;
      dragging = false;
      const { sheetHeight, halfOffsetY } = getMetrics();
      const target = resolveSheetTargetDetent({
        translateY: currentY,
        halfOffsetY,
        sheetHeight,
        velocityY,
      });
      snapTo(target, velocityY * 1000);
    };

    handle.addEventListener('pointerdown', onPointerDown);
    sheet.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerup', onPointerUp, { passive: true });
    window.addEventListener('pointercancel', onPointerUp, { passive: true });

    // Toggle half/full detent on handle tap
    handle.addEventListener('click', () => {
      const { halfOffsetY } = getMetrics();
      snapTo(currentY < halfOffsetY * 0.5 ? SHEET_DETENTS.HALF : SHEET_DETENTS.FULL);
    });
  }

  return { attachedCount };
}

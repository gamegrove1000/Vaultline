import { animate, stagger } from 'motion';

export function prefersReducedMotion() {
  return typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
}

export function triggerLightHaptic() {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(12);
    }
  } catch {
    // ignore on unsupported devices
  }
}

export function initFriendlyInteractions() {
  if (typeof document === 'undefined') return;

  document.addEventListener('pointerdown', (e) => {
    const btn = e.target.closest?.('.v-btn');
    if (!btn || btn.disabled) return;
    triggerLightHaptic();
  });

  // Pause CSS ambient background shapes when app is in background
  document.addEventListener('visibilitychange', () => {
    document.body.classList.toggle('app-paused', document.hidden);
  });
}

export function animateScreenEntrance(selector = '.v-stagger') {
  if (typeof document === 'undefined') return;
  const els = [...document.querySelectorAll(selector)];
  if (!els.length) return;

  if (prefersReducedMotion()) {
    animate(els, { opacity: [0, 1] }, { duration: 0.15 });
    return;
  }

  animate(
    els,
    { opacity: [0, 1], y: [14, 0] },
    {
      duration: 0.45,
      delay: stagger(0.06),
      easing: [0.22, 1, 0.36, 1],
    }
  );
}

export function animateCountNumber(el, target, suffix = '') {
  if (!el) return;
  const end = Number(target) || 0;
  if (prefersReducedMotion()) {
    el.textContent = `${end}${suffix}`;
    return;
  }
  const start = performance.now();
  const dur = 450;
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
    { duration: 0.45, easing: [0.22, 1, 0.36, 1] }
  );
}

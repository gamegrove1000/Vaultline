function easeOutVault(t) {
  // Approximation of cubic-bezier(0.22, 1, 0.36, 1)
  return 1 - Math.pow(1 - t, 3);
}

/**
 * Smoothly count up a numeric element when it first appears.
 * Respects prefers-reduced-motion.
 */
export function animateCountUp(el, target, { duration = 900, decimals = 0, suffix = '' } = {}) {
  if (!el) return;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const format = (val) =>
    `${val.toLocaleString(undefined, {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    })}${suffix}`;

  if (reduced) {
    el.textContent = format(target);
    return;
  }

  const start = performance.now();
  function tick(now) {
    const elapsed = Math.min(1, (now - start) / duration);
    const current = target * easeOutVault(elapsed);
    el.textContent = format(current);
    if (elapsed < 1) {
      requestAnimationFrame(tick);
    } else {
      el.textContent = format(target);
    }
  }
  requestAnimationFrame(tick);
}

/**
 * Auto-initialize all `[data-count-to]` elements on the page.
 */
export function initCountUps() {
  const nodes = document.querySelectorAll('[data-count-to]');
  for (const el of nodes) {
    const target = Number(el.dataset.countTo || 0);
    const decimals = Number(el.dataset.decimals || 0);
    const suffix = el.dataset.suffix || '';
    animateCountUp(el, target, { decimals, suffix });
  }
}

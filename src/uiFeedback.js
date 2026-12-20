let toastTimer = null;

/**
 * Show a quiet bottom-centre hairline toast that auto-dismisses.
 */
export function showToast(message, durationMs = 2800) {
  let el = document.getElementById('v-toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'v-toast';
    el.className = 'v-toast';
    document.body.appendChild(el);
  }
  el.textContent = message;
  el.classList.add('visible');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove('visible');
  }, durationMs);
}

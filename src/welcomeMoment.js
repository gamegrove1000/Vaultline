import { hapticSuccess } from './nativeBridge.js';

export const WELCOME_SHOWN_PREFIX = 'subern_welcome_shown_v1_';

/**
 * Returns true when the entered code has all 11 characters (3-letter prefix + 8 code chars).
 * Allows either FAM or LAP prefix so wrong-type codes can still be submitted and receive the clear guidance message.
 */
export function isCompleteJoinCode(raw) {
  const clean = String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  return clean.length === 11;
}

/**
 * Plain-English message for EVERY possible join failure reason — never leaves the screen silent.
 */
export function mapJoinFailureReason(res, expectedKind = 'group') {
  if (!res) {
    return 'Something went wrong on our side. Try again in a moment.';
  }
  if (res.message && typeof res.message === 'string' && res.message.trim().length > 0) {
    return res.message.trim();
  }
  const reason = String(res.reason || '').toLowerCase();
  switch (reason) {
    case 'wrong_type':
      return expectedKind === 'group'
        ? 'That is a laptop code. Use Join a family laptop instead.'
        : 'That is a family group code. Use Join a family group instead.';
    case 'expired':
      return 'This code has expired. Ask for a new one.';
    case 'full':
    case 'max_uses':
      return 'This code has already reached its limit. Ask for a new one.';
    case 'revoked':
    case 'turned_off':
      return 'This code was turned off. Ask for a new one.';
    case 'rate_limited':
    case 'too_many_tries':
      return res.waitMins
        ? `Too many tries. Please wait ${res.waitMins} minutes.`
        : 'Too many tries. Please wait 15 minutes.';
    case 'declined':
      return 'Your request was declined. You can ask again later.';
    case 'offline':
      return 'No internet. Check your connection and try again.';
    case 'server_error':
      return 'Something went wrong on our side. Try again, or send a report.';
    case 'not_signed_in':
      return 'Sign in first to join.';
    case 'wrong_code':
    default:
      return 'That code did not work. Check it and try again.';
  }
}

export function formatAllowanceLabel(quotaBytes) {
  if (quotaBytes === null || quotaBytes === undefined) return 'unlimited space';
  const gb = quotaBytes / (1024 ** 3);
  if (gb >= 1) return `up to ${Number.isInteger(gb) ? gb : gb.toFixed(1)} GB`;
  return `up to ${Math.max(1, Math.round(quotaBytes / (1024 ** 2)))} MB`;
}

export function buildWelcomeMessage({ kind = 'laptop', name = 'Family laptop', ownerName = '', quotaBytes = null } = {}) {
  if (kind === 'laptop') {
    const allowance = formatAllowanceLabel(quotaBytes);
    const targetName = name || (ownerName ? `${ownerName}'s laptop` : 'the family laptop');
    return `You're in. You can store ${allowance} on ${targetName}.`;
  }
  return `You're in. Welcome to ${name || 'your Family Group'}.`;
}

export function hasShownWelcome(kind, id, storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  if (!id || !storage) return false;
  try {
    return storage.getItem(`${WELCOME_SHOWN_PREFIX}${kind}_${id}`) === '1';
  } catch {
    return false;
  }
}

export function markWelcomeShown(kind, id, storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  if (!id || !storage) return;
  try {
    storage.setItem(`${WELCOME_SHOWN_PREFIX}${kind}_${id}`, '1');
  } catch {
    // ignore
  }
}

/**
 * Reusable WelcomeMoment overlay (shown once per join):
 * - Drawn SVG checkmark + soft glow
 * - Success haptic
 * - Name + storage allowance sentence
 * - "Send my photos now" and "Done" buttons
 */
export function showWelcomeMoment({
  id,
  kind = 'laptop',
  name = '',
  ownerName = '',
  quotaBytes = null,
  onSendPhotos = () => {},
  onDone = () => {},
  storage = typeof localStorage !== 'undefined' ? localStorage : null,
} = {}) {
  if (!id || hasShownWelcome(kind, id, storage)) return false;
  markWelcomeShown(kind, id, storage);

  // Background approval notification if user switched away while waiting
  if (typeof document !== 'undefined' && document.hidden && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    try {
      new Notification('Subern', {
        body: buildWelcomeMessage({ kind, name, ownerName, quotaBytes }),
      });
    } catch {
      // ignore notification errors
    }
  }

  hapticSuccess();

  if (typeof document === 'undefined') return true;
  const overlay = document.getElementById('subern-welcome-overlay');
  const titleEl = document.getElementById('welcome-moment-title');
  const bodyEl = document.getElementById('welcome-moment-body');
  const sendBtn = document.getElementById('welcome-moment-send-btn');
  const doneBtn = document.getElementById('welcome-moment-done-btn');
  const checkPath = document.getElementById('welcome-moment-check-path');

  if (!overlay) return true;

  if (titleEl) titleEl.textContent = "You're in";
  if (bodyEl) bodyEl.textContent = buildWelcomeMessage({ kind, name, ownerName, quotaBytes });

  // Restart drawn checkmark animation
  if (checkPath) {
    checkPath.style.transition = 'none';
    checkPath.style.strokeDasharray = '64';
    checkPath.style.strokeDashoffset = '64';
    requestAnimationFrame(() => {
      checkPath.style.transition = 'stroke-dashoffset 520ms cubic-bezier(0.22, 1, 0.36, 1)';
      checkPath.style.strokeDashoffset = '0';
    });
  }

  const close = () => {
    overlay.classList.add('hidden');
  };

  if (sendBtn) {
    sendBtn.onclick = () => {
      close();
      onSendPhotos();
    };
  }
  if (doneBtn) {
    doneBtn.onclick = () => {
      close();
      onDone();
    };
  }

  overlay.classList.remove('hidden');
  return true;
}

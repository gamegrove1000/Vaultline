import { supabase } from './supabaseClient.js';
import {
  validateNewPasswordStrength,
  requestPasswordResetEmail,
  classifyAuthError,
} from './authService.js';

const loadingCard = document.getElementById('reset-loading-card');
const formCard = document.getElementById('reset-form-card');
const successCard = document.getElementById('reset-success-card');
const expiredCard = document.getElementById('reset-expired-card');
const expiredReasonEl = document.getElementById('reset-expired-reason');

const pw1 = document.getElementById('reset-pw-1');
const pw2 = document.getElementById('reset-pw-2');
const strengthMsg = document.getElementById('reset-strength-msg');
const submitBtn = document.getElementById('reset-submit-btn');
const errorMsg = document.getElementById('reset-error-msg');

const resendEmail = document.getElementById('reset-resend-email');
const resendBtn = document.getElementById('reset-resend-btn');
const resendMsg = document.getElementById('reset-resend-msg');

function showOnly(card) {
  for (const c of [loadingCard, formCard, successCard, expiredCard]) {
    c?.classList.toggle('hidden', c !== card);
  }
}

function updateValidationUi() {
  const res = validateNewPasswordStrength(pw1?.value || '', pw2?.value || '');
  if (strengthMsg) {
    strengthMsg.textContent = res.message;
    strengthMsg.style.color = res.valid ? '#1B6E3A' : '#8F2426';
  }
  if (submitBtn) submitBtn.disabled = !res.valid;
}

pw1?.addEventListener('input', updateValidationUi);
pw2?.addEventListener('input', updateValidationUi);

submitBtn?.addEventListener('click', async () => {
  const check = validateNewPasswordStrength(pw1?.value || '', pw2?.value || '');
  if (!check.valid) return;
  submitBtn.disabled = true;
  submitBtn.textContent = 'Saving...';
  errorMsg?.classList.add('hidden');
  try {
    if (!supabase?.auth) {
      throw new Error('Account service is unavailable.');
    }
    const { error } = await supabase.auth.updateUser({ password: pw1.value });
    if (error) {
      const lower = String(error.message || '').toLowerCase();
      if (/expired|invalid|already used|session/i.test(lower)) {
        if (expiredReasonEl) expiredReasonEl.textContent = 'This link has expired or was already used. Send a new link below.';
        showOnly(expiredCard);
        return;
      }
      const classified = classifyAuthError(error);
      if (errorMsg) {
        errorMsg.textContent = classified.message;
        errorMsg.classList.remove('hidden');
      }
      return;
    }
    // Mark that an email reset just occurred so the app prompts trusted-device re-wrap or 12 Keys
    try { localStorage.setItem('subern_pending_reset_rewrap_v1', '1'); } catch {}
    if (pw1) pw1.value = '';
    if (pw2) pw2.value = '';
    showOnly(successCard);
  } catch (err) {
    const classified = classifyAuthError(err);
    if (errorMsg) {
      errorMsg.textContent = classified.message;
      errorMsg.classList.remove('hidden');
    }
  } finally {
    submitBtn.textContent = 'Change password';
    updateValidationUi();
  }
});

resendBtn?.addEventListener('click', async () => {
  const email = (resendEmail?.value || '').trim().toLowerCase();
  if (!email || !email.includes('@')) {
    if (resendMsg) resendMsg.textContent = 'Enter your email address first.';
    return;
  }
  resendBtn.disabled = true;
  resendBtn.textContent = 'Sending...';
  try {
    const res = await requestPasswordResetEmail(email, { supabaseClient: supabase });
    if (resendMsg) resendMsg.textContent = res.message;
  } finally {
    resendBtn.disabled = false;
    resendBtn.textContent = 'Send a new link';
  }
});

async function initResetPage() {
  const params = new URLSearchParams(window.location.search);
  const hashParams = new URLSearchParams((window.location.hash || '').replace(/^#/, ''));
  const urlError = params.get('error_description') || hashParams.get('error_description') || params.get('error') || hashParams.get('error');
  if (urlError) {
    if (expiredReasonEl) expiredReasonEl.textContent = 'This reset link has expired or was already used. Request a new one below.';
    showOnly(expiredCard);
    return;
  }

  if (!supabase?.auth) {
    showOnly(expiredCard);
    return;
  }

  // Exchange PKCE code if present
  const code = params.get('code');
  if (code && typeof supabase.auth.exchangeCodeForSession === 'function') {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) {
      showOnly(expiredCard);
      return;
    }
  }

  let settled = false;
  const resolveReady = (session) => {
    if (settled) return;
    settled = true;
    if (session) showOnly(formCard);
    else showOnly(expiredCard);
  };

  supabase.auth.onAuthStateChange((event, session) => {
    if (event === 'PASSWORD_RECOVERY' || (event === 'SIGNED_IN' && session)) {
      resolveReady(session);
    }
  });

  const { data } = await supabase.auth.getSession().catch(() => ({ data: null }));
  if (data?.session) {
    resolveReady(data.session);
  } else {
    setTimeout(() => resolveReady(null), 1800);
  }
}

initResetPage();

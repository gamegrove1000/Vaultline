import sodium from 'libsodium-wrappers-sumo';
import {
  recoveryPhraseToMasterKey,
  verifyMasterKey,
  unwrapMasterKey,
} from './crypto.js';
import { supabase, sessionManager } from './supabaseClient.js';
import {
  atomicSignup,
  signInWithRetry,
  atomicChangePassword,
  rewrapMasterKeyAfterReset,
} from './authService.js';
import { initFriendlyInteractions } from './smoothMotion.js';

initFriendlyInteractions();

function setSetupDot(step) {
  for (let i = 1; i <= 3; i++) {
    const dot = document.getElementById(`dot-${i}`);
    if (dot) dot.style.background = i <= step ? 'var(--brass)' : 'var(--border-hairline)';
  }
}

export function createNewLaptopSecurityNotice(email, laptopName = 'New Laptop') {
  return {
    to: email,
    subject: 'A new laptop was added to your account',
    body: `A new laptop (${laptopName}) signed into your Subern account.`,
    disconnectActionLabel: "This wasn't me",
  };
}

let activeEmail = null;
let activeUserId = null;
let activeMasterKey = null;
let pendingPhraseWords = [];
let challengeIndices = [];

const loggedOutView = document.getElementById('logged-out-view');
const recoverySetupView = document.getElementById('recovery-setup-view');
const loggedInView = document.getElementById('logged-in-view');

const loginBox = document.getElementById('login-box');
const signupBox = document.getElementById('signup-box');
const recoverBox = document.getElementById('recover-box');

const loginEmail = document.getElementById('login-email');
const loginPassword = document.getElementById('login-password');
const loginBtn = document.getElementById('login-btn');
const loginStatus = document.getElementById('login-status');

const signupEmail = document.getElementById('signup-email');
const signupPassword = document.getElementById('signup-password');
const consentTerms = document.getElementById('consent-terms');
const consentAge = document.getElementById('consent-age');
const signupBtn = document.getElementById('signup-btn');
const signupStatus = document.getElementById('signup-status');

const recoverEmail = document.getElementById('recover-email');
const recoverPhrase = document.getElementById('recover-phrase');
const recoverNewPassword = document.getElementById('recover-new-password');
const recoverBtn = document.getElementById('recover-btn');
const recoverStatus = document.getElementById('recover-status');

const phraseGrid = document.getElementById('phrase-grid');
const confirmWordsGrid = document.getElementById('confirm-words-grid');
const confirmPhraseContinueBtn = document.getElementById('confirm-phrase-continue-btn');
const phraseConfirmStatus = document.getElementById('phrase-confirm-status');

const currentUserEmailEl = document.getElementById('current-user-email');
const testPhraseInput = document.getElementById('test-phrase-input');
const testPhraseBtn = document.getElementById('test-phrase-btn');
const testPhraseStatus = document.getElementById('test-phrase-status');

const currentPasswordInput = document.getElementById('current-password-input');
const newPasswordInput = document.getElementById('new-password-input');
const changePasswordBtn = document.getElementById('change-password-btn');
const changePasswordStatus = document.getElementById('change-password-status');

function setStatus(el, msg, isOk) {
  if (!el) return;
  el.textContent = msg;
  el.className = `status-line ${isOk ? 'status-ok' : 'status-err'}`;
}

function showLoggedOutPanel(panel) {
  loginBox?.classList.add('hidden');
  signupBox?.classList.add('hidden');
  recoverBox?.classList.add('hidden');
  panel?.classList.remove('hidden');
}

function enterLoggedInState(email, userId, masterKey, redirectWithMoment = false) {
  setSetupDot(3);
  activeEmail = email;
  activeUserId = userId;
  activeMasterKey = masterKey;
  if (currentUserEmailEl) currentUserEmailEl.textContent = email;

  loggedOutView?.classList.add('hidden');
  recoverySetupView?.classList.add('hidden');
  loggedInView?.classList.remove('hidden');

  if (redirectWithMoment) {
    window.location.href = '/index.html';
  }
}

function showRecoveryPhraseConfirmation(email, userId, masterKey, phrase) {
  setSetupDot(2);
  activeEmail = email;
  activeUserId = userId;
  activeMasterKey = masterKey;
  pendingPhraseWords = phrase.split(' ');

  if (phraseGrid) {
    phraseGrid.replaceChildren();
    pendingPhraseWords.forEach((word, i) => {
      const cell = document.createElement('div');
      cell.className = 'phrase-cell';
      cell.style.setProperty('--word-idx', String(i));
      const num = document.createElement('span');
      num.className = 'v-mono-label phrase-num';
      num.textContent = String(i + 1).padStart(2, '0');
      const w = document.createElement('span');
      w.className = 'v-mono-data';
      w.textContent = word;
      cell.appendChild(num);
      cell.appendChild(w);
      phraseGrid.appendChild(cell);
    });
  }

  const pool = Array.from({ length: 12 }, (_, i) => i);
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  challengeIndices = pool.slice(0, 3).sort((a, b) => a - b);

  if (confirmWordsGrid) {
    confirmWordsGrid.replaceChildren();
    const inputs = [];
    for (const idx of challengeIndices) {
      const wrap = document.createElement('div');
      wrap.className = 'line-field';
      const lbl = document.createElement('label');
      lbl.className = 'v-mono-label';
      lbl.textContent = `Word #${String(idx + 1).padStart(2, '0')}`;
      const inp = document.createElement('input');
      inp.className = 'line-input';
      inp.type = 'text';
      inp.autocomplete = 'off';
      inp.placeholder = '...';
      inp.addEventListener('input', () => {
        const allMatch = challengeIndices.every(
          (wordIdx, k) => inputs[k].value.trim().toLowerCase() === pendingPhraseWords[wordIdx]
        );
        if (confirmPhraseContinueBtn) confirmPhraseContinueBtn.disabled = !allMatch;
        if (phraseConfirmStatus) {
          phraseConfirmStatus.textContent = allMatch ? 'Words verified.' : '';
          phraseConfirmStatus.className = 'status-line status-ok';
        }
      });
      inputs.push(inp);
      wrap.appendChild(lbl);
      wrap.appendChild(inp);
      confirmWordsGrid.appendChild(wrap);
    }
  }

  if (confirmPhraseContinueBtn) confirmPhraseContinueBtn.disabled = true;
  loggedOutView?.classList.add('hidden');
  recoverySetupView?.classList.remove('hidden');
}

document.getElementById('copy-phrase-btn')?.addEventListener('click', async () => {
  await navigator.clipboard.writeText(pendingPhraseWords.join(' '));
  setStatus(phraseConfirmStatus, 'Recovery phrase copied to clipboard.', true);
});

document.getElementById('print-phrase-btn')?.addEventListener('click', () => {
  window.print();
});

confirmPhraseContinueBtn?.addEventListener('click', () => {
  enterLoggedInState(activeEmail, activeUserId, activeMasterKey, true);
});

document.getElementById('show-signup-btn')?.addEventListener('click', () => {
  if (signupStatus) signupStatus.textContent = '';
  showLoggedOutPanel(signupBox);
});

document.getElementById('show-recover-btn')?.addEventListener('click', () => {
  if (recoverStatus) recoverStatus.textContent = '';
  showLoggedOutPanel(recoverBox);
});

document.getElementById('back-to-login-from-signup')?.addEventListener('click', () => {
  if (loginStatus) loginStatus.textContent = '';
  showLoggedOutPanel(loginBox);
});

document.getElementById('back-to-login-from-recover')?.addEventListener('click', () => {
  if (loginStatus) loginStatus.textContent = '';
  showLoggedOutPanel(loginBox);
});

signupBtn?.addEventListener('click', async () => {
  const email = signupEmail.value.trim().toLowerCase();
  const password = signupPassword.value;
  if (!email) return setStatus(signupStatus, 'Enter your email address.', false);
  if (!password) return setStatus(signupStatus, 'Enter a password.', false);
  if (consentTerms && !consentTerms.checked) {
    return setStatus(signupStatus, 'Confirm the Privacy/Terms consent checkbox.', false);
  }
  if (consentAge && !consentAge.checked) {
    return setStatus(signupStatus, 'Confirm the age consent checkbox.', false);
  }

  signupBtn.disabled = true;
  setStatus(signupStatus, 'Creating account and verifying keys...', true);
  try {
    const res = await atomicSignup({ email, password, supabaseClient: supabase });
    if (!res.ok) {
      return setStatus(signupStatus, res.message, false);
    }
    signupPassword.value = '';
    showRecoveryPhraseConfirmation(email, res.user.id, res.masterKey, res.phrase);
  } finally {
    signupBtn.disabled = false;
  }
});

loginBtn?.addEventListener('click', async () => {
  const email = loginEmail.value.trim().toLowerCase();
  const password = loginPassword.value;
  if (!email || !password) {
    return setStatus(loginStatus, 'Enter your email and password.', false);
  }

  loginBtn.disabled = true;
  setStatus(loginStatus, 'Signing in...', true);
  try {
    const res = await signInWithRetry({ email, password, supabaseClient: supabase });
    if (!res.ok) {
      return setStatus(loginStatus, res.message, false);
    }
    if (res.missingVaultAccount || !res.vaultAccount?.wrapped_master_key) {
      return setStatus(loginStatus, 'Account key record missing. Open Subern and use Repair with your 12 Keys.', false);
    }
    const masterKey = await unwrapMasterKey(res.vaultAccount.wrapped_master_key, password);
    loginPassword.value = '';
    enterLoggedInState(email, res.user.id, masterKey, true);
  } catch {
    setStatus(loginStatus, 'Wrong email or password. Check both and try again.', false);
  } finally {
    loginBtn.disabled = false;
  }
});

recoverBtn?.addEventListener('click', async () => {
  const email = recoverEmail.value.trim().toLowerCase();
  const phrase = recoverPhrase.value;
  const newPassword = recoverNewPassword.value;
  if (!email || !newPassword) {
    return setStatus(recoverStatus, 'Enter your email and a new password.', false);
  }

  recoverBtn.disabled = true;
  setStatus(recoverStatus, 'Verifying your 12 Keys...', true);
  try {
    const { data } = supabase ? await supabase.auth.getUser() : { data: null };
    if (!data?.user?.id) {
      return setStatus(recoverStatus, 'Sign in or use the password reset link from your email first.', false);
    }
    const restoredMasterKey = await recoveryPhraseToMasterKey(phrase);
    const { data: row } = await supabase
      .from('vault_accounts')
      .select('key_check')
      .eq('user_id', data.user.id)
      .maybeSingle();

    const rewrap = await rewrapMasterKeyAfterReset({
      supabaseClient: supabase,
      userId: data.user.id,
      masterKey: restoredMasterKey,
      newPassword,
      existingKeyCheck: row?.key_check || null,
    });
    if (!rewrap.ok) {
      await sodium.ready;
      sodium.memzero(restoredMasterKey);
      return setStatus(recoverStatus, rewrap.message, false);
    }
    recoverNewPassword.value = '';
    enterLoggedInState(email, data.user.id, restoredMasterKey, true);
  } catch (err) {
    setStatus(recoverStatus, err.message, false);
  } finally {
    recoverBtn.disabled = false;
  }
});

testPhraseBtn?.addEventListener('click', async () => {
  if (!activeUserId || !supabase) return;
  testPhraseBtn.disabled = true;
  setStatus(testPhraseStatus, 'Verifying...', true);
  try {
    const { data: row } = await supabase
      .from('vault_accounts')
      .select('key_check')
      .eq('user_id', activeUserId)
      .single();
    if (!row?.key_check) return setStatus(testPhraseStatus, 'Account key record not found.', false);
    const candidateKey = await recoveryPhraseToMasterKey(testPhraseInput.value);
    const ok = await verifyMasterKey(candidateKey, row.key_check);
    await sodium.ready;
    sodium.memzero(candidateKey);
    if (ok) {
      setStatus(testPhraseStatus, 'Confirmed. These twelve words unlock your account. Nothing was changed.', true);
    } else {
      setStatus(testPhraseStatus, 'These twelve words do not match this account.', false);
    }
  } catch (err) {
    setStatus(testPhraseStatus, err.message, false);
  } finally {
    testPhraseBtn.disabled = false;
  }
});

changePasswordBtn?.addEventListener('click', async () => {
  if (!activeUserId) return;
  const currentPassword = currentPasswordInput.value;
  const newPassword = newPasswordInput.value;
  if (!currentPassword || !newPassword) {
    return setStatus(changePasswordStatus, 'Enter both current and new passwords.', false);
  }

  changePasswordBtn.disabled = true;
  setStatus(changePasswordStatus, 'Updating password safely...', true);
  try {
    const res = await atomicChangePassword({
      supabaseClient: supabase,
      userId: activeUserId,
      currentPassword,
      newPassword,
    });
    if (!res.ok) {
      return setStatus(changePasswordStatus, res.message, false);
    }
    currentPasswordInput.value = '';
    newPasswordInput.value = '';
    setStatus(changePasswordStatus, res.message, true);
  } finally {
    changePasswordBtn.disabled = false;
  }
});

document.getElementById('logout-btn')?.addEventListener('click', async () => {
  if (activeMasterKey) {
    await sodium.ready;
    sodium.memzero(activeMasterKey);
  }
  activeEmail = null;
  activeUserId = null;
  activeMasterKey = null;
  await sessionManager.explicitSignOut();
  loggedInView?.classList.add('hidden');
  loggedOutView?.classList.remove('hidden');
  showLoggedOutPanel(loginBox);
});

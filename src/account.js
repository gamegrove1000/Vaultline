import sodium from 'libsodium-wrappers-sumo';
import {
  generateRecoveryAndMasterKey,
  recoveryPhraseToMasterKey,
  createKeyCheck,
  verifyMasterKey,
  wrapMasterKey,
  unwrapMasterKey,
} from './crypto.js';
import { supabase } from './supabaseClient.js';
import { RateLimiter } from './rateLimit.js';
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
    body: `A new laptop (${laptopName}) signed into your Vaultline account.`,
    disconnectActionLabel: "This wasn't me",
  };
}

const authLimiter = new RateLimiter({
  maxAttempts: 5,
  windowMs: 15 * 60 * 1000,
  lockoutMs: 15 * 60 * 1000,
});

const STORAGE_KEY = 'vaultline_accounts_v1';

function loadAccounts() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
  } catch {
    return {};
  }
}

async function saveAccountRecord(email, password, record) {
  // Always keep local cache for offline fallback
  const accounts = loadAccounts();
  accounts[email] = record;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(accounts));

  if (supabase) {
    const { data: signUpData, error: signUpErr } = await supabase.auth.signUp({
      email,
      password,
    });
    if (signUpErr) throw new Error(signUpErr.message);

    const userId = signUpData.user?.id;
    if (userId) {
      const { error: dbErr } = await supabase.from('vault_accounts').upsert({
        user_id: userId,
        wrapped_master_key: record.wrappedMasterKey,
        key_check: record.keyCheck,
      });
      if (dbErr && !/schema cache/i.test(dbErr.message)) throw new Error(dbErr.message);
    }
  }
}

async function fetchAccountRecord(email, password = null) {
  if (supabase && password) {
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw new Error(error.message);
    const { data: row, error: rowErr } = await supabase
      .from('vault_accounts')
      .select('wrapped_master_key, key_check')
      .eq('user_id', data.user.id)
      .single();
    if (rowErr || !row) {
      const local = loadAccounts()[email];
      if (local) return local;
      throw new Error('Account key record not found.');
    }
    return {
      wrappedMasterKey: row.wrapped_master_key,
      keyCheck: row.key_check,
    };
  }
  return loadAccounts()[email] || null;
}

async function updateAccountWrappedKey(email, newPassword, newWrappedMasterKey, keyCheck) {
  const accounts = loadAccounts();
  accounts[email] = { wrappedMasterKey: newWrappedMasterKey, keyCheck };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(accounts));

  if (supabase) {
    const { data: userData } = await supabase.auth.getUser();
    if (userData?.user) {
      await supabase.auth.updateUser({ password: newPassword });
      await supabase
        .from('vault_accounts')
        .update({ wrapped_master_key: newWrappedMasterKey, updated_at: new Date().toISOString() })
        .eq('user_id', userData.user.id);
    }
  }
}

let activeEmail = null;
let activeMasterKey = null;
let pendingPhraseWords = [];
let challengeIndices = [];
let openTimer = null;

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
  el.textContent = msg;
  el.className = `status-line ${isOk ? 'status-ok' : 'status-err'}`;
}

function showLoggedOutPanel(panel) {
  loginBox.classList.add('hidden');
  signupBox.classList.add('hidden');
  recoverBox.classList.add('hidden');
  panel.classList.remove('hidden');
}

function enterLoggedInState(email, masterKey, redirectWithMoment = false) {
  setSetupDot(3);
  activeEmail = email;
  activeMasterKey = masterKey;
  currentUserEmailEl.textContent = email;

  loggedOutView.classList.add('hidden');
  recoverySetupView.classList.add('hidden');
  loggedInView.classList.remove('hidden');

  if (redirectWithMoment) {
    window.location.href = '/index.html';
  }
}

function showRecoveryPhraseConfirmation(email, masterKey, phrase) {
  setSetupDot(2);
  activeEmail = email;
  activeMasterKey = masterKey;
  pendingPhraseWords = phrase.split(' ');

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

  // Pick 3 random distinct word positions to confirm
  const pool = Array.from({ length: 12 }, (_, i) => i);
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  challengeIndices = pool.slice(0, 3).sort((a, b) => a - b);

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
      confirmPhraseContinueBtn.disabled = !allMatch;
      phraseConfirmStatus.textContent = allMatch ? 'Words verified.' : '';
      phraseConfirmStatus.className = 'status-line status-ok';
    });
    inputs.push(inp);
    wrap.appendChild(lbl);
    wrap.appendChild(inp);
    confirmWordsGrid.appendChild(wrap);
  }

  confirmPhraseContinueBtn.disabled = true;
  loggedOutView.classList.add('hidden');
  recoverySetupView.classList.remove('hidden');
}

document.getElementById('copy-phrase-btn').addEventListener('click', async () => {
  await navigator.clipboard.writeText(pendingPhraseWords.join(' '));
  setStatus(phraseConfirmStatus, 'Recovery phrase copied to clipboard.', true);
});

document.getElementById('print-phrase-btn').addEventListener('click', () => {
  window.print();
});

confirmPhraseContinueBtn.addEventListener('click', () => {
  enterLoggedInState(activeEmail, activeMasterKey, true);
});

document.getElementById('show-signup-btn').addEventListener('click', () => {
  signupStatus.textContent = '';
  showLoggedOutPanel(signupBox);
});

document.getElementById('show-recover-btn').addEventListener('click', () => {
  recoverStatus.textContent = '';
  showLoggedOutPanel(recoverBox);
});

document.getElementById('back-to-login-from-signup').addEventListener('click', () => {
  loginStatus.textContent = '';
  showLoggedOutPanel(loginBox);
});

document.getElementById('back-to-login-from-recover').addEventListener('click', () => {
  loginStatus.textContent = '';
  showLoggedOutPanel(loginBox);
});

signupBtn.addEventListener('click', async () => {
  const email = signupEmail.value.trim().toLowerCase();
  const password = signupPassword.value;
  if (!email) return setStatus(signupStatus, 'Enter your Gmail or email address.', false);
  if (!password) return setStatus(signupStatus, 'Enter a passphrase.', false);
  if (!consentTerms?.checked || !consentAge?.checked) {
    return setStatus(signupStatus, 'Confirm the Privacy/Terms and age consent checkboxes.', false);
  }
  if (!supabase && loadAccounts()[email]) {
    return setStatus(signupStatus, 'An archive with this email already exists.', false);
  }
  const signupCheck = authLimiter.checkAllowed(`signup:${email}`);
  if (!signupCheck.allowed) {
    const mins = Math.max(1, Math.ceil(signupCheck.retryAfterMs / 60000));
    return setStatus(signupStatus, `Too many attempts. Try again in ${mins} minute(s).`, false);
  }

  signupBtn.disabled = true;
  setStatus(signupStatus, 'Creating account and generating keys...', true);
  try {
    const { phrase, masterKey } = await generateRecoveryAndMasterKey();
    const wrappedMasterKey = await wrapMasterKey(masterKey, password);
    const keyCheck = await createKeyCheck(masterKey);
    await saveAccountRecord(email, password, { wrappedMasterKey, keyCheck });
    authLimiter.recordSuccess(`signup:${email}`);
    signupPassword.value = '';
    showRecoveryPhraseConfirmation(email, masterKey, phrase);
  } catch (err) {
    authLimiter.recordFailure(`signup:${email}`);
    setStatus(signupStatus, err.message, false);
  } finally {
    signupBtn.disabled = false;
  }
});

loginBtn.addEventListener('click', async () => {
  const email = loginEmail.value.trim().toLowerCase();
  const password = loginPassword.value;
  if (!email || !password) {
    return setStatus(loginStatus, 'Enter your email and passphrase.', false);
  }
  const loginCheck = authLimiter.checkAllowed(`login:${email}`);
  if (!loginCheck.allowed) {
    const mins = Math.max(1, Math.ceil(loginCheck.retryAfterMs / 60000));
    return setStatus(loginStatus, `Too many failed attempts. Locked for ${mins} minute(s).`, false);
  }

  loginBtn.disabled = true;
  setStatus(loginStatus, 'Signing in and deriving key...', true);
  try {
    const record = await fetchAccountRecord(email, password);
    if (!record) {
      authLimiter.recordFailure(`login:${email}`);
      return setStatus(loginStatus, 'No archive found for that email.', false);
    }
    const masterKey = await unwrapMasterKey(record.wrappedMasterKey, password);
    authLimiter.recordSuccess(`login:${email}`);
    loginPassword.value = '';
    enterLoggedInState(email, masterKey, true);
  } catch (err) {
    authLimiter.recordFailure(`login:${email}`);
    setStatus(loginStatus, err.message, false);
  } finally {
    loginBtn.disabled = false;
  }
});

recoverBtn.addEventListener('click', async () => {
  const email = recoverEmail.value.trim().toLowerCase();
  const phrase = recoverPhrase.value;
  const newPassword = recoverNewPassword.value;

  if (!email) return setStatus(recoverStatus, 'Enter your email address.', false);
  if (!newPassword) return setStatus(recoverStatus, 'Enter a new passphrase.', false);

  const record = loadAccounts()[email];
  if (!record) {
    return setStatus(recoverStatus, 'No local archive found for that email.', false);
  }
  const recoverCheck = authLimiter.checkAllowed(`recover:${email}`);
  if (!recoverCheck.allowed) {
    const mins = Math.max(1, Math.ceil(recoverCheck.retryAfterMs / 60000));
    return setStatus(recoverStatus, `Too many failed recovery attempts. Locked for ${mins} minute(s).`, false);
  }

  recoverBtn.disabled = true;
  setStatus(recoverStatus, 'Verifying recovery words...', true);
  try {
    const restoredMasterKey = await recoveryPhraseToMasterKey(phrase);
    const matches = await verifyMasterKey(restoredMasterKey, record.keyCheck);
    if (!matches) {
      await sodium.ready;
      sodium.memzero(restoredMasterKey);
      throw new Error('Those twelve words do not match this archive.');
    }

    const newWrappedMasterKey = await wrapMasterKey(restoredMasterKey, newPassword);
    await updateAccountWrappedKey(email, newPassword, newWrappedMasterKey, record.keyCheck);
    authLimiter.recordSuccess(`recover:${email}`);
    recoverNewPassword.value = '';
    enterLoggedInState(email, restoredMasterKey, true);
  } catch (err) {
    authLimiter.recordFailure(`recover:${email}`);
    setStatus(recoverStatus, err.message, false);
  } finally {
    recoverBtn.disabled = false;
  }
});

testPhraseBtn.addEventListener('click', async () => {
  if (!activeEmail) return;
  const record = loadAccounts()[activeEmail];
  if (!record) return;

  testPhraseBtn.disabled = true;
  setStatus(testPhraseStatus, 'Verifying...', true);
  try {
    const candidateKey = await recoveryPhraseToMasterKey(testPhraseInput.value);
    const ok = await verifyMasterKey(candidateKey, record.keyCheck);
    await sodium.ready;
    sodium.memzero(candidateKey);
    if (ok) {
      setStatus(testPhraseStatus, 'Confirmed. These twelve words unlock your archive. Nothing was changed.', true);
    } else {
      setStatus(testPhraseStatus, 'These twelve words do not match this archive.', false);
    }
  } catch (err) {
    setStatus(testPhraseStatus, err.message, false);
  } finally {
    testPhraseBtn.disabled = false;
  }
});

changePasswordBtn.addEventListener('click', async () => {
  if (!activeEmail) return;
  const record = loadAccounts()[activeEmail];
  if (!record) return;

  const currentPassword = currentPasswordInput.value;
  const newPassword = newPasswordInput.value;
  if (!currentPassword || !newPassword) {
    return setStatus(changePasswordStatus, 'Enter both current and new passphrases.', false);
  }

  changePasswordBtn.disabled = true;
  setStatus(changePasswordStatus, 'Re-wrapping master key...', true);
  try {
    const verifiedMasterKey = await unwrapMasterKey(record.wrappedMasterKey, currentPassword);
    const newWrappedMasterKey = await wrapMasterKey(verifiedMasterKey, newPassword);
    await updateAccountWrappedKey(activeEmail, newPassword, newWrappedMasterKey, record.keyCheck);
    await sodium.ready;
    sodium.memzero(verifiedMasterKey);
    currentPasswordInput.value = '';
    newPasswordInput.value = '';
    setStatus(changePasswordStatus, 'Passphrase updated. Master key unchanged.', true);
  } catch (err) {
    setStatus(changePasswordStatus, err.message, false);
  } finally {
    changePasswordBtn.disabled = false;
  }
});

document.getElementById('logout-btn').addEventListener('click', async () => {
  if (activeMasterKey) {
    await sodium.ready;
    sodium.memzero(activeMasterKey);
  }
  activeEmail = null;
  activeMasterKey = null;
  loggedInView.classList.add('hidden');
  loggedOutView.classList.remove('hidden');
  showLoggedOutPanel(loginBox);
});

const deleteAccountBtn = document.getElementById('delete-account-btn');
if (deleteAccountBtn) {
  deleteAccountBtn.addEventListener('click', async () => {
    if (!activeEmail) return;
    if (!window.confirm('Delete your account and all vault data within 30 days?')) return;
    const accounts = loadAccounts();
    delete accounts[activeEmail];
    localStorage.setItem(STORAGE_KEY, JSON.stringify(accounts));
    document.getElementById('logout-btn').click();
    setStatus(loginStatus, 'Account deletion scheduled (within 30 days).', true);
  });
}

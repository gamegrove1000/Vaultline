const ONBOARDING_DONE_KEY = 'vaultline_onboarding_done_v1';
const FIRST_RUN_AT_KEY = 'vaultline_first_run_at_v1';
const LAST_KEYS_CHECK_KEY = 'vaultline_last_keys_check_v1';
const TEST_RESTORE_PASSED_KEY = 'vaultline_test_restore_passed_v1';

const DAY_MS = 24 * 60 * 60 * 1000;

export function isOnboardingComplete(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    return storage?.getItem(ONBOARDING_DONE_KEY) === '1';
  } catch {
    return false;
  }
}

export function markOnboardingComplete(storage = typeof localStorage !== 'undefined' ? localStorage : null, now = Date.now()) {
  try {
    storage?.setItem(ONBOARDING_DONE_KEY, '1');
    if (!storage?.getItem(FIRST_RUN_AT_KEY)) {
      storage?.setItem(FIRST_RUN_AT_KEY, String(now));
    }
  } catch {
    // ignore
  }
}

/**
 * Verifies 3 typed recovery words against the user's 12-word phrase.
 */
export function verifyThreeRecoveryWords(phraseWords = [], checkIndices = [0, 5, 11], typedAnswers = []) {
  if (!Array.isArray(phraseWords) || phraseWords.length < 12) return false;
  if (checkIndices.length !== 3 || typedAnswers.length !== 3) return false;
  for (let i = 0; i < 3; i += 1) {
    const expected = String(phraseWords[checkIndices[i]] || '').trim().toLowerCase();
    const got = String(typedAnswers[i] || '').trim().toLowerCase();
    if (!expected || expected !== got) return false;
  }
  return true;
}

/**
 * Gentle reminder after 3 days and after 30 days to verify recovery Keys.
 */
export function getKeysReminderBanner({ firstRunAt, lastKeysCheckAt = 0, now = Date.now() } = {}) {
  if (!firstRunAt) return null;
  const elapsedDays = (now - firstRunAt) / DAY_MS;
  const sinceCheckDays = lastKeysCheckAt ? (now - lastKeysCheckAt) / DAY_MS : Infinity;

  if (elapsedDays >= 30 && sinceCheckDays >= 27) {
    return {
      milestone: '30-day',
      message: '30-day check: make sure you still have your 12 Keys somewhere safe.',
    };
  }
  if (elapsedDays >= 3 && !lastKeysCheckAt) {
    return {
      milestone: '3-day',
      message: 'Quick 3-day check: can you still find the 12 Keys you wrote down?',
    };
  }
  return null;
}

export function markKeysChecked(storage = typeof localStorage !== 'undefined' ? localStorage : null, now = Date.now()) {
  try {
    storage?.setItem(LAST_KEYS_CHECK_KEY, String(now));
  } catch {
    // ignore
  }
}

export function hasPassedTestRestore(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    return storage?.getItem(TEST_RESTORE_PASSED_KEY) === '1';
  } catch {
    return false;
  }
}

export function markTestRestorePassed(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    storage?.setItem(TEST_RESTORE_PASSED_KEY, '1');
  } catch {
    // ignore
  }
}

export function getOnboardingTimestamps(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    return {
      firstRunAt: Number(storage?.getItem(FIRST_RUN_AT_KEY) || 0),
      lastKeysCheckAt: Number(storage?.getItem(LAST_KEYS_CHECK_KEY) || 0),
    };
  } catch {
    return { firstRunAt: 0, lastKeysCheckAt: 0 };
  }
}

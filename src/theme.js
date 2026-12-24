import { Capacitor } from '@capacitor/core';
import { StatusBar, Style } from '@capacitor/status-bar';
import { migrateSyncStorage } from './storageMigration.js';

migrateSyncStorage();

const THEME_KEY = 'subern_theme_v1';
const APPEARANCE_KEY = 'subern_appearance_v1'; // 'auto' | 'day' | 'night'

export const PHASE_CHROME_COLORS = {
  dawn: { bg: '#F3E4D4', isLight: true },
  day: { bg: '#FAF5ED', isLight: true },
  dusk: { bg: '#151224', isLight: false },
  night: { bg: '#070914', isLight: false },
};

let skyIntervalId = null;

/**
 * Compute time-of-day sky phase from local hour:
 * - dawn: 05:00 to 08:00
 * - day:  08:00 to 17:00
 * - dusk: 17:00 to 20:00
 * - night: 20:00 to 05:00
 */
export function getPhaseForHour(hour) {
  const h = ((Number(hour) % 24) + 24) % 24;
  if (h >= 5 && h < 8) return 'dawn';
  if (h >= 8 && h < 17) return 'day';
  if (h >= 17 && h < 20) return 'dusk';
  return 'night';
}

export function getAppearanceSetting(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    const val = storage?.getItem(APPEARANCE_KEY);
    if (val === 'day' || val === 'night' || val === 'auto') return val;
    const legacy = storage?.getItem(THEME_KEY);
    if (legacy === 'light') return 'day';
    if (legacy === 'dark') return 'night';
  } catch {
    // ignore
  }
  return 'auto';
}

export function resolveSkyPhase({ mode = getAppearanceSetting(), date = new Date() } = {}) {
  if (mode === 'day' || mode === 'light') return 'day';
  if (mode === 'night' || mode === 'dark') return 'night';
  return getPhaseForHour(date.getHours());
}

/**
 * Backward-compatible theme getter ('light' | 'dark') used by legacy callers/tests.
 */
export function getSavedTheme() {
  try {
    const t = localStorage.getItem(THEME_KEY);
    if (t === 'light') return 'light';
    if (t === 'dark') return 'dark';
  } catch {
    // ignore
  }
  return 'dark';
}

async function syncNativeSystemBars(phase) {
  const chrome = PHASE_CHROME_COLORS[phase] || PHASE_CHROME_COLORS.night;
  if (typeof document !== 'undefined') {
    let meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) {
      meta = document.createElement('meta');
      meta.name = 'theme-color';
      document.head.appendChild(meta);
    }
    meta.content = chrome.bg;
  }
  if (Capacitor.isNativePlatform()) {
    try {
      await StatusBar.setBackgroundColor({ color: chrome.bg });
      // Capacitor StatusBar: Style.Light renders DARK status bar icons (for light backgrounds),
      // Style.Dark renders LIGHT status bar icons (for dark backgrounds).
      await StatusBar.setStyle({ style: chrome.isLight ? Style.Light : Style.Dark });
    } catch {
      // ignore on unsupported WebViews
    }
  }
}

export async function applyAppearance(mode = getAppearanceSetting(), { date = new Date() } = {}) {
  const normalizedMode = mode === 'day' || mode === 'light' ? 'day' : mode === 'night' || mode === 'dark' ? 'night' : 'auto';
  const phase = resolveSkyPhase({ mode: normalizedMode, date });
  const isLight = phase === 'dawn' || phase === 'day';

  try {
    localStorage.setItem(APPEARANCE_KEY, normalizedMode);
    localStorage.setItem(THEME_KEY, isLight ? 'light' : 'dark');
  } catch {
    // ignore
  }

  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    root.setAttribute('data-appearance', normalizedMode);
    root.setAttribute('data-sky-phase', phase);
    root.setAttribute('data-theme', isLight ? 'light' : 'dark');
    // Enable 20-second CSS interpolation right after first frame so initial boot never flashes
    if (!root.classList.contains('sky-blend-ready') && typeof requestAnimationFrame !== 'undefined') {
      requestAnimationFrame(() => root.classList.add('sky-blend-ready'));
    }
  }

  await syncNativeSystemBars(phase);
  return { mode: normalizedMode, phase, theme: isLight ? 'light' : 'dark' };
}

export async function applyTheme(theme = getSavedTheme()) {
  if (theme === 'auto') {
    const res = await applyAppearance('auto');
    return res.theme;
  }
  const normalized = theme === 'light' || theme === 'day' ? 'day' : 'night';
  const res = await applyAppearance(normalized);
  return res.theme;
}

export function startLivingSkyClock({ onPhaseChange } = {}) {
  if (skyIntervalId) clearInterval(skyIntervalId);
  let lastPhase = resolveSkyPhase();
  applyAppearance(getAppearanceSetting()).catch(() => {});

  if (typeof window !== 'undefined') {
    skyIntervalId = window.setInterval(async () => {
      if (getAppearanceSetting() !== 'auto') return;
      const nextPhase = resolveSkyPhase({ mode: 'auto', date: new Date() });
      if (nextPhase !== lastPhase) {
        lastPhase = nextPhase;
        await applyAppearance('auto');
        onPhaseChange?.(nextPhase);
      }
    }, 30000);
  }
  return () => {
    if (skyIntervalId) clearInterval(skyIntervalId);
    skyIntervalId = null;
  };
}

import { Capacitor } from '@capacitor/core';
import { StatusBar, Style } from '@capacitor/status-bar';

const THEME_KEY = 'vaultline_theme_v1';

export function getSavedTheme() {
  try {
    const t = localStorage.getItem(THEME_KEY);
    return t === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

export async function applyTheme(theme = getSavedTheme()) {
  const normalized = theme === 'light' ? 'light' : 'dark';
  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute('data-theme', normalized);
  }
  try {
    localStorage.setItem(THEME_KEY, normalized);
  } catch {
    // ignore
  }
  if (Capacitor.isNativePlatform()) {
    try {
      await StatusBar.setBackgroundColor({ color: normalized === 'light' ? '#F3F6FC' : '#060919' });
      await StatusBar.setStyle({ style: normalized === 'light' ? Style.Light : Style.Dark });
    } catch {
      // ignore
    }
  }
  return normalized;
}

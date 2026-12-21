import { Capacitor } from '@capacitor/core';
import { Haptics, ImpactStyle, NotificationType } from '@capacitor/haptics';
import { StatusBar, Style } from '@capacitor/status-bar';
import { SplashScreen } from '@capacitor/splash-screen';

export async function initNativeChrome() {
  if (!Capacitor.isNativePlatform()) return;
  try {
    await StatusBar.setBackgroundColor({ color: '#0E0D0C' });
    await StatusBar.setStyle({ style: Style.Dark });
  } catch {
    // ignore on unsupported WebViews
  }
}

export async function hideSplashWhenReady() {
  if (!Capacitor.isNativePlatform()) return;
  try {
    await SplashScreen.hide();
  } catch {
    // ignore
  }
}

export async function hapticLight() {
  try {
    if (Capacitor.isNativePlatform()) {
      await Haptics.impact({ style: ImpactStyle.Light });
    } else if (navigator.vibrate) {
      navigator.vibrate(10);
    }
  } catch {
    // ignore
  }
}

export async function hapticSuccess() {
  try {
    if (Capacitor.isNativePlatform()) {
      await Haptics.impact({ style: ImpactStyle.Medium });
    } else if (navigator.vibrate) {
      navigator.vibrate(20);
    }
  } catch {
    // ignore
  }
}

export async function hapticWarning() {
  try {
    if (Capacitor.isNativePlatform()) {
      await Haptics.notification({ type: NotificationType.Warning });
    } else if (navigator.vibrate) {
      navigator.vibrate([20, 40, 20]);
    }
  } catch {
    // ignore
  }
}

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

export async function hapticHeavy() {
  try {
    if (Capacitor.isNativePlatform()) {
      await Haptics.impact({ style: ImpactStyle.Heavy });
    } else if (navigator.vibrate) {
      navigator.vibrate(42);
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
      navigator.vibrate([25, 40, 30]);
    }
  } catch {
    // ignore
  }
}

export async function vibrateMechanicalTick(durationMs = 20) {
  try {
    if (Capacitor.isNativePlatform()) {
      await Haptics.vibrate({ duration: durationMs });
    } else if (typeof navigator !== 'undefined' && navigator.vibrate) {
      navigator.vibrate(durationMs);
    }
  } catch {
    await hapticLight();
  }
}

export async function vibrateMechanicalClunk(durationMs = 40) {
  try {
    if (Capacitor.isNativePlatform()) {
      await Haptics.vibrate({ duration: durationMs });
    } else if (typeof navigator !== 'undefined' && navigator.vibrate) {
      navigator.vibrate(durationMs);
    }
  } catch {
    await hapticSuccess();
  }
}

export async function vibrateMechanicalPattern(pattern = [26, 28, 38, 28, 58]) {
  try {
    if (Capacitor.isNativePlatform()) {
      for (let i = 0; i < pattern.length; i += 1) {
        const ms = pattern[i];
        if (i % 2 === 0) {
          await Haptics.vibrate({ duration: ms });
        }
        await new Promise((r) => setTimeout(r, ms));
      }
    } else if (typeof navigator !== 'undefined' && navigator.vibrate) {
      navigator.vibrate(pattern);
    }
  } catch {
    await hapticSuccess();
  }
}

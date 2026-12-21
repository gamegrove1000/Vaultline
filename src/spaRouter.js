import { Capacitor } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';

const PRIMARY_ROUTES = new Set(['login', 'home', 'photos', 'devices', 'settings']);

export function parseHashRoute(hash = typeof window !== 'undefined' ? window.location.hash : '#/home') {
  const raw = String(hash || '#/home').replace(/^#\/?/, '').trim();
  const [rawRoute, subRoute = ''] = raw.split('/');

  // Primary destinations (Login, Home, Photos, Devices, Settings)
  if (PRIMARY_ROUTES.has(rawRoute)) {
    return { route: rawRoute, subRoute };
  }

  if (rawRoute === 'account') {
    return { route: 'login', subRoute };
  }

  // Repaired family & legacy route aliases
  if (rawRoute === 'storage') {
    return { route: 'settings', subRoute: 'advanced' };
  }
  if (rawRoute === 'family') {
    return {
      route: 'devices',
      subRoute: subRoute === 'join' ? 'family-join' : 'family',
    };
  }
  if (rawRoute === 'laptop') {
    return { route: 'devices', subRoute: 'personal' };
  }
  if (rawRoute === 'keys') {
    return { route: 'settings', subRoute: 'keys' };
  }
  if (rawRoute === 'more') {
    return { route: 'settings', subRoute: subRoute || 'more' };
  }

  return { route: 'home', subRoute: '' };
}

export class SpaRouter {
  constructor({ onRouteChange, onCloseOverlay }) {
    this.onRouteChange = onRouteChange;
    this.onCloseOverlay = onCloseOverlay;
    this.current = parseHashRoute();
    this.scrollMap = new Map();
    this._initialized = false;
  }

  init() {
    if (typeof window === 'undefined' || this._initialized) return;
    this._initialized = true;

    if (!window.location.hash) {
      window.location.replace('#/home');
    }
    window.addEventListener('hashchange', () => this.handleHashChange());

    if (Capacitor.isNativePlatform()) {
      CapApp.addListener('backButton', () => {
        if (this.onCloseOverlay && this.onCloseOverlay()) {
          return;
        }
        if (this.current.subRoute) {
          this.navigate(this.current.route);
          return;
        }
        if (this.current.route !== 'home') {
          this.navigate('home');
          return;
        }
        CapApp.minimizeApp().catch(() => {});
      });
    }

    this.handleHashChange();
  }

  navigate(route, subRoute = '') {
    const targetHash = subRoute ? `#/${route}/${subRoute}` : `#/${route}`;
    if (window.location.hash !== targetHash) {
      window.location.hash = targetHash;
    } else {
      this.handleHashChange();
    }
  }

  handleHashChange() {
    if (this.current?.route) {
      this.scrollMap.set(this.current.route, window.scrollY || 0);
    }
    const next = parseHashRoute(window.location.hash);
    const prev = this.current;
    this.current = next;
    this.onRouteChange(next, prev);

    const savedY = this.scrollMap.get(next.route) || 0;
    requestAnimationFrame(() => window.scrollTo(0, savedY));
  }
}

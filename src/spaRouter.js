import { Capacitor } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';

const VALID_ROUTES = new Set(['home', 'photos', 'laptop', 'keys', 'more']);

export function parseHashRoute(hash = typeof window !== 'undefined' ? window.location.hash : '#/home') {
  const raw = String(hash || '#/home').replace(/^#\/?/, '').trim();
  const [route, subRoute] = raw.split('/');
  if (VALID_ROUTES.has(route)) {
    return { route, subRoute: subRoute || '' };
  }
  return { route: 'home', subRoute: '' };
}

export class SpaRouter {
  constructor({ onRouteChange, onCloseOverlay }) {
    this.onRouteChange = onRouteChange;
    this.onCloseOverlay = onCloseOverlay;
    this.current = parseHashRoute();
    this.scrollMap = new Map();
  }

  init() {
    if (typeof window === 'undefined') return;
    if (!window.location.hash) {
      window.location.replace('#/home');
    }
    window.addEventListener('hashchange', () => this.handleHashChange());

    if (Capacitor.isNativePlatform()) {
      CapApp.addListener('backButton', () => {
        if (this.onCloseOverlay && this.onCloseOverlay()) {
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
    // Save scroll position of outgoing route
    if (this.current?.route) {
      this.scrollMap.set(this.current.route, window.scrollY || 0);
    }
    const next = parseHashRoute(window.location.hash);
    const prev = this.current;
    this.current = next;
    this.onRouteChange(next, prev);

    // Restore scroll position of incoming route
    const savedY = this.scrollMap.get(next.route) || 0;
    requestAnimationFrame(() => window.scrollTo(0, savedY));
  }
}

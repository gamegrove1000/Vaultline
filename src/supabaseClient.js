import { createClient } from '@supabase/supabase-js';
import { Capacitor } from '@capacitor/core';

export const AUTH_STORAGE_KEY = 'subern_auth_session_v1';
const AUTH_EVENT_LOG_KEY = 'subern_auth_event_log_v1';
const MAX_AUTH_LOG_ENTRIES = 50;

const supabaseUrl =
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_SUPABASE_URL) ||
  (typeof process !== 'undefined' && process.env?.VITE_SUPABASE_URL) ||
  '';
const supabaseAnonKey =
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_SUPABASE_ANON_KEY) ||
  (typeof process !== 'undefined' && process.env?.VITE_SUPABASE_ANON_KEY) ||
  '';

/**
 * Single Supabase client for the entire app with fixed storageKey,
 * persistent sessions, and automatic token refresh.
 */
export const supabase =
  supabaseUrl && supabaseAnonKey
    ? createClient(supabaseUrl, supabaseAnonKey, {
        auth: {
          storageKey: AUTH_STORAGE_KEY,
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: true,
        },
      })
    : null;

/**
 * Scrub any tokens, JWTs, or email addresses before storing an auth event log entry.
 */
export function scrubAuthLogText(text) {
  return String(text || '')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]')
    .replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g, '[token]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [token]')
    .replace(/(?:refresh_token|access_token|token|secret|password)\s*[:=]\s*\S+/gi, '[redacted]')
    .slice(0, 180);
}

const inMemoryAuthLog = [];

export function logAuthEvent(event, detail = '') {
  const entry = {
    time: new Date().toISOString(),
    event: scrubAuthLogText(event),
    detail: scrubAuthLogText(detail),
  };
  inMemoryAuthLog.push(entry);
  if (inMemoryAuthLog.length > MAX_AUTH_LOG_ENTRIES) inMemoryAuthLog.shift();
  try {
    if (typeof localStorage !== 'undefined') {
      const existing = JSON.parse(localStorage.getItem(AUTH_EVENT_LOG_KEY) || '[]');
      const next = Array.isArray(existing) ? existing : [];
      next.push(entry);
      while (next.length > MAX_AUTH_LOG_ENTRIES) next.shift();
      localStorage.setItem(AUTH_EVENT_LOG_KEY, JSON.stringify(next));
    }
  } catch {
    // ignore storage quota errors
  }
  return entry;
}

export function getAuthEventLog() {
  try {
    if (typeof localStorage !== 'undefined') {
      const parsed = JSON.parse(localStorage.getItem(AUTH_EVENT_LOG_KEY) || '[]');
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch {
    // fall back to in-memory log
  }
  return [...inMemoryAuthLog];
}

export function clearAuthEventLog() {
  inMemoryAuthLog.length = 0;
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(AUTH_EVENT_LOG_KEY);
  } catch {
    // ignore
  }
}

export function formatAuthEventLog() {
  const entries = getAuthEventLog();
  if (!entries.length) return 'No auth events recorded yet.';
  return entries
    .slice(-15)
    .map((e) => `${e.time.slice(11, 19)} · ${e.event}${e.detail ? ` (${e.detail})` : ''}`)
    .join('\n');
}

/**
 * Returns true ONLY when the server explicitly says the refresh token is invalid/revoked.
 * Network errors, timeouts, or 5xx errors MUST return false so we never sign out on offline/network glitches.
 */
export function isInvalidRefreshTokenError(err) {
  const msg = String(err?.message || err?.error_description || err || '').toLowerCase();
  const status = Number(err?.status || 0);
  if (status >= 500 || status === 0) {
    if (!/invalid refresh token|refresh token not found|invalid_grant|refresh_token_not_found|token has expired or is invalid/.test(msg)) {
      return false;
    }
  }
  return /invalid refresh token|refresh token not found|invalid_grant|refresh_token_not_found|session_not_found/.test(msg);
}

/**
 * Single Session Lifecycle Manager:
 * - Holds the ONE onAuthStateChange listener for the whole app.
 * - Ensures getSession() completes before any login redirect decision.
 * - Hooks Capacitor resume/pause to startAutoRefresh/stopAutoRefresh + refresh before next request.
 * - Never triggers signOut on network errors.
 */
export function createSessionManager(client = supabase) {
  const listeners = new Set();
  let initialized = false;
  let initialSessionPromise = null;
  let currentSession = null;
  let needsRefreshBeforeNextRequest = false;
  let authSubscription = null;
  let appListenerHandle = null;
  let backgroundedAtMs = null;
  const resumeCallbacks = new Set();

  function notify(event, session) {
    currentSession = session || null;
    for (const fn of listeners) {
      try {
        fn(event, currentSession);
      } catch {
        // isolate subscriber errors
      }
    }
  }

  async function init() {
    if (initialized) return initialSessionPromise;
    initialized = true;

    if (!client?.auth) {
      logAuthEvent('INIT_NO_CLIENT', 'Supabase client not configured');
      initialSessionPromise = Promise.resolve(null);
      return initialSessionPromise;
    }

    // Single onAuthStateChange handler for the whole app
    if (typeof client.auth.onAuthStateChange === 'function') {
      const { data } = client.auth.onAuthStateChange((event, session) => {
        logAuthEvent(`AUTH_${event}`, session ? 'session active' : 'no session');
        notify(event, session);
      });
      authSubscription = data?.subscription || null;
    }

    initialSessionPromise = (async () => {
      try {
        const { data, error } = await client.auth.getSession();
        if (error) {
          if (isInvalidRefreshTokenError(error)) {
            logAuthEvent('SESSION_INVALID_REFRESH', 'Server rejected refresh token');
            await client.auth.signOut({ scope: 'local' }).catch(() => {});
            currentSession = null;
            notify('SIGNED_OUT', null);
            return null;
          }
          // Network or transient error: do NOT sign out!
          logAuthEvent('SESSION_INIT_NETWORK_WARN', error.message || 'transient error');
          return currentSession;
        }
        currentSession = data?.session || null;
        logAuthEvent('SESSION_INIT_OK', currentSession ? 'restored' : 'signed_out');
        notify('INITIAL_SESSION', currentSession);
        return currentSession;
      } catch (err) {
        // Never sign out on offline/network exception
        logAuthEvent('SESSION_INIT_OFFLINE', err?.message || 'offline');
        return currentSession;
      }
    })();

    // Capacitor app pause/resume lifecycle
    if (Capacitor.isNativePlatform()) {
      try {
        const { App } = await import('@capacitor/app');
        appListenerHandle = await App.addListener('appStateChange', ({ isActive }) => {
          handleAppVisibilityChange(isActive);
        });
      } catch {
        // ignore if plugin unavailable
      }
    } else if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        handleAppVisibilityChange(!document.hidden);
      });
    }

    return initialSessionPromise;
  }

  function handleAppVisibilityChange(isActive) {
    if (!isActive) {
      backgroundedAtMs = Date.now();
      needsRefreshBeforeNextRequest = true;
      if (typeof client?.auth?.stopAutoRefresh === 'function') {
        client.auth.stopAutoRefresh();
      }
      logAuthEvent('APP_PAUSED', 'autoRefresh stopped');
    } else {
      const awayMs = backgroundedAtMs ? Math.max(0, Date.now() - backgroundedAtMs) : 0;
      backgroundedAtMs = null;
      needsRefreshBeforeNextRequest = true;
      if (typeof client?.auth?.startAutoRefresh === 'function') {
        client.auth.startAutoRefresh();
      }
      logAuthEvent('APP_RESUMED', `away ${Math.round(awayMs / 1000)}s`);
      for (const cb of resumeCallbacks) {
        try {
          cb({ awayMs });
        } catch {
          // ignore
        }
      }
    }
  }

  /**
   * Call before authenticated API requests after app resume so an expired access token
   * is refreshed cleanly. Never signs out on network error.
   */
  async function ensureFreshSession() {
    await waitForInitialSession();
    if (!client?.auth) return currentSession;
    if (!needsRefreshBeforeNextRequest && currentSession) return currentSession;

    needsRefreshBeforeNextRequest = false;
    try {
      const { data, error } = await client.auth.refreshSession();
      if (error) {
        if (isInvalidRefreshTokenError(error)) {
          logAuthEvent('REFRESH_REJECTED', 'invalid refresh token');
          await client.auth.signOut({ scope: 'local' }).catch(() => {});
          currentSession = null;
          notify('SIGNED_OUT', null);
          return null;
        }
        // Network error — keep existing session, do NOT sign out
        logAuthEvent('REFRESH_NETWORK_RETRY_LATER', error.message || 'network');
        needsRefreshBeforeNextRequest = true;
        return currentSession;
      }
      if (data?.session) {
        currentSession = data.session;
        logAuthEvent('SESSION_REFRESHED', 'ok');
      }
      return currentSession;
    } catch (err) {
      logAuthEvent('REFRESH_OFFLINE', err?.message || 'offline');
      needsRefreshBeforeNextRequest = true;
      return currentSession;
    }
  }

  async function waitForInitialSession() {
    if (!initialized) await init();
    else await initialSessionPromise;
    return currentSession;
  }

  function subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function onAppResume(fn) {
    resumeCallbacks.add(fn);
    return () => resumeCallbacks.delete(fn);
  }

  async function explicitSignOut() {
    logAuthEvent('EXPLICIT_SIGN_OUT', 'user requested');
    currentSession = null;
    if (client?.auth?.signOut) {
      await client.auth.signOut().catch(() => {});
    }
    notify('SIGNED_OUT', null);
  }

  function destroy() {
    authSubscription?.unsubscribe?.();
    appListenerHandle?.remove?.();
    listeners.clear();
    resumeCallbacks.clear();
  }

  return {
    init,
    waitForInitialSession,
    ensureFreshSession,
    subscribe,
    onAppResume,
    explicitSignOut,
    handleAppVisibilityChange,
    getSession: () => currentSession,
    getNeedsResumeRefresh: () => needsRefreshBeforeNextRequest,
    destroy,
  };
}

export const sessionManager = createSessionManager(supabase);

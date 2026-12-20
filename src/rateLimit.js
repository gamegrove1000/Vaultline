/**
 * Sliding-window rate limiter and lockout for login, signup, pairing, and recovery.
 */
export class RateLimiter {
  constructor({ maxAttempts = 5, windowMs = 15 * 60 * 1000, lockoutMs = 15 * 60 * 1000 } = {}) {
    this.maxAttempts = maxAttempts;
    this.windowMs = windowMs;
    this.lockoutMs = lockoutMs;
    this.records = new Map();
  }

  checkAllowed(key, nowMs = Date.now()) {
    const rec = this.records.get(key);
    if (!rec) return { allowed: true, retryAfterMs: 0 };
    if (rec.lockedUntil && nowMs < rec.lockedUntil) {
      return { allowed: false, retryAfterMs: rec.lockedUntil - nowMs };
    }
    return { allowed: true, retryAfterMs: 0 };
  }

  recordFailure(key, nowMs = Date.now()) {
    const rec = this.records.get(key) || { attempts: [], lockedUntil: 0 };
    rec.attempts = rec.attempts.filter((t) => nowMs - t <= this.windowMs);
    rec.attempts.push(nowMs);
    if (rec.attempts.length >= this.maxAttempts) {
      rec.lockedUntil = nowMs + this.lockoutMs;
    }
    this.records.set(key, rec);
    return rec;
  }

  recordSuccess(key) {
    this.records.delete(key);
  }
}

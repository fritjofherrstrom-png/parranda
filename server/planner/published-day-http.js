"use strict";

const { createConcurrencyGate, createFixedWindowLimiter, clientKey, guardSettings } = require('../lib/public-access-guard');

// One visitor's new shares per day. Far above a person's use, and far below
// what would fill the space for shared days alone.
const SHARES_PER_VISITOR = 20;
const SHARE_WINDOW_MS = 24 * 60 * 60 * 1000;

// GET reads an already admitted server-owned record. POST keeps that same
// record for the full share lifetime. Neither accepts a publication body,
// acquires sources or calls the planner.
function createPublishedDayHandler(store, { env = process.env, now = () => Date.now() } = {}) {
  const gate = createConcurrencyGate({ max: 4 });
  // Disk reads have a separate cheap budget; they never consume or enlarge the
  // upstream acquisition allowance. Reuse the operator's trusted client identity.
  const limiter = createFixedWindowLimiter({ windowMs: 60000, max: 120, now });
  const shares = createFixedWindowLimiter({ windowMs: SHARE_WINDOW_MS, max: SHARES_PER_VISITOR, now });
  const settings = guardSettings(env);
  return async (request, response) => {
    response.set({
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex, nofollow, noarchive',
    });
    const keep = request.method === 'POST' && typeof store.keep === 'function';
    if (!keep && request.method !== 'GET' && request.method !== 'HEAD') {
      return response.set('Allow', typeof store.keep === 'function' ? 'GET, HEAD, POST' : 'GET, HEAD').status(405).json({ error: 'day_snapshot_read_only' });
    }
    if (request.originalUrl.includes('?') || request.body !== undefined
      || Number(request.headers['content-length'] || 0) > 0 || request.headers['transfer-encoding'] !== undefined) {
      return response.status(400).json({ error: 'invalid_day_snapshot_request' });
    }
    const client = clientKey(request, { mode: settings.identityMode, trustedHops: settings.trustedHops });
    const limit = limiter.check(client);
    if (!limit.allowed) {
      return response.set('Retry-After', String(limit.retryAfterSec)).status(429)
        .json({ error: 'day_snapshot_rate_limited', retry_after_seconds: limit.retryAfterSec });
    }
    if (!gate.tryAcquire()) {
      return response.set('Retry-After', '1').status(429).json({ error: 'day_snapshot_busy', retry_after_seconds: 1 });
    }
    try {
      const ref = request.path.slice(1);
      let share = null;
      const result = keep
        ? await store.keep(ref, { admit: () => (share = shares.check(client)).allowed })
        : await store.read(ref);
      if (result.status === 429 && share) response.set('Retry-After', String(share.retryAfterSec));
      response.status(result.status).json(result.body);
    } catch {
      response.status(404).json({ error: 'day_snapshot_unavailable' });
    } finally {
      // A closed client does not mean an outstanding filesystem read settled.
      gate.release();
    }
  };
}

module.exports = { createPublishedDayHandler, SHARES_PER_VISITOR };

"use strict";

const { createPublishedDayStore } = require("./published-day-store");

const DAY_MS = 24 * 60 * 60 * 1000;
// A visitor often plans in the morning and shares in the afternoon.
const FINISHED_TTL_MS = DAY_MS;

/**
 * Every finished day gets a link that works at once, but only a shared day is
 * kept. Finished days live for a day in their own bounded space, where the
 * oldest makes room for the newest: days nobody shares can never use up the
 * space for links people have sent. keep(ref) copies one, unchanged and under
 * the same ref, to the space for shared days: seven days from the first Share,
 * never renewed. Records there are never evicted.
 *
 * @param {object} options
 * @param {string} options.directory Existing cache root (published-day-store.js).
 * @param {function(): number} [options.clock]
 * @param {object} [options.finished] Bounds for finished days.
 * @param {object} [options.shared] Bounds for shared days.
 */
function createSharedDayStore({ directory, clock, finished = {}, shared = {} } = {}) {
  const recent = createPublishedDayStore({ ttlMs: FINISHED_TTL_MS, ...finished, directory, clock,
    namespace: "finished-days-v1", evictOldest: true });
  const kept = createPublishedDayStore({ ...shared, directory, clock });
  const answer = ({ ref, created_at, expires_at }) => ({ status: 200, body: { version: 1, state: "ready", ref, created_at, expires_at } });
  return {
    put: publication => recent.put(publication),
    async read(ref) {
      const found = await kept.read(ref);
      return found.status === 404 ? recent.read(ref) : found;
    },
    /** `admit` is asked only when a new record would be kept. */
    async keep(ref, { admit = () => true } = {}) {
      const existing = await kept.read(ref);
      if (existing.status === 200) return answer(existing.body);
      if (existing.status !== 404) return existing;
      const found = await recent.read(ref);
      if (found.status !== 200) return found;
      if (!admit()) return { status: 429, body: { error: "day_share_rate_limited" } };
      const saved = await kept.adopt(found.body);
      return saved.state === "ready" ? answer(saved.snapshot) : { status: 503, body: { error: "day_share_unavailable" } };
    },
  };
}

module.exports = { createSharedDayStore, FINISHED_TTL_MS };

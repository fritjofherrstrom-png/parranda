'use strict';

/**
 * Optional server-only resolver seam; callable consumers still receive arrays.
 * @typedef {{status: 'ok'|'unavailable', candidates: object[]}} PlaceResolution
 * `ok` includes healthy absence, not necessarily a usable anchor. Failure is
 * request-local (never a mutable lastError). Candidate trust is validated by
 * the existing intake, not upgraded by this transport status.
 */
function fromProviderResult(result) {
  return {status: result?.ok === true ? 'ok' : 'unavailable',
    candidates: Array.isArray(result?.candidates) ? result.candidates : []};
}

/** @returns {Promise<PlaceResolution>} */
async function resolveWithStatus(resolver, query, context) {
  try {
    if (typeof resolver.resolveWithStatus === 'function') {
      const result = await resolver.resolveWithStatus(query, context);
      if (!['ok', 'unavailable'].includes(result?.status) || !Array.isArray(result.candidates)) {
        return {status:'unavailable', candidates:[]};
      }
      return result;
    }
    const value = await resolver(query, context);
    // Legacy trusted seams also permit one candidate or null for a miss.
    return {status:'ok', candidates:Array.isArray(value) ? value : value && typeof value === 'object' ? [value] : []};
  } catch (_) {
    return {status:'unavailable', candidates:[]};
  }
}
module.exports = {fromProviderResult, resolveWithStatus};

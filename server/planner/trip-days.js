'use strict';

/**
 * The trip a day belongs to, as the request may state it.
 *
 *   trip_days: [{ date, day_window?: { start, end }, sight_ids?: string[] }]
 *
 * The days still to be built, this one among them. Days already built are
 * described by their own stops (visited_candidate_ids). One request still
 * builds one day. The first answer returns the share of known sights per day
 * (`trip_plan`); the page sends it back, so later days agree with the first.
 */
const { normalizeDayWindow, clockMinutes } = require('../../shared/day-window.mjs');
const { parseExcludedCandidateIds } = require('./excluded-candidates');
const { isRealIsoDate } = require('./requested-dates');

const MAX_TRIP_DAYS = 8;
const MAX_SIGHTS_PER_DAY = 3;
const FIELDS = new Set(['date', 'day_window', 'sight_ids']);

/** Null for anything malformed: a trip is refused openly, never half understood. */
function parseTripDays(value, date) {
  if (!Array.isArray(value) || !value.length || value.length > MAX_TRIP_DAYS) return null;
  const days = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || Object.keys(entry).some(key => !FIELDS.has(key))) return null;
    if (!isRealIsoDate(entry.date) || (days.length && entry.date <= days.at(-1).date)) return null;
    const window = entry.day_window == null ? null : normalizeDayWindow(entry.day_window);
    if (entry.day_window != null && !window) return null;
    const ids = entry.sight_ids;
    if (ids !== undefined && (!Array.isArray(ids) || ids.length > MAX_SIGHTS_PER_DAY || parseExcludedCandidateIds(ids).length !== ids.length)) return null;
    days.push({
      date: entry.date,
      ...(window?.start ? { startMinute: clockMinutes(window.start) } : {}),
      ...(window?.end ? { endMinute: clockMinutes(window.end) } : {}),
      ...(ids ? { sight_ids: parseExcludedCandidateIds(ids) } : {}),
    });
  }
  return days.some(day => day.date === date) ? days : null;
}

/** The place's own date and minute, or null when its timezone is unknown. */
function localNow(instant, timezone) {
  const at = new Date(instant);
  if (!timezone || !Number.isFinite(at.getTime())) return null;
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: timezone, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(at).map(part => [part.type, part.value]));
    return { date: `${parts.year}-${parts.month}-${parts.day}`, minute: Number(parts.hour) * 60 + Number(parts.minute) };
  } catch { return null; }
}

/** A day that has begun has only what is left of it. */
function fromNow(days, now) {
  return days.map(day => now && day.date === now.date ? { ...day, startMinute: Math.max(day.startMinute ?? 0, now.minute) } : day);
}

const isPlanned = days => days.some(day => day.sight_ids !== undefined);
const planOf = days => days.map(day => ({ date: day.date, sight_ids: day.sight_ids || [] }));

module.exports = { MAX_TRIP_DAYS, fromNow, isPlanned, localNow, parseTripDays, planOf };

/**
 * More than one day in a place. Every saved day stands alone; together the
 * ones around the same place, close in time, are a trip. Read from the days
 * saved on this device and nowhere else.
 */
import { savedEntryAnchorKey } from "./anywhere-storage.mjs";
import { encodeShareParams, shareablePlace } from "./anywhere-share.mjs";
import { MAX_DAYS_AHEAD, offsetOfDate } from "./anywhere-payload.mjs";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY = 86400000;
// Another trip to the same town starts afresh.
const SAME_TRIP_DAYS = 21;

const stopsOf = (entry) => (entry?.safeResponse?.days?.[0]?.primary_route?.main_stops || [])
  .filter((stop) => stop && stop.is_live_event !== true && typeof stop.id === "string" && stop.id);

/** The other saved days of this trip, in order. */
export function otherDaysHere(savedDays, { anchorKey, dateIso } = {}) {
  if (!anchorKey || !DATE.test(String(dateIso || ""))) return [];
  const byDate = new Map();
  for (const entry of Array.isArray(savedDays) ? savedDays : []) {
    if (!DATE.test(String(entry?.dateIso || "")) || entry.dateIso === dateIso || savedEntryAnchorKey(entry) !== anchorKey) continue;
    if (Math.abs(Date.parse(entry.dateIso) - Date.parse(dateIso)) > SAME_TRIP_DAYS * DAY) continue;
    // Newest first in the store: the last version of a date is the plan for it.
    if (!byDate.has(entry.dateIso) && stopsOf(entry).length) byDate.set(entry.dateIso, entry);
  }
  return [...byDate.values()].sort((a, b) => a.dateIso.localeCompare(b.dateIso));
}

export const plannedPlaceIds = (days) => [...new Set(days.flatMap((entry) => stopsOf(entry).map((stop) => stop.id)))];

/** Saved days as the reader thinks of them: a place, with its days in order. */
export function savedDaysByPlace(savedDays) {
  const groups = new Map();
  for (const entry of Array.isArray(savedDays) ? savedDays : []) {
    const key = savedEntryAnchorKey(entry) || `entry:${entry?.id}`;
    if (!groups.has(key)) groups.set(key, { key, label: entry.label, days: [] });
    groups.get(key).days.push(entry);
  }
  return [...groups.values()].map((group) => ({ ...group, days: group.days.sort((a, b) => String(a.dateIso || "").localeCompare(String(b.dateIso || ""))) }));
}

/**
 * The link that plans the next free date around the same place with the same
 * picks (the hours were that day's own), or null for a day around a position (which is never stored).
 */
export function nextDayHref(entry, savedDays, lang = "en", now = new Date()) {
  const inputs = entry?.inputs;
  const place = inputs?.mode === "near_me" ? null : shareablePlace(inputs);
  if (!place || !DATE.test(String(entry?.dateIso || ""))) return null;
  const key = savedEntryAnchorKey(entry);
  const taken = new Set([entry.dateIso, ...(savedDays || []).filter((day) => key && savedEntryAnchorKey(day) === key).map((day) => day.dateIso)]);
  let at = Date.parse(entry.dateIso);
  let offset;
  do {
    at += DAY;
    offset = offsetOfDate(new Date(at).toISOString().slice(0, 10), now);
  } while (offset !== null && (offset < 1 || taken.has(new Date(at).toISOString().slice(0, 10))) && offset <= MAX_DAYS_AHEAD);
  if (offset === null || offset > MAX_DAYS_AHEAD) return null;
  return `/anywhere?${encodeShareParams({ place, placeRef: inputs.placeRef, preferences: inputs.selected, preferencePriority: inputs.preferencePriority,
    dayOffset: offset, dateIso: new Date(at).toISOString().slice(0, 10), walkKey: inputs.walkKey, lang })}`;
}

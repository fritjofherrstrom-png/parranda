/**
 * Several days planned as one trip, on this device.
 *
 * The days themselves are ordinary saved days (anywhere-storage), so opening,
 * restoring and avoiding repeats work as for any other. A trip only points at
 * them, and says what is still to be built. It never holds a position.
 *
 * Every write reads the store again first: a background day, another tab and
 * the reader's own change may all have written since the page last looked.
 */
import { SAVED_CAP, SAVED_KEY, isEditedEmptyEntry, isComposedEntry } from "./anywhere-storage.mjs";
import { MAX_TRIP_DAYS, offsetOfDate } from "./anywhere-payload.mjs";
import { validPlaceRef } from "./anywhere-share.mjs";
import { normalizeDayWindow } from "../../../shared/day-window.mjs";
import { normalizePreferencePriority } from "../../../shared/planner-intent.mjs";

export const TRIPS_KEY = "parranda:anywhere:trips";
export const TRIP_CAP = 3;

const read = (storage, key) => {
  try { const list = JSON.parse(storage.getItem(key) || "null"); return Array.isArray(list) ? list : []; } catch { return []; }
};
const write = (storage, key, value) => {
  try { storage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
};

/** The hours of each day: arrival counts on the first, departure on the last. */
export const tripDayWindow = (dates, dateIso, { start = null, end = null } = {}) =>
  normalizeDayWindow({ start: dateIso === dates[0] ? start : null, end: dateIso === dates.at(-1) ? end : null });

export function newTrip({ key, place, placeRef = null, placeLabel = null, ask, dates, start = null, end = null }) {
  return {
    version: 1, id: key, place, placeRef, placeLabel, ask: askOf(ask),
    days: dates.map((dateIso) => ({ dateIso, dayWindow: tripDayWindow(dates, dateIso, { start, end }), entryId: null })),
  };
}

const askOf = ({ selected = [], preferencePriority = [], walkKey = "balanced" } = {}) =>
  ({ selected: [...selected], preferencePriority: normalizePreferencePriority(preferencePriority, selected), walkKey });

/** Whether a day was asked for with the trip's own choices. */
export const sameAsk = (a, b) => JSON.stringify(askOf(a)) === JSON.stringify(askOf(b));

const validTrip = (trip) => trip?.version === 1 && typeof trip.id === "string" && trip.id && typeof trip.place === "string" &&
  (trip.placeRef == null || validPlaceRef(trip.placeRef)) && Array.isArray(trip.ask?.selected) && Array.isArray(trip.days) &&
  trip.days.length > 1 && trip.days.length <= MAX_TRIP_DAYS && trip.days.every((day) => /^\d{4}-\d{2}-\d{2}$/.test(day?.dateIso || ""));

export const readTrips = (storage) => read(storage, TRIPS_KEY).filter(validTrip);
export const readTrip = (storage, id) => readTrips(storage).find((trip) => trip.id === id) ?? null;
export const readSavedDays = (storage) => read(storage, SAVED_KEY);

/** The trip a stored day belongs to. */
export const tripOfEntry = (trips, entryId) => (entryId && trips.find((trip) => trip.days.some((day) => day.entryId === entryId))) || null;

/** The stored day of each date of the trip, or null. */
export const tripEntries = (trip, savedDays) => trip.days.map((day) => savedDays.find((entry) => entry?.id === day.entryId) ?? null);

const pointed = (trips) => new Set(trips.flatMap((trip) => trip.days.map((day) => day.entryId)).filter(Boolean));

/** Loose days are kept twelve at a time; the days of a trip push none of them out. */
export function capSaved(list, trips) {
  const held = pointed(trips);
  let loose = 0;
  return list.filter((entry) => entry && (held.has(entry.id) || ++loose <= SAVED_CAP));
}

/** "saved", "full" (there are three trips already) or "failed". */
export function addTrip(storage, trip) {
  const trips = readTrips(storage);
  if (trips.some((other) => other.id === trip.id)) return "saved";
  if (trips.length >= TRIP_CAP) return "full";
  return write(storage, TRIPS_KEY, [trip, ...trips]) ? "saved" : "failed";
}

export function updateTrip(storage, id, change) {
  const trips = readTrips(storage);
  if (!trips.some((trip) => trip.id === id)) return false;
  return write(storage, TRIPS_KEY, trips.map((trip) => trip.id === id ? change(trip) : trip));
}

const changeDay = (trip, dateIso, change) => ({ ...trip, days: trip.days.map((day) => day.dateIso === dateIso ? change(day) : day) });

/** Why a day could not be built, or why it waits to be built again. */
export const markTripDay = (storage, id, dateIso, marks) =>
  updateTrip(storage, id, (trip) => changeDay(trip, dateIso, (day) => ({ ...day, ...marks })));

/**
 * Put a finished day in the trip. The day first, then what points at it: if the
 * device runs out of room in between, the trip still names the day it had.
 */
export function putTripDay(storage, id, entry) {
  const trips = readTrips(storage);
  const trip = trips.find((candidate) => candidate.id === id);
  const slot = trip?.days.find((day) => day.dateIso === entry?.dateIso);
  if (!slot || !(isComposedEntry(entry) || isEditedEmptyEntry(entry))) return false;
  const saved = readSavedDays(storage);
  const known = saved.some((other) => other?.id === entry.id);
  // In its old place in the list, or first when new.
  const placed = known ? saved.map((other) => other?.id === entry.id ? entry : other) : [entry, ...saved];
  const nextTrips = trips.map((candidate) => candidate.id !== id ? candidate : {
    ...changeDay(candidate, entry.dateIso, ({ miss, again, ...day }) => ({ ...day, entryId: entry.id, dayWindow: normalizeDayWindow(entry.inputs?.dayWindow) })),
    placeLabel: candidate.placeLabel ?? entry.inputs?.placeLabel ?? null, placeRef: candidate.placeRef ?? validPlaceRef(entry.inputs?.placeRef),
  });
  const held = pointed(nextTrips);
  // Choices are part of a day's identity: a changed day is a new one, and the one it replaced goes.
  const kept = placed.filter((other) => other && (other.id !== slot.entryId || held.has(other.id)));
  if (!write(storage, SAVED_KEY, capSaved(kept, nextTrips))) return false;
  if (write(storage, TRIPS_KEY, nextTrips)) return true;
  write(storage, SAVED_KEY, saved);
  return false;
}

/** The sights the server gave each day still to be built. */
export const putTripPlan = (storage, id, plan) => Array.isArray(plan?.days) && updateTrip(storage, id, (trip) => ({
  ...trip,
  days: trip.days.map((day) => {
    const own = plan.days.find((planned) => planned?.date === day.dateIso);
    return own && Array.isArray(own.sight_ids) ? { ...day, sightIds: own.sight_ids.filter((sight) => typeof sight === "string") } : day;
  }),
}));

/** The trip and its days. */
export function removeTrip(storage, id) {
  const trips = readTrips(storage);
  const trip = trips.find((candidate) => candidate.id === id);
  if (!trip) return true;
  const rest = trips.filter((candidate) => candidate !== trip);
  const own = pointed([trip]), others = pointed(rest);
  const saved = readSavedDays(storage);
  if (!write(storage, SAVED_KEY, saved.filter((entry) => entry && (!own.has(entry.id) || others.has(entry.id))))) return false;
  if (write(storage, TRIPS_KEY, rest)) return true;
  write(storage, SAVED_KEY, saved);
  return false;
}

/** A day taken out of the saved list is no longer a day of any trip either. */
export const forgetTripEntry = (storage, entryId) => write(storage, TRIPS_KEY, readTrips(storage).map((trip) => ({
  ...trip, days: trip.days.map((day) => day.entryId === entryId ? { ...day, entryId: null, miss: "removed" } : day),
})));

const comes = (day, now) => (offsetOfDate(day.dateIso, now) ?? -1) >= 0;

/** The days left to build, in order: neither past, nor built, nor given up on. */
export const daysToBuild = (trip, now = new Date()) => trip.days.filter((day) => comes(day, now) && (!day.entryId || day.again) && !day.miss);

/** What a request for one of the trip's days says about the days still to be built, that one among them. */
export function tripDaysField(trip, dateIso, now = new Date()) {
  const left = trip.days.filter((day) => comes(day, now) && (day.dateIso === dateIso || ((!day.entryId || day.again) && !day.miss)));
  // Asked for one day alone, only the sights it already has say anything.
  if (left.length === 1 && !left[0].sightIds?.length) return null;
  // Shared out once: the day being built says when that is.
  const planned = left.find((day) => day.dateIso === dateIso)?.sightIds !== undefined;
  return left.map((day) => ({ date: day.dateIso, ...(day.dayWindow ? { day_window: day.dayWindow } : {}), ...(planned ? { sight_ids: day.sightIds ?? [] } : {}) }));
}

/** Give up nothing: the days that could not be built are tried again. */
export const retryTrip = (storage, id) => updateTrip(storage, id, (trip) => ({ ...trip, days: trip.days.map(({ miss, ...day }) => day) }));

/** The reader's own marks on a day: kept or removed places, or an edited stop. */
export const hasOwnChoices = (entry) => Boolean(entry && (entry.inputs?.dayEdit || Object.keys(entry.commitments?.entries ?? {}).length));

/** Which other days take over this day's choices, and which are the reader's own work and stay. */
export function daysToChange(trip, savedDays, entry, now = new Date()) {
  const rows = trip.days.map((day, index) => ({ day, entry: tripEntries(trip, savedDays)[index] }))
    .filter((row) => row.day.dateIso !== entry.dateIso && comes(row.day, now) && !(row.entry && sameAsk(row.entry.inputs, entry.inputs)));
  return { change: rows.filter((row) => !hasOwnChoices(row.entry)).map((row) => row.day.dateIso), keep: rows.filter((row) => hasOwnChoices(row.entry)).map((row) => row.day.dateIso) };
}

/** The same choices for the other days: they are built again, and stay as they are until then. */
export const askAgain = (storage, id, ask, dates) => updateTrip(storage, id, (trip) => ({
  ...trip, ask: askOf(ask),
  days: trip.days.map((day) => {
    if (!dates.includes(day.dateIso)) return day;
    const { sightIds, miss, ...rest } = day;
    return { ...rest, ...(day.entryId ? { again: true } : {}) };
  }),
}));

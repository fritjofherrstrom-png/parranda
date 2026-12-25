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
import { SAVED_CAP, SAVED_KEY, isEditedEmptyEntry, isComposedEntry, savedEntryAnchorKey } from "./anywhere-storage.mjs";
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

const sameJson = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const lower = (text) => String(text || "").trim().toLowerCase();
/** Two towns can share a typed name: the place found for each decides where it is known. */
function sameTown(trip, entry) {
  const own = validPlaceRef(entry.inputs?.placeRef);
  if (trip.placeRef && trip.placeRef === own) return true;
  const sameAnchor = savedEntryAnchorKey(entry) === savedEntryAnchorKey({ inputs: { mode: "typed", place: trip.place, placeLabel: trip.placeLabel } });
  if (trip.placeLabel && entry.inputs?.placeLabel) return sameAnchor;
  return !(trip.placeRef && own) && (sameAnchor || lower(entry.place) === lower(trip.place));
}

/** Was this stored day the reader's before any trip pointed at it? */
const isOwn = (trips, entryId) => {
  const slots = trips.flatMap((trip) => trip.days).filter((day) => day.entryId === entryId);
  return !slots.length || slots.some((day) => day.own);
};
const slotOf = ({ dateIso, dayWindow, sightIds }, entryId, own) => ({ dateIso, dayWindow, ...(sightIds ? { sightIds } : {}), entryId, ...(own ? { own: true } : {}) });

/**
 * A day already planned here, for the same date, hours and choices, is the
 * trip's day of that date. The reader's own stays theirs: it goes back to the
 * saved days when the trip is removed. A day of another trip is shared.
 */
export function adoptSavedDays(storage, id) {
  const trips = readTrips(storage), saved = readSavedDays(storage);
  const trip = trips.find((candidate) => candidate.id === id);
  if (!trip) return false;
  let next = trip;
  for (const [index, day] of trip.days.entries()) {
    const found = day.entryId ? null : saved.find((entry) => entry?.dateIso === day.dateIso && isComposedEntry(entry) && entry.inputs?.mode !== "near_me" &&
      sameTown(next, entry) && sameAsk(entry.inputs, trip.ask) && sameJson(normalizeDayWindow(entry.inputs?.dayWindow), day.dayWindow));
    // Its place is the trip's from here on, for the days still to be built.
    if (found) next = { ...placedBy(next, found), days: next.days.map((other, at) => at === index ? slotOf(day, found.id, isOwn(trips, found.id)) : other) };
  }
  return next === trip || write(storage, TRIPS_KEY, trips.map((candidate) => candidate === trip ? next : candidate));
}

const placedBy = (trip, entry) => ({ ...trip, placeLabel: trip.placeLabel ?? entry.inputs?.placeLabel ?? null, placeRef: trip.placeRef ?? validPlaceRef(entry.inputs?.placeRef) });

/** The same trip asked for on a later day: the one here, with its days that have passed. */
export function resumedTrip(storage, asked, now = new Date()) {
  const parts = (id) => { try { const [place, ref, ask, trip] = JSON.parse(id); return { of: [place, ref ?? null, ask, trip.end ?? null], start: trip.start ?? null, first: trip.dates[0] }; } catch { return null; } };
  const wanted = parts(asked.id);
  return wanted && readTrips(storage).find((trip) => {
    const own = parts(trip.id);
    return own && sameJson(own.of, wanted.of) && (own.start === wanted.start || own.first !== wanted.first) &&
      sameJson(trip.days.filter((day) => comes(day, now)).map((day) => day.dateIso), asked.days.map((day) => day.dateIso));
  }) || null;
}

/**
 * Put a finished day in the trip, and say which day now stands there (null when
 * it could not be written). A stored day the trip does not point at is the
 * reader's own or another trip's: it is never written over, and stands instead.
 * The day first, then what points at it: if the device runs out of room in
 * between, the trip still names the day it had.
 */
export function putTripDay(storage, id, entry) {
  const trips = readTrips(storage);
  const trip = trips.find((candidate) => candidate.id === id);
  const slot = trip?.days.find((day) => day.dateIso === entry?.dateIso);
  if (!slot || !(isComposedEntry(entry) || isEditedEmptyEntry(entry))) return null;
  const saved = readSavedDays(storage);
  const known = saved.find((other) => other?.id === entry.id);
  const mine = slot.entryId === entry.id;
  const stands = known && !mine ? known : entry;
  // The day it was, with its Live answer added: what it still waits for stands.
  const sameDay = known && mine && known.savedAt === entry.savedAt && sameJson(known.commitments, entry.commitments);
  const waits = sameDay ? { ...(slot.miss ? { miss: slot.miss } : {}), ...(slot.again ? { again: true } : {}) } : {};
  const own = mine ? slot.own : Boolean(known) && isOwn(trips, entry.id);
  // In its old place in the list, or first when new.
  const placed = known ? saved.map((other) => other?.id === entry.id ? stands : other) : [entry, ...saved];
  const nextTrips = trips.map((candidate) => candidate !== trip ? candidate : placedBy(
    changeDay(candidate, entry.dateIso, (day) => ({ ...slotOf(day, stands.id, own), ...waits, dayWindow: normalizeDayWindow(stands.inputs?.dayWindow) })), stands));
  const held = pointed(nextTrips);
  // Choices are part of a day's identity: a changed day is a new one, and the
  // one it replaced goes, unless the reader had saved it before the trip.
  const kept = placed.filter((other) => other && (other.id !== slot.entryId || slot.own || held.has(other.id)));
  if (!write(storage, SAVED_KEY, capSaved(kept, nextTrips))) return null;
  if (!write(storage, TRIPS_KEY, nextTrips)) { write(storage, SAVED_KEY, saved); return null; }
  // Only now is it known which place this is: other days may be planned there already.
  if (!trip.placeLabel && stands.inputs?.placeLabel) adoptSavedDays(storage, id);
  return stands;
}

/** The sights the server gave each day still to be built. */
export const putTripPlan = (storage, id, plan) => Array.isArray(plan?.days) && updateTrip(storage, id, (trip) => ({
  ...trip,
  days: trip.days.map((day) => {
    const own = plan.days.find((planned) => planned?.date === day.dateIso);
    return own && Array.isArray(own.sight_ids) ? { ...day, sightIds: own.sight_ids.filter((sight) => typeof sight === "string") } : day;
  }),
}));

/** The trip and the days made for it; a day that was the reader's before stays. */
export function removeTrip(storage, id) {
  const trips = readTrips(storage);
  const trip = trips.find((candidate) => candidate.id === id);
  if (!trip) return true;
  const rest = trips.filter((candidate) => candidate !== trip);
  const own = pointed([{ days: trip.days.filter((day) => !day.own) }]), others = pointed(rest);
  const saved = readSavedDays(storage);
  if (!write(storage, SAVED_KEY, capSaved(saved.filter((entry) => entry && (!own.has(entry.id) || others.has(entry.id))), trips))) return false;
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
  const stays = (row) => Boolean(row.day.own) || hasOwnChoices(row.entry);
  return { change: rows.filter((row) => !stays(row)).map((row) => row.day.dateIso), keep: rows.filter(stays).map((row) => row.day.dateIso) };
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

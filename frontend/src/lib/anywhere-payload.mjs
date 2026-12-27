/**
 * Pure payload builder for the any-city planner — mirrors the production
 * anywhere-mode request (script.js planRoutesAnywhere) so the new frontend and
 * the current app speak the SAME API contract:
 *   - freeform `place` + agnostic flags for any-place intake;
 *   - registered-city labels use the same freeform intake and nearby curated supply.
 * Kept as a pure .mjs module so node --test can assert the contract without a DOM.
 */

import { normalizePreferencePriority, normalizeDayEdit } from "../../../shared/planner-intent.mjs";
import { normalizeDayWindow } from "../../../shared/day-window.mjs";
import { normalizeFoodNeeds } from "../../../shared/food-needs.mjs";
import { requestedPlaceRefs } from "../../../shared/requested-places.mjs";

export const ANYWHERE_PREFERENCES = [
  { key: "food", sv: "Mat & dryck", en: "Food & drink" },
  { key: "culture", sv: "Kultur", en: "Culture" },
  { key: "views", sv: "Utsikt", en: "Views" },
  { key: "fika", sv: "Fika", en: "Coffee" },
  { key: "nightlife", sv: "Kvällsliv", en: "Nightlife" },
  { key: "green", sv: "Grönt & promenad", en: "Green & walks" },
  { key: "second_hand", sv: "Second hand", en: "Second hand" },
];

// ISO date (YYYY-MM-DD) offset by N days from a base date — pure + injectable so
// "tomorrow" is unit-testable without a real clock.
// The VIEWER-LOCAL calendar date, never the UTC one: toISOString() would hand a
// viewer ahead of UTC yesterday's date as "Today" until their UTC offset o'clock
// (Kyoto: the whole morning), and that date drives selected-day opening hours
// and the event-weave day alignment.
export function isoDateFromOffset(offsetDays = 0, from = new Date()) {
  const d = new Date(from.getTime());
  d.setDate(d.getDate() + offsetDays);
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${month}-${day}`;
}

const realDate = (iso) => {
  const time = typeof iso === "string" && /^\d{4}-\d{2}-\d{2}$/.test(iso) ? Date.parse(`${iso}T00:00:00Z`) : NaN;
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === iso ? time : null;
};

/** How many days ahead of the viewer's today a date lies (negative when past), or null for no real date. */
export function offsetOfDate(iso, now = new Date()) {
  const date = realDate(iso);
  return date === null ? null : Math.round((date - realDate(isoDateFromOffset(0, now))) / 86400000);
}

/** A day can be planned this far ahead: regular hours still mean something, the calendar's do not. */
export const MAX_DAYS_AHEAD = 365;

/** A trip is at most this many days, the first and the last included. */
export const MAX_TRIP_DAYS = 8;

/** The dates of a trip that are still ahead; empty when fewer than two are. */
export function tripDates(fromIso, toIso, now = new Date()) {
  const from = offsetOfDate(fromIso, now), to = offsetOfDate(toIso, now);
  if (from === null || to === null || to - from >= MAX_TRIP_DAYS || to <= Math.max(0, from) || to > MAX_DAYS_AHEAD) return [];
  return Array.from({ length: to - Math.max(0, from) + 1 }, (_, index) => isoDateFromOffset(Math.max(0, from) + index, now));
}

/**
 * Freeze the local calendar date for one compose intent.
 *
 * Silent cold-cache/live follow-ups may run after midnight. They still answer
 * the original question, so an internal override wins over a newly-read clock.
 */
export function freezeComposeDateIso({ dayOffset = 0, dateIsoOverride = null, now = new Date() } = {}) {
  const override = typeof dateIsoOverride === "string" ? dateIsoOverride.trim() : "";
  return /^\d{4}-\d{2}-\d{2}$/.test(override)
    ? override
    : isoDateFromOffset(dayOffset, now);
}

// Day density, not a walking-distance goal. Distance is measured afterwards.
// Three steps of one scale (calm < balanced < full) and "free", which is not a
// fourth step: the reader leaves the choice to Parranda. Each `note` says what
// the engine does with it — "free" adapts to eligible supply and trusted time.
export const DAY_RHYTHMS = [
  { key: "calm", sv: "Lugn", en: "Relaxed", noteSv: "Färre stopp, mer tid på varje plats.", noteEn: "Fewer stops, more time at each place." },
  { key: "balanced", sv: "Lagom", en: "Balanced", noteSv: "Några stopp med luft emellan.", noteEn: "A few stops with room in between." },
  { key: "full", sv: "Fylld", en: "Full", noteSv: "Så många stopp som dagen rymmer.", noteEn: "As many stops as the day holds." },
  { key: "free", sv: "Parranda väljer", en: "Parranda chooses", noteSv: "Anpassar rytmen efter möjliga stopp och tiden som finns.", noteEn: "Adapts the rhythm to usable stops and the time available." },
];

/**
 * Where a day starts, as every request about it says it: a position on its
 * own, or a place with the identity it was chosen by.
 */
export function anchorFields({ city, place, coords, placeSelection, placeRef, placeBias, placeContextSelection } = {}) {
  if (coords && Number.isFinite(coords.lat) && Number.isFinite(coords.lng)) return { lat: coords.lat, lng: coords.lng };
  return {
    place: place || city, place_query: place || city,
    ...(!coords ? {
      ...(placeSelection ? { place_selection: placeSelection } : {}),
      ...(typeof placeRef === "string" && placeRef ? { place_ref: placeRef } : {}),
      ...(placeBias ? { place_bias: placeBias } : {}),
      ...(placeContextSelection ? { place_context_selection: placeContextSelection } : {}),
    } : {}),
  };
}

export function buildAnywherePayload({
  city,
  place,
  coords,
  placeSelection,
  placeBias,
  placeContextSelection,
  placeRef,
  dates,
  preferences = [],
  preferencePriority,
  dayEdit,
  invalidDayEdit = false,
  dayRhythm = "balanced",
  excludedCandidateIds = [],
  visitedCandidateIds = [],
  pinnedCandidateIds = [],
  liveEventChoices = [],
  standingCandidateIds = [],
  intentMode = null,
  dayWindow = null,
  foodNeeds = [],
} = {}) {
  const autoPoint = { type: "auto", label: "Parranda väljer" };
  // Two exclusive anchor modes, mirroring the engine's intake precedence:
  //  - coords ("near me now"): top-level lat/lng — explicit coords WIN in the
  //    agnostic intake (parseBlitzCoordinates), and no place text is sent;
  //  - place (typed city): freeform text only, never a recognized city key.
  // A legacy city key is text only at this UI boundary. Public citypack
  // selection no longer bypasses any-place intake, preferences or trust gates.
  const anchor = anchorFields({ city, place, coords, placeSelection, placeRef, placeBias, placeContextSelection });
  const rhythm = DAY_RHYTHMS.some(({ key }) => key === dayRhythm) ? dayRhythm : "balanced";
  const priority = normalizePreferencePriority(preferencePriority, preferences);
  const placeRefs = requestedPlaceRefs(pinnedCandidateIds);
  const edit = invalidDayEdit === true ? null : normalizeDayEdit(dayEdit);
  const needs = normalizeFoodNeeds(foodNeeds);
  return {
    ...anchor,
    dates,
    home_base: autoPoint,
    start: autoPoint,
    end: autoPoint,
    day_rhythm: rhythm,
    ...(rhythm === "free" ? {} : { leg_pacing: "balanced" }),
    preferences,
    ...(priority.length ? { preference_priority: priority } : {}),
    ...(dayEdit != null || invalidDayEdit === true ? { day_edit: edit } : {}),
    // What the reader must be able to eat: ranks tables, never an interest.
    ...(needs.length ? { food_needs: needs } : {}),
    // "Parranda chooses": sent only when the reader asked for it, and only
    // without picks of their own (explicit preferences always win). Omitted
    // otherwise, so the default request is unchanged.
    ...(intentMode === "parranda_chooses" && !(Array.isArray(preferences) && preferences.length)
      ? { intent_mode: "parranda_chooses" }
      : {}),
    // The hours the traveller has. Omitted when open, so the default request is unchanged.
    ...(normalizeDayWindow(dayWindow) ? { day_window: normalizeDayWindow(dayWindow) } : {}),
    distance_mode: "no_limit",
    budget_tier: "standard",
    experimental_agnostic_route_output: 1,
    include_external_candidates: 1,
    agnostic_engine_compose: 1,
    // "Not this" — the commitment ledger, v1. Subtractive only: it can remove a
    // place from consideration, never add or vouch for one. Omitted entirely
    // when empty so the default request is unchanged.
    ...(Array.isArray(excludedCandidateIds) && excludedCandidateIds.length
      ? { excluded_candidate_ids: [...excludedCandidateIds] }
      : {}),
    // The places on the reader's other saved days here: they give way when there are others.
    ...(Array.isArray(visitedCandidateIds) && visitedCandidateIds.length
      ? { visited_candidate_ids: [...visitedCandidateIds] }
      : {}),
    // "Keep this one" — selection-only, and omitted entirely when empty so the
    // default request is unchanged.
    ...(Array.isArray(liveEventChoices) && liveEventChoices.length
      ? { live_event_choices: liveEventChoices.map(({ occurrence_id, action }) => ({ occurrence_id, action })) }
      : {}),
    // The rest of the day an event is put into: it stands as far as it can.
    ...(Array.isArray(standingCandidateIds) && standingCandidateIds.length
      ? { standing_candidate_ids: [...standingCandidateIds] }
      : {}),
    ...(Array.isArray(pinnedCandidateIds) && pinnedCandidateIds.length
      ? { pinned_candidate_ids: [...pinnedCandidateIds] }
      : {}),
    // A kept map place the day's own supply may not hold is read again by its
    // identity, so it is still there after a reload, a share or a new choice.
    ...(placeRefs.length ? { requested_place_refs: placeRefs } : {}),
  };
}

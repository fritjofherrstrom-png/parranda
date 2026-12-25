/**
 * Building the days of a trip behind the day on screen.
 *
 * One request at a time, in date order: each day is told the stops of the days
 * before it, and the server has few places in its queue. Nothing here touches
 * the screen, the address or the remembered day; it writes finished days to the
 * trip (trip-store) and says when something changed.
 */
import { buildAnywherePayload } from "./anywhere-payload.mjs";
import { buildSavedEntry, savedEntryAnchorKey, savedEntryId } from "./anywhere-storage.mjs";
import { buildCommitmentSnapshot, readCommitmentSnapshot } from "./commitment-snapshot.mjs";
import { scopeLiveChoices } from "./live-stop-choice.mjs";
import { composeServiceRefusal } from "./compose-service-refusal.mjs";
import { fetchPlannerLifecycle } from "./planner-lifecycle.mjs";
import { LIVE_COMPLETION_QUERY, followLiveCompletion, takeLiveCompletion } from "./live-completion.mjs";
import { anchorKey } from "./recompose-retention.mjs";
import { otherDaysHere, plannedPlaceIds } from "./trip-days.mjs";
import { daysToBuild, markTripDay, putTripDay, putTripPlan, readSavedDays, readTrip, sameAsk, tripDaysField, tripEntries } from "./trip-store.mjs";
import { dayEditWithPlace } from "../../../shared/requested-places.mjs";
import { normalizeDayEdit } from "../../../shared/planner-intent.mjs";

const BUSY_WAIT_MS = 15000;
const BUSY_TRIES = 8;

export const stopsOf = (entry) => entry?.safeResponse?.days?.[0]?.primary_route?.main_stops ?? [];

/** The other days here. The trip's own day of a date counts before any other version of it. */
function daysBeside(trip, savedDays, { anchorKey: key, dateIso }) {
  const own = tripEntries(trip, savedDays).filter((entry) => entry && entry.dateIso !== dateIso);
  const dates = new Set(own.map((entry) => entry.dateIso));
  return [...own.filter((entry) => stopsOf(entry).length), ...otherDaysHere(savedDays, { anchorKey: key, dateIso }).filter((entry) => !dates.has(entry.dateIso))]
    .sort((a, b) => a.dateIso.localeCompare(b.dateIso));
}

/**
 * One day of the trip, asked for as the day on screen is.
 * `pin` adds a place the reader moves here; `from` is the day it joins.
 * @returns {Promise<{ kind: "built", entry, plan, live } | { kind: "busy", waitMs } | { kind: "failed", reason }>}
 */
export async function composeTripDay({ trip, dateIso, savedDays, lang, decision, foodNeeds = [], signal, pin = null, from = null, fetcher, now = () => new Date() }) {
  const slot = trip.days.find((day) => day.dateIso === dateIso);
  // A day about to be built again holds no place for the others.
  const leaving = new Set(trip.days.filter((day) => day.again).map((day) => day.entryId));
  const others = savedDays.filter((entry) => !leaving.has(entry?.id));
  const ask = from?.inputs ?? trip.ask;
  const place = trip.placeLabel || trip.place;
  const anchor = anchorKey({ place: trip.place, selectionLabel: trip.placeLabel });
  const held = from ? readCommitmentSnapshot(from.commitments, { anchorKey: savedEntryAnchorKey(from), dayKey: from.id }) : null;
  const ledger = { ...(held?.applies ? held.entries : {}), ...(pin ? { [pin.id]: { kind: "pin", label: pin.label } } : {}) };
  const choices = scopeLiveChoices(ledger, dateIso);
  const otherDays = daysBeside(trip, others, { anchorKey: anchor, dateIso });
  const dayEdit = from?.inputs?.dayEdit ? normalizeDayEdit(pin ? dayEditWithPlace(from.inputs.dayEdit, pin.id) : from.inputs.dayEdit) : null;
  const dayWindow = from ? from.inputs?.dayWindow ?? null : slot.dayWindow;
  const payload = buildAnywherePayload({
    place, placeRef: trip.placeRef, dates: [dateIso], preferences: ask.selected, preferencePriority: ask.preferencePriority,
    dayRhythm: ask.walkKey, dayWindow, dayEdit, foodNeeds,
    excludedCandidateIds: [...new Set([...choices.excludedIds, ...(dayEdit ? [dayEdit.candidate_id, ...dayEdit.removed_candidate_ids] : [])])].filter((id) => !id.startsWith("live:")),
    pinnedCandidateIds: choices.pinnedIds.filter((id) => !id.startsWith("live:")),
    liveEventChoices: choices.liveEventChoices,
    visitedCandidateIds: plannedPlaceIds(otherDays),
  });
  const tripDays = dayEdit || !sameAsk(ask, trip.ask) ? null : tripDaysField(trip, dateIso, now());
  let response, body;
  try {
    ({ response, body } = await fetchPlannerLifecycle(`/api/route-recommendations?lang=${lang}&${LIVE_COMPLETION_QUERY}&include_day_snapshot=1`, {
      payload: tripDays ? { ...payload, trip_days: tripDays } : payload, signal, ...(fetcher ? { fetcher } : {}),
    }));
  } catch (error) {
    if (signal.aborted) throw error;
    return { kind: "failed", reason: "unreachable" };
  }
  const refusal = composeServiceRefusal(response.status, body);
  if (refusal) return { kind: "busy", waitMs: refusal.retry_after_seconds ? refusal.retry_after_seconds * 1000 : BUSY_WAIT_MS };
  if (!response.ok) return { kind: "failed", reason: "unreachable" };
  const taken = takeLiveCompletion(body);
  const classification = decision.classifyAnywhereResult(taken.body, { place: trip.place });
  if (!decision.isComposedStatus(classification.status)) return { kind: "failed", reason: "no_day" };
  if (dayEdit && taken.body?.agnostic_route_output_experiment?.day_edit?.status !== "applied") return { kind: "failed", reason: "not_confirmed" };
  const safeResponse = decision.safeResponseFor(taken.body, classification);
  const ids = stopsOf({ safeResponse }).map((stop) => String(stop?.id ?? ""));
  const persistedEdit = dayEdit ? normalizeDayEdit({ ...dayEdit, action: "remove", retained_candidate_ids: ids, target_stop_count: ids.length, replacement_preference: null }) : null;
  const avoided = otherDays.map((day) => day.dateIso);
  const inputs = { city: null, place: trip.place, placeRef: trip.placeRef, placeLabel: trip.placeLabel ?? undefined, mode: "typed", walkKey: ask.walkKey,
    selected: [...ask.selected], preferencePriority: ask.preferencePriority, dayEdit: persistedEdit, intentMode: null,
    ...(dayWindow ? { dayWindow } : {}), ...(avoided.length ? { avoidedDates: avoided } : {}) };
  const appliedPins = choices.pinnedIds.map((id) => ({ id, kind: "pin", label: String(ledger[id]?.label ?? "") }));
  const outcome = taken.body?.agnostic_route_output_experiment;
  const entry = buildSavedEntry({
    place: trip.place, placeLabel: trip.placeLabel, label: trip.placeLabel || trip.place, dateIso, savedAt: now().toISOString(), safeResponse, classification, inputs,
    commitments: buildCommitmentSnapshot({ anchorKey: anchor, dayKey: savedEntryId({ ...inputs, dateIso }), entries: choices.entries, appliedPins,
      refusals: [...(outcome?.pinned_candidates?.unhonored ?? []), ...(outcome?.live_event_choices?.unhonored ?? [])] }),
  });
  return { kind: "built", entry, plan: tripDays ? taken.body?.trip_plan ?? null : null, live: taken.capability };
}

/** Read the day's own Live answer when it comes, and keep it with the day while that is still the day in the trip. */
export function followTripLive({ storage, tripId, entry, capability, signal, onChange, follow = followLiveCompletion }) {
  return follow({ capability, signal, allowUpgrade: () => false, onLiveEvents: (liveEvents, daySnapshot) => {
    const stored = readSavedDays(storage).find((other) => other?.id === entry.id);
    if (stored?.savedAt !== entry.savedAt || !readTrip(storage, tripId)?.days.some((day) => day.entryId === entry.id)) return;
    const { day_snapshot: earlier, ...facts } = stored.safeResponse;
    const next = { ...stored, safeResponse: { ...facts, live_events: liveEvents, ...(daySnapshot ? { day_snapshot: daySnapshot } : {}) } };
    if (putTripDay(storage, tripId, next)) onChange({ live: next });
  } }).catch(() => {});
}

const pause = (ms, signal) => new Promise((resolve) => {
  // The page's own clock where there is one.
  const clock = globalThis.window ?? globalThis;
  const done = () => { clock.clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); };
  const timer = clock.setTimeout(done, ms);
  signal.addEventListener("abort", done, { once: true });
});

/**
 * Build what the trip still lacks. The reader's own change goes first: while
 * `busy()` is true nothing new is asked.
 * @returns {Promise<"done" | "stopped" | "unsaved">}
 */
export async function buildTrip({ storage, tripId, lang, decision, foodNeeds, signal, busy = () => false, onChange = () => {}, wait = pause, fetcher, follow, now = () => new Date() }) {
  let refused = 0;
  for (;;) {
    while (!signal.aborted && busy()) await wait(250, signal);
    if (signal.aborted) return "stopped";
    const trip = readTrip(storage, tripId);
    const next = trip && daysToBuild(trip, now())[0];
    if (!next) return "done";
    const { dateIso } = next;
    onChange({ building: dateIso });
    const before = tripEntries(trip, readSavedDays(storage))[trip.days.indexOf(next)];
    let answer;
    try {
      answer = await composeTripDay({ trip, dateIso, savedDays: readSavedDays(storage), lang, decision, foodNeeds, signal, fetcher, now });
    } catch {
      if (signal.aborted) return "stopped";
      answer = { kind: "failed", reason: "unreachable" };
    }
    if (signal.aborted) return "stopped";
    if (answer.kind === "busy" && ++refused <= BUSY_TRIES) { await wait(answer.waitMs, signal); continue; }
    if (answer.kind !== "built") {
      if (!markTripDay(storage, tripId, dateIso, { miss: answer.reason ?? "busy" })) return "unsaved";
      onChange({});
      continue;
    }
    refused = 0;
    // Opened, changed or removed meanwhile: what the reader did stands.
    const now_ = readTrip(storage, tripId);
    const slot = now_?.days.find((day) => day.dateIso === dateIso);
    // A change to the day ends its wait, also one its id does not show, such as a kept place.
    if (!slot || slot.entryId !== (before?.id ?? next.entryId) || Boolean(slot.again) !== Boolean(next.again) || !sameAsk(now_.ask, trip.ask)) { onChange({}); continue; }
    if (answer.plan) putTripPlan(storage, tripId, answer.plan);
    const stands = putTripDay(storage, tripId, answer.entry);
    if (!stands) return "unsaved";
    // Already planned there by the reader: that day it is.
    if (stands !== answer.entry) { onChange({}); continue; }
    onChange({ built: answer.entry });
    if (answer.live && answer.entry.safeResponse?.live_events?.pending === true) {
      followTripLive({ storage, tripId, entry: answer.entry, capability: answer.live, signal, onChange, ...(follow ? { follow } : {}) });
    }
  }
}

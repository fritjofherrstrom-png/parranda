/**
 * What an adjustment changed, stated from the two days themselves.
 *
 * Past arrival the day recomposes on its own when an adjustment settles, so a
 * change must never be silent: the replacement day is shown with one line that
 * says which inputs changed and what the route gained, lost or kept. A change
 * that left the day as it was says that too, which is itself an answer.
 *
 * Everything here is read from the two published days and the inputs each one
 * answered. Nothing is inferred, ranked or explained beyond that.
 *
 * Pure: no DOM, no clock, no network.
 */

import { walkingDistanceLabel } from "./route-context-view.mjs";
import { liveStopChoiceId } from "./live-stop-choice.mjs";
import { parrandaChoiceView } from "./parranda-choice.mjs";


function primaryRoute(entry) {
  return entry?.safeResponse?.days?.[0]?.primary_route ?? null;
}

function routeStops(entry) {
  const stops = primaryRoute(entry)?.main_stops;
  return Array.isArray(stops) ? stops.filter((stop) => stop && typeof stop === "object") : [];
}

// Live visits use the source-issued occurrence, since one series can have
// multiple starts. Ordinary places and legacy stops retain their place id.
export function stopIdentity(stop) {
  const occurrence = stop.is_live_event === true && liveStopChoiceId(stop);
  if (occurrence) return `occurrence:${occurrence}`;
  const id = stop.id ?? stop.candidate_id ?? stop.place_id ?? null;
  if (id !== null && String(id).trim()) return `id:${String(id).trim()}`;
  const name = stopName(stop).toLowerCase();
  return name ? `name:${name}` : null;
}

function stopName(stop) {
  return String(stop.label ?? stop.name ?? "").trim();
}

function byIdentity(stops) {
  const index = new Map();
  for (const stop of stops) {
    const key = stopIdentity(stop);
    if (key && !index.has(key)) index.set(key, stop);
  }
  return index;
}

function finiteKm(value) {
  return Number.isFinite(value) && value >= 0 ? value : null;
}

function isDayOffset(value) {
  return Number.isInteger(value);
}
const hours = (window) => window?.start || window?.end ? `${window.start || ""}–${window.end || ""}` : null;

function appliedPinIds(entry) {
  const pins = entry?.commitments?.appliedPins;
  return Array.isArray(pins) ? pins.map((pin) => String(pin?.id ?? "").trim()).filter(Boolean) : [];
}

// The places the reader kept that the new day answers and the previous one
// did not: pins applied to the next day only, and actually among its stops.
// A Live occurrence is not a kept place; its choice has its own wording.
function newlyPinned(previous, next, afterStops) {
  const before = new Set(appliedPinIds(previous));
  const stopIds = new Map(afterStops.map((stop) => [String(stop.id ?? stop.candidate_id ?? stop.place_id ?? "").trim(), stop]));
  const names = [];
  for (const pin of Array.isArray(next?.commitments?.appliedPins) ? next.commitments.appliedPins : []) {
    const id = String(pin?.id ?? "").trim();
    if (!id || id.startsWith("live:") || before.has(id) || !stopIds.has(id)) continue;
    const name = stopName(stopIds.get(id)) || String(pin?.label ?? "").trim();
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

// "Parranda chooses": the interests Parranda picked for this day, in its own
// order, read from the day's published choice. Null when the day did not ask
// Parranda to choose, or the server did not choose for it.
function parrandaPicks(entry) {
  if (entry?.inputs?.intentMode !== "parranda_chooses") return null;
  const view = parrandaChoiceView(entry?.safeResponse?.agnostic_route_output_experiment?.parranda_chooses);
  return view ? view.picks.map((pick) => pick.key) : null;
}

/**
 * @param {object|null} previous  the saved entry of the day that was on screen
 * @param {object|null} next      the saved entry of the day that replaced it
 */
export function describeDayChange(previous, next, { cause = null, trigger = null } = {}) {
  const beforeStops = routeStops(previous);
  const afterStops = routeStops(next);
  const before = byIdentity(beforeStops);
  const after = byIdentity(afterStops);

  const addedStops = [...after].filter(([key]) => !before.has(key)).map(([, stop]) => stop);
  const added = addedStops.map(stopName).filter(Boolean);
  const removed = [...before].filter(([key]) => !after.has(key)).map(([, stop]) => stopName(stop)).filter(Boolean);
  const keptKeys = [...after.keys()].filter((key) => before.has(key));
  const sameSet = added.length === 0 && removed.length === 0 && before.size === after.size;
  const reordered = sameSet && keptKeys.join("|") !== [...before.keys()].join("|");

  const kmBefore = finiteKm(primaryRoute(previous)?.estimated_km);
  const kmAfter = finiteKm(primaryRoute(next)?.estimated_km);
  const km = kmBefore !== null && kmAfter !== null ? { before: kmBefore, after: kmAfter } : null;
  const kmChanged = km !== null && Math.round(km.before * 10) !== Math.round(km.after * 10);

  const was = previous?.inputs ?? {};
  const now = next?.inputs ?? {};
  const walk =
    typeof was.walkKey === "string" && typeof now.walkKey === "string" && was.walkKey !== now.walkKey
      ? { from: was.walkKey, to: now.walkKey }
      : null;
  // "Tomorrow" when a day was saved is another word for the same date now, so
  // the dates decide; the offsets only for a day that carries no date.
  const dated = Boolean(previous?.dateIso && next?.dateIso);
  const day =
    isDayOffset(was.dayOffset) && isDayOffset(now.dayOffset) && (dated ? previous.dateIso !== next.dateIso : was.dayOffset !== now.dayOffset)
      ? { from: was.dayOffset, to: now.dayOffset, fromDate: previous?.dateIso ?? null, toDate: next?.dateIso ?? null }
      : null;
  const wasPicks = Array.isArray(was.selected) ? was.selected : [];
  const nowPicks = Array.isArray(now.selected) ? now.selected : [];
  const chosenBefore = parrandaPicks(previous);
  const chosenNow = parrandaPicks(next);
  const parrandaChose = chosenNow && (!chosenBefore || chosenBefore.join("|") !== chosenNow.join("|")) ? chosenNow : null;

  return {
    inputs: {
      walk,
      day,
      hours: hours(was.dayWindow) !== hours(now.dayWindow) ? { from: hours(was.dayWindow), to: hours(now.dayWindow) } : null,
      picksAdded: nowPicks.filter((key) => !wasPicks.includes(key)),
      // Handing the choice to Parranda clears the reader's own picks, but it
      // does not take them away: the line says what Parranda chose instead,
      // never "− Food & drink" for an interest Parranda may well have picked.
      picksRemoved: parrandaChose ? [] : wasPicks.filter((key) => !nowPicks.includes(key)),
      parrandaChose,
    },
    stops: {
      added,
      removed,
      kept: keptKeys.length,
      before: beforeStops.length,
      after: afterStops.length,
      reordered,
    },
    km,
    hasRoute: afterStops.length > 0,
    routeChanged: !sameSet || reordered || kmChanged,
    // Stops the reader kept that this day now answers, by name. Said first
    // and on its own, so a Keep is never read as whatever else changed.
    pinned: newlyPinned(previous, next, afterStops),
    // A real Live occurrence may arrive in an ordinary adjustment or a separate
    // completion. Compare the published identities, not the response lane.
    cause: cause === "live" || addedStops.some((stop) => stop.is_live_event === true && liveStopChoiceId(stop)) ? "live" : null,
    // What the reader did to get here, when it was not an input change:
    // "recheck" is looking for more places with the same inputs. The line
    // is said under that name; what changed (Live included) is still said.
    trigger: trigger === "recheck" ? "recheck" : null,
  };
}

// "A, B and C" / "A, B och C": a choice read as one phrase, not a list of signs.
function listPhrase(names, sv) {
  if (names.length < 2) return names.join("");
  return `${names.slice(0, -1).join(", ")} ${sv ? "och" : "and"} ${names.at(-1)}`;
}

/**
 * The change as short phrases in the page's language, most specific first:
 * the inputs the user touched, then what the route did. Labels for walks,
 * picks and days come from the caller so this module owns no product copy
 * beyond the connecting words.
 *
 * @param {ReturnType<typeof describeDayChange>} change
 * @param {{ lang?: string, walkLabel?: (key: string) => string, pickLabel?: (key: string) => string, dayLabel?: (offset: number, dateIso?: string | null) => string }} [labels]
 * @returns {string[]}
 */
export function dayChangeSegments(change, { lang = "en", walkLabel = (key) => key, pickLabel = (key) => key, dayLabel = (offset) => String(offset) } = {}) {
  if (!change) return [];
  const sv = lang === "sv";
  const segments = [];
  const { inputs, stops, km } = change;

  if (change.cause === "live") segments.push(sv ? "Live: evenemang tillagt" : "Live: event added");

  // Handing the day to Parranda also hands it the rhythm ("free", itself
  // labelled "Parranda chooses"): said once, by what Parranda chose.
  const rhythmHandedOver = Boolean(inputs.parrandaChose) && inputs.walk?.to === "free";
  if (inputs.walk && !rhythmHandedOver) segments.push(`${walkLabel(inputs.walk.from)} → ${walkLabel(inputs.walk.to)}`);
  if (inputs.day) segments.push(`${dayLabel(inputs.day.from, inputs.day.fromDate)} → ${dayLabel(inputs.day.to, inputs.day.toDate)}`);
  if (inputs.hours) {
    const [start, end] = (inputs.hours.to || "").split("–");
    if (start && end) segments.push(`${sv ? "Tid" : "Hours"} ${inputs.hours.to}`);
    else if (start) segments.push(`Start ${start}`);
    else if (end) segments.push(`${sv ? "Klar senast" : "Done by"} ${end}`);
    else segments.push(sv ? "Hela dagen" : "The whole day");
  }
  if (inputs.parrandaChose) {
    const names = inputs.parrandaChose.map(pickLabel);
    segments.push(names.length
      ? `${sv ? "Parranda valde" : "Parranda chose"} ${listPhrase(names, sv)}`
      : sv ? "Parranda valde en blandad dag" : "Parranda chose a mixed day");
  }
  for (const key of inputs.picksAdded) segments.push(`+ ${pickLabel(key)}`);
  for (const key of inputs.picksRemoved) segments.push(`− ${pickLabel(key)}`);

  if (!change.hasRoute) {
    segments.push(sv ? "ingen rutt för det här valet" : "no route for this choice");
    return segments;
  }
  if (!change.routeChanged) {
    // A Keep on a day that stayed as it was needs no second sentence: the
    // kept stop is the whole change.
    if (!change.pinned?.length || segments.length) segments.push(sv ? "samma stopp och sträcka" : "same stops and distance");
    return segments;
  }
  // One short line: counts, not names. The new stops are listed in the day
  // right below, and five wrapped lines of names made the card bulky.
  const count = (n) => `${n} ${sv ? "stopp" : n === 1 ? "stop" : "stops"}`;
  const swapped = Math.min(stops.added.length, stops.removed.length);
  if (swapped) segments.push(sv ? `${count(swapped)} ${swapped === 1 ? "bytt" : "bytta"}` : `${count(swapped)} swapped`);
  if (stops.added.length > swapped) segments.push(`+${count(stops.added.length - swapped)}`);
  if (stops.removed.length > swapped) segments.push(`−${count(stops.removed.length - swapped)}`);
  if (km && Math.round(km.before * 10) !== Math.round(km.after * 10)) {
    segments.push(`${walkingDistanceLabel(km.before, lang).replace(/ km$/, "")} → ${walkingDistanceLabel(km.after, lang)}`);
  }
  if (stops.reordered) segments.push(sv ? "samma stopp i ny ordning" : "same stops, new order");
  return segments;
}

/**
 * Whether a stop edit moved the stops it kept. Replace and Remove keep every
 * other stop, so "Replaced: A → B" alone reads as one slot changing; when the
 * new day puts the kept stops in another order, or the replacement in another
 * slot, the receipt has to say so. Compared by order only, among the stops
 * both days hold.
 *
 * @param {string[]} before  the day's stop ids when the edit was asked
 * @param {string[]} after   the new day's stop ids
 * @param {{ edited: string, replacement?: string | null }} edit
 */
export function stopEditReordered(before, after, { edited, replacement = null }) {
  const expected = before.flatMap((id) => (id === edited ? (replacement ? [replacement] : []) : [id]));
  const inAfter = new Set(after);
  const inExpected = new Set(expected);
  const kept = expected.filter((id) => inAfter.has(id));
  const now = after.filter((id) => inExpected.has(id));
  return kept.length > 1 && kept.join("\u0000") !== now.join("\u0000");
}

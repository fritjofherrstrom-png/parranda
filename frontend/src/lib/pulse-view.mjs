/**
 * Pulse view-model — the ONE place that decides what is route and what is context.
 *
 * Product hierarchy contract:
 *   - A WOVEN live event is a real route extension (it exists in
 *     primary_route.main_stops and affects walking geometry). It gets exactly one
 *     full presentation: the route-extension block. It is excluded from the
 *     general Pulse event list (a quiet reference is allowed, never a full card).
 *   - NON-woven events are Pulse context only — never route stops.
 *   - Ambient weather/clothing signals are derived context — never stops. Every
 *     helper here PARTITIONS or DERIVES from server data; nothing fabricates a
 *     stop-shaped object.
 *
 * Pure + deterministic; no DOM, no fetch — unit-tested directly.
 */

/**
 * Partition route stops into the line's own stops and woven live-event extensions.
 * An event the reader put in the day stands in the line, at its own hour.
 * Order is preserved; output is a partition of the input (never adds/renames).
 */
export function splitRouteStops(stops) {
  const list = Array.isArray(stops) ? stops : [];
  const core = [];
  const woven = [];
  for (const stop of list) {
    if (stop && stop.is_live_event === true && !stop.chosen_event) woven.push(stop);
    else core.push(stop);
  }
  return { core, woven };
}

/** Event ids of woven route stops — the exclusion set for the Pulse list. */
export function wovenEventIds(stops) {
  const ids = new Set();
  for (const stop of Array.isArray(stops) ? stops : []) {
    if (stop && stop.is_live_event === true && stop.event_id != null) ids.add(String(stop.event_id));
  }
  return ids;
}

/**
 * Pulse event buckets: pass trusted event views through, excluding events that
 * are already woven into the route (they own the route-extension presentation).
 */
export function pulseEventBuckets(liveEvents, wovenIds) {
  const exclude = wovenIds instanceof Set ? wovenIds : new Set();
  return {
    tonight: excludeWovenEvents(liveEvents && liveEvents.tonight, exclude),
    thisWeek: excludeWovenEvents(liveEvents && liveEvents.this_week, exclude),
  };
}

/** Remaining accepted events after the six highlighted rows in each bucket. */
export function pulseBrowseBuckets(liveEvents, wovenIds) {
  const exclude = wovenIds instanceof Set ? wovenIds : new Set();
  return {
    tonight: excludeWovenEvents(liveEvents?.browse?.tonight?.more, exclude),
    thisWeek: excludeWovenEvents(liveEvents?.browse?.this_week?.more, exclude),
  };
}

function excludeWovenEvents(list, exclude) {
  return withoutPulseRows(list, event => event?.id != null && exclude.has(String(event.id)));
}

export function pulseRowsWithoutOccurrence(rows, occurrenceId) {
  return occurrenceId ? withoutPulseRows(rows, event => event?.live_occurrence_id === occurrenceId) : rows;
}

function withoutPulseRows(list, excluded) {
  const kept = [];
  for (const event of Array.isArray(list) ? list : []) {
    if (!event) continue;
    const slots = event.occurrences;
    if (!Array.isArray(slots) || !slots.length) {
      if (!excluded(event)) kept.push(event);
      continue;
    }
    // A group represents distinct source occurrences. Keep each remaining
    // member's original facts and choice ID.
    const remaining = slots.filter(slot => slot && !excluded(slot));
    if (!remaining.length) continue;
    if (remaining.length === slots.length) {
      kept.push(event);
      continue;
    }
    kept.push(regroupedRow(event, remaining));
  }
  return kept;
}

function regroupedRow(event, remaining) {
  // Keep even a one-member container so the parent cannot duplicate its
  // occurrence action. Never lend the old representative's optional facts.
  const group = { ...remaining[0], occurrences: remaining };
  // Group-level display fit is assigned by the server after source-series
  // grouping, so individual slots need not carry it.
  for (const key of ["display_group_kind", "source_series_id", "highlight_reason", "preference_match", "preference_score",
    "requested_preferences", "matched_preferences", "partial_preferences", "missing_preferences", "preference_reasons"]) {
    if (Object.hasOwn(event, key)) group[key] = event[key];
  }
  return group;
}

/**
 * The shown day's rows as they stand right now: ended rows and slots are gone,
 * and what started without a stated end comes last, since nobody has said
 * whether it is still on. Everything else keeps the server's order. A day that
 * is not the venue's today (a saved or shared one) is returned as it is.
 */
export function currentPulseRows(rows, now, selectedDate) {
  const list = (Array.isArray(rows) ? rows : []).filter(Boolean);
  if (!selectedDate) return list;
  const split = (events) => {
    const ahead = [];
    const started = [];
    for (const event of events) {
      const progress = eventProgress(event, now, selectedDate);
      if (progress === "started_end_unknown") started.push(event);
      else if (progress !== "ended") ahead.push(event);
    }
    return { ahead, started };
  };
  const ahead = [];
  const started = [];
  for (const event of list) {
    const slots = Array.isArray(event.occurrences) ? event.occurrences.filter(Boolean) : [];
    const kept = split(slots.length ? slots : [event]);
    const remaining = [...kept.ahead, ...kept.started];
    if (!remaining.length) continue;
    const unchanged = !slots.length ||
      (remaining.length === event.occurrences.length && remaining.every((slot, i) => slot === event.occurrences[i]));
    (kept.ahead.length ? ahead : started).push(unchanged ? event : regroupedRow(event, remaining));
  }
  return [...ahead, ...started];
}

// Server intents in the Planner's chip vocabulary (the same aliases route
// coverage uses in route-context-view.mjs).
const PLANNER_INTENT_ALIASES = Object.freeze({
  scenic: "views",
  museums: "culture",
  coffee: "fika",
  bars: "nightlife",
  vintage: "second_hand",
});

function plannerPreferenceKeys(values) {
  const keys = [];
  for (const value of Array.isArray(values) ? values : []) {
    if (typeof value !== "string" || !value.trim()) continue;
    const key = PLANNER_INTENT_ALIASES[value.trim()] || value.trim();
    if (!keys.includes(key)) keys.push(key);
  }
  return keys;
}

/**
 * Why a Live row is shown, limited to what the SERVER established for the
 * user's current picks. Titles are never re-read here.
 *   match           → the server matched the row to these current picks
 *   looser_match    → only an adjacent (partial) server match to these picks
 *   local_discovery → the one highlight slot the server reserved for a strong
 *                     local happening outside the picks it ranked for; claimed
 *                     only while every current pick was part of that ranking
 *   null            → no claim: no picks, no server fit, or none still current
 * Preferences come back in the user's pick order and chip vocabulary.
 */
export function liveEventRelevance(ev, selectedPreferences) {
  if (!ev || typeof ev !== "object") return null;
  const selected = plannerPreferenceKeys(selectedPreferences);
  if (!selected.length) return null;
  const current = (values) => {
    const keys = plannerPreferenceKeys(values);
    return selected.filter((key) => keys.includes(key));
  };
  const level = ev.preference_match;
  const matched = level === "strong" ? current(ev.matched_preferences) : [];
  if (matched.length) return { kind: "match", preferences: matched };
  const looser = level === "strong" || level === "partial" ? current(ev.partial_preferences) : [];
  if (looser.length) return { kind: "looser_match", preferences: looser };
  const rankedFor = plannerPreferenceKeys(ev.requested_preferences);
  if (
    ev.highlight_reason === "local_serendipity" &&
    level === "none" &&
    selected.every((key) => rankedFor.includes(key))
  ) {
    return { kind: "local_discovery", preferences: [] };
  }
  return null;
}

/**
 * Split Live highlights into the rows the server matched to the current picks
 * and every other row, keeping the server's rank order inside each group. Only
 * a full match earns the picks group; looser matches and the discovery slot
 * stay with the other highlights and carry their own per-row reason.
 */
export function liveHighlightGroups(events, selectedPreferences) {
  const picks = [];
  const other = [];
  for (const ev of Array.isArray(events) ? events : []) {
    if (!ev || typeof ev !== "object") continue;
    if (liveEventRelevance(ev, selectedPreferences)?.kind === "match") picks.push(ev);
    else other.push(ev);
  }
  return { picks, other };
}

/**
 * Clothing guidance derived from the TRUSTED weather observation the day already
 * carries (dayflow_context.weather.provenance.observed). Same product rules as
 * the original Pulse (script.js) adapted to the fields available on the
 * agnostic path — `min_temp` is not observed here, so the old ≥24°∧min≥17°
 * advice band is deliberately dropped rather than guessed. Null when there is
 * no trusted observation → the cell is hidden, never invented.
 */
export function clothingAdvice(observed, lang) {
  // Guard the raw field, not its coercion — Number(null) is 0, which would
  // fabricate "jacket recommended" out of a missing observation.
  if (!observed || typeof observed.max_temp !== "number" || !Number.isFinite(observed.max_temp)) return null;
  const max = observed.max_temp;
  const en = lang === "en";
  const rainy =
    (observed && observed.condition === "rain") ||
    Number(observed && observed.precipitation_probability_max) >= 60;

  let headline;
  if (max >= 28) headline = en ? "Cool and light" : "Svalt och lätt";
  else if (max >= 22) headline = en ? "T-shirt + a light layer" : "T-shirt + lätt lager";
  else if (max >= 17) headline = en ? "Shirt + a thin jacket" : "Skjorta + tunn jacka";
  else headline = en ? "Jacket recommended" : "Jacka rekommenderas";

  let advice;
  if (max >= 30) advice = en ? "as light as possible in the middle of the day" : "så lätt som möjligt mitt på dagen";
  else if (max >= 20) advice = en ? "a light layer works daytime, a thin jacket helps the evening" : "lätt lager funkar dagtid, tunn jacka gör kvällen bättre";
  else if (max >= 15) advice = en ? "a thin jacket or knit feels smart" : "tunn jacka eller stickat känns smart";
  else advice = en ? "a jacket is recommended even daytime" : "jacka rekommenderas även dagtid";
  if (rainy) advice += en ? " · umbrella helps" : " · gärna paraply";

  return { headline, advice };
}

/**
 * Venue-local event timing across the FULL temporal contract:
 *   continuous → weekday + clock from starts_at in the event timezone; once the
 *                window is UNDERWAY the start weekday is no longer the truth
 *                (a run that began Thursday reads as a Thursday event in a
 *                "tonight" list), so an ongoing window says so instead
 *   occurrences→ the stated source date this row is about (the selected day, or
 *                the next listed date whose session has not ended) + its local
 *                clock — a listed series is never described as daily
 *   period     → the source's own date range and local clock; the separate
 *                eventTimingNotice explains that session days are not known
 *   daily      → "dagligen HH–HH" from local_start/local_end (already local —
 *                never re-converted through a timezone); only sources that
 *                state every-day sessions produce this kind
 *   all_day    → local date or date range from starts_on/ends_on, formatted in
 *                UTC so a date-only value never shifts across midnight
 *   unresolved → "" (timing copy is omitted, never invented)
 *
 * On the venue's own today, a start that has passed with no stated end says
 * exactly that. `now` is injectable so tests never depend on the real clock.
 */
export function eventTiming(ev, lang, now = new Date(), selectedDate = null) {
  if (!ev || typeof ev !== "object") return "";
  const en = lang === "en";
  const locale = en ? "en-GB" : "sv-SE";
  const win = ev.time_window && typeof ev.time_window === "object" ? ev.time_window : null;
  const kind = win && typeof win.kind === "string" ? win.kind : null;
  const day = (iso) => {
    const d = new Date(`${iso}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return null;
    // Date-only values are LOCAL dates — format the parts in UTC so the label
    // can never slide into the neighbouring day for any viewer.
    return d.toLocaleDateString(locale, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  };
  const startedOpenEnded = Boolean(selectedDate) && eventProgress(ev, now, selectedDate) === "started_end_unknown";
  const startedLabel = (start) => {
    const began = ev.recurrence?.occurrence_status === "unconfirmed"
      ? en ? "Scheduled from" : "Enligt schema från"
      : en ? "Started" : "Började";
    return `${began} ${start} · ${en ? "end time not stated" : "sluttid saknas"}`;
  };
  const clockRange = win && win.local_start && win.local_end ? `${win.local_start}–${win.local_end}` : (win && (win.local_start || win.local_end)) || "";

  if (startedOpenEnded && (kind === "occurrences" || kind === "daily")) return startedLabel(win.local_start);

  if (kind === "occurrences") {
    const nowDate = now instanceof Date ? now : new Date(now);
    const venueNow = venueLocalNow(nowDate, ev.timezone || win.timezone || null);
    const reference = selectedDate || venueNow?.date || null;
    // A session already over today is no longer the row's occurrence.
    const endedToday = (date) =>
      Boolean(venueNow && date === venueNow.date && win.local_start && win.local_end &&
        win.local_end > win.local_start && venueNow.clock >= win.local_end);
    const dates = listedDates(win.dates);
    const next = dates.find((date) => (!reference || date >= reference) && (selectedDate || !endedToday(date)));
    const label = next ? day(next) : null;
    if (!label) return "";
    if (next === venueNow?.date && (!selectedDate || selectedDate === venueNow.date) &&
        win.local_start && win.local_end && win.local_end > win.local_start &&
        venueNow.clock >= (win.local_start.length === 5 ? win.local_start + ":00" : win.local_start) && venueNow.clock < (win.local_end.length === 5 ? win.local_end + ":00" : win.local_end)) {
      const onNow = ev.recurrence?.occurrence_status === "unconfirmed"
        ? en ? "scheduled now" : "enligt schema nu"
        : en ? "on now" : "pågår nu";
      return `${onNow} · ${en ? "until" : "till"} ${win.local_end}`;
    }
    return clockRange ? `${label} ${clockRange}` : label;
  }

  if (ev.calendar_fact?.kind === "public_holiday") {
    const startsOn = win?.starts_on || ev.starts_on || null;
    const endsOn = win?.ends_on || ev.ends_on || startsOn;
    const start = startsOn ? day(startsOn) : null;
    const end = endsOn && endsOn !== startsOn ? day(endsOn) : null;
    return start ? (end ? `${start} – ${end}` : start) : "";
  }

  if (kind === "period") {
    const startsOn = win.starts_on || ev.starts_on || null;
    const endsOn = win.ends_on || ev.ends_on || startsOn;
    const start = startsOn ? day(startsOn) : null;
    if (!start) return "";
    const end = endsOn && endsOn !== startsOn ? day(endsOn) : null;
    return [end ? `${start} – ${end}` : start, clockRange]
      .filter(Boolean)
      .join(" · ");
  }

  if (kind === "daily" && (win.local_start || win.local_end)) {
    return `${en ? "daily" : "dagligen"} ${clockRange}`;
  }

  if (kind === "all_day" || (!kind && !ev.starts_at && (win?.starts_on || ev.starts_on))) {
    const startsOn = (win && win.starts_on) || ev.starts_on || null;
    const endsOn = (win && win.ends_on) || ev.ends_on || startsOn;
    const start = startsOn ? day(startsOn) : null;
    if (!start) return "";
    const end = endsOn && endsOn !== startsOn ? day(endsOn) : null;
    const dateLabel = end ? `${start} – ${end}` : start;
    return kind === "all_day" && win?.all_day_explicit === true ? `${dateLabel} · ${en ? "All day" : "Hela dagen"}` : dateLabel;
  }

  const startsAt = (win && win.starts_at) || ev.starts_at || null;
  if (!startsAt) return "";
  const date = new Date(startsAt);
  if (Number.isNaN(date.getTime())) return "";
  const timezone = ev.timezone || win?.timezone || null;
  // One way to write a moment: the same "weekday day month" as date-only rows,
  // then the clock, venue-local. A clock with a weekday but no date read as a
  // different kind of fact next to dated rows ("Fri 19:00" beside "Fri 16 Oct").
  const zone = timezone ? { timeZone: timezone } : {};
  const dateOf = (d) => d.toLocaleDateString(locale, { weekday: "short", day: "numeric", month: "short", ...zone });
  const clockOf = (d) => d.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", ...(d.getUTCSeconds() ? { second: "2-digit" } : {}), ...zone });
  const range = (start, end) => {
    if (!end) return `${dateOf(start)} ${clockOf(start)}`;
    return dateOf(start) === dateOf(end)
      ? `${dateOf(start)} ${clockOf(start)}–${clockOf(end)}`
      : `${dateOf(start)} ${clockOf(start)} – ${dateOf(end)} ${clockOf(end)}`;
  };

  // ONGOING: a run that started earlier and has not ended yet. Its start
  // weekday is history — printing it under "tonight" claims the wrong day. Say
  // it is on now, and add the end clock only when the run actually ends on the
  // viewer-relevant venue-local day (otherwise "until 22:00" would imply a
  // same-day close that isn't real).
  const endsAtRaw = (win && win.ends_at) || ev.ends_at || null;
  const endsAt = endsAtRaw ? new Date(endsAtRaw) : null;
  const nowDate = now instanceof Date ? now : new Date(now);
  const nowValid = !Number.isNaN(nowDate.getTime());
  const endValid = endsAt && !Number.isNaN(endsAt.getTime());
  if (startedOpenEnded) {
    const sameDay = venueLocalNow(date, timezone)?.date === selectedDate;
    return startedLabel(sameDay ? clockOf(date) : `${dateOf(date)} ${clockOf(date)}`);
  }
  if (selectedDate && timezone && nowValid) {
    try {
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(nowDate);
      if (selectedDate !== today) return range(date, endValid ? endsAt : null);
    } catch {
      return ""; // no viewer-timezone substitution for an unresolvable venue date
    }
  }
  if (nowValid && endValid && date.getTime() <= nowDate.getTime() && endsAt.getTime() > nowDate.getTime()) {
    const onNow = en ? "on now" : "pågår nu";
    try {
      const dayOpts = timezone ? { timeZone: timezone } : {};
      const sameDay =
        endsAt.toLocaleDateString(locale, dayOpts) === nowDate.toLocaleDateString(locale, dayOpts);
      if (!sameDay) return onNow;
      const clockOpts = { hour: "2-digit", minute: "2-digit", ...(endsAt.getUTCSeconds() ? { second: "2-digit" } : {}), ...(timezone ? { timeZone: timezone } : {}) };
      return `${onNow} · ${en ? "until" : "till"} ${endsAt.toLocaleTimeString(locale, clockOpts)}`;
    } catch {
      return onNow;
    }
  }

  try {
    // Venue-local, never the viewer's.
    return range(date, endValid && endsAt.getTime() > date.getTime() ? endsAt : null);
  } catch {
    return "";
  }
}

/** The Live card reads like a departures board: a row whose timing is one
 *  clock on the shown day gets a time column ("20:00" / "to 23:00", or "Now"
 *  / "to 20:00" while it runs). Anything less certain — a period, a run across
 *  days, a scheduled-but-unconfirmed session, a date without a clock — returns
 *  null and keeps its full sentence under the title. Derived from
 *  eventTiming's own label, so the two can never disagree. */
export function eventBoardClock(ev, lang, now = new Date(), selectedDate = null) {
  if (eventTimingNotice(ev, lang)) return null;
  const label = eventTiming(ev, lang, now, selectedDate);
  if (!label) return null;
  const en = lang === "en";
  const to = (clock) => `${en ? "to" : "till"} ${clock}`;
  const running = /^(?:on now|pågår nu)(?: · (?:until|till) (\d{1,2}[:.]\d{2}(?::\d{2})?))?$/.exec(label);
  if (running) return { at: en ? "Now" : "Nu", until: running[1] ? to(running[1]) : null, now: true };
  // A recurring slot that is only scheduled keeps its qualification in words.
  if (ev?.recurrence?.occurrence_status === "unconfirmed") return null;
  const clock = /^([^·–]*?) (\d{1,2}[:.]\d{2}(?::\d{2})?)(?:–(\d{1,2}[:.]\d{2}(?::\d{2})?))?$/.exec(label);
  if (!clock) return null;
  // The column drops the date, so the date must be the day the card shows.
  const nowDate = now instanceof Date ? now : new Date(now);
  const reference = selectedDate || venueLocalNow(nowDate, ev?.timezone || ev?.time_window?.timezone || null)?.date || null;
  if (!reference) return null;
  const shown = new Date(`${reference}T00:00:00Z`);
  if (Number.isNaN(shown.getTime())) return null;
  const shownLabel = shown.toLocaleDateString(en ? "en-GB" : "sv-SE", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  if (clock[1] !== shownLabel) return null;
  return { at: clock[2], until: clock[3] ? to(clock[3]) : null, now: false };
}

/** A period states a span, not a daily schedule or confirmed sessions. Keep
 *  this qualification separate from the compact date/clock in every surface.
 *  Calendar facts describe dates rather than event sessions. */
export function eventTimingNotice(ev, lang) {
  if (ev?.time_window?.kind !== "period" || ev.calendar_fact?.kind === "public_holiday" || !eventTiming(ev, lang)) return "";
  return lang === "en"
    ? "Check current days and times with the organiser."
    : "Se aktuella dagar och tider hos arrangören.";
}

function listedDates(values) {
  if (!Array.isArray(values)) return [];
  const valid = values.filter((value) => {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  });
  return [...new Set(valid)].sort();
}

// Venue-local calendar date and clock for `now`; null without a usable venue
// timezone (never the viewer's timezone).
function venueLocalNow(nowDate, timezone) {
  if (!timezone || Number.isNaN(nowDate.getTime())) return null;
  try {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-CA", {
        timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
      }).formatToParts(nowDate).map((part) => [part.type, part.value]),
    );
    return { date: `${parts.year}-${parts.month}-${parts.day}`, clock: `${parts.hour}:${parts.minute}:${parts.second}` };
  } catch {
    return null;
  }
}

/**
 * Where an event stands on the shown day, by the venue's own clock: "upcoming",
 * "running", "started_end_unknown" (it began, and the source states no end) or
 * "ended". Null when that cannot be said: the shown day is not the venue's
 * today, or the source gives no clock, no session days or no usable timezone.
 * No duration is ever guessed.
 */
export function eventProgress(ev, now = new Date(), selectedDate = null) {
  if (!ev || typeof ev !== "object" || ev.calendar_fact?.kind === "public_holiday") return null;
  const win = ev.time_window && typeof ev.time_window === "object" ? ev.time_window : null;
  const instant = now instanceof Date ? now : new Date(now);
  const local = venueLocalNow(instant, ev.timezone || win?.timezone || null);
  if (!local || (selectedDate && selectedDate !== local.date)) return null;
  if (win?.kind === "daily" || win?.kind === "occurrences") return sessionProgress(ev, win, local);
  if (win?.kind && win.kind !== "continuous") return null;
  const start = attestedInstant(win?.starts_at || ev.starts_at);
  const end = attestedInstant(win?.ends_at || ev.ends_at);
  if (!start) return null;
  if (instant < start) return "upcoming";
  if (!end || end <= start) return "started_end_unknown";
  return instant < end ? "running" : "ended";
}

function sessionProgress(ev, win, local) {
  const start = wallClock(win.local_start);
  const end = wallClock(win.local_end);
  if (!start) return null;
  const dates = win.kind === "occurrences" ? listedDates(win.dates) : null;
  const from = win.starts_on || ev.starts_on || null;
  const to = win.ends_on || ev.ends_on || from;
  const held = (date) => dates ? dates.includes(date) : (!from || date >= from) && (!to || date <= to);
  // An end at or before the start is the next morning: last night's session
  // can still be on after midnight.
  const overnight = Boolean(end) && end <= start;
  const lastNight = overnight && held(previousDate(local.date));
  if (lastNight && local.clock < end) return "running";
  if (!held(local.date)) return lastNight ? "ended" : null;
  if (local.clock < start) return "upcoming";
  if (!end) return "started_end_unknown";
  return overnight || local.clock < end ? "running" : "ended";
}

function wallClock(value) {
  if (typeof value !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value)) return null;
  return value.length === 5 ? `${value}:00` : value;
}

function previousDate(date) {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - 1);
  return day.toISOString().slice(0, 10);
}

// Only a stated offset makes a clock an instant; without one the browser would
// read it in the viewer's timezone.
function attestedInstant(value) {
  if (typeof value !== "string" || !/(?:Z|[+-]\d\d:\d\d)$/.test(value)) return null;
  const instant = new Date(value);
  return Number.isNaN(instant.getTime()) ? null : instant;
}

// The caller already has a server-approved occurrence on the selected date.
// Compare its start in the venue timezone, independent of display formatting
// or whether the stated end crosses midnight.
export function hasUpcomingEveningStart(event, date, now) {
  const window = event.time_window;
  const timezone = event.timezone || window?.timezone;
  if (event.recurrence?.occurrence_status === "unconfirmed") return false;
  if (window?.kind === "daily" || window?.kind === "occurrences") {
    const clock = window.local_start;
    if (typeof clock !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(clock)) return false;
    const startClock = clock.length === 5 ? clock + ":00" : clock;
    const localNow = venueLocalNow(now, timezone);
    return Boolean(localNow && startClock >= "17:00:00" &&
      (date > localNow.date || (date === localNow.date && startClock > localNow.clock)));
  }
  const start = event.starts_at || window?.starts_at;
  if (typeof start !== "string" || !/(?:Z|[+-]\d\d:\d\d)$/.test(start)) return false;
  const instant = new Date(start);
  if (!(instant > now)) return false;
  const localStart = venueLocalNow(instant, timezone);
  return Boolean(localStart && localStart.date === date && localStart.clock >= "17:00:00");
}

/**
 * Honest Pulse state from acquisition source health. `coverage:"covered"` only
 * means sources geographically cover the anchor — it does not prove collection
 * succeeded. Raw backend reason tokens never leak: this maps them to a small
 * state enum the UI turns into product copy.
 */
export function pulseHealthState(liveEvents, buckets, wovenStops = []) {
  if (!liveEvents) return "hidden";
  if (liveEvents.coverage === "uncovered") return "uncovered";
  // The query endpoint can finish without a usable supply result. This is a
  // verification failure, not a hidden view or evidence of an empty calendar.
  if (liveEvents.coverage === "unavailable") return "unavailable";
  if (liveEvents.coverage !== "covered") return "hidden";
  if (liveEvents.pending) return "pending";

  const health = liveEvents.acquisition && liveEvents.acquisition.source_health;
  const status = health && typeof health.status === "string" ? health.status : null;
  const result = health && typeof health.result === "string" ? health.result : null;
  const reasons = Array.isArray(health && health.reasons) ? health.reasons : [];
  // The route owns the woven event's full card, but it is still a verified
  // event. Hiding that duplicate must not turn the Live panel into "none".
  const empty = (!buckets || (buckets.tonight.length === 0 && buckets.thisWeek.length === 0)) &&
    !(Array.isArray(wovenStops) && wovenStops.some((stop) => stop?.is_live_event === true));

  // A shared day can arrive without events its sender saw. Nothing shown is
  // then neither a quiet calendar nor a failed source.
  if (empty && liveEvents.omitted_event_count > 0) return "omitted";
  if (status === "unavailable") return empty ? "unavailable" : "partial";
  if (status === "partial") return empty ? "unavailable" : "partial";
  if (!empty) return "ok";
  // Empty with healthy (or unknown legacy) collection: distinguish a genuinely
  // quiet calendar from "listings existed but none were reliable enough".
  if (result === "empty" && reasons.includes("all_event_evidence_rejected")) return "rejected_empty";
  if (status === "healthy" || result === "empty" || !health) return "soft_empty";
  return "unavailable";
}

/**
 * A FINISHED collection that shows nothing because selected sources failed.
 * Nothing shown is then no evidence that nothing is on, so the UI must say a
 * source failed — not that the calendar is quiet, and not that it is still
 * loading. Null while pending, when every source responded, or when accepted
 * events are shown (the partial note covers that). Counts are the server's.
 */
export function liveSourceFailure(liveEvents, buckets) {
  if (!liveEvents || liveEvents.coverage !== "covered" || liveEvents.pending || liveEvents.omitted_event_count > 0) return null;
  const health = liveEvents.acquisition && liveEvents.acquisition.source_health;
  if (!health || (health.status !== "unavailable" && health.status !== "partial")) return null;
  if (buckets && (buckets.tonight.length > 0 || buckets.thisWeek.length > 0)) return null;
  const selected = Number.isInteger(health.selected_source_count) ? health.selected_source_count : 0;
  const responding = Number.isInteger(health.responding_source_count) ? health.responding_source_count : 0;
  if (selected <= 0 || responding < 0 || responding >= selected) return null;
  return { selected, responding };
}

/**
 * Source attribution for the Pulse section. Prefers the plural `feeds[]`
 * (multi-source acquisition) over the backward-compatible singular `feed`, so
 * no event silently inherits a wrong single-feed label. Returns null when no
 * source identity is known (the line is hidden, never invented).
 */
export function pulseSourceLine(liveEvents) {
  const feeds = Array.isArray(liveEvents && liveEvents.feeds) && liveEvents.feeds.length
    ? liveEvents.feeds
    : liveEvents && liveEvents.feed
      ? [liveEvents.feed]
      : [];
  const parts = [];
  const seen = new Set();
  for (const feed of feeds) {
    const label = feed && typeof feed.label === "string" ? feed.label.trim() : "";
    if (!label || seen.has(label)) continue;
    seen.add(label);
    parts.push(feed.license ? `${label} · ${feed.license}` : label);
  }
  return parts.length ? parts.join(" · ") : null;
}

/**
 * Where a Live event's source link leads, in words. The feed label says who
 * LISTED the event (attribution); it is never the link text, because the URL is
 * source-owned and may open another site — an organizer's, and possibly only
 * its start page. The link names its destination host, and a site root says it
 * is a homepage rather than the event's page.
 *
 * Reads only the server's conservative classification
 * (server/pulse-sources/event-source-link.js); nothing is classified or rewritten
 * here. No classification — an unusable URL, or a day saved before the field
 * existed — means no link rather than a guess.
 */
export function eventSourceLink(ev, lang) {
  const href = typeof ev?.source_url === "string" ? ev.source_url : "";
  const host = typeof ev?.source_link_host === "string" ? ev.source_link_host.trim() : "";
  const kind = ev?.source_link_kind;
  if (!/^https?:\/\//i.test(href.trim()) || !host || (kind !== "page" && kind !== "site_home")) return null;
  const en = lang === "en";
  return {
    href,
    host,
    kind,
    text: kind === "site_home"
      ? en ? `Homepage: ${host} (not the event page)` : `Startsida: ${host} (inte evenemangssidan)`
      : host,
  };
}

import { TRUSTED_TIMEZONES } from "./place-timezones.mjs";
import { clockLabel, dayClock } from "./day-clock.mjs";
import { clockMinutes, EARLIEST_START } from "../../../shared/day-window.mjs";
import { stopTitleText } from "../../../shared/readable-name.mjs";

/**
 * What the hour the traveller must be done means for the day on screen, when
 * the day cannot keep it: an end that had passed when the day was built, and
 * events they chose that begin after it. A plan that runs a little over says so
 * with its times (day-clock.mjs).
 */
export function dayEndNotes(stops, time, lang = "en") {
  const sv = lang === "sv";
  const notes = [];
  if (clockMinutes(time?.plan_end_passed) !== null) {
    notes.push(sv ? `Din sluttid ${time.plan_end_passed} är för nära eller har passerat, så dagen har inget slut.`
      : `Your end time ${time.plan_end_passed} is too close or has passed, so this day has no end.`);
  }
  const end = clockMinutes(time?.plan_end);
  if (end === null || time?.timezone_known !== true || !TRUSTED_TIMEZONES.has(time.timezone_trust)) return notes;
  for (const stop of Array.isArray(stops) ? stops : []) {
    if (stop?.is_live_event !== true || !/T\d{2}:\d{2}/.test(String(stop.starts_at || ""))) continue;
    const at = localClock(stop.starts_at, time.timezone), name = stopTitleText(stop, lang);
    // After midnight belongs to the night of the same day.
    if (!at || !name || (clockMinutes(at) <= end && clockMinutes(at) >= 5 * 60)) continue;
    notes.push(sv ? `${name} börjar ${at}, efter din sluttid ${time.plan_end}.` : `${name} starts at ${at}, after your end time ${time.plan_end}.`);
  }
  return notes;
}

function localClock(instant, timeZone) {
  try {
    return new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(instant));
  } catch {
    return null;
  }
}

/** The existing clock decides whether the day runs late, including its rounding
 * and grace. Only give a time budget for a flexible final stop on that same day. */
export function finishAdvice(clock, lastStop, lang = 'en') {
  if (!clock?.over || !clock.done || !clock.end) return null;
  const end = clockMinutes(clock.end), done = clockMinutes(clock.done);
  if (end === null || done === null) return null;
  const sv = lang === 'sv';
  const next = done <= end ? (sv ? ' nästa dag' : ' the next day') : '';
  const headline = sv ? `Klar runt ${clock.done}${next}. Du valde ${clock.end}.`
    : `Finish around ${clock.done}${next}. You chose ${clock.end}.`;
  const arrival = clockMinutes(clock.times.at(-1));
  const left = arrival === null ? 0 : end - arrival;
  const flexible = lastStop && !lastStop.is_live_event && !lastStop.chosen_event;
  const detail = flexible && !next && left > 0
    ? sv ? `Du har cirka ${left} min på sista stoppet.` : `You have about ${left} min at the last stop.`
    : sv ? 'Se över stoppen eller ändra sluttiden.' : 'Review your stops or change the end time.';
  return { headline, detail };
}

/** Preview the latest earlier start offered by the hours picker. Use the same
 * clock as the line, including waits for doors. No grace after a chosen end. */
export function earlierStart({ stops, walks, date, now, start, end, local = null }) {
  const from = clockMinutes(start), until = clockMinutes(end);
  if (from === null || until === null || from >= until || !date || typeof now !== "string" ||
      !Array.isArray(stops) || stops.some(stop => !stop || stop.is_live_event || stop.chosen_event)) return null;
  // A build timestamp alone cannot tell us whether an hour today is still ahead.
  if (!local && date <= now.slice(0, 10)) return null;
  if (local && date < local.date) return null;
  const gone = local?.date === date ? clockMinutes(local.clock) : -1;
  if (gone === null) return null;
  for (let at = Math.floor((from - 1) / 30) * 30; at >= EARLIEST_START && at > gone; at -= 30) {
    const planStart = clockLabel(at);
    const plan = dayClock({ stops, walks, date, now, planStart, planEnd: end, strictEnd: true });
    const done = clockMinutes(plan?.done);
    if (done !== null && !plan.over && done >= at && done <= until) return { start: planStart, done: plan.done };
  }
  return null;
}

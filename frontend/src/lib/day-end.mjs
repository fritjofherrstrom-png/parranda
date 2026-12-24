import { TRUSTED_TIMEZONES } from "./place-timezones.mjs";
import { clockMinutes } from "../../../shared/day-window.mjs";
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

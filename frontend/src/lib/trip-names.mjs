/** What a trip and its days are called. */
import { countWord } from "./day-summary.mjs";

export const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);
export const tripDate = (dateIso, lang, options) =>
  new Date(`${dateIso}T00:00:00Z`).toLocaleDateString(lang === "sv" ? "sv-SE" : "en-GB", { ...options, timeZone: "UTC" });

/** "lördag", or "lördag 23 januari" when the trip has two of them. */
export function tripDayName(dateIso, dates, lang) {
  const weekday = tripDate(dateIso, lang, { weekday: "long" });
  return dates.filter((other) => tripDate(other, lang, { weekday: "long" }) === weekday).length > 1
    ? tripDate(dateIso, lang, { weekday: "long", day: "numeric", month: "long" }) : weekday;
}

export const tripPlace = (trip) => (trip.placeLabel || trip.place).split(",")[0].trim();

export function tripTitle(trip, lang) {
  const count = capital(countWord(trip.days.length, lang));
  return lang === "sv" ? `${count} dagar i ${tripPlace(trip)}` : `${count} days in ${tripPlace(trip)}`;
}

/** "A, B and C". */
export const listed = (words, and) => words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} ${and} ${words.at(-1)}`;

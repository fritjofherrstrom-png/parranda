// The days of the year when ordinary opening hours say least, whatever the
// country. Shared: the page names the day, the planner stops counting a weekly
// schedule as this day's hours.
const FEASTS = {
  "12-24": ["Julafton", "Christmas Eve"],
  "12-25": ["Juldagen", "Christmas Day"],
  "12-26": ["Annandag jul", "26 December"],
  "12-31": ["Nyårsafton", "New Year's Eve"],
  "01-01": ["Nyårsdagen", "New Year's Day"],
};

/** The feast's name on this ISO date, or null on any other day. */
export function feastName(date, lang = "en") {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  return FEASTS[date.slice(5)]?.[lang === "sv" ? 0 : 1] ?? null;
}

export const isFeastDay = (date) => feastName(date) !== null;

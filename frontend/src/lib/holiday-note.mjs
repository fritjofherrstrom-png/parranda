// The days of the year when ordinary opening hours say least, whatever the country.
const FEASTS = {
  "12-24": ["Julafton", "Christmas Eve"],
  "12-25": ["Juldagen", "Christmas Day"],
  "12-26": ["Annandag jul", "26 December"],
  "12-31": ["Nyårsafton", "New Year's Eve"],
  "01-01": ["Nyårsdagen", "New Year's Day"],
};
const list = value => (Array.isArray(value) ? value : []);

/**
 * What the shown date is called when places may keep other hours: one of the
 * feasts above, or a national public holiday the day's own Live answer names
 * (in the source's language). Null on an ordinary day. It says nothing about
 * any single place.
 */
export function holidayName(date, live, lang) {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const feast = FEASTS[date.slice(5)];
  if (feast) return feast[lang === "en" ? 1 : 0];
  const rows = [live?.tonight, live?.this_week, live?.browse?.tonight?.more, live?.browse?.this_week?.more].flatMap(list);
  const row = rows.find(({ calendar_fact: fact, starts_on: from, ends_on: to } = {}) =>
    fact?.kind === "public_holiday" && fact.scope === "national" && typeof from === "string" && from <= date && date <= (to || from));
  const title = typeof row?.title === "string" ? row.title.trim() : "";
  return title && title.length <= 80 ? title : null;
}

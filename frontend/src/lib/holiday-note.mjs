import { feastName } from "../../../shared/feast-days.mjs";

const list = value => (Array.isArray(value) ? value : []);

/**
 * What the shown date is called when places may keep other hours: one of the
 * shared feast days or the planned country's own, or a national public holiday the day's own Live answer names
 * (in the source's language). Null on an ordinary day. It says nothing about
 * any single place.
 */
export function holidayName(date, live, lang, country = null) {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const feast = feastName(date, lang, country);
  if (feast) return feast;
  const rows = [live?.tonight, live?.this_week, live?.browse?.tonight?.more, live?.browse?.this_week?.more].flatMap(list);
  const row = rows.find(({ calendar_fact: fact, starts_on: from, ends_on: to } = {}) =>
    fact?.kind === "public_holiday" && fact.scope === "national" && typeof from === "string" && from <= date && date <= (to || from));
  const title = typeof row?.title === "string" ? row.title.trim() : "";
  return title && title.length <= 80 ? title : null;
}

// When a day may start and when the traveller must be done: a train to catch, a
// table booked, a plane that lands at two. Local clock times at the place, on the
// planned date. Shared by the page and the server; nothing here is a guess.
const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;
export const EARLIEST_START = 6 * 60;
/** Under an hour there is no walk to plan. */
export const SHORTEST_WINDOW = 60;

export const clockMinutes = value => {
  const match = CLOCK.exec(typeof value === "string" ? value : "");
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
};

/** `{ start, end }` with either side null when open, or null when there is no usable window. */
export function normalizeDayWindow(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (Object.keys(value).some(key => key !== "start" && key !== "end")) return null;
  const { start = null, end = null } = value;
  const from = start === null ? null : clockMinutes(start), to = end === null ? null : clockMinutes(end);
  if ((start !== null && (from === null || from < EARLIEST_START)) || (end !== null && to === null)) return null;
  if (from === null && to === null) return null;
  if (to !== null && to - (from ?? EARLIEST_START) < SHORTEST_WINDOW) return null;
  return { start, end };
}

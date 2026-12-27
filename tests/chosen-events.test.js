"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { choiceId, chosenStop, placeChosenEvents, planIdOf, takesEvening } = require("../server/planner/chosen-events");

const DATE = "2026-12-28", TZ = "Europe/Lisbon";
const event = (overrides = {}) => ({
  id: "e1", title: "Fado in the chapel", category: "music", kind: "dated", days: [DATE], starts_on: DATE, ends_on: null, time: "15:00", end_time: "16:00", times: null,
  venue: "Capela", address: "Rua A 1", lat: 38.712, lng: -9.13, price: null, url: "https://venue.example/fado", source_label: "Venue", tickets: null, checked_at: "2026-12-26T10:00:00.000Z", ...overrides,
});
const stopOf = (overrides, date = DATE) => { const row = event(overrides); return chosenStop(row, { id: choiceId(planIdOf(row.id), date), date, timezone: TZ }); };
const place = (id, type, lat, extra = {}) => ({ id, label: id, type, lat, lng: -9.13, daypart: "midday", ...extra });
const hours = (opens, closes) => ({ selected_day_hours: { status: "known", all_day: false, windows: [{ opens, closes }], date: DATE, timezone: TZ, source_url: "https://place.example/hours", observed_at: "2026-12-26T10:00:00.000Z" } });
const dayOf = (stops) => {
  const route = { main_stops: stops, map_route_points: stops.map(({ label, lat, lng }, index) => ({ label, lat, lng, role: index ? "stop" : "first-stop" })), daypart_arc: stops.map((stop) => stop.daypart) };
  return { day: { date: DATE, primary_route: route }, route };
};
const order = (result) => result.route.main_stops.map((stop) => stop.id);

const day = [place("museum", "museum", 38.71), place("lunch", "restaurant", 38.711), place("church", "church", 38.713), place("view", "viewpoint", 38.715), place("dinner", "restaurant", 38.716, { daypart: "evening" })];

test("a chosen event stands where its own hour puts it, and the day keeps its order", () => {
  const afternoon = stopOf({});
  const result = placeChosenEvents({ ...dayOf(day), events: [afternoon] });
  const ids = order(result);
  assert.deepEqual(ids.filter((id) => id !== afternoon.id), day.map((stop) => stop.id));
  assert.ok(ids.indexOf(afternoon.id) > ids.indexOf("lunch") && ids.indexOf(afternoon.id) < ids.indexOf("dinner"), ids.join());
  assert.equal(result.route.main_stops[ids.indexOf(afternoon.id)].daypart, "afternoon");

  const night = stopOf({ id: "e2", time: "20:30", end_time: null });
  assert.equal(order(placeChosenEvents({ ...dayOf(day), events: [night] })).at(-1), night.id);
  const early = stopOf({ id: "e3", time: "09:00", end_time: "10:00", category: "tour" });
  assert.equal(order(placeChosenEvents({ ...dayOf(day), events: [early] }))[0], early.id);
});

test("an evening event leaves the morning where it was", () => {
  const show = stopOf({ id: "e4", time: "19:30", end_time: "21:30" });
  const sights = [place("museum", "museum", 38.71), place("lunch", "restaurant", 38.711), place("church", "church", 38.713), place("view", "viewpoint", 38.715)];
  const { route } = placeChosenEvents({ ...dayOf(sights), events: [show] });
  assert.equal(route.main_stops.at(-1).id, show.id);
  assert.equal(route.main_stops[0].daypart, "morning", "a free afternoon does not push the day to noon");
});

test("the map follows the stops, and what was given is not changed", () => {
  const given = dayOf(day), before = structuredClone(given);
  const { route } = placeChosenEvents({ ...given, events: [stopOf({})] });
  assert.deepEqual(given, before);
  assert.deepEqual(route.map_route_points.map(({ label, lat, lng }) => [label, lat, lng]), route.main_stops.map(({ label, lat, lng }) => [label, lat, lng]));
  assert.deepEqual(route.map_route_points.map(({ role }) => role), ["first-stop", "stop", "stop", "stop", "stop", "stop"]);
  assert.equal(route.daypart_arc.length, 6);
});

test("an event that is over before the day can be there is refused by name", () => {
  const gone = stopOf({ time: "10:00", end_time: "11:00" }), later = stopOf({ id: "e2", time: "20:00", end_time: null });
  const result = placeChosenEvents({ ...dayOf(day), events: [gone, later], startMinute: 14 * 60 });
  assert.deepEqual(result.refused, [{ id: gone.live_occurrence_id, reason: "event_over_before_arrival" }]);
  assert.deepEqual(result.placed.map((stop) => stop.id), [later.id]);
});

test("a place the event leaves no opening hours for makes way, unless it is kept", () => {
  const stops = [place("gallery", "gallery", 38.71, hours("12:00", "16:00")), place("lunch", "restaurant", 38.711), place("park", "park", 38.712)];
  const matinee = stopOf({ time: "13:30", end_time: "16:30", category: "stage" });
  const freed = placeChosenEvents({ ...dayOf(stops), events: [matinee], startMinute: 13 * 60 });
  assert.ok(!order(freed).includes("gallery"));
  const kept = placeChosenEvents({ ...dayOf(stops), events: [matinee], startMinute: 13 * 60, protectedIds: ["gallery"] });
  assert.ok(order(kept).includes("gallery"));
});

test("only an event with a place, and an hour or a run of days, can be a stop", () => {
  assert.equal(stopOf({ lat: null, lng: null }), null);
  assert.equal(stopOf({ time: null }), null);
  assert.equal(stopOf({ tickets: "sold_out" }), null);
  const show = stopOf({ kind: "running", time: null, end_time: null, starts_on: "2026-11-01", ends_on: "2027-02-14", category: "exhibition" });
  assert.deepEqual([show.starts_at, show.time_window.kind, show.ends_on], [null, "period", "2027-02-14"]);
  const night = stopOf({ time: "23:00", end_time: "03:00" });
  assert.deepEqual([night.starts_at, night.ends_at], ["2026-12-28T23:00:00.000Z", "2026-12-29T03:00:00.000Z"]);
  const byDay = stopOf({ time: null, end_time: null, times: { [DATE]: { time: "18:30", end_time: null } } });
  assert.equal(byDay.time_window.local_start, "18:30");
  assert.ok(stopOf({ title: "x".repeat(20).concat(" ").repeat(10) }).label.length <= 120);
});

test("an event from four in the afternoon on is the evening's", () => {
  assert.equal(takesEvening([stopOf({})]), false);
  assert.equal(takesEvening([stopOf({ time: "19:00", end_time: null })]), true);
});

test("an event brings no other new stops into the day", async () => {
  const { compose, record, rows } = require("./helpers/day-composition-fixtures");
  const records = [record("table", "restaurant", 0), ...rows("museum", "museum", 3, 1), record("park", "park", 5), ...rows("bar", "wine-bar", 3, 6), ...rows("church", "church", 3, 9)];
  const first = await compose(records, ["food", "culture"]);
  const standing = first.stops.slice(0, 4).map((stop) => stop.id);
  const row = event({ id: "e9", days: ["2026-10-22"], starts_on: "2026-10-22", time: "20:00", end_time: null, lat: 55.601, lng: 13 });
  const show = chosenStop(row, { id: choiceId(planIdOf(row.id), "2026-10-22"), date: "2026-10-22", timezone: "Europe/Stockholm" });
  const next = await compose(records, ["food", "culture"], { chosenEvents: [show], standingStopIds: standing, pinnedStopIds: standing });
  assert.deepEqual(next.stops.map((stop) => stop.id).sort(), [...standing, show.id].sort());
});

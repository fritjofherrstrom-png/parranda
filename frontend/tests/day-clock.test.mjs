import test from "node:test";
import assert from "node:assert/strict";
import { dayClock, dayClockNote, stopDayparts } from "../src/lib/day-clock.mjs";
import { routeIsEvening } from "../src/lib/route-context-view.mjs";

const stop = (type, extra = {}) => ({ type, ...extra });
const open = (opens, closes) => ({ selected_day_hours: { status: "known", all_day: false, windows: [{ opens, closes }] } });
const now = "2027-01-09T14:52:00";
const tomorrow = { date: "2027-01-10", now };

test("another day gets a start that puts its meals at mealtimes", () => {
  const clock = dayClock({ ...tomorrow, stops: [stop("restaurant"), stop("church"), stop("bridge")], walks: [0, 12, 5] });
  assert.deepEqual(clock, { start: "11:30", suggested: true, times: ["11:30", "12:40", "13:10"], stay: [15, 60] });
  assert.equal(dayClock({ ...tomorrow, stops: [stop("museum"), stop("restaurant")], walks: [0, 10] }).start, "10:15");
});

test("a stated opening hour moves the start, and one that cannot be kept leaves no times", () => {
  const stops = (hours) => [stop("viewpoint"), stop("museum", hours)];
  assert.equal(dayClock({ ...tomorrow, stops: stops(open("12:00", "17:00")), walks: [0, 10] }).start, "11:45");
  assert.equal(dayClock({ ...tomorrow, stops: stops({ selected_day_hours: { status: "closed" } }), walks: [0, 10] }), null);
  assert.equal(dayClock({ date: "2027-01-09", now, stops: stops(open("10:00", "15:00")), walks: [0, 10] }), null);
});

test("two meals never share one mealtime", () => {
  assert.equal(dayClock({ ...tomorrow, stops: [stop("restaurant"), stop("restaurant")], walks: [0, 5] }).times.join(), "11:30,18:00", "lunch and dinner");
  assert.equal(dayClock({ ...tomorrow, stops: [stop("restaurant"), stop("restaurant"), stop("restaurant")], walks: [0, 5, 5] }), null, "no third mealtime");
});

test("today starts now, in the place's own time", () => {
  const clock = dayClock({ date: "2027-01-09", now, stops: [stop("park"), stop("cafe")], walks: [4, 9] });
  assert.deepEqual(clock, { start: "14:50", suggested: false, times: ["14:55", "15:45"], stay: [35, 40] });
  assert.equal(dayClock({ date: "2027-01-09", now: "2027-01-09T17:30:00", stops: [stop("park"), stop("museum")], walks: [4, 9] }).times[1], "18:25");
});

test("nothing is guessed from a missing walk, clock, date or a past day", () => {
  const stops = [stop("park"), stop("cafe")];
  for (const input of [{ walks: [0, null] }, { walks: [0] }, { now: null }, { date: null }, { date: "2027-01-08" },
    { stops: [stop("park"), stop("cafe", { is_live_event: true })] }]) {
    assert.equal(dayClock({ ...tomorrow, stops, walks: [0, 5], ...input }), null);
  }
});

test("an evening day stays in the evening", () => {
  const stops = [stop("restaurant", { daypart: "evening" }), stop("bar", { daypart: "evening" })];
  assert.equal(dayClock({ ...tomorrow, stops, walks: [0, 6] }).start, "17:30");
});

test("a start the reader gave stands, and a door about to open is waited for", () => {
  const opens = (time) => ({ status: "known", all_day: false, windows: [{ opens: time, closes: "18:00" }] });
  const day = (time) => dayClock({ ...tomorrow, planStart: "09:00", walks: [0, 5, 5],
    stops: [stop("viewpoint"), stop("museum", { selected_day_hours: opens(time) }), stop("park")] });
  assert.deepEqual(day("10:00").times, ["09:00", "10:00", "11:20"]);
  assert.equal(day("13:00"), null, "half a day before a closed door is no plan");
});

test("a bar that comes first is not reached at ten in the morning", () => {
  const day = (bar) => dayClock({ ...tomorrow, planStart: "10:00", walks: [0, 5], stops: [stop("bar", bar), stop("bar")] });
  assert.deepEqual(day({}).times, ["17:00", "18:05"]);
  const open = { selected_day_hours: { status: "known", all_day: false, windows: [{ opens: "09:00", closes: "23:00" }] } };
  assert.equal(day(open).times[0], "10:00", "its own hours say that it is open");
});

test("two museums before lunch get a morning start, whatever the day calls its hours", () => {
  const hours = (opens, closes) => ({ status: "known", all_day: false, windows: [{ opens, closes }] });
  const stops = [stop("viewpoint", { daypart: "midday" }), stop("monument", { daypart: "midday" }),
    stop("museum", { daypart: "midday", selected_day_hours: hours("10:00", "20:00") }), stop("museum", { daypart: "midday", selected_day_hours: hours("10:00", "21:00") }),
    stop("restaurant", { daypart: "afternoon", selected_day_hours: hours("09:00", "24:00") })];
  const clock = dayClock({ ...tomorrow, stops, walks: [0, 10, 7, 8, 16] });
  assert.deepEqual([clock.start, clock.times.at(-1)], ["09:30", "13:10"]);
  assert.deepEqual(stopDayparts(stops, clock), ["morning", "morning", "morning", "midday", "midday"]);
});

test("the note says what the times assume", () => {
  assert.equal(dayClockNote({ start: "11:30", suggested: true, times: [], stay: [15, 60] }, "sv"),
    "Börja gärna 11:30. Tiderna är ungefärliga och räknar med 15–60 min per stopp.");
  assert.equal(dayClockNote({ start: "14:50", suggested: false, times: [], stay: [30, 30] }, "en"),
    "Times are approximate from 14:50 and allow 30 min per stop.");
  assert.equal(dayClockNote(null, "sv"), "");
});

test("a heading never calls 19:50 afternoon", () => {
  const stops = [stop("monument", { daypart: "midday" }), stop("museum", { daypart: "midday" }), stop("restaurant", { daypart: "afternoon" })];
  const late = dayClock({ date: "2027-01-09", now: "2027-01-09T16:35:00", stops, walks: [0, 12, 13] });
  assert.deepEqual(late.times, ["16:35", "17:00", "18:30"]);
  assert.deepEqual(stopDayparts(stops, { ...late, times: ["16:35", "17:00", "19:50"] }), ["afternoon", "afternoon", "evening"]);
  // Where the two agree, and where there is no clock, the day's own words stand.
  assert.deepEqual(stopDayparts(stops, { ...late, times: ["11:30", "12:00", "14:20"] }), ["midday", "midday", "afternoon"]);
  assert.deepEqual(stopDayparts(stops, null), ["midday", "midday", "afternoon"]);
  assert.deepEqual(stopDayparts([stop("park"), stop("cafe")], null), ["", ""]);
});

test("dinner at six stands under the evening, and a stop without a daypart never repeats a heading", () => {
  const day = (...parts) => parts.map((daypart) => stop("restaurant", daypart ? { daypart } : {}));
  // Ko Lanta, 1 January 2027: a café put in where there was one table too many, and dinner at 18:00 under a second "Afternoon".
  const lanta = day("midday", "midday", "afternoon", null, "afternoon");
  assert.deepEqual(stopDayparts(lanta, { times: ["12:15", "12:50", "14:10", "15:10", "18:00"] }), ["midday", "midday", "afternoon", "afternoon", "evening"]);
  assert.deepEqual(stopDayparts(lanta, null), ["midday", "midday", "afternoon", "afternoon", "afternoon"]);
  // The day's own words stand until half past five.
  assert.deepEqual(stopDayparts(day("midday", "afternoon", "afternoon"), { times: ["14:20", "15:30", "17:25"] }), ["midday", "afternoon", "afternoon"]);
  assert.deepEqual(stopDayparts(day("midday", "afternoon", "afternoon"), { times: ["12:15", "15:30", "17:30"] }), ["midday", "afternoon", "evening"]);
  // One the plan has no words for goes with the stop before it while its time allows, otherwise by the clock.
  assert.deepEqual(stopDayparts(day("midday", null, "afternoon"), { times: ["12:00", "14:20", "15:10"] }), ["midday", "midday", "afternoon"]);
  assert.deepEqual(stopDayparts(day(null, "afternoon"), { times: ["11:30", "15:00"] }), ["midday", "afternoon"]);
  assert.deepEqual(stopDayparts(day("afternoon", null, "afternoon"), { times: [null, null, "15:00"] }), ["afternoon", "afternoon", "afternoon"]);
  assert.deepEqual(stopDayparts(day(null, "afternoon"), null), ["", "afternoon"]);
});

test("a day is called an evening only when every place in it is planned for one", () => {
  const route = (...parts) => ({ main_stops: parts.map((daypart) => ({ daypart })) });
  assert.equal(routeIsEvening(route("evening", "evening")), true);
  assert.equal(routeIsEvening(route("afternoon", "evening")), false);
  assert.equal(routeIsEvening({ main_stops: [{ daypart: null }, { is_live_event: true, daypart: "evening" }] }), false);
  assert.equal(routeIsEvening(null), false);
});

test("regular hours beside an unconfirmed holiday count as stated hours", () => {
  const holiday = (ordinary_status, ...ordinary_windows) => ({ selected_day_hours: { status: "unknown", uncertainty: "holiday_exceptions", ordinary_status, ordinary_windows } });
  const dinner = stop("restaurant", holiday("known", { opens: "17:00", closes: "22:00" }));
  assert.equal(dayClock({ ...tomorrow, stops: [stop("viewpoint"), dinner], walks: [0, 8] }).times[1] >= "17:00", true);
  assert.equal(dayClock({ ...tomorrow, stops: [stop("viewpoint"), stop("museum", holiday("closed"))], walks: [0, 8] }), null);
});

test("a dinner kept for the evening is never timed in the afternoon, and the small hours have no clock", () => {
  const today = (time, stops) => dayClock({ date: "2027-01-09", now: `2027-01-09T${time}:00`, stops, walks: stops.map(() => 5) });
  const day = [stop("restaurant", { daypart: "midday" }), stop("museum", { daypart: "midday" }), stop("restaurant", { daypart: "evening" })];
  assert.deepEqual(today("12:00", day).times, ["12:05", "13:10", "18:00"]);
  assert.equal(today("16:00", [stop("museum"), stop("restaurant", { daypart: "evening" })]).times[1], "18:00");
  assert.equal(today("01:00", [stop("restaurant", { daypart: "evening" }), stop("bar", { daypart: "evening" })]), null);
});

test("a day without a table says when lunchtime comes, and only then", async () => {
  const { lunchGap } = await import("../src/lib/day-clock.mjs");
  const day = [stop("museum"), stop("church"), stop("park"), stop("gallery")];
  const clock = dayClock({ ...tomorrow, stops: day, walks: [0, 10, 10, 10] });
  const gap = lunchGap(day, clock);
  assert.ok(gap.before > 0 && gap.at >= "11:30" && gap.at <= "13:45", JSON.stringify([clock.times, gap]));
  assert.equal(lunchGap(day.with(gap.before, stop("cafe")), clock), null, "a café at noon feeds you");
  assert.equal(lunchGap(day, { ...clock, times: ["15:00", "16:00", "17:00", "18:00"] }), null);
  assert.equal(lunchGap(day, null), null);
});

const chosen = (category, start, end = null) => stop("event", { is_live_event: true, chosen_event: { category }, time_window: { local_start: start, local_end: end } });

test("an event the reader chose stands at its own hour, and the day is laid around it", () => {
  const clock = dayClock({ ...tomorrow, stops: [stop("museum"), chosen("music", "15:00", "16:00"), stop("church")], walks: [0, 10, 5] });
  assert.equal(clock.times[1], "15:00");
  assert.equal(clock.times[2], "16:05", "it lasts as long as its page says");
  const show = dayClock({ ...tomorrow, stops: [stop("museum"), stop("restaurant"), chosen("stage", "19:00")], walks: [0, 10, 10] });
  assert.equal(show.times[2], "19:00");
  const both = [stop("museum"), stop("restaurant"), stop("church"), stop("restaurant"), chosen("stage", "18:30")];
  const early = dayClock({ ...tomorrow, stops: both, walks: [0, 10, 10, 10, 10] });
  assert.deepEqual(early.times.slice(3), ["17:20", "18:30"], "dinner before the show is an early one, and ends in time");
});

test("an event that cannot be reached in time says so beside its stop, and keeps its hour", () => {
  const today = dayClock({ date: "2027-01-09", now, stops: [stop("museum"), chosen("music", "15:00", "16:00")], walks: [0, 20] });
  assert.equal(today.hours[1]?.status, "begun");
  assert.equal(today.hours[0], null);
});

test("an evening event leaves the afternoon free instead of moving the morning to noon", () => {
  const stops = [stop("museum"), stop("church"), stop("restaurant"), stop("square"), chosen("stage", "19:30")];
  const clock = dayClock({ ...tomorrow, stops, walks: [0, 8, 8, 8, 8] });
  assert.ok(clock.start <= "10:15", clock.start);
  assert.equal(clock.times.at(-1), "19:30");
});

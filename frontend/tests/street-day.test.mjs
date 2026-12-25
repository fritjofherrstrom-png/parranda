/** The day on the street, as pure arithmetic and text (no DOM, no network). */
import test from "node:test";
import assert from "node:assert/strict";
import { retimeDay, stopDayparts } from "../src/lib/day-clock.mjs";
import { dayAsText, placeClock, readStreetMarks, stopByTheClock, streetLine, timesDiffer } from "../src/lib/street-day.mjs";
import { mapsDirectionsToUrl, mapsNearbyUrl, mapsWalkToUrl } from "../src/lib/maps-links.mjs";
import { stopArrivalNote } from "../src/lib/stop-card-facts.mjs";

const date = "2027-01-09";
const stop = (id, type, extra = {}) => ({ id, label: `Stop ${id}`, type, lat: 50, lng: 10, ...extra });
const open = (opens, closes) => ({ selected_day_hours: { status: "known", all_day: false, windows: [{ opens, closes }] } });
const leg = (minutes) => ({ minutes, km: Math.round((minutes / 12) * 10) / 10 });
const core = [stop("a", "park"), stop("b", "museum", { lat: 50.01, ...open("10:00", "17:00") }), stop("c", "cafe", { lat: 50.02 }), stop("d", "viewpoint", { lat: 50.03 })];
const legs = [null, leg(16), leg(16), leg(16)];
const built = { core, legs, date, now: `${date}T11:00:00` };

test("walking to a stop starts at the phone, and the way back leaves the travel mode to Maps", () => {
  const walk = new URL(mapsWalkToUrl({ lat: 50.1, lng: 10.2 }));
  assert.equal(walk.pathname, "/maps/dir/");
  assert.deepEqual(Object.fromEntries(walk.searchParams), { api: "1", destination: "50.1,10.2", travelmode: "walking" });
  assert.equal(mapsWalkToUrl({ lat: 91, lng: 0 }), null);
  assert.equal(mapsWalkToUrl(null), null);
  assert.deepEqual(Object.fromEntries(new URL(mapsDirectionsToUrl("Hotel Å & B, Lyon")).searchParams), { api: "1", destination: "Hotel Å & B, Lyon" });
  assert.deepEqual(Object.fromEntries(new URL(mapsDirectionsToUrl({ lat: 1, lng: 2 })).searchParams), { api: "1", destination: "1,2" });
  assert.equal(mapsDirectionsToUrl("  "), null);
  assert.deepEqual(Object.fromEntries(new URL(mapsNearbyUrl("public toilet")).searchParams), { api: "1", query: "public toilet" });
});

test("the place's clock needs a trusted timezone", () => {
  const time = { timezone: "Asia/Tokyo", timezone_known: true, timezone_trust: "resolver_attested" };
  const at = Date.parse("2027-01-09T15:30:00Z");
  assert.deepEqual(placeClock(time, at), { date: "2027-01-10", clock: "00:30" });
  for (const bad of [null, {}, { ...time, timezone: null }, { ...time, timezone_known: false }, { ...time, timezone_trust: "guess" }, { ...time, timezone: "Not/AZone" }]) {
    assert.equal(placeClock(bad, at), null);
  }
});

test("times from now cover only what is ahead and say when closing leaves no room", () => {
  const plan = streetLine(built);
  assert.deepEqual(plan.clock.times, ["11:00", "11:55", "13:25", "14:20"]);
  const late = streetLine({ ...built, timesFrom: { at: "16:10", stop: "b", walk: 16 } });
  assert.deepEqual(late.clock.times, [null, "16:25", "17:55", "18:50"]);
  assert.equal(late.from, 1);
  assert.deepEqual(late.clock.hours, [null, { status: "ended" }, null, null]);
  assert.equal(stopArrivalNote({ ...core[1], arrival_hours: late.clock.hours[1] }, "sv").text, "Besöket hinns inte före stängning");
  assert.deepEqual(plan.plan, late.plan, "the plan's own times are still there to go back to");
  assert.deepEqual(streetLine({ ...built, timesFrom: { at: "16:10", stop: "gone", walk: 0 } }).clock, plan.plan, "a mark for another day's stop changes nothing");
});

test("an early arrival names the opening, and a dinner kept for the evening stays there", () => {
  const stops = [stop("m", "museum", open("10:00", "17:00")), stop("p", "park"), stop("r", "restaurant", { daypart: "evening" })];
  const early = retimeDay({ stops, walks: [0, 5, 5], start: "09:00" });
  assert.deepEqual(early.hours[0], { status: "opens_later", opens: "10:00" });
  assert.deepEqual(early.times, ["09:00", "10:20", "18:00"], "dinner waits for the evening");
  assert.equal(retimeDay({ stops, walks: [0, 5, 5], start: "09:00", planned: ["15:00", "16:20", "18:10"] }).times[2], "18:10");
  assert.equal(retimeDay({ stops, walks: [0, 5, 5], start: "01:00" }), null);
  // The end given to the day is counted again when a stop is left out.
  const late = { stops, walks: [0, 5, 5], start: "12:00", planEnd: "18:30" };
  assert.equal(retimeDay(late).over, true);
  assert.deepEqual([retimeDay({ ...late, skipped: (index) => index === 2 }).over, retimeDay({ ...late, skipped: (index) => index === 2 }).done], [false, "14:00"]);
  assert.deepEqual(retimeDay({ stops, walks: [0, null, 5], start: "12:00" }).times, ["12:00", null, null]);
});

test("a stop reached after midnight is still the evening", () => {
  const stops = [stop("r", "restaurant", { daypart: "evening" }), stop("b", "bar", { daypart: "evening" })];
  const clock = retimeDay({ stops, walks: [0, 10], start: "23:20" });
  assert.deepEqual(clock.times, ["23:20", "00:30"]);
  assert.deepEqual(stopDayparts(stops, clock), ["evening", "evening"]);
  assert.deepEqual(stopDayparts([{ daypart: "evening" }, { daypart: "evening" }], { times: [null, "15:00"] }), ["afternoon", "afternoon"]);
});

test("a skipped stop leaves the times and is walked past, never timed or dropped", () => {
  const line = streetLine({ ...built, skipped: new Set(["b"]) });
  assert.equal(line.legs.length, core.length);
  assert.deepEqual(line.active, [0, 2, 3]);
  assert.equal(line.legs[1], null);
  // 2.2 km as the crow flies by 1.22, as the server estimates; never more than by way of the skipped stop.
  assert.deepEqual(line.legs[2], { km: 2.7, minutes: 32 });
  assert.deepEqual(line.clock.times, ["11:00", null, "12:10", "13:05"]);
  assert.equal(line.clock.start, line.plan.start);
  const first = streetLine({ ...built, startLeg: { km: 0.5, minutes: 6, label: "Start" }, skipped: new Set(["a"]) });
  assert.deepEqual([first.lead.minutes, first.lead.label, first.legs[1]], [22, "Start", null]);
  assert.equal(first.clock.times[0], null);
});

test("a Live day has no other times to count", () => {
  assert.equal(streetLine({ ...built, live: true, timesFrom: { at: "12:00", stop: "a", walk: 0 } }).clock, null);
});

test("without Follow the times go on from the stop they have reached", () => {
  const line = streetLine(built);
  assert.equal(stopByTheClock(line, "10:30"), 0);
  assert.equal(stopByTheClock(line, "13:40"), 2);
  assert.equal(stopByTheClock(streetLine({ ...built, skipped: new Set(["c"]) }), "13:50"), 3);
  assert.equal(timesDiffer(line.clock, line.clock), false);
  assert.equal(timesDiffer(line.clock, streetLine({ ...built, timesFrom: { at: "11:05", stop: "a", walk: 0 } }).clock), false);
  assert.equal(timesDiffer(line.clock, streetLine({ ...built, timesFrom: { at: "11:20", stop: "a", walk: 0 } }).clock), true);
});

test("stored marks belong to one date and are read strictly", () => {
  const value = { date, skipped: ["a", "a", 4, ""], timesFrom: { at: "14:20", stop: "b", walk: 5 } };
  assert.deepEqual(readStreetMarks(value, date), { date, skipped: ["a"], timesFrom: { at: "14:20", stop: "b", walk: 5 } });
  assert.deepEqual(readStreetMarks(value, "2027-01-10"), { date: "2027-01-10", skipped: [], timesFrom: null });
  assert.equal(readStreetMarks({ ...value, timesFrom: { at: "25:00", stop: "b", walk: 5 } }, date).timesFrom, null);
  assert.deepEqual(readStreetMarks("junk", date).skipped, []);
});

test("the text carries place, date, order, time, address, hours and link", () => {
  const stops = [stop("a", "museum", { address: "Storgatan 1", ...open("10:00", "17:00") }), stop("b", "cafe"), stop("c", "park")];
  const text = dayAsText({ lang: "sv", place: "Testville", date, stops, timeOf: (s) => ({ a: "11:00", c: "13:00" })[s.id], skipped: new Set(["b"]), mapsPlaceContext: "Testville" });
  assert.equal(text, [
    "Testville · lördag 9 januari 2027", "",
    "1. Stop a · ca 11:00", "Storgatan 1", "Öppettider den dagen: 10:00–17:00",
    "https://www.google.com/maps/search/?api=1&query=Stop+a%2C+Storgatan+1%2C+Testville", "",
    "2. Stop b · hoppas över i dag", "Öppettider saknas för den valda dagen", "https://www.google.com/maps/search/?api=1&query=Stop+b%2C+Testville", "",
    "3. Stop c · ca 13:00", "https://www.google.com/maps/search/?api=1&query=Stop+c%2C+Testville",
  ].join("\n"));
  assert.match(dayAsText({ lang: "en", place: null, date, stops, timeOf: () => null }), /^My day · Saturday,? 9 January 2027\n/);
});

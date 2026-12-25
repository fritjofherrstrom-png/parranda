import assert from "node:assert/strict";
import test from "node:test";
import { SAVED_KEY, buildSavedEntry } from "../src/lib/anywhere-storage.mjs";
import { isoDateFromOffset as date, tripDates } from "../src/lib/anywhere-payload.mjs";
import { decodeShareParams } from "../src/lib/anywhere-share.mjs";
import { routeForInput } from "../src/lib/landing-routing.mjs";
import { tripDayName, tripTitle } from "../src/lib/trip-names.mjs";
import { TRIPS_KEY, addTrip, adoptSavedDays, resumedTrip, retryTrip, askAgain, daysToBuild, daysToChange, markTripDay, newTrip, putTripDay, putTripPlan, readSavedDays, readTrip, readTrips, removeTrip, tripDaysField } from "../src/lib/trip-store.mjs";

const memory = (values = {}, fails = () => false) => {
  const map = new Map(Object.entries(values).map(([key, value]) => [key, JSON.stringify(value)]));
  return { getItem: (key) => map.get(key) ?? null, setItem: (key, value) => { if (fails(key)) throw new Error("quota"); map.set(key, value); }, raw: map };
};
const day = (offset, { ids = ["a"], inputs = {}, place = "Testville", ...rest } = {}) => ({ ...buildSavedEntry({ place, dateIso: date(offset), savedAt: "2026-08-20T12:00:00Z",
  safeResponse: { days: [{ date: date(offset), primary_route: { main_stops: ids.map((id) => ({ id })) } }] }, classification: { status: "composed" },
  inputs: { place, mode: "typed", selected: ["culture"], walkKey: "balanced", ...inputs } }), ...rest });
const trip = (from = 3, to = 6, extra = {}) => newTrip({ key: "t1", place: "Testville", ask: { selected: ["culture"] }, dates: tripDates(date(from), date(to)), ...extra });

test("the days of a trip push no other saved day out, and the trip holds no position", () => {
  const store = memory({ [SAVED_KEY]: Array.from({ length: 12 }, (_, i) => day(20 + i, { place: "Elsewhere" })) });
  addTrip(store, trip(3, 10));
  for (let offset = 3; offset <= 10; offset += 1) assert.ok(putTripDay(store, "t1", day(offset)));
  assert.equal(readSavedDays(store).length, 20);
  assert.ok(readTrip(store, "t1").days.every((slot) => slot.entryId));
  assert.doesNotMatch(store.raw.get(TRIPS_KEY), /"(lat|lng|coords|safeResponse)"/);
});

test("a changed day takes the place of the one it was, also when its identity changed", () => {
  const store = memory();
  addTrip(store, trip());
  putTripDay(store, "t1", day(3));
  putTripDay(store, "t1", day(4));
  const later = day(3, { ids: ["b"], inputs: { dayWindow: { start: "12:00", end: null }, walkKey: "calm" } });
  putTripDay(store, "t1", later);
  assert.deepEqual(readSavedDays(store).map((entry) => entry.id).sort(), [later.id, day(4).id].sort());
  assert.equal(readTrip(store, "t1").days[0].entryId, later.id);
  assert.deepEqual(readTrip(store, "t1").days[0].dayWindow, { start: "12:00", end: null });
  assert.equal(putTripDay(store, "t1", day(9)), null, "a date outside the trip is not its day");
});

test("what another tab saved since stays, and what cannot be written is said and undone", () => {
  let full = null;
  const store = memory({ [SAVED_KEY]: [day(30)] }, (key) => key === full);
  addTrip(store, trip());
  store.setItem(SAVED_KEY, JSON.stringify([day(31), day(30)]));
  assert.ok(putTripDay(store, "t1", day(3)));
  assert.deepEqual(readSavedDays(store).map((entry) => entry.dateIso), [date(3), date(31), date(30)]);
  full = SAVED_KEY;
  assert.equal(putTripDay(store, "t1", day(4)), null);
  full = TRIPS_KEY;
  assert.equal(putTripDay(store, "t1", day(4)), null);
  assert.equal(readSavedDays(store).length, 3, "no day is left that nothing points at");
  assert.equal(addTrip(store, { ...trip(), id: "t2" }), "failed");
});

test("three trips fit, a fourth is refused, and removing one takes its days and no others", () => {
  const store = memory({ [SAVED_KEY]: [day(30)] });
  for (const id of ["t1", "t2", "t3"]) assert.equal(addTrip(store, { ...trip(), id }), "saved");
  assert.equal(addTrip(store, { ...trip(), id: "t4" }), "full");
  assert.equal(addTrip(store, trip()), "saved", "the same trip is the one already there");
  putTripDay(store, "t1", day(3));
  assert.ok(removeTrip(store, "t1"));
  assert.equal(readTrips(store).length, 2);
  assert.deepEqual(readSavedDays(store).map((entry) => entry.dateIso), [date(30)]);
  assert.deepEqual(readTrips(memory({ [TRIPS_KEY]: [{ version: 1, id: "x", days: [] }, null, 4] })), []);
});

test("a request says which days are still to be built, with the share they were given", () => {
  const store = memory();
  addTrip(store, trip(3, 6, { start: "15:00", end: "12:00" }));
  const field = (offset) => tripDaysField(readTrip(store, "t1"), date(offset));
  assert.deepEqual(field(3), [{ date: date(3), day_window: { start: "15:00", end: null } }, { date: date(4) }, { date: date(5) }, { date: date(6), day_window: { start: null, end: "12:00" } }]);
  putTripPlan(store, "t1", { version: 1, days: [3, 4, 5, 6].map((offset) => ({ date: date(offset), sight_ids: [`s${offset}`] })) });
  putTripDay(store, "t1", day(3));
  markTripDay(store, "t1", date(5), { miss: "no_day" });
  assert.deepEqual(field(4).map((row) => [row.date, row.sight_ids]), [[date(4), ["s4"]], [date(6), ["s6"]]]);
  assert.deepEqual(daysToBuild(readTrip(store, "t1")).map((slot) => slot.dateIso), [date(4), date(6)]);
  for (const offset of [4, 5, 6]) putTripDay(store, "t1", day(offset));
  assert.deepEqual(field(4), [{ date: date(4), sight_ids: ["s4"] }], "a day changed later still asks for its own");
});

test("new choices go to the other days, but never over the reader's own work", () => {
  const store = memory();
  addTrip(store, trip());
  for (const entry of [day(3), day(4), day(5, { commitments: { entries: { a: { kind: "pin" } } } })]) putTripDay(store, "t1", entry);
  putTripPlan(store, "t1", { days: [{ date: date(4), sight_ids: ["s4"] }] });
  const changed = day(3, { inputs: { selected: ["food"] } });
  putTripDay(store, "t1", changed);
  const offer = daysToChange(readTrip(store, "t1"), readSavedDays(store), changed);
  assert.deepEqual(offer, { change: [date(4), date(6)], keep: [date(5)] });
  askAgain(store, "t1", changed.inputs, offer.change);
  const after = readTrip(store, "t1");
  assert.deepEqual(after.ask.selected, ["food"]);
  assert.deepEqual(daysToBuild(after).map((slot) => slot.dateIso), [date(4), date(6)]);
  assert.ok(after.days[1].entryId, "the day stays until its new one is there");
  assert.equal(after.days[1].sightIds, undefined, "shared out again for the new choices");
});

test("a link says from which day and hour to which", () => {
  const { href } = routeForInput({}, "Lisbon, Portugal", "sv", { day: date(3), trip: { to: date(6), start: "15:00", end: "12:00" } });
  const read = (search) => decodeShareParams(search, ["culture"]);
  const link = read(href.split("?")[1]);
  assert.deepEqual(link.trip, { dates: [3, 4, 5, 6].map((offset) => date(offset)), start: "15:00", end: "12:00" });
  assert.deepEqual(link.dayWindow, { start: "15:00", end: null }, "the first day has no end");
  assert.equal(read(`place=X&day=${date(3)}&from=15:00&until=12:00`).dayWindow, undefined, "one day cannot end before it starts");
  for (const to of [date(3), date(2), date(11), "soon", ""]) assert.equal(read(`place=X&day=${date(3)}&to=${to}`).trip, undefined, to);
  assert.deepEqual(read(`place=X&to=${date(1)}`).trip.dates, [date(0), date(1)]);
  assert.deepEqual(read(`place=X&day=1&to=${date(2)}`).trip.dates, [date(1), date(2)]);
  assert.deepEqual(read(`place=X&day=${date(-1)}&to=${date(2)}&from=15:00&until=12:00`).trip, { dates: [date(0), date(1), date(2)], start: null, end: "12:00" }, "what is left of a trip that has begun");
});

test("days are called by their weekday, and by their date when there are two", () => {
  const dates = ["2027-01-16", "2027-01-17", "2027-01-23"];
  assert.equal(tripDayName(dates[1], dates, "sv"), "söndag");
  assert.equal(tripDayName(dates[0], dates, "sv"), "lördag 16 januari");
  assert.equal(tripDayName(dates[0], dates, "en"), "Saturday 16 January");
  assert.equal(tripTitle({ place: "Lisbon, Portugal", placeLabel: null, days: dates }, "sv"), "Tre dagar i Lisbon");
});

test("a day the reader had saved before the trip is the trip's day, and is still there without it", () => {
  const mine = day(4, { ids: ["a", "mine"], commitments: { entries: { mine: { kind: "pin" } } } });
  const others = [day(5, { inputs: { selected: ["food"] } }), day(6, { place: "Elsewhere", inputs: { place: "Elsewhere" } })];
  const store = memory({ [SAVED_KEY]: [mine, ...others] });
  addTrip(store, trip());
  assert.ok(adoptSavedDays(store, "t1"));
  assert.deepEqual(readTrip(store, "t1").days.map((slot) => slot.entryId), [null, mine.id, null, null], "only one asked for as the trip is");
  assert.deepEqual(daysToBuild(readTrip(store, "t1")).map((slot) => slot.dateIso), [date(3), date(5), date(6)]);
  putTripDay(store, "t1", day(3));
  removeTrip(store, "t1");
  assert.deepEqual(readSavedDays(store).map((entry) => entry.id).sort(), [mine, ...others].map((entry) => entry.id).sort());
  assert.deepEqual(readSavedDays(store).find((entry) => entry.id === mine.id), mine);
});

test("a Live answer that comes late does not end a day's wait, and trying again keeps it", () => {
  const store = memory();
  addTrip(store, trip());
  for (const offset of [3, 4, 5, 6]) putTripDay(store, "t1", day(offset));
  askAgain(store, "t1", { selected: ["food"] }, [date(4)]);
  putTripDay(store, "t1", { ...day(4), safeResponse: { ...day(4).safeResponse, live_events: { items: [] } } });
  assert.equal(readTrip(store, "t1").days[1].again, true);
  markTripDay(store, "t1", date(4), { miss: "unreachable" });
  assert.deepEqual(daysToBuild(readTrip(store, "t1")), []);
  retryTrip(store, "t1");
  assert.deepEqual(daysToBuild(readTrip(store, "t1")).map((slot) => slot.dateIso), [date(4)]);
  putTripDay(store, "t1", { ...day(4), commitments: { entries: { a: { kind: "pin" } } } });
  assert.deepEqual(daysToBuild(readTrip(store, "t1")), [], "the reader's own change does");
});

test("the link opened again on a later day finds the trip it began", () => {
  const key = (dates, start, end, place = "testville") => JSON.stringify([place, null, { selected: ["culture"] }, { dates, start, end }]);
  const at = (offset) => new Date(`${date(offset)}T12:00:00`);
  const span = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => date(from + i));
  const store = memory();
  const begun = { ...trip(3, 6), id: key(span(3, 6), "15:00", "12:00") };
  addTrip(store, begun);
  const asked = (from, to, start, end, place) => ({ ...trip(from, to), id: key(span(from, to), start, end, place) });
  assert.equal(resumedTrip(store, asked(4, 6, null, "12:00"), at(4))?.id, begun.id);
  assert.equal(resumedTrip(store, asked(3, 6, "15:00", "12:00"), at(1))?.id, begun.id);
  assert.equal(resumedTrip(store, asked(4, 6, null, "12:00"), at(1)), null, "another trip, asked for before the first began");
  assert.equal(resumedTrip(store, asked(4, 6, null, null), at(4)), null);
  assert.equal(resumedTrip(store, asked(4, 6, null, "12:00", "elsewhere"), at(4)), null);
});

test("a day the trip did not make is never written over, whoever's it is", () => {
  const kept = { commitments: { entries: { mine: { kind: "pin" } } } };
  // Typed another way: only the place that was found shows it is the same town.
  const mine = day(4, { ids: ["mine"], place: "Testvil", inputs: { place: "Testvil", placeLabel: "Testville, Denmark" }, ...kept });
  const found = (offset, extra = {}) => day(offset, { inputs: { placeLabel: "Testville, Denmark" }, savedAt: "2026-08-21T12:00:00Z", ...extra });
  const store = memory({ [SAVED_KEY]: [mine] });
  addTrip(store, trip());
  adoptSavedDays(store, "t1");
  assert.equal(readTrip(store, "t1").days[1].entryId, null);
  putTripDay(store, "t1", found(3));
  assert.equal(readTrip(store, "t1").days[1].entryId, mine.id, "known as soon as the place is");
  assert.deepEqual(daysToBuild(readTrip(store, "t1")).map((slot) => slot.dateIso), [date(5), date(6)]);
  // A second trip over the same dates shares the days, with what is kept on them.
  putTripDay(store, "t1", found(5, { ids: ["five"], ...kept }));
  addTrip(store, { ...trip(4, 7), id: "t2" });
  assert.equal(putTripDay(store, "t2", found(5, { ids: ["new"] })).commitments.entries.mine.kind, "pin");
  assert.deepEqual(readSavedDays(store).filter((entry) => entry.dateIso === date(5)).length, 1);
  removeTrip(store, "t1");
  assert.ok(readSavedDays(store).some((entry) => entry.dateIso === date(5)), "still a day of the other trip");
  removeTrip(store, "t2");
  assert.deepEqual(readSavedDays(store), [mine], "the reader's own is all that is left");
});

test("a saved day changed within the trip is still saved as it was", () => {
  const mine = day(4, { ids: ["mine"] });
  const store = memory({ [SAVED_KEY]: [mine] });
  addTrip(store, trip());
  adoptSavedDays(store, "t1");
  const calm = day(4, { ids: ["calm"], inputs: { walkKey: "calm" } });
  assert.deepEqual(daysToChange(readTrip(store, "t1"), readSavedDays(store), day(3, { inputs: { walkKey: "calm" } })).keep, [date(4)]);
  putTripDay(store, "t1", calm);
  assert.deepEqual(readSavedDays(store).map((entry) => entry.id).sort(), [mine.id, calm.id].sort());
  // Undo, and then the change again.
  putTripDay(store, "t1", mine);
  assert.deepEqual([readSavedDays(store), readTrip(store, "t1").days[1].own], [[mine], true]);
  putTripDay(store, "t1", calm);
  removeTrip(store, "t1");
  assert.deepEqual(readSavedDays(store), [mine]);
});

test("two towns with one name are two places", () => {
  const france = day(4, { inputs: { placeLabel: "Testville, France", placeRef: "r7" } });
  const store = memory({ [SAVED_KEY]: [france] });
  addTrip(store, { ...trip(), placeRef: "r1" });
  adoptSavedDays(store, "t1");
  assert.equal(readTrip(store, "t1").days[1].entryId, null);
});

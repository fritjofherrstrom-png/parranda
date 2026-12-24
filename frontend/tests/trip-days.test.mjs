import test from "node:test";
import assert from "node:assert/strict";
import { nextDayHref, otherDaysHere, plannedPlaceIds, savedDaysByPlace } from "../src/lib/trip-days.mjs";
import { buildSavedEntry } from "../src/lib/anywhere-storage.mjs";
import { anchorKey } from "../src/lib/recompose-retention.mjs";

const day = (place, dateIso, ids) => buildSavedEntry({ place, placeLabel: place, label: place, dateIso, savedAt: "2027-01-01T10:00:00Z",
  safeResponse: { days: [{ primary_route: { main_stops: ids.map((id) => ({ id, label: id })) } }] },
  inputs: { mode: "typed", place, placeLabel: place, selected: ["food"], walkKey: "balanced" } });
const lisbon = anchorKey({ place: "Lisbon", selectionLabel: "Lisbon" });
const saved = [day("Lisbon", "2027-05-02", ["c", "d"]), day("Lisbon", "2027-05-01", ["a", "b"]), day("Porto", "2027-05-04", ["x"]), day("Lisbon", "2026-05-01", ["old"])];

test("the other days of this trip are the ones here, close in time, on other dates", () => {
  assert.deepEqual(otherDaysHere(saved, { anchorKey: lisbon, dateIso: "2027-05-03" }).map((d) => d.dateIso), ["2027-05-01", "2027-05-02"]);
  assert.deepEqual(plannedPlaceIds(otherDaysHere(saved, { anchorKey: lisbon, dateIso: "2027-05-02" })), ["a", "b"]);
  assert.deepEqual(otherDaysHere(saved, { anchorKey: null, dateIso: "2027-05-02" }), []);
});

test("saved days stand together by place, in date order", () => {
  assert.deepEqual(savedDaysByPlace(saved).map((g) => [g.label, g.days.map((d) => d.dateIso)]),
    [["Lisbon", ["2026-05-01", "2027-05-01", "2027-05-02"]], ["Porto", ["2027-05-04"]]]);
});

test("another day here is the next free date, with the same picks", () => {
  const now = new Date(2027, 3, 20);
  const url = new URL(nextDayHref(saved[1], saved, "sv", now), "https://example.test");
  assert.equal(url.searchParams.get("day"), "2027-05-03", "2 May is taken");
  assert.equal(url.searchParams.get("place"), "Lisbon");
  assert.equal(url.searchParams.get("prefs"), "food");
  assert.equal(new URL(nextDayHref(saved[3], saved, "en", new Date(2027, 7, 1)), "https://example.test").searchParams.get("day"), "1", "never a date that has passed");
  assert.equal(nextDayHref({ ...saved[0], inputs: { mode: "near_me" } }, saved, "en", now), null);
});

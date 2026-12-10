"use strict";

// What the day view says about a stop's hours must be true of every case the
// server reports under that status. "ended" covers two cases: the hours have
// ended before the planned arrival, and an arrival before closing with too
// little time left for a minimum visit. The note must hold for both.
const test = require("node:test");
const assert = require("node:assert/strict");
const { arrivalStatus } = require("../server/planner/arrival-estimate");

const known = (opens, closes) => ({ status: "known", all_day: false, windows: [{ opens, closes }] });
const stop = (interest, hours) => ({ lat: 50, lng: 20, id: interest, coveredPreferences: [interest], selectedDayHours: hours });
const minute = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
const published = (place, at) => ({ arrival_hours: { ...arrivalStatus(place, minute(at)), basis: "planning_estimate" } });

let noteOf;
test.before(async () => {
  ({ stopArrivalNote: noteOf } = await import("../frontend/src/lib/stop-card-facts.mjs"));
});

test("an arrival before closing with no time for the visit is not said to be after closing", () => {
  // Hermes's case: arrives 17:57, closes 18:10, a visit needs 30 minutes.
  const museum = stop("museums", known("10:00", "18:10"));
  const day = published(museum, "17:57");
  assert.equal(day.arrival_hours.status, "ended");
  assert.ok(minute("17:57") < minute("18:10"));
  for (const lang of ["sv", "en"]) {
    const note = noteOf(day, lang);
    assert.equal(note.tone, "warning");
    assert.doesNotMatch(note.text, /innan du beräknas komma fram|before you're expected to arrive/);
  }
  assert.equal(noteOf(day, "sv").text, "Besöket hinns inte före stängning");
  assert.equal(noteOf(day, "en").text, "Not enough time for the visit before closing");
});

test("every ended case gets the same true note: after closing, and a short pause that does not fit", () => {
  const cases = [
    published(stop("museums", known("10:00", "18:10")), "18:30"),
    // A coffee pause needs 15 minutes: 17:57 + 15 is after 18:10.
    published(stop("coffee", known("08:00", "18:10")), "17:57"),
  ];
  for (const day of cases) {
    assert.equal(day.arrival_hours.status, "ended");
    assert.deepEqual(noteOf(day, "sv"), { tone: "warning", text: "Besöket hinns inte före stängning" });
    assert.deepEqual(noteOf(day, "en"), { tone: "warning", text: "Not enough time for the visit before closing" });
  }
});

test("a visit that still fits before closing is not ended and gets no note", () => {
  const day = published(stop("museums", known("10:00", "18:10")), "17:40");
  assert.equal(day.arrival_hours.status, "covers");
  assert.equal(noteOf(day, "sv"), null);
});

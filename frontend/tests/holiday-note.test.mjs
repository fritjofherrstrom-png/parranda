import test from "node:test";
import assert from "node:assert/strict";
import { holidayName } from "../src/lib/holiday-note.mjs";

const holiday = (title, starts_on, scope = "national") => ({ title, starts_on, ends_on: starts_on, calendar_fact: { kind: "public_holiday", scope } });

test("the great feasts are named in the reader's language, wherever the day is", () => {
  assert.equal(holidayName("2026-12-24", null, "sv"), "Julafton");
  assert.equal(holidayName("2027-01-01", { this_week: [holiday("Neujahr", "2027-01-01")] }, "en"), "New Year's Day");
});

test("a national holiday the Live answer names counts on its own date only", () => {
  const live = { tonight: [], this_week: [{ title: "Konsert", starts_on: "2027-05-01" }], browse: { this_week: { more: [holiday("Staatsfeiertag", "2027-05-01")] } } };
  assert.equal(holidayName("2027-05-01", live, "sv"), "Staatsfeiertag");
  assert.equal(holidayName("2027-05-02", live, "sv"), null);
});

test("a regional holiday, a concert and a missing date say nothing", () => {
  assert.equal(holidayName("2027-05-03", { tonight: [holiday("Lokal", "2027-05-03", "regional"), { title: "Konsert", starts_on: "2027-05-03" }] }, "sv"), null);
  assert.equal(holidayName(undefined, {}, "sv"), null);
});

test("the planned country's own holiday is named in the reader's language before the source's", () => {
  const live = { this_week: [holiday("Fête nationale", "2027-07-14")] };
  assert.equal(holidayName("2027-07-14", live, "sv", "fr"), "Nationaldagen");
  assert.equal(holidayName("2027-07-14", null, "en", "fr"), "National Day");
  assert.equal(holidayName("2027-07-14", null, "sv", "se"), null);
  assert.equal(holidayName("2027-07-14", live, "sv"), "Fête nationale");
});

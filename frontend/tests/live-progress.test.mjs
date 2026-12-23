/**
 * Dec 2026: at 18:25 the card headed "Tonight" gave its four rows to events
 * that began at 09:00 to 16:00, and a page left open still listed a concert
 * half an hour after it ended. Mounted card and sheet, controlled clock,
 * fixture events only.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { mountPlanner } from "./helpers/planner-harness.mjs";

const DAY = "2026-12-23";
const AT_1825 = Date.parse("2026-12-23T17:25:00Z"); // 18:25 in Stockholm
const AT_2130 = Date.parse("2026-12-23T20:30:00Z");
const event = (id, from, to = null, extra = {}) => ({
  id, title: `Event ${id}`, place: "Venue", timezone: "Europe/Stockholm",
  time_window: { kind: "occurrences", dates: [DAY], local_start: from, local_end: to }, ...extra,
});
const MORNING = ["09:00", "10:00", "11:00", "16:00"].map(clock => event(clock, clock));
const CONCERT = event("concert", "19:00", "21:00");
const health = { status: "healthy", result: "events_found", selected_source_count: 1, responding_source_count: 1 };
const live = (tonight, more = [], week = [], extra = {}) => ({
  coverage: "covered", selected_date: DAY, tonight, this_week: week,
  browse: { tonight: { more, hidden_count: 0 }, this_week: { more: [] } }, acquisition: { source_health: health }, ...extra,
});
const translate = lang => (sv, en) => lang === "sv" ? sv : en;
const titles = h => [...h.document.querySelectorAll("h3, h5")].filter(n => /^Event /.test(n.textContent)).map(n => n.textContent.slice(6));

async function mount(t, now, entry, props) {
  t.mock.timers.enable({ apis: ["Date"], now });
  const h = await mountPlanner({ entry: `components/planner/${entry}.tsx`, props });
  t.after(() => h.unmount());
  return h;
}
const card = (t, now, liveEvents, { lang = "en", ...extra } = {}) => mount(t, now, "LiveCard", {
  t: translate(lang), lang, mode: "typed", anchorLabel: "Lund", liveEvents, liveDayLabel: "Wed 23 Dec",
  showDay: false, dayflow: null, clothing: null, wovenNames: [], includedInRoute: "in the route", pulseState: "ok",
  liveFailure: null, liveFailureSentence: () => "", pulseBuckets: { tonight: liveEvents.tonight, thisWeek: liveEvents.this_week },
  showExplore: true, pulseSources: null, liveSheetTriggerRef: { current: null }, openLiveSheet() {}, ...extra,
});
const sheet = (t, now, liveEvents, { lang = "en", ...extra } = {}) => mount(t, now, "LiveSheet", {
  t: translate(lang), lang, anchorLabel: "Lund", selected: [], liveDayLabel: "Wed 23 Dec",
  liveSheetTime: "tonight", setLiveSheetTime() {}, liveSheetSort: "for_you", setLiveSheetSort() {}, onRetry() {},
  liveSheetScope: "around_place", requestLiveSheetScope() {}, aroundPlaceScopeAvailable: true, inPlaceScopeAvailable: true,
  routeScopeAvailable: false, liveQueryPending: false, liveQueryGeoHint: null, liveQueryError: null,
  sheetLiveEvents: liveEvents, sheetBuckets: { tonight: liveEvents.tonight, thisWeek: liveEvents.this_week },
  sheetBrowseBuckets: { tonight: liveEvents.browse.tonight.more, thisWeek: [] }, sheetPulseState: "ok", sheetFailure: null,
  sheetSourceHealth: null, sheetSources: null, wovenNames: [], includedInRoute: "in the route", liveFailureSentence: () => "",
  dialogRef: { current: null }, closeRef: { current: null }, onClose() {}, ...extra,
});

test("18:25: the evening's concert is on the card before the morning's open-ended rows", async t => {
  const h = await card(t, AT_1825, live([...MORNING, CONCERT]));
  assert.deepEqual(titles(h), ["concert", "09:00", "10:00", "11:00"]);
  assert.match(h.text(), /Started 09:00 · end time not stated/);
});

test("Swedish says the same", async t => {
  const h = await card(t, AT_1825, live([...MORNING, CONCERT]), { lang: "sv" });
  assert.match(h.text(), /Började 09:00 · sluttid saknas/);
});

test("an upcoming event the server ranked below its highlights still reaches the card, but never a woven one", async t => {
  const h = await card(t, AT_1825, live(MORNING, [CONCERT, event("woven", "20:00", "22:00")]), { wovenIds: new Set(["woven"]) });
  assert.deepEqual(titles(h), ["concert", "09:00", "10:00", "11:00"]);
});

test("a card left open drops the concert when it ends and says why nothing is left", async t => {
  const h = await card(t, AT_1825, live([CONCERT]));
  assert.deepEqual(titles(h), ["concert"]);
  t.mock.timers.setTime(AT_2130);
  await h.clock.advance(61_000);
  assert.deepEqual(titles(h), []);
  assert.match(h.text(), /The events listed here for today have ended\./);
  assert.doesNotMatch(h.text(), /No verified events|list no events/);
});

test("the ended sentence does not cover events the card was never given", async t => {
  const events = live([CONCERT]);
  events.browse.tonight.hidden_count = 3;
  const h = await card(t, AT_2130, events, { lang: "sv" });
  assert.match(h.text(), /Evenemangen som listades här för idag har slutat\. Källorna hade fler än de som visas här\./);
});

for (const [lang, ended, empty] of [
  ["en", /The events listed here for today have ended\./, /No verified events/],
  ["sv", /Evenemangen som listades här för idag har slutat\./, /Inga verifierade evenemang/],
]) test(`${lang}: a day whose events have ended is not also called a day without events when the week has some`, async t => {
  const later = event("later", "18:00", "19:00", { time_window: { kind: "occurrences", dates: ["2026-12-27"], local_start: "18:00", local_end: "19:00" } });
  const h = await card(t, AT_2130, live([CONCERT], [], [later]), { lang });
  assert.match(h.text(), ended);
  assert.doesNotMatch(h.text(), empty);
});

test("a saved day for another date keeps its rows whatever today's clock says", async t => {
  const h = await card(t, Date.parse("2026-12-25T20:30:00Z"), live([...MORNING.slice(0, 1), CONCERT]));
  assert.deepEqual(titles(h), ["09:00", "concert"]);
  assert.doesNotMatch(h.text(), /Started|have ended/);
});

test("the sheet drops ended rows and fills its highlights with what is still ahead", async t => {
  const h = await sheet(t, AT_1825, live([event("over", "12:00", "13:00"), ...MORNING.slice(0, 2)], [CONCERT]));
  assert.deepEqual(titles(h), ["concert", "09:00", "10:00"]);
  assert.match(h.text(), /Started 09:00 · end time not stated/);
  assert.equal(h.document.querySelector("details"), null, "nothing left behind the disclosure");
});

test("a sheet whose rows have all ended says so and still points to the coming days", async t => {
  const h = await sheet(t, AT_2130, live([CONCERT], [], [event("later", "18:00", "19:00", {
    time_window: { kind: "occurrences", dates: ["2026-12-27"], local_start: "18:00", local_end: "19:00" } })]));
  assert.deepEqual(titles(h), []);
  assert.match(h.text(), /The events listed here for today have ended\./);
  assert.doesNotMatch(h.text(), /Nothing verified/);
  assert.match(h.text(), /Show following days/);
});

test("the coming week does not repeat today's ended session of a longer run", async t => {
  const run = event("run", "10:00", "12:00", { time_window: { kind: "occurrences", dates: [DAY, "2026-12-25"], local_start: "10:00", local_end: "12:00" } });
  const h = await sheet(t, AT_1825, live([], [], [run]), { liveSheetTime: "week", liveSheetSort: "by_time" });
  assert.deepEqual([...h.document.querySelectorAll("h4")].map(n => n.textContent), ["Fri 25 Dec"]);
  assert.match(h.text(), /Fri 25 Dec 10:00–12:00/);
});

test("in the ranked week that run shows its next session, not today's ended one", async t => {
  const run = event("run", "10:00", "12:00", { time_window: { kind: "occurrences", dates: [DAY, "2026-12-25"], local_start: "10:00", local_end: "12:00" } });
  const h = await sheet(t, AT_1825, live([], [], [run]), { liveSheetTime: "week" });
  assert.match(h.text(), /Fri 25 Dec 10:00–12:00/);
  assert.doesNotMatch(h.text(), /Wed 23 Dec 10:00/);
});

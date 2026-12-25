import assert from "node:assert/strict";
import test from "node:test";
import { mountPlanner } from "./helpers/planner-harness.mjs";

const t = (_sv, en) => en;
const card = (extra = {}) => mountPlanner({
  entry: "components/planner/LiveCard.tsx",
  url: "http://localhost/anywhere?lang=en",
  props: {
    t, lang: "en", mode: "typed", anchorLabel: "Madrid", liveDayLabel: "Sat 26 Dec",
    liveEvents: { selected_date: "2026-12-26" },
    showDay: false, dayflow: null, clothing: null, wovenNames: [], includedInRoute: "on your route",
    pulseState: "soft_empty", liveFailure: null, liveFailureSentence: () => "", pulseBuckets: { tonight: [], thisWeek: [] },
    showExplore: true, pulseSources: "OpenStreetMap", liveSheetTriggerRef: null, openLiveSheet: () => {},
    ...extra,
  },
});

test("a day without listings says so in a small row, not in the big Live panel", async (ctx) => {
  const h = await card();
  ctx.after(() => h.unmount());
  const section = h.document.querySelector("[data-live-quiet]");
  assert.ok(section);
  assert.match(section.textContent, /list no events for this period/);
  assert.match(section.textContent, /Source: OpenStreetMap/);
  assert.ok([...section.querySelectorAll("button")].some((b) => /Explore live/.test(b.textContent)), "the way into the sheet stays");
});

test("advice to dress by still stands in the panel", async (ctx) => {
  const h = await card({ clothing: { headline: "Bring a jacket", advice: "cold evening" } });
  ctx.after(() => h.unmount());
  assert.equal(h.document.querySelector("[data-live-quiet]"), null);
  assert.match(h.document.body.textContent, /Bring a jacket/);
});

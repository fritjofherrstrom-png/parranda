/**
 * Audit 15 Dec (P1.5): `/anywhere?place=Malmö&lang=sv` once came back
 * `place_not_resolved` with `candidates_considered: 0`, and the page blamed the
 * spelling with no retry, though the same link built the day on a reload. The
 * resolver answers its timeouts and network errors with nothing at all, so a
 * lookup that considered nothing is said as a lookup that did not work right
 * now, with "Try again" beside "Choose another place". A lookup that found
 * only weak candidates worked, and keeps the spelling advice.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { mountPlanner } from "./helpers/planner-harness.mjs";

const intakeAnswer = (query, intake) => ({
  days: [],
  agnostic_route_output_experiment: {
    intake: { mode: "place", query, status: "unresolved", resolved: null, ...intake },
    source_status: { status: "no_anchor", anchor: null },
  },
});
const nothingConsidered = (query) => intakeAnswer(query, { candidates_considered: 0, blockers: ["place_not_resolved"] });
const weakCandidates = (query) => intakeAnswer(query, { candidates_considered: 3, blockers: ["low_confidence_place_resolution"] });

const composes = (h) => h.fetchMock.calls.filter((call) => call.url.startsWith("/api/route-recommendations"));
const buttonNamed = (h, name) => [...h.container.querySelectorAll("button")].find((b) => b.textContent.trim() === name);
const linkNamed = (h, name) => [...h.container.querySelectorAll("a")].find((a) => a.textContent.trim() === name);
const click = (h, element) => h.act(() => {
  element.dispatchEvent(new h.window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
});

async function arrive(t, url, answer) {
  const h = await mountPlanner({ url });
  t.after(() => h.unmount());
  await h.clock.advance(500);
  assert.equal(composes(h).length, 1, "the planner composes on arrival");
  await h.fetchMock.respond(composes(h)[0], answer);
  await h.clock.advance(50);
  return h;
}

for (const { lang, place, text, retry, another } of [
  { lang: "sv", place: "Malmö", text: /Parranda kunde inte slå upp ”Malmö” just nu\. Försök igen, eller kontrollera stavningen\./, retry: "Försök igen", another: "Välj en annan plats" },
  { lang: "en", place: "Malmö", text: /Parranda couldn't look up “Malmö” right now\. Try again, or check the spelling\./, retry: "Try again", another: "Choose another place" },
]) test(`${lang}: a lookup that considered nothing offers a retry, and the retry asks the same question`, async (t) => {
  const h = await arrive(t, `http://localhost/anywhere?place=${encodeURIComponent(place)}&lang=${lang}`, nothingConsidered(place));
  assert.match(h.text(), text);
  assert.doesNotMatch(h.text(), /annan stavning|another spelling/, "the spelling is not blamed for a lookup that returned nothing");
  const again = buttonNamed(h, retry);
  assert.ok(again, "Try again is offered");
  assert.ok(linkNamed(h, another), "beside the way out");
  assert.equal(again.parentElement, linkNamed(h, another).parentElement, "the two sit in one row");

  await click(h, again);
  await h.clock.advance(50);
  const calls = composes(h);
  assert.equal(calls.length, 2, "Try again composes once more");
  assert.equal(calls[1].body.place, calls[0].body.place, "the same place is asked again");
  assert.deepEqual(calls[1].body.dates, calls[0].body.dates, "for the same day");

  // Missed again: said the same way, with the retry still there.
  await h.fetchMock.respond(calls[1], nothingConsidered(place));
  await h.clock.advance(50);
  assert.ok(buttonNamed(h, retry), "a second miss still offers the retry");
});

test("a lookup that found only weak candidates keeps the spelling advice and offers no retry", async (t) => {
  const h = await arrive(t, "http://localhost/anywhere?place=Kyotto&lang=en", weakCandidates("Kyotto"));
  assert.match(h.text(), /Parranda couldn't find “Kyotto”\. Try another spelling, or add a city or country\./);
  assert.equal(buttonNamed(h, "Try again"), undefined);
  assert.ok(linkNamed(h, "Choose another place"));
});

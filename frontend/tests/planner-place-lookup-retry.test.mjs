/**
 * A place that could not be looked up and a place that was looked up and not
 * found are two answers. The server separates them (`place_resolver_error` and
 * `place_not_resolved`): only the first says "right now" and offers a retry.
 * The second would answer the same way again, so it keeps the spelling advice
 * and asks the suggestion service once for near matches (Dec 2026).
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
const lookupFailed = (query) => intakeAnswer(query, { candidates_considered: 0, blockers: ["place_resolver_error"] });
const notFound = (query) => intakeAnswer(query, { candidates_considered: 0, blockers: ["place_not_resolved"] });
const weakCandidates = (query) => intakeAnswer(query, { candidates_considered: 3, blockers: ["low_confidence_place_resolution"] });

const composes = (h) => h.fetchMock.calls.filter((call) => call.url.startsWith("/api/route-recommendations"));
const suggests = (h) => h.fetchMock.calls.filter((call) => call.url.startsWith("/api/place-suggestions"));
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
]) test(`${lang}: a lookup that failed offers a retry, and the retry asks the same question`, async (t) => {
  const h = await arrive(t, `http://localhost/anywhere?place=${encodeURIComponent(place)}&lang=${lang}`, lookupFailed(place));
  assert.match(h.text(), text);
  assert.doesNotMatch(h.text(), /annan stavning|another spelling/, "the spelling is not blamed for a lookup that failed");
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
  await h.fetchMock.respond(calls[1], lookupFailed(place));
  await h.clock.advance(50);
  assert.ok(buttonNamed(h, retry), "a second miss still offers the retry");
  assert.equal(suggests(h).length, 0, "a failed lookup is retried, not guessed at");
});

test("a lookup that found only weak candidates keeps the spelling advice and offers no retry", async (t) => {
  const h = await arrive(t, "http://localhost/anywhere?place=Kyotto&lang=en", weakCandidates("Kyotto"));
  assert.match(h.text(), /Parranda couldn't find “Kyotto”\. Try another spelling, or add a city or country\./);
  assert.equal(buttonNamed(h, "Try again"), undefined);
  assert.ok(linkNamed(h, "Choose another place"));
});

const NOT_FOUND = {
  en: /Parranda couldn't find “Kyotto”\. Try another spelling, or add a city or country\./,
  sv: /Parranda hittade inte ”Kyotto”\. Prova en annan stavning, eller lägg till stad eller land\./,
};
const near = (n, extra = {}) => ({ title: `Kyoto ${n}`, context: `Region ${n}, Japan`, query: `Kyoto ${n}, Region ${n}, Japan`, kind: "settlement",
  selection_id: `near-${n}`, place_ref: `r${n}`, attribution: "© OpenStreetMap contributors", license: "ODbL", ...extra });

for (const [lang, question] of [["en", "Did you mean …?"], ["sv", "Menade du …?"]]) test(`${lang}: a place that was not found is said so, with up to three near matches from one call`, async (t) => {
  const h = await arrive(t, `http://localhost/anywhere?place=Kyotto&lang=${lang}`, notFound("Kyotto"));
  assert.match(h.text(), NOT_FOUND[lang]);
  assert.doesNotMatch(h.text(), /right now|just nu\./);
  assert.equal(buttonNamed(h, lang === "en" ? "Try again" : "Försök igen"), undefined, "the same question has the same answer");
  assert.equal(suggests(h).length, 1);
  assert.equal(suggests(h)[0].url, `/api/place-suggestions?lang=${lang}`);
  assert.deepEqual(suggests(h)[0].body, { query: "Kyotto" });
  assert.doesNotMatch(h.text(), /Did you mean|Menade du/, "nothing is promised while it is asked");

  await h.fetchMock.respond(suggests(h)[0], { status: "ready", choices: [near(1), { title: "No receipt" }, near(2, { kind: "region" }), near(3), near(4)] });
  await h.clock.advance(50);
  assert.ok([...h.container.querySelectorAll('[role="status"]')].some((node) => node.textContent === question));
  const rows = [...h.container.querySelectorAll("section li button")];
  assert.deepEqual(rows.map((row) => [...row.querySelectorAll("span")].map((span) => span.textContent)),
    [["Kyoto 1", "Region 1, Japan"], ["Kyoto 2", "Region · Region 2, Japan"], ["Kyoto 3", "Region 3, Japan"]]);
  assert.match(h.text(), /© OpenStreetMap contributors · ODbL/);
  await h.clock.advance(5000);
  assert.equal(composes(h).length, 1, "nothing is chosen for the reader");
  assert.equal(suggests(h).length, 1, "one call per failed search");
  const wayOut = linkNamed(h, lang === "en" ? "Choose another place" : "Välj en annan plats");
  assert.ok(wayOut.compareDocumentPosition(rows[0]) & 4, "rows that arrive late never push the way out from under a finger");

  await click(h, rows[0]);
  const chosen = composes(h)[1];
  assert.equal(chosen.body.place, "Kyoto 1, Region 1, Japan");
  assert.equal(chosen.body.place_selection, "near-1");
  assert.equal(chosen.body.place_ref, "r1");
});

for (const [name, answer] of [
  ["an unavailable service", (h, call) => h.fetchMock.respond(call, { status: "unavailable", choices: [] })],
  ["a server error", (h, call) => h.fetchMock.respond(call, { error: "x" }, 500)],
  ["a network failure", (h, call) => h.act(() => call.rejectResponse(new Error("offline")))],
  ["no matches", (h, call) => h.fetchMock.respond(call, { status: "ready", choices: [] })],
]) test(`near matches stay silent after ${name}`, async (t) => {
  const h = await arrive(t, "http://localhost/anywhere?place=Kyotto&lang=en", notFound("Kyotto"));
  const before = h.text();
  await answer(h, suggests(h)[0]);
  await h.clock.advance(8000);
  assert.equal(h.text(), before);
  assert.equal(suggests(h).length, 1, "and it is not retried");
});

import test from "node:test";
import assert from "node:assert/strict";
import { hoursWorthChecking, stopHoursUnknown, stopTypeLabel, stopWebsiteUrl } from "../src/lib/stop-card-facts.mjs";

import * as cardFacts from "../src/lib/stop-card-facts.mjs";

const secondHand = (category) => ({ type: "vintage-shop", source: category ? { label: "osm", category } : { label: "osm" } });

test("a second-hand stop names the source's own narrower category", () => {
  assert.equal(stopTypeLabel(secondHand("antiques"), "sv"), "Antik");
  assert.equal(stopTypeLabel(secondHand("antiques"), "en"), "Antiques");
  assert.equal(stopTypeLabel(secondHand("charity"), "en"), "Charity shop");
  assert.equal(stopTypeLabel(secondHand("vintage"), "en"), "Vintage");
  assert.equal(stopTypeLabel(secondHand("second_hand"), "sv"), "Second hand");
});

test("without a narrower source category the chip is the broad kind, never vintage", () => {
  // A used-games shop or an antiques hall filed as generic second hand must not
  // read as clothing vintage in either language.
  for (const stop of [secondHand(null), secondHand("second_hand"), secondHand("payload-supplied"), { type: "vintage-shop" }]) {
    assert.equal(stopTypeLabel(stop, "en"), "Second hand");
    assert.equal(stopTypeLabel(stop, "sv"), "Second hand");
    assert.doesNotMatch(stopTypeLabel(stop, "en"), /vintage/i);
  }
});

test("other stop kinds keep their labels, and unknown kinds show the engine token", () => {
  assert.equal(stopTypeLabel({ type: "museum" }, "sv"), "Museum");
  assert.equal(stopTypeLabel({ type: "cafe" }, "en"), "Café");
  assert.equal(stopTypeLabel({ type: "harbour" }, "en"), "harbour");
  assert.equal(stopTypeLabel({}, "en"), "");
});

test("hours are unknown for an hours-dependent stop whose source gives none for the day", () => {
  assert.equal(stopHoursUnknown({ type: "vintage-shop" }), true);
  assert.equal(stopHoursUnknown({ type: "vintage-shop", selected_day_hours: { status: "unknown", windows: [] } }), true);
  assert.equal(stopHoursUnknown({ type: "museum", selected_day_hours: { status: "known", windows: [{ opens: "payload", closes: "18:00" }] } }), true);
  assert.equal(
    stopHoursUnknown({ type: "vintage-shop", selected_day_hours: { status: "known", windows: [{ opens: "11:00", closes: "16:00" }] } }),
    false,
    "a source-backed schedule for the selected day is known",
  );
  assert.equal(stopHoursUnknown({ type: "park" }), false, "a park's visit does not depend on opening hours");
  assert.equal(stopHoursUnknown({ type: "viewpoint" }), false);
});

test("source-closed days are known rather than missing opening hours", () => {
  assert.equal(stopHoursUnknown({ type: "museum", selected_day_hours: { status: "closed", windows: [] } }), false);
});

test("a stop website accepts source-owned absolute HTTP(S) URLs", () => {
  for (const website of ["https://museum.example/visit?day=saturday#hours", "http://cafe.example/"]) {
    assert.equal(stopWebsiteUrl({ website }), website);
  }
  assert.equal(stopWebsiteUrl({ website: "  https://museum.example/  " }), "https://museum.example/");
});

test("website links reject malformed, relative, credentialed and non-HTTP destinations", () => {
  for (const website of [undefined, null, "", "/visit", "//museum.example/", "javascript:alert(1)",
    "data:text/html,hello", "https:example.org", "https://", "https://user:secret@museum.example/",
    "https://museum.example/a\nb", "https://museum.example\\@other.example/", { href: "https://museum.example/" }]) {
    assert.equal(stopWebsiteUrl({ website }), null, String(website));
  }
  assert.equal(stopWebsiteUrl({ source: { url: "https://www.openstreetmap.org/node/42" } }), null,
    "source attribution cannot stand in for a venue website");
});

test("saved stop websites keep the server's 2048-character boundary", () => {
  const base = "https://museum.example/";
  const website = base + "a".repeat(2048 - base.length);
  assert.equal(stopWebsiteUrl({ website }), website);
  assert.equal(stopWebsiteUrl({ website: website + "a" }), null);
  assert.equal(stopWebsiteUrl({ website: base + "ä".repeat(338) }), null,
    "the normalized destination must also stay inside the source-website bound");
});

test("regular hours do not promote an unknown selected day to confirmed hours", () => {
  const selected_day_hours = { status: "unknown", all_day: false, windows: [], ordinary_status: "known",
    ordinary_windows: [{ opens: "06:30", closes: "18:00" }], uncertainty: "holiday_exceptions",
    date: "2026-10-16", timezone: "Europe/Stockholm", source_url: "https://museum.example/visit",
    observed_at: "2026-10-15T10:00:00.000Z" };
  assert.equal(stopHoursUnknown({ type: "museum", selected_day_hours }), true);
  assert.equal(stopHoursUnknown({ type: "museum", selected_day_hours: {
    ...selected_day_hours, ordinary_status: "closed", ordinary_windows: [] } }), true);
});

test("a card explains only selected preferences explicitly covered by its server facts", () => {
  assert.equal(typeof cardFacts.stopMatchedPreferences, "function", "the fact helper exposes server-backed preference matches");
  const { stopMatchedPreferences } = cardFacts;
  assert.deepEqual(stopMatchedPreferences({ covered_preferences: ['museums', 'coffee', 'food', 'unrecognised'],
    partial_preferences: ['coffee'] }, ['culture', 'fika', 'views']), ['culture']);
  assert.deepEqual(stopMatchedPreferences({ covered_preferences: ['vintage', 'second_hand'] }, ['second_hand', 'culture']), ['second_hand']);
  assert.deepEqual(stopMatchedPreferences({ type: 'museum', label: 'Culture destination' }, ['culture']), [],
    'name and type cannot invent a preference explanation');
  assert.deepEqual(stopMatchedPreferences({ covered_preferences: 'culture' }, ['culture']), []);
  assert.deepEqual(stopMatchedPreferences({ covered_preferences: [null, 1, 'culture'] }, null), []);
});

test("place details use only compatible source-kind tokens and bounded addresses", () => {
  assert.equal(typeof cardFacts.stopPlaceDetails, "function", "selected source facts have a bounded display helper");
  const { stopPlaceDetails } = cardFacts;
  assert.deepEqual(stopPlaceDetails({ type: 'vintage-shop', place_details: { kind: 'second_hand_clothing', address: '  8 Source Street  ' } }, 'en'),
    { kindLabel: 'Second-hand clothing', address: '8 Source Street' });
  assert.deepEqual(stopPlaceDetails({ type: 'museum', place_details: { kind: 'art_museum' } }, 'sv'),
    { kindLabel: 'Konstmuseum', address: null });
  assert.deepEqual(stopPlaceDetails({ type: 'vintage-shop', source: { category: 'antiques' }, place_details: { kind: 'antiques' } }, 'en'),
    { kindLabel: null, address: null }, 'an existing specific category badge is not repeated as extra content');
  for (const details of [{ kind: 'art_museum' }, { kind: 'invented', description: 'Hidden gem' }, ['coffee_shop'], null]) {
    assert.deepEqual(stopPlaceDetails({ type: 'cafe', place_details: details }, 'en'), { kindLabel: null, address: null });
  }
  for (const address of ['x'.repeat(161), '8 Source\nStreet', {}, '']) {
    assert.deepEqual(stopPlaceDetails({ type: 'museum', place_details: { address } }, 'en'), { kindLabel: null, address: null });
  }
  assert.deepEqual(stopPlaceDetails({ type: 'museum', address: 'Legacy Street 4', description: 'A wonderful museum' }, 'en'),
    { kindLabel: null, address: 'Legacy Street 4' }, 'existing factual addresses survive without publishing unvalidated prose');
});

test("old or missing stops without details remain safe and gain no invented facts", () => {
  for (const stop of [null, undefined, {}, { label: 'Legacy stop' }]) {
    assert.deepEqual(cardFacts.stopPlaceDetails(stop), { kindLabel: null, address: null });
  }
});

test("malformed saved kind cannot crash a stop or erase its valid address", () => {
  const place_details = JSON.parse('{"kind":{"toString":null},"address":"Source Street 1"}');
  assert.deepEqual(cardFacts.stopPlaceDetails({ type: 'museum', place_details }),
    { kindLabel: null, address: 'Source Street 1' });
});

test("the row badge narrows to the source kind only when it fits the route type", () => {
  const { stopRowKindLabel } = cardFacts;
  assert.equal(stopRowKindLabel({ type: 'garden', place_details: { kind: 'botanical_garden' } }, 'Garden', 'en'), 'Botanical garden');
  assert.equal(stopRowKindLabel({ type: 'garden', place_details: { kind: 'botanical_garden' } }, 'Trädgård', 'sv'), 'Botanisk trädgård');
  assert.equal(stopRowKindLabel({ type: 'cafe', place_details: { kind: 'botanical_garden' } }, 'Café', 'en'), 'Café',
    'a kind that contradicts the route type never replaces it');
  assert.equal(stopRowKindLabel({ type: 'garden', place_details: { kind: 'invented_kind' } }, 'Garden', 'en'), 'Garden');
  assert.equal(stopRowKindLabel({ type: 'vintage-shop', source: { category: 'antiques' }, place_details: { kind: 'antiques' } }, 'Antiques', 'en'), 'Antiques');
  assert.equal(stopRowKindLabel({ type: 'vintage-shop', source: { category: 'charity' }, place_details: { kind: 'second_hand_clothing' } }, 'Charity shop', 'en'),
    'Charity shop', 'a specific second-hand source category keeps the row; a merged duplicate kind goes to the panel');
  assert.equal(stopRowKindLabel({ type: 'vintage-shop', source: { category: 'vintage' }, place_details: { kind: 'antiques' } }, 'Vintage', 'en'), 'Vintage');
  assert.equal(stopRowKindLabel({ type: 'vintage-shop', source: { category: 'second_hand' }, place_details: { kind: 'second_hand_clothing' } }, 'Second hand', 'en'),
    'Second-hand clothing', 'the broad second-hand category is narrowed like any broad type');
  assert.equal(stopRowKindLabel({ type: 'vintage-shop', place_details: { kind: 'second_hand_clothing' } }, 'Second hand', 'sv'), 'Begagnade kläder');
  assert.equal(stopRowKindLabel({ type: 'garden' }, 'Garden', 'en'), 'Garden');
  assert.equal(stopRowKindLabel({ type: 'unknown-type' }, '', 'en'), '', 'an unlabelled type stays unlabelled');
  assert.equal(stopRowKindLabel(null, undefined, 'en'), '');
});

test("source names only rename raw provider tokens and never hide a source", () => {
  const { stopSourceLabel } = cardFacts;
  assert.equal(stopSourceLabel({ source: { label: 'overture' } }), 'Overture Maps');
  assert.equal(stopSourceLabel({ source: { label: ' osm ' } }), 'OpenStreetMap');
  assert.equal(stopSourceLabel({ source: { label: 'wikidata' } }), 'Wikidata');
  assert.equal(stopSourceLabel({ source: { label: 'OSM' } }), 'OpenStreetMap', 'whole tokens match without case');
  assert.equal(stopSourceLabel({ source: { label: 'Overture' } }), 'Overture Maps');
  assert.equal(stopSourceLabel({ source: { label: 'visit-sweden-napi' } }), 'Visit Sweden National API',
    'a day saved before the server sent the name still credits the source by name');
  for (const label of ['Roma catalog', 'open data', 'Map source', 'OpenStreetMap', 'OSM contributors', 'Visit Sweden National API', 'Visit Ystad Österlen', 'visit-sweden'])
    assert.equal(stopSourceLabel({ source: { label } }), label, `${label} is shown as the source gave it`);
  for (const stop of [{ source: { label: '' } }, { source: { label: 7 } }, { source: null }, null, { source: { label: 'constructor' } }])
    assert.equal(stopSourceLabel(stop), typeof stop?.source?.label === 'string' ? stop.source.label : '');
});

test('only a curated stop gets the localized Parranda catalog credit', () => {
  const { stopSourceLabel } = cardFacts;
  const curated = { origin: 'curated_catalog', source: { label: 'catalog' } };
  assert.equal(stopSourceLabel(curated, 'sv'), 'Parrandas katalog');
  assert.equal(stopSourceLabel(curated, 'en'), 'Parranda’s catalog');
  assert.equal(stopSourceLabel({ source: { label: 'catalog' } }, 'sv'), 'catalog');
  assert.equal(stopSourceLabel({ ...curated, source: { label: 'Barcelona catalog' } }, 'sv'), 'Barcelona catalog');
});

// --- Arrival against the place's hours (server arrival_hours) ---------------

const arriving = (status, opens = null, extra = {}) => ({ type: "restaurant", arrival_hours: { status, opens, basis: "planning_estimate", ...extra } });

test("a later opening the day could not resolve is a warning with the opening time", () => {
  assert.deepEqual(cardFacts.stopArrivalNote(arriving("opens_later", "13:00"), "sv"),
    { tone: "warning", text: "Öppnar 13:00, efter att du beräknas komma fram" });
  assert.deepEqual(cardFacts.stopArrivalNote(arriving("opens_later", "13:00"), "en"),
    { tone: "warning", text: "Opens 13:00, after you're expected to arrive" });
});

test("hours that end before a visit fits are a warning that claims nothing about the arrival", () => {
  // "ended" includes arriving before closing with too little time for the
  // visit, so the note never says the place closes before the arrival.
  assert.deepEqual(cardFacts.stopArrivalNote(arriving("ended"), "sv"),
    { tone: "warning", text: "Besöket hinns inte före stängning" });
  assert.deepEqual(cardFacts.stopArrivalNote(arriving("ended"), "en"),
    { tone: "warning", text: "Not enough time for the visit before closing" });
});

test("a planned wait and a meal placed later are said plainly, not as warnings", () => {
  assert.deepEqual(cardFacts.stopArrivalNote(arriving("wait", "17:25"), "sv"),
    { tone: "note", text: "Öppnar 17:25. Dagen räknar med en kort väntan" });
  assert.deepEqual(cardFacts.stopArrivalNote(arriving("planned_later", "18:00"), "en"),
    { tone: "note", text: "Opens 18:00. The visit is planned for later in the day" });
});

test("on an unconfirmed holiday the note says what is usual, not what is so", () => {
  const holiday = { selected_day_hours: { status: "unknown", uncertainty: "holiday_exceptions" } };
  const text = (status, opens, lang) => cardFacts.stopArrivalNote({ ...arriving(status, opens), ...holiday }, lang).text;
  assert.equal(text("opens_later", "13:00", "sv"), "Öppnar vanligtvis 13:00, efter att du beräknas komma fram");
  assert.equal(text("ended", null, "sv"), "Besöket hinns inte före ordinarie stängning");
  assert.equal(text("ended", null, "en"), "Not enough time for the visit before the usual closing time");
  assert.equal(text("wait", "17:25", "en"), "Usually opens 17:25. The day allows a short wait");
  assert.equal(text("planned_later", "18:00", "sv"), "Öppnar vanligtvis 18:00. Besöket ligger senare i dagen");
  assert.equal(text("wait", null, "sv"), "Öppnar snart. Dagen räknar med en kort väntan");
});

test("no arrival note without a reported conflict or with a malformed fact", () => {
  for (const stop of [{ type: "restaurant" }, arriving("covers"), arriving("unknown"), arriving("payload-status", "13:00"),
    { type: "restaurant", arrival_hours: "opens_later" }, null, undefined]) {
    assert.equal(cardFacts.stopArrivalNote(stop, "sv"), null, JSON.stringify(stop));
  }
});

test("an opening time is shown only when it is a clock time", () => {
  assert.deepEqual(cardFacts.stopArrivalNote(arriving("opens_later", "1pm"), "en"),
    { tone: "warning", text: "Opens after you're expected to arrive" });
  assert.deepEqual(cardFacts.stopArrivalNote(arriving("wait", "<b>17</b>"), "sv"),
    { tone: "note", text: "Öppnar snart. Dagen räknar med en kort väntan" });
  assert.deepEqual(cardFacts.stopArrivalNote(arriving("planned_later", null), "sv"),
    { tone: "note", text: "Besöket ligger senare i dagen" });
});

test("missing hours are worth a look on a Sunday or Monday, for places that often rest then", () => {
  const shop = { type: "vintage-shop" };
  assert.equal(hoursWorthChecking(shop, "2027-01-10"), true);
  assert.equal(hoursWorthChecking({ type: "museum" }, "2027-01-11"), true);
  assert.equal(hoursWorthChecking(shop, "2027-01-12"), false);
  assert.equal(hoursWorthChecking({ type: "park" }, "2027-01-10"), false);
  assert.equal(hoursWorthChecking(shop, null), false);
});

test("a bakery depends on opening hours in a timed plan", () => {
  assert.equal(stopHoursUnknown({ type: "bakery" }), true);
  assert.equal(stopTypeLabel({ type: "bakery" }, "sv"), "Bageri");
  assert.equal(stopHoursUnknown({ type: "bakery", selected_day_hours: { status:"known", all_day:true } }), false);
});

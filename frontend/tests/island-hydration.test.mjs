/**
 * Every island must hydrate into the tree the static build shipped.
 *
 * Both surfaces are `client:load`, so the browser's first paint is Astro's
 * build-time HTML and React's first client render has to agree with it. When it
 * does not, React throws away the server tree and re-renders from scratch
 * (error #418) — the page still ends up right, which is why this went unnoticed,
 * but every visitor paid for a discarded tree and the recovery is not
 * guaranteed to be invisible.
 *
 * The asymmetry that caused it is structural, not incidental: the build runs in
 * bare Node where `window` does not exist, and the browser runs with globals
 * Express injected into the document at serve time. Anything read from those
 * globals DURING RENDER is therefore a different value in the two passes.
 * The rule these tests hold: render from props and state, and adopt
 * serve-time globals in an effect, after hydration has committed.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { renderAndHydrate, hydrationComplaints, discoverIslands } from "./helpers/hydration-harness.mjs";
import { buildSavedEntry, LAST_KEY, SAVED_KEY } from "../src/lib/anywhere-storage.mjs";

/** The registry Express injects at serve time (server/app.js buildLandingCityRegistry). */
const INJECTED_CITIES = {
  rome: { key: "rome", label: "Rom", status: "public", center: { lat: 41.8933, lng: 12.4964 } },
  rom: { key: "rome", label: "Rom", status: "public", center: { lat: 41.8933, lng: 12.4964 } },
  roma: { key: "rome", label: "Rom", status: "public", center: { lat: 41.8933, lng: 12.4964 } },
  barcelona: { key: "barcelona", label: "Barcelona", status: "public", center: { lat: 41.3874, lng: 2.1686 } },
  barcelone: { key: "barcelona", label: "Barcelona", status: "public", center: { lat: 41.3874, lng: 2.1686 } },
  athens: { key: "athens", label: "Athens", status: "preview", center: { lat: 37.9838, lng: 23.7275 } },
};

// --------------------------------------------------------------------------
// The landing — the first page of every planner tab.
// --------------------------------------------------------------------------

test("the landing hydrates cleanly with the city registry the server injects", async (t) => {
  // The observed failure. The build prerenders with no registry and emits no
  // curated section; the browser renders one with two chips in it. React finds
  // a <section> that is not in the server HTML and discards the whole tree.
  const h = await renderAndHydrate({
    entry: "components/LandingHero.tsx",
    props: { lang: "en" },
    url: "http://localhost/?lang=en",
    injected: { __PARRANDA_CITIES__: INJECTED_CITIES },
  });
  t.after(() => h.cleanup());

  assert.deepEqual(
    hydrationComplaints(h),
    [],
    "the landing island's first client render must match the tree the build shipped",
  );
});

test("the landing advertises no list of cities, even with a registry", async (t) => {
  // The registry drives completion and routing only. A visible city list read
  // as "these are the only places Parranda works" — the opposite of the
  // product — so the landing offers one field, not a menu.
  const h = await renderAndHydrate({
    entry: "components/LandingHero.tsx",
    props: { lang: "en" },
    url: "http://localhost/?lang=en",
    injected: { __PARRANDA_CITIES__: INJECTED_CITIES },
  });
  t.after(() => h.cleanup());

  assert.deepEqual(hydrationComplaints(h), [], "adopting the registry after hydration stays clean");
  const text = h.text();
  assert.ok(!/Hand-picked in/.test(text), "no curated section");
  assert.ok(!/Barcelona|Rome|Athens/.test(text), "no city is advertised by name");
  assert.equal(h.window.document.querySelectorAll('a[href*="city="]').length, 0, "no curated city links");
});

test("the landing hydrates cleanly when no registry was injected at all", async (t) => {
  // astro dev, or a serve path that never replaced the token. The island must
  // agree with the build in this direction too.
  const h = await renderAndHydrate({
    entry: "components/LandingHero.tsx",
    props: { lang: "en" },
    url: "http://localhost/?lang=en",
  });
  t.after(() => h.cleanup());

  assert.deepEqual(hydrationComplaints(h), [], "an absent registry must not mismatch either");
  assert.ok(!/Hand-picked in/.test(h.text()), "and nothing curated is claimed");
});

test("the landing hydrates cleanly when the token was left unreplaced", async (t) => {
  // The literal fallback in index.astro: window.__PARRANDA_CITIES__ is the
  // string "__PARRANDA_LANDING_REGISTRY__". It must read as an empty registry,
  // not as data.
  const h = await renderAndHydrate({
    entry: "components/LandingHero.tsx",
    props: { lang: "en" },
    url: "http://localhost/?lang=en",
    injected: { __PARRANDA_CITIES__: "__PARRANDA_LANDING_REGISTRY__" },
  });
  t.after(() => h.cleanup());

  assert.deepEqual(hydrationComplaints(h), [], "an unreplaced token must not mismatch");
  assert.ok(!/__PARRANDA_LANDING_REGISTRY__/.test(h.text()), "and the token never renders as a city");
});

test("a direct ?lang=sv load hydrates cleanly", async (t) => {
  // Static output cannot read query params, so the build always renders EN and
  // the island switches after hydration. That switch must happen in an effect,
  // never during the render React is comparing.
  const h = await renderAndHydrate({
    entry: "components/LandingHero.tsx",
    props: { lang: "en" },
    url: "http://localhost/?lang=sv",
    injected: { __PARRANDA_CITIES__: INJECTED_CITIES },
  });
  t.after(() => h.cleanup());

  assert.deepEqual(hydrationComplaints(h), [], "the language contract must not cost a mismatch");
});

// --------------------------------------------------------------------------
// The planner itself.
// --------------------------------------------------------------------------

/**
 * A saved day, built by the SAME helper the component saves through, so the
 * fixture cannot drift into a shape the planner would never have written.
 */
const STORED_DAY = buildSavedEntry({
  city: "barcelona",
  place: "Barcelona",
  label: "Barcelona",
  dateIso: "2026-08-23",
  savedAt: "2026-08-23T09:00:00.000Z",
  classification: { status: "composed", hasStructure: false, placeLabel: "Barcelona" },
  inputs: { city: "barcelona", place: "Barcelona", selected: ["food", "culture"], walkKey: "balanced", dayOffset: 0 },
  safeResponse: {
    city: "barcelona",
    city_label: "Barcelona",
    days: [
      {
        date: "2026-08-23",
        experimental_agnostic_route_applied: true,
        primary_route: {
          id: "__agnostic_compose__",
          title: "A day in Barcelona",
          summary: "s",
          estimated_km: 3.9,
          main_stops: [
            {
              id: "osm-node-1",
              label: "La Plata",
              lat: 41.3803,
              lng: 2.1829,
              type: "bar",
              tags: [],
              trust: { source_tier: "inferred", confidence: "low" },
              provenance: { attribution: [{ provider_id: "osm", label: "osm" }] },
            },
          ],
          map_route_points: [],
          map_path_points: [],
          legs: [],
          confidence: "low",
          trust_summary: { source_tiers: ["inferred"], confidence: "low" },
        },
        alternatives: [],
      },
    ],
  },
});

test("the planner hydrates cleanly on a direct load", async (t) => {
  const h = await renderAndHydrate({
    entry: "components/AnywherePlanner.tsx",
    props: { lang: "en" },
    url: "http://localhost/anywhere?place=Barcelona&lang=en",
  });
  t.after(() => h.cleanup());

  assert.deepEqual(hydrationComplaints(h), [], "the planner island must hydrate into the build's tree");
});

test("the planner hydrates cleanly for a returning visitor with a stored day", async (t) => {
  // Retention lives in localStorage, which the static build cannot see — the
  // same class of value that broke the landing. The URL carries no ?place=, so
  // this is the path that actually restores the stored day rather than
  // composing a new one.
  const h = await renderAndHydrate({
    entry: "components/AnywherePlanner.tsx",
    props: { lang: "en" },
    url: "http://localhost/anywhere?restore=last&lang=en",
    setupBrowser: (window) => {
      window.localStorage.setItem(LAST_KEY, JSON.stringify(STORED_DAY));
      window.localStorage.setItem(SAVED_KEY, JSON.stringify([STORED_DAY]));
    },
  });
  t.after(() => h.cleanup());

  // The scenario, proven rather than asserted by the test's name: the day was
  // in the store at the instant hydration began.
  const restored = JSON.parse(h.storageAtHydration.local[LAST_KEY]);
  assert.equal(restored.id, STORED_DAY.id, "the stored day is present when hydration starts");
  assert.ok(restored.safeResponse && restored.classification, "and it is a restorable entry, not a stub");
  assert.equal(JSON.parse(h.storageAtHydration.local[SAVED_KEY]).length, 1, "the saved list is present too");

  assert.deepEqual(hydrationComplaints(h), [], "stored state must not leak into the hydrating render");
});

test("the planner hydrates cleanly on a shared link", async (t) => {
  const h = await renderAndHydrate({
    entry: "components/AnywherePlanner.tsx",
    props: { lang: "en" },
    url: "http://localhost/anywhere?place=Rome&prefs=food,culture&walk=balanced&lang=sv",
  });
  t.after(() => h.cleanup());

  assert.deepEqual(hydrationComplaints(h), [], "share parameters are adopted after hydration, not during it");
});

// --------------------------------------------------------------------------
// The Swedish build (src/pages/sv): Express serves it for ?lang=sv, so the
// server HTML is Swedish and the island's first render must be too.
// --------------------------------------------------------------------------

test("the Swedish landing ships its heading in Swedish and hydrates into it", async (t) => {
  // Audit 15 Dec (P2.5): `<html lang="sv">` around an English "Next stop?".
  const h = await renderAndHydrate({
    entry: "components/LandingHero.tsx",
    props: { lang: "sv" },
    url: "http://localhost/?lang=sv",
    injected: { __PARRANDA_CITIES__: INJECTED_CITIES },
  });
  t.after(() => h.cleanup());

  assert.match(h.serverHtml, /<h1[^>]*>Nästa /, "the server HTML's h1 is Swedish");
  assert.doesNotMatch(h.serverHtml, /Next |Type a city/, "no English left in the Swedish build");
  assert.deepEqual(hydrationComplaints(h), [], "the Swedish build and the first Swedish render agree");
});

test("the planner can be reloaded even when its script never arrives", async () => {
  for (const [lang, label] of [["sv", "Ladda om"], ["en", "Reload"]]) {
    const url = "http://localhost/anywhere?place=Malm%C3%B6&day=1&lang=" + lang;
    const h = await renderAndHydrate({ entry: "components/AnywherePlanner.tsx", props: { lang }, url });
    try {
      const wrapper = h.window.document.createElement("div");
      wrapper.innerHTML = h.serverHtml;
      const retry = wrapper.querySelector("a[data-planner-reload]");
      assert.ok(retry, "retry works before JavaScript is ready");
      assert.equal(retry.href, url);
      assert.equal(retry.textContent, label);
      assert.equal(h.window.document.querySelector("[data-planner-reload]"), null, "never offer a second submission once planning starts");
    } finally { await h.cleanup(); }
  }
});

test("the Swedish planner page hydrates cleanly from its Swedish build", async (t) => {
  const h = await renderAndHydrate({
    entry: "components/AnywherePlanner.tsx",
    props: { lang: "sv" },
    url: "http://localhost/anywhere?place=Malm%C3%B6&lang=sv",
  });
  t.after(() => h.cleanup());

  assert.doesNotMatch(h.serverHtml, /Preparing your day/, "the planner's first frame is Swedish");
  assert.deepEqual(hydrationComplaints(h), [], "the Swedish planner build and its first render agree");
});

test("the 404 page speaks the requested language and leads back to the landing", async () => {
  // Audit 15 Dec (P2.11): an unknown address got the bare words "Not found".
  for (const [lang, heading, action] of [["sv", "Inget stopp här", "Välj en plats"], ["en", "No stop here", "Choose a place"]]) {
    const h = await renderAndHydrate({
      entry: "components/NotFoundPage.tsx",
      props: { lang },
      url: `http://localhost/xyzzy?lang=${lang}`,
    });
    const doc = h.window.document;
    const h1 = doc.querySelector("h1")?.textContent;
    const home = [...doc.querySelectorAll("main a")].map((a) => [a.textContent, a.getAttribute("href")]);
    const complaints = hydrationComplaints(h);
    await h.cleanup();
    assert.equal(h1, `${heading}.`, lang);
    assert.deepEqual(home, [[action, `/?lang=${lang}`]], `${lang}: one way on, to the landing in the same language`);
    assert.deepEqual(complaints, [], `${lang}: the 404 build and its first render agree`);
  }
});

test("each page is built in both languages with its title in that language", async () => {
  const { readFile } = await import("node:fs/promises");
  const { landingPageCopy, plannerPageCopy, notFoundPageCopy } = await import("../src/lib/page-copy.mjs");
  assert.equal(landingPageCopy("sv").title, "Parranda — Nästa stopp?");
  assert.equal(landingPageCopy("en").title, "Parranda — Next stop?");
  assert.equal(plannerPageCopy("sv").title, "Parranda — planera plats");
  assert.equal(plannerPageCopy("en").title, "Parranda — plan this place");
  assert.equal(notFoundPageCopy("sv").title, "Parranda — sidan finns inte");
  assert.equal(notFoundPageCopy("en").title, "Parranda — page not found");
  for (const [page, lang] of [["index.astro", "en"], ["anywhere.astro", "en"], ["404.astro", "en"], ["sv/index.astro", "sv"], ["sv/anywhere.astro", "sv"], ["sv/404.astro", "sv"]]) {
    const source = await readFile(new URL(`../src/pages/${page}`, import.meta.url), "utf8");
    assert.match(source, new RegExp(`const lang = "${lang}";`), `${page} is the ${lang} build`);
    assert.match(source, /<Shell lang=\{lang\}/, `${page} writes its language into <html lang>`);
    assert.match(source, /client:load lang=\{lang\}/, `${page} hydrates its island in that language`);
  }
});

// --------------------------------------------------------------------------
// The rule itself, so a future island cannot reintroduce this quietly.
// --------------------------------------------------------------------------

test("every island a page hydrates matches the tree the build shipped", async () => {
  // The tests above name the islands and the globals we already know about.
  // This one discovers them from the pages, so a new island is covered without
  // anyone remembering to add it here.
  //
  // Discovery is by `client:*` directive, NOT by listing src/components: an
  // ordinary React leaf with required props is not an island, cannot be
  // hydrated standalone, and must not start failing this the day someone adds
  // one. The contract is "what a page mounts as an island", and that is exactly
  // what is read.
  //
  // A structural version of the rule was tried first — grep the source for an
  // injected global read inside useMemo — and it silently passed while the
  // landing was still broken, because `useMemo<CityRegistry>(` does not match
  // `useMemo(`. A guard defeated by a type argument is not a guard, so the rule
  // is enforced by hydrating instead.
  const islands = await discoverIslands();

  assert.deepEqual(
    islands.map((island) => island.entry).sort(),
    ["components/AnywherePlanner.tsx", "components/LandingHero.tsx", "components/NotFoundPage.tsx"],
    "discovery drifted from the pages — a new island is uncovered, or a known one was renamed",
  );

  for (const island of islands) {
    const h = await renderAndHydrate({
      entry: island.entry,
      props: { lang: "en" },
      url: "http://localhost/?lang=en",
      // Everything the server injects, whether or not this island reads it.
      injected: { __PARRANDA_CITIES__: INJECTED_CITIES },
    });
    // Torn down inside the loop, not with t.after: each island installs its own
    // browser globals, and after-hooks run in registration order, so a deferred
    // teardown would restore "no window" before the next island unmounted.
    const complaints = hydrationComplaints(h);
    await h.cleanup();
    assert.deepEqual(
      complaints,
      [],
      `${island.name} (client:${island.directive} in ${island.page}) renders a different tree on the client than the build prerendered`,
    );
  }
});

// --------------------------------------------------------------------------
// The landing's way back to the last day.
// --------------------------------------------------------------------------

test("a returning visitor can continue their last day from the landing", async (t) => {
  // Retention lives in localStorage, which the build cannot see — so the link
  // arrives after hydration, like the registry, and never costs a mismatch.
  const h = await renderAndHydrate({
    entry: "components/LandingHero.tsx",
    props: { lang: "en" },
    url: "http://localhost/?lang=en",
    injected: { __PARRANDA_CITIES__: INJECTED_CITIES },
    setupBrowser: (window) => {
      window.localStorage.setItem(LAST_KEY, JSON.stringify(STORED_DAY));
    },
  });
  t.after(() => h.cleanup());

  assert.deepEqual(hydrationComplaints(h), [], "the stored day is adopted after hydration, never during it");
  const link = [...h.window.document.querySelectorAll("a")].find((a) => /Continue/.test(a.textContent));
  assert.ok(link, "the last day is offered");
  // The planner restores the stored day on its own when no place is given.
  assert.equal(link.getAttribute("href"), "/anywhere?restore=last&lang=en");
  assert.match(link.textContent, /A day in Barcelona/);
});

for (const [lang, title] of [["en", "Your saved day"], ["sv", "Din sparade dag"]]) {
  test(`unnamed saved station is not presented as the last day (${lang})`, async (t) => {
    const h = await renderAndHydrate({
      entry: "components/LandingHero.tsx", props: { lang }, url: `http://localhost/?lang=${lang}`,
      setupBrowser: (window) => window.localStorage.setItem(SAVED_KEY, JSON.stringify([
        { ...STORED_DAY, place: "", id: "saved #1" },
      ])),
    });
    t.after(() => h.cleanup());
    const link = h.window.document.querySelector("ol a");
    assert.equal(link.getAttribute("href"), `/anywhere?saved=saved%20%231&lang=${lang}`);
    assert.ok(link.textContent.startsWith(title), link.textContent);
  });
}

test("a first visit offers nothing to continue", async (t) => {
  const h = await renderAndHydrate({
    entry: "components/LandingHero.tsx",
    props: { lang: "en" },
    url: "http://localhost/?lang=en",
    injected: { __PARRANDA_CITIES__: INJECTED_CITIES },
  });
  t.after(() => h.cleanup());

  assert.ok(![...h.window.document.querySelectorAll("a")].some((a) => /Continue/.test(a.textContent)));
});

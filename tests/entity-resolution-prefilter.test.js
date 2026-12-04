const assert = require("node:assert/strict");
const test = require("node:test");

const {
  resolveCandidateIdentity,
  matchIdentity,
  mayMatch,
  createWikidataCache,
  GEO_MERGE_M,
} = require("../server/candidates/entity-resolution");

// A deterministic corpus that reaches every way matchIdentity can say "same":
// shared Wikidata ids near and far (and with a side missing coordinates),
// exact and near-identical names within the tight and merge radii, source
// aliases with a shared website and address, and the "no" neighbours of each.
function corpus() {
  let seed = 7;
  const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const labels = ["Upplandsmuseet", "Uppland Museum", "Café Linné", "Cafe Linne", "Domkyrkan", "Uppsala domkyrka",
    "Botaniska trädgården", "The Bar", "Café", "Fyris och Co", "Fyris & Co", "Gamla Uppsala", "Stadsparken"];
  const types = ["museum", "cafe", "church", "garden", "bar", "park", "restaurant", "landmark", ""];
  const offsetsM = [0, 10, 25, 29, 31, 60, 74, 76, 120, 499, 501, 900];
  const base = { lat: 59.8586, lng: 17.6389 };
  const metres = (m) => m / 111_320;
  const out = [];
  for (let i = 0; i < 160; i += 1) {
    const m = pick(offsetsM);
    const noCoords = rand() < 0.08;
    const wikidata = rand() < 0.35 ? pick(["Q1", "Q2", "Q3"]) : null;
    const viaUrl = wikidata && rand() < 0.5;
    const candidate = {
      id: `c-${i}`,
      label: pick(labels),
      type: pick(types),
      ...(noCoords ? {} : { lat: base.lat + metres(m) * (rand() < 0.5 ? 1 : -1), lng: base.lng }),
      city_pack_owned: rand() < 0.1,
      ...(wikidata && !viaUrl ? { wikidata } : {}),
      evidence: viaUrl ? [{ claim_type: "existence", value: true, source_ref: { url: `https://www.wikidata.org/wiki/${wikidata}` } }] : [],
      ...(rand() < 0.2 ? { source_address: pick(["Fyristorg 2", "Drottninggatan 4", "Svartbäcksgatan 1"]) } : {}),
      ...(rand() < 0.15 ? { source_names: [pick(labels)], website: "https://example.se/" } : {}),
    };
    out.push(candidate);
  }
  return out;
}

test("mayMatch is a necessary condition: whenever it says no, matchIdentity never says same", () => {
  const items = corpus();
  const cache = createWikidataCache();
  const confidences = new Map();
  let skipped = 0;
  for (const a of items) {
    for (const b of items) {
      if (a === b) continue;
      const verdict = matchIdentity(a, b);
      if (verdict.same) confidences.set(verdict.confidence, (confidences.get(verdict.confidence) || 0) + 1);
      if (!mayMatch(a, b, cache)) {
        skipped += 1;
        assert.equal(verdict.same, false, `${a.id} / ${b.id} matched as ${verdict.confidence} but the prefilter skipped it`);
      }
    }
  }
  // The corpus must exercise the matches the prefilter guards and still skip most pairs.
  assert.ok(confidences.get("hard_wikidata") > 0, "a shared Wikidata id matched");
  assert.ok(confidences.get("geo_name") > 0 || confidences.get("tight_exact") > 0, "a name match within the radius");
  assert.ok(skipped > items.length * items.length / 4, "most far pairs are skipped");
});

test("a shared Wikidata id still matches beyond the name radius, and not beyond the hard-id bound", () => {
  const metres = (m) => m / 111_320;
  const a = { id: "a", label: "Upplandsmuseet", type: "museum", lat: 59.8586, lng: 17.6389, wikidata: "Q9" };
  const near = { ...a, id: "b", label: "Länsmuseum", lat: a.lat + metres(GEO_MERGE_M + 200) };
  const far = { ...a, id: "c", label: "Länsmuseum", lat: a.lat + metres(900) };
  const unplaced = { id: "d", label: "Länsmuseum", type: "museum", wikidata: "Q9" };
  assert.equal(mayMatch(a, near), true);
  assert.equal(matchIdentity(a, near).same, true);
  assert.equal(mayMatch(a, far), false);
  assert.equal(matchIdentity(a, far).same, false);
  assert.equal(mayMatch(a, unplaced), true, "no coordinates leaves the hard id to decide");
  assert.equal(matchIdentity(a, unplaced).same, true);
});

test("resolving a few hundred spread-out places stays fast enough to keep the server answering", () => {
  // Uppsala's Overture corroboration resolved 427 places twice per day build;
  // checking every pair in full held Node's event loop for seconds.
  const items = Array.from({ length: 450 }, (_, i) => ({
    id: `p-${i}`, label: `Place number ${i}`, type: i % 2 ? "restaurant" : "museum",
    lat: 59.80 + (i % 30) * 0.004, lng: 17.60 + Math.floor(i / 30) * 0.006,
  }));
  const started = process.hrtime.bigint();
  const result = resolveCandidateIdentity(items);
  const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
  assert.equal(result.summary.output_count, 450);
  assert.ok(elapsedMs < 600, `took ${elapsedMs.toFixed(0)} ms`);
});

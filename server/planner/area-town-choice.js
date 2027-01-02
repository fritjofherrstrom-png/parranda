"use strict";

/**
 * A reader who names a whole island, region or country is asked which town to
 * start from. Runs after the place is resolved and before anything is loaded
 * for a day; without an answer about the area's towns the day is planned as
 * before, never with a guess.
 */

const { areaOf } = require("../place-candidates/area-names");
const { townCandidate } = require("../place-candidates/known-towns");
const { isWideArea, townsInArea } = require("../place-candidates/area-towns");
const { townHighlights } = require("../place-candidates/town-highlights");
const { parsePlaceRef } = require("../place-candidates/place-ref");
const { sanitizeTrustedSpatialScope } = require("../place-candidates/spatial-scope");

// "Italien" has no address above it; "Toscana, Italien" does.
const isCountry = (label, context) => Boolean(context?.country_code) && !String(label).includes(",") &&
  ![context.locality, context.municipality, context.county, context.region].some(Boolean);

async function outlineOf(placeRef, scope, placeResolver) {
  if (!placeRef || typeof placeResolver?.lookupOutline !== "function") return null;
  const outline = await placeResolver.lookupOutline(placeRef, { detailKm: scope.diagonal_km / 2000 });
  return outline?.status === "ok" && outline.rings.length ? outline.rings : null;
}

function townChoice(town, highlights, { area, language, placeSelectionStore }) {
  const { title, label, candidate } = townCandidate(town, { area, language });
  const { lat, lng, confidence, provenance, attribution, license } = candidate;
  const selection = placeSelectionStore.issue(candidate, label);
  return selection ? [{ label, title, query: label, lat, lng, confidence, provenance, attribution, license, ...highlights, selection_id: selection }] : [];
}

/** The same resolution, or a question with the area's towns when it is too wide. */
async function askForTown(resolution, { placeResolver = null, placeSelectionStore = null, language: wanted = "en" } = {}) {
  const { anchor, intake, placeContext, spatialScope } = resolution;
  if (!anchor || intake.mode !== "place" || !placeSelectionStore || !isWideArea(spatialScope)) return resolution;
  const language = wanted === "sv" ? "sv" : "en";
  const label = String(intake.resolved?.label || "").trim();
  const known = areaOf(parsePlaceRef(intake.resolved?.place_ref)?.osmRef, language);
  const country = known ? known.whole : isCountry(label, placeContext);
  const area = known?.title || label.split(",")[0].trim();
  let towns = [], highlights = [];
  try {
    const rings = country ? null : await outlineOf(intake.resolved?.place_ref, sanitizeTrustedSpatialScope(spatialScope), placeResolver);
    if (country || rings) towns = townsInArea({ country: country ? known?.country || placeContext.country_code : null, rings });
    highlights = townHighlights(towns, language);
  } catch {
    return resolution;
  }
  const candidates = towns.flatMap((town, at) => townChoice(town, highlights[at], { area: country ? null : area, language, placeSelectionStore }));
  if (!candidates.length) return resolution;
  return { anchor: null, placeContext: null, intake: { ...intake, status: "unresolved", resolved: null, blockers: ["place_area_too_wide"],
    candidates_considered: candidates.length, candidates, area: { label: area } } };
}

module.exports = { askForTown };

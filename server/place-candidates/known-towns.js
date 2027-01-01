"use strict";

/**
 * A town as Parranda offers it in a wide area, and the way back to it. The day
 * that follows is kept and shared under the town's written name ("Alcúdia,
 * Mallorca, Spanien"), which the map cannot always read: it finds a music
 * school, or two districts called Ubud. Where the map has no single answer, the
 * one town of that name that travellers write about in that area is meant.
 */

const { haversineKm } = require("../candidates/area-intelligence");
const { areasNamed, countryName } = require("./area-names");
const { hasTownName, insideRings, townsOfCountry, SAME_TOWN_KM } = require("./area-towns");
const { toPlaceRef } = require("./place-ref");
const { resolveWithStatus } = require("./place-resolver-status");
const { fold } = require("./place-gazetteer");

const STRONG = new Set(["high", "medium"]);
let codes = null;

function countryCode(name) {
  if (!codes) {
    codes = new Map();
    for (const language of ["en", "sv"]) for (const code of townsOfCountry.keys()) {
      const written = countryName(code, language);
      if (written) codes.set(fold(written), code);
    }
  }
  return codes.get(fold(name)) || null;
}

/** `area` is the name it was offered under, and null for a whole country. */
function townCandidate(town, { area = null, language }) {
  const title = (language === "sv" && town.nameSv) || town.name;
  const label = [title, ...[area, countryName(town.country, language)].filter((part) => part && part !== title)].join(", ");
  return { title, label, candidate: { label, lat: town.lat, lng: town.lng, confidence: "medium", provenance: "geonames", attribution: "GeoNames", license: "CC-BY-4.0",
    admin_context: { locality: town.name, ...(area ? { region: area } : {}), country: countryName(town.country, "en"), country_code: town.country } } };
}

/** The town a name written that way means: "town, country" or "town, area, country". */
async function knownTown(query, { language, lookupOutline }) {
  const parts = String(query || "").split(",").map((part) => part.trim());
  const country = parts.length === 2 || parts.length === 3 ? countryCode(parts.at(-1)) : null;
  if (!country || parts.some((part) => !part)) return null;
  let towns = townsOfCountry.get(country).filter((town) => hasTownName(town, [parts[0]]));
  if (!towns.length) return null;
  let area = null;
  if (parts.length === 3) {
    area = areasNamed(parts[1], { language }).find((known) => known.exact && [null, country].includes(known.candidate.admin_context.country_code));
    if (!area || typeof lookupOutline !== "function") return null;
    const outline = await lookupOutline(toPlaceRef(area.candidate.osm_ref));
    if (outline?.status !== "ok") return null;
    towns = towns.filter((town) => insideRings(town, outline.rings));
  }
  return towns.length === 1 ? { town: townCandidate(towns[0], { area: area?.title, language }).candidate, placed: Boolean(area) } : null;
}

/** The same resolver, with the town looked up where it has no single answer. */
function withKnownTowns(resolver) {
  const resolve = async (query, context) => (await resolve.resolveWithStatus(query, context)).candidates;
  Object.assign(resolve, resolver);
  resolve.resolveWithStatus = async (query, context = {}) => {
    const answer = await resolveWithStatus(resolver, query, context);
    const strong = answer.candidates.filter((candidate) => STRONG.has(String(candidate?.confidence).toLowerCase()));
    if (strong.length === 1) return answer;
    const known = await knownTown(query, { language: context.language === "sv" ? "sv" : "en", lookupOutline: resolver.lookupOutline }).catch(() => null);
    // "Victoria, Kanada" can be several towns; then the reader is asked, as before.
    if (!known || !known.placed && !strong.every((candidate) => haversineKm(candidate, known.town) <= SAME_TOWN_KM)) return answer;
    return { status: "ok", candidates: [known.town] };
  };
  return resolve;
}

module.exports = { townCandidate, withKnownTowns };

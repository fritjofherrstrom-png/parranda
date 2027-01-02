"use strict";

/**
 * The names of whole islands, regions and countries, for the place search.
 * The map search knows places by their local and English names and leaves
 * islands out, so "Mallorca", "Kreta" and "Italien" gave farms and streets of
 * that name. config/travel-areas.json (scripts/build-travel-places.js) holds
 * the areas travellers write about, with the number of each one's outline.
 *
 * It only gives a name and that number. Where the area lies and how wide it is
 * the server reads from the map once the reader has chosen it, like a link.
 */

const { fold } = require("./place-gazetteer");
const register = require("../../config/travel-areas.json");

const PREFIX_MIN = 3;
// A half-written name offers only an area many write about.
const PREFIX_GUIDES = 8;
const EXACT_LIMIT = 2;

const everyday = (name) => name.replace(/ Islands?$/i, "");
const areas = register.areas.map(([name, kind, country, lat, lng, guides, relation, nameSv]) => ({
  // A `nation` is a country to its reader, in another one's borders: Scotland.
  name, nameSv: nameSv || name, kind: kind === "nation" ? "country" : kind, whole: kind === "country", country: country ? country.toLowerCase() : null, lat, lng, guides, osmRef: `relation/${relation}`,
  keys: [...new Set([name, everyday(name), nameSv || name].map(fold))],
}));

function countryName(code, language) {
  // "Hong Kong SAR China" is Hong Kong to everyone but the register.
  try { return new Intl.DisplayNames([language], { type: "region", fallback: "none" }).of(code.toUpperCase())?.replace(/ SAR\b.*$/, "") || null; } catch { return null; }
}

function toChoice(area, language, exact) {
  const title = language === "sv" ? area.nameSv : area.name;
  const country = area.country ? countryName(area.country, language === "sv" ? "sv" : "en") : null;
  const context = country && fold(country) !== fold(title) ? country : "";
  const query = [title, context].filter(Boolean).join(", ");
  return { title, context, query, kind: area.kind, exact, guides: area.guides,
    candidate: { label: query, lat: area.lat, lng: area.lng, confidence: "medium", provenance: "wikidata", osm_ref: area.osmRef,
      attribution: "Wikidata", license: "CC0-1.0",
      admin_context: { country: area.country ? countryName(area.country, "en") : null, country_code: area.country } } };
}

/** Areas of exactly this name, else the best known one it may become. */
function areasNamed(query, { language = null } = {}) {
  const wanted = fold(query);
  if (!wanted) return [];
  const exact = areas.filter((area) => area.keys.includes(wanted));
  if (exact.length) return exact.sort((a, b) => b.guides - a.guides).slice(0, EXACT_LIMIT).map((area) => toChoice(area, language, true));
  if (wanted.length < PREFIX_MIN) return [];
  const [best] = areas.filter((area) => area.guides >= PREFIX_GUIDES && area.keys.some((key) => key.startsWith(wanted))).sort((a, b) => b.guides - a.guides);
  return best ? [toChoice(best, language, false)] : [];
}

/**
 * What people call the area with this outline; the map may name it after its
 * council ("Cabildo Insular de Lanzarote"). `whole`: all of `country`.
 */
function areaOf(osmRef, language) {
  const area = areas.find((known) => known.osmRef === osmRef);
  return area ? { title: language === "sv" ? area.nameSv : area.name, whole: area.whole, country: area.country } : null;
}

module.exports = { areasNamed, areaOf, countryName };

"use strict";

/**
 * The world's large towns and its countries by name: what tells that a listing,
 * or the whole site it stands on, is somewhere else than the city asked about.
 */

const { haversineKm } = require("../candidates/area-intelligence");
const { fold } = require("./categories");
const large = require("../../config/large-towns.json");

const NEAR_KM = 45;
// Towns that are also what a room, a cinema or a museum is called.
const ALSO_WORDS = new Set("metro victoria orange independence concord paradise surprise enterprise dali samba man bar nada golfe serra union central zenith palace same most".split(" "));

const keyOf = (value) => fold(value).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const towns = new Map(); // name -> [{ lat, lng, country }]
for (const [country, rows] of Object.entries(large.towns)) {
  for (const [name, lat, lng, home] of rows) {
    // "Newcastle upon Tyne" and "Frankfurt am Main" are mostly named without the river.
    for (const key of new Set([name, home, name.replace(/ (?:upon|am|an der|am) .*$/, ""), name.replace(/\s*\(.*$/, "")].filter(Boolean).map(keyOf))) {
      if (!ALSO_WORDS.has(key)) towns.set(key, [...(towns.get(key) || []), { lat, lng, country }]);
    }
  }
}

const countries = new Map();
for (const language of ["en", "sv", "de", "fr", "es", "it", "pt", "da", "nl", "nb", "fi", "pl", "cs", "ru", "uk", "el", "tr", "th", "ja", "ko", "zh"]) {
  const names = new Intl.DisplayNames([language], { type: "region", fallback: "none" });
  for (const code of Object.keys(large.towns)) { const name = names.of(code); if (name) countries.set(keyOf(name), code); }
}
for (const [name, code] of [["usa", "US"], ["uk", "GB"], ["england", "GB"], ["scotland", "GB"], ["wales", "GB"], ["the netherlands", "NL"], ["holland", "NL"], ["czech republic", "CZ"], ["ประเทศไทย", "TH"]]) countries.set(keyOf(name), code);

const nearest = (places, point) => places?.reduce((best, place) => (!best || haversineKm(place, point) < haversineKm(best, point) ? place : best), null) || null;

/** The large town of this name that lies closest to the city, or null. */
const largeTown = (name, point) => nearest(towns.get(keyOf(name)), point);

/** The country of the closest large town: what a city is in when nobody said. */
function countryAround(point) {
  let best = null;
  for (const places of towns.values()) for (const place of places) { const km = haversineKm(place, point); if (!best || km < best.km) best = { km, country: place.country }; }
  return best && best.km < 150 ? best.country : null;
}

/** "Norway" in an Austrian city: another country, named as such. */
function otherCountry(name, own) {
  const key = keyOf(name), code = countries.get(key);
  // Atlanta is in Georgia too.
  return Boolean(own && code && code !== own && !(own === "US" && key === "georgia"));
}

/** "Lotus Arena, Phuket, Thailand": what is written between the house and the country, or null. */
function statedInAddress(address) {
  const parts = String(address || "").split(/\s*,\s*/).filter(Boolean), country = countries.get(keyOf(parts.at(-1) || ""));
  return parts.length > 2 && country ? { house: parts[0], towns: parts.slice(1, -1), country } : null;
}

const TOWN = "\\p{Lu}[\\p{L}'’.-]+(?:[ -]\\p{L}[\\p{L}'’.-]+){0,3}";
// "Cromwell Road, London SW7 5BD", "5020 Salzburg" and "Austin, TX 78701".
const ADDRESSES = [
  new RegExp(`(${TOWN}),?\\s+[A-Z]{1,2}\\d[A-Z\\d]?\\s?\\d[A-Z]{2}(?![\\p{L}\\d])`, "gu"),
  new RegExp(`(?<![\\d.,:/€$£+-])(?:[A-Z]{1,2}-)?(?:\\d{4,5}|\\d{3} \\d{2})\\s+(${TOWN})`, "gu"),
  new RegExp(`(${TOWN}),\\s+[A-Z]{2}\\s+\\d{5}(?!\\d)`, "gu"),
];
const isYear = (text) => /^(?:19|20)\d\d\s/.test(text);
const LOCALITY = /"addressLocality"\s*:\s*"([^"]{2,60})"/g;

/** The large town at the start or the end of some words: "South Kensington London". */
function townIn(words, point) {
  const parts = words.split(/[\s]+/);
  for (let count = Math.min(4, parts.length); count > 0; count -= 1) {
    for (const [name, at] of [[parts.slice(0, count).join(" "), "first"], [parts.slice(-count).join(" "), "last"]]) {
      const found = largeTown(name, point);
      if (found) return { ...found, name: keyOf(name), at };
    }
  }
  return null;
}

/**
 * The town a site says it is in, when that is not this one: its address is
 * there, it names that town again, and never the city or a town around it. The
 * map kept a closed club's address after its name had moved to Birmingham.
 */
function siteElsewhere({ text, html = "" }, { lat, lng, names = [] }) {
  const point = { lat, lng };
  const stated = new Map();
  const add = (words) => {
    const town = words && townIn(words.trim(), point);
    if (!town) return false;
    const km = haversineKm(town, point);
    if (km <= NEAR_KM) return true;
    const known = stated.get(town.name) || { km, count: 0 };
    stated.set(town.name, { km, count: known.count + 1 });
    return false;
  };
  for (const form of ADDRESSES) for (const found of text.matchAll(form)) if (!isYear(found[0]) && add(found[1])) return null;
  for (const [, name] of html.matchAll(LOCALITY)) if (add(name)) return null;
  if (!stated.size) return null;
  const plain = ` ${keyOf(text)} `;
  const mentions = (key) => (key.length > 2 ? (plain.match(new RegExp(`(?<= )${key}(?= )`, "gu")) || []).length : 0);
  const [[town]] = [...stated].sort((a, b) => b[1].count - a[1].count);
  const around = [...towns].filter(([, places]) => places.some((place) => Math.abs(place.lat - lat) < 1 && haversineKm(place, point) <= NEAR_KM)).map(([key]) => key);
  const own = Math.max(0, ...new Set([...names.map(keyOf), ...around]).values().map(mentions));
  return mentions(town) >= 2 && own * 4 <= mentions(town) ? town : null;
}

module.exports = { countryAround, largeTown, otherCountry, siteElsewhere, statedInAddress };

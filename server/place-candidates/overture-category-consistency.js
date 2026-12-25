"use strict";

// A negative consistency check, never a name-to-category mapper. Two fields
// must describe a named physical feature before an inferred food claim is
// withheld. Missing hours, a name alone or a news URL alone says no such thing.
const FOOD_TYPES = new Set(["restaurant", "cafe", "bar"]);
const FEATURES = new Set([
  "statue", "sculpture", "memorial", "monument", "staty", "skulptur",
  "denkmal", "estatua", "escultura", "monumento",
]);
// Offices no one eats at, by the words only such an office goes under. One live
// day had a law firm as its lunch.
const OFFICES = new Set([
  "lawyers", "attorneys", "solicitors", "abogados", "advogados", "avocats", "avvocati", "advokater", "advokatbyra", "advokatbyran", "advokatfirma",
  "rechtsanwalte", "kanzlei", "advocaten", "notaria", "notaires", "accountants", "asesoria", "gestoria", "revisorer",
  "inmobiliaria", "imobiliaria", "immobiliare", "immobilier", "immobilien", "makelaars", "fastighetsmaklare", "realty", "realtors",
  "dental", "dentists", "dentista", "dentistas", "odontologia", "tandlakare", "tandvard", "tandlaege", "zahnarzt", "zahnarzte",
]);
const BUSINESS = /\b(?:restaurant|restaurang|restaurante|ristorante|cafe|caffe|cafeteria|coffee|bistro|brasserie|grill|kitchen|tavern|taverna|trattoria|osteria|pub|bar|pizzeria|diner|eatery|taberna|tasca|bodega|meson|asador|cerveceria|cantina|taqueria|gasthaus|wirtshaus|krog|krogen|matsal)\b/;
const ARTICLES = /^(?:the|a|an|le|la|el|il|der|die|das|den|det)\s+/;
const fold = value => String(value || "").normalize("NFKD").replace(/\p{M}/gu, "")
  .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

function hasContradictoryFoodListing({ name, type, website } = {}) {
  if (!FOOD_TYPES.has(type) || typeof name !== "string" || name.length > 300) return false;
  const label = fold(name);
  if (BUSINESS.test(label)) return false;
  if (typeof website !== "string" || website.length > 2048) return false;
  const words = label.replace(ARTICLES, "").split(" ");
  const feature = words.length >= 2 && FEATURES.has(words.at(-1)) ? words.at(-1)
    : words.length >= 3 && FEATURES.has(words[0]) && ["of", "to", "de", "van", "von", "av"].includes(words[1]) ? words[0] : null;
  // The name and the business's own address both say the office.
  const office = words.find(word => OFFICES.has(word));
  if (!feature && !office) return false;
  try {
    const url = new URL(website);
    if (!["http:", "https:"].includes(url.protocol)) return false;
    if (office && fold(url.hostname).replace(/ /g, "").includes(office)) return true;
    if (!feature) return false;
    const pathname = decodeURIComponent(url.pathname);
    if (!/(?:^|\/)(?:news|articles?|stories|wiki)(?:\/|$)/i.test(pathname)) return false;
    return fold(pathname).split(" ").includes(feature);
  } catch (_) { return false; }
}

module.exports = { hasContradictoryFoodListing };

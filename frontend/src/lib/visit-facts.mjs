import { readableSourceName } from "./source-names.mjs";

/**
 * The practical facts a source states about a stop (server: visit-facts.js),
 * as short lines that name it. A fact that is absent or outside the known
 * values is not said, and nothing here speaks of the walk between stops.
 */
const WHEELCHAIR = { yes: { sv: "ja", en: "yes" }, limited: { sv: "delvis", en: "partly" }, no: { sv: "nej", en: "no" } };
const RESERVATION = {
  required: { sv: "Bokning krävs", en: "Booking required" },
  recommended: { sv: "Bokning rekommenderas", en: "Booking recommended" },
};
const FEE = { yes: { sv: "Entré kostar", en: "Admission charged" }, no: { sv: "Fri entré", en: "Free admission" } };
const ON_MENU = {
  vegetarian: { sv: "vegetariskt", en: "vegetarian" }, vegan: { sv: "veganskt", en: "vegan" },
  gluten_free: { sv: "glutenfritt", en: "gluten-free" }, halal: { sv: "halal", en: "halal" }, kosher: { sv: "kosher", en: "kosher" },
};
const ALL_OF_IT = {
  vegetarian: { sv: "Bara vegetariskt", en: "Vegetarian only" }, vegan: { sv: "Bara veganskt", en: "Vegan only" },
  gluten_free: { sv: "Bara glutenfritt", en: "Gluten-free only" }, halal: { sv: "Bara halal", en: "Halal only" }, kosher: { sv: "Bara kosher", en: "Kosher only" },
};
const pick = (labels, value, lang) => (Object.hasOwn(labels, value ?? "") ? labels[value][lang] : null);
const sentenceCase = (text) => text.charAt(0).toUpperCase() + text.slice(1);

/** One line per source for the visit and the table, one for step-free access. */
export function stopVisitFactLines(stop, lang = "en") {
  const facts = stop?.visit_facts && typeof stop.visit_facts === "object" ? stop.visit_facts : {};
  const language = lang === "sv" ? "sv" : "en";
  const lines = new Map();
  const add = (kind, key, text) => {
    const raw = facts[key]?.source;
    const source = raw === "catalog" ? (language === "sv" ? "Parrandas katalog" : "Parranda’s catalog") : readableSourceName(raw);
    if (!text || !source) return;
    const id = `${kind}:${source}`;
    if (!lines.has(id)) lines.set(id, { kind, source, parts: [] });
    lines.get(id).parts.push(text);
  };
  add("visit", "reservation", pick(RESERVATION, facts.reservation?.value, language));
  add("visit", "fee", pick(FEE, facts.fee?.value, language));
  const price = facts.price?.value;
  add("visit", "price", /^\${1,4}$/.test(price) ? (language === "sv" ? `Prisnivå ${price} av $$$$` : `Price level ${price} of $$$$`) : null);
  // The menu's kinds of food read as one phrase per source: "Vegetariskt och
  // veganskt på menyn". "Only" says more, and vegan only is vegetarian too.
  const menu = new Map();
  for (const key of Object.keys(ON_MENU)) {
    const fact = facts[key];
    if (key === "vegetarian" && facts.vegan?.value === "only") continue;
    if (fact?.value === "only") add("visit", key, ALL_OF_IT[key][language]);
    if (fact?.value === "yes") menu.set(fact.source, [...(menu.get(fact.source) || []), key]);
  }
  for (const keys of menu.values()) {
    const names = new Intl.ListFormat(language, { type: "conjunction" }).format(keys.map((key) => ON_MENU[key][language]));
    add("visit", keys[0], sentenceCase(`${names} ${language === "sv" ? "på menyn" : "on the menu"}`));
  }
  const wheelchair = pick(WHEELCHAIR, facts.wheelchair?.value, language);
  add("access", "wheelchair", wheelchair && `${language === "sv" ? "Rullstol" : "Wheelchair"}: ${wheelchair}`);
  add("access", "wheelchair_toilet", facts.wheelchair_toilet?.value === "yes"
    ? (language === "sv" ? "Rullstolsanpassad toalett" : "Wheelchair-accessible toilet") : null);
  return [...lines.values()]
    .sort((a, b) => Number(a.kind === "access") - Number(b.kind === "access"))
    .map(({ kind, source, parts }) => ({ kind, text: `${parts.join(" · ")} · ${language === "sv" ? "enligt" : "according to"} ${source}` }));
}

/** The one fact that can spoil the day unread: said on the closed row too. */
export function stopReservationLabel(stop, lang = "en") {
  const fact = stop?.visit_facts?.reservation;
  return fact?.source ? pick(RESERVATION, fact.value, lang === "sv" ? "sv" : "en") : null;
}

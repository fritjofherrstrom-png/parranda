/**
 * The pages' own words: the document title and description each page ships
 * with, in both languages.
 *
 * The build is static and cannot read `?lang=`, so each page is prebuilt once
 * per language (src/pages and src/pages/sv) and Express serves the one the
 * request asks for. The islands set the same title after hydration, from the
 * same strings here, so the tab never changes words when React takes over.
 *
 * Pure: no DOM.
 */

const pick = (lang) => (sv, en) => (lang === "sv" ? sv : en);

/** @param {"sv" | "en"} lang */
export function landingPageCopy(lang) {
  const t = pick(lang);
  return {
    title: t("Parranda — Nästa stopp?", "Parranda — Next stop?"),
    description: t(
      "Skriv en stad. Parranda bygger en dag med rätt rytm, kvarter och tider.",
      "Type any city. Parranda builds a day with the right rhythm, neighborhoods and timing.",
    ),
  };
}

/** @param {"sv" | "en"} lang */
export function plannerPageCopy(lang) {
  const t = pick(lang);
  return {
    title: t("Parranda — planera plats", "Parranda — plan this place"),
    description: t(
      "Skriv en stad. Parranda bygger en dag med rätt rytm, kvarter och tider.",
      "Type any city. Parranda builds a day with the right rhythm, neighborhoods and timing.",
    ),
  };
}

/** @param {"sv" | "en"} lang */
export function notFoundPageCopy(lang) {
  const t = pick(lang);
  return {
    title: t("Parranda — sidan finns inte", "Parranda — page not found"),
    description: t(
      "Adressen leder inte till någon sida i Parranda.",
      "This address doesn't lead to a page in Parranda.",
    ),
  };
}

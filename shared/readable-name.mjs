/**
 * A name the reader can read. A place whose own name has no Latin letter
 * (清水寺, Λευκός Πύργος) may carry the name its source gives in Swedish or
 * English, or in the source's own romanisation. Nothing is translated or
 * transliterated here, and the local name stays the place's identity.
 */
const LATIN = /\p{Script=Latin}/u;
const LETTER = /\p{L}/u;
const ROMANISED = /^name:[a-z]{2,3}[-_](?:latn|rm)$/i;
const LANGS = ["sv", "en"];

const readable = (value) => {
  if (typeof value !== "string") return null;
  const text = value.replace(/\s+/g, " ").trim();
  return text && text.length <= 160 && LATIN.test(text) && !/[\u0000-\u001f\u007f<>]|https?:/i.test(text) ? text : null;
};
/** true when the name has letters and none of them is Latin. */
export const needsReadableName = (name) => typeof name === "string" && LETTER.test(name) && !LATIN.test(name);

/** @returns {{ sv?: string, en?: string } | null} */
export function normalizeReadableNames(value, name) {
  if (!value || typeof value !== "object" || !needsReadableName(name)) return null;
  const names = {};
  for (const lang of LANGS) {
    const text = readable(value[lang]);
    if (text) names[lang] = text;
  }
  return Object.keys(names).length ? names : null;
}

export function osmReadableNames(tags) {
  if (!needsReadableName(tags?.name)) return null;
  const romanised = Object.keys(tags).filter((key) => ROMANISED.test(key)).sort()[0];
  const en = [tags["name:en"], tags.int_name, tags["name:latin"], tags[romanised]].map(readable).find(Boolean);
  return normalizeReadableNames({ sv: tags["name:sv"], en }, tags.name);
}

const labelOf = (stop) => String(stop?.label || stop?.name || "").trim();

/** The name to show, and the local one beneath it when the two differ. */
export function stopTitle(stop, lang = "en") {
  const local = labelOf(stop);
  const names = normalizeReadableNames(stop?.readable_name, local);
  const title = names && ((lang === "sv" ? names.sv : null) || names.en);
  return title ? { title, local } : { title: local, local: null };
}
export const stopTitleText = (stop, lang = "en") => stopTitle(stop, lang).title;

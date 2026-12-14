// Readable names for the raw provider tokens a place or event source can
// carry. This only renames a whole token; any other label is shown exactly as
// the source gave it, so a source that must be credited is never hidden.
// The server sends a source's own name where it has one; these tokens are what
// reaches a reader from rows with no name (osm, overture, wikidata) and from
// days saved or shared before the server preferred the name.
const SOURCE_NAMES = {
  overture: "Overture Maps",
  osm: "OpenStreetMap",
  openstreetmap: "OpenStreetMap",
  wikidata: "Wikidata",
  "visit-sweden-napi": "Visit Sweden National API",
};

export function readableSourceName(value) {
  const label = typeof value === "string" ? value.trim() : "";
  const known = label.toLowerCase();
  return Object.hasOwn(SOURCE_NAMES, known) ? SOURCE_NAMES[known] : label;
}

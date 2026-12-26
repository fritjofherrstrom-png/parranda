"use strict";

/**
 * Where the venues and towns of one city are: name -> point, kept for good.
 *
 * Names come from events that carry a coordinate, from OpenStreetMap and from
 * Wikidata: whole lists, asked for once a week. No venue is looked up by itself:
 * the public geocoder the planner needs is not for looking up lists of names.
 */

const { haversineKm } = require("../candidates/area-intelligence");
const { fold } = require("./categories");
const { readWhole, venueFile, writeWhole } = require("./city-store");

const MAX_MATCH_KM = 40;
const MAX_NAMES = 15_000;
// A bare kind of place names no particular one.
const GENERIC = /^(the )?(theatre|theater|teater|teatro|museum|musee|museo|museu|kino|cinema|library|bibliothek|bibliotek|biblioteca|bibliotheque|kirche|kyrka|church|eglise|park|arena|stadium|hall|sala|salle|centre|center|zentrum|club|auditorium|market|markt|torg|online|various|diverse|varios|divers.*|olika.*|tba|city|centro)$/;

// "Stora salen", "Studio 2" and "4階展示室" are rooms: the house is another name.
const KIND_AND_ROOM = /^(?:performance|concert|show|film|f[oö]rest[aä]llning|konsert|vorstellung|konzert|spectacle|funci[oó]n|concierto|espect[aá]culo|espet[aá]culo|concerto|spettacolo|voorstelling|forestilling|esitys|konsertti)\s*\|\s*([^|]+)$/i;
const ROOM = /^((stora|lilla|main|large|small|great|grosser?|kleiner?|grande|petite?|gran|grote|kleine)\s)?(scen(e|en)?|stage|hall|salen?|salle|sala|saal|room|studio|foyer|zaal|auditorium|auditorio)(\s?(\d+|[a-z]))?$|^(大|小|中|別館|本館|新館|\d+階).*$|^(大|小|中|多目的)?ホール$|(^|\s)(plan|floor|level|etage|piso|vaning)\s?\d+$/u;

// "Linhartova dvorana" where a feed should name the town: a hall and some name.
const ROOM_WORD = /(^|\s)(scen[ea]?|stage|hall|salen?|salle|sala|saal|room|studio|foyer|zaal|auditori(um|o)|dvorana|preddverje|galerija|galerie|gallery)(\s|$)/;

const nameKey = (value) => fold(value).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const isTelling = (key) => key.length >= (/[a-z]/.test(key) ? 5 : 2) && !GENERIC.test(key);

const isRoom = (name) => nameKey(name).includes(" ") && ROOM_WORD.test(nameKey(name));

// "Main stage, Kulturhuset" is found under its house when the stage is not known.
function venueKeys(name) {
  const parts = String(name || "").split(/\s*[,|(]\s*|\s+[–—-]\s+/);
  return [...new Set([name, ...parts].map(nameKey))].filter(isTelling);
}

function townKeys(name) {
  const text = String(name || "").replace(/\d+/g, " ");
  return [...new Set([text, ...text.split(/[/,(–-]/)].map(nameKey))].filter((key) => key.length > 1);
}

function createVenueTable({ dir = null, city }) {
  const file = dir && venueFile(dir, city.id);
  const stored = file && readWhole(file);
  // An earlier version also wrote down the names it had not found.
  const points = (rows) => new Map(Object.entries(rows || {}).filter(([, point]) => Array.isArray(point)));
  const venues = points(stored?.venues);
  const towns = points(stored?.towns);
  const houses = new Map(); // a source's label -> the house it is, or null
  let changed = false;

  function put(table, key, value) {
    if (!key || table.has(key) || table.size >= MAX_NAMES) return;
    table.set(key, value);
    houses.clear();
    changed = true;
  }
  const near = (point) => haversineKm(city, point) <= MAX_MATCH_KM;
  const rounded = (point) => [Number(point.lat.toFixed(6)), Number(point.lng.toFixed(6))];

  function learnVenue(name, point) {
    const key = nameKey(name);
    if (isTelling(key) && Number.isFinite(point?.lat) && near(point)) put(venues, key, rounded(point));
  }

  // Two houses of one name some way apart: the name alone tells neither.
  function learnVenues(rows) {
    const byKey = new Map();
    for (const row of rows) for (const name of row.names) for (const key of [nameKey(name), nameKey(name.replace(/\(.*$/, ""))]) {
      if (isTelling(key)) byKey.set(key, [...(byKey.get(key) || []), row]);
    }
    for (const [key, places] of byKey) if (places.every((place) => haversineKm(places[0], place) <= 1)) learnVenue(key, places[0]);
  }

  // Towns far away are learned too: that is what tells a listing is elsewhere.
  function learnTown(name, point) {
    if (Number.isFinite(point?.lat)) for (const key of townKeys(name)) put(towns, key, rounded(point));
  }

  function pointOf(table, keys) {
    const found = keys.map((key) => table.get(key)).find(Boolean);
    return found ? { lat: found[0], lng: found[1] } : null;
  }
  const venuePoint = (name) => pointOf(venues, venueKeys(name));
  // "Zeitz MOCAA" is the one "Zeitz Museum of Contemporary Art Africa (MOCAA)".
  function housePoint(label) {
    const words = nameKey(label).split(" ");
    if (words.length < 2 && words[0].length < 8) return null;
    const points = [...venues].filter(([key]) => { const own = new Set(key.split(" ")); return words.every((word) => own.has(word)); })
      .map(([, [lat, lng]]) => ({ lat, lng }));
    return points.length && points.every((point) => haversineKm(points[0], point) <= 0.3) ? points[0] : null;
  }
  // Looked up once per label: it goes through every venue there is.
  function houseNamed(label) {
    if (!houses.has(label)) houses.set(label, venuePoint(label) || housePoint(label));
    return houses.get(label);
  }
  /**
   * The house a listing belongs to when it is read in the house's own calendar
   * and names no place, or only a room there.
   */
  function houseOf(event, source) {
    // "Performance | Main stage": the room comes last.
    const [, room = event.venue] = event.venue?.match(KIND_AND_ROOM) || [];
    if (event.city || (room && !ROOM.test(nameKey(room)))) return null;
    const found = source.wide ? null : houseNamed(source.label);
    return found && { venue: room ? `${source.label}, ${room}` : source.label, point: found };
  }
  const townPoint = (name) => pointOf(towns, townKeys(name));

  function save() {
    if (!file || !changed) return;
    changed = !writeWhole(file, { venues: Object.fromEntries(venues), towns: Object.fromEntries(towns) });
  }

  return { houseOf, learnTown, learnVenue, learnVenues, save, townPoint, venuePoint };
}

module.exports = { createVenueTable, isRoom, nameKey, townKeys };

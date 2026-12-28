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

// The map knows a "Stora scenen", and it is the amusement park's: the name of a
// room alone finds no house.
const ONLY_A_ROOM = /^(?:(?:stora|lilla|nya|main|large|small|great|upper|lower|gro(?:ss|ß)e[rs]?|kleine[rs]?|grande|petite?|gran|grote|kleine|velky|maly) )?(?:scen(?:e|en)?|stage|hall|salen?|salle|sala|saal|sal|buhne|room|studio|foajen?|parkettfoyer|foyer|zaal|galerie|gallery|galleria|venue|haus|blackbox|black box|cafe|bar|plan|plats)(?: (?:\d{1,2}|[a-h]))?$/;

// Folded labels such as "ホールＤ５" or "1º Andar" identify a room within a
// building. Keep them with the host and out of city-wide map lookups.
const INTERNAL_LOCATION = /^(?:ホール ?(?:[a-z]\d{0,2}|\d{1,2})|koncertsalen|konsertsalen|studiescenen|\d{1,2}(?:st|nd|rd|th) floor|ground floor|\d{1,2}o? andar|res do chao)$/u;
const roomOnly = (key) => ONLY_A_ROOM.test(key) || INTERNAL_LOCATION.test(key);
// Calendars sometimes put the venue at the end of the headline, or before
// a quoted title. Require a venue word as well as an exact local map entry.
const AT_END = / (?:al|alla|at|på|en el|en la|au) (\p{Lu}[\p{L}\p{M}\d .'’-]{7,75})$/u;
const BEFORE_TITLE = /^(?:Al|Alla|At|På|En el|En la|Au) (\p{Lu}[\p{L}\p{M}\d .'’-]{7,75}) ["“«]([^"”»]{2,})["”»]$/u;
const PLACE_WORD = /\b(?:teatro|theatre|theater|teater|teatern|museo|museum|museet|musee|cinema|galleria|gallery|galeria|galerie|galleri|auditorium|centrale)\b/;
const nameKey = (value) => fold(value).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const isTelling = (key) => key.length >= (/[a-z]/.test(key) ? 5 : 2) && !GENERIC.test(key) && !roomOnly(key);

const isRoom = (name) => nameKey(name).includes(" ") && ROOM_WORD.test(nameKey(name));

// "Main stage, Kulturhuset" is found under its house when the stage is not known.
function venueKeys(name) {
  const parts = String(name || "").split(/\s*[,|(]\s*|\s+[–—-]\s+/);
  return [...new Set([name, ...parts].map(nameKey))].filter(isTelling);
}

// "Rua Serpa Pinto, 4, 1200-444 Lisboa", "12 rue de la Paix" and "Danziger Str.
// 172, 10407 Berlin": the street and its number, in the words the map uses.
const NUMBER = "\\d{1,4}\\s?[a-zA-Z]?(?:\\s?(?:bis|ter))?(?:\\s?[-–/]\\s?\\d{1,4}[a-zA-Z]?)?";
const STREET_THEN_NUMBER = new RegExp(`^(\\p{L}[\\p{L}\\d.'’ -]*?\\p{L}\\.?)(?:\\s+|(?<=\\.))(?:n[.ºo°]*\\s*)?(${NUMBER})(?=$|[\\s./])`, "u");
const NUMBER_THEN_STREET = new RegExp(`^(${NUMBER})\\s+(\\p{L}[\\p{L}\\d.'’ -]{3,})$`, "u");
const ONLY_NUMBER = new RegExp(`^(?:n[.ºo°]*\\s*)?(${NUMBER})(?=$|\\s)`, "u");
const WRITTEN_OUT = [[/str\.?$/, "straße"], [/\bStr\.?$/, "Straße"], [/^R\. /, "Rua "], [/^Av\. /, "Avenida "], [/^Lg\. |^Lgo\. /, "Largo "], [/^C\/ ?/, "Calle "], [/ St\.?$/, " Street"], [/ Ave\.?$/, " Avenue"], [/ Rd\.?$/, " Road"], [/ Blvd\.?$/, " Boulevard"], [/^W\.? (?=\d)/, "West "], [/^E\.? (?=\d)/, "East "]];
const writtenOut = (street) => WRITTEN_OUT.reduce((text, [short, long]) => text.replace(short, long), street.trim());
// "DNA. CLUB Adalbertstrasse" and "Casa Ásia, Rua da Boavista" name the house first.
const STREET_FIRST = /(?:^|\s)((?:rua|avenida|travessa|largo|praça|praca|calçada|rue|boulevard|quai|passage|calle|plaza|paseo|ronda|via|viale|piazza|corso|vicolo|carrer|passeig|ulica|ul\.)\s+\p{L}.*)$/iu;
const STREET_LAST = /^\p{L}[\p{L}-]{2,}(?:straße|strasse|gasse|weg|platz|damm|ufer|allee|gatan|gata|vägen|gränd|torget|gade|vej|gaten|veien|katu|tie|straat|gracht|laan|plein|kade)$/iu;
const STREET_JOINS = /^(?:alte[rn]?|neue[rn]?|gro(?:ß|ss)e[rn]?|kleine[rn]?|obere|untere|lange|hohe|am|an|im|in|auf|der|dem|den|zur|zum|st\.?|sankt|stora|lilla|norra|södra|östra|västra|gamla|nya|nedre|övre|store|lille|nørre|sønder|vester|øster|oude|nieuwe|korte|\d+\.)$/iu;
function streetIn(text) {
  const named = STREET_FIRST.exec(text)?.[1];
  if (named) return named;
  const words = text.split(/\s+/);
  if (words.length < 2 || !STREET_LAST.test(words.at(-1))) return text;
  let from = words.length - 1;
  while (from > 0 && STREET_JOINS.test(words[from - 1])) from -= 1;
  return words.slice(from).join(" ");
}
// "Adalbertstrasse" and "Adalbertstraße", "13A" and "13a", "9-11" and "9": the map has one of them.
const spellings = (street) => [...new Set([street, street.replace(/strasse\b/gi, (word) => (word[0] === "S" ? "Straße" : "straße")), street.replace(/ß/g, "ss")])].slice(0, 2);
const numberings = (number) => { const own = number.replace(/\s+/g, ""); return [...new Set([own, /\p{L}/u.test(own) ? own.toLowerCase() : own, own.split(/[-–/]/)[0]])]; };
const POSTCODE = /(?<!\d)(?:\d{4}-\d{3}|\d{5}|\d{3} \d{2})(?!\d)/;
const addressId = (street, number) => `${nameKey(street)} ${String(number).toLowerCase().replace(/\s+/g, "")}`;

function addressKey(text) {
  const parts = String(text || "").split(/\s*[,|(•·]\s*/).map((part) => part.trim()).filter(Boolean).slice(0, 6);
  for (const [at, part] of parts.entries()) {
    const first = NUMBER_THEN_STREET.exec(part), last = STREET_THEN_NUMBER.exec(part), next = ONLY_NUMBER.exec(parts[at + 1] || "");
    const [street, number] = first ? [first[2], first[1]] : last ? [last[1], last[2]] : /^\p{L}[\p{L}.'’ -]{4,}$/u.test(part) && next && !/^\d{4}-/.test(parts[at + 1]) ? [part, next[1]] : [];
    if (!street || street.length < 4 || street.length > 60) continue;
    const written = streetIn(writtenOut(street));
    return { id: addressId(written, number), streets: spellings(written), numbers: numberings(number), postcode: String(text).match(POSTCODE)?.[0].replace(" ", "") || null };
  }
  return null;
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
  const venues = new Map([...points(stored?.venues)].filter(([key]) => isTelling(key)));
  const towns = points(stored?.towns);
  // 0: asked, and not on the map. 1: not in the register, and the map is still to be asked.
  const addresses = new Map(Object.entries(stored?.addresses || {}));
  const houses = new Map(); // a source's label -> the house it is, or null
  let changed = false;

  function put(table, key, value) {
    if (!key || table.has(key) || table.size >= MAX_NAMES) return;
    table.set(key, value);
    houses.clear();
    looked.clear();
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
    const found = keys.map((key) => table.get(key)).find(Array.isArray);
    return found ? { lat: found[0], lng: found[1] } : null;
  }
  // Its names come with the first answer about the city, after this table.
  const isCity = (key) => (city.names || []).some((name) => nameKey(name) === key);
  const withoutCity = (key) => { const own = (city.names || []).map(nameKey).find((name) => name && key.endsWith(` ${name}`)); return own ? key.slice(0, -own.length - 1) : key; };
  const looked = new Map(); // a venue's name -> its point, or null
  function venuePoint(name) {
    if (!looked.has(name)) looked.set(name, pointOf(venues, venueKeys(name)) || nearlyNamed(name) || namePoint(name));
    return looked.get(name);
  }
  // "Teatro Tivoli BBVA" is the Teatro Tivoli, "Lido Berlin" is the Lido and
  // "Kesselhaus in der Kulturbrauerei" is there: one house by that name, or none.
  function nearlyNamed(name) {
    const inside = String(name || "").match(/ (?:in der|im|in the|at the|in|at|på|i|no|na|en el|en la|dans le|dans la|au) (.{6,})$/i)?.[1];
    for (const key of venueKeys(name).concat(inside ? venueKeys(inside) : []).map(withoutCity)) {
      if (!isTelling(key) || isCity(key)) continue;
      const exact = pointOf(venues, [key]);
      if (exact) return exact;
      // A garden programme may omit "National Botanical". Only accept an
      // exact name stem and matching map entries at one location.
      const garden = /^(.{6,}) gardens?$/.exec(key);
      if (garden && isTelling(garden[1]) && !isCity(garden[1])) {
        const points = ["botanical garden", "botanical gardens", "national botanical garden", "national botanical gardens"]
          .map((kind) => pointOf(venues, [`${garden[1]} ${kind}`])).filter(Boolean);
        if (points.length) return points.every((point) => haversineKm(point, points[0]) <= 0.3) ? points[0] : null;
      }
      const words = key.split(" ");
      for (let count = words.length - 1; count >= 2; count -= 1) { const begins = pointOf(venues, [words.slice(0, count).join(" ")].filter((part) => part.length >= 9 && !isCity(part) && !/ (?:de|da|do|der|die|das|the|of|la|le|du|del|di|i|och|and|e|y|und)$/.test(part))); if (begins) return begins; }
      if (words.length < 2 && key.length < 7) continue;
      const longer = [...venues].filter(([known]) => known.startsWith(`${key} `)).map(([, [lat, lng]]) => ({ lat, lng }));
      if (longer.length && longer.every((point) => haversineKm(longer[0], point) <= 0.3)) return longer[0];
    }
    return null;
  }
  function namePoint(name) {
    const key = nameKey(name);
    return roomOnly(key) ? null : pointOf(addresses, [`name:${key}`]);
  }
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

  function houseInTitle(event, source) {
    if (source.wide || event.venue || event.address || event.city) return null;
    const match = AT_END.exec(event.title) || BEFORE_TITLE.exec(event.title);
    if (!match) return null;
    const [, venue, title] = match;
    const key = nameKey(venue);
    if (!key.includes(" ") || !PLACE_WORD.test(key) || isCity(key)) return null;
    const point = pointOf(venues, [key]);
    return point && { venue, point, title: title?.trim() || event.title };
  }
  /**
   * The house a listing belongs to when it is read in the house's own calendar
   * and names no place, or only a room there.
   */
  function houseOf(event, source, calendar = null) {
    // A detail page can name an auditorium without repeating its building.
    // Require that building's own room list and an exact local map entry.
    if (calendar && source.kind === "directory" && !source.wide && calendar.label === source.label &&
        !event.city && !event.address && event.venue && calendar.rooms.names.includes(event.venue) &&
        new URL(event.url).origin === new URL(calendar.url).origin && !venuePoint(event.venue)) {
      const point = pointOf(venues, [nameKey(source.label)]);
      if (point) return { venue: `${source.label}, ${event.venue}`, point };
    }
    // "Performance | Main stage": the room comes last.
    const [, room = event.venue] = event.venue?.match(KIND_AND_ROOM) || [];
    // An unresolved second place field may name a different building.
    if (event.address && INTERNAL_LOCATION.test(nameKey(room))) return null;
    // "CAPITOL 2" is the second screen of the Capitol.
    const isNumbered = Boolean(room) && nameKey(room).replace(/ (?:\d{1,2}|[a-h])$/, "") === nameKey(source.label);
    if (event.city || (room && !isNumbered && !ROOM.test(nameKey(room)) && !roomOnly(nameKey(room)))) return null;
    const found = source.wide ? null : houseNamed(source.label) || (source.at ? { lat: source.at[0], lng: source.at[1] } : null);
    return found && { venue: room && !isNumbered ? `${source.label}, ${room}` : room || source.label, point: found };
  }
  // An address the map has at two places far apart is at neither.
  function learnAddresses(asked, found, { last = true } = {}) {
    const byId = Map.groupBy(found.filter(({ street, number }) => street && number), ({ street, number }) => addressId(street, number));
    const byName = Map.groupBy(found.filter(({ name }) => name), ({ name }) => `name:${nameKey(name)}`);
    looked.clear();
    for (const { id, name, streets, numbers, postcode } of asked) {
      const all = (name ? byName.get(id) || [] : numbers.map((number) => byId.get(addressId(streets[0], number))).find(Boolean) || []).filter(near);
      // Berlin has four Potsdamer Straßen: the postcode says which.
      const inPost = postcode ? all.filter((place) => String(place.postcode || "").replace(" ", "") === postcode) : [];
      const places = inPost.length ? inPost : all;
      const one = places.length > 0 && places.every((place) => haversineKm(places[0], place) <= 0.3);
      if (addresses.size < MAX_NAMES) addresses.set(id, one ? rounded(places[0]) : last ? 0 : 1);
    }
    changed = true;
  }
  const addressKnown = (id) => addresses.has(id) && addresses.get(id) !== 1;
  const notInRegister = (id) => addresses.get(id) === 1;
  /** The house as a question to the map, when nothing here knows where it is. */
  function nameToAsk(name) {
    const key = nameKey(name), id = `name:${key}`;
    if (!isTelling(key) || key.length < 6 || key.length > 80 || isCity(key) || isRoom(name) || ROOM.test(key) || venuePoint(name) || addressKnown(id)) return null;
    // "SO36 Berlin" is the SO36 on the map.
    const own = String(name).trim(), town = (city.names || []).find((known) => fold(own).endsWith(` ${fold(known)}`));
    return { id, name: town ? own.slice(0, -town.length).trim() : own };
  }
  function addressPoint(text) {
    const found = addresses.size ? addresses.get(addressKey(text)?.id) : null;
    return Array.isArray(found) ? { lat: found[0], lng: found[1] } : null;
  }
  const townPoint = (name) => pointOf(towns, townKeys(name));

  function save() {
    if (!file || !changed) return;
    changed = !writeWhole(file, { venues: Object.fromEntries(venues), towns: Object.fromEntries(towns), addresses: Object.fromEntries(addresses) });
  }

  return { addressKnown, notInRegister, addressPoint, houseInTitle, houseOf, learnAddresses, nameToAsk, learnTown, learnVenue, learnVenues, save, townPoint, venuePoint };
}

module.exports = { addressKey, createVenueTable, isRoom, nameKey, townKeys };

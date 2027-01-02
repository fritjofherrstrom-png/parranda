'use strict';

// What there is at each town in config/travel-towns.json, so that a reader who
// chose "Bali" can tell Ubud from Kuta. Part of scripts/build-travel-places.js.
//
// Two facts, and no opinion about either:
//   sights  places near the town with a name of their own: what kind they are
//           and how many of Wikimedia's wikis write about them, from Wikidata
//           (CC0). The map (OpenStreetMap, ODbL) says which of them it marks as
//           a place to visit, which is what tells a museum from a library.
//   draws   what the map has much of there: beaches, surf schools, dive centres,
//           pistes, hot springs, wineries, nightclubs. Counted against the
//           town's size, or every capital would be a dive resort. Only a beach
//           by the sea is a beach whatever the size of the town.
const ENDPOINT = 'https://qlever.dev/api/';
const LEAST_WIKIS = 3;
const MOST_LETTERS = 45;
const NEAR_KM = 15;
// A town keeps more than are shown: the neighbour may be the nearer one.
const KEPT_BY_TOWN = 10;
// A place the map does not mark as one to visit counts for half.
const UNMARKED = 0.5;
const LEAST_WEIGHT = 2;

// The source sorts places into thousands of kinds. These words pick the ones
// people go to see ("Balinese temple", "minor basilica", "show cave").
const SIGHT = /\b(?:temple|church|cathedral|basilica|chapel|mosque|synagogue|monastery|abbey|convent|shrine|pagoda|wat|stupa|palace|palazzo|castle|ch[aâ]teau|fort|fortress|fortification|citadel|ruins?|archaeological (?:site|park)|ancient (?:roman structure|city|monument)|amphitheat\w*|theatre building|roman (?:theatre|city)|opera house|museum|art gallery|garden|park|zoo|aquarium|beach|waterfall|gorge|canyon|cave|hot spring|geyser|volcano|square|piazza|bridge|tower|lighthouse|statue|sculpture|monument|memorial|mausoleum|tomb|fountain|market|bazaar|souq|skyscraper|tourist (?:attraction|destination)|landmark|world heritage site|city gate|triumphal arch|aqueduct|promenade|villa|mansion|historic (?:house|building|site|district)|old town|viewpoint|rock formation|built structure|architectural ensemble|necropolis|boulevard|street|sanctuary|reef|lagoon|nature reserve|canal|funicular|cable car|heritage site|city walls?|cultural property)\b/i;
const NO_SIGHT = /\b(?:destroyed|former|demolished|abandoned|station|school|university|hospital|hotel|airport|battle|siege|attack|massacre|disaster|diocese|municipality|commune|village|district|county|province|region|organi[sz]ation|company|club|stadium|railway|metro|prison|event|festival|television|power|language|accident|tower block|residential tower|street circuit|irrigation|bridge failure|science park)\b/i;
// Said of the same place as well, one of these means that it is something else.
// Where the map marks it as a place to visit, only a town is: the British
// Museum is also an organisation, and the Colosseum a stadium.
const TOWN = /(?<!\b(?:old|fortified|church|ancient) )\b(?:municipality|commune|comune|village|town|settlement|populated place|locality|desa|kelurahan|kecamatan|muban|country|sovereign state|city-state|seaside resort|railway station|station building)\b(?! (?:hall|house|gate|wall|square|park|museum))/i;
const OTHER = /\b(?:station|librar(?:y|ies)|stadium|arena|sports venue|universit(?:y|ies)|college|school|hospital|hotel|casino|stock exchange|government agency|bank|company|enterprise|business|organi[sz]ation|road|street circuit|airport|aerodrome|suburb|neighbou?rhood|quarter|island|archipelago|civil parish|diocese|embassy|prison|concentration camp|event|festival|award|television|newspaper|magazine|skyscraper|tower block|residential tower|office building|destroyed|demolished|proposed|unbuilt|battle|siege|attack|massacre|language|power (?:station|plant)|dam|mine|campus|research institute|astronomical observatory|administrative|lake|river|sea|bay|gulf|mountain range|peninsula)\b(?! (?:cave|fort))/i;
const DUG_UP = /archaeolog|ancient|\bruins?\b|necropolis|\bpolis\b/i;
// A town's end is not the end of its ruins, nor is the monks' that of a cloister.
const STILL_THERE = new RegExp(`${DUG_UP.source}|roman|greek|castle|tomb|egypt|maya|secularized|ensemble`, 'i');
// These close for good. A museum is not taken for one to visit by its kind
// alone: the map knows nearly all that are open.
const CLOSES = /\b(?:museum|gallery|zoo|aquarium|park|theatre)\b/i;
const TO_VISIT = /tourist (?:attraction|destination)|\bzoo\b|aquarium|(?:amusement|theme|water) park|\bbeach\b|waterfall|botanical garden/i;

const WIKIDATA = `
PREFIX wd: <http://www.wikidata.org/entity/>
PREFIX wdt: <http://www.wikidata.org/prop/direct/>
PREFIX wikibase: <http://wikiba.se/ontology#>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
PREFIX schema: <http://schema.org/>
`;
const KINDS_QUERY = `${WIKIDATA}SELECT ?class ?label (COUNT(DISTINCT ?item) AS ?places) WHERE {
  ?item wikibase:sitelinks ?wikis . FILTER(?wikis >= 5) ?item wdt:P625 ?coord ; wdt:P31 ?class .
  ?class rdfs:label ?label FILTER(LANG(?label)="en") } GROUP BY ?class ?label HAVING(?places >= 2)`;
const ofKind = (ids) => `{ SELECT DISTINCT ?item ?wikis WHERE { VALUES ?class { ${ids.map((id) => `wd:${id}`).join(' ')} }
    ?item wdt:P31 ?class ; wikibase:sitelinks ?wikis . FILTER(?wikis >= ${LEAST_WIKIS}) } }`;
const sightsQuery = (ids) => `${WIKIDATA}SELECT ?item ?wikis ?coord (GROUP_CONCAT(DISTINCT ?type; separator="|") AS ?types)
    (COUNT(?end) AS ?ended) (COUNT(?shut) AS ?closed) WHERE {
  ${ofKind(ids)}
  ?item wdt:P625 ?coord ; wdt:P31/rdfs:label ?type . FILTER(LANG(?type)="en")
  OPTIONAL { ?item wdt:P576 ?end } OPTIONAL { ?item wdt:P3999 ?shut } } GROUP BY ?item ?wikis ?coord`;
// "mul" is the name for every language, given where no English one is needed.
const namesQuery = (ids) => `${WIKIDATA}SELECT ?item ?name WHERE {
  ${ofKind(ids)}
  ?item rdfs:label ?name . FILTER(LANG(?name)="en" || LANG(?name)="sv" || LANG(?name)="mul") }`;
// What an article is called is what people call the place: Uluwatu Temple and
// the Grand Palace, where the source says Pura Luhur and Phra Borom Maha Ratcha Wang.
const titlesQuery = (ids) => `${WIKIDATA}SELECT ?item ?title WHERE {
  ${ofKind(ids)}
  ?page schema:about ?item ; schema:isPartOf ?wiki ; schema:name ?title . VALUES ?wiki { <https://en.wikipedia.org/> <https://sv.wikipedia.org/> } }`;

const MAP = `
PREFIX osmkey: <https://www.openstreetmap.org/wiki/Key:>
PREFIX geo: <http://www.opengis.net/ont/geosparql#>
PREFIX geof: <http://www.opengis.net/def/function/geosparql/>
`;
const VISITS_QUERY = `${MAP}SELECT DISTINCT ?item WHERE { ?s osmkey:tourism ?kind ; osmkey:wikidata ?item .
  VALUES ?kind { "attraction" "museum" "gallery" "viewpoint" "zoo" "aquarium" "theme_park" } }`;
const pointsQuery = (pattern) => `${MAP}SELECT DISTINCT ?s ?name ?at WHERE { ${pattern}
  OPTIONAL { ?s osmkey:name ?name } ?s geo:hasGeometry/geo:asWKT ?shape . BIND(geof:centroid(?shape) AS ?at) }`;
const POINTS = {
  beach: '?s osmkey:natural "beach" .',
  // Few surf schools carry the tag; most say it in their name.
  surf: '{ ?s osmkey:shop "surf" } UNION { ?s osmkey:sport ?sport . FILTER(REGEX(?sport, "(^|;) *surfing")) }',
  surfNamed: `{ ?s osmkey:tourism ?k } UNION { ?s osmkey:shop ?k } UNION { ?s osmkey:leisure "sports_centre" } UNION { ?s osmkey:sport ?k }
    ?s osmkey:name ?said . FILTER(REGEX(?said, "\\\\bsurf(ing|ers?|camp|school|house|shop)?\\\\b", "i"))`,
  dive: '{ ?s osmkey:amenity "dive_centre" } UNION { ?s osmkey:shop "scuba_diving" } UNION { ?s osmkey:sport ?sport . FILTER(CONTAINS(?sport, "scuba_diving")) }',
  ski: '?s <https://www.openstreetmap.org/wiki/Key:piste:type> "downhill" .',
  spring: '{ ?s osmkey:natural "hot_spring" } UNION { ?s <https://www.openstreetmap.org/wiki/Key:bath:type> ?bath . FILTER(?bath = "onsen" || ?bath = "hot_spring" || ?bath = "thermal") }',
  wine: '{ ?s osmkey:craft "winery" } UNION { ?s osmkey:tourism "wine_cellar" } UNION { ?s osmkey:shop "winery" }',
  club: '?s osmkey:amenity "nightclub" .',
  bar: '?s osmkey:amenity "bar" .',
  pub: '?s osmkey:amenity "pub" .',
};

// Where the sea is, in tenths of a degree: the map has no such question, but
// its coastline goes along every sea and no lake.
const COAST_QUERY = `${MAP}SELECT DISTINCT ?north ?east WHERE { ?s osmkey:natural "coastline" ; geo:hasGeometry/geo:asWKT ?shape .
  BIND(geof:centroid(?shape) AS ?at) BIND(FLOOR(geof:latitude(?at) * 10) AS ?north) BIND(FLOOR(geof:longitude(?at) * 10) AS ?east) }`;

const fold = (value) => String(value || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const rowsOf = (tsv) => String(tsv).trim().split('\n').slice(1).map((line) => line.split('\t'));
const idOf = (cell) => /Q\d+/.exec(cell || '')?.[0] || null;
const textOf = (cell) => (cell || '').replace(/@[\w-]+$/, '').replace(/^"|"$/g, '');
// Mount Olympus on Mars has a point too, written with its planet before it.
const pointOf = (cell) => {
  const point = /^"?POINT\(([-\d.]+) ([-\d.]+)\)/.exec(cell || '');
  return point && { lng: Number(point[1]), lat: Number(point[2]) };
};
const kmBetween = (a, b) => Math.hypot((b.lng - a.lng) * Math.cos(a.lat * Math.PI / 180), b.lat - a.lat) * 111.2;

/** The kinds of place people go to see, as the source numbers them. */
function sightKinds(tsv) {
  return rowsOf(tsv).filter(([, label]) => SIGHT.test(textOf(label)) && !NO_SIGHT.test(textOf(label))).map(([id]) => idOf(id))
    .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
}

function isSight({ types, ended, closed }, marked) {
  if (closed && types.some((type) => CLOSES.test(type))) return false;
  const dugUp = types.some((type) => DUG_UP.test(type));
  if (!dugUp && types.some((type) => TOWN.test(type))) return false;
  return marked || (!(ended || closed) || types.some((type) => STILL_THERE.test(type))) && !types.some((type) => OTHER.test(type));
}

// "La Quebrada, Mexico" in a list of Mexico's towns reads as two places.
const tidy = (name) => {
  const plain = String(name || '').replace(/\s*\([^)]*\)\s*$/, '').split(', ')[0].trim();
  return plain && plain.length <= MOST_LETTERS ? plain[0].toUpperCase() + plain.slice(1) : null;
};

/** Every sight with a name that fits a list, the most written about first. */
function readSights({ sights, names, titles, visits }) {
  const marked = new Set(rowsOf(visits).map(([id]) => idOf(id))), named = new Map(), read = new Map();
  for (const [id, name] of [...rowsOf(names), ...rowsOf(titles)]) {
    const language = /@([\w-]+)$/.exec(name || '')?.[1], plain = tidy(textOf(name));
    if (language && plain) named.set(idOf(id), { ...named.get(idOf(id)), [language]: plain });
  }
  for (const [cell, wikis, at, types, ended, closed] of rowsOf(sights)) {
    const id = idOf(cell), point = pointOf(at), kinds = textOf(types).split('|');
    // A place with two points comes as two rows; either will do.
    if (!point || read.has(id) && (read.get(id).lat < point.lat || read.get(id).lat === point.lat && read.get(id).lng <= point.lng)) continue;
    const name = named.get(id) || {}, en = name.en || name.mul || name.sv;
    if (!en || !isSight({ types: kinds, ended: Number(ended) > 0, closed: Number(closed) > 0 }, marked.has(id))) continue;
    const weight = Number(wikis) * (marked.has(id) || kinds.some((type) => TO_VISIT.test(type)) ? 1 : UNMARKED);
    if (weight >= LEAST_WEIGHT) read.set(id, { id, en, sv: name.sv && fold(name.sv) !== fold(en) ? name.sv : null, ...point, weight, beach: kinds.some((type) => /\bbeach\b/i.test(type)) });
  }
  return [...read.values()].sort((a, b) => b.weight - a.weight || Number(a.id.slice(1)) - Number(b.id.slice(1)));
}

const cell = (degrees) => Math.floor(degrees * 10);

/** Points that can be asked what lies within a distance of a town. */
function pointGrid(points) {
  const cells = new Map();
  for (const point of points) {
    const key = `${cell(point.lat)},${cell(point.lng)}`;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(point);
  }
  return (town, km) => {
    const north = Math.ceil(km / 11.12), east = Math.ceil(km / 11.12 / Math.max(0.05, Math.cos(town.lat * Math.PI / 180))), found = [];
    for (let up = -north; up <= north; up++) for (let right = -east; right <= east; right++) {
      for (const point of cells.get(`${cell(town.lat) + up},${cell(town.lng) + right}`) || []) if (kmBetween(town, point) <= km) found.push(point);
    }
    return found;
  };
}

// "Pantai Kuta" tells a reader looking at Kuta no more than "beach", and the
// palace of Malia is called what the town is called.
function saysTheTown(sight, town) {
  const words = fold(sight.en).split(' ');
  return town.names.some((name) => fold(name) === words.join(' ') || sight.beach && fold(name).split(' ').every((word) => words.includes(word)));
}

/** The sights any town may show. `towns` are { lat, lng, names }. */
function sightsNear(towns, sights) {
  const near = pointGrid(sights), kept = new Set(), saidAlready = new Set();
  const worth = (town, sight) => sight.weight * (1 - kmBetween(town, sight) / NEAR_KM / 2);
  for (const town of towns) {
    const around = near(town, NEAR_KM);
    for (const sight of around) if (saysTheTown(sight, town)) saidAlready.add(sight);
    for (const sight of around.filter((one) => !saidAlready.has(one)).sort((a, b) => worth(town, b) - worth(town, a)).slice(0, KEPT_BY_TOWN)) kept.add(sight);
  }
  return sights.filter((sight) => kept.has(sight) && !saidAlready.has(sight));
}

const readPoints = (tsv) => rowsOf(tsv).flatMap(([, name, at]) => {
  const point = pointOf(at);
  return point ? [{ ...point, name: textOf(name) }] : [];
});

/** A surf school drawn as a house, a shop and a school is one. */
function countApart(points) {
  const apart = [];
  for (const point of points) if (!apart.some((other) => kmBetween(other, point) < 0.15)) apart.push(point);
  return apart.length;
}

/** Whether a town lies by the sea, a cell or so away. */
function seaFinder(tsv) {
  const coast = new Set(rowsOf(tsv).map(([north, east]) => `${Number(north)},${Number(east)}`));
  return ({ lat, lng }) => [-1, 0, 1].some((up) => [-1, 0, 1].some((right) => coast.has(`${cell(lat) + up},${cell(lng) + right}`)));
}

/** `points` holds the map's answers by the names in POINTS. */
function drawFinder(points, bySea) {
  const near = Object.fromEntries(Object.entries(points).map(([kind, list]) => [kind, pointGrid(list)]));
  const surfing = ({ name }) => !/wind|kite|paddl|\bsup\b/i.test(name);
  return (town) => {
    // So many for every thousand who live there. A hamlet's share says nothing.
    const share = (count) => (town.population >= 1000 ? count / town.population * 1000 : 0);
    const beaches = near.beach(town, 3), named = beaches.some(({ name }) => name), sea = bySea(town) && beaches.length > 0;
    const surf = countApart([...near.surf(town, 4), ...near.surfNamed(town, 4)].filter(surfing));
    const dive = countApart(near.dive(town, 4)), ski = near.ski(town, 8).length, spring = countApart(near.spring(town, 5)), wine = near.wine(town, 8).length;
    const clubs = near.club(town, 2.5).length, night = clubs + (near.bar(town, 2.5).length + near.pub(town, 2.5).length) / 15;
    return [
      ski >= 10 && share(ski) >= 0.1 && 'ski',
      (sea ? named && beaches.length >= 2 || beaches.length >= 3 && share(beaches.length) >= 0.03
        : named && beaches.length >= 2 && share(beaches.length) >= 0.05) && 'beach',
      surf >= 3 && sea && share(surf) >= 0.05 && 'surf',
      dive >= 2 && sea && share(dive) >= 0.03 && 'dive',
      spring >= 3 && share(spring) >= 0.025 && 'spring',
      wine >= 5 && share(wine) >= 0.03 && 'wine',
      clubs >= 4 && night >= 7 && share(night) >= 0.16 && 'night',
    ].filter(Boolean);
  };
}

// The service gives each client thirty seconds of its time a minute, and says
// how long to wait for more.
async function ask(source, query) {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(ENDPOINT + source, { method: 'POST', body: new URLSearchParams({ query }),
      headers: { 'User-Agent': 'ParrandaBot/1.0', Accept: 'text/tab-separated-values' }, signal: AbortSignal.timeout(120000) });
    const answer = await response.text();
    if (response.ok) return answer;
    if (response.status !== 429 || attempt === 4) throw new Error(`${source}: HTTP ${response.status}`);
    await new Promise((resolve) => setTimeout(resolve, (Number(/retry in (\d+)s/.exec(answer)?.[1]) || 60) * 1000 + 1000));
  }
}

async function readSources() {
  const kinds = sightKinds(await ask('wikidata', KINDS_QUERY)), halves = [kinds.filter((_, at) => at % 2), kinds.filter((_, at) => !(at % 2))];
  const joined = async (query) => {
    const answers = [];
    for (const half of halves) answers.push(await ask('wikidata', query(half)));
    return answers.map((answer, at) => (at ? answer.trim().split('\n').slice(1).join('\n') : answer.trim())).join('\n');
  };
  const sights = await joined(sightsQuery), names = await joined(namesQuery), titles = await joined(titlesQuery), visits = await ask('osm-planet', VISITS_QUERY), points = {};
  for (const [kind, pattern] of Object.entries(POINTS)) points[kind] = readPoints(await ask('osm-planet', pointsQuery(pattern)));
  return { sights: readSights({ sights, names, titles, visits }), points, bySea: seaFinder(await ask('osm-planet', COAST_QUERY)) };
}

module.exports = { NEAR_KM, readSources, sightKinds, readSights, sightsNear, readPoints, seaFinder, drawFinder };

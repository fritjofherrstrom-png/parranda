"use strict";

/**
 * What kind of event a listing is, from the source's own words and its title.
 *
 * The tables hold stems in the languages calendars are written in. A stem of
 * six letters or more may stand anywhere in a word, because Germanic languages
 * glue words together ("Weihnachtskonzert"). A shorter one must begin a word,
 * and one written with "$" must be the whole word. Text in other scripts has no
 * such boundaries and is matched anywhere.
 */

// Lower case, without accents, so "Fête" and "fete" are the same word.
function fold(value) {
  return String(value ?? "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/ß/g, "ss").replace(/ø/g, "o").replace(/æ/g, "ae").replace(/ł/g, "l").replace(/đ/g, "d").replace(/ı/g, "i")
    .replace(/[’`´]/g, "'").replace(/\s+/g, " ").trim();
}

// The first category that matches wins, so the specific ones stand first.
const CATEGORY_STEMS = [
  ["market", ["night market", "saturday walking street", "sunday walking street", "ตลาดนัด", "ถนนคนเดิน", "flea market", "christmas market", "street market", "farmers market", "farmers' market", "weihnachtsmarkt", "flohmarkt", "trodelmarkt", "markt$", "marknad", "loppis", "loppemarked", "marked$", "marche de", "marche aux", "marches de noel", "marche$", "brocante", "vide-grenier", "vide grenier", "mercado", "mercadillo", "mercatino", "mercato$", "feira$", "jarmark", "targ$", "kirpputori", "markkinat", "joulutori", "trznica", "sejem$", "kirbuturg", "market$", "markets$", "bazaar", "bazar", "市集", "蚤の市", "朝市", "手づくり市", "마켓", "παζαρι", "ярмарка", "ярмарок", "рынок"]],
  ["film", ["ภาพยนตร์", "ฉายหนัง", "film", "cinema", "cineplex", "cine$", "movie", "screening", "kino", "bio$", "biograf$", "biografen$", "elokuva", "proyeccion", "映画", "上映", "电影", "電影", "영화", "κινηματογρ", "σινεμα", "кино"]],
  ["exhibition", ["นิทรรศการ", "biennale$", "เบียนนาเล่", "exhibition", "exhibit$", "exhibits$", "exposition", "exposicion", "exposicao", "exposicoes", "exposicio", "esposizion", "ausstellung", "utstallning", "utstilling", "udstilling", "tentoonstelling", "expo$", "expos$", "mostra$", "mostre$", "nayttely", "wystaw", "razstav", "vystav", "izlozb", "kiallitas", "sergi$", "vernissage", "finissage", "naitus", "expozit", "visual art", "beaux-arts", "arts visuels", "artes visuais", "artes$", "konst$", "kunst$", "展", "전시", "εκθεσ", "выставк", "виставк"]],
  ["stage", ["ละครเวที", "theatre", "theater", "teater", "teatro", "teatre", "teatr", "teatteri", "divadl", "gledalisc", "kazaliste", "szinhaz", "tiyatro", "opera", "oper$", "ballet", "balett", "danza", "danca$", "danse$", "dance performance", "performing arts", "tanz$", "dans$", "tanssi", "comedy", "comedie", "stand-up", "standup", "stand up", "kabarett", "cabaret", "circus", "cirque", "circo$", "zirkus", "cirkus", "sirkus", "musical$", "musicals$", "musikal$", "marionnett", "marionet", "puppet", "puppen", "humour", "spectacle", "forestallning", "forestilling", "vorstellung", "predstav", "improv", "variete", "performance$", "schauspiel", "burlesque", "演劇", "舞台", "公演", "歌舞伎", "能楽", "狂言", "落語", "バレエ", "연극", "공연", "θεατρ", "παραστασ", "театр", "спектакл", "балет", "вистав"]],
  ["nightlife", ["pub crawl", "clubbing", "club night", "nightlife", "nightclub", "dj$", "djs$", "techno$", "rave$", "party$", "parties$", "clubs", "soiree dansante", "nattklubb", "nachtleben", "klubnacht", "vida nocturna", "vida noturna", "afterparty", "disco$", "disko", "klubb$", "クラブイベント"]],
  ["music", ["requiem$", "bolero$", "concert", "konzert", "konsert", "koncert", "concierto", "konsertti", "kontsert", "music", "musik", "musique", "muzyk", "muziek", "musiikki", "glasba", "glazba", "hudba", "muzik", "gig$", "gigs$", "recital", "jazz", "blues$", "rock$", "pop$", "hip hop", "hip-hop", "hiphop", "chanson", "orchest", "orkest", "philharmon", "filharmon", "symphon", "sinfon", "symfon", "choir", "choral", "chor$", "gospel", "metal$", "fado$", "flamenco", "orgel", "singer-songwriter", "klassik", "live band", "band night", "reggae", "saxophone", "saxofon", "country and western", "コンサート", "ライブ", "音楽", "演奏会", "リサイタル", "音乐", "音樂", "음악", "콘서트", "συναυλ", "μουσικ", "концерт", "музык", "музик", "คอนเสิร์ต", "ดนตรี"]],
  ["sport", ["muay thai", "muaythai", "thai fight", "มวยไทย", "มาราธอน", "sport", "football", "fussball", "futbol", "fotboll", "fodbold", "futebol", "soccer", "hockey", "jaakiekko", "basket", "handbal", "rugby", "tennis", "marathon", "maraton", "course a pied", "carrera popular", "corrida$", "triathlon", "cyclisme", "cricket", "baseball", "volley", "voleibol", "athletic", "atletism", "friidrott", "boxing", "ice skating", "urheilu", "killer pool", "darts$", "dart$", "snooker", "billiard", "biljard", "golf$", "match$", "derby$", "スポーツ", "サッカー", "野球", "αθλητ", "спорт", "футбол"]],
  ["food", ["food", "eat & drink", "mat & dryck", "essen & trinken", "gastronom", "wine$", "vinprovning", "vin$", "degusta", "weinprobe", "verkostung", "olprovning", "beer$", "bier$", "biere$", "cerveza", "cerveja", "birra$", "culinary", "culinaire", "kulinar", "brunch", "dinner", "supper", "buffet$", "bbq$", "barbecue", "breakfast club", "dining club", "cooking", "cuisine", "kochkurs", "tasting", "provsmakning", "matmarknad", "グルメ", "食の", "酒蔵", "美食", "γαστρονομ", "гастроном"]],
  ["festival", ["festival", "festiwal", "karneval", "carnival", "carnaval", "carnevale", "parade$", "desfile", "cabalgata", "volksfest", "stadtfest", "fete$", "fetes$", "fiesta", "festas$", "festa$", "sagra$", "folkfest", "fair$", "fairs$", "kermis", "kirmes", "praznik", "slavnost", "juhla", "new year", "nyarsafton", "silvester", "nochevieja", "reveillon", "midsommar", "祭", "まつり", "フェス", "花火", "イルミネーション", "축제", "节", "節", "เทศกาล", "เฟสติวัล", "φεστιβαλ", "πανηγυρ", "фестивал"]],
  ["tour", ["guided", "guidad", "tour$", "tours$", "visites", "visite$", "visita$", "visitas", "fuhrung", "rundgang", "guidning", "visning$", "guidet", "omvisning", "rondleiding", "opastus", "opastettu", "stadsvandring", "vandring$", "balade", "promenade$", "randonnee", "paseo$", "passeggiata", "percurso", "roteiro", "itinerari", "excursi", "excursao", "wanderung", "hike$", "hiking", "zwiedzanie", "vodstv", "ガイドツアー", "まち歩き", "ツアー", "ξεναγησ", "экскурс", "екскурс"]],
  ["talk", ["lecture", "talk$", "talks$", "conference", "conferencia", "conferenz", "vortrag", "lesung", "forelasning", "forelesning", "foredrag", "forfattar", "author", "book launch", "reading$", "readings$", "poetry", "poesie", "poesia", "literatur", "litterat", "litteraire", "debat", "diskussion", "discussion", "panel$", "symposium", "seminar", "rencontre", "encuentro", "encontro", "incontro", "luento", "luennot", "kirjallisuus", "predavanj", "wyklad", "prelekcj", "spotkanie", "講演", "トーク", "講座", "강연", "ομιλι", "διαλεξ", "лекци"]],
  ["family", ["family", "families", "famille", "familia", "famiglia", "familie", "familj", "children", "kids$", "kinder", "enfant", "infantil", "crianca", "bambini", "barn$", "jeune public", "perhe", "lapset", "lapsille", "dzieci", "otroci", "otroke", "youth", "子ども", "こども", "親子", "キッズ", "어린이", "παιδ", "детям", "дітей"]],
];
const CATEGORIES = [...CATEGORY_STEMS.map(([name]) => name), "other"];

// Listings a visitor cannot use: meetings of the town, hours of an office,
// things for one school or one club, jobs, and things that are only on a screen.
const UNUSABLE_STEMS = [
  "council meeting", "city council", "town council", "committee meeting", "board meeting", "public hearing", "kommunfullmaktige", "kommunstyrelse", "sammantrade", "conseil municipal", "conseil metropolitain", "conseil de quartier", "concertation", "gemeinderat", "stadtrat$", "ratssitzung", "ausschusssitzung", "bezirksverordnetenversammlung", "pleno municipal", "pleno del ayuntamiento", "consiglio comunale", "assembleia municipal", "reuniao de camara", "kaupunginvaltuusto", "byradsmode", "kommunestyre", "gemeenteraad", "sesja rady", "市議会",
  "office hours", "opening hours", "oppettider", "sprechstunde", "heures d'ouverture", "permanence juridique", "permanence numerique", "horario de atencion",
  "school groups", "schools only", "for schools", "skolvisning", "skolforestallning", "schulvorstellung", "schulklassen", "fur schulen", "fur kitas", "seance scolaire", "seances scolaires", "representation scolaire", "public scolaire", "para escolares", "grupos escolares", "publico escolar", "koululaisille",
  "members only", "member only", "slegts pasakums", "closed event", "private event", "geschlossene gesellschaft", "geschlossene veranstaltung", "medlemsmote", "arsmote", "mitgliederversammlung", "jahreshauptversammlung", "nur fur mitglieder", "assemblee generale", "asamblea general", "assembleia geral", "endast for medlemmar", "endast medlemmar", "reserve aux adherents",
  "job fair", "job dating", "recruitment", "stellenangebot", "lediga jobb", "offre d'emploi", "jobborse", "blood donation", "blodgivning", "don du sang", "blutspende",
  "webinar", "webinaire", "online event", "online-event", "online only", "online-only", "nur online", "evento online", "online-vortrag", "online-seminar", "オンライン開催",
  "business matching", "b2b", "certification prep", "certification course", "หลักสูตร", "อบรม", "สัมมนา", "ห้องเรียนจำลอง",
];
const CANCELLED_TITLE = /^\W*(cancelled|canceled|abgesagt|entfallt|installt|installd|annule|cancelado|cancelada|annullato|annullata|aflyst|avlyst|peruttu|odwolan|afgelast|odpovedan|zruseno|postponed|verschoben|reporte|uppskjut|中止|延期)/;
const ONLINE_VENUE = /^(online|online event|on line|internet|virtual|virtuell|digital|digitalt|zoom|teams|en ligne|en linea|verkossa|webinar|youtube|オンライン)$/;

// Real, but for people who live there: these stand last in the list.
const LOW_INTEREST_STEMS = [
  "story time", "storytime", "story hour", "sagostund", "heure du conte", "bebes lecteurs", "vorlesestunde", "vorlesen", "bilderbuchkino", "hora del cuento", "hora do conto", "satutunti", "eventyrstund", "krabbelgruppe",
  "kurs$", "kurse$", "course$", "courses$", "curso$", "cursos$", "corso$", "corsi$", "cours de", "kurssi", "tecaj", "lesson$", "lessons$", "unterricht", "sprakcafe", "sprachcafe", "language cafe", "conversation group", "stickcafe", "strikkecafe", "knitting", "tricot$", "homework", "laxhjalp", "hausaufgaben", "computer help", "beratung", "it-hjalp", "digital hjalp", "gymnastik", "yoga", "pilates", "sound bath", "soundbath", "sound healing", "breathwork", "vision board", "group training", "winter camp", "summer camp", "qi gong", "qigong", "selbsthilfe", "support group", "aide aux devoirs", "club de lectura", "clubes de lectura", "clubeslectura", "book club", "bokcirkel", "cercle de lecture", "lukupiiri",
  "for developers", "governance", "engineering meetup", "sales director", "deal closing", "ค่าย", "ห้องเรียน",
];

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stemPattern(stems) {
  const parts = stems.map((raw) => {
    const whole = raw.endsWith("$");
    const stem = fold(whole ? raw.slice(0, -1) : raw);
    const text = escapeRegExp(stem);
    if (!/[a-z]/.test(stem)) return text;
    if (whole) return `(?<![a-z0-9])${text}(?![a-z0-9])`;
    return stem.length >= 6 ? text : `(?<![a-z0-9])${text}`;
  });
  return new RegExp(parts.join("|"), "u");
}

const CATEGORY_PATTERNS = CATEGORY_STEMS.map(([name, stems]) => [name, stemPattern(stems)]);
const UNUSABLE = stemPattern(UNUSABLE_STEMS);
const LOW_INTEREST = stemPattern(LOW_INTEREST_STEMS);

function matchCategory(text) {
  // A pop-up is no pop.
  const folded = fold(text).replace(/(?<![a-z])pop[^a-z0-9]{1,2}up(?![a-z])/g, "popup");
  const found = folded && CATEGORY_PATTERNS.find(([, pattern]) => pattern.test(folded));
  return found ? found[0] : null;
}

const MUSEUM = stemPattern(["museum", "museet", "musee$", "museo", "museu$", "muzej", "muzeum", "museerna", "ミュージアム", "ギャラリー", "galler", "galeri", "konsthall", "kunsthalle", "kunsthaus", "fondation", "美術館", "博物館", "미술관", "박물관", "μουσει", "музе"]);
// A hall tells what is on in it only when nothing else does.
const TELLING_VENUES = new Set(["film", "stage", "music", "nightlife", "sport"]);

// "Art / music / theatre" is a shelf, not a kind.
const SHELF = /[/／・&,|+]|\s(?:and|och|und|et|y|e|og|ja|en)\s/;

/**
 * The source's own words decide, and among several the one the title or the
 * house repeats, else the one most of them say, else the most specific. A shelf is asked only when the title and the house say
 * nothing, and one that holds several kinds has no answer. "Family" says for
 * whom rather than what, so any other word goes before it. shows is what the
 * house that lists the event is for, and what runs for weeks in a museum is an
 * exhibition.
 */
function categoryOf({ title, categories = [], venue = null, running = false }, shows = null) {
  // "Killer Pool at N4STY Music Lounge": what goes before where.
  const byTitle = matchCategory(String(title || "").replace(/\s(?:at|@)\s.+$/i, "")) || matchCategory(title);
  const kinds = (words) => new Set(words.map(matchCategory).filter(Boolean));
  const shelved = new Set(categories.filter((word) => SHELF.test(word)).map(fold)
    .flatMap((word) => CATEGORY_PATTERNS.filter(([, pattern]) => pattern.test(word)).map(([name]) => name)));
  const exact = kinds(categories.filter((word) => !SHELF.test(word)));
  // A subtitled screening may have "opera" or "festival" in its title.
  if (shows === "film" && !exact.size && /\bOm[ed]?U\b/i.test(title)) return "film";
  if (exact.has(byTitle) || shelved.has(byTitle)) return byTitle;
  const first = (kindsOf) => CATEGORIES.find((name) => kindsOf.has(name) && name !== "family");
  // "Film, Theater, Opera & Show, Dance & Circus" at a playhouse is a play.
  if (exact.size > 1 && !byTitle) {
    const house = [matchCategory(venue), shows].find((name) => TELLING_VENUES.has(name) && (exact.has(name) || shelved.has(name)));
    if (house) return house;
    const said = CATEGORIES.filter((name) => exact.has(name) && name !== "family").map((name) => [name, categories.filter((word) => CATEGORY_PATTERNS.find(([kind]) => kind === name)[1].test(fold(word))).length]);
    const most = Math.max(...said.map(([, count]) => count));
    if (said.length > 1 && said.filter(([, count]) => count === most).length === 1) return said.find(([, count]) => count === most)[0];
  }
  // "Match-Up", a dating show at a comedy club, is no match.
  const what = first(exact) || (byTitle !== "family" && !(byTitle === "sport" && ["stage", "film", "music"].includes(shows)) && byTitle);
  if (what) return what;
  if (running && MUSEUM.test(fold(venue))) return "exhibition";
  // Many cinemas are called theatres; no theatre is taken for a cinema.
  if (shows === "film") return "film";
  const byVenue = matchCategory(venue);
  return (TELLING_VENUES.has(byVenue) && byVenue) || shows || (shelved.size === 1 && first(shelved)) || (exact.size || byTitle || shelved.size === 1 ? "family" : "other");
}

const CLOSURE_NOTICE = /\b(?:holiday closures?|closed for (?:the )?holidays?|[a-z]+ library closures?)\b/i;
const STAY_PROMOTION = /\b(?:hotel|resort|retreat|resident|spa|long stay|early bird|room)\b.{0,70}\bpromotions?\b|\bpromotions?\b.{0,70}\b(?:hotel|resort|retreat|resident|spa|long stay|room)\b/i;

function isUsable(event) {
  if (event.cancelled) return false;
  if (/グッズ販売会場\s*$/u.test(event.title)) return false;
  const title = fold(event.title);
  if (!title || CANCELLED_TITLE.test(title) || CLOSURE_NOTICE.test(title) || STAY_PROMOTION.test(title)) return false;
  if ([event.venue, event.address].some((place) => place && ONLINE_VENUE.test(fold(place)))) return false;
  if (isForAdults(event) && GO_GO.test(title)) return false;
  return !UNUSABLE.test(title) && !(event.categories || []).some((word) => UNUSABLE.test(fold(word)));
}

// "20+" beside the name of a bar's own party: a night for its regulars.
const ADULTS_ONLY = /^(?:18|20|21)\+$/;
const GO_GO = /(?<![a-z])(?:a )?go-?go(?![a-z])|(?<![a-z])sexy(?![a-z])/;
const isForAdults = (event) => (event.categories || []).some((word) => ADULTS_ONLY.test(word));

const LIBRARY = /^(library|libraries|bibliotek|bibliotheque|bibliothek|biblioteca|biblioteques|kirjasto|kirjastot)$/;

function isLowInterest(event) {
  return LOW_INTEREST.test(fold(event.title)) || isForAdults(event) ||
    (event.categories || []).map(fold).some((word) => LIBRARY.test(word) || LOW_INTEREST.test(word));
}

module.exports = { CATEGORIES, categoryOf, fold, isLowInterest, isUsable };

"use strict";

/**
 * A listing's title as a visitor should read it, and what else was said in it.
 *
 * Ticket sellers and houses write "SOLD OUT" or "few tickets left" into the
 * name. That is a fact about the tickets, so it leaves the name and becomes
 * one. An event marked as moved is not held on the day printed beside it.
 */

const { fold } = require("./categories");

const SAID = {
  called_off: "installt|installd|cancell?ed|abgesagt|entfallt|annulee?s?|cancelad[oa]s?|annullat[oa]|aflyst|avlyst|peruttu|odwolan[eya]|afgelast|odpovedan[oa]?|zruseno|otkazan[oa]?|cancel[·.]?lat|中止|公演中止",
  sold_out: "sold[ -]?out|slutsal[dt]a?|utsal[dt]a?|ausverkauft|agotad[oa]s?|esgotad[oa]s?|uitverkocht|udsolgt|utsolgt|loppuunmyyty|razprodano|rasprodano|vyprodano|wyprzedane|esaurit[oi]|exhaurit|epuise|tickets? (?:not|no longer) available|(?:hier )?keine tickets verfugbar|fully booked|fullbokad|完売|満席|予約終了",
  few_left: "(?:nagra )?fatal (?:platser |biljetter )?kvar|fa (?:platser|biljetter) kvar|(?:only )?(?:a )?few tickets (?:left|remaining)|last (?:few )?tickets|dernieres places(?: disponibles)?|ultim[ei] posti|ultimas (?:entradas|localidades)|letzte (?:karten|tickets)|limited (?:tickets|availability)|(?:nur noch )?(?:wenige|rest)(?:karten| karten| tickets| platze)(?: verfugbar)?|dernieres places|ultim[oa]s (?:entradas|bilhetes|lugares)|ultimi biglietti|laatste (?:kaarten|tickets)|fa billetter tilbage|残りわずか|残席わずか",
  moved: "flyttas|flyttad|flyttat|framflytta[dst]|uppskjut(?:en|et|s)|postponed|rescheduled|verschoben|verlegt|reportee?s?|aplazad[oa]|adiad[oa]|rinviat[oa]|verplaatst|uitgesteld|flyttet|udsat|utsatt|siirretty|prestavljeno|odgodeno|prelozeno|przelozon[ey]|延期",
  open: "予約受付中|受付中|biljetter finns|tickets available|on sale now|book now",
};
const ANY = Object.values(SAID).join("|");
const states = Object.entries(SAID).map(([state, words]) => [state, new RegExp(`^(?:${words})$`, "u")]);
const ONLY_SAID = new RegExp(`^(?:${ANY})[\\s!.]*$`, "u");
// Said on its own: in brackets, before a colon or dash, or after one.
const BRACKETED = new RegExp(`[\\[(【*]+\\s*(${ANY})\\s*[!.]*\\s*[\\])】*]+`, "u");
const LEADING = new RegExp(`^\\s*(${ANY})\\s*[!.]*\\s*[:|–—-]+\\s*`, "u");
const TRAILING = new RegExp(`\\s*[|:–—*/·-]+\\s*(${ANY})\\s*[!.*]*\\s*$`, "u");
// "予約状況：◎" is how full the cinema is: ◎ and ○ free, △ nearly full, × full.
const SEATS = /\s*(?:予約状況|空席状況|残席)\s*[:\uff1a]?\s*([◎○〇△▲×✕✖])?\s*$/u;
const SEAT_STATE = { "△": "few_left", "▲": "few_left", "×": "sold_out", "✕": "sold_out", "✖": "sold_out" };

// "Rose - Premiär 22 jan" stands beside that very day.
const OPENS_ON = /\s*[(|:–—-]+\s*(?:(?:svensk|world|uk|us)\s+)?(?:premiär|premiere|première|estreno|estreia|premier|kinostart|release)\s+(?:am |den |on |le |el )?\d{1,2}[.\s/]\s*(?:\p{L}+|\d{1,2})\.?(?:\s+\d{4})?\s*\)?$/iu;
// "Ruoli secondari Dal 22 dicembre 2026 al 10 gennaio 2027": the days stand beside it.
const DAY_NAMED = "(?:\\p{L}+\\.?\\s+)?\\d{1,2}(?:st|nd|rd|th|er|º|°|\\.)?(?:\\s+(?:de\\s+)?\\p{L}{3,}\\.?|[./]\\d{1,2}\\.?)?(?:,?\\s+(?:de\\s+)?20\\d\\d|[./]\\d{2,4})?";
const RUNS_BETWEEN = new RegExp(`\\s*[(|:–—,-]*\\s*(?:dal(?:l['’])?|du|vom|from|del|fra|från|van|desde)\\s*${DAY_NAMED}\\s+(?:al(?:l['’])?|au|bis(?:\\s+zum)?|to|until|till?|tot|hasta(?:\\s+el)?|até)\\s*${DAY_NAMED}\\)?\\s*$`, "iu");
const IN_A_CALENDAR = /20\d\d|\d[./]\d|(?<!\p{L})(?:jan|gen|ene|feb|fév|fev|mar|mär|apr|avr|abr|maj|mai|may|mag|jun|jui|giu|jul|lug|aug|ago|aoû|sep|set|okt|oct|ott|out|nov|dec|dez|déc|dic)/iu;
const MOVED_HERE = /\s*[(|–—-]+\s*(?:flyttad|flyttat|moved|rescheduled|verschoben|verlegt|report[ée]e?|flyttet|siirretty)\s+(?:från|from|vom|von|du|de|fra)\s.*$/iu;

// "11:00 - 17:00 Open house", "19:30 | Swan Lake": the hours have a field of their own.
const HOURS_FIRST = /^\d{1,2}[:.]\d\d(?:\s*[-–—]\s*\d{1,2}[:.]\d\d\s*(?:(?:h|uhr)(?!\p{L}))?[\s|:·–—-]*|\s*(?:(?:h|uhr)(?!\p{L}))?\s*[|·–—-]\s*)(?=\p{L})/iu;

// Folding may shorten a text ("…" → "..."), so words are found by position only
// where the folded text is as long as the printed one.
function alike(text) {
  return [...text].map((sign) => { const plain = fold(sign); return plain.length === sign.length ? plain : sign.toLowerCase().length === sign.length ? sign.toLowerCase() : sign; }).join("");
}

const KEEP_CAPITALS = /^(?:(?!(?:DI|IL|MI|CI|LI|MIX|DIM|CIVIL|VIVID|LIVID)$)[IVXLCDM]+|DJS?|MC|VIP|NYE|NYC|UK|USA|US|EU|TV|FM|AM|PM|EP|LP|CD|DVD|LED|XXL|XL|VR|AI|BBC|ABBA|AC\/DC|LGBTQ?\+?|LGBTQIA\+?|BYOB|RSVP|Q&A|A\/V|3D|4DX|IMAX|THX|HD|4K|SK|FC|IF|IK|BK|HK|FF|AB|GMBH|E\.?V\.?)$/;
const SMALL = new Set("a al an and at by for from in of on or the to with vs och i på med av för till en ett und mit von der die das im am zu et de du des la le les aux au en pour avec y del los las el con para por e do da dos das na no em com di il lo gli del della".split(" "));

const isShouted = (text) => /\p{Lu}{2}/u.test(text || "") && !/\p{Ll}/u.test(text);

// A name shouted from the first letter to the last is written as names are.
// Two words may be initials, unless the list shouts everything it prints.
function calm(text, least = 3) {
  const words = text.match(/\p{L}[\p{L}'’]*/gu) || [];
  // "THEATRE MOGADOR": words this long are no initials.
  const areWords = words.length === 2 && words.every((word) => word.length >= 5 || SMALL.has(word.toLowerCase())) && words.some((word) => word.length >= 5);
  if ((words.length < least && !areWords) || /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text) || /\p{Ll}/u.test(text) || !/\p{Lu}/u.test(text)) return text;
  let first = true;
  return text.replace(/[\p{L}\p{N}][\p{L}\p{N}'’.&/+]*/gu, (word, at) => {
    const starts = first || /[:|–—(!?."“«]\s*$/u.test(text.slice(0, at));
    first = false;
    if (word === "DR") return "Dr";
    if (word === "AM" && !starts && !/\d\s*$/.test(text.slice(0, at))) return "am";
    if (/^\p{Lu}{2,3}$/u.test(word) && text[at - 1] === "(" && text[at + word.length] === ")") return word;
    if (KEEP_CAPITALS.test(word) || /\d/.test(word) || /\.\p{L}/u.test(word) || !/[AEIOUYÅÄÖÜÉÈÊÁÀÂÍÓÔÚÆØΑΕΗΙΟΥΩ]/u.test(word)) return word;
    const lower = word.toLowerCase();
    return !starts && SMALL.has(lower) ? lower : lower.replace(/^\p{L}/u, (letter) => letter.toUpperCase()).replace(/^((?:o|d|l|mc)['’])(\p{L})/iu, (_, lead, letter) => lead + letter.toUpperCase());
  });
}

const trimmed = (text) => text.replace(/\s+([,.;:!?])(?=\s|$)/g, "$1").replace(/^[\s,;:|·•–—-]+(?=\p{L}|\p{N}|["“«„'])/u, "").replace(/[\s,;:|·•–—-]+$/u, "").replace(/\s+/g, " ").trim();

const KIND = /^\s*(?:performance|concert|show|film|f[oö]rest[aä]llning|konsert|vorstellung|konzert|spectacle|funci[oó]n|concierto|espect[aá]culo|espet[aá]culo|concerto|spettacolo|voorstelling|forestilling|esitys|konsertti)\s*$/iu;
const VENUE_LABELS = /^\s*(?:[《【［[(（]\s*)?(?:集合場所|会場|開催場所|場所|会場名|venue|meeting point|treffpunkt|samlingsplats|plats|lokal|ort|lieu|lugar|local)\s*(?:[》】］\])）]\s*|[:：]\s*|[［[]\s*)/iu;
// What a page's menu or a paragraph about the way there leaves in the field.
const NO_HOUSE = /^\[\w+ |^the .{3,40} is held |skip to content|open menu|see event details|^contact us$|^kontakt$|^informacje$|^trwa pobieranie|^loading\W*$|^położenie na mapie$|^(?:show|view|see) (?:on )?(?:the )?map$|^visa (?:på )?karta|^[a-z0-9-]+\.(?:com|org|net|info|eu|se|no|dk|fi|is|de|at|ch|nl|be|fr|it|es|pt|cat|ie|uk|pl|cz|jp|za)$/i;
const A_COUNT = /^\d{1,3} \p{Ll}{3,}$/u; // "18 ljudspår" are what an audio guide has
// A showtime and subtitle format can slip into the place field on a film page.
const SCREENING = /^(?:[01]?\d|2[0-3]):[0-5]\d\s+(?:OmU|OmeU|OmdU|OV|OF)$/i;
const WAY_THERE = /^(\p{Lu}.{2,60}?) (?:is (?:located|situated|on level)|befindet sich|se encuentra|si trova|se trouve)(?!\p{L}).*$/u;
// "Operahus" in a tourist office's list is a shelf, not the opera's name; "Operan" would be one.
const ONLY_A_KIND = /^(?:experiences?|attractions?|operahus|teater|theat(?:er|re)|teatro|th[eé][aâ]tre|museum|mus[eé]e|museo|konserthus|konzerthaus|concert hall|kyrka|church|kirche|iglesia|[eé]glise|chiesa|restaurang(?:er)?|restaurants?|bars?|pubs?|galleri(?:er)?|galler(?:y|ies)|galerien?|galer[ií]a|arena|biograf(?:er)?|cinemas?|kino|nattklubb(?:ar)?|(?:night)?clubs?|park(?:er)?|parks|hotell?|hotels|b[aå]tturer|rundturer|boat tours?|sightseeing|attraktion(?:er)?|attractions?|sev[aä]rdhet(?:er)?|shopping|caf[eé]s?|venues?|event ?venues?|location|scen|bibliotek|library|bibliothek|various(?: venues| locations| places)?|lieux?|about|verschiedene orte|(?:flera|olika) platser|plusieurs lieux|varios lugares|luoghi vari)$/iu;
const LONG_FOR_A_HOUSE = 70;

/**
 * The house itself: without "Venue:", its postal address after a "〒", and
 * what a site puts behind a bar ("Stockholm Nature | Kayak & Outdoor Tours").
 */
function readVenue(printed) {
  if (!printed) return printed;
  // "Location Zeitz MOCAA": the word before the name is the page's own heading.
  // "Giorni di chiusura: lunedì" is when it is shut, not where it is.
  if (/(?:chiusura|closing days?|opening hours|oppettider|offnungszeiten|ruhetag|horario)/i.test(fold(printed)) || ONLY_SAID.test(fold(printed))) return null;
  const text = printed.replace(/^[\p{Extended_Pictographic}\uFE0F\s·•*–—-]+(?=[\p{L}\p{N}])/u, "").split(/\s+·\s+/u)[0].replace(VENUE_LABELS, "").replace(/^(?:location|venue)\s+(?=\p{Lu})/iu, "").split(/\s*[(（]?〒/u)[0];
  const [first] = text.split(/\s+[|｜]\s+/u);
  // "Konsert | Lilla salen" is what it is, then where.
  if (KIND.test(first)) return printed;
  const name = (first.trim().length >= 3 ? first : text).replace(WAY_THERE, "$1").replace(/[\s,、・|［[(（]+$/u, "").trim();
  if (NO_HOUSE.test(name) || A_COUNT.test(name) || SCREENING.test(name) || ONLY_A_KIND.test(name) || (name.length > LONG_FOR_A_HOUSE && (/^\p{Ll}/u.test(name) || name.split(/\s+/).length > 13))) return null;
  return (name.match(/[\p{L}\p{N}]/gu) || []).length >= 2 ? name : printed;
}

const read = new Map(); // the same names come back with every answer

/** { title, state }: state is "sold_out", "few_left", "moved", "called_off" or null. */
function readTitle(printed) {
  const known = read.get(printed);
  if (known) return known;
  if (read.size >= 20_000) read.clear();
  const found = cleaned(printed);
  read.set(printed, found);
  return found;
}

// "Monkey Business 1931, Norman Z. McLeod" is how a film museum writes a film.
const FILM_AND_MAKER = /^(\P{Nd}.{1,80}?) ((?:19|20)\d\d), (?:\p{Lu}[\p{L}.'’-]*(?: |$|, )){2,6}(?:[Dd]avor: .*|(?:\+|with|mit) .*)?$/u;

const REACHED_BY = /[\s,;|]*(?<!\p{L})(?:(?:t(?:el)?|tfn|phone|telefon|telefono|téléphone)\s*[:.]*\s*\+?[\d(][\d\s()/.-]{6,}|(?:e-?mail|mail)\s*[:.]+|\S+@\S+\.\p{L}{2,}).*$/iu;
// "plan 4" is a floor and "täglich, 10:00 – 19:00 Uhr" an hour.
const NO_STREET = /^(?:plan|floor|level|etage|v[aå]ning|piso|stock)\s?\d{1,2}$|^(?:t[aä]glich|daily|dagligen|di\.?|mo\.?|do\.?|j[aä]nner|januar)(?!\p{L})(?=.*(?:\d[:.]\d\d|[–-])).*$|^(?:online|off-site|s\/n\W*|various|see event details)$|^proszę czekać/iu;
/** An address, unless hours or a telephone stand in its field. */
function readAddress(field) {
  if (!field) return null;
  const cut = field.replace(REACHED_BY, "");
  const printed = /\p{L}{3}.*\d|\d.*\p{L}{3}/u.test(cut) ? cut : field;
  if (NO_STREET.test(printed.trim())) return null;
  // The switchboard and the mail of a museum are no street.
  if (/\S@\S+\.\p{L}{2}|(?<!\p{L})(?:växel|reception|telefon|phone|kontakta|contact|kontakt)(?!\p{L})/iu.test(printed)) return null;
  return /\d{1,2}[:.]\d\d\s*(?:uhr\s*)?(?:[–—-]|bis|to|a|al|till)\s*\d{1,2}[:.]\d\d|\d{1,2}[:.]\d\d\s*uhr|^\s*(?:t(?:el)?\.?|phone|telefon)?\s*[:.]?\s*\+?\d[\d\s/()-]{6,}/iu.test(printed) && !/^\s*\d{1,5}\s+\p{L}/u.test(printed) ? null : printed;
}

const READ_MORE = /\s+(?:read more|läs mer|mehr lesen|weiterlesen|lire la suite|leer más|leggi (?:tutto|di più)|ler mais)\s*[→»>…]*(?:\s.*)?$/iu;
const FIRST_A_DAY = /^((?:\p{L}{3,9}\.? \d{1,2}|\d{1,2}\.? \p{L}{3,9}),? 20\d\d)(?=\s)/u;
// "December 30, 2026 Braided December 30, 2026 Read more → December 30, 2026".
function withoutCardText(printed) {
  let text = printed.replace(READ_MORE, "");
  const day = FIRST_A_DAY.exec(text)?.[1];
  if (day && text.indexOf(day, day.length) > 0) {
    const span = new RegExp(`${day}(?:\\s*[–-]\\s*(?:\\p{L}{3,9}\\.? \\d{1,2}|\\d{1,2}\\.? \\p{L}{3,9}),? 20\\d\\d)?`, "gu");
    text = text.replace(span, " ").trim();
  }
  return (text.match(/\p{L}/gu) || []).length >= 3 ? text : printed;
}

// "Octopus - OCTOPUS - théâtre immersif": the seller's name for it and the house's.
const SAID_TWICE = /(^|\s[-–—|]\s)(\S.*?)\s+[-–—|]\s+\2(?=\s+[-–—|]\s|$)/iu;

function cleaned(printed) {
  // "5pm: Yi Yi" and "Trailer - Lemkin" are a film and a play.
  // "Moved from 26 Nov." tells of the day it left: the one beside it is right.
  let text = withoutCardText(String(printed || "").trim()).replace(MOVED_HERE, "").replace(OPENS_ON, "").replace(HOURS_FIRST, "").replace(/^(?:\d{1,2}(?:[:.]\d\d)? ?[ap]m\s*[:|–—-]+\s*|trailer\s*[:|–—-]+\s*)(?=\p{L}{2})/iu, "").replace(SAID_TWICE, "$1$2").replace(/\s*[([]20\d\d-\d\d-\d\d[)\]]$/, "");
  const named = text.replace(RUNS_BETWEEN, "");
  if ((named.match(/\p{L}/gu) || []).length >= 4 && IN_A_CALENDAR.test(text.slice(named.length))) text = named.replace(/(?<=\p{L}{3}.*)\s+(?:exposition|exhibition|ausstellung|utställning|mostra|exposición|exposição)$/iu, "");
  let state = null;
  const seats = SEATS.exec(text);
  if (seats && seats.index > 0) { text = text.slice(0, seats.index); state = SEAT_STATE[seats[1]] || null; }
  for (let round = 0; round < 3; round += 1) {
    const folded = alike(text);
    const found = [BRACKETED, LEADING, TRAILING].map((form) => form.exec(folded)).find(Boolean);
    if (!found) break;
    const rest = `${text.slice(0, found.index)} ${text.slice(found.index + found[0].length)}`;
    if ((rest.match(/\p{L}/gu) || []).length < 2) break;
    const said = states.find(([, words]) => words.test(found[1]))?.[0];
    if (said !== "open") state = ["moved", "called_off"].includes(state) ? state : said || state;
    text = rest;
  }
  const film = FILM_AND_MAKER.exec(trimmed(text));
  const title = calm(film && Number(film[2]) < new Date().getFullYear() ? `${film[1]} (${film[2]})` : trimmed(text));
  return { title: title || String(printed || "").trim(), state };
}

/** A list that shouts both the name and the house is read in a normal voice. */
function readNames(title, venue) {
  const said = readTitle(title), house = readVenue(venue);
  if (!isShouted(said.title) || !isShouted(house)) return { ...said, venue: house && calm(house) };
  return { ...said, title: calm(said.title, 2), venue: calm(house, 2) };
}

module.exports = { readAddress, readNames, readTitle, readVenue };

/**
 * What is on around the traveller's own days: reading the server's answer,
 * choosing, grouping and wording it. Pure, so every rule can be tested alone.
 * A fact the source did not print stays unsaid here too.
 */
import { capital, tripDate } from "./trip-names.mjs";
import { isOpenHouse, isOpenRun } from "../../../shared/usual-stays.mjs";
import { distanceKm } from "./line-progress.mjs";
import { trustedDayAnchor } from "./live-event-query.mjs";

export const WHATS_ON_CONTRACT = "whats_on_v1";
/** The server reads at most this many days at a time. */
export const MAX_DAYS = 14;
/** The pauses between questions while calendars are being read: just under two minutes in all. */
export const POLL_DELAYS_MS = [2000, 3000, 4000, 6000, 8000, 10000, 12000, 15000, 15000, 20000, 20000];
/** A city that waits for others to be read takes longer than that: a few quiet questions more. */
export const SLOW_POLL_DELAYS_MS = [30000, 45000, 60000, 60000, 60000];
/** The city is read, and its events' own pages still are: hours and streets come in quietly. */
export const REFINE_DELAYS_MS = [10000, 15000, 25000, 40000, 60000, 60000, 90000, 90000];
/** The pauses after a first question that got no answer. */
export const RETRY_DELAYS_MS = [5000, 20000];

/** In the order the chips stand. */
export const CATEGORY_WORDS = {
  music: { sv: "Musik", en: "Music" },
  stage: { sv: "Scen", en: "Stage" },
  exhibition: { sv: "Utställning", en: "Exhibition" },
  market: { sv: "Marknad", en: "Market" },
  festival: { sv: "Festival", en: "Festival" },
  food: { sv: "Mat", en: "Food" },
  nightlife: { sv: "Kvällsliv", en: "Nightlife" },
  film: { sv: "Film", en: "Film" },
  family: { sv: "Familj", en: "Family" },
  tour: { sv: "Guidad tur", en: "Guided tour" },
  talk: { sv: "Samtal", en: "Talk" },
  sport: { sv: "Sport", en: "Sport" },
  other: { sv: "Övrigt", en: "Other" },
};

/** What each interest of the planner means among events. */
const INTEREST_CATEGORIES = {
  food: ["food", "market"], fika: ["food"], restaurants: ["food"], brunch: ["food"], cafes: ["food"], bakeries: ["food"], cheap_eats: ["food", "market"],
  culture: ["exhibition", "stage", "talk", "music", "film"], art_museums: ["exhibition"], art_galleries: ["exhibition"],
  history_museums: ["exhibition", "tour", "talk"], historic_sites: ["tour", "exhibition"],
  marketplaces: ["market", "food"], flea_markets: ["market"], night_markets: ["market", "food"], second_hand: ["market"], antique_shops: ["market"],
  nightlife: ["nightlife", "music"], live_music: ["music"], wine_bars: ["nightlife", "food"], cocktail_bars: ["nightlife"], beer_places: ["nightlife", "food"],
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
const isDate = (value) => typeof value === "string" && DATE.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00Z`));
const dayNumber = (dateIso) => Date.parse(`${dateIso}T00:00:00Z`) / 86400000;
export const addDays = (dateIso, days) => new Date((dayNumber(dateIso) + days) * 86400000).toISOString().slice(0, 10);

/** Every date from the first to the last. */
export function datesBetween(from, to) {
  const dates = [];
  for (let date = from; date <= to && dates.length < MAX_DAYS; date = addDays(date, 1)) dates.push(date);
  return dates;
}

/** The days to ask for: what is left of the trip, or the day on screen and the six after it. */
export function whatsOnRange(dayIso, tripDates, todayIso) {
  if (!isDate(dayIso) || dayIso < todayIso) return null;
  const left = tripDates.filter((date) => date >= todayIso).sort();
  const last = left.length > 1 ? [left.at(-1), addDays(left[0], MAX_DAYS - 1)].sort()[0] : null;
  return last && left[0] <= dayIso && dayIso <= last ? { from: left[0], to: last } : { from: dayIso, to: addDays(dayIso, 6) };
}

/**
 * The question for a published day, or null when the day has no trusted place.
 * The point is rounded to about a hundred metres: enough for a distance, and a
 * reader's own position is never sent more exactly than that.
 */
export function whatsOnAsk({ response, dayIso, tripDates = [], todayIso }) {
  const anchor = trustedDayAnchor(response);
  const range = whatsOnRange(dayIso, tripDates, todayIso);
  if (!anchor || !range) return null;
  const resolved = response?.agnostic_route_output_experiment?.intake?.resolved;
  const country = String(resolved?.country_code ?? "").toUpperCase();
  return {
    lat: Math.round(anchor.lat * 1000) / 1000, lng: Math.round(anchor.lng * 1000) / 1000,
    place: typeof resolved?.label === "string" && resolved.label.trim() ? resolved.label.trim().slice(0, 200) : null,
    place_ref: /^[nwr][1-9]\d{0,11}$/.test(resolved?.place_ref ?? "") ? resolved.place_ref : null,
    country: /^[A-Z]{2}$/.test(country) ? country : null,
    ...range,
  };
}

function readEvent(event) {
  if (!event || typeof event.id !== "string" || typeof event.title !== "string" || !event.title.trim() || !Array.isArray(event.days)) return null;
  // Only a page can be opened, never a script.
  if (typeof event.url !== "string" || !/^https?:\/\//i.test(event.url)) return null;
  return {
    ...event,
    title: event.title.trim(),
    days: event.days.filter(isDate),
    category: CATEGORY_WORDS[event.category] ? event.category : "other",
    time: CLOCK.test(event.time ?? "") ? event.time : null,
    end_time: CLOCK.test(event.end_time ?? "") ? event.end_time : null,
    times: event.times && typeof event.times === "object" ? event.times : null,
    links: event.links && typeof event.links === "object" && Object.values(event.links).every((link) => /^https?:\/\//i.test(link)) ? event.links : null,
    ends_on: isDate(event.ends_on) ? event.ends_on : null,
    days_named: event.days_named === true,
    plan_id: typeof event.plan_id === "string" ? event.plan_id : null,
    tickets: ["sold_out", "few_left"].includes(event.tickets) ? event.tickets : null,
    checked_at: Number.isFinite(Date.parse(event.checked_at)) ? event.checked_at : null,
  };
}

/** The server's answer as the page can show it, or null for one it cannot read. */
export function readWhatsOn(body) {
  if (body?.contract !== WHATS_ON_CONTRACT || !["collecting", "ready", "off"].includes(body.status)) return null;
  if (body.status === "off") return { status: "off", refining: false, updated_at: null, from: "", to: "", events: [], sources: [] };
  if (!isDate(body.from) || !isDate(body.to) || !Array.isArray(body.events)) return null;
  return {
    status: body.status, refining: body.refining === true, from: body.from, to: body.to,
    updated_at: Number.isFinite(Date.parse(body.updated_at)) ? body.updated_at : null,
    events: body.events.map(readEvent).filter((event) => event && event.days.length > 0),
    sources: (Array.isArray(body.sources) ? body.sources : []).filter((source) => typeof source?.label === "string" && source.label.trim()),
  };
}

/** What takes place that day, each with that day's own clock and page when its days differ. */
export function eventsOn(events, dayIso) {
  return events.filter((event) => event.days.includes(dayIso)).map((shown) => {
    const event = shown.links?.[dayIso] ? { ...shown, url: shown.links[dayIso] } : shown;
    const { time, end_time: end } = event.times?.[dayIso] ?? {};
    return CLOCK.test(time ?? "") ? { ...event, time, end_time: CLOCK.test(end ?? "") ? end : null } : event;
  });
}

/** The categories the events really have, in the chips' order. A chosen one stays, so it can be let go. */
export function categoryCounts(events, chosen = []) {
  return Object.keys(CATEGORY_WORDS)
    .map((category) => ({ category, count: events.filter((event) => event.category === category).length }))
    .filter((row) => row.count > 0 || chosen.includes(row.category));
}

// "sao joao" finds "São João".
const plain = (text) => String(text ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export function filterEvents(events, { categories = [], query = "" } = {}) {
  const words = plain(query).split(/\s+/).filter(Boolean);
  return events.filter((event) => (!categories.length || categories.includes(event.category)) &&
    words.every((word) => plain(`${event.title} ${event.venue ?? ""} ${event.address ?? ""}`).includes(word)));
}

/**
 * Has a clocked event of today begun without a printed end still ahead? What
 * the source says about its end is respected; without one, nothing is guessed.
 */
export function hasBegun(event, clock) {
  if (!clock || !event.time || event.kind === "running" || event.time >= clock) return false;
  const pastMidnight = event.end_time && event.end_time < event.time;
  return !(event.end_time && (pastMidnight || event.end_time > clock));
}

/** Clock now at the place when the day is today there, its last minute gone once the day has passed, null before it. */
export const clockOn = (dayIso, now) => (!now || now.date < dayIso ? null : now.date === dayIso ? now.clock : "24:00");

const byTime = (a, b) => (a.time ?? "~").localeCompare(b.time ?? "~");

/** The day's list: by the clock, then what has none, then what runs for weeks, then what has begun. */
export function groupDay(events, clock = null) {
  const groups = { night: [], day: [], evening: [], untimed: [], running: [], begun: [] };
  for (const event of events) {
    const key = event.kind === "running" ? "running"
      : !event.time ? "untimed"
      : hasBegun(event, clock) ? "begun"
      : event.time < "05:00" ? "night" : event.time < "17:00" ? "day" : "evening";
    groups[key].push(event);
  }
  return Object.entries(groups).filter(([, rows]) => rows.length)
    // Sorting is stable: at the same minute the server's own order stands.
    .map(([key, rows]) => ({ key, events: key === "running" || key === "untimed" ? rows : [...rows].sort(byTime) }));
}

/** The first `limit` rows of the groups, headings only where rows are shown. */
export function firstRows(groups, limit) {
  let left = limit;
  return groups.map((group) => {
    const events = group.events.slice(0, left);
    left -= events.length;
    return { ...group, events };
  }).filter((group) => group.events.length);
}

/**
 * A few for the day's card: what fits the reader's interests first, each new
 * row of a kind already there weighing more, so twenty concerts do not fill
 * it. What was picked before (`kept`) stays when it is still on.
 */
export function chooseForCard(events, { interests = [], clock = null, limit = 4, kept = [] } = {}) {
  const wanted = new Set(interests.flatMap((key) => INTEREST_CATEGORIES[key] ?? []));
  const open = events.filter((event) => !hasBegun(event, clock));
  const chosen = kept.map((id) => open.find((event) => event.id === id)).filter(Boolean).slice(0, limit);
  // The card is for this very day: a concert tonight before a show that runs until February.
  const cost = (event) => (wanted.has(event.category) ? 0 : 1.5) + chosen.filter((other) => other.category === event.category).length +
    (event.kind === "running" ? (playsSomeDays(event) ? 1.3 : 0.7) : event.time ? 0 : 1) + (event.category === "other" ? 0.5 : 0) +
    // An hour and a place are what makes it something to go to, and near is easier than far.
    (event.tickets === "sold_out" ? 3 : 0) + (event.distance_km === null ? 0.9 : Math.min(event.distance_km, 10) / 6);
  while (chosen.length < limit) {
    const rest = open.filter((event) => !chosen.includes(event));
    if (!rest.length) break;
    // The server ranked them: the first of equals wins.
    chosen.push(rest.reduce((first, event) => (cost(event) < cost(first) ? event : first)));
  }
  const place = (event) => (event.kind === "running" ? 2 : event.time ? 0 : 1);
  return chosen.sort((a, b) => place(a) - place(b) || byTime(a, b));
}

/** A house that shows this many films a day is one line in the day's list. */
const MANY_SCREENINGS = 4;
const addHour = (clock, hours) => `${String(Math.max(0, Number(clock.slice(0, 2)) + hours)).padStart(2, "0")}${clock.slice(2)}`;
/** This far from the day's nearest stop an event is another trip, not a stop on the walk. */
const REACH_KM = 4;
/** As many as a day can hold and still be a walk (server: MAX_CHOSEN). */
export const MAX_IN_DAY = 3;

/**
 * The screenings of one cinema gathered under it: rows of { event } and of
 * { house, events }, in the order the first of each house stands.
 */
export function gatherScreenings(events) {
  const isScreening = (event) => event.category === "film" && Boolean(event.venue);
  const houseOf = (event) => plain(event.venue).replace(/[\s,]+(?:salong|sal|saal|kino|room|screen|sala|salle)?\s*\d+$/, "");
  const byHouse = new Map();
  for (const event of events) if (isScreening(event)) byHouse.set(houseOf(event), [...(byHouse.get(houseOf(event)) ?? []), event]);
  const placed = new Set();
  return events.flatMap((event) => {
    const mates = isScreening(event) ? byHouse.get(houseOf(event)) : [];
    if (mates.length < MANY_SCREENINGS) return [{ event }];
    if (placed.has(mates)) return [];
    placed.add(mates);
    return [{ house: mates[0].venue, events: mates }];
  });
}

/** The name under which an event can stand in that day, or null when nothing says where or when it is. */
export const planChoiceId = (event, dayIso) => (/^[a-f0-9]{32}$/.test(event.plan_id ?? "") && event.days.includes(dayIso) ? `live:${dayIso}:${event.plan_id}` : null);

/**
 * Can this event become a stop in the day on screen? It needs a place within a
 * walk of the day, an hour (or a run of days), and to be still ahead with seats left.
 */
export function canJoinDay(event, { dayIso, clock = null, stops }) {
  if (!planChoiceId(event, dayIso) || event.tickets === "sold_out" || event.lat === null || event.lng === null) return false;
  const open = isOpenHouse({ chosen_event: { category: event.category }, time_window: { local_start: event.time, local_end: event.end_time } });
  // Something open all afternoon can still be gone to; a concert that has begun cannot.
  const last = open && event.end_time > event.time ? addHour(event.end_time, -1) : event.time;
  if (event.kind !== "running" && (!event.time || event.time < "05:00" || (clock && last <= clock))) return false;
  if (event.kind === "running" && (!isOpenRun(event.category) || (clock && clock > "17:00"))) return false;
  const near = stops.filter((stop) => Number.isFinite(stop?.lat) && Number.isFinite(stop?.lng));
  return near.length > 0 && near.some((stop) => distanceKm(stop, event) <= REACH_KM);
}

/** What the page behind the event says of its tickets. */
export function ticketWords(tickets, lang) {
  if (tickets === "sold_out") return lang === "sv" ? "slutsålt" : "sold out";
  if (tickets === "few_left") return lang === "sv" ? "få biljetter kvar" : "few tickets left";
  return "";
}

/** "kontrollerad idag 14:20": when the event's own page last said so itself. */
export function checkedWords(checkedAt, lang, now = new Date()) {
  const at = checkedAt ? new Date(checkedAt) : null;
  if (!at || !Number.isFinite(at.getTime())) return "";
  const locale = lang === "sv" ? "sv-SE" : "en-GB";
  const when = at.toDateString() === now.toDateString() ? at.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })
    : at.toLocaleDateString(locale, { day: "numeric", month: "short" }).replace(/\.$/, "");
  return lang === "sv" ? `kontrollerad ${when}` : `checked ${when}`;
}

/** What the day says of an event the reader put in it. */
export function chosenEventFacts(stop, dayIso, lang) {
  const chosen = stop?.chosen_event ?? {}, window = stop?.time_window ?? {}, sv = lang === "sv";
  const opens = CLOCK.test(window.local_start ?? "") ? window.local_start : null;
  const ends = opens && CLOCK.test(window.local_end ?? "") ? window.local_end : null;
  // A market is come to at any time: its hours are said, not a start.
  const starts = isOpenHouse(stop) ? null : opens;
  const until = opens ? "" : untilWords({ starts_on: stop?.starts_on, ends_on: stop?.ends_on > dayIso ? stop.ends_on : null, category: chosen.category, days_named: true }, dayIso, lang);
  const category = CATEGORY_WORDS[chosen.category];
  return {
    starts, venue: chosen.venue || "", address: chosen.venue && stop.address?.startsWith(chosen.venue) ? "" : stop.address || "",
    kind: category && chosen.category !== "other" ? category[lang] : "",
    when: opens ? (!starts ? `${sv ? "Öppet" : "Open"} ${opens}–${ends}` : ends ? `${starts}–${ends}` : `${sv ? "Börjar" : "Starts"} ${starts}`)
      : [until, sv ? "kolla öppettiderna på sidan innan du går" : "check the opening hours on the page before you go"].filter(Boolean).join(", "),
    price: priceWords(chosen.price, lang), tickets: ticketWords(chosen.tickets, lang),
    source: [stop?.source?.label, checkedWords(chosen.checked_at, lang)].filter(Boolean).join(", "),
    url: /^https?:\/\//i.test(stop?.source?.url ?? "") ? stop.source.url : null,
  };
}

/** What a list held still while new events arrive leaves out. */
export function arrivedSince(shown, latest) {
  if (shown === latest) return [];
  const known = new Set(shown.map((event) => event.id));
  return latest.filter((event) => !known.has(event.id));
}

/** The day with most on, other than this one, or null. */
export function fullestDay(events, dates, exceptIso) {
  const best = dates.filter((date) => date !== exceptIso).map((date) => ({ date, count: eventsOn(events, date).length }))
    .reduce((first, row) => (row.count > (first?.count ?? 0) ? row : first), null);
  return best;
}

/** "idag", "imorgon", "på fredag", or with its date once the weekday alone could be another week's. */
export function onDayWords(dateIso, todayIso, lang) {
  const away = dayNumber(dateIso) - dayNumber(todayIso);
  if (away === 0) return lang === "sv" ? "idag" : "today";
  if (away === 1) return lang === "sv" ? "imorgon" : "tomorrow";
  const near = away > 1 && away < 7;
  const day = tripDate(dateIso, lang, near ? { weekday: "long" } : { weekday: "long", day: "numeric", month: "long" });
  return `${lang === "sv" ? "på" : "on"} ${day}`;
}

/** "Till och med 14 feb", with the year only when it is far off. */
export function untilWords(event, dayIso, lang) {
  if (!event.ends_on || event.ends_on < dayIso) return "";
  const far = dayNumber(event.ends_on) - dayNumber(dayIso) > 300;
  const date = tripDate(event.ends_on, lang, { day: "numeric", month: "short", ...(far ? { year: "numeric" } : {}) }).replace(/\.$/, "");
  const some = playsSomeDays(event) ? (lang === "sv" ? ", kolla speldagarna på sidan" : ", check which days it plays") : "";
  return `${lang === "sv" ? "Till och med" : "Until"} ${date}${some}`;
}

/** An opera on until June plays some evenings of them, and the calendar does not say which. */
const playsSomeDays = (event) => Boolean(event.ends_on) && !event.days_named && PLAYED.has(event.category) && dayNumber(event.ends_on) - dayNumber(event.starts_on) > 14;
const PLAYED = new Set(["music", "stage", "film", "nightlife", "talk", "sport"]);

export function groupWords(key, lang) {
  const words = {
    night: ["Natten", "Night"], day: ["Dagen", "Daytime"], evening: ["Kvällen", "Evening"],
    untimed: ["Tid ej angiven, kolla på sidan", "No time given, check the page"], running: ["Pågår", "Running"], begun: ["Har redan börjat", "Already begun"],
  }[key];
  return words[lang === "sv" ? 0 : 1];
}

const FREE = /^(?:free(?: entry| admission| event)?|gratis|fri entre|fritt intrade|eintritt frei|kostenlos|gratuit|entree libre|entrada libre|entrada (?:livre|gratuita)|gratuito|ingresso (?:libero|gratuito)|ilmainen|vapaa paasy|brezplacno|vstop prost|besplatno|wstep wolny|bezplatny|zdarma|vstup zdarma|ucretsiz|無料|入場無料)$/;

/** The price as the source prints it; free is said in the reader's language. */
export function priceWords(price, lang) {
  if (!price) return "";
  const plain = price.trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  if (FREE.test(plain) || /^0+(?:[.,]0+)?(?: [a-z]{3})?$/.test(plain)) return lang === "sv" ? "gratis" : "free";
  // "42.75 EUR" is how a page tells it to machines.
  const [, amount, currency] = /^(\d+(?:\.\d{1,2})?) ([A-Z]{3})$/.exec(price.trim()) ?? [];
  if (!currency) return price;
  try {
    return new Intl.NumberFormat(lang === "sv" ? "sv-SE" : "en-GB", { style: "currency", currency, minimumFractionDigits: Number.isInteger(Number(amount)) ? 0 : 2 }).format(Number(amount));
  } catch {
    return price;
  }
}

/** "Se alla 47 i Lissabon på fredag", or the way to the other days when the card already shows all. */
export function openWords({ total, shown, where, dayIso, todayIso, lang }) {
  if (total <= shown) return lang === "sv" ? `Se fler dagar ${where}` : `See more days ${where}`;
  const when = onDayWords(dayIso, todayIso, lang);
  if (total === 1) return lang === "sv" ? `Se händelsen ${where} ${when}` : `See the one event ${where} ${when}`;
  return lang === "sv" ? `Se alla ${total} ${where} ${when}` : `See all ${total} ${where} ${when}`;
}

/** The sources that were read, and how many could not be. */
export function readSources(sources) {
  const read = sources.filter((source) => source.status === "ok" || source.status === "empty");
  return { names: [...new Set(read.map((source) => source.label.trim()))], read: read.length,
    unread: sources.length - read.length };
}

/** Said when a day has nothing: what was read, never that nothing happens. */
export function emptyDayWords({ dayIso, todayIso, read, searching, lang }) {
  const when = onDayWords(dayIso, todayIso, lang);
  if (searching) return lang === "sv" ? `Inget hittat än ${when}. Kalendrarna läses fortfarande.` : `Nothing found yet ${when}. The calendars are still being read.`;
  if (lang === "sv") return `Inget hittat ${when}${read === 0 ? "" : read === 1 ? " i den kalender vi läst" : ` i de ${read} kalendrar vi läst`}.`;
  return `Nothing found ${when}${read === 0 ? "" : read === 1 ? " in the one calendar we read" : ` in the ${read} calendars we read`}.`;
}

export const dayLabel = (dateIso, lang) => capital(tripDate(dateIso, lang, { weekday: "long", day: "numeric", month: "long" }));

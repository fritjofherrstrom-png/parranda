"use strict";

/**
 * One event from many listings.
 *
 * First the sessions of one title at one venue in one source become one entry.
 * Then entries of different sources are the same event when they share a day,
 * their titles say the same, and nothing about place or time speaks against it.
 * A fact missing in one listing is filled from another; the page linked is the
 * venue's own when there is one.
 */

const { createHash } = require("node:crypto");
const { haversineKm } = require("../candidates/area-intelligence");
const { categoryOf, fold, isLowInterest } = require("./categories");
const { dateContext, findDates } = require("./event-dates");
const { nameKey } = require("./venues");
const { addDays, daysBetween } = require("./raw-event");

const SAME_PLACE_KM = 0.4;
const NEXT_DOOR_KM = 0.06;
// Two sources seldom put one house on the very same spot.
const SAME_HOUSE_KM = 1.5;
const SAME_TOWN_KM = 6;
const TITLE_LIKENESS = 0.75;
const LONG_RUN_SESSIONS = 14;
// "1 January to 31 December" is said of a market held some Sundays. Without its
// days it says nothing about today; what hangs or plays that long does.
const VAGUE_RUN_DAYS = 180;
const DAILY_FOR_LONG = new Set(["exhibition", "stage"]);
// A stamp for the end of the day, not a time to be there.
const END_OF_DAY = "23:30";
// Whose page a visitor should land on: the house itself, then the listings.
const LINK_RANK = { venue: 0, directory: 1, place: 1, tourism: 1, feed: 2, tickets: 3 };

// "Sex 25 dez" and "31.12.2026" repeat a day the listing has as a fact.
function isOnlyDate(text, reading) {
  const [only, second] = findDates(text, reading);
  return Boolean(only) && !second && only.at <= 5 && only.stop >= text.trim().length - 1;
}

const STATES = new Set("AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC ON BC QC AB NSW VIC QLD".split(" "));
// What kind of evening it is, or of ticket, is no part of its name.
const ONLY_KIND = /^(?:(?:the |a )?(?:play|musical|opera|ballet|concert|show|live|konsert|konzert|teater|theater|tickets?|biljetter|karten)|[\p{L} /-]*(?:flex|geschenk|gift|vip|premium|general admission|early bird)[\p{L} /-]*(?:tickets?|card|karte|package|upgrade)?)$/u;

// "Hamlet - Théâtre des Célestins - Lyon" at that theatre is "Hamlet": the
// venue and the town have fields of their own.
function shortTitle(title, venue, { towns, reading }) {
  const venueName = nameKey(venue);
  const isTail = (key) => towns.has(key) || (venueName.length > 4 && key.length > 4 && (venueName.includes(key) || key.includes(venueName)));
  let text = title;
  for (;;) {
    // "Wicked (NY)" and "The Lion King (New York, NY)" in New York.
    const aside = /^(.*\S)\s*[(\[]([^()[\]]{2,40})[)\]]$/u.exec(text);
    if (aside && nameKey(aside[1]) && aside[2].split(",").every((part) => towns.has(nameKey(part)) || /^\s*[A-Z]{2}\s*$/.test(part)) && aside[2].split(",").some((part) => towns.has(nameKey(part)) || STATES.has(part.trim()))) { text = aside[1]; continue; }
    const cut = /^(.*\S)(?:\s*[|,@·]\s*|\s+[–—-]\s+)([^|,@·]+?)$/u.exec(text);
    if (!cut || !nameKey(cut[1]) || !(isTail(nameKey(cut[2])) || ONLY_KIND.test(fold(cut[2])) || isOnlyDate(cut[2], reading))) return text;
    text = cut[1];
  }
}

function titleKey(title, venue) {
  const venueName = nameKey(venue);
  const key = nameKey(title);
  return venueName.length > 4 ? key.replace(new RegExp(` (at|pa|i|im|in der|in|au|a la|a|en|no|na|v) ${venueName}$`, "u"), "") : key;
}

// Languages without spaces are compared by pairs of signs.
function titleTokens(key) {
  if (/[a-zа-яα-ω]/.test(key)) return new Set(key.split(" ").filter(Boolean));
  const signs = [...key.replace(/ /g, "")];
  return new Set(signs.length < 2 ? signs : signs.slice(1).map((sign, index) => signs[index] + sign));
}

function similarTitles(a, b) {
  if (a.key === b.key) return true;
  const smaller = Math.min(a.tokens.size, b.tokens.size);
  const oneBegins = a.key.startsWith(b.key) || b.key.startsWith(a.key);
  if (!oneBegins && smaller < TITLE_LIKENESS * Math.max(a.tokens.size, b.tokens.size)) return false;
  let shared = 0;
  for (const token of a.tokens) if (b.tokens.has(token)) shared += 1;
  // "Malik Mike" and "Malik Mike - No Comment" are one show.
  if (oneBegins && smaller >= 2 && shared === smaller) return true;
  return shared >= 2 && shared / (a.tokens.size + b.tokens.size - shared) >= TITLE_LIKENESS;
}

// Words many houses share: "Sankt Johannes kyrka" and "Sankt Matteus kyrka" are
// two churches.
const COMMON_IN_VENUES = new Set(("the des les del della det den der die das and und och city sankt sankta saint sainte santa santo church chapel cathedral kyrka kyrkan kapell kirche kapelle kirke kirken kerk eglise chapelle iglesia igreja chiesa kirkko " +
  "library bibliothek bibliotek biblioteket biblioteca bibliotheque bibliotheek kirjasto municipal municipale public opera national nacional nazionale " +
  "theatre theater teater teatern teatro teatre auditorium auditorio concert konzerthaus konserthus konserthuset hall halle sala salle salen saal salong salon " +
  "museum museu museo musee museet gallery galerie galleria galeria galleri centre center centro zentrum cultural culturel culturelle culturale kulturhus kulturhuset kulturhaus " +
  "house park parken parque parc arena stadium club escola school ecole kino cinema biograf").split(" "));

// One house under two names: every word of the shorter is in the longer, or
// every word of it that tells one house from another.
const inPlainLetters = (key) => key.replace(/([aou])e/g, "$1"); // "Volksbuehne" is the Volksbühne
function similarVenues(first, second) {
  const [a, b] = [first, second].map((entry) => ({ ...entry, venueKey: inPlainLetters(entry.venueKey) }));
  if (a.venueKey.includes(b.venueKey) || b.venueKey.includes(a.venueKey)) return true;
  const [left, right] = [a, b].map(({ venueKey }) => venueKey.split(" ").filter((word) => word.length > 2));
  const isIn = (one, other) => one.length > 0 && one.every((word) => other.includes(word));
  const telling = (words) => words.filter((word) => !COMMON_IN_VENUES.has(word) && !a.townWords.has(word));
  return [[left, right], [telling(left), telling(right)]].some(([one, other]) => isIn(one, other) || isIn(other, one));
}

function occurrenceDays(event, from, to) {
  if (event.dates) return event.dates.filter((date) => date >= from && date <= to);
  const start = event.starts_on > from ? event.starts_on : from;
  const last = event.ends_on || event.starts_on;
  const end = last < to ? last : to;
  const days = [];
  for (let date = start; date <= end; date = addDays(date, 1)) days.push(date);
  return days;
}

// "Teatro Costanzi" in the opera's own list and "Teatro dell'Opera di Roma" in
// the city's: one list bears the name of the house the other one names.
const namesHouse = (a, b) => [[a, b], [b, a]].some(([own, other]) => own.houseKey && other.venueKey && similarVenues({ ...own, venueKey: own.houseKey }, other));
// A whole week of the same evenings and matinees is one show, wherever two
// sellers put the house.
const oneWeek = (a, b) => {
  const hours = new Map(b.times.filter(({ time }) => time).map(({ date, time }) => [`${date} ${time}`, true]));
  const own = new Set(a.times.filter(({ time }) => time).map(({ date, time }) => `${date} ${time}`));
  return own.size >= 3 && [...own].filter((slot) => hours.has(slot)).length >= Math.max(3, Math.min(own.size, hours.size) * 0.75);
};
const hasNoHour = ({ times }) => !times.some(({ time }) => time);
const oneHour = (a, b) => a.times.some(({ date, time }) => time && b.times.some((slot) => slot.date === date && slot.time === time));

const tellingWords = ({ tokens }) => [...tokens].filter((word) => word.length > 3 || !/[a-zа-яα-ω]/.test(word)).length;

// Some cinemas also publish the same film page under a children's programme.
function sharedScreeningPage(a, b) {
  const left = new URL(a.url), right = new URL(b.url);
  return left.pathname !== "/" && left.pathname === right.pathname && left.search === right.search &&
    (left.hostname.endsWith(`.${right.hostname}`) || right.hostname.endsWith(`.${left.hostname}`));
}

function sameEvent(a, b) {
  if (!a.days.some((date) => b.daySet.has(date)) || !similarTitles(a, b)) return false;
  const km = a.point && b.point ? haversineKm(a.point, b.point) : null;
  if (a.venueKey && b.venueKey) {
    if (similarVenues(a, b)) return km === null || km <= SAME_HOUSE_KM || (a.key === b.key && km <= SAME_TOWN_KM && oneWeek(a, b));
    // Neighbouring cinemas often have the same film at the same hour.
    if (a.shows === "film" && b.shows === "film") {
      return km !== null && km <= NEXT_DOOR_KM && a.key === b.key && sharedScreeningPage(a, b) &&
        (oneHour(a, b) || hasNoHour(a) || hasNoHour(b));
    }
    // One exhibition in the lists of a museum's two houses.
    if (a.key === b.key && a.running && b.running && a.starts_on === b.starts_on && a.ends_on === b.ends_on && km <= SAME_HOUSE_KM) return true;
    // "New Year's Eve" at two clubs in one street is two parties.
    if (km !== null) return km <= (Math.min(tellingWords(a), tellingWords(b)) >= 2 ? SAME_PLACE_KM : NEXT_DOOR_KM);
    if (a.key === b.key && namesHouse(a, b) && (oneHour(a, b) || hasNoHour(a) || hasNoHour(b))) return true;
    // Midnight mass is at eleven in every church of the town.
    return Boolean(a.time) && a.time === b.time && Math.min(tellingWords(a), tellingWords(b)) >= 3;
  }
  // "New Year's Eve" without a house is not the one at the Node.
  if (a.key !== b.key && Math.min(tellingWords(a), tellingWords(b)) < 2) return false;
  return !(km > SAME_PLACE_KM) && (!a.time || !b.time || a.time === b.time);
}

// A list knows its own rows apart, but a seller writes "Shubert Theatre" for one
// row and "Shubert Theatre-NY" for the next: one show, unless the hours differ.
function soldTwice(a, b) {
  if (a.key !== b.key || !a.venueKey || !b.venueKey || !similarVenues(a, b)) return false;
  const km = a.point && b.point ? haversineKm(a.point, b.point) : 0;
  const both = a.times.filter(({ date, time }) => time && b.times.some((slot) => slot.date === date && slot.time));
  return (km <= SAME_HOUSE_KM || (km <= SAME_TOWN_KM && oneWeek(a, b))) && (!both.length || oneHour(a, b));
}

// Days with their clock times; an entry for a run without days has one of null.
function entryOf({ event, source, point, off = false, state = null, checked_at: checkedAt = null, doubted = false, assumed = false }, { from, to, ...names }) {
  const title = shortTitle(event.title, event.venue, names);
  const key = titleKey(title, event.venue) || event.title;
  const days = occurrenceDays(event, from, to);
  const severalDays = Boolean(event.dates || event.ends_on);
  const time = severalDays && !event.end_time && event.time >= END_OF_DAY ? null : event.time;
  return {
    key, tokens: titleTokens(key), title, venue: event.venue, venueKey: nameKey(event.venue), townWords: names.townWords, address: event.address,
    point, time, days, daySet: new Set(days), running: !event.dates && Boolean(event.ends_on),
    off, state, checked_at: checkedAt, doubted, assumed,
    times: days.map((date) => ({ date, time: event.clocks?.[date]?.time || time, end_time: event.clocks?.[date] ? event.clocks[date].end_time : event.end_time })),
    shortest: severalDays && event.ends_on ? daysBetween(event.starts_on, event.ends_on) + 1 : 1,
    sessions: event.dates || [event.starts_on], starts_on: event.starts_on, ends_on: event.dates?.at(-1) || event.ends_on,
    shows: source.shows || null, url: event.url, links: Object.fromEntries(days.map((date) => [date, event.links?.[date] || event.url])), price: event.price, categories: event.categories, year_inferred: event.year_inferred,
    houseKey: nameKey(source.label), rank: LINK_RANK[source.kind] ?? 2, sources: [{ label: source.label, url: event.url, key: source.key, page: pageOf(event.url), host: new URL(event.url).hostname }],
  };
}

function join(a, b) {
  const [first, second] = b.rank < a.rank ? [b, a] : [a, b];
  // Named sessions say more than a run from one day to another.
  const dated = first.running === second.running ? [first, second] : [first, second].filter((entry) => !entry.running);
  const sources = [...first.sources];
  for (const source of second.sources) if (!sources.some((known) => known.key === source.key)) sources.push(source);
  const days = [...new Set(dated.flatMap((entry) => entry.days))].sort();
  const ends = dated.map((entry) => entry.ends_on || entry.sessions.at(-1)).sort();
  // The Nationalmuseum's site also belongs to its rooms at the Academy: a list
  // that says which house it is knows better than whose site it was read on.
  const housed = first.assumed && !second.assumed && second.venue && second.point && first.venueKey !== second.venueKey ? second : first;
  // One page, two cards: the shorter name is the one without the dates in it.
  const { title, key, tokens } = pageOf(first.url) === pageOf(second.url) && first.key.startsWith(second.key) ? second : first;
  return {
    ...first, title, key, tokens, links: { ...second.links, ...first.links }, venue: housed.venue || second.venue, venueKey: housed.venueKey || second.venueKey, address: housed.address || first.address || second.address, assumed: housed.assumed,
    // The tourist office names the last fortnight of what the house has had since April.
    shortest: Math.min(first.shortest, second.shortest),
    point: housed.point || first.point || second.point, shows: first.shows || second.shows, time: first.time || second.time, price: first.price || second.price,
    days, daySet: new Set(days), times: [first, second].flatMap((entry) => entry.times).filter(({ date }) => days.includes(date)),
    running: dated.every((entry) => entry.running), sessions: [...new Set(dated.flatMap((entry) => entry.sessions))].sort(),
    starts_on: dated.map((entry) => entry.starts_on).sort()[0], ends_on: ends.at(-1),
    checked_at: Math.max(first.checked_at || 0, second.checked_at || 0) || null, doubted: first.doubted && second.doubted,
    // Full in one shop is not full in every shop; the house itself knows.
    state: first.state === second.state || first.rank < second.rank ? first.state : null,
    categories: [...new Set([...first.categories, ...second.categories])], year_inferred: first.year_inferred && second.year_inferred, sources,
  };
}

/**
 * The clock time to print: the earliest of the day. When the days in view do
 * not share one, `times` says it for each day that has one.
 */
function clockTimes(times, days) {
  const byDay = new Map(days.map((date) => [date, new Map()]));
  for (const { date, time, end_time: end } of times) {
    if (time) byDay.get(date).set(time, byDay.get(date).get(time) || end || null);
  }
  const first = [...byDay].map(([date, clocks]) => [date, [...clocks].sort(([a], [b]) => a.localeCompare(b))[0]]).filter(([, clock]) => clock);
  if (!first.length) return { time: null, end_time: null, times: null };
  const [, [time, end]] = first[0];
  // "19:30" of Wednesday is not the hour of a Tuesday that has none.
  if (first.length < byDay.size || first.some(([, clock]) => clock[0] !== time)) {
    return { time: null, end_time: null, times: Object.fromEntries(first.map(([date, clock]) => [date, { time: clock[0], end_time: clock[1] }])) };
  }
  return { time, end_time: first.every(([, clock]) => clock[1] === end) ? end : null, times: null };
}

function groupEntries(entries) {
  const sameSource = new Map();
  for (const entry of entries) {
    const id = JSON.stringify([entry.sources[0].key, entry.key, entry.venueKey]);
    sameSource.set(id, sameSource.has(id) ? join(sameSource.get(id), entry) : entry);
  }
  // Titles are alike when one begins with the other, or when they share three
  // words in four: then one of the few rarest is shared too. Only those are
  // compared, for "de" is in half of them.
  const spread = new Map();
  for (const { tokens } of sameSource.values()) for (const token of tokens) spread.set(token, (spread.get(token) || 0) + 1);
  const groups = [];
  const byWord = new Map(); // a word, "^beginning" or "=whole title" -> the groups that have it
  for (const entry of [...sameSource.values()].sort((a, b) => a.rank - b.rank)) {
    const words = [...entry.tokens];
    const rarest = [...words].sort((a, b) => spread.get(a) - spread.get(b)).slice(0, words.length - Math.ceil(words.length * TITLE_LIKENESS) + 1);
    const beginnings = words.map((_, index) => words.slice(0, index + 1).join(" "));
    const whole = beginnings.at(-1);
    const nearby = new Set([`^${whole}`, ...beginnings.map((text) => `=${text}`), ...rarest].flatMap((word) => [...(byWord.get(word) || [])]));
    const match = [...nearby].find((group) => (sameList(group.entry, entry) ? soldTwice(group.entry, entry) : sameEvent(group.entry, entry)));
    const group = match || { entry };
    if (match) match.entry = join(match.entry, entry);
    else groups.push(group);
    for (const word of [`=${whole}`, ...beginnings.map((text) => `^${text}`), ...words]) {
      if (!byWord.has(word)) byWord.set(word, new Set());
      byWord.get(word).add(group);
    }
  }
  return groups.map((group) => group.entry);
}

// Two lists behind one source (ticket sellers in one agenda service) may hold
// the same event; one site does not list it twice under two names, unless both
// lead to the one page and one name begins with the other.
const pageOf = (url) => url.split("#")[0];
const sameList = (a, b) => {
  const ownPage = (left, right) => left.page === right.page && (a.key.startsWith(b.key) || b.key.startsWith(a.key));
  return a.sources.some((left) => b.sources.some((right) => left.key === right.key && !ownPage(left, right) && left.host === right.host));
};

// A day one list calls off is off in the others too.
function withoutDaysOff(entry, notices) {
  const own = notices.filter((notice) => sameEvent(notice, entry));
  if (!own.length || entry.running) return own.some((notice) => notice.running) ? null : entry;
  const isOff = (date) => own.some((notice) => notice.daySet.has(date) && (!notice.time || !entry.time || notice.time === entry.time));
  const days = entry.days.filter((date) => !isOff(date));
  return days.length ? { ...entry, days, daySet: new Set(days), times: entry.times.filter(({ date }) => !isOff(date)), sessions: entry.sessions.filter((date) => !isOff(date)) } : null;
}

/**
 * "Nyårsgala" in the house's list and "New Year's Gala" in the tourist office's:
 * no word in common, but one house, one day and one hour, and neither list has
 * anything else there at that hour.
 */
function joinSameHour(entries) {
  const slots = new Map(); // day and hour -> the entries that begin then
  for (const entry of entries) for (const { date, time } of entry.times) if (time && entry.venueKey) {
    const slot = `${date} ${time}`;
    if (!slots.has(slot)) slots.set(slot, new Set());
    slots.get(slot).add(entry);
  }
  const into = new Map(); // an entry -> the one it went into
  const now = (entry) => { while (into.has(entry)) entry = into.get(entry); return entry; };
  for (const [slot, members] of slots) {
    const date = slot.slice(0, 10);
    const at = [...new Set([...members].map(now))];
    for (const [index, a] of at.entries()) for (const b of at.slice(index + 1)) {
      const [one, other] = [now(a), now(b)];
      if (one === other || one.sources.some((left) => other.sources.some((right) => left.key === right.key))) continue;
      if (!similarVenues(one, other) || (one.point && other.point && haversineKm(one.point, other.point) > SAME_HOUSE_KM)) continue;
      const alone = (entry) => at.every((third) => [a, b].includes(third) || !similarVenues(third, entry) || !third.sources.some((left) => entry.sources.some((right) => left.key === right.key)));
      // A house with many halls has many things on at eight.
      if (!alone(one) || !alone(other) || !one.daySet.has(date) || !other.daySet.has(date)) continue;
      const whole = join(one, other);
      into.set(one, whole);
      into.set(other, whole);
    }
  }
  return [...new Set(entries.map(now))];
}

/**
 * "Six" and "Six: The Musical" in one theatre at seven are one show, also in one
 * list: nothing else begins in that house then whose name holds all of its words.
 */
function joinNamedLonger(entries) {
  const slots = new Map();
  for (const entry of entries) {
    entry.said = new Set(nameKey(String(entry.title).replace(/['’]/g, "")).split(" ").filter(Boolean));
    for (const { date, time } of entry.times) if (time && entry.venueKey) {
      const slot = `${date} ${time}`;
      if (!slots.has(slot)) slots.set(slot, new Set());
      slots.get(slot).add(entry);
    }
  }
  const into = new Map();
  const now = (entry) => { while (into.has(entry)) entry = into.get(entry); return entry; };
  const holds = (one, other) => other.said.size > 0 && other.said.size <= one.said.size && [...other.said].every((word) => one.said.has(word));
  for (const members of slots.values()) {
    const at = [...members];
    for (const [index, a] of at.entries()) for (const b of at.slice(index + 1)) {
      const [one, other] = [now(a), now(b)];
      if (one === other || !(holds(one, other) || holds(other, one))) continue;
      if (one.point && other.point && haversineKm(one.point, other.point) > SAME_HOUSE_KM) continue;
      if (one.venueKey !== other.venueKey && !((one.point && other.point) && similarVenues(one, other))) continue;
      const whole = { ...join(one, other), said: one.said.size < other.said.size ? one.said : other.said };
      into.set(one, whole);
      into.set(other, whole);
    }
  }
  return [...new Set(entries.map(now))];
}

/** A seller has a page for every evening: the first day's is the event's, and `links` the others' when they differ. */
function linksOf(links, days, url) {
  const own = days.map((day) => [day, links?.[day] || url]), first = own[0]?.[1] || url;
  return { url: first, links: own.some(([, link]) => link !== first) ? Object.fromEntries(own) : null };
}

/** The same event within fewer days: its days, the clock those share and the page of each. */
function withinDays(event, from, to) {
  const days = event.days.filter((day) => from <= day && day <= to);
  if (days.length === event.days.length) return event;
  const slots = days.map((date) => ({ date, ...(event.times ? event.times[date] || { time: null } : { time: event.time, end_time: event.end_time }) }));
  return { ...event, days, ...clockTimes(slots, days), ...linksOf(event.links, days, event.url) };
}

const stableId = (text) => createHash("sha1").update(text).digest("hex").slice(0, 16);

function toAnswer(entry, origin) {
  const span = entry.running ? daysBetween(entry.starts_on, entry.ends_on) + 1 : entry.sessions.length;
  const event = { title: entry.title, categories: entry.categories, venue: entry.venue, running: span > LONG_RUN_SESSIONS };
  const category = categoryOf(event, entry.shows);
  // Months of single days at a museum read as a run, though the days are known.
  // So does an exhibition without an hour: it is open those days, not missing its time.
  // Midnight is what a form says when nobody filled in the hour, except at a club.
  const times = entry.times.map((slot) => (slot.time === "00:00" && category !== "nightlife" ? { ...slot, time: null, end_time: null } : slot));
  const clocked = times.some(({ time }) => time);
  const running = entry.running || (category === "exhibition" ? !clocked || entry.sessions.length > LONG_RUN_SESSIONS : entry.sessions.length > LONG_RUN_SESSIONS && !entry.time);
  // Another shop's link does not go under this one's name.
  const host = (url) => new URL(url).host, links = Object.fromEntries(Object.entries(entry.links).filter(([, url]) => host(url) === host(entry.url)));
  const distance = entry.point ? Math.round(haversineKm(origin, entry.point) * 10) / 10 : null;
  // Strip a repeated start only for display. It still distinguishes the
  // cinema's separate ticket links and the corresponding choices in the day.
  const clocks = clockTimes(times, entry.days);
  let title = clocks.time && entry.title.startsWith(`${clocks.time} `) ? entry.title.slice(clocks.time.length).trim() : entry.title;
  // Some calendars append the full local timestamp to each performance.
  // Change only the label, and only when both parts agree with that one day.
  if (clocks.time && entry.days.length === 1 && !entry.running) {
    const [year, month, day] = entry.days[0].split("-");
    const stamp = ` - ${day}/${month}/${year} ${clocks.time}`;
    if (title.endsWith(stamp) && title.length > stamp.length) title = title.slice(0, -stamp.length).trim();
  }
  return {
    span,
    vague: entry.running && entry.shortest > VAGUE_RUN_DAYS && !DAILY_FOR_LONG.has(category),
    low: isLowInterest(event), doubted: entry.doubted,
    event: {
      id: stableId(`${entry.key}|${entry.venueKey}`), title, category, kind: running ? "running" : "dated", days_named: !entry.running,
      days: entry.days, starts_on: entry.starts_on, ends_on: running || entry.ends_on > entry.starts_on ? entry.ends_on : null, ...clocks,
      venue: entry.venue, address: entry.address, lat: entry.point?.lat ?? null, lng: entry.point?.lng ?? null, distance_km: distance,
      price: entry.price, ...linksOf(links, entry.days, entry.url), link_host: new URL(entry.url).hostname.replace(/^www\./, ""),
      tickets: ["sold_out", "few_left"].includes(entry.state) ? entry.state : null, checked_at: entry.checked_at ? new Date(entry.checked_at).toISOString() : null,
      source_label: entry.sources[0].label, sources: entry.sources.map(({ label, url }) => ({ label, url })), year_inferred: entry.year_inferred,
    },
  };
}

// Few days before long runs, known kind before unknown, more sources, on the
// map, and nearer. Story hours and courses come after everything else.
function score({ event, span, low, doubted }) {
  return (low ? -20 : 0) + (doubted ? -6 : 0) + (event.tickets === "sold_out" ? -3 : 0) + (event.time || event.times ? 0.5 : 0) + (span <= 4 ? 4 : span <= 14 ? 2.5 : span <= 60 ? 1 : 0) + (event.category === "other" ? 0 : 3) +
    Math.min(event.sources.length - 1, 3) + (event.distance_km === null ? 0 : 1.5 - Math.min(event.distance_km, 25) / 25);
}

/**
 * listings: [{ event: RawEvent, source: { key, label, kind }, point }], all of
 * them taking place between from and to. Returns ranked WhatsOnEvents.
 */
function mergeListings(listings, { from, to, origin, cityNames = [], language = null, today = from }) {
  const reading = dateContext({ language, today });
  const towns = new Set(cityNames.map(nameKey));
  const townWords = new Set([...towns].flatMap((name) => name.split(" ")));
  const entries = listings.map((listing) => entryOf(listing, { from, to, towns, townWords, reading })).filter((entry) => entry.days.length);
  const notices = entries.filter((entry) => entry.off);
  const held = entries.filter((entry) => !entry.off).map((entry) => withoutDaysOff(entry, notices)).filter(Boolean);
  const answers = joinNamedLonger(joinSameHour(groupEntries(held))).map((entry) => toAnswer(entry, origin)).filter(({ vague }) => !vague);
  answers.sort((a, b) => score(b) - score(a) || a.event.days[0].localeCompare(b.event.days[0]) || a.event.title.localeCompare(b.event.title));
  const seen = new Map();
  return answers.map(({ event }) => {
    const count = seen.get(event.id) || 0;
    seen.set(event.id, count + 1);
    return count ? { ...event, id: `${event.id}-${count}` } : event;
  });
}

module.exports = { COMMON_IN_VENUES, mergeListings, withinDays };

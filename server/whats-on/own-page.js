"use strict";

/**
 * What an event's own page says of it.
 *
 * A calendar names the event and its day; the hour, the street and the word
 * "sold out" stand on the page behind the link. readOwnPage() brings that page
 * down to a few facts, and withOwnPage() lays them beside the listing: what the
 * listing lacks is filled in, what the page calls off is taken away, and a page
 * that shows the same name and the same day confirms the listing.
 */

const { addDays, dateContext, findClocks, findDates, fold, weekdayClocks, weekdayOf, withoutSaleDays } = require("./event-dates");
const { pageParts } = require("./page-events");
const { rawEvent } = require("./raw-event");
const { readTitle } = require("./titles");
const { nameKey } = require("./venues");

const { ADDRESS_CLASS, HEADINGS, VENUE_CLASS, VENUE_LABEL, absolute, blocksOf, elementText, isCancelled, isDayText, postponement, readJsonLd, readTree, stampsIn } = pageParts;

const MAX_SECTION = 9_000;
const MAX_DAYS = 80;
const MAX_NAMES = 6;
const MAX_LISTED = 40;
// A theatre's page may name every evening of the season; they are kept as one.
const MAX_SESSIONS_READ = 400;
// What follows is about other events.
const OTHERS = /^(?:you (?:might|may) (?:also )?(?:like|be interested).*|(?:see |more |other |related |similar |upcoming |next |further |nearby )+(?:events?|shows?|concerts?|performances?|exhibitions?).*|related.*|relaterat.*|(?:se |fler |andra |liknande |kommande )+(?:evenemang|konserter|forestallningar|utstallningar|aktiviteter).*|du kanske ocksa.*|mer att (?:se|gora).*|(?:weitere|ahnliche|andere|mehr|nachste) (?:veranstaltungen|termine|konzerte|events|vorstellungen).*|das konnte (?:sie|dich).*|(?:outros|mais|proximos) (?:eventos|espetaculos|espectaculos|concertos).*|tambem (?:pode|lhe).*|relacionad[oa]s?.*|(?:otros|mas|proximos) (?:eventos|conciertos|espectaculos).*|tambien te.*|(?:autres|prochains) (?:evenements|spectacles|concerts).*|vous aimerez.*|a voir aussi.*|a decouvrir.*|(?:altri|prossimi) (?:eventi|spettacoli|concerti).*|potrebbe.*|(?:andre|flere|kommende|lignende) (?:arrangementer|begivenheder|forestillinger|konserter|koncerter).*|(?:meer|andere) (?:evenementen|voorstellingen|activiteiten).*|関連.*|その他の.*|おすすめ.*)$/;
// Hours of the house, the till and the phone.
const HOUSE_HOURS = /(?<!\p{L})(?:oppettider|oppet|kassan|biljettkassan|opening hours|open(?:s|ing)? (?:times?|daily)|box office|ticket office|offnungszeiten|geoffnet|kasse|tageskasse|abendkasse|telefon(?:zeiten)?|horaires? d'ouverture|billetterie|ouvert|horario de (?:apertura|taquilla|atencion)|taquilla|bilheteira|horario de funcionamento|orari di apertura|biglietteria|abningstider|billetkontor|apningstider|aukioloajat|openingstijden)(?!\p{L})|営業時間|開館時間|受付時間/u;
const RUNS = new Set(["exhibition"]);

const uniq = (list) => [...new Set(list)];
const wordsOf = (text) => nameKey(text).split(" ").filter((word) => word.length > 2 || !/[a-z]/.test(word));
// Languages without spaces are compared by pairs of signs.
const pairsOf = (key) => { const signs = [...key.replace(/ /g, "")]; return signs.length < 2 ? signs : signs.slice(1).map((sign, at) => signs[at] + sign); };
const SIGNS = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;
const tokensOf = (text) => { const key = nameKey(text); return SIGNS.test(key) ? pairsOf(key) : wordsOf(text); };

/** How much of a name, 0 to 1, stands in a text. */
function shareIn(title, haystack) {
  const wanted = uniq(tokensOf(title));
  if (!wanted.length) return 0;
  return wanted.filter((word) => haystack.has(word)).length / wanted.length;
}

// The page's own part: from the event's name to where other events begin.
function sectionOf(page) {
  const seen = page.elements.filter((element) => !element.skipped && element.to > element.from);
  const heading = seen.find((element) => element.tag === "h1") || seen.find((element) => element.tag === "h2") || null;
  const from = heading ? Math.max(0, heading.from - 25) : 0;
  const others = seen.find((element) => element.from > (heading?.to ?? 0) && element.to - element.from <= 4 && (HEADINGS.test(element.tag) || /title|heading|header/.test(element.words)) && OTHERS.test(nameKey(elementText(page, element))));
  const to = others ? others.from : page.runs.length;
  const blocks = [];
  let length = 0;
  for (const block of blocksOf(page, from, to, null)) {
    if (blocks.at(-1)?.text === block.text) continue;
    length += block.text.length;
    if (length > MAX_SECTION) break;
    blocks.push(block);
  }
  return { heading, blocks };
}

// Every printed day, and the clock that stands with it.
function daysWithClocks(blocks, context) {
  const text = blocks.map(({ text: own }) => withoutSaleDays(own, context)).join(" ¦ ");
  const dates = findDates(text, context).filter((date) => date.start && !date.weak && !date.openStart);
  const clocks = findClocks(text, context).filter((clock) => !clock.doors);
  const folded = fold(text);
  const isHouse = (clock) => HOUSE_HOURS.test(folded.slice(Math.max(0, clock.at - 60), clock.at)) && !/¦[^¦]*¦[^¦]*$/.test(folded.slice(Math.max(0, clock.at - 60), clock.at));
  const own = clocks.filter((clock) => !isHouse(clock));
  const rows = [], ranges = [];
  dates.forEach((date, at) => {
    if (date.end && date.end > date.start) { ranges.push([date.start, date.end]); return; }
    const next = dates[at + 1]?.at ?? Infinity;
    const clock = own.find((one) => one.at >= date.stop && one.at < Math.min(next, date.stop + 90));
    rows.push({ date: date.start, time: clock?.time || null, end_time: clock?.endTime && clock.endTime !== clock.time ? clock.endTime : null });
  });
  // Only a printed year says that something is over, unless this year's day is printed too.
  const whole = dates.filter((date) => !date.inferred), isPast = (date) => (date.end || date.start) < context.today;
  const over = whole.filter((date) => isPast(date) && !whole.some((other) => !isPast(other) && other.start.slice(5) === date.start.slice(5))).map((date) => [date.start, date.end || date.start]);
  return { rows, ranges, over, clocks: uniq(own.map((clock) => clock.time)), weekly: weekdayClocks(text, context) };
}

// "Local: Fábrica Braço de Prata, Rua Fernando Palha, 26"
// "Sunday 27 December, 1 pm, Folketeatret" where another page prints only the house.
function placeWords(text, context) {
  if (!text || isDayText(text, context)) return null;
  const day = /\d/.test(text) && findDates(text, context).find((date) => !date.weak && date.at <= 14);
  if (!day) return text;
  const rest = text.slice(day.stop), clock = findClocks(rest, context).find(({ at }) => at <= 8);
  const place = (clock ? rest.slice(clock.end) : rest).replace(/^[\s,;:|·–—-]*(?:(?:uhr|pm|am|h)(?!\p{L}))?[\s,;:|·.–—-]*/iu, "").trim();
  return (place.match(/\p{L}/gu) || []).length > 2 ? place : null;
}

const isHeading = ({ near }) => near.some(({ tag }) => HEADINGS.test(tag));

const DEGREES = "(-?\\d{1,3}\\.\\d{3,})";
const MAP_LINK = /^https?:\/\/(?:[^/?#]*\.)?(?:google\.[a-z.]{2,6}\/maps|maps\.google\.|maps\.apple\.com|openstreetmap\.org|waze\.com)/i;
const MAP_POINTS = [
  new RegExp(`[?&](?:destination|daddr|query|q|ll|center)=(?:loc:)?${DEGREES},\\s*${DEGREES}(?![\\d.])`, "i"),
  new RegExp(`!3d${DEGREES}!4d${DEGREES}`), new RegExp(`@${DEGREES},${DEGREES}(?=,)`),
  new RegExp(`[?&]mlat=${DEGREES}&mlon=${DEGREES}`, "i"), new RegExp(`[?&]route=;${DEGREES},${DEGREES}`, "i"),
];
function pointInLink(href) {
  if (!MAP_LINK.test(href)) return null;
  let text = href;
  try { text = decodeURIComponent(href); } catch { /* An address with a loose % is read as it stands. */ }
  const found = MAP_POINTS.map((pattern) => pattern.exec(text)).find(Boolean);
  const lat = Number(found?.[1]), lng = Number(found?.[2]);
  // 0.000000,0.000000 is a map that nobody has set.
  return found && Math.abs(lat) <= 85 && Math.abs(lng) <= 180 && Math.abs(lat) + Math.abs(lng) > 0.01 ? [lat, lng] : null;
}

/** "Get directions" on the page of one event leads to its door: { at, name }, or null when the page points at several. */
function spotOnPage(page, heading) {
  const links = page.links.filter((link) => !link.skipped && link.index > (heading?.index ?? 0) && !isInFooter(link)).map((link) => ({ link, at: pointInLink(String(link.attrs.href || "")) })).filter(({ at }) => at);
  const isSame = ([lat, lng]) => Math.abs(lat - links[0].at[0]) < 0.002 && Math.abs(lng - links[0].at[1]) < 0.002;
  if (!heading || !links.length || !links.every(({ at }) => isSame(at))) return null;
  const { link, at } = links[0];
  const beside = blocksOf(page, link.parent.from, link.from, link.parent)[0]?.text;
  return { at, name: beside && beside.length <= 80 && /\p{L}{3}/u.test(beside) ? beside : null };
}
function isInFooter(element) {
  for (let node = element.parent; node; node = node.parent) if (node.tag === "footer" || node.tag === "nav") return true;
  return false;
}

function printedPlace(page, blocks) {
  for (const [at, block] of blocks.entries()) {
    const label = fold(block.text).match(VENUE_LABEL);
    if (!label) continue;
    const alone = label[0].trim().length >= block.text.length - 1;
    if (!alone && !/[:：]\s*$/.test(label[0])) continue;
    // "Location" over a map that is drawn later, and then the next heading.
    if (alone && isHeading(block) && blocks[at + 1] && isHeading(blocks[at + 1])) continue;
    const text = (alone ? blocks[at + 1]?.text : block.text.slice(label[0].length))?.trim();
    if (text && text.length > 2 && text.length <= 160 && /\p{L}{2}/u.test(text)) return text;
  }
  return null;
}
function markedText(page, heading, test) {
  const after = heading?.index ?? 0;
  const node = page.elements.find((element) => element.index > after && !element.skipped && element.to > element.from && element.to - element.from <= 8 && (test.test(element.words) || (test === ADDRESS_CLASS && element.tag === "address")));
  const text = node && elementText(page, node);
  return text && text.length <= 160 && /\p{L}{3}/u.test(text) ? text : null;
}

// "Breite Straße 8 13187 Berlin Tel.: (030) 4753": the number to call is not a street.
const streetIn = (text) => { const own = String(text || "").replace(/\s*(?:tel(?:efon|ephone)?|phone|fon|tlf|fax|e-?mail|www)\b.*$/i, "").replace(/^〒\s*[\d-]+\s*/, "").trim(); return /\d/.test(own) && /\p{L}{3}/u.test(own) && !/^(?:floor|plan|våning|vaning|level|etage|piso)\b/i.test(own) ? own : null; };

// Of two hours on one day the first, but one after midnight goes last.
const clockRank = ({ time }) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3)) + (time < "05:00" ? 1440 : 0);
// Twenty evenings of one play, each printed as an event of its own, are one
// event with twenty days and their clocks.
function asOne(events) {
  const groups = Map.groupBy(events, (event) => (event.ends_on || event.dates ? Symbol("own") : JSON.stringify([nameKey(event.title), nameKey(event.venue || ""), event.address, event.cancelled === true])));
  return [...groups.values()].map((evenings) => {
    if (evenings.length < 2) return evenings[0];
    const clocks = Object.fromEntries(evenings.filter(({ time }) => time).sort((a, b) => clockRank(b) - clockRank(a)).map(({ starts_on: day, time, end_time: end }) => [day, { time, end_time: end || null }]));
    const times = new Set(Object.values(clocks).map(({ time }) => time)), dates = uniq(evenings.map(({ starts_on: day }) => day));
    const same = times.size === 1 && Object.keys(clocks).length === dates.length;
    return { ...evenings[0], dates, time: same ? [...times][0] : null, end_time: same ? evenings[0].end_time : null, clocks: same || !times.size ? null : clocks };
  });
}

/**
 * The facts of one page. titles are the names it is asked about: `shown` says
 * which of them stand on it.
 */
function readOwnPage({ url, body, language = null, timezone = null, today, titles = [] }) {
  const page = { ...readTree(String(body || "")), url };
  const all = page.runs.map((run) => run.text).join(" ");
  const context = dateContext({ language, pageLanguage: page.language, timezone, today, text: all.slice(0, 200_000) });
  page.reading = context;
  const { heading, blocks } = sectionOf(page);
  const meta = (name) => page.heads.find((head) => [head.property, head.name].includes(name))?.content || "";
  const listed = asOne(readJsonLd(page, context).slice(0, MAX_SESSIONS_READ)).slice(0, MAX_LISTED);
  const names = uniq([heading && elementText(page, heading), meta("og:title"), ...listed.map((event) => event.title), page.title].filter(Boolean).map((name) => name.replace(/\s+/g, " ").trim().slice(0, 200))).slice(0, MAX_NAMES);
  const { rows, ranges, over, clocks, weekly } = daysWithClocks(blocks, context);
  const stamped = page.elements.length ? stampsIn(page, { index: heading?.parent?.index ?? 0, last: page.elements.length - 1 }, context) : [];
  for (const stamp of stamped) rows.push({ date: stamp.date, time: stamp.time === "00:00" ? null : stamp.time, end_time: null });
  const byDay = new Map();
  for (const row of rows) { const known = byDay.get(row.date); if (!known || (!known.time && row.time)) byDay.set(row.date, row); }
  const haystack = new Set([...wordsOf(all), ...wordsOf(names.join(" ")), ...(SIGNS.test(all) ? pairsOf(nameKey(`${names.join(" ")} ${all}`).slice(0, 80_000)) : [])]);
  // The word must stand by the name, not in a list of other evenings.
  const notice = blocks.slice(0, 40).filter(({ text }) => text.length <= 60).map(({ text }) => text);
  const spot = spotOnPage(page, heading);
  const states = [...names.map((name) => readTitle(name).state), ...notice.map((text) => readTitle(`x | ${text}`).state)].filter(Boolean);
  const called = [...names.slice(0, 2), ...notice.slice(0, 14)].some((text) => isCancelled(text) || postponement(text, context)?.cancelled);
  return {
    names, listed: listed.map((event) => ({ ...rawEvent({ ...event, url: event.url || url }), categories: undefined, clocks: event.clocks || undefined })),
    days: [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date)).filter(({ date }) => date >= addDays(today, -1)).slice(0, MAX_DAYS),
    ranges: ranges.filter(([, end]) => end >= today).slice(0, 8), over: over.slice(0, 40), clocks: clocks.slice(0, 6), weekly: Object.fromEntries(weekly),
    place: [printedPlace(page, blocks), markedText(page, heading, VENUE_CLASS), spot?.name].map((text) => placeWords(text, context)).find(Boolean) || null, address: streetIn(markedText(page, heading, ADDRESS_CLASS)), spot: spot?.at || null,
    state: called ? "called_off" : states[0] || null, length: blocks.reduce((sum, { text }) => sum + text.length, 0),
    shown: titles.filter((title) => shareIn(title, haystack) >= 0.7),
  };
}

// ---- Beside the listing

const daysOf = (event) => event.dates || [event.starts_on];
const alike = (a, b) => { const left = new Set(tokensOf(a)), share = shareIn(b, left); return share >= 0.6 || shareIn(a, new Set(tokensOf(b))) >= 0.6; };

/**
 * "29 Dec to 3 Jan" in the list, and every evening of it by day and hour on the
 * page: { days, clocks }, or null when the page does not tell them all.
 */
function eveningsOf(event, own, facts) {
  const rows = new Map();
  const add = (day, clock) => { if (event.starts_on <= day && day <= event.ends_on && clock?.time && !rows.has(day)) rows.set(day, { time: clock.time, end_time: clock.end_time || null }); };
  for (const other of own) if (!other.cancelled && !other.ends_on) for (const day of daysOf(other)) add(day, other.clocks?.[day] || other);
  if (!rows.size) for (const row of facts.days) add(row.date, row);
  const days = [...rows.keys()].sort();
  // The next few evenings of a long run are not all of them.
  return days.length && days.at(-1) >= addDays(event.ends_on, -2) ? { days, clocks: Object.fromEntries(rows) } : null;
}

/**
 * "18 Dec - 14 Mar" on a gallery's front page is read as the coming spring; its
 * own page says "18 December 2025 - 14 March 2026", so it is over.
 */
function isOver(event, own, facts) {
  // ".../benfica-sporting-29-dezembro-2026" names the year itself.
  if (!event.year_inferred || event.url.includes(event.starts_on.slice(0, 4))) return false;
  const spans = own.map((other) => [other.starts_on, other.ends_on || daysOf(other).at(-1)]);
  if (spans.some(([from, to]) => from <= (event.ends_on || event.starts_on) && to >= event.starts_on)) return false;
  const isEarlier = (one, other) => one < other && one.slice(5) === other.slice(5);
  return [...(facts.over || []), ...spans].some(([from, to]) => isEarlier(from, event.starts_on) && (!event.ends_on || isEarlier(to, event.ends_on)));
}

const CUT_NAME = /^(.{6,}?)\s*(?:\.{3,}|…)[\s.…]*$/u;
/** "The Hundred-Year-Old Man Who..." in a calendar has its whole name on its own page. */
function wholeName(title, facts) {
  const start = CUT_NAME.exec(title)?.[1];
  if (!start) return null;
  const cut = start.toLowerCase();
  const names = [...facts.listed.map((other) => other.title), ...facts.names].filter((name) => name && !CUT_NAME.test(name) && name.length > cut.length && name.length <= 160 && name.toLowerCase().startsWith(cut));
  // "Go Out Out - The Sound House": nothing was cut, the site only signs its page.
  if (names.some((name) => /^\s*[-–—|]\s/.test(name.slice(cut.length)))) return start;
  return names.sort((a, b) => a.length - b.length)[0] || null;
}

/** { event | null, checked, state }: null when the page calls it off, or says it was last year. */
function withOwnPage(listing, facts, { category = null } = {}) {
  if (!facts) return { event: listing, checked: false, state: null };
  const whole = wholeName(listing.title, facts);
  const event = whole ? { ...listing, title: whole } : listing;
  const days = daysOf(event);
  const own = facts.listed.filter((other) => alike(event.title, other.title));
  const listed = own.length ? own : facts.listed.length === 1 ? facts.listed : [];
  const covers = (other, day) => (other.ends_on ? other.starts_on <= day && day <= other.ends_on : daysOf(other).includes(day));
  const off = days.filter((day) => listed.some((other) => other.cancelled && covers(other, day)) && !listed.some((other) => !other.cancelled && covers(other, day)));
  // "Cancelled" on a page about one evening is about that evening.
  if (off.length === days.length || (facts.state === "called_off" && !event.dates && (whole || facts.shown.includes(event.title)))) return { event: null, checked: true, state: "called_off" };
  if (isOver(event, own, facts)) return { event: null, checked: true, state: "over" };
  const held = days.filter((day) => !off.includes(day));

  const printed = new Map(facts.days.map((row) => [row.date, row]));
  const hasDay = (day) => printed.has(day) || listed.some((other) => covers(other, day)) || facts.ranges.some(([from, to]) => from <= day && day <= to);
  const named = Boolean(whole) || facts.shown.includes(event.title) || own.length > 0;
  const isInRun = (day) => event.starts_on <= day && day <= event.ends_on;
  const dayShown = event.ends_on ? hasDay(event.ends_on) || hasDay(event.starts_on) || facts.days.some(({ date }) => isInRun(date)) : held.some(hasDay);

  // One clock for the event when all its days share it, else one for each day.
  const clockOn = (day) => {
    const other = listed.find((one) => (one.time || one.clocks?.[day]) && !one.ends_on && covers(one, day));
    const row = printed.get(day);
    if (row?.time) return row;
    if (other) return other.clocks?.[day] || other;
    const weekly = Object.values(facts.weekly);
    const isOpening = weekly.length > 5 && new Set(weekly.map((one) => one.time)).size === 1;
    return isOpening ? null : facts.weekly[weekdayOf(day)] || null;
  };
  // A page in another language has another name for it, but the same day and hour.
  const sameHour = Boolean(event.time) && !event.ends_on && held.some((day) => hasDay(day) && clockOn(day)?.time === event.time);
  const checked = dayShown && (named || sameHour);
  const next = { ...event, starts_on: held[0], dates: held.length > 1 ? held : null };
  if (event.ends_on) Object.assign(next, { starts_on: event.starts_on, dates: null });
  if (!event.time && !event.ends_on && named && !RUNS.has(category)) {
    const clocks = held.map((day) => [day, clockOn(day)]).filter(([, clock]) => clock);
    const single = !clocks.length && facts.clocks.length === 1 ? { time: facts.clocks[0], end_time: null } : null;
    // One hour on a page about months of days is when the house opens.
    if (single && (held.length <= 3 || category !== "other")) Object.assign(next, single);
    else if (clocks.length === held.length && new Set(clocks.map(([, clock]) => clock.time)).size === 1) Object.assign(next, { time: clocks[0][1].time, end_time: clocks[0][1].end_time || null });
    else if (clocks.length) next.clocks = Object.fromEntries(clocks.map(([day, clock]) => [day, { time: clock.time, end_time: clock.end_time || null }]));
  }
  const evenings = event.ends_on && named && !RUNS.has(category) ? eveningsOf(event, own, facts) : null;
  if (evenings) {
    const { days: held, clocks } = evenings, [first] = Object.values(clocks);
    const same = Object.values(clocks).every(({ time, end_time: end }) => time === first.time && end === first.end_time);
    Object.assign(next, { starts_on: held[0], ends_on: null, dates: held.length > 1 ? held : null }, same ? first : { time: null, end_time: null, clocks });
  }
  const place = listed.find((other) => other.venue || other.address) || null;
  if (named) {
    const isItself = (name) => nameKey(name) === nameKey(event.title);
    if (!event.venue) next.venue = [place?.venue, facts.place?.split(/\s*,\s*/)[0]].find((name) => name && !isItself(name)) || null;
    if (!event.address) next.address = place?.address || (facts.place?.includes(",") ? facts.place.split(/\s*,\s*/).slice(1).join(", ") : null) || facts.address || null;
    if (event.lat === null) { const spot = listed.find((other) => other.lat !== null); if (spot) Object.assign(next, { lat: spot.lat, lng: spot.lng }); else if (facts.spot) Object.assign(next, { lat: facts.spot[0], lng: facts.spot[1] }); }
    if (!event.city && place?.city) next.city = place.city;
    if (!event.price) next.price = listed.find((other) => other.price)?.price || null;
  }
  return { event: next, checked, state: named && facts.state !== "called_off" ? facts.state : null, missing: !named && !checked && facts.length > 600 && SIGNS.test(event.title) === SIGNS.test(facts.names.join(" ")) };
}

module.exports = { readOwnPage, withOwnPage, absolute };

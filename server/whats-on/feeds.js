"use strict";

/**
 * Open event interfaces, one row each. Ticketmaster is asked only with a key.
 *
 * covers  a circle { lat, lng, km } or the time zones the source writes about
 * pages   the first addresses to read for a query
 * next    the following page, when there is one (max_pages is per address)
 * rows    the listings in a reply
 * event   one listing as RawEvent fields, an array of them, or null
 *
 * A query is { point, from, to, today, timezone, names }. Every address goes
 * through the shared page fetcher, so a host that closes its interface to
 * programs in robots.txt is left alone. That is why the Opendatasoft portals
 * (Paris, Bologna, the OpenAgenda mirror), Madrid, Espoo and Taiwan have no row.
 */

const { haversineKm } = require("../candidates/area-intelligence");
const { fold } = require("./categories");
const { dateContext, weekdayClocks, weekdayOf } = require("./event-dates");
const { addDays, clock, day, daysBetween, localParts, plain, rawEvent } = require("./raw-event");

const NEAR_KM = 25;
const MAX_FEED_REQUESTS = 14;
const MAX_FEED_EVENTS = 1_200;
const NO_ANSWER = /^(?:unreachable|timeout|http_5\d\d)$/;
const BERLIN_API = "https://api-v2.kulturdaten.berlin/api";

const query = (address, params) => `${address}?${new URLSearchParams(params)}`;
const slug = (value) => String(value || "").split(",").map((tag) => tag.split("/").pop().replace(/-/g, " ")).filter(Boolean);
const near = (row, q) => haversineKm({ lat: Number(row.lat), lng: Number(row.lng) }, q.point) <= NEAR_KM;

function box(point, km) {
  const lat = km / 111;
  const lng = lat / Math.max(0.05, Math.cos((point.lat * Math.PI) / 180));
  return { south: point.lat - lat, north: point.lat + lat, west: point.lng - lng, east: point.lng + lng };
}

// Text in the place's own language when the source has several.
function words(value, languages) {
  if (!value || typeof value !== "object") return value;
  for (const language of languages) if (value[language]) return value[language];
  return Object.values(value).find((text) => typeof text === "string" && text) || null;
}

// Sessions of one listing, one row per clock time so no time is lost.
function sessionsByTime(sessions, fields) {
  const byTime = new Map();
  for (const session of sessions) {
    const key = `${session.time || ""}|${session.end_time || ""}`;
    if (!byTime.has(key)) byTime.set(key, { ...fields, time: session.time, end_time: session.end_time, dates: [] });
    byTime.get(key).dates.push(session.day);
  }
  return [...byTime.values()];
}

function openAgendaAddress(uid, q) {
  const area = box(q.point, NEAR_KM);
  return query(`https://openagenda.com/agendas/${uid}/events.v2.json`, {
    size: 100,
    "geo[northEast][lat]": area.north.toFixed(3), "geo[northEast][lng]": area.east.toFixed(3),
    "geo[southWest][lat]": area.south.toFixed(3), "geo[southWest][lng]": area.west.toFixed(3),
    "timings[gte]": q.from, "timings[lte]": addDays(q.to, 1),
  });
}

function openAgendaEvent(row, q) {
  const place = row.location || {};
  const sessions = (row.timings || []).map(({ begin, end }) => {
    const allDay = /T00:00/.test(begin) && /T23:59/.test(end || "");
    return { day: day(begin), time: allDay ? null : begin.slice(11, 16), end_time: allDay ? null : String(end || "").slice(11, 16) || null };
  }).filter((session) => session.day && session.day >= q.today);
  return sessionsByTime(sessions, {
    title: words(row.title, ["fr", "en"]), url: row.canonicalUrl,
    venue: place.name, address: place.address, city: place.city, lat: place.latitude, lng: place.longitude,
    categories: words(row.keywords, ["fr", "en"]) || [], price: words(row.conditions, ["fr", "en"]),
    // Attendance 2 is online only. Status 3 is moved online, 4 postponed and 6 called off; 5 is only full.
    cancelled: row.attendanceMode === 2 || [3, 4, 6].includes(row.status),
  });
}

const FEEDS = [
  {
    // National agendas of ticket sellers, and the place's own agendas by name.
    id: "openagenda", label: "OpenAgenda", home: "https://openagenda.com/",
    covers: { timezones: ["Europe/Paris", "Europe/Zurich", "Europe/Luxembourg", "Europe/Monaco"] },
    agendas: [1681273, 9364747, 9969608],
    max_pages: 1,
    async pages(q, read) {
      const found = [];
      const name = q.names[0];
      const reply = name && await read(query("https://openagenda.com/agendas.json", { search: name, size: 100 }));
      for (const agenda of reply?.agendas || []) {
        const count = agenda.summary?.publishedEvents || {};
        if (` ${fold(agenda.title).replace(/[^a-z0-9]+/g, " ")} `.includes(` ${fold(name).replace(/[^a-z0-9]+/g, " ")} `) && (count.upcoming || 0) + (count.current || 0) >= 5) {
          found.push({ uid: agenda.uid, size: count.upcoming || 0 });
        }
      }
      const local = found.sort((a, b) => b.size - a.size).slice(0, 5).map((agenda) => agenda.uid);
      return [...new Set([...this.agendas, ...local])].map((uid) => openAgendaAddress(uid, q));
    },
    rows: (reply) => reply.events,
    event: openAgendaEvent,
  },
  {
    id: "agenda-lisboa", label: "Agenda Cultural de Lisboa", home: "https://www.agendalx.pt/",
    covers: { lat: 38.72, lng: -9.14, km: 20 }, max_pages: 12,
    pages: () => ["https://www.agendalx.pt/wp-json/agendalx/v1/events?per_page=100&page=1"],
    next: (reply, address) => (reply.length ? address.replace(/page=(\d+)$/, (_, page) => `page=${Number(page) + 1}`) : null),
    rows: (reply) => reply,
    event(row, q) {
      const dates = (Array.isArray(row.occurences) ? row.occurences : []).filter((date) => date >= q.today);
      // "qua: 19h; qui: 19h; dom: 16h"
      const single = clock(row.string_times), weekly = weekdayClocks(row.string_times || "", dateContext({ language: "pt", today: q.today }));
      return sessionsByTime(dates.map((date) => ({ day: date, time: single || weekly.get(weekdayOf(date))?.time || null, end_time: (!single && weekly.get(weekdayOf(date))?.end_time) || null })), {
        title: row.title?.rendered, url: row.link, venue: Object.values(row.venue || {})[0]?.name, city: "Lisboa",
        categories: [row.subject, ...Object.values(row.categories_name_list || {}).map((word) => word.name)],
        price: Object.values(row.tags_name_list || {}).find((tag) => tag.slug === "gratuito")?.name,
      });
    },
  },
  {
    id: "visit-stockholm", label: "Visit Stockholm", home: "https://www.visitstockholm.com/events/",
    covers: { lat: 59.33, lng: 18.07, km: 40 }, max_pages: 8,
    pages: () => ["https://api.visitstockholm.com/api/public-v1/events/?size=100&page=1"],
    next: (reply, address) => (reply.next ? address.replace(/page=\d+$/, `page=${reply.next}`) : null),
    rows: (reply) => reply.results,
    event(row, q) {
      const fields = {
        title: words(row.title, ["en", "sv"]), url: row.external_website_url, venue: row.venue_name, address: row.address, city: row.city,
        lat: row.location?.latitude, lng: row.location?.longitude,
        // "Stage & Film" says less than its own part "Theater".
        categories: (row.categories || []).flatMap((group) => (group.subcategories?.length ? group.subcategories : [group]).map((part) => part.title)),
      };
      const range = row.schedule?.range;
      const listed = (row.schedule?.dates || []).filter((session) => session.date >= q.today);
      if (listed.length) return sessionsByTime(listed.map((session) => ({ day: session.date, time: clock(session.start_time), end_time: clock(session.end_time) })), fields);
      return { ...fields, starts_on: range?.start || row.start_date, ends_on: range?.end || row.end_date, time: clock(row.start_time), end_time: clock(row.end_time) };
    },
  },
  {
    id: "linked-events-helsinki", label: "Linked Events Helsinki", home: "https://linkedevents.hel.fi/",
    covers: { lat: 60.2, lng: 24.93, km: 25 }, max_pages: 5,
    pages: (q) => [query("https://api.hel.fi/linkedevents/v1/event/", { start: q.from, end: q.to, sort: "-start_time", page_size: 100, include: "location,keywords" })],
    next: (reply) => reply.meta?.next,
    rows: (reply) => reply.data,
    event(row, q) {
      const start = localParts(row.start_time, q.timezone);
      const end = localParts(row.end_time, q.timezone);
      const place = row.location || {};
      const link = words(row.info_url, ["en", "fi", "sv"]);
      if (!start || row.super_event_type) return null;
      return {
        title: words(row.name, ["en", "fi", "sv"]), url: link || `https://linkedevents.hel.fi/en/events/${row.id}`,
        // An early hour the day after belongs to the same night.
        starts_on: start.day, ends_on: end && daysBetween(start.day, end.day) > 1 ? end.day : null,
        time: row.has_start_time === false || start.time === "00:00" ? null : start.time, end_time: end && start.day === end.day && row.has_end_time !== false ? end.time : null,
        venue: words(place.name, ["fi", "en", "sv"]), address: words(place.street_address, ["fi", "sv"]), city: words(place.address_locality, ["fi", "en"]),
        lat: place.position?.coordinates?.[1], lng: place.position?.coordinates?.[0],
        categories: (row.keywords || []).map((keyword) => words(keyword.name, ["en", "fi"])),
        price: row.offers?.[0]?.is_free ? "Free" : null,
        cancelled: row.event_status === "EventCancelled" || row.event_status === "EventPostponed" || /:internet$/.test(place.id || ""),
      };
    },
  },
  {
    // One reply per day; the coordinate is the town's, so it only selects.
    id: "euskadi", label: "Kulturklik", home: "https://www.kulturklik.euskadi.eus/",
    covers: { lat: 43.05, lng: -2.45, km: 90 }, max_pages: 1,
    pages: (q) => Array.from({ length: Math.min(8, daysBetween(q.from, q.to) + 1) }, (_, index) =>
      `https://api.euskadi.eus/culture/events/v1.0/events/byDate/${addDays(q.from, index).replace(/-/g, "/")}?_elements=400`),
    rows: (reply) => reply.items,
    event: (row, q) => (near({ lat: row.municipalityLatitude, lng: row.municipalityLongitude }, q) ? {
      title: row.nameEs || row.nameEu, url: row.sourceUrlEs || row.urlEventEs || row.sourceUrlEu, starts_on: row.startDate, ends_on: row.endDate,
      time: clock(row.openingHoursEs), venue: row.establishmentEs, city: row.municipalityEs, categories: [row.typeEs], price: row.priceEs,
    } : null),
  },
  {
    id: "catalonia", label: "Agenda cultural de Catalunya", home: "https://agenda.cultura.gencat.cat/",
    covers: { lat: 41.7, lng: 1.7, km: 170 }, max_pages: 1,
    pages(q) {
      const area = box(q.point, NEAR_KM);
      return [query("https://analisi.transparenciacatalunya.cat/resource/rhpv-yr4f.json", {
        $limit: 1000,
        $where: `data_inici<='${q.to}' and data_fi>='${q.from}' and latitud::number between ${area.south.toFixed(3)} and ${area.north.toFixed(3)} and longitud::number between ${area.west.toFixed(3)} and ${area.east.toFixed(3)}`,
        $select: "denominaci,data_inici,data_fi,horari,url,enlla_os,linkbotoentrades,espai,adre_a,municipi,tags_categor_es,tags_mbits,entrades,modalitat,latitud,longitud",
      })];
    },
    rows: (reply) => reply,
    event: (row) => ({
      title: row.denominaci, url: row.url || row.enlla_os?.split(",")[0] || row.linkbotoentrades, starts_on: row.data_inici, ends_on: row.data_fi,
      time: clock(row.horari), venue: row.espai, address: row.adre_a, city: slug(row.municipi)[0], lat: row.latitud, lng: row.longitud,
      categories: [...slug(row.tags_categor_es), ...slug(row.tags_mbits)], price: row.entrades?.replace(/^Preu:\s*/i, ""), cancelled: row.modalitat === "Virtual",
    }),
  },
  {
    id: "south-tyrol", label: "Open Data Hub Südtirol", home: "https://opendatahub.com/",
    covers: { lat: 46.65, lng: 11.4, km: 90 }, max_pages: 14,
    pages: (q) => [query("https://tourism.api.opendatahub.com/v1/Event", {
      begindate: q.from, enddate: q.to, latitude: q.point.lat, longitude: q.point.lng, radius: NEAR_KM * 1000, pagesize: 25,
      fields: "Detail,ContactInfos,EventDate,DateBegin,DateEnd,Latitude,Longitude,Topics,LocationInfo",
    })],
    next: (reply) => reply.NextPage,
    rows: (reply) => reply.Items,
    event(row, q) {
      const pick = (texts) => texts?.en || texts?.it || texts?.de || {};
      const contact = pick(row.ContactInfos);
      const detail = pick(row.Detail);
      const one = row.EventDate?.length === 1 ? row.EventDate[0] : null;
      const begin = one ? clock(one.Begin) : null;
      const singles = (row.EventDate || []).filter((date) => day(date.From) === day(date.To)).map((date) => day(date.From));
      const separate = singles.length > 1 && singles.length === row.EventDate.length;
      return {
        title: detail.Title, url: contact.Url, starts_on: row.DateBegin, ends_on: row.DateEnd,
        ...(separate ? { dates: singles.filter((date) => date >= q.today) } : {}),
        time: begin === "00:00" ? null : begin, venue: contact.CompanyName, address: contact.Address, city: contact.City,
        lat: row.Latitude, lng: row.Longitude, categories: (row.Topics || []).map((topic) => topic.TopicInfo),
      };
    },
  },
  {
    id: "failte-ireland", label: "Fáilte Ireland", home: "https://www.discoverireland.ie/",
    covers: { timezones: ["Europe/Dublin"] }, max_pages: 12,
    pages: () => ["https://failteireland.azure-api.net/opendata-api/v2/events"],
    next: (reply) => reply["@odata.nextLink"],
    rows: (reply) => reply.value,
    event(row, q) {
      const place = row.location || {};
      const spot = { lat: place.geo?.latitude, lng: place.geo?.longitude };
      if (!near(spot, q)) return null;
      const startTime = String(row.startDate || "").slice(11, 16);
      return {
        title: row.name, url: row.url, starts_on: row.startDate, ends_on: row.endDate, time: startTime === "00:00" ? null : startTime,
        venue: place.name, address: place.address?.streetAddress, city: place.address?.addressLocality, ...spot,
        categories: row.additionalType, price: row.isAccessibleForFree ? "Free" : null,
      };
    },
  },
  {
    id: "kulturnik", label: "Kulturnik.si", home: "https://dogodki.kulturnik.si/", wide: true,
    covers: { timezones: ["Europe/Ljubljana"] }, max_pages: 1,
    pages: () => ["https://dogodki.kulturnik.si/?format=rss"],
    rows: (_reply, body) => body.split(/<item>/).slice(1),
    event(item, q) {
      const field = (name) => plain(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`).exec(item)?.[1]?.replace(/<!\[CDATA\[|\]\]>/g, ""));
      const start = localParts(field("ical:dtstart"), q.timezone);
      const end = localParts(field("ical:dtend"), q.timezone);
      const where = (field("ical:location") || "").split(",").map((part) => part.trim()).filter(Boolean);
      return start && {
        title: field("title"), url: field("link"), starts_on: start.day, ends_on: end && daysBetween(start.day, end.day) > 1 ? end.day : null,
        time: start.time === "00:00" ? null : start.time, end_time: end && start.time !== "00:00" && end.day === start.day ? end.time : null,
        venue: where[0], city: where.length > 1 ? where.at(-1) : null, cancelled: field("ical:status") === "CANCELLED",
        categories: /kino|film/i.test(field("dc:source") || "") ? ["film"] : [],
      };
    },
  },
  {
    // A listing names its event and its place, but the public link sits in a
    // second reply. Those are remembered, so each collection adds to them.
    id: "kulturdaten-berlin", label: "kulturdaten.berlin", home: "https://kulturdaten.berlin/",
    covers: { lat: 52.52, lng: 13.4, km: 25 }, max_pages: 3, max_requests: 34,
    pages: (q) => [query(`${BERLIN_API}/events`, { page: 1, pageSize: 500, startDate: q.from, endDate: q.to })],
    next: (reply, address) => (reply.data.page * reply.data.pageSize < reply.data.totalCount ? address.replace(/page=\d+/, `page=${reply.data.page + 1}`) : null),
    rows: (reply) => reply.data.events,
    async enrich(rows, read, memory) {
      const withDetail = () => rows.map((row) => ({ ...row, detail: memory[row.attractions?.[0]?.referenceId] }));
      const sessions = new Map();
      for (const row of rows) for (const { referenceId: id } of (row.attractions || []).slice(0, 1)) sessions.set(id, (sessions.get(id) || 0) + 1);
      // What takes place once is looked up before what is open every day,
      // and what the libraries do for their neighbourhood last of all.
      const local = new Set(rows.filter((row) => /bibliothek|stadtteilzentrum/i.test(row.locations?.[0]?.referenceLabel?.de)).map((row) => row.attractions?.[0]?.referenceId));
      const wanted = [...sessions.keys()].sort((a, b) => local.has(a) - local.has(b) || sessions.get(a) - sessions.get(b));
      for (const id of wanted.filter((key) => !memory[key])) {
        const reply = await read(`${BERLIN_API}/attractions/${id}`);
        if (!reply) return { rows: withDetail(), more: true };
        const found = reply.data?.attraction || {};
        memory[id] = { url: found.website || found.externalLinks?.[0]?.url || null, tags: (found.tags || []).map((tag) => tag.split(".").pop()) };
      }
      return { rows: withDetail(), more: false };
    },
    event(row) {
      const { schedule, detail } = row;
      const timed = schedule.startTime !== schedule.endTime;
      return detail && {
        title: row.attractions[0].referenceLabel?.de, url: detail.url, starts_on: schedule.startDate, ends_on: schedule.endDate,
        time: timed ? schedule.startTime?.slice(0, 5) : null, end_time: timed ? schedule.endTime?.slice(0, 5) : null,
        venue: row.locations?.[0]?.referenceLabel?.de, city: "Berlin", categories: detail.tags,
        price: row.admission?.ticketType === "ticketType.freeOfCharge" ? "Eintritt frei" : null, cancelled: row.scheduleStatus !== "event.scheduled",
      };
    },
  },
];

// The evenings of one show at one hour are one listing, each with its own page.
function byShow(events) {
  const shows = new Map();
  for (const event of events) {
    const key = JSON.stringify([event.title, event.venue, event.time, event.cancelled, event.ends_on, event.dates]);
    const show = shows.get(key);
    if (show && !event.dates && !event.ends_on) show.evenings.set(event.starts_on, event.url);
    else shows.set(show ? Symbol(key) : key, { event, evenings: new Map([[event.starts_on, event.url]]) });
  }
  return [...shows.values()].map(({ event, evenings }) => {
    if (evenings.size < 2) return event;
    const links = Object.fromEntries([...evenings].sort(([a], [b]) => a.localeCompare(b))), dates = Object.keys(links);
    return { ...event, starts_on: dates[0], url: links[dates[0]], dates, links };
  });
}

// A thousand rows is as deep as one question goes: three days of New York. The
// next one begins at the day the last ended on.
const DEEPEST_ROW = 1_000;
const ticketmaster = (key) => ({
  id: "ticketmaster", label: "Ticketmaster", home: "https://www.ticketmaster.com/", kind: "tickets",
  covers: { lat: 0, lng: 0, km: Infinity }, max_pages: 45, max_requests: 45, max_events: 8_000, gather: byShow,
  pages: (q) => [query("https://app.ticketmaster.com/discovery/v2/events.json", {
    apikey: key, latlong: `${q.point.lat.toFixed(3)},${q.point.lng.toFixed(3)}`, radius: NEAR_KM, unit: "km", locale: "*", sort: "date,asc", size: 200,
    localStartDateTime: `${q.from}T00:00:00,${q.to}T23:59:59`,
  })],
  next(reply, address) {
    const { number, totalPages, size = 200 } = reply?.page || {};
    const url = new URL(address);
    if (!(number + 1 < totalPages)) return null;
    if ((number + 1) * size < DEEPEST_ROW) {
      url.searchParams.set("page", String(number + 1));
      return url.href;
    }
    const [from, to] = url.searchParams.get("localStartDateTime").split(",").map((stamp) => stamp.slice(0, 10));
    const last = day(reply._embedded?.events?.at(-1)?.dates?.start?.localDate);
    // One day of more than a thousand rows: on with the next.
    const begins = last && last > from ? last : addDays(from, 1);
    if (begins > to) return null;
    url.searchParams.set("localStartDateTime", `${begins}T00:00:00,${to}T23:59:59`);
    url.searchParams.delete("page");
    return url.href;
  },
  rows: (reply) => reply?._embedded?.events,
  event(row) {
    const start = row.dates?.start || {};
    const venue = row._embedded?.venues?.[0] || {};
    const kind = row.classifications?.[0] || {};
    // "To be announced" stands beside a made-up date or clock.
    return start.dateTBA || start.dateTBD ? null : {
      title: row.name, url: row.url, starts_on: start.localDate, time: start.timeTBA || start.noSpecificTime ? null : start.localTime?.slice(0, 5),
      venue: venue.name, address: venue.address?.line1, city: venue.city?.name, lat: venue.location?.latitude, lng: venue.location?.longitude,
      categories: [kind.segment?.name, kind.genre?.name].filter((name) => name && name !== "Undefined" && name !== "Miscellaneous"),
      cancelled: /cancel|postpon/i.test(row.dates?.status?.code || ""),
    };
  },
});

function feedsFor({ point, timezone, keys = {} }) {
  return [...FEEDS, ...(keys.ticketmaster ? [ticketmaster(keys.ticketmaster)] : [])].filter(({ covers }) => (covers.timezones ? covers.timezones.includes(timezone) : haversineKm(covers, point) <= covers.km));
}

/**
 * Reads one feed. status is "failed" or "blocked" only when nothing was read;
 * complete says whether every page for the dates came through, more that another
 * reading will find more.
 */
async function readFeed(feed, q, { get, signal, memory = {}, onPage = () => {} }) {
  let requests = 0;
  let failure = null;
  let answered = false;
  let more = false;
  let cut = false;
  const events = [], gathered = () => (feed.gather ? feed.gather(events) : events);
  const readBody = async (address) => {
    if (requests >= (feed.max_requests || MAX_FEED_REQUESTS)) return null;
    requests += 1;
    const ask = () => get(address, { signal, accept: "application/json, application/xml;q=0.9, */*;q=0.5" });
    let reply = await ask();
    // One line that breaks on page eleven must not cost the rest of the week.
    if (NO_ANSWER.test(reply.reason || "") && !signal?.aborted) reply = await ask();
    if (reply.status !== "ok") { failure = reply; return null; }
    answered = true;
    return reply.body;
  };
  const read = async (address) => {
    const body = await readBody(address);
    try { return body && JSON.parse(body); } catch { failure = { status: "failed", reason: "not_json" }; return null; }
  };
  for (const first of await feed.pages(q, read)) {
    let address = first;
    for (let page = 0; address && page < feed.max_pages && events.length < (feed.max_events || MAX_FEED_EVENTS); page += 1) {
      const body = await readBody(address);
      if (!body) break;
      try {
        const reply = /^\s*[[{]/.test(body) ? JSON.parse(body) : null;
        let rows = feed.rows(reply, body) || [];
        if (feed.enrich) {
          const enriched = await feed.enrich(rows, read, memory);
          rows = enriched.rows;
          more ||= enriched.more;
        }
        for (const row of rows) events.push(...[feed.event(row, q)].flat().filter(Boolean).map(rawEvent).filter(Boolean));
        address = feed.next?.(reply, address) || null;
        onPage(gathered());
      } catch {
        failure = { status: "failed", reason: "unexpected_reply" };
        break;
      }
    }
    cut ||= Boolean(address);
  }
  // Half a list is read again with the next pages, not in half a day.
  more ||= cut && events.length > 0 && NO_ANSWER.test(failure?.reason || "");
  return { status: events.length ? "ok" : answered && !failure ? "empty" : failure?.status || "empty", reason: failure?.reason || null, complete: !failure && !more && !cut, more, events: gathered() };
}

module.exports = { FEEDS, NEAR_KM, feedsFor, readFeed };

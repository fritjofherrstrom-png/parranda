"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { datedUrl, isAboutTheHouse, isEventName, readPageEvents } = require("../server/whats-on/page-events");

const PAGE = "https://venue.example/events/";
const read = (body, extra = {}) => readPageEvents({ url: PAGE, body, contentType: "text/html", language: "en", timezone: "Europe/Stockholm", today: "2026-12-25", ...extra });
const html = (body, { lang = "en", head = "" } = {}) => `<!doctype html><html lang="${lang}"><head>${head}</head><body>${body}</body></html>`;

test("a single event detail with an explicit date, time and venue is readable without calendar cards", () => {
  const body = `<main><h1>New Year Gala Dinner</h1><p>Celebrate with music.</p><p><strong>Date:</strong> 31 December 2026</p><p><strong>Time:</strong> From 6:00 - 11:00 PM</p><p><strong>Location:</strong> The Cliff Restaurant</p></main>`;
  const {events} = read(html(body), {timezone:"Asia/Bangkok"});
  assert.equal(events.length,1);
  assert.equal(events[0].title,"New Year Gala Dinner");
  assert.equal(events[0].starts_on,"2026-12-31");
  assert.equal(events[0].time,"18:00");
  assert.equal(events[0].end_time,"23:00");
  assert.equal(events[0].venue,"The Cliff Restaurant");
  for (const invalid of [
    body.replace("New Year Gala Dinner", "Long Stay Promotion"),
    body.replace("31 December 2026", "31 December"),
    body.replace("The Cliff Restaurant", "To be announced"),
    body.replace("From 6:00 - 11:00 PM", "To be confirmed"),
    body.replace("</main>", "<p>Date: 1 January 2027</p></main>"),
  ]) assert.equal(read(html(invalid), {timezone:"Asia/Bangkok"}).events.length,0);
});
const ld = value => `<script type="application/ld+json">${JSON.stringify(value)}</script>`;
const titles = result => result.events.map(event => event.title);
const card = (title, date, extra = "") => `<li class="card"><p class="date">${date}</p><h3><a href="/events/${title.toLowerCase().replace(/\W+/g, "-")}">${title}</a></h3>${extra}</li>`;

// ---- JSON-LD ------------------------------------------------------------

test("JSON-LD gives a complete event in the contract's shape", () => {
  const { events, layer } = read(html("", { head: ld({
    "@context": "https://schema.org", "@type": "MusicEvent", name: "Jazz &amp;amp; soul", url: "/events/jazz", startDate: "2027-01-15T18:30:00Z", endDate: "2027-01-15T21:00:00Z",
    location: { "@type": "Place", name: "Blue Hall", address: { streetAddress: "Main Street 1", postalCode: "111 11", addressLocality: "Town" }, geo: { latitude: "59.3", longitude: "18.1" } },
    offers: { price: "200", priceCurrency: "SEK" }, eventStatus: "https://schema.org/EventScheduled",
  }) }));
  assert.equal(layer, "json_ld");
  assert.deepEqual(events, [{
    title: "Jazz & soul", starts_on: "2027-01-15", ends_on: null, dates: null, time: "19:30", end_time: "22:00", venue: "Blue Hall", address: "Main Street 1, 111 11, Town", city: "Town",
    lat: 59.3, lng: 18.1, url: "https://venue.example/events/jazz", categories: ["Music"], price: "200 SEK", cancelled: false, year_inferred: false,
  }]);
});

test("JSON-LD is found in graphs, lists and sub-events, and past or online events are left out", () => {
  const event = (name, startDate, extra) => ({ "@type": "Event", name, startDate, ...extra });
  const result = read(html("", { head: ld({ "@graph": [
    { "@type": "ItemList", itemListElement: [{ "@type": "ListItem", item: event("In a list", "2027-01-16") }] },
    { "@type": "Festival", name: "Festival", startDate: "2027-01-20", subEvent: [event("Opening night", "2027-01-20T19:00")] },
    event("Yesterday", "2026-12-24"),
    event("On a screen", "2027-01-16", { eventAttendanceMode: "https://schema.org/OnlineEventAttendanceMode" }),
    event("Called off", "2027-01-17", { eventStatus: "https://schema.org/EventCancelled" }),
    { "@type": "NewsArticle", name: "Some news", datePublished: "2027-01-01" },
  ] }) }));
  assert.deepEqual(titles(result), ["In a list", "Called off", "Opening night"]);
  assert.equal(result.events[1].cancelled, true);
});

test("a JSON-LD schedule becomes explicit days, at most 120 days ahead", () => {
  const { events } = read(html("", { head: ld({ "@type": "Event", name: "Yoga", eventSchedule: { startDate: "2026-12-01", endDate: "2027-12-01", repeatFrequency: "P1W", byDay: "https://schema.org/Monday", startTime: "18:00", endTime: "19:00" } }) }));
  assert.equal(events[0].starts_on, "2026-12-28");
  assert.equal(events[0].dates.length, 17);
  assert.ok(events[0].dates.at(-1) <= "2027-04-24");
  assert.deepEqual([events[0].ends_on, events[0].time, events[0].end_time], [null, "18:00", "19:00"]);
});

test("placeholder clocks in data are not shown as times", () => {
  const events = (...pairs) => read(html("", { head: ld(pairs.map(([startDate, endDate], at) => ({ "@type": "Event", name: `Fair number ${at}`, startDate, endDate }))) })).events;
  const wholeDays = events(["2027-01-15T00:00:00Z", "2027-01-17T00:00:00Z"], ["2027-01-20T00:00:00Z", "2027-01-20T23:59:00Z"]);
  assert.deepEqual(wholeDays.map(event => [event.starts_on, event.ends_on, event.time]), [["2027-01-15", "2027-01-16", null], ["2027-01-20", null, null]]);
  assert.deepEqual(events(["2027-01-15T01:00:00+01:00", "2027-01-15T23:59:00+01:00"]).map(event => [event.time, event.end_time]), [[null, null]]);
});

test("a run from one day to another has no single clock", () => {
  const { events } = read(html("", { head: ld({ "@type": "ExhibitionEvent", name: "Paintings", startDate: "2026-11-01T17:00", endDate: "2027-02-01T18:00" }) }));
  assert.deepEqual([events[0].starts_on, events[0].ends_on, events[0].dates, events[0].time], ["2026-11-01", "2027-02-01", null, null]);
});

// ---- iCal ---------------------------------------------------------------

const ical = (...entries) => ["BEGIN:VCALENDAR", ...entries.flatMap(lines => ["BEGIN:VEVENT", ...lines, "END:VEVENT"]), "END:VCALENDAR"].join("\r\n");

test("iCal: folded lines, escapes, zones, all-day ends and addresses", () => {
  const { events, layer } = read(ical(
    ["SUMMARY:Wine\\, bread", "  and cheese", "DTSTART;TZID=Europe/Stockholm:20270115T193000", "DTEND;TZID=Europe/Stockholm:20270115T220000", "LOCATION:Cellar\\, Main Street 1\\, Town", "URL:https://venue.example/e/1", "CATEGORIES:Food,Wine"],
    ["SUMMARY:Winter fair", "DTSTART;VALUE=DATE:20270116", "DTEND;VALUE=DATE:20270118", "LOCATION:12 Dock Road\\, Town"],
    ["SUMMARY:From afar", "DTSTART:20270120T180000Z", "STATUS:CANCELLED", "BEGIN:VALARM", "TRIGGER:-PT15M", "DESCRIPTION:Reminder", "END:VALARM"],
  ), { contentType: "text/calendar" });
  assert.equal(layer, "ical");
  assert.deepEqual(events.map(event => [event.title, event.starts_on, event.ends_on, event.time, event.end_time, event.cancelled]), [
    ["Wine, bread and cheese", "2027-01-15", null, "19:30", "22:00", false],
    ["Winter fair", "2027-01-16", "2027-01-17", null, null, false],
    ["From afar", "2027-01-20", null, "19:00", null, true],
  ]);
  assert.deepEqual([events[0].venue, events[0].address, events[0].url, events[0].categories], ["Cellar", "Cellar, Main Street 1, Town", "https://venue.example/e/1", ["Food", "Wine"]]);
  // A house number is an address, not the name of a place.
  assert.deepEqual([events[1].venue, events[1].address], [null, "12 Dock Road, Town"]);
});

test("iCal: daily and weekly rules with UNTIL, COUNT, INTERVAL, exceptions and moved days", () => {
  const { events } = read(ical(
    ["UID:1", "SUMMARY:Choir", "DTSTART:20261202T180000", "RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20270120T235959Z", "EXDATE:20270106T180000"],
    ["UID:1", "RECURRENCE-ID:20270113T180000", "SUMMARY:Choir in the church", "DTSTART:20270114T190000"],
    ["UID:2", "SUMMARY:Morning swim", "DTSTART;VALUE=DATE:20261224", "RRULE:FREQ=DAILY;INTERVAL=2;COUNT=4"],
    ["UID:3", "SUMMARY:Always open", "DTSTART:20260101T100000", "RRULE:FREQ=DAILY"],
    ["UID:4", "SUMMARY:Long gone", "DTSTART:20250101T100000", "RRULE:FREQ=WEEKLY;COUNT=3"],
  ));
  const days = Object.fromEntries(events.map(event => [event.title, event.dates || [event.starts_on]]));
  assert.deepEqual(days.Choir, ["2026-12-30", "2027-01-20"]);
  assert.deepEqual(days["Choir in the church"], ["2027-01-14"]);
  assert.deepEqual(days["Morning swim"], ["2026-12-26", "2026-12-28", "2026-12-30"]);
  assert.equal(days["Always open"].length, 120);
  assert.equal(days["Long gone"], undefined);
});

// ---- The Events Calendar, other JSON, RSS --------------------------------

const TRIBE = "https://venue.example/wp-json/tribe/events/v1/events";

test("The Events Calendar interface is read with its next page", () => {
  const result = read(JSON.stringify({ events: [
    { title: "Tasting &#8211; reds", url: "https://venue.example/event/tasting/", start_date: "2027-01-15 18:00:00", end_date: "2027-01-15 20:00:00", cost: "R150", venue: { venue: "The Cellar", address: "Main Road 3", city: "Town" }, categories: [{ name: "Wine" }] },
    { title: "Market", url: "https://venue.example/event/market/", start_date: "2027-01-16 00:00:00", end_date: "2027-01-16 23:59:59", all_day: true, venue: [] },
  ], next_rest_url: `${TRIBE}/?page=2` }), { url: TRIBE, contentType: "application/json" });
  assert.equal(result.layer, "events_calendar");
  assert.equal(result.next, `${TRIBE}/?page=2`);
  assert.deepEqual([result.events[0].title, result.events[0].time, result.events[0].end_time, result.events[0].venue, result.events[0].price], ["Tasting – reds", "18:00", "20:00", "The Cellar", "R150"]);
  assert.deepEqual([result.events[1].time, result.events[1].venue], [null, null]);
});

test("embedded JSON: Next data, JSON scripts, data-page attributes and Nuxt lists", () => {
  const rows = [
    { title: "Hamlet", slug: "hamlet", startDate: "2027-01-15T19:00:00", endDate: "2027-01-15T22:00:00", venue: { name: "Big Stage" } },
    { title: "Amnesia", slug: "amnesia", startDate: "2027-01-16T19:00:00", endDate: "2027-01-16T21:00:00", venue: { name: "Small Stage" } },
  ];
  const escaped = JSON.stringify({ component: "Calendar", props: { events: rows } }).replace(/"/g, "&quot;");
  const nuxt = [{ events: 1 }, [2, 6], { title: 3, start_date: 4, end_date: 5 }, "Hamlet", "2027-01-15T19:00:00", "2027-01-15T22:00:00", { title: 7, start_date: 8, end_date: 9 }, "Amnesia", "2027-01-16T19:00:00", "2027-01-16T21:00:00"];
  const pages = {
    next: `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { events: rows } } })}</script>`,
    script: `<script type="application/json">${JSON.stringify({ events: rows })}</script>`,
    state: `<script>window.__STATE__ = ${JSON.stringify({ events: rows })};</script>`,
    inertia: `<div id="app" data-page="${escaped}"></div>`,
    nuxt: `<script type="application/json" id="__NUXT_DATA__">${JSON.stringify(nuxt)}</script>`,
  };
  for (const [name, body] of Object.entries(pages)) {
    const { events, layer } = read(html(body));
    assert.equal(layer, "embedded_json", name);
    assert.deepEqual(events.map(event => [event.title, event.starts_on, event.time]), [["Hamlet", "2027-01-15", "19:00"], ["Amnesia", "2027-01-16", "19:00"]], name);
  }
  // A bare slug is no address unless the page links to it.
  assert.equal(read(html(pages.next)).events[0].url, PAGE);
  assert.equal(read(html(`${pages.next}<a href="/play/hamlet">More</a>`)).events[0].url, "https://venue.example/play/hamlet");
});

test("embedded news with a title and a date are not events", () => {
  const news = [{ title: "New roof", date: "2027-01-15" }, { title: "New chef", date: "2027-01-16" }];
  assert.deepEqual(read(html(`<script type="application/json">${JSON.stringify({ articles: news })}</script>`)).events, []);
});

test("RSS counts only printed event dates, never the publication date", () => {
  const item = (title, description) => `<item><title>${title}</title><link>https://venue.example/e/${title.length}</link><pubDate>Fri, 15 Jan 2027 10:00:00 +0000</pubDate><description>${description}</description></item>`;
  const { events } = read(`<?xml version="1.0"?><rss><channel>${item("Quiz night", "Thursday 21 January 2027, 7 pm")}${item("Our new menu", "Come and taste")}</channel></rss>`, { contentType: "application/rss+xml" });
  assert.deepEqual(events.map(event => [event.title, event.starts_on, event.time]), [["Quiz night", "2027-01-21", "19:00"]]);
});

// ---- Cards --------------------------------------------------------------

test("a department store's coupons, postage and calendar squares are not something on", () => {
  assert.deepEqual(["１月 １日(金)", "イベント (銀座三越)", "ワイン購入で次回使える送料値引クーポン", "オンラインストア最新掲載商品", "1月1日 新春寄席", "イベント列車の旅", "初春大歌舞伎"].map(isEventName), [false, false, false, false, true, true, true]);
  assert.deepEqual(["https://mall.example/jp/shops/info/7720/", "https://club.example/shop/new-years-eve", "https://mall.example/shops/jazz-night"].map(isAboutTheHouse), [true, false, false]);
});

test("showtimes, support groups and term courses are not something on", () => {
  assert.deepEqual(["Closed", "VIP Bowling Lane Add On - Ripe - Not a Concert Ticket", "Closed Circuit", "Private Lives", "Showtimes →", "Now playing", "Premiär 5 mars", "AA- Rhinelander", "Corsi Bambini Monosettimanali", "Aarhus Festuge", "Premiär: Hamlet", "NaNa Live"].map(isEventName), [false, false, true, true, false, false, false, false, false, true, true, true]);
});

test("the link of a calendar square names the month the square leaves out", () => {
  const square = (month, weekday, day, title, slug) => `<div class="day"><div class="day-info"><div class="day-name">${weekday}</div><div class="day-number">${day}</div></div><div class="events"><div class="events-day"><div>${month}</div><div>${weekday}</div><div>${day}</div></div><a class="event" href="https://tickets.example/${slug}"><div class="event-title">${title}</div><div class="event-time">20:00</div></a></div></div>`;
  const days = (body, language) => read(html(body), { language }).events.map(({ title, starts_on: day, dates, year_inferred: guessed }) => [title, day, dates, guessed]);
  assert.deepEqual(days(square("juny", "Dt", 29, "Fairfly", "fairfly-20270629-2000") + square("desembre", "Dc", 30, "Sanguine", "sanguine-20261230-2045"), "ca"), [["Sanguine", "2026-12-30", null, false], ["Fairfly", "2027-06-29", null, false]]);
  // The day a page was written is over, and another day is not this one.
  assert.deepEqual(days(card("Night prayer", "29 December") + card("Winter ball", "30 December")).map(([, day]) => day), ["2026-12-29", "2026-12-30"]);
});

test("cards: date, venue, price, category and link are read from repeated siblings", () => {
  const more = (venue, price) => `<p class="venue">${venue}</p><p class="price">${price}</p><span class="category">Concert</span><a href="/tickets">Buy tickets</a>`;
  const { events, layer } = read(html(`<nav><a href="/x">15 January 2027 menu</a></nav><ul>${card("Folk evening", "Fri 15 January 2027, 7:30 pm", more("Barn", "€12"))}${card("Piano hour", "16–18 January 2027", more("Library", "Free"))}</ul>`));
  assert.equal(layer, "cards");
  assert.deepEqual(events.map(event => [event.title, event.starts_on, event.ends_on, event.time, event.venue, event.price, event.url]), [
    ["Folk evening", "2027-01-15", null, "19:30", "Barn", "€12", "https://venue.example/events/folk-evening"],
    ["Piano hour", "2027-01-16", "2027-01-18", null, "Library", "Free", "https://venue.example/events/piano-hour"],
  ]);
  assert.deepEqual(events[0].categories, ["Concert"]);
});

test("cards in other languages, with labels, sold-out badges and cancellations", () => {
  const row = (title, date, extra) => `<article><time>${date}</time><h2>${title}</h2>${extra}</article>`;
  const swedish = read(html(row("Trettondagskonsert", "ons 6 jan kl. 18", "<span class='tag'>Fullsatt</span><p>Plats: Kyrkan</p>") + row("Vinterdans", "lör 9 jan 19.00", "<p>Inställt</p><p>Plats: Parken</p>"), { lang: "sv" }), { language: "sv" }).events;
  assert.deepEqual(swedish.map(event => [event.title, event.starts_on, event.time, event.venue, event.categories.length, event.cancelled, event.year_inferred]), [
    ["Trettondagskonsert", "2027-01-06", "18:00", "Kyrkan", 0, false, true], ["Vinterdans", "2027-01-09", "19:00", "Parken", 0, true, true]]);
  const japanese = read(html(row("新春コンサート", "2027年1月15日(金) 開場18:30 開演19:00", "<p>会場:大ホール</p>") + row("狂言の会", "1月16日(土)", "<p>会場:能楽堂</p>"), { lang: "ja" }), { language: "ja", timezone: "Asia/Tokyo" }).events;
  assert.deepEqual(japanese.map(event => [event.title, event.starts_on, event.time, event.venue]), [["新春コンサート", "2027-01-15", "19:00", "大ホール"], ["狂言の会", "2027-01-16", null, "能楽堂"]]);
});

test("a date in the heading above belongs to the cards below it", () => {
  const item = title => `<li><h3><a href="/events/${title.replace(/ /g, "-")}">${title}</a></h3><p>20:00</p></li>`;
  const { events } = read(html(`<section><h2>Friday 15 January</h2><ul>${item("First band")}${item("Second band")}</ul></section><section><h2>Saturday 16 January</h2><ul>${item("Third band")}</ul></section>`));
  assert.deepEqual(events.map(event => [event.title, event.starts_on, event.time]), [["First band", "2027-01-15", "20:00"], ["Second band", "2027-01-15", "20:00"], ["Third band", "2027-01-16", "20:00"]]);
});

test("day and month in boxes of their own, with the range word outside, are one date", () => {
  const box = (title, from, to) => `<div class="teaser"><div class="date"><span>${from}</span></div> bis <div class="date"><span>${to}</span></div><h3>${title}</h3></div>`;
  const { events } = read(html(box("Eislaufen am See", "15. Jan 2027", "2. Feb 2027") + box("Winterlichter", "20. Jan 2027", "28. Feb 2027"), { lang: "de" }), { language: "de" });
  assert.deepEqual(events.map(event => [event.starts_on, event.ends_on]), [["2027-01-15", "2027-02-02"], ["2027-01-20", "2027-02-28"]]);
});

test("a month heading completes bare days", () => {
  const { events } = read(html(`<h1>Januari 2027</h1>${card("Bio", "fre 15")}${card("Dans", "lör 16")}`, { lang: "sv" }), { language: "sv" });
  assert.deepEqual(events.map(event => event.starts_on), ["2027-01-15", "2027-01-16"]);
});

test("the line above a title, page numbers and month names are no titles", () => {
  const row = (title, place, clock) => `<div class="row"><a class="head-title" href="/events/${title.replace(/ /g, "-")}"><span>KONSERT</span> <span>${place}</span> <span>${clock}</span></a><a href="/events/${title.replace(/ /g, "-")}"><h2>${title}</h2></a><p class="date">15 January 2027</p></div>`;
  const { events, next } = read(html(`<h3>January 2027</h3>${row("Blue notes", "Hall", "20:30")}${row("Red notes", "Club", "21:00")}<div><a href="/events/?strana=1" title="Go to page 1">1</a><a href="/events/?strana=2" title="Go to page 2">2</a></div>`));
  assert.deepEqual(titles({ events }).sort(), ["Blue notes", "Red notes"]);
  assert.equal(next, "https://venue.example/events/?strana=2");
});

test("all days of a card may stand in a data attribute", () => {
  const item = (title, days) => `<li><div data-date="${days}"><a href="/event/${title}"><h2>${title}</h2></a></div></li>`;
  const { events } = read(html(`<ul>${item("Shadow-theatre", "24 12 2026,26 12 2026,26 12 2026,03 01 2027,")}${item("Recital", "11 01 2027,")}</ul>`));
  assert.deepEqual(events.map(event => [event.title, event.starts_on, event.dates]), [["Shadow-theatre", "2026-12-26", ["2026-12-26", "2027-01-03"]], ["Recital", "2027-01-11", null]]);
});

test("news, opening hours, cookie banners, menus and published dates give nothing", () => {
  const post = title => `<article><h3><a href="/news/${title.replace(/ /g, "-")}">${title}</a></h3><p class="published">15 January 2027</p></article>`;
  assert.deepEqual(read(html(post("We have a new roof") + post("Thanks to all friends"))).events, []);
  const news = title => `<article><h3><a href="/news/${title.replace(/ /g, "-")}">${title}</a></h3><p>15 January 2027</p></article>`;
  assert.deepEqual(read(html(news("We have a new roof") + news("Thanks to all friends"))).events, []);
  assert.deepEqual(read(html("<table><tr><th>Monday</th><td>10–18</td></tr><tr><th>Tuesday</th><td>10–18</td></tr></table>")).events, []);
  assert.deepEqual(read(html(`<div class="cookie-banner">${card("Analytics", "15 January 2027")}${card("Marketing", "16 January 2027")}</div>`)).events, []);
});

test("links inside running text do not borrow the date of the next sentence", () => {
  const text = `<p>In the middle of winter, on 20 January, the orchestra plays at the <a href="https://a.example/dso"><strong>Contemporary Music Week</strong></a>. Right after that, on 22 January, comes the 28th edition of the <a href="https://b.example/ctm"><strong>Sound Art Festival</strong></a>, and from 29 January there is more.</p>`;
  assert.deepEqual(read(html(text)).events, []);
  const listed = title => `<p><a href="/e/${title.length}">${title}</a>, 15 January 2027. An evening with songs, stories and a long description of what will happen on stage.</p>`;
  assert.deepEqual(read(html(listed("Folk evening") + listed("Piano hour"))).events.map(event => event.starts_on), ["2027-01-15", "2027-01-15"]);
});

test("a flat list of title and date is read, but a section heading does not take the next card's date", () => {
  assert.deepEqual(read(html("<h3>Folk evening</h3><p>15 January 2027, 19:00</p><p>Songs.</p><h3>Piano hour</h3><p>16 January 2027</p><p>Keys.</p>")).events.map(event => [event.title, event.starts_on]), [["Folk evening", "2027-01-15"], ["Piano hour", "2027-01-16"]]);
  const boxed = title => `<div class="box"><h3><a href="/e/${title.length}">${title}</a></h3><p>15 January 2027</p></div>`;
  assert.deepEqual(titles(read(html(`<h3><a href="/more">Our projects</a></h3><div>${boxed("Folk evening")}${boxed("Piano hour")}</div>`))), ["Folk evening", "Piano hour"]);
});

test("a state class on <html> does not hide the page", () => {
  const body = html(`<ul>${card("Tango night", "15 January 2027")}${card("Waltz night", "16 January 2027")}</ul>`).replace("<html ", '<html class="cookies-not-set" ');
  assert.deepEqual(titles(read(body)), ["Tango night", "Waltz night"]);
});

test("an old undated list is not next year's programme", () => {
  assert.deepEqual(read(html(`<ul>${card("Summer fair", "6 June")}${card("Beach day", "7 June")}</ul>`)).events, []);
});

test("shared category links, ticket shops and section headings are not the event's page", () => {
  const item = (title, date) => `<li><a class="cat" href="/theatre">Theatre</a><h3>${title}</h3><p class="date">${date}</p><a href="https://shop.example/buy?id=${title.length}">Tickets</a></li>`;
  assert.deepEqual(read(html(`<ul>${item("Twelfth Night", "15 January 2027")}${item("Macbeth", "16 January 2027")}</ul>`)).events.map(event => event.url), [PAGE, PAGE]);
  const section = `<div><h3><a href="/fairs/">Fairs</a></h3><p>15 January 2027</p></div><div><h3><a href="/fairs/wedding-day">Wedding day</a></h3><p>16 January 2027</p></div><div><h3><a href="/fairs/boat-show">Boat show</a></h3><p>17 January 2027</p></div>`;
  assert.deepEqual(titles(read(html(section))), ["Wedding day", "Boat show"]);
});

// Lines without a class, beside a second card that makes the first one of a list.
const plainCard = (lines, lang = "en") => {
  const item = (title, own) => `<li><h3><a href="/events/${title.replace(/ /g, "-")}">${title}</a></h3>${own.map(line => (line.startsWith("<") ? line : `<p>${line}</p>`)).join("")}</li>`;
  const [event] = read(html(`<ul>${item("Big Band Night", lines)}${item("Another evening", ["2027-04-01"])}</ul>`, { lang }), { language: lang }).events.filter(({ title }) => title === "Big Band Night");
  return event ? [event.dates?.join("+") || [event.starts_on, event.ends_on].filter(Boolean).join(".."), event.time, event.cancelled] : null;
};

test("ticket releases and booking deadlines on a card are not its days", () => {
  assert.deepEqual(plainCard(["Sat 13 March 2027, 7.30pm", "On sale Fri 1 January 10am"]), ["2027-03-13", "19:30", false]);
  assert.deepEqual(plainCard(["<p>On sale <time>Fri 1 January</time></p>", "Sat 13 March 2027, 7.30pm"]), ["2027-03-13", "19:30", false]);
  assert.deepEqual(plainCard(["lör 5 juni 2027 kl 19", "Biljettsläpp 27 december kl 10"], "sv"), ["2027-06-05", "19:00", false]);
  assert.deepEqual(plainCard(["Mon 28 December, 7pm", "Book by:", "27 December"]), ["2026-12-28", "19:00", false]);
  // A badge says nothing about the date after it, and every performance in a box of its own still counts.
  assert.deepEqual(plainCard(["On sale", "Sat 13 March 2027, 7.30pm"]), ["2027-03-13", "19:30", false]);
  assert.deepEqual(plainCard(["Sat 13 March 2027", "Sun 14 March 2027"]), ["2027-03-13+2027-03-14", null, false]);
});

test("a weekly season is read from boxes of its own, an exhibition's opening hours are not", () => {
  const fridays = "2026-12-25+2027-01-01+2027-01-08";
  assert.deepEqual(plainCard(["Every Friday, 18 December - 8 January", "7pm"]), [fridays, "19:00", false]);
  assert.deepEqual(plainCard(['<p class="date">18 December - 8 January</p>', "Blue Hall", "Every Friday", "7pm"]), [fridays, "19:00", false]);
  assert.equal(plainCard(['<p class="date">18 December - 8 January</p>', "Every other Friday"]), null);
  assert.deepEqual(plainCard(["5 October - 10 January", "Tue–Sun 10–18", "Free entry on Thursdays"]), ["2026-10-05..2027-01-10", null, false]);
  assert.deepEqual(plainCard(["5 October - 10 January", "Closed Mondays"]), ["2026-10-05..2027-01-10", null, false]);
  assert.deepEqual(plainCard(["5 October - 10 January", "Blue Hall", "Guided tour every Sunday"]), ["2026-10-05..2027-01-10", null, false]);
});

test("a postponed event is off, or on its new day when that is printed", () => {
  assert.deepEqual(plainCard(["27 December 2026, 8pm", "Postponed"]), ["2026-12-27", "20:00", true]);
  assert.deepEqual(plainCard(["27 december 2026 kl 20", "Uppskjutet"], "sv"), ["2026-12-27", "20:00", true]);
  assert.deepEqual(plainCard(["27 December 2026, 8pm", "Postponed until 12 March 2027"]), ["2027-03-12", null, false]);
  assert.deepEqual(plainCard(["27 décembre 2026 20h", "Reporté au 12 mars 2027"], "fr"), ["2027-03-12", null, false]);
  assert.deepEqual(plainCard(["12 March 2027, 8pm", "Postponed from 27 December 2026"]), ["2027-03-12", "20:00", false]);
  // The Stadthalle in Vienna marks the new day of a moved concert like this.
  assert.deepEqual(plainCard(["5. März 2027, 20 Uhr", "Verschoben"], "de"), ["2027-03-05", "20:00", false]);
  const rows = ["Postponed", "Scheduled"].map((status, at) => ({ title: `Concert number ${at}`, startDate: "2026-12-27T20:00", endDate: "2026-12-27T22:00", status }));
  assert.deepEqual(read(html(`<script type="application/json">${JSON.stringify({ events: rows })}</script>`)).events.map(event => event.cancelled), [true, false]);
});

// ---- Merging ------------------------------------------------------------

test("layers are merged: data gives the clock, the card adds place and price", () => {
  const { events, layer } = read(html(`<ul>${card("Jazz night", "15 January 2027", '<p class="venue">Cellar</p><p class="price">€10</p>')}${card("Soul night", "16 January 2027")}</ul>`,
    { head: ld([{ "@type": "Event", name: "Jazz night", startDate: "2027-01-15T20:00" }, { "@type": "Event", name: "Soul night", startDate: "2027-01-16T20:00" }]) }));
  assert.equal(layer, "json_ld");
  assert.equal(events.length, 2);
  assert.deepEqual([events[0].time, events[0].venue, events[0].price, events[0].url], ["20:00", "Cellar", "€10", "https://venue.example/events/jazz-night"]);
});

test("one event listed day by day becomes one with several dates, but not across clocks or venues", () => {
  const event = (name, startDate, venue) => ({ "@type": "Event", name, startDate, location: { "@type": "Place", name: venue } });
  const { events } = read(html("", { head: ld([event("Hamlet", "2027-01-15T19:00", "Main"), event("Hamlet", "2027-01-16T19:00", "Main"), event("Hamlet", "2027-01-16T14:00", "Main"), event("Hamlet", "2027-01-17T19:00", "Annex")]) }));
  assert.deepEqual(events.map(({ starts_on, dates, time, venue }) => [starts_on, dates, time, venue]), [
    ["2027-01-15", ["2027-01-15", "2027-01-16"], "19:00", "Main"], ["2027-01-16", null, "14:00", "Main"], ["2027-01-17", null, "19:00", "Annex"]]);
});

test("a session called off takes only its own day away", () => {
  const days = result => result.events.map(event => [event.cancelled, event.dates || [event.starts_on]]);
  const evening = (day, extra = "") => card("Nötknäpparen", `${day} December 2026, 19:00`, extra);
  assert.deepEqual(days(read(html(`<ul>${evening(26)}${evening(27, "<p>Inställt</p>")}${evening(28)}${card("Folk evening", "3 January 2027")}</ul>`))), [[false, ["2026-12-26", "2026-12-28"]], [true, ["2026-12-27"]], [false, ["2027-01-03"]]]);
  const weekly = ical(["UID:1", "SUMMARY:Fredagsjazz", "DTSTART:20261225T190000", "RRULE:FREQ=WEEKLY;COUNT=3"], ["UID:1", "RECURRENCE-ID:20270101T190000", "SUMMARY:Fredagsjazz", "DTSTART:20270101T190000", "STATUS:CANCELLED"]);
  assert.deepEqual(days(read(weekly)), [[false, ["2026-12-25", "2027-01-08"]], [true, ["2027-01-01"]]]);
  const hamlet = (startDate, status) => ({ "@type": "Event", name: "Hamlet", startDate, eventStatus: `https://schema.org/Event${status}` });
  assert.deepEqual(days(read(html("", { head: ld([hamlet("2026-12-26T19:00", "Cancelled"), hamlet("2026-12-27T19:00", "Scheduled")]) }))), [[true, ["2026-12-26"]], [false, ["2026-12-27"]]]);
  // The same evening twice, once called off, is off; a matinee called off leaves the evening.
  assert.deepEqual(days(read(html("", { head: ld([hamlet("2026-12-26T19:00", "Scheduled"), hamlet("2026-12-26T19:00", "Cancelled")]) }))), [[true, ["2026-12-26"]]]);
  assert.deepEqual(days(read(html("", { head: ld([hamlet("2026-12-26T14:00", "Cancelled"), hamlet("2026-12-26T19:00", "Scheduled")]) }))), [[true, ["2026-12-26"]], [false, ["2026-12-26"]]]);
  // A card that calls off one day of a series known from the page's data.
  const series = { title: "Nötknäpparen", dates: ["2026-12-26", "2026-12-27"], startDate: "2026-12-26", endDate: "2026-12-26" };
  const both = read(html(`<script type="application/json">${JSON.stringify({ events: [{ ...series, startDate: undefined, endDate: undefined }, { ...series, title: "Another evening" }] })}</script><ul>${evening(27, "<p>Cancelled</p>")}${card("Folk evening", "3 January 2027")}</ul>`));
  assert.deepEqual(both.events.filter(event => event.title === "Nötknäpparen").map(event => [event.cancelled, event.dates || [event.starts_on]]), [[false, ["2026-12-26"]], [true, ["2026-12-27"]]]);
});

test("the same evening in several languages is listed once, in the page's language", () => {
  const event = (name, url) => ({ "@type": "Event", name, url, startDate: "2027-01-15T17:00", location: { "@type": "Place", name: "Inn" } });
  const { events } = read(html("", { lang: "sv", head: ld([event("Pub night", "/en/events/pub"), event("Pubkväll", "/sv/events/pub"), event("Kneipenabend", "/de/events/pub")]) }), { url: "https://venue.example/sv/events/", language: "sv" });
  assert.deepEqual(titles({ events }), ["Pubkväll"]);
});

// ---- Links --------------------------------------------------------------

test("a card that prints its place as heading is named by its link", () => {
  const tile = (name, venue, day) => `<article class="tile"><a href="/event/${name.toLowerCase().replace(/\W+/g, "-")}" title="${name}"><h3>${venue}</h3><p>${day} January 2027</p></a></article>`;
  const { events } = read(html(tile("Genghis and the steppe", "James Gallery", 5) + tile("Building for the city", "Modern House", 6) + tile("Alone at last", "Theatre West", 7)));
  assert.deepEqual(events.map(event => [event.title, event.venue]), [["Genghis and the steppe", "James Gallery"], ["Building for the city", "Modern House"], ["Alone at last", "Theatre West"]]);
});

test("a page that opens with hundreds of comments is read at once", () => {
  const started = process.hrtime.bigint();
  const { events } = read(`${"<!-- theme debug -->\n".repeat(900)}<html lang="en"><body><ul>${card("Jazz night", "15 January 2027")}${card("Folk night", "16 January 2027")}</ul></body></html>`);
  assert.equal(events.length, 2);
  assert.ok(Number(process.hrtime.bigint() - started) < 3e9);
});

test("a date tile without a year takes the year printed below it", () => {
  const tile = (day, year) => `<div class="card"><div class="date"><span>${day}</span> <span>May</span></div><h2><a href="/events/a-${day}-${year}">Opera live ${day} from the Met</a></h2><p class="time">${day}/05/${year} @ 17:55</p></div>`;
  assert.deepEqual(titles(read(html(tile(30, 2025) + tile(31, 2025) + tile(29, 2027)))), ["Opera live 29 from the Met"]);
});

test("a day at the end of a title and an internal id as venue are left out", () => {
  const { events } = read(html(card("King Lear – 26 December", "26 December 2026") + card("Hamlet – 27 December", "27 December 2026")));
  assert.deepEqual(events.map(event => event.title), ["King Lear", "Hamlet"]);
  const [walk] = read(html("", { head: ld({ "@type": "Event", name: "City walk", startDate: "2027-01-15", location: { name: "79b0e453-b5bf-416d-9913-85243a4aaa83" } }) })).events;
  assert.equal(walk.venue, null);
});

test("next page, calendars and feeds are found on the same site only", () => {
  const { next, calendars, feeds } = read(html(`<nav><a href="/calendar">Calendar</a><a href="/exhibitions">Exhibitions</a><a href="/about">About</a><a href="https://other.example/events">Events elsewhere</a><a href="/events/9123?eventid=4010">Tickets</a></nav><a rel="next" href="/events/page/2/">Next</a>`,
    { head: '<link rel="alternate" type="text/calendar" href="/events/?ical=1"><link rel="alternate" type="application/rss+xml" title="Events" href="/events/feed/"><link rel="https://api.w.org/" href="https://venue.example/wp-json/"><link rel="alternate" href="https://venue.example/wp-json/tribe/events/v1/">' }));
  assert.equal(next, "https://venue.example/events/page/2/");
  assert.deepEqual(calendars, ["https://venue.example/calendar", "https://venue.example/exhibitions"]);
  assert.deepEqual(feeds, [TRIBE, "https://venue.example/events/?ical=1", "https://venue.example/events/feed/"]);
});

test("a next article is not the next page of the list", () => {
  assert.equal(read(html("", { head: '<link rel="next" href="/blog/winter-walks">' })).next, null);
});

test("datedUrl uses only what the page or its interface shows", () => {
  const dated = (body, extra = {}) => datedUrl({ url: PAGE, body, from: "2027-01-15", to: "2027-01-17", ...extra });
  assert.equal(dated(html("", { head: '<link href="https://venue.example/wp-json/tribe/events/v1/">' })), `${TRIBE}?start_date=2027-01-15+00%3A00%3A00&end_date=2027-01-17+23%3A59%3A59&per_page=50`);
  assert.equal(dated(html('<form action="/events/"><input type="date" name="date_from"><input type="date" name="date_to"><input type="hidden" name="lang" value="en"><input name="q"></form>')), "https://venue.example/events/?lang=en&date_from=2027-01-15&date_to=2027-01-17");
  assert.equal(dated(html('<form><input name="day[min]" placeholder="TT.MM.JJJJ"><input name="day[max]" placeholder="TT.MM.JJJJ"></form>')), "https://venue.example/events/?day%5Bmin%5D=15.01.2027&day%5Bmax%5D=17.01.2027");
  assert.equal(dated(html('<a href="/events/?from=2026-12-25&to=2026-12-31&page=2">This week</a>')), "https://venue.example/events/?from=2027-01-15&to=2027-01-17");
  assert.equal(dated(html('<a href="/events/?y=2027&m=2">February</a>')), "https://venue.example/events/?y=2027&m=1");
  assert.equal(dated(html('<a href="/events/2027/02/">February</a>')), "https://venue.example/events/2027/01/");
  assert.equal(dated(html('<a href="/events/2026-12-26">Tomorrow</a>'), { to: "2027-01-15" }), "https://venue.example/events/2027-01-15");
  assert.equal(dated(html('<a href="/events/2026-12-26">Tomorrow</a>')), null);
  assert.equal(dated(html('<form method="post"><input type="date" name="from"><input type="date" name="to"></form>')), null);
  assert.equal(dated(html("<p>Nothing here</p>")), null);
});

test("broken or empty input gives an empty answer", () => {
  const nothing = { events: [], layer: null, next: null, calendars: [], feeds: [], elsewhere: null };
  assert.deepEqual(read(""), nothing);
  assert.deepEqual(read(null), nothing);
  assert.deepEqual(read("{broken", { contentType: "application/json" }), nothing);
  assert.deepEqual(read(html('<script type="application/ld+json">{"@type": "Event", </script>')), nothing);
  assert.deepEqual(read(`${"<form><div>".repeat(5000)}x`), nothing);
  assert.equal(datedUrl({ url: PAGE, body: `<form>${"<div>".repeat(20000)}`, from: "2027-01-15", to: "2027-01-15" }), null);
  assert.deepEqual(readPageEvents({ url: "no address", body: "", today: "2026-12-25" }), nothing);
});

test("embedded JSON: a Swedish town's page system hands its events to a function, with the dates one step down", () => {
  const event = (title, start) => ({ id: "5.1", title, description: "Text.", uri: `/evenemang/${title.toLowerCase()}`, info: { start, end: start.replace("18:", "20:"), location: { name: "Stadsparken" } } });
  const state = id => `AppRegistry.registerInitialState('${id}',${JSON.stringify({ heading: "Evenemang", hits: [event(`Revyn${id}`, "2026-12-29 18:00"), event(`Konserten${id}`, "2026-12-30 18:30")] })});`;
  const { events, layer } = read(html(`<script nonce="x">${state("a")}${state("b")}</script>`, { lang: "sv" }), { language: "sv" });
  assert.equal(layer, "embedded_json");
  assert.deepEqual(events.map(({ title, starts_on, time, end_time, venue }) => [title, starts_on, time, end_time, venue].join("|")).sort(), [
    "Konsertena|2026-12-30|18:30|20:30|Stadsparken", "Konsertenb|2026-12-30|18:30|20:30|Stadsparken", "Revyna|2026-12-29|18:00|20:00|Stadsparken", "Revynb|2026-12-29|18:00|20:00|Stadsparken"].sort());
  assert.match(events[0].url, /^https:\/\/venue\.example\/evenemang\//);
});

test("a square in a calendar is not an event, a soft hyphen no gap, an address no venue", () => {
  const month = Array.from({ length: 6 }, (_, i) => `<li><a class="day" href="/spielplan?day=${i}"><h3>${10 + i} ${["So", "Mo", "Di", "Mi", "Do", "Fr"][i]}</h3></a><p class="date">${10 + i}. Januar 2027</p></li>`).join("");
  const { events } = read(html(`<ul>${month}</ul><ul>${card("Drei\u00adgroschen\u00adoper", "15. Januar 2027", '<p class="venue">https://venue.example Kleines Haus</p>')}${card("Hamlet", "16. Januar 2027")}</ul>`, { lang: "de" }), { language: "de" });
  assert.deepEqual(events.map(event => event.title), ["Dreigroschenoper", "Hamlet"]);
  assert.equal(events[0].venue, "Kleines Haus");
});

test("embedded JSON: a page that holds one event with a name of its own is not that event", () => {
  const show = (title, day) => ({ title, first_date: `${day}T19:00:00`, last_date: `${day}T22:00:00`, venue: { name: "Lille sal" } });
  const data = { events: { title: "Forside", latest: show("Sort Sol", "2026-12-27"), all: [show("Sort Sol", "2026-12-27"), show("MICO", "2027-01-27")] } };
  const { events } = read(html(`<script type="application/json">${JSON.stringify(data)}</script>`, { lang: "da" }), { language: "da" });
  assert.deepEqual(events.map(event => `${event.title} ${event.time} ${event.venue}`), ["Sort Sol 19:00 Lille sal", "MICO 19:00 Lille sal"]);
});

test("a box shared by hundreds of equal links is read once", () => {
  const rows = Array.from({ length: 500 }, (_, i) => `<div class="event"><h3><a href="/events/${i}">Concert ${i}</a></h3><p class="date">January ${1 + i % 28}, 2027</p><p>${"text ".repeat(20)}</p><div><a href="/tomorrow">Tomorrow</a></div></div>`).join("");
  const started = performance.now(), { events } = read(html(`<div>${rows}</div>`));
  assert.equal(events.length, 500);
  assert.ok(performance.now() - started < 8000);
});

test("embedded JSON: a season, a sale or a stage around the events is not an event", () => {
  const show = (title, day) => ({ title, url: `/events/${title}`, start: `${day}T19:00`, end: `${day}T21:00` });
  const page = value => read(html(`<script type="application/json">${JSON.stringify(value)}</script>`)).events.map(event => `${event.title} ${event.starts_on}`);
  const shows = [show("Hamlet", "2026-12-29"), show("Macbeth", "2026-12-30")], both = ["Hamlet 2026-12-29", "Macbeth 2026-12-30"];
  assert.deepEqual(page({ props: { heading: "Coming events", when: { from: "2026-12-25", to: "2027-01-25" }, hits: shows } }), both);
  assert.deepEqual(page({ blocks: shows.map((next, i) => ({ title: `Stage ${i}`, details: next })) }), both);
  assert.deepEqual(page({ events: shows.map(({ title, url }) => ({ title, url, ticketSale: { start: "2026-12-01T08:00", end: "2027-02-10T18:00" } })) }), []);
});

test("events that are called a weekday are kept, and ordinary words do not cancel one", () => {
  const { events } = read(html(`<ul>${card("Friday 13", "13 January 2027")}${card("Hamlet", "14 January 2027")}${card("Macbeth", "15 January 2027")}</ul>`));
  assert.deepEqual(events.map(event => event.title), ["Friday 13", "Hamlet", "Macbeth"]);
  const czech = read(html(`<ul>${card("Zrušené kláštery na Moravě", "15. ledna 2027")}${card("Procházka", "16. ledna 2027")}</ul>`, { lang: "cs" }), { language: "cs" });
  assert.deepEqual(czech.events.map(event => event.cancelled), [false, false]);
  const venue = text => read(html(`<ul>${card("Hamlet", "14 January 2027", `<p class="venue">${text}</p>`)}${card("Macbeth", "15 January 2027")}</ul>`)).events[0].venue;
  assert.deepEqual(["Kulturhuset, https://x.example", "https://x.example,Kulturhuset", "Webb: https://x.example"].map(venue), ["Kulturhuset", "Kulturhuset", null]);
});

test("a price, a language note, a support act and a count of events are never the name", () => {
  const row = (title, note, date) => `<li class="card"><p class="date">${date}</p><div>${title}</div><a href="/events/${title.toLowerCase().replace(/\W+/g, "-")}">${note}</a></li>`;
  const list = [["Blue Night", "Fra 280 Kr."], ["Long Film", "Dansk tale, eng. tekst"], ["Loud Band", "Support: Quiet Band"], ["Old Film", "OmU"], ["Fair of Toys", "€ 12,50"], ["1917", "Version originale"]];
  const { events } = read(html(`<ul>${list.map(([title, note], at) => row(title, note, `${10 + at} January 2027`)).join("")}</ul>`));
  assert.ok(events.every(({ title }) => !/280|tale|Support|OmU|12,50|originale/.test(title)), titles({ events }).join());
  const month = read(html(`<table>${[28, 29, 30].map(day => `<tr><td class="date">2026-12-${day}</td><td><h3><a href="/events/${day}">0 events, ${day}</a></h3></td></tr>`).join("")}</table>`));
  assert.deepEqual(month.events, []);
  // Names that only look like them stay.
  const names = ["10 Euro Party", "The Original", "Danish String Quartet", "Support Your Local DJ", "99 Luftballons", "Text and Tale"];
  assert.deepEqual(titles(read(html(`<ul>${names.map((name, at) => card(name, `${10 + at} January 2027`)).join("")}</ul>`))).sort(), names.sort());
});

test("a cinema's timetable: a film is on where its column has an hour, and only there", () => {
  const heads = ["28/12", "29/12", "30/12", "31/12"], film = (name, hours) => `<div class="movie-item"><a class="movie-title" href="/film/${name.toLowerCase().replace(/\W+/g, "-")}"><span>${name}</span></a><table><thead><tr>${heads.map(day => `<th>${day}</th>`).join("")}</tr></thead><tbody>${hours.map(row => `<tr>${row.map(hour => `<td>${hour}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  const { events } = read(html(film("Yellow Letters", [["17:30", "", "", "11:30"], ["20:00", "", "", ""]]) + film("Dear Friend", [["", "19:00", "", ""]]) + film("Next Year", [["", "", "", ""]])), { language: "da" });
  assert.deepEqual(events.map(({ title, starts_on: day, dates, time, clocks }) => [title, day, dates, time, clocks]), [
    ["Yellow Letters", "2026-12-28", ["2026-12-28", "2026-12-31"], null, { "2026-12-28": { time: "17:30", end_time: null }, "2026-12-31": { time: "11:30", end_time: null } }],
    ["Dear Friend", "2026-12-29", null, "19:00", undefined],
  ]);
});

test("a film with its hours below each day has the first hour of each", () => {
  const slides = (...days) => days.map(([day, ...hours]) => `<div><time datetime="${day}">day</time>${hours.map((hour, at) => `<a href="/screening/${day}-${at}"><div>Bio ${at + 1}</div><div>${hour}</div><div>Dansk tale</div></a>`).join("")}</div>`).join("");
  const film = (name, ...days) => `<article class="film"><h2><a href="/film/${name.toLowerCase().replace(/\W+/g, "-")}">${name}</a></h2>${slides(...days)}</article>`;
  const { events } = read(html(film("Angry Birds", ["2026-12-27", "12.00", "10.00"], ["2026-12-28", "14.15"], ["2026-12-29", "10.00"]) + film("Buddy Boy", ["2026-12-27", "19.15"], ["2026-12-28", "19.15"], ["2026-12-30", "21.00"])), { language: "da" });
  assert.deepEqual(events.map(({ title, clocks }) => [title, Object.entries(clocks || {}).map(([day, { time }]) => `${day.slice(8)} ${time}`).join()]), [["Angry Birds", "27 10:00,28 14:15,29 10:00"], ["Buddy Boy", "27 19:15,28 19:15,30 21:00"]]);
});

test("fields named for a site builder's own filters are read, and a day is never a venue", () => {
  const item = (title, date, id) => `<div role="listitem"><a href="/event/${id}"></a><div fs-list-field="title">${title}</div><div fs-list-field="venue">${id === 3 ? "søndag 27. december" : "Comedy Hall"}</div><a href="/event/${id}">Køb billetter</a><div fs-list-field="date">${date}</div><div>18:00</div></div>`;
  const { events } = read(html(item("Open Mic", "januar 9, 2027", 1) + item("Dating Show", "januar 10, 2027", 2) + item("The Trap", "januar 11, 2027", 3), { lang: "da" }), { language: "da" });
  assert.deepEqual(events.map(({ title, starts_on: day, time, venue }) => [title, day, time, venue]), [["Open Mic", "2027-01-09", "18:00", "Comedy Hall"], ["Dating Show", "2027-01-10", "18:00", "Comedy Hall"], ["The Trap", "2027-01-11", "18:00", null]]);
});

test("the calendar is found behind a long note, in the site's one language, and as 'Det sker'", () => {
  const calendars = (links, url = "https://venue.example/") => read(html(links.map(([href, text]) => `<a href="${href}">${text}</a>`).join(" ")), { url }).calendars;
  assert.deepEqual(calendars([["/events", "Read about earlier and coming events at the gallery and how to get your tickets"]]), ["https://venue.example/events"]);
  assert.deepEqual(calendars([["/sv/besok/", "Besök"], ["/sv/event/", "Event"], ["/en/event/", "Event"], ["/sv/mat/", "Mat"]]), ["https://venue.example/sv/event/"]);
  assert.deepEqual(calendars([["/aktuelt", "Det sker"], ["/om", "Om"]]), ["https://venue.example/aktuelt"]);
  assert.deepEqual(calendars([["/filmprogram/", "Film"]]), ["https://venue.example/filmprogram/"]);
});

test("a photo's credit and what a subscription holds are not events", () => {
  const { events } = read(`<html lang="de"><body>
    <div class="card"><a href="/e/fuehrung"><figure><img src="a.jpg"><figcaption>© Niko Havranek</figcaption></figure></a><a href="/e/fuehrung"><h3>Guided Tour in English</h3><p>27.12.2026, 14:00 Uhr</p></a></div>
    <div class="card"><a href="/e/schimmer"><figure><img src="b.jpg"><figcaption>Foto: Alek Kawka</figcaption></figure></a><a href="/e/schimmer"><h3>Schimmer</h3><p>28.12.2026, 16:00 Uhr</p></a></div>
    <div class="card"><a href="/e/faust"><h3>La Damnation de Faust</h3><p>29.12.2026, 19:00 Uhr</p></a><button>Abo 24</button>
      <div class="offcanvas offcanvas-end" tabindex="-1"><h5>Abo 24</h5><table><tr><td>21. September 2027</td><td><a href="/e/tannhaeuser">Tannhäuser</a></td></tr></table></div></div>
  </body></html>`);
  assert.deepEqual(events.map(({ title, starts_on: day, time }) => [title, day, time]), [["Guided Tour in English", "2026-12-27", "14:00"], ["Schimmer", "2026-12-28", "16:00"], ["La Damnation de Faust", "2026-12-29", "19:00"]]);
});

test("an evening is its own name and link, not the names on its bill", () => {
  const card = (town, name, day, acts) => `<article class="card"><span class="venue-pill">${town}</span><h3>${name}</h3><time datetime="2026-12-${day}T20:00:00">${day} Dec 2026</time><p>Starts: 20:00 - 22:05</p>
    <ul aria-label="Performing acts">${acts.map((act) => `<li><a href="/acts/${act.toLowerCase().replace(/ /g, "-")}">${act}</a></li>`).join("")}</ul>
    <a href="/performance/${day}/${name.toLowerCase().replace(/ /g, "-")}/${town.toLowerCase()}">Tickets and Info</a></article>`;
  const { events } = read(`<html lang="en"><body>${card("Edinburgh", "Hogmanay Special", 27, ["Bruce Devlin", "Robin Grainger", "Stu Murphy"])}${card("Glasgow", "Improv Show", 28, ["Jo Caulfield", "Ray Bradshaw"])}${card("Edinburgh", "Best of Scottish", 29, ["Susan Morrison", "Jay Lafferty"])}</body></html>`);
  assert.deepEqual(events.map(({ title, venue, time, url }) => [title, venue, time, new URL(url).pathname]), [
    ["Hogmanay Special", "Edinburgh", "20:00", "/performance/27/hogmanay-special/edinburgh"], ["Improv Show", "Glasgow", "20:00", "/performance/28/improv-show/glasgow"], ["Best of Scottish", "Edinburgh", "20:00", "/performance/29/best-of-scottish/edinburgh"]]);
});

test("a page says which town it is in only when asked, footer included", () => {
  const body = `<html><body><h1>The Jam House</h1><p>Birmingham's home of live music</p><footer>3-5 St Pauls Square, Birmingham, B3 1QU</footer></body></html>`;
  assert.equal(read(body).elsewhere, null);
  assert.equal(read(body, { city: { lat: 55.95, lng: -3.19, names: ["Edinburgh"] } }).elsewhere, "birmingham");
});

test("a ticket link with the hour and remaining seats belongs to its play and is never another title", () => {
  const performance = (name, time, status) => `<div class="performance"><a href="/play/${name}"><h4>${name}</h4></a>
    <a href="https://tickets.example.org/buy/${name}"><p class="time">${time}h. <span class="statusdesc">${status}</span></p></a></div>`;
  const days = [28, 29].map(day => `<div class="day_cell"><div class="day_number">${day} diciembre 2026</div>
    ${performance("Alba", "17:00", "Disponible")}${performance("Bruma", "20:00", "¡Ya solo quedan " + day + " plazas!")}</div>`);
  const result = read(html(days.join(""), { lang: "es" }), { language: "es" });
  assert.deepEqual(result.events.map(e => [e.title, e.time, e.url]).sort(), [
    ["Alba", "17:00", "https://venue.example/play/Alba"], ["Bruma", "20:00", "https://venue.example/play/Bruma"],
  ]);
  assert.ok(result.events.every(e => e.dates?.length === 2));
});

test("a site whose own name ends in x.com keeps its links, so its news is told from its films", () => {
  const card = (path, name) => `<div class="card"><h3>${name}</h3><p>26 December 2026</p><a href="https://www.bigcineplex.com${path}"><img src="a.jpg"></a></div>`;
  const body = html(["/movie/blue-skies", "/movie/long-road", "/movie/hill-house"].map((path, at) => card(path, ["Blue Skies", "Long Road", "Hill House"][at])).join("")
    + ["/news/popcorn-week", "/news/new-seats", "/news/member-card"].map((path, at) => card(path, ["Popcorn week", "New seats", "Member card"][at])).join(""));
  const { events } = read(body, { url: "https://www.bigcineplex.com/now" });
  assert.deepEqual(events.map(({ title }) => title).sort(), ["Blue Skies", "Hill House", "Long Road"]);
  assert.ok(events.every(({ url }) => url.startsWith("https://www.bigcineplex.com/movie/")));
});

test("the height of a room is not a day, and rooms to hire are not evenings", () => {
  const room = (path, name, height) => `<div class="card"><a href="${path}"><h3>${name}</h3></a><p>Height (metres):</p><p>${height}</p></div>`;
  assert.deepEqual(read(html([room("/halls/north", "North Hall", "3.1"), room("/halls/south", "South Hall", "4.1"), room("/halls/east", "East Hall", "5.1")].join(""))).events, []);
  const dated = (path, name, day) => `<div class="card"><a href="${path}"><h3>${name}</h3></a><p>${day} January 2027</p></div>`;
  const { events } = read(html(dated("/rooms/opal", "Opal Theatre", 3) + dated("/rooms/lobby", "Open Air Lobby", 4) + dated("/event-spaces/wing", "Wing", 5)));
  assert.deepEqual(events.filter(({ url }) => !isAboutTheHouse(url)), []);
});

test("an age set against a name leaves it, a list's own heading is no event, and the house begins an address", () => {
  const { events } = read(html(["Quiz at Corner Bar<small>20+</small>", "Jazz on the Pier", "Upcoming Events"].map((name, at) => `<div class="card"><a href="/e/${at}"><h3>${name}</h3></a><p>${28 + at} December 2026</p></div>`).join("")));
  assert.deepEqual(events.map(({ title, categories }) => [title, categories.includes("20+")]), [["Quiz at Corner Bar", true], ["Jazz on the Pier", false]]);
  const named = (name) => read(html(`<script type="application/ld+json">${JSON.stringify({ "@type": "Event", name, startDate: "2026-12-28T20:00:00", url: "https://venue.example/e/1" })}</script>`)).events[0].title;
  assert.equal(named('Tickets for the concert "Our 90s" in Town'), '"Our 90s" in Town');
  assert.equal(named("Tickets to Ride"), "Tickets to Ride");
  const placed = (address) => read(html(`<script type="application/ld+json">${JSON.stringify({ "@type": "Event", name: "Night of Songs", startDate: "2026-12-28T20:00:00", url: "https://venue.example/e/1", location: { "@type": "Place", address } })}</script>`)).events[0].venue;
  assert.equal(placed("Lotus Arena, Phuket, Thailand"), "Lotus Arena");
  assert.equal(placed("Lotus Arena, Phuket, Таиланд"), "Lotus Arena");
  assert.equal(placed("12 High Street, York, England"), null);
  assert.equal(placed("Storgatan, Ystad, Sverige"), null);
});

test("the kind and the house may share a line, as long as the first is a kind", () => {
  const card = (at, name, line) => `<article><h2><a href="/e/${at}">${name}</a></h2><p>${line}</p><p>2026-12-${28 + at} 17:30</p></article>`;
  const { events } = read(html(card(0, "New Year Buffet", "Food &amp; drink · Hotel Nimman") + card(1, "Open Mic", "Community · Attika Studio, 63 Tha Phae Road") + card(2, "Quiet Evening", "Anna Berg · Karl Lind")));
  assert.deepEqual(events.map(({ venue, time, categories }) => [venue, time, categories]), [["Hotel Nimman", "17:30", ["Food & drink"]], ["Attika Studio, 63 Tha Phae Road", "17:30", ["Community"]], [null, "17:30", []]]);
});

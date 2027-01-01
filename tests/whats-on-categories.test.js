"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { categoryOf, isLowInterest, isUsable } = require("../server/whats-on/categories");

test("the title tells the kind of event in many languages", () => {
  const expected = {
    Weihnachtskonzert: "music", "Concert de Noël": "music", "Συναυλία": "music", "コンサート": "music",
    "Marché de Noël": "market", Flohmarkt: "market", "Julmarknad i Gamla stan": "market",
    "Exposición de fotografía": "exhibition", "北斎展": "exhibition", "Visite guidée du Vieux Lyon": "tour",
    "歌舞伎": "stage", "Art Fair": "festival", "Vinprovning": "food", Unnamed: "other",
  };
  for (const [title, category] of Object.entries(expected)) assert.equal(categoryOf({ title }), category, title);
});

test("the source's own words go before the title, and family yields to any other", () => {
  assert.equal(categoryOf({ title: "The Birds", categories: ["Theatre"] }), "stage");
  assert.equal(categoryOf({ title: "Dune: Part Three", venue: "Palads Teatret" }, "film"), "film", "a cinema by the name of a theatre");
  assert.equal(categoryOf({ title: "Match-Up, a dating show", venue: "Comedy Zoo" }, "stage"), "stage");
  assert.equal(categoryOf({ title: "Cup match" }, null), "sport");
  assert.equal(categoryOf({ title: "Peter and the Wolf", categories: ["Family", "Concerts"] }), "music");
  assert.equal(categoryOf({ title: "Peter and the Wolf", categories: ["Family"] }), "family");
});

test("a subtitled film at a cinema stays a screening when its name suggests a stage show", () => {
  const title = "The Phantom of the Opera (OmU)";
  assert.equal(categoryOf({ title }, "film"), "film");
  assert.equal(categoryOf({ title }, "stage"), "stage");
  assert.equal(categoryOf({ title, categories: ["Concerts"] }, "film"), "music");
  assert.equal(categoryOf({ title: "Jazz trio" }, "film"), "music");
});

test("the house decides only when neither words nor title do", () => {
  assert.equal(categoryOf({ title: "Passagier 23", venue: "Kriminaltheater" }), "stage");
  assert.equal(categoryOf({ title: "Next to nothing" }, "nightlife"), "nightlife");
  assert.equal(categoryOf({ title: "Jazz trio" }, "stage"), "music");
  assert.equal(categoryOf({ title: "Nordic Life", venue: "Nordiska museet", running: true }), "exhibition");
  assert.equal(categoryOf({ title: "Nordic Life", venue: "Nordiska museet" }), "other");
});

test("listings a visitor cannot use are dropped", () => {
  const event = (fields) => ({ title: "Something", categories: [], venue: null, cancelled: false, ...fields });
  for (const title of ["Kommunfullmäktige", "Conseil municipal", "Gemeinderat", "City Council meeting", "Office hours", "Webinar: tax", "ABGESAGT: Jazz", "Seance scolaire: Le Cid", "Medlemsmöte", "Job fair 2027"]) {
    assert.equal(isUsable(event({ title })), false, title);
  }
  assert.equal(isUsable(event({ cancelled: true })), false);
  assert.equal(isUsable(event({ venue: "Online" })), false);
  assert.equal(isUsable(event({ categories: ["members only"] })), false);
  assert.equal(isUsable(event({ title: "Jazz at the Village" })), true);
});

test("a merchandise sales location is not the concert itself", () => {
  assert.equal(isUsable({ title: "Winter Concert 2026 グッズ販売会場" }), false);
  assert.equal(isUsable({ title: "Winter Concert 2026" }), true);
});

test("closure notices and hotel discount campaigns are not outings", () => {
  for (const title of ["New Year Holiday Closures", "Library holiday closure", "Pimalai Summer Retreat Promotion", "Early Bird & Long Stay Promotion", "Thai Resident Promotion"]) {
    assert.equal(isUsable({ title }), false, title);
  }
  assert.equal(isUsable({ title: "Gallery Closing Party" }), true);
  assert.equal(isUsable({ title: "New Year's Eve Party" }), true);
});

test("story hours, courses and library activities count as low interest", () => {
  for (const title of ["Sagostund", "Story time", "Heure du conte", "Yoga for beginners"]) assert.equal(isLowInterest({ title }), true, title);
  assert.equal(isLowInterest({ title: "Board games", categories: ["libraries"] }), true);
  assert.equal(isLowInterest({ title: "Jazz trio", categories: ["concerts"] }), false);
});

test("a shelf that holds several kinds gives way to the title and the house", () => {
  const shelf = ["アート／音楽／劇場"];
  assert.equal(categoryOf({ title: "企画展「今年の漢字展」", categories: shelf }), "exhibition");
  assert.equal(categoryOf({ title: "ETERNAL SPIRITS", categories: shelf, venue: "京都国際マンガミュージアム", running: true }), "exhibition");
  assert.equal(categoryOf({ title: "Something", categories: ["Music & theatre"] }), "other");
  assert.equal(categoryOf({ title: "Something", categories: ["Food & drink"] }), "food");
  assert.equal(categoryOf({ title: "Something", categories: ["Music & theatre", "Concerts"] }), "music");
});

test("Thai words tell the kind, and a bar's own night for adults stands last", () => {
  const expected = { "นิทรรศการ แปรเปลี่ยน": "exhibition", "คอนเสิร์ต เล่าขานตำนานเพลง": "music", "เทศกาลโคมไฟ": "festival", "SRC Siam Real Combat Muaythai": "sport", "Saladan Night Market": "market" };
  for (const [title, category] of Object.entries(expected)) assert.equal(categoryOf({ title }), category, title);
  assert.equal(isLowInterest({ title: "Perth Cup at Corner Bar", categories: ["20+"] }), true);
  assert.equal(isLowInterest({ title: "Perth Cup at Corner Bar", categories: [] }), false);
  assert.equal(isUsable({ title: "New Year at Star Gogo", categories: ["20+"] }), false);
  assert.equal(isUsable({ title: "Go-Go Swing Live", categories: ["Music"] }), true);
  assert.equal(isUsable({ title: "Your plan for the year", address: "Online Event" }), false);
});

test("what is on goes before the name of the house it is on in", () => {
  const expected = {
    "Killer Pool at N4STY Music Lounge": "sport", "World Darts Championship at Corner Bar": "sport", "Golf Day at Crystal Bay": "sport", "Live Reggae Saturday at Trench Town": "music",
    "Thursday Beach BBQ at Koala Bar": "food", "New Year's Day Buffet at Duangtawan": "food", "Pub Crawl: Four Venues": "nightlife", "Late Night at the Jazz Club": "music", "Golfo di Napoli": "other", "Pop-up at the harbour": "other", "Indie Pop Night": "music", "Meet me @ Kulturhuset": "other",
  };
  for (const [title, category] of Object.entries(expected)) assert.equal(categoryOf({ title }), category, title);
});

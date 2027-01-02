"use strict";

/**
 * What there is at each of the towns offered in a wide area, so that a reader
 * who never heard of them can choose: "Ubud Monkey Forest, Goa Gajah" against
 * "beach, surf, nightlife".
 *
 * config/travel-sights.json holds the named places (scripts/travel-sights.js),
 * ordered by how many wikis write about them, and each town's row in
 * config/travel-towns.json what the map has much of there. A count is no
 * praise, and a town with nothing known is offered with its name alone.
 */

const { haversineKm } = require("../candidates/area-intelligence");
const { fold } = require("./place-gazetteer");

const MAX_TOLD = 4;
const MAX_SIGHTS = 3;
// A place hardly known is told only where there is little else to tell.
const KNOWN = 5;
const LITTLE = 3;
const LEAST_WORTH = 2;
// A town with sights enough to go for needs no more than one word beside them.
const FAMOUS = 10;
// What sets a town apart comes first.
const DRAWS = ["ski", "beach", "surf", "night", "dive", "spring", "wine"];
let register = null;

// Garuda Wisnu Kencana Cultural Park and the Garuda Wisnu Kencana statue in it
// are one thing to go for; Liverpool's two cathedrals are not.
function samePlace(one, other) {
  const words = fold(one.name).split(" "), others = fold(other.name).split(" ");
  let shared = 0;
  while (shared < words.length && words[shared] === others[shared]) shared++;
  if (shared === words.length && shared === others.length) return true;
  // "Carnegie Museum of" begins two museums: "of" says nothing.
  const begins = shared === Math.min(words.length, others.length) || words.slice(0, shared).filter((word) => word.length > 3).length >= 3;
  return begins && haversineKm(one, other) < 1;
}

/** For each town, in the order given: { draws, sights }, the sights by name. */
function townHighlights(towns, language) {
  register ||= require("../../config/travel-sights.json");
  const around = towns.map(() => []);
  for (const [name, lat, lng, weight, nameSv] of register.sights) {
    // A temple between two towns is told at the nearer one only.
    let nearest = -1, km = register.near_km;
    towns.forEach((town, at) => {
      if (Math.abs(town.lat - lat) * 111 > km) return;
      const distance = haversineKm(town, { lat, lng });
      if (distance <= km) [nearest, km] = [at, distance];
    });
    const worth = weight * (1 - km / register.near_km / 2);
    if (nearest >= 0 && worth >= LEAST_WORTH) around[nearest].push({ name: (language === "sv" && nameSv) || name, lat, lng, worth });
  }
  return towns.map((town, at) => {
    const found = around[at].sort((a, b) => b.worth - a.worth);
    const sights = [];
    for (const sight of found) if (!sights.some((told) => samePlace(told, sight))) sights.push(sight);
    const famous = Math.min(MAX_SIGHTS, sights.filter(({ worth }) => worth >= FAMOUS).length);
    const draws = DRAWS.filter((draw) => town.draws?.includes(draw)).slice(0, Math.min(MAX_TOLD - 1, MAX_TOLD - famous));
    const room = Math.min(MAX_SIGHTS, MAX_TOLD - draws.length);
    return { draws, sights: sights.filter(({ worth }, place) => place < room && (worth >= KNOWN || draws.length + place < LITTLE)).map(({ name }) => name) };
  });
}

module.exports = { townHighlights };

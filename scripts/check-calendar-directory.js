#!/usr/bin/env node
"use strict";

/**
 * Reads every calendar in config/calendar-directory.json with the real fetcher
 * and the real reader, and prints how many upcoming events each one gives.
 * Run by hand, since it asks live sites:
 *
 *   node scripts/check-calendar-directory.js              every place
 *   node scripts/check-calendar-directory.js Kyoto Lyon   only these places
 *
 * It changes nothing. A calendar that gives no events makes it exit with 1.
 */

const fs = require("node:fs");
const path = require("node:path");
const { coordinateTimezone } = require("../server/pulse-sources/coordinate-timezone");
const { createPageFetcher } = require("../server/whats-on/page-fetcher");
const { createPageReader } = require("../server/whats-on/page-reader");
const { localParts } = require("../server/whats-on/raw-event");

const DIRECTORY_FILE = path.join(__dirname, "..", "config", "calendar-directory.json");
// The fetcher itself asks one host for one page at a time.
const CALENDARS_AT_ONCE = 6;
const SHOWN_TITLES = 3;

const oneLine = (event) => [event.dates?.[0] || event.starts_on, event.time, event.title, event.venue].filter(Boolean).join(" | ").slice(0, 140);

async function readCalendar({ get, readPage }, place, calendar) {
  const reply = await get(calendar.url);
  if (reply.status !== "ok") return { status: reply.status, reason: reply.reason, events: [] };
  const timezone = coordinateTimezone(place.lat, place.lng);
  const today = localParts(Date.now(), timezone || "UTC").day;
  const result = await readPage({ ...reply, language: place.language || null, timezone, today });
  return { ...result, status: result.events.length ? "ok" : "empty", read_url: reply.url };
}

async function readCalendars(rows, onResult) {
  // The reader works on its own thread, so one page it cannot finish stops nothing else.
  const site = { get: createPageFetcher().get, readPage: createPageReader().readPage };
  const waiting = [...rows];
  async function work() {
    for (let row = waiting.shift(); row; row = waiting.shift()) {
      let result;
      try { result = await readCalendar(site, row.place, row.calendar); } catch (error) { result = { status: "failed", reason: error.message, events: [] }; }
      onResult(row, result);
    }
  }
  await Promise.all(Array.from({ length: CALENDARS_AT_ONCE }, work));
}

async function main(names) {
  const { places } = JSON.parse(fs.readFileSync(DIRECTORY_FILE, "utf8"));
  const unknown = names.filter((name) => !places.some((place) => place.name === name));
  if (unknown.length) throw new Error(`Not in the directory: ${unknown.join(", ")}`);
  const rows = places.filter((place) => !names.length || names.includes(place.name))
    .flatMap((place) => place.calendars.map((calendar) => ({ place, calendar })));
  let silent = 0;
  await readCalendars(rows, ({ place, calendar }, { status, reason, layer, events }) => {
    if (!events.length) silent += 1;
    console.log(`${place.name}: ${events.length} events (${calendar.events} when checked ${calendar.checked}), ${reason || layer || status}, ${calendar.url}`);
    for (const event of events.slice(0, SHOWN_TITLES)) console.log(`    ${oneLine(event)}`);
  });
  console.log(`${rows.length - silent} of ${rows.length} calendars gave events.`);
  if (silent) process.exitCode = 1;
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { readCalendars };

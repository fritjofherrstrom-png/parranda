"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { haversineKm } = require("../server/candidates/area-intelligence");
const { isRefusedHost, publicHttpsUrl } = require("../server/whats-on/page-fetcher");
const { directoryCalendars } = require("../server/whats-on/sources");
const directory = require("../config/calendar-directory.json");

const DAY = /^20\d\d-\d\d-\d\d$/;
const calendars = directory.places.flatMap((place) => place.calendars.map((calendar) => ({ place, ...calendar })));
// Two spellings of one address are one calendar.
const addressKey = (url) => url.toLowerCase().replace(/^https:\/\/(www\.)?/, "").replace(/\/$/, "");

function repeated(values) {
  return values.filter((value, index) => values.indexOf(value) !== index);
}

test("the directory has the agreed shape", () => {
  assert.deepEqual(Object.keys(directory), ["version", "places"]);
  assert.equal(directory.version, 1);
  assert.ok(directory.places.length > 0);
  for (const place of directory.places) {
    assert.deepEqual(Object.keys(place), ["name", "country", "lat", "lng", "radius_km", "language", "calendars"], place.name);
    assert.ok(place.name && place.name === place.name.trim());
    assert.match(place.country, /^[A-Z]{2}$/, place.name);
    assert.match(place.language, /^[a-z]{2}$/, place.name);
    assert.ok(place.calendars.length > 0, place.name);
    for (const calendar of place.calendars) {
      const keys = ["url", "label", "checked", "events"];
      if ("wide" in calendar) {
        assert.equal(calendar.wide, true, calendar.url);
        keys.push("wide");
      }
      if ("shows" in calendar) {
        assert.ok(["film", "music"].includes(calendar.shows), calendar.url);
        keys.push("shows");
      }
      if ("rooms" in calendar) {
        const { url, names } = calendar.rooms;
        assert.deepEqual(Object.keys(calendar.rooms), ["url", "names"]);
        assert.equal(calendar.wide, undefined, calendar.url);
        assert.equal(publicHttpsUrl(url), url);
        assert.equal(new URL(url).origin, new URL(calendar.url).origin);
        assert.ok(Array.isArray(names) && names.length > 0 && names.length <= 30, url);
        assert.ok(names.every(name => typeof name === "string" && name === name.trim() && name.length >= 3 && name.length <= 80), url);
        assert.deepEqual(repeated(names), []);
        keys.push("rooms");
      }
      assert.deepEqual(Object.keys(calendar), keys, calendar.url);
    }
  }
});

test("a place stands where it can stand, and has a radius of a town", () => {
  for (const { name, lat, lng, radius_km: radius } of directory.places) {
    assert.ok(Number.isFinite(lat) && Math.abs(lat) <= 85, name);
    assert.ok(Number.isFinite(lng) && Math.abs(lng) <= 180, name);
    assert.ok(Math.abs(lat) > 1 || Math.abs(lng) > 1, `${name} lies at 0,0`);
    assert.ok(radius >= 5 && radius <= 50, name);
  }
});

test("no place is entered twice", () => {
  assert.deepEqual(repeated(directory.places.map(({ name, country }) => `${name} ${country}`)), []);
  directory.places.forEach((place, index) => {
    for (const other of directory.places.slice(index + 1)) {
      assert.ok(haversineKm(place, other) > 5, `${place.name} and ${other.name} are the same spot`);
    }
  });
});

test("every calendar is a public https address, entered once", () => {
  for (const { url } of calendars) assert.equal(publicHttpsUrl(url), url);
  assert.deepEqual(repeated(calendars.map(({ url }) => addressKey(url))), []);
});

test("no calendar lies on a host whose terms refuse collection", () => {
  assert.deepEqual(calendars.filter(({ url }) => isRefusedHost(url)).map(({ url }) => url), []);
});

test("every calendar has a name, and gave events the day it was checked", () => {
  for (const { url, label, checked, events } of calendars) {
    assert.ok(label && label === label.trim() && label.length <= 60, url);
    assert.match(checked, DAY, url);
    assert.equal(new Date(`${checked}T00:00:00Z`).toISOString().slice(0, 10), checked, url);
    assert.ok(Number.isInteger(events) && events > 0, url);
  }
});

test("a day in the middle of a place finds that place's own calendars", () => {
  for (const place of directory.places) {
    const found = directoryCalendars(directory, place).map(({ url }) => url);
    assert.deepEqual(found.slice(0, place.calendars.length), place.calendars.map(({ url }) => url), place.name);
  }
});

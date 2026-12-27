"use strict";

// The shape every source is brought to before events are stored and merged.

const { parseFragment } = require("parse5");

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_SESSIONS = 120;

function textContent(node) {
  return node.nodeName === "#text" ? node.value : (node.childNodes || []).map(textContent).join(" ");
}

// Plain text on one line, with tags removed and entities read.
function plain(value, max = 300) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  let text = String(value);
  if (/[<&]/.test(text)) text = textContent(parseFragment(text));
  text = text.replace(/\s+/g, " ").trim();
  return text ? text.slice(0, max) : null;
}

function day(value) {
  const text = String(value ?? "").slice(0, 10);
  return DAY.test(text) && !Number.isNaN(Date.parse(`${text}T00:00:00Z`)) ? text : null;
}

function addDays(date, count) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + count);
  return value.toISOString().slice(0, 10);
}

function daysBetween(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

// Only text that is nothing but one clock time ("21h", "20.30 h", "21:00") is
// a time. "Friday 21 h, Sunday 17 h" is not one time and stays empty.
function clock(value) {
  const match = /^(\d{1,2})(?:\s*[:.h]\s*(\d{2}))?(?::\d{2})?\s*(?:h|uhr|horas?|heures?)?\.?$/i.exec(String(value ?? "").trim());
  if (!match || (!match[2] && !/\D/.test(String(value).trim()))) return null;
  const text = `${match[1].padStart(2, "0")}:${match[2] || "00"}`;
  return CLOCK.test(text) ? text : null;
}

// Local day and clock of an instant.
function localParts(instant, timezone) {
  const date = new Date(instant);
  if (Number.isNaN(date.getTime()) || !timezone) return null;
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  }).formatToParts(date).map((part) => [part.type, part.value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

function publicUrl(value, base) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  try {
    const url = new URL(/^www\./i.test(text) ? `https://${text}` : text, base);
    // A mail address hidden by the site's host looks like a page and is none.
    const page = ["http:", "https:"].includes(url.protocol) && url.hostname.includes(".") && !url.username && !url.pathname.startsWith("/cdn-cgi/");
    return page ? url.href.slice(0, 1000) : null;
  } catch {
    return null;
  }
}

function point(lat, lng) {
  const valid = lat !== null && lat !== "" && lng !== null && lng !== "" &&
    Number.isFinite(Number(lat)) && Number.isFinite(Number(lng)) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  // 0,0 is a blank field, not a place in the Atlantic.
  return valid && (Number(lat) !== 0 || Number(lng) !== 0) ? { lat: Number(lat), lng: Number(lng) } : { lat: null, lng: null };
}

/**
 * A RawEvent, or null when it lacks a title, a day or a link. Whatever else the
 * source did not say stays null.
 */
function rawEvent(row) {
  const title = plain(row.title);
  const url = publicUrl(row.url);
  const dates = row.dates ? [...new Set(row.dates.map(day).filter(Boolean))].sort().slice(0, MAX_SESSIONS) : [];
  const startsOn = dates[0] || day(row.starts_on);
  if (!title || !url || !startsOn) return null;
  const endsOn = day(row.ends_on);
  // The hour of each day, where the days of one event differ.
  const clocks = Object.entries(dates.length > 1 && row.clocks || {}).filter(([date, clock]) => dates.includes(date) && CLOCK.test(clock?.time || ""))
    .map(([date, { time, end_time: end }]) => [date, { time, end_time: CLOCK.test(end || "") ? end : null }]);
  return {
    title,
    starts_on: startsOn,
    ends_on: dates.length < 2 && endsOn > startsOn ? endsOn : null,
    dates: dates.length > 1 ? dates : null,
    time: CLOCK.test(row.time || "") ? row.time : null,
    end_time: CLOCK.test(row.end_time || "") ? row.end_time : null,
    ...(clocks.length ? { clocks: Object.fromEntries(clocks) } : {}),
    venue: plain(row.venue, 160),
    address: plain(row.address, 200),
    city: plain(row.city, 80),
    ...point(row.lat ?? null, row.lng ?? null),
    url,
    categories: (row.categories || []).map((word) => plain(word, 60)).filter(Boolean).slice(0, 8),
    price: plain(row.price, 60),
    cancelled: row.cancelled === true,
    year_inferred: row.year_inferred === true,
  };
}

module.exports = { CLOCK, DAY, addDays, clock, day, daysBetween, localParts, plain, publicUrl, rawEvent };

/**
 * Day paper is white (owner, 15 Dec 2026: the warm #E8E2D7 ground read as dull
 * beige). The map's day ground is a light neutral one step under the page, so
 * the map still reads as its own area, and its streets are the page's white.
 * Night is untouched.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { BASEMAP_PALETTES } from "../src/lib/route-map-style.mjs";

const tokens = await readFile(new URL("../src/styles/tokens.css", import.meta.url), "utf8");
const shell = await readFile(new URL("../src/layouts/Shell.astro", import.meta.url), "utf8");

function block(selector) {
  const start = tokens.indexOf(`${selector} {`);
  assert.ok(start >= 0, selector);
  return tokens.slice(start, tokens.indexOf("\n}", start));
}
const value = (css, name) => css.match(new RegExp(`${name}:\\s*([^;]+);`))?.[1].trim();
const luminance = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

test("the day theme's paper and raised surface are white, and the browser chrome matches", () => {
  const day = block(":root");
  assert.equal(value(day, "--p-color-paper"), "255 255 255");
  assert.equal(value(day, "--p-color-surface"), "255 255 255");
  // White on white: a card keeps its edge with a faint outline in its shadow
  // (a spread, not an inset: by day a raised surface is a plain shadow).
  assert.match(value(day, "--p-shadow-card"), /^0 0 0 1px rgb\(0 0 0 \/ 0\.0\d\)/);
  assert.match(shell, /<meta name="theme-color" content="#FFFFFF" media="\(prefers-color-scheme: light\)" \/>/);
});

test("night keeps its own paper and surface", () => {
  const night = block(':root[data-theme="night"]');
  assert.equal(value(night, "--p-color-paper"), "17 16 18");
  assert.equal(value(night, "--p-color-surface"), "28 27 31");
  assert.equal(BASEMAP_PALETTES.night.paper, "#111012");
});

test("the day map is a light neutral ground under white streets", () => {
  const day = BASEMAP_PALETTES.day;
  const ground = luminance(day.paper);
  assert.ok(ground < 1 && ground > 0.8, `the map ground ${day.paper} is a step under the white page`);
  assert.equal(day.halo, day.paper, "labels are haloed in the map's own ground");
  for (const road of ["minor", "major"]) assert.equal(day[road], "#FFFFFF", `${road} streets are the page's white`);
  assert.ok(luminance(day.path) > ground, "paths are lighter than the ground they cross");
  for (const area of ["building", "park", "wood", "water"]) {
    assert.ok(luminance(day[area]) < ground, `${area} sits darker than the ground, so it reads as an area`);
  }
});

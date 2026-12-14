"use strict";

/**
 * The day view's "Fix the type" choices (frontend/src/lib/owner-corrections.mjs)
 * are the corrections log's own: every choice is a plain OpenStreetMap row the
 * server accepts and maps to the same kind, and every kind the server can
 * re-type a place to is offered once.
 */

const assert = require("node:assert/strict");
const test = require("node:test");
const { pathToFileURL } = require("node:url");
const path = require("node:path");

const { typeForOsmTag } = require("../server/planner/owner-corrections");
const { OSM_TAG_MAP } = require("../server/place-candidates/open-data-loader");

const loadChoices = () => import(pathToFileURL(path.join(__dirname, "../frontend/src/lib/owner-corrections.mjs")).href);

test("every type choice is a row the corrections log accepts, for the kind it names", async () => {
  const { OWNER_TYPE_CHOICES } = await loadChoices();
  for (const choice of OWNER_TYPE_CHOICES) {
    const mapped = typeForOsmTag(choice.osm);
    assert.ok(mapped, `${choice.osm} is a plain row of the loader's table`);
    assert.equal(mapped.type, choice.type, `${choice.osm} maps to ${choice.type}`);
  }
});

test("every kind a correction can give a place is offered, once", async () => {
  const { OWNER_TYPE_CHOICES } = await loadChoices();
  const offered = OWNER_TYPE_CHOICES.map((choice) => choice.type);
  assert.equal(new Set(offered).size, offered.length, "no kind twice");
  const kinds = new Set(OSM_TAG_MAP.filter((row) => !row.and).map((row) => row.type));
  assert.deepEqual([...kinds].sort(), [...offered].sort());
});

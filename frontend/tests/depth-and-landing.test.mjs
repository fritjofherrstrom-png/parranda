/**
 * Two details from the motion and polish audit, read from source.
 *
 * Depth at night: a shadow is darkness, and darkness on the near-black night
 * ground cannot be seen, so the raised surfaces (cards, popovers, the Live
 * sheet) also catch light at night: an ink highlight on the top edge and a
 * faint ink hairline, inset, so nothing moves. By day they keep their plain
 * shadows.
 *
 * Pins land: a new route's pins come down onto the map in the route's
 * order. Movement waits for reduced-motion no-preference; the fade is for
 * everyone; it plays once.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import postcss from "postcss";

const tokens = readFileSync(new URL("../src/styles/tokens.css", import.meta.url), "utf8");
const styles = readFileSync(new URL("../src/styles/tailwind.css", import.meta.url), "utf8");
const routeMap = readFileSync(new URL("../src/components/planner/RouteMap.tsx", import.meta.url), "utf8");

function declarations(css, selector, media = null) {
  const found = {};
  postcss.parse(css).walkRules((rule) => {
    if (rule.selector !== selector) return;
    const parent = rule.parent?.type === "atrule" ? rule.parent.params : null;
    if (parent !== media) return;
    rule.walkDecls((decl) => { found[decl.prop] = decl.value; });
  });
  return found;
}

const RAISED = ["--p-shadow-card", "--p-shadow-pop", "--p-shadow-sheet"];
const highlight = /^inset 0 1px 0 rgb\(var\(--p-color-ink\) \/ 0\.\d+\)/;

test("at night a raised surface catches light on its top edge; by day it keeps its shadow", () => {
  const day = declarations(tokens, ":root");
  const night = declarations(tokens, ':root[data-theme="night"]');
  const system = declarations(tokens, ":root:not([data-theme])", "(prefers-color-scheme: dark)");
  for (const token of RAISED) {
    assert.ok(day[token], `${token} has a day value`);
    assert.doesNotMatch(day[token], /inset/, `${token} by day is a plain shadow`);
    assert.match(night[token] || "", highlight, `${token} at night opens with an ink highlight on its top edge`);
    assert.equal(system[token], night[token], `${token}: the system's dark mode is the night theme`);
    // The hairline and highlight are ink, so they follow the theme's ink;
    // the darkness under the surface stays black, only deeper than by day.
    assert.doesNotMatch(night[token], /rgb\(255 255 255/);
  }
  // Card and popover also hold their outline with a faint ink hairline.
  for (const token of ["--p-shadow-card", "--p-shadow-pop"]) {
    assert.match(night[token], /inset 0 0 0 1px rgb\(var\(--p-color-ink\) \/ 0\.0\d\)/, token);
  }
});

test("a landing pin falls only without reduced motion, fades for everyone, and plays once", () => {
  assert.match(tokens, /--p-ease-land: cubic-bezier\(0\.34, 1\.56, 0\.64, 1\);/);
  const base = declarations(styles, ".route-map-pin-land");
  assert.match(base.animation, /^parranda-pin-fade 180ms var\(--p-ease-out\) var\(--p-pin-delay, 0ms\) backwards$/, "everyone gets the fade alone");
  const moving = declarations(styles, ".route-map-pin-land", "(prefers-reduced-motion: no-preference)");
  assert.match(moving.animation, /parranda-pin-fade 180ms var\(--p-ease-out\) var\(--p-pin-delay, 0ms\) backwards,\s*parranda-pin-drop 360ms var\(--p-ease-land\) var\(--p-pin-delay, 0ms\) backwards/);
  assert.doesNotMatch(`${base.animation} ${moving.animation}`, /infinite/);
  const fade = styles.match(/@keyframes parranda-pin-fade \{[^@]*?\n\}/)?.[0] || "";
  assert.match(fade, /opacity: 0/);
  assert.doesNotMatch(fade, /translate|transform/, "the fade never moves");
  const drop = styles.match(/@keyframes parranda-pin-drop \{[^@]*?\n\}/)?.[0] || "";
  // The individual translate property: it adds to the disc's centring
  // transform instead of replacing it.
  assert.match(drop, /translate: 0 -14px/);
  assert.doesNotMatch(drop, /transform:/);
});

test("only pins new to the map land, and they land in the route's order", () => {
  // Pins already standing hold still: a redraw of the same day never replays.
  assert.match(routeMap, /if \(!drawnPinsRef\.current\.has\(pinKey\(badge\)\)\) delays\.set\(i, landingDelay\(delays\.size\)\);/);
  assert.match(routeMap, /drawnPinsRef\.current = new Set\(badgesRef\.current\.map\(pinKey\)\);/);
  // The beats shorten and stay under a quarter second.
  const beat = new Function("order", `return ${routeMap.match(/function landingDelay\(order: number\): number \{\s*return ([^;]+);/)[1]};`);
  const beats = [0, 1, 2, 3, 4, 5, 10, 30].map((order) => beat(order));
  assert.deepEqual(beats.slice(0, 4), [0, 43, 79, 108]);
  for (let i = 2; i < 6; i += 1) assert.ok(beats[i] - beats[i - 1] < beats[i - 1] - beats[i - 2] + 1, "each beat is no longer than the one before");
  assert.ok(beats.every((value) => value < 240));
  // The class leaves once the pin has landed, or once its landing is cut short.
  assert.match(routeMap, /disc\.classList\.remove\("route-map-pin-land"\);/);
  assert.match(routeMap, /disc\.addEventListener\("animationend", done\);/);
  assert.match(routeMap, /disc\.addEventListener\("animationcancel", done\);/);
  // A landing that never started sends no event: a timer ends it, a little
  // after the drop (its length the stylesheet's) would have ended.
  assert.match(routeMap, /timer = window\.setTimeout\(done, delay \+ LANDING_MS \+ 120\);/);
  const landingMs = Number(routeMap.match(/const LANDING_MS = (\d+);/)?.[1]);
  assert.match(styles, new RegExp(`parranda-pin-drop ${landingMs}ms`));
  // A hidden map lands no new group pin: it would only drop when shown again.
  assert.match(routeMap, /performance\.now\(\) < landing\.until && map\.getContainer\(\)\.getClientRects\(\)\.length > 0/);
});

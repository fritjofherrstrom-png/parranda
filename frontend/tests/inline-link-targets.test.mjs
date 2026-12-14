/**
 * A link inside a sentence keeps a 44px target without making its line 44px
 * tall. `inline-flex min-h-11` on an in-sentence link turned a 13px line of
 * meta ("Saved day · … — rebuild for fresh events") into a 44px box, with
 * ~37px of blank above and below it in the day header. inlineLinkTarget reaches
 * the same height with an invisible ::before and leaves the line alone.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { componentSource, plannerSurfaceSource } from "./helpers/planner-source.mjs";

test("in-sentence links reach 44px through inlineLinkTarget, not a 44px box", () => {
  const surface = plannerSurfaceSource();
  assert.doesNotMatch(surface, /inline-flex min-h-11 items-center font-semibold underline/,
    "an underlined in-sentence link never becomes a 44px inline-flex box");
  const header = componentSource("planner/DayHeader.tsx");
  const savedLine = header.slice(header.indexOf('t("Sparad dag", "Saved day")'), header.indexOf('t("Välj startpunkt och datum"'));
  assert.match(savedLine, /\$\{inlineLinkTarget\} font-semibold underline/, "the saved day's rebuild action is an inline target");
  assert.doesNotMatch(savedLine, /min-h-11/);
});

test("the open stop's source summary meets the edit row instead of adding a second gap", () => {
  const stopLine = componentSource("planner/StopLine.tsx");
  assert.match(stopLine, /<details className="group\/about -mt-4">/,
    "the summary's 44px target meets the edit words' targets edge to edge");
});

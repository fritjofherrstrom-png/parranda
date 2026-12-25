import assert from "node:assert/strict";
import test from "node:test";
import { rowTeaser } from "../src/lib/place-media.mjs";

const line = (lang, text, kind) => rowTeaser({ lang, text }, null, lang, kind)?.text;

test("the row says what the place is, not its names over again", () => {
  assert.equal(line("en", "Example Castle (例城, Rei-jō) is a flatland castle in Exampletown. It has two rings."), "a flatland castle in Exampletown");
  assert.equal(line("sv", "Exempelslottet (例城, Rei-jō?), Exempelborgen eller Exempelpalatset är ett befäst slott i Exempelstad, som byggdes 1603. Slottet har två ringar."),
    "ett befäst slott i Exempelstad");
  assert.equal(line("en", "Tower (塔), now renamed New Tower, is an observation tower. It is tall."), "an observation tower");
});

test("a verb in a bracket or in a relative clause is not the place's own", () => {
  assert.equal(line("sv", "Museet, som är en del av Statens museer, ligger vid torget i Exempelstad. Det öppnade 1954."),
    "Museet, som är en del av Statens museer, ligger vid torget…");
  assert.equal(line("en", "Old Hall (it was a school once) stands beside the river in Exampletown. It is open."),
    "Old Hall (it was a school once) stands beside the river…");
});

test("a short word before a full stop does not end the sentence", () => {
  assert.equal(line("en", "St. Example's Cathedral, the Church of St. Example, is an Anglican cathedral. It is large."), "an Anglican cathedral");
});

test("a sentence of another shape stands as it is, without its full stop", () => {
  assert.equal(line("en", "Designed in 1910, the building has three floors."), "Designed in 1910, the building has three floors");
});

test("what a place no longer is keeps its verb", () => {
  assert.equal(line("sv", "Exempelkyrkan var en kyrka i Exempelstad, som revs 1912. Den låg vid torget."), "var en kyrka i Exempelstad");
  assert.equal(line("en", "Example Hall was a theatre in Exampletown. It closed in 1912."), "was a theatre in Exampletown");
});

test("a long line is cut between words and never ends on a loose one", () => {
  const text = "Lunden är en minneslund i parken uppförd till minne av de många som arbetade i staden. Den är öppen.";
  const cut = line("sv", text);
  assert.equal(line("en", "Example Bridge is a stone bridge that carries the road to the old mill and to the harbour. It is old."),
    "a stone bridge that carries the road to the old mill…");
  assert.equal(cut, "en minneslund i parken uppförd till minne av de många…");
  assert.deepEqual(rowTeaser({ lang: "sv", text }, { lang: "sv", text: "minneslund i Exempelstad" }, "sv"),
    { lang: "sv", text: "minneslund i Exempelstad" }, "a whole short description wins over a cut sentence");
});

test("another language gives no line, and neither does the kind said twice", () => {
  assert.equal(rowTeaser({ lang: "en", text: "X is a museum." }, null, "sv"), null);
  assert.equal(rowTeaser(null, { lang: "sv", text: "museum" }, "sv", "Museum"), null);
  assert.deepEqual(rowTeaser({ lang: "en", text: "X is a museum." }, { lang: "sv", text: "konstmuseum i Exempelstad" }, "sv", "Museum"),
    { lang: "sv", text: "konstmuseum i Exempelstad" });
  assert.equal(rowTeaser(null, null, "sv"), null);
});

import assert from "node:assert/strict";
import test from "node:test";
import { rowTeaser, WIDE_ROW_LINE_CHARS } from "../src/lib/place-media.mjs";
import { localScriptLang } from "../src/lib/local-script.mjs";

const line = (lang, text, kind, short, max) => rowTeaser({ lang, text }, short ? { lang, text: short } : null, lang, kind, max)?.text;

test("the row says what the place is, not its names over again", () => {
  assert.equal(line("en", "Example Castle (例城, Rei-jō) is a flatland castle in Exampletown. It has two rings."), "A flatland castle in Exampletown");
  assert.equal(line("sv", "Exempelslottet (例城, Rei-jō?), Exempelborgen eller Exempelpalatset är ett befäst slott i Exempelstad, som byggdes 1603. Slottet har två ringar."),
    "Ett befäst slott i Exempelstad, som byggdes 1603", "a clause that fits is not left out");
  assert.equal(line("en", "Tower (塔), now renamed New Tower, is an observation tower. It is tall."), "An observation tower");
  assert.equal(line("sv", "Exempelteatern, Kungliga Exempelteatern, är Sveriges nationalscen för talteater."), "Sveriges nationalscen för talteater");
  assert.equal(line("en", "The Example Hotel is London's oldest hotel. It is large."), "London's oldest hotel");
});

test("a verb in a bracket or in a clause on the way is not the place's own", () => {
  assert.equal(line("sv", "Museet, som är en del av Statens museer, ligger vid torget i Exempelstad. Det öppnade 1954."),
    "Museet, som är en del av Statens museer, ligger vid torget…");
  assert.equal(line("en", "Old Hall (it was a school once) stands beside the river in Exampletown. It is open."),
    "Old Hall (it was a school once) stands beside the river…");
  assert.equal(line("sv", "Kulturen, vars grundare var en student från Lund, är ett friluftsmuseum i Lund."), "Ett friluftsmuseum i Lund");
  assert.equal(line("en", "The bridge, whose architect was a Dane, is a landmark in Lund."), "A landmark in Lund");
});

test("only a real full stop ends the sentence", () => {
  assert.equal(line("en", "St. Example's Cathedral, the Church of St. Example, is an Anglican cathedral. It is large."), "An Anglican cathedral");
  assert.equal(line("sv", "Exempelhuset är ett museum grundat av prof. Carl Berg i Lund."), "Ett museum grundat av prof. Carl Berg i Lund");
  assert.equal(line("sv", "Lilla torg är ett torg. Det ligger i centrala staden och är från 1592."), "Ett torg");
  assert.equal(line("sv", 'Parken är en park kallad "Kungsan". Den är välbesökt.'), 'En park kallad "Kungsan"');
  assert.equal(line("sv", "Tornet är ett torn på 40 m. Den som går upp ser havet."), "Ett torn på 40 m");
});

test("a sentence of another shape stands as it is, or gives way to a short description", () => {
  assert.equal(line("en", "Designed in 1910, the building has three floors."), "Designed in 1910, the building has three floors");
  assert.equal(line("sv", "Fotohuset ligger i Stora huset vid kajen.", "Museum", "center för samtida fotografi"), "Center för samtida fotografi");
});

test("what a place no longer is keeps its verb and its end", () => {
  assert.equal(line("sv", "Exempelkyrkan var en kyrka i Exempelstad, som revs 1912. Den låg vid torget."), "Var en kyrka i Exempelstad, som revs 1912");
  assert.equal(line("en", "Example Hall was a theatre in Exampletown. It closed in 1912."), "Was a theatre in Exampletown");
  assert.equal(line("en", "The Examples were a group of houses in Exampletown. All are gone."), "Were a group of houses in Exampletown");
  assert.equal(line("en", "Example Museum is a museum in Lund, which closed permanently in 2019."), "A museum in Lund, which closed permanently in 2019");
  assert.match(line("en", "The Globe was a theatre in London associated with William Example and his company of players.", "Theatre", "theatre in London"),
    /^Was a theatre in London associated with William Example.*…$/, "a description without a tense never brings it back");
});

test("a long line is cut between words and never ends on a loose one", () => {
  const text = "Lunden är en minneslund i parken uppförd till minne av de många som arbetade i staden. Den är öppen.";
  assert.equal(line("sv", text), "En minneslund i parken uppförd till minne av de många…");
  assert.equal(line("sv", text, "", "", WIDE_ROW_LINE_CHARS), "En minneslund i parken uppförd till minne av de många som arbetade i staden", "whole where there is room");
  assert.equal(line("en", "Example Bridge is a stone bridge that carries the road to the old mill and to the harbour. It is old."),
    "A stone bridge that carries the road to the old mill…");
  assert.equal(line("sv", text, "", "minneslund i Exempelstad"), "Minneslund i Exempelstad", "a whole short description wins over a cut sentence");
  const long = "Huset är ett svenskt statligt arkeologiskt kulturhistoriskt museum med samlingar från hela Medelhavet.";
  assert.match(line("sv", long, "Museum", "museum i Exempelstad"), /^Ett svenskt statligt arkeologiskt/, "unless it only adds a town to the kind");
  assert.match(line("sv", long, "Museum", "museum"), /^Ett svenskt statligt arkeologiskt/, "or says nothing but the kind");
});

test("another language gives no line, and neither does the kind said twice", () => {
  assert.equal(rowTeaser({ lang: "en", text: "X is a museum." }, null, "sv"), null);
  assert.equal(rowTeaser(null, { lang: "sv", text: "museum" }, "sv", "Museum"), null);
  assert.deepEqual(rowTeaser({ lang: "en", text: "X is a museum." }, { lang: "sv", text: "konstmuseum i Exempelstad" }, "sv", "Museum"),
    { lang: "sv", text: "Konstmuseum i Exempelstad" });
  assert.equal(rowTeaser(null, null, "sv"), null);
});

test("a local name says its language only when its script does", () => {
  assert.deepEqual(["とんかつ和幸", "경복궁", "Λευκός Πύργος", "วัดโพธิ์", "清水寺", "Эрмитаж", ""].map(localScriptLang),
    ["ja", "ko", "el", "th", "", "", ""]);
});

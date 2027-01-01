"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { dateContext, findClocks, fold, isOnlyMonth, readDateText, readStamp, withoutSaleDays } = require("../server/whats-on/event-dates");

const TODAY = "2026-12-25";

function read(language, text, extra = {}) {
  return readDateText(text, { ...dateContext({ language, pageLanguage: language, timezone: null, today: TODAY, text }), ...extra });
}

// "2027-01-15..2027-02-02 19:30-21:00", several days joined by "+", "~" for a year that was not printed.
function short(value) {
  if (!value) return null;
  const days = value.dates ? value.dates.join("+") : value.starts_on + (value.ends_on ? `..${value.ends_on}` : "");
  const clock = value.time ? ` ${value.time}${value.end_time ? `-${value.end_time}` : ""}` : "";
  return `${value.year_inferred ? "~" : ""}${days}${clock}`;
}

function check(rows) {
  for (const [language, text, expected] of rows) assert.equal(short(read(language, text)), expected, `${language}: ${text}`);
}

test("dates in the Nordic languages", () => check([
  ["sv", "fre 15 jan", "~2027-01-15"],
  ["sv", "Lördag 16 januari 2027 kl. 19", "2027-01-16 19:00"],
  ["sv", "lördag 16 januari kl 15:00 söndag 17 januari kl 15:00", "~2027-01-16+2027-01-17 15:00"],
  ["da", "fredag den 15. januar kl. 19.30", "~2027-01-15 19:30"],
  ["no", "15. januar – 2. februar", "~2027-01-15..2027-02-02"],
  ["fi", "pe 15.1. klo 19", "~2027-01-15 19:00"],
  ["fi", "15.1.2027 klo 18.30-20", "2027-01-15 18:30-20:00"],
  ["fi", "perjantaina 15. tammikuuta 2027", "2027-01-15"],
]));

test("dates in German and Dutch", () => check([
  ["de", "15.01.2027", "2027-01-15"],
  ["de", "Fr, 15.01.27 | 19.30 Uhr", "2027-01-15 19:30"],
  ["de", "Fr. 15. Januar, ab 20 Uhr", "~2027-01-15 20:00"],
  ["de", "Fr 15. - So 17. Jan 2027", "2027-01-15..2027-01-17"],
  ["de", "15.–17.01.2027", "2027-01-15..2027-01-17"],
  ["de", "15./16. Januar", "~2027-01-15+2027-01-16"],
  ["nl", "vr 15 jan t/m zo 17 jan 20.00 uur", "~2027-01-15..2027-01-17 20:00"],
]));

test("dates in the Romance languages", () => check([
  ["fr", "15–17 janvier 2027", "2027-01-15..2027-01-17"],
  ["fr", "vendredi 1er janvier à 19h30", "~2027-01-01 19:30"],
  ["fr", "du 15 au 17 janvier", "~2027-01-15..2027-01-17"],
  ["es", "15 de enero de 2027 a las 20:00 h", "2027-01-15 20:00"],
  ["es", "Del 15 al 17 de enero", "~2027-01-15..2027-01-17"],
  ["ca", "15 i 16 de gener", "~2027-01-15+2027-01-16"],
  ["pt", "sexta-feira, 15 de janeiro, 21h30", "~2027-01-15 21:30"],
  ["it", "dal 15 gennaio al 2 febbraio 2027", "2027-01-15..2027-02-02"],
  ["it", "venerdì 15 gennaio ore 21", "~2027-01-15 21:00"],
]));

test("dates in Slovene, Croatian, Polish, Czech, Greek and Turkish", () => check([
  ["sl", "15. 1. 2027 ob 19.30", "2027-01-15 19:30"],
  ["hr", "15. siječnja 2027.", "2027-01-15"],
  ["hr", "petak 15.1. u 20h", "~2027-01-15 20:00"],
  ["pl", "piątek, 15 stycznia 2027, godz. 19:00", "2027-01-15 19:00"],
  ["cs", "15. 1. – 2. 2. 2027", "2027-01-15..2027-02-02"],
  ["cs", "pátek 15. ledna 2027 v 19:00", "2027-01-15 19:00"],
  ["el", "Παρασκευή 15 Ιανουαρίου 2027, 21:00", "2027-01-15 21:00"],
  ["tr", "15 Ocak 2027 Cuma 20:30", "2027-01-15 20:30"],
]));

test("dates in Japanese and English", () => check([
  ["ja", "1月15日(金)", "~2027-01-15"],
  ["ja", "2027年1月15日", "2027-01-15"],
  ["ja", "2027年1月15日(金)～2月3日(水)", "2027-01-15..2027-02-03"],
  ["ja", "1月15日(金) 開場18:30 開演19:00", "~2027-01-15 19:00"],
  ["en", "January 15–February 2", "~2027-01-15..2027-02-02"],
  ["en", "Jan 15, 16 & 17, 2027 7:30 pm", "2027-01-15+2027-01-16+2027-01-17 19:30"],
  ["en", "January 15 @ 8:00 pm - 11:00 pm", "~2027-01-15 20:00-23:00"],
  ["en", "Dec 30, 2026 – Jan 3, 2027", "2026-12-30..2027-01-03"],
]));

test("Thai dates keep their local day, Buddhist year, numerals and clock", () => check([
  ["th", "31 ธันวาคม 2569 เวลา 18:00–23:00", "2026-12-31 18:00-23:00"],
  ["th", "๑๕ มกราคม พ.ศ. ๒๕๗๐ เวลา 19:30", "2027-01-15 19:30"],
  ["th", "15–17 ม.ค. 2570", "2027-01-15..2027-01-17"],
  ["th", "31/12/2569", "2026-12-31"],
  ["th", "วันศุกร์ที่ 15 มกราคม 2570", "2027-01-15"],
  ["th", "วันที่ 31 ธ.ค. 2569 เวลา 18.00 น.", "2026-12-31 18:00"],
  ["th", "15 มกราคม 2500", "1957-01-15"],
  ["th", "15/01/2500", "1957-01-15"],
  ["th", "ตั๋ว 2569 บาท", null],
]));

test("a night past midnight is one day and doors are not the start", () => check([
  ["en", "Fri 15 Jan 2027 10pm – Sat 16 Jan 2027 4am", "2027-01-15 22:00-04:00"],
  ["sv", "Insläpp 18:00, Konsert 19:30, 15 jan", "~2027-01-15 19:30"],
]));

test("a missing year is the next occurrence, and a printed weekday may correct it", () => check([
  ["sv", "15 dec", "~2026-12-15"],
  ["sv", "1 okt – 10 jan", "~2026-10-01..2027-01-10"],
  ["en", "Fri 2 Jan", "~2026-01-02"],
  ["en", "Sun 15 Jan", null],
  ["es", "mar 12 ene 2027", "2027-01-12"],
]));

test("an open start counts from today and says so", () => {
  for (const [language, text] of [["sv", "t.o.m. 28 februari 2027"], ["fr", "Jusqu’au 28 février 2027"], ["it", "fino al 28 febbraio 2027"], ["ja", "2027年2月28日まで"], ["en", "to 28 February 2027"]]) {
    const value = read(language, text);
    assert.equal(short(value), "2026-12-25..2027-02-28", text);
    assert.equal(value.open_start, true, text);
  }
});

test("a weekly season is its weekdays, in every language the reader knows", () => {
  const fridays = ["2026-12-18", "2026-12-25", "2027-01-01", "2027-01-08", "2027-01-15", "2027-01-22", "2027-01-29"];
  for (const [language, text] of [
    ["en", "Every Friday, 18 December - 29 January"], ["en", "Fridays 17 Dec – 31 Jan"], ["en", "18 Dec – 29 Jan, every Friday in the bar"], ["en", "Friday nights, 18 December – 29 January"],
    ["sv", "Fredagar 18 dec–29 jan"], ["sv", "Varje fredag 18 dec-29 jan"], ["de", "Jeden Freitag, 18. Dezember bis 29. Januar"], ["de", "freitags, 18.12.2026 – 29.01.2027"],
    ["fr", "Tous les vendredis du 18 décembre au 29 janvier"], ["es", "Todos los viernes del 18 de diciembre al 29 de enero"], ["ca", "Cada divendres, del 18 de desembre al 29 de gener"],
    ["pt", "Todas as sextas-feiras, de 18 de dezembro a 29 de janeiro"], ["it", "Ogni venerdì dal 18 dicembre al 29 gennaio"], ["nl", "Elke vrijdag, 18 december t/m 29 januari"], ["da", "Hver fredag 18. december - 29. januar"],
    ["no", "Fredager 18. desember – 29. januar"], ["fi", "Perjantaisin 18.12.–29.1."], ["sl", "Vsak petek, 18. 12. 2026 – 29. 1. 2027"], ["hr", "Petkom 18.12.2026. – 29.1.2027."], ["pl", "W każdy piątek, 18 grudnia – 29 stycznia"],
    ["cs", "Každý pátek 18. 12. 2026 – 29. 1. 2027"], ["el", "Κάθε Παρασκευή, 18 Δεκεμβρίου – 29 Ιανουαρίου"], ["tr", "Her Cuma 18 Aralık - 29 Ocak"], ["ja", "2026年12月18日～2027年1月29日の毎週金曜日"],
  ]) {
    const value = read(language, text);
    assert.deepEqual([value?.dates, value?.ends_on, value?.starts_on], [fridays, null, fridays[0]], `${language}: ${text}`);
  }
  check([
    ["en", "Tuesdays 7pm, 5 January to 19 January 2027", "2027-01-05+2027-01-12+2027-01-19 19:00"],
    ["en", "Every Friday and Saturday, 1–10 January 2027", "2027-01-01+2027-01-02+2027-01-08+2027-01-09"],
    ["sv", "tis- och torsdagar 5–14 januari 2027 kl 18", "2027-01-05+2027-01-07+2027-01-12+2027-01-14 18:00"],
    ["en", "Fridays until 8 January, 7pm", "~2026-12-25+2027-01-01+2027-01-08 19:00"],
    ["ja", "毎週土・日曜～月曜 2027年1月1日～1月5日", "2027-01-02+2027-01-03+2027-01-04"],
    // Which Fridays these are is not said, so none is claimed.
    ["en", "Every other Friday, 18 December – 29 January", null], ["sv", "Varannan fredag 18 dec–29 jan", null], ["de", "Jeden ersten Sonntag im Monat, 1. Dezember bis 29. Januar", null],
  ]);
});

test("opening days and what happens on one weekday do not shrink an exhibition", () => {
  const run = "2026-10-05..2027-01-10";
  check([
    ["en", "5 Oct - 10 Jan, closed Mondays", `~${run}`], ["en", "Tue–Sun, 5 Oct - 10 Jan", `~${run}`], ["en", "daily except Mondays, 5 Oct - 10 Jan", `~${run}`], ["en", "5 Oct - 10 Jan, guided tour every Sunday", `~${run}`],
    ["en", "5 Oct - 10 Jan, Thursdays free", `~${run}`], ["en", "5 Oct - 10 Jan, Tue–Sun 10–18, Thursdays until 20", `~${run}`], ["sv", "5 okt–10 jan, tis–sön 11–17", `~${run}`], ["sv", "5 okt – 10 jan, måndagar stängt", `~${run}`],
    ["de", "5.10.2026 – 10.1.2027, Di–So, donnerstags bis 20 Uhr", `${run} 20:00`], ["fr", "du 5 octobre au 10 janvier, fermé les mardis", `~${run}`], ["es", "Del 5 de octubre al 10 de enero, cerrado los lunes", `~${run}`],
    ["ja", "2026年10月5日～2027年1月10日 毎週月曜休館", run], ["en", "Fri 18 Dec - Fri 29 Jan", "~2026-12-18..2027-01-29"], ["pl", "od soboty 5 grudnia do niedzieli 10 stycznia", "~2026-12-05..2027-01-10"],
  ]);
  const open = read("en", "Tuesdays to Sundays, 5 Oct - 10 Jan").dates;
  assert.deepEqual([open.length, open[0], open.at(-1), open.includes("2026-12-28"), open.includes("2026-12-29")], [84, "2026-10-06", "2027-01-10", false, true]);
});

test("a day for buying or signing up is not a day of the event", () => {
  const left = (language, text) => { const context = dateContext({ language, today: TODAY, text }); return short(readDateText(withoutSaleDays(text, context), context)); };
  for (const [language, text] of [
    ["en", "On sale Fri 1 January 10am"], ["en", "Book by 27 December"], ["en", "Register online before 27 December"], ["sv", "Biljettsläpp 27 december kl 10"], ["sv", "Anmälan senast den 27 december"], ["de", "Vorverkauf ab 1. Januar, 10 Uhr"],
    ["de", "Anmeldung bis 27. Dezember"], ["fr", "En vente dès le 1er janvier à 10h"], ["fr", "Inscription avant le 27 décembre"], ["es", "A la venta el 1 de enero"], ["ca", "A la venda l'1 de gener"], ["pt", "À venda a partir de 1 de janeiro"],
    ["it", "Iscrizioni entro il 27 dicembre"], ["nl", "Voorverkoop start 1 januari"], ["da", "Tilmelding senest 27. december"], ["no", "Påmelding innen 27. desember"], ["fi", "Ilmoittaudu 27.12. mennessä"], ["sl", "Prijave do 27. 12. 2026"],
    ["hr", "Pretprodaja od 1.1.2027."], ["pl", "Zapisy do 27 grudnia"], ["cs", "Předprodej od 1. 1. 2027"], ["el", "Προπώληση από 1 Ιανουαρίου"], ["tr", "Son başvuru 27 Aralık"], ["ja", "1月10日(日)10:00発売"],
  ]) assert.equal(left(language, text), null, `${language}: ${text}`);
  assert.equal(left("en", "Book by 27 December. Mon 28 December, 7pm"), "~2026-12-28 19:00");
  assert.equal(left("en", "Tickets on sale now: Sat 13 March 2027, 7.30pm"), "2027-03-13 19:30");
  assert.equal(left("ja", "2027年3月13日(土) 19:00 発売中"), "2027-03-13 19:00");
});

test("day and month order follows the language and the page's own evidence", () => {
  check([["en-US", "01/15/2027", "2027-01-15"], ["en-GB", "15/01/2027", "2027-01-15"], ["sv", "15/1 2027", "2027-01-15"], ["en", "Fri 01/08/2027", "2027-01-08"]]);
  const order = text => readDateText("02/03/2027", dateContext({ language: "en", today: TODAY, text }))?.starts_on;
  assert.equal(order("02/03/2027 and 01/28/2027"), "2027-02-03");
  assert.equal(order("02/03/2027 and 28/01/2027"), "2027-03-02");
});

test("numbers that are not dates stay unread", () => check([
  ["sv", "Öppet 24/7, 3 av 10", null],
  ["sv", "12.50 kr", null],
  ["en", "30 February 2027", null],
  ["de", "Dezember 2026", null],
  ["en", "January 15, 3 bands", "~2027-01-15"],
  ["sv", "Studio 2, 15 jan 19.00", "~2027-01-15 19:00"],
  ["de", "TrauDich 16. und 17. Januar 2027", "2027-01-16+2027-01-17"],
  ["fr", "Durée 1h30, le 15 janvier", "~2027-01-15"],
]));

test("a month heading gives month and year to a bare day", () => {
  const heading = { month: 1, year: 2027 };
  assert.equal(short(read("sv", "fre 15", { heading })), "~2027-01-15");
  assert.equal(read("sv", "15", { heading }), null);
});

test("clocks in several notations", () => {
  const clocks = (language, text) => findClocks(text, dateContext({ language, today: TODAY, text })).map(clock => clock.time);
  assert.deepEqual(clocks("en", "7:30 pm"), ["19:30"]);
  assert.deepEqual(clocks("fr", "19h30"), ["19:30"]);
  assert.deepEqual(clocks("sv", "kl. 19"), ["19:00"]);
  assert.deepEqual(clocks("de", "ab 20 Uhr"), ["20:00"]);
});

test("a stamp with an offset is shown in the place's own time", () => {
  const pick = ({ date, time }) => `${date} ${time}`;
  assert.equal(pick(readStamp("2027-01-15T18:30:00Z", { timezone: "Europe/Stockholm" })), "2027-01-15 19:30");
  assert.equal(pick(readStamp("2027-01-15T23:30:00Z", { timezone: "Asia/Tokyo" })), "2027-01-16 08:30");
  assert.equal(pick(readStamp("2027-01-15T19:30:00", { timezone: "Asia/Tokyo" })), "2027-01-15 19:30");
  assert.equal(pick(readStamp("2027-01-15", {})), "2027-01-15 null");
  assert.equal(readStamp("2027-02-30", {}), null);
  // Without a known zone UTC digits are nobody's clock.
  assert.equal(pick(readStamp("2027-01-15T18:30:00Z", {})), "2027-01-15 null");
});

test("folding keeps the length so positions stay true", () => {
  for (const text of ["Ångström", "Łódź", "ΕΚΔΗΛΏΣΕΙΣ", "ﬁlm ß", "公演中止"]) assert.equal(fold(text).length, text.normalize("NFC").length, text);
  assert.equal(fold("Évènement"), "evenement");
});

test("a month name alone is a heading, not a title", () => {
  const context = dateContext({ language: "sv", today: TODAY, text: "" });
  assert.equal(isOnlyMonth("Januari 2027", context), true);
  assert.equal(isOnlyMonth("Januarikonsert", context), false);
});

test("an amount beside a date is not a day", () => {
  const read = readDateText("Tickets from £10, Sat 13 March 2027", dateContext({ today: "2026-12-25", language: "en" }));
  assert.deepEqual([read.starts_on, read.dates], ["2027-03-13", null]);
});

test("dates in the languages of eastern and northern Europe and of Malaysia and Indonesia", () => check([
  ["bg", "29 декември, вторник 19:00 ч.", "~2026-12-29 19:00"],
  ["ru", "с 5 января по 10 февраля 2027 г.", "2027-01-05..2027-02-10"],
  ["ru", "15 мая 2027, 19:00", "2027-05-15 19:00"],
  ["uk", "29 грудня 2026 р., 18:30", "2026-12-29 18:30"],
  ["sr", "уторак, 29. децембар у 20:00", "~2026-12-29 20:00"],
  ["sr", "utorak 29. decembar 2026.", "2026-12-29"],
  ["mk", "15 јануари 2027", "2027-01-15"],
  ["ro", "marți, 29 decembrie 2026, ora 19:00", "2026-12-29 19:00"],
  ["ro", "15 ianuarie - 2 februarie 2027", "2027-01-15..2027-02-02"],
  ["hu", "2026. december 29., kedd 19:00", "2026-12-29 19:00"],
  ["hu", "2027. január 15 – február 2.", "2027-01-15..2027-02-02"],
  ["et", "29. detsember 2026 kell 19.00", "2026-12-29 19:00"],
  ["lv", "2026. gada 29. decembris plkst. 19.00", "2026-12-29 19:00"],
  ["lt", "Trečiadienis, Gruodžio 30, 2026", "2026-12-30"],
  ["lt", "2026 m. gruodžio 29 d. 19:00", "2026-12-29 19:00"],
  ["lt", "Sausio 22 – Sausio 24, 2027", "2027-01-22..2027-01-24"],
  ["is", "þriðjudaginn 29. desember kl. 20:00", "~2026-12-29 20:00"],
  ["sk", "15. januára 2027 o 19:00", "2027-01-15 19:00"],
  ["ms", "15 Januari 2027", "2027-01-15"],
  ["ms", "3 Ogos 2027", "2027-08-03"],
  ["id", "29 Desember 2026 pukul 19.00", "2026-12-29 19:00"],
]));

test("the ways of saying a day or a clock that belong to one language", () => check([
  ["hu", "2027. január 15., 19 óra", "2027-01-15 19:00"],
  ["hu", "19 óra 2027. január 15.", "2027-01-15 19:00"],
  ["hu", "január 15. 19 óra 15 perc", "~2027-01-15 19:15"],
  ["hu", "január 15-től február 20-ig", "~2027-01-15..2027-02-20"],
  ["hu", "2027. január 15. és 16.", "2027-01-15+2027-01-16"],
  ["lt", "Sausio 15, 19 val.", "~2027-01-15 19:00"],
  ["lt", "nuo sausio 15 d. iki vasario 20 d.", "~2027-01-15..2027-02-20"],
  ["lt", "sausio 15 d. ir 16 d. 18:00", "~2027-01-15+2027-01-16 18:00"],
  ["lv", "2026. gada 5.–7. februārī", "2026-02-05..2026-02-07"],
  ["lv", "no 15. janvāra līdz 20. februārim", "~2027-01-15..2027-02-20"],
  ["lv", "15. un 16. janvārī", "~2027-01-15+2027-01-16"],
  ["ro", "Concert cu 3 noi piese, 15 ianuarie 2027", "2027-01-15"],
  ["et", "15. jaanuaril kell 19", "~2027-01-15 19:00"],
  ["et", "15. jaanuarist 20. veebruarini 2027", "2027-01-15..2027-02-20"],
  ["mt", "Il-Ġimgħa, 15 ta’ Jannar 2027, 20:00", "2027-01-15 20:00"],
  ["ms", "15 Januari 2027, 8.30 malam", "2027-01-15 20:30"],
  ["ms", "15 Januari 2027, pukul 8 malam", "2027-01-15 20:00"],
  ["id", "15 dan 16 Januari 2027", "2027-01-15+2027-01-16"],
  ["id", "15 s/d 20 Januari 2027", "2027-01-15..2027-01-20"],
  ["sk", "15. a 16. januára 2027", "2027-01-15+2027-01-16"],
  ["ru", "12+, 15 мая 2027", "2027-05-15"],
  ["ru", "15 февр., 19 ч.", "~2027-02-15 19:00"],
  ["bs", "15. juni 2027.", "2027-06-15"],
  ["bs", "15. siječnja 2027.", "2027-01-15"],
  ["en", "6+ 15 May 19:00", "~2027-05-15 19:00"],
  ["en", "July 28, 2027 M. August", "2027-07-28"],
]));

test("a weekly evening is only those evenings, in every language", () => {
  const { onHeldDays, readOccasion } = require("../server/whats-on/event-dates");
  for (const [language, text, weekday, count] of [
    ["mk", "секој вторник 12 јануари - 16 февруари 2027", 1, 6], ["lv", "katru piektdienu, 8. janvāris – 12. februāris 2027", 4, 6], ["et", "igal laupäeval 9. jaanuar – 13. veebruar 2027", 5, 6],
    ["hu", "minden szombaton 2027. január 9. – február 13.", 5, 6], ["id", "setiap hari Sabtu, 9 Januari - 13 Februari 2027", 5, 6], ["ru", "по субботам 9 января – 13 февраля 2027", 5, 6],
    ["uk", "щосуботи 9 січня – 13 лютого 2027", 5, 6], ["bs", "srijedom 13.01.2027. - 17.02.2027.", 2, 6], ["sr", "svake subote 09.01.2027. - 13.02.2027.", 5, 6],
  ]) {
    const value = onHeldDays(readOccasion(text, dateContext({ language, pageLanguage: language, today: TODAY, text })));
    assert.equal(value?.dates?.length, count, `${language}: ${text}`);
    assert.ok(value.dates.every((day) => (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7 === weekday), language);
  }
});

test("a borrowed month name does not turn a German page into a Slovak one", () => {
  const text = "Maja & Band Sa 16. Januar 2027 August Strindberg: Totentanz So 17. Januar 2027 Hamlet So 14. Februar 2027 Lulu Fr 19. Februar 2027";
  const context = dateContext({ language: "de", pageLanguage: "de", today: TODAY, text });
  assert.equal(context.languages[0], "de");
  assert.equal(short(readDateText("So 14. Februar 2027", context)), "2027-02-14");
});

test("the hour printed after a year-first date counts, a machine's stamp does not", () => {
  const context = dateContext({ language: "en", timezone: "Asia/Bangkok", today: "2026-12-26", text: "" });
  const said = (text) => { const { starts_on: day, dates, time } = readDateText(text, context); return [day, dates, time]; };
  assert.deepEqual(said("2027-01-01 17:00"), ["2027-01-01", null, "17:00"]);
  assert.deepEqual(said("2027-01-01 17:30:00"), ["2027-01-01", null, "17:30"]);
  assert.deepEqual(said("2026-12-27 13:30; 2027-01-01 13:30"), ["2026-12-27", ["2026-12-27", "2027-01-01"], "13:30"]);
  for (const stamp of ["2027-01-01 00:00", "2027-01-01 00:00:00", "2027-01-01T17:00:00Z", "2027-01-01 17:00+00:00"]) assert.deepEqual(said(stamp), ["2027-01-01", null, null], stamp);
});

test("the last hour to sign up and the hours of the bar are no beginning", () => {
  const context = dateContext({ language: "en", timezone: "Asia/Bangkok", today: "2026-12-26", text: "" });
  const begins = (text) => findClocks(text, context).filter(({ doors }) => !doors).map(({ time }) => time);
  for (const text of ["Register by 13:45", "300 baht a player. Register at the bar before 13:45.", "Bar open 9 am to 4 am", "The kitchen is open daily from 11:00 to 22:00", "Doors open at 7 pm", "Free entry before 23:00", "Anmälan senast kl. 18:00"]) assert.deepEqual(begins(text), [], text);
  for (const span of ["16:00 to 22:30", "16:00 until 22:30", "16:00 bis 22:30", "16:00 à 22:30", "16:00 – 22:30"]) assert.deepEqual(findClocks(span, context).map(({ time, endTime }) => [time, endTime]), [["16:00", "22:30"]], span);
  assert.deepEqual(begins("Register at 13:30"), ["13:30"]);
  assert.deepEqual(begins("Open bar 20:00 to 23:00"), ["20:00"]);
  assert.deepEqual(begins("The market is open 10:00 to 16:00"), ["10:00"]);
  assert.deepEqual(begins("Doors open at 7 pm, show 8 pm"), ["20:00"]);
});

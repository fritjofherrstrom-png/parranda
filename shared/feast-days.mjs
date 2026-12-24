// The days of the year when ordinary opening hours say least. Shared: the page
// names the day, the planner stops counting a weekly schedule as this day's hours.
// Computed, never fetched, so a day is planned the same way with or without a
// network. It says nothing about any single place.

// The same whatever the country.
const EVERYWHERE = {
  "12-24": ["Julafton", "Christmas Eve"],
  "12-25": ["Juldagen", "Christmas Day"],
  "12-26": ["Annandag jul", "26 December"],
  "12-31": ["Nyårsafton", "New Year's Eve"],
  "01-01": ["Nyårsdagen", "New Year's Day"],
};

const NATIONAL_DAY = ["Nationaldagen", "National Day"];
const PUBLIC_HOLIDAY = ["Allmän helgdag", "Public holiday"];
const FIXED = {
  "01-06": ["Trettondedag jul", "Epiphany"],
  "05-01": ["Första maj", "1 May"],
  "08-15": ["Marie himmelsfärdsdag", "Assumption Day"],
  "11-01": ["Alla helgons dag", "All Saints' Day"],
};
// Days counted from Easter Sunday: E the western one, O the orthodox one.
const FROM_EASTER = {
  "-48": ["Fastlagsmåndagen", "Carnival Monday"], "-47": ["Fettisdagen", "Carnival Tuesday"],
  "-3": ["Skärtorsdagen", "Maundy Thursday"], "-2": ["Långfredagen", "Good Friday"], "-1": ["Påskafton", "Holy Saturday"],
  0: ["Påskdagen", "Easter Sunday"], 1: ["Annandag påsk", "Easter Monday"], 39: ["Kristi himmelsfärdsdag", "Ascension Day"],
  49: ["Pingstdagen", "Pentecost"], 50: ["Annandag pingst", "Whit Monday"], 60: ["Kristi lekamens fest", "Corpus Christi"],
};
// Days fixed in the Islamic calendar: [month, days, names]. Moon sightings can
// move them a day, which is one more reason the hours are unconfirmed.
const ISLAMIC = {
  fitr: ["10", [1, 2, 3], ["Eid al-fitr", "Eid al-Fitr"]],
  adha: ["12", [10, 11, 12, 13], ["Eid al-adha", "Eid al-Adha"]],
};
// Written out: runtimes disagree by a day on some of these new moons (2027).
const LUNISOLAR = {
  lunar: [["2026-02-17", "2027-02-06", "2028-01-26", "2029-02-13", "2030-02-03", "2031-01-23", "2032-02-11"], [-1, 2], ["Månnyåret", "Lunar New Year"]],
  chuseok: [["2026-09-25", "2027-09-15", "2028-10-03", "2029-09-22", "2030-09-12"], [-1, 1], ["Chuseok", "Chuseok"]],
};
// Where the Christmas days are ordinary working days.
const NO_CHRISTMAS = "AE CN DZ EG IL JP KW MA OM PK QA SA TH TN TR TW VN".split(" ");
const HEBREW = {
  "Tishri 1": ["Rosh hashana", "Rosh Hashanah"], "Tishri 2": ["Rosh hashana", "Rosh Hashanah"],
  "Tishri 9": ["Kvällen före Jom kippur", "Yom Kippur eve"], "Tishri 10": ["Jom kippur", "Yom Kippur"],
  "Tishri 15": ["Sukkot", "Sukkot"], "Tishri 22": ["Simchat Torah", "Simchat Torah"],
  "Nisan 15": ["Pesach", "Passover"], "Nisan 21": ["Pesach", "Passover"], "Sivan 6": ["Shavuot", "Shavuot"],
};

// National holidays when places commonly close or keep other hours. Left out on
// purpose: regional holidays, days that change nothing for a visitor (most of
// Japan's, several federal ones in the United States), and moved days off.
// MMDD a date, ! the national day, ~ a date whose shared name is not this country's,
// En/On days from Easter, Mm.n.w the nth weekday w of month m (n = 0: the last).
const COUNTRIES = {
  AL: "0102 0314 0322 E1 O1 0501 1128! 1129 1208", AR: "E-48 E-47 0324 E-2 0402 0501 0525! 0620 0709 1208",
  AT: "0106 E1 0501 E39 E50 E60 0815 1026! 1101 1208", AU: "0126! E-2 E1 0425",
  BA: "0102 0501 0502", BE: "E1 0501 E39 E50 0721! 0815 1101 1111", BG: "0303! O-2 O-1 O1 0501 0506 0524 0906 0922",
  BR: "E-48 E-47 E-2 0421 0501 E60 0907! 1012 1102 1115 1120", CA: "E-2 victoria 0701! M9.1.1 M10.2.1",
  CH: "E-2 E1 E39 E50 0801!", CL: "E-2 0501 0521 0918! 0919 1101 1208", CN: "lunar", CO: "E-3 E-2 0501 0720! 0807 1208",
  CY: "0106 O-48 0325 0401 O-2 O1 0501 O50 0815 1001! 1028", CZ: "E-2 E1 0501 0508 0705 0706 0928 1028! 1117",
  DE: "E-2 E1 0501 E39 E50 1003!", DK: "E-3 E-2 E1 E39 E50 0605", EE: "0224! E-2 0501 0623 0624 0820",
  EG: "0107 O1 fitr adha 0723! 1006", ES: "0106 E-2 0501 0815 1012! 1101 1206 1208",
  FI: "0106 E-2 E1 0501 E39 midsummer allsaints 1206!", FR: "E1 0501 0508 E39 E50 0714! 0815 1101 1111",
  GB: "E-2 E1 M5.1.1 M5.0.1 M8.0.1", GR: "0106 O-48 0325! O-2 O1 0501 O50 0815 1028", HK: "lunar",
  HR: "0106 E1 0501 E60 0530! 0622 0805 0815 1101 1118", HU: "0315 E-2 E1 0501 E50 0820! 1023 1101", ID: "fitr adha 0817!",
  IE: "brigid 0317! E-2 E1 M5.1.1 M6.1.1 M8.1.1 M10.0.1", IL: "hebrew",
  IS: "E-3 E-2 E1 summer 0501 E39 E50 0617! M8.1.1", IT: "0106 E1 0425 0501 0602! 0815 1004 1101 1208",
  JP: "0102 0103", KR: "lunar chuseok", LT: "0216! 0311 E1 0501 0624 0706 0815 1101 1102",
  LU: "E1 0501 0509 E39 E50 0623! 0815 1101", LV: "E-2 E1 0501 0504 0623 0624 1118!", MA: "fitr adha 0501 0730! 1106 1118",
  ME: "0102 0107 O-2 O1 0501 0502 0521 0522 0713! 0714", MK: "0107 O1 0501 0524 0802! 0908 1011 1023 1208",
  MT: "0210 0319 E-2 0331 0501 0607 0629 0815 0908 0921! 1208 1213", MX: "E-3 E-2 0501 0916!", MY: "lunar fitr adha 0831!",
  NL: "E1 king E39 E50", NO: "E-3 E-2 E1 0501 0517! E39 E50", NZ: "0102 0206! E-2 E1 0425 M6.1.1 M10.4.1",
  PE: "E-3 E-2 0501 0629 0728! 0729 0830 1101~ 1208", PL: "0106 E1 0501 0503 E60 0815 1101 1111!",
  PT: "E-2 0425 0501 E60 0610! 0815 1005 1101 1201 1208", RO: "0102 0106 0107~ 0124 O-2 O1 0501 0601 O50 0815 1130 1201!",
  RS: "0102 0107 0215! 0216 O-2 O1 0501 0502 1111", SE: "0106 E-2 E1 0501 E39 0606! midsummer allsaints", SG: "lunar fitr adha 0809!",
  SI: "0102 0208 E1 0427 0501 0502 0625! 0815 1031 1101", SK: "0106 E-2 E1 0501 0508 0705 0829 0915 1101", TN: "fitr adha 0320!",
  TR: "fitr adha 0423 0501 0519 0715 0830 1029!", TW: "lunar 1010!", US: "M5.0.1 0704! M9.1.1 M11.4.4", VN: "lunar 0430 0902!",
  ZA: "E-2 E1 0427! 0501 0616 0924 1216",
};
const LOCAL_NAMES = {
  "01-07": ["Ortodox juldag", "Orthodox Christmas"], "11-11": ["Vapenstilleståndsdagen", "Armistice Day"],
  "05-08": ["Segerdagen", "Victory Day"], "12-08": ["Marias obefläckade avlelse", "Immaculate Conception"],
};

const DAY = 86400000;
const at = (year, month, day) => Date.UTC(year, month - 1, day);

/** Western (Gregorian) Easter Sunday, by the anonymous Gregorian computus. */
function easter(year) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const value = h + l - 7 * m + 114;
  return at(year, Math.floor(value / 31), (value % 31) + 1);
}

/** Orthodox Easter Sunday: the Julian computus, moved to today's calendar. */
function orthodoxEaster(year) {
  const d = (19 * (year % 19) + 15) % 30;
  const value = d + ((2 * (year % 4) + 4 * (year % 7) - d + 34) % 7) + 114;
  const drift = Math.floor(year / 100) - Math.floor(year / 400) - 2;
  return at(year, Math.floor(value / 31), (value % 31) + 1) + drift * DAY;
}

const weekdayOf = time => new Date(time).getUTCDay();
const onOrAfter = (time, weekday) => time + ((weekday - weekdayOf(time) + 7) % 7) * DAY;
const nthWeekday = (year, month, nth, weekday) =>
  nth ? onOrAfter(at(year, month, 1), weekday) + (nth - 1) * 7 * DAY : onOrAfter(at(year, month + 1, 1) - 7 * DAY, weekday);

const calendars = new Map();
function partsIn(calendar, time) {
  try {
    if (!calendars.has(calendar)) calendars.set(calendar, new Intl.DateTimeFormat(`en-u-ca-${calendar}`,
      { month: calendar === "hebrew" ? "long" : "numeric", day: "numeric", timeZone: "UTC" }));
    const parts = calendars.get(calendar).formatToParts(new Date(time));
    const value = type => parts.find(part => part.type === type)?.value;
    return { month: value("month"), day: Number(value("day")) };
  } catch { return null; } // A runtime without this calendar names no such day.
}

function matchRule(rule, time, year, key) {
  if (/^\d{4}[!~]?$/.test(rule)) {
    if (rule.slice(0, 4) !== key.replace("-", "")) return null;
    if (rule.endsWith("!")) return NATIONAL_DAY;
    return (!rule.endsWith("~") && (FIXED[key] || LOCAL_NAMES[key])) || PUBLIC_HOLIDAY;
  }
  const easterRule = /^([EO])(-?\d+)$/.exec(rule);
  if (easterRule) {
    const days = Math.round((time - (easterRule[1] === "E" ? easter(year) : orthodoxEaster(year))) / DAY);
    const wanted = Number(easterRule[2]);
    // Carnival Monday in the west is the first day of Lent in the east.
    if (days === wanted) return rule === "O-48" ? ["Rena måndagen", "Clean Monday"] : FROM_EASTER[days];
    // The Sunday goes with its Monday; Good Friday alone also names Easter Day.
    return (days === 0 && (wanted === 1 || wanted === -2)) || (days === 49 && wanted === 50) ? FROM_EASTER[days] : null;
  }
  const nth = /^M(\d+)\.(\d)\.(\d)$/.exec(rule);
  if (nth) {
    if (time !== nthWeekday(year, Number(nth[1]), Number(nth[2]), Number(nth[3]))) return null;
    return rule === "M11.4.4" ? ["Thanksgiving", "Thanksgiving"] : PUBLIC_HOLIDAY;
  }
  if (rule === "midsummer") {
    const eve = onOrAfter(at(year, 6, 19), 5);
    return time === eve ? ["Midsommarafton", "Midsummer Eve"] : time === eve + DAY ? ["Midsommardagen", "Midsummer Day"] : null;
  }
  if (rule === "allsaints") return time === onOrAfter(at(year, 10, 31), 6) ? FIXED["11-01"] : null;
  if (rule === "summer") return time === onOrAfter(at(year, 4, 19), 4) ? ["Första sommardagen", "First Day of Summer"] : null;
  if (rule === "victoria") return time === onOrAfter(at(year, 5, 18), 1) ? PUBLIC_HOLIDAY : null;
  if (rule === "king") return time === at(year, 4, 27) - (weekdayOf(at(year, 4, 27)) === 0 ? DAY : 0) ? ["Kungens dag", "King's Day"] : null;
  if (rule === "brigid") {
    const first = at(year, 2, 1);
    return time === (weekdayOf(first) === 5 ? first : onOrAfter(first, 1)) ? PUBLIC_HOLIDAY : null;
  }
  if (rule === "hebrew") {
    const parts = partsIn("hebrew", time);
    return (parts && HEBREW[`${parts.month} ${parts.day}`]) || null;
  }
  if (LUNISOLAR[rule]) {
    const [dates, [from, to], names] = LUNISOLAR[rule];
    return dates.some(date => time >= Date.parse(date) + from * DAY && time <= Date.parse(date) + to * DAY) ? names : null;
  }
  const [month, days, names] = ISLAMIC[rule] || [];
  const parts = month && partsIn("islamic-umalqura", time);
  return parts && parts.month === month && days.includes(parts.day) ? names : null;
}

function namesOf(date, country) {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const key = date.slice(5);
  const code = typeof country === "string" ? country.toUpperCase() : null;
  if (EVERYWHERE[key] && !(NO_CHRISTMAS.includes(code) && /^12-2/.test(key))) return EVERYWHERE[key];
  const rules = Object.hasOwn(COUNTRIES, code) ? COUNTRIES[code] : null;
  if (!rules) return null;
  const year = Number(date.slice(0, 4)), time = at(year, Number(key.slice(0, 2)), Number(key.slice(3)));
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== date) return null;
  let found = null;
  for (const rule of rules.split(" ")) {
    const names = matchRule(rule, time, year, key);
    if (names && names !== PUBLIC_HOLIDAY) return names;
    found ||= names;
  }
  return found;
}

/** The feast's name on this ISO date, in a country when one is known, or null on any other day. */
export function feastName(date, lang = "en", country = null) {
  return namesOf(date, country)?.[lang === "sv" ? 0 : 1] ?? null;
}

export const isFeastDay = (date, country = null) => namesOf(date, country) !== null;

export const FEAST_COUNTRIES = Object.freeze(Object.keys(COUNTRIES));

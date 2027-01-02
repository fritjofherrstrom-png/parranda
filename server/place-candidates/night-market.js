'use strict';

/**
 * Which markets are night markets, anywhere.
 *
 * The map has no tag for them: of 101,750 mapped marketplaces four say
 * `night_market` (1 Jan 2027). What the map does say is when a market is open
 * and what it is called, so those two decide. Nothing here knows a country, a
 * town or a market by name; the words are the plain words for "night market" in
 * the languages maps are written in.
 *
 *   - By name: the name says so, and its hours, when they can be read, do not
 *     deny it (a "night market" open 06:00-10:00 is the morning's).
 *   - By hours: it opens in the afternoon at the earliest and is still open late
 *     in the evening. Trade that runs till the morning is a wholesale market.
 */

const { buildSelectedDayHoursFact, normalizeOpeningHours } = require('./opening-hours');

const NIGHT_MARKET_TYPE = 'night-market';
// The engine's own stops carry `kind`; the published ones and the places `type`.
const isNightMarket = place => (place?.kind || place?.type) === NIGHT_MARKET_TYPE;
const OPENS_FROM = 15 * 60;
const STILL_OPEN = 22 * 60;
// A market that names itself after the evening may close earlier than that.
const NAMED_STILL_OPEN = 19 * 60;
const WHOLESALE_UNTIL = 5 * 60;

// The marks that change a letter in Latin, Greek and Cyrillic are dropped; in
// scripts where a mark is a vowel or a tone (Thai, Lao, Khmer) they are kept.
const fold = value => String(value ?? '').normalize('NFKD').replace(/([\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}])\p{M}+/gu, '$1')
  .normalize('NFC').toLowerCase().replace(/đ/g, 'd').replace(/ı/g, 'i').replace(/[\s\u00a0_-]+/g, ' ').trim();

// Whole words: Ukrainian "Північний ринок" is the northern market, not a "нічний ринок".
const SPACED = [
  'night ?(?:food |street |street food |flea |craft |art |artisan )?(?:market|markets|bazaar|bazaars|bazar)', '(?:evening|twilight) markets?',
  'natt?markna?d(?:en)?', 'kvallsmarknad(?:en)?', 'natt?marked(?:et)?', '(?:aften|kvelds)marked(?:et)?', 'yotori', 'yomarkkinat', 'iltatori',
  '(?:nacht|abend|feierabend|avond)(?:floh|street ?food )?markt', 'marches? (?:\\p{L}+ )?nocturnes?', 'marches? de nuit', 'marches? du soir',
  '(?:mercado|mercadillo|feira|feirinha|feria) (?:\\p{L}+ )?no(?:c)?turn[oa]', 'mercat (?:nocturn|de nit)', '(?:mercato|mercatino) (?:notturno|serale)',
  'nocny (?:targ|market|bazar)', 'targ nocny', 'nocni (?:trh|market|trznica|pazar)', 'ejszakai (?:piac|vasar)', '(?:piata|targ) de noapte', 'gece pazari',
  'pasar malam', 'cho dem', 'ночнои (?:рынок|базар)', 'нічнии (?:ринок|базар)', 'нощен пазар', 'νυχτερινη αγορα',
  'سوق ليلي', 'السوق الليلي', 'سوق الليل', 'שוק לילה', 'बाजार रात्रि', 'रात्रि (?:बाजार|बाज़ार)', 'नाइट मार्केट',
];
// Written without spaces between words.
const UNSPACED = ['夜市', 'ナイトマーケット', 'ナイトマルシェ', '야시장', '나이트마켓', 'ตลาดกลางคืน', 'ตลาดโต้รุ่ง', 'ตลาดไนท์', 'ไนท์มาร์เก็ต', 'ไนท์บาซาร์', 'ไนท์บาร์ซา',
  'ตลาดยามค่ำ', 'ຕະຫຼາດກາງຄືນ', 'ຕະຫລາດກາງຄືນ', 'ຕະຫຼາດມືດ', 'ຕະຫລາດມືດ', 'ផ្សាររាត្រី', 'ညစျေး', 'ညဈေး'];
const NAMED = new RegExp(`(?<![\\p{L}\\p{N}])(?:${SPACED.join('|')})(?![\\p{L}\\p{N}])|${UNSPACED.map(fold).join('|')}`, 'u');

const named = names => names.some(name => NAMED.test(fold(name)));
const minute = clock => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));

/** The week's windows as a market keeps them, or null when its hours cannot be read. What runs past midnight belongs to the evening before. */
function weekOf(openingHours) {
  const hours = normalizeOpeningHours(openingHours);
  if (!hours) return null;
  const days = Array.from({ length: 7 }, (_, weekday) => buildSelectedDayHoursFact(hours, { weekday }));
  if (days.some(day => !day)) return null;
  const evenings = [], mornings = [];
  for (const [weekday, day] of days.entries()) {
    if (day.all_day) return { allDay: true, evenings: [], mornings: [] };
    const late = days[(weekday + 6) % 7].windows.some(window => window.closes === '24:00');
    for (const window of day.windows) {
      if (window.opens === '00:00' && late) mornings.push(minute(window.closes));
      else evenings.push([minute(window.opens), minute(window.closes)]);
    }
  }
  return { allDay: false, evenings, mornings };
}

/** 'night_market' (it says so), 'evening_market' (its hours do), or null. */
function nightMarketKind({ names = [], openingHours = null, marked = false } = {}) {
  const week = weekOf(openingHours);
  const says = marked === true || named(names.filter(name => typeof name === 'string'));
  if (!week || week.allDay) return says ? 'night_market' : null;
  if (!week.evenings.length) return null;
  if (says) return week.evenings.some(([, closes]) => closes >= NAMED_STILL_OPEN) ? 'night_market' : null;
  return week.evenings.every(([opens]) => opens >= OPENS_FROM) && week.evenings.some(([, closes]) => closes >= STILL_OPEN) &&
    !week.mornings.some(closes => closes >= WHOLESALE_UNTIL) ? 'evening_market' : null;
}

/** A market row, from any source, as what it is: a night market when it is one. The row itself otherwise. */
function asNightMarket(record, { names = [], openingHours = record?.opening_hours ?? null, marked = false } = {}) {
  if (record?.type !== 'market') return record;
  const kind = nightMarketKind({ names: [record.name, ...names], openingHours, marked });
  return kind ? { ...record, type: NIGHT_MARKET_TYPE, place_details: { ...record.place_details, kind } } : record;
}

// The weekday in a name: "Friday Night Market", "Pasar Malam Selasa", 星期四夜市.
// Written by the platform in each language, so no list of them is kept here.
const WEEKDAY_LANGUAGES = ['en', 'sv', 'de', 'nl', 'fr', 'es', 'ca', 'pt', 'it', 'da', 'nb', 'fi', 'pl', 'tr', 'ms', 'id', 'vi', 'th', 'lo', 'km', 'ja', 'ko', 'zh', 'ru', 'uk', 'el'];
const WEEKDAYS = new Map();
for (const language of WEEKDAY_LANGUAGES) {
  const long = new Intl.DateTimeFormat(language, { weekday: 'long', timeZone: 'UTC' });
  // 3 January 2027 is a Sunday.
  for (let day = 0; day < 7; day += 1) WEEKDAYS.set(fold(long.format(Date.UTC(2027, 0, 3 + day))), day);
}
// Chinese counts them, several after one word: 星期二、五.
const COUNTED = /(?:星期|週|周|禮拜|礼拜)([日天一二三四五六](?:[、,，及和與与 ]*[日天一二三四五六])*)/gu;
const WEEKEND = [5, 6, 0];

/** The weekdays a name gives its market, or null when it names none. */
function weekdaysInName(names = []) {
  const days = new Set();
  for (const name of names) {
    const text = fold(name);
    if (/(?<![\p{L}])weekend(?![\p{L}])/u.test(text)) WEEKEND.forEach(day => days.add(day));
    for (const [, list] of text.matchAll(COUNTED)) for (const digit of list.replace(/天/g, '日')) {
      if ('日一二三四五六'.includes(digit)) days.add('日一二三四五六'.indexOf(digit));
    }
    for (const [word, day] of WEEKDAYS) {
      const at = text.indexOf(word);
      if (at < 0) continue;
      const spaced = /^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic} ]+$/u.test(word);
      // "fridays" too, never "domingo" inside another word.
      if (!spaced || (!/\p{L}$/u.test(text.slice(0, at)) && !/^(?!s(?!\p{L}))\p{L}/u.test(text.slice(at + word.length)))) days.add(day);
    }
  }
  return days.size ? [...days].sort() : null;
}

// A visit has to fit in the evening: an hour between half past five and eleven.
const EVENING = [17 * 60 + 30, 23 * 60];
const VISIT = 60;

/**
 * Whether a night market may be a part of this day. Hours that are stated and
 * say no, or cannot be read for the day (many are seasonal), keep it out; with
 * none stated, the weekday in its name decides.
 */
function heldThatEvening({ names = [], openingHours = null } = {}, { weekday, date = null } = {}) {
  if (!Number.isInteger(weekday)) return true;
  if (normalizeOpeningHours(openingHours)) {
    const day = buildSelectedDayHoursFact(openingHours, { weekday, date });
    return Boolean(day) && (day.all_day || day.windows.some(({ opens, closes }) =>
      Math.min(minute(closes), EVENING[1]) - Math.max(minute(opens), EVENING[0]) >= VISIT));
  }
  const days = weekdaysInName(names);
  return !days || days.includes(weekday);
}

// Of several, those open that evening first, then those whose hours are known, then the nearest.
function bestNightMarkets(records, most, { weekday = null, date = null, distanceOf = () => 0 } = {}) {
  const rank = ({ name, opening_hours: openingHours }) => (!heldThatEvening({ names: [name], openingHours }, { weekday, date }) ? 2
    : normalizeOpeningHours(openingHours) || weekdaysInName([name]) ? 0 : 1);
  return records.map(record => ({ record, key: [rank(record), distanceOf(record) || 0] }))
    .sort((a, b) => a.key[0] - b.key[0] || a.key[1] - b.key[1]).slice(0, most).map(({ record }) => record);
}

module.exports = { NIGHT_MARKET_TYPE, asNightMarket, bestNightMarkets, heldThatEvening, isNightMarket, nightMarketKind, weekdaysInName };

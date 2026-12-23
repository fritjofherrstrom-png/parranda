const assert = require("node:assert/strict");
const test = require("node:test");

const { buildWeatherUrl, fetchWeatherForDates, resetWeatherCache } = require("../server/weather");
const { isRainyWeather } = require("../server/candidates/fit-scorer");
const { buildDayWeatherSummary } = require("../server/planner/day-weather-summary");
const { resolveAgnosticContext } = require("../server/planner/agnostic-route-context");
const { memoizePlannerWeather } = require("../server/planner/source-snapshot-readiness");
const { interpretWeatherForDayflow } = require("../server/pulse-sources/weather-context-provider");

const DATE = "2026-10-01";
const ANCHOR = { lat: 55.6, lng: 13 };
const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const stamp = (date, hour) => `${date}T${String(hour).padStart(2, "0")}:00`;

// Stockholm is UTC+2 on this date: 18:30 local is 16:30Z.
const at = (local) => () => new Date(`${DATE}T${local}:00+02:00`);

function payload({ dates = [DATE], wet = (hour) => hour >= 8 && hour <= 13, daily = {}, hourly = {}, ...rest } = {}) {
  const rows = dates.flatMap((date) => HOURS.map((hour) => ({ date, hour })));
  return {
    timezone: "Europe/Stockholm",
    utc_offset_seconds: 7200,
    daily: {
      time: dates,
      weathercode: dates.map(() => 53),
      temperature_2m_max: dates.map(() => 16),
      temperature_2m_min: dates.map(() => 3),
      precipitation_probability_max: dates.map(() => 80),
      precipitation_sum: dates.map(() => 4),
      wind_speed_10m_max: dates.map(() => 12),
      uv_index_max: dates.map(() => 3),
      apparent_temperature_max: dates.map(() => 15),
      ...daily,
    },
    current: { temperature_2m: 9, weather_code: 3, is_day: 1 },
    hourly: {
      time: rows.map(({ date, hour }) => stamp(date, hour)),
      weather_code: rows.map(({ hour }) => (wet(hour) ? 53 : 3)),
      precipitation_probability: rows.map(({ hour }) => (wet(hour) ? 80 : 5)),
      // Warmest at 14:00, then one degree colder every hour.
      temperature_2m: rows.map(({ hour }) => 16 - Math.abs(hour - 14)),
      ...hourly,
    },
    ...rest,
  };
}

const read = async (body, clock, { date = DATE, ...options } = {}) =>
  (await fetchWeatherForDates([date], ANCHOR, { fetchWeatherJson: async () => body, clock, ...options }))[date];

// What the same answer gives without any hourly rows: today's behaviour.
async function dailyOnly(body, options = {}) {
  resetWeatherCache();
  const weather = await read({ ...body, hourly: undefined }, at("18:30"), options);
  resetWeatherCache();
  return weather;
}
const withoutFetchTime = ({ fetched_at: _fetchedAt, ...weather }) => weather;

test.beforeEach(resetWeatherCache);
test.after(resetWeatherCache);

test("the hourly forecast is asked for in the same call as the daily one", () => {
  const { url } = buildWeatherUrl([DATE], ANCHOR);
  assert.deepEqual(url.searchParams.get("hourly")?.split(","), [
    "weather_code", "precipitation_probability", "temperature_2m", "apparent_temperature", "wind_speed_10m",
  ]);
  assert.match(url.searchParams.get("daily"), /precipitation_probability_max/);
});

test("rain that ended before 18:30 does not make the evening a rainy one", async () => {
  const weather = await read(payload(), at("18:30"));
  assert.equal(weather.condition, "clouds");
  assert.equal(weather.rawCode, 3);
  assert.equal(weather.precipitationProbabilityMax, 5);
  assert.equal(weather.maxTemp, 12, "the 18:00 reading, not the afternoon's 16 degrees");
  assert.equal(weather.minTemp, 7);
  assert.equal(weather.remainingFromHour, 18);
  assert.equal(isRainyWeather(weather), false);
  assert.equal(weather.hourly, undefined, "the hourly rows stay in the cache");
});

test("a dry morning before evening rain is still read as rain at 18:30", async () => {
  const weather = await read(payload({ wet: (hour) => hour >= 20 }), at("18:30"));
  assert.equal(weather.condition, "rain");
  assert.equal(weather.precipitationProbabilityMax, 80);
  assert.equal(isRainyWeather(weather), true);
});

test("one cached answer gives different remaining values at 09:00 and 19:00", async () => {
  let calls = 0;
  const options = { fetchWeatherJson: async () => { calls += 1; return payload(); } };
  const readAt = async (local) => (await fetchWeatherForDates([DATE], ANCHOR, { ...options, clock: at(local) }))[DATE];
  const first = await readAt("09:00");
  const later = await readAt("19:00");
  const back = await readAt("09:00");
  assert.equal(calls, 1);
  assert.deepEqual([first.condition, first.maxTemp, first.remainingFromHour], ["rain", 16, 9]);
  assert.deepEqual([later.condition, later.maxTemp, later.remainingFromHour], ["clouds", 11, 19]);
  assert.deepEqual(back, first, "reading never changes the cached rows");
});

test("requests that share one ongoing fetch each get their own hour", async () => {
  const fetchWeatherJson = async () => { await new Promise(setImmediate); return payload(); };
  const [first, later] = await Promise.all(["09:00", "19:00"].map((local) =>
    fetchWeatherForDates([DATE], ANCHOR, { fetchWeatherJson, clock: at(local) })));
  assert.equal(first[DATE].condition, "rain");
  assert.equal(later[DATE].condition, "clouds");
});

test("the last hour of the day still has an answer, and midnight is the whole day", async () => {
  const late = await read(payload(), at("23:59"));
  assert.deepEqual([late.condition, late.maxTemp, late.minTemp, late.remainingFromHour], ["clouds", 7, 7, 23]);
  const midnight = await read(payload(), at("00:10"));
  assert.equal(midnight.remainingFromHour, undefined);
  assert.equal(midnight.condition, "rain");
  assert.equal(midnight.maxTemp, 16);
});

test("a day that is not today at the place keeps exactly the daily values", async () => {
  for (const clock of [
    () => new Date("2026-09-30T16:30:00Z"), // tomorrow's day
    () => new Date("2026-10-01T22:30:00Z"), // 00:30 the next day locally
    () => new Date("2026-09-30T21:30:00Z"), // 23:30 the day before locally
  ]) {
    const expected = await dailyOnly(payload());
    assert.deepEqual(withoutFetchTime(await read(payload(), clock)), withoutFetchTime(expected));
    resetWeatherCache();
  }
});

test("only today changes in a window of several dates", async () => {
  const dates = [DATE, "2026-10-02"];
  const result = await fetchWeatherForDates(dates, ANCHOR, {
    clock: at("18:30"), fetchWeatherJson: async () => payload({ dates }),
  });
  assert.equal(result[DATE].condition, "clouds");
  assert.equal(result["2026-10-02"].condition, "rain");
  assert.equal(result["2026-10-02"].remainingFromHour, undefined);
});

test("missing or malformed hourly rows give exactly the daily values", async () => {
  const good = payload().hourly;
  const change = (key, index, value) => ({ ...good, [key]: good[key].map((entry, at) => (at === index ? value : entry)) });
  const cases = {
    none: undefined,
    null: null,
    text: "no rows",
    empty: {},
    "no times": { ...good, time: undefined },
    "a column is missing": { ...good, precipitation_probability: undefined },
    "a column is short": { ...good, temperature_2m: good.temperature_2m.slice(0, 22) },
    "the evening is cut off": Object.fromEntries(Object.entries(good).map(([key, list]) => [key, list.slice(0, 21)])),
    "the current hour is missing": { ...good, time: good.time.map((time, index) => (index === 18 ? null : time)) },
    "a rain chance is null": change("precipitation_probability", 21, null),
    "a rain chance is impossible": change("precipitation_probability", 21, 140),
    "a code is text": change("weather_code", 20, "3"),
    "a code is impossible": change("weather_code", 20, 512),
    "a temperature is not a number": change("temperature_2m", 23, Number.NaN),
    "rows for another day": { ...good, time: good.time.map((time) => time.replace(DATE, "2026-10-05")) },
  };
  const expected = withoutFetchTime(await dailyOnly(payload()));
  assert.equal(expected.condition, "rain");
  for (const [name, hourly] of Object.entries(cases)) {
    resetWeatherCache();
    const body = { ...payload(), hourly };
    assert.deepEqual(withoutFetchTime(await read(body, at("18:30"))), expected, name);
  }
});

test("without a trustworthy local time the daily values stand", async () => {
  const cases = {
    "no timezone": [{ timezone: undefined }, at("18:30")],
    "unknown timezone": [{ timezone: "Not/AZone" }, at("18:30")],
    "the offset contradicts the timezone": [{ utc_offset_seconds: -36000 }, at("18:30")],
    "an unreadable clock": [{}, () => "not a time"],
    "a clock that throws": [{}, () => { throw new Error("no clock"); }],
  };
  for (const [name, [rest, clock]] of Object.entries(cases)) {
    resetWeatherCache();
    const weather = await read(payload(rest), clock);
    assert.equal(weather.condition, "rain", name);
    assert.equal(weather.maxTemp, 16, name);
    assert.equal(weather.remainingFromHour, undefined, name);
  }
});

test("a clock change after the fetch never turns yesterday into the rest of today", async () => {
  // The clocks go forward at 01:00Z; the cached answer still carries +1 hour.
  const date = "2026-03-29";
  const body = payload({ dates: [date], utc_offset_seconds: 3600 });
  const evening = await read(body, () => new Date("2026-03-29T16:30:00Z"), { date });
  assert.equal(evening.remainingFromHour, 17, "the provider's own label for this hour");
  const afterMidnight = await read(body, () => new Date("2026-03-29T22:30:00Z"), { date });
  assert.equal(afterMidnight.remainingFromHour, undefined, "it is 00:30 the next day at the place");
  assert.equal(afterMidnight.condition, "rain");
});

test("a place's own confirmed timezone works too, with or without the provider's offset", async () => {
  for (const utc_offset_seconds of [7200, undefined]) {
    resetWeatherCache();
    const weather = await read(payload({ utc_offset_seconds }), at("18:30"), { timezone: "Europe/Stockholm" });
    assert.equal(weather.remainingFromHour, 18);
    assert.equal(weather.condition, "clouds");
  }
});

test("whole-day figures that the evening cannot vouch for are left out", async () => {
  const evening = await read(payload(), at("18:30"));
  assert.equal(evening.precipitationSum, null, "the 4 mm may all have fallen before noon");
  assert.equal(evening.apparentTempMax, null, "the warmest hour has passed");
  assert.equal(evening.uvIndexMax, null);
  assert.equal(evening.windSpeedMax, 12, "no hourly wind is known here, so the day's figure stands");
  assert.equal(interpretWeatherForDayflow(evening, { date: DATE, lang: "en" }), null, "no rain read from a passed shower");

  resetWeatherCache();
  const before = await read(payload({ wet: (hour) => hour >= 20 }), at("10:00"));
  assert.equal(before.precipitationSum, 4, "every hour so far was dry");
  assert.equal(before.apparentTempMax, 15, "the warmest hour is still ahead");
});

test("heat follows the warmth that is left", async () => {
  const body = payload({
    wet: () => false,
    daily: { temperature_2m_max: [33], apparent_temperature_max: [35], precipitation_sum: [0], precipitation_probability_max: [5], weathercode: [3] },
    hourly: { temperature_2m: HOURS.map((hour) => 33 - Math.abs(hour - 14)) },
  });
  const noon = await read(body, at("11:00"));
  assert.equal(noon.hot, true);
  assert.equal(interpretWeatherForDayflow(noon, { date: DATE, lang: "en" }).parranda_owned.signal_kind, "heat");
  const night = await read(body, at("21:00"));
  assert.equal(night.hot, false);
  assert.equal(night.pleasant, true);
  assert.equal(interpretWeatherForDayflow(night, { date: DATE, lang: "en" }), null);
});

test("heat and wind are read from the hours ahead, not lost or kept with the day's peak", async () => {
  const headline = (weather, lang = "en") => interpretWeatherForDayflow(weather, { date: DATE, lang })?.title ?? null;
  // Humid: 28 degrees feels like 34 at 14:00 and is still 32 at 17:00.
  const humid = payload({
    wet: () => false,
    daily: { temperature_2m_max: [28], apparent_temperature_max: [34], precipitation_sum: [0], precipitation_probability_max: [5], weathercode: [0] },
    hourly: {
      weather_code: HOURS.map(() => 0),
      temperature_2m: HOURS.map((hour) => 28 - Math.abs(hour - 14) * 0.5),
      apparent_temperature: HOURS.map((hour) => 34 - Math.abs(hour - 14) * 0.5),
    },
  });
  const afternoon = await read(humid, at("17:10"));
  assert.equal(afternoon.apparentTempMax, 32.5);
  assert.equal(headline(afternoon), "Strong heat — feels like 33°");
  for (const lang of ["en", "sv"]) {
    const read = interpretWeatherForDayflow(afternoon, { date: DATE, lang });
    assert.doesNotMatch(`${read.blurb} ${read.reason}`, /midday|mitt på dagen|middag/i, "midday has passed");
  }
  const morning = await read(humid, at("09:10"));
  assert.match(interpretWeatherForDayflow(morning, { date: DATE, lang: "en" }).blurb, /^Midday will be intense/);

  resetWeatherCache();
  const windy = payload({
    wet: () => false,
    daily: { wind_speed_10m_max: [60], precipitation_sum: [0], precipitation_probability_max: [5], weathercode: [3] },
    hourly: { wind_speed_10m: HOURS.map((hour) => (hour < 10 ? 60 : 8)) },
  });
  assert.equal((await read(windy, at("08:10"))).windSpeedMax, 60);
  const calm = await read(windy, at("15:10"));
  assert.equal(calm.windSpeedMax, 8);
  assert.equal(headline(calm), null, "the wind died down at ten");

  // One unknown hour: nothing is guessed, and the rest of the reading stands.
  resetWeatherCache();
  windy.hourly.wind_speed_10m[20] = null;
  const unknown = await read(windy, at("15:10"));
  assert.equal(unknown.windSpeedMax, 60);
  assert.equal(unknown.remainingFromHour, 15);
});

test("the read of a day that is partly over speaks of the rest of it", () => {
  const evening = { condition: "sun", rawCode: 0, maxTemp: 21, precipitationProbabilityMax: 5, remainingFromHour: 18 };
  const headline = (weather, lang) => interpretWeatherForDayflow(weather, { date: DATE, lang }).title;
  assert.equal(headline(evening, "en"), "Unusually good outdoor weather for the rest of the day — 21° and clear");
  assert.equal(headline(evening, "sv"), "Ovanligt bra uteväder resten av dagen – 21° och klart");
  assert.equal(headline({ ...evening, maxTemp: 4 }, "en"), "Cold for the rest of the day — around 4°");
  assert.equal(headline({ ...evening, maxTemp: 4 }, "sv"), "Kallt resten av dagen – runt 4°");
  const rain = interpretWeatherForDayflow({ ...evening, condition: "rain" }, { date: DATE, lang: "en" });
  assert.match(rain.blurb, /^The rest of the day leans wet\./);
  const wholeDay = { ...evening, remainingFromHour: undefined };
  assert.equal(headline(wholeDay, "en"), "Unusually good outdoor day — 21° and clear");
  assert.equal(headline({ ...wholeDay, maxTemp: 4 }, "sv"), "Kall dag – runt 4°");
});

test("the summary says from which hour it holds, and only then", async () => {
  const evening = buildDayWeatherSummary(await read(payload(), at("18:30")), DATE);
  assert.deepEqual([evening.condition, evening.max_temp, evening.from_hour], ["clouds", 12, 18]);
  const wholeDay = buildDayWeatherSummary(await dailyOnly(payload()), DATE);
  assert.equal(Object.hasOwn(wholeDay, "from_hour"), false);
  for (const remainingFromHour of [0, 24, 18.5, "18", null]) {
    assert.equal(Object.hasOwn(buildDayWeatherSummary({ maxTemp: 9, rawCode: 3, remainingFromHour }, DATE), "from_hour"), false);
  }
});

test("the planner's context carries one reading for scoring, choice and summary, on the injected clock", async (t) => {
  const realFetch = global.fetch;
  t.after(() => { global.fetch = realFetch; });
  global.fetch = async () => ({ ok: true, json: async () => payload() });
  for (const [local, rainy, condition] of [["09:00", true, "rain"], ["18:30", false, "clouds"]]) {
    const ctx = await resolveAgnosticContext({ coords: ANCHOR, date: DATE, clock: at(local) });
    assert.equal(ctx.hour, Number(local.slice(0, 2)));
    assert.equal(ctx.weather.remainingFromHour, ctx.hour, "the weather and the day start at the same hour");
    assert.equal(isRainyWeather(ctx.weather), rainy);
    assert.equal(buildDayWeatherSummary(ctx.weather, DATE).condition, condition);
    assert.equal(ctx.contextBlock.weather.read?.kind ?? null, rainy ? "rain" : null);
  }
});

test("a request still reads its weather once although the clock comes along", async () => {
  let calls = 0;
  const provider = memoizePlannerWeather(async () => { calls += 1; return null; });
  for (let i = 0; i < 2; i += 1) {
    await resolveAgnosticContext({ coords: ANCHOR, date: DATE, weatherProvider: provider, clock: at("18:30") });
  }
  assert.equal(calls, 1);
});

test("a day Parranda chooses at 18:30 is not kept indoors by the morning's rain", async (t) => {
  const { buildApp } = require("../server/app");
  const { externalRecord, makeLoader, requestJson } = require("./helpers/planner-reservoir-compare");
  const hours = { opening_hours: "Mo-Su 10:00-23:30" };
  const place = (id, type, north, east, extra) =>
    ({ ...externalRecord(id, id, type, ANCHOR.lat + north / 111320, ANCHOR.lng + east / 62900, [type]), ...extra });
  const records = [
    place("Museum", "museum", 0, 0, hours), place("Cafe", "cafe", 50, -50, hours),
    place("Dinner one", "restaurant", 200, 100, hours), place("Dinner two", "restaurant", -200, 100, hours),
    place("Bar one", "bar", 100, -100, hours), place("Bar two", "bar", 100, 100, hours),
    place("View one", "viewpoint", 300, -300), place("View two", "viewpoint", -300, -300), place("View three", "viewpoint", -100, 300),
  ];
  const realFetch = global.fetch;
  t.after(() => { global.fetch = realFetch; });
  global.fetch = async (url) => {
    assert.equal(new URL(String(url)).hostname, "api.open-meteo.com", "no other outside call");
    return { ok: true, json: async () => payload() };
  };
  const compose = async (local) => {
    const server = buildApp({
      openDataLoader: makeLoader(records), clock: at(local), eventSupply: null, walkingRouter: null, walkingConfig: null,
      placeResolver: async () => [{ label: "Fixture place", ...ANCHOR, confidence: "high", provenance: "test_resolver", timezone: "Europe/Stockholm" }],
    }).listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    try {
      const { body } = await requestJson(server, {
        path: "/api/route-recommendations?lang=en",
        body: {
          place: "Fixture place", start: { type: "auto" }, home_base: { type: "auto" }, end: { type: "auto" }, dates: [DATE],
          preferences: [], intent_mode: "parranda_chooses", day_rhythm: "balanced", leg_pacing: "balanced", distance_mode: "no_limit",
          experimental_agnostic_route_output: 1, include_external_candidates: 1, agnostic_engine_compose: 1,
        },
      });
      const day = body.days[0];
      return {
        summary: day.weather_summary,
        types: day.primary_route.main_stops.map((stop) => stop.type),
        reasons: day.primary_route.main_stops.flatMap((stop) => stop.weather_reasons || []),
      };
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  };
  const evening = await compose("18:30");
  assert.deepEqual([evening.summary.condition, evening.summary.max_temp, evening.summary.from_hour], ["clouds", 12, 18]);
  assert.deepEqual(evening.reasons.filter((reason) => reason.startsWith("rain_")), []);
  assert.ok(evening.types.includes("viewpoint"), `outdoor places take part: ${evening.types}`);

  const morning = await compose("09:00");
  assert.equal(morning.summary.condition, "rain");
  assert.ok(morning.reasons.includes("rain_favors_indoor"), "real rain ahead still counts");
});

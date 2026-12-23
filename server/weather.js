const { readClockInstant } = require("./lib/clock");
const { datePartsInTimezone } = require("./pulse-sources/source-event-time");

const FETCH_TIMEOUT_MS = 5000;
const CACHE_TTL_MS = 30 * 60 * 1000;
const STALE_TTL_MS = 6 * 60 * 60 * 1000;

let cache = new Map();
let inFlight = new Map();

function summarizeWeather(code) {
  if ([0, 1].includes(code)) {
    return "sun";
  }

  if ([2, 3, 45, 48].includes(code)) {
    return "clouds";
  }

  if ([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82].includes(code)) {
    return "rain";
  }

  return "mixed";
}

function assertValidAnchor(anchor) {
  const lat = Number(anchor?.lat);
  const lng = Number(anchor?.lng);

  if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
    throw new Error("Weather anchor.lat måste vara mellan -90 och 90");
  }

  if (!Number.isFinite(lng) || lng < -180 || lng > 180) {
    throw new Error("Weather anchor.lng måste vara mellan -180 och 180");
  }

  return { lat, lng };
}

function toIsoDate(value) {
  const match = String(value || "").match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

function normalizeDateWindow(dates) {
  const normalized = Array.isArray(dates)
    ? [...new Set(dates.map(toIsoDate).filter(Boolean))].sort()
    : [];

  return {
    dates: normalized,
    startDate: normalized[0] || null,
    endDate: normalized[normalized.length - 1] || null,
  };
}

function isValidIanaTimezone(value) {
  if (typeof value !== "string" || !value.trim()) return false;
  try {
    Intl.DateTimeFormat("en-US", { timeZone: value.trim() });
    return true;
  } catch (_error) {
    return false;
  }
}

function normalizeTimezoneRequest(options = {}) {
  const explicit = typeof options.timezone === "string" && options.timezone.trim();
  if (explicit && options.timezone.trim().toLowerCase() !== "auto") {
    return {
      timezone: options.timezone.trim(),
      timezoneMode: "explicit",
    };
  }

  return {
    timezone: "auto",
    timezoneMode: "auto",
  };
}

function cacheCoord(value) {
  return Number(value).toFixed(4);
}

function buildCacheKey({ anchor, timezone, startDate, endDate }) {
  return [cacheCoord(anchor.lat), cacheCoord(anchor.lng), timezone, startDate, endDate].join("|");
}

function buildWeatherUrl(dates, anchor, options = {}) {
  const dateWindow = normalizeDateWindow(dates);
  if (!dateWindow.dates.length) {
    return null;
  }

  const weatherAnchor = assertValidAnchor(anchor);
  const { timezone, timezoneMode } = normalizeTimezoneRequest(options);
  const url = new URL("https://api.open-meteo.com/v1/forecast");
  url.searchParams.set("latitude", String(weatherAnchor.lat));
  url.searchParams.set("longitude", String(weatherAnchor.lng));
  url.searchParams.set(
    "daily",
    [
      "weathercode",
      "temperature_2m_max",
      "temperature_2m_min",
      "precipitation_probability_max",
      "precipitation_sum",
      "wind_speed_10m_max",
      "uv_index_max",
      "apparent_temperature_max",
    ].join(","),
  );
  url.searchParams.set("current", "temperature_2m,weather_code,is_day");
  // Same call: lets a request made during the day read only what is left of it.
  url.searchParams.set("hourly", "weather_code,precipitation_probability,temperature_2m,apparent_temperature,wind_speed_10m");
  url.searchParams.set("timezone", timezone);
  url.searchParams.set("start_date", dateWindow.startDate);
  url.searchParams.set("end_date", dateWindow.endDate);

  return {
    url,
    anchor: weatherAnchor,
    timezone,
    timezoneMode,
    ...dateWindow,
    cacheKey: buildCacheKey({
      anchor: weatherAnchor,
      timezone,
      startDate: dateWindow.startDate,
      endDate: dateWindow.endDate,
    }),
  };
}

async function fetchJsonWithTimeout(url, options = {}) {
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : FETCH_TIMEOUT_MS;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) {
      throw new Error(`Weather failed with status ${response.status}`);
    }

    // Await here: the time limit must also cover reading the answer.
    return await response.json();
  } finally {
    clearTimeout(timeout);
  }
}

function emptyWeatherForDates(dates) {
  return dates.reduce((accumulator, date) => {
    accumulator[date] = null;
    return accumulator;
  }, {});
}

function cloneWeatherResult(result, meta = {}) {
  return Object.fromEntries(
    Object.entries(result || {}).map(([date, weather]) => [
      date,
      weather && typeof weather === "object"
        ? {
            ...weather,
            source: weather.source || "open-meteo",
            fetched_at: meta.fetchedAt || weather.fetched_at || null,
            stale: Boolean(meta.stale),
            confidence: meta.confidence || weather.confidence || "medium",
          }
        : weather,
    ]),
  );
}

function readWeatherCode(daily = {}, index) {
  const weatherCodes = daily.weathercode || daily.weather_code || [];
  return weatherCodes[index];
}

function normalizeTimezoneResolution(payload, request) {
  if (!request || request.timezoneMode !== "auto") {
    return null;
  }

  const timezone = typeof payload?.timezone === "string" ? payload.timezone.trim() : "";
  if (!isValidIanaTimezone(timezone)) {
    return null;
  }

  const resolution = {
    timezone,
    timezone_source: "weather_provider_auto",
  };
  if (Number.isFinite(payload.utc_offset_seconds)) {
    resolution.utc_offset_seconds = payload.utc_offset_seconds;
  }
  if (typeof payload.timezone_abbreviation === "string" && payload.timezone_abbreviation.trim()) {
    resolution.timezone_abbreviation = payload.timezone_abbreviation.trim();
  }
  return resolution;
}

function describeSkyAndWarmth(code, maxTemp) {
  return {
    condition: summarizeWeather(code),
    maxTemp,
    hot: typeof maxTemp === "number" && maxTemp >= 30,
    pleasant: typeof maxTemp === "number" && maxTemp >= 18 && maxTemp < 30,
    rawCode: code,
  };
}

const HOURS_PER_DAY = 24;
const HOURLY_COLUMNS = {
  weather_code: (value) => Number.isInteger(value) && value >= 0 && value <= 99,
  precipitation_probability: (value) => Number.isFinite(value) && value >= 0 && value <= 100,
  temperature_2m: (value) => Number.isFinite(value),
};

const finiteOrNull = (value) => (Number.isFinite(value) ? value : null);

// One list per requested date, indexed by local hour. An hour with any bad
// value is left out, so nobody can read half of it. Feels-like and wind may be
// unknown on their own: they only sharpen the reading.
function readHourlyRows(payload, requestedDates) {
  const hourly = payload?.hourly;
  const rows = Object.fromEntries(requestedDates.map((date) => [date, []]));
  if (!Array.isArray(hourly?.time)) return rows;

  hourly.time.forEach((time, index) => {
    const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):00$/.exec(typeof time === "string" ? time : "");
    if (!match || !Object.hasOwn(rows, match[1])) return;
    const values = Object.entries(HOURLY_COLUMNS).map(([column, isValid]) => {
      const value = hourly[column]?.[index];
      return isValid(value) ? value : null;
    });
    if (values.includes(null)) return;
    const [code, rainChance, temp] = values;
    rows[match[1]][Number(match[2])] = {
      code,
      rainChance,
      temp,
      feelsLike: finiteOrNull(hourly.apparent_temperature?.[index]),
      wind: finiteOrNull(hourly.wind_speed_10m?.[index]),
    };
  });
  return rows;
}

function toLocalMs(instant, timezone) {
  const parts = datePartsInTimezone(instant, timezone);
  return parts ? Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute) : null;
}

/**
 * The date and hour at the place, or null when the local time is not certain.
 * The provider labels its rows with its own offset, so that offset picks the
 * row; the timezone must agree with it (within a clock change).
 */
function resolveLocalHour({ timezone, utcOffsetSeconds }, clock) {
  if (!isValidIanaTimezone(timezone)) return null;
  const instant = readClockInstant(clock);
  const zoneMs = instant ? toLocalMs(instant, timezone) : null;
  if (zoneMs === null) return null;
  const rowMs = Number.isFinite(utcOffsetSeconds) ? instant.getTime() + utcOffsetSeconds * 1000 : zoneMs;
  if (Math.abs(rowMs - zoneMs) > 61 * 60 * 1000) return null;
  const date = new Date(rowMs).toISOString().slice(0, 10);
  if (date !== new Date(zoneMs).toISOString().slice(0, 10)) return null;
  return { date, hour: new Date(rowMs).getUTCHours() };
}

// Drizzle, rain, snow, showers and thunder.
const isWetCode = (code) => code >= 51;

/**
 * The same weather object for the hours that are left of today. Null when the
 * whole day is left or any remaining hour is unknown: then the daily values stand.
 */
function weatherForRestOfDay(weather, rows, hour) {
  if (!weather || hour < 1) return null;
  const wholeDay = Array.from({ length: HOURS_PER_DAY }, (_, index) => rows?.[index]);
  const passed = wholeDay.slice(0, hour);
  const left = wholeDay.slice(hour);
  if (!left.every(Boolean)) return null;

  const passedKnown = passed.every(Boolean);
  const maxTemp = Math.max(...left.map((row) => row.temp));
  const warmestIsAhead = passedKnown && passed.every((row) => row.temp <= maxTemp);
  const dryUntilNow = passedKnown && !passed.some((row) => isWetCode(row.code));
  // Null when any hour ahead is unknown.
  const highestAhead = (key) => (left.some((row) => row[key] === null) ? null : Math.max(...left.map((row) => row[key])));
  return {
    ...weather,
    // The most severe hour, as the provider's own daily code.
    ...describeSkyAndWarmth(Math.max(...left.map((row) => row.code)), maxTemp),
    minTemp: Math.min(...left.map((row) => row.temp)),
    precipitationProbabilityMax: Math.max(...left.map((row) => row.rainChance)),
    // Whole-day figures stay only when they still describe the hours ahead.
    precipitationSum: dryUntilNow ? weather.precipitationSum : null,
    apparentTempMax: highestAhead("feelsLike") ?? (warmestIsAhead ? weather.apparentTempMax : null),
    windSpeedMax: highestAhead("wind") ?? weather.windSpeedMax,
    uvIndexMax: null,
    remainingFromHour: hour,
  };
}

function normalizeWeatherPayload(payload, requestedDates, fetchedAt, options = {}) {
  const result = {};
  const daily = payload?.daily || {};
  const times = daily.time || [];
  const maxTemps = daily.temperature_2m_max || [];
  const minTemps = daily.temperature_2m_min || [];
  const precipProbability = daily.precipitation_probability_max || [];
  const precipSum = daily.precipitation_sum || [];
  const windMax = daily.wind_speed_10m_max || [];
  const uvMax = daily.uv_index_max || [];
  const apparentMax = daily.apparent_temperature_max || [];
  const current = payload?.current || {};
  const dateSet = new Set(requestedDates);
  const timezoneResolution = normalizeTimezoneResolution(payload, options.request);

  times.forEach((date, index) => {
    if (!dateSet.has(date)) {
      return;
    }

    const code = readWeatherCode(daily, index);
    const temp = maxTemps[index];
    const minTemp = minTemps[index];
    const apparentTemp = apparentMax[index];
    const precipitationProbabilityMax = precipProbability[index];
    const precipitationSum = precipSum[index];
    const windSpeedMax = windMax[index];
    const uvIndexMax = uvMax[index];

    result[date] = {
      ...describeSkyAndWarmth(code, temp),
      minTemp,
      currentTemp: typeof current.temperature_2m === "number" ? current.temperature_2m : null,
      currentCode: typeof current.weather_code === "number" ? current.weather_code : null,
      isDay: typeof current.is_day === "number" ? current.is_day === 1 : null,
      precipitationProbabilityMax:
        typeof precipitationProbabilityMax === "number" ? precipitationProbabilityMax : null,
      precipitationSum: typeof precipitationSum === "number" ? precipitationSum : null,
      windSpeedMax: typeof windSpeedMax === "number" ? windSpeedMax : null,
      uvIndexMax: typeof uvIndexMax === "number" ? uvIndexMax : null,
      apparentTempMax: typeof apparentTemp === "number" ? apparentTemp : null,
      source: "open-meteo",
      fetched_at: fetchedAt,
      stale: false,
      confidence: "medium",
      ...(timezoneResolution ? { timezone_resolution: timezoneResolution } : {}),
    };
  });

  return result;
}

// After the cache read, never before: one cached answer serves many hours.
function presentWeather({ entry, stale }, request, clock) {
  const result = cloneWeatherResult(entry.items, {
    fetchedAt: entry.fetchedAtIso,
    stale,
    confidence: stale ? "stale" : "medium",
  });
  const local = resolveLocalHour({
    timezone: request.timezoneMode === "explicit" ? request.timezone : entry.timezone,
    utcOffsetSeconds: entry.utcOffsetSeconds,
  }, clock);
  const remaining = local ? weatherForRestOfDay(result[local.date], entry.hourly[local.date], local.hour) : null;
  if (remaining) result[local.date] = remaining;
  return result;
}

async function readWeatherEntry(request, options) {
  const now = Date.now();
  const cached = cache.get(request.cacheKey);
  if (cached && now - cached.fetchedAt < CACHE_TTL_MS) {
    return { entry: cached, stale: false };
  }

  if (inFlight.has(request.cacheKey)) {
    return inFlight.get(request.cacheKey);
  }

  const fetcher = options.fetchWeatherJson || fetchJsonWithTimeout;
  const promise = (async () => {
    try {
      const payload = await fetcher(request.url, { timeoutMs: options.timeoutMs });
      const fetchedAt = new Date().toISOString();
      const entry = {
        fetchedAt: Date.now(),
        fetchedAtIso: fetchedAt,
        items: normalizeWeatherPayload(payload, request.dates, fetchedAt, { request }),
        hourly: readHourlyRows(payload, request.dates),
        timezone: typeof payload?.timezone === "string" ? payload.timezone.trim() : null,
        utcOffsetSeconds: payload?.utc_offset_seconds,
      };
      cache.set(request.cacheKey, entry);
      return { entry, stale: false };
    } catch (_error) {
      return cached && now - cached.fetchedAt < STALE_TTL_MS ? { entry: cached, stale: true } : null;
    } finally {
      inFlight.delete(request.cacheKey);
    }
  })();

  inFlight.set(request.cacheKey, promise);
  return promise;
}

/**
 * Weather by date. For today at the place the values cover the hours that are
 * left (`remainingFromHour`); every other date keeps the provider's daily values.
 * `options.clock` is the server's injected clock; without one, wall time.
 */
async function fetchWeatherForDates(dates, anchor, options = {}) {
  const request = buildWeatherUrl(dates, anchor, options);
  if (!request) {
    return {};
  }

  const reading = await readWeatherEntry(request, options);
  return reading ? presentWeather(reading, request, options.clock) : emptyWeatherForDates(request.dates);
}

function resetWeatherCache() {
  cache = new Map();
  inFlight = new Map();
}

module.exports = {
  buildWeatherUrl,
  fetchWeatherForDates,
  resetWeatherCache,
  summarizeWeather,
  isValidIanaTimezone,
};

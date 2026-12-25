/** The ways the server may know a place's timezone well enough to say what day and hour it is there. */
export const TRUSTED_TIMEZONES = new Set(["resolver_attested", "derived_from_weather_provider", "coordinate_boundary"]);

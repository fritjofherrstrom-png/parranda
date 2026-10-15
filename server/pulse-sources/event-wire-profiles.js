"use strict";

/**
 * Wire profiles: how a publishing platform shapes its public event records.
 *
 * A profile describes a platform, not a city. Every library on the Danish
 * DPL CMS publishes the same `/api/v1/events` shape; every headless WordPress
 * site with the same ACF event fields embeds the same Nuxt state. A reviewed
 * manifest row binds one endpoint, its geography and its timezone to a
 * profile; the mapped provider does the rest.
 *
 * Paths are dot-separated property names; a numeric segment indexes an array.
 */

const WIRE_PROFILES = Object.freeze({
  // Danish public libraries (DPL CMS). One JSON array of upcoming events;
  // instants carry their UTC offset. Venues are library branches with a
  // street address but no coordinates.
  dpl_cms_events_v1: Object.freeze({
    payload: "json",
    records: Object.freeze({ path: "" }),
    fields: Object.freeze({
      id: "uuid",
      series: "series.uuid",
      title: "title",
      url: "url",
      start: "date_time.start",
      end: "date_time.end",
      all_day: "all_day",
      venue: "branches.0",
      street: "address.street",
      postal_code: "address.zip_code",
      locality: "address.city",
      country: "address.country",
      location_type: "address.locationType",
      status: "state",
      updated_at: "updated_at",
      tags: Object.freeze(["categories", "tags"]),
    }),
    skip_statuses: Object.freeze(["cancelled", "canceled"]),
    online_location_types: Object.freeze(["online", "virtual", "digital"]),
  }),

  // Headless WordPress event posts with an ACF `information` group, embedded
  // by a Nuxt front end. Each post lists its occurrences as floating local
  // clocks; the contact map pin is the publisher's own venue geometry.
  nuxt_wordpress_acf_events_v1: Object.freeze({
    payload: "nuxt_data",
    records: Object.freeze({ match: Object.freeze({ type: "event" }), require: "information.dates" }),
    fields: Object.freeze({
      id: "id",
      title: "title.rendered",
      url: "link",
      venue: "information.place.title",
      lat: "information.contact.location.lat",
      lng: "information.contact.location.lng",
      street_name: "information.contact.location.street_name",
      street_number: "information.contact.location.street_number",
      postal_code: "information.contact.location.post_code",
      locality: "information.contact.location.city",
      updated_at: "modified",
    }),
    occurrences: Object.freeze({ path: "information.dates", start: "start", end: "end" }),
    // A pin without a street is a city or area marker, not a venue.
    geometry_requires_any: Object.freeze(["street_name", "street_number"]),
  }),

  // Event Manager (WordPress REST), the event platform Helsingborg runs for
  // several Skåne municipalities. Its time route filters by the collection
  // window and by distance from a point, and lists each record's occasions in
  // that window as floating local clocks. `event_link` is the organiser's own
  // page when one is given; the platform has no public page per event.
  wordpress_event_manager_time_v1: Object.freeze({
    payload: "json",
    records: Object.freeze({ path: "" }),
    request: Object.freeze({
      date_params: Object.freeze({ from: "start", to: "end" }),
      geo_params: Object.freeze({ latlng: "latlng", distance_km: "distance" }),
      page_param: "page",
      per_page_param: "per_page",
      per_page: 100,
      max_pages: 5,
    }),
    fields: Object.freeze({
      id: "id",
      title: "title.rendered",
      url: "event_link",
      venue: "location.title",
      street: "location.street_address",
      postal_code: "location.postal_code",
      locality: "location.city",
      lat: "location.latitude",
      lng: "location.longitude",
      updated_at: "modified",
    }),
    occurrences: Object.freeze({
      path: "occasions",
      start: "start_date",
      end: "end_date",
      status: "status",
      skip_statuses: Object.freeze(["cancelled", "canceled", "postponed"]),
    }),
    geometry_requires_any: Object.freeze(["street"]),
  }),

  // TURID v8, a Swedish regional tourism database (Visit Värmland). Events
  // list occasions as a date plus an optional clock; `00:00:00` without an end
  // clock means no stated time. The Swedish full slug is the event's path on
  // the reviewed public site named by the row's `source_url`.
  turid_v8_events: Object.freeze({
    payload: "json",
    records: Object.freeze({ path: "data" }),
    request: Object.freeze({
      date_params: Object.freeze({ from: "from", to: "to" }),
      page_param: "page",
      per_page_param: "limit",
      per_page: 50,
      max_pages: 10,
      total_pages_path: "total_pages",
    }),
    fields: Object.freeze({
      id: "id",
      title: "title",
      url_path: "slugs.sv.full_slug",
      venue: "places.0.title",
      street: "places.0.address.street_1",
      postal_code: "places.0.address.zip_code",
      locality: "places.0.address.city",
      lat: "places.0.latitude",
      lng: "places.0.longitude",
      updated_at: "updated_at",
    }),
    occurrences: Object.freeze({
      path: "occasions",
      start_date: "date_start",
      start_time: "time_start",
      end_date: "date_end",
      end_time: "time_end",
      blank_clock_is_date: true,
    }),
    geometry_requires_any: Object.freeze(["street"]),
    // An event at several places has no single venue point.
    single_venue_path: "places",
  }),
});

function resolveWireProfile(name) {
  const key = typeof name === "string" ? name.trim().toLowerCase() : "";
  return Object.prototype.hasOwnProperty.call(WIRE_PROFILES, key) ? WIRE_PROFILES[key] : null;
}

module.exports = {
  WIRE_PROFILES,
  resolveWireProfile,
};

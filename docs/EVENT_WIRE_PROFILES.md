# Event wire profiles and reviewed venues

The `mapped_events` adapter reads public event records whose shape is set by a publishing platform, not by a city. A reviewed row in `config/reviewed-event-feeds.json` binds:

- an endpoint;
- its bounding box;
- its timezone and language;
- a `wire_profile`.

The profile (`server/pulse-sources/event-wire-profiles.js`) says where the title, times, venue, address and map pin sit in the records. City content stays in the config. The engine has no branch per city.

## Profiles

| Profile | Platform | Read from | Geometry |
|---|---|---|---|
| `dpl_cms_events_v1` | DPL CMS, the shared CMS of Danish public libraries | `/api/v1/events`, a JSON array of upcoming events with UTC-offset instants | Branch address only. Points come from the reviewed venue registry. |
| `nuxt_wordpress_acf_events_v1` | Headless WordPress event posts with an ACF `information` group, rendered by Nuxt (goteborg.com) | The `__NUXT_DATA__` state the public page embeds. One page fetch carries every listed event and occurrence. | The publisher's map pin, used only when it has street-level detail. A city or area pin stays mapless. |
| `wordpress_event_manager_time_v1` | Event Manager (WordPress REST), run by Helsingborg for nine Skåne municipalities | `/wp/v2/event/time`, asked for the window and for a radius around the anchor (rounded to about 110 m). Numbered pages, at most 5. | The venue point, used when the venue has a street address. Links are the organiser's `event_link`; the platform has no public page per event, and none is constructed. |
| `turid_v8_events` | TURID v8, a regional tourism database (Visit Värmland) | `/api/v8/events?from&to`, numbered pages until `total_pages`, at most 10. No place filter exists for events, so rows near the anchor are kept first when the row limit applies. | The first place's point, used when it has a street address. An event at several places has no single point. Links are the API's Swedish slug on the row's reviewed `source_url`. |

## Rules the adapter keeps

- **One stated slot is one event.** An occurrence list becomes one event per occurrence inside the collection window (default 8 days).
- **Explicit series grouping:** Nuxt post IDs and DPL `series.uuid` group accepted occurrences from the same publisher, title and venue into one Live row per bucket. Its `occurrences` list retains every accepted slot, identity, timezone and individual source link. Card and sheet expand that list. Matching titles alone never establish recurrence. Provider and browse limits still apply and remain reported as partial/truncated coverage.
- **Written dates before timezone conversion:** the bounded scan considers up to 5000 source slots and filters written dates before the 400-slot conversion budget. Floating clocks use the source's reviewed local day. Explicit UTC offsets retain two days of slack because written offset and venue zone can differ by up to 28 hours. The converted local-day filter stays authoritative.
- **No guessed times.** A clock is used only when the source states it. A missing or backwards end is left out, never guessed. Floating local clocks are converted in the row's IANA timezone, including clock changes.
- **Dropped records:** cancelled records and occasions, online-only records and records outside the window.
- **Date plus clock:** a profile can state an occasion as a date field and a clock field. TURID's `00:00:00` without an end clock is its "no time" value, so such an occasion stays a date.
- **Bounded fetch:** one fetch, or one query over numbered pages that share one deadline and one byte budget. Same-origin redirects only, and no provider-supplied URLs are followed. Completed pages survive a later page's failure and are reported as truncated.
- **Anchor to a third party:** only profiles whose platform filters by place receive the anchor, rounded to three decimals, with the walking radius in whole kilometres (1–10). A profile that needs the anchor is unavailable without one; it never falls back to a region-wide query.
- **Regional rows do not attest local scope.** A source covering a county or several municipalities uses an `official_regional_*` family, so a row without a point is never shown as evidence for every place in that region.
- **Body bound:** declared excessive lengths are rejected before reading, and native streams are cancelled as soon as the byte cap is exceeded.
- **Robots:** every source allows the paths used. Göteborg & Co's CMS API (`cms.goteborg.com`) is robots-excluded and is not used.
- **Unknown reuse terms:** rows stay `pulse_only` with `terms_status: "unknown"`, like the existing Barcelona and Rome rows.

## Reviewed venue registry

`config/reviewed-event-venues.json` holds points for venue addresses that a source publishes without coordinates.

- **How points are made:** `scripts/resolve-event-source-venues.js` resolves each new address once through Nominatim, at most one request per 1.1 s, stopping at the first refusal.
- **When a new point is kept:** only when exactly one result matches the source's street, house number, postcode and country inside the feed's bounding box. Existing rows with `match: house_number_and_postcode` retain their older evidence label; this change does not claim they were re-geocoded.
- **Attribution stays attached.** Events placed this way carry `venue_resolution.source: "reviewed_venue_registry"` with the ODbL licence and OpenStreetMap attribution. The point is never presented as source-owned geometry.
- **Ambiguity and identity:** conflicting points/provenance for one address resolve to no registry entry. Known source IDs bind the point to its reviewed publishers. Runtime attribution is checked against the actual registry key, coordinates, publisher and provenance, including after JSON cache replay.

This takes these fixed addresses out of the per-request venue lookup budget, which allows four new lookups per request.

Cold Live follows its original completion capability even when day composition produces no usable route. It updates the card and details without reload, does not compose a route merely to refresh Live, and never stores an unavailable day as a remembered itinerary.

Request-time discovery has a cancellable 30-second total budget within the existing 120-second Live capability. Its individual eight-second scout timeouts are unchanged. A budget failure is terminal and receives the existing short failure hold; aborted acquisition cannot populate the positive discovery cache. This leaves time for ordinary source collection and bounded venue lookup instead of spending the entire capability on sequential discovery reads.

## Adding a source

1. **Check the platform.** For a DPL library, confirm `/api/v1/events` answers and robots allows `/api/`.
2. **Add the reviewed row.** Copy an existing DPL row and change `id`, `label`, `endpoint`, `source_identity` and the municipality `bbox`. Take the bbox from the municipality's OSM boundary, never by hand.
3. **Resolve the venues once:**

   ```sh
   node scripts/resolve-event-source-venues.js --only <feed-id>
   node scripts/resolve-event-source-venues.js --only <feed-id> --write
   ```

4. **Review the diff** of `config/reviewed-event-venues.json`, then run `node --test tests/mapped-event-source-provider.test.js`.

**Next platform profiles:** Sitevision app state (`AppRegistry.registerInitialState`; Linköping, Kalmar, Sundsvall) and Deichman's Next.js state (Oslo).

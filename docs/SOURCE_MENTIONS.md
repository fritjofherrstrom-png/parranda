# Source mentions: "mentioned in N sources" (contract v1)

A stop shows which independent publications mention or list it, with links:
a quiet count on the row ("Nämnd i 2 källor"), the publishers as links in the
open stop ("Nämnd i Wikipedia · Wikivoyage"), and what each source is under
"Om platsinformationen". Display and provenance only: mentions never change
which stops a day has or their order (Hermes owns selection).

## What counts

- A mention is a page written by people about **this physical place**: an
  encyclopedia article, a travel-guide listing, a reviewed editorial article,
  later a local authority page, a local editorial or an event calendar that
  names the venue.
- **Not** a mention: map registries (OpenStreetMap, Overture, Wikidata). They
  prove a place exists. The venue's own website is not a mention either.
- One row per **publisher** (`publisher_id`). The count is of publishers, never
  pages. Wikipedia and Wikivoyage are separate editorial communities and count
  as two.
- Never ratings, ranks, review counts or "recommended by". `independence` and
  `sponsorship` are `unknown` unless a reviewed source says otherwise, and the
  UI says so.

## Producer interface (`server/place-mentions/index.js`)

```js
{ id: 'my-producer',                         // stable token, registry key
  mentionsForStop(stop, { lang, placeMedia, wikivoyage }) -> [{
    publisher_id, publisher, kind, title, url, lang, license, attribution,
    published_on, updated_on, checked_on, independence, sponsorship,
    via,                                      // 'qid' | 'name' | 'source_identity'
  }] }
```

- **Pure, synchronous, local.** No network at request time. A producer that
  needs the web does its work offline (a build script or a background worker
  writing a local store) and reads that store here.
- **Bound to the physical place.** Use `bindToStop(stop, source, { verifiedQid, knownQid })`
  from `identity.js`: a gate-verified Wikidata id equal to the source's id
  (source point within 500 m), or the exact folded name within 150 m with no
  conflicting street address and no conflicting Wikidata id. Live-event and
  structural stops get nothing. A missed mention is fine; a wrong one is not.
- `kind` ∈ `encyclopedia | travel_guide | local_authority | local_editorial |
  editorial | event_calendar`. `url` is a public https page (no query, no
  fragment, no credentials). `license` is the source's licence id or `null`
  when unknown (unknown rights are not open data; Parranda only links).
  `checked_on` is when the relation was last observed; `updated_on` /
  `published_on` are the source's own dates or `null`.
- To add a producer: write the module, append it to `PRODUCERS` (registry
  order = dedupe and display precedence), add unit and binding-negative tests.
  Nothing else changes: transport, sharing and UI are generic.

`hydrateSourceMentions(route, { lang })` runs once on the final composed day,
right after place media (`server/planner/agnostic-route-output.js`), drops any
request-supplied `source_mentions` and writes
`stop.provenance.source_mentions` (absent when there are none, never empty).

## Producers in v1

| Producer | Source | Binding | Feature switch |
|---|---|---|---|
| `reviewed-articles` | the #687 hand-reviewed corpus (`reviewed-venue-mentions.json`), carried as `provenance.venue_mentions` | exact catalog source identity (unchanged #687 rules) | always |
| `wikipedia` | the place-media record of the stop's verified QID: an article counts when the record holds a checked sv/en excerpt from the QID's own article | `qid` (place-media entity gate) | `PARRANDA_PLACE_MEDIA_DIR` |
| `wikivoyage` | offline store of See/Do/Buy/Eat/Drink listings from the English Wikivoyage dump | `qid` or `name` | `PARRANDA_WIKIVOYAGE_DIR` |

### Wikivoyage store

Built offline from the official Wikimedia dump; the server never calls
Wikivoyage:

```sh
curl -O https://dumps.wikimedia.org/enwikivoyage/latest/enwikivoyage-latest-pages-articles.xml.bz2
node scripts/build-wikivoyage-mentions.js --dump enwikivoyage-latest-pages-articles.xml.bz2 \
  --date 2026-11-01 --sha1 <from enwikivoyage-latest-sha1sums.txt> --out <dir>
PARRANDA_WIKIVOYAGE_DIR=<dir>
```

The 2026-11-01 dump gives 221,671 listings from 20,097 articles (208,117 with
coordinates, 13,554 with only a Wikidata id), 40 MB on disk in 5,789 one-degree
tiles plus 100 Wikidata buckets, built in about 30 s. Tiles load lazily, are
checked against the manifest hash and kept in a 48-tile LRU. Global by
construction: every article, no city special-casing. Text is CC BY-SA 4.0
(attribution "Wikivoyage contributors"); Parranda stores names, points and
article titles only and links to the article. The Swedish edition has almost
no structured listings (90 in the 2026-11-01 dump) and is not used.

When several articles list the place, the row names the one bound by Wikidata
id, then the article with the most listings within 3 km (the guide to this
place rather than a topical article), then the title.

## Sharing and saved days

`SourceMention` in `server/planner/published-day-fields.js`: a closed shape
with its own URL rule (`mentionUrl`), so mention links never enlarge the
route's source-witness bag. A shared stop's list must be exactly a list this
server produced for that stop: attested at hydration (bounded map keyed by the
physical binding, survives store refreshes) or re-derived now in either
reading language. Anything else refuses the share. The client reader
(`frontend/src/lib/published-day.mjs`, `shared/source-mentions.mjs`) checks the
same shape and binding; display normalisation is not certification.

A day saved before this contract keeps its `venue_mentions` disclosure.

## Next producers (not in v1)

- **Event calendars that name the venue.** Live events arrive as an async
  sidecar after composition; this needs a second hydration point where
  `live_events` is final and a re-derivation input in the shared Result.
- **Visit Sweden NAPI** (`PARRANDA_VISIT_SWEDEN_SOURCE`): the record carries
  only an API metadata URL, not a page a reader can open.
- **Catalog visit notes** (`visit_content.source_url`, 3 stops in Athens and
  Barcelona): the publisher's kind is not recorded.
- **Reviewed municipal place sources** (`trusted_source`): carry machine ids,
  not a publisher name or page; the reviewed profile would have to supply them.
- **Local web mentions** from the discovery engine: an offline worker writes a
  bound, reviewed store; a producer reads it here.
- Other Wikipedia/Wikivoyage languages: the place-media record holds sv/en only.

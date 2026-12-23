# Place significance, local kitchens and the day's clock

What makes a composed day feel like the place it is in. Three facts, each read from a source and each allowed to say
only what it knows.

## Sights (`server/place-candidates/place-significance.js`)

A map lists thousands of places and cannot say which ones people cross a continent to see. Encyclopedias can: a place
described in 31 languages is widely known. That count is the only significance signal. It is not a rating, a visitor
number or a promise that the place is open or worth it.

1. English Wikipedia's geosearch around the anchor (2.5 km) gives articles, their language counts and Wikidata ids.
   Fewer than 4 languages is not read further. A dense centre is read again in four quarters.
2. Wikidata gives each entity's kinds, whether it has ended, its coordinate and its map links.
3. A map object must state the same Wikidata id. It gives the name, the position, the hours and the address. An
   encyclopedia entry alone never becomes a stop: `knowledge_only_requires_independent_place_evidence` still holds.

`KINDS` is a closed list. A kind without words here is dropped. Gone, ruined-castle, university, station and hotel
entities are vetoed. Bridges, squares, towers, monuments and the like count as culture only from 20 languages.

| Languages | Rank | Effect |
|---|---|---|
| 45+ | 3 | first in its role |
| 20+ | 2 | ahead of lesser-known places in the same role |
| 8+ | 1 | ahead of places with no such evidence |
| fewer | 0 | as before |

Rank decides after requested coverage, never before it, and never against pins, edits, closures, chains or the walking
checks. The sum over a day is capped, so a day is not a list of the most famous places. The published stop carries
`significance: { languages, source: 'wikipedia' }`; the page says "Described in 31 languages on Wikipedia".

The source follows `PARRANDA_WIKIDATA_SOURCE` and is turned off by `PARRANDA_PLACE_SIGNIFICANCE=disabled`. Answers are
kept 14 days. A request waits at most 6 s; a later answer is kept for the next view. A failure is silent and rests the
services for 20 s. Only coordinates and Wikidata/OpenStreetMap ids leave the server.

## Local kitchens (`server/place-candidates/table-character.js`)

Read only from the source's own category (OSM `cuisine`, Overture's primary label), never from a name. A kitchen is
local when the source says regional or traditional, or names a country that contains the place's trusted time zone.
Everyday formats (burger, kebab, pizza outside Italy, fast food) come after everything else that cooks. A kitchen the source
gives to another country comes after one that says nothing. Unknown stays
unknown. Without a trusted time zone no national kitchen is called local; the city context's default zone is never used.

A day with food and another interest may walk up to 0.6 km further, and never a quarter more, to keep two meals apart.
With a street router that walk is measured on the streets: one extra route, only when two meals ended up side by side,
and the first day stands if it does not hold. When only dinner is left of today, one table is enough and the second gives
way to another place.
A day that starts today is ordered so that its table falls at lunch (11:15–14:30) or dinner (17:30–21:15) and museums
with unknown hours before evening, when the walk is no longer for it (`server/planner/mealtimes.js`). Known hours, source
windows and the order of an edited day come first.

## The day's clock (`frontend/src/lib/day-clock.mjs`)

"about 12:40" beside a stop is arithmetic: a start, the published walks and a usual stay per kind of place. The
assumption is written once above the stops. Today starts at the place's own time when the day was built. For another day
the page suggests the earliest start that puts meals at mealtimes and indoor sights in the daytime and keeps every hour
a source states. When no start does, there are no times. The server's own planning line (`arrival-estimate.js`) still
decides order and closures; the clock never changes a day. Its times decide the headings only where the planned daypart and the time
would contradict each other: 19:50 is never listed under Afternoon.

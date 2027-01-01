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
3. A map object must state the same Wikidata id. It gives the name, the hours and the address. Among several, the one
   that is the same kind of place wins, and a restaurant, shop, hotel or car park inside a sight is never the sight. An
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
checks. The sum over a day is capped, so a day is not a list of the most famous places.

A sight buys a detour in proportion to how far people travel for it, measured against the day that would do without it:
about 0.5 km for rank 1, 2 km for rank 2 and 4 km for rank 3, less on a day of few stops, and never more than about 4 km in all for three (`SIGHT_DETOUR_KM` in
`server/planner/agnostic-candidate-set.js`). The best known are placed first, so three lesser sights never add up to
the one everybody comes for. The published stop carries
`significance: { languages, source: 'wikipedia' }`; the page says "Described in 31 languages on Wikipedia".

The source follows `PARRANDA_WIKIDATA_SOURCE` and is turned off by `PARRANDA_PLACE_SIGNIFICANCE=disabled`. Answers are
kept 14 days. A request waits at most 6 s, and an answer that arrives while the map is still being read joins the day; a
later one is there for the next view. An article question left hanging for 2.5 s is asked once more. A failure is silent
and rests that place for 20 s, and every place after two in a row. An answer that lacks a part (a quarter that failed, or the
map graph replaced by the map's own lookup) is used for ten minutes and never stored. That lookup waits in the same
one-a-second queue as every place search. Only coordinates and Wikidata/OpenStreetMap ids leave the server.

## Local kitchens (`server/place-candidates/table-character.js`)

Read only from the source's own category (OSM `cuisine`, Overture's primary label), never from a name. A kitchen is
local when the source says regional or traditional, or names a country that contains the place's trusted time zone.
Everyday formats (burger, kebab, pizza outside Italy, fast food) come after everything else that cooks. A kitchen the source
gives to another country comes after one that says nothing. Unknown stays
unknown. Without a trusted time zone no national kitchen is called local; the city context's default zone is never used.

A day with food and another interest may walk up to 0.6 km further, and never a quarter more, to keep two meals apart.
A day that stays under 3 km may take all of the 0.6 km. When two tables cannot be apart within that, one table and one
more place is tried. With a street router each alternative is measured on the streets, only when two meals ended up side by
side, and the first day stands if neither holds. When only dinner is left of today, one table is enough and the second gives
way to another place.

**No more meals than a person eats** (`mealBudget` in `server/planner/day-composition-policy.js`). The rhythm sets the
number of stops before anyone knows what the places are, so where little but restaurants was found it used to become a row
of them. A day now holds at most two tables (one when only dinner is left) and one café, two when coffee was asked for. A
café may stand in for a missing table. When the rhythm's number of stops cannot be had within that, the same choice is made
again among the days that fit, one stop shorter at a time, never below two. This holds when Food is the only interest too:
the day is a coffee, a lunch and a dinner in every rhythm, and the coffee may be a café nobody asked for. An evening with
nothing but tables may name two. A day of coffee alone is left as it is, and a place the reader kept or picked always
counts as wanted. Two tables are a lunch and a dinner by their own known hours where the supply allows it.

A day that starts today is ordered so that its table falls at lunch (11:15–14:30) or dinner (17:30–21:15) and museums
with unknown hours before evening, when the walk is no longer for it (`server/planner/mealtimes.js`). Known hours, source
windows and the order of an edited day come first. In an evening a museum with unknown hours comes before the dinner rather
than after seven, also when Food is ranked first. An everyday format never carries the day's meal role past another
kitchen, whatever hours it states.

From 18:00 today is an evening, not the rest of a day: about one stop per 40 minutes until 22:45, never fewer than three
or fewer than the picks. A place that closes before a visit fits makes room for one that is open, unless the person kept it.
Places that exist only indoors and state no hours come after every other choice from 17:00. The page calls it an evening
and offers the whole of tomorrow with one press; it never moves the day by itself.

## The day's clock (`frontend/src/lib/day-clock.mjs`)

"about 12:40" beside a stop is arithmetic: a start, the published walks and a usual stay per kind of place. The
assumption is written once above the stops. Today starts at the place's own time when the day was built. For another day
the page suggests the earliest start that puts meals at mealtimes and indoor sights in the daytime and keeps every hour
a source states. When no start does, there are no times. The server's own planning line (`arrival-estimate.js`) still
decides order and closures; the clock never changes a day. Its times decide the headings only where the planned daypart and the time
would contradict each other: 19:50 is never listed under Afternoon.

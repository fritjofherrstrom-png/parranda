# App architecture and hierarchy — review and direction

**Status:** Review and proposal, written with the September 2026 tidy-up of the
modern landing and planner. It describes what exists, what the tidy-up changed,
and a speculative but concrete direction. It does not override the product
contracts in `docs/PARRANDA_ENGINE_GOALS.md` and
`docs/AGNOSTIC_ENGINE_NORTH_STAR.md`, or the surface rules in
`docs/FRONTEND_MIGRATION_CONTRACT.md`.

**Related:** `docs/ARCHITECTURE.md` (engine layers and ownership),
`docs/PRODUCT_SURFACE_GUARDRAILS.md` (the "Your day" grammar).

## 1. The app as it runs today

Three layers, of very different ages:

```text
┌──────────────────────────────────────────────────────────────────────────┐
│ Modern frontend — Astro static build + two React islands (committed dist)│
│   GET /          LandingHero       choose the day's anchor once          │
│   GET /anywhere  AnywherePlanner   the day, Live, Blitz, saved days      │
│   frontend/src/lib/*.mjs           pure view logic, unit-tested           │
│   anywhere-render-decision.js      shared honesty classifier (repo root) │
├──────────────────────────────────────────────────────────────────────────┤
│ Engine + API — Node/Express (server/)                                    │
│   POST /api/route-recommendations (+ /api/planner-status lifecycle)      │
│   POST /api/live-events   live_event_query_v1 (Live sheet scopes)        │
│   POST /api/blitz         anywhere_contextual_blitz_v1                   │
│   route-engine, planner/*, candidates/*, place-candidates/*, pulse-*     │
├──────────────────────────────────────────────────────────────────────────┤
│ Legacy frontend — index.html + script.js + styles.css (+ ux-pass1.js)    │
│   /:city, /:city?planner=open, /:city/plan  — direct links only          │
└──────────────────────────────────────────────────────────────────────────┘
```

Sizes, to make the weight visible (lines, September 2026):

| Area | File | Lines |
| --- | --- | ---: |
| Legacy client | `script.js` | 12,933 |
| Legacy styles | `styles.css` | 8,613 |
| Engine | `server/route-engine.js` | 7,307 |
| Catalog | `server/catalog.js` | 3,367 |
| HTTP composition root | `server/app.js` | 2,803 |
| Modern planner orchestrator | `frontend/src/components/AnywherePlanner.tsx` | 2,694 |
| Server i18n (mostly legacy shells) | `server/ui-i18n.js` | 1,768 |

The user journey that matters now runs entirely through the modern layer:

```text
Landing ──(typed place | curated city | position)──▶ /anywhere
   │                                                   │
   │ curated city → exact server city key              ├─ compose: /api/route-recommendations
   │ any other text → freeform place intake            ├─ Live sheet: /api/live-events
   │ position → coordinates via sessionStorage         └─ Blitz: /api/blitz
```

Since August 2026 the landing no longer routes anyone into the legacy `/:city`
shells. They survive for old links, which makes the legacy layer — roughly three
quarters of all frontend code (about 25,000 of 33,000 lines) — a maintenance
cost with almost no product traffic.

## 2. Information hierarchy on the day view

### The order a page should answer questions in

1. **Where and how?** — the anchor, the picks, the walking target (context).
2. **What is my day?** — title, honest counts, what the day did for each pick,
   whether it is source-backed, whether it is thin (the plan and its trust).
3. **How do I follow it?** — the ordered stops, the walks between them, a
   route-woven live event, and the map (the plan's geometry). On a phone the
   map's short, still overview pictures the day under its title, before the
   facts and the stops; on a wide screen the map sits beside the day.
4. **What else is near it?** — optional detour ideas (explicitly not the route).
5. **What is happening now?** — Live (weather, events) and Blitz (one next move).
6. **What did I keep?** — saved days (navigation, not content).

### What the tidy-up moved, and why

| Element | Before | After | Reason |
| --- | --- | --- | --- |
| Anchor + settings | Two stacked bars, "today" stated twice | One card: anchor row + settings row | One place answers "where and how" |
| Honesty lines | Up to four grey lines under the title, two bullet colours, duplicated facts ("external sources" + "source-backed places") | Trust line + day-shape caveats under the title; assembly caveats beside the map | What the day **contains** leads; how it was **assembled** qualifies the evidence it sits next to. Each fact is said once |
| "Local time is derived" | Engine wording | "Local time is inferred from the location" | Say what it means for the reader, not the mechanism |
| Pick coverage | Italic line at the foot of the route card | Chips under the day facts: covered / partly / not in this day; when every pick is covered, one "All picks included" chip in the facts row instead of repeating the anchor card | The user's intent is part of "what is my day"; a partial or missing pick always shows all of them |
| Estimates disclaimer | Between title and actions | Map caption | It qualifies the map and the leg numbers |
| Route line | Solid straight segments across water and buildings | A line only for a confirmed walking path; with only the stops' own coordinates the numbered pins carry the order. Then one quiet caption on the map itself, in the controls' row opposite them, says "No walking path drawn", and "About this day and map" says it in full | Honest geometry: a line claims a street path. Pins with no line read as a map that failed, and the 15 Dec 2026 audit (P2.8) found that said only inside the closed About. A caption under the frame would stand between the day's summary and its first stop and cut the ember line off the map's edge, so it sits on the map, a keepout like the controls |
| Detour dots | Always on the map, unexplained | Only while the detour list is open | No mark without its explanation |
| Woven live event | Its walk shown only inside the card | Same walk connector as every other stop | One visual grammar for the route |
| Blitz | Small link inside the collapsed Adjust panel | Visible action in the "now" zone below Live, offered only where it can answer (not after an unresolved place or a capacity refusal); its copy says "near you" only for a position anchor | A product pillar should be discoverable, and it belongs with "now" — but never as the answer to a failure it shares |
| Saved days | Above the day, pushing it down | Last on the page | Navigation after content |
| Language switch | Landing only | App bar on both pages; reopens the day as it is on screen, adjustments included, and composes it once; a near-me day hands its position over in storage | Consistent frame; switching language re-opens the same day |
| Near-me day | Asked in the build's default language; titled "A day in your position"; every adjustment asked the browser for the position again | Asks in the page's language; "A day near you"; adjustments, a rebuild and a language switch reuse the position the user chose; the browser is asked only from the explicit "Use my location" tap on a page without one | A label is the page's words, not the request's; a prompt nobody asked for, or a refusal, must not cost the day |
| Split Maps handoff | Two identical "Open part N of M in Maps" buttons before the map | A numbered sequence named by where each stretch starts and ends; only the first is primary | Part 2 is the next step of the same walk, not an alternative to part 1 |
| Unresolved place | "Couldn't compose a day for X" and a Blitz button | "Couldn't pin down X" with how to fix it and a way back | Say which absence it is; offer the step that can work |
| Stop type chip | Raw engine token ("shop", "church") for any unmapped kind | Every kind the sources publish is labelled; an unknown kind shows no chip | A raw token is never product copy |
| Curated chip | "Rom" on the English landing, and "A day in Rom" | Label follows the request language | Server-owned display label per language |
| Curated section | "Extra curated" beside the chips | "Hand-picked in" on its own line above them | Say what a visitor gets, and keep the chips on one row at 320 px |
| Landing search | Two focus rings (square inside rounded); a placeholder cut off at 320 px | One ring on the field, also after a blocked position; "e.g. Lyon or Kyoto" | Visual noise; text that fits |
| Returning visitor | No way back to the last day from the landing | "Continue · A day in …" | The planner already restores it; the landing now offers it |
| Phone day order | Map (in its own tinted card) above "About this day and map" and the stops; no stop on the first screen of an iPhone 17. Later the stops first, then the map; then (#671) a date and weather line, the facts, and the map with its caption and About before the stops | The title with Change, the picks line ("Today · Culture · Day rhythm: Balanced") with Adjust, the map's short, still overview edge to edge in the column, the facts, then the stops; "About this day and map" closes the route | The reviewed Linje prototype (30 Oct 2026): the summary reads as one unit, Change and Adjust stand one above the other, and the first stop starts on the first screen. The overview is short and takes no pan or zoom until expanded, so it never catches the thumb meant to scroll the page |
| Day facts | One monospace line, "Today · ≈ 2.5 km on foot · longest stretch 1.3 km · 4 stops", that wrapped with a separator opening the second line | Quiet chips: distance on foot, number of stops, and the selected date's forecast as one chip — the sky's icon, then the high — when the server read one for that date and it is fresh; no day word, no longest stretch | The picks line says which day ("Today", "Tomorrow", or the date of any other day) and each stop states its own walk; weather is a fact the day is planned around, shown only when it is real |
| Open stop | A card inside the line: facts and "Matches your picks" as separate lines, then Keep, Replace and Remove as outlined icon buttons, ahead of an underlined Maps link | The stop's own column, no card: one sentence on what the place is and does for the picks, its facts (address, walk, selected-day hours), then "Go there" (Maps, website) as outlined buttons and "Edit stop" (Keep, Replace, Remove) as quiet fills. The source stays in "About this place information" | A reader opens a stop to go there; changing the day comes second and should not shout. This follows the reviewed Linje prototype (30 Oct 2026). The source label is still a raw provider token ("overture"), so it stays behind the disclosure until sources carry display names |
| Adjust panel | "Let Parranda choose" on a row of its own under the rhythm scale; "Changes apply on their own" as the panel's last line; 44px-tall mood pills over three rows | "Let Parranda choose" beside the rhythm heading, still apart from the three-step scale; "The day rebuilds as you change it" under the panel heading; 36px pills with a 44px touch target | Less height for the same choices, the explanation where the panel starts, no smaller target for the thumb |
| Day page, Linje 2 (17 Nov 2026) | Title, picks line, map in a rounded frame, fact chips, "The stops, in order", then About and the detours under the line; Maps, Save and Share after them; Live, then Blitz | Compact ink title “A day in [place]” with Change place, one sentence of facts ("Five stops, about 1.3 km on foot."), the day and its sky ("Today, 5° and rain."), the day's idea in one quiet line, then the framed picks row (the whole row is Adjust). On a phone the map runs edge to edge and the ember line comes out of its lower edge, past the first daypart ("Evening") beside Follow the day, through the stations and into the Maps card. Station rows carry the place name and a quiet category badge. Opening a stop shows practical facts and actions, with the place note and its source in a further disclosure. Then Live as a departures board, the detours, Blitz, and "About this day and map" last, holding the place shortfall and Look for more places when a route is on screen | Fritjof's approved Linje 2 boards: the line is the day from map to Maps; how the day was assembled is said once, on request, after everything that can be acted on. The FOSSGIS walking credit and Fix the map stay on the map, in its attribution |

### Principles for future surfaces

1. **One fact, one place.** An honesty statement sits beside what it qualifies
   and is never repeated in a vaguer form elsewhere.
2. **Two tiers of caveat.** Day-shape limitations (thin day, few places,
   missing kinds of stop) belong in the header. Assembly limitations (estimated
   walking, external-only sources, inferred local time, partial context) belong
   in the route evidence. `day-limitations.mjs` owns the split.
3. **Visual weight follows authority.** Numbered solid markers for the route,
   numbered glow markers for a woven live event, muted dots for optional
   detours, unnumbered dots for candidates. Nothing unsequenced gets a number.
4. **Content, then context, then navigation.**
5. **Icons are decoration.** Every control has visible text or an accessible
   name; the inline SVG set in `components/shared/icons.tsx` replaces Unicode
   glyphs that render differently on every platform.
6. **Mobile first, 44 px targets, one focus contract.**
7. **Say only what is true in this state.** "Near you" only when the anchor is
   the reader's position; "your day stays as it is" only when a day is on
   screen; an action is offered only where it can answer.

## 3. Architecture observations and direction

### 3.1 Frontend

**The planner island is still a monolith.** `AnywherePlanner.tsx` owns about
fifty pieces of state, the compose lifecycle and its race guards, the
commitment ledger, Live queries, Blitz, persistence and most of the markup. The
tidy-up extracted the leaves that need no race-critical state:

```text
components/
  AnywherePlanner.tsx      orchestrator: requests, generations, ledger, render
  shared/AppBar.tsx        wordmark + language (both islands)
  shared/icons.tsx         inline SVG set
  planner/RouteMap.tsx     MapLibre (lib/route-map-style.mjs); owns its instance; route vs candidate modes;
                           keeps every stop clear of the map's own controls
                           (lib/route-map-fit.mjs); a tap on a stop's visible
                           number is that stop's (44 px targets beneath every
                           disc; numbers drawn under another disc: #531)
  planner/LiveSheet.tsx    Live explorer; receives read-only data + 3 callbacks
  planner/LiveEventSource.tsx  "via feed · destination" line, shared
  planner/copy.ts          vocabulary maps and server-reason sentences
  planner/types.ts         response shapes the planner reads
```

`LiveSheet` shows the pattern worth repeating: the rule "the Live sheet can never
change the day" is now structural — the component is not handed anything that
could — and the contract test checks both the component and the props it gets.

Proposed next steps, in order:

1. **A day view-model.** Move the remaining derivations — header meta, pick
   coverage, caveat tiers, timeline items with their walks, the woven event —
   into a pure `lib/day-view.mjs`, unit-tested without a DOM, the way
   `pulse-view.mjs` already works for Live.
2. **Hooks by concern.** `usePlannerCompose` (execute, restore, follow-ups,
   retention), `useCommitmentLedger` (commit, release, applied snapshot),
   `useLiveExplorer` (scope queries and retries), `useBlitz`. The race tests in
   `planner-commitment-races.test.mjs` and friends are the safety net; they
   already test behaviour through the mounted component.
3. **Sections.** `DayHeader`, `StopTimeline`, `DetourIdeas`, `LiveCard`,
   `BlitzCard`, `SavedDays`, each rendering from the view-model.
4. **Small UI primitives.** The same long class strings recur for eyebrows,
   chips, segmented controls and notice cards; a handful of primitives in
   `components/ui/` would make the design system explicit.

**October 2026 ("Linje" redesign):** steps 3 and 4 are done for the markup.
The planner renders `AnchorCard`, `DayHeader`, `StopLine`, `CandidateAreas`,
`LiveCard`, `BlitzCard` and `SavedDays` from `components/planner/`, with
primitives in `components/shared/ui.tsx`; the orchestrator keeps every
request, race guard and ledger write and hands the pieces its own functions by
name. Steps 1 and 2 (the day view-model and the hooks split) remain the next
work. The same change moved the frontend to Tailwind 4 and Astro 7; see
`frontend/README.md` for the stack and the design tokens.

The landing no longer lists hand-picked cities (October 2026). The list read
as a menu of the only places Parranda works, which is the opposite of the
any-place product. The city registry still drives inline completion and
routes an exact registered name to its citypack.

**Source-text pins make refactors expensive.** Many contract tests assert that
exact source strings exist (`assert.match(source, /…/)`). They caught real
regressions, but this tidy-up had to re-point a dozen of them. Suggested rule:
keep source pins for *must-never-exist* invariants (no raw engine tokens, no
jargon, no mutators in the Live sheet), and express *must-happen* behaviour
through the mounted harness, which survives restructuring.

**Two i18n systems.** The modern islands use inline `t(sv, en)` pairs; the
server has `ui-i18n.js` for the legacy shells, and also returns some localized
strings (weather headline and pitch, city labels). That is workable for two
languages. Before a third, decide one owner per string: either the server
returns tokens and facts and the client owns copy, or the server owns copy for
everything it composes. Mixed ownership is where "Rom" on an English page came
from.

**Legacy retirement is the biggest simplification available.** Following the
surface-migration rule in `FRONTEND_MIGRATION_CONTRACT.md`:

1. Give the modern planner a curated-city Blitz adapter and recognized-city
   commitment handling (the two things it still hides in curated mode).
2. Redirect `/:city?planner=open` and `/:city/plan` to `/anywhere?city=…`,
   preserving `lang`.
3. Delete `script.js`'s dead `anywhereMode` branches, then the legacy shells and
   their assets. (The unused `landing-proof` page is already gone from the
   Astro build.)
   `landing.html` goes too: the retired landing's template is still read into
   `landingShellTemplate` at startup, but nothing renders it (a test still pins
   its asset URLs).

### 3.2 Server

**`server/app.js` is the composition root and the route file at once.** It wires
the seams (place resolver, loaders, event supply, source catalog), renders the
legacy shells and serves every API route. The seams are the right design — they
are what keep the test suite offline. The direction is to keep `buildApp` as the
composition root and move handlers into `server/http/routes/*`
(route-recommendations, planner-status, live-events, blitz, inspect, pages).

**The "experiment" block is product contract now.** The honesty classifier, the
planner and the Live query all read fields inside
`agnostic_route_output_experiment` (promotion caps, intake, source anchor,
pinned-candidate refusals). The name says "experiment"; the dependency says
"public contract". A versioned, server-owned projection — say `day_view_v1`
with stops, walks, caveat tiers, coverage and provenance — would let diagnostics
evolve freely and give the client one stable thing to read, the same way
`live_event_query_v1` and `anywhere_contextual_blitz_v1` already do.

**City context is request-scoped.** The route engine keeps the active city in
`AsyncLocalStorage`, so interleaved requests for different cities cannot see
each other's configuration. Worth preserving through any engine split.

### 3.3 Product hierarchy (speculative)

- **Names.** The README and engine say *Pulse*; the product says *Live*. Keep
  *Live* user-facing and *Pulse* internal, and say so in the README.
- **Above the day.** A trip is a short list of dates around one place whose days
  are ordinary saved days: trip → days → stops. It grew from the saved-days list
  and has no page of its own: its board leads the planner, and the day below it
  is the same day as ever.
  - Stored by `lib/trip-store.mjs` (dates and entry ids, never a second copy of a
    day), built one day at a time by `lib/trip-compose.mjs`, shown by
    `components/planner/TripBoard.tsx`. Three trips of at most eight days.
  - The server keeps nothing. A request may carry `trip_days`; the known sights
    near the place are then shared out between the days (`server/planner/
    trip-allocation.js`) as a wish the day's own gates still decide on. Two-day
    and calm trips are planned day by day: sharing did not shorten them.
  - A place that changes day joins the new day first and leaves the old one only
    when it got in.
  - Not there yet: sharing a whole trip as one link, and a base that moves
    between towns.
- **Time on the timeline.** Dayparts are the honest granularity today. Clock
  times should appear only when the engine publishes scheduled, source-backed
  times; until then the timeline stays ordered, not scheduled.
- **The anchor stays chosen once.** With the app bar in place it is tempting to
  make the anchor card an inline place switcher. The design handoff chose "the
  anchor is chosen once, then everything is adjustment" and that keeps the
  planner free of a second form; keep it.

## 4. Suggested sequence

1. Hierarchy, honesty placement and leaf extraction (this tidy-up).
2. `lib/day-view.mjs` plus behaviour tests; retire the pins that only duplicate
   them.
3. Hooks split of `AnywherePlanner.tsx`, then sections.
4. `day_view_v1` server projection; the classifier reads it instead of
   experiment internals.
5. Curated Blitz adapter → legacy shell redirects → legacy deletion.
6. Route split of `server/app.js`.

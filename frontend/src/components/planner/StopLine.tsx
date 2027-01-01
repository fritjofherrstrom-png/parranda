import { stopTitle, stopTitleText } from "../../../../shared/readable-name.mjs";
import { createPortal } from "react-dom";
import { Fragment, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { isLiveOccurrenceId, liveStopChoiceId } from "../../lib/live-stop-choice.mjs";
import { stopIdentity as changeStopIdentity } from "../../lib/day-change.mjs";
/**
 * THE ROUTE as a line ("Linje"): every core stop is a station on one route-
 * coloured line, the walk INTO a stop is the segment above it, daypart headings
 * cross the line where that part of the day begins, and a woven live event is a
 * transfer — the Live colour, attached after the line it extends.
 *
 * It renders what the orchestrator already decided; it owns no request, no
 * race guard and no ledger. Every verb it offers (keep, dismiss, add, release)
 * is the orchestrator's own function, handed in by name.
 *
 * Grammar kept from the September tidy-up (docs/APP_ARCHITECTURE_AND_HIERARCHY.md):
 *   - the route's evidence (what the line is, what the numbers are, how the day
 *     was assembled) is stated once, in this section's About line;
 *   - daypart headings come from stop.daypart, or from the clock where the two
 *     disagree (stopDayparts), never by reordering;
 *   - detours are collapsed, dashed, and explicitly not the route.
 */
import { lineProgress } from "../../lib/line-progress.mjs";
import { eventSourceLink } from "../../lib/pulse-view.mjs";
import LiveEventTiming from "./LiveEventTiming";
import VenueMentions from "./VenueMentions";
import { normalizeVisitContent } from "../../../../shared/visit-content.mjs";
import { mapsPlaceUrl, mapsSearchNearStopUrl, mapsWalkToUrl } from "../../lib/maps-links.mjs";
import { selectedDayHoursLabel } from "../../lib/selected-day-hours.mjs";
import { hoursWorthChecking, stopArrivalNote, stopHoursUnknown, stopWebsiteUrl, stopMatchedPreferences, stopPlaceDetails, stopSignificanceLabel,
  stopRowKindLabel, stopSourceLabel } from "../../lib/stop-card-facts.mjs";
import { stopReservationLabel, stopVisitFactLines } from "../../lib/visit-facts.mjs";
import { walkingDistanceLabel, walkingLegDistanceLabel, type RouteContextSuggestion } from "../../lib/route-context-view.mjs";
import {
  CalendarIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  ExternalIcon,
  HalfCircleIcon,
  KeepIcon,
  LocationIcon,
  MinusIcon,
  PlusIcon,
  RouteIcon,
  ShuffleIcon,
  TrashIcon,
  UndoIcon,
  SightIcon,
  TicketIcon,
  WalkIcon,
  WheelchairIcon,
} from "../shared/icons";
import {
  busyButton,
  buttonClass,
  choiceOn,
  controlPill44,
  dataLine,
  Eyebrow,
  ExternalLinkText,
  inlineLinkTarget,
  labelChip,
  pressable,
} from "../shared/ui";
import { DAYPART_LABELS, label, partialPreferenceLabels, pickLabel, type Lang, type Translate } from "./copy";
import { canCommitTo, type Commitments } from "./commitments";
import StopCategory, { stopCategoryLabel } from "./StopCategory";
import type { PositionSession } from "./useFollowPosition";
import WalkingContinuation from "./WalkingContinuation";
import { localScriptLang } from "../../lib/local-script.mjs";
import { normalizeStopAbout, normalizeStopMedia, normalizeStopSubtitle, ROW_LINE_CHARS, rowTeaser, WIDE_ROW_LINE_CHARS } from "../../lib/place-media.mjs";
import { StopPhotoFigure, StopPhotoTile } from "./StopPhoto";
import { dayClockNote, lunchGap, stopDayparts } from "../../lib/day-clock.mjs";
import { stopId, streetLine, type TimesFrom } from "../../lib/street-day.mjs";
import { ChosenEventLine, ChosenEventPanel } from "./ChosenEvent";
import SkippedStop from "./SkippedStop";
import TimesFromNow from "./TimesFromNow";
import type { StreetDay } from "./useStreetDay";
import StopAbout from "./StopAbout";
import DayCredits from "./DayCredits";

type Leg = { km: number | null; minutes: number | null };

const NO_NEW_STOPS: ReadonlySet<string> = new Set();
/** A day that is not today's: nothing is skipped and its times are the plan's. */
const NOT_TODAY: StreetDay = { today: false, skipped: new Set(), timesFrom: null, placeNow: () => null, setSkipped: () => {}, setTimesFrom: () => {} };

/**
 * A status beside a stop's name or kind (Kept, Closed today, New, You're
 * here): `labelChip`'s shape in a tone of its own. A status, never a control.
 */
const statusChip = (tone: string) =>
  `inline-flex items-center gap-1 rounded-parranda-tag bg-parranda-fill px-2 py-0.5 text-13 font-semibold leading-snug ${tone}`;

/**
 * The open stop's edits (Keep, Replace, Remove): the quiet tone's words with
 * their signs, written out so all three fit one row at phone width (a 6px gap
 * to the sign, no gap between words; each word's own fill keeps them apart
 * under the pointer). Remove, the one edit that only takes away, sits in a
 * quieter ink that comes up to full ink under the pointer (never clay text on
 * the hover fill: that falls under 4.5:1 in day mode).
 */
const editAction =
  `inline-flex min-h-11 items-center gap-1.5 rounded-parranda-btn px-2 text-13 font-bold ${pressable} aria-disabled:opacity-60 aria-busy:cursor-progress hover:bg-parranda-fill active:bg-parranda-fill-strong`;
const editQuiet = `${editAction} text-parranda-ink`;
const editRemove = `${editAction} text-parranda-ink-muted hover:text-parranda-ink`;

/** The same place on another day of the trip: the days unfold under the words. */
function MoveStop({ t, name, days, pending, onMove }: { t: Translate; name: string; days: { dateIso: string; label: string }[]; pending: boolean; onMove: (dateIso: string) => void }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  return <>
    <button type="button" aria-expanded={open} aria-controls={listId} onClick={() => setOpen(!open)} className={editQuiet}>
      <CalendarIcon className="h-4 w-4" />
      {t("Annan dag", "Another day")}
    </button>
    <div id={listId} role="group" aria-label={t(`Flytta ${name} till`, `Move ${name} to`)} hidden={!open} className="order-last flex basis-full flex-wrap gap-2 pb-1 pl-2 pt-1 [&[hidden]]:hidden">
      {days.map((day) => (
        <button key={day.dateIso} type="button" {...busyButton(pending, () => { setOpen(false); onMove(day.dateIso); })} className={buttonClass("secondary", "min-h-11 px-4 text-13")}>
          {day.label.charAt(0).toUpperCase() + day.label.slice(1)}
        </button>
      ))}
    </div>
  </>;
}

/**
 * Where an open stop's backdrop starts in its list item: below the walk into
 * it and its daypart heading, so the tint begins at the stop's own row. Both
 * have fixed heights (the walk `h-11`; the heading `mt-6 h-6 mb-2`).
 */
function backdropTop(hasLeg: boolean, hasHeading: boolean): string {
  if (hasLeg && hasHeading) return "before:top-25";
  if (hasHeading) return "before:top-14";
  if (hasLeg) return "before:top-11";
  return "before:top-0";
}

/** The New-station ring's stagger: 60ms a station, in line order, never past 180ms. */
const NEW_RING_STEP_MS = 60;
const NEW_RING_MAX_DELAY_MS = 180;
/** The ring's @keyframes (styles/tailwind.css), as animationend names it. */
const RING_ONCE_ANIMATION = "parranda-ring-once";

/**
 * SHOW WHAT CHANGED. When an adjustment lands, each station whose stop carries
 * the New chip sends out one ink ring (ink: a change, not progress, which is
 * ember), one after another down the line. Per station index: the ring's delay
 * in ms, or null for no ring. Nothing rings while the day rebuilds, when nothing
 * is new, or when every station is new (a full replace: the change line already
 * says so). The current station keeps its own ember ring and takes no ink one.
 * Same input, same answer: the class and delay hold for as long as the chip
 * stands, so a re-render, an open or a close never re-applies the animation.
 */
function newStationRingDelays(
  stops: readonly any[],
  newStopIdentities: ReadonlySet<string>,
  stale: boolean,
  currentIndex: number | null,
): (number | null)[] {
  const delays: (number | null)[] = stops.map(() => null);
  if (stale || newStopIdentities.size === 0) return delays;
  // The stations the line draws: a stop without a name is not drawn.
  const stations = stops
    .map((stop, index) => ({ stop, index }))
    .filter(({ stop }) => String(stop?.label || stop?.name || "").trim());
  const isNew = (stop: any) => newStopIdentities.has(changeStopIdentity(stop) ?? "");
  if (stations.length === 0 || stations.every(({ stop }) => isNew(stop))) return delays;
  let order = 0;
  for (const { stop, index } of stations) {
    if (!isNew(stop) || index === currentIndex) continue;
    delays[index] = Math.min(order * NEW_RING_STEP_MS, NEW_RING_MAX_DELAY_MS);
    order += 1;
  }
  return delays;
}

/**
 * How the day was assembled, as one line opened on request, beside the map it
 * qualifies. Every fact is still on the page (and read by assistive tech when
 * opened). How Maps walks the route is said beside the Maps action.
 */
function AboutDayAndMap({ t, lang, stops, assemblyNotes = [], routeLineIsSketch, dayContextNote }: {
  t: Translate;
  lang: Lang;
  /** The day's stops: their photo and excerpt credits close the list. */
  stops: readonly object[];
  assemblyNotes?: string[];
  routeLineIsSketch: boolean;
  dayContextNote: string | null | undefined;
}) {
  // The page's colophon: a full-width row under one hairline, closed by
  // default. Opened, it reads as two labelled parts: how the day was made,
  // then the images and text it shows.
  return (
    <details className="group border-t-line border-parranda-line-faint pb-12 pt-2">
      <summary className="flex min-h-12 w-full cursor-pointer list-none items-center justify-between gap-3 text-13 font-semibold text-parranda-ink-muted transition-colors hover:text-parranda-ink [&::-webkit-details-marker]:hidden">
        {t("Om dagen och kartan", "About this day and map")}
        <ChevronDownIcon className="h-4 w-4 shrink-0 transition-transform duration-200 ease-out group-open:rotate-180" />
      </summary>
      <div className="flex flex-col gap-3 pb-2 pt-1 text-13 leading-relaxed text-parranda-ink-meta">
        <div className="flex flex-col gap-1.5">
          <Eyebrow>{t("Så gjordes dagen", "How this day was made")}</Eyebrow>
          <ul className="flex flex-col gap-1.5">
            {assemblyNotes.map((note) => <li key={note}>{note}</li>)}
            {routeLineIsSketch && <li>{t("Kartan visar stoppen. Gångvägen är ännu inte bekräftad.", "The map shows the stops. The walking path is unconfirmed.")}</li>}
            <li>{t("Avstånd och gångtider är uppskattningar.", "Distances and walking times are estimates.")}</li>
            {dayContextNote && <li>{dayContextNote}</li>}
          </ul>
        </div>
        <DayCredits stops={stops} t={t} lang={lang} />
      </div>
    </details>
  );
}

export default function StopLine({
  t,
  lang,
  stale,
  newStopIdentities = NO_NEW_STOPS,
  routeLineIsSketch,
  dayContextNote,
  dayDate = null,
  placeNow = null,
  planHours = null,
  finishShown = false,
  street = NOT_TODAY,
  assemblyNotes = [],
  split,
  routeStops,
  legForStop,
  startLeg,
  finishLeg,
  anchorIsPosition,
  walkingDestination = null,
  continuationAllowed = false,
  mapsPlaceContext,
  expandedStopKey,
  setExpandedStopKey,
  expandedCandidateKey,
  setExpandedCandidateKey,
  commitments,
  confirmedLiveKeepIds = [],
  selected,
  releaseCommitment,
  keepStop,
  dismissStop,
  removeStop,
  moveDays = [],
  moveStop,
  editPending = false,
  commit,
  eveningEvent,
  selectedDate,
  dayOffset,
  follow,
  following,
  canFollowToday,
  onToggleFollow,
  routeContextSuggestions,
  detoursOpen,
  actions = null,
  addPlace = null,
  continuesFromMap = false,
  notes = null,
  detoursHost = null,
  aboutHost = null,
  setDetoursOpen,
}: {
  t: Translate;
  lang: Lang;
  stale: boolean;
  /** Stops the last adjustment added, using the change summary's place/occurrence identity. */
  newStopIdentities?: ReadonlySet<string>;
  routeLineIsSketch: boolean;
  dayContextNote: string | null | undefined;
  /** The day's date and the place's local time when it was built: what the times start from. */
  dayDate?: string | null;
  placeNow?: string | null;
  /** The hours the traveller gave the day, as the server planned with them. */
  planHours?: { plan_start?: string; plan_end?: string } | null;
  finishShown?: boolean;
  /** What the reader does with today's line, on this device only (useStreetDay). */
  street?: StreetDay;
  /** Where the places came from and how the day sits on the clock. */
  assemblyNotes?: string[];
  split: { core: any[]; woven: any[] };
  routeStops: any[];
  legForStop: (stop: any) => Leg | null;
  startLeg?: (Leg & { label: string }) | null;
  finishLeg?: (Leg & { label: string }) | null;
  anchorIsPosition?: boolean;
  walkingDestination?: { lat?: number; lng?: number; label?: string | null } | null;
  continuationAllowed?: boolean;
  mapsPlaceContext: string | null | undefined;
  expandedStopKey: string | null;
  setExpandedStopKey: (key: string | null) => void;
  expandedCandidateKey: string | null;
  setExpandedCandidateKey: (key: string | null) => void;
  commitments: Commitments;
  confirmedLiveKeepIds?: string[];
  selected: string[];
  releaseCommitment: (identity: string) => void;
  keepStop: (identity: string, stopLabel: string) => void;
  dismissStop: (identity: string, stopLabel: string) => void;
  removeStop: (identity: string, stopLabel: string) => void;
  /** The trip's other days, when a place can go there. */
  moveDays?: { dateIso: string; label: string }[];
  moveStop?: (identity: string, stopLabel: string, dateIso: string) => void;
  editPending?: boolean;
  commit: (identity: string, kind: "exclude" | "pin", commitLabel: string, liveAction?: "remove" | "replace") => void;
  eveningEvent: any;
  selectedDate: string | null | undefined;
  dayOffset: number;
  follow: PositionSession;
  following: boolean;
  canFollowToday: boolean;
  onToggleFollow: () => void;
  routeContextSuggestions: RouteContextSuggestion[];
  detoursOpen: boolean;
  /** The walk's Maps card, Save and Share: where the line ends. */
  actions?: ReactNode;
  /** "Add a place you want to see": the line's own last row. */
  addPlace?: ReactNode;
  /** A phone: the map stands right above, so the line starts at its edge. */
  continuesFromMap?: boolean;
  /** What the reader changed (the last edit and its Undo, the standing choices): rows beside the line, above the first station. */
  notes?: ReactNode;
  /** Where the detours and About render below Live and Blitz (Linje 2). */
  detoursHost?: HTMLElement | null;
  aboutHost?: HTMLElement | null;
  setDetoursOpen: (update: (cur: boolean) => boolean) => void;
}) {
  const legLabel = (leg: Leg) =>
    `${leg.minutes != null ? `${leg.minutes} min` : ""}${leg.minutes != null && leg.km != null ? " · " : ""}${leg.km != null ? walkingLegDistanceLabel(leg.km, lang) : ""}`;
  // About when the day reaches each stop, or null (lib/day-clock.mjs). The
  // stops and the legs are the published day's own; nothing is asked of a source.
  // A Live stop has its own hour, so no others are estimated around it.
  // A stop skipped today, or times counted from now, changes the line's walks
  // and times on this device and nothing else (lib/street-day.mjs).
  const publishedLegs = split.core.map((stop: any) => (routeStops.indexOf(stop) === 0 ? null : legForStop(stop)));
  const lineFrom = (timesFrom: TimesFrom | null) => streetLine({
    core: split.core, live: split.woven.length > 0, legs: publishedLegs, startLeg,
    date: dayDate, now: placeNow, planHours, skipped: street.skipped, timesFrom,
  });
  const line = lineFrom(street.timesFrom);
  const { plan, clock, lead: leadLeg } = line;
  const retimed = clock !== null && "hours" in clock ? clock : null;
  // A day without a table still meets lunchtime. Said where it happens; Maps knows what is there.
  const lunch = lunchGap(split.core, clock);
  const lunchUrl = lunch && mapsSearchNearStopUrl("lunch", split.core[lunch.before - 1]);
  const isSkipped = (stop: any) => street.skipped.has(stopId(stop));
  const skipButton = (stop: any, skipped: boolean) => (
    <button type="button" onClick={() => street.setSkipped(stopId(stop), !skipped)} className={editQuiet}>
      {skipped ? <UndoIcon className="h-4 w-4" /> : <MinusIcon className="h-4 w-4" />}
      {skipped ? t("Ta med igen", "Put it back") : t("Hoppa över i dag", "Skip today")}
    </button>
  );
  // Read as each station reads its heading below: the first one always opens its daypart.
  // Times counted anew start from the headings the plan had.
  const dayparts = stopDayparts(stopDayparts(split.core, plan).map((daypart) => ({ daypart })), clock);
  const opensWithDaypart = Boolean(dayparts[0] && label(DAYPART_LABELS, dayparts[0], lang));

  // SCROLL STABILITY. Opening a stop closes the one that was open; when that
  // one sat above, its panel (photo, words, actions: easily 650px) left the
  // page and the tapped row jumped up and off the screen. The tap records
  // where its row stood; after React has laid out the new state, before
  // paint, the page scrolls by however far the row moved, so it stays under
  // the finger. Then the opened stop is brought into view only as far as it
  // must ("nearest"), smoothly unless the reader asked for less motion.
  // At the top of the page there is nothing to scroll back into: closing a
  // stop above can still move the tapped row up. Then every item the page
  // could not hold starts where it stood and glides to its new place (FLIP),
  // so nothing jumps; the opened stop is brought into view after the glide.
  // Under reduced motion the items settle at once, without the glide.
  const rowRefs = useRef(new Map<string, HTMLButtonElement>());
  const rowAnchor = useRef<{ key: string; top: number; opening: boolean; items: Map<Element, number> } | null>(null);
  useLayoutEffect(() => {
    const anchor = rowAnchor.current;
    rowAnchor.current = null;
    if (!anchor) return;
    const row = rowRefs.current.get(anchor.key);
    if (!row || !row.isConnected) return;
    const moved = row.getBoundingClientRect().top - anchor.top;
    if (Math.abs(moved) >= 1) window.scrollBy({ top: moved, left: 0, behavior: "instant" });
    const reduce = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const glides: Animation[] = [];
    if (!reduce) {
      // The opened stop and everything after it move as one block, by the
      // opened stop's own offset: its new panel is part of that block, so
      // no row below is ever drawn over the photo while the glide runs. On
      // a plain open (nothing closed above) that offset is 0 and nothing
      // glides: the rows below take their place under the panel's fade.
      // The line's own item (a direct child of the list) that holds the row.
      let openedItem: Element | null = anchor.opening ? row : null;
      while (openedItem && openedItem.parentElement && !anchor.items.has(openedItem)) openedItem = openedItem.parentElement;
      if (openedItem && !anchor.items.has(openedItem)) openedItem = null;
      const blockDy = openedItem && anchor.items.has(openedItem)
        ? anchor.items.get(openedItem)! - openedItem.getBoundingClientRect().top
        : null;
      for (const [item, before] of anchor.items) {
        if (!item.isConnected || typeof (item as HTMLElement).animate !== "function") continue;
        const inBlock = openedItem != null && blockDy != null &&
          (item === openedItem || Boolean(openedItem.compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING));
        const dy = inBlock ? blockDy! : before - item.getBoundingClientRect().top;
        if (Math.abs(dy) < 1) continue;
        glides.push((item as HTMLElement).animate(
          [{ transform: `translateY(${dy}px)` }, { transform: "translateY(0)" }],
          // A long way gets a little longer and an even curve, so no single
          // frame carries the item far; never past ~340ms.
          { duration: Math.min(340, 200 + Math.abs(dy) * 0.2), easing: "cubic-bezier(0.45, 0, 0.2, 1)" },
        ));
      }
    }
    if (!anchor.opening) return;
    const item = row.closest("li");
    if (!item || typeof item.scrollIntoView !== "function") return;
    const reveal = () => { if (item.isConnected) item.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" }); };
    if (glides.length) Promise.allSettled(glides.map((glide) => glide.finished)).then(reveal);
    else reveal();
  }, [expandedStopKey]);

  /** Where each item of the line stood when a row was tapped. */
  const lineItemTops = (from: Element) => {
    const list = from.closest("ol");
    const tops = new Map<Element, number>();
    if (list) for (const child of Array.from(list.children)) tops.set(child, child.getBoundingClientRect().top);
    return tops;
  };

  // The orchestrator owns one opt-in location session. This line only reads
  // it for today's stations; the map can also orient a future-day reader.
  const canFollow = follow.supported && canFollowToday;
  const progress = following && follow.state.status === "tracking" && follow.state.position.accuracy <= 120
    ? lineProgress(split.core.map((stop: any) => (isSkipped(stop) ? null : stop)), follow.state.position)
    : null;
  const currentIndex = progress?.state === "at" ? progress.index : progress?.state === "toward" ? progress.next : null;
  const coreName = (index: number) => stopTitleText(split.core[index], lang);
  const newRingDelays = newStationRingDelays(split.core, newStopIdentities, stale, currentIndex);
  // RANG ONCE. The ink ring and the ember "you are here" ring are the same
  // animation in two colours, so a disc that keeps the ink ring's class when
  // it becomes current only changes colour: the browser has nothing to
  // restart, and the arrival ring never plays. So a station's ink ring is kept
  // only until it has finished: each station whose ring ended is recorded (by
  // its stop identity, never its index, so a disc remounted by a shifted
  // index cannot ring again), and its ink class and delay come off. Becoming
  // current then adds a fresh ring, which plays in ember; leaving "current"
  // brings no ink ring back. The record belongs to one set of New stops on
  // a settled day: a rebuild (stale) or another set starts it again, while a
  // re-render that only re-creates the same set keeps it. Under reduced
  // motion no ring plays and none ends: nothing is recorded, and the classes
  // stay inert.
  const ringKey = stale ? "" : [...newStopIdentities].sort().join("\n");
  const [rangOnce, setRangOnce] = useState<{ key: string; ids: ReadonlySet<string> }>(() => ({ key: ringKey, ids: NO_NEW_STOPS }));
  if (rangOnce.key !== ringKey) setRangOnce({ key: ringKey, ids: NO_NEW_STOPS });
  const rangIds = rangOnce.key === ringKey ? rangOnce.ids : NO_NEW_STOPS;
  const recordRang = (identity: string) =>
    setRangOnce((prev) =>
      prev.key !== ringKey
        ? { key: ringKey, ids: new Set([identity]) }
        : prev.ids.has(identity)
          ? prev
          : { key: ringKey, ids: new Set([...prev.ids, identity]) });
  const followStatus = !following
    ? null
    : follow.state.status === "locating"
      ? t("Hämtar din position …", "Finding your position …")
      : follow.state.status === "denied"
        ? t("Positionen blockerades. Tillåt platsdelning för att följa dagen.", "Location was blocked. Allow location sharing to follow the day.")
        : follow.state.status === "paused"
          ? t("Positionsvisningen är pausad medan sidan är i bakgrunden.", "Location is paused while the page is in the background.")
        : follow.state.status === "unavailable"
          ? t("Din position kunde inte hämtas just nu.", "Your position couldn't be found right now.")
          : follow.state.status === "tracking" && follow.state.position.accuracy > 120
            ? t("Positionen är ungefärlig — kan inte avgöra vilket stopp du är vid.", "Your position is approximate — can't tell which stop you're at.")
          : progress?.state === "at"
            ? t(`Du är vid ${coreName(progress.index)}`, `You're at ${coreName(progress.index)}`)
            : progress?.state === "toward"
              ? t(
                  `Nästa: ${coreName(progress.next)} · ${walkingDistanceLabel(progress.toNextKm, "sv")} bort`,
                  `Next: ${coreName(progress.next)} · ${walkingDistanceLabel(progress.toNextKm, "en")} away`,
                )
              : progress?.state === "off"
                ? t("Du är inte nära rutten just nu.", "You're not near the route right now.")
                : null;

  // On the way: the sentence itself is the walk there, from where the phone is.
  const nextWalk = progress?.state === "toward" ? mapsWalkToUrl(split.core[progress.next], mapsPlaceContext) : null;
  const timesFromNow = street.today && !stale && split.woven.length === 0 && street.placeNow() !== null;

  const headingRow = opensWithDaypart || canFollow;
  /** Words stand above the first daypart, so the line runs beside them and the heading cuts it, like every later one. */
  const saidFirst = Boolean(notes || clock);
  const leadIn = Boolean(headingRow || followStatus || notes || startLeg || clock || timesFromNow || (continuationAllowed && canFollowToday && following && !stale));

  // HOW THE DAY WAS ASSEMBLED — one line, opened on request, said once where
  // the line ends: it qualifies the stops, their walks and the map above
  // them. On a phone the map's still overview stands in the day's header,
  // between the title and the facts; wide screens keep the map beside the day.
  const about = (
    <AboutDayAndMap t={t} lang={lang} stops={split.core} assemblyNotes={assemblyNotes} routeLineIsSketch={routeLineIsSketch} dayContextNote={dayContextNote} />
  );

  const detours = (routeContextSuggestions.length > 0 && (
      // One aside row, the same anatomy as Blitz beside it: a sign, a name, a
      // chevron, and its caption as one Meta line right under the row. Dashed,
      // because these ideas are explicitly not in the day.
      <div className="flex flex-col gap-2">
        <div className="flex flex-col gap-1">
          <button
            type="button"
            aria-expanded={detoursOpen}
            onClick={() => setDetoursOpen((cur) => !cur)}
            className={buttonClass("dashed", "min-h-13 w-full justify-between px-4 py-3 text-left")}
          >
            <RouteIcon className="mr-1 h-5 w-5 shrink-0 text-parranda-ink-meta" />
            <span className="min-w-0 flex-1 text-17 font-bold leading-tight text-parranda-ink">
              {routeContextSuggestions.length}{" "}
              {routeContextSuggestions.length === 1
                ? t("idé nära din rutt", "detour idea near your route")
                : t("idéer nära din rutt", "detour ideas near your route")}
            </span>
            <ChevronDownIcon className={"h-4 w-4 shrink-0 text-parranda-ink-meta transition-transform duration-200 ease-out " + (detoursOpen ? "rotate-180" : "")} />
          </button>
          <p className={`${dataLine} px-4 text-pretty`}>
            {t(
              "Fler idéer som inte ingår i dagens rutt.",
              "More ideas outside today's route.",
            )}
          </p>
        </div>
        {detoursOpen && (
          <ul className="grid gap-2 motion-safe:animate-panel-in sm:grid-cols-2">
            {routeContextSuggestions.map((stop, index) => {
              const name = stopTitleText(stop, lang);
              if (!name) return null;
              const url = mapsPlaceUrl(
                { ...stop, lat: stop.lat ?? undefined, lng: stop.lng ?? undefined },
                mapsPlaceContext,
              );
              const candidateKey = `detour:${stop.id || stop.candidate_id || stop.place_id || index}`;
              // Same id shape the composed stops use, so a pin resolves
              // against the very candidates the server already loaded.
              const candidateId = String(stop?.id ?? stop?.place_id ?? stop?.candidate_id ?? "").trim();
              const committable = canCommitTo(stop);
              const kindLabel = stopCategoryLabel(stop, lang);
              const candidatePanelId = `candidate-panel-detour-${index}`;
              const expanded = expandedCandidateKey === candidateKey;
              return (
                <li key={stop.id || stop.candidate_id || stop.place_id || name} className="rounded-parranda border-line border-dashed border-parranda-line-firm px-3.5 py-1.5">
                  <button
                    type="button"
                    aria-expanded={expanded}
                    aria-controls={candidatePanelId}
                    onClick={() => setExpandedCandidateKey(expanded ? null : candidateKey)}
                    className="flex min-h-11 w-full items-center justify-between gap-3 text-left text-15 font-bold leading-tight text-parranda-ink transition-colors hover:text-parranda-clay"
                  >
                    <span>{name}</span>
                    {expanded ? <MinusIcon className="h-4 w-4 shrink-0 text-parranda-ink" /> : <PlusIcon className="h-4 w-4 shrink-0 text-parranda-ink-meta" />}
                  </button>
                  {kindLabel && <div className="pb-1.5"><StopCategory type={stop.type} label={kindLabel} /></div>}
                  <p className={`${dataLine} pb-1.5`}>
                    {walkingDistanceLabel(stop.distance_km, lang)} {t("från", "from")} {stop.route_stop_name}
                  </p>
                  {expanded && (
                    <div id={candidatePanelId} className="mb-1.5 mt-1 border-t-line border-parranda-line-faint pt-3">
                      {/* Secondary: the page has one filled action, the walk in Maps. */}
                      {url && (
                        <a
                          href={url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className={buttonClass("secondary", "min-h-11 w-full px-4 text-13")}
                        >
                          {t("Öppna platsen i Maps", "Open place in Maps")}
                          <ExternalIcon />
                        </a>
                      )}
                      {/* Add is the same commitment as Keep, reached from
                          a candidate the day did not choose. The server
                          still has to resolve it against its own loaded
                          pool — an unhonoured pin is reported, not faked. */}
                      {candidateId && (commitments[candidateId]?.kind === "pin" || committable) && (
                        <button
                          type="button"
                          onClick={() =>
                            commitments[candidateId]?.kind === "pin"
                              ? releaseCommitment(candidateId)
                              : commit(candidateId, "pin", name)
                          }
                          // In the day: the system's one chosen fill (ink).
                          // Not yet: a quiet word that fills under the pointer.
                          className={`mt-2 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-parranda-btn px-4 text-13 ${
                            commitments[candidateId]?.kind === "pin"
                              ? `${choiceOn} hover:brightness-110`
                              : `font-bold text-parranda-ink hover:bg-parranda-fill active:bg-parranda-fill-strong ${pressable}`
                          }`}
                        >
                          <KeepIcon className="h-4 w-4" />
                          {commitments[candidateId]?.kind === "pin"
                            ? t("Med i dagen — släpp", "In my day — release")
                            : t("Lägg till i min dag", "Add to my day")}
                        </button>
                      )}
                      {(!candidateId || (commitments[candidateId]?.kind !== "pin" && !committable)) && (
                        <p className="mt-2 text-13 leading-relaxed text-parranda-ink-meta">
                          {t("Tips att utforska — platsen kan inte läggas till i den här rutten just nu.",
                            "A nearby tip — this place can't be added to this route right now.")}
                        </p>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    ));

  return (
    <section
      aria-label={t("Rutten", "The route")}
      // The stops continue the day header directly above them, so they sit
      // closer than the page's section rhythm.
      // While an adjustment rebuilds the day, the day on screen stays — never
      // a silent swap — but reads as the one being replaced: its names fade,
      // the ember line goes quiet and one soft wash slides down it again.
      data-rebuilding={stale || undefined}
      className="-mt-4 flex flex-col sm:-mt-6"
    >
      <h2 className="sr-only">{t("Stoppen i ordning", "The stops, in order")}</h2>
      {/* THE LEAD-IN: what stands between the map and the first station —
          the first daypart, Follow the day, where you are, what you just
          changed, the walk from the start. On a phone the line comes out of
          the map and runs beside all of it; rows sit in the names' column.
          Nothing renders here when there is nothing to say, so the line
          meets its first station right under the map. */}
      {leadIn && (
        <div className={"relative mb-1 flex flex-col " +
          (continuesFromMap || opensWithDaypart ? "before:pointer-events-none before:absolute before:-bottom-2 before:left-[19px] before:w-1.5 before:content-[''] " +
            // Only the phone's map band is full-bleed (below sm), so only there
            // does the line come out of it; from sm the map is a rounded card
            // and the line starts at the first daypart, as on desktop.
            (continuesFromMap ? (headingRow && !saidFirst ? "max-sm:before:-top-4 sm:before:top-[22px] " : "max-sm:before:-top-4 sm:before:top-0 ") : saidFirst ? "before:top-1 " : "before:top-[22px] ") +
            (stale ? "before:bg-parranda-line-faint " : "before:bg-parranda-ember ") : "")}>
          {/* What the day needs said, then its first part: the heading stands
              right over the stop it opens, as every later one does. */}
          {notes && <div data-day-notes="" className="flex flex-col pb-1 pl-14">{notes}</div>}
          {clock && (
            <p data-day-clock="" aria-live="polite" className={`${dataLine} pb-1 pt-1 pl-14 text-balance${stale ? " opacity-45" : ""}`}>{dayClockNote(clock, lang, { finishShown }).replace(/ (?=\d\d:\d\d\.$)/, "\u00a0")}</p>
          )}
          {headingRow && (
            <div className="stop-line-heading-row flex min-h-11 flex-wrap items-center gap-x-5 pl-14">
              {/* The daypart crosses the line as a notch cut into it (paper), not
                  an ink bar laid over it. Only the part over the line shows. */}
              {opensWithDaypart && <h3 className="type-eyebrow relative min-h-9 text-parranda-glow">
                <span aria-hidden="true" className="stop-line-daypart-crossing absolute top-1/2 h-1 w-3 translate-x-0.5 -translate-y-1/2 bg-parranda-paper" />
                {label(DAYPART_LABELS, dayparts[0], lang)}
              </h3>}
              {canFollow && (
                <button
                  type="button"
                  aria-pressed={following}
                  onClick={onToggleFollow}
                  // A word with its sign in the names' column, not a pill
                  // floating at the edge: it starts the line's own story.
                  // Following, it takes the one "chosen" fill, ink.
                  className={following
                    ? `inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-parranda-btn px-3 text-13 ${choiceOn} hover:brightness-110`
                    : buttonClass("quiet", "-ml-2 min-h-11 shrink-0 gap-1.5 px-2 text-13")}
                >
                  <LocationIcon className="h-4 w-4" />
                  {following ? t("Sluta följa", "Stop following") : t("Följ dagen", "Follow the day")}
                </button>
              )}
            </div>
          )}
          {followStatus && (
            <p className="mb-1 pl-14 text-13 font-semibold text-parranda-ink" aria-live="polite">
              {nextWalk ? (
                <a href={nextWalk} target="_blank" rel="noopener noreferrer"
                  className="inline-flex min-h-11 items-center gap-1.5 underline decoration-parranda-line-strong underline-offset-4 transition-colors hover:text-parranda-ink-soft">
                  <WalkIcon className="h-4 w-4 shrink-0" />
                  <span>{followStatus}<span className="sr-only">. {t("Gå dit i Google Maps", "Walk there in Google Maps")}</span></span>
                  <ExternalIcon className="h-3.5 w-3.5 shrink-0" />
                </a>
              ) : followStatus}
            </p>
          )}
          <WalkingContinuation t={t} stops={routeStops.filter((stop: any) => !isSkipped(stop))} follow={follow}
            enabled={continuationAllowed && canFollowToday && following && !stale} destination={walkingDestination} placeContext={mapsPlaceContext} />
          {timesFromNow && (
            <TimesFromNow t={t} street={street} line={line} stops={split.core} dayDate={dayDate} retimed={lineFrom}
              at={currentIndex === null ? null : { index: currentIndex, there: progress?.state === "at" }} />
          )}
          {leadLeg && (
            <p className={`${dataLine} flex min-h-8 flex-wrap items-center gap-x-1.5 pl-14`}>
              <WalkIcon className="h-3.5 w-3.5" />
              <span>{t(`Från ${leadLeg.label}`, `From ${leadLeg.label}`)}</span>
              <span aria-hidden="true">·</span>
              <span>{legLabel(leadLeg)}</span>
            </p>
          )}
        </div>
      )}
      {/* Core stops only, grouped under daypart headings taken from
          stopDayparts — only groups that exist render, and the engine's
          order is never changed to force a grouping. The walk INTO a stop
          comes before its daypart heading, so a heading always opens the
          part of the day it names. A woven live event is NOT an ordinary
          POI — it renders once below, as an attached route extension.
          The line itself is the list's ::before: one continuous segment
          from the first station to the last. */}
      <ol
        className={"relative flex flex-col before:pointer-events-none before:absolute before:bottom-7 before:left-[19px] before:w-1.5 before:transition-colors before:content-[''] " +
          // A list that opens with a daypart starts its line at that
          // heading's crossing mark, so the mark caps the line: the heading
          // row's stub runs on into this one (overlapping it, square-ended),
          // so the two read as one unbroken line with no seam under the row.
          (leadIn && (continuesFromMap || opensWithDaypart) ? "before:top-0 before:rounded-b-full "
            // No lead-in: on a phone the line comes straight out of the map.
            : continuesFromMap ? "max-sm:before:-top-4 max-sm:before:rounded-b-full sm:before:top-7 sm:before:rounded-full "
            : "before:top-7 before:rounded-full ") +
          (stale ? "route-redraw before:bg-parranda-line-faint" : "before:bg-parranda-ember")}
        aria-label={t("Stoppen i ordning", "The stops, in order")}
      >
        {split.core.map((stop: any, i: number) => {
          // The readable name leads; the one on the sign follows it, quieter.
          const { title: name, local: localName } = stopTitle(stop, lang);
          if (!name) return null;
          const routeNumber = routeStops.indexOf(stop) + 1;
          const skipped = isSkipped(stop);
          const leg = line.legs[i];
          const prevName = coreName(line.active.filter((index) => index < i).at(-1) ?? -1);
          const pin = mapsPlaceUrl(stop, mapsPlaceContext);
          const walkTo = mapsWalkToUrl(stop, mapsPlaceContext);
          const daypart = dayparts[i];
          const previousDaypart = i > 0 ? dayparts[i - 1] : "";
          const daypartHeading = daypart && daypart !== previousDaypart ? label(DAYPART_LABELS, daypart, lang) : null;
          const realId = String(stop?.id ?? stop?.place_id ?? stop?.candidate_id ?? "").trim();
          const hasRealId = realId.length > 0;
          const stopIdentity = hasRealId ? realId : String(i);
          const stopKey = `${stopIdentity}:${i}`;
          const panelId = `route-stop-panel-${i}`;
          const expanded = expandedStopKey === stopKey;
          const kept = commitments[stopIdentity]?.kind === "pin";
          const hoursLabel = selectedDayHoursLabel(stop?.selected_day_hours, lang);
          const hoursClosed = stop?.selected_day_hours?.status === "closed";
          const website = stopWebsiteUrl(stop);
          const placeDetails = stopPlaceDetails(stop, lang);
          const visitContent = normalizeVisitContent(stop?.visit_content);
          const media = normalizeStopMedia(stop);
          const subtitle = normalizeStopSubtitle(stop);
          // A curated visit note wins over the excerpt (the normalizer agrees).
          const about = visitContent ? null : normalizeStopAbout(stop);
          const stopKindLabel = stopRowKindLabel(stop, stopCategoryLabel(stop, lang), lang);
          const tile = Boolean(media && !expanded);
          const teaser = rowTeaser(about, subtitle, lang, stopKindLabel, tile ? ROW_LINE_CHARS : WIDE_ROW_LINE_CHARS);
          const significanceLabel = stopSignificanceLabel(stop, lang);
          const visitFacts = stopVisitFactLines(stop, lang);
          const reservationLabel = stopReservationLabel(stop, lang);
          const at = clock?.times[i] ?? null;
          const partialLabels = partialPreferenceLabels(stop, selected, lang);
          const matchedLabels = stopMatchedPreferences(stop, selected).map((key) => pickLabel(key, lang));
          const hoursUnknown = stopHoursUnknown(stop);
          // The source's "closed that day" already says more than any arrival.
          // Beside a time that keeps the opening hour, "opens later" would contradict it.
          // Times counted anew are read against the hours anew, in the same words.
          const arrivalNote = skipped ? null
            : retimed ? (!at || hoursClosed || (currentIndex != null && i < currentIndex) ? null : stopArrivalNote({ ...stop, arrival_hours: retimed.hours[i] }, lang))
            : (hoursClosed && hoursLabel) || (at && ["wait", "opens_later"].includes(stop?.arrival_hours?.status)) ? null : stopArrivalNote(stop, lang);
          const sourceLabel = stopSourceLabel(stop, lang);
          // The row badge already names the kind; the open stop repeats it only
          // when the row kept something else (a specific second-hand category).
          const panelKindLabel = placeDetails.kindLabel && placeDetails.kindLabel !== stopKindLabel ? placeDetails.kindLabel : null;
          const behind = currentIndex != null && i < currentIndex && !skipped;
          const canSkip = street.today && !behind && i >= line.from && line.active.length > 1 && stopId(stop) !== "";
          const isCurrent = currentIndex === i;
          // Put in the day from What's on: a station like the others, in the Live colour.
          const chosen = Boolean(stop?.chosen_event);
          // The station: a 32px disc with a 3px edge inside a 44px target, as
          // the map draws its markers, so list and map read as one line. Ink
          // edge on paper by default; terracotta when its stop is open (the
          // map's selected marker); ember edge with a still halo for where
          // you are; a check on a quiet edge once behind you. The last stop is
          // a station like the others: ink fill means "chosen" on this page.
          const disc = stale
            ? "border-parranda-line bg-parranda-paper text-parranda-ink-meta"
            : expanded
            ? "border-parranda-ink bg-parranda-terracotta text-parranda-on-terracotta"
            : isCurrent
              ? "border-parranda-ember bg-parranda-paper text-parranda-ink shadow-[0_0_0_4px_rgb(var(--p-color-paper)),0_0_0_6px_rgb(var(--p-color-ember))]"
              : behind || skipped
                ? "border-parranda-line-firm bg-parranda-paper text-parranda-ink-meta"
                : chosen ? "border-parranda-live bg-parranda-live text-parranda-on-live"
                : "border-parranda-ink bg-parranda-paper text-parranda-ink";
          // The ring plays once when progress reaches this station. It stays
          // on the current station in every state (open, closed, rebuilding),
          // so opening and closing the stop never takes it off and replays it.
          // A station the last adjustment changed rings once in ink as the
          // rebuilt day lands (newStationRingDelays). The class appears when
          // `stale` drops and stays, unchanged, while the New chip stands; the
          // disc keeps its element across open/close (the item's key does not
          // change), so the animation is applied once and never replays. The
          // current station's own ember ring wins. Once a New station's ring
          // has ended (rangIds), its ink class and delay are gone for good.
          const changeIdentity = changeStopIdentity(stop) ?? "";
          const isNewStation = !stale && changeIdentity !== "" && newStopIdentities.has(changeIdentity);
          const newRingDelay = changeIdentity !== "" && rangIds.has(changeIdentity) ? null : newRingDelays[i];
          // Arriving at a new station while its ink ring is still playing turns
          // that same ring ember rather than starting a second one (accepted).
          const ring = isCurrent
            ? " motion-safe:animate-ring-once"
            : newRingDelay != null
              ? " [--p-ring-rgb:var(--p-color-ink)] motion-safe:animate-ring-once"
              : "";
          const legShown = Boolean(leg && (leg.minutes != null || leg.km != null));
          const laterDaypart = Boolean(daypartHeading && i > 0);
          return (
            <li
              key={stopKey}
              // An open stop sits on a faint backdrop that starts right of the
              // line: the line and its station stay on paper, the stop's own
              // column reads as one opened thing. On the item, not the panel:
              // the panel itself stays card-free.
              className={"relative flex scroll-mt-4 flex-col" + (expanded
                ? ` before:pointer-events-none before:absolute before:-right-2 before:bottom-0 before:left-12 before:rounded-parranda before:bg-parranda-fill-faint before:content-[''] ${backdropTop(legShown, laterDaypart)}`
                : "")}
            >
              {lunch?.before === i && lunchUrl && (
                <p data-lunch="" className={`${dataLine} flex min-h-11 flex-wrap items-center gap-x-1.5 pl-14${stale ? " opacity-45" : ""}`}>
                  {t(`Lunchdags runt ${lunch.at}.`, `Lunchtime around ${lunch.at}.`)}
                  <a href={lunchUrl} target="_blank" rel="noopener noreferrer" className={`${inlineLinkTarget} font-semibold underline underline-offset-2 hover:text-parranda-clay`}>
                    {t("Sök lunch i närheten", "Find lunch nearby")}<span className="sr-only"> {t("i Google Maps", "in Google Maps")}</span>
                  </a>
                </p>
              )}
              {legShown && leg && (
                // Linje 2 board: the walk between stations as one quiet fact,
                // "9 min · 700 m". Under a kilometre in metres, to the nearest
                // hundred the estimate already has. The sign is hidden from
                // screen readers, so they hear what the numbers are: a walk,
                // and where it starts. It is the interval between two stops:
                // more room than the lines inside a stop, and a hairline from
                // the walk to the edge, so each stop reads as one unit and
                // the rule that parts them is the walk itself.
                <span className={`${dataLine} flex h-11 items-center gap-1.5 pl-14 transition-opacity${stale ? " opacity-45" : ""}`}>
                  <WalkIcon className="-ml-0.5 h-3.5 w-3.5" />
                  <span className="sr-only">
                    {prevName ? t(`Promenad från ${prevName}: `, `Walk from ${prevName}: `) : t("Till fots: ", "On foot: ")}
                  </span>
                  {leg.minutes != null && <span>{leg.minutes} min</span>}
                  {leg.minutes != null && leg.km != null ? <><span className="sr-only"> · </span><span aria-hidden="true">·</span></> : null}
                  {leg.km != null ? <span>{walkingLegDistanceLabel(leg.km, lang)}</span> : null}
                  <span aria-hidden="true" data-walk-rule="" className="ml-1 h-px min-w-6 flex-1 bg-parranda-line-faint" />
                </span>
              )}
              {/* A later daypart crosses the line with room above it; the
                  first sits right under the stops' heading. */}
              {laterDaypart && (
                <h3 className="type-eyebrow relative mb-2 mt-6 flex h-6 items-center pl-14 text-parranda-glow">
                  <span aria-hidden="true" className="absolute left-4 top-1/2 h-1 w-3 -translate-y-1/2 bg-parranda-paper" />
                  {daypartHeading}
                </h3>
              )}
              {/* The stop row is a DISCLOSURE, not an external link: tapping
                  it opens an inline panel instead of ejecting to Google Maps.
                  The Maps jump becomes a deliberate action inside the panel.
                  Its hover and press fill start right of the station (the
                  ::before), so the line and the disc stay on paper; nothing
                  in a full-width row scales. */}
              <button
                type="button"
                aria-expanded={expanded}
                aria-controls={panelId}
                ref={(el) => {
                  if (el) rowRefs.current.set(stopKey, el);
                  else rowRefs.current.delete(stopKey);
                }}
                onClick={(event) => {
                  rowAnchor.current = { key: stopKey, top: event.currentTarget.getBoundingClientRect().top, opening: !expanded, items: lineItemTops(event.currentTarget) };
                  setExpandedStopKey(expanded ? null : stopKey);
                }}
                className={"group relative flex min-h-16 w-full items-start gap-3 py-2 text-left before:pointer-events-none before:absolute before:inset-y-0 before:-right-2 before:left-12 before:rounded-parranda-btn before:transition-[background-color] before:duration-150 before:ease-out before:content-['']" +
                  (expanded ? "" : " hover:before:bg-parranda-fill-faint active:before:bg-parranda-fill")}
              >
                {/* The station stands level with the stop's name, not with the
                    middle of everything under it, so a stop with a note still
                    starts at its station: the 44px slot centred on the name's
                    first line (17px, leading-tight: (44 - 21.25) / 2 ≈ 11px).
                    The chevron stands level with the name too. */}
                <span className="type-data relative z-(--p-z-raised) -mt-[11px] flex h-11 w-11 shrink-0 items-center justify-center rounded-full">
                  <span
                    className={`flex h-8 w-8 items-center justify-center rounded-full border-3 text-13 font-bold transition-[background-color,border-color,color,scale] duration-150 ease-out motion-safe:group-active:scale-95 ${disc}${ring}`}
                    style={!isCurrent && newRingDelay != null ? { animationDelay: `${newRingDelay}ms` } : undefined}
                    // Only this disc's own ring (not a child's animation), and
                    // only on a New station: its ring is done, ink or ember.
                    onAnimationEnd={isNewStation
                      ? (event) => {
                          if (event.target !== event.currentTarget || event.animationName !== RING_ONCE_ANIMATION) return;
                          recordRang(changeIdentity);
                        }
                      : undefined}
                  >
                    {behind ? <CheckIcon className="h-3.5 w-3.5" /> : routeNumber}
                    {behind && <span className="sr-only">{routeNumber}</span>}
                  </span>
                </span>
                <span className={"relative flex min-w-0 flex-1 flex-col gap-1.5 transition-opacity" + (stale ? " opacity-45" : "")}>
                  <span className={"flex flex-wrap items-baseline gap-x-2 gap-y-1 wrap-anywhere text-17 font-bold leading-tight " + (behind || skipped ? "text-parranda-ink-meta" : "text-parranda-ink")}>
                    <span>
                      <span className="pr-4">
                        {name}
                        {/* The sign on the spot is in this script: beside the
                            name, where it is recognised, not on a line of its own. */}
                        {localName && <>{" "}<bdi data-local-name="" lang={localScriptLang(localName)} className="text-15 font-normal text-parranda-ink-muted">{localName}</bdi></>}
                      </span>
                      {/* One arrow, in one place, on every row: the end of the
                          name. It stands inside the room the last word keeps
                          for it, so it never drops to a line of its own. Its
                          margin is exactly its width: one pixel more, and
                          every name breaks although there is room. */}
                      <ChevronRightIcon
                        className={"-ml-3 inline-block h-3 w-3 align-[-0.05em] transition-[rotate,color] duration-200 ease-out " + (expanded ? "rotate-90 text-parranda-ink" : "text-parranda-ink-meta group-hover:text-parranda-ink")}
                      />
                    </span>
                    {/* Named by the change line above ("4 stops swapped"):
                        which ones are new, for as long as that line stands. */}
                    {isNewStation && (
                      <span className={statusChip("text-parranda-ink-soft")}>{t("Ny", "New")}</span>
                    )}
                    {skipped && <span className={statusChip("text-parranda-ink-soft")}>{t("Hoppas över i dag", "Skipped today")}</span>}
                    {isCurrent && (
                      <span className={statusChip("text-parranda-ink")}>
                        {progress?.state === "at" ? t("Du är här", "You're here") : t("Nästa", "Next")}
                      </span>
                    )}
                  </span>
                  {/* What kind of place, at a glance: one meta line under the
                      name (the time and the stop's own kind). It is information, not
                      a control; the whole row stays the one disclosure. Kept
                      and source-closed facts stay visible as statuses; other
                      hours wait inside the place. */}
                  {chosen && <ChosenEventLine t={t} stop={stop} at={at} dayIso={dayDate ?? ""} lang={lang} />}
                  {!chosen && (at || stopKindLabel || kept) && (
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      {at && (
                        <span data-stop-time="" className="type-data text-13 font-semibold text-parranda-ink">
                          {t("ca", "about")} {at}
                        </span>
                      )}
                      {/* The word alone: a sign that was the same eye on every
                          temple and castle told them from nothing. */}
                      {stopKindLabel && <StopCategory type={stop?.type} label={stopKindLabel} glyph={false} />}
                      {kept && (
                        // Clay only on the sign: clay text on the chip's fill
                        // falls under 4.5:1 in day mode; an icon needs 3:1.
                        <span className={statusChip("text-parranda-ink")}>
                          <KeepIcon className="h-3.5 w-3.5 text-parranda-clay" />
                          {t("Behålls", "Kept")}
                        </span>
                      )}
                    </span>
                  )}
                  {/* The source's "closed" is a sentence, too long for a chip:
                      its own meta line, signed by the clock. */}
                  {hoursClosed && hoursLabel && (
                    <span className="type-data flex items-start gap-1.5 text-13 leading-snug text-parranda-ink-soft">
                      <ClockIcon className="mt-px h-3.5 w-3.5" />
                      {hoursLabel}
                    </span>
                  )}
                  {!hoursClosed && !arrivalNote && !skipped && hoursWorthChecking(stop, dayDate) && (
                    <span data-check-hours="" className="type-data flex items-start gap-1.5 text-13 leading-snug text-parranda-ink-soft">
                      <ClockIcon className="mt-px h-3.5 w-3.5 shrink-0" />
                      {new Date(`${dayDate}T00:00:00Z`).getUTCDay() === 0
                        ? t("Söndag, och öppettiderna är okända. Kolla innan du går.", "A Sunday, and its hours are unknown. Check before you go.")
                        : t("Måndag, och öppettiderna är okända. Kolla innan du går.", "A Monday, and its hours are unknown. Check before you go.")}
                    </span>
                  )}
                  {/* The day's arrival against the place's own hours, from the
                      planning estimate. A conflict the day could not resolve
                      stands in ink beside a clay clock, where it is seen
                      before walking there; a planned wait or later meal is a
                      plain meta line. */}
                  {arrivalNote && (
                    <span
                      data-arrival-note={arrivalNote.tone}
                      className={"type-data flex items-start gap-1.5 text-13 leading-snug " +
                        (arrivalNote.tone === "warning" ? "text-parranda-ink" : "text-parranda-ink-soft")}
                    >
                      <ClockIcon className={"mt-px h-3.5 w-3.5 shrink-0" + (arrivalNote.tone === "warning" ? " text-parranda-clay" : "")} />
                      {arrivalNote.text}
                    </span>
                  )}
                  {/* A table that must be booked is lost unless it is read before
                      setting out; the open stop names who says so. */}
                  {reservationLabel && (
                    <span data-stop-reservation="" className="type-data flex items-start gap-1.5 text-13 leading-snug text-parranda-ink">
                      <CalendarIcon className="mt-px h-3.5 w-3.5 shrink-0" />
                      {reservationLabel}
                    </span>
                  )}
                  {/* The place before its facts: what it looks like and one
                      line of what it is. Opening the stop hands both over to
                      the panel, where they stand in full with their credits;
                      read aloud there, not as part of this button's name. */}
                  {teaser && !expanded && (
                    <span data-stop-teaser="" aria-hidden="true" lang={teaser.lang} className={"line-clamp-2 max-w-lg text-15 leading-snug " + (behind || skipped ? "text-parranda-ink-meta" : "text-parranda-ink-soft")}>{teaser.text}</span>
                  )}
                </span>
                {/* The photo ends the row, level with the name: one straight
                    column of words, one of pictures. */}
                {tile && media && <StopPhotoTile key={media.media_id} media={media} type={stop?.type} muted={behind || skipped} stale={stale} />}
              </button>
              {skipped && !expanded && (
                <SkippedStop t={t} name={name} onUndo={() => { street.setSkipped(stopId(stop), false); rowRefs.current.get(stopKey)?.focus(); }} />
              )}
              {expanded && (
                // The open stop continues the stop's own column, like its
                // name: the photo, what it is, what it does for the picks, its
                // facts, then two kinds of action. Going there leads, in soft
                // fills; changing the day follows, as quiet words under a
                // hairline. No card of its own: the item's backdrop holds it.
                <div id={panelId} className="relative mb-4 ml-14 mt-2 flex flex-col gap-4 motion-safe:animate-panel-in">
                  {chosen ? (
                    <ChosenEventPanel t={t} stop={stop} dayIso={dayDate ?? ""} lang={lang} mapsPlaceContext={mapsPlaceContext}
                      onRemove={() => releaseCommitment(stop.live_occurrence_id)} removeClass={editRemove}>
                      {(canSkip || skipped) && skipButton(stop, skipped)}
                    </ChosenEventPanel>
                  ) : <>
                  {/* What the place looks like and is, in sourced words, before
                      the facts: the photo, the kicker, then the excerpt. */}
                  {media && <StopPhotoFigure key={media.media_id} media={media} name={name} type={stop?.type} t={t} lang={lang} />}
                  {(subtitle || about) && <StopAbout subtitle={subtitle} about={about} t={t} lang={lang} />}
                  {/* Facts only, each beside its sign, at one size: first what
                      it does for the picks, as a Meta line marked with the
                      header's own 12px check, then the address and hours. The
                      schedule row is a bounded source fact for the selected
                      local day, never an "open now" claim. The walk into the
                      stop is already on the line above the row, read out with
                      where it starts. */}
                  {(panelKindLabel || matchedLabels.length > 0 || partialLabels.length > 0 || significanceLabel || placeDetails.address || hoursLabel || hoursUnknown || visitFacts.length > 0) && (
                    <div className="grid grid-cols-[1rem_minmax(0,1fr)] items-start gap-x-2 gap-y-1.5 text-13 leading-snug text-parranda-ink-soft">
                      {(panelKindLabel || matchedLabels.length > 0 || partialLabels.length > 0) && (
                        <>
                          <span aria-hidden="true" className="flex h-4 w-4 items-center justify-center">
                            {matchedLabels.length > 0 && <CheckIcon className="h-3 w-3 shrink-0 text-parranda-ink-soft" />}
                            {matchedLabels.length === 0 && partialLabels.length > 0 && <HalfCircleIcon className="h-3 w-3 shrink-0 text-parranda-glow" />}
                          </span>
                          <span className="type-data min-w-0 text-13 leading-snug text-parranda-ink-soft">
                            {[
                              panelKindLabel ? `${panelKindLabel}.` : "",
                              matchedLabels.length > 0 ? `${t("Matchar dina val:", "Matches your picks:")} ${matchedLabels.join(", ")}.` : "",
                              partialLabels.length > 0 ? `${t("Lösare träff för:", "A looser match for:")} ${partialLabels.join(", ")}.` : "",
                            ].filter(Boolean).join(" ")}
                          </span>
                        </>
                      )}
                      {significanceLabel && <SightIcon className="mt-px h-4 w-4 text-parranda-ink-meta" />}
                      {significanceLabel && <span>{significanceLabel}</span>}
                      {placeDetails.address && <LocationIcon className="mt-px h-4 w-4 text-parranda-ink-meta" />}
                      {placeDetails.address && <span>{placeDetails.address}</span>}
                      {hoursLabel && <ClockIcon className="mt-px h-4 w-4 text-parranda-ink-meta" />}
                      {hoursLabel && <span>{hoursLabel}</span>}
                      {hoursUnknown && !hoursLabel && <ClockIcon className="mt-px h-4 w-4 text-parranda-ink-meta" />}
                      {hoursUnknown && !hoursLabel && (
                        <span>{t("Öppettider saknas för den valda dagen", "Opening hours unavailable for the selected day")}</span>
                      )}
                      {visitFacts.map(({ kind, text }) => (
                        <Fragment key={text}>
                          {kind === "access" ? <WheelchairIcon className="mt-px h-4 w-4 text-parranda-ink-meta" />
                            : <TicketIcon className="mt-px h-4 w-4 text-parranda-ink-meta" />}
                          <span data-visit-fact={kind}>{text}</span>
                        </Fragment>
                      ))}
                    </div>
                  )}
                  {(walkTo || pin || website) && (
                    <div role="group" aria-label={t("Gå dit", "Go there")} className="flex flex-wrap gap-2">
                      {walkTo && (
                        <a href={walkTo} target="_blank" rel="noopener noreferrer" className={buttonClass("secondary", "min-h-11 gap-1.5 px-3 text-13")}>
                          <WalkIcon className="h-4 w-4" />{t("Gå hit", "Walk here")}<ExternalIcon className="h-3.5 w-3.5" />
                        </a>
                      )}
                      {pin && (
                        <a href={pin} target="_blank" rel="noopener noreferrer" className={buttonClass("secondary", "min-h-11 px-4 text-13")}>
                          {t("Öppna i Maps", "Open in Maps")}<ExternalIcon className="h-3.5 w-3.5" />
                        </a>
                      )}
                      {website && (
                        <a href={website} target="_blank" rel="noopener noreferrer" className={buttonClass("secondary", "min-h-11 px-4 text-13")}>
                          {t("Webbplats", "Website")}<ExternalIcon className="h-3.5 w-3.5" />
                        </a>
                      )}
                    </div>
                  )}
                  {/* Changing the day: quiet words with their signs, one row
                      under a hairline, the first word's text on the pills'
                      edge above. A kept stop offers release, drawn as the
                      chosen state (ink); Replace and Remove keep their own
                      orchestration and busy contracts. */}
                  <div role="group" aria-label={t("Ändra stopp", "Edit stop")} className="border-t-line border-parranda-line-faint pt-2">
                    {/* The row sits 8px left, so every line of words (also a
                        wrapped one) starts on the pills' edge above. */}
                    <div className="-ml-2 flex flex-wrap items-center">
                    {hasRealId && (commitments[stopIdentity]?.kind === "pin" ? (
                      <button
                        type="button"
                        onClick={() => releaseCommitment(stopIdentity)}
                        className={`ml-2 inline-flex min-h-11 items-center gap-1.5 rounded-parranda-btn px-3 text-13 ${choiceOn} hover:brightness-110`}
                      >
                        <KeepIcon className="h-4 w-4" />
                        {t("Behålls — släpp", "Kept — release")}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => keepStop(stopIdentity, name)}
                        className={editQuiet}
                      >
                        <KeepIcon className="h-4 w-4" />
                        {t("Behåll den här", "Keep this one")}
                      </button>
                    ))}
                    {hasRealId && commitments[stopIdentity]?.kind !== "pin" && (
                      <>
                        {/* Busy, not disabled, while the edit runs: the pressed
                            button keeps keyboard focus (ui.tsx busyButton). */}
                        <button
                          type="button"
                          {...busyButton(editPending, () => dismissStop(stopIdentity, name))}
                          title={t("Byt till ett liknande stopp", "Replace with a similar stop")}
                          className={editQuiet}
                        >
                          <ShuffleIcon className="h-4 w-4" />
                          {t("Byt", "Replace")}
                        </button>
                        <button
                          type="button"
                          {...busyButton(editPending, () => removeStop(stopIdentity, name))}
                          title={t("Ta bort stoppet utan ersättning", "Remove this stop without replacement")}
                          className={editRemove}
                        >
                          <TrashIcon className="h-4 w-4" />
                          {t("Ta bort", "Remove")}
                        </button>
                      </>
                    )}
                    {hasRealId && moveStop && moveDays.length > 0 && !isLiveOccurrenceId(stopIdentity) && commitments[stopIdentity]?.kind !== "pin" && (
                      <MoveStop t={t} name={name} days={moveDays} pending={editPending} onMove={(dateIso) => moveStop(stopIdentity, name, dateIso)} />
                    )}
                    {/* Not an edit of the day: a mark for today on this device. */}
                    {(canSkip || skipped) && skipButton(stop, skipped)}
                    </div>
                  </div>
                  {(visitContent || sourceLabel || stop?.candidate_status === "partial") && (
                    // The edit words and this summary are both 44px targets
                    // with their text centred, so the panel's gap-4 between
                    // them read as ~46px of blank, twice the panel's rhythm.
                    // -mt-4 lets the two targets meet edge to edge (no
                    // overlap): ~30px text to text, the same as below the
                    // summary to the panel's end.
                    <details className="group/about -mt-4">
                      <summary className="flex min-h-11 w-full cursor-pointer list-none items-center justify-between gap-3 text-13 font-semibold text-parranda-ink-meta transition-colors hover:text-parranda-ink [&::-webkit-details-marker]:hidden">
                        {visitContent ? t("Mer om platsen", "More about this place") : t("Om platsinformationen", "About this place information")}
                        <ChevronDownIcon className="h-4 w-4 shrink-0 transition-transform duration-200 ease-out group-open/about:rotate-180" />
                      </summary>
                      <div className="flex flex-col gap-2 pb-2">
                        {visitContent && (
                          <>
                            <p className="text-15 leading-relaxed text-parranda-ink-soft">{visitContent.text[lang]}</p>
                            <p className="text-13 leading-relaxed text-parranda-ink-meta">
                              {t("Platsnotis av Parranda", "Place note by Parranda")}{" · "}
                              <a href={visitContent.source_url} target="_blank" rel="noopener noreferrer"
                                className={`${inlineLinkTarget} underline decoration-parranda-line-strong underline-offset-4 hover:text-parranda-ink`}>
                                {t("Läs källan", "Read the source")}
                              </a>
                              <span className="block">
                                {t("Text kontrollerad", "Text checked")}{" "}
                                <time dateTime={visitContent.checked_on}>
                                  {new Intl.DateTimeFormat(lang === "sv" ? "sv-SE" : "en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(visitContent.checked_on))}
                                </time>
                              </span>
                            </p>
                          </>
                        )}
                        {(sourceLabel || stop?.candidate_status === "partial") && (
                          <p className="text-13 leading-relaxed text-parranda-ink-meta">
                            {stop?.candidate_status === "partial"
                              ? sourceLabel
                                ? t(`Källa: ${sourceLabel} · platsuppgifterna är inte bekräftade ännu`, `Source: ${sourceLabel} · place details are not yet confirmed`)
                                : t("Platsuppgifterna är inte bekräftade ännu", "Place details are not yet confirmed")
                              : t(`Källa: ${sourceLabel}`, `Source: ${sourceLabel}`)}
                          </p>
                        )}
                      </div>
                    </details>
                  )}
                  <VenueMentions stop={stop} t={t} lang={lang} />
                  </>}
                </div>
              )}
            </li>
          );
        })}
      </ol>

      {/* Route extension: the walking-validated evening event. One full
          presentation — a transfer station attached to the line it genuinely
          extends (it stays in the Google Maps route via the untouched full
          stop order). */}
      {split.woven.map((stop: any) => {
        const name = String(stop?.label || stop?.name || "").trim();
        if (!name) return null;
        const leg = legForStop(stop);
        const legShown = Boolean(leg && (leg.minutes != null || leg.km != null));
        const legKm = Number.isFinite(eveningEvent?.route_leg_km) ? eveningEvent.route_leg_km : leg?.km;
        const pin = mapsPlaceUrl(stop, mapsPlaceContext);
        const venue = String(eveningEvent?.place || "").trim();
        // Attribution (the listing feed) and destination (where the link
        // leads) stay separate facts; the stop's own source wins, as before.
        const sourceLabel = String(stop?.source?.label || eveningEvent?.source_label || "").trim();
        const sourceLink = stop?.source?.url
          ? eventSourceLink(
              { source_url: stop.source.url, source_link_kind: stop.source.link_kind, source_link_host: stop.source.link_host },
              lang,
            )
          : eventSourceLink(eveningEvent, lang);
        const routeNumber = routeStops.indexOf(stop) + 1;
        return (
          // The woven event belongs to the day being replaced as much as the
          // stops above it, so it fades with them while the rebuild runs.
          <div key={stop?.id} className={"flex flex-col transition-opacity" + (stale ? " opacity-45" : "")}>
            {legShown && leg && (
              // The same interval as between the line's own stops.
              <span className={`${dataLine} relative flex h-11 items-center gap-1.5 pl-14`}>
                <span
                  aria-hidden="true"
                  className="absolute bottom-0 left-[19px] top-0 w-1.5 rounded-full bg-[repeating-linear-gradient(to_bottom,rgb(var(--p-color-live))_0_6px,transparent_6px_11px)]"
                />
                <WalkIcon className="h-3.5 w-3.5" />
                {legLabel(leg)}
                <span aria-hidden="true" data-walk-rule="" className="ml-1 h-px min-w-6 flex-1 bg-parranda-line-faint" />
              </span>
            )}
            <div className={`${legShown ? "" : "mt-3 "}flex items-start gap-3`}>
              {/* A transfer station: the same 32px disc as the line's, in the
                  Live colour with its halo, inside the same 44px slot. */}
              <span className="type-data flex h-11 w-11 shrink-0 items-center justify-center rounded-full">
                <span className="flex h-8 w-8 items-center justify-center rounded-full bg-parranda-live text-13 font-bold text-parranda-on-live shadow-[0_0_0_3px_rgb(var(--p-color-paper)),0_0_0_5px_rgb(var(--p-color-live))]">
                  {routeNumber}
                </span>
              </span>
              <div className="min-w-0 flex-1 rounded-parranda border-line border-parranda-live/45 bg-parranda-live/8 p-4">
                <Eyebrow as="h3" tone="live" dot>{t("Live i din rutt", "Live in your route")}</Eyebrow>
                <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-parranda-ink">
                  {pin ? (
                    <a href={pin} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 min-w-11 items-center gap-1.5 text-17 font-bold leading-tight transition-colors hover:text-parranda-live">
                      {name}
                      <ExternalIcon className="h-3.5 w-3.5 text-parranda-ink-meta" />
                    </a>
                  ) : (
                    <span className="text-17 font-bold leading-tight">{name}</span>
                  )}
                </p>
                <LiveEventTiming event={stop} lang={lang} selectedDate={selectedDate} />
                {venue && venue !== name && <p className="mt-0.5 text-13 text-parranda-ink-muted">{venue}</p>}
                {/* "Live in your route" already says it was added; only the
                    walk to it is left to say when its leg is not drawn. */}
                {!legShown && Number.isFinite(legKm) && (
                  <p className={`${dataLine} mt-1`}>
                    {t(`${walkingLegDistanceLabel(legKm, "sv")} från föregående stopp`, `${walkingLegDistanceLabel(legKm, "en")} from the previous stop`)}
                  </p>
                )}
                {/* The same quiet edit row as a station's: words with signs,
                    no stack of grey boxes. */}
                {liveStopChoiceId(stop) && <div className="-ml-2 mt-2 flex flex-wrap items-center">
                  {commitments[stop.live_occurrence_id]?.kind === "pin" ? (
                    <button type="button" className={editQuiet} onClick={() => releaseCommitment(stop.live_occurrence_id)}>
                      <KeepIcon className="h-4 w-4 fill-current" />
                      {confirmedLiveKeepIds.includes(stop.live_occurrence_id)
                        ? t("Behålls — släpp", "Kept — release")
                        : t("Valt — släpp", "Selected — release")}</button>
                  ) : stop.live_choice_eligible === true && (
                    <button type="button" className={editQuiet} onClick={() => keepStop(stop.live_occurrence_id, name)}>
                      <KeepIcon className="h-4 w-4" />
                      {t("Behåll eventet", "Keep this event")}
                    </button>
                  )}
                  <button type="button" className={editQuiet} onClick={() => commit(stop.live_occurrence_id, "exclude", name, "replace")}>
                    <ShuffleIcon className="h-4 w-4" />
                    {t("Byt event", "Try another event")}
                  </button>
                  <button type="button" className={editRemove} onClick={() => commit(stop.live_occurrence_id, "exclude", name, "remove")}>
                    <TrashIcon className="h-4 w-4" />
                    {t("Ta bort ur dagen", "Remove from day")}
                  </button>
                </div>}
                {(sourceLabel || sourceLink) && (
                  <p className="mt-1 text-11 leading-snug text-parranda-ink-meta">
                    {sourceLabel && <>{t("Källa", "Source")}: {sourceLabel}</>}
                    {sourceLabel && sourceLink && " · "}
                    {sourceLink && (
                      <a href={sourceLink.href} target="_blank" rel="noopener noreferrer" className={`${inlineLinkTarget} underline decoration-parranda-line-firm underline-offset-2 hover:text-parranda-live`}>
                        <ExternalLinkText text={sourceLink.text} />
                      </a>
                    )}
                  </p>
                )}
              </div>
            </div>
          </div>
        );
      })}

      {addPlace && (
        // The line passes the row on its way on; a woven Live stop ends it.
        <div className={"relative " + (split.woven.length === 0
          ? "before:pointer-events-none before:absolute before:-top-9 before:bottom-0 before:left-[19px] before:w-1.5 before:bg-parranda-ember before:content-['']" : "mt-3")}>
          {addPlace}
        </div>
      )}
      {finishLeg && !isSkipped(routeStops.at(-1)) && (
        <p className={`${dataLine} flex min-h-8 flex-wrap items-center gap-x-1.5 pl-14`}>
          <WalkIcon className="h-3.5 w-3.5" />
          <span>{anchorIsPosition ? t(`Tillbaka till ${finishLeg.label}`, `Return to ${finishLeg.label}`) : t(`Till ${finishLeg.label}`, `To ${finishLeg.label}`)}</span>
          <span aria-hidden="true">·</span>
          <span>{legLabel(finishLeg)}</span>
        </p>
      )}
      {/* Linje 2: the line runs on into the walk's Maps action, so the
          route and the way to walk it read as one thing. */}
      {actions && (
        // The stub joins the last station to the walk's Maps action; after a
        // woven Live stop (its own dotted line) it would hang loose.
        <div data-line-end="" className={"relative mt-1 pt-4 " + (split.woven.length === 0
          ? "before:pointer-events-none before:absolute before:left-[19px] before:-top-2 before:h-6 before:w-1.5 before:bg-parranda-ember before:content-['']" : "")}>
          {actions}
        </div>
      )}
      {/* Linje 2 board: below the line come Live, then the detours, Blitz
          and "About this day and map" last. With hosts given (a route on
          screen), the detours and About render there; without, here. */}
      {aboutHost ? createPortal(about, aboutHost) : about}
      {/* Detours — collapsed by default (design handoff §3): optional ideas
          must never read as part of the route, and the caption stays visible
          even while collapsed. Their dots join the map only while open. */}
      {/* Close under the route's About line: they are one block, and a
          section-sized gap after the light About line read as missing content. */}
      {detoursHost ? (detours ? createPortal(detours, detoursHost) : null) : detours}
    </section>
  );
}

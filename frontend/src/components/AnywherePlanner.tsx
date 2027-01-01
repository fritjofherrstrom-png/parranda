import { isLiveOccurrenceId, scopeLiveChoices, selectableLiveOccurrenceId } from "../lib/live-stop-choice.mjs";
import { urlEntryCommitments } from "../lib/url-entry-commitments.mjs";
import TimeComparison from "./planner/TimeComparison";
import DayTiming from "./planner/DayTiming";
import { compareDay, dayTiming, pendingComparisonTiming, startStillAhead, timeChoices, timeSuggestion, type ComparisonTiming, type ReviewedEdit, type TimeChoice } from "../lib/time-comparison";
import { SearchHeading } from "./shared/SearchHeading";
import { PlannerReload } from "./shared/PlannerReload";
import type { Commitments } from "./planner/commitments";
/**
 * Modern planner surface for freeform places, coordinates, and registered cities.
 *
 * Talks to the EXISTING Express API (same payload as the production anywhere
 * mode). All places use the SHARED honesty module, so a fallback city's day
 * can never be dressed up as the requested place:
 *   composed       → one authoritative route + optional nearby context + Pulse
 *   structure_only → candidate areas only, honest "not a finished route" note
 *   unavailable    → honest empty state (never a crash)
 */
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { normalizeDayEdit, normalizePreferencePriority, PLANNER_PREFERENCE_KEYS, togglePreferenceSelection, type DayEdit } from "../../../shared/planner-intent.mjs";
import { stopTitleText } from "../../../shared/readable-name.mjs";
import { normalizeDayWindow, type DayWindow } from "../../../shared/day-window.mjs";
import { fetchPlannerLifecycle, type PlannerStage } from '../lib/planner-lifecycle.mjs';
import {
  anchorFields,
  buildAnywherePayload,
  ANYWHERE_PREFERENCES,
  DAY_RHYTHMS,
  freezeComposeDateIso,
  offsetOfDate,
} from "../lib/anywhere-payload.mjs";
import { anywhereBlitzView, type AnywhereBlitzView } from "../lib/blitz-view.mjs";
import { inertOutside, tabbableWithin } from "../lib/modal-focus.mjs";
import { contextNote, limitationNote, mapSourceUnanswered, sourcesIncomplete } from "../lib/day-limitations.mjs";
import { dayChangeSegments, describeDayChange, stopEditReordered, stopIdentity, type DayChange } from "../lib/day-change.mjs";
import {
  anchorKey,
  planRecomposeRetention,
  scopeCommitmentsToAnchor,
  staleDayNotice,
  unhonouredPins,
} from "../lib/recompose-retention.mjs";
import {
  acceptedLiveEventQuery,
  boundedRoutePoints,
  buildLiveEventQueryPayload,
  liveDateLabel,
  liveSelectedDate,
  type LiveEventScope,
} from "../lib/live-event-query.mjs";
import { mapsWalkingRouteParts, primaryRouteStops, type RouteEnd } from "../lib/maps-links.mjs";
import { routePathIsSketch } from "../lib/route-map-presentation.mjs";
import {
  buildRouteContextSuggestions,
  routePreferenceCoverage,
  routeTimeAnchoring,
  routeEveningIsTonight,
  routeIsEvening,
  walkingDistanceLabel,
} from "../lib/route-context-view.mjs";
import {
  eventTiming,
  splitRouteStops,
  wovenEventIds,
  pulseEventBuckets,
  pulseBrowseBuckets,
  clothingAdvice,
  pulseSourceLine,
  liveSourceFailure,
  pulseHealthState,
} from "../lib/pulse-view.mjs";
import { planComposeFollowup } from "../lib/compose-followup.mjs";
import { LIVE_COMPLETION_QUERY, followLiveCompletion, takeLiveCompletion, type LiveCompletionCapability, type LiveDaySnapshot } from "../lib/live-completion.mjs";
import { composeServiceRefusal, type ComposeServiceRefusal } from "../lib/compose-service-refusal.mjs";
import plannerEntry from "../../../planner-entry.js";
import { holidayName } from "../lib/holiday-note.mjs";
import { keepSharedDay, publishedDayHref, readPublishedDay, readyPublishedDay, SharedDayUnreachable, type PublishedDayReference } from "../lib/published-day.mjs";
import { decodeShareParams, encodeShareParams, validPlaceRef } from "../lib/anywhere-share.mjs";
import {
  NAVIGATION_PARAM, NAVIGATION_STATE_KEY, navigationAddress, navigationHref, navigationDayPresentation,
  navigationHistoryState, readNavigationPublication, saveNavigationPublication,
  type NavigationPublication,
} from "../lib/planner-navigation.mjs";
import { consumeAnchorCoords, requestPosition, storeAnchorCoords } from "../lib/location-anchor.mjs";
import { consumePlaceChoice, fetchNearMatches, storePlaceChoice } from "../lib/place-choice.mjs";
import { PlaceChoices, type PlaceChoice } from "./planner/PlaceChoices";
import { AreaTowns, type AreaTown } from "./planner/AreaTowns";
import {
  buildSavedEntry,
  removeSaved,
  isSavedEntryVersion,
  LAST_KEY,
  SAVED_KEY,
  savedEntryId,
  savedEntryAnchorKey,
  normalizeSavedWalkKey,
  type SavedEntry,
} from "../lib/anywhere-storage.mjs";
import {
  buildCommitmentSnapshot,
  readCommitmentSnapshot,
} from "../lib/commitment-snapshot.mjs";
import { anywhereDecision, type AnywhereClassification } from "../lib/anywhere-decision";
import AppBar from "./shared/AppBar";
import { LocationIcon, UndoIcon } from "./shared/icons";
import { busyButton, buttonClass, inlineLinkTarget, noticeCard } from "./shared/ui";
import { useMediaQuery } from "./shared/useMediaQuery";
import AnchorCard, { ChangePlaceLink, type AdjustRebuild } from "./planner/AnchorCard";
import type { InterestSelection } from "./planner/InterestChooser";
import BlitzCard from "./planner/BlitzCard";
import CandidateAreas, { candidateMatchCount } from "./planner/CandidateAreas";
import DayHeader, { DayActions, dayAssemblyNotes, PickSummary } from "./planner/DayHeader";
import LiveCard from "./planner/LiveCard";
import RouteMap, { preloadMap } from "./planner/RouteMap";
import ServiceRefusalNotice from "./planner/ServiceRefusalNotice";
import { useFollowPosition } from "./planner/useFollowPosition";
import DayPlaceholder, { DayMapPlaceholder, MAP_PANE } from "./planner/DayPlaceholder";
import { RingMark } from "./shared/RingMark";
import LiveSheet from "./planner/LiveSheet";
import WhatsOnSheet from "./planner/WhatsOnSheet";
import { useComesNear, useWhatsOn } from "./planner/useWhatsOn";
import { isOpenHouse } from "../../../shared/usual-stays.mjs";
import { canJoinDay, clockOn, MAX_IN_DAY, planChoiceId, whatsOnAsk, type WhatsOnEvent } from "../lib/whats-on.mjs";
import { selectedDayEmpty, useLiveFallback } from "./planner/useLiveFallback";
import SavedDays from "./planner/SavedDays";
import TripNote from "./planner/TripNote";
import TripBoard from "./planner/TripBoard";
import { capital, listed, tripDayName } from "../lib/trip-names.mjs";
import { useTrip, type TripMove } from "./planner/useTrip";
import { capSaved, forgetTripEntry, newTrip, readTrips } from "../lib/trip-store.mjs";
import { nextDayHref, otherDaysHere, plannedPlaceIds } from "../lib/trip-days.mjs";
import StopLine from "./planner/StopLine";
import CopyDayText from "./planner/CopyDayText";
import OnTheStreet from "./planner/OnTheStreet";
import { useStreetDay } from "./planner/useStreetDay";
import { dayAsText, stopId, streetLine } from "../lib/street-day.mjs";
import { dayEndNotes, earlierStart, finishAdvice } from "../lib/day-end.mjs";
import AddPlace from "./planner/AddPlace";
import { dayEditWithPlace, MAX_REQUESTED_PLACES, requestedPlaceRefs, type PlaceResult } from "../../../shared/requested-places.mjs";
import { noDayMessage, pickLabel, unkeptReasonSentence, type Lang } from "./planner/copy";
import { evidencedMissingIntents, noDayState } from "../lib/no-day-state.mjs";
import { foodNeedNote, readFoodNeeds } from "../lib/food-needs.mjs";
import ParrandaChoice from "./planner/ParrandaChoice";
import { parrandaChoiceView, readParrandaChoosesFlag } from "../lib/parranda-choice.mjs";
import { plannerPageCopy } from "../lib/page-copy.mjs";
import type { LiveEvents, PlaceStructure, PulseEvent } from "./planner/types";

type SharePublication = { entry: SavedEntry; publication: PublishedDayReference };
type UndoShare = SharePublication & { publicRestoredAt?: string };

const quickPreferenceKeys = new Set(ANYWHERE_PREFERENCES.map(({ key }) => key));

function hasSelectedDayMusic(events: LiveEvents | null) {
  const matches = (event: PulseEvent): boolean => event.occurrences?.length
    ? event.occurrences.some(matches)
    : Boolean(event.matched_preferences?.includes("live_music") &&
        (!event.occurrence_date || event.occurrence_date === events?.selected_date));
  return Boolean(events?.selected_date && [
    ...(events.tonight ?? []), ...(events.browse?.tonight?.more ?? []),
  ].some(matches));
}

function readLS<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

const readStoredTrips = () => { try { return readTrips(window.localStorage); } catch { return []; } };

function writeLS(key: string, value: unknown): boolean {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    /* private mode / quota — retention is best-effort, never fatal */
    return false;
  }
}

const LIVE_QUERY_REFRESH_DELAYS_MS = [1500, 3000, 5000, ...Array<number>(22).fill(5000)] as const;

function waitForLiveQueryRetry(delayMs: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error("live_event_query_aborted"));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("live_event_query_aborted"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * May this exact candidate identity be committed to?
 *
 * Read from the server, never inferred. Coordinates, an id shape, a label, and
 * absence from the route are equally true of a place the routing path can
 * accept and one it cannot — these lists render from place-structure
 * candidates, which the composer documents as never promoting into the route.
 *
 * Only an explicit `true` is permission. A missing field, an older server, or a
 * value of another type all mean the candidate stays visible as an idea and
 * offers no way to commit to it.
 *
 * A commitment ALREADY held keeps its control regardless, so a place that
 * became ineligible after it was added can still be withdrawn from the card it
 * was added on.
 */
// The inputs an adjustment is made of, as one comparable value.
function adjustmentSignature(
  selected: string[],
  dayOffset: number,
  walkKey: string,
  commitments: Record<string, { kind: "exclude" | "pin"; label: string; liveAction?: "remove" | "replace" }>,
  priority: string[] = [],
  edit: DayEdit | null = null,
  intentMode: string | null = null,
  dayWindow: DayWindow | null = null,
  reusePlannedAt: string | null = null,
): string {
  const ledger = Object.keys(commitments)
    .sort()
    .map((id) => [id, commitments[id]?.kind ?? null, commitments[id]?.liveAction ?? null]);
  return JSON.stringify([selected, dayOffset, walkKey, ledger, normalizePreferencePriority(priority, selected), normalizeDayEdit(edit), intentMode, normalizeDayWindow(dayWindow), reusePlannedAt]);
}

// A published day or an explicitly empty choice can be restored by Undo;
// a structure view or a refusal is not an accepted result to put back.
function isUndoableDay(entry: SavedEntry | null): entry is SavedEntry {
  const status = entry?.classification?.status;
  return status === "composed" || status === "composed_limited" || status === "edited_empty";
}

function longerFirstChoiceFallback(previous: any, next: any, firstChoice?: string) {
  const before = previous?.days?.[0];
  const after = next?.days?.[0];
  if (!firstChoice || !before?.date || before.date !== after?.date) return null;
  const beforeKm = before.primary_route?.estimated_km;
  const afterKm = after.primary_route?.estimated_km;
  if (!Number.isFinite(beforeKm) || beforeKm < 0 || !Number.isFinite(afterKm) ||
      afterKm < Math.max(beforeKm + 1, beforeKm * 1.25) ||
      routePreferenceCoverage(primaryRouteStops(next), [firstChoice]).covered_preferences.length) return null;
  return { firstChoice, beforeKm, afterKm };
}

// This only detects an old bounded ledger for an explanatory notice. It does
// not authorize recovery: urlEntryCommitments still checks the actual context.
function hasStoredChoices(entry: SavedEntry | null): boolean {
  const snapshot = entry?.commitments;
  if (!snapshot) return false;
  const stored = readCommitmentSnapshot(snapshot, { anchorKey: snapshot.anchorKey, dayKey: snapshot.dayKey });
  return Object.keys(stored.entries).length > 0;
}

// Elapsed time is local to this label. Keep it outside the polite status so
// screen readers hear stage changes, not a second-by-second announcement.
function SearchElapsed() {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const started = Date.now();
    const timer = window.setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return <span data-search-elapsed="" aria-hidden="true" className="shrink-0 text-13 tabular-nums text-parranda-ink-muted">
    {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
  </span>;
}

export default function AnywherePlanner({ lang: initialLang = "en", searchPending }: { lang?: Lang; searchPending?: ReactNode }) {
  // Static output can't read query params at request time, so honor the
  // production language contract (?lang=sv) client-side: EN default, SV explicit.
  const [lang, setLang] = useState<Lang>(initialLang);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get("lang");
    if (q === "sv" || q === "en") setLang(q);
  }, []);
  const [place, setPlace] = useState("");
  const [placeSelection, setPlaceSelection] = useState<string | null>(null);
  const [selectionLabel, setSelectionLabel] = useState<string | undefined>();
  // The chosen place's OSM identity. Unlike the receipt it survives reloads,
  // other languages and new sessions; the server re-validates it.
  const [placeRef, setPlaceRef] = useState<string | null>(null);
  const [invalidPlaceLink, setInvalidPlaceLink] = useState(false);
  const [invalidDayEditLink, setInvalidDayEditLink] = useState(false);
  const [navigationRestoreUnavailable, setNavigationRestoreUnavailable] = useState(false);
  const [publicReference, setPublicReference] = useState<string | null>(null);
  const [publicReadState, setPublicReadState] = useState<"loading" | "unavailable" | "unreachable" | null>(null);
  const [sharePublication, setSharePublication] = useState<SharePublication | null>(null);
  // False in the static HTML and the hydration render: until the arrival
  // effect has read the URL, nothing is known about the link's place.
  const [arrivalRead, setArrivalRead] = useState(false);
  const [conflictingPlaceLink, setConflictingPlaceLink] = useState(false);
  const [narrowingPlace, setNarrowingPlace] = useState(false);
  const [narrowingFailed, setNarrowingFailed] = useState(false);
  const [mode, setMode] = useState<"typed" | "near_me">("typed"); // start context
  const [relocating, setRelocating] = useState(false); // near-me: position asked again
  const [relocateDenied, setRelocateDenied] = useState(false);
  const [positionNeeded, setPositionNeeded] = useState(false); // near-me: no position in memory

  const [selected, setSelected] = useState<string[]>(["food", "culture", "views"]);
  const [preferencePriority, setPreferencePriority] = useState<string[]>([]);
  const [dayEdit, setDayEdit] = useState<DayEdit | null>(null);
  const dayEditScopeRef = useRef<{ anchorKey: string | null; dateIso: string | null } | null>(null);
  const [stopEditPending, setStopEditPending] = useState(false);
  // The edit as asked: which stop, and the day's stop order at that moment, so
  // the receipt can say when the new day moved the stops it kept.
  const pendingStopEditRef = useRef<{ action: DayEdit["action"]; originalLabel: string; candidateId: string; order: string[]; stops: any[] } | null>(null);
  const [stopEditFeedback, setStopEditFeedback] = useState<{
    action: DayEdit["action"];
    originalLabel: string;
    replacementLabel: string;
    reordered: boolean;
    /** Stops that should have stayed and could not. */
    lost: string[];
  } | null>(null);
  const [stopEditError, setStopEditError] = useState<"no_safe_replacement" | "not_confirmed" | "unsupported" | "rebuild_required" | "live_not_preserved" | null>(null);
  const livePlanPendingRef = useRef<string | null>(null);
  const standingDayRef = useRef<{ entry: unknown; dateIso: string; anchorKey: string; interests: string; ids: string[] } | null>(null);
  const [livePlanPending, setLivePlanPending] = useState(false);
  const resultStatusRef = useRef<HTMLParagraphElement | null>(null);
  const dayTopRef = useRef<HTMLDivElement | null>(null);
  const focusBeforeInterestResultRef = useRef<Element | null>(null);
  const focusDayAfterLiveChoiceRef = useRef(false);
  const [dayOffset, setDayOffset] = useState(0); // days from today; the absolute date lives in navigationDateIsoRef
  const [dayWindow, setDayWindow] = useState<DayWindow | null>(null); // the hours the traveller has
  const [dateChoiceVersion, setDateChoiceVersion] = useState(0);
  const [walkKey, setWalkKey] = useState("balanced");
  // "Let Parranda choose" (experimental, behind the parranda_chooses flag): the
  // reader asked Parranda to choose the day's interests. It is sent only while
  // the reader has no picks of their own, and a pick of their own ends it.
  const [choosesEnabled, setChoosesEnabled] = useState(false);
  const [intentMode, setIntentMode] = useState<"parranda_chooses" | null>(null);
  // The mode the day on screen was composed under, so a choice still on its way
  // reads as "choosing", not as a day Parranda could not choose for.
  const [answeredIntentMode, setAnsweredIntentMode] = useState<"parranda_chooses" | null>(null);
  // A request for Parranda's choice is on its way: set when the reader asks,
  // cleared when the current request ends, however it ends. A failure never
  // leaves "choosing" on screen.
  const [modeAwaiting, setModeAwaiting] = useState(false);
  useEffect(() => {
    let storage: Storage | null = null;
    try { storage = window.localStorage; } catch { storage = null; }
    setChoosesEnabled(readParrandaChoosesFlag({ search: window.location.search, storage }));
  }, []);
  const [phase, setPhase] = useState<"idle" | "loading" | "done" | "error">("idle");
  const [loadingStage, setLoadingStage] = useState(0);
  const [supplyPending, setSupplyPending] = useState(false);
  // The stage the server states for that pending day; null when it states none.
  const [supplyStage, setSupplyStage] = useState<PlannerStage | null>(null);
  const [waitIsLong, setWaitIsLong] = useState(false);
  const [navigationInterrupted, setNavigationInterrupted] = useState(false);
  const [classification, setClassification] = useState<AnywhereClassification | null>(null);
  const [safeResponse, setSafeResponse] = useState<any>(null);
  // The day on screen was composed for an earlier request and a newer one is in
  // flight. It stays visible, labelled, until the next verdict replaces it.
  const [dayIsStale, setDayIsStale] = useState(false);
  // Failed interest attempts have their own Live evidence. They never change
  // the remembered route, its coverage, or its exact share.
  const [interestFailure, setInterestFailure] = useState<{
    liveEvents: LiveEvents | null;
    offer?: { firstChoice: string; beforeKm: number; afterKm: number; accept: () => void; current: () => boolean };
  } | null>(null);
  // "Not this" — the day's commitment ledger, v1. One verb: the user can remove
  // a place from consideration. Held here and sent with the next compose.
  // ONE ledger: candidate id -> the single commitment that applies to it. A
  // candidate cannot be both kept and dismissed, because that state cannot be
  // represented — the newest explicit action replaces the previous one.
  const [commitments, setCommitments] = useState<Record<string, { kind: "exclude" | "pin"; label: string; liveAction?: "remove" | "replace" }>>({});
  const [choicesNotCarried, setChoicesNotCarried] = useState(false);
  // A dismissal belongs to the day it was made on. Stamped with that day's
  // anchor so it cannot follow the user to another place.
  const commitmentAnchorKeyRef = useRef<string | null>(null);
  // The commitments the day ON SCREEN actually answered — an immutable snapshot
  // taken when an authoritative compose comes back, never when the user clicks.
  //
  // It carries the LABELS as well as the ids, because reading ids from here and
  // labels from the live ledger lets the two drift: release X mid-request and
  // the day would still name X while the user no longer keeps it. One frozen
  // record per generation is the only way the day and its verdict can be
  // guaranteed to describe the same moment.
  //
  // The editable ledger runs ahead of the day by design (a click, then 400ms of
  // debounce, then a request), so judging the rendered stops against it accuses
  // a day that was never asked the question. A refusal or a failed request
  // leaves this untouched for the same reason.
  const [appliedPins, setAppliedPins] = useState<Array<{ id: string; kind: "pin"; label: string }>>([]);
  // The server's own reason per unmet commitment, from the SAME response that
  // produced the day on screen. Read, never derived.
  const [appliedRefusals, setAppliedRefusals] = useState<Array<{ id: string; reason: string | null }>>([]);
  // Which anchor the visible day belongs to. A day for another place is never
  // held over, not even for a second.
  const displayedAnchorKeyRef = useRef<string | null>(null);
  const [serviceRefusal, setServiceRefusal] = useState<ComposeServiceRefusal | null>(null);
  // Memory-only copy of the trusted coordinate anchor used for this response.
  // It frames the consumer Maps route but is never persisted or put in a URL.
  const [routeAnchorCoords, setRouteAnchorCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [blitzPhase, setBlitzPhase] = useState<"idle" | "loading" | "done" | "error" | "position_needed" | "locating">("idle");
  const [blitzPositionFailed, setBlitzPositionFailed] = useState(false);
  const [blitzResult, setBlitzResult] = useState<AnywhereBlitzView | null>(null);
  const [upgradePending, setUpgradePending] = useState(false); // cold-start: structure upgrade in flight
  // Whether the day on screen is still following its own Live completion
  // capability. Pending Live that nothing is following reads as unavailable,
  // never as "still loading".
  const [liveFollowing, setLiveFollowing] = useState(false);
  // The terminal Live result read for the day on screen. Kept beside that day
  // rather than replacing it: the day is still the same published day, so
  // nothing keyed to it (the Live sheet's own queries) starts over.
  const [completedLive, setCompletedLive] = useState<{ day: any; liveEvents: LiveEvents; view: any; entry: SavedEntry | null } | null>(null);
  const [savedDays, setSavedDays] = useState<SavedEntry[]>([]);
  // Where the reader lets a day repeat places from their other saved days. Elsewhere it does not.
  const [reusePlannedAt, setReusePlannedAt] = useState<string | null>(null);
  const [savedWriteError, setSavedWriteError] = useState<
    { action: "save"; entry: SavedEntry } | { action: "remove"; id: string } | null
  >(null);
  const [restoredAt, setRestoredAt] = useState<string | null>(null); // set when showing a SNAPSHOT
  const [navigationCapturedAt, setNavigationCapturedAt] = useState<string | null>(null);
  const [navigationPublication, setNavigationPublication] = useState<NavigationPublication | null>(null);
  const [navigationWriteFailure, setNavigationWriteFailure] = useState<SavedEntry | null>(null);
  const navigationEntryRef = useRef<{ entry: SavedEntry; publication: NavigationPublication } | null>(null);
  // What the last adjustment changed, beside the day it replaced. An adjustment
  // recomposes on its own, so the replacement is never silent: it says what
  // moved, and the day before it can be put back with one tap until the next
  // change, a new place or a saved day takes over.
  const [dayChange, setDayChange] = useState<{ previous: SavedEntry; summary: DayChange; previousShare?: UndoShare } | null>(null);
  // The day on screen when an adjustment left for the server — the one "Undo"
  // returns to. Taken from the live day, never from a request still in flight,
  // and only while the anchor it belongs to is the one being recomposed.
  const undoBaselineRef = useRef<{ entry: SavedEntry; anchorKey: string | null; trigger?: "recheck"; share?: UndoShare } | null>(null);
  // The reader asked to look for more places; cleared when that answer lands.
  const [recheckPending, setRecheckPending] = useState(false);
  // Undo installs the previous inputs without composing. This is the input
  // signature it installed, so the auto-recompose effect recognises its own
  // echo instead of composing the day it just put back.
  const undoEchoRef = useRef<string | null>(null);
  // The inputs a restored day was opened with (see restoreEntry).
  const restoredInputsRef = useRef<string | null>(null);
  // The entries opened as saved days, so that Undo gives them back as such.
  const shownAsSavedRef = useRef(new WeakSet<SavedEntry>());
  const [shareCopied, setShareCopied] = useState(false);
  // What the last Share did, for exactly the day it was pressed on.
  const [shareOutcome, setShareOutcome] = useState<{ entry: SavedEntry; kind: "kept" | "unkept" | "gone"; omitted: number; url?: string } | null>(null);
  // Adjustments are collapsed into a one-line summary by default (design
  // handoff §2): past the landing there is no second form and no submit — the
  // day re-composes on its own when an adjustment settles.
  const [adjustOpen, setAdjustOpen] = useState(false);
  const takeOverFocus = useRef(false);
  const hoursStart = useRef<HTMLSelectElement>(null);
  const focusHoursOnOpen = useRef(false);
  function editHours() {
    if (hoursStart.current) hoursStart.current.focus();
    else {
      focusHoursOnOpen.current = true;
      setAdjustOpen(true);
    }
  }
  useLayoutEffect(() => {
    if (adjustOpen && focusHoursOnOpen.current) hoursStart.current?.focus();
    focusHoursOnOpen.current = false;
  }, [adjustOpen]);
  const [interestChooserOpen, setInterestChooserOpen] = useState(false);
  const recomposeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Mirrors recomposeTimerRef for rendering: an adjustment is queued behind the
  // debounce. The tapped control answers at once with it, before the compose
  // that makes the day stale is even sent. Never feeds dayIsStale.
  const [pendingRecompose, setPendingRecompose] = useState(false);
  const requestSequenceRef = useRef(0);
  const retryGenerationRef = useRef(0);
  const interestRetryIntentRef = useRef<number | null>(null);
  const retryInFlightRef = useRef(false);
  // The user's INTENT generation, as distinct from the request generation
  // above. Intent changes the instant they click; a request does not leave for
  // another 400ms, and one already in flight is answering an older intent.
  //
  // The immutable verdict snapshot keeps the day from SAYING anything false in
  // that window, but it does not stop an older answer from installing its
  // route — a day composed without the pin, landing after the pin was made,
  // and looking entirely legitimate. A response has to match both generations
  // to be allowed on screen.
  const intentSequenceRef = useRef(0);
  const installedResponseIntentRef = useRef<number | null>(null);
  function installResponse(response: any) {
    // Installation, restore and Undo own the current intent even for legacy
    // entries without inputs or a response that could not compose a route.
    installedResponseIntentRef.current = intentSequenceRef.current;
    setSafeResponse(response);
  }
  const activeRequestRef = useRef<AbortController | null>(null);
  const activePublicReadRef = useRef<AbortController | null>(null);
  const activeLifecycleCancelRef = useRef<(() => void) | null>(null);
  const navigationSuspendedRef = useRef(false);
  const interruptedPlannerRef = useRef(false);
  const blitzRequestRef = useRef<AbortController | null>(null);
  const blitzRequestSequenceRef = useRef(0);
  const skipFirstAdjustRef = useRef(true);
  // Arriving through a share or language link adopts the link's inputs into
  // state. That adoption is not an adjustment: the arrival compose already
  // carries those inputs, so the one re-run it causes is skipped.
  const adoptedInputsRef = useRef(false);
  // Result-screen chrome (design handoff §3): the map can expand in place, and
  // detours are collapsed by default — optional ideas must never read as part
  // of the route.
  const [mapExpanded, setMapExpanded] = useState(false);
  // One explicit, memory-only location session feeds map and line together.
  const [positionScope, setPositionScope] = useState<string | null>(null);
  const [followScope, setFollowScope] = useState<string | null>(null);
  const [positionCentreRequest, setPositionCentreRequest] = useState(0);
  const displayedDate = safeResponse?.days?.[0]?.date ?? safeResponse?.live_events?.selected_date;
  const locationScope = JSON.stringify([mode, mode === "near_me" ? routeAnchorCoords : [placeRef, place],
    dayOffset, displayedDate ?? null, freezeComposeDateIso({ dayOffset })]);
  const positionEnabled = positionScope === locationScope || followScope === locationScope;
  const positionSession = useFollowPosition(positionEnabled);
  const followDayIsToday = dayOffset === 0 && displayedDate === freezeComposeDateIso();
  const street = useStreetDay(typeof displayedDate === "string" ? displayedDate : null,
    safeResponse?.agnostic_route_output_experiment?.context?.time, freezeComposeDateIso());
  useEffect(() => {
    if (positionScope && positionScope !== locationScope) setPositionScope(null);
    if (followScope && followScope !== locationScope) setFollowScope(null);
  }, [positionScope, followScope, locationScope]);
  const locateOnMap = () => {
    setPositionScope(locationScope);
    if (positionEnabled && positionSession.state.status !== "tracking") positionSession.retry();
    setPositionCentreRequest(value => value + 1);
  };
  const stopLocation = () => { setPositionScope(null); setFollowScope(null); };
  const toggleFollow = () => {
    if (followScope === locationScope) setFollowScope(null);
    else {
      setFollowScope(locationScope);
      if (positionEnabled && positionSession.state.status !== "tracking") positionSession.retry();
      setPositionCentreRequest(value => value + 1);
    }
  };
  const [detoursOpen, setDetoursOpen] = useState(false);
  // Below the line, as on the Linje 2 board: Live, the detours, Blitz, then
  // "About this day and map". The route renders those two into these hosts.
  const [detoursHost, setDetoursHost] = useState<HTMLElement | null>(null);
  const [aboutHost, setAboutHost] = useState<HTMLElement | null>(null);
  // A tapped stop expands an inline panel (why it's here, the walk, hours when
  // known, an explicit Maps action) instead of ejecting straight to Google Maps.
  // Single-open accordion: opening one closes the others.
  const [expandedStopKey, setExpandedStopKey] = useState<string | null>(null);
  // Candidate ideas use the same disclosure-first interaction without sharing
  // route-stop state. They remain unsequenced evidence, never route stops.
  const [expandedCandidateKey, setExpandedCandidateKey] = useState<string | null>(null);
  // The Live sheet (design handoff §3B): an explorable events surface. TIME is
  // a real axis over the two server buckets. SCOPE uses the separate
  // live_event_query_v1 contract: route geometry and the trusted day anchor are
  // read-only inputs, while a fresh near-me consent supplies coordinates for
  // Live only. Navigation never changes the day; explicit occurrence choice
  // below uses the ordinary commitment/recomposition path.
  const [liveSheetOpen, setLiveSheetOpen] = useState(false);
  // The open sheet is the what's-on guide, not the day's own Live sheet. Both
  // are one modal to the page: one trigger, one focus trap, one Escape.
  // The value is the date the guide was opened on.
  const [whatsOnOpen, setWhatsOnOpen] = useState<string | null>(null);
  const [liveGroup, setLiveGroup] = useState<HTMLDivElement | null>(null);
  const nearLive = useComesNear(liveGroup);
  const [liveSheetTime, setLiveSheetTime] = useState<"tonight" | "week">("tonight");
  const [liveSheetSort, setLiveSheetSort] = useState<"for_you" | "by_time">("for_you");
  const [liveSheetScope, setLiveSheetScope] = useState<LiveEventScope>("around_place");
  const [liveQueryEvents, setLiveQueryEvents] = useState<LiveEvents | null>(null);
  // A matching explicit lookup may refresh the overview, but never the
  // composed/saved day or its publication and route-upgrade authority.
  const [liveCardObservation, setLiveCardObservation] = useState<{ day: any; intentId: number; events: LiveEvents } | null>(null);
  const [liveQueryPending, setLiveQueryPending] = useState(false);
  const [liveQueryError, setLiveQueryError] = useState<string | null>(null);
  const [liveQueryGeoHint, setLiveQueryGeoHint] = useState<string | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The run following the current day's Live completion capability. The
  // capability itself lives only inside that run.
  const liveCompletionAbortRef = useRef<AbortController | null>(null);
  const liveSheetTriggerRef = useRef<HTMLButtonElement | null>(null);
  const liveSheetDialogRef = useRef<HTMLDivElement | null>(null);
  const liveSheetCloseRef = useRef<HTMLButtonElement | null>(null);
  const liveQueryAbortRef = useRef<AbortController | null>(null);
  const liveSheetOpenedRef = useRef(false);
  const liveSheetPeriodAutomaticRef = useRef(true);
  const liveSheetUpgradeResponseRef = useRef<any>(null);
  const liveNearMeCoordsRef = useRef<{ lat: number; lng: number } | null>(null);
  const liveResponseRef = useRef(safeResponse);
  liveResponseRef.current = safeResponse;
  // A scope request belongs to the published day it was built from. Intent
  // cancellation alone misses queries opened while the previous day is held.
  useEffect(() => {
    const retainCell = Boolean(liveSheetUpgradeResponseRef.current) &&
      liveSheetUpgradeResponseRef.current === safeResponse;
    // Consume on mismatch too: restore/compose can replace a batched upgrade.
    liveSheetUpgradeResponseRef.current = null;
    liveQueryAbortRef.current?.abort();
    liveQueryAbortRef.current = null;
    setLiveQueryEvents(null);
    setLiveCardObservation(null);
    setLiveQueryPending(false);
    setLiveQueryError(null);
    setLiveQueryGeoHint(null);
    // A Live upgrade answers the same question. Keep the reader's cell, but
    // never reuse its old geometry/result. Reopen refreshes a closed sheet.
    if (retainCell && liveSheetOpenedRef.current) {
      if (liveSheetOpen) requestLiveSheetScope(liveSheetScope, liveSheetTime, true).catch(() => {});
      return;
    }
    liveSheetOpenedRef.current = false;
    liveSheetPeriodAutomaticRef.current = true;
    liveNearMeCoordsRef.current = null;
    setLiveSheetScope("around_place");
  }, [safeResponse]);
  const lastEntryRef = useRef<SavedEntry | null>(null); // the latest composed day, for "save"
  // Remembered entries made by keepInPlace: the same day and response as the
  // compose that produced them, with one more kept stop in their ledger.
  const keptInPlaceEntriesRef = useRef(new WeakSet<SavedEntry>());

  // Several days planned as one: the board, and the days built behind this one.
  const trip = useTrip({
    lang,
    busy: () => Boolean(activeRequestRef.current || recomposeTimerRef.current),
    onStored: setSavedDays,
    onLive: (stored) => {
      const shown = lastEntryRef.current;
      if (!shown || shown.id !== stored.id || shown.savedAt !== stored.savedAt || shown.safeResponse?.live_events?.pending !== true) return;
      lastEntryRef.current = stored;
      setCompletedLive({ day: shown.safeResponse, liveEvents: stored.safeResponse.live_events, view: stored.safeResponse, entry: stored });
      const publication = readyPublishedDay(stored.safeResponse.day_snapshot);
      setSharePublication(publication ? { entry: stored, publication } : null);
    },
  });
  const [tripMove, setTripMove] = useState<TripMove | null>(null);
  // Both days as they were before a place changed day, for one Undo.
  const movedRef = useRef<{ source: SavedEntry; target: SavedEntry } | null>(null);
  /** The day on screen is the one to come back to, and the trip's day of its date. */
  function rememberDay(entry: SavedEntry, plan: any = null) {
    writeLS(LAST_KEY, entry);
    trip.put(entry, plan);
  }

  const t = (sv: string, en: string) => (lang === "en" ? en : sv);
  const typedPlaceLabel = place.trim();

  // The page shell is static — keep the browser title aligned with the active planner subject.
  useEffect(() => {
    document.title = typedPlaceLabel ? `${typedPlaceLabel} · Parranda` : plannerPageCopy(lang).title;
  }, [lang, typedPlaceLabel]);

  // Honest staged feedback while a cold place composes (5–20 s): describe what
  // the engine is actually doing, never a fake progress number.
  useEffect(() => {
    if (phase !== "loading") {
      setLoadingStage(0);
      setWaitIsLong(false);
      return;
    }
    const timers = [setTimeout(() => setLoadingStage(1), 4000), setTimeout(() => setLoadingStage(2), 10000),
      setTimeout(() => setWaitIsLong(true), 20000)];
    return () => timers.forEach(clearTimeout);
  }, [phase]);

  type Anchor = { place?: string; coords?: { lat: number; lng: number }; placeSelection?: string | null; selectionLabel?: string; placeRef?: string | null; placeBias?: { lat: number; lng: number }; placeContextSelection?: string };
  const lastRequestedAnchorRef = useRef<Anchor | null>(null);
  // The date the latest compose asked about, so a retry asks the same question.
  const lastComposeDateIsoRef = useRef<string | null>(null);
  // A recreated exact view keeps its selected calendar date through ordinary
  // edits. Only an explicit date choice may resolve Today/Tomorrow again.
  const navigationDateIsoRef = useRef<string | null>(null);
  function resetBlitz() {
    blitzRequestRef.current?.abort();
    blitzRequestRef.current = null;
    blitzRequestSequenceRef.current += 1;
    setBlitzPhase("idle");
    setBlitzResult(null);
    setBlitzPositionFailed(false);
  }

  async function execute(
    anchor: Anchor,
    {
      silent = false,
      langOverride,
      preferencesOverride,
      preferencePriorityOverride,
      interestEdit = false,
      dayEditOverride,
      dayOffsetOverride,
      dateIsoOverride,
      dayWindowOverride,
      walkKeyOverride,
      excludedOverride,
      pinnedOverride,
      commitmentsOverride,
      reviewed,
    }: {
      silent?: boolean;
      langOverride?: Lang;
      preferencesOverride?: string[];
      preferencePriorityOverride?: string[];
      interestEdit?: boolean;
      dayEditOverride?: DayEdit | null;
      dayOffsetOverride?: number;
      dateIsoOverride?: string;
      dayWindowOverride?: DayWindow | null;
      walkKeyOverride?: string;
      excludedOverride?: string[];
      pinnedOverride?: string[];
      commitmentsOverride?: Commitments;
      // The exact terminal answer from a user-confirmed comparison.
      reviewed?: ReviewedEdit;
    } = {},
  ) {
    if (navigationSuspendedRef.current) return;
    const effectivePreferences = preferencesOverride ?? selected;
    const interestRequest = interestEdit || effectivePreferences.some(key => !quickPreferenceKeys.has(key));
    activePublicReadRef.current = null;
    if (!interestEdit || !publicReference || publicReadState) {
      setPublicReference(null);
      setPublicReadState(null);
    }
    if (!interestRequest) setSharePublication(null);
    lastRequestedAnchorRef.current = anchor;
    // An explicit choice already carries the current preferences. An older
    // debounce must not replace it with its previous place-selection closure.
    if (!silent && recomposeTimerRef.current) {
      clearTimeout(recomposeTimerRef.current);
      recomposeTimerRef.current = null;
      setPendingRecompose(false);
    }
    if (!silent && pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    activeRequestRef.current?.abort();
    // The day on screen keeps its Live state until a new day replaces it.
    abortLiveCompletion();
    const controller = new AbortController();
    const requestId = ++requestSequenceRef.current;
    // The intent this request is going out to answer. If the user changes a
    // commitment while it is in flight, this no longer matches and the answer
    // is stale however new the request itself was.
    const intentId = intentSequenceRef.current;
    interestRetryIntentRef.current = null;
    activeRequestRef.current = controller;
    setSupplyPending(false);
    setNavigationInterrupted(false);
    // A valid day for the SAME anchor is held on screen while the next one
    // composes, instead of being destroyed for the 5-20 s the compose takes.
    const nextAnchorKey = anchorKey(anchor);
    // Genuinely new geography drops the ledger; the same anchor keeps it.
    const scopedLedger = scopeCommitmentsToAnchor({
      entries: commitmentsOverride ?? commitments,
      ledgerAnchorKey: commitmentAnchorKeyRef.current,
      nextAnchorKey,
    });
    if (!scopedLedger.applies) {
      commitmentAnchorKeyRef.current = null;
      if (Object.keys(commitments).length) setCommitments({});
    }
    const retention = planRecomposeRetention({
      silent,
      previousStatus: classification?.status ?? null,
      previousAnchorKey: displayedAnchorKeyRef.current,
      nextAnchorKey,
    });
    if (!silent) {
      resetBlitz();
      setStopEditError(null);
      // What was said of a move belongs to the days as they were then.
      setTripMove((move) => move?.state === "building" || move?.state === "leaving" ? move : null);
      liveQueryAbortRef.current?.abort();
      liveQueryAbortRef.current = null;
      setUpgradePending(false);
      setPhase("loading");
      setInterestFailure(null);
      setDayIsStale(retention.keepPrevious);
      // The last account described the day this request is replacing; it is
      // not true of whatever comes back.
      setDayChange(null);
      if (!retention.keepPrevious) {
        setClassification(null);
        installResponse(null);
        setSharePublication(null);
        displayedAnchorKeyRef.current = null;
      }
      setServiceRefusal(null);
      setExpandedStopKey(null);
      setExpandedCandidateKey(null);
      liveNearMeCoordsRef.current = null;
      setLiveSheetScope("around_place");
      setLiveQueryEvents(null);
      setLiveQueryPending(false);
      setLiveQueryError(null);
      setLiveQueryGeoHint(null);
    }
    let requestedLiveKeeps: string[] = [], requestedLiveKeep: string | null = null;
    const refuseLivePlan = () => {
      setStopEditError("live_not_preserved");
      setStopEditFeedback(null);
      const baseline = undoBaselineRef.current;
      undoBaselineRef.current = null;
      if (retention.keepPrevious && baseline) {
        setDayChange({ previous: baseline.entry, previousShare: baseline.share, summary: describeDayChange(baseline.entry, baseline.entry) });
        setDayIsStale(true);
      }
      setUpgradePending(false);
      setLiveFollowing(false);
      setPhase("done");
    };
    try {
      const effectiveWalkKey = walkKeyOverride ?? walkKey;
      const effectiveDayWindow = normalizeDayWindow(dayWindowOverride !== undefined ? dayWindowOverride : dayWindow);
      const effectiveDateIso = freezeComposeDateIso({
        dayOffset: dayOffsetOverride ?? dayOffset,
        // The occurrence was chosen for the displayed absolute day. Crossing
        // midnight before debounce cannot silently turn it into another day.
        dateIsoOverride: dateIsoOverride ?? livePlanPendingRef.current?.slice(5, 15),
      });
      lastComposeDateIsoRef.current = effectiveDateIso;
      // What the day is stored under: how far ahead that date is now.
      const effectiveDayOffset = dayOffsetOverride ?? (dateIsoOverride ? offsetOfDate(effectiveDateIso) : null) ?? dayOffset;
      const effectivePriority = normalizePreferencePriority(preferencePriorityOverride ?? preferencePriority, effectivePreferences);
      const firstChoice = effectivePriority[0];
      const baseline = undoBaselineRef.current;
      const interestBaseline = interestEdit && !silent && retention.keepPrevious && baseline &&
        baseline.entry === lastEntryRef.current && baseline.anchorKey === nextAnchorKey &&
        baseline.entry.dateIso === effectiveDateIso ? baseline : null;
      const editScope = dayEditScopeRef.current;
      const effectiveDayEdit = dayEditOverride !== undefined ? normalizeDayEdit(dayEditOverride)
        : editScope?.anchorKey === nextAnchorKey && editScope.dateIso === effectiveDateIso ? normalizeDayEdit(dayEdit) : null;
      const activeLedger = scopeLiveChoices(scopedLedger.entries, effectiveDateIso);
      requestedLiveKeeps = activeLedger.liveEventChoices.filter(choice => choice.action === "keep").map(choice => choice.occurrence_id);
      requestedLiveKeep = requestedLiveKeeps[0] ?? null;
      if (requestedLiveKeep) {
        // Revalidation (including retry) needs a fresh acknowledgement too.
        setAppliedPins(previous => previous.filter(pin => !requestedLiveKeeps.includes(pin.id)));
      }
      // An explicit retry still replaces the same on-screen answer. Preserve
      // its exact Undo baseline just as the debounced initial choice does.
      if (requestedLiveKeep && !silent && retention.keepPrevious && !undoBaselineRef.current && isUndoableDay(lastEntryRef.current)) {
        undoBaselineRef.current = { entry: lastEntryRef.current!, anchorKey: displayedAnchorKeyRef.current };
      }
      const rhythm = DAY_RHYTHMS.find((p: { key: string }) => p.key === effectiveWalkKey) ?? DAY_RHYTHMS[1];
      // Frozen here, beside the request that carries them: whatever the ledger
      // does while this is in flight, THIS is what the answer will have
      // answered. Labels travel with the ids so the verdict can name a place
      // the user has since released.
      const sentPinIds = pinnedOverride ?? activeLedger.pinnedIds;
      const sentPins = sentPinIds.map((id: string) => ({
        id,
        kind: "pin" as const,
        label: String(activeLedger.entries[id]?.label ?? commitments[id]?.label ?? ""),
      }));
      const avoidedDays = reusePlannedAt === nextAnchorKey ? [] : otherDaysHere(readLS<SavedEntry[]>(SAVED_KEY, []), { anchorKey: nextAnchorKey, dateIso: effectiveDateIso });
      const tripDays = !anchor.coords && !effectiveDayEdit
        ? trip.requestFor(effectiveDateIso, { selected: effectivePreferences, preferencePriority: effectivePriority, walkKey: effectiveWalkKey }) : null;
      const standing = standingDayRef.current;
      const payload = buildAnywherePayload({
        place: anchor.place,
        coords: anchor.coords ?? null,
        placeSelection: anchor.placeSelection,
        placeRef: anchor.placeRef,
        placeBias: anchor.placeBias,
        placeContextSelection: anchor.placeContextSelection,
        dates: [effectiveDateIso],
        preferences: effectivePreferences,
        preferencePriority: effectivePriority,
        dayEdit: effectiveDayEdit,
        dayRhythm: rhythm.key,
        excludedCandidateIds: [...new Set([
          ...(excludedOverride ?? activeLedger.excludedIds),
          ...(effectiveDayEdit ? [effectiveDayEdit.candidate_id, ...effectiveDayEdit.removed_candidate_ids] : []),
        ])].filter(id => !id.startsWith("live:")),
        visitedCandidateIds: plannedPlaceIds(avoidedDays),
        pinnedCandidateIds: sentPinIds.filter(id => !id.startsWith("live:")),
        liveEventChoices: activeLedger.liveEventChoices,
        standingCandidateIds: standing && standing.entry === lastEntryRef.current && standing.dateIso === effectiveDateIso && standing.anchorKey === nextAnchorKey &&
          standing.interests === effectivePreferences.join() ? standing.ids.filter((id) => !activeLedger.excludedIds.includes(id)) : [],
        // An explicit interest edit is the reader's own choice, never the mode.
        intentMode: choosesEnabled && !interestEdit ? intentMode : null,
        dayWindow: effectiveDayWindow,
        foodNeeds: readFoodNeeds(),
      });
      const { response, body: rawBody } = reviewed ?? await fetchPlannerLifecycle(`/api/route-recommendations?lang=${langOverride ?? lang}&${LIVE_COMPLETION_QUERY}${anchor.coords ? "" : "&include_day_snapshot=1"}`, {
        payload: tripDays ? { ...payload, trip_days: tripDays } : payload,
        signal: controller.signal,
        onCancellationReady: (cancel) => {
          if (
            controller.signal.aborted ||
            requestId !== requestSequenceRef.current ||
            intentId !== intentSequenceRef.current
          ) {
            cancel();
            return;
          }
          activeLifecycleCancelRef.current = cancel;
        },
        onPending: ({ stage }) => {
          if (requestId !== requestSequenceRef.current || intentId !== intentSequenceRef.current) return;
          setSupplyPending(true);
          setSupplyStage(stage);
        },
      });
      if (
        controller.signal.aborted ||
        requestId !== requestSequenceRef.current ||
        intentId !== intentSequenceRef.current
      ) return;
      setSupplyPending(false);
      // The Live completion capability is a bearer token: it leaves the
      // response here, before anything can store, share or render it.
      let { body, capability: liveCapability } = takeLiveCompletion(rawBody);
      const refusal = composeServiceRefusal(response.status, body);
      if (refusal) {
        if (requestedLiveKeep && !interestEdit) {
          setServiceRefusal(refusal);
          refuseLivePlan();
          return;
        }
        if (interestRequest && retention.keepPrevious) interestRetryIntentRef.current = intentId;
        // A refused manual attempt has not replaced the published day. Keep
        // that answer, mark it stale, and retain its Undo baseline for either
        // immediate Undo or a later explicit retry. Ordinary refusals below
        // keep their existing no-day policy.
        if (effectiveDayEdit && retention.keepPrevious) {
          const baseline = undoBaselineRef.current;
          if (baseline) setDayChange({ previous: baseline.entry, previousShare: baseline.share, summary: describeDayChange(baseline.entry, baseline.entry) });
          setStopEditError("not_confirmed");
          setStopEditFeedback(null);
          setServiceRefusal(refusal);
          setDayIsStale(true);
          setUpgradePending(false);
          setLiveFollowing(false);
          setPhase("error");
          return;
        }
        if (interestRequest && retention.keepPrevious) {
          const baseline = undoBaselineRef.current;
          if (baseline) setDayChange({ previous: baseline.entry, previousShare: baseline.share, summary: describeDayChange(baseline.entry, baseline.entry) });
          setServiceRefusal(refusal);
          setLiveFollowing(false);
          setPhase("error");
          return;
        }
        undoBaselineRef.current = null;
        setDayChange(null);
        setServiceRefusal(refusal);
        setSharePublication(null);
        setClassification(null);
        installResponse(null);
        displayedAnchorKeyRef.current = null;
        // A transport or capacity refusal composed no day at all, so there is
        // no evidence that any commitment could not be met. Reporting one here
        // would invent a verdict out of a network failure.
        setAppliedPins([]);
        setAppliedRefusals([]);
        setDayIsStale(false);
        setUpgradePending(false);
        setPhase("done");
        return;
      }
      if (!response.ok) throw new Error(`compose_http_${response.status}`);
      if (requestedLiveKeep && body?.live_events?.pending === true && liveCapability?.routeUpgrade === "explicit_request") {
        // A cold explicit choice is still the original request. Hold the old
        // answer until its own bounded producer can publish that exact choice;
        // never install a preliminary day or start another acquisition.
        setLiveFollowing(true);
        const completion = await followLiveCompletion({ capability: liveCapability, signal: controller.signal });
        if (controller.signal.aborted || requestId !== requestSequenceRef.current || intentId !== intentSequenceRef.current) return;
        setLiveFollowing(false);
        if (completion.upgrade?.kind !== "applied") {
          refuseLivePlan();
          return;
        }
        body = takeLiveCompletion(completion.upgrade.result).body;
        // This capability was already consumed in the active execution. The
        // installed result must not start a second background completion run.
        liveCapability = null;
      }
      const decision = anywhereDecision();
      if (!requestedLiveKeep && (effectivePreferences.includes("live_music") || interestBaseline) && liveCapability &&
          body?.live_events?.pending === true) {
        const preliminary = decision.classifyAnywhereResult(body);
        const composed = decision.isComposedStatus(preliminary.status);
        if ((effectivePreferences.includes("live_music") && (!composed ||
              routePreferenceCoverage(primaryRouteStops(body), effectivePreferences).covered_preferences.length === 0)) ||
            (composed && longerFirstChoiceFallback(interestBaseline?.entry.safeResponse, body, firstChoice))) {
          // Finish this request's own Live evidence before deciding or asking.
          // A pending decision can outlive the original Live capability.
          setLiveFollowing(true);
          let terminalLive = null;
          let terminalSnapshot: LiveDaySnapshot | undefined;
          const completion = await followLiveCompletion({
            capability: liveCapability, signal: controller.signal,
            onLiveEvents: (events, snapshot) => { terminalLive = events; terminalSnapshot = snapshot; },
          });
          if (controller.signal.aborted || requestId !== requestSequenceRef.current || intentId !== intentSequenceRef.current) return;
          setLiveFollowing(false);
          body = completion.upgrade?.kind === "applied"
            ? takeLiveCompletion(completion.upgrade.result).body
            : { ...body, day_snapshot: terminalSnapshot,
              live_events: terminalLive ?? { ...body.live_events, pending: false, coverage: "unavailable" } };
          liveCapability = null;
        }
      }
      // With a coords anchor there is no typed text and no label to fall back
      // on: the engine's resolved label wins when present, and otherwise the
      // page names the position itself, in the language it is showing now
      // ("A day near you"). A label baked in here would keep the language of
      // the render that sent the request.
      const fallbackLabel = anchor.place ?? "";
      const requestLang = langOverride ?? lang;
      let cls = decision.classifyAnywhereResult(body, { place: fallbackLabel });
      let safe = decision.safeResponseFor(body, cls);
      if (requestedLiveKeep && (!decision.isComposedStatus(cls.status) || safe?.days?.[0]?.date !== effectiveDateIso ||
          !requestedLiveKeeps.every(id => primaryRouteStops(safe).some((stop: any) => stop.is_live_event === true &&
            stop.live_choice_eligible === true && stop.live_occurrence_id === id)))) {
        refuseLivePlan();
        return;
      }
      const dayEditOutcome = body?.agnostic_route_output_experiment?.day_edit;
      if (effectiveDayEdit && dayEditOutcome?.status !== "applied") {
        setStopEditError(dayEditOutcome?.reason === "no_safe_replacement"
          ? "no_safe_replacement" : "not_confirmed");
        const baseline = undoBaselineRef.current;
        undoBaselineRef.current = null;
        if (retention.keepPrevious && baseline) {
          setDayChange({ previous: baseline.entry, previousShare: baseline.share, summary: describeDayChange(baseline.entry, baseline.entry) });
          setDayIsStale(true);
        } else {
          setClassification({ status: "unavailable", hasStructure: false, placeLabel: fallbackLabel });
          installResponse({ ...safe, days: [] });
          displayedAnchorKeyRef.current = null;
        }
        setPhase("done");
        return;
      }
      let authoritativePlace = anchor.place;
      const resolution = body?.agnostic_route_output_experiment?.intake?.resolved;
      if (!anchor.coords && typeof resolution?.selection_id === "string") {
        const requestedRef = validPlaceRef(anchor.placeRef);
        const resolvedRef = validPlaceRef(resolution.place_ref);
        anchor = {
          ...anchor,
          place: anchor.place || (typeof resolution.label === "string" ? resolution.label : undefined),
          placeSelection: resolution.selection_id,
          selectionLabel: resolution.label || anchor.selectionLabel,
          placeRef: validPlaceRef(resolution.place_ref) ?? anchor.placeRef,
        };
        authoritativePlace = anchor.place;
        lastRequestedAnchorRef.current = anchor;
        if (anchor.place) setPlace(anchor.place);
        setPlaceSelection(anchor.placeSelection ?? null);
        setSelectionLabel(anchor.selectionLabel);
        setPlaceRef(anchor.placeRef ?? null);
        // This current response attests the query's canonical anchor. Move the
        // ledger with it so later adjustments do not mistake a qualified label
        // for different geography. A conflicting durable identity never moves
        // choices, and stale responses were rejected before this boundary.
        if (scopedLedger.applies && commitmentAnchorKeyRef.current === nextAnchorKey &&
            (!requestedRef || requestedRef === resolvedRef)) {
          commitmentAnchorKeyRef.current = anchorKey(anchor);
        }
      }
      const resolvedInterestAttempt = cls.status === "structure_only" || decision.isComposedStatus(cls.status) ||
        body?.agnostic_route_output_experiment?.intake?.status === "resolved";
      if (interestRequest && (interestEdit || !requestedLiveKeep) && !pendingStopEditRef.current &&
          effectivePreferences.length > 0 && resolvedInterestAttempt && cls.status !== "edited_empty" &&
          routePreferenceCoverage(primaryRouteStops(safe), effectivePreferences).covered_preferences.length === 0) {
        setInterestFailure({ liveEvents: safe?.live_events ?? null });
        const previous = lastEntryRef.current;
        if (retention.keepPrevious && previous?.dateIso === effectiveDateIso && isUndoableDay(previous)) {
          // Keep the accepted answer together with its applied inputs. Offer
          // Undo even when the route is identical and only the inputs changed.
          const baseline = undoBaselineRef.current;
          undoBaselineRef.current = null;
          if (baseline) setDayChange({ previous: baseline.entry, previousShare: baseline.share, summary: describeDayChange(baseline.entry, baseline.entry) });
          setUpgradePending(false);
          setLiveFollowing(false);
          setPhase("done");
          return;
        }
        // A generic route with zero exact matches is not this request's day.
        // Keep its safe place and Live evidence available without its route.
        if (decision.isComposedStatus(cls.status)) {
          const withoutRoute = { ...safe, days: [] };
          cls = decision.classifyAnywhereResult(withoutRoute, { place: fallbackLabel });
          safe = decision.safeResponseFor(withoutRoute, cls);
        }
      }
      // Atomically replace the previous answer with the current verdict.
      const composedNow = decision.isComposedStatus(cls.status);
      const tradeoff = composedNow ? longerFirstChoiceFallback(interestBaseline?.entry.safeResponse, safe, firstChoice) : null;
      if (tradeoff && interestBaseline) {
        // Approval adopts the already finished reply through the same path.
        // New inputs and navigation invalidate both buttons immediately.
        const current = () => !controller.signal.aborted && requestId === requestSequenceRef.current &&
          intentId === intentSequenceRef.current;
        const accepted = await new Promise<boolean>(resolve => {
          const cancel = () => resolve(false);
          controller.signal.addEventListener("abort", cancel, { once: true });
          const accept = () => {
            controller.signal.removeEventListener("abort", cancel);
            resolve(current());
          };
          setInterestFailure({ liveEvents: null, offer: { ...tradeoff, accept, current } });
          const previous = interestBaseline.entry;
          setDayChange({ previous, previousShare: interestBaseline.share, summary: describeDayChange(previous, previous) });
          setPhase("done");
        });
        if (!accepted || !current()) return;
        setInterestFailure(null);
      }
      if (interestEdit) {
        setPublicReference(null);
        setPublicReadState(null);
      }
      if (interestEdit && composedNow) focusBeforeInterestResultRef.current = document.activeElement;
      setClassification(cls);
      installResponse(safe);
      setAnsweredIntentMode(payload.intent_mode ?? null);
      displayedAnchorKeyRef.current = anchorKey(anchor);
      // This day answered exactly the pins this request carried. Recording them
      // here — beside the classification, not beside the click — is what ties
      // the unhonoured verdict to a day that was actually asked. Only a verdict
      // that CONTAINS a day can leave a commitment unmet by it: structure_only
      // and unavailable composed no day, so there is nothing for a pin to have
      // failed to fit into and the snapshot stays empty.
      const acceptedEditedEmpty = cls.status === "edited_empty";
      // Persist the applied selection, never a one-shot replacement command.
      // Reload asks to retain this result instead of replacing the slot again.
      let persistedDayEdit = effectiveDayEdit;
      if (effectiveDayEdit && (composedNow || acceptedEditedEmpty) && dayEditOutcome?.status === "applied") {
        const publishedStops = primaryRouteStops(safe);
        const publishedIds = publishedStops
          .map((stop: any) => String(stop?.id ?? stop?.place_id ?? stop?.candidate_id ?? ""));
        persistedDayEdit = normalizeDayEdit({ ...effectiveDayEdit, action: "remove",
          retained_candidate_ids: publishedIds, target_stop_count: publishedIds.length, replacement_preference: null });
        dayEditScopeRef.current = { anchorKey: anchorKey(anchor), dateIso: effectiveDateIso };
        if (JSON.stringify(persistedDayEdit) !== JSON.stringify(dayEdit)) {
          adoptedInputsRef.current = true;
          setDayEdit(persistedDayEdit);
        }
        const pendingEdit = pendingStopEditRef.current;
        if (pendingEdit) {
          const replacementId = dayEditOutcome.replacement_candidate_id;
          const replacement = pendingEdit.action === "replace" && typeof replacementId === "string" && replacementId
            ? publishedStops[publishedIds.indexOf(replacementId)] : undefined;
          setStopEditFeedback({
            action: pendingEdit.action,
            originalLabel: stopTitleText(pendingEdit.stops[pendingEdit.order.indexOf(pendingEdit.candidateId)], lang) || pendingEdit.originalLabel,
            replacementLabel: stopTitleText(replacement, lang),
            lost: (Array.isArray(dayEditOutcome.unavailable_retained_candidate_ids) ? dayEditOutcome.unavailable_retained_candidate_ids : [])
              .map((id: string) => stopTitleText(pendingEdit.stops[pendingEdit.order.indexOf(id)], lang)).filter(Boolean),
            reordered: stopEditReordered(pendingEdit.order, publishedIds, {
              edited: pendingEdit.candidateId,
              replacement: replacement && typeof replacementId === "string" ? replacementId : null,
            }),
          });
        }
      }
      const refusalsNow: Array<{ id: string; reason: string | null }> = composedNow ? [
        ...(Array.isArray(body?.agnostic_route_output_experiment?.pinned_candidates?.unhonored) ? body.agnostic_route_output_experiment.pinned_candidates.unhonored : []),
        ...(Array.isArray(body?.agnostic_route_output_experiment?.live_event_choices?.unhonored) ? body.agnostic_route_output_experiment.live_event_choices.unhonored : []),
      ] : [];
      setAppliedPins(composedNow ? sentPins : []);
      setAppliedRefusals(refusalsNow);
      setDayIsStale(false);
      setServiceRefusal(null);
      setRouteAnchorCoords(anchor.coords ?? null);
      setPhase("done");
      if (silent) setUpgradePending(false);
      // Retention: remember this composed day so a reload doesn't lose it, and
      // so the user can save it. A fresh compose is LIVE, so clear the snapshot
      // flag. A SILENT upgrade also refreshes the stored entry (so save/share use
      // the upgraded day) but never touches the snapshot flag.
      if (!silent || safe?.place_structure) {
        const prefs = effectivePreferences;
        const entry = buildSavedEntry({
          city: null,
          place: authoritativePlace,
          placeLabel: anchor.selectionLabel,
          label: anchor.selectionLabel || authoritativePlace || (requestLang === "en" ? "My position" : "Min position"),
          dateIso: effectiveDateIso,
          savedAt: new Date().toISOString(),
          safeResponse: safe,
          classification: cls,
          // The mode is the anchor's, not this render's: an arrival composes
          // from the first render, before the near-me mode it set has landed.
          inputs: { city: null, place: authoritativePlace ?? null, placeSelection: anchor.placeSelection, placeRef: anchor.placeRef ?? null, placeLabel: anchor.selectionLabel, mode: anchor.coords ? "near_me" : "typed", dayOffset: effectiveDayOffset, walkKey: effectiveWalkKey, selected: prefs, preferencePriority: effectivePriority, dayEdit: persistedDayEdit, liveSheetSort, intentMode: payload.intent_mode ?? null, ...(effectiveDayWindow ? { dayWindow: effectiveDayWindow } : {}),
            ...(avoidedDays.length ? { avoidedDates: avoidedDays.map((day) => day.dateIso!) } : {}), ...(reusePlannedAt === nextAnchorKey && nextAnchorKey ? { reusePlannedAt } : {}) },
          // Frozen from the SAME request that produced this day: the ledger it
          // carried and the verdict that came back. Recorded here rather than
          // at save time, because by then the live ledger may have moved on
          // and would no longer describe what these stops answered.
          commitments: buildCommitmentSnapshot({
            anchorKey: anchorKey(anchor),
            // Bound to the SAME identity the entry is stored under. An anchor
            // alone is not enough: two saved days can share a place and differ
            // in date, preferences, or walking contract, and each answered its
            // own question.
            dayKey: savedEntryId({
              city: null,
              place: anchor.place ?? null,
              placeLabel: anchor.selectionLabel,
              dateIso: effectiveDateIso,
              selected: prefs,
              walkKey: effectiveWalkKey,
              preferencePriority: effectivePriority,
              dayEdit: persistedDayEdit,
              intentMode: payload.intent_mode ?? null,
              dayWindow: effectiveDayWindow,
            }),
            entries: activeLedger.entries,
            appliedPins: decision.isComposedStatus(cls.status) ? sentPins : [],
            refusals: refusalsNow,
          }),
        });
        lastEntryRef.current = entry;
        const publication = !anchor.coords && body?.live_events?.pending !== true && (composedNow || acceptedEditedEmpty) ? readyPublishedDay(body?.day_snapshot) : null;
        setSharePublication(publication ? { entry, publication } : null);
        // Only a day may replace the remembered day: a place that could not be
        // resolved or composed must not take over "Continue" on the landing.
        if (composedNow || acceptedEditedEmpty) {
          if (!silent && !trip.has(effectiveDateIso)) trip.leave();
          const plan = tripDays ? body?.trip_plan ?? null : null;
          const own = silent ? null : trip.ownDay(entry, plan);
          if (own) {
            const baseline = undoBaselineRef.current;
            restoreEntry(own);
            // Changed into a day the reader had planned before: the one it was comes back with Undo.
            if (baseline && baseline.anchorKey !== null && baseline.anchorKey === anchorKey(anchor)) {
              setDayChange({ previous: baseline.entry, previousShare: baseline.share, summary: describeDayChange(baseline.entry, own, { trigger: baseline.trigger ?? null }) });
            }
            writeLS(LAST_KEY, own);
            trip.run();
            return;
          }
          rememberDay(entry, plan);
          trip.run();
        } else trip.missed(effectiveDateIso, resolvedInterestAttempt, anchor.coords ? {} : anchor);
        if (!silent) {
          setRestoredAt(null);
          setNavigationCapturedAt(null);
        }
        if (!silent) {
          // Only an adjustment leaves a baseline behind, and only for the place
          // it was made in: an arrival, a rebuild or a new place has nothing to
          // undo back to.
          const baseline = undoBaselineRef.current;
          undoBaselineRef.current = null;
          setDayChange(
            baseline && baseline.anchorKey !== null && baseline.anchorKey === anchorKey(anchor)
              ? { previous: baseline.entry, previousShare: baseline.share, summary: describeDayChange(baseline.entry, entry, { trigger: baseline.trigger ?? null }) }
              : null,
          );
        } else {
          // A silent follow-up refines the same inputs' day; the account keeps
          // describing the day actually on screen.
          setDayChange((current) =>
            current ? { ...current, summary: describeDayChange(current.previous, entry) } : current,
          );
        }
      }
      // Pending Live is read through the original compose's own capability,
      // never by recomposing the route.
      if (liveCapability && safe) startLiveCompletion(liveCapability, requestId, intentId, safe, interestEdit,
        tradeoff ? safe : interestBaseline?.entry.safeResponse);
      else setLiveFollowing(false);
      // A bounded silent re-ask covers cold-start honesty gaps. The POLICY —
      // which composes re-ask, and with what delay — is the pure, unit-tested
      // planComposeFollowup; this block only owns the timer and state.
      const followup = planComposeFollowup({
        supplyLifecycleComplete: true,
        composed: cls.status === "composed",
        structureOnly: cls.status === "structure_only",
        hasStructure: Boolean(safe?.place_structure),
        transientSourceRetry: decision.shouldRetryTransientSource(body, cls),
        silent,
      });
      if (followup.schedule) {
        if (followup.upgradePending) setUpgradePending(true);
        if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
        const effectiveExcluded = excludedOverride ?? activeLedger.excludedIds;
        const effectivePinned = pinnedOverride ?? activeLedger.pinnedIds;
        const followupIntentId = intentSequenceRef.current;
        pollTimerRef.current = setTimeout(() => {
          pollTimerRef.current = null;
          if (followupIntentId !== intentSequenceRef.current) return;
          execute(anchor, {
            silent: true,
            langOverride: langOverride ?? lang,
            preferencesOverride: effectivePreferences,
            interestEdit,
            preferencePriorityOverride: effectivePriority,
            dayEditOverride: persistedDayEdit,
            dayOffsetOverride: effectiveDayOffset,
            dateIsoOverride: effectiveDateIso,
            dayWindowOverride: effectiveDayWindow,
            walkKeyOverride: effectiveWalkKey,
            excludedOverride: effectiveExcluded,
            pinnedOverride: effectivePinned,
          }).catch(() => {});
        }, followup.delayMs ?? 0);
      }
    } catch {
      if (
        controller.signal.aborted ||
        requestId !== requestSequenceRef.current ||
        intentId !== intentSequenceRef.current
      ) return;
      setLiveFollowing(false);
      if (requestedLiveKeep) {
        refuseLivePlan();
        return;
      }
      if (silent) {
        setUpgradePending(false);
      } else {
        setPhase("error");
      }
    } finally {
      if (!silent && requestId === requestSequenceRef.current && intentId === intentSequenceRef.current) {
        setModeAwaiting(false);
      }
      if (activeRequestRef.current === controller) {
        activeRequestRef.current = null;
        activeLifecycleCancelRef.current = null;
        setSupplyPending(false);
        setStopEditPending(false);
        pendingStopEditRef.current = null;
        livePlanPendingRef.current = null;
        setLivePlanPending(false);
      }
    }
  }

  function abortLiveCompletion() {
    liveCompletionAbortRef.current?.abort();
    liveCompletionAbortRef.current = null;
  }

  // For a day installed without a compose (restore, undo): nothing follows it.
  function stopLiveCompletion() {
    abortLiveCompletion();
    setLiveFollowing(false);
  }

  // Follow the day's own Live completion capability. Its terminal Live result
  // updates only the day it belongs to; an upgraded day, when the server
  // authorized and applied one, replaces that day only while its generation is
  // still the current one and it is still the day on screen. The route is
  // never recomposed here.
  function startLiveCompletion(capability: LiveCompletionCapability, requestId: number, intentId: number, installed: any,
    preserveInterestUndo = false, interestBaseline?: any) {
    abortLiveCompletion();
    const controller = new AbortController();
    liveCompletionAbortRef.current = controller;
    setLiveFollowing(true);
    // The remembered entry for this day, while it is still the remembered one.
    let entry = installed?.days?.length > 0 && lastEntryRef.current?.safeResponse === installed
      ? lastEntryRef.current : null;
    // A stop kept in place re-binds the remembered entry to this same day and
    // response with one more pin. The Live list still belongs to that day, so
    // the run follows the re-bind; the route upgrade does not, because it
    // replays the compose from before the Keep and would rebuild the day the
    // reader has just settled.
    let keptSince = false;
    const remembered = () => {
      const now = lastEntryRef.current;
      if (entry && now && now !== entry && keptInPlaceEntriesRef.current.has(now) &&
          now.id === entry.id && now.safeResponse === entry.safeResponse) {
        entry = now;
        keptSince = true;
      }
      return Boolean(entry) && lastEntryRef.current === entry;
    };
    const current = () =>
      !controller.signal.aborted &&
      requestId === requestSequenceRef.current &&
      intentId === intentSequenceRef.current &&
      liveResponseRef.current === installed;
    followLiveCompletion({
      capability,
      signal: controller.signal,
      onLiveEvents: (liveEvents, daySnapshot) => {
        if (!current()) return;
        const { day_snapshot: previousSnapshot, ...original } = installed;
        const view = { ...original, live_events: liveEvents,
          ...(daySnapshot ? { day_snapshot: daySnapshot } : {}) };
        if (entry && remembered()) {
          entry = { ...entry, safeResponse: view };
          lastEntryRef.current = entry;
          rememberDay(entry);
        }
        // Keep the route object stable for the Live sheet's queries, while
        // binding its displayed terminal sidecar to this exact remembered view.
        setCompletedLive({ day: installed, liveEvents, view, entry });
        const publication = readyPublishedDay(daySnapshot);
        setSharePublication(publication && entry && remembered() ? { entry, publication } : null);
      },
      allowUpgrade: () => {
        remembered();
        return !keptSince;
      },
    })
      .then((outcome) => {
        if (liveCompletionAbortRef.current === controller) liveCompletionAbortRef.current = null;
        if (!current()) return;
        setLiveFollowing(false);
        if (outcome.upgrade?.kind === "applied" && entry && remembered() && !keptSince) {
          installLiveUpgrade(outcome.upgrade.result, entry, preserveInterestUndo, interestBaseline);
        }
      })
      .catch(() => {});
  }

  // Called only while the run's generation is current: every adjustment,
  // commitment, restore, undo and compose bumps the generation first, so a
  // newer question always wins over this answer.
  function installLiveUpgrade(result: any, previous: SavedEntry, preserveInterestUndo = false, interestBaseline?: any) {
    const decision = anywhereDecision();
    const cls = decision.classifyAnywhereResult(result, { place: previous.place ?? "" });
    if (!decision.isComposedStatus(cls.status)) return;
    const safe = decision.safeResponseFor(result, cls);
    if (interestBaseline) {
      const firstChoice = normalizePreferencePriority(previous.inputs?.preferencePriority, previous.inputs?.selected)[0];
      if (longerFirstChoiceFallback(interestBaseline, safe, firstChoice)) return;
    }
    const ledger = readCommitmentSnapshot(previous.commitments, { anchorKey: displayedAnchorKeyRef.current, dayKey: previous.id });
    const choices = scopeLiveChoices(ledger.applies ? ledger.entries : {}, previous.dateIso ?? "").liveEventChoices;
    if (choices.some(choice => choice.action === "keep" && !primaryRouteStops(safe).some((stop: any) =>
      stop.is_live_event === true && stop.live_choice_eligible === true && stop.live_occurrence_id === choice.occurrence_id))) return;
    // Same question, same identity: only the day that answers it changed.
    const upgraded: SavedEntry = { ...previous, savedAt: new Date().toISOString(), safeResponse: safe, classification: cls };
    // An applied route is a different answer: only its own new publication may
    // be shared. Never retain the earlier route's reference or a GPS identity.
    const publication = upgraded.inputs?.mode === "typed"
      ? readyPublishedDay(result?.day_snapshot) : null;
    setSharePublication(publication ? { entry: upgraded, publication } : null);
    lastEntryRef.current = upgraded;
    rememberDay(upgraded);
    liveResponseRef.current = safe;
    liveSheetUpgradeResponseRef.current = safe;
    setClassification(cls);
    installResponse(safe);
    const unhonored = result?.agnostic_route_output_experiment?.pinned_candidates?.unhonored;
    setAppliedRefusals([...(Array.isArray(unhonored) ? unhonored : []), ...(Array.isArray(result?.agnostic_route_output_experiment?.live_event_choices?.unhonored) ? result.agnostic_route_output_experiment.live_event_choices.unhonored : [])]);
    setExpandedStopKey(null);
    setExpandedCandidateKey(null);
    // A grouped edit and its own Live completion are one change to Undo.
    setDayChange(current => {
      const baseline = preserveInterestUndo && current ? current : { previous };
      return { ...baseline, summary: describeDayChange(baseline.previous, upgraded, { cause: "live" }) };
    });
  }

  const cancelActivePlannerForNavigation = () => {
    livePlanPendingRef.current = null;
    setLivePlanPending(false);
    navigationSuspendedRef.current = true;
    const publicRead = activePublicReadRef.current;
    activePublicReadRef.current = null;
    if (publicRead) setPublicReadState("unreachable");
    interruptedPlannerRef.current ||= Boolean((activeRequestRef.current && activeRequestRef.current !== publicRead) || recomposeTimerRef.current);
    requestSequenceRef.current += 1;
    intentSequenceRef.current += 1;
    retryGenerationRef.current += 1;
    retryInFlightRef.current = false;
    // BFCache freezes timers rather than unmounting React. Neither an old
    // adjustment nor a scheduled Live composition may wake on return.
    if (recomposeTimerRef.current) clearTimeout(recomposeTimerRef.current);
    recomposeTimerRef.current = null;
    setPendingRecompose(false);
    if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
    pollTimerRef.current = null;
    abortLiveCompletion();
    const cancelLifecycle = activeLifecycleCancelRef.current;
    activeLifecycleCancelRef.current = null;
    // The lifecycle cancellation must be initiated synchronously before the
    // browser tears down this document. The AbortController remains the local
    // stale-result guard; cancelLifecycle owns the server/provider boundary.
    cancelLifecycle?.();
    activeRequestRef.current?.abort();
    activeRequestRef.current = null;
  };

  useEffect(() => {
    // pagehide covers address-bar/direct navigation and browser back/forward,
    // including bfcache transitions. Change place calls the same function at
    // click time so its DELETE starts before the link's default navigation.
    window.addEventListener("pagehide", cancelActivePlannerForNavigation);
    const resumeFromHistory = (event: PageTransitionEvent) => {
      if (!event.persisted || !navigationSuspendedRef.current) return;
      navigationSuspendedRef.current = false;
      setSupplyPending(false);
      setUpgradePending(false);
      if (interruptedPlannerRef.current) {
        interruptedPlannerRef.current = false;
        // The old execution was cancelled, not paused on the server. Keep the
        // day and editable inputs, but require one explicit current-input retry.
        setNavigationInterrupted(true);
        setPhase("error");
      }
    };
    window.addEventListener("pageshow", resumeFromHistory);
    return () => {
      window.removeEventListener("pagehide", cancelActivePlannerForNavigation);
      window.removeEventListener("pageshow", resumeFromHistory);
      if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
      cancelActivePlannerForNavigation();
      blitzRequestRef.current?.abort();
      liveQueryAbortRef.current?.abort();
    };
  }, []);

  // Show a stored day WITHOUT re-fetching. A restored day is a snapshot (events /
  // "today" may be stale), so restoredAt is set and the UI labels it + offers rebuild.
  function restoreEntry(entry: SavedEntry, restoreViewFromStorage = false, kind: "saved" | "navigation" | "trip" = "saved") {
    activePublicReadRef.current = null;
    setPublicReference(null);
    setPublicReadState(null);
    setSharePublication(null);
    trip.follow(entry);
    setTripMove(null);
    livePlanPendingRef.current = null;
    setLivePlanPending(false);
    resetBlitz();
    setNavigationInterrupted(false);
    pendingStopEditRef.current = null;
    setStopEditPending(false);
    setStopEditFeedback(null);
    setStopEditError(null);
    setInterestFailure(null);
    setInterestChooserOpen(false);
    // A saved day is its own generation: nothing from before it can be undone
    // back onto it.
    undoBaselineRef.current = null;
    setDayChange(null);
    const i = entry.inputs;
    navigationDateIsoRef.current = entry.dateIso;
    const restoredEdit = normalizeDayEdit(i?.dayEdit);
    setPreferencePriority(normalizePreferencePriority(i?.preferencePriority, i?.selected));
    setDayEdit(restoredEdit);
    // Only the saved request can authorize a snapshot update. In particular,
    // near-me entries do not persist exact coordinates: never replace those
    // with the current GPS position or a reverse-geocoded city label.
    const savedDate = entry.dateIso;
    const dateTime = typeof savedDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(savedDate)
      ? Date.parse(`${savedDate}T00:00:00Z`) : NaN;
    const safeDate = Number.isFinite(dateTime) && new Date(dateTime).toISOString().slice(0, 10) === savedDate;
    const savedRef = validPlaceRef(i?.placeRef);
    const safeTypedAnchor = i?.mode === "typed" && (i.place?.trim() || savedRef)
      && (!i.placeRef || savedRef) && Array.isArray(i.selected) && typeof i.walkKey === "string";
    lastRequestedAnchorRef.current = safeDate && safeTypedAnchor ? {
      place: i?.place ?? undefined,
      placeSelection: i?.placeSelection,
      placeRef: savedRef,
      selectionLabel: i?.placeLabel ?? undefined,
    } : null;
    lastComposeDateIsoRef.current = lastRequestedAnchorRef.current ? savedDate : null;
    if (i) {
      if (typeof i.place === "string") setPlace(i.place);
      setPlaceSelection(i.placeSelection ?? null);
      setPlaceRef(validPlaceRef(i.placeRef));
      setSelectionLabel(i.placeLabel ?? undefined);
      if (i.mode === "typed" || i.mode === "near_me") setMode(i.mode);
      // "Tomorrow" when it was saved may be today by now, or gone.
      setDayOffset(offsetOfDate(entry.dateIso) ?? 0);
      setDayWindow(normalizeDayWindow(i.dayWindow));
      if (typeof i.walkKey === "string") setWalkKey(normalizeSavedWalkKey(i.walkKey));
      if (Array.isArray(i.selected)) setSelected(i.selected);
      setIntentMode(i.intentMode === "parranda_chooses" ? "parranda_chooses" : null);
      setReusePlannedAt(i.reusePlannedAt ?? null);
      setAnsweredIntentMode(i.intentMode === "parranda_chooses" ? "parranda_chooses" : null);
      setModeAwaiting(false);
    }
    // A restored snapshot is a NEW authoritative generation, so everything
    // older has to stop before it is installed. Otherwise a compose that
    // started first — or a debounce that has not fired yet, or a silent
    // follow-up already scheduled — lands afterwards and quietly replaces the
    // snapshot with a different generation's day. With a matching anchor the
    // result looks entirely plausible, which is what makes it dangerous.
    if (recomposeTimerRef.current) {
      clearTimeout(recomposeTimerRef.current);
      recomposeTimerRef.current = null;
      setPendingRecompose(false);
    }
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    activeRequestRef.current?.abort();
    activeRequestRef.current = null;
    stopLiveCompletion();
    // Bumping the sequence invalidates any response already past its abort
    // check but not yet applied.
    requestSequenceRef.current += 1;
    intentSequenceRef.current += 1;
    setUpgradePending(false);

    lastEntryRef.current = entry;
    const storedSort = restoreViewFromStorage ? readLS<{ sort?: string }>("parranda:live:sort", {}).sort : entry.inputs?.liveSheetSort;
    setLiveSheetSort(storedSort === "by_time" ? "by_time" : "for_you");
    setClassification(entry.classification);
    installResponse(entry.safeResponse);
    setAppliedPins([]);
    // A restored snapshot owns the screen outright; it is labelled by
    // restoredAt, never by the recompose "updating" state.
    const restoredAnchorKey = savedEntryAnchorKey(entry);
    dayEditScopeRef.current = restoredEdit ? { anchorKey: restoredAnchorKey, dateIso: entry.dateIso } : null;
    displayedAnchorKeyRef.current = restoredAnchorKey;
    // Restoring puts a day on screen without a compose, so the ledger cannot
    // simply carry over: the live one may describe choices these stops were
    // never asked about, and matching geography is not evidence of a matching
    // day.
    //
    // What the day CAN answer with is its own record — the ledger the request
    // carried and the verdict that came back, frozen when it was composed. When
    // that record is present, intact, of a version this build understands, and
    // belongs to this anchor, the restored day carries exactly it. Otherwise
    // the ledger is dropped, which is the behaviour every day saved before this
    // existed still gets.
    const restoredCommitments = readCommitmentSnapshot(entry.commitments, {
      anchorKey: restoredAnchorKey,
      dayKey: entry.id,
    });
    setChoicesNotCarried(!restoredCommitments.applies && hasStoredChoices(entry));
    if (restoredCommitments.applies) {
      commitmentAnchorKeyRef.current = restoredAnchorKey;
      setCommitments(restoredCommitments.entries);
      setAppliedPins(restoredCommitments.appliedPins);
      setAppliedRefusals(restoredCommitments.refusals);
    } else {
      commitmentAnchorKeyRef.current = null;
      if (Object.keys(commitments).length) setCommitments({});
      setAppliedRefusals([]);
    }
    // These inputs already have their answer on screen. Anything the reader
    // changes from here is an adjustment like any other.
    restoredInputsRef.current = adjustmentSignature(Array.isArray(i?.selected) ? i.selected : selected, offsetOfDate(entry.dateIso) ?? 0,
      typeof i?.walkKey === "string" ? normalizeSavedWalkKey(i.walkKey) : walkKey, restoredCommitments.applies ? restoredCommitments.entries : {},
      normalizePreferencePriority(i?.preferencePriority, i?.selected), restoredEdit, i?.intentMode === "parranda_chooses" ? "parranda_chooses" : null, i?.dayWindow, i?.reusePlannedAt ?? null);
    setDayIsStale(false);
    setRouteAnchorCoords(null);
    setPositionNeeded(false);
    setPhase("done");
    if (kind === "navigation") adoptedInputsRef.current = true;
    if (kind === "trip") {
      // Built moments ago on this page: today's answer like the one it
      // replaces, with its own link, and its inputs already answered.
      undoEchoRef.current = restoredInputsRef.current;
      const publication = readyPublishedDay(entry.safeResponse?.day_snapshot);
      setSharePublication(publication ? { entry, publication } : null);
    }
    if (kind === "saved") shownAsSavedRef.current.add(entry);
    setRestoredAt(kind === "saved" ? entry.savedAt : null);
    setNavigationCapturedAt(kind === "navigation" ? entry.savedAt : null);
  }

  // UNDO: put back the day the last adjustment replaced, with the inputs and the
  // commitment ledger it was composed under, WITHOUT composing. Recomposing
  // would ask the question again and could answer it differently (warmer
  // caches, newer Live rows); the user asked for the day they had. That day is
  // the same session's live result from moments ago, not a saved snapshot, so
  // it is not labelled as one and adjusting it keeps recomposing as usual.
  function undoDayChange() {
    const change = dayChange;
    if (!change || (interestFailure?.offer && !interestFailure.offer.current())) return;
    livePlanPendingRef.current = null;
    setLivePlanPending(false);
    resetBlitz();
    const previous = change.previous;
    setInterestFailure(null);
    setInterestChooserOpen(false);
    setDayChange(null);
    undoBaselineRef.current = null;
    setNavigationInterrupted(false);
    // Everything newer stops first, exactly as for a restored day: no
    // debounce, follow-up or response in flight may land on top of it.
    if (recomposeTimerRef.current) {
      clearTimeout(recomposeTimerRef.current);
      recomposeTimerRef.current = null;
      setPendingRecompose(false);
    }
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    activeRequestRef.current?.abort();
    activeRequestRef.current = null;
    stopLiveCompletion();
    requestSequenceRef.current += 1;
    intentSequenceRef.current += 1;
    setUpgradePending(false);
    setSupplyPending(false);

    const inputs = previous.inputs ?? {};
    const nextSelected = Array.isArray(inputs.selected) ? inputs.selected : selected;
    const nextDayOffset = offsetOfDate(previous.dateIso) ?? dayOffset;
    const nextDayWindow = normalizeDayWindow(inputs.dayWindow);
    const nextWalkKey = typeof inputs.walkKey === "string" ? inputs.walkKey : walkKey;
    const nextPriority = normalizePreferencePriority(inputs.preferencePriority, nextSelected);
    const nextEdit = normalizeDayEdit(inputs.dayEdit);
    lastComposeDateIsoRef.current = previous.dateIso;
    // Undo restores the previous answer's calendar authority too: an explicit
    // Today/Tomorrow action may have cleared the navigation date meanwhile.
    navigationDateIsoRef.current = previous.dateIso;
    // The ledger the previous day answered, from its own frozen record. Undo is
    // only offered for the anchor on screen, so that record belongs here.
    const dayAnchorKey = displayedAnchorKeyRef.current;
    const ledger = readCommitmentSnapshot(previous.commitments, { anchorKey: dayAnchorKey, dayKey: previous.id });
    const nextCommitments = ledger.applies ? { ...ledger.entries } : {};
    const nextIntentMode = inputs.intentMode === "parranda_chooses" ? "parranda_chooses" : null;
    undoEchoRef.current = adjustmentSignature(nextSelected, nextDayOffset, nextWalkKey, nextCommitments, nextPriority, nextEdit, nextIntentMode, nextDayWindow, inputs.reusePlannedAt ?? null);
    setReusePlannedAt(inputs.reusePlannedAt ?? null);
    setIntentMode(nextIntentMode);
    setAnsweredIntentMode(nextIntentMode);
    setModeAwaiting(false);
    setSelected(nextSelected);
    setPreferencePriority(nextPriority);
    setDayEdit(nextEdit);
    dayEditScopeRef.current = nextEdit ? { anchorKey: dayAnchorKey, dateIso: previous.dateIso } : null;
    pendingStopEditRef.current = null;
    setStopEditPending(false);
    setStopEditFeedback(null);
    setStopEditError(null);
    setDayOffset(nextDayOffset);
    setDayWindow(nextDayWindow);
    setWalkKey(nextWalkKey);
    setLiveSheetSort(inputs.liveSheetSort === "by_time" ? "by_time" : "for_you");
    commitmentAnchorKeyRef.current = ledger.applies ? dayAnchorKey : null;
    setCommitments(nextCommitments);
    setAppliedPins(ledger.applies ? ledger.appliedPins : []);
    setAppliedRefusals(ledger.applies ? ledger.refusals : []);

    // The receipt was bound to this exact view before the grouped rebuild.
    // Check its lifetime again before using it for Share or a public address.
    const share = change.previousShare?.entry === previous ? change.previousShare : null;
    const publication = readyPublishedDay(share?.publication);
    setSharePublication(publication ? { entry: previous, publication } : null);
    setShareCopied(false);
    if (share?.publicRestoredAt) {
      setRestoredAt(share.publicRestoredAt);
      const href = publication && publishedDayHref(publication.ref, lang);
      if (href) {
        try {
          const state = { ...window.history.state };
          delete state[NAVIGATION_STATE_KEY];
          window.history.replaceState(state, "", href + window.location.hash);
          setPublicReference(publication.ref);
        } catch {
          // The browser may block history writes. The local Undo still works.
        }
      }
    }
    // What was a saved day is one again, with its label and its rebuild.
    if (shownAsSavedRef.current.has(previous) && !share?.publicRestoredAt) {
      restoredInputsRef.current = undoEchoRef.current;
      setRestoredAt(previous.savedAt);
    }
    lastEntryRef.current = previous;
    // Back from a day outside the trip: the trip comes back with its day.
    if (!trip.has(previous.dateIso)) trip.follow(previous);
    rememberDay(previous);
    trip.run();
    setTripMove(null);
    const moved = movedRef.current;
    movedRef.current = null;
    if (moved && moved.source.id === previous.id && moved.source.savedAt === previous.savedAt) trip.putBack(moved.target);
    setClassification(previous.classification);
    installResponse(previous.safeResponse);
    setDayIsStale(false);
    setServiceRefusal(null);
    setExpandedStopKey(null);
    setExpandedCandidateKey(null);
    setPhase("done");
  }

  // Reading a shared link never composes: it restores that exact day, or says
  // whether the link is dead or only the answer is missing.
  function readSharedDay(reference: string) {
    const controller = new AbortController();
    activeRequestRef.current?.abort();
    activeRequestRef.current = controller;
    activePublicReadRef.current = controller;
    const generation = ++requestSequenceRef.current;
    const intent = intentSequenceRef.current;
    const current = () => !controller.signal.aborted && !navigationSuspendedRef.current
      && generation === requestSequenceRef.current && intent === intentSequenceRef.current;
    setPublicReference(reference);
    setPublicReadState("loading");
    fetch(`/api/shared-days/${reference}`, { method: "GET", signal: controller.signal })
      .catch(() => { throw new SharedDayUnreachable(); })
      .then(response => readPublishedDay(response, { ref: reference, decision: anywhereDecision(), signal: controller.signal }))
      .then(restored => {
        if (!current()) return;
        // Restore all correlated state first, then bind its public authority.
        restoreEntry(restored.entry, false);
        navigationDateIsoRef.current = restored.entry.dateIso;
        adoptedInputsRef.current = true;
        // Somebody else's link, whatever is stored here.
        trip.leave();
        setPublicReference(reference);
        setSharePublication(restored);
        writeLS(LAST_KEY, restored.entry);
      })
      .catch(reason => { if (current()) setPublicReadState(reason instanceof SharedDayUnreachable ? "unreachable" : "unavailable"); })
      .finally(() => {
        if (activeRequestRef.current === controller) activeRequestRef.current = null;
        if (activePublicReadRef.current === controller) activePublicReadRef.current = null;
      });
  }

  // Building a day takes long enough to fetch the map's code meanwhile. A day
  // that is ready at once does not need it.
  useEffect(() => {
    if (phase !== "loading") return;
    const timer = window.setTimeout(preloadMap, 1000);
    return () => window.clearTimeout(timer);
  }, [phase]);

  // Arriving with ?place= (e.g. from the landing search) composes the day
  // IMMEDIATELY — the user typed a city and expects a day, not a second form.
  // Otherwise, restore the last day so a reload doesn't lose it.
  const autoPlannedRef = useRef(false);
  const positionReloadEntryRef = useRef<SavedEntry | null>(null);
  useEffect(() => {
    if (autoPlannedRef.current) return;
    autoPlannedRef.current = true;
    setArrivalRead(true);
    const storedDays = readLS<SavedEntry[] | null>(SAVED_KEY, null);
    const localDays = Array.isArray(storedDays) ? storedDays : [];
    setSavedDays(localDays);
    // Public intent outranks private history, LAST and legacy input arrivals.
    const snapshot = plannerEntry.readPublicDaySnapshotLink(window.location.search);
    if (snapshot.kind !== "absent") {
      if (snapshot.kind === "invalid") { setPublicReadState("unavailable"); return; }
      readSharedDay(snapshot.reference);
      return;
    }
    const params = new URLSearchParams(window.location.search);
    // An explicit local view or this history entry's pointer identifies one
    // accepted answer. It must never borrow global LAST or compose a substitute.
    const navigation = window.performance?.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined;
    // The timing entry belongs to the landing in a same-document search.
    // pushState starts clean. Only Forward can bring an accepted day back.
    const arrivalType = searchPending
      ? (window.history.state?.[NAVIGATION_STATE_KEY] ? "back_forward" : "navigate")
      : navigation?.type;
    try {
      const restored = readNavigationPublication(window.sessionStorage, {
        pathname: window.location.pathname, search: window.location.search,
        state: window.history.state, navigationType: arrivalType,
      });
      if (restored.kind === "invalid") {
        setNavigationRestoreUnavailable(true);
        return;
      }
      if (restored.kind === "restored") {
        navigationEntryRef.current = { entry: restored.entry, publication: restored.publication };
        setNavigationPublication(restored.publication);
        restoreEntry(restored.entry, true, restored.publication.readOnly ? "saved" : "navigation");
        // Interrupted by a reload or another language: the rest is still wanted.
        if (!restored.publication.readOnly) trip.run();
        return;
      }
    } catch {
      if (params.has(NAVIGATION_PARAM) || window.history.state?.[NAVIGATION_STATE_KEY]) {
        setNavigationRestoreUnavailable(true);
        return;
      }
    }
    const restoreLast = () => {
      const last = readLS<SavedEntry | null>(LAST_KEY, null);
      if (last?.safeResponse && last.classification) restoreEntry(last, true);
    };
    // A local snapshot link selects by ID. Its fallback is another stored
    // answer, even when a legacy place or coordinate is also in the URL.
    const savedId = params.get("saved");
    if (savedId !== null) {
      const saved = savedId ? localDays.find(item => item?.id === savedId) : undefined;
      if (saved?.safeResponse && saved.classification) restoreEntry(saved);
      else restoreLast();
      return;
    }
    // Legacy links still describe inputs, not an immutable publication.
    const shared = decodeShareParams(window.location.search, PLANNER_PREFERENCE_KEYS);
    const hasLinkedPreferences = shared.preferences.length > 0 || shared.explicitEmptyPreferences;
    const entry = plannerEntry.readPlannerEntry(window.location.search);
    // A malformed identity must never turn into a namesake search or a saved day.
    if (shared.invalidPlaceRef) {
      setInvalidPlaceLink(true);
      return;
    }
    if (shared.invalidDayEdit) {
      setInvalidDayEditLink(true);
      return;
    }
    // Field presence is anchor intent even when coordinate parsing fails.
    // Never discard a durable identity in favour of caller-supplied geography.
    if (shared.placeRef && (params.has("lat") || params.has("lng") || entry.near)) {
      setConflictingPlaceLink(true);
      return;
    }
    // Only values that differ are set (the same picks in a new array are not a
    // change), and only then is the re-run they cause marked as the arrival's.
    const adoptLinkInputs = () => {
      let changed = false;
      if (hasLinkedPreferences && shared.preferences.join(",") !== selected.join(",")) {
        setSelected(shared.preferences);
        changed = true;
      }
      const linkedPriority = normalizePreferencePriority(shared.preferencePriority, hasLinkedPreferences ? shared.preferences : selected);
      if (linkedPriority.join(",") !== preferencePriority.join(",")) {
        setPreferencePriority(linkedPriority);
        changed = true;
      }
      const linkedEdit = normalizeDayEdit(shared.dayEdit);
      if (JSON.stringify(linkedEdit) !== JSON.stringify(dayEdit)) {
        setDayEdit(linkedEdit);
        changed = true;
      }
      if (shared.dayOffset !== dayOffset) {
        setDayOffset(shared.dayOffset);
        changed = true;
      }
      if (shared.dayWindow) {
        setDayWindow(shared.dayWindow);
        changed = true;
      }
      if (shared.walkKey !== walkKey) {
        setWalkKey(shared.walkKey);
        changed = true;
      }
      if (changed) adoptedInputsRef.current = true;
    };
    // URL entry composes fresh. Only an actual reload of the same absolute
    // day/question may recover choices from LAST; it never installs old facts
    // or old pin verdicts as this new response's evidence.
    const urlArrivalInputs = (anchor: Parameters<typeof execute>[0]) => {
      const dateIso = freezeComposeDateIso({ dayOffset: shared.dayOffset });
      // A named date stays that date, also after midnight.
      if (shared.dayOffset > 1 || shared.trip) navigationDateIsoRef.current = dateIso;
      const preferences = hasLinkedPreferences ? shared.preferences : selected;
      const linkedPriority = normalizePreferencePriority(shared.preferencePriority, preferences);
      const linkedEdit = normalizeDayEdit(shared.dayEdit);
      dayEditScopeRef.current = linkedEdit ? { anchorKey: anchorKey(anchor), dateIso } : null;
      const saved = readLS<SavedEntry | null>(LAST_KEY, null);
      const recovered = urlEntryCommitments(saved, {
        navigationType: arrivalType, anchor, dateIso, selected: preferences, walkKey: shared.walkKey,
        preferencePriority: linkedPriority, dayEdit: linkedEdit, intentMode: choosesEnabled ? intentMode : null,
        dayWindow: shared.dayWindow ?? null,
      });
      setChoicesNotCarried(arrivalType === "reload" && !recovered.applies && hasStoredChoices(saved));
      if (recovered.applies) {
        commitmentAnchorKeyRef.current = anchorKey(anchor);
        setCommitments(recovered.entries);
        adoptedInputsRef.current = true;
      }
      return {
        langOverride: shared.lang ?? undefined,
        preferencesOverride: preferences,
        preferencePriorityOverride: linkedPriority,
        dayEditOverride: linkedEdit,
        dayOffsetOverride: shared.dayOffset,
        dayWindowOverride: shared.dayWindow ?? null,
        dateIsoOverride: dateIso,
        walkKeyOverride: shared.walkKey,
        ...(recovered.applies ? { commitmentsOverride: recovered.entries } : {}),
      };
    };
    if (entry.coords) {
      setMode("near_me");
      adoptLinkInputs();
      const anchor = { coords: entry.coords };
      execute(anchor, urlArrivalInputs(anchor)).catch(() => {});
      return;
    }
    if (entry.place || shared.placeRef) {
      shared.place = entry.place || "";
      setPlace(shared.place);
      setPlaceRef(shared.placeRef);
      adoptLinkInputs();
      const anchor = { place: shared.place, placeRef: shared.placeRef, ...consumePlaceChoice(shared.place) };
      if (shared.trip && shared.place && !shared.dayEdit) {
        const ask = { selected: hasLinkedPreferences ? shared.preferences : selected, preferencePriority: shared.preferencePriority ?? [], walkKey: shared.walkKey };
        // The same trip asked for again is the one already here, not another.
        const planned = trip.begin(newTrip({ key: JSON.stringify([shared.place.toLowerCase(), shared.placeRef, ask, shared.trip]), place: shared.place,
          placeRef: shared.placeRef, ask, ...shared.trip }));
        const first = planned.days.find((day) => !trip.isPast(day.dateIso));
        const ready = first && trip.entryOf(first.dateIso);
        if (ready) {
          restoreEntry(ready);
          trip.run();
          return;
        }
      }
      execute(anchor, urlArrivalInputs(anchor)).catch(() => {});
      return;
    }
    // The landing (or a language switch) chose a LOCATION anchor: coordinates
    // were handed off via sessionStorage (never the URL). The permission was
    // already granted, so compose directly around the coords — never re-prompt
    // on arrival. The rest of the day's inputs, and the language, come from the
    // URL like any other day: this render still speaks the build's default
    // language, so the request must not take it from here.
    if (new URLSearchParams(window.location.search).get("anchor") === "near") {
      setMode("near_me");
      adoptLinkInputs();
      const coords = consumeAnchorCoords();
      if (coords) execute({ coords }, urlArrivalInputs({ coords })).catch(() => {});
      else {
        const navigation = window.performance?.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined;
        positionReloadEntryRef.current = navigation?.type === "reload" ? readLS<SavedEntry | null>(LAST_KEY, null) : null;
      }
      // Stored coords missing/expired (e.g. a reload consumed them): stay honest,
      // and offer to share the position again (useLocationAgain).
      return;
    }
    restoreLast();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function saveDay() {
    const entry = lastEntryRef.current;
    if (!entry) return;
    const stamped = { ...entry, inputs: entry.inputs ? { ...entry.inputs, liveSheetSort } : null, savedAt: new Date().toISOString() };
    // Read again: a day of the trip may have been stored since this was drawn.
    const stored = readLS<SavedEntry[]>(SAVED_KEY, []);
    const next = capSaved([stamped, ...(Array.isArray(stored) ? stored : []).filter((other) => other && other.id !== stamped.id)], readStoredTrips());
    if (!writeLS(SAVED_KEY, next)) {
      setSavedWriteError({ action: "save", entry });
      return;
    }
    setSavedDays(next);
    setSavedWriteError(null);
    // Saving the live result must not turn it into a restored snapshot. Only
    // restoreEntry() sets restoredAt; otherwise the still-visible adjustment
    // controls would change while auto-recompose remained silently paused.
  }

  function removeSavedDay(id: string) {
    const next = removeSaved(readLS<SavedEntry[]>(SAVED_KEY, []), id);
    if (!writeLS(SAVED_KEY, next)) {
      setSavedWriteError({ action: "remove", id });
      return;
    }
    setSavedDays(next);
    setSavedWriteError(null);
    if (readStoredTrips().some((other) => other.days.some((day) => day.entryId === id))) {
      forgetTripEntry(window.localStorage, id);
      trip.refresh();
    }
  }

  // Bind a server receipt only to the exact accepted entry and visible facts.
  const matchingSharePublication = () => {
    const entry = lastEntryRef.current;
    const completed = completedLive?.day === safeResponse ? completedLive : null;
    const view = completed
      ? completed.entry === entry && completed.view === entry?.safeResponse && completed.view.live_events === completed.liveEvents
        ? completed.view : null
      : safeResponse;
    return view && sharePublication?.entry === entry && sharePublication.entry.safeResponse === view
      && readyPublishedDay(sharePublication.publication)
        ? sharePublication : null;
  };
  const exactShareHref = () => {
    const share = matchingSharePublication();
    return share ? publishedDayHref(share.publication.ref, lang) : null;
  };
  async function shareDay() {
    const share = matchingSharePublication();
    const href = share && publishedDayHref(share.publication.ref, lang);
    if (!share || !href) {
      if (shareExpired && lastEntryRef.current) setShareOutcome({ entry: lastEntryRef.current, kind: "gone", omitted: 0 });
      setSharePublication(null);
      return;
    }
    const url = new URL(href, window.location.origin).href;
    const { entry, publication } = share;
    setShareOutcome(null);
    // The link works already; Share is what makes the server keep it. Copy at
    // once, while the press still permits it, and let the answer follow.
    const keeping = keepSharedDay(publication.ref, { signal: AbortSignal.timeout(8000) });
    let copied = true;
    // A phone has its own way of sending a link to somebody; elsewhere it is copied.
    const sheet = typeof navigator.share === "function" && window.matchMedia?.("(pointer: coarse)").matches === true;
    let handed = false;
    if (sheet) try {
      await navigator.share({ title: document.title.replace(" · Parranda", ""), url });
      handed = true;
    } catch (error) { handed = (error as Error)?.name === "AbortError"; }
    if (!handed) try {
      await navigator.clipboard.writeText(url);
      setShareCopied(true);
      window.setTimeout(() => setShareCopied(false), 2500);
    } catch { copied = false; }
    const kept = await keeping;
    setShareOutcome({ entry, kind: kept.kind, omitted: publication.omitted_live_event_count ?? 0, ...(copied ? {} : { url }) });
    if (kept.kind === "gone") {
      setShareCopied(false);
      setSharePublication(current => current?.publication.ref === publication.ref ? null : current);
      return;
    }
    if (kept.kind === "kept") setSharePublication(current => current?.publication.ref === publication.ref
      ? { ...current, publication: { ...current.publication, expires_at: kept.expires_at } } : current);
  }
  // A finished day that nobody shared is stored for a shorter time than a page can stay open.
  const shareExpired = Boolean(sharePublication && sharePublication.entry === lastEntryRef.current && !readyPublishedDay(sharePublication.publication));
  const canShare = Boolean(exactShareHref());

  const isSaved = savedDays.some((entry) => isSavedEntryVersion(entry, lastEntryRef.current));

  // A saved day whose date has passed cannot be planned again. What the reader
  // changes on it, or asks to have rebuilt, is about today.
  function leavePastDate(): boolean {
    const date = navigationDateIsoRef.current ?? lastComposeDateIsoRef.current;
    if (!restoredAt || !date || (offsetOfDate(date) ?? 0) >= 0) return false;
    // Today's plan is another day than the one that passed, also within a trip.
    trip.leave();
    navigationDateIsoRef.current = freezeComposeDateIso();
    lastComposeDateIsoRef.current = navigationDateIsoRef.current;
    // What was shortened or taken out of the day is still what this reader wants.
    if (dayEditScopeRef.current) dayEditScopeRef.current = { ...dayEditScopeRef.current, dateIso: navigationDateIsoRef.current };
    undoEchoRef.current = adjustmentSignature(selected, 0, walkKey, commitments, preferencePriority, dayEdit, intentMode, dayWindow, reusePlannedAt);
    setDayOffset(0);
    return true;
  }

  // Resolve the anchor (typed place or the user's real position) and compose.
  async function resolveAndRun(opts: Pick<NonNullable<Parameters<typeof execute>[1]>,
    "preferencesOverride" | "preferencePriorityOverride" | "dayEditOverride" | "interestEdit"> = {}) {
    if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
    leavePastDate();
    const options = { ...opts, ...(navigationDateIsoRef.current ? { dateIsoOverride: navigationDateIsoRef.current } : {}) };
    if (mode === "near_me") {
      // The position was chosen once, explicitly — on the landing or with "Use
      // my location" — and adjustments or a rebuild reuse it. The browser is
      // asked again only from that explicit tap (useLocationAgain), never in
      // the background, where it could raise a prompt nobody asked for and a
      // refusal would take the day with it.
      const coords = lastRequestedAnchorRef.current?.coords ?? routeAnchorCoords;
      if (coords) await execute({ coords }, options);
      else setPositionNeeded(true);
      return;
    }
    const trimmed = place.trim();
    if (!trimmed && !placeRef) return;
    await execute({ place: trimmed, placeSelection, selectionLabel, placeRef }, options);
  }

  async function plan(event?: { preventDefault?: () => void }) {
    event?.preventDefault?.();
    await resolveAndRun();
  }

  // Blitz is one trusted next move beside the day. It reads the current anchor
  // and preferences but never mutates them, re-composes the route, or changes
  // stop order. Near-me coordinates remain memory-only.
  async function blitz(position?: { lat: number; lng: number }) {
    const typedAnchor = mode === "typed" ? place.trim() : "";
    const nearMeAnchor = mode === "near_me" ? position ?? routeAnchorCoords : null;
    if (!nearMeAnchor && !typedAnchor) {
      setBlitzPhase(mode === "near_me" ? "position_needed" : "error");
      setBlitzResult(null);
      return;
    }
    blitzRequestRef.current?.abort();
    const controller = new AbortController();
    const requestId = ++blitzRequestSequenceRef.current;
    blitzRequestRef.current = controller;
    setBlitzPhase("loading");
    setBlitzResult(null);
    try {
      const anchor = nearMeAnchor
        ? { lat: nearMeAnchor.lat, lng: nearMeAnchor.lng }
        : { place: typedAnchor, ...(placeSelection ? { place_selection: placeSelection } : {}), ...(placeRef ? { place_ref: placeRef } : {}) };
      const response = await fetch(`/api/blitz?anywhere_blitz=1&lang=${lang}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...anchor, preferences: selected }),
        signal: controller.signal,
      });
      const body = await response.json();
      if (controller.signal.aborted || requestId !== blitzRequestSequenceRef.current) return;
      if (!response.ok) throw new Error(`blitz_http_${response.status}`);
      const view = anywhereBlitzView(body);
      if (view.state === "invalid") throw new Error("blitz_invalid_contract");
      setBlitzResult(view);
      setBlitzPhase("done");
    } catch {
      if (controller.signal.aborted || requestId !== blitzRequestSequenceRef.current) return;
      setBlitzResult(null);
      setBlitzPhase("error");
    } finally {
      if (blitzRequestRef.current === controller) blitzRequestRef.current = null;
    }
  }

  async function sharePositionForBlitz() {
    if (blitzPhase === "locating") return;
    const sequence = ++blitzRequestSequenceRef.current;
    const intent = intentSequenceRef.current;
    const current = () => !navigationSuspendedRef.current && sequence === blitzRequestSequenceRef.current && intent === intentSequenceRef.current;
    setBlitzPhase("locating");
    setBlitzPositionFailed(false);
    try {
      const coords = await requestPosition();
      if (current()) await blitz(coords);
    } catch {
      if (current()) {
        setBlitzPhase("position_needed");
        setBlitzPositionFailed(true);
      }
    }
  }

  // An ANCHOR exists once the landing handed one over (typed place or the
  // position it captured). Everything after that is adjustment.
  const hasAnchor = mode === "near_me" || Boolean(place.trim() || placeRef);

  // The language links reopen the day as it is NOW, adjustments included,
  // through the same encoder a shared link uses. A position never enters the
  // URL: a near-me day is handed to the next page in storage instead
  // (leavePlanner), exactly as the landing handed it here. A near-me snapshot
  // with no position in memory keeps the default link, which restores it.
  const nearMeCoords = lastRequestedAnchorRef.current?.coords ?? routeAnchorCoords;
  const exactLanguageUnavailable = !publicReference && !navigationPublication && isUndoableDay(lastEntryRef.current);
  const languageHref = publicReadState && !publicReference
    ? (_option: Lang) => null
    : publicReference
    ? (option: Lang) => publishedDayHref(publicReference, option)
    : navigationPublication
    ? (option: Lang) => navigationHref(navigationPublication, option)
    : exactLanguageUnavailable ? (_option: Lang) => null
    : hasAnchor && (mode !== "near_me" || nearMeCoords)
    ? (option: Lang) => {
        const query = new URLSearchParams(
          encodeShareParams(
            mode === "near_me"
              ? { preferences: selected, preferencePriority, dayEdit, dayOffset, dateIso: navigationDateIsoRef.current, dayWindow, walkKey, lang: option }
              : { place, placeRef, preferences: selected, preferencePriority, dayEdit, dayOffset, dateIso: navigationDateIsoRef.current, dayWindow, walkKey, lang: option },
          ),
        );
        if (mode === "near_me") query.set("anchor", "near");
        return `?${query.toString()}`;
      }
    : (option: Lang) => `?restore=last&lang=${option}`;

  // Commit the address and a private history pointer only for an accepted
  // answer, never for controls whose new request is still unanswered.
  useEffect(() => {
    const entry = lastEntryRef.current;
    if (publicReference || publicReadState || !arrivalRead || !isUndoableDay(entry)) return;
    try {
      let current = navigationEntryRef.current;
      if (!current || current.entry !== entry) {
        const publication = saveNavigationPublication(window.sessionStorage, entry, {
          address: navigationAddress(entry, { lang, readOnly: Boolean(restoredAt), pathname: window.location.pathname }),
          readOnly: Boolean(restoredAt),
        });
        if (!publication) {
          setNavigationPublication(null);
          setNavigationWriteFailure(entry);
          return;
        }
        current = { entry, publication };
      }
      const address = new URL(current.publication.address, window.location.origin);
      address.searchParams.set("lang", lang);
      window.history.replaceState(navigationHistoryState(window.history.state, current.publication), "",
        `${address.pathname}${address.search}${window.location.hash}`);
      navigationEntryRef.current = current;
      setNavigationPublication(current.publication);
      setNavigationWriteFailure(null);
    } catch {
      setNavigationPublication(null);
      setNavigationWriteFailure(entry);
    }
    // `commitments`: a Keep made in place (and its Undo) re-binds the accepted
    // entry without a new response; the pointer follows that entry.
  }, [arrivalRead, safeResponse, classification, completedLive, restoredAt, lang, publicReference, publicReadState, commitments]);

  const leavePlanner =(target: "home" | "language") => {
    if ((target === "language" || !searchPending) && mode === "typed" && placeSelection) storePlaceChoice({ place, selection: placeSelection, label: selectionLabel });
    if (target === "language" && mode === "near_me" && !navigationPublication) {
      const coords = nearMeCoords;
      if (coords) storeAnchorCoords(coords);
    }
    cancelActivePlannerForNavigation();
  };

  async function narrowPlaceSearch() {
    if (placeRef || narrowingPlace) return;
    const generation = requestSequenceRef.current;
    const intent = intentSequenceRef.current;
    const stillCurrent = () => generation === requestSequenceRef.current
      && intent === intentSequenceRef.current && !navigationSuspendedRef.current;
    setNarrowingPlace(true);
    setNarrowingFailed(false);
    try {
      const coords = await requestPosition();
      if (!stillCurrent()) return;
      await execute({ place: place.trim(), placeBias: coords });
    } catch { if (stillCurrent()) setNarrowingFailed(true); }
    finally { setNarrowingPlace(false); }
  }

  // A near-me page without a position (a reload consumed it) asks again only on
  // an explicit tap, the same consent the landing asked for.
  async function useLocationAgain() {
    if (relocating) return;
    setRelocating(true);
    setRelocateDenied(false);
    const intent = intentSequenceRef.current;
    const current = () => !navigationSuspendedRef.current && intent === intentSequenceRef.current;
    let coords: { lat: number; lng: number };
    try {
      coords = await requestPosition();
    } catch {
      setRelocating(false);
      if (current()) setRelocateDenied(true);
      return;
    }
    setRelocating(false);
    if (!current()) return;
    setPositionNeeded(false);
    // An exact navigation view owns its accepted entry, not another tab's LAST.
    // Fresh consent still has to pass the ordinary geography/date/intent gates.
    const entry = positionReloadEntryRef.current ?? (navigationDateIsoRef.current ? lastEntryRef.current : null);
    positionReloadEntryRef.current = null;
    const dateIso = freezeComposeDateIso({ dayOffset, dateIsoOverride: navigationDateIsoRef.current ?? undefined });
    const linkedPriority = normalizePreferencePriority(preferencePriority, selected);
    const linkedEdit = normalizeDayEdit(dayEdit);
    const recovered = urlEntryCommitments(entry, {
      navigationType: "reload", anchor: { coords }, dateIso, selected, walkKey,
      preferencePriority: linkedPriority, dayEdit: linkedEdit, intentMode: choosesEnabled ? intentMode : null, dayWindow,
    });
    const recoveredEdit = recovered.applies ? linkedEdit : null;
    dayEditScopeRef.current = recoveredEdit ? { anchorKey: anchorKey({ coords }), dateIso } : null;
    if (linkedEdit && !recovered.applies) {
      adoptedInputsRef.current = true;
      setDayEdit(null);
    }
    setChoicesNotCarried(!recovered.applies && hasStoredChoices(entry));
    if (recovered.applies) {
      commitmentAnchorKeyRef.current = anchorKey({ coords });
      setCommitments(recovered.entries);
      adoptedInputsRef.current = true;
    }
    execute({ coords }, {
      preferencePriorityOverride: linkedPriority, dayEditOverride: recoveredEdit, dateIsoOverride: dateIso,
      ...(recovered.applies ? { commitmentsOverride: recovered.entries } : {}),
    }).catch(() => {});
  }

  // AUTO-RECOMPOSE: adjustments never need a submit. A settled change (400 ms)
  // starts a latest-request-wins compose. Skipped before the first
  // compose and while showing a restored snapshot, so nothing fires unasked.
  // Arm the render-only queued sign before paint, with the changed selection;
  // a passive effect lets the first native frame paint without its ring.
  // Actual composition still runs only when the 400 ms timer settles.
  useLayoutEffect(() => {
    // Undo put these exact inputs back together with the day that answered
    // them; composing them again is not an adjustment. Read once, whatever
    // happens next, so a stale echo can never swallow a later change.
    const undoEcho = undoEchoRef.current;
    undoEchoRef.current = null;
    if (skipFirstAdjustRef.current) {
      skipFirstAdjustRef.current = false;
      return;
    }
    if (adoptedInputsRef.current) {
      adoptedInputsRef.current = false;
      return;
    }
    if (undoEcho !== null && undoEcho === adjustmentSignature(selected, dayOffset, walkKey, commitments, preferencePriority, dayEdit, intentMode, dayWindow, reusePlannedAt)) return;
    if (navigationSuspendedRef.current || !hasAnchor || phase === "idle") return;
    // Opening a saved day rebuilds nothing. Changing it does, when its place can be asked about again.
    if (restoredAt && (!lastRequestedAnchorRef.current ||
      restoredInputsRef.current === adjustmentSignature(selected, dayOffset, walkKey, commitments, preferencePriority, dayEdit, intentMode, dayWindow, reusePlannedAt))) return;
    if (recomposeTimerRef.current) clearTimeout(recomposeTimerRef.current);
    setPendingRecompose(true);
    recomposeTimerRef.current = setTimeout(() => {
      recomposeTimerRef.current = null;
      // First, so the queued sign clears even when the compose exits early.
      setPendingRecompose(false);
      // The day this adjustment replaces is the one on screen as it leaves.
      // A request still in flight has not replaced it yet, so a quick second
      // change keeps the same day to return to.
      const onScreen = lastEntryRef.current;
      undoBaselineRef.current = isUndoableDay(onScreen)
        ? { entry: onScreen, anchorKey: displayedAnchorKeyRef.current }
        : null;
      resolveAndRun().catch(() => {});
    }, 400);
    return () => {
      if (recomposeTimerRef.current) clearTimeout(recomposeTimerRef.current);
      // A cleared timer is no longer queued: say so, or an early return in the
      // next run (an Undo echo, a suspended navigation) would leave both the
      // ref and the tapped control's ring claiming a compose that never comes.
      recomposeTimerRef.current = null;
      setPendingRecompose(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, preferencePriority, dayEdit, dayOffset, dateChoiceVersion, walkKey, commitments, intentMode, dayWindow, reusePlannedAt]);
  // The queued sign never outlives its timer. Declared after the debounce
  // effect, so it runs after it in every commit: a cleanup-and-re-arm in the
  // same commit has already set the timer again and is never mistaken for a
  // cancelled queue; anything that cleared the timer without changing an
  // adjustment input (invalidateCommitmentIntent) is answered here. No deps on
  // purpose: a ref and a boolean per commit, and it can only set false, so a
  // second pass finds nothing to do and it cannot loop.
  useEffect(() => {
    if (pendingRecompose && !recomposeTimerRef.current) setPendingRecompose(false);
  });

  // The Live sheet behaves like a modal: focus enters it, stays inside while it
  // is open, returns to the trigger on close, and the page behind does not scroll.
  // The page behind is inert while it is open, so neither Tab nor a screen
  // reader's own navigation can reach what the sheet covers.
  useEffect(() => {
    if (!liveSheetOpen) {
      liveQueryAbortRef.current?.abort();
      return;
    }
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const restoreOutside = inertOutside(liveSheetDialogRef.current?.parentElement);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setLiveSheetOpen(false);
        return;
      }
      const dialog = liveSheetDialogRef.current;
      if (e.key !== "Tab" || !dialog) return;
      const focusable = tabbableWithin(dialog);
      if (!focusable.length) {
        e.preventDefault();
        dialog.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (!active || !dialog.contains(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && (active === first || active === dialog)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const focusFrame = requestAnimationFrame(() => (liveSheetCloseRef.current ?? liveSheetDialogRef.current)?.focus());
    return () => {
      cancelAnimationFrame(focusFrame);
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousOverflow;
      // The trigger sits in the page behind: make it reachable before focusing it.
      restoreOutside();
      if (focusDayAfterLiveChoiceRef.current) {
        focusDayAfterLiveChoiceRef.current = false;
        resultStatusRef.current?.focus();
      } else (liveSheetTriggerRef.current ?? previouslyFocused)?.focus();
    };
  }, [liveSheetOpen]);

  // A coordinate anchor describes the user's position, not the whole city.
  // A reverse city label does not attest a precise neighborhood. Keep the
  // authoritative label in the response; only project near-me UI as Near you.
  const primaryLocality = (value?: string | null) => String(value || "").split(",")[0].trim();
  // A chosen suggestion ("Stockholm, Stockholms län, Sverige", with its
  // place_ref) already names its place first, so the pill reads that name
  // while the day composes instead of wrapping and then shrinking when the
  // resolver's label arrives. Free text stays as typed until it resolves.
  const anchorLabel =
    mode === "near_me"
      ? t("Nära dig", "Near you")
      : primaryLocality(classification?.placeLabel) || (placeRef ? primaryLocality(typedPlaceLabel) : typedPlaceLabel);
  const anchorIsPosition = mode === "near_me";
  const navigationDay = navigationDateIsoRef.current ? navigationDayPresentation(navigationDateIsoRef.current, lang) : null;
  const placeName = primaryLocality(classification?.placeLabel) || typedPlaceLabel || t("den här platsen", "this place");
  // A typed place with no trusted anchor (unresolved, ambiguous, or a resolver
  // that could not be reached): nothing downstream — Blitz included — has a
  // place to read, so the page says so instead of offering it.
  const intakeStatus = safeResponse?.agnostic_route_output_experiment?.intake?.status ?? null;
  const anchorUnresolved =
    mode === "typed" && classification?.status === "unavailable" && intakeStatus !== "resolved";
  const retainedInterestDay = interestFailure !== null && dayIsStale;
  const shownInterestInputs = retainedInterestDay ? lastEntryRef.current?.inputs : null;
  const shownInterests = shownInterestInputs?.selected ?? selected;
  const walkLabel = DAY_RHYTHMS.find(({ key }) => key === (shownInterestInputs?.walkKey ?? walkKey))?.[lang] ?? "";
  const explicitMoodPriority = normalizePreferencePriority(shownInterestInputs?.preferencePriority ?? (retainedInterestDay ? [] : preferencePriority), shownInterests);
  const moodRanks = new Map<string, number>(explicitMoodPriority.map((key, index) => [key, index]));
  const choosing = choosesEnabled && intentMode === "parranda_chooses";
  const moodLabel = choosing ? t("Parranda väljer", "Parranda chooses") : [...shownInterests]
    .sort((left, right) => (moodRanks.get(left) ?? moodRanks.size) - (moodRanks.get(right) ?? moodRanks.size))
    .map(key => {
      const label = pickLabel(key, lang);
      // Only picked interests carry a number; the unpicked rest weigh equally.
      const rank = moodRanks.get(key);
      return rank === undefined ? label : `${rank + 1}. ${label}`;
    })
    .join(" · ");
  // The plan's own date says which evening "the event" is, not the input offset.
  const parrandaView = parrandaChoiceView(safeResponse?.agnostic_route_output_experiment?.parranda_chooses, lang, {
    day: displayedDate === freezeComposeDateIso() ? "today"
      : displayedDate === freezeComposeDateIso({ dayOffset: 1 }) ? "tomorrow" : null,
  });

  const structure: PlaceStructure | null = safeResponse?.place_structure ?? null;
  const day = structure?.district_day;
  const completedDayLive = completedLive?.day === safeResponse ? completedLive?.liveEvents : null;
  const failedAttemptLive = interestFailure?.liveEvents?.pending === true ? null : interestFailure?.liveEvents;
  const liveEvents: LiveEvents | null = (retainedInterestDay
    ? failedAttemptLive ?? completedDayLive
    : completedDayLive ?? failedAttemptLive) ?? safeResponse?.live_events ?? null;
  const cardLiveEvents = liveCardObservation?.day === safeResponse &&
    liveCardObservation?.intentId === intentSequenceRef.current ? liveCardObservation.events : liveEvents;
  const liveDayLabel = liveDateLabel(liveSelectedDate({ live_events: liveEvents, days: safeResponse?.days }), lang);
  const routeStops = useMemo(() => primaryRouteStops(safeResponse), [safeResponse]);
  const hasPrimaryRoute = routeStops.length > 0;
  const coordinateContext = safeResponse?.agnostic_route_output_experiment?.intake?.resolved;
  // The coordinate resolver's locality is an administrative name, never
  // the reader's street address. It qualifies nearby place names in Maps.
  const mapsPlaceContext = mode === "typed" ? classification?.placeLabel || typedPlaceLabel
    : coordinateContext?.context_provenance === "nominatim_reverse_context" && typeof coordinateContext.label === "string"
      ? [coordinateContext.label, /^[A-Za-z]{2}$/.test(coordinateContext.country_code || "") ? coordinateContext.country_code.toUpperCase() : null].filter(Boolean).join(", ")
      : null;
  const composedStops: string[] = useMemo(() => {
    return routeStops.map((s: any) => stopTitleText(s, lang)).filter(Boolean);
  }, [routeStops, lang]);
  // The engine computes far more than names — surface the TRUSTWORTHY parts:
  // the real walking numbers + per-leg distances, and the day's weather read
  // (dayflow_context comes from the trusted server-side weather provider, already
  // localized). The day-signal/title/summary fields are NOT rendered on this
  // surface: they can carry baseline-city phrasing and placeholder labels.
  const primaryRoute: any = safeResponse?.days?.[0]?.primary_route ?? null;
  const dayflow: any = safeResponse?.days?.[0]?.dayflow_context ?? null;
  const legForStop = (stop: any): { km: number | null; minutes: number | null } | null => {
    if (!Array.isArray(primaryRoute?.legs)) return null;
    const stopLabel = String(stop?.label ?? stop?.name ?? "").trim();
    if (!stopLabel) return null;
    const leg = primaryRoute.legs.find((l: any) => String(l?.to_label ?? "").trim() === stopLabel);
    if (!leg) return null;
    return {
      km: Number.isFinite(leg.distance_km) ? leg.distance_km : null,
      minutes: Number.isFinite(leg.estimated_walk_minutes) ? leg.estimated_walk_minutes : null,
    };
  };
  // PULSE VIEW-MODEL: partition route reality from Pulse context. Core stops are
  // numbered POIs; a WOVEN live event renders once, as a route extension; woven
  // event ids are excluded from the general Pulse list. The Maps URL keeps the
  // FULL stop order — the woven event is genuinely part of the walking route.
  const split = useMemo(() => splitRouteStops(routeStops), [routeStops]);
  const liveStopCount = routeStops.filter((stop: any) => stop?.is_live_event === true).length;
  const pulseBuckets = useMemo(
    () => pulseEventBuckets(cardLiveEvents, wovenEventIds(routeStops)),
    [cardLiveEvents, routeStops],
  );
  const pulseState = useMemo(
    () =>
      cardLiveEvents?.pending && !liveFollowing ? "unavailable" : pulseHealthState(cardLiveEvents, pulseBuckets, split.woven),
    [cardLiveEvents, pulseBuckets, split.woven, liveFollowing],
  );
  const liveFailure = useMemo(() => liveSourceFailure(cardLiveEvents, pulseBuckets), [cardLiveEvents, pulseBuckets]);
  // A failed source is neither "still loading" nor an empty calendar: say
  // which share of the selected sources could not be fetched.
  const liveFailureSentence = (failure: { selected: number; responding: number }) => {
    const notEvidence = t(
      "Det betyder inte att inget händer — försök igen om en stund.",
      "That doesn't mean nothing is on — try again shortly.",
    );
    if (failure.responding > 0) {
      return t(
        `Parranda kunde bara hämta ${failure.responding} av ${failure.selected} evenemangskällor just nu, och inga händelser kunde bekräftas. ${notEvidence}`,
        `Parranda could only fetch ${failure.responding} of ${failure.selected} event sources just now, and no events could be confirmed. ${notEvidence}`,
      );
    }
    if (failure.selected === 1) {
      return t(
        `Parranda kunde inte hämta evenemangskällan just nu, så inga händelser kan visas. ${notEvidence}`,
        `Parranda couldn't fetch the event source just now, so no events can be shown. ${notEvidence}`,
      );
    }
    return t(
      `Parranda kunde inte hämta någon av de ${failure.selected} evenemangskällorna just nu, så inga händelser kan visas. ${notEvidence}`,
      `Parranda couldn't fetch any of the ${failure.selected} event sources just now, so no events can be shown. ${notEvidence}`,
    );
  };
  const clothing = useMemo(
    () => clothingAdvice(dayflow?.weather?.provenance?.observed, lang),
    [dayflow, lang],
  );
  const pulseSources = useMemo(() => pulseSourceLine(cardLiveEvents), [cardLiveEvents]);
  const sheetLiveEvents = liveQueryEvents ?? liveEvents;
  const sheetBuckets = useMemo(
    () => pulseEventBuckets(sheetLiveEvents, wovenEventIds(routeStops)),
    [sheetLiveEvents, routeStops],
  );
  const sheetBrowseBuckets = useMemo(
    () => pulseBrowseBuckets(sheetLiveEvents, wovenEventIds(routeStops)),
    [sheetLiveEvents, routeStops],
  );
  const sheetPulseState = useMemo(
    () => pulseHealthState(sheetLiveEvents, sheetBuckets, split.woven),
    [sheetLiveEvents, sheetBuckets, split.woven],
  );
  const sheetFailure = useMemo(() => liveSourceFailure(sheetLiveEvents, sheetBuckets), [sheetLiveEvents, sheetBuckets]);
  const sheetSources = useMemo(() => pulseSourceLine(sheetLiveEvents), [sheetLiveEvents]);
  const sheetSourceHealth = sheetLiveEvents?.acquisition?.source_health ?? null;
  const routeScopeAvailable = boundedRoutePoints(routeStops).length >= 2;
  const aroundPlaceScopeAvailable = Boolean(
    buildLiveEventQueryPayload({ scope: "around_place", response: safeResponse }),
  );
  const inPlaceScopeAvailable = Boolean(buildLiveEventQueryPayload({ scope: "in_place", response: safeResponse }));

  // Prioritize actual listed future rows, without claiming a partial calendar
  // proves the selected day empty. Pending and hidden selected-day rows are
  // not evidence for changing the period. Reader choices retain ownership.
  const preferFollowingWeek = Boolean(
    sheetLiveEvents?.coverage === "covered" && !sheetLiveEvents.pending &&
    sheetLiveEvents.selected_date === liveEvents?.selected_date &&
    ["healthy", "partial"].includes(sheetSourceHealth?.status || "") &&
    !liveQueryPending && !liveQueryError && !dayIsStale && phase !== "loading" && split.woven.length === 0 &&
    sheetBuckets.tonight.length === 0 && sheetBrowseBuckets.tonight.length === 0 &&
    !sheetLiveEvents.browse?.tonight?.hidden_count &&
    (sheetBuckets.thisWeek.length > 0 || sheetBrowseBuckets.thisWeek.length > 0)
  );
  useEffect(() => {
    if (!liveSheetOpen || whatsOnOpen || !liveSheetPeriodAutomaticRef.current ||
        liveSheetScope !== "around_place" || liveSheetTime !== "tonight" || !preferFollowingWeek) return;
    setLiveSheetTime("week");
    if (liveQueryEvents) requestLiveSheetScope("around_place", "week", true).catch(() => {});
  }, [liveSheetOpen, whatsOnOpen, liveSheetScope, liveSheetTime, preferFollowingWeek, liveQueryEvents]);

  const liveFallback = useLiveFallback({
    enabled: liveSheetOpen && !whatsOnOpen && liveSheetScope === "around_place" && liveSheetTime === "tonight" &&
      !liveQueryPending && !liveQueryError && !dayIsStale && phase !== "loading" && split.woven.length === 0 &&
      !(liveSheetPeriodAutomaticRef.current && preferFollowingWeek),
    response: safeResponse, localEvents: sheetLiveEvents, preferences: selected, lang,
  });

  function requestLiveSheetTime(nextTime: "tonight" | "week") {
    liveSheetPeriodAutomaticRef.current = false;
    setLiveSheetTime(nextTime);
    requestLiveSheetScope(liveSheetScope, nextTime, true).catch(() => {});
  }

  async function requestLiveSheetScope(
    nextScope: LiveEventScope,
    nextTime = liveSheetTime,
    reuseLocation = false,
  ) {
    const queryIntentId = intentSequenceRef.current;
    liveQueryAbortRef.current?.abort();
    const controller = new AbortController();
    liveQueryAbortRef.current = controller;
    setLiveQueryGeoHint(null);
    setLiveQueryPending(true);
    setLiveQueryError(null);
    try {
      let nearMeCoords: { lat: number; lng: number } | null = null;
      if (nextScope === "near_me") {
        try {
          nearMeCoords = reuseLocation ? liveNearMeCoordsRef.current : null;
          nearMeCoords ??= await requestPosition();
        } catch (reason) {
          if (!controller.signal.aborted) setLiveQueryGeoHint((reason as { code?: string } | null)?.code === "denied"
            ? t("Din plats kunde inte hämtas. Tillåt platsdelning och försök igen.",
              "Your location couldn't be obtained. Allow location sharing and try again.")
            : t("Hittade inte din position just nu. Försök igen.",
              "Couldn't find your location right now. Try again."),
          );
          return;
        }
      }
      if (controller.signal.aborted || queryIntentId !== intentSequenceRef.current || safeResponse !== liveResponseRef.current) return;
      const payload = buildLiveEventQueryPayload({
        scope: nextScope,
        time: nextTime === "week" ? "this_week" : "tonight",
        preferences: selected,
        response: safeResponse,
        routeStops,
        nearMeCoords,
      });
      if (!payload) throw new Error("live_event_anchor_unavailable");
      if (nearMeCoords) liveNearMeCoordsRef.current = nearMeCoords;
      setLiveSheetScope(nextScope);
      for (let attempt = 0; attempt <= LIVE_QUERY_REFRESH_DELAYS_MS.length; attempt += 1) {
        if (attempt > 0) {
          await waitForLiveQueryRetry(LIVE_QUERY_REFRESH_DELAYS_MS[attempt - 1], controller.signal);
        }
        const response = await fetch(`/api/live-events?lang=${lang}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        const body = await response.json();
        if (controller.signal.aborted || queryIntentId !== intentSequenceRef.current || safeResponse !== liveResponseRef.current) return;
        if (!response.ok && body?.error === "place_scope_unavailable") throw new Error("place_scope_unavailable");
        const accepted = response.ok ? acceptedLiveEventQuery(body) as LiveEvents | null : null;
        if (!accepted) throw new Error("live_event_query_contract_rejected");
        setLiveQueryEvents(accepted as LiveEvents);
        // Only the selected day's local area answers this overview. A week,
        // route/GPS/region query stays in the sheet that names its own scope.
        // Controls change before the debounce marks a held day stale. Only
        // the intent that installed this response may refresh its overview.
        // An HTTP200 source failure is not a successful observation and must
        // not hide a useful original completion that arrives afterwards.
        const observationState = pulseHealthState(accepted, pulseEventBuckets(accepted));
        if (["ok", "partial", "soft_empty"].includes(observationState) && !dayIsStale && phase === "done" &&
            installedResponseIntentRef.current === queryIntentId &&
            nextScope === "around_place" && nextTime === "tonight" &&
            typeof payload.selected_date === "string" && accepted.selected_date === payload.selected_date &&
            body.query?.scope === nextScope && body.query?.time === "tonight" &&
            body.query?.selected_date === payload.selected_date &&
            body.query?.discovery_scope === "local" && body.query?.radius_m === 3000) {
          setLiveCardObservation({ day: safeResponse, intentId: queryIntentId, events: accepted as LiveEvents });
        }
        if (!(accepted as LiveEvents).pending) break;
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      setLiveQueryError(error instanceof Error && error.message === "place_scope_unavailable"
        ? t("Hela områdets gränser kunde inte bekräftas. Välj Runt platsen eller Nära mig.", "The full area's boundaries couldn't be confirmed. Choose Around the place or Near me.")
        : t("Live-vyn kunde inte uppdateras. Försök igen.", "The Live view couldn't update. Try again."));
    } finally {
      if (liveQueryAbortRef.current === controller) {
        liveQueryAbortRef.current = null;
        setLiveQueryPending(false);
      }
    }
  }
  const eveningEvent: any = day?.evening_event ?? null;
  // Portable walking links across every primary-route stop in published order.
  // Long days use consecutive parts so mobile Maps never silently loses stops.
  // Include the published start/end: these legs already contribute to the
  // displayed distance and map. Never substitute a typed discovery anchor.
  // Explicit near-me coordinates retain their original loop ownership.
  const publishedPoints = Array.isArray(primaryRoute?.map_route_points) ? primaryRoute.map_route_points : [];
  const publishedStart = publishedPoints[0]?.role === "start" ? publishedPoints[0] : null;
  const publishedEnd = publishedPoints.at(-1)?.role === "end" ? publishedPoints.at(-1) : null;
  // Only explicit published endpoint legs are shown; no distance is inferred.
  const endpointLeg = (point: any, stop: any, fromStart: boolean) => {
    if (!point || !stop || !Array.isArray(primaryRoute?.legs)) return null;
    const pointLabel = String(point.label ?? "").trim();
    const stopLabel = String(stop.label || stop.name || "").trim();
    const leg = fromStart ? primaryRoute.legs[0] : primaryRoute.legs.at(-1);
    if (!pointLabel || !stopLabel || String(leg?.from_label ?? "").trim() !== (fromStart ? pointLabel : stopLabel) ||
        String(leg?.to_label ?? "").trim() !== (fromStart ? stopLabel : pointLabel)) return null;
    const km = Number.isFinite(leg.distance_km) ? leg.distance_km : null;
    const minutes = Number.isFinite(leg.estimated_walk_minutes) ? leg.estimated_walk_minutes : null;
    if (km === null && minutes === null) return null;
    const label = anchorIsPosition ? t("din startpunkt", "your starting point") : pointLabel;
    return { km, minutes, label };
  };
  const startLeg = endpointLeg(publishedStart, routeStops[0], true);
  const finishLeg = endpointLeg(publishedEnd, routeStops.at(-1), false);
  const routeOrigin = routeAnchorCoords ?? publishedStart;
  const routeDestination = routeAnchorCoords ?? publishedEnd;
  // A stop skipped today stays on the line but out of the walk handed to Maps.
  const stopsToWalk = useMemo(
    () => street.skipped.size ? routeStops.filter((stop: any) => !street.skipped.has(stopId(stop))) : routeStops,
    [routeStops, street.skipped],
  );
  const routeParts = useMemo(
    () => mapsWalkingRouteParts(
      stopsToWalk,
      { origin: routeOrigin, destination: routeDestination, placeContext: mapsPlaceContext },
    ),
    [stopsToWalk, routeOrigin, routeDestination, mapsPlaceContext],
  );
  const routeUrls = routeParts.map((part) => part.url);
  // A split route is one walk in consecutive stretches, so each part is named
  // by where it starts and ends — never just "part 2", which reads like an
  // alternative to part 1.
  const routeEndLabel = (end: RouteEnd) =>
    end.kind === "stop"
      ? stopTitleText(end.point, lang) || t(`Stopp ${end.index + 1}`, `Stop ${end.index + 1}`)
      : mode === "near_me"
        ? t("Din position", "Your position")
        : String(end.point.label || "").trim() || (end.kind === "origin" ? t("Start", "Start") : t("Slut", "Finish"));
  // District composition deliberately sees a broader candidate universe than
  // the route. Keep only a tiny, proximity-bounded, deduped slice as optional
  // discovery context; these candidates never enter routeStops or routeUrls.
  const routeContextSuggestions = useMemo(
    () => buildRouteContextSuggestions(routeStops, day?.areas, { limit: 3, maxDistanceKm: 1.5 }),
    [routeStops, day?.areas],
  );
  const routeCoverage = useMemo(
    () => routePreferenceCoverage(routeStops, shownInterests),
    [routeStops, shownInterests],
  );
  // Local-time anchoring truth from the engine's caveat vocabulary (#429):
  // "this is a full-day arc, not now" vs "anchored to now, earlier dayparts
  // trimmed". Unknown/absent → no line, never a guess.
  const timeAnchoring = useMemo(() => routeTimeAnchoring(primaryRoute), [primaryRoute]);

  // A limited day is a real day. It renders its actual stops; only the honest
  // caveat line differs.
  const showDay =
    classification?.status === "composed" || classification?.status === "composed_limited";
  const showStructure = showDay || classification?.status === "structure_only";
  // A day is on screen — the only case where "your day stays as it is" is true.
  const dayOnScreen = showDay && routeStops.length > 0;
  const dayLimitations = classification?.limitations ?? [];
  // "updating" while the next verdict computes, "update_failed" if it never
  // arrived. Either way the day on screen is explicitly not current.
  const staleNotice = staleDayNotice({ isStale: dayIsStale, phase });
  // Dismissing is only offered where we have a real id to dismiss BY — never on
  // an index fallback, which would remove whatever happens to sit there next.
  // One primitive behind every verb. Keep (an existing stop) and Add (a
  // candidate the day did not choose) are the same commitment — "this must be
  // in the day" — reached from two places. Writing the map by key is what makes
  // exclude and pin unable to contradict each other: the newest action wins.
  const invalidateCommitmentIntent = () => {
    // A deliberate typed edit authorizes rebuilding this public day, on its
    // frozen calendar date. Do not queue work behind read-only suppression.
    if (publicReference && lastRequestedAnchorRef.current && lastComposeDateIsoRef.current) setRestoredAt(null);
    livePlanPendingRef.current = null;
    setLivePlanPending(false);
    setChoicesNotCarried(false);
    setStopEditFeedback(null);
    setStopEditError(null);
    setInterestFailure(current => current?.offer ? null : current);
    intentSequenceRef.current += 1;
    // The day's completion read answers the old intent: stop it now, not when
    // the adjustment's debounce sends the next compose.
    abortLiveCompletion();
    liveQueryAbortRef.current?.abort();
    liveQueryAbortRef.current = null;
    setLiveQueryPending(false);
    setLiveQueryEvents(null);
    retryGenerationRef.current += 1;
    retryInFlightRef.current = false;
    // The queued sign is left to the debounce effect: every adjustment that
    // lands here also changes one of its inputs, and its cleanup and re-arm
    // commit together. Clearing it in the click committed one "nothing
    // queued" render that cost a quick second tap its ring (review, Nov 2026).
    // A caller that changes no input is caught by the reconcile effect that
    // follows the debounce effect.
    if (recomposeTimerRef.current) {
      clearTimeout(recomposeTimerRef.current);
      recomposeTimerRef.current = null;
    }
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    activeRequestRef.current?.abort();
    activeRequestRef.current = null;
    setSupplyPending(false);
    setUpgradePending(false);
  };
  // `sameDate` re-asks the failed request's own date: a source retry is the
  // same question again, even if the clock has crossed midnight meanwhile.
  const retryPlan = ({ sameDate = false }: { sameDate?: boolean } = {}) => {
    if (retryInFlightRef.current) return;
    const anchor = lastRequestedAnchorRef.current;
    if (!anchor) return;
    const interestEdit = interestRetryIntentRef.current === intentSequenceRef.current;
    if (leavePastDate()) undoBaselineRef.current = isUndoableDay(lastEntryRef.current)
      ? { entry: lastEntryRef.current!, anchorKey: displayedAnchorKeyRef.current } : null;
    const dateIsoOverride = sameDate || dayEdit || interestEdit ? lastComposeDateIsoRef.current ?? undefined : undefined;
    if (recomposeTimerRef.current) {
      clearTimeout(recomposeTimerRef.current);
      recomposeTimerRef.current = null;
      setPendingRecompose(false);
    }
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    const retryGeneration = ++retryGenerationRef.current;
    retryInFlightRef.current = true;
    execute(anchor, { dateIsoOverride, interestEdit }).catch(() => {}).finally(() => {
      if (retryGenerationRef.current === retryGeneration) retryInFlightRef.current = false;
    });
  };
  // "Look for more places": the same frozen question again, after a day whose
  // place sources fell short. Whatever it brings is said like an adjustment's
  // result ("Looked for more places: 2 stops swapped …", with Undo) and its
  // new stops are marked, never a silent swap of the day being read.
  const lookForMorePlaces = () => {
    if (retryInFlightRef.current || !lastRequestedAnchorRef.current) return;
    const onScreen = lastEntryRef.current;
    undoBaselineRef.current = isUndoableDay(onScreen)
      ? { entry: onScreen, anchorKey: displayedAnchorKeyRef.current, trigger: "recheck" }
      : null;
    setRecheckPending(true);
    retryPlan({ sameDate: true });
  };
  useEffect(() => {
    if (phase !== "loading") setRecheckPending(false);
  }, [phase]);
  const commit = (identity: string, kind: "exclude" | "pin", commitLabel: string, liveAction?: "remove" | "replace") => {
    if (!identity || (commitments[identity]?.kind === kind && commitments[identity]?.liveAction === liveAction)) return;
    setExpandedStopKey(null);
    setExpandedCandidateKey(null);
    // The anchor of the day on screen — the geography this commitment is about.
    commitmentAnchorKeyRef.current = displayedAnchorKeyRef.current;
    // Anything in flight or already scheduled is now answering a question the
    // user has moved past.
    invalidateCommitmentIntent();
    // A newly added stable pin may reselect within the shorter day. The old
    // transaction's retained IDs must not make this explicit commitment impossible.
    if (kind === "pin" && !isLiveOccurrenceId(identity) && dayEdit &&
        !dayEdit.retained_candidate_ids.includes(identity)) relaxDayEditForAdjustment();
    // The label travels with the commitment so a day that could not keep a
    // place can name it, without a second map to fall out of sync.
    if (kind === "pin" && isLiveOccurrenceId(identity)) {
      // A new request is intent, not the publication that will confirm it.
      setAppliedPins(previous => previous.filter(pin => pin.id !== identity));
    }
    setCommitments({ ...commitments, [identity]: { kind, label: commitLabel, ...(liveAction ? { liveAction } : {}) } });
  };
  function changeLiveSheetSort(next: "for_you" | "by_time") {
    setLiveSheetSort(next);
    writeLS("parranda:live:sort", { sort: next });
  }
  // Events from What's on that stand in the day on screen, by their choice's name.
  const chosenInDay = routeStops.filter((stop: any) => stop?.chosen_event);
  const isEvening = (clock: string | null | undefined) => Boolean(clock && clock >= "16:00");
  const planWithLiveOccurrence = (event: PulseEvent, label: string) =>
    addToDay(selectableLiveOccurrenceId(event, lastComposeDateIsoRef.current), label, { evening: true, fromCalendars: false });
  const planWithWhatsOn = (event: WhatsOnEvent) => {
    const identity = planChoiceId(event, lastComposeDateIsoRef.current ?? "");
    if (!identity || !commitments[identity]) { addToDay(identity, event.title, { evening: isEvening(event.time), fromCalendars: true }); return; }
    releaseCommitment(identity);
    closeLiveForDay();
  };
  const closeLiveForDay = () => {
    if (liveSheetOpen) {
      focusDayAfterLiveChoiceRef.current = true;
      setLiveSheetOpen(false);
    } else {
      resultStatusRef.current?.focus();
    }
  };
  /** The day's other stops stand when an event is put in or taken out: the reader changed the evening, not the day. */
  const keepDayStanding = () => {
    standingDayRef.current = { entry: lastEntryRef.current, dateIso: lastComposeDateIsoRef.current ?? "", anchorKey: displayedAnchorKeyRef.current ?? "", interests: selected.join(),
      ids: routeStops.filter((stop: any) => !stop?.live_occurrence_id).map((stop: any) => String(stop?.id ?? "")).filter(Boolean) };
  };
  /** `evening`: it takes the evening from the event the planner proposed. `fromCalendars`: a day holds several of those. */
  const addToDay = (identity: string | null, label: string, { evening, fromCalendars }: { evening: boolean; fromCalendars: boolean }) => {
    const date = lastComposeDateIsoRef.current;
    if (!identity || livePlanPendingRef.current || stopEditPending || dayIsStale || phase !== "done" || restoredAt) return;
    invalidateCommitmentIntent();
    keepDayStanding();
    livePlanPendingRef.current = identity;
    setLivePlanPending(true);
    commitmentAnchorKeyRef.current = displayedAnchorKeyRef.current;
    // Stable pins and exclusions remain; a shortened day retains its cap and
    // removed places. The day's one evening belongs to the newest choice, and a
    // choice this day could not hold does not stand in the way of the next.
    const survives = (id: string) => {
      const stop: any = chosenInDay.find((row: any) => row.live_occurrence_id === id);
      if (stop) return fromCalendars || !isEvening(stop.time_window?.local_start);
      return !evening && (commitments[id].kind !== "pin" || routeStops.some((row: any) => row?.live_occurrence_id === id));
    };
    const next = Object.fromEntries(Object.entries(commitments).filter(([id]) =>
      !isLiveOccurrenceId(id) || id.slice(5, 15) !== date || survives(id)));
    setAppliedPins(previous => previous.filter(pin => pin.id !== identity));
    setCommitments({ ...next, [identity]: { kind: "pin", label } });
    relaxDayEditForAdjustment();
    closeLiveForDay();
  };
  const editStop = (identity: string, stopLabel: string, action: "replace" | "remove") => {
    if (!identity || pendingStopEditRef.current || stopEditPending || dayIsStale || phase !== "done") return;
    if (commitments[identity]?.kind === "pin") return;
    if (restoredAt && (!canUpdateSaved || (offsetOfDate(lastEntryRef.current?.dateIso) ?? -1) < 0)) {
      setStopEditError("rebuild_required");
      return;
    }
    // Published geometry permits display, not a new position-based request.
    // Refuse before changing the ledger or marking an edit as pending.
    if (mode === "near_me" && !nearMeCoords) {
      setPositionNeeded(true);
      return;
    }
    // A woven event already belongs to the published route and its extent.
    // The server must preserve it or refuse atomically, never lose it merely
    // because the UI renders it in a different section from stable places.
    const publishedStops = routeStops;
    const ids = publishedStops.map((stop: any) => String(stop?.id ?? stop?.place_id ?? stop?.candidate_id ?? ""));
    const index = ids.indexOf(identity);
    if (index < 0 || ids.some((id: string) => !id)) return;
    const stop = publishedStops[index];
    const coverage = routePreferenceCoverage([stop], selected);
    const possiblePreferences = [...coverage.covered_preferences, ...coverage.partial_preferences];
    const ordered = normalizePreferencePriority(preferencePriority, selected);
    const replacementPreference = (ordered.length ? ordered : selected).find(key => possiblePreferences.includes(key)) ?? null;
    const edit = normalizeDayEdit({
      version: 1, action, candidate_id: identity,
      retained_candidate_ids: ids.filter((id: string) => id !== identity),
      target_stop_count: action === "remove" ? ids.length - 1 : ids.length,
      slot_index: index, replacement_preference: action === "replace" ? replacementPreference : null,
      removed_candidate_ids: [...new Set([...(dayEdit?.removed_candidate_ids ?? []), ...(action === "remove" ? [identity] : [])])],
    });
    if (!edit) {
      setStopEditError("unsupported");
      return;
    }
    applyStopEdit(edit, stopLabel, ids);
  };

  function applyStopEdit(edit: DayEdit, stopLabel: string, ids: string[], confirmed?: { anchor: Anchor; answer: ReviewedEdit; date: string }) {
    const { candidate_id: identity, action } = edit;
    invalidateCommitmentIntent();
    commitmentAnchorKeyRef.current = displayedAnchorKeyRef.current;
    const nextCommitments = { ...commitments };
    delete nextCommitments[identity];
    if (action === "replace") nextCommitments[identity] = { kind: "exclude", label: stopLabel };
    setCommitments(nextCommitments);
    dayEditScopeRef.current = { anchorKey: displayedAnchorKeyRef.current, dateIso: lastEntryRef.current?.dateIso ?? null };
    pendingStopEditRef.current = { action, originalLabel: stopLabel, candidateId: identity, order: ids, stops: routeStops };
    setStopEditPending(true);
    setDayEdit(edit);
    setExpandedStopKey(null);
    if (confirmed) {
      // As for Keep, these inputs already have an answer. Don't let the
      // adjustment debounce issue a different swap after the reader chose.
      adoptedInputsRef.current = true;
      void execute(confirmed.anchor, { reviewed: confirmed.answer, dateIsoOverride: confirmed.date,
        dayEditOverride: edit, commitmentsOverride: nextCommitments });
    }
  }
  const dismissStop = (identity: string, stopLabel: string) => editStop(identity, stopLabel, "replace");
  const removeStop = (identity: string, stopLabel: string) => editStop(identity, stopLabel, "remove");
  function openTripDay(dateIso: string) {
    const entry = trip.entryOf(dateIso);
    if (!entry) return;
    if (entry.id !== lastEntryRef.current?.id || entry.savedAt !== lastEntryRef.current.savedAt || dayIsStale || publicReference) {
      restoreEntry(entry, false, trip.isFresh(entry) && !trip.isPast(dateIso) ? "trip" : "saved");
      writeLS(LAST_KEY, entry);
      setExpandedStopKey(null);
      setExpandedCandidateKey(null);
    }
    dayTopRef.current?.scrollIntoView?.({ block: "start", behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    resultStatusRef.current?.focus({ preventScroll: true });
  }
  // A PLACE CHANGES DAY: first into the other day, and out of this one only
  // when it really got in. Neither day changes otherwise.
  const removeStopRef = useRef(removeStop);
  removeStopRef.current = removeStop;
  async function moveStop(identity: string, name: string, dateIso: string) {
    const source = lastEntryRef.current;
    if (!source?.dateIso || tripMove?.state === "building") return;
    const move = { name, to: dateIso, from: source.dateIso };
    const stillAsked = () => lastEntryRef.current?.id === source.id && lastEntryRef.current.savedAt === source.savedAt && !recomposeTimerRef.current && !activeRequestRef.current;
    setTripMove({ ...move, state: "building" });
    const outcome = await trip.place({ id: identity, label: name }, dateIso, stillAsked);
    if (!outcome) { setTripMove(null); return; }
    if (outcome.kind === "refused") { setTripMove({ ...move, state: "refused", reason: outcome.reason }); return; }
    movedRef.current = { source, target: outcome.before };
    setTripMove({ ...move, state: "leaving", left: outcome.left.map((stop) => stopTitleText(stop, lang)).filter(Boolean) });
    removeStopRef.current(identity, name);
  }
  // The place has left when the day on screen says so; until then it is on both.
  useEffect(() => {
    if (tripMove?.state !== "leaving") return;
    if (stopEditFeedback) setTripMove({ ...tripMove, state: "moved" });
    else if (stopEditError || (!stopEditPending && phase === "error")) setTripMove({ ...tripMove, state: "both" });
  }, [tripMove, stopEditFeedback, stopEditError, stopEditPending, phase]);
  // Keep on a stop of the settled day on screen. That day already contains
  // the stop, so it already answers the pin: the Keep is remembered with the
  // day, carried by every later adjustment, and said by name, and nothing is
  // recomposed. A full compose here rebuilt the whole day as a side effect of
  // Keep (staging 2590f540: reversed order, a woven Live event, +2 km).
  // A Keep made while another change is pending or in flight joins that
  // change through commit() instead, and the receipt names it there too.
  const keepInPlace = (identity: string, stopLabel: string): boolean => {
    const previous = lastEntryRef.current;
    const anchor = displayedAnchorKeyRef.current;
    if (!identity || isLiveOccurrenceId(identity) || commitments[identity] || !previous || !anchor ||
        !isUndoableDay(previous) || !showDay || phase !== "done" || dayIsStale || publicReference || interestFailure ||
        upgradePending || stopEditPending || pendingStopEditRef.current || livePlanPendingRef.current ||
        activeRequestRef.current || recomposeTimerRef.current || pollTimerRef.current ||
        (dayEdit && !dayEdit.retained_candidate_ids.includes(identity))) return false;
    const stopIds = (stops: any[]) => stops.map((stop: any) => String(stop?.id ?? stop?.place_id ?? stop?.candidate_id ?? "").trim());
    if (!stopIds(routeStops).includes(identity) || !stopIds(primaryRouteStops(previous.safeResponse)).includes(identity)) return false;
    const label = String(stopLabel ?? "").trim();
    const ledger = readCommitmentSnapshot(previous.commitments, { anchorKey: anchor, dayKey: previous.id });
    const pin = { id: identity, kind: "pin" as const, label };
    const answeredPins = [...(ledger.applies ? ledger.appliedPins : []).filter(applied => applied.id !== identity), pin];
    const next: SavedEntry = {
      ...previous,
      commitments: buildCommitmentSnapshot({
        anchorKey: anchor,
        dayKey: previous.id,
        entries: { ...(ledger.applies ? ledger.entries : {}), [identity]: { kind: "pin", label } },
        appliedPins: answeredPins,
        refusals: ledger.applies ? ledger.refusals : [],
      }),
    };
    // Undo puts the day back exactly as it was before the Keep, receipt included.
    const share = matchingSharePublication();
    keptInPlaceEntriesRef.current.add(next);
    lastEntryRef.current = next;
    rememberDay(next);
    // The same published day: its share and its Live result stay bound to it.
    setSharePublication(current => current?.entry === previous ? { ...current, entry: next } : current);
    setCompletedLive(current => current?.entry === previous ? { ...current, entry: next } : current);
    setExpandedStopKey(null);
    setExpandedCandidateKey(null);
    setChoicesNotCarried(false);
    setStopEditFeedback(null);
    setStopEditError(null);
    commitmentAnchorKeyRef.current = anchor;
    setAppliedPins(answeredPins);
    setDayChange({ previous, previousShare: share ? { ...share } : undefined, summary: describeDayChange(previous, next) });
    // The day on screen already answers these inputs: no adjustment to compose.
    adoptedInputsRef.current = true;
    setCommitments({ ...commitments, [identity]: { kind: "pin", label } });
    return true;
  };
  const keepStop = (identity: string, stopLabel: string) => {
    if (!keepInPlace(identity, stopLabel)) commit(identity, "pin", stopLabel);
  };
  const addPlace = (place: PlaceResult) => {
    // By the name the reader chose it by: a place that cannot join the day is
    // on no stop that could say it later.
    const { id } = place, name = stopTitleText(place, lang);
    if (keepInPlace(id, name)) return;
    commit(id, "pin", name);
    if (dayEdit) setDayEdit(dayEditWithPlace(relaxedDayEdit(), id));
  };
  const releaseCommitment = (identity: string) => {
    if (!identity || !commitments[identity]) return;
    invalidateCommitmentIntent();
    if (isLiveOccurrenceId(identity)) keepDayStanding();
    // Releasing a Live pin is a new selection intent, not an obligation to
    // retain that old occurrence. Keep the shorter extent and removed places.
    if (isLiveOccurrenceId(identity) && commitments[identity]?.kind === "pin") relaxDayEditForAdjustment();
    const next = { ...commitments };
    delete next[identity];
    setCommitments(next);
  };
  const clearCommitments = () => {
    if (!Object.keys(commitments).length && !dayEdit) return;
    invalidateCommitmentIntent();
    setCommitments({});
    setDayEdit(null);
    dayEditScopeRef.current = null;
    setRestoredAt(null);
  };
  const excludedCount = Object.entries(commitments).filter(([id, entry]) => !id.startsWith("live:") && entry.kind === "exclude").length;
  const pinnedCount = Object.entries(commitments).filter(([id, entry]) => !id.startsWith("live:") && entry.kind === "pin").length;
  const liveChoiceCount = Object.keys(commitments).filter(isLiveOccurrenceId).length;
  // Confirmation belongs to the exact published occurrence and its answered
  // request, never merely to the optimistic ledger or an older visible event.
  const confirmedLiveKeepIds = stopEditError === "live_not_preserved" ? [] : appliedPins
    .filter(pin => isLiveOccurrenceId(pin.id) &&
      !appliedRefusals.some(refusal => refusal.id === pin.id) &&
      routeStops.some((stop: any) => stop.is_live_event === true &&
        stop.live_choice_eligible === true && stop.live_occurrence_id === pin.id))
    .map(pin => pin.id);
  // A pin the composed day does not contain. The server resolves pins against
  // the candidates it loaded itself and will not invent a place to satisfy
  // one — so this is reported, never swallowed.
  // Reported only where the two ledgers AGREE: the day answered for it, and
  // the user still holds it. A commitment withdrawn while its request was in
  // flight is not worth a sentence — the user has already moved on, the ledger
  // no longer lists it, and a fresh compose is on its way. The label still
  // comes from the snapshot, so what is named is what was actually asked.
  const stillHeld = appliedPins.filter((pin) => commitments[pin.id]?.kind === "pin");
  const unkept = unhonouredPins({
    entries: Object.fromEntries(stillHeld.map((pin) => [pin.id, pin])),
    pinnedIds: stillHeld.map((pin) => pin.id),
    stopIds: routeStops.map((stop: any) => String(stop?.live_occurrence_id ?? stop?.id ?? stop?.place_id ?? stop?.candidate_id ?? "")),
    isStale: dayIsStale,
    serverReasons: appliedRefusals,
  });
  // Some caps have no sentence of their own because a more specific surface
  // already states them (see day-limitations.mjs). Guard on the rendered note,
  // never on the cap count, or those days render an empty bullet.
  // Published source completion is historical evidence, not a live job state.
  // An incomplete answer cannot judge the place thin or promise more supply.
  const sourceCompletion = safeResponse?.agnostic_route_output_experiment?.source_status?.collection?.source_completion;
  // Primary failures live alongside collection metadata; the completion failed
  // count covers background jobs and cannot clear a failed primary source.
  const sourceError = safeResponse?.agnostic_route_output_experiment?.source_status?.error;
  const primarySourceFailed = typeof sourceError === "string" && sourceError.trim() !== "";
  // A day published before the map source answered carries no error and no
  // completion record, only this label; it is just as incomplete.
  const mapUnanswered = mapSourceUnanswered(safeResponse?.agnostic_route_output_experiment?.source_status?.collection);
  const incompletePlaceSources = phase === "done" && (sourcesIncomplete(sourceCompletion) || primarySourceFailed || mapUnanswered);
  const sourceEvidenceNote = incompletePlaceSources ? contextNote([], t, { sourceCompletion, sourceFailed: primarySourceFailed, mapUnanswered }) : "";
  // The same evidence for the day's header, as the one plain distinction a
  // reader needs: a source failed, or the places were not all in yet.
  const sourceShortfall: "failed" | "partial" | null = incompletePlaceSources
    ? (primarySourceFailed || Number(sourceCompletion?.failed) > 0 ? "failed" : "partial")
    : null;
  const terminalSourceIssue = incompletePlaceSources && !hasPrimaryRoute && !anchorUnresolved && !upgradePending && !serviceRefusal;
  const rebuildSavedLabel = (offsetOfDate(lastComposeDateIsoRef.current) ?? 0) < 0
    ? t("bygg om för idag", "rebuild for today") : t("bygg om för färska events", "rebuild for fresh events");
  const canUpdateSaved = !restoredAt || Boolean(lastRequestedAnchorRef.current && lastComposeDateIsoRef.current);
  const dayLimitationNote = limitationNote(dayLimitations, split.core.length, t, { sourcesIncomplete: incompletePlaceSources });

  // Only explicitly attested pedestrian geometry draws a path. Other days
  // retain their numbered places without implying streets between them.
  const routeLineIsSketch = routePathIsSketch(primaryRoute?.map_path_points, routeStops.length, {
    geometrySource: primaryRoute?.geometry_source, geometryMode: primaryRoute?.geometry_mode,
  });
  const sourceBackedDay = structure?.provenance === "agnostic_anchor"
    && primaryRoute?.trust_summary?.human_verified !== true;
  // How the day was assembled, minus what another line already says in full:
  // the trust line names the source-backed places, the map caption the
  // estimates. What is left sits with the map, not under the title.
  const unavailableHasChoices = Boolean(anchorUnresolved && (safeResponse?.agnostic_route_output_experiment?.intake?.candidates?.some((c: any) => c.selection_id) || safeResponse?.agnostic_route_output_experiment?.intake?.blockers?.includes("place_selection_invalid")));
  // Reference failures describe the server's verdict, not a misspelt name.
  // Neither optional URL text nor a previous saved day's label attests this ref.
  const referenceFailures: Record<string, string> = {
    place_ref_not_found: t("Den valda platsen kunde inte hittas. Välj en plats igen.", "The selected place could not be found. Choose a place again."),
    place_ref_unavailable: t("Platsen kunde inte kontrolleras just nu. Försök igen senare eller välj en annan plats.", "The place could not be checked right now. Try again later or choose another place."),
    place_ref_unsupported: t("Det går inte att planera en dag för den här platsen. Välj en annan plats.", "A day cannot be planned for this place. Choose another place."),
    place_ref_conflict: t("Platsvalen stämmer inte överens. Välj en plats igen.", "The place choices do not match. Choose a place again."),
    place_ref_invalid: t("Platsvalet är ogiltigt. Välj en plats igen.", "The place selection is invalid. Choose a place again."),
  };
  const referenceBlockers = safeResponse?.agnostic_route_output_experiment?.intake?.blockers;
  const referenceFailure = Array.isArray(referenceBlockers)
    ? referenceBlockers.find((blocker: string) => Object.hasOwn(referenceFailures, blocker)) : null;
  const referenceFailureMessage = referenceFailure ? referenceFailures[referenceFailure]
    : t("Den valda platsen kunde inte bekräftas. Välj en plats igen.", "The selected place could not be confirmed. Choose a place again.");
  // A resolved place whose place sources failed to answer is not a place
  // without places: the verdict is about the sources, never the reader's
  // picks, and since the page no longer retries on its own it offers the retry.
  const sourceUnavailable = phase === "done" && classification?.status === "unavailable" && !anchorUnresolved
    && anywhereDecision().shouldRetryTransientSource(safeResponse, classification);
  // Some place sources answered and one failed (the loader's own verdict): the
  // day may be missing only for that reason. Named as such — never as a total
  // outage, never as the reader's picks.
  const loadedSourceStatus = safeResponse?.agnostic_route_output_experiment?.source_status;
  const sourcePartlyUnavailable = phase === "done" && classification?.status === "unavailable" && !anchorUnresolved
    && !sourceUnavailable && !terminalSourceIssue && typeof loadedSourceStatus?.error === "string" && loadedSourceStatus.error.trim() !== ""
    && loadedSourceStatus?.collection?.selection_reason === "loader_error";
  // The server tells a lookup that failed from one that worked and found
  // nothing. Only the first is said as "right now", with a retry: asking the
  // second again gives the same answer, so it keeps the spelling advice.
  const unresolvedIntake = safeResponse?.agnostic_route_output_experiment?.intake;
  const lookupFailed = !placeRef && unresolvedIntake?.status === "unresolved" &&
    Array.isArray(unresolvedIntake?.blockers) && unresolvedIntake.blockers.includes("place_resolver_error");
  // A typed place Parranda could not pin down. Choices announce themselves,
  // and an outstanding upgrade or service refusal is not a final verdict. A
  // resolved place without a day says so through `noDay` below instead.
  const unavailableMessage = anchorUnresolved && phase === "done" && !upgradePending && !serviceRefusal && !unavailableHasChoices
    ? placeRef ? referenceFailureMessage : lookupFailed ? t(
        `Parranda kunde inte slå upp ”${typedPlaceLabel}” just nu. Försök igen, eller kontrollera stavningen.`,
        `Parranda couldn't look up “${typedPlaceLabel}” right now. Try again, or check the spelling.`,
      ) : t(
        `Parranda hittade inte ”${typedPlaceLabel}”. Prova en annan stavning, eller lägg till stad eller land.`,
        `Parranda couldn't find “${typedPlaceLabel}”. Try another spelling, or add a city or country.`,
      )
    : "";
  // A place that was looked up and not found may be a misspelling: ask the
  // suggestion service once for near matches. They are offered, never chosen.
  const notFoundPlace = unavailableMessage && !placeRef && !lookupFailed ? typedPlaceLabel : "";
  const [nearMatches, setNearMatches] = useState<PlaceChoice[]>([]);
  useEffect(() => {
    setNearMatches([]);
    if (!notFoundPlace) return;
    const controller = new AbortController();
    fetchNearMatches(notFoundPlace, { lang, signal: controller.signal })
      .then(rows => { if (!controller.signal.aborted) setNearMatches(rows); });
    return () => controller.abort();
  }, [notFoundPlace, lang]);
  // A whole island or country: found, but no place to start a day on foot.
  const wideArea = unresolvedIntake?.blockers?.includes?.("place_area_too_wide") && typeof unresolvedIntake?.area?.label === "string"
    ? { label: unresolvedIntake.area.label, towns: (unresolvedIntake.candidates ?? []).filter((town: any) =>
        town?.selection_id && town.title && Number.isFinite(town.lat) && Number.isFinite(town.lng)) as AreaTown[] } : null;
  const choosePlace = (choice: PlaceChoice, nextPlace: string) => {
    const choiceRef = validPlaceRef(choice.place_ref);
    if (nextPlace !== place.trim()) setPlace(nextPlace);
    setPlaceSelection(choice.selection_id); setSelectionLabel(choice.label); setPlaceRef(choiceRef);
    execute({ place: nextPlace, placeSelection: choice.selection_id, selectionLabel: choice.label, placeRef: choiceRef }).catch(() => {});
  };
  // ONE STATE for a resolved place that ended without a day. The verdicts
  // above can all hold at once (picks unconfirmed, a source failed, thin
  // supply); the page states one cause and offers one next step. Unresolved
  // places, choices, refusals and pending upgrades keep their own surfaces.
  const noDay = noDayState({
    settled: phase === "done" && hasAnchor && !anchorUnresolved && !dayOnScreen && !retainedInterestDay &&
      !upgradePending && !serviceRefusal && !livePlanPending &&
      (classification?.status === "unavailable" || classification?.status === "structure_only" || terminalSourceIssue),
    interestsUnconfirmed: interestFailure !== null,
    sourcesUnanswered: sourceUnavailable,
    sourceFailed: terminalSourceIssue || sourcePartlyUnavailable,
    canRebuild: canUpdateSaved,
    hasPicks: selected.length > 0,
  });
  const noDayText = noDay ? noDayMessage({
    cause: noDay.cause,
    sourcesUnanswered: sourceUnavailable,
    sourceNote: sourceEvidenceNote,
    sparseCount: classification?.status === "unavailable" && classification.unavailableReason === "sparse_supply"
      ? classification.realPlaceCount : null,
    placesWithoutRoute: classification?.status === "structure_only",
    liveMusicListed: selected.includes("live_music") && hasSelectedDayMusic(interestFailure?.liveEvents ?? null),
  }, { position: anchorIsPosition, place: placeName }, t) : "";
  const dayContextNote = contextNote(dayLimitations, t, {
    // The header states source limitations; the map keeps its own facts.
    sourceCompletion: incompletePlaceSources ? null : sourceCompletion,
    statedElsewhere: sourceBackedDay
      ? ["capped_by_external_only_sources", "capped_by_heuristic_walking"]
      : ["capped_by_heuristic_walking"],
  });
  // The user's own picks, each with what the published route did for it —
  // read from stop-level coverage evidence only. Without that evidence the
  // header claims nothing about the picks at all.
  type PickCoverage = { key: string; state: "covered" | "partial" | "missing" | "pending" | "unanswered" };
  const pickCoverage: PickCoverage[] = routeCoverage.has_coverage_evidence
    ? shownInterests.flatMap((key): PickCoverage[] => {
        if (routeCoverage.covered_preferences.includes(key)) return [{ key, state: "covered" }];
        if (routeCoverage.partial_preferences.includes(key)) return [{ key, state: "partial" }];
        if (routeCoverage.missing_preferences.includes(key)) return [{ key, state: "missing" }];
        return [];
      })
    : [];
  // Judge only the request this published day actually answered. A new
  // priority is visible before its 400 ms debounce, while the old route remains.
  const feedbackEntry = lastEntryRef.current;
  const feedbackInputs = feedbackEntry?.inputs;
  const feedbackLedger = readCommitmentSnapshot(feedbackEntry?.commitments, {
    anchorKey: displayedAnchorKeyRef.current, dayKey: feedbackEntry?.id,
  });
  const feedbackMatchesIntent = feedbackEntry?.safeResponse?.days === safeResponse?.days &&
    feedbackEntry?.dateIso === safeResponse?.days?.[0]?.date && Array.isArray(feedbackInputs?.selected) &&
    adjustmentSignature(selected, dayOffset, walkKey, commitments, preferencePriority, dayEdit, intentMode, dayWindow) ===
      adjustmentSignature(feedbackInputs.selected, navigationDateIsoRef.current === feedbackEntry?.dateIso ? dayOffset : feedbackInputs.dayOffset ?? 0,
        feedbackInputs.walkKey ?? "", feedbackLedger.applies ? feedbackLedger.entries : {},
        feedbackInputs.preferencePriority ?? [], feedbackInputs.dayEdit, feedbackInputs.intentMode ?? null, feedbackInputs.dayWindow ?? null);
  const publishedFirstChoice = normalizePreferencePriority(feedbackInputs?.preferencePriority, feedbackInputs?.selected)[0];
  // A pick the day on screen never answered (just added; its rebuild still
  // coming) is not "missing" from that day. Only active work is pending;
  // after a failed or interrupted rebuild the old day still cannot assess it.
  const answeredPicks: string[] | null = Array.isArray(feedbackInputs?.selected) ? feedbackInputs.selected : null;
  const unansweredPickState = phase === "loading" ? "pending" : "unanswered";
  const shownPickCoverage: PickCoverage[] = answeredPicks
    ? pickCoverage.map((pick) => (answeredPicks.includes(pick.key) ? pick : { key: pick.key, state: unansweredPickState }))
    : pickCoverage;
  const priorityShortfall = phase === "done" && !dayIsStale && feedbackMatchesIntent && publishedFirstChoice
    ? pickCoverage.find(({ key, state }) => key === publishedFirstChoice && state !== "covered") ?? null
    : null;
  const stopEditErrorMessage = stopEditError === "live_not_preserved"
    ? dayOnScreen
      ? t("Det valda evenemanget kunde inte bekräftas för den här dagen. Din tidigare dag är kvar. Försök igen eller ångra valet.", "The chosen event could not be confirmed for this day. Your previous day is retained. Try again or undo the choice.")
      : t("Det valda evenemanget kunde inte bekräftas för den här dagen. Försök igen eller välj ett annat evenemang.", "The chosen event could not be confirmed for this day. Try again or choose another event.")
    : stopEditError === "no_safe_replacement"
    ? t("Inget liknande stopp kunde bekräftas.", "No similar stop could be confirmed.")
    : stopEditError === "unsupported"
    ? t("Den här ändringen stöds inte för den här dagen. Dagen är oförändrad.", "This change is not supported for this day. Your day is unchanged.")
    : stopEditError === "rebuild_required"
    ? t("Uppdatera den sparade dagen eller välj en ny startpunkt innan du ändrar stopp.", "Rebuild this saved day or choose a new starting point before editing stops.")
    : stopEditError ? t("Ändringen kunde inte bekräftas.", "The change could not be confirmed.") : "";
  const canUndoFailedEdit = Boolean(stopEditError) || interestRetryIntentRef.current === intentSequenceRef.current;
  // A stop edit is said like the other changes: a bold lead, then what moved
  // ("Replaced: Skajs → Stadsmissionen"), one line beside the line it changed.
  let stopEditFeedbackMessage: ReactNode = null;
  if (stopEditFeedback) {
    const { action, originalLabel, replacementLabel, reordered, lost } = stopEditFeedback;
    const lead = (sv: string, en: string) => <span className="font-bold text-parranda-ink">{t(sv, en)}: </span>;
    // The server may re-walk the day around the change; a receipt that names
    // only the swap would hide that the other stops moved. The phrase stays
    // whole when the line wraps ("ändrad" alone on a line reads as a stray word).
    const moved = reordered ? <> · <span className="whitespace-nowrap">{t("ordningen ändrad", "order changed")}</span></> : null;
    const gone = lost.length > 0 ? <> · {t(`${lost.join(", ")} kunde inte vara kvar`, `${lost.join(", ")} could not stay`)}</> : null;
    if (action === "remove") {
      stopEditFeedbackMessage = <>{lead("Borttaget", "Removed")}{originalLabel}{moved}{gone}</>;
    } else if (replacementLabel) {
      stopEditFeedbackMessage = <>{lead("Bytt", "Replaced")}{originalLabel} → {replacementLabel}{moved}{gone}</>;
    } else {
      stopEditFeedbackMessage = <>{lead("Bytt", "Replaced")}{originalLabel}{moved}{gone}</>;
    }
  }
  const [dayChangeLine, dayRouteChange] = useMemo(() => {
    if (!dayChange) return [[], []];
    const options = {
      lang,
      // Name the rhythm input; measured distance describes the resulting day.
      walkLabel: (key: string) => {
        const preset = DAY_RHYTHMS.find((p: { key: string }) => p.key === key);
        return preset ? String(lang === "en" ? preset.en : preset.sv).split(" · ")[0] : key;
      },
      pickLabel: (key: string) => pickLabel(key, lang),
      dayLabel: (stored: number, date?: string | null, offset = (date ? offsetOfDate(date) : null) ?? stored) => (offset === 0 ? t("Idag", "Today") : offset === 1 ? t("Imorgon", "Tomorrow")
        : date ? liveDateLabel(date, lang) : t("Annan dag", "Another day")),
    };
    // The Adjust panel says only what the route did: the inputs are the chips
    // the reader just set, and the change line names them.
    const routeOnly = { ...dayChange.summary, cause: null, inputs: { walk: null, day: null, picksAdded: [], picksRemoved: [] } };
    return [dayChangeSegments(dayChange.summary, options), dayChangeSegments(routeOnly, options)];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dayChange, lang]);
  // Where the reader's last adjustment stands, for the Adjust panel:
  // rebuilding, rebuilt (and what the route did), or failed.
  const adjustSummary = dayChange && phase === "done" && !dayIsStale ? dayRouteChange.join(" · ") : "";
  // Stops the reader kept that the day on screen now answers, named first.
  // By the name the card shows, which may not be the one on the sign.
  const keptNames: string[] = (dayChange?.summary.pinned ?? []).map((name) =>
    stopTitleText(routeStops.find((stop: any) => (stop?.label || stop?.name) === name) ?? { label: name }, lang));
  const adjustRebuild: AdjustRebuild =
    staleNotice === "updating"
      ? { state: "updating" }
      : staleNotice === "update_failed"
        ? { state: "failed" }
        : adjustSummary
          ? { state: "updated", summary: adjustSummary }
          : null;
  const newStopIdentities = useMemo(() => {
    const added = new Set<string>();
    if (!dayChange || dayChange.summary.stops.before === 0) return added;
    const previous = new Set(primaryRouteStops(dayChange.previous.safeResponse).map(stopIdentity));
    for (const stop of routeStops) {
      const identity = stopIdentity(stop);
      if (identity && !previous.has(identity)) added.add(identity);
    }
    return added;
  }, [dayChange, routeStops]);
  // A woven live event belongs to the day on screen, which may be tomorrow's.
  const includedInRoute = dayOffset === 0
    ? t("Ingår i dagens rutt", "Included in today's route")
    : dayOffset === 1 ? t("Ingår i morgondagens rutt", "Included in tomorrow's route")
    : t("Ingår i dagens rutt", "Included in this day's route");
  // AnchorCard's three adjustments. Each one recomposes on its own, so each
  // first invalidates whatever is in flight for the old intent.
  const relaxedDayEdit = () => {
    const applied = dayEdit?.action === "replace" ? normalizeDayEdit(lastEntryRef.current?.inputs?.dayEdit) : dayEdit;
    return applied ? normalizeDayEdit({ ...applied, preserve_retained: false }) : null;
  };
  const relaxDayEditForAdjustment = () => setDayEdit(relaxedDayEdit());
  const toggleMood = (key: string) => {
    invalidateCommitmentIntent();
    setIntentMode(null);
    relaxDayEditForAdjustment();
    const next = togglePreferenceSelection({ selected, preferencePriority }, key);
    setSelected(next.selected);
    setPreferencePriority(next.preferencePriority);
  };
  // "Let Parranda choose": Parranda picks the interests (and, as with the free
  // rhythm, the density). Taking over keeps Parranda's picks as the reader's
  // own and opens Adjust on them.
  const chooseForMe = () => {
    invalidateCommitmentIntent();
    relaxDayEditForAdjustment();
    setIntentMode("parranda_chooses");
    setModeAwaiting(true);
    setSelected([]);
    setPreferencePriority([]);
    setWalkKey("free");
  };
  const takeOverChoice = (keys: string[]) => {
    takeOverFocus.current = true;
    invalidateCommitmentIntent();
    relaxDayEditForAdjustment();
    setIntentMode(null);
    setSelected(keys);
    setPreferencePriority([]);
    setAdjustOpen(true);
  };
  const applyInterests = (draft: InterestSelection) => {
    const share = matchingSharePublication();
    const previousShare = undoBaselineRef.current?.share ?? dayChange?.previousShare;
    const publicRestoredAt = share && (publicReference === share.publication.ref
      ? restoredAt ?? undefined
      : previousShare?.entry === share.entry && previousShare.publication.ref === share.publication.ref
        ? previousShare.publicRestoredAt : undefined);
    invalidateCommitmentIntent();
    // The reader's own interests end "Parranda chooses"; what they can eat does not.
    if (!draft.foodNeedsOnly) setIntentMode(null);
    const onScreen = lastEntryRef.current;
    const nextEdit = relaxedDayEdit();
    const date = navigationDateIsoRef.current ??
      (onScreen?.inputs?.dayOffset === dayOffset ? onScreen.dateIso : null);
    if (date) navigationDateIsoRef.current = date;
    undoBaselineRef.current = isUndoableDay(onScreen)
      ? {
        entry: onScreen,
        anchorKey: displayedAnchorKeyRef.current,
        share: share ? { ...share, publicRestoredAt: publicRestoredAt || undefined } : undefined,
      }
      : null;
    adoptedInputsRef.current = true;
    setDayEdit(nextEdit);
    setSelected(draft.selected);
    setPreferencePriority(draft.preferencePriority);
    resolveAndRun({
      preferencesOverride: draft.selected, preferencePriorityOverride: draft.preferencePriority,
      dayEditOverride: nextEdit, interestEdit: !draft.foodNeedsOnly,
    }).catch(() => {});
  };
  const clearPriority = () => {
    if (!preferencePriority.length) return;
    invalidateCommitmentIntent();
    relaxDayEditForAdjustment();
    setPreferencePriority([]);
  };
  // Both say whether the tap changed anything, so the panel rings only a
  // control whose tap will be answered by a rebuild.
  const chooseHours = (next: DayWindow | null): boolean => {
    const window = normalizeDayWindow(next);
    if (JSON.stringify(window) === JSON.stringify(normalizeDayWindow(dayWindow))) return false;
    invalidateCommitmentIntent();
    dayEditScopeRef.current = null;
    setDayEdit(null);
    setDayWindow(window);
    return true;
  };
  const chooseDay = (offset: number): boolean => {
    const nextDate = freezeComposeDateIso({ dayOffset: offset });
    // Another day of the trip is already there to open.
    if (nextDate !== lastEntryRef.current?.dateIso && trip.entryOf(nextDate)) { openTripDay(nextDate); return true; }
    if (dayOffset !== offset || (navigationDateIsoRef.current && navigationDateIsoRef.current !== nextDate)) {
      navigationDateIsoRef.current = nextDate;
      invalidateCommitmentIntent();
      dayEditScopeRef.current = null;
      setDayEdit(null);
      setDayOffset(offset);
      // A day of the trip has its own hours, not those of the day on screen.
      const slot = trip.trip?.days.find((day) => day.dateIso === nextDate);
      if (slot) setDayWindow(normalizeDayWindow(slot.dayWindow));
      setDateChoiceVersion(current => current + 1);
      return true;
    }
    return false;
  };
  const chooseRhythm = (key: string): boolean => {
    if (walkKey === key) return false;
    invalidateCommitmentIntent();
    // A rhythm change releases only the extent, keeping the old rejection in
    // its existing absolute place/date scope. Ordinary Keep choices are separate.
    const scope = dayEditScopeRef.current;
    if (dayEdit && scope?.anchorKey === anchorKey(lastRequestedAnchorRef.current) &&
        scope?.dateIso === lastComposeDateIsoRef.current) {
      const applied = dayEdit;
      setDayEdit(normalizeDayEdit({ ...applied, action: "remove", replacement_preference: null,
        target_stop_count: applied.retained_candidate_ids.length, preserve_retained: false, release_extent: true }));
    } else { dayEditScopeRef.current = null; setDayEdit(null); }
    pendingStopEditRef.current = null;
    setStopEditPending(false);
    setWalkKey(key);
    return true;
  };
  const liveSheetEntryTime = liveSheetOpenedRef.current ? liveSheetTime
    : preferFollowingWeek ? "week"
    : pulseBuckets.tonight.length > 0 || split.woven.length > 0 ||
      pulseState === "pending" ||
      (inPlaceScopeAvailable && selectedDayEmpty(liveEvents)) ? "tonight" : "week";
  const openLiveSheet = () => {
    // Reopening resumes the cell the reader selected. Reapplying
    // the day's default period would relabel another query's rows
    // and a pending route/GPS query would restart around the place.
    const reopening = liveSheetOpenedRef.current;
    const nextScope = reopening ? liveSheetScope : "around_place";
    liveSheetOpenedRef.current = true;
    setWhatsOnOpen(null);
    setLiveSheetTime(liveSheetEntryTime);
    setLiveSheetOpen(true);
    // "Couldn't verify" + an available anchor: opening the sheet IS
    // the "check again" — fire a fresh around-place query (its own
    // bounded retries) instead of showing the same stale emptiness.
    if ((reopening || pulseState === "unavailable" || pulseState === "pending") &&
        (nextScope !== "around_place" || aroundPlaceScopeAvailable) && !liveQueryPending) {
      requestLiveSheetScope(nextScope, liveSheetEntryTime, true).catch(() => {});
    }
  };

  // Said once a wait has run long, in the row the day's title is held in, so
  // nothing moves. It is a fact about first searches, never an estimate.
  const longWaitNote = phase === "loading" && anchorIsPosition && loadingStage > 0
    ? t("Positionen är klar. Första sökningen kan ta omkring en minut.", "Location received. A first search can take around a minute.")
    : phase === "loading" && waitIsLong
    ? t("Första sökningen på en plats kan ta upp till en minut.", "The first search for a place can take up to a minute.") : null;
  // Only the server's own word for the stage; without one, the plain sentence.
  const supplySentence = supplyStage === "composing_day" ? t("Sätter ihop din dag …", "Putting your day together …")
    : supplyStage === "finding_places" && anchorIsPosition ? t("Letar platser nära dig …", "Finding places near you …")
    : supplyStage === "finding_places" && anchorLabel ? t(`Letar platser i ${anchorLabel} …`, `Finding places in ${anchorLabel} …`)
    : t("Letar platser och bygger din dag …", "Finding places and building your day …");

  // LAYOUT. Phones read one column: the day, its map, its line, then "now".
  // Wide screens keep the day on the left and give the map the rest of the
  // window, sticky beside it — one map instance either way, mounted where it is
  // shown (the static build and the first client render are the phone layout).
  const wideScreen = useMediaQuery("(min-width: 64rem)");
  const dayWithRoute = showDay && routeStops.length > 0;
  const placeChoiceFirst = phase === "done" && !dayWithRoute && !noDay && !upgradePending &&
    !interestFailure && classification?.status === "unavailable" && unavailableHasChoices;
  // A place can be added wherever another choice would rebuild this day, also in
  // a saved one: not to a shared copy, and not where the reader's position is gone.
  const canAddPlace = canUpdateSaved && !publicReference && Boolean(lastRequestedAnchorRef.current) &&
    !(anchorIsPosition && !nearMeCoords);
  const livePlanningAvailable = phase === "done" && !dayIsStale && !restoredAt && !stopEditPending && !livePlanPending;
  const liveSuggestionAvailable = dayWithRoute && livePlanningAvailable && !interestFailure && !liveChoiceCount &&
    !liveFollowing && installedResponseIntentRef.current === intentSequenceRef.current;
  useEffect(() => {
    const previousFocus = focusBeforeInterestResultRef.current;
    focusBeforeInterestResultRef.current = null;
    // The first result moves the planner controls into the day header.
    if (dayWithRoute && previousFocus && !previousFocus.isConnected && document.activeElement === document.body) {
      resultStatusRef.current?.focus();
    }
  }, [dayWithRoute, safeResponse]);
  // While a day composes, wide screens already hold both columns — the day's
  // shape on the left, the map's frame on the right — so the day lands where
  // its shape stood instead of jumping sideways when it arrives.
  const dayIsComing = phase === "loading" && !staleNotice;
  const searchHeading = Boolean(searchPending && dayIsComing && hasAnchor && anchorLabel);
  const splitLayout = wideScreen && (dayWithRoute || dayIsComing);
  const selectedCoreStop = split.core.find((stop: any, i: number) => {
    const id = String(stop?.id ?? stop?.place_id ?? stop?.candidate_id ?? "").trim();
    return expandedStopKey === `${id || i}:${i}`;
  });
  const selectedMapIndex = selectedCoreStop ? routeStops.indexOf(selectedCoreStop) : -1;
  const routeMap = dayWithRoute ? (
    <RouteMap
      hasPrimaryRoute={hasPrimaryRoute}
      routeStops={routeStops}
      primaryRoute={primaryRoute}
      areas={day?.areas}
      routeContextSuggestions={routeContextSuggestions}
      showContext={detoursOpen}
      sketch={routeLineIsSketch}
      selectedStopIndex={selectedMapIndex < 0 ? null : selectedMapIndex}
      onSelectStop={(index) => {
        const stop: any = routeStops[index];
        const coreIndex = split.core.indexOf(stop);
        if (coreIndex < 0) return;
        const id = String(stop?.id ?? stop?.place_id ?? stop?.candidate_id ?? "").trim();
        setExpandedStopKey(`${id || coreIndex}:${coreIndex}`);
      }}
      mapExpanded={splitLayout ? undefined : mapExpanded}
      onToggleExpanded={splitLayout ? undefined : () => setMapExpanded((cur) => !cur)}
      // On a phone the map is a short overview above the facts, still until
      // expanded, so it never catches the thumb that scrolls the day.
      heightClass={splitLayout ? "h-full" : mapExpanded ? "h-[min(70vh,36rem)]" : "h-60"}
      still={!splitLayout && !mapExpanded}
      regionLabel={splitLayout ? t("Interaktiv karta", "Interactive map") : undefined}
      positionSession={positionSession}
      positionEnabled={positionEnabled}
      positionCentreRequest={positionCentreRequest}
      onLocate={locateOnMap}
      onStopLocation={stopLocation}
      t={t}
    />
  ) : null;
  // A phone: the map's still overview stands in the day's header, between
  // the picks line and the facts, the picture of the day before its numbers.
  // Its canvas is the "Map of the day" landmark; this wrapper only fades.
  const mapOverview = routeMap && !splitLayout ? (
    <div data-map-overview="" className={"transition-opacity" + (staleNotice === "updating" ? " opacity-60" : "")}>
      {routeMap}
    </div>
  ) : null;
  // Said once, quietly, under the Share it qualifies (DayActions), or in the
  // empty day's notice, which has no actions of its own.
  const sharingUnavailableNote = t("Exakt delning är inte tillgänglig för den här dagen. Dagen och dina andra val finns kvar.", "Exact sharing is unavailable for this day. Your day and other actions remain available.");
  // Live still settling is not a refusal. The server publishes the exact day
  // only once its Live list is final (day_snapshot "ready"), seconds after the
  // day arrives, so until this day's own Live run has its terminal answer the
  // link is "ready shortly". From that answer on the verdict is known (a
  // route upgrade asked after it brings its own publication): a day without
  // one is said to be unavailable. A position day never publishes, so it is
  // never pending.
  const sharePending = !canShare && liveFollowing && completedLive?.day !== safeResponse &&
    phase === "done" && !dayIsStale && !anchorIsPosition && !restoredAt;
  const sharingPendingNote = t("Delning blir klar strax", "Sharing will be ready shortly");
  const shareAnswer = shareOutcome && shareOutcome.entry === lastEntryRef.current ? shareOutcome : null;
  const sharingNote = shareAnswer?.kind === "gone" || (!canShare && shareExpired)
    ? t("Exakt delning är inte tillgänglig: länken till dagen har gått ut. Bygg om dagen för att dela den.", "Exact sharing is unavailable: this day's link has expired. Rebuild the day to share it.")
    : !canShare ? sharePending ? undefined : sharingUnavailableNote
    : shareAnswer ? [
      shareAnswer.kind === "unkept" && t("Länken fungerar just nu, men kunde inte sparas i sju dagar. Dela igen om en stund.", "The link works for now, but could not be kept for seven days. Share again in a while."),
      shareAnswer.omitted > 0 && t(
        `Hela dagen följer med. ${shareAnswer.omitted} Live-tips gör det inte, eftersom ${shareAnswer.omitted === 1 ? "dess länk" : "deras länkar"} inte kunde kontrolleras.`,
        `The whole day is included. ${shareAnswer.omitted} Live ${shareAnswer.omitted === 1 ? "tip is not, because its link" : "tips are not, because their links"} could not be checked.`),
    ].filter(Boolean).join(" ") || undefined
    : undefined;
  // Neither handed over nor copied: the link itself, ready to select.
  const shareLinkField = shareAnswer?.url && shareAnswer.kind !== "gone" ? (
    <input data-share-link="" type="text" readOnly value={shareAnswer.url} aria-label={t("Länk till dagen", "Link to the day")}
      onFocus={event => event.currentTarget.select()}
      className="mb-2 block min-h-11 w-full rounded-xl border-line border-parranda-line bg-transparent px-3 text-15 text-parranda-ink" />
  ) : null;
  const sharingAnswer = shareLinkField ? <>{shareLinkField}{sharingNote}</> : sharingNote;
  const saveFailed = savedWriteError?.action === "save" && savedWriteError.entry === lastEntryRef.current;
  // Before a day is on screen the card names the place and the day; once it
  // is, the day's heading names the place and the card keeps which day, the
  // picks and Adjust. "Today" belongs to the shown date only when it is
  // today's: a saved day from yesterday keeps the offset it was composed with.
  const shownDate = safeResponse?.days?.[0]?.date;
  const placeNowWhenBuilt = safeResponse?.agnostic_route_output_experiment?.context?.time?.now ?? null;
  const planHours = safeResponse?.agnostic_route_output_experiment?.context?.time ?? null;
  // The overview and copied day use the same local skips, times and published walks.
  const currentLine = () => streetLine({
    core: split.core, live: split.woven.length > 0, startLeg, date: shownDate, now: placeNowWhenBuilt, planHours,
    legs: split.core.map((stop: any) => (routeStops.indexOf(stop) === 0 ? null : legForStop(stop))),
    skipped: street.skipped, timesFrom: street.timesFrom,
  });
  const timedLine = planHours?.plan_end ? currentLine() : null;
  const finish = finishAdvice(timedLine?.clock ?? null, publishedEnd || street.skipped.size ? null : split.core.at(-1), lang);
  const showTiming = dayWithRoute && !finish && !anchorIsPosition && !street.skipped.size && !street.timesFrom &&
    !dayIsStale && !pendingRecompose && !stopEditPending && !livePlanPending;
  const timing = useMemo(() => showTiming ? dayTiming(primaryRoute, shownDate, planHours) : null,
    [showTiming, primaryRoute, shownDate, planHours]);
  const canEditHours = livePlanningAvailable && canAddPlace && !interestFailure && !dayEdit && !liveChoiceCount &&
    !Object.keys(commitments).length && !trip.trip && !upgradePending;
  const canSuggest = canEditHours && feedbackMatchesIntent && !liveFollowing && !publishedStart && !publishedEnd &&
    !stopEditError && !tripMove && (dayWindow?.end ?? null) === (planHours?.plan_end ?? null);
  const suggestion = useMemo(() => canSuggest && timing && shownDate
    ? timeSuggestion(primaryRoute, shownDate, planHours, timing, selected, lang) : null,
    [canSuggest, timing, shownDate, primaryRoute, planHours, selected, lang]);
  // A window change normally relaxes manual edits. Never offer the shortcut
  // where that could undo a deliberate choice or change a day already in use.
  const fixedHours = finish && timedLine && livePlanningAvailable && canAddPlace && !pendingRecompose &&
    !dayEdit && !interestFailure && !liveChoiceCount && !publishedStart && !publishedEnd &&
    !anchorIsPosition && !street.skipped.size && !street.timesFrom &&
    dayWindow?.start && dayWindow.start === planHours?.plan_start && dayWindow.end === planHours.plan_end;
  const startOption = fixedHours && !Object.keys(commitments).length
    ? earlierStart({ stops: split.core, walks: timedLine.walks, date: shownDate, now: placeNowWhenBuilt,
        start: dayWindow.start, end: dayWindow.end, local: street.placeNow() })
    : null;
  // Only compare an editable, settled, single day. Live list completion
  // may rebind the same day. A different route or input invalidates the offer.
  const comparisonLedger = scopeLiveChoices(commitments, shownDate);
  const comparison = fixedHours && feedbackMatchesIntent && !trip.trip && !upgradePending &&
    startStillAhead(planHours, shownDate)
    ? timeChoices(safeResponse, selected, preferencePriority, comparisonLedger.pinnedIds, lang) : null;
  const comparisonIntent = intentSequenceRef.current;
  const comparisonRequest = requestSequenceRef.current;
  const stillComparing = () => !navigationSuspendedRef.current &&
    comparisonIntent === intentSequenceRef.current && comparisonRequest === requestSequenceRef.current &&
    !recomposeTimerRef.current && !activeRequestRef.current && !pendingStopEditRef.current &&
    lastEntryRef.current?.safeResponse?.days === safeResponse?.days &&
    lastRequestedAnchorRef.current && anchorKey(lastRequestedAnchorRef.current) === displayedAnchorKeyRef.current &&
    startStillAhead(planHours, shownDate);
  const requestComparison = async ({ edit }: TimeChoice, signal: AbortSignal, waitingForEvents: (timing: ComparisonTiming | null) => void) => {
    const anchor = lastRequestedAnchorRef.current;
    if (!anchor || !stillComparing()) return null;
    const excluded = [...new Set([...comparisonLedger.excludedIds, edit.candidate_id])];
    const avoided = reusePlannedAt === displayedAnchorKeyRef.current ? [] :
      otherDaysHere(readLS<SavedEntry[]>(SAVED_KEY, []), { anchorKey: displayedAnchorKeyRef.current, dateIso: shownDate });
    const payload = buildAnywherePayload({
      ...anchor, dates: [shownDate], preferences: selected, preferencePriority, dayEdit: edit,
      dayRhythm: DAY_RHYTHMS.find(r => r.key === walkKey)?.key, dayWindow,
      excludedCandidateIds: excluded, pinnedCandidateIds: comparisonLedger.pinnedIds,
      visitedCandidateIds: plannedPlaceIds(avoided), foodNeeds: readFoodNeeds(),
      intentMode: choosesEnabled ? intentMode : null,
    });
    // Request a finished day, with its own share receipt. No deferred Live
    // route upgrade may silently change the proposal after it is reviewed.
    const { response, body: raw } = await fetchPlannerLifecycle(
      `/api/route-recommendations?lang=${lang}&include_day_snapshot=1&include_live_completion=1`, {
        payload, signal, onCancellationReady: cancel => signal.addEventListener("abort", cancel, { once: true }),
      });
    if (signal.aborted || !stillComparing()) return null;
    if (!response.ok) throw new Error("comparison_unavailable");
    // Finish this proposal's own event list and share receipt. A route
    // upgrade would replace the stops the traveller is trying to compare.
    const { body: initial, capability } = takeLiveCompletion(raw);
    let body = initial;
    if (initial?.live_events?.pending === true) {
      if (!capability) throw new Error("comparison_events_unavailable");
      waitingForEvents(pendingComparisonTiming(safeResponse, initial, edit, excluded, lang));
      const completion = await followLiveCompletion({
        capability, signal, allowUpgrade: () => false,
        onLiveEvents: (events, snapshot) => {
          body = { ...initial, live_events: events, day_snapshot: snapshot };
        },
      });
      if (signal.aborted || !stillComparing()) return null;
      if (completion.live !== "terminal" || body.live_events?.selected_date !== shownDate) {
        throw new Error("comparison_events_unavailable");
      }
    }
    const result = compareDay(safeResponse, body, edit, excluded, lang);
    return result ? { result, answer: { body, response: { status: response.status, ok: response.ok } } } : null;
  };
  const acceptComparison = ({ edit, label }: TimeChoice, answer: ReviewedEdit) => {
    const previous = lastEntryRef.current;
    const anchor = lastRequestedAnchorRef.current;
    if (!anchor || !isUndoableDay(previous) || !stillComparing() || commitments[edit.candidate_id]?.kind === "pin") return false;
    undoBaselineRef.current = { entry: previous, anchorKey: displayedAnchorKeyRef.current,
      share: matchingSharePublication() ?? undefined };
    applyStopEdit(edit, label, routeStops.map((s: any) => String(s.id ?? s.place_id ?? s.candidate_id)),
      { anchor, answer, date: shownDate });
    resultStatusRef.current?.focus({ preventScroll: true });
    return true;
  };

  const dayText = () => {
    const clock = (timedLine ?? currentLine()).clock;
    return dayAsText({
      lang, place: anchorIsPosition ? null : primaryLocality(classification?.placeLabel) || typedPlaceLabel || null, date: shownDate, stops: routeStops, skipped: street.skipped, mapsPlaceContext,
      // An event says its own hour, on the line under its name.
      timeOf: (stop) => (stop?.chosen_event && stop.time_window?.local_start && !isOpenHouse(stop) ? null : clock?.times[split.core.indexOf(stop)]),
      timingOf: (stop) => stop?.is_live_event === true ? eventTiming(stop, lang, new Date(), liveEvents?.selected_date) : "",
    });
  };
  // Read at render from the place's trusted calendar day, never the viewer's.
  const eveningIsTonight = timeAnchoring === "evening_plan" && routeEveningIsTonight(safeResponse, Date.now());
  const shownDay = typeof shownDate === "string" ? navigationDayPresentation(shownDate, lang) : null;
  const longerInterestOffer = interestFailure?.offer;
  const longerInterestMessage = longerInterestOffer && (() => {
    const { firstChoice, beforeKm, afterKm } = longerInterestOffer;
    const label = pickLabel(firstChoice, lang);
    const before = walkingDistanceLabel(beforeKm, lang);
    const after = walkingDistanceLabel(afterKm, lang);
    return t(`Förslaget saknar ditt förstaval ${label}. Gångsträckan ökar från ${before} till ${after}.`,
      `The suggested day misses your first choice ${label}. The walk goes from ${before} to ${after}.`);
  })();
  // "Let Parranda choose" travels with the picks and Adjust, wherever they are.
  const parrandaChoicePanel = hasAnchor && choosesEnabled ? (
    <ParrandaChoice
      t={t}
      active={choosing}
      view={answeredIntentMode === intentMode ? parrandaView : null}
      composing={phase === "loading" || (modeAwaiting && !restoredAt)}
      onChoose={chooseForMe}
      onTakeOver={takeOverChoice}
    />
  ) : null;
  const anchorCard = hasAnchor ? (
    <Fragment key="planner-controls">
      <AnchorCard
        t={t}
        lang={lang}
        anchorLabel={anchorLabel}
        dayOffset={dayOffset}
        publishedDateLabel={navigationDay?.label}
        activeDayOffset={navigationDay?.activeOffset}
        chosenDate={navigationDateIsoRef.current ?? freezeComposeDateIso({ dayOffset })}
        dayWindow={dayWindow}
        onSetHours={chooseHours}
        hoursStart={hoursStart}
        placeTime={planHours}
        moodLabel={moodLabel}
        walkLabel={walkLabel}
        adjustOpen={adjustOpen}
        setAdjustOpen={setAdjustOpen}
        preferences={ANYWHERE_PREFERENCES}
        selected={selected}
        preferencePriority={preferencePriority}
        onToggleMood={toggleMood}
        onClearPriority={clearPriority}
        interestChooserOpen={interestChooserOpen}
        setInterestChooserOpen={setInterestChooserOpen}
        onApplyInterests={canUpdateSaved ? applyInterests : undefined}
        parrandaChoosing={choosing}
        takeOverFocus={takeOverFocus}
        notice={noDay ? {
          // The page's result region announces this one; the card only shows it.
          message: noDayText,
          action: noDay.action,
          onRetry: () => retryPlan({ sameDate: true }),
          restartHref: `/?lang=${lang}`,
        } : interestFailure && phase === "done" ? {
          message: longerInterestMessage || [
            t("Vi kunde inte bekräfta en gångbar dag med de här intressena.", "We couldn’t confirm a walkable day with these interests."),
            retainedInterestDay && t("Din tidigare dag visas fortfarande.", "Your previous day is still shown."),
            selected.includes("live_music") && hasSelectedDayMusic(interestFailure.liveEvents) &&
              t("Livemusik finns i Live.", "Live music is listed in Live."),
          ].filter(Boolean).join(" "),
          action: longerInterestOffer ? null : "edit_interests",
          attemptedLabels: retainedInterestDay && !longerInterestOffer ? selected.map(key => pickLabel(key, lang)).join(" · ") : undefined,
          onUndo: retainedInterestDay && dayChange ? undoDayChange : undefined,
          onUseSuggestion: longerInterestOffer?.accept,
          announce: true,
        } : undefined}
        onSetDay={chooseDay}
        rhythms={DAY_RHYTHMS}
        walkKey={walkKey}
        onSetRhythm={chooseRhythm}
        onChangePlace={cancelActivePlannerForNavigation}
        rebuild={adjustRebuild}
        pendingRecompose={pendingRecompose}
        compact={dayWithRoute || searchHeading || placeChoiceFirst}
        dayWhen={placeChoiceFirst ? navigationDay?.label ?? (dayOffset === 0 ? t("Idag", "Today") : t("Imorgon", "Tomorrow")) : null}
        // Which day is said once, in the header's facts (Linje 2).
        summary={dayWithRoute && shownPickCoverage.length > 0 ? (
          <PickSummary t={t} lang={lang} pickCoverage={shownPickCoverage}
            rhythmLabel={t(`Dagens rytm: ${walkLabel}`, `Day rhythm: ${walkLabel}`)} />
        ) : null}
      />
      {parrandaChoicePanel}
    </Fragment>
  ) : null;

  // WHAT THE READER CHANGED, said where it happened: beside the line, between
  // the map and the first station, as one quiet group of rows (the line runs
  // on past them). Each row keeps its own status region; none is a card. The
  // last change and its Undo come first, then the standing choices and the
  // way to drop them, then what a choice could not do. With no route on
  // screen the same rows stand in the page.
  const receiptShown = Boolean(dayChange && (phase === "done" || (phase === "error" && canUndoFailedEdit)) &&
    (!dayIsStale || canUndoFailedEdit) && (dayChangeLine.length > 0 || keptNames.length > 0 || stopEditFeedback || stopEditError));
  // A live choice belongs to its occurrence's date: one held for another
  // day is kept (Start over still drops it) but is not this day's choice.
  const liveCommitments = Object.entries(commitments).filter(([id]) => isLiveOccurrenceId(id) &&
    (typeof shownDate !== "string" || id.slice(5, 15) === shownDate));
  const keptTotal = pinnedCount + liveCommitments.filter(([, entry]) => entry.kind === "pin").length;
  const removedTotal = excludedCount + liveCommitments.filter(([, entry]) => entry.kind !== "pin").length;
  const ledgerParts = [
    keptTotal > 0 && t(`${keptTotal} ${keptTotal === 1 ? "behållen" : "behållna"}`, `${keptTotal} kept`),
    removedTotal > 0 && t(`${removedTotal} ${removedTotal === 1 ? "bortvald" : "bortvalda"}`, `${removedTotal} removed`),
  ].filter(Boolean) as string[];
  const hasLedgerChoices = ledgerParts.length > 0 || liveChoiceCount > 0;
  const tripEntry = lastEntryRef.current;
  const tripAnchorKey = tripEntry ? savedEntryAnchorKey(tripEntry) : null;
  const tripDays = publicReference || !canUpdateSaved ? [] : otherDaysHere(savedDays, { anchorKey: tripAnchorKey, dateIso: tripEntry?.dateIso });
  const restoredPast = Boolean(restoredAt && trip.isPast(tripEntry?.dateIso ?? ""));
  const inTrip = trip.trip && trip.has(tripEntry?.dateIso ?? shownDate) ? trip.trip : null;
  // Between the trip's own days the board says what they share.
  const tripNote = tripDays.length > 0 && !(inTrip && tripDays.every((day) => inTrip.days.some((slot) => slot.entryId === day.id))) && (
    <TripNote t={t} lang={lang} days={tripDays} avoided={tripEntry?.inputs?.avoidedDates ?? []} allowed={reusePlannedAt === tripAnchorKey} stops={routeStops}
      keptIds={[...appliedPins.map((pin) => pin.id), ...(dayEdit?.retained_candidate_ids ?? [])]}
      pending={stopEditPending || staleNotice === "updating"} onReuse={(allow) => {
        const next = allow ? tripAnchorKey : null;
        if (next !== reusePlannedAt) { setReusePlannedAt(next); return; }
        // Straight to a rebuild, so the day it replaces is remembered here.
        undoBaselineRef.current = isUndoableDay(lastEntryRef.current)
          ? { entry: lastEntryRef.current!, anchorKey: displayedAnchorKeyRef.current } : null;
        resolveAndRun().catch(() => {});
      }} />
  );
  const tripDates = inTrip?.days.map((day) => day.dateIso) ?? [];
  const tripName = (dateIso: string) => tripDayName(dateIso, tripDates, lang);
  // What the city's own calendars have for these days. Without an answer, or
  // with an empty one, Live is what the day itself brought.
  const whatsOnClock = () => {
    const now = street.placeNow();
    return { now, todayIso: now?.date ?? freezeComposeDateIso() };
  };
  // Today at the place or on the device, whichever came last to its midnight:
  // a day still going on in one of them is asked for. An open guide keeps the
  // date it was opened on, so midnight does not close it.
  const whatsOnToday = (liveSheetOpen && whatsOnOpen) || [whatsOnClock().todayIso, freezeComposeDateIso()].sort()[0];
  const whatsOnDay = typeof displayedDate === "string" ? displayedDate : null;
  // A saved day around the reader's position does not carry the right to ask from there again.
  const { answer: whatsOn, searching: whatsOnSearching, queued: whatsOnQueued } = useWhatsOn(nearLive && !(anchorIsPosition && !nearMeCoords)
    ? whatsOnAsk({ response: safeResponse, dayIso: whatsOnDay, tripDates, todayIso: whatsOnToday }) : null);
  const whatsOnWords = whatsOn && whatsOnDay ? {
    t, lang, answer: whatsOn, searching: whatsOnSearching, dayIso: whatsOnDay, clock: whatsOnClock,
    where: anchorIsPosition ? t("nära dig", "near you") : t(`i ${anchorLabel}`, `in ${anchorLabel}`),
    // An event with an hour and a place can stand in the day on screen.
    planning: dayWithRoute && livePlanningAvailable && whatsOnDay === lastComposeDateIsoRef.current ? {
      isInDay: (event: WhatsOnEvent) => chosenInDay.some((stop: any) => stop.live_occurrence_id === planChoiceId(event, whatsOnDay)),
      canJoin: (event: WhatsOnEvent) => canJoinDay(event, { dayIso: whatsOnDay, clock: clockOn(whatsOnDay, whatsOnClock().now), stops: routeStops }),
      full: chosenInDay.length >= MAX_IN_DAY,
      onToggle: planWithWhatsOn,
    } : null,
  } : null;
  // The guide leaves with its answer: an open modal always has something in it.
  useEffect(() => { if (whatsOnOpen && !whatsOnWords) setLiveSheetOpen(false); }, [whatsOnOpen, !whatsOnWords]);
  const plannableLive = livePlanningAvailable && [...pulseBuckets.tonight, ...pulseBrowseBuckets(cardLiveEvents, wovenEventIds(routeStops)).tonight]
    .some((event) => selectableLiveOccurrenceId(event, lastComposeDateIsoRef.current));
  const showExplore = pulseBuckets.tonight.length > 0 || pulseBuckets.thisWeek.length > 0 || aroundPlaceScopeAvailable;
  // The trip's other days that are built and still to come: where a place can go.
  const moveDays = inTrip && !dayIsStale && !restoredPast ? inTrip.days
    .filter((day) => day.entryId && day.dateIso !== tripEntry?.dateIso && !trip.isPast(day.dateIso))
    .map((day) => ({ dateIso: day.dateIso, label: tripName(day.dateIso) })) : [];
  const nextTripDay = inTrip?.days.find((day) => day.entryId && day.dateIso > (tripEntry?.dateIso ?? "")) ?? null;
  const onDay = (dateIso: string) => t(`på ${tripName(dateIso)}`, `on ${tripName(dateIso)}`);
  // The other day is off screen: what gave way there is said here.
  const moveLeft = tripMove?.left?.length ? ` ${listed(tripMove.left, t("och", "and"))} ${t(`är inte längre med ${onDay(tripMove.to)}.`, `${tripMove.left.length > 1 ? "are" : "is"} no longer ${onDay(tripMove.to)}.`)}` : "";
  const moveNote = !tripMove ? null
    : tripMove.state === "building" ? t(`Bygger om ${tripName(tripMove.to)} med ${tripMove.name} …`, `Rebuilding ${tripName(tripMove.to)} with ${tripMove.name} …`)
    : tripMove.state === "moved" ? `${t(`${tripMove.name} är nu ${onDay(tripMove.to)}.`, `${tripMove.name} is now ${onDay(tripMove.to)}.`)}${moveLeft}`
    : tripMove.state === "both" ? `${t(`${tripMove.name} är med på båda dagarna. Den här dagen kunde inte ändras.`, `${tripMove.name} is on both days. This day couldn't be changed.`)}${moveLeft}`
    : tripMove.state === "refused" ? `${tripMove.reason ? unkeptReasonSentence({ label: tripMove.name, reason: tripMove.reason }, t, onDay(tripMove.to))
        : t(`${tripMove.name} kunde inte flyttas till ${tripName(tripMove.to)}.`, `${tripMove.name} couldn't be moved to ${tripName(tripMove.to)}.`)} ${t("Dagarna är som de var.", "Both days are as they were.")}` : null;
  // What the day's tables leave unsaid about the reader's food needs.
  const foodNote = foodNeedNote(primaryRoute?.main_stops, safeResponse?.agnostic_route_output_experiment?.food_needs, lang);
  const endNotes = dayEndNotes(routeStops, planHours, lang);
  // One account of one move, beside its Undo; what else this day lost keeps its own line.
  const moveInReceipt = Boolean(tripMove?.state === "moved" && receiptShown && dayChange && !stopEditError && !stopEditFeedback?.lost.length && !stopEditFeedback?.reordered);
  const dayNotes = (foodNote || moveNote || endNotes.length > 0 || receiptShown || (stopEditError && !dayChange) || hasLedgerChoices || unkept.count > 0 || choicesNotCarried) ? (
    <>
      {endNotes.map((note) => <p key={note} data-end-note="" role="status" className="py-2 text-pretty text-13 leading-snug text-parranda-ink">{note}</p>)}
      {foodNote && <p data-food-note="" role="status" className="py-2 text-pretty text-13 leading-snug text-parranda-ink">{foodNote}</p>}
      {moveNote && !moveInReceipt && <p data-trip-move="" role="status" className="flex items-center gap-2 py-2 text-pretty text-13 leading-snug text-parranda-ink">
        {tripMove?.state === "building" && <RingMark className="h-3.5 w-3.5 shrink-0" />}{moveNote}
      </p>}
      {receiptShown && dayChange && (
        <div role="status" className="flex items-start gap-2">
          <p className="min-w-0 flex-1 break-words py-3 text-13 leading-snug text-parranda-ink-soft">
            {moveInReceipt ? <span data-trip-move="" className="text-parranda-ink">{moveNote}</span> : stopEditError ? stopEditErrorMessage : stopEditFeedback ? stopEditFeedbackMessage : <>
              {/* A kept stop is named first and on its own: a Keep is never
                  read as, or hidden behind, whatever else changed. */}
              {keptNames.length > 0 && <>
                <span className="font-bold text-parranda-ink">{t("Behålls", "Kept")}:{" "}</span>
                {keptNames.join(", ")}
                {dayChangeLine.length > 0 && " · "}
              </>}
              {dayChangeLine.length > 0 && <>
                <span className="font-bold text-parranda-ink">
                  {dayChange.summary.trigger === "recheck" ? t("Letade efter fler platser", "Looked for more places") : t("Ändrat", "Changed")}:{" "}
                </span>
                {dayChangeLine.join(" · ")}
              </>}
            </>}
          </p>
          <button
            type="button"
            onClick={undoDayChange}
            aria-label={t("Ångra ändringen", "Undo this change")}
            className={buttonClass("quiet", "min-h-11 shrink-0 gap-1.5 px-2 text-13")}
          >
            <UndoIcon className="h-3.5 w-3.5" />
            {t("Ångra", "Undo")}
          </button>
        </div>
      )}
      {stopEditError && !dayChange && <p className="py-2 text-13 leading-snug text-parranda-ink-soft" role="status">{stopEditErrorMessage}</p>}
      {stopEditError === "live_not_preserved" && <button type="button" onClick={() => retryPlan({ sameDate: true })}
        className={buttonClass("quiet", "-ml-2 min-h-11 self-start px-2 text-13 underline underline-offset-2")}>
        {t("Försök planera med evenemanget igen", "Try planning with this event again")}
      </button>}
      {/* The standing choices, stated where they can always be seen —
          including when dismissing left no day at all, which is exactly when
          a way back matters most. */}
      {hasLedgerChoices && (
        <p className="type-data flex flex-wrap items-center gap-x-3 text-13 text-parranda-ink-meta" role="status">
          <span>{ledgerParts.length > 0
            ? <>{t("Dina val", "Your choices")}: {ledgerParts.join(" · ")}</>
            : t("Live-val för andra datum", "Live choices for other dates")}</span>
          <button
            type="button"
            onClick={clearCommitments}
            aria-label={t("Börja om utan mina val", "Start over without my choices")}
            className={buttonClass("quiet", "-ml-2 min-h-11 px-2 text-13")}
          >
            {t("Börja om", "Start over")}
          </button>
        </p>
      )}
      {/* A pin is a request, not a promise. When the day that came back does
          not contain a kept place, say so plainly and name it. */}
      {unkept.count > 0 && (
        <div className="my-1 flex flex-col gap-2 rounded-parranda-btn bg-parranda-glow/8 px-3 py-2 text-13 leading-relaxed text-parranda-ink-soft" role="status">
          {unkept.reasons.map((entry: { id: string; label: string; reason: string | null }) => (
            <p key={entry.id}>{isLiveOccurrenceId(entry.id) ? t(`${entry.label || "Det valda tillfället"} kunde inte bekräftas som stopp i den här dagen. Ditt val finns kvar.`, `${entry.label || "The chosen occurrence"} could not be confirmed as a stop in this day. Your choice is retained.`) : unkeptReasonSentence(entry, t)}</p>
          ))}
        </div>
      )}
      {choicesNotCarried && (
        <p className="py-2 text-13 leading-snug text-parranda-ink-soft" role="status">
          {t(
            "Dina tidigare fästa och bortvalda stopp kunde inte föras över till den här dagen.",
            "Your previous kept and dismissed stops could not be carried over to this day.",
          )}
        </p>
      )}
    </>
  ) : null;

  if (searchPending && !arrivalRead) return <>{searchPending}</>;
  const progress = dayIsComing && (
    <p className="flex items-start gap-2 text-15 text-parranda-ink-muted" aria-live="polite">
      <RingMark className="mt-[3px] h-3.5 w-3.5" />
      {/* One line: a long place name must not wrap and then unwrap
          when the next stage arrives. */}
      <span className={supplyPending ? "min-w-0 truncate" : undefined}>
        {supplyPending && supplySentence}
        {!supplyPending && loadingStage === 0 && (anchorIsPosition
          ? t("Letar platser nära dig …", "Finding places near you …")
          : t("Hittar platsen …", "Finding the place …"))}
        {!supplyPending && loadingStage === 1 && t("Letar efter platser …", "Looking for places …")}
        {!supplyPending && loadingStage === 2 &&
          t(
            "Bygger din dag — det kan ta en liten stund …",
            "Building your day — this may take a little while …",
          )}
      </span>
      {longWaitNote && <span className="sr-only"> {longWaitNote}</span>}
    </p>
  );

  return (
    <div
      className={
        splitLayout
          ? "grid w-full grid-cols-[minmax(0,38rem)_minmax(0,1fr)] grid-rows-[auto_1fr] xl:grid-cols-[minmax(0,40rem)_minmax(0,1fr)]"
          : "mx-auto flex w-full max-w-2xl flex-col gap-6 lg:pb-16 lg:pt-3"
      }
    >
      <div className={splitLayout ? "col-start-1 row-start-1 px-8 pt-3 xl:px-10" : ""}>
        <AppBar
          lang={lang}
          homeLabel={t("Parranda — till startsidan", "Parranda — home")}
          languageLabel={t("Språk", "Language")}
          onNavigate={leavePlanner}
          languageHref={languageHref}
        />
        {exactLanguageUnavailable && navigationWriteFailure === lastEntryRef.current && <p role="status" className="mt-2 text-13 leading-relaxed text-parranda-ink-meta">
          {t("Språkbyte är inte tillgängligt eftersom webbläsaren inte kunde behålla exakt den här dagen. Dagen finns kvar på skärmen.",
            "Language switching is unavailable because this browser could not keep this exact day. Your day remains on screen.")}
        </p>}
      </div>

      <main className={"flex min-w-0 flex-col " + (searchHeading ? "gap-5" : "gap-8 sm:gap-10") + (splitLayout ? " col-start-1 row-start-2 px-8 pb-16 pt-6 xl:px-10" : "")}>
      {/* The day leads, compact: "A day in Lyon" with Change, which day and
          the picks with Adjust, on a phone the map's short overview, the
          facts — then the route's stops. While a day composes, its heading's
          shape stands first too. */}
      {trip.trip && (
        <TripBoard
          t={t}
          lang={lang}
          trip={trip.trip}
          entries={trip.entries}
          others={trip.others}
          currentDate={phase === "loading" && !dayIsStale ? lastComposeDateIsoRef.current : tripEntry?.dateIso ?? null}
          building={phase === "loading" && !dayIsStale && trip.has(lastComposeDateIsoRef.current) ? lastComposeDateIsoRef.current : trip.building}
          running={trip.running}
          problem={trip.problem}
          offer={phase === "done" && !dayIsStale && canUpdateSaved ? trip.offerFor(tripEntry) : null}
          onOpen={openTripDay}
          onRetry={trip.retry}
          isPast={trip.isPast}
          onRemove={(id) => {
            const own = trip.makeRoom(id, isUndoableDay(lastEntryRef.current) ? lastEntryRef.current : null);
            if (own) { restoreEntry(own); writeLS(LAST_KEY, own); }
          }}
          onApply={(dates) => { if (lastEntryRef.current) trip.applyToOthers(lastEntryRef.current, dates); }}
        />
      )}
      <div ref={dayTopRef} className={searchHeading ? "-mb-5 scroll-mt-4" : "-mb-8 scroll-mt-4 sm:-mb-10"} />
      {dayWithRoute && (
        <DayHeader
          t={t}
          lang={lang}
          staleNotice={staleNotice}
          navigationInterrupted={navigationInterrupted}
          retryPlan={retryPlan}
          mode={mode}
          placeLabel={mode === "near_me" ? null : classification?.placeLabel}
          anchorLabel={anchorLabel}
          tripDay={inTrip ? tripName(tripEntry?.dateIso ?? shownDate) : null}
          primaryRoute={primaryRoute}
          finish={finish}
          timing={timing && <DayTiming key={JSON.stringify([shownDate, timing])} t={t} timing={timing}
            suggestion={suggestion} apply={() => {
              if (!suggestion || !shownDate || pendingStopEditRef.current || activeRequestRef.current) return;
              if (suggestion.kind === "wait") {
                if (!startStillAhead({ ...planHours, plan_start: suggestion.start }, shownDate)) return editHours();
                chooseHours({ start: suggestion.start, end: dayWindow?.end ?? null });
              }
              else removeStop(suggestion.id, suggestion.name);
            }}
            editHours={canEditHours ? editHours : undefined} />}
          timeComparison={comparison && <TimeComparison
            key={JSON.stringify([comparisonIntent, comparisonRequest, lang, shownDate, dayWindow, feedbackEntry?.savedAt,
              commitments, comparison.walk, comparison.options])}
            t={t} lang={lang} start={planHours.plan_start} end={planHours.plan_end} {...comparison}
            editHours={editHours} request={requestComparison} accept={acceptComparison} />}
          earlier={startOption && { ...startOption, apply: () => chooseHours({ start: startOption.start, end: planHours.plan_end }) }}
          walkingOriginal={street.skipped.size === 0 && !street.timesFrom}
          date={shownDate}
          eveningIsTonight={eveningIsTonight}
          holiday={holidayName(shownDate, liveEvents, lang, safeResponse?.agnostic_route_output_experiment?.intake?.resolved?.country_code)}
          weatherSummary={safeResponse?.days?.[0]?.weather_summary ?? null}
          titleAction={<ChangePlaceLink t={t} lang={lang} onChangePlace={cancelActivePlannerForNavigation} />}
          controls={anchorCard}
          overview={mapOverview}
          picksInControls={shownPickCoverage.length > 0}
          relativeDay={shownDay ? shownDay.activeOffset : null}
          onPlanTomorrow={() => { chooseDay(1); }}
          rhythmKey={shownPickCoverage.length > 0 ? (shownInterestInputs?.walkKey ?? walkKey) : null}
          coreCount={routeStops.length - liveStopCount}
          wovenCount={liveStopCount}
          pickCoverage={shownPickCoverage}
          priorityShortfall={priorityShortfall}
          dayLimitationNote={dayLimitationNote}
          sourceShortfall={sourceShortfall}
          onLookForMorePlaces={lookForMorePlaces}
          rechecking={recheckPending && staleNotice === "updating"}
          restoredAt={restoredAt}
          canUpdateSaved={canUpdateSaved}
          rebuildSavedLabel={rebuildSavedLabel}
          resolveAndRun={() => retryPlan({ sameDate: true })}
        />
      )}
      {dayIsComing && (searchHeading ? (
        <SearchHeading lang={lang} place={anchorLabel} hours={dayWindow} date={navigationDateIsoRef.current ?? freezeComposeDateIso({ dayOffset })}
          progress={<>{anchorIsPosition ? <div className="flex items-start justify-between gap-2">
            {progress}<SearchElapsed />
          </div> : progress}{longWaitNote && <p aria-hidden="true" className="text-13 text-parranda-ink-meta">{longWaitNote}</p>}</>}
          change={<ChangePlaceLink t={t} lang={lang} onChangePlace={cancelActivePlannerForNavigation} />} />
      ) : <DayPlaceholder part="heading" note={longWaitNote} status={progress} />)}
      {!dayWithRoute && !placeChoiceFirst && anchorCard}

      {/* One permanently mounted result region: ready or final unavailable.
          Cleared while composing; PlaceChoices carries its own status. */}
      <p ref={resultStatusRef} tabIndex={-1} role="status" className="sr-only">
        {noDay ? noDayText : !interestFailure && (livePlanPending ? t("Planerar dagen med det valda evenemanget.", "Planning the day with the chosen event.") : phase === "done" && dayWithRoute && staleNotice !== "updating"
          ? t(
              `${inTrip ? capital(tripName(tripEntry?.dateIso ?? shownDate)) : routeIsEvening(primaryRoute) ? "En kväll" : "En dag"} ${anchorIsPosition ? "nära dig" : `i ${anchorLabel}`} är klar: ${routeStops.length} stopp.`,
              `${inTrip ? capital(tripName(tripEntry?.dateIso ?? shownDate)) : routeIsEvening(primaryRoute) ? "An evening" : "A day"} ${anchorIsPosition ? "near you" : `in ${anchorLabel}`} is ready: ${routeStops.length} ${routeStops.length === 1 ? "stop" : "stops"}.`,
            )
          : unavailableMessage)}
      </p>
      {hasAnchor && !dayWithRoute && !searchHeading && !placeChoiceFirst && <h1 className="sr-only">{anchorIsPosition
        ? t("Din dag nära dig", "Your day near you")
        : !anchorLabel || (placeRef && intakeStatus !== "resolved")
          ? t("Din dag", "Your day")
          : t(`Din dag i ${anchorLabel}`, `Your day in ${anchorLabel}`)}</h1>}

      {/* Static hydration and unavailable snapshots must not become another
          place-entry step. Root is the only place picker. */}
      {!hasAnchor && (
        // One status region from the static HTML on, so the arrival's verdict
        // is announced as a change. The static page cannot see its own link:
        // telling a reader with a place link to choose a place on the home
        // page sent them away while their day was about to be built. Until
        // the link is read, only "preparing" is true; the app bar links home.
        <div className="flex flex-col items-start gap-3 pt-8" role="status">
          {!arrivalRead ? (
            <>
              <p>{t("Förbereder din dag …", "Preparing your day …")}</p>
              <PlannerReload lang={lang} />
            </>
          ) : (
            <>
              <p>{publicReadState === "unreachable"
                ? t("Den delade dagen kunde inte läsas just nu. Kontrollera anslutningen och försök igen.", "The shared day couldn't be read right now. Check your connection and try again.")
                : publicReadState === "unavailable"
                ? t("Den delade dagen är inte tillgänglig. Länken kan vara ogiltig eller ha gått ut. Ingen ny dag byggs automatiskt.", "This shared day is unavailable. The link may be invalid or expired. No new day is built automatically.")
                : publicReadState === "loading"
                ? t("Läser den delade dagen …", "Reading the shared day …")
                : navigationRestoreUnavailable
                ? t("Den här sparade sidvyn kunde inte återställas. Ingen ny dag byggs automatiskt. Välj en startpunkt om du vill planera igen.", "This saved page view could not be restored. No new day is built automatically. Choose a starting point to plan again.")
                : invalidPlaceLink
                ? t("Länken innehåller ett ogiltigt platsval. Välj en plats på startsidan.", "This link has an invalid place selection. Choose a place on the home page.")
                : invalidDayEditLink
                ? t("Länkens stoppändring är ogiltig. Välj en plats på startsidan — ingen oförändrad heldag skapas automatiskt.", "This link has an invalid stop edit. Choose a place on the home page — no unedited day is generated automatically.")
                : conflictingPlaceLink
                ? t("Länken har motstridiga platsankare. Välj en plats på startsidan — ingen annan plats väljs automatiskt.", "This link has conflicting place anchors. Choose a place on the home page — no other place is selected automatically.")
                : t("Ingen sparad dag finns här. Välj en plats på startsidan.", "No saved day is available here. Choose a place on the home page.")}</p>
              {publicReadState === "unreachable" && publicReference && (
                <button type="button" onClick={() => readSharedDay(publicReference)} className={buttonClass("primary", "min-h-11 px-4 text-13")}>
                  {t("Försök igen", "Try again")}
                </button>
              )}
              <a href={`/?lang=${lang}`} onClick={() => leavePlanner("home")} className={buttonClass("secondary", "min-h-11 px-4 text-13")}>
                {t("Till startsidan", "Go to home")}
              </a>
            </>
          )}
        </div>
      )}

      {/* A near-me page whose position did not survive (reload, an old tab, a
          rebuild of a restored day): say so, and let the same explicit tap
          share it again rather than asking in the background. */}
      {mode === "near_me" && ((phase === "idle" && !classification) || positionNeeded) && (
        <div className={`flex flex-col items-start gap-3 ${noticeCard}`}>
          <p>
            {t(
              "Din position följer inte med när sidan laddas om. Dela den igen så byggs dagen runt den.",
              "Your position isn't kept when the page reloads. Share it again and the day is built around it.",
            )}
          </p>
          <button
            type="button"
            {...busyButton(relocating, useLocationAgain)}
            className={buttonClass("primary", "min-h-11 px-4 text-13")}
          >
            <LocationIcon className="h-4 w-4" />
            {relocating ? t("Hämtar position …", "Getting location …") : t("Använd min position", "Use my location")}
          </button>
          {relocateDenied && (
            <p className="text-13 text-parranda-ink-muted" aria-live="polite">
              {t("Positionen blockerades — byt till en stad eller plats i stället.", "Location was blocked — choose a city or place instead.")}
            </p>
          )}
        </div>
      )}

      {!dayWithRoute && dayNotes}

      {dayIsComing && <DayPlaceholder part="body" inlineMap={!splitLayout} compact={searchHeading} />}

      {phase === "error" && staleNotice !== "update_failed" && (
        <div className={`flex flex-col items-start gap-3 ${noticeCard}`} role="alert">
          <p>{navigationInterrupted
            ? t("Planeringen pausades när du lämnade sidan. Dina val finns kvar.", "Planning paused when you left. Your choices are still here.")
            : t("Parranda kunde inte bygga din dag just nu.", "Parranda couldn't build your day right now.")}</p>
          <button type="button" onClick={() => retryPlan()} className={buttonClass("primary", "min-h-11 px-4 text-13")}>
            {navigationInterrupted ? t("Fortsätt planera", "Continue planning") : t("Försök bygga dagen igen", "Try building the day again")}
          </button>
        </div>
      )}

      {(phase === "done" || (phase === "error" && dayIsStale)) && serviceRefusal && (
        <ServiceRefusalNotice refusal={serviceRefusal} className={noticeCard} t={t} onRetry={() => retryPlan({ sameDate: true })} />
      )}

      {phase === "done" && !noDay && (classification?.status === "unavailable" || terminalSourceIssue) &&
        (!interestFailure || terminalSourceIssue) && (
        !upgradePending &&
        <div className={`flex flex-col items-start gap-3 ${noticeCard}`}>
          {placeChoiceFirst && <h1 className="type-title text-[1.625rem] text-parranda-ink wrap-anywhere">
            {wideArea ? wideArea.label : placeRef || !anchorLabel ? t("Välj plats", "Choose a place") : anchorLabel}
          </h1>}
          {/* A typed place Parranda could not pin down: nothing to compose
              around, so say that and how to fix it. A resolved place without
              a day is the anchor card's one no-day notice instead. The label
              follows the pill rule: primary locality, not the resolver's full
              admin chain. */}
          {/* Plain visible copy is announced by the permanent result region;
              PlaceChoices instead owns its interactive status. */}
          <div className="w-full text-15 text-parranda-ink">
            {unavailableHasChoices && wideArea ? (
              <AreaTowns area={wideArea.label} towns={wideArea.towns} pending={false} t={t}
                onChoose={(town) => choosePlace(town, town.query ?? town.label)} />
            ) : unavailableHasChoices ? (
              <PlaceChoices intake={safeResponse?.agnostic_route_output_experiment?.intake}
                pending={false} locationPending={narrowingPlace} locationFailed={narrowingFailed} t={t}
                onNarrow={placeRef ? undefined : () => { narrowPlaceSearch().catch(() => {}); }}
                // Without a durable ref, the offered receipt is bound to
                // the original query; selectionLabel carries its identity.
                onChoose={(choice) => choosePlace(choice, placeRef && validPlaceRef(choice.place_ref) ? choice.label : place.trim())} />
            ) : unavailableMessage}
          </div>
          {restoredAt && !canUpdateSaved && (
            <p>{t("Den sparade dagen kan inte uppdateras säkert. ", "We cannot safely update this saved day. ")}
              <a href={`/?lang=${lang}`} className={`${inlineLinkTarget} font-semibold underline underline-offset-2`}>
                {t("Välj startpunkt och datum", "Choose a starting point and date")}
              </a>
            </p>
          )}
          {anchorUnresolved && (
            <div className="flex flex-wrap gap-2">
              {/* The same question again, beside the way out: the lookup did
                  not answer this time. */}
              {lookupFailed && unavailableMessage && (
                <button type="button" onClick={() => retryPlan({ sameDate: true })} className={buttonClass("primary", "min-h-11 px-4 text-13")}>
                  {t("Försök igen", "Try again")}
                </button>
              )}
              <a
                href={`/?lang=${lang}`}
                onClick={(event) => {
                  if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
                    cancelActivePlannerForNavigation();
                  }
                }}
                className={buttonClass("secondary", "min-h-11 px-4 text-13")}
              >
                {t("Välj en annan plats", "Choose another place")}
              </a>
            </div>
          )}
          {/* Below the way out: rows that arrive a moment later must not move
              a control the reader is already reaching for. Each receipt is
              bound to its own suggestion's query. */}
          {nearMatches.length > 0 && notFoundPlace && (
            <PlaceChoices suggested intake={{ candidates: nearMatches }} t={t}
              pending={false} locationPending={false} locationFailed={false}
              onChoose={(choice) => choosePlace(choice, choice.query ?? choice.label)} />
          )}
        </div>
      )}
      {placeChoiceFirst && anchorCard}

      {classification?.status === "edited_empty" && phase === "done" && (
        <section className={noticeCard} role="status">
          <h2 className="font-bold text-parranda-ink">{t("Dagen är tom", "Your day is empty")}</h2>
          <p className="mt-1 text-15 text-parranda-ink-muted">{t("Du har tagit bort alla stopp.", "You removed every stop.")}</p>
          {restoredAt && <p className="text-13 text-parranda-ink-meta">
            {t("Sparad dag", "Saved day")} · {navigationDay?.label}
            {canUpdateSaved && <button type="button" onClick={() => resolveAndRun()} className={buttonClass("secondary", "min-h-11 px-3 text-13")}>
              {rebuildSavedLabel}
            </button>}
          </p>}
          {canShare && <button type="button" onClick={shareDay} className={buttonClass("secondary", "min-h-11 px-3 text-13")}>
            {shareCopied ? t("Kopierad", "Copied") : t("Dela dagen", "Share this day")}
          </button>}
          {(sharePending || sharingAnswer) && <p className="mt-2 text-13 leading-relaxed text-parranda-ink-meta" role="status">{sharePending ? sharingPendingNote : sharingAnswer}</p>}
          <button type="button" onClick={clearCommitments} className={buttonClass("secondary", "mt-3 min-h-11 px-4 text-13")}>
            {t("Börja om", "Start over")}
          </button>
        </section>
      )}

      {/* Without a composed day, this card carries provenance only. Save/share
          remain route actions: offering them here would call an unsequenced
          candidate surface a day. */}
      {/* With the one no-day notice up, it is the only state and the only
          next step: no second headline, no second rebuild action. */}
      {showStructure && structure && !(showDay && routeStops.length > 0) && !noDay &&
        (structure.provenance === "agnostic_anchor" || restoredAt) && (
        <section className="rounded-parranda bg-parranda-glow/8 p-4">
          <div className="min-w-0 flex-1">
            {structure.provenance === "agnostic_anchor" && (
              <p className="text-15 font-bold text-parranda-clay">
                {t(
                  "Hittade platser — ingen rutt ännu",
                  "Places found — no route yet",
                )}
              </p>
            )}
            {restoredAt && (
              <p className="mt-1 text-13 text-parranda-ink-meta">
                {t("Sparad dag", "Saved day")} · {new Date(restoredAt).toLocaleDateString(lang === "en" ? "en-GB" : "sv-SE", { day: "numeric", month: "short", year: "numeric" })} —{" "}
                {canUpdateSaved ? (
                  <button type="button" onClick={() => retryPlan({ sameDate: true })} className={`${inlineLinkTarget} font-semibold underline underline-offset-2 hover:text-parranda-clay`}>
                    {rebuildSavedLabel}
                  </button>
                ) : (
                  <span>{t("Den sparade dagen kan inte uppdateras säkert. ", "We cannot safely update this saved day. ")}
                    <a href={`/?lang=${lang}`} className={`${inlineLinkTarget} font-semibold underline underline-offset-2`}>
                      {t("Välj startpunkt och datum", "Choose a starting point and date")}
                    </a>
                  </span>
                )}
              </p>
            )}
          </div>
        </section>
      )}

      {phase === "done" && upgradePending && !structure && (
        <p className={noticeCard} aria-live="polite">
          {t(
            "Letar efter fler platser …",
            "Looking for more places …",
          )}
        </p>
      )}

      {dayWithRoute && (
        <StopLine
          t={t}
          lang={lang}
          stale={staleNotice === "updating"}
          newStopIdentities={newStopIdentities}
          routeLineIsSketch={routeLineIsSketch}
          dayContextNote={dayContextNote}
          dayDate={typeof shownDate === "string" ? shownDate : null}
          placeNow={placeNowWhenBuilt}
          planHours={planHours}
          finishShown={Boolean(finish || timing)}
          street={street}
          assemblyNotes={dayAssemblyNotes(t, { sourceBackedDay, timeAnchoring, eveningIsTonight, eveningDate: shownDate, lang })}
          split={split}
          routeStops={routeStops}
          legForStop={legForStop}
          startLeg={startLeg}
          finishLeg={finishLeg}
          anchorIsPosition={anchorIsPosition}
          walkingDestination={routeDestination}
          continuationAllowed={!dayIsStale}
          mapsPlaceContext={mapsPlaceContext}
          expandedStopKey={expandedStopKey}
          setExpandedStopKey={setExpandedStopKey}
          expandedCandidateKey={expandedCandidateKey}
          setExpandedCandidateKey={setExpandedCandidateKey}
          commitments={commitments}
          confirmedLiveKeepIds={confirmedLiveKeepIds}
          selected={shownInterests}
          releaseCommitment={releaseCommitment}
          keepStop={keepStop}
          dismissStop={dismissStop}
          removeStop={removeStop}
          moveDays={moveDays}
          moveStop={(identity, name, dateIso) => { moveStop(identity, name, dateIso).catch(() => setTripMove(null)); }}
          editPending={stopEditPending || tripMove?.state === "building" || retainedInterestDay || staleNotice === "updating"}
          commit={commit}
          addPlace={canAddPlace && (
            <AddPlace
              t={t}
              lang={lang}
              from={anchorIsPosition ? t("din position", "your position") : placeName}
              busy={dayIsStale || pendingRecompose || stopEditPending || phase !== "done"}
              full={requestedPlaceRefs(Object.keys(commitments).filter(id => commitments[id].kind === "pin")).length >= MAX_REQUESTED_PLACES}
              isKept={id => commitments[id]?.kind === "pin"}
              isInDay={id => routeStops.some((stop: any) => stop?.id === id)}
              request={() => ({ ...anchorFields(lastRequestedAnchorRef.current ?? {}), day_rhythm: walkKey, preferences: selected })}
              onAdd={addPlace}
            />
          )}
          eveningEvent={eveningEvent}
          selectedDate={liveEvents?.selected_date}
          dayOffset={dayOffset}
          follow={positionSession}
          following={followScope === locationScope && followDayIsToday}
          canFollowToday={followDayIsToday}
          onToggleFollow={toggleFollow}
          routeContextSuggestions={routeContextSuggestions}
          detoursOpen={detoursOpen}
          setDetoursOpen={setDetoursOpen}
          continuesFromMap={Boolean(mapOverview)}
          notes={(dayNotes || tripNote) && <>{dayNotes}{tripNote}</>}
          detoursHost={detoursHost}
          aboutHost={aboutHost}
          actions={<>
            <DayActions
              copyText={<CopyDayText t={t} text={dayText} />}
              t={t}
              routeParts={routeParts}
              routeUrls={routeUrls}
              routeEndLabel={routeEndLabel}
              saveDay={saveDay}
              isSaved={isSaved}
              nextDayHref={isSaved && !inTrip ? nextDayHref(lastEntryRef.current, savedDays, lang) : null}
              nextTripDay={nextTripDay && { label: t(`Nästa dag: ${tripName(nextTripDay.dateIso)}`, `Next day: ${tripName(nextTripDay.dateIso)}`), open: () => openTripDay(nextTripDay.dateIso) }}
              canShare={canShare}
              shareDay={shareDay}
              shareCopied={shareCopied}
              routeOrigin={routeOrigin}
              routeDestination={routeDestination}
              anchorIsPosition={anchorIsPosition}
              publishedStart={publishedStart}
              publishedEnd={publishedEnd}
              stale={staleNotice === "updating"}
              sharingNote={sharingAnswer}
              sharePendingNote={sharePending ? sharingPendingNote : undefined}
              saveError={saveFailed ? t("Dagen kunde inte sparas på den här enheten. Frigör utrymme eller tillåt lagring och försök igen.", "Couldn't save this day on this device. Free up space or allow storage, then try again.") : undefined}
            />
            {street.today && <OnTheStreet t={t} lang={lang} start={anchorIsPosition ? routeAnchorCoords : null} />}
          </>}
        />
      )}


      {/* Without a primary route, the broader place structure remains useful —
          but it is explicitly candidates, never a second itinerary. */}
      {/* The no-day notice already says why there is no route, so the list
          adds only places — and, with none, nothing at all. "No places for"
          names only picks the loader did not find places for, and only when
          every place source answered: an absence read from partial evidence
          is not stated as a fact. */}
      {showStructure && structure && !hasPrimaryRoute && !(noDay && candidateMatchCount(day?.areas) === 0) && (
        <CandidateAreas
          t={t}
          lang={lang}
          structureOnly={classification?.status === "structure_only" && !noDay}
          areas={day?.areas ?? []}
          missingIntents={incompletePlaceSources ? []
            : evidencedMissingIntents(day?.missing_intents, safeResponse?.agnostic_route_output_experiment?.source_status)}
          mapsPlaceContext={mapsPlaceContext}
          expandedCandidateKey={expandedCandidateKey}
          setExpandedCandidateKey={setExpandedCandidateKey}
          commitments={commitments}
          releaseCommitment={releaseCommitment}
          commit={commit}
          map={
            <RouteMap
              hasPrimaryRoute={false}
              routeStops={routeStops}
              primaryRoute={primaryRoute}
              areas={day?.areas}
              routeContextSuggestions={routeContextSuggestions}
              showContext={false}
              sketch={false}
              positionSession={positionSession}
              positionEnabled={positionEnabled}
              positionCentreRequest={positionCentreRequest}
              onLocate={locateOnMap}
              onStopLocation={stopLocation}
              heightClass="h-64 sm:h-72"
              t={t}
            />
          }
        />
      )}

      {/* Now: what is on around the day, and a day of its own in a hurry.
          One group, so the two read as a pair after the route. */}
      <div ref={setLiveGroup} className="flex flex-col gap-4 empty:hidden">
        {phase === "done" &&
          ((liveEvents && ["covered", "uncovered", "unavailable"].includes(liveEvents.coverage ?? "")) ||
            (showDay && dayflow?.weather?.headline) ||
            aroundPlaceScopeAvailable) && (
          <LiveCard
            t={t}
            lang={lang}
            mode={mode}
            anchorLabel={anchorLabel}
            liveEvents={cardLiveEvents}
            liveDayLabel={liveDayLabel}
            showDay={showDay}
            dayflow={dayflow}
            clothing={clothing}
            wovenNames={split.woven.map((s: any) => String(s?.label || s?.name || "").trim()).filter(Boolean)}
            includedInRoute={includedInRoute}
            pulseState={pulseState}
            liveFailure={liveFailure}
            liveFailureSentence={liveFailureSentence}
            pulseBuckets={pulseBuckets}
            wovenIds={wovenEventIds(routeStops)}
            showExplore={showExplore}
            startsWithWeek={!liveSheetOpenedRef.current && liveSheetEntryTime === "week"}
            pulseSources={pulseSources}
            liveSheetTriggerRef={liveSheetTriggerRef}
            openLiveSheet={openLiveSheet}
            suggestion={liveSuggestionAvailable ? {
              live: cardLiveEvents,
              date: lastComposeDateIsoRef.current,
              stops: routeStops,
              selected: shownInterests,
              commitments,
              onPlan: planWithLiveOccurrence,
            } : undefined}
            searching={whatsOnSearching && !whatsOnWords}
            queued={whatsOnQueued}
            whatsOn={whatsOnWords && { ...whatsOnWords, interests: shownInterests, openRef: liveSheetTriggerRef,
              onOpen: () => { setWhatsOnOpen(whatsOnToday); setLiveSheetOpen(true); } }}
          />
        )}

        {/* Blitz uses the trusted day anchor for every place. */}
        {phase === "done" && hasAnchor && !serviceRefusal && !anchorUnresolved && (
          <BlitzCard
            t={t}
            lang={lang}
            mode={mode}
            anchorLabel={anchorLabel}
            dayOnScreen={dayOnScreen}
            blitz={() => blitz()}
            sharePositionForBlitz={sharePositionForBlitz}
            blitzPositionFailed={blitzPositionFailed}
            blitzPhase={blitzPhase}
            blitzResult={blitzResult}
            typedPlaceLabel={typedPlaceLabel}
          />
        )}
      </div>

      {/* Beyond the route: the optional detours, then how the day and its
          map were made. Both are filled from StopLine through a portal. */}
      {dayWithRoute && (
        <div className="flex flex-col gap-4">
          <div ref={setDetoursHost} data-route-detours="" className="empty:hidden [&>div]:mt-0" />
          <div ref={setAboutHost} data-route-about="" className="empty:hidden" />
        </div>
      )}

      {savedDays.length > 0 && (
        <SavedDays t={t} lang={lang} savedDays={savedDays} trips={trip.others} restoreEntry={restoreEntry} removeSavedDay={removeSavedDay} removeTrip={trip.remove} />
      )}
      {savedWriteError?.action === "remove" && savedDays.some(entry => entry.id === savedWriteError.id) && (
        <p role="status" className="text-13 leading-relaxed text-parranda-ink-muted">
          {t("Den sparade dagen kunde inte tas bort. Försök igen när lagring är tillgänglig.", "Couldn't remove this saved day. Try again when storage is available.")}
        </p>
      )}
      </main>

      {/* The wide-screen map column is the "Map of the day" landmark; the
          map's own canvas region inside it is named "Interactive map", so
          the two are not one name twice. It is a pane, not a card: it runs
          the window's full height from its top edge, so its controls and
          credit are in view at once, and stays put while the day scrolls
          beside it. Its one hairline is its left edge (`data-map-pane`
          flattens the frame inside it, tailwind.css). */}
      {splitLayout && (dayWithRoute ? (
        <aside aria-label={t("Karta över dagen", "Map of the day")} data-map-pane="" className={MAP_PANE}>
          {routeMap}
        </aside>
      ) : (
        <DayMapPlaceholder />
      ))}

      {/* Live navigation reads source data; explicit occurrence choice reuses
          the day's bounded commitment/recomposition path. */}
      {liveSheetOpen && whatsOnOpen && whatsOnWords && (
        <WhatsOnSheet
          {...whatsOnWords}
          from={anchorIsPosition ? t("din position", "your position") : placeName}
          plannable={plannableLive}
          onPlanDay={livePlanningAvailable && !inTrip ? (dateIso) => {
            const offset = offsetOfDate(dateIso);
            if (offset === null) return;
            focusDayAfterLiveChoiceRef.current = true;
            setLiveSheetOpen(false);
            chooseDay(offset);
          } : undefined}
          onLive={plannableLive || showExplore ? () => {
            openLiveSheet();
            requestAnimationFrame(() => liveSheetCloseRef.current?.focus());
          } : undefined}
          dialogRef={liveSheetDialogRef}
          closeRef={liveSheetCloseRef}
          onClose={() => setLiveSheetOpen(false)}
        />
      )}
      {liveSheetOpen && !whatsOnOpen && (
        <LiveSheet
          lang={lang}
          t={t}
          anchorLabel={anchorLabel}
          anchorIsPosition={anchorIsPosition}
          selected={selected}
          liveDayLabel={liveDayLabel}
          liveSheetTime={liveSheetTime}
          liveSheetSort={liveSheetSort}
          setLiveSheetSort={changeLiveSheetSort}
          setLiveSheetTime={requestLiveSheetTime}
          planningDate={lastComposeDateIsoRef.current}
          planningAvailable={livePlanningAvailable}
          onPlanOccurrence={planWithLiveOccurrence}
          onRetry={() => { liveSheetPeriodAutomaticRef.current = false; requestLiveSheetScope(liveSheetScope, liveSheetTime, true).catch(() => {}); }}
          liveSheetScope={liveSheetScope}
          requestLiveSheetScope={(scope) => { liveSheetPeriodAutomaticRef.current = false; requestLiveSheetScope(scope).catch(() => {}); }}
          aroundPlaceScopeAvailable={aroundPlaceScopeAvailable}
          inPlaceScopeAvailable={inPlaceScopeAvailable}
          routeScopeAvailable={routeScopeAvailable}
          liveQueryPending={liveQueryPending}
          liveQueryGeoHint={liveQueryGeoHint}
          liveQueryError={liveQueryError}
          liveFallback={liveFallback}
          sheetLiveEvents={sheetLiveEvents}
          sheetBuckets={sheetBuckets}
          sheetBrowseBuckets={sheetBrowseBuckets}
          sheetPulseState={sheetPulseState}
          sheetFailure={sheetFailure}
          sheetSourceHealth={sheetSourceHealth}
          sheetSources={sheetSources}
          wovenNames={split.woven.map((s: any) => String(s?.label || s?.name || "").trim()).filter(Boolean)}
          includedInRoute={includedInRoute}
          liveFailureSentence={liveFailureSentence}
          dialogRef={liveSheetDialogRef}
          closeRef={liveSheetCloseRef}
          onClose={() => setLiveSheetOpen(false)}
        />
      )}
    </div>
  );
}

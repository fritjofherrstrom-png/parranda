/**
 * THE DAY HEADER (design handoff §3): title, honest counts, what the day did for
 * each pick, provenance, and the day-level actions — the walk in Maps, save and
 * share. The line below binds to primary_route only.
 *
 * "Linje": the title uses the same compact Archivo signage as the public day.
 * Each fact stays beside what it qualifies.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { RouteEnd, WalkingRoutePart } from "../../lib/maps-links.mjs";
import { routeIsEvening, routeUnconfirmedTonightPicks, walkingDistanceLabel } from "../../lib/route-context-view.mjs";
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, ClockIcon, CloudIcon, CloudSunIcon, ExternalIcon, FogIcon, HalfCircleIcon, IconSwap, MinusIcon, RainIcon, ShareIcon, SnowIcon, StarIcon, SunIcon, ThunderstormIcon, WalkIcon } from "../shared/icons";
import { busyButton, buttonClass, Eyebrow, inlineLinkTarget, labelChip } from "../shared/ui";
import { pickLabel, type Lang, type Translate } from "./copy";
import { RingMark } from "../shared/RingMark";
import { dayIdea, longWalk, walkOverview } from "../../lib/day-idea.mjs";
import { offsetOfDate } from "../../lib/anywhere-payload.mjs";
import { daySummary } from "../../lib/day-summary.mjs";

type RoutePart = WalkingRoutePart;
// "pending": a pick the day on screen never answered — just added, its rebuild
// still coming. That day says nothing about it yet, so neither does the chip.
type PickCoverage = { key: string; state: "covered" | "partial" | "missing" | "pending" | "unanswered" };


/** The source's daily condition, separate from its effect on day composition. */
const WEATHER_CONDITIONS: Record<string, [string, string]> = {
  sun: ["Sol", "Sun"],
  partly_cloudy: ["Växlande", "Partly cloudy"],
  clouds: ["Moln", "Clouds"],
  fog: ["Dimma", "Fog"],
  rain: ["Regn", "Rain"],
  snow: ["Snö", "Snow"],
  thunderstorm: ["Åska", "Thunderstorms"],
  mixed: ["Växlande", "Mixed"],
};
const WEATHER_ICONS: Record<string, typeof SunIcon> = {
  sun: SunIcon, partly_cloudy: CloudSunIcon, clouds: CloudIcon, fog: FogIcon,
  rain: RainIcon, snow: SnowIcon, thunderstorm: ThunderstormIcon, mixed: CloudSunIcon,
};
// Match the provider's fresh-cache window (server/weather.js). Saved answers
// keep their original observation time; restoring one cannot renew its weather.
// Beyond this no forecast is worth planning by.
const FORECAST_DAYS = 15;
const FORECAST_FRESH_MS = 30 * 60 * 1000;

function selectedDate(value: string | null | undefined): Date | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date : null;
}

/** "Thu 29 Oct" / "tors 29 okt": weekday, day, month (the design system's one
 *  date form); the year only when the day is not in the current one. */
function dayDateLabel(date: Date, lang: Lang): string {
  const sameYear = date.getUTCFullYear() === new Date().getUTCFullYear();
  return date
    .toLocaleDateString(lang === "en" ? "en-GB" : "sv-SE", {
      weekday: "short", day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }), timeZone: "UTC",
    })
    .replace(/[.,]/g, "");
}

/**
 * Which day is on screen, said first in the picks line under the title (When
 * is one of the settings Adjust opens): "Today" and "Tomorrow" only when the
 * shown date is today's or tomorrow's, otherwise the date itself, so a saved
 * day reopened later never reads as today.
 */
export function DayWhen({ t, lang, date, relativeDay }: {
  t: Translate;
  lang: Lang;
  date: string | null | undefined;
  /** 0 today, 1 tomorrow, null for any other day. */
  relativeDay: 0 | 1 | null;
}) {
  const shown = selectedDate(date);
  if (!shown) return null;
  return (
    <time dateTime={date!}>
      {relativeDay === 0 ? t("Idag", "Today") : relativeDay === 1 ? t("Imorgon", "Tomorrow") : dayDateLabel(shown, lang)}
    </time>
  );
}

/** A day-shape caveat under the facts: one plain line, like the facts' own voice. */
function Note({ children }: { children: ReactNode }) {
  return <p className="text-13 leading-snug text-parranda-ink-muted">{children}</p>;
}

/**
 * How the day was assembled, in the order a reader needs it: where the places
 * came from, then how it sits on the clock. Said once, in "About this day".
 */
export function dayAssemblyNotes(t: Translate, { sourceBackedDay, timeAnchoring, eveningIsTonight = false, eveningDate = null, lang = "sv" }: {
  sourceBackedDay: boolean; timeAnchoring: string | null;
  /** The evening is tonight on the place's own trusted calendar day; otherwise the day's date names it. */
  eveningIsTonight?: boolean; eveningDate?: string | null; lang?: Lang;
}): string[] {
  const notes: string[] = [];
  if (sourceBackedDay) {
    notes.push(t(
      "Platserna kommer från externa källor; utbudet kan vara begränsat.",
      "Places come from external sources; coverage may be limited.",
    ));
  }
  // Time-anchoring truth (#429): a today request at 22:00 must not read as a
  // doable midday plan. Quietly note the trimmed variant too.
  if (timeAnchoring === "full_arc_not_now") notes.push(t("En hel dags båge — inte förankrad till klockan just nu.", "A full-day arc — not anchored to right now."));
  if (timeAnchoring === "anchored_trimmed") notes.push(t("Förankrad till nu — tidigare dagdelar borttagna.", "Anchored to now — earlier dayparts trimmed."));
  if (timeAnchoring === "evening_plan") {
    const shown = eveningIsTonight ? null : selectedDate(eveningDate);
    const label = shown ? dayDateLabel(shown, lang) : null;
    notes.push(eveningIsTonight
      ? t("Planerad för kvällen. För några av dina val är öppettiderna i kväll okända.", "Planned for the evening. For some of your picks, tonight's opening hours are unknown.")
      : label
        ? t(`Planerad för kvällen ${label}. För några av dina val är kvällens öppettider okända.`,
          `Planned for the evening of ${label}. For some of your picks, that evening's opening hours are unknown.`)
        : t("Planerad för kvällen. För några av dina val är kvällens öppettider okända.", "Planned for the evening. For some of your picks, the evening's opening hours are unknown."));
  }
  return notes;
}

/**
 * What the day did for each pick, in one line inside the Adjust row (Linje 2):
 * the pick's name after its mark (in the day, partly, not in it, still
 * looking), then the rhythm as the line's quiet last word ("Balanced").
 * Status, never selection: no ink fill, no chip, and no ember: the route's
 * colour belongs to the line just below.
 *
 * The list and the rhythm flow as one run of inline items, so the rhythm
 * follows the last pick on the same line instead of taking a line of its own.
 * The rhythm stays outside the list: the list is the picks, and only them.
 * No visible separator: the picks' own gap and the rhythm's quieter colour
 * and weight set it apart, so a narrow row that wraps it never starts a
 * line with a stray dot.
 */
export function PickSummary({ t, lang, pickCoverage, rhythmLabel }: {
  t: Translate; lang: Lang; pickCoverage: PickCoverage[];
  /** "Day rhythm: Balanced": the words before the colon are said to assistive tech only. */
  rhythmLabel: string;
}) {
  const colon = rhythmLabel.indexOf(": ");
  const rhythmName = colon > 0 ? rhythmLabel.slice(0, colon + 2) : "";
  const rhythmValue = colon > 0 ? rhythmLabel.slice(colon + 2) : rhythmLabel;
  return (
    // Padded so the first line sits centred on the 44px Adjust pill beside it.
    // Every item is an inline-flex box aligned to the line's top: an icon-led
    // flex box takes its baseline from the icon, so baseline alignment would
    // drop "Balanced" below the picks it follows.
    <span className="min-w-0 flex-1 py-2.5 text-13 font-semibold leading-6 text-parranda-ink">
      <ul className="inline" aria-label={t("Dina val i dagen", "Your picks in this day")}>
        {pickCoverage.map(({ key, state }) => (
          <li key={key} className="mr-3 inline-flex items-center gap-1.5 whitespace-nowrap align-top">
            {state === "covered" && <CheckIcon className="h-3 w-3 text-parranda-ink-soft" />}
            {state === "partial" && <HalfCircleIcon className="h-3 w-3 text-parranda-glow" />}
            {state === "missing" && <MinusIcon className="h-3 w-3 text-parranda-ink-meta" />}
            {state === "pending" && <RingMark className="h-3 w-3" />}
            <span className={state === "missing" || state === "unanswered" ? "text-parranda-ink-muted" : ""}>{pickLabel(key, lang)}</span>
            {state === "covered" && <span className="sr-only">{t(" — med i dagen", " — in this day")}</span>}
            {state === "partial" && <span className="font-medium text-parranda-ink-meta">{t(" · delvis", " · partly")}</span>}
            {state === "missing" && <span className="font-medium text-parranda-ink-meta">{t(" · inte med", " · not in this day")}</span>}
            {state === "pending" && <span className="font-medium text-parranda-ink-meta">{t(" · letar platser …", " · finding places …")}</span>}
            {state === "unanswered" && <span className="font-medium text-parranda-ink-meta">{t(" · ännu inte bedömt", " · not assessed yet")}</span>}
          </li>
        ))}
      </ul>
      {/* The rhythm is shown in the facts line ("… · Balanced pace"); here
          it is said, so the picks keep one line beside Adjust on a phone. */}
      <span className="sr-only">{rhythmName}{rhythmValue}</span>
    </span>
  );
}

export default function DayHeader({
  t,
  lang,
  staleNotice,
  navigationInterrupted,
  retryPlan,
  mode,
  placeLabel,
  anchorLabel,
  tripDay = null,
  primaryRoute,
  finish = null,
  timing,
  earlier = null,
  timeComparison = null,
  walkingOriginal = true,
  date,
  eveningIsTonight = false,
  holiday = null,
  weatherSummary,
  titleAction = null,
  controls = null,
  overview = null,
  picksInControls = false,
  relativeDay = null,
  onPlanTomorrow,
  rhythmKey = null,
  coreCount,
  wovenCount,
  pickCoverage,
  priorityShortfall = null,
  dayLimitationNote,
  sourceShortfall = null,
  onLookForMorePlaces,
  rechecking = false,
  restoredAt,
  canUpdateSaved = true,
  rebuildSavedLabel,
  resolveAndRun,
}: {
  t: Translate;
  lang: Lang;
  staleNotice: string | null;
  navigationInterrupted: boolean;
  retryPlan: () => void;
  mode: "typed" | "near_me";
  placeLabel: string | null | undefined;
  anchorLabel: string;
  /** Within a trip the place is already named above: the day is called by its weekday. */
  tripDay?: string | null;
  primaryRoute: any;
  finish?: { headline: string; detail: string } | null;
  timing?: ReactNode;
  timeComparison?: ReactNode;
  earlier?: { start: string; done: string; apply: () => void } | null;
  walkingOriginal?: boolean;
  /** The date of the answer on screen, including held or restored days. */
  date: string | null | undefined;
  /** The evening is tonight on the place's own trusted calendar day (routeEveningIsTonight). */
  eveningIsTonight?: boolean;
  /** The shown date's name when places may keep other hours (holidayName). */
  holiday?: string | null;
  /** A trusted selected-day forecast; absence never gets a weather guess. */
  weatherSummary: any;
  /** Beside the title: Change. */
  titleAction?: ReactNode;
  /** Under the title: which day, the picks and rhythm, with Adjust. */
  controls?: ReactNode;
  /** A phone: the map's short, still overview, between the title and the facts. */
  overview?: ReactNode;
  /** The picks are said in the Adjust row (PickSummary), not again here. */
  picksInControls?: boolean;
  /** 0 today, 1 tomorrow, null for any other day: the facts line says the day the way a person would. */
  relativeDay?: 0 | 1 | null;
  /** One press to a full day tomorrow, offered under an evening. The evening itself is never moved. */
  onPlanTomorrow?: () => void;
  /** The day rhythm the shown day was built with, said in the facts line. */
  rhythmKey?: string | null;
  coreCount: number;
  wovenCount: number;
  pickCoverage: PickCoverage[];
  priorityShortfall?: PickCoverage | null;
  dayLimitationNote: string | null | undefined;
  /** The published day's place sources fell short: one failed, or the places were not all in yet (historical, never a live job). */
  sourceShortfall?: "failed" | "partial" | null;
  /** Ask the same question again for more places (the day stays until the answer lands). */
  onLookForMorePlaces?: () => void;
  /** That look is the rebuild now running. */
  rechecking?: boolean;
  restoredAt: string | null;
  canUpdateSaved?: boolean;
  /** A saved day whose date has passed is rebuilt for today, and says so. */
  rebuildSavedLabel?: string;
  resolveAndRun: () => void;
}) {
  // The day's facts as quiet chips: how far, how many stops and the selected
  // date's forecast; each stop states its own walk, the picks line says which day.
  const distance = Number.isFinite(primaryRoute?.estimated_km)
    ? `≈ ${walkingDistanceLabel(primaryRoute.estimated_km, lang)} ${t("till fots", "on foot")}`
    : null;
  // Picks an evening plan keeps although only places whose kind usually fits
  // the daytime serve them. Said the same way for one pick or several; the day
  // never moves them to another date.
  const unconfirmedTonight = routeUnconfirmedTonightPicks(primaryRoute).map((key) => pickLabel(key, lang));
  const unconfirmedList = unconfirmedTonight.length > 1
    ? `${unconfirmedTonight.slice(0, -1).join(", ")} ${t("och", "and")} ${unconfirmedTonight[unconfirmedTonight.length - 1]}`
    : unconfirmedTonight[0] || "";
  const walk = !finish && walkingOriginal ? longWalk(primaryRoute, lang) : null;
  const overviewWalk = walkingOriginal && !timing && !finish && !timeComparison && !earlier
    ? walkOverview(primaryRoute, lang, mode === "near_me") : null;
  const idea = finish || walk ? null : dayIdea(primaryRoute, lang);
  const isEvening = routeIsEvening(primaryRoute);
  const displayedDate = selectedDate(date);
  // Set when the forecast covers only the hours left of the day. Those can be
  // dark, so a clear sky is not called sun then.
  const forecastFromHour = Number.isInteger(weatherSummary?.from_hour) ? weatherSummary.from_hour : null;
  const condition: [string, string] | undefined = forecastFromHour !== null && weatherSummary.condition === "sun"
    ? ["Klart", "Clear"]
    : WEATHER_CONDITIONS[String(weatherSummary?.condition || "")];
  const forecastName = forecastFromHour !== null
    ? t(`Prognosens högsta temperatur resten av dagen, från kl. ${String(forecastFromHour).padStart(2, "0")}`,
      `Forecast high for the rest of the day, from ${String(forecastFromHour).padStart(2, "0")}:00`)
    : t("Prognosens högsta temperatur", "Forecast high");
  const WeatherIcon = WEATHER_ICONS[String(weatherSummary?.condition || "")];
  const forecastFetchedAt = typeof weatherSummary?.fetched_at === "string" ? Date.parse(weatherSummary.fetched_at) : NaN;
  const forecastExpiresAt = forecastFetchedAt + FORECAST_FRESH_MS;
  const [expiredForecast, setExpiredForecast] = useState<number | null>(null);
  useEffect(() => {
    const remaining = forecastExpiresAt - Date.now();
    if (!Number.isFinite(remaining) || remaining <= 0) return;
    const timer = setTimeout(() => setExpiredForecast(forecastExpiresAt), remaining);
    return () => clearTimeout(timer);
  }, [forecastExpiresAt]);
  const forecastFresh = Number.isFinite(forecastFetchedAt) && forecastFetchedAt <= Date.now() + 5 * 60 * 1000
    && forecastExpiresAt > Date.now() && expiredForecast !== forecastExpiresAt;
  const weatherChip = forecastFresh && displayedDate && weatherSummary?.date === date && weatherSummary?.stale === false && Number.isFinite(weatherSummary?.max_temp)
    ? `${Math.round(weatherSummary.max_temp)}°`
    : null;
  const farAhead = !weatherChip && displayedDate !== null && (offsetOfDate(date) ?? 0) > FORECAST_DAYS;
  // The parent temporarily omits source notes while updating. They still
  // describe the held day, and its focused update action must stay mounted.
  const previousShortfall = useRef(sourceShortfall);
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const sourceUpdateHadFocus = useRef(false);
  // Sample at removal, not at activation: the reader can tab to or from
  // the busy button while the answer is on its way.
  const sourceUpdateRef = useCallback((button: HTMLButtonElement | null) => {
    if (button) return () => { sourceUpdateHadFocus.current = document.activeElement === button; };
  }, []);
  const displayedShortfall = sourceShortfall || (staleNotice ? previousShortfall.current : null);
  useEffect(() => {
    if (sourceShortfall || !staleNotice) previousShortfall.current = sourceShortfall;
  }, [sourceShortfall, staleNotice]);
  useLayoutEffect(() => {
    // A healthy replacement removes the optional action. Keep a reader who
    // waited there with the day, without taking focus back from another task.
    if (!displayedShortfall && sourceUpdateHadFocus.current && document.activeElement === document.body) headingRef.current?.focus();
    if (staleNotice !== "updating") sourceUpdateHadFocus.current = false;
  }, [displayedShortfall, staleNotice]);

  // What the day contains and how it stands (a thin day, a saved snapshot)
  // is said before the picks and the map, so the map is the last thing in
  // the header and the line can come straight out of it (Linje 2).
  const PACE: Record<string, [string, string]> = {
    calm: ["Lugnt tempo", "Relaxed pace"],
    balanced: ["Lagom tempo", "Balanced pace"],
    full: ["Fullt tempo", "Full pace"],
    free: ["Parranda väljer tempot", "Parranda sets the pace"],
  };
  const pace = rhythmKey && PACE[rhythmKey] ? t(PACE[rhythmKey][0], PACE[rhythmKey][1]) : null;

  const tail = (
      <div className="flex flex-col gap-2 empty:hidden">
        {pickCoverage.length > 0 && !picksInControls && (
          <ul className="flex flex-wrap gap-2" aria-label={t("Dina val i dagen", "Your picks in this day")}>
            {pickCoverage.map(({ key, state }) => (
              <li key={key} className={state === "missing"
                ? "inline-flex items-center gap-1.5 rounded-parranda-tag border-line border-dashed border-parranda-line-firm px-2 py-1 text-13 font-semibold text-parranda-ink-muted"
                : labelChip}>
                {state === "covered" && <CheckIcon className="h-3 w-3 text-parranda-ink-soft" />}
                {state === "partial" && <HalfCircleIcon className="h-3 w-3 text-parranda-glow" />}
                {state === "missing" && <MinusIcon className="h-3 w-3" />}
                {state === "pending" && <RingMark className="h-3 w-3" />}
                <span>{pickLabel(key, lang)}</span>
                {state === "covered" && <span className="sr-only">{t(" — med i dagen", " — in this day")}</span>}
                {state === "partial" && <span className="text-parranda-ink-meta">{t(" · delvis", " · partly")}</span>}
                {state === "missing" && <span>{t(" · inte med", " · not in this day")}</span>}
                {state === "pending" && <span className="text-parranda-ink-meta">{t(" · letar platser …", " · finding places …")}</span>}
                {state === "unanswered" && <span className="text-parranda-ink-meta">{t(" · ännu inte bedömt", " · not assessed yet")}</span>}
              </li>
            ))}
          </ul>
        )}
        {priorityShortfall && (
          <p className="text-13 leading-snug text-parranda-ink-muted" role="status">
            {priorityShortfall.state === "partial"
              ? t(`Ditt förstaval ${pickLabel(priorityShortfall.key, lang)} finns bara delvis med i den här dagen.`,
                  `Your first choice ${pickLabel(priorityShortfall.key, lang)} is only partly represented in this day.`)
              : t(`Ditt förstaval ${pickLabel(priorityShortfall.key, lang)} finns inte med i den här dagen.`,
                  `Your first choice ${pickLabel(priorityShortfall.key, lang)} is not represented in this day.`)}
          </p>
        )}
        {holiday && (
          <p className="type-data flex items-start gap-1.5 text-13 leading-snug text-parranda-ink-meta">
            <ClockIcon className="mt-px h-3.5 w-3.5 text-parranda-glow" />
            <span className="min-w-0">{t(`${holiday}: platser kan ha andra öppettider eller stängt. Kontrollera innan du går.`,
              `${holiday}: places may keep other hours or be closed. Check before you go.`)}</span>
          </p>
        )}
        {unconfirmedTonight.length > 0 && (
          // A caveat on the clock, said in one quiet line with the clock's mark.
          <p className="type-data flex items-start gap-1.5 text-13 leading-snug text-parranda-ink-meta" role="status">
            <ClockIcon className="mt-px h-3.5 w-3.5 text-parranda-glow" />
            <span className="min-w-0">
            {eveningIsTonight
              ? t(`${unconfirmedList}: öppettiderna i kväll är okända – kontrollera innan du går.`,
                `${unconfirmedList}: tonight's opening hours are unknown — check before you go.`)
              : displayedDate
                ? t(`${unconfirmedList}: öppettiderna på kvällen ${dayDateLabel(displayedDate, lang)} är okända – kontrollera innan du går.`,
                  `${unconfirmedList}: opening hours on the evening of ${dayDateLabel(displayedDate, lang)} are unknown — check before you go.`)
                : t(`${unconfirmedList}: kvällens öppettider är okända – kontrollera innan du går.`,
                  `${unconfirmedList}: the evening's opening hours are unknown — check before you go.`)}
            </span>
          </p>
        )}
        {/* What the day CONTAINS stays under the title (a thin day says so);
            how it was ASSEMBLED is one "About this day" line beside the map. */}
        {dayLimitationNote && <Note>{dayLimitationNote}</Note>}
        {restoredAt && (
          // One 13px line of meta. The action keeps a 44px target through
          // inlineLinkTarget's invisible ::before, so the line stays its own
          // height: a min-h-11 box here made it 44px tall and left ~37px of
          // blank above and below it, twice the header's rhythm.
          <p className="text-13 leading-snug text-parranda-ink-meta">
            {t("Sparad dag", "Saved day")} · {new Date(restoredAt).toLocaleDateString(lang === "en" ? "en-GB" : "sv-SE", { day: "numeric", month: "short", year: "numeric" })} —{" "}
            {canUpdateSaved ? (
              <button type="button" onClick={() => resolveAndRun()} className={`${inlineLinkTarget} font-semibold underline underline-offset-2 hover:text-parranda-clay`}>
                {rebuildSavedLabel ?? t("bygg om för färska events", "rebuild for fresh events")}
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
  );

  return (
    <header className="flex flex-col gap-4" aria-busy={staleNotice === "updating"}>
      {(staleNotice === "updating" || staleNotice === "update_failed") && <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        {/* The day on screen is deliberately still here, and deliberately
            marked as not current. Never a silent swap. */}
        {staleNotice === "updating" && (
          <span
            aria-live="polite"
            className="inline-flex min-h-7 items-center gap-2 rounded-parranda-tag bg-parranda-fill px-2.5 text-13 font-bold text-parranda-ink"
          >
            <RingMark className="h-3 w-3" />
            {t("Uppdaterar dagen …", "Updating your day …")}
          </span>
        )}
        {staleNotice === "update_failed" && (
          <>
            <span
              aria-live="polite"
              className="inline-flex items-center gap-1.5 rounded-parranda-tag bg-parranda-fill px-2.5 py-1 text-13 font-bold text-parranda-ink"
            >
              {navigationInterrupted
                ? t("Planeringen pausades när du lämnade sidan — visar din förra dag", "Planning paused when you left — showing your previous day")
                : t("Kunde inte uppdatera — visar din förra dag", "Couldn't update — showing your previous day")}
            </span>
            <button
              type="button"
              onClick={retryPlan}
              className={buttonClass("secondary", "min-h-11 px-3 text-13")}
            >
              {navigationInterrupted ? t("Fortsätt planera", "Continue planning") : t("Försök uppdatera igen", "Try updating again")}
            </button>
          </>
        )}
      </div>}
      <div className="flex flex-col">
        {/* Change place's 44px pill is centred on the title's FIRST line
            (the title's line box is 0.95 of its size), so a title that
            wraps keeps the pill beside its opening words, not its middle.
            The row is a size container: Change place drops to its glyph
            when the row is too narrow for its words (AnchorCard). */}
        <div className="@container flex items-start justify-between gap-3 [&>a]:mt-[calc((1.625rem*0.95_-_2.75rem)/2)] sm:[&>a]:mt-[calc((2rem*0.95_-_2.75rem)/2)]">
          <h1 ref={headingRef} tabIndex={-1} className="type-title min-w-0 wrap-anywhere text-[1.625rem] text-parranda-ink sm:text-[2rem]">
            {tripDay ? tripDay.charAt(0).toUpperCase() + tripDay.slice(1) : mode === "near_me" && !placeLabel
              ? isEvening ? t("En kväll nära dig", "An evening near you") : t("En dag nära dig", "A day near you")
              : `${isEvening ? t("En kväll i", "An evening in") : t("En dag i", "A day in")} ${anchorLabel}`}
          </h1>
          {titleAction}
        </div>
        <div data-day-facts="" className="mt-2 flex flex-col gap-1 [overflow-wrap:anywhere]">
          <p className="text-15 font-semibold leading-snug text-parranda-ink">
            {daySummary({ stops: coreCount, live: wovenCount, distance: distance ? walkingDistanceLabel(primaryRoute.estimated_km, lang) : null, lang })}
          </p>
          <p className="type-data text-13 text-parranda-ink-meta">
            {displayedDate && <time dateTime={date!}>{relativeDay === 0 ? (isEvening ? t("I kväll", "Tonight") : t("Idag", "Today")) : relativeDay === 1 ? t("Imorgon", "Tomorrow") : dayDateLabel(displayedDate, lang)}</time>}
            {/* The selected date's forecast, said after the date: the sky's
                icon, the high and the sky in words. Only a fresh reading. */}
            {weatherChip && (
              <>
                {/* Said as a sentence, as on the board: "Today, 5° and rain." */}
                {displayedDate ? <span aria-hidden="true">{", "}</span> : null}
                <span role="img" className="whitespace-nowrap text-parranda-ink"
                  aria-label={`${forecastName}: ${weatherChip}C${condition ? `. ${t(condition[0], condition[1])}` : ""}`}
                  title={condition ? t(condition[0], condition[1]) : forecastName}>
                  {WeatherIcon && <WeatherIcon className="mr-1 h-3.5 w-3.5 align-[-0.125em]" />}
                  {weatherChip}
                </span>
                <span aria-hidden="true">{condition ? ` ${t("och", "and")} ${t(condition[0], condition[1]).toLowerCase()}.` : "."}</span>
              </>
            )}
            {/* Said to assistive tech with the picks (PickSummary). */}
            {!finish && !walk && pace && <span aria-hidden="true">{weatherChip ? ` ${pace}.` : displayedDate ? ` · ${pace}` : pace}</span>}
          </p>
          {timing}
          {overviewWalk && (
            <details key={JSON.stringify(overviewWalk.rows)} data-walk-overview=""
              className="group mt-1 rounded-parranda-btn bg-parranda-fill text-parranda-ink">
              <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-parranda-btn px-3 py-2 text-15 font-semibold tabular-nums hover:bg-parranda-fill-strong [&::-webkit-details-marker]:hidden">
                <WalkIcon className="h-4 w-4 shrink-0" />
                <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 gap-y-1">
                  <span>{t(`Ca ${overviewWalk.total} min till fots`, `About ${overviewWalk.total} min on foot`)}</span>
                  {!overviewWalk.first && <span className="text-13 font-normal text-parranda-ink-muted">
                    {t(`${overviewWalk.rows[0].minutes} min till första stoppet`, `${overviewWalk.rows[0].minutes} min to the first stop`)}
                  </span>}
                </span>
                <ChevronDownIcon className="h-4 w-4 shrink-0 group-open:rotate-180" />
              </summary>
              <div className="px-3 pb-3 text-15">
                <p className="mb-2 text-13 text-parranda-ink-muted">
                  {t("Så länge tar promenaderna. Besök och pauser tillkommer.", "Estimated walking times. Allow extra time for visits and breaks.")}
                </p>
                <dl className="space-y-2">
                  {overviewWalk.first && (
                    <div className="flex items-baseline justify-between gap-3 text-parranda-ink-muted">
                      <dt className="min-w-0">{overviewWalk.first}</dt>
                      <dd className="shrink-0">Start</dd>
                    </div>
                  )}
                  {overviewWalk.rows.map(({ destination, minutes }, i) => (
                    <div className="flex items-baseline justify-between gap-3" key={i}>
                      <dt className="min-w-0">{destination}</dt>
                      <dd className="shrink-0 font-semibold tabular-nums">{minutes} min</dd>
                    </div>
                  ))}
                </dl>
              </div>
            </details>
          )}
          {finish && (
            <p role="status" className="mt-1 text-pretty text-15 leading-relaxed text-parranda-ink-muted">
              <strong className="font-semibold text-parranda-ink">{finish.headline}</strong>{" "}{finish.detail}
            </p>
          )}
          {timeComparison}
          {earlier && (
            <details key={earlier.start} className="text-15 text-parranda-ink">
              <summary className="min-h-11 cursor-pointer py-3 font-semibold underline underline-offset-4">
                {t(`Kan du börja ${earlier.start}?`, `Can you start at ${earlier.start}?`)}
              </summary>
              <p className="text-pretty leading-relaxed text-parranda-ink-muted">
                {t(`Med samma stopp blir du klar runt ${earlier.done}. Stoppen kan ändras om du planerar om.`,
                  `With these stops you’d finish around ${earlier.done}. Replanning may change the stops.`)}
              </p>
              <button type="button" className={buttonClass("secondary", "mt-2 min-h-11 px-4 text-15")} onClick={earlier.apply}>
                <ClockIcon className="h-4 w-4" />
                {t(`Planera från ${earlier.start}`, `Plan from ${earlier.start}`)}
              </button>
            </details>
          )}
          {farAhead && (
            <p data-far-ahead="" className="text-13 leading-snug text-parranda-ink-muted">
              {t("Så långt fram finns ingen väderprognos, och få evenemang är publicerade. Titta igen när dagen närmar sig.",
                "This far ahead there is no weather forecast, and few events are listed yet. Look again closer to the day.")}
            </p>
          )}
        </div>
        {walk && (
          <p data-day-walk="" className="mt-2 text-pretty text-15 leading-relaxed text-parranda-ink-muted [overflow-wrap:anywhere]">
            <strong className="font-semibold text-parranda-ink">{t(`Cirka ${walk.minutes} min till fots`, `About ${walk.minutes} min on foot`)}</strong>{" "}
            {t(`från ${walk.from} till ${walk.to}.`, `from ${walk.from} to ${walk.to}.`)}
          </p>
        )}
        {/* The day's character from its published places, said once and
            quietly under the facts: "Culture, food and history. From
            Postmuseum to Strömparterren." */}
        {idea && (
          <p data-day-idea="" className="mt-2 text-pretty text-15 leading-relaxed text-parranda-ink-muted [overflow-wrap:anywhere]">
            <span className="font-semibold text-parranda-ink-soft">{idea.headline}.</span>
            {idea.journey ? <> {idea.journey}</> : null}
          </p>
        )}
        {isEvening && relativeDay === 0 && onPlanTomorrow && canUpdateSaved && (
          <button type="button" data-plan-tomorrow="" {...busyButton(staleNotice === "updating", onPlanTomorrow)}
            className={buttonClass("quiet", "mt-1 min-h-11 self-start px-0 text-15 underline underline-offset-2 aria-disabled:opacity-60")}>
            {t("Planera hela morgondagen", "Plan all of tomorrow")}
          </button>
        )}
      </div>
      {tail}
      {controls}
      {displayedShortfall && (
        <div className="flex flex-wrap items-center gap-x-3 text-13 leading-snug text-parranda-ink-muted">
          <p role="status">
            {displayedShortfall === "failed"
              ? t("Inte alla platser kunde läsas in.", "Not every place could be loaded.")
              : t("Inte alla platser hann läsas in.", "Not every place loaded in time.")}
          </p>
          {onLookForMorePlaces && canUpdateSaved && (
            <button type="button" ref={sourceUpdateRef}
              {...busyButton(staleNotice === "updating", onLookForMorePlaces)}
              className={buttonClass("quiet", `min-h-11 gap-2 px-1 text-13 underline underline-offset-2 aria-busy:cursor-progress ${rechecking ? "" : "aria-disabled:opacity-60"}`)}>
              {rechecking && <RingMark className="h-3.5 w-3.5" />}
              {rechecking ? t("Letar efter fler platser …", "Looking for more places …") : t("Leta efter fler platser", "Look for more places")}
            </button>
          )}
        </div>
      )}
      {/* On a phone the map's still overview pictures the day, edge to edge. */}
      {overview}
    </header>
  );
}

/**
 * TAKING THE DAY WITH YOU — Maps, save and share. They follow the stops: the
 * page leads with the day itself, and these act on the day once it has been
 * read. Maps computes the real walking path, so that is said here, beside it.
 *
 * One filled action (the walk in Maps), then Save and Share as two equal
 * tonal buttons in a two-column grid. When the day cannot be shared exactly
 * there is no Share at all (a Share that cannot share is a promise the page
 * cannot keep, and tests hold that no "Share…" control exists then), but Save
 * keeps its half-width cell, so it does not move between a shareable day and
 * one that is not, and the reason is said directly under it.
 */
export function DayActions({
  t,
  routeParts,
  routeUrls,
  routeEndLabel,
  saveDay,
  isSaved,
  nextDayHref = null,
  nextTripDay = null,
  canShare,
  shareDay,
  shareCopied,
  routeOrigin,
  routeDestination,
  anchorIsPosition,
  publishedStart,
  publishedEnd,
  stale = false,
  sharingNote = null,
  sharePendingNote = null,
  saveError = null,
  copyText = null,
}: {
  t: Translate;
  routeParts: RoutePart[];
  routeUrls: string[];
  routeEndLabel: (end: RouteEnd) => string;
  saveDay: () => void;
  isSaved: boolean;
  /** Plans the next free date around the same place, once this day is saved. */
  nextDayHref?: string | null;
  /** The trip's next day, one tap on. */
  nextTripDay?: { label: string; open: () => void } | null;
  canShare: boolean;
  shareDay: () => void;
  shareCopied: boolean;
  routeOrigin: unknown;
  routeDestination: unknown;
  anchorIsPosition: boolean;
  publishedStart: any;
  publishedEnd: any;
  stale?: boolean;
  /** Why this day cannot be shared exactly, or what the last Share did; said under Share. */
  sharingNote?: ReactNode;
  /** The exact link is still being published (Live settling): said quietly in Share's own place, never as a refusal. */
  sharePendingNote?: ReactNode;
  /** The day could not be saved on this device; shown under Save. */
  saveError?: ReactNode;
  /** The day as plain text: beside Share, or in its place when there is no link. */
  copyText?: ReactNode;
}) {
  // Share leaves the row when the day stops being shareable (a published
  // link can lapse while the day is open). If it held focus then, focus
  // would fall to the top of the page; hand it to Save, beside it, instead.
  const saveRef = useRef<HTMLButtonElement>(null);
  const shareHadFocus = useRef(false);
  const shareRef = useCallback((node: HTMLButtonElement | null) => {
    if (!node) return;
    return () => {
      // React detaches the ref before it removes the node, so focus is
      // still on it here when it was the focused element.
      shareHadFocus.current = node.ownerDocument.activeElement === node;
    };
  }, []);
  useLayoutEffect(() => {
    if (!canShare && shareHadFocus.current) saveRef.current?.focus();
    shareHadFocus.current = false;
  }, [canShare]);
  return (
    <section
      aria-label={t("Ta med dagen", "Take the day with you")}
      className={`${stale ? "opacity-60 motion-safe:transition-opacity" : ""} flex flex-col gap-2`}
    >
      {/* THE WALK IN MAPS. One link when Maps can take the whole walk. When
          it can't (Maps takes a few stops per link), a numbered sequence of
          named stretches: only the first is the primary action, the rest
          are the next steps of the same walk — never alternatives to it. */}
      {routeParts.length > 1 && (
        <div className="flex flex-col gap-2">
          <Eyebrow>
            {t(`Promenaden i Maps · ${routeParts.length} delar`, `The walk in Maps · ${routeParts.length} parts`)}
          </Eyebrow>
          <ol className="flex flex-col gap-2">
            {routeParts.map((part, index) => {
              const newStops = part.stopIndexes.length;
              const first = index === 0;
              return (
                <li key={part.url}>
                  <a
                    href={part.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={
                      // Full-width rows: no press scale, the fill answers instead.
                      "flex min-h-14 items-center gap-3 rounded-parranda-btn px-4 py-2 text-left text-15 transition-[background-color,filter] duration-150 ease-out " +
                      (first
                        ? "bg-parranda-terracotta font-extrabold text-parranda-on-terracotta hover:brightness-110 active:brightness-95"
                        : "bg-parranda-fill font-bold text-parranda-ink hover:bg-parranda-fill-strong active:bg-parranda-fill-strong")
                    }
                  >
                    <span
                      aria-hidden="true"
                      className={
                        "type-data inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-parranda-tag text-13 font-bold " +
                        // A darker disc keeps the white digit at 6.7:1 on terracotta (white/22 gave 3.7:1).
                        (first ? "bg-parranda-shade" : "bg-parranda-fill")
                      }
                    >
                      {index + 1}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="sr-only">{t(`Del ${index + 1} i Google Maps: `, `Part ${index + 1} in Google Maps: `)}</span>
                      {routeEndLabel(part.from)} → {routeEndLabel(part.to)}
                      <span className={"type-data block text-13 font-medium " + (first ? "text-parranda-on-terracotta" : "text-parranda-ink-meta")}>
                        {newStops > 0
                          ? t(`${newStops} stopp`, `${newStops} ${newStops === 1 ? "stop" : "stops"}`)
                          : t("Sista biten", "The last stretch")}
                      </span>
                    </span>
                    <ExternalIcon />
                  </a>
                </li>
              );
            })}
          </ol>
          <p className="text-13 leading-snug text-parranda-ink-meta">
            {t(
              "Google Maps tar bara några stopp per länk, så promenaden öppnas i delar. Ta dem i ordning — varje del börjar där den förra slutar.",
              "Google Maps takes only a few stops per link, so the walk opens in parts. Take them in order — each part starts where the previous one ends.",
            )}
          </p>
        </div>
      )}
      {/* One walk, one card: the action, then where it starts and ends.
          The line of stops above leads into it. A full-width row, so it
          answers a press with its fill, never a scale. */}
      {routeParts.length === 1 && (
        <a
          href={routeUrls[0]}
          target="_blank"
          rel="noopener noreferrer"
          className="flex min-h-16 items-center gap-3 rounded-parranda-btn bg-parranda-terracotta px-4 py-3 text-parranda-on-terracotta transition-[filter] duration-150 ease-out hover:brightness-110 active:brightness-95"
        >
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-17 font-extrabold leading-tight">{t("Öppna rutten i Maps", "Open route in Maps")}</span>
            {!routeOrigin && !routeDestination && (
              <span className="text-13 font-medium leading-snug">
                {routeEndLabel(routeParts[0].from)} → {routeEndLabel(routeParts[0].to)}
                {`, ${routeParts[0].stopIndexes.length}\u00a0${t("stopp", routeParts[0].stopIndexes.length === 1 ? "stop" : "stops")}`}
              </span>
            )}
            {Boolean(routeOrigin || routeDestination) && (
              <span className="text-13 font-medium leading-snug">
                {Boolean(routeOrigin) && `${t("Start", "Start")}: ${anchorIsPosition ? t("Din position", "Your position") : String(publishedStart?.label || t("kartans startpunkt", "map start point"))}`}
                {routeOrigin && routeDestination ? " · " : ""}
                {Boolean(routeDestination) && `${t("Slut", "Finish")}: ${anchorIsPosition ? t("Din position", "Your position") : String(publishedEnd?.label || t("kartans slutpunkt", "map end point"))}`}
              </span>
            )}
          </span>
          <ExternalIcon className="h-[18px] w-[18px]" />
        </a>
      )}
      {/* A split walk names its start and finish in the sequence, one walk in its card. */}
      {routeParts.length === 0 && Boolean(routeOrigin || routeDestination) && (
        <p className="type-data text-13 text-parranda-ink-meta">
          {Boolean(routeOrigin) && `${t("Start", "Start")}: ${anchorIsPosition ? t("Din position", "Your position") : String(publishedStart?.label || t("kartans startpunkt", "map start point"))}`}
          {routeOrigin && routeDestination ? " · " : ""}
          {Boolean(routeDestination) && `${t("Slut", "Finish")}: ${anchorIsPosition ? t("Din position", "Your position") : String(publishedEnd?.label || t("kartans slutpunkt", "map end point"))}`}
        </p>
      )}
      {routeUrls.length === 0 && (
        <p className="text-13 leading-snug text-parranda-ink-meta">
          {t("Hela rutten kan inte öppnas i Maps. Öppna platserna var för sig där kartlänk finns.", "The whole route cannot be opened in Maps. Open places individually where a map link is available.")}
        </p>
      )}
      {/* The CTA's own small print, directly under it. */}
      {routeUrls.length > 0 && (
        <p className="text-11 leading-snug text-parranda-ink-meta">
          {t("Google Maps beräknar gångvägen när du öppnar rutten.", "Google Maps works out the walking path when you open the route.")}
        </p>
      )}
      {/* Save always holds the left half, Share the right: a day that cannot
          be shared keeps Save where it is, half width and quiet, never a
          full-width second CTA under the route. */}
      <div className="mt-2 grid grid-cols-2 gap-2">
        <button
          ref={saveRef}
          type="button"
          // Saved stays focusable: a disabled button would drop the focus
          // that just pressed it to the top of the page.
          onClick={isSaved ? undefined : saveDay}
          aria-disabled={isSaved || undefined}
          aria-label={isSaved ? t("Dagen är sparad", "Day is saved") : t("Spara dagen", "Save this day")}
          className={buttonClass("secondary", "min-h-11 px-4 text-13 font-bold aria-disabled:cursor-default aria-disabled:opacity-100")}
        >
          <IconSwap state={isSaved ? "saved" : "save"}><StarIcon filled={isSaved} className={`h-4 w-4 ${isSaved ? "text-parranda-clay" : ""}`.trim()} /></IconSwap>
          {isSaved ? t("Sparad", "Saved") : t("Spara", "Save")}
        </button>
        {canShare && (
          <button
            ref={shareRef}
            type="button"
            onClick={shareDay}
            aria-label={t("Dela dagen", "Share this day")}
            className={buttonClass("secondary", "min-h-11 px-4 text-13 font-bold")}
          >
            <IconSwap state={shareCopied ? "copied" : "share"}>{shareCopied ? <CheckIcon className="h-4 w-4" /> : <ShareIcon />}</IconSwap>
            {shareCopied ? t("Länk kopierad", "Link copied") : t("Dela", "Share")}
          </button>
        )}
        {/* While the link is being published the note holds Share's half,
            at its height, so the button lands where the words were and
            nothing below moves. */}
        {!canShare && sharePendingNote && (
          <p role="status" className="flex min-h-11 items-center justify-center px-2 text-center text-13 leading-snug text-parranda-ink-meta">
            {sharePendingNote}
          </p>
        )}
        {copyText}
      </div>
      {nextDayHref && (
        <a href={nextDayHref} data-next-day="" className={buttonClass("quiet", "min-h-11 self-start px-0 text-15 underline underline-offset-2")}>
          {t("Planera en dag till här", "Plan another day here")}
        </a>
      )}
      {nextTripDay && (
        <button type="button" onClick={nextTripDay.open} data-next-trip-day="" className={buttonClass("secondary", "min-h-11 self-start px-4 text-15")}>
          {nextTripDay.label}<ChevronRightIcon className="h-4 w-4" />
        </button>
      )}
      {/* One live region, always mounted, so the note is announced when
          Share answers or becomes unavailable while the day is open (a status
          region, as before this layout). Empty, it takes no room. */}
      <p role="status" className="text-13 leading-snug text-parranda-ink-meta empty:-mt-2">
        {sharingNote}
      </p>
      {saveError && (
        <p role="status" className="text-13 leading-snug text-parranda-ink-muted">
          {saveError}
        </p>
      )}
    </section>
  );
}

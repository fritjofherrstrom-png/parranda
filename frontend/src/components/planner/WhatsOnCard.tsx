/**
 * The day's own few from what is on: at most four rows inside the Live card,
 * and the way to all of them. A row leads to the page it was read from; its
 * one button puts the event in the day, or takes it out again.
 */
import { useEffect, useRef, useState, type Ref } from "react";
import { CATEGORY_WORDS, checkedWords, chooseForCard, clockOn, emptyDayWords, eventsOn, onDayWords, openWords, priceWords, readSources, ticketWords, untilWords,
  type WhatsOnAnswer, type WhatsOnClock, type WhatsOnEvent } from "../../lib/whats-on.mjs";
import { walkingLegDistanceLabel } from "../../lib/route-context-view.mjs";
import { CheckIcon, ChevronRightIcon, ExternalIcon, PlusIcon } from "../shared/icons";
import { RingMark } from "../shared/RingMark";
import { buttonClass, choiceOff, dataLine, pressable, pressRow } from "../shared/ui";
import type { Lang, Translate } from "./copy";

/** Chinese, Japanese and Korean have no spaces to wrap at. */
const WRAPS_ANYWHERE = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;

/** How the day on screen takes an event in; null while it cannot. */
export type WhatsOnPlanning = {
  isInDay: (event: WhatsOnEvent) => boolean;
  canJoin: (event: WhatsOnEvent) => boolean;
  /** The day holds as many events as it can. */
  full: boolean;
  onToggle: (event: WhatsOnEvent) => void;
} | null;

/** One event. The whole row opens its page; the title is the link. The button at its end is the day's. */
export function WhatsOnRow({ t, lang, event, dayIso, compact = false, planning = null, onOpenPage }: {
  t: Translate;
  lang: Lang;
  event: WhatsOnEvent;
  dayIso: string;
  /** The card's row: a word where there is no clock, and no source line. */
  compact?: boolean;
  planning?: WhatsOnPlanning;
  onOpenPage?: () => void;
}) {
  const running = event.kind === "running";
  const distance = event.distance_km === null ? "" : walkingLegDistanceLabel(event.distance_km, lang);
  const until = running ? untilWords(event, dayIso, lang) : "";
  const clocked = Boolean(event.time) && !running;
  const place = event.venue || event.address;
  const screening = event.category === "film" && clocked ? [event.title, event.time, place].filter(Boolean).join(", ") : undefined;
  const item = screening ?? event.title;
  const lastWord = event.title.lastIndexOf(" ") + 1;
  const source = place?.startsWith(event.source_label) ? "" : event.source_label;
  const facts = compact ? [] : [event.category !== "other" && CATEGORY_WORDS[event.category][lang], priceWords(event.price, lang), source, checkedWords(event.checked_at, lang)];
  const tickets = ticketWords(event.tickets, lang);
  const inDay = Boolean(planning?.isInDay(event));
  const joins = inDay || Boolean(planning && !planning.full && planning.canJoin(event));
  const timed = clocked || compact;
  return (
    <li data-event-row={event.id} data-row="" className={`relative min-w-0 border-t-line border-parranda-live/15 py-2.5 wrap-anywhere ${pressRow} ${timed ? `grid items-baseline gap-x-3 ${joins ? "grid-cols-[3.5rem_minmax(0,1fr)_2.75rem]" : "grid-cols-[3.5rem_minmax(0,1fr)]"}` : joins ? "grid grid-cols-[minmax(0,1fr)_2.75rem] items-baseline gap-x-3" : ""}`}>
      {clocked ? (
        <p className="type-data flex flex-col leading-tight">
          <span className="text-15 font-bold text-parranda-live">{event.time}</span>
          {event.end_time && <span className="text-13 text-parranda-ink-meta"><span className="sr-only">{t(" till ", " until ")}</span><span aria-hidden="true">–</span>{event.end_time}</span>}
        </p>
      ) : compact && (
        <p className="type-data text-13 leading-tight text-parranda-ink-meta">{running ? t("pågår", "running") : t("tid saknas", "no time")}</p>
      )}
      <div className="flex min-w-0 flex-col gap-0.5">
        <a href={event.url} aria-label={screening} target="_blank" rel="noopener noreferrer" onClick={onOpenPage}
          className="line-clamp-2 text-15 font-bold leading-snug text-parranda-ink no-underline transition-colors duration-150 ease-out after:absolute after:inset-0 after:content-[''] hover:text-parranda-live focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-parranda-live">
          {/* The mark stays on the last word's line, never alone on one of its own. */}
          {event.title.slice(0, lastWord)}<span className={event.title.length - lastWord < 24 && !WRAPS_ANYWHERE.test(event.title) ? "whitespace-nowrap" : ""}>{event.title.slice(lastWord)}<ExternalIcon className="ml-1 inline-block h-3.5 w-3.5 align-baseline text-parranda-ink-meta" /></span>
        </a>
        {until && <p className={dataLine}>{until}</p>}
        {(place || distance || tickets) && <p className={dataLine}>
          {place}{place && distance ? " · " : ""}{distance && <span className="whitespace-nowrap font-semibold text-parranda-live">{distance}</span>}
          {tickets && <>{place || distance ? " · " : ""}<span className="font-semibold text-parranda-ink">{tickets}</span></>}
        </p>}
        {facts.some(Boolean) && <p className={dataLine}>{facts.filter(Boolean).join(" · ")}</p>}
      </div>
      {planning && joins && (
        // Above the row's own link, which covers all of it.
        <button type="button" data-event-plan={inDay ? "in" : "out"} onClick={() => planning.onToggle(event)}
          aria-label={inDay ? t(`Ta bort ${item} ur dagen`, `Remove ${item} from the day`) : t(`Lägg in ${item} i dagen`, `Add ${item} to the day`)}
          className={`relative z-(--p-z-raised) flex h-11 w-11 items-center justify-center self-center rounded-parranda-btn ${inDay ? `bg-parranda-live text-parranda-on-live ${pressable}` : choiceOff}`}>
          {inDay ? <CheckIcon className="h-4 w-4" /> : <PlusIcon className="h-4 w-4" />}
        </button>
      )}
    </li>
  );
}

export interface WhatsOnCardProps {
  t: Translate;
  lang: Lang;
  answer: WhatsOnAnswer;
  searching: boolean;
  /** "i Lissabon", or "nära dig". */
  where: string;
  dayIso: string;
  clock: WhatsOnClock;
  interests: string[];
  planning: WhatsOnPlanning;
  openRef: Ref<HTMLButtonElement>;
  onOpen: () => void;
}

export default function WhatsOnCard({ t, lang, answer, searching, where, dayIso, clock, interests, planning, openRef, onOpen, beside }: WhatsOnCardProps & {
  /** The day's own events stand above: only the way to the calendars is left to show. */
  beside: boolean;
}) {
  // The Live card around it renders every minute, so what has begun leaves by itself.
  const { now, todayIso } = clock();
  // Until the reader has seen the card its picks may get better as calendars
  // come in; after that only empty places are filled.
  const list = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (seen || !list.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) setSeen(true); });
    observer.observe(list.current);
    return () => observer.disconnect();
  }, [seen]);
  const last = useRef<{ dayIso: string; ids: string[] }>({ dayIso, ids: [] });
  const onDay = eventsOn(answer.events, dayIso);
  const rows = chooseForCard(onDay, { interests, clock: clockOn(dayIso, now), kept: seen && last.current.dayIso === dayIso ? last.current.ids : [] });
  useEffect(() => { last.current = { dayIso, ids: rows.map((event) => event.id) }; });

  return (
    <div ref={list} data-whats-on-card="" className={`${beside ? "mt-1" : "mt-4"} flex flex-col`}>
      {rows.length > 0 ? (
        <ul className="flex flex-col">
          {rows.map((event) => <WhatsOnRow key={event.id} t={t} lang={lang} event={event} dayIso={dayIso} planning={planning} compact />)}
        </ul>
      ) : !beside && (
        <p className="text-15 leading-relaxed text-parranda-ink-muted">
          {onDay.length > 0 ? t(`Det vi hittat ${onDayWords(dayIso, todayIso, lang)} har redan börjat.`, `What we found ${onDayWords(dayIso, todayIso, lang)} has already begun.`)
            : emptyDayWords({ dayIso, todayIso, read: readSources(answer.sources).read, searching, lang })}
        </p>
      )}
      <button ref={openRef} type="button" onClick={onOpen} className={buttonClass("secondary", "mt-3 min-h-11 max-w-full self-start py-2 pl-4 pr-3 text-left text-13")}>
        <span className="min-w-0 wrap-anywhere">{openWords({ total: onDay.length, shown: rows.length, where, dayIso, todayIso, lang })}</span>
        <ChevronRightIcon className="h-4 w-4 shrink-0" />
      </button>
      {searching && (rows.length > 0 || beside) && (
        <p role="status" className={`mt-3 flex items-center gap-2 ${dataLine}`}>
          <RingMark />{t("Letar vidare i stadens kalendrar", "Still looking through the city's calendars")}
        </p>
      )}
    </div>
  );
}

/**
 * WHAT'S ON: everything found for the traveller's own days, one day at a time.
 *
 * It reads a list and links to where each event was read; an event with an hour
 * and a place can be put in the day on screen. The list holds still while the
 * reader reads: events that arrive then wait behind a button. Focus, Escape and the scroll lock stay with the
 * planner, as for the Live sheet it takes the place of.
 */
import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { arrivedSince, CATEGORY_WORDS, categoryCounts, clockOn, datesBetween, dayLabel, emptyDayWords, eventsOn, filterEvents, firstRows,
  fullestDay, gatherScreenings, groupDay, groupWords, onDayWords, readSources, type WhatsOnAnswer, type WhatsOnCategory, type WhatsOnClock, type WhatsOnEvent } from "../../lib/whats-on.mjs";
import { capital, listed, tripDate } from "../../lib/trip-names.mjs";
import { walkingLegDistanceLabel } from "../../lib/route-context-view.mjs";
import { ChevronDownIcon, CloseIcon } from "../shared/icons";
import { RingMark } from "../shared/RingMark";
import { buttonClass, choiceOff, choiceOn, compactPillTarget, dataLine, pressRow } from "../shared/ui";
import type { Lang, Translate } from "./copy";
import { useLiveClock } from "./useLiveClock";
import { WhatsOnRow, type WhatsOnPlanning } from "./WhatsOnCard";

const PAGE = 30;
/** Fewer than this is read faster than it is searched. */
const SEARCH_FROM = 40;
const NAMED_SOURCES = 12;

/** A cinema's day as one line: its films, by the clock, when the reader opens it. */
function House({ house, events, lang, t, row }: { house: string; events: WhatsOnEvent[]; lang: Lang; t: Translate; row: (event: WhatsOnEvent) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const times = events.map((event) => event.time).filter(Boolean).sort();
  const span = times.length ? (times[0] === times.at(-1) ? times[0] : `${times[0]}–${times.at(-1)}`) : "";
  const km = events[0].distance_km === null ? "" : walkingLegDistanceLabel(events[0].distance_km, lang);
  return (
    <li data-row="" className="border-t-line border-parranda-live/15">
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}
        className={`flex min-h-14 w-full items-center justify-between gap-3 py-2.5 text-left ${pressRow}`}>
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="text-15 font-bold leading-snug text-parranda-ink">{house}</span>
          <span className={dataLine}>{[t(`${events.length} visningar`, `${events.length} screenings`), span, km].filter(Boolean).join(" · ")}</span>
        </span>
        <ChevronDownIcon className={`h-4 w-4 shrink-0 text-parranda-ink-meta transition-transform duration-200 ease-out ${open ? "rotate-180" : ""}`} />
      </button>
      {open && <ul id={id} className="mb-2 flex flex-col pl-3">{events.map(row)}</ul>}
    </li>
  );
}

export default function WhatsOnSheet({ t, lang, answer, searching, where, from, dayIso, clock, planning, onPlanDay, onLive, plannable, dialogRef, closeRef, onClose }: {
  t: Translate;
  lang: Lang;
  answer: WhatsOnAnswer;
  searching: boolean;
  /** "i Lissabon", or "nära dig". */
  where: string;
  /** What the distances are measured from. */
  from: string;
  /** The day on screen: where the guide opens. */
  dayIso: string;
  clock: WhatsOnClock;
  /** How the day on screen takes an event in; null while it cannot. */
  planning: WhatsOnPlanning;
  /** Another date can become the day on screen. */
  onPlanDay?: (dateIso: string) => void;
  /** The way to the day's own Live sheet, when it has something to open on. */
  onLive?: () => void;
  /** Some events there can become a stop in the day. */
  plannable: boolean;
  dialogRef: RefObject<HTMLDivElement | null>;
  closeRef: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}) {
  useLiveClock([]);
  const { now, todayIso } = clock();
  const dates = datesBetween(answer.from, answer.to);
  const [chosenDay, setChosenDay] = useState(dayIso);
  const day = dates.includes(chosenDay) ? chosenDay : dates[0];
  const [categories, setCategories] = useState<WhatsOnCategory[]>([]);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);
  // The list as the reader sees it. New events join it by themselves until the
  // reader has scrolled or opened something.
  const [reading, setReading] = useState(false);
  const [shown, setShown] = useState(answer.events);
  if (!reading && shown !== answer.events) setShown(answer.events);
  const list = useRef<HTMLDivElement>(null);
  const focusRow = useRef<number | null>(null);

  // A new list starts at its top, with everything found so far.
  const restart = () => { setReading(false); setLimit(PAGE); if (dialogRef.current) dialogRef.current.scrollTop = 0; };
  const openDay = (dateIso: string) => { setChosenDay(dateIso); restart(); };
  const toggle = (category: WhatsOnCategory) => {
    setCategories(categories.includes(category) ? categories.filter((other) => other !== category) : [...categories, category]);
    restart();
  };

  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Only the strip moves, never the page: the chosen day is kept in view.
    const row = strip.current, chosen = row?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (row && chosen) row.scrollLeft = chosen.offsetLeft - (row.clientWidth - chosen.offsetWidth) / 2;
  }, [day]);

  const filter = { categories, query };
  const onDay = eventsOn(shown, day);
  const rows = filterEvents(onDay, filter);
  const waiting = reading ? filterEvents(eventsOn(arrivedSince(shown, answer.events), day), filter).length : 0;
  // Fourteen films at one cinema are one line, unless the reader looks for one of them.
  const gathered = groupDay(rows, clockOn(day, now)).map(({ key, events }) => ({ key, events: query ? events.map((event) => ({ event, house: undefined, events: undefined })) : gatherScreenings(events) }));
  const lines = gathered.reduce((total, group) => total + group.events.length, 0);
  const groups = firstRows(gathered, limit);
  const here = day === dayIso ? planning : null;
  const joinable = here ? rows.some((event) => !here.isInDay(event) && here.canJoin(event)) : false;
  const row = (event: WhatsOnEvent) => <WhatsOnRow key={event.id} t={t} lang={lang} event={event} dayIso={day} planning={here} onOpenPage={() => setReading(true)} />;
  const chips = categoryCounts(onDay, categories);
  const { names, read, unread } = readSources(answer.sources);
  const fullest = fullestDay(answer.events, dates, day);
  const when = onDayWords(day, todayIso, lang);
  const events = (total: number) => t(`${total} ${total === 1 ? "händelse" : "händelser"}`, `${total} ${total === 1 ? "event" : "events"}`);
  const count = rows.length !== onDay.length ? t(`${rows.length} av ${events(onDay.length)} ${when}`, `${rows.length} of ${events(onDay.length)} ${when}`) : `${events(onDay.length)} ${when}`;
  // The colour is the place's, not its preposition's; "nära dig" is a place in itself.
  const preposition = where.match(/^in? /)?.[0] ?? "";
  const longDate = (dateIso: string) => tripDate(dateIso, lang, { weekday: "long", day: "numeric", month: "long" });

  // The button that was pressed goes away or moves: the first new row takes focus.
  useEffect(() => {
    if (focusRow.current === null) return;
    list.current?.querySelectorAll<HTMLElement>("[data-row]")[focusRow.current]?.querySelector<HTMLElement>("a, button")?.focus();
    focusRow.current = null;
  }, [limit, shown, day, categories, query]);

  // A row whose event begins moves to the end of the list, and its focus with it.
  const focusedEvent = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!focusedEvent.current || document.activeElement !== document.body) return;
    const row = [...list.current?.querySelectorAll<HTMLElement>("[data-event-row]") ?? []].find((item) => item.dataset.eventRow === focusedEvent.current);
    row?.querySelector("a")?.focus({ preventScroll: true });
  });

  const chip = (active: boolean) => `${compactPillTarget} shrink-0 gap-1.5 px-3 ${active ? choiceOn : choiceOff}`;
  const readAt = answer.updated_at ? new Date(answer.updated_at) : null;
  const readToday = readAt?.toDateString() === new Date().toDateString();
  const readWords = readAt?.toLocaleString(lang === "sv" ? "sv-SE" : "en-GB", { hour: "2-digit", minute: "2-digit", ...(readToday ? {} : { day: "numeric", month: "short" }) });

  return (
    <div className="fixed inset-0 z-(--p-z-sheet)">
      <div aria-hidden="true" onClick={onClose} className="live-sheet-scrim absolute inset-0 bg-parranda-scrim backdrop-blur-[2px]" />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="whatsOnTitle"
        tabIndex={-1}
        onScroll={(event) => { if (!reading && event.currentTarget.scrollTop > 24) setReading(true); }}
        className="live-sheet-panel absolute inset-x-0 bottom-0 h-[85dvh] overflow-y-auto scroll-pt-44 rounded-t-3xl border-t-line border-parranda-line-faint bg-parranda-paper px-5 pb-8 shadow-sheet wrap-anywhere sm:inset-x-auto sm:bottom-6 sm:left-1/2 sm:w-full sm:max-w-xl sm:-translate-x-1/2 sm:rounded-3xl sm:border-line sm:px-7"
      >
        <div className="sticky top-0 z-(--p-z-raised) -mx-5 bg-parranda-paper px-5 pb-2 pt-4 sm:-mx-7 sm:px-7">
          <div className="flex justify-center sm:hidden" aria-hidden="true">
            <span className="h-1 w-11 rounded-full bg-parranda-line" />
          </div>
          <div className="mt-3 flex items-center justify-between gap-3">
            <h3 id="whatsOnTitle" className="type-title min-w-0 text-2xl text-parranda-ink">
              {t("Det händer", "What's on")} {preposition}<em className="not-italic text-parranda-live">{where.slice(preposition.length)}</em>
            </h3>
            <button ref={closeRef} type="button" aria-label={t("Stäng", "Close")} onClick={onClose}
              className={buttonClass("secondary", "h-11 w-11 shrink-0")}>
              <CloseIcon />
            </button>
          </div>
          <div ref={strip} role="group" aria-label={t("Dag", "Day")} className="relative -mx-5 mt-2 flex gap-1 overflow-x-auto px-5 py-1 [scrollbar-width:none] sm:-mx-7 sm:px-7">
            {dates.map((date) => {
              const total = eventsOn(answer.events, date).length;
              return (
                <button key={date} type="button" aria-pressed={date === day} onClick={() => openDay(date)} aria-label={`${dayLabel(date, lang)}, ${events(total)}`}
                  className={`flex min-h-14 min-w-11 flex-1 flex-col items-center justify-center rounded-parranda-btn px-1 leading-tight ${date === day ? choiceOn : choiceOff}`}>
                  <span className="text-13">{capital(tripDate(date, lang, { weekday: "short" }))}</span>
                  <span className="type-data text-15 font-bold">{Number(date.slice(8))}</span>
                  <span className="type-data text-11">{total}</span>
                </button>
              );
            })}
          </div>
          {waiting > 0 && (
            <button type="button" onClick={() => { focusRow.current = 0; setShown(answer.events); restart(); }}
              aria-label={t(`Visa ${waiting} till`, `Show ${waiting} more`)}
              className={buttonClass("live", "absolute left-1/2 top-full mt-2 min-h-11 -translate-x-1/2 px-4 text-13 shadow-card")}>
              {t(`${waiting} till`, `${waiting} more`)}
            </button>
          )}
        </div>

        {(chips.length > 1 || categories.length > 0) && (
          <div role="group" aria-label={t("Typ av händelse", "Kind of event")} className="-mx-5 mt-1 flex gap-2 overflow-x-auto px-5 py-1 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0">
            <button type="button" aria-pressed={categories.length === 0} onClick={() => { setCategories([]); restart(); }} className={chip(categories.length === 0)}>
              {t("Allt", "All")}
            </button>
            {chips.map(({ category, count: total }) => (
              <button key={category} type="button" aria-pressed={categories.includes(category)} onClick={() => toggle(category)} className={chip(categories.includes(category))}>
                {CATEGORY_WORDS[category][lang]} <span className="type-data">{total}</span>
              </button>
            ))}
          </div>
        )}
        {/* One long day keeps the field on them all, so it never leaves the reader who empties it. */}
        {(query || dates.some((date) => eventsOn(shown, date).length > SEARCH_FROM)) && (
          <input type="search" value={query} aria-label={t("Sök bland dagens händelser", "Search the day's events")} autoComplete="off" enterKeyHint="search" maxLength={80}
            onChange={(event) => { setQuery(event.target.value); setLimit(PAGE); }}
            placeholder={t("Sök på namn eller plats", "Search by name or venue")}
            className="mt-2 min-h-11 w-full rounded-parranda-btn bg-parranda-fill px-3 text-base text-parranda-ink placeholder:text-parranda-ink-muted" />
        )}

        <div ref={list} onFocus={(event) => { focusedEvent.current = event.target.closest<HTMLElement>("[data-event-row]")?.dataset.eventRow; }} className="mt-3 flex flex-col gap-5">
          {(onDay.length > 0 || searching) && <p role="status" className={`flex items-center gap-2 ${dataLine}`}>
            {searching && <RingMark />}
            <span>{[onDay.length > 0 && count, searching && t("letar vidare i stadens kalendrar", "still looking through the city's calendars")].filter(Boolean).join(", ")}</span>
          </p>}
          {joinable && <p className={`-mt-3 ${dataLine}`}>
            {here!.full ? t("Dagen har redan tre evenemang. Ta bort ett för att lägga in ett nytt.", "The day already holds three events. Remove one to add another.")
              : t("Plusset lägger in evenemanget i dagen, på rätt klockslag.", "The plus puts the event in your day, at its own hour.")}
          </p>}
          {day !== dayIso && onPlanDay && onDay.length > 0 && (
            <button type="button" onClick={() => onPlanDay(day)} className={buttonClass("secondary", "-mt-2 min-h-11 self-start px-4 text-left text-13")}>
              {t(`Planera ${longDate(day)}`, `Plan ${longDate(day)}`)}
            </button>
          )}
          {groups.map((group) => (
            <section key={group.key} aria-label={groupWords(group.key, lang)}>
              <h4 className="mb-1.5 text-15 font-bold text-parranda-ink">{groupWords(group.key, lang)}</h4>
              <ul className="flex flex-col">
                {group.events.map((line) => line.event ? row(line.event)
                  : <House key={`${line.house} ${day}`} house={line.house!} events={line.events!} lang={lang} t={t} row={row} />)}
              </ul>
            </section>
          ))}
          {lines > limit && (
            <button type="button" onClick={() => { focusRow.current = limit; setReading(true); setLimit(limit + PAGE); }} className={buttonClass("secondary", "min-h-11 px-4 text-15")}>
              {t(`Visa fler, ${lines - limit} kvar`, `Show more, ${lines - limit} left`)}
            </button>
          )}
          {rows.length === 0 && (
            <div className="flex flex-col items-start gap-3">
              <p className="text-15 leading-relaxed text-parranda-ink-soft">
                {onDay.length > 0 ? t(`Inget av det vi hittat ${when} passar det du valt.`, `Nothing we found ${when} matches your choices.`)
                  : emptyDayWords({ dayIso: day, todayIso, read, searching, lang })}
              </p>
              {onDay.length > 0 ? (
                <button type="button" onClick={() => { focusRow.current = 0; setCategories([]); setQuery(""); restart(); }} className={buttonClass("secondary", "min-h-11 px-4 text-13")}>
                  {t(`Visa alla ${onDay.length}`, `Show all ${onDay.length}`)}
                </button>
              ) : fullest && (
                <button type="button" onClick={() => { focusRow.current = 0; openDay(fullest.date); }} className={buttonClass("secondary", "min-h-11 px-4 text-left text-13")}>
                  {`${t("Se", "See")} ${longDate(fullest.date)}, ${events(fullest.count)}`}
                </button>
              )}
            </div>
          )}
        </div>

        <footer className="mt-6 flex flex-col items-start gap-2 border-t-line border-parranda-line-faint pt-4 text-13 leading-relaxed text-parranda-ink-meta">
          {names.length > 0 && <p>
            {t("Läst: ", "Read: ")}
            {names.length > NAMED_SOURCES ? `${names.slice(0, NAMED_SOURCES).join(", ")} ${t(`och ${names.length - NAMED_SOURCES} till`, `and ${names.length - NAMED_SOURCES} more`)}`
              : listed(names, t("och", "and"))}.
            {readWords && ` ${t(`Senast ${readWords}.`, `Last read ${readWords}.`)}`}
          </p>}
          {unread > 0 && <p>{unread === 1 ? t("En kalender gick inte att läsa.", "One calendar could not be read.") : t(`${unread} kalendrar gick inte att läsa.`, `${unread} calendars could not be read.`)}</p>}
          <p>{t(`Det kan hända mer än det här. Kolla tiden på sidan innan du går. Avstånd fågelvägen från ${from}.`, `There may be more on than this. Check the time on the page before you go. Distances in a straight line from ${from}.`)}</p>
          {onLive && <button type="button" onClick={onLive} className={buttonClass("secondary", "min-h-11 px-4 text-left text-13")}>
            {plannable ? t("Se händelser som kan bli ett stopp i dagen", "See events that can become a stop in the day")
              : t(`Utforska live ${where}`, `Explore live ${where}`)}
          </button>}
        </footer>
      </div>
    </div>
  );
}

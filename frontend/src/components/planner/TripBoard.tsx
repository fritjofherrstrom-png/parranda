/**
 * The whole trip, first on the page: one short line per day with a station per
 * stop, the places' names, and how far the day walks. Every day is one tap
 * away. Days still to come say in words where they stand.
 */
import { stopTitleText } from "../../../../shared/readable-name.mjs";
import type { SavedEntry } from "../../lib/anywhere-storage.mjs";
import { countWord } from "../../lib/day-summary.mjs";
import { capital, tripDate as format, tripDayName, tripPlace as shortPlace, tripTitle } from "../../lib/trip-names.mjs";
import { walkingDistanceLabel } from "../../lib/route-context-view.mjs";
import { stopsOf } from "../../lib/trip-compose.mjs";
import type { Trip } from "../../lib/trip-store.mjs";
import { RingMark } from "../shared/RingMark";
import { buttonClass, pressRow } from "../shared/ui";
import type { Lang, Translate } from "./copy";

const listed = (words: string[], and: string) => words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} ${and} ${words.at(-1)}`;

/** Places on more than one day, by name. */
function repeatedPlaces(entries: (SavedEntry | null)[], lang: Lang) {
  const seen = new Map<string, { name: string; days: number }>();
  for (const entry of entries) for (const stop of stopsOf(entry)) {
    if (!stop?.id || stop.is_live_event === true) continue;
    const row = seen.get(stop.id) ?? { name: stopTitleText(stop, lang), days: 0 };
    seen.set(stop.id, { ...row, days: row.days + 1 });
  }
  return [...seen.values()].filter((row) => row.days > 1 && row.name);
}

export default function TripBoard({ t, lang, trip, entries, others, currentDate, building, running, problem, offer, isPast, onOpen, onRetry, onRemove, onApply }: {
  t: Translate;
  lang: Lang;
  trip: Trip;
  /** The day built for each of the trip's dates. */
  entries: (SavedEntry | null)[];
  /** The trips stored on this device. */
  others: Trip[];
  currentDate: string | null;
  /** The date being built now, on screen or behind it. */
  building: string | null;
  running: boolean;
  problem: "full" | "unsaved" | null;
  offer: { change: string[]; keep: string[] } | null;
  isPast: (dateIso: string) => boolean;
  onOpen: (dateIso: string) => void;
  /** Build what is missing: what waits, and what could not be built. */
  onRetry: () => void;
  onRemove: (id: string) => void;
  onApply: (dates: string[]) => void;
}) {
  const dates = trip.days.map((day) => day.dateIso);
  const name = (dateIso: string) => tripDayName(dateIso, dates, lang);
  const built = entries.filter(Boolean) as SavedEntry[];
  const kmOf = (entry: SavedEntry) => entry.safeResponse?.days?.[0]?.primary_route?.estimated_km;
  const stops = built.reduce((sum, entry) => sum + stopsOf(entry).length, 0);
  const km = built.reduce((sum, entry) => sum + (Number.isFinite(kmOf(entry)) ? kmOf(entry) : 0), 0);
  // A day gone by is not waiting for anything.
  const gone = trip.days.map((day, index) => !entries[index] && isPast(day.dateIso));
  const failed = trip.days.filter((day) => day.miss && day.miss !== "removed" && !isPast(day.dateIso));
  const left = trip.days.filter((day, index) => !failed.includes(day) && !isPast(day.dateIso) && (!entries[index] || day.again));
  const totals = stops > 0 ? `${t(`${stops} stopp`, `${stops} ${stops === 1 ? "stop" : "stops"}`)}, ${walkingDistanceLabel(km, lang)}` : "";
  const status = building
    ? t(`Bygger ${name(building)}, dag ${dates.indexOf(building) + 1} av ${dates.length}.`, `Building ${name(building)}, day ${dates.indexOf(building) + 1} of ${dates.length}.`)
    : built.length === dates.length && !left.length && !failed.length ? t("Resan är klar.", "Your trip is ready.")
    : built.length === dates.length ? t(`Alla ${countWord(dates.length, lang)} dagar finns, men inte alla med de nya valen.`, `All ${countWord(dates.length, lang)} days are here, but not all with the new choices.`)
    : built.length === 0 ? t("Ingen dag är klar än.", "No day is ready yet.")
    : built.length === 1 ? t(`En av ${countWord(dates.length, lang)} dagar är klar.`, `One of ${countWord(dates.length, lang)} days is ready.`)
    : t(`${capital(countWord(built.length, lang))} av ${countWord(dates.length, lang)} dagar är klara.`, `${capital(countWord(built.length, lang))} of ${countWord(dates.length, lang)} days are ready.`);
  const repeated = repeatedPlaces(entries, lang);
  const repeatedNames = listed(repeated.slice(0, 3).map((row) => row.name), t("och", "and"));

  return (
    <section data-trip-board="" aria-labelledby="tripTitle" className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 id="tripTitle" className="type-display text-3xl leading-none text-parranda-ink wrap-anywhere">{tripTitle(trip, lang)}</h2>
        <p className="type-data flex flex-wrap items-center gap-x-2 text-15 text-parranda-ink-muted">
          <span role="status" className="inline-flex items-center gap-2">
            {(building || running) && <RingMark className="h-3.5 w-3.5 shrink-0" />}
            {status}
          </span>
          {totals && <span>{totals}</span>}
        </p>
      </div>
      {problem === "unsaved" && <p role="status" className="text-13 leading-snug text-parranda-ink-soft">
        {t("Resan kunde inte sparas på den här enheten. Frigör utrymme eller tillåt lagring.", "The trip couldn't be saved on this device. Free up space or allow storage.")}
      </p>}
      {problem === "full" && (
        <div role="status" className="flex flex-col gap-1 text-15 text-parranda-ink-soft">
          <p>{t("Du har redan tre sparade resor. Ta bort en för att planera den här.", "You already have three saved trips. Remove one to plan this one.")}</p>
          {others.map((other) => (
            <button key={other.id} type="button" onClick={() => onRemove(other.id)} className={buttonClass("secondary", "min-h-11 self-start px-4 text-13")}>
              {t(`Ta bort resan till ${shortPlace(other)}, ${format(other.days[0].dateIso, lang, { day: "numeric", month: "long" })}`,
                `Remove the trip to ${shortPlace(other)}, ${format(other.days[0].dateIso, lang, { day: "numeric", month: "long" })}`)}
            </button>
          ))}
        </div>
      )}
      {problem !== "full" && (
        <ol className="flex flex-col">
          {trip.days.map((day, index) => {
            const entry = entries[index];
            const own = stopsOf(entry);
            const now = building === day.dateIso;
            const current = currentDate === day.dateIso;
            const names = own.map((stop) => stopTitleText(stop, lang)).filter(Boolean).join("\u00a0· ");
            const state = now ? (entry ? t("Byggs om …", "Rebuilding …") : t("Byggs nu …", "Building now …"))
              : gone[index] || (!entry && day.miss === "removed") ? t("Inte planerad", "Not planned")
              : failed.includes(day) ? (entry ? t("Kunde inte byggas om", "Couldn't be rebuilt") : t("Kunde inte byggas", "Couldn't be built"))
              : left.includes(day) ? t("Väntar", "Waiting") : "";
            const content = <>
              <span className="flex w-12 shrink-0 flex-col">
                <span className="text-15 font-bold leading-tight text-parranda-ink">{capital(format(day.dateIso, lang, { weekday: "short" }))}</span>
                <span className="type-data text-13 text-parranda-ink-meta">{format(day.dateIso, lang, { day: "numeric", month: "short" })}</span>
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-1.5">
                <span className="flex min-h-5 items-center gap-3">
                  {own.length > 0 && (
                    <span aria-hidden="true" className="relative flex h-3 w-24 shrink-0 items-center justify-between">
                      <span className={`absolute inset-x-1 top-1/2 h-1 -translate-y-1/2 ${day.again ? "bg-parranda-line-firm" : "bg-parranda-ember"}`} />
                      {own.map((stop, at) => <span key={stop?.id ?? at} className={`relative h-3 w-3 rounded-full border-[2.5px] border-parranda-ink ${current ? "bg-parranda-ink" : "bg-parranda-paper"}`} />)}
                    </span>
                  )}
                  <span className="type-data text-13 text-parranda-ink-meta">
                    {[own.length > 0 && t(`${own.length} stopp`, `${own.length} ${own.length === 1 ? "stop" : "stops"}`), entry && walkingDistanceLabel(kmOf(entry), lang), state].filter(Boolean).join(", ")}
                  </span>
                </span>
                {names && <span className="line-clamp-2 text-15 leading-snug text-parranda-ink-soft wrap-anywhere">{names}</span>}
              </span>
            </>;
            const row = "flex w-full items-start gap-3 rounded-parranda-btn px-3 py-3 text-left";
            return (
              <li key={day.dateIso} className="border-t-line border-parranda-line-faint first:border-t-0 -mx-3">
                {entry
                  ? <button type="button" onClick={() => onOpen(day.dateIso)} aria-current={current ? "date" : undefined}
                      className={`${row} min-h-11 ${pressRow} ${current ? "bg-parranda-fill" : "hover:bg-parranda-fill-faint"}`}>{content}</button>
                  : <div aria-current={current ? "date" : undefined} className={row}>{content}</div>}
              </li>
            );
          })}
        </ol>
      )}
      {repeated.length > 0 && (
        <p className="text-pretty text-13 leading-snug text-parranda-ink-muted">
          {repeated.length === 1
            ? t(`${repeatedNames} är med på ${countWord(repeated[0].days, lang)} dagar.`, `${repeatedNames} is on ${countWord(repeated[0].days, lang)} days.`)
            : repeated.length <= 3 ? t(`${repeatedNames} är med på flera dagar.`, `${repeatedNames} are on several days.`)
            : t(`${capital(countWord(repeated.length, lang))} platser är med på flera dagar.`, `${capital(countWord(repeated.length, lang))} places are on several days.`)}
        </p>
      )}
      {problem !== "full" && !running && !building && (failed.length > 0 || left.length > 0) && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {failed.length > 0 && <p className="text-15 text-parranda-ink-soft">
            {t(`${capital(listed(failed.map((day) => name(day.dateIso)), "och"))} kunde inte byggas.`, `${capital(listed(failed.map((day) => name(day.dateIso)), "and"))} couldn't be built.`)}
          </p>}
          <button type="button" onClick={onRetry} className={buttonClass("secondary", "min-h-11 px-4 text-13")}>
            {failed.length > 0 ? t("Försök igen", "Try again") : t("Fortsätt planera", "Continue planning")}
          </button>
        </div>
      )}
      {offer && !building && !running && (
        <div className="flex flex-col items-start gap-1">
          <button type="button" onClick={() => onApply(offer.change)} className={buttonClass("secondary", "min-h-11 px-4 text-13")}>
            {t("Använd samma val för de andra dagarna", "Use the same choices for the other days")}
          </button>
          {offer.keep.length > 0 && <p className="text-13 leading-snug text-parranda-ink-muted">
            {t(`${capital(listed(offer.keep.map(name), "och"))} har du själv sparat eller ändrat och lämnas som ${offer.keep.length === 1 ? "den" : "de"} är.`,
              `${capital(listed(offer.keep.map(name), "and"))} ${offer.keep.length === 1 ? "is a day you saved or changed yourself, and is left as it is" : "are days you saved or changed yourself, and are left as they are"}.`)}
          </p>}
        </div>
      )}
    </section>
  );
}

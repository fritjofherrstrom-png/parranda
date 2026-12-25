/**
 * Saved days — navigation, not content, so it comes last on the page. Days in
 * the same place stand together in date order. Each row restores a labelled
 * snapshot; the next free day there is one tap away.
 */
import type { SavedEntry } from "../../lib/anywhere-storage.mjs";
import { liveDateLabel } from "../../lib/live-event-query.mjs";
import { nextDayHref, savedDaysByPlace } from "../../lib/trip-days.mjs";
import { tripEntries, type Trip } from "../../lib/trip-store.mjs";
import { tripTitle } from "../../lib/trip-names.mjs";
import { CloseIcon } from "../shared/icons";
import { buttonClass, Eyebrow } from "../shared/ui";
import type { Lang, Translate } from "./copy";

export default function SavedDays({
  t,
  lang,
  savedDays,
  trips,
  restoreEntry,
  removeSavedDay,
  removeTrip,
}: {
  t: Translate;
  lang: Lang;
  savedDays: SavedEntry[];
  /** The trips on this device: each is one row, its days open from its board. */
  trips: Trip[];
  restoreEntry: (entry: SavedEntry) => void;
  removeSavedDay: (id: string) => void;
  removeTrip: (id: string) => void;
}) {
  const inTrips = new Set(trips.flatMap((trip) => trip.days.map((day) => day.entryId)));
  const loose = savedDays.filter((entry) => !inTrips.has(entry.id));
  return (
    <section className="border-t-line border-parranda-line-faint pt-3">
      <Eyebrow className="py-1">{t("Sparade dagar", "Saved days")}</Eyebrow>
      {trips.map((trip) => {
        const first = tripEntries(trip, savedDays).find(Boolean);
        const title = tripTitle(trip, lang);
        const from = liveDateLabel(trip.days[0].dateIso, lang);
        const words = <span><span className="font-bold">{title}</span><span className="text-parranda-ink-meta"> · {t(`från ${from}`, `from ${from}`)}</span></span>;
        return (
          <div key={trip.id} data-saved-trip="" className="flex items-center gap-2 border-t-line border-parranda-line-faint first-of-type:border-t-0">
            {first ? <button type="button" onClick={() => restoreEntry(first)}
              className="inline-flex min-h-11 flex-1 items-center py-1 text-left text-15 text-parranda-ink transition hover:text-parranda-clay">
              {words}
            </button> : <span className="inline-flex min-h-11 flex-1 items-center py-1 text-15 text-parranda-ink">{words}</span>}
            <button type="button" onClick={() => removeTrip(trip.id)} aria-label={`${t("Ta bort", "Remove")}: ${title}, ${from}`}
              className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-parranda-btn text-parranda-ink-meta transition hover:bg-parranda-fill hover:text-parranda-ink">
              <CloseIcon />
            </button>
          </div>
        );
      })}
      {savedDaysByPlace(loose).map((group) => {
        const next = nextDayHref(group.days.at(-1), savedDays, lang);
        return (
          <div key={group.key} className="border-t-line border-parranda-line-faint first-of-type:border-t-0">
            <ul className="flex flex-col">
              {group.days.map((entry) => (
                <li key={entry.id} className="flex items-center gap-2 border-t-line border-parranda-line-faint first:border-t-0">
                  <button
                    type="button"
                    onClick={() => restoreEntry(entry)}
                    className="inline-flex min-h-11 flex-1 items-center py-1 text-left text-15 text-parranda-ink transition hover:text-parranda-clay"
                  >
                    {/* One run of text, so the space before the date is neither lost to the flex row nor to a screen reader. */}
                    <span>
                      <span className="font-bold">{entry.label}</span>
                      {entry.dateIso && <span className="text-parranda-ink-meta"> · {liveDateLabel(entry.dateIso, lang)}</span>}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => removeSavedDay(entry.id)}
                    aria-label={t("Ta bort", "Remove")}
                    className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-parranda-btn text-parranda-ink-meta transition hover:bg-parranda-fill hover:text-parranda-ink"
                  >
                    <CloseIcon />
                  </button>
                </li>
              ))}
            </ul>
            {next && <a href={next} className={buttonClass("quiet", "min-h-11 px-0 text-13 underline underline-offset-2")}>{t("Planera en dag till här", "Plan another day here")}</a>}
          </div>
        );
      })}
    </section>
  );
}

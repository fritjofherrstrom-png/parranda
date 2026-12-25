/**
 * Saved days — navigation, not content, so it comes last on the page. Days in
 * the same place stand together in date order. Each row restores a labelled
 * snapshot; the next free day there is one tap away.
 */
import type { SavedEntry } from "../../lib/anywhere-storage.mjs";
import { liveDateLabel } from "../../lib/live-event-query.mjs";
import { nextDayHref, savedDaysByPlace } from "../../lib/trip-days.mjs";
import { CloseIcon } from "../shared/icons";
import { buttonClass, Eyebrow } from "../shared/ui";
import type { Lang, Translate } from "./copy";

export default function SavedDays({
  t,
  lang,
  savedDays,
  restoreEntry,
  removeSavedDay,
}: {
  t: Translate;
  lang: Lang;
  savedDays: SavedEntry[];
  restoreEntry: (entry: SavedEntry) => void;
  removeSavedDay: (id: string) => void;
}) {
  return (
    <section className="border-t-line border-parranda-line-faint pt-3">
      <Eyebrow className="py-1">{t("Sparade dagar", "Saved days")}</Eyebrow>
      {savedDaysByPlace(savedDays).map((group) => {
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

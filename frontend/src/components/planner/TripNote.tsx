/**
 * The reader's other saved days in the same place, said once above the line:
 * which days this one steers clear of, any place it still shares with them,
 * and one tap to allow them again.
 */
import { stopTitleText } from "../../../../shared/readable-name.mjs";
import type { SavedEntry } from "../../lib/anywhere-storage.mjs";
import { plannedPlaceIds } from "../../lib/trip-days.mjs";
import { busyButton, inlineLinkTarget } from "../shared/ui";
import type { Lang, Translate } from "./copy";

const list = (words: string[], and: string) => words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} ${and} ${words.at(-1)}`;

export default function TripNote({ t, lang, days, avoided, allowed, stops, keptIds, pending, onReuse }: {
  t: Translate;
  lang: Lang;
  /** The other saved days here (otherDaysHere). */
  days: SavedEntry[];
  /** The dates the day on screen was asked to steer clear of. */
  avoided: string[];
  /** The reader said the same places are fine. */
  allowed: boolean;
  stops: any[];
  /** Stops the reader holds on to: they stay whatever other days have. */
  keptIds: string[];
  pending: boolean;
  onReuse: (allow: boolean) => void;
}) {
  const kept = days.filter((entry) => avoided.includes(entry.dateIso ?? ""));
  if (!days.length) return null;
  const date = (entry: SavedEntry) => new Date(`${entry.dateIso}T00:00:00Z`)
    .toLocaleDateString(lang === "sv" ? "sv-SE" : "en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
  const ids = new Set(plannedPlaceIds(kept.length ? kept : days));
  const both = stops.filter((stop) => ids.has(stop?.id));
  const names = (list: any[]) => list.map((stop) => stopTitleText(stop, lang)).filter(Boolean);
  const shared = names(both);
  const chosen = names(both.filter((stop) => keptIds.includes(stop.id)));
  const few = names(both.filter((stop) => !keptIds.includes(stop.id)));
  const isAre = (words: string[]) => (words.length === 1 ? "is" : "are");
  // A day made before the others were saved is told only where they overlap.
  if (!kept.length && !allowed && !shared.length) return null;
  const dates = list((kept.length ? kept : days).map(date), t("och", "and"));
  return (
    <p data-trip-note="" className="py-1.5 text-pretty text-13 leading-snug text-parranda-ink-muted [overflow-wrap:anywhere]">
      {kept.length
        ? t(`Andra platser än din sparade dag ${dates}.`, `Different places from your saved day on ${dates}.`)
        : allowed ? t(`Får ta med platser från din sparade dag ${dates}.`, `May include places from your saved day on ${dates}.`)
        : t(`${list(shared, "och")} finns även på din sparade dag ${dates}.`, `${list(shared, "and")} ${shared.length === 1 ? "is" : "are"} also on your saved day on ${dates}.`)}
      {kept.length > 0 && few.length > 0 && ` ${t(`${list(few, "och")} finns på båda: här finns få andra av samma slag.`, `${list(few, "and")} ${isAre(few)} on both: there are few others of the kind here.`)}`}
      {kept.length > 0 && chosen.length > 0 && ` ${t(`${list(chosen, "och")} finns på båda, för att du behöll ${chosen.length === 1 ? "platsen" : "dem"}.`, `${list(chosen, "and")} ${isAre(chosen)} on both because you kept ${chosen.length === 1 ? "it" : "them"}.`)}`}{" "}
      <button type="button" {...busyButton(pending, () => onReuse(kept.length > 0))}
        className={`${inlineLinkTarget} font-semibold underline underline-offset-2 hover:text-parranda-clay`}>
        {kept.length ? t("Tillåt samma platser", "Allow the same places") : t("Välj andra platser", "Choose different places")}
      </button>
    </p>
  );
}

/**
 * Running late: count the times again from the place's clock, for the stops
 * still ahead. Pure arithmetic over the published day, no request. Without
 * Follow nothing says where the reader is, so the stop the times go on from is
 * the one the shown times have reached, and it is named in a list to correct.
 */
import { stopTitleText } from "../../../../shared/readable-name.mjs";
import { useEffect, useRef } from "react";
import type { StreetLine, TimesFrom } from "../../lib/street-day.mjs";
import { stopByTheClock, stopId, timesDiffer } from "../../lib/street-day.mjs";
import { ClockIcon, UndoIcon } from "../shared/icons";
import { buttonClass } from "../shared/ui";
import type { Translate } from "./copy";
import type { StreetDay } from "./useStreetDay";
import { useLiveClock } from "./useLiveClock";

const NO_EVENTS: [] = [];
const word = buttonClass("quiet", "-ml-2 min-h-11 gap-1.5 px-2 text-13");

export default function TimesFromNow({ t, street, line, stops, dayDate, at, retimed }: {
  t: Translate;
  street: StreetDay;
  line: StreetLine;
  stops: any[];
  dayDate: string | null;
  /** Where Follow says the reader is: the stop they are at, or on their way to. */
  at: { index: number; there: boolean } | null;
  /** The line with its times counted from there. */
  retimed: (from: TimesFrom) => StreetLine;
}) {
  useLiveClock(NO_EVENTS);
  // The pressed button can leave the row; its counterpart takes the focus.
  const row = useRef<HTMLDivElement>(null);
  const pressed = useRef(false);
  useEffect(() => {
    if (!pressed.current) return;
    pressed.current = false;
    if (!row.current?.contains(document.activeElement)) row.current?.querySelector("button")?.focus();
  });

  const now = street.placeNow();
  const updated = line.from >= 0;
  const fromStop = (index: number | null, clock: string, there: boolean): TimesFrom | null => {
    const stop = index === null ? "" : stopId(stops[index]);
    if (!stop) return null;
    // Nobody has said they are at the first stop yet: the walk to it counts.
    return { at: clock, stop, walk: there ? 0 : line.walks[index!] ?? 0 };
  };
  const reached = now && !at ? stopByTheClock(line, now.clock) : null;
  const next = now && now.date === dayDate
    ? at ? fromStop(at.index, now.clock, at.there) : fromStop(reached, now.clock, reached !== line.active[0])
    : null;
  const preview = next && retimed(next);
  const offer = next && preview && preview.from >= 0 && timesDiffer(line.clock, preview.clock) ? next : null;
  if (!offer && !updated) return null;
  const set = (from: TimesFrom | null) => { pressed.current = true; street.setTimesFrom(from); };

  return (
    <div ref={row} data-times-from-now="" className="flex flex-wrap items-center gap-x-4 pl-14">
      {offer && (
        <button type="button" onClick={() => set(offer)} className={word}>
          <ClockIcon className="h-4 w-4" />
          {t("Uppdatera tiderna från nu", "Update times from now")}
        </button>
      )}
      {updated && (
        <button type="button" onClick={() => set(null)} className={word}>
          <UndoIcon className="h-4 w-4" />
          {t("Tillbaka till planens tider", "Back to the plan's times")}
        </button>
      )}
      {updated && !at && street.timesFrom && (
        <label className="flex min-h-11 min-w-0 max-w-full items-center gap-2 text-13 text-parranda-ink-meta">
          <span className="shrink-0">{t("Räknat från", "Counted from")}</span>
          <select
            value={line.from}
            onChange={(event) => {
              const from = fromStop(Number(event.target.value), street.timesFrom!.at, true);
              if (from) street.setTimesFrom(from);
            }}
            className="min-h-11 min-w-0 flex-1 truncate rounded-parranda-btn bg-parranda-fill px-2 text-17 font-bold text-parranda-ink"
          >
            {stops.map((stop, index) => (index === line.from || line.active.includes(index)) && stopId(stop) ? (
              <option key={index} value={index}>{index + 1}. {stopTitleText(stop, t("sv", "en"))}</option>
            ) : null)}
          </select>
        </label>
      )}
    </div>
  );
}

/**
 * What the reader does with today's line, kept on this device only: stops
 * skipped today and the times counted from now. One record for one date
 * (lib/street-day.mjs); it never enters the day, a saved copy or a share.
 */
import { useEffect, useMemo, useState } from "react";
import { placeClock, readStreetMarks, STREET_KEY, type PlaceClock, type StreetMarks, type TimesFrom } from "../../lib/street-day.mjs";

export interface StreetDay {
  /** The day on screen is today's, on the place's own calendar when its timezone is known. */
  today: boolean;
  skipped: ReadonlySet<string>;
  timesFrom: TimesFrom | null;
  /** The place's date and clock right now; null when its timezone is not known. */
  placeNow: () => PlaceClock | null;
  setSkipped: (stop: string, skip: boolean) => void;
  setTimesFrom: (from: TimesFrom | null) => void;
}

export function useStreetDay(date: string | null, time: unknown, deviceToday: string): StreetDay {
  const [stored, setStored] = useState<StreetMarks | null>(null);
  useEffect(() => {
    try { setStored(JSON.parse(window.localStorage.getItem(STREET_KEY) || "null")); } catch { /* unreadable: no marks */ }
  }, []);
  const today = date !== null && date === (placeClock(time)?.date ?? deviceToday);
  const marks = useMemo(() => readStreetMarks(today ? stored : null, date), [stored, date, today]);
  const skipped = useMemo(() => new Set(marks.skipped), [marks]);
  const change = (next: Partial<StreetMarks>) => {
    const record = { ...marks, ...next };
    setStored(record);
    try { window.localStorage.setItem(STREET_KEY, JSON.stringify(record)); } catch { /* private mode: holds while the page is open */ }
  };
  return {
    today,
    skipped,
    timesFrom: marks.timesFrom,
    placeNow: () => placeClock(time),
    setSkipped: (stop, skip) => change({ skipped: skip ? [...marks.skipped, stop] : marks.skipped.filter((id) => id !== stop) }),
    setTimesFrom: (timesFrom) => change({ timesFrom }),
  };
}

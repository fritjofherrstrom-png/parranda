/**
 * Which day, and the hours the traveller has: today, tomorrow or any date up to
 * a year ahead. The date is the device's own picker, laid over a segment that
 * reads the chosen date back.
 */
import { useEffect, useState, type Ref } from "react";
import { MAX_DAYS_AHEAD, MAX_TRIP_DAYS, freezeComposeDateIso, isoDateFromOffset, offsetOfDate } from "../../lib/anywhere-payload.mjs";
import { clockMinutes, EARLIEST_START, normalizeDayWindow, SHORTEST_WINDOW, type DayWindow } from "../../../../shared/day-window.mjs";
import { segmentClass, segmentGroup } from "./ui";

type Lang = "sv" | "en";

const shortDate = (iso: string, lang: Lang) => new Intl.DateTimeFormat(lang === "sv" ? "sv-SE" : "en-GB", {
  weekday: "short", day: "numeric", month: "short", timeZone: "UTC",
}).format(new Date(`${iso}T00:00:00Z`));

export function DayPicker({ lang, dateIso, onPick, ring = () => "" }: {
  lang: Lang;
  /** The date chosen now. */
  dateIso: string;
  /** Days from today. */
  onPick: (offset: number) => void;
  ring?: (offset: number) => string;
}) {
  const t = (sv: string, en: string) => (lang === "sv" ? sv : en);
  const offset = offsetOfDate(dateIso) ?? 0;
  const other = offset < 0 || offset > 1;
  // The landing is built once and read on any day: today's bounds are the reader's.
  const [bounds, setBounds] = useState<{ min?: string; max?: string }>({});
  useEffect(() => setBounds({ min: freezeComposeDateIso(), max: isoDateFromOffset(MAX_DAYS_AHEAD) }), []);
  return (
    <div className={segmentGroup} role="group" aria-label={t("Vilken dag", "Which day")}>
      {[0, 1].map((value) => (
        <button type="button" key={value} aria-pressed={offset === value} onClick={() => onPick(value)}
          className={segmentClass(offset === value, "max-[359px]:px-3") + ring(value)}>
          {value === 0 ? t("Idag", "Today") : t("Imorgon", "Tomorrow")}
        </button>
      ))}
      <label className={`relative cursor-pointer whitespace-nowrap has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-parranda-ink ${segmentClass(other, "max-[359px]:px-3")}${other ? ring(offset) : ""}`}>
        <span aria-hidden="true">{other ? shortDate(dateIso, lang) : t("Annan dag", "Another day")}</span>
        <input
          type="date"
          aria-label={t("Välj datum", "Choose a date")}
          {...bounds}
          value={other ? dateIso : ""}
          onClick={(event) => { try { event.currentTarget.showPicker?.(); } catch { /* the field itself still takes a typed date */ } }}
          onChange={(event) => {
            // A year half typed is a real date to the field, and no day to plan.
            const picked = offsetOfDate(event.currentTarget.value);
            if (picked !== null && picked >= 0 && picked <= MAX_DAYS_AHEAD) onPick(picked);
          }}
          className="absolute inset-0 h-full w-full cursor-pointer appearance-none text-17 opacity-0"
        />
      </label>
    </div>
  );
}

const selectBox = "min-h-11 w-full rounded-parranda-btn border-0 border-r-8 border-solid border-transparent bg-parranda-fill px-3 text-base text-parranda-ink";

/**
 * How long the stay is, and for a stay of several days when the traveller
 * arrives and leaves. A single day needs none of it.
 */
export function StayPicker({ lang, firstOffset, nights, start, end, onChange }: {
  lang: Lang;
  /** The first day, in days from today. */
  firstOffset: number;
  /** Days after the first; 0 for a single day. */
  nights: number;
  start: string | null;
  end: string | null;
  onChange: (next: { nights: number; start: string | null; end: string | null }) => void;
}) {
  const t = (sv: string, en: string) => (lang === "sv" ? sv : en);
  const name = (offset: number, weekday: "short" | "long") => {
    const iso = isoDateFromOffset(offset);
    return weekday === "short" ? shortDate(iso, lang)
      : new Intl.DateTimeFormat(lang === "sv" ? "sv-SE" : "en-GB", { weekday, timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));
  };
  const longest = Math.min(MAX_TRIP_DAYS - 1, MAX_DAYS_AHEAD - firstOffset);
  // The dates are the reader's own, unknown to the built page until it has been read.
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  const hour = (label: string, chosen: string | null, options: string[], pick: (value: string | null) => void) => (
    <label className="flex min-w-0 flex-1 flex-col gap-1 text-13 font-semibold text-parranda-ink-muted">
      {label}
      <select value={chosen ?? ""} onChange={(event) => pick(event.currentTarget.value || null)} className={`${selectBox} ${chosen ? "font-bold" : ""}`}>
        <option value="">{t("Hela dagen", "All day")}</option>
        {options.map((time) => <option key={time} value={time}>{time}</option>)}
      </select>
    </label>
  );
  return (
    <div className="flex flex-col gap-3 sm:max-w-md">
      <label className="flex flex-col gap-1 text-13 font-semibold text-parranda-ink-muted">
        {t("Till och med", "Until")}
        <select value={nights} onChange={(event) => onChange({ nights: Number(event.currentTarget.value), start, end })} className={`${selectBox} ${nights ? "font-bold" : ""}`}>
          <option value={0}>{t("Samma dag", "Same day")}</option>
          {ready && Array.from({ length: Math.max(0, longest) }, (_, index) => index + 1).map((count) => (
            <option key={count} value={count}>{t(`${name(firstOffset + count, "short")}, ${count + 1} dagar`, `${name(firstOffset + count, "short")}, ${count + 1} days`)}</option>
          ))}
        </select>
      </label>
      {ready && nights > 0 && (
        <div className="flex gap-2">
          {hour(t(`Framme ${name(firstOffset, "long")}`, `Arrive ${name(firstOffset, "long")}`), start, halfHours(6 * 60, 21 * 60), (next) => onChange({ nights, start: next, end }))}
          {hour(t(`Åker ${name(firstOffset + nights, "long")}`, `Leave ${name(firstOffset + nights, "long")}`), end, halfHours(8 * 60, 23 * 60 + 30), (next) => onChange({ nights, start, end: next }))}
        </div>
      )}
    </div>
  );
}

const halfHours = (from: number, to: number) => Array.from({ length: Math.floor((to - from) / 30) + 1 }, (_, index) => {
  const minute = from + index * 30;
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
});

/** When the day may start and when the traveller must be done. Either may stay open. */
export function HoursPicker({ lang, value, startRef, isToday, now = null, onChange, ring = "" }: {
  lang: Lang;
  value: DayWindow | null;
  startRef?: Ref<HTMLSelectElement>;
  isToday: boolean;
  /** The place's own clock when the day is today: hours already gone are no choice. */
  now?: string | null;
  onChange: (next: DayWindow | null) => void;
  ring?: string;
}) {
  const t = (sv: string, en: string) => (lang === "sv" ? sv : en);
  const gone = isToday ? clockMinutes(now) : null;
  const start = value?.start ?? null, end = value?.end ?? null;
  // A fixed finish is a commitment. Only clearing that field can remove it.
  const finish = clockMinutes(end);
  const latestStart = finish === null ? 21 * 60 : Math.min(21 * 60, finish - SHORTEST_WINDOW);
  const set = (next: DayWindow) => {
    const valid = normalizeDayWindow(next);
    if (valid || (next.start === null && next.end === null)) onChange(valid);
  };
  const field = (label: string, chosen: string | null, open: string, options: string[], pick: (value: string | null) => void, ref?: Ref<HTMLSelectElement>) => (
    <label className="flex min-w-0 flex-[1_1_9.75rem] flex-col gap-1 text-13 font-semibold text-parranda-ink-muted">
      {label}
      <select ref={ref} value={chosen ?? ""} onChange={(event) => pick(event.currentTarget.value || null)}
        className={`min-h-11 w-full rounded-parranda-btn border-0 border-r-8 border-solid border-transparent bg-parranda-fill px-3 text-base text-parranda-ink ${chosen ? "font-bold" : ""}${ring}`}>
        <option value="">{open}</option>
        {(chosen && !options.includes(chosen) ? [chosen, ...options] : options).map((time) => <option key={time} value={time}>{time}</option>)}
      </select>
    </label>
  );
  return (
    <div className="flex flex-wrap gap-2 sm:max-w-xs">
      {field(t("Börja", "Start"), start, isToday ? t("Nu", "Now") : t("När som helst", "Any time"), halfHours(EARLIEST_START, latestStart).filter((time) => gone === null || (clockMinutes(time) ?? 0) > gone), (next) => set({ start: next, end }), startRef)}
      {field(t("Klar senast", "Done by"), end, t("Öppet slut", "Open"), halfHours(Math.max(8 * 60, (clockMinutes(start) ?? 0) + SHORTEST_WINDOW), 23 * 60 + 30)
        .filter((time) => gone === null || (clockMinutes(time) ?? 0) >= gone + SHORTEST_WINDOW), (next) => set({ start, end: next }))}
    </div>
  );
}

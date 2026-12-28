import type { ReactNode } from "react";
import type { DayWindow } from "../../../../shared/day-window.mjs";

type Lang = "sv" | "en";

export function SearchHeading({ place, lang, date, hours, progress, change }: {
  place: string; lang: Lang; date: string; hours?: DayWindow | null; progress: ReactNode; change: ReactNode;
}) {
  const when = new Intl.DateTimeFormat(lang === "sv" ? "sv-SE" : "en-GB", {
    weekday: "long", day: "numeric", month: "short", timeZone: "UTC",
  }).format(new Date(date + "T00:00:00Z"));
  const interval = hours?.start && hours.end ? `${hours.start} – ${hours.end}`
    : hours?.start ? (lang === "sv" ? "från " : "from ") + hours.start
    : hours?.end ? (lang === "sv" ? "klar senast " : "finish by ") + hours.end : "";
  return (
    <div data-arrival="" className="flex flex-col gap-2">
      <div className="@container flex items-start justify-between gap-3">
        <h1 className="type-title min-w-0 wrap-anywhere pt-1 text-[1.625rem] text-parranda-ink sm:text-[2rem]">{place}</h1>
        {change}
      </div>
      <p className="type-data text-13 text-parranda-ink-meta">
        <time dateTime={date}>{when}</time>{interval && <span className="whitespace-nowrap"> · {interval}</span>}
      </p>
      <div className="flex min-h-11 flex-col gap-1">{progress}</div>
    </div>
  );
}

import { useEffect, useLayoutEffect, useState, type MouseEvent } from "react";
import { keepPageOnDevice } from "../lib/offline-page.mjs";
import { freezeComposeDateIso, offsetOfDate } from "../lib/anywhere-payload.mjs";
import { SearchHeading } from "./shared/SearchHeading";
import { PlannerReload } from "./shared/PlannerReload";
import AppBar from "./shared/AppBar";
import { RingMark } from "./shared/RingMark";
import DayPlaceholder, { DayMapPlaceholder } from "./planner/DayPlaceholder";

type Lang = "sv" | "en";
type Planner = typeof import("./AnywherePlanner").default;

// Warm only the UI code, never a request about a place. Keep the planner
// out of the landing's first download and respect a request to save data.
const loadPlanner = () => import("./AnywherePlanner");
export function preparePlanner() {
  if ((window.navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData) return;
  void loadPlanner().catch(() => {});
}

// This is visible even on a slow first download. No data or opening claims.
function Starting({ lang, href }: { lang: Lang; href: string }) {
  const sv = lang === "sv";
  const query = new URL(href, window.location.origin).searchParams;
  const place = query.get("anchor") === "near" ? (sv ? "Nära dig" : "Near you") : query.get("place") || "";
  const day = query.get("day");
  const date = day && offsetOfDate(day) !== null ? day : freezeComposeDateIso({ dayOffset: day === "1" ? 1 : 0 });
  return (
    <div className="grid gap-y-6 lg:grid-cols-[minmax(0,38rem)_minmax(0,1fr)] lg:grid-rows-[auto_1fr] xl:grid-cols-[minmax(0,40rem)_minmax(0,1fr)]">
      <div className="lg:px-8 lg:pt-3 xl:px-10">
        <AppBar lang={lang} homeLabel={sv ? "Parranda — till startsidan" : "Parranda — home"} languageLabel={sv ? "Språk" : "Language"} />
      </div>
      <main className="flex min-w-0 flex-col gap-5 lg:col-start-1 lg:row-start-2 lg:px-8 xl:px-10">
        <SearchHeading lang={lang} place={query.has("place_ref") ? place.split(",")[0] : place} date={date}
          hours={{ start: query.get("from"), end: query.get("until") }}
          change={<button type="button" className="min-h-11 rounded-parranda-btn bg-parranda-fill px-3 text-13 font-bold" onClick={() => window.history.back()}>{sv ? "Byt" : "Change"}</button>}
          progress={<>
            <p role="status" className="flex items-center gap-2 text-15 text-parranda-ink-muted"><RingMark />{sv ? "Förbereder din dag …" : "Preparing your day …"}</p>
            <PlannerReload lang={lang} />
          </>} />
        <div aria-hidden="true" className="flex h-12 items-center"><span className="skeleton h-4 w-2/3 rounded-full" /></div>
        <DayPlaceholder part="body" compact inlineMap={!window.matchMedia?.("(min-width: 64rem)").matches} />
      </main>
      <div className="contents max-lg:hidden"><DayMapPlaceholder /></div>
    </div>
  );
}

export default function SearchDay({ href, lang }: { href: string; lang: Lang }) {
  const [Planner, setPlanner] = useState<Planner | null>(null);
  useLayoutEffect(() => {
    if (window.scrollY) window.scrollTo(0, 0);
  }, []);
  useEffect(() => {
    let current = true;
    loadPlanner().then(module => {
      if (!current) return;
      setPlanner(() => module.default);
      // The service worker normally gets this signal on a document load.
      void keepPageOnDevice();
    }, () => {
      // A stale landing may point at an expired chunk. Let the server
      // return the current planner at the same address, without another Back step.
      if (current && window.location.pathname === "/anywhere") window.location.replace(href);
    });
    return () => { current = false; };
  }, [href]);
  const starting = <Starting lang={lang} href={href} />;
  const returnToQuery = (event: MouseEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.button || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const link = (event.target as Element).closest("a");
    if (link?.getAttribute("href") !== "/?lang=" + lang || link.target) return;
    event.preventDefault();
    window.history.back();
  };
  return (
    <div onClick={returnToQuery} className="mx-auto flex w-full max-w-2xl flex-col px-4 pb-16 pt-3 sm:px-6 lg:max-w-none lg:px-0 lg:pb-0 lg:pt-0">
      {Planner ? <Planner lang={lang} searchPending={starting} /> : starting}
    </div>
  );
}

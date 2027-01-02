import { useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import RouteMap from "./RouteMap";
import { choiceRow, type PlaceChoice } from "./PlaceChoices";
import { busyButton } from "../shared/ui";
import { townOffer } from "../../lib/town-offer.mjs";

export type AreaTown = PlaceChoice & { lat: number; lng: number; draws?: string[]; sights?: string[] };

const SHOWN_FIRST = 8;

/**
 * A whole island or country was named, and a day on foot starts in a town. Its
 * towns are numbered in the list and on the map alike: the number is a key
 * between the two, not an order to walk. A tap on the map names the town and
 * marks its row; the row is the choice, so no thumb on a small map plans a day
 * by mistake. Under each name stands what there is, since a list of names helps
 * only those who have been there.
 */
export function AreaTowns({ area, towns, pending, onChoose, t }: {
  area: string; towns: AreaTown[]; pending: boolean;
  onChoose: (town: AreaTown) => void; t: (sv: string, en: string) => string;
}) {
  const [all, setAll] = useState(false);
  const [found, setFound] = useState<number | null>(null);
  const list = useRef<HTMLOListElement | null>(null);
  const shown = all ? towns : towns.slice(0, SHOWN_FIRST);
  const pins = useMemo(() => shown.map(({ title, lat, lng }) => ({ name: title, lat, lng })), [towns, all]);
  const offers = useMemo(() => towns.map((town) => townOffer(town, t)), [towns, t]);
  const showAll = () => {
    flushSync(() => setAll(true));
    list.current?.children[SHOWN_FIRST]?.querySelector("button")?.focus({ preventScroll: true });
  };
  return <section aria-label={t("Välj ort", "Choose a town")} className="flex w-full flex-col">
    <p role="status" className="text-15 leading-relaxed text-parranda-ink">{t(
      `${area} är för stort för en dag till fots. Var vill du vara?`,
      `${area} is too large for a day on foot. Where do you want to be?`)}</p>
    <div className="mt-4">
      <RouteMap choices hasPrimaryRoute routeStops={pins} primaryRoute={null} areas={undefined} routeContextSuggestions={[]}
        showContext={false} sketch={false} still selectedStopIndex={found} onSelectStop={setFound}
        heightClass="h-64 sm:h-80" regionLabel={t(`Karta över orterna i ${area}`, `Map of the towns in ${area}`)} t={t} />
    </div>
    <ol ref={list} className="mt-3 flex flex-col">
      {shown.map((town, index) => <li key={town.selection_id} className={`border-parranda-line-faint${index ? " border-t-line" : ""}`}>
        <button type="button" {...busyButton(pending, () => onChoose(town))} data-found={found === index || undefined}
          className={`min-h-13 items-start gap-3 py-2.5 data-found:bg-parranda-fill ${choiceRow}`}>
          <span aria-hidden="true" className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-[3px] border-parranda-ink bg-parranda-paper text-13 font-bold tabular-nums">{index + 1}</span>
          <span className="min-w-0 pt-[3px]">
            <span className="block text-17 font-bold leading-tight wrap-anywhere">{town.title}</span>
            {offers[index] && <span className="mt-0.5 block text-15 leading-snug text-parranda-ink-meta wrap-anywhere">{offers[index]}</span>}
          </span>
        </button>
      </li>)}
    </ol>
    {!all && towns.length > shown.length && <div className="border-t-line border-parranda-line-faint">
      <button type="button" onClick={showAll} className={`min-h-13 items-center text-15 font-semibold underline underline-offset-2 ${choiceRow}`}>
        {t(`Visa ${towns.length - shown.length} orter till`, `Show ${towns.length - shown.length} more towns`)}</button>
    </div>}
    <p className="mt-3 text-13 leading-relaxed text-parranda-ink-meta">{t("Saknas orten? Sök på dess namn i stället.", "Is your town missing? Search for its name instead.")}</p>
    <p className="mt-1 text-11 text-parranda-ink-meta">{t("Orter", "Towns")}: <a href="https://www.geonames.org/" target="_blank" rel="noreferrer">GeoNames (CC BY 4.0)</a>{offers.some(Boolean) && <>
      {" · "}{t("Det som finns inom 15 km", "What is there, within 15 km")}: <a href="https://www.wikidata.org/" target="_blank" rel="noreferrer">Wikidata</a>, <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap</a></>}</p>
  </section>;
}

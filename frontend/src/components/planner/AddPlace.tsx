import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { MAX_PLACE_QUERY_LENGTH, normalizePlaceQuery, readPlaceResult, type PlaceResult } from "../../../../shared/requested-places.mjs";
import { stopTitle } from "../../../../shared/readable-name.mjs";
import { walkingLegDistanceLabel } from "../../lib/route-context-view.mjs";
import { CloseIcon, PlusIcon } from "../shared/icons";
import { busyButton, buttonClass, dataLine, pressRow } from "../shared/ui";
import { typeLabel, type Lang, type Translate } from "./copy";

/** Longer than the server's own wait, so its answer wins over this one. */
const SEARCH_WAIT_MS = 15000;

type Answer = { query: string; status: "ready" | "partial" | "similar" | "unavailable"; places: PlaceResult[] };

/**
 * "Add a place you want to see": one quiet row where the line of stops ends.
 * Opened, it is a name field that searches when submitted, in the area the day
 * covers. Choosing a place keeps it, and the day is built again around it by
 * the same path as every other kept place, with the same Undo.
 */
export default function AddPlace({ t, lang, from, busy, full, isKept, isInDay, request, onAdd }: {
  t: Translate;
  lang: Lang;
  /** What the distances are measured from. */
  from: string;
  /** The day on screen is being replaced: search on, but choose when it lands. */
  busy: boolean;
  /** As many places as a day can be asked for. */
  full: boolean;
  /** Already among the reader's kept places. */
  isKept: (id: string) => boolean;
  /** A stop of the day on screen that the reader has not chosen themself. */
  isInDay: (id: string) => boolean;
  /** The day's own question: its place, rhythm and interests. */
  request: () => Record<string, unknown>;
  onAdd: (place: PlaceResult) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const active = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const row = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    if (open) input.current?.focus();
    else if (returnFocus.current) { returnFocus.current = false; row.current?.focus(); }
  }, [open]);

  function close() {
    active.current?.abort();
    active.current = null;
    returnFocus.current = true;
    setSearching(false);
    setAnswer(null);
    setOpen(false);
  }

  async function search(event: FormEvent) {
    event.preventDefault();
    const query = normalizePlaceQuery(input.current?.value);
    if (!query || searching) return;
    const controller = new AbortController();
    active.current = controller;
    setSearching(true);
    setAnswer(null);
    const timer = setTimeout(() => controller.abort(), SEARCH_WAIT_MS);
    let next: Answer = { query, status: "unavailable", places: [] };
    try {
      const response = await fetch(`/api/day-place-search?lang=${lang}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({ ...request(), query }),
      });
      const body = await response.json();
      if (response.ok && ["ready", "partial", "similar"].includes(body?.status) && Array.isArray(body.places)) {
        next = { query, status: body.status, places: body.places.map(readPlaceResult).filter((place: PlaceResult | null) => place !== null) };
      }
    } catch { /* No answer is said as no answer, never as no match. */ }
    clearTimeout(timer);
    if (active.current !== controller) return;
    active.current = null;
    setSearching(false);
    setAnswer(next);
  }

  const status = searching ? t("Söker …", "Searching …")
    : !answer ? null
    : answer.status === "unavailable" ? t("Det gick inte att söka just nu. Försök igen om en stund.", "Searching isn’t possible right now. Try again in a moment.")
    : !answer.places.length ? t(`Hittade ingen plats att besöka som heter ”${answer.query}” i dagens område. Prova det lokala namnet.`, `Found no place to visit called “${answer.query}” in the area of this day. Try its local name.`)
    : answer.status === "similar" ? t(`Kartan har ingen plats som heter precis ”${answer.query}”. Menade du någon av de här?`, `The map has no place called exactly “${answer.query}”. Did you mean one of these?`)
    : answer.status === "partial" ? t("Kartan svarade inte. Det här är bara platser som redan är hämtade.", "The map did not answer. These are only places already fetched.")
    : null;

  // The sign sits in the stations' own 44px slot, on the line.
  const sign = "relative flex h-11 w-11 shrink-0 items-center justify-center";
  const disc = "flex h-8 w-8 items-center justify-center rounded-full border-line border-parranda-line-firm bg-parranda-paper text-parranda-ink";

  if (!open) {
    return (
      <button ref={row} type="button" aria-expanded={false} onClick={() => setOpen(true)}
        className={`flex min-h-11 w-full items-center gap-3 rounded-parranda-btn text-left text-15 font-bold text-parranda-ink ${pressRow}`}>
        <span className={sign}><span className={disc}><PlusIcon className="h-4 w-4" /></span></span>
        {t("Lägg till en plats du vill se", "Add a place you want to see")}
      </button>
    );
  }
  return (
    <section aria-labelledby={`${id}-label`} className="flex items-start gap-3"
      onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); close(); } }}>
      <span className={sign} aria-hidden="true"><span className={disc}><PlusIcon className="h-4 w-4" /></span></span>
      <div className="min-w-0 flex-1 pb-2">
        <div className="flex min-h-11 items-center justify-between gap-2">
          <label id={`${id}-label`} htmlFor={`${id}-query`} className="text-15 font-bold text-parranda-ink">
            {t("Lägg till en plats du vill se", "Add a place you want to see")}
          </label>
          <button type="button" onClick={close} aria-label={t("Stäng sökningen", "Close the search")} className={buttonClass("quiet", "h-11 w-11 shrink-0")}>
            <CloseIcon className="h-4 w-4" />
          </button>
        </div>
        {full ? (
          <p role="status" className="text-13 leading-relaxed text-parranda-ink-meta">
            {t("Dagen behåller redan så många platser den kan. Släpp en av dem för att lägga till en ny.",
              "The day already keeps as many places as it can. Release one of them to add another.")}
          </p>
        ) : (
          <>
            <form role="search" onSubmit={search} className="flex flex-wrap gap-2">
              <input ref={input} id={`${id}-query`} name="place" type="search" enterKeyHint="search" autoComplete="off" required minLength={2} maxLength={MAX_PLACE_QUERY_LENGTH}
                placeholder={t("Platsens namn", "Name of the place")}
                className="min-h-11 min-w-0 flex-1 rounded-parranda-btn border-line border-parranda-line bg-parranda-paper px-3 text-base text-parranda-ink placeholder:text-parranda-ink-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-parranda-terracotta" />
              <button type="submit" aria-disabled={searching || undefined} aria-busy={searching || undefined} className={buttonClass("secondary", "min-h-11 px-4 text-13")}>
                {t("Sök", "Search")}
              </button>
            </form>
            <p role="status" aria-live="polite" className="mt-2 text-13 leading-relaxed text-parranda-ink-meta empty:hidden">{status}</p>
            {answer && answer.places.length > 0 && (
              <>
                <ul aria-label={t("Platser som matchar", "Matching places")} className="mt-1">
                  {answer.places.map(place => {
                    const kept = isKept(place.id);
                    const inDay = !kept && isInDay(place.id);
                    const { title, local } = stopTitle(place, lang);
                    return <li key={place.id} className="border-b-line border-parranda-line last:border-b-0">
                      <button type="button" {...(kept ? { "aria-disabled": true } : busyButton(busy, () => { onAdd(place); close(); }))}
                        aria-label={kept ? t(`${title}, redan vald`, `${title}, already chosen`) : inDay ? t(`Behåll ${title}, redan i dagen`, `Keep ${title}, already in the day`) : t(`Lägg till ${title}`, `Add ${title}`)} aria-describedby={`${id}-${place.id}`}
                        className={`flex min-h-11 w-full items-center gap-3 py-2 text-left aria-disabled:opacity-60 ${pressRow}`}>
                        <span className="min-w-0 flex-1">
                          <span className="block text-15 font-bold text-parranda-ink wrap-anywhere">{title}</span>
                          {local && <span className={`block ${dataLine}`}>{local}</span>}
                          <span id={`${id}-${place.id}`} className={dataLine}>
                            {[typeLabel(place.type, lang), walkingLegDistanceLabel(place.distanceKm, lang), kept ? t("redan vald", "already chosen") : inDay && t("redan i dagen, tryck för att behålla", "already in the day, tap to keep")].filter(Boolean).join(" · ")}
                          </span>
                        </span>
                        {!kept && !inDay && <PlusIcon className="h-4 w-4 shrink-0 text-parranda-ink-meta" />}
                      </button>
                    </li>;
                  })}
                </ul>
                <p className="mt-1 text-13 text-parranda-ink-meta">
                  {t(`Avstånd fågelvägen från ${from}. Platser från OpenStreetMap.`, `Distances in a straight line from ${from}. Places from OpenStreetMap.`)}
                </p>
              </>
            )}
          </>
        )}
      </div>
    </section>
  );
}

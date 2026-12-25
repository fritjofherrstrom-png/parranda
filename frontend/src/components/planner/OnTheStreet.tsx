/**
 * Under today's line: what a day out runs into (a toilet, water, a pharmacy)
 * and the way back. One quiet section of links to Google Maps. Parranda says
 * nothing about what is there, and asks for no position: Maps uses the phone's.
 */
import { useEffect, useRef, useState } from "react";
import { mapsDirectionsToUrl, mapsNearbyUrl } from "../../lib/maps-links.mjs";
import { STAY_KEY, STAY_MAX } from "../../lib/street-day.mjs";
import { CloseIcon, LocationIcon } from "../shared/icons";
import { buttonClass, dataLine } from "../shared/ui";
import type { Lang, Translate } from "./copy";

// The search words are English in both languages: Maps reads them as a kind of
// place anywhere, whatever language its own app is in.
const NEEDS = [
  { query: "public toilet", sv: "Toalett", en: "Toilet" },
  { query: "drinking water", sv: "Dricksvatten", en: "Drinking water" },
  { query: "pharmacy", sv: "Apotek", en: "Pharmacy" },
  { query: "ATM", sv: "Bankomat", en: "Cash machine" },
  { query: "playground", sv: "Lekplats", en: "Playground" },
];
const word = buttonClass("quiet", "-ml-2 min-h-11 gap-1.5 px-2 text-13");
const cleanStay = (value: unknown) => typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, STAY_MAX) : "";

export default function OnTheStreet({ t, lang, start = null }: {
  t: Translate;
  lang: Lang;
  /** The position this day was built from, while it is still in memory. */
  start?: { lat: number; lng: number } | null;
}) {
  const [stay, setStay] = useState("");
  const [asking, setAsking] = useState(false);
  const [draft, setDraft] = useState("");
  const [notKept, setNotKept] = useState(false);
  const backRow = useRef<HTMLDivElement>(null);
  const moveFocus = useRef(false);
  useEffect(() => {
    try { setStay(cleanStay(JSON.parse(window.localStorage.getItem(STAY_KEY) || "null"))); } catch { /* nothing readable is kept */ }
  }, []);
  // Each step replaces the control that was pressed: the next one takes focus.
  useEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    backRow.current?.querySelector<HTMLElement>("input, a, button")?.focus();
  }, [asking, stay]);

  const keep = (value: string) => {
    const next = cleanStay(value);
    moveFocus.current = true;
    setStay(next);
    setDraft("");
    setAsking(false);
    try {
      if (next) window.localStorage.setItem(STAY_KEY, JSON.stringify(next));
      else window.localStorage.removeItem(STAY_KEY);
      setNotKept(false);
    } catch { setNotKept(Boolean(next)); }
  };
  const keepDraft = () => { if (cleanStay(draft)) keep(draft); };
  const back = mapsDirectionsToUrl(start ?? stay);

  return (
    <section data-on-the-street="" aria-label={t("Medan du är ute", "While you're out")} className="mt-4 border-t-line border-parranda-line-faint pt-3">
      <div role="group" aria-labelledby="street-needs" className="flex flex-col">
        <p id="street-needs" className={dataLine}>{t("Behöver du något nära? Sök i Google Maps:", "Need something nearby? Search in Google Maps:")}</p>
        <div className="flex flex-wrap gap-x-3">
          {NEEDS.map((need) => (
            <a key={need.query} href={mapsNearbyUrl(need.query)} target="_blank" rel="noopener noreferrer" className={word}>{need[lang]}</a>
          ))}
        </div>
      </div>
      <div ref={backRow}>
        {back ? (
          <div className="flex items-center">
            <a href={back} target="_blank" rel="noopener noreferrer" className={buttonClass("quiet", "-ml-2 min-h-11 min-w-0 gap-1.5 px-2 text-13")}>
              <LocationIcon className="h-4 w-4 shrink-0" />
              <span className="min-w-0 truncate">{start ? t("Vägen tillbaka till startpunkten", "Head back to your starting point") : t(`Vägen tillbaka till ${stay}`, `Head back to ${stay}`)}</span>
              <span className="sr-only"> {t("i Google Maps", "in Google Maps")}</span>
            </a>
            {!start && (
              <button type="button" onClick={() => keep("")} aria-label={t(`Glöm ${stay}`, `Forget ${stay}`)}
                className={buttonClass("quiet", "min-h-11 min-w-11 shrink-0 text-13")}>
                <CloseIcon />
              </button>
            )}
          </div>
        ) : asking ? (
          <form className="flex flex-col gap-1 py-1" onSubmit={(event) => { event.preventDefault(); keepDraft(); }}>
            <label htmlFor="street-stay" className="text-13 font-semibold text-parranda-ink">{t("Var bor du?", "Where are you staying?")}</label>
            <div className="flex gap-2">
              <input id="street-stay" value={draft} maxLength={STAY_MAX} onChange={(event) => setDraft(event.target.value)}
                autoComplete="off" enterKeyHint="done" aria-describedby="street-stay-note"
                placeholder={t("Hotell eller adress, med ort", "Hotel or address, with the town")}
                className="min-h-11 min-w-0 flex-1 rounded-parranda-btn bg-parranda-fill px-3 text-17 text-parranda-ink placeholder:text-parranda-ink-meta" />
              <button type="button" onClick={keepDraft} className={buttonClass("secondary", "min-h-11 px-4 text-13")}>{t("Klart", "Done")}</button>
            </div>
            <p id="street-stay-note" className={dataLine}>
              {t("Stannar på den här enheten. Parranda får den aldrig, men Google Maps gör det när du öppnar vägen.",
                "Stays on this device. Parranda never receives it, but Google Maps does when you open the way.")}
            </p>
          </form>
        ) : (
          <button type="button" className={word} onClick={() => { moveFocus.current = true; setAsking(true); }}>
            <LocationIcon className="h-4 w-4" />
            {t("Vägen tillbaka: lägg in var du bor", "Head back: add where you're staying")}
          </button>
        )}
        {notKept && <p role="status" className={dataLine}>{t("Kunde inte sparas. Den gäller tills du lämnar sidan.", "Couldn't be saved. It works until you leave this page.")}</p>}
      </div>
    </section>
  );
}

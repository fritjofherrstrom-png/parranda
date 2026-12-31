/**
 * An event the reader put in the day, as it stands in the line: its own hour,
 * what it is and where, and, opened, what its page says. The words are the
 * calendar's; the page they came from is one tap away.
 */
import type { ReactNode } from "react";
import { chosenEventFacts } from "../../lib/whats-on.mjs";
import { mapsPlaceUrl, mapsWalkToUrl } from "../../lib/maps-links.mjs";
import { CheckIcon, ClockIcon, ExternalIcon, LocationIcon, TicketIcon, TrashIcon, WalkIcon } from "../shared/icons";
import { buttonClass } from "../shared/ui";
import type { Lang, Translate } from "./copy";

/** Under the name: "15:00  Musik · Capela do Carmo". The time is the event's own, so nothing says "about". */
export function ChosenEventLine({ t, stop, at, dayIso, lang }: { t: Translate; stop: any; at: string | null; dayIso: string; lang: Lang }) {
  const facts = chosenEventFacts(stop, dayIso, lang);
  return (
    <span data-chosen-event="" className="type-data flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-13 leading-snug text-parranda-ink-meta">
      {facts.starts ? <span data-stop-time="" className="font-bold text-parranda-live">{facts.starts}</span>
        : at && <span data-stop-time="" className="font-semibold text-parranda-ink">{t("ca", "about")} {at}</span>}
      <span className="min-w-0 wrap-anywhere">{[facts.kind, facts.venue].filter(Boolean).join(" · ")}</span>
      {facts.tickets && <span className="font-semibold text-parranda-ink">{facts.tickets}</span>}
    </span>
  );
}

export function ChosenEventPanel({ t, stop, dayIso, lang, mapsPlaceContext, onRemove, removeClass, children }: {
  t: Translate;
  stop: any;
  dayIso: string;
  lang: Lang;
  mapsPlaceContext: string | null | undefined;
  onRemove: () => void;
  removeClass: string;
  /** What else the row offers today (skip it). */
  children?: ReactNode;
}) {
  const facts = chosenEventFacts(stop, dayIso, lang);
  const walkTo = mapsWalkToUrl(stop, mapsPlaceContext), pin = mapsPlaceUrl(stop, mapsPlaceContext);
  const rows = [
    { Icon: ClockIcon, text: facts.when },
    { Icon: LocationIcon, text: [facts.venue, facts.address].filter(Boolean).join(", ") },
    { Icon: TicketIcon, text: [facts.price, facts.tickets].filter(Boolean).join(", ") },
    { Icon: CheckIcon, text: facts.source },
  ].filter((row) => row.text);
  return (
    <>
      <div className="grid grid-cols-[1rem_minmax(0,1fr)] items-start gap-x-2 gap-y-1.5 text-13 leading-snug text-parranda-ink-soft wrap-anywhere">
        {rows.map(({ Icon, text }) => [
          <Icon key={`${text} sign`} className="mt-px h-4 w-4 text-parranda-ink-meta" />,
          <span key={text} className="type-data first-letter:uppercase">{text}</span>,
        ])}
      </div>
      <div role="group" aria-label={t("Gå dit", "Go there")} className="flex flex-wrap gap-2">
        {facts.url && (
          <a href={facts.url} target="_blank" rel="noopener noreferrer" className={buttonClass("live", "min-h-11 px-4 text-13")}>
            {t("Evenemangets sida", "The event's page")}<ExternalIcon className="h-3.5 w-3.5" />
          </a>
        )}
        {walkTo && (
          <a href={walkTo} target="_blank" rel="noopener noreferrer" className={buttonClass("secondary", "min-h-11 gap-1.5 px-3 text-13")}>
            <WalkIcon className="h-4 w-4" />{t("Gå hit", "Walk here")}<ExternalIcon className="h-3.5 w-3.5" />
          </a>
        )}
        {pin && (
          <a href={pin} target="_blank" rel="noopener noreferrer" className={buttonClass("secondary", "min-h-11 px-4 text-13")}>
            {t("Öppna i Maps", "Open in Maps")}<ExternalIcon className="h-3.5 w-3.5" />
          </a>
        )}
      </div>
      <div role="group" aria-label={t("Ändra stopp", "Edit stop")} className="border-t-line border-parranda-line-faint pt-2">
        <div className="-ml-2 flex flex-wrap items-center">
          <button type="button" onClick={onRemove} className={removeClass}>
            <TrashIcon className="h-4 w-4" />
            {t("Ta bort ur dagen", "Remove from day")}
          </button>
          {children}
        </div>
      </div>
    </>
  );
}

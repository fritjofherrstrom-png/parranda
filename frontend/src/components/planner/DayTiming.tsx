import { ClockIcon, WalkIcon, ChevronDownIcon } from "../shared/icons";
import { buttonClass } from "../shared/ui";
import type { dayTiming, timeSuggestion } from "../../lib/time-comparison";
import type { Translate } from "./copy";

type Timing = NonNullable<ReturnType<typeof dayTiming>>;

/** Reading the time budget is local. Only a separate, explicit edit can replan. */
export default function DayTiming({ timing, t, editHours, suggestion, apply }: {
  timing: Timing; t: Translate; editHours?: () => void;
  suggestion: ReturnType<typeof timeSuggestion>; apply: () => void;
}) {
  const { start, done, visits, walk, wait, uncertain } = timing;
  const duration = (minutes: number) => {
    const hours = Math.floor(minutes / 60), rest = minutes % 60;
    return [hours && t(`${hours} tim`, `${hours} h`), rest && `${rest} min`].filter(Boolean).join(" ") || "0 min";
  };
  const parts = [
    { name: t("Besök", "Visits"), minutes: visits, color: "bg-parranda-ink" },
    { name: t("Till fots", "Walking"), minutes: walk, color: "bg-parranda-terracotta" },
    ...(wait ? [{ name: t("Väntetid", "Waiting"), minutes: wait, color: "bg-parranda-ink-meta" }] : []),
  ];
  return (
    <details data-day-timing="" className="group mt-1 rounded-parranda-btn bg-parranda-fill text-parranda-ink">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1 rounded-parranda-btn px-3 py-2 text-15 font-semibold tabular-nums hover:bg-parranda-fill-strong max-[359px]:text-13 [&::-webkit-details-marker]:hidden">
        <span className="sr-only">{t("Tidsöversikt", "Day timing")} </span>
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1">
          <span className="inline-flex items-center gap-1.5">
            <ClockIcon className="h-4 w-4 shrink-0" />
            {t("Ca", "Approx.")} {start}–{done}
          </span>
          <span className="inline-flex items-center gap-1">
            <WalkIcon className="h-4 w-4 shrink-0" />
            {t(`${walk} min till fots`, `${walk} min on foot`)}
          </span>
          {suggestion && <span className="basis-full text-13 text-parranda-clay">
            {suggestion.kind === "wait"
              ? t(`Vänta ${suggestion.saved} min mindre`, `Cut waiting by ${suggestion.saved} min`)
              : t(`Kortare alternativ · ${walk - suggestion.minutes} min till fots`, `Shorter option · ${walk - suggestion.minutes} min on foot`)}
          </span>}
        </span>
        <ChevronDownIcon className="h-4 w-4 shrink-0 group-open:rotate-180" />
      </summary>
      <div className="px-3 pb-3 text-15">
        <div className="flex flex-wrap items-center justify-between gap-x-2">
          <strong>{t("Totalt", "Total")} {duration(visits + walk + wait)}</strong>
          {editHours && <button type="button" className={buttonClass("quiet", "-mr-2 min-h-11 px-2 text-13 underline underline-offset-4")}
            onClick={event => {
              const details = event.currentTarget.closest("details");
              if (details) details.open = false;
              editHours();
            }}>{t("Ändra tider", "Change hours")}</button>}
        </div>
        <div aria-hidden="true" className="my-2 flex h-2 gap-0.5 overflow-hidden rounded-full">
          {parts.map(part => part.minutes > 0 && <span key={part.name} className={part.color} style={{ flex: part.minutes }} />)}
        </div>
        <dl className="space-y-1">
          {parts.map(part => <div key={part.name} className="flex justify-between gap-2">
            <dt className="flex items-center gap-2"><span className={`h-2 w-2 rounded-full ${part.color}`} />{part.name}</dt>
            <dd className="tabular-nums">{duration(part.minutes)}</dd>
          </div>)}
        </dl>
        {suggestion && <div data-time-suggestion="" className="mt-3 border-t-line border-parranda-line pt-3 [overflow-wrap:anywhere]">
          <p className="leading-snug">{suggestion.kind === "wait"
            ? t(`Med samma stopp sparar du ${suggestion.saved} min väntan och är ändå klar cirka ${done}.`,
                `With these stops you could wait ${suggestion.saved} min less and still finish around ${done}.`)
            : t(`Sluta vid ${suggestion.previous} så slipper du sista promenaden på ${suggestion.minutes} min till ${suggestion.name}.`,
                `Finish at ${suggestion.previous} to skip the last ${suggestion.minutes} min walk to ${suggestion.name}.`)}</p>
          <button type="button" className={buttonClass("secondary", "mt-2 min-h-11 max-w-full px-3 text-15")}
            onClick={apply}>{suggestion.kind === "wait"
              ? t(`Börja ${suggestion.start}`, `Start at ${suggestion.start}`)
              : t("Ta bort sista stoppet", "Remove last stop")}</button>
          <p className="mt-1 text-13 text-parranda-ink-muted">{t("Dagen räknas om. Du kan ångra.", "Your day will be replanned. You can undo this.")}</p>
        </div>}
        <p className="mt-2 text-pretty text-13 leading-relaxed text-parranda-ink-muted">
          {t("Från första till sista besöket. Sluttiden avrundas till fem minuter.",
            "From the first visit through the last. The finish is rounded to five minutes.")}
          {uncertain && t(" Öppettider är obekräftade för vissa stopp.", " Opening hours are unconfirmed for some stops.")}
        </p>
      </div>
    </details>
  );
}

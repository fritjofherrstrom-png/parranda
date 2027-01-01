import { placeKindLabel } from "../../lib/place-choice.mjs";
import { LocationIcon } from "../shared/icons";
import { busyButton, pressRow } from "../shared/ui";

export type PlaceChoice = {
  label: string; title?: string | null; context?: string; kind?: string; query?: string;
  selection_id: string; place_ref?: string; attribution?: string; license?: string;
};

/** A row of the list: the full width is the target, and only a hairline sets it off. */
export const choiceRow = `-mx-2 flex w-[calc(100%+1rem)] rounded-parranda-btn px-2 text-left text-parranda-ink hover:bg-parranda-fill-faint aria-disabled:opacity-60 aria-busy:cursor-progress ${pressRow}`;

/**
 * Places the reader may have meant, as one calm list. `suggested` marks near
 * matches for a place that was not found; they are offered, never chosen.
 */
export function PlaceChoices({ intake, pending, locationPending, locationFailed, onChoose, onNarrow, suggested = false, t }: {
  intake: any; pending: boolean; locationPending: boolean; locationFailed: boolean; suggested?: boolean;
  onChoose: (choice: PlaceChoice) => void; onNarrow?: () => void; t: (sv: string, en: string) => string;
}) {
  const choices: PlaceChoice[] = (Array.isArray(intake?.candidates) ? intake.candidates : [])
    .filter((c: any) => typeof c?.label === 'string' && typeof c?.selection_id === 'string' && c.selection_id).slice(0, 5);
  const invalid = intake?.blockers?.includes('place_selection_invalid');
  const credits = [...new Set(choices.filter(c => c.attribution).map(c => `${c.attribution}${c.license ? ` · ${c.license}` : ''}`))];
  if (!choices.length && !invalid) return null;
  return <section aria-label={t('Välj plats', 'Choose place')} className="flex w-full flex-col">
    <p role="status" className="text-15 text-parranda-ink">{invalid ? t('Ditt tidigare platsval behöver bekräftas igen.', 'Your previous place choice needs confirming again.')
      : suggested ? t('Menade du …?', 'Did you mean …?') : t('Vilken plats menar du?', 'Which place do you mean?')}</p>
    {choices.length > 0 && <ul className="mt-3 flex flex-col">
      {choices.map(choice => {
        const context = [placeKindLabel(choice.kind, t), choice.context].filter(Boolean).join(' · ');
        return <li key={choice.selection_id} className="border-t-line border-parranda-line-faint">
          <button type="button" {...busyButton(pending || locationPending, () => onChoose(choice))}
            className={`min-h-14 flex-col justify-center py-2.5 ${choiceRow}`}>
            <span className="block text-17 font-bold leading-tight wrap-anywhere">{choice.title || choice.label}</span>
            {choice.title && context && <span className="mt-1 block text-13 leading-snug text-parranda-ink-meta wrap-anywhere">{context}</span>}
          </button>
        </li>;
      })}
    </ul>}
    {onNarrow && <div className={`border-t-line border-parranda-line-faint${choices.length ? '' : ' mt-3'}`}>
      <button type="button" {...busyButton(pending || locationPending, onNarrow)}
        className={`min-h-14 items-center gap-2 py-2.5 text-15 font-semibold ${choiceRow}`}>
        <LocationIcon className="h-4 w-4 shrink-0" />
        {locationPending ? t('Hämtar position …', 'Getting location …') : t('Använd min position för att avgränsa sökningen', 'Use my location to narrow the search')}
      </button>
    </div>}
    {onNarrow && locationFailed && <p role="status" className="mt-1 text-13 leading-relaxed">{t('Positionen kunde inte hämtas. Välj en plats ovan eller lägg till stad eller region.', 'Your location could not be obtained. Choose a place above or add a city or region.')}</p>}
    {credits.map(credit => <p key={credit} className="mt-2 text-11 text-parranda-ink-meta">{credit}</p>)}
  </section>;
}

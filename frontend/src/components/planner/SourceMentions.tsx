import { readSourceMentions, type SourceMention } from "../../../../shared/source-mentions.mjs";
import { SourcesIcon } from "../shared/icons";
import { ExternalLinkText, dataLine, inlineLinkTarget } from "../shared/ui";
import type { Lang, Translate } from "./copy";

/**
 * Source mentions (docs/SOURCE_MENTIONS.md): which publications mention or
 * list this place. Server-owned facts only: no fetching, no ratings, no rank,
 * no "recommended by". Invalid metadata shows nothing.
 */
export function stopSourceMentions(stop: any): SourceMention[] {
  return readSourceMentions(stop?.provenance?.source_mentions, stop);
}

const KIND: Record<SourceMention["kind"], [string, string]> = {
  encyclopedia: ["uppslagsverk", "encyclopedia"],
  travel_guide: ["reseguide", "travel guide"],
  local_authority: ["lokal myndighet", "local authority"],
  local_editorial: ["lokal redaktion", "local editorial"],
  editorial: ["redaktionell artikel", "editorial article"],
  event_calendar: ["evenemangskalender", "event calendar"],
};

/** "CC-BY-SA-4.0" → "CC BY-SA 4.0"; other ids as given. */
function licenseLabel(id: string) {
  const cc = /^CC-(BY(?:-SA|-ND|-NC|-NC-SA|-NC-ND)?)-(\d\.\d)$/.exec(id);
  return cc ? `CC ${cc[1]} ${cc[2]}` : id === "CC0-1.0" ? "CC0" : id;
}

function dateLabel(value: string, lang: Lang) {
  return new Intl.DateTimeFormat(lang === "sv" ? "sv-SE" : "en-GB", {
    day: "numeric", month: "short", year: "numeric", timeZone: "UTC",
  }).format(new Date(`${value}T12:00:00Z`));
}

/** The row's quiet count: "Nämnd i 3 källor". A Meta line, never a badge or a score. */
export function SourceMentionCount({ count, t }: { count: number; t: Translate }) {
  if (count < 1) return null;
  return (
    <span className={`${dataLine} leading-snug`} data-source-mention-count={count}>
      {count === 1 ? t("Nämnd i 1 källa", "Mentioned in 1 source") : t(`Nämnd i ${count} källor`, `Mentioned in ${count} sources`)}
    </span>
  );
}

/**
 * The open stop's fact row: the sign, then each publisher as a link to the
 * page that mentions the place. Rendered inside the facts grid (sign column,
 * text column), so it lines up with the address and hours.
 */
export function SourceMentionFact({ mentions, t }: { mentions: SourceMention[]; t: Translate }) {
  if (!mentions.length) return null;
  return (
    <>
      <SourcesIcon className="mt-px h-4 w-4 text-parranda-ink-meta" />
      <span className="min-w-0" data-source-mentions>
        {t("Nämnd i", "Mentioned in")}{" "}
        {mentions.map((row, i) => (
          <span key={row.publisher_id}>
            {i > 0 && <span aria-hidden="true"> · </span>}
            {i > 0 && <span className="sr-only">, </span>}
            <a
              href={row.url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`${row.publisher}: ${row.title}`}
              className={`${inlineLinkTarget} underline decoration-parranda-line-strong underline-offset-4 hover:text-parranda-ink`}
            >
              <ExternalLinkText text={row.publisher} />
            </a>
          </span>
        ))}
      </span>
    </>
  );
}

/**
 * What each source is, for "About this place information": the kind of
 * publication, the page, its own date, when Parranda checked it, its licence,
 * and what is not known (independence, sponsorship).
 */
export function SourceMentionDetails({ mentions, t, lang }: { mentions: SourceMention[]; t: Translate; lang: Lang }) {
  if (!mentions.length) return null;
  const unknown = mentions.some(row => row.independence === "unknown" || row.sponsorship === "unknown");
  return (
    <div className="flex flex-col gap-2" data-source-mention-details>
      <ul className="flex flex-col gap-2">
        {mentions.map(row => {
          const [kindSv, kindEn] = KIND[row.kind];
          const own = row.updated_on || row.published_on;
          return (
            <li key={row.publisher_id} className="text-13 leading-relaxed text-parranda-ink-meta">
              <span className="font-semibold text-parranda-ink-soft">{row.publisher}</span>
              {` · ${t(kindSv, kindEn)} · `}
              <span lang={row.lang ?? undefined}>”{row.title}”</span>
              <span className="block">
                {own && <>{row.updated_on ? t("Uppdaterad", "Updated") : t("Publicerad", "Published")}{" "}<time dateTime={own}>{dateLabel(own, lang)}</time>{" · "}</>}
                {t("Kontrollerad", "Checked")}{" "}<time dateTime={row.checked_on}>{dateLabel(row.checked_on, lang)}</time>
                {row.license && <>{" · "}{licenseLabel(row.license)}</>}
                {row.sponsorship === "sponsored" && <>{" · "}{t("Sponsrat innehåll", "Sponsored content")}</>}
                {row.independence === "not_independent" && <>{" · "}{t("Inte en oberoende källa", "Not an independent source")}</>}
              </span>
            </li>
          );
        })}
      </ul>
      <p className="text-13 leading-relaxed text-parranda-ink-meta">
        {t("Källorna nämner eller listar platsen. Parranda visar inga betyg.", "These sources mention or list the place. Parranda shows no ratings.")}
        {unknown && <>{" "}{t("Källornas oberoende och eventuella samarbeten är inte prövade.", "Their independence and any commercial ties have not been checked.")}</>}
      </p>
    </div>
  );
}

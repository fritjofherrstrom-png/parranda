/**
 * The page for an address Parranda does not have: a typo, a stale link, a city
 * path that was never registered. Until the 15 Dec audit (P2.11) the server
 * answered those with the bare words "Not found": no frame, no way home, and
 * English on a Swedish link.
 *
 * It stands in the landing's own frame (the app bar with home, theme and
 * language), says in the landing's signage voice that there is nothing here,
 * and offers the one way on: back to where a day starts.
 */
import AppBar from "./shared/AppBar";
import { buttonClass, dataLine } from "./shared/ui";

export default function NotFoundPage({ lang }: { lang: "sv" | "en" }) {
  const t = (sv: string, en: string) => (lang === "en" ? en : sv);

  return (
    <div className="mx-auto flex min-h-svh w-full max-w-6xl flex-col px-4 pt-3 sm:px-8 sm:pt-5">
      <AppBar lang={lang} homeLabel={t("Parranda — till startsidan", "Parranda — home")} languageLabel={t("Språk", "Language")} />

      {/* The landing's rhythm: high on a phone so the action is in reach of
          the thumb, centred on a wider screen. */}
      <main className="flex flex-1 flex-col justify-start gap-7 pt-[12svh] pb-10 sm:justify-center sm:gap-9 sm:py-16">
        <header className="flex flex-col gap-4">
          {/* The status code for those who look for it, in the data voice. */}
          <p className={dataLine}>404</p>
          {/* Line height 1, not the landing's 0.86: "HÄR" wraps under a
              full line, and its dots need room below the line above. */}
          <h1 className="type-display text-[clamp(2.75rem,14vw,3.5rem)] leading-none text-parranda-ink min-[400px]:text-[4rem] sm:text-[6rem]">
            {t("Inget stopp här", "No stop here")}
            <em className="not-italic text-parranda-ember">.</em>
          </h1>
          <p className="max-w-[30ch] text-17 leading-relaxed text-pretty text-parranda-ink-muted sm:max-w-md sm:text-xl">
            {t(
              "Adressen leder inte till någon sida i\u00a0Parranda. Börja från en plats i\u00a0stället.",
              "This address doesn't lead to a page in\u00a0Parranda. Start from a place instead.",
            )}
          </p>
        </header>

        <a href={`/?lang=${lang}`} className={buttonClass("primary", "min-h-14 self-start px-8 text-17 [font-stretch:110%] sm:min-h-16")}>
          {t("Välj en plats", "Choose a place")}
        </a>
      </main>
    </div>
  );
}

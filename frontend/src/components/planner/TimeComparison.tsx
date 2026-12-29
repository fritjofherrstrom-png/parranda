import { useId, useLayoutEffect, useRef, useState } from "react";
import { walkingDistanceLabel } from "../../lib/route-context-view.mjs";
import { type Comparison, type ComparisonTiming, type ReviewedEdit, type TimeChoice } from "../../lib/time-comparison";
import { ClockIcon, WalkIcon } from "../shared/icons";
import { busyButton, buttonClass } from "../shared/ui";
import type { Lang, Translate } from "./copy";

type Preview = { result: Comparison; answer: ReviewedEdit };
type Stage = { kind: "route" } | { kind: "events"; timing: ComparisonTiming | null };
type Props = {
  t: Translate;
  lang: Lang;
  start: string;
  end: string;
  options: TimeChoice[];
  walk: number;
  editHours: () => void;
  request: (choice: TimeChoice, signal: AbortSignal, waitingForEvents: (timing: ComparisonTiming | null) => void) => Promise<Preview | null>;
  accept: (choice: TimeChoice, answer: ReviewedEdit) => boolean;
};

function WaitingForEvents({ timing, t }: { timing: ComparisonTiming | null; t: Translate }) {
  return <>
    {timing && <span className="mb-1 block">
      <strong className="block text-15 text-parranda-ink">
        {t(`Preliminärt · ${timing.walk} min till fots · klar ${timing.done}`,
          `Estimate · ${timing.walk} min on foot · finish ${timing.done}`)}
      </strong>
      {timing.margin === 0 && t("Ingen tidsmarginal. ", "No time to spare. ")}
      {timing.uncertain && t("Öppettider obekräftade.", "Opening hours unconfirmed.")}
    </span>}
    {t("Hämtar evenemang … Du kan avbryta.", "Checking events … You can cancel.")}
  </>;
}

// The candidate and its server receipt live only here until the reader
// accepts. Neither opening this panel nor dismissing it is a planner edit.
export default function TimeComparison({ t, lang, start, end, options, walk, editHours, request, accept }: Props) {
  const [open, setOpen] = useState(false);
  const [slot, setSlot] = useState(0);
  const [limit, setLimit] = useState(false);
  const [stage, setStage] = useState<Stage | null>(null);
  const working = stage !== null;
  const [notice, setNotice] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const task = useRef<AbortController | null>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const id = useId();
  const choice = options[slot];
  const replace = choice.edit.action === "replace";
  const { conflict } = choice;
  function reset() {
    task.current?.abort();
    task.current = null;
    setStage(null);
    setPreview(null);
    setNotice("");
  }
  function close() {
    reset();
    setOpen(false);
    toggle.current?.focus();
  }
  useLayoutEffect(() => {
    const hide = () => { reset(); setOpen(false); };
    window.addEventListener("pagehide", hide);
    return () => {
      window.removeEventListener("pagehide", hide);
      task.current?.abort();
    };
  }, []);
  // A walk above the selected limit may be inspected only after relaxing
  // it. Keep the answer here so that doing so never asks for another route.
  const overLimit = preview && limit && preview.result.walk > walk;
  const result = overLimit ? null : preview?.result;
  useLayoutEffect(() => {
    if (result && panel.current?.contains(document.activeElement)) heading.current?.focus();
  }, [result]);

  async function check() {
    if (task.current || conflict) return;
    const controller = new AbortController();
    task.current = controller;
    setStage({ kind: "route" });
    setNotice("");
    try {
      // Only the comparison asks for a shorter walk. Apply keeps the exact
      // reviewed stops, without replaying the search on a future edit.
      const query = limit && replace && Number.isInteger(walk) && walk <= 1440
        ? { ...choice, edit: { ...choice.edit, walk_limit_minutes: walk } } : choice;
      const offer = await request(query, controller.signal, estimate => {
        if (task.current !== controller) return;
        setStage({ kind: "events", timing: estimate && limit && estimate.walk > walk ? null : estimate });
      });
      if (controller.signal.aborted) return;
      if (!offer) {
        setNotice(t("Hittade inget förslag som ryms med de här valen. Din dag är kvar.",
          "Couldn’t find an alternative that fits these choices. Your day is unchanged."));
      } else setPreview(offer);
    } catch {
      if (!controller.signal.aborted) setNotice(t("Kunde inte jämföra just nu. Din dag är kvar. Försök igen.",
        "Couldn’t compare right now. Your day is unchanged. Please try again."));
    } finally {
      if (task.current === controller) {
        task.current = null;
        setStage(null);
      }
    }
  }

  const difference = result ? result.walk - walk : 0;
  const distance = walkingDistanceLabel(result?.distance, lang);
  const buttonSize = "min-h-11 px-3 text-15";
  return (
    <div data-time-comparison="" className="mt-1 text-15 text-parranda-ink" onKeyDown={event => {
      if (open && event.key === "Escape") { event.stopPropagation(); close(); }
    }}>
      <button ref={toggle} type="button" className={buttonClass("secondary", buttonSize)} aria-expanded={open}
        aria-controls={id} onClick={() => open ? close() : setOpen(true)}>
        <ClockIcon className="h-4 w-4 shrink-0" />
        {t("Jämför med samma tider", "Compare with the same hours")}
      </button>
      <div id={id} ref={panel} hidden={!open} className="[overflow-wrap:anywhere]">
        {open && <div className="mt-3 space-y-3 border-l-2 border-parranda-line pl-3 motion-safe:animate-panel-in">
          {preview && result ? <>
            <div>
              <h2 tabIndex={-1} ref={heading} className="text-17 font-bold leading-snug">
                {t(`Klar runt ${result.done}`, `Finish around ${result.done}`)}
              </h2>
              <p className="text-13 leading-relaxed text-parranda-ink-muted">
                {start}–{end} · {result.margin === 0 ? t("Ingen tidsmarginal", "No time to spare")
                  : t(`Cirka ${result.margin} min till godo`, `Around ${result.margin} min to spare`)}
              </p>
            </div>
            <p className="leading-snug">{replace ? t("Byt ut", "Replace") : t("Ta bort", "Remove")} <strong>{choice.label}</strong>
              {replace && <> {t("mot", "with")} <strong>{result.stops.find(s => s.added)?.label}</strong></>}.</p>
            <ol className="space-y-1">
              {result.stops.map((s, i) => <li key={i} className="flex items-baseline gap-3 text-13">
                <span className="type-data tabular-nums text-parranda-ink-meta">{s.at}</span>
                <span className={s.added ? "font-bold" : ""}>{s.label}{s.uncertain &&
                  <span className="block font-normal text-parranda-ink-muted">{t("Öppettider obekräftade", "Opening hours unconfirmed")}</span>}</span>
              </li>)}
            </ol>
            <div className="flex items-start gap-2 text-13 text-parranda-ink-muted">
              <WalkIcon className="mt-0.5 h-4 w-4 shrink-0" />
              <p>{t(`${result.walk} min till fots`, `${result.walk} min on foot`)}{distance && ` · ${distance}`}<br />
                <strong className="text-parranda-ink">{difference === 0 ? t("Samma gångtid", "Same walking time")
                  : difference > 0 ? t(`${difference} min mer än nu`, `${difference} min more than now`)
                  : t(`${-difference} min mindre än nu`, `${-difference} min less than now`)}</strong></p>
            </div>
            <div className="flex flex-wrap gap-1">
              <button type="button" className={buttonClass("primary", buttonSize)} onClick={() => {
                if (!accept(choice, preview.answer)) {
                  reset();
                  setNotice(t("Tiden eller dagen har ändrats. Jämför igen.", "The time or day has changed. Compare again."));
                }
              }}>{t("Använd förslaget", "Use alternative")}</button>
              <button type="button" className={buttonClass("quiet", buttonSize)} onClick={close}>{t("Behåll dagen", "Keep current day")}</button>
            </div>
          </> : <>
            <div>
              <p className="font-bold tabular-nums">{start}–{end}</p>
              <p className="text-13 text-parranda-ink-muted">{t("Övriga stopp ligger kvar i samma ordning. Du får se förslaget innan du väljer.", "Other stops stay in order. Preview the change before you decide.")}</p>
            </div>
            <label className="block text-13 font-semibold">
              {replace ? t("Vilket stopp kan du byta?", "Which stop could you swap?") :
                t("Vilket stopp kan du avstå från?", "Which stop could you leave out?")}
              <select value={slot} className="mt-1 block min-h-11 w-full min-w-0 truncate rounded-parranda-btn bg-parranda-fill px-3 text-base font-semibold"
                onChange={event => { reset(); setSlot(Number(event.target.value)); }}>
                {options.map((option, i) => <option key={option.edit.candidate_id} value={i}>{option.label}</option>)}
              </select>
            </label>
            {!conflict && <label className="flex min-h-11 cursor-pointer items-center gap-2 text-15">
              <input type="checkbox" className="h-5 w-5 shrink-0 accent-parranda-terracotta" checked={limit}
                onChange={event => { if (working) reset(); setLimit(event.target.checked); setNotice(""); }} />
              {t(`Gå högst ${walk} min totalt`, `Walk at most ${walk} min in total`)}
            </label>}
            <div role="status" className="empty:hidden text-pretty text-13 leading-relaxed text-parranda-ink-muted">{conflict
              ? t(`${conflict.name || "Besöken som blir kvar"} tar cirka ${conflict.stay} min. Du har ${conflict.available} min totalt, inklusive gångtid.`,
                `${conflict.name || "The remaining visits"} · about ${conflict.stay} min. You have ${conflict.available} min in total, including the walk.`)
              : stage?.kind === "events"
              ? <WaitingForEvents timing={stage.timing} t={t} />
              : working
              ? limit && replace
                ? t(`Letar efter ett byte med högst ${walk} min till fots …`, `Looking for a swap with at most ${walk} min on foot …`)
                : t("Kontrollerar besök och gångtid …", "Checking visits and walking time …")
              : overLimit && preview ? t(
                `Förslaget kräver ${preview.result.walk} min till fots. Du valde högst ${walk} min. Din dag är kvar.`,
                `This would take ${preview.result.walk} min on foot. Your limit is ${walk} min. Your day is unchanged.`) : notice}</div>
            <div className="flex flex-wrap gap-1">
              {conflict ? (
                <button type="button" className={buttonClass("secondary", buttonSize)} onClick={() => { close(); editHours(); }}>
                  {t("Ändra tider", "Change hours")}
                </button>
              ) : overLimit ? (
                <button type="button" className={buttonClass("secondary", buttonSize)} onClick={() => setLimit(false)}>
                  {t("Visa utan gånggräns", "Show without the limit")}
                </button>
              ) : (
                <button type="button" className={buttonClass("secondary", buttonSize)} {...busyButton(working, check)}>
                  {t("Visa förslag", "Show alternative")}
                </button>
              )}
              <button type="button" className={buttonClass("quiet", buttonSize)} onClick={close}>{t("Avbryt", "Cancel")}</button>
            </div>
          </>}
        </div>}
      </div>
    </div>
  );
}

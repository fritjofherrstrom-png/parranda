import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  PLACE_REPORT_COMMENT_MAX,
  PLACE_REPORT_HOURS_MAX,
  PLACE_REPORT_KINDS,
  openStreetMapUrl,
  sendPlaceReport,
  type PlaceReportKind,
  type PlaceReportTarget,
} from "../../lib/owner-session.mjs";
import { CheckIcon } from "../shared/icons";
import { ExternalLinkText, busyButton, buttonClass, inlineLinkTarget, pillClass } from "../shared/ui";
import type { Translate } from "./copy";

// Also the owner's queue's words for what a report says (OwnerDesk).
export const KIND_LABELS: Record<PlaceReportKind, [string, string]> = {
  closed: ["Har stängt för gott", "Closed for good"],
  wrong_type: ["Fel sorts ställe", "Wrong kind of place"],
  wrong_hours: ["Fel öppettider", "Wrong opening hours"],
  wrong_location: ["Fel plats på kartan", "Wrong spot on the map"],
  other: ["Något annat", "Something else"],
};

// Fields at 16px, so a phone does not zoom into them; the fill deepens under
// the pointer and becomes the surface while you type, as the landing search.
const field =
  "w-full rounded-parranda-btn bg-parranda-fill px-3 py-2.5 text-[1rem] leading-snug text-parranda-ink placeholder:text-parranda-ink-meta " +
  "transition-[background-color] duration-150 ease-out hover:bg-parranda-fill-strong focus:bg-parranda-surface";

/**
 * "Something wrong with this place?" at the end of a stop's place information.
 * Anyone can say what is wrong; the report goes to the owner's queue and never
 * changes a day by itself. No account, no name: the form says so. Shown only
 * when this server takes reports (useOwnerSession).
 */
export default function PlaceReport({ target, t }: { target: PlaceReportTarget; t: Translate }) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<PlaceReportKind | null>(null);
  const [comment, setComment] = useState("");
  const [hours, setHours] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "failed">("idle");
  const [missingKind, setMissingKind] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const firstChoice = useRef<HTMLButtonElement>(null);
  const thanks = useRef<HTMLParagraphElement>(null);
  const honeypot = useRef<HTMLInputElement>(null);
  const focusOpener = useRef(false);
  const osm = openStreetMapUrl(target.id);

  useEffect(() => {
    if (open) firstChoice.current?.focus();
    else if (focusOpener.current) {
      focusOpener.current = false;
      opener.current?.focus();
    }
  }, [open]);
  useEffect(() => {
    if (state === "sent") thanks.current?.focus();
  }, [state]);

  if (state === "sent") {
    return (
      <p ref={thanks} tabIndex={-1} role="status" className="flex items-center gap-1.5 text-13 leading-relaxed text-parranda-ink-soft">
        <CheckIcon className="h-3.5 w-3.5 shrink-0" />
        {t("Tack! Vi tittar på det.", "Thanks! We'll take a look.")}
      </p>
    );
  }
  if (!open) {
    return (
      <p className="text-13 leading-relaxed">
        <button
          ref={opener}
          type="button"
          onClick={() => setOpen(true)}
          className={`${inlineLinkTarget} font-semibold text-parranda-ink-meta underline decoration-parranda-line-strong underline-offset-4 hover:text-parranda-ink`}
        >
          {t("Något fel med stället?", "Something wrong with this place?")}
        </button>
      </p>
    );
  }

  const close = () => {
    focusOpener.current = true;
    setOpen(false);
    setKind(null);
    setComment("");
    setHours("");
    setMissingKind(false);
    setState("idle");
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (state === "sending") return;
    if (!kind) {
      setMissingKind(true);
      firstChoice.current?.focus();
      return;
    }
    setState("sending");
    try {
      const ok = await sendPlaceReport({ target, kind, comment, hours, website: honeypot.current?.value ?? "" });
      setState(ok ? "sent" : "failed");
    } catch {
      setState("failed");
    }
  };

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-3 pt-1" aria-label={t("Rapportera ett fel", "Report a problem")}>
      <fieldset className="min-w-0" aria-describedby={missingKind ? "place-report-kind-needed" : undefined}>
        <legend className="mb-2 text-13 font-bold text-parranda-ink">{t("Vad stämmer inte?", "What's not right?")}</legend>
        <div className="flex flex-wrap gap-2">
          {PLACE_REPORT_KINDS.map((option, index) => (
            <button
              key={option}
              ref={index === 0 ? firstChoice : undefined}
              type="button"
              aria-pressed={kind === option}
              onClick={() => { setKind(option); setMissingKind(false); }}
              className={pillClass(kind === option, "px-3.5")}
            >
              {kind === option && <CheckIcon className="h-3 w-3 shrink-0" />}
              {t(...KIND_LABELS[option])}
            </button>
          ))}
        </div>
        {missingKind && (
          <p id="place-report-kind-needed" role="alert" className="mt-2 text-13 leading-snug text-parranda-ink">
            {t("Välj vad som inte stämmer.", "Choose what's not right.")}
          </p>
        )}
      </fieldset>
      {kind === "wrong_hours" && (
        <label className="flex flex-col gap-1.5 text-13 font-semibold text-parranda-ink-soft">
          {t("Rätt tider, om du vet dem", "The right hours, if you know them")}
          <input
            value={hours}
            onChange={(event) => setHours(event.target.value)}
            maxLength={PLACE_REPORT_HOURS_MAX}
            autoComplete="off"
            placeholder={t("t.ex. tis–lör 10–18", "e.g. Tue–Sat 10–18")}
            className={field}
          />
        </label>
      )}
      <label className="flex flex-col gap-1.5 text-13 font-semibold text-parranda-ink-soft">
        {t("Något mer? (valfritt)", "Anything else? (optional)")}
        <textarea
          value={comment}
          onChange={(event) => setComment(event.target.value)}
          maxLength={PLACE_REPORT_COMMENT_MAX}
          rows={3}
          className={`${field} resize-none`}
        />
      </label>
      {/* For bots only: people never see or reach it. */}
      <input ref={honeypot} name="website" type="text" tabIndex={-1} autoComplete="off" aria-hidden="true"
        className="absolute -left-[10000px] h-px w-px overflow-hidden opacity-0" />
      <p className="text-13 leading-relaxed text-parranda-ink-meta">
        {t("Rapporten ändrar inte dagen. Inget om dig sparas.", "A report doesn't change the day. Nothing about you is stored.")}
        {/* The place's own source can be put right for everyone. */}
        {osm && (
          <span className="mt-1 block">
            <a href={osm} target="_blank" rel="noopener noreferrer"
              className={`${inlineLinkTarget} underline decoration-parranda-line-strong underline-offset-4 hover:text-parranda-ink`}>
              <ExternalLinkText text={t("Rätta det för alla i OpenStreetMap", "Fix it for everyone in OpenStreetMap")} />
            </a>
          </span>
        )}
      </p>
      <div className="flex flex-wrap gap-2">
        <button type="submit" {...busyButton(state === "sending", () => {})} className={buttonClass("primary", "min-h-11 px-4 text-13")}>
          {state === "sending" ? t("Skickar …", "Sending …") : t("Skicka", "Send")}
        </button>
        <button type="button" onClick={close} className={buttonClass("secondary", "min-h-11 px-4 text-13")}>
          {t("Avbryt", "Cancel")}
        </button>
      </div>
      {state === "failed" && (
        <p role="alert" className="text-13 leading-snug text-parranda-ink">
          {t("Det gick inte att skicka. Försök igen om en stund.", "That didn't go through. Try again in a moment.")}
        </p>
      )}
    </form>
  );
}

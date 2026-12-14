import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  OWNER_HIDE_REASONS,
  OWNER_REASON_MAX,
  OWNER_TYPE_CHOICES,
  type OwnerCorrectionRequest,
  type OwnerCorrectionResult,
  type OwnerHideReason,
} from "../../lib/owner-corrections.mjs";
import type { SuggestedCorrection } from "../../lib/owner-desk.mjs";
import { CheckIcon, HideIcon, TagIcon } from "../shared/icons";
import { busyButton, buttonClass, pillClass } from "../shared/ui";
import { typeLabel, type Lang, type Translate } from "./copy";

const HIDE_REASON_LABELS: Record<OwnerHideReason, [string, string]> = {
  not_a_place: ["Inte ett ställe att besöka", "Not a place to visit"],
  closed: ["Har stängt för gott", "Closed for good"],
  not_here: ["Finns inte här", "Not here"],
  other: ["Annat", "Other"],
};

// The report form's fields: 16px, so a phone does not zoom into them.
const field =
  "w-full rounded-parranda-btn bg-parranda-fill px-3 py-2.5 text-[1rem] leading-snug text-parranda-ink placeholder:text-parranda-ink-meta " +
  "transition-[background-color] duration-150 ease-out hover:bg-parranda-fill-strong focus:bg-parranda-surface";

type Form = "hide" | "set_type";
type Problem = "reason" | "other_text" | "type" | Exclude<OwnerCorrectionResult, "saved"> | null;

/**
 * The owner's corrections, in an open stop under the day's own edits: Hide
 * everywhere and Fix the type. Each opens a short form; saving writes the
 * correction for every day and rebuilds this one like Replace (the planner's
 * correctStop), and the receipt above the stops can take it back. Shown only
 * to the signed-in owner (useOwnerSession), who sees this instead of the
 * public "Something wrong with this place?".
 *
 * The owner's desk (/owner) uses the same forms for a reported place: there
 * `note` says what saving does instead, `suggest` starts the form the report
 * points at, and `children` (Dismiss) joins the row of actions.
 */
export default function OwnerCorrection({ name, currentType, busy, actionClass, t, lang, onCorrect, note: saveNote, suggest, children }: {
  name: string;
  currentType: string | null;
  /** Another change of the day is under way: the forms wait for it. */
  busy: boolean;
  /** The day's own edit words (StopLine), so the two rows read as one kind. */
  actionClass: string;
  t: Translate;
  lang: Lang;
  onCorrect: (request: OwnerCorrectionRequest) => Promise<OwnerCorrectionResult>;
  /** What saving does, where that is not the day view's rebuild. */
  note?: string;
  /** The reason a report points at, chosen when its form opens. */
  suggest?: SuggestedCorrection | null;
  /** More actions at the end of the row. */
  children?: ReactNode;
}) {
  const [open, setOpen] = useState<Form | null>(null);
  const [reason, setReason] = useState<OwnerHideReason | null>(null);
  const [otherText, setOtherText] = useState("");
  const [type, setType] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<Problem>(null);
  const hideOpener = useRef<HTMLButtonElement>(null);
  const typeOpener = useRef<HTMLButtonElement>(null);
  const firstChoice = useRef<HTMLButtonElement>(null);
  const otherField = useRef<HTMLInputElement>(null);
  const returnFocus = useRef<Form | null>(null);
  const problemId = useId();
  const types = OWNER_TYPE_CHOICES.filter((choice) => choice.type !== currentType && typeLabel(choice.type, lang));

  useEffect(() => {
    if (open) firstChoice.current?.focus();
    else if (returnFocus.current) {
      (returnFocus.current === "hide" ? hideOpener : typeOpener).current?.focus();
      returnFocus.current = null;
    }
  }, [open]);

  const reset = () => {
    setReason(null);
    setOtherText("");
    setType(null);
    setNote("");
    setProblem(null);
  };
  const toggle = (form: Form) => {
    if (saving) return;
    reset();
    if (open !== form && form === "hide" && suggest?.form === "hide" && suggest.reason) setReason(suggest.reason);
    setOpen(open === form ? null : form);
  };
  const close = () => {
    returnFocus.current = open;
    reset();
    setOpen(null);
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving || !open) return;
    if (busy) {
      setProblem("refused");
      return;
    }
    let request: OwnerCorrectionRequest;
    if (open === "hide") {
      if (!reason) {
        setProblem("reason");
        firstChoice.current?.focus();
        return;
      }
      const words = reason === "other" ? otherText.trim() : t(...HIDE_REASON_LABELS[reason]);
      if (!words) {
        setProblem("other_text");
        otherField.current?.focus();
        return;
      }
      request = { action: "hide", reason: words };
    } else {
      const choice = OWNER_TYPE_CHOICES.find((option) => option.type === type);
      if (!choice) {
        setProblem("type");
        firstChoice.current?.focus();
        return;
      }
      const kind = typeLabel(choice.type, lang);
      request = { action: "set_type", type: choice.type, osm: choice.osm,
        reason: note.trim() || t(`Rätt typ: ${kind}`, `Right type: ${kind}`) };
    }
    setProblem(null);
    setSaving(true);
    let result: OwnerCorrectionResult = "failed";
    try {
      result = await onCorrect(request);
    } catch {
      result = "failed";
    }
    setSaving(false);
    // Saved: the planner closes the stop and the receipt takes over.
    if (result !== "saved") setProblem(result);
  };

  const problemText =
    problem === "reason" ? t("Välj varför.", "Choose why.")
    : problem === "other_text" ? t("Skriv varför.", "Say why.")
    : problem === "type" ? t("Välj vilken sorts ställe det är.", "Choose what kind of place it is.")
    : problem === "signed_out" ? t("Du är inte inloggad som ägare längre. Logga in på /owner och försök igen.",
      "You are no longer signed in as the owner. Sign in at /owner and try again.")
    : problem === "refused" ? t("Dagen kan inte ändras just nu, så inget sparades. Försök igen när den är klar.",
      "The day can't be changed right now, so nothing was saved. Try again once it's ready.")
    : problem === "failed" ? t("Det gick inte att spara. Försök igen om en stund.", "That didn't save. Try again in a moment.")
    : "";
  const choiceProblem = problem === "reason" || problem === "type";

  return (
    <div role="group" aria-label={t("Rätta platsen för alla", "Fix this place for everyone")}>
      <div className="-ml-2 flex flex-wrap items-center">
        <button
          ref={hideOpener}
          type="button"
          aria-expanded={open === "hide"}
          {...busyButton(busy && open !== "hide", () => toggle("hide"))}
          className={`${actionClass} aria-expanded:bg-parranda-fill`}
        >
          <HideIcon className="h-4 w-4" />
          {t("Dölj överallt", "Hide everywhere")}
        </button>
        <button
          ref={typeOpener}
          type="button"
          aria-expanded={open === "set_type"}
          {...busyButton(busy && open !== "set_type", () => toggle("set_type"))}
          className={`${actionClass} aria-expanded:bg-parranda-fill`}
        >
          <TagIcon className="h-4 w-4" />
          {t("Rätta typen", "Fix the type")}
        </button>
        {children}
      </div>
      {open && (
        <form
          onSubmit={submit}
          noValidate
          className="flex flex-col gap-3 pb-1 pt-2"
          aria-label={open === "hide" ? t("Dölj överallt", "Hide everywhere") : t("Rätta typen", "Fix the type")}
        >
          <fieldset className="min-w-0" aria-describedby={choiceProblem ? problemId : undefined}>
            <legend className="mb-2 text-13 font-bold text-parranda-ink">
              {open === "hide" ? t(`Varför ska ${name} bort?`, `Why should ${name} go?`) : t("Vad är det för ställe?", "What kind of place is it?")}
            </legend>
            <div className="flex flex-wrap gap-2">
              {open === "hide"
                ? OWNER_HIDE_REASONS.map((option, index) => (
                    <button
                      key={option}
                      ref={index === 0 ? firstChoice : undefined}
                      type="button"
                      aria-pressed={reason === option}
                      onClick={() => { setReason(option); setProblem(null); }}
                      className={pillClass(reason === option, "px-3.5")}
                    >
                      {reason === option && <CheckIcon className="h-3 w-3 shrink-0" />}
                      {t(...HIDE_REASON_LABELS[option])}
                    </button>
                  ))
                : types.map((option, index) => (
                    <button
                      key={option.type}
                      ref={index === 0 ? firstChoice : undefined}
                      type="button"
                      aria-pressed={type === option.type}
                      onClick={() => { setType(option.type); setProblem(null); }}
                      className={pillClass(type === option.type, "px-3.5")}
                    >
                      {type === option.type && <CheckIcon className="h-3 w-3 shrink-0" />}
                      {typeLabel(option.type, lang)}
                    </button>
                  ))}
            </div>
          </fieldset>
          {open === "hide" && reason === "other" && (
            <label className="flex flex-col gap-1.5 text-13 font-semibold text-parranda-ink-soft">
              {t("Skriv varför", "Say why")}
              <input
                ref={otherField}
                value={otherText}
                onChange={(event) => { setOtherText(event.target.value); if (problem === "other_text") setProblem(null); }}
                maxLength={OWNER_REASON_MAX}
                autoComplete="off"
                aria-describedby={problem === "other_text" ? problemId : undefined}
                className={field}
              />
            </label>
          )}
          {open === "set_type" && (
            <label className="flex flex-col gap-1.5 text-13 font-semibold text-parranda-ink-soft">
              {t("Varför? (valfritt)", "Why? (optional)")}
              <input
                value={note}
                onChange={(event) => setNote(event.target.value)}
                maxLength={OWNER_REASON_MAX}
                autoComplete="off"
                className={field}
              />
            </label>
          )}
          <p className="text-13 leading-relaxed text-parranda-ink-meta">
            {saveNote ?? (open === "hide"
              ? t("Gäller alla dagar, för alla. Den här dagen byggs om utan stället, och du kan ångra.",
                "Applies to every day, for everyone. This day is rebuilt without the place, and you can undo.")
              : t("Gäller alla dagar, för alla. Här byts stoppet mot ett annat, och du kan ångra.",
                "Applies to every day, for everyone. This stop is replaced by another, and you can undo."))}
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="submit" {...busyButton(saving || busy, () => {})} className={buttonClass("primary", "min-h-11 px-4 text-13")}>
              {saving
                ? open === "hide" ? t("Döljer …", "Hiding …") : t("Sparar …", "Saving …")
                : open === "hide" ? t("Dölj överallt", "Hide everywhere") : t("Spara typen", "Save the type")}
            </button>
            <button type="button" onClick={close} className={buttonClass("secondary", "min-h-11 px-4 text-13")}>
              {t("Avbryt", "Cancel")}
            </button>
          </div>
          {problem && (
            <p id={problemId} role="alert" className="text-13 leading-snug text-parranda-ink">{problemText}</p>
          )}
        </form>
      )}
    </div>
  );
}

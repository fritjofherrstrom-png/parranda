/** The day as plain text, for a message or a note. Works offline and for a saved day. */
import { useState } from "react";
import { CheckIcon } from "../shared/icons";
import { buttonClass } from "../shared/ui";
import type { Translate } from "./copy";

export default function CopyDayText({ t, text }: { t: Translate; text: () => string }) {
  const [copied, setCopied] = useState(false);
  // The browser refused the clipboard: the text itself, ready to select.
  const [shown, setShown] = useState<string | null>(null);
  const copy = async () => {
    const value = text();
    try {
      await navigator.clipboard.writeText(value);
      setShown(null);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch { setShown(value); }
  };
  return (
    <>
      <button type="button" onClick={copy} className={buttonClass("secondary", "min-h-11 px-4 text-13 font-bold")}>
        {copied && <CheckIcon className="h-4 w-4" />}
        <span aria-live="polite">{copied ? t("Text kopierad", "Text copied") : t("Kopiera som text", "Copy as text")}</span>
      </button>
      {shown !== null && (
        <textarea readOnly rows={8} value={shown} aria-label={t("Dagen som text", "The day as text")} onFocus={(event) => event.currentTarget.select()}
          className="col-span-2 w-full rounded-parranda-btn bg-parranda-fill p-3 text-17 text-parranda-ink" />
      )}
    </>
  );
}

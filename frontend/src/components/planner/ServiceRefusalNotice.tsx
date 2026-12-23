import { useEffect, useState } from "react";
import type { ComposeServiceRefusal } from "../../lib/compose-service-refusal.mjs";
import type { Translate } from "./copy";
import { busyButton, buttonClass } from "../shared/ui";

/**
 * The server said "not now". Say so, and offer the same question again. When it
 * asked for a pause of a given length, the button waits that pause out.
 */
export default function ServiceRefusalNotice({ refusal, className, t, onRetry }: {
  refusal: ComposeServiceRefusal;
  className: string;
  t: Translate;
  onRetry: () => void;
}) {
  const pause = refusal.kind === "rate_limited" ? refusal.retry_after_seconds ?? 0 : 0;
  const [pausing, setPausing] = useState(pause > 0);
  useEffect(() => {
    setPausing(pause > 0);
    if (!pause) return;
    const timer = window.setTimeout(() => setPausing(false), pause * 1000);
    return () => window.clearTimeout(timer);
  }, [refusal, pause]);
  return (
    <div className={`flex flex-col items-start gap-3 ${className}`}>
      <p role="status">
        {refusal.kind === "busy"
          ? t(
              "Parranda har fullt upp just nu. Försök igen om en stund.",
              "Parranda is busy right now. Try again in a moment.",
            )
          : t(
              `Parranda behöver pausa nya anrop en stund${pause ? ` — försök igen om cirka ${pause} sekunder` : ""}.`,
              `Parranda needs to pause new requests briefly${pause ? ` — try again in about ${pause} seconds` : ""}.`,
            )}
      </p>
      <button type="button" {...busyButton(pausing, onRetry)} aria-busy={undefined} className={buttonClass("secondary", "min-h-11 px-4 text-13")}>
        {t("Försök igen", "Try again")}
      </button>
    </div>
  );
}

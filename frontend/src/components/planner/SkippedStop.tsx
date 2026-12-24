import { UndoIcon } from "../shared/icons";
import { buttonClass } from "../shared/ui";
import type { Translate } from "./copy";

/** Under a stop left out today: the one tap that takes it back. */
export default function SkippedStop({ t, name, onUndo }: { t: Translate; name: string; onUndo: () => void }) {
  return (
    <div data-skipped-stop="" className="ml-14 flex">
      <button type="button" onClick={onUndo} className={buttonClass("quiet", "-ml-2 min-h-11 gap-1.5 px-2 text-13")}>
        <UndoIcon className="h-4 w-4" />
        {t("Ta med igen", "Put it back")}
        <span className="sr-only">: {name}</span>
      </button>
    </div>
  );
}

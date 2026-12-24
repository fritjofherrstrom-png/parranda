import { FOOD_NEEDS, type FoodNeed } from "../../../../shared/food-needs.mjs";
import { CheckIcon } from "../shared/icons";
import { pillClass } from "../shared/ui";
import type { Lang, Translate } from "./copy";

/** What the reader must be able to eat: one quiet row, never one of the seven interests. */
export default function FoodNeeds({ t, lang, needs, onChange }: {
  t: Translate;
  lang: Lang;
  needs: FoodNeed[];
  onChange: (needs: FoodNeed[]) => void;
}) {
  return (
    <fieldset className="min-w-0 border-t-line border-parranda-line-faint pt-4">
      <legend className="float-left mb-1 w-full text-sm font-extrabold text-parranda-ink">{t("Matbehov", "Food needs")}</legend>
      <p className="clear-both mb-2 text-13 leading-relaxed text-parranda-ink-muted">
        {t("Matställen som anger det väljs först. Sparas bara på den här enheten och räknas inte som ett intresse.",
          "Places to eat that state it come first. Kept on this device only, and not counted as an interest.")}
      </p>
      <div className="flex flex-wrap gap-2">
        {FOOD_NEEDS.map(({ key, ...name }) => {
          const active = needs.includes(key);
          return (
            <button key={key} type="button" aria-pressed={active} className={pillClass(active, "px-3.5")}
              onClick={() => onChange(active ? needs.filter(need => need !== key) : [...needs, key])}>
              {active && <CheckIcon className="h-3 w-3 shrink-0" />}
              {name[lang]}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

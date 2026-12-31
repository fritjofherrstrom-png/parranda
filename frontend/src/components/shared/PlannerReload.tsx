// The planner bundle may never arrive. An empty relative URL keeps the
// current query (including day and hours) even in the static HTML.
export function PlannerReload({ lang }: { lang: "sv" | "en" }) {
  return (
    <div className="planner-reload flex flex-wrap items-center gap-2 text-15 text-parranda-ink-muted">
      {lang === "sv" ? "Fastnat här?" : "Stuck here?"}
      <a data-planner-reload="" href="" className="inline-flex min-h-11 items-center rounded-parranda-btn bg-parranda-fill px-3 font-bold text-parranda-ink">
        {lang === "sv" ? "Ladda om" : "Reload"}
      </a>
    </div>
  );
}

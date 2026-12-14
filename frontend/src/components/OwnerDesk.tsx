import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import {
  revokeOwnerCorrection,
  saveOwnerCorrection,
  type OwnerCorrectionRequest,
  type OwnerCorrectionResult,
} from "../lib/owner-corrections.mjs";
import {
  dismissReportGroup,
  filterCorrections,
  ownerTypeForTag,
  readOwnerDesk,
  restoreOwnerCorrection,
  signInOwner,
  signOutOwner,
  suggestedCorrection,
  type DeskCorrection,
  type DeskReportGroup,
  type OwnerSignIn,
} from "../lib/owner-desk.mjs";
import { openStreetMapUrl } from "../lib/owner-session.mjs";
import OwnerCorrection from "./planner/OwnerCorrection";
import { KIND_LABELS } from "./planner/PlaceReport";
import { typeLabel, type Lang } from "./planner/copy";
import AppBar from "./shared/AppBar";
import { CloseIcon, UndoIcon } from "./shared/icons";
import {
  ExternalLinkText,
  busyButton,
  buttonClass,
  dataLine,
  inlineLinkTarget,
  labelChip,
  noticeCard,
  pressable,
  segmentClass,
  segmentGroup,
} from "./shared/ui";

/**
 * The owner's desk at /owner: sign in once on a device, then the two lists the
 * owner works through. Reports are what visitors said is wrong with a place,
 * grouped by place and kind; each can become a correction (the same forms as
 * in the open stop) or be dismissed. Corrections are what applies to every
 * day now; each can be undone, and an undo made here can be put back.
 *
 * Nothing on this page is public: the server answers every list and action
 * only for the owner's HttpOnly session, and the page serves itself with
 * `noindex` and a strict policy (server/owner/owner-routes.js).
 */

// Words as actions, the size of the day's own edits (Keep, Replace, Remove).
const wordAction =
  `inline-flex min-h-11 items-center gap-1.5 rounded-parranda-btn px-2 text-13 font-bold ${pressable} ` +
  "aria-disabled:opacity-60 aria-busy:cursor-progress hover:bg-parranda-fill active:bg-parranda-fill-strong";
const wordQuiet = `${wordAction} text-parranda-ink`;
const wordMuted = `${wordAction} text-parranda-ink-muted hover:text-parranda-ink`;

// 16px, so a phone does not zoom into it.
const field =
  "w-full rounded-parranda-btn bg-parranda-fill px-3 py-2.5 text-[1rem] leading-snug text-parranda-ink placeholder:text-parranda-ink-meta " +
  "transition-[background-color] duration-150 ease-out hover:bg-parranda-fill-strong focus:bg-parranda-surface";

// A row of the lists. The last line is a row of 44px actions, whose own
// padding already parts it from the next row's rule: the bottom is shorter.
const row_ = "flex flex-col gap-2.5 border-t-line border-parranda-line-faint pb-1.5 pt-5 first:border-t-0 first:pt-1";
// 44px actions sit text-to-text as close as the lines above them.
const actionsRow = "-mt-2.5";

// A list long enough to need a way through it.
const SEARCH_FROM = 7;

type View = "reports" | "corrections";
type Desk =
  | { status: "loading" }
  | { status: "signed_out"; why?: "expired" | "signed_out" }
  | { status: "failed" }
  | { status: "ready"; reports: DeskReportGroup[] | null; corrections: DeskCorrection[]; skippedLines: number };
type CorrectionRow = "undoing" | "undone" | "redoing" | "undo_failed" | "redo_failed";
type ReportRow = "dismissing" | "dismiss_failed";

const groupKey = (group: DeskReportGroup) => `${group.target.id}\n${group.kind}`;

export default function OwnerDesk() {
  const [lang, setLang] = useState<Lang>("en");
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get("lang");
    if (q === "sv" || q === "en") setLang(q);
  }, []);
  const t = (sv: string, en: string) => (lang === "en" ? en : sv);
  useEffect(() => {
    document.title = lang === "sv" ? "Ägarläge · Parranda" : "Owner · Parranda";
    document.documentElement.lang = lang;
  }, [lang]);

  const [desk, setDesk] = useState<Desk>({ status: "loading" });
  const [view, setView] = useState<View>("reports");
  const [receipt, setReceipt] = useState<{ text: string; shown: boolean } | null>(null);
  const [correctionRows, setCorrectionRows] = useState<Record<string, CorrectionRow>>({});
  const [reportRows, setReportRows] = useState<Record<string, ReportRow>>({});
  const [query, setQuery] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const receiptRef = useRef<HTMLParagraphElement>(null);
  const focusHeading = useRef(false);
  const focusReceipt = useRef(false);

  async function load() {
    const answer = await readOwnerDesk();
    if (answer.status !== "ready") {
      setDesk(answer.status === "signed_out" ? { status: "signed_out" } : { status: "failed" });
      return;
    }
    setDesk(answer);
    setCorrectionRows({});
    setReportRows({});
    // Open on what is waiting: the reports when there are any.
    setView(answer.reports?.length ? "reports" : "corrections");
  }
  useEffect(() => { load(); }, []);

  useEffect(() => {
    if (desk.status === "ready" && focusHeading.current) {
      focusHeading.current = false;
      heading.current?.focus();
    }
  }, [desk.status]);
  useEffect(() => {
    if (receipt && focusReceipt.current) {
      focusReceipt.current = false;
      receiptRef.current?.focus();
    }
  }, [receipt]);

  const expired = () => setDesk({ status: "signed_out", why: "expired" });
  // A row that leaves the list takes the focus with it: the receipt takes it.
  // A row that stays says what happened itself, so its receipt is only heard.
  const announce = (text: string, { leaves = false } = {}) => {
    focusReceipt.current = leaves;
    setReceipt({ text, shown: leaves });
  };

  const date = (iso: string) => {
    const when = new Date(iso);
    const thisYear = when.getFullYear() === new Date().getFullYear();
    return when.toLocaleDateString(lang === "en" ? "en-GB" : "sv-SE", {
      day: "numeric", month: "short", ...(thisYear ? {} : { year: "numeric" }),
    });
  };
  const quoted = (words: string) => t(`”${words}”`, `“${words}”`);
  const nameOf = (target: { id: string; label?: string }) => target.label ?? target.id;
  const reportsCount = (count: number) => (count === 1 ? t("1 rapport", "1 report") : t(`${count} rapporter`, `${count} reports`));
  const correctionLabel = (correction: Pick<DeskCorrection, "action" | "value">) => {
    if (correction.action === "hide") return t("Dold överallt", "Hidden everywhere");
    const kind = ownerTypeForTag(correction.value?.osm);
    const words = kind ? typeLabel(kind, lang).toLocaleLowerCase(lang === "en" ? "en-GB" : "sv-SE") : correction.value?.osm ?? "";
    return t(`Rättad till ${words}`, `Retyped as ${words}`);
  };

  if (desk.status === "signed_out" || desk.status === "loading") {
    return (
      <Frame lang={lang} t={t}>
        <header className="flex flex-col gap-2">
          <h1 ref={heading} tabIndex={-1} className="type-title text-[1.625rem] text-parranda-ink sm:text-[2rem]">
            {t("Ägarläge", "Owner")}
          </h1>
          {desk.status === "signed_out" && (
            <p className="max-w-[34rem] text-pretty text-15 leading-relaxed text-parranda-ink-soft">
              {desk.why === "expired"
                ? t("Du är inte inloggad längre. Logga in igen med ägarnyckeln.", "You are no longer signed in. Sign in again with the owner key.")
                : desk.why === "signed_out"
                  ? t("Du är utloggad på den här enheten.", "You are signed out on this device.")
                  : t("Logga in med ägarnyckeln för att se rapporter och rättelser. Inloggningen gäller den här enheten i 30 dagar.",
                    "Sign in with the owner key to see reports and corrections. It lasts 30 days on this device.")}
            </p>
          )}
        </header>
        {desk.status === "signed_out" && (
          <SignIn
            t={t}
            onSignedIn={() => {
              focusHeading.current = true;
              setDesk({ status: "loading" });
              load();
            }}
          />
        )}
      </Frame>
    );
  }

  if (desk.status === "failed") {
    return (
      <Frame lang={lang} t={t}>
        <h1 ref={heading} tabIndex={-1} className="type-title text-[1.625rem] text-parranda-ink sm:text-[2rem]">
          {t("Ägarläge", "Owner")}
        </h1>
        <div className={`${noticeCard} flex flex-col items-start gap-3`} role="alert">
          <p>{t("Det gick inte att läsa rapporterna och rättelserna.", "The reports and corrections could not be read.")}</p>
          <button type="button" onClick={() => { setDesk({ status: "loading" }); load(); }} className={buttonClass("secondary", "min-h-11 px-4 text-13")}>
            {t("Försök igen", "Try again")}
          </button>
        </div>
      </Frame>
    );
  }

  const { reports, corrections, skippedLines } = desk;
  const shown: View = reports ? view : "corrections";
  const listed = corrections.length >= SEARCH_FROM ? filterCorrections(corrections, query) : corrections;

  async function correctFromReport(group: DeskReportGroup, request: OwnerCorrectionRequest): Promise<OwnerCorrectionResult> {
    const value = request.action === "set_type" ? { osm: request.osm } : null;
    const saved = await saveOwnerCorrection({ action: request.action, target: group.target, value, reason: request.reason, fromReport: group.kind });
    if (saved.status === "signed_out") {
      expired();
      return "signed_out";
    }
    if (saved.status !== "saved") return "failed";
    const correction: DeskCorrection = {
      id: saved.id, at: new Date().toISOString(), target: group.target, action: request.action, value, reason: request.reason,
    };
    setDesk((current) => current.status !== "ready" ? current : {
      ...current,
      reports: current.reports?.filter((other) => groupKey(other) !== groupKey(group)) ?? null,
      corrections: [correction, ...current.corrections],
    });
    const closed = saved.resolvedReports > 0
      ? t(` ${saved.resolvedReports === 1 ? "Rapporten" : `${saved.resolvedReports} rapporter`} är stängd${saved.resolvedReports === 1 ? "" : "a"}.`,
        ` ${saved.resolvedReports === 1 ? "The report is" : `${saved.resolvedReports} reports are`} closed.`)
      : "";
    announce(`${correctionLabel(correction)}: ${nameOf(group.target)}.${closed}`, { leaves: true });
    return "saved";
  }

  async function dismiss(group: DeskReportGroup) {
    const key = groupKey(group);
    if (reportRows[key] === "dismissing") return;
    setReportRows((rows) => ({ ...rows, [key]: "dismissing" }));
    const answer = await dismissReportGroup({ targetId: group.target.id, kind: group.kind });
    if (answer === "signed_out") return expired();
    if (answer !== "dismissed") {
      setReportRows((rows) => ({ ...rows, [key]: "dismiss_failed" }));
      return;
    }
    setDesk((current) => current.status !== "ready" ? current : {
      ...current, reports: current.reports?.filter((other) => groupKey(other) !== key) ?? null,
    });
    announce(
      t(`Avfärdade ${reportsCount(group.count)} om ${nameOf(group.target)}. De finns kvar i loggen.`,
        `Dismissed ${reportsCount(group.count)} about ${nameOf(group.target)}. They stay in the log.`),
      { leaves: true },
    );
  }

  async function undoOrRedo(correction: DeskCorrection) {
    const row = correctionRows[correction.id];
    if (row === "undoing" || row === "redoing") return;
    const undone = row === "undone" || row === "redo_failed";
    setCorrectionRows((rows) => ({ ...rows, [correction.id]: undone ? "redoing" : "undoing" }));
    if (!undone) {
      const answer = await revokeOwnerCorrection(correction.id);
      if (answer === "signed_out") return expired();
      setCorrectionRows((rows) => ({ ...rows, [correction.id]: answer === "revoked" ? "undone" : "undo_failed" }));
      if (answer === "revoked") announce(t(`Ångrad: ${nameOf(correction.target)}.`, `Undone: ${nameOf(correction.target)}.`));
      return;
    }
    const answer = await restoreOwnerCorrection(correction);
    if (answer.status === "signed_out") return expired();
    if (answer.status !== "saved") {
      setCorrectionRows((rows) => ({ ...rows, [correction.id]: "redo_failed" }));
      return;
    }
    // The same row, now the new correction: the button under the finger stays.
    setDesk((current) => current.status !== "ready" ? current : {
      ...current, corrections: current.corrections.map((other) => other.id === correction.id ? answer.correction : other),
    });
    setCorrectionRows(({ [correction.id]: _gone, ...rows }) => rows);
    announce(t(`${correctionLabel(correction)} igen: ${nameOf(correction.target)}.`, `${correctionLabel(correction)} again: ${nameOf(correction.target)}.`));
  }

  return (
    <Frame lang={lang} t={t}>
      <header className="flex flex-col gap-2">
        <h1 ref={heading} tabIndex={-1} className="type-title text-[1.625rem] text-parranda-ink sm:text-[2rem]">
          {t("Ägarläge", "Owner")}
        </h1>
        <p className="max-w-[34rem] text-pretty text-15 leading-relaxed text-parranda-ink-soft">
          {reports
            ? t("Det besökare säger är fel med ett ställe, och dina rättelser. En rättelse gäller alla dagar, för alla.",
              "What visitors say is wrong with a place, and your corrections. A correction applies to every day, for everyone.")
            : t("Dina rättelser. En rättelse gäller alla dagar, för alla.", "Your corrections. A correction applies to every day, for everyone.")}
        </p>
      </header>

      {skippedLines > 0 && (
        <p className={noticeCard}>
          {skippedLines === 1
            ? t("En rad i loggarna gick inte att läsa och visas inte här.", "One line in the logs could not be read and is not shown here.")
            : t(`${skippedLines} rader i loggarna gick inte att läsa och visas inte här.`, `${skippedLines} lines in the logs could not be read and are not shown here.`)}
        </p>
      )}

      {reports && (
        <div className={segmentGroup} role="group" aria-label={t("Visa", "Show")}>
          {(["reports", "corrections"] as const).map((option) => {
            const count = option === "reports" ? reports.length : corrections.length;
            return (
              <button
                key={option}
                type="button"
                aria-pressed={shown === option}
                onClick={() => { setView(option); setReceipt(null); }}
                className={segmentClass(shown === option, "gap-1.5")}
              >
                {option === "reports" ? t("Rapporter", "Reports") : t("Rättelser", "Corrections")}
                <span className="type-data font-semibold opacity-70">{count}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Always present, so a screen reader hears each result as it lands. */}
      <p ref={receiptRef} tabIndex={-1} role="status" className={receipt?.shown ? "text-15 font-semibold leading-snug text-parranda-ink" : "sr-only"}>
        {receipt?.text ?? ""}
      </p>

      {shown === "reports" && reports && (
        <section aria-label={t("Rapporter", "Reports")}>
          {reports.length === 0 ? (
            <p className="text-15 leading-relaxed text-parranda-ink-soft">
              {t("Inga öppna rapporter. När någon säger att något är fel med ett ställe hamnar det här.",
                "No open reports. When someone says something is wrong with a place, it lands here.")}
            </p>
          ) : (
            <ul className="flex flex-col">
              {reports.map((group) => {
                const key = groupKey(group);
                const row = reportRows[key];
                const name = nameOf(group.target);
                const osm = openStreetMapUrl(group.target.id);
                const oneDay = group.firstAt.slice(0, 10) === group.lastAt.slice(0, 10);
                return (
                  <li key={key} className={row_}>
                    <div className="flex flex-col gap-1.5">
                      <h2 className="text-17 font-bold leading-tight text-parranda-ink wrap-anywhere">{name}</h2>
                      <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                        <span className={labelChip}>{t(...KIND_LABELS[group.kind])}</span>
                        <span className={dataLine}>
                          {reportsCount(group.count)} · {oneDay ? date(group.lastAt) : `${date(group.firstAt)}–${date(group.lastAt)}`}
                        </span>
                      </p>
                    </div>
                    {group.notes.length > 0 && (
                      <ul className="flex flex-col gap-1.5">
                        {group.notes.map((note, index) => (
                          <li key={`${note.at}-${index}`} className="text-15 leading-relaxed text-parranda-ink-soft wrap-anywhere">
                            {/* A date only where the reports span days: the line above has the one day. */}
                            {oneDay ? null : <span className={`${dataLine} mr-2 whitespace-nowrap`}>{date(note.at)}</span>}
                            {note.hours && <>{t("Föreslagna tider:", "Suggested hours:")} {note.hours}{note.comment ? ". " : ""}</>}
                            {note.comment && quoted(note.comment)}
                          </li>
                        ))}
                      </ul>
                    )}
                    <Origin target={group.target} osm={osm} t={t} />
                    {group.kind === "wrong_hours" && (
                      <p className="text-13 leading-relaxed text-parranda-ink-meta">
                        {t("Öppettider går inte att rätta härifrån än. Dölj stället om det inte går att besöka.",
                          "Opening hours can't be corrected from here yet. Hide the place if it can't be visited.")}
                      </p>
                    )}
                    <div className={actionsRow}>
                    <OwnerCorrection
                      name={name}
                      currentType={null}
                      busy={row === "dismissing"}
                      actionClass={wordQuiet}
                      t={t}
                      lang={lang}
                      suggest={suggestedCorrection(group.kind)}
                      note={t(`Gäller alla dagar, för alla. ${group.count === 1 ? "Rapporten stängs" : "Rapporterna stängs"}, och du kan ångra rättelsen under Rättelser.`,
                        `Applies to every day, for everyone. The ${group.count === 1 ? "report closes" : "reports close"}, and you can undo the correction under Corrections.`)}
                      onCorrect={(request) => correctFromReport(group, request)}
                    >
                      <button type="button" {...busyButton(row === "dismissing", () => { dismiss(group); })} className={wordMuted}>
                        <CloseIcon className="h-3.5 w-3.5" />
                        {row === "dismissing" ? t("Avfärdar …", "Dismissing …") : t("Avfärda", "Dismiss")}
                      </button>
                    </OwnerCorrection>
                    </div>
                    {row === "dismiss_failed" && (
                      <p role="alert" className="text-13 leading-snug text-parranda-ink">
                        {t("Det gick inte att avfärda. Försök igen om en stund.", "That didn't dismiss. Try again in a moment.")}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {shown === "corrections" && (
        <section aria-label={t("Rättelser", "Corrections")} className="flex flex-col gap-4">
          {corrections.length >= SEARCH_FROM && (
            <label className="flex flex-col gap-1.5 text-13 font-semibold text-parranda-ink-soft">
              {t("Sök bland rättelserna", "Search the corrections")}
              <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} autoComplete="off" className={field} />
            </label>
          )}
          {corrections.length === 0 ? (
            <p className="text-15 leading-relaxed text-parranda-ink-soft">
              {t("Inga rättelser än. Öppna ett stopp i en dag och välj Dölj överallt eller Rätta typen.",
                "No corrections yet. Open a stop in a day and choose Hide everywhere or Fix the type.")}
            </p>
          ) : listed.length === 0 ? (
            <p className="text-15 leading-relaxed text-parranda-ink-soft">
              {t(`Ingen rättelse matchar ${quoted(query.trim())}.`, `No correction matches ${quoted(query.trim())}.`)}
            </p>
          ) : (
            <ul className="flex flex-col">
              {listed.map((correction) => {
                const row = correctionRows[correction.id];
                const undone = row === "undone" || row === "redoing" || row === "redo_failed";
                const working = row === "undoing" || row === "redoing";
                const name = nameOf(correction.target);
                return (
                  <li key={correction.id} className={row_}>
                    <div className="flex flex-col gap-1.5">
                      <h2 className="text-17 font-bold leading-tight text-parranda-ink wrap-anywhere">{name}</h2>
                      <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                        <span className={undone ? `${labelChip} line-through decoration-parranda-ink-meta` : labelChip}>{correctionLabel(correction)}</span>
                        <span className={dataLine}>{date(correction.at)}</span>
                      </p>
                    </div>
                    <p className="text-15 leading-relaxed text-parranda-ink-soft wrap-anywhere">{quoted(correction.reason)}</p>
                    <Origin target={correction.target} osm={openStreetMapUrl(correction.target.id)} t={t} />
                    <div className={`${actionsRow} -ml-2 flex flex-wrap items-center gap-x-2`}>
                      {/* One button that changes meaning, so the focus stays on it. */}
                      <button
                        type="button"
                        {...busyButton(working, () => { undoOrRedo(correction); })}
                        aria-label={undone
                          ? t(`Gör om rättelsen av ${name}`, `Redo the correction of ${name}`)
                          : t(`Ångra rättelsen av ${name}`, `Undo the correction of ${name}`)}
                        className={wordQuiet}
                      >
                        <UndoIcon className={undone ? "h-3.5 w-3.5 -scale-x-100" : "h-3.5 w-3.5"} />
                        {row === "undoing" ? t("Ångrar …", "Undoing …")
                          : row === "redoing" ? t("Gör om …", "Redoing …")
                          : undone ? t("Gör om", "Redo") : t("Ångra", "Undo")}
                      </button>
                      {undone && row !== "redo_failed" && (
                        <span className="text-13 leading-snug text-parranda-ink-meta">
                          {correction.action === "hide"
                            ? t("Ångrad. Stället kan komma med i dagar igen.", "Undone. The place can be in days again.")
                            : t("Ångrad. Stället har källans typ igen.", "Undone. The place has its source's type again.")}
                        </span>
                      )}
                    </div>
                    {(row === "undo_failed" || row === "redo_failed") && (
                      <p role="alert" className="text-13 leading-snug text-parranda-ink">
                        {row === "undo_failed"
                          ? t("Det gick inte att ångra. Rättelsen gäller fortfarande. Försök igen om en stund.",
                            "That didn't undo. The correction still applies. Try again in a moment.")
                          : t("Det gick inte att göra om. Rättelsen gäller inte nu. Försök igen om en stund.",
                            "That didn't redo. The correction doesn't apply now. Try again in a moment.")}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      <footer className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t-line border-parranda-line-faint pt-4">
        <p className={dataLine}>{t("Inloggad på den här enheten i 30 dagar.", "Signed in on this device for 30 days.")}</p>
        <button
          type="button"
          onClick={async () => {
            await signOutOwner();
            focusHeading.current = true;
            setReceipt(null);
            setDesk({ status: "signed_out", why: "signed_out" });
          }}
          className={`${wordMuted} -mr-2`}
        >
          {t("Logga ut", "Sign out")}
        </button>
      </footer>
    </Frame>
  );
}

function Frame({ lang, t, children }: { lang: Lang; t: (sv: string, en: string) => string; children: React.ReactNode }) {
  return (
    <>
      <AppBar lang={lang} homeLabel={t("Parranda — till startsidan", "Parranda — home")} languageLabel={t("Språk", "Language")} />
      <main className="flex flex-col gap-6 pt-6">{children}</main>
    </>
  );
}

/** Where the place comes from: its source and id, and OpenStreetMap when it is one of its places. */
function Origin({ target, osm, t }: { target: { id: string; source?: string }; osm: string | null; t: (sv: string, en: string) => string }) {
  return (
    <p className={`${dataLine} flex flex-wrap items-baseline gap-x-3 gap-y-1`}>
      {/* The id names its source ("osm-node-…"); a source only when it says more. */}
      <span className="break-all">{target.source && !target.id.startsWith(`${target.source}-`) ? `${target.source} · ${target.id}` : target.id}</span>
      {osm && (
        <a href={osm} target="_blank" rel="noopener noreferrer"
          className={`${inlineLinkTarget} underline decoration-parranda-line-strong underline-offset-4 hover:text-parranda-ink`}>
          <ExternalLinkText text={t("Öppna i OpenStreetMap", "Open in OpenStreetMap")} />
        </a>
      )}
    </p>
  );
}

function SignIn({ t, onSignedIn }: {
  t: (sv: string, en: string) => string;
  onSignedIn: () => void;
}) {
  const [key, setKey] = useState("");
  const [sending, setSending] = useState(false);
  const [answer, setAnswer] = useState<Exclude<OwnerSignIn, { status: "signed_in" }> | null>(null);
  const field_ = useRef<HTMLInputElement>(null);
  const problemId = useId();
  useEffect(() => { field_.current?.focus(); }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (sending) return;
    setSending(true);
    const reply = await signInOwner(key);
    setSending(false);
    // The key never stays in the page longer than it has to.
    setKey("");
    if (reply.status === "signed_in") return onSignedIn();
    setAnswer(reply);
    field_.current?.focus();
  };

  const problem = !answer ? null
    : answer.status === "wrong_key" ? t("Nyckeln stämmer inte.", "That key is not right.")
    : answer.status === "rate_limited"
      ? answer.minutes
        ? t(`För många försök. Vänta ${answer.minutes} min och försök igen.`, `Too many tries. Wait ${answer.minutes} min and try again.`)
        : t("För många försök. Vänta en stund och försök igen.", "Too many tries. Wait a while and try again.")
    : t("Det gick inte att logga in. Försök igen om en stund.", "Signing in didn't work. Try again in a moment.");

  return (
    <form onSubmit={submit} noValidate className="flex max-w-[26rem] flex-col gap-4" aria-label={t("Logga in", "Sign in")}>
      <label className="flex flex-col gap-1.5 text-13 font-semibold text-parranda-ink-soft">
        {t("Ägarnyckel", "Owner key")}
        <input
          ref={field_}
          type="password"
          value={key}
          onChange={(event) => { setKey(event.target.value); if (answer) setAnswer(null); }}
          autoComplete="current-password"
          aria-invalid={answer?.status === "wrong_key" ? true : undefined}
          aria-describedby={problem ? problemId : undefined}
          className={field}
        />
      </label>
      <div>
        <button type="submit" {...busyButton(sending, () => {})} className={buttonClass("primary", "min-h-11 px-5 text-13")}>
          {sending ? t("Loggar in …", "Signing in …") : t("Logga in", "Sign in")}
        </button>
      </div>
      {problem && <p id={problemId} role="alert" className="text-13 leading-snug text-parranda-ink">{problem}</p>}
    </form>
  );
}

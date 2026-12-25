/**
 * The trip the day on screen belongs to: what is stored of it, what is being
 * built, and the reader's few actions on it. The planner owns the day itself.
 */
import { useEffect, useRef, useState } from "react";
import { anywhereDecision } from "../../lib/anywhere-decision";
import { readFoodNeeds } from "../../lib/food-needs.mjs";
import type { SavedEntry } from "../../lib/anywhere-storage.mjs";
import { offsetOfDate } from "../../lib/anywhere-payload.mjs";
import { buildTrip, composeTripDay, followTripLive, stopsOf, type TripChange } from "../../lib/trip-compose.mjs";
import { addTrip, adoptSavedDays, askAgain, resumedTrip, daysToBuild, daysToChange, markTripDay, putTripDay, putTripPlan, readSavedDays, readTrip, readTrips, removeTrip, retryTrip, sameAsk,
  tripDaysField, tripEntries, tripOfEntry, type Trip } from "../../lib/trip-store.mjs";
import type { Lang } from "./copy";

/** Storage the browser refuses reads as empty and never as written. */
const refused = { getItem: () => null, setItem: () => { throw new Error("no_storage"); } } as unknown as Storage;
const store = (): Storage => { try { return window.localStorage ?? refused; } catch { return refused; } };

export type TripMove = { name: string; to: string; from: string; state: "building" | "leaving" | "moved" | "both" | "refused"; reason?: string | null; left?: string[] };

export function useTrip({ lang, busy, onStored, onLive }: {
  lang: Lang;
  /** The reader's own change is on its way, and goes first. */
  busy: () => boolean;
  onStored: (saved: SavedEntry[]) => void;
  onLive: (entry: SavedEntry) => void;
}) {
  // Read when asked, not when rendered: a day's answer may outlive the render that asked for it.
  const now = useRef({ lang, busy, onStored, onLive });
  now.current = { lang, busy, onStored, onLive };
  const idRef = useRef<string | null>(null);
  const runRef = useRef<AbortController | null>(null);
  const moveRef = useRef<AbortController | null>(null);
  // Refused for lack of room: held in memory until the reader makes some.
  const waitingRef = useRef<Trip | null>(null);
  // Its place is not found or not chosen yet: a trip once the first day is there.
  const unplacedRef = useRef<Trip | null>(null);
  // Days built on this page are as fresh as the one on screen; the others are snapshots.
  const freshRef = useRef(new Set<string>());
  const [view, setView] = useState<{ trip: Trip | null; entries: (SavedEntry | null)[]; others: Trip[] }>({ trip: null, entries: [], others: [] });
  const [building, setBuilding] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [problem, setProblem] = useState<"full" | "unsaved" | null>(null);

  const refresh = () => {
    const saved = readSavedDays(store()), trips = readTrips(store());
    const trip = trips.find((other) => other.id === idRef.current) ?? null;
    setView({ trip: trip ?? waitingRef.current, entries: trip ? tripEntries(trip, saved) : [], others: trips });
    now.current.onStored(saved);
  };
  const fresh = (entry: SavedEntry) => `${entry.id} ${entry.savedAt}`;
  const stored = (id: string | null | undefined) => readSavedDays(store()).find((entry) => entry?.id === id) ?? null;
  const stop = () => { runRef.current?.abort(); runRef.current = null; setBuilding(null); setRunning(false); };
  const current = () => (idRef.current ? readTrip(store(), idRef.current) : null);
  const asked = () => current() ?? waitingRef.current ?? unplacedRef.current;

  function run() {
    const trip = current();
    if (runRef.current || !trip || !daysToBuild(trip).length) return;
    const controller = new AbortController();
    runRef.current = controller;
    setRunning(true);
    buildTrip({
      storage: store(), tripId: trip.id, lang: now.current.lang, decision: anywhereDecision(), foodNeeds: readFoodNeeds(), signal: controller.signal, busy: () => now.current.busy(),
      onChange: (change: TripChange) => {
        if (change.built) freshRef.current.add(fresh(change.built));
        if (controller.signal.aborted && !change.live) return;
        if (idRef.current !== trip.id) return;
        if (change.building) setBuilding(change.building);
        refresh();
        if (change.live) now.current.onLive(change.live);
      },
    }).then((outcome) => {
      // Aborted runs were already let go of; the Live answers of a finished one still arrive.
      if (runRef.current !== controller) return;
      runRef.current = null;
      setBuilding(null);
      setRunning(false);
      if (outcome === "unsaved") setProblem("unsaved");
    });
  }

  useEffect(() => {
    const leave = () => { moveRef.current?.abort(); stop(); };
    window.addEventListener("pagehide", leave);
    refresh();
    return () => { window.removeEventListener("pagehide", leave); leave(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const show = (id: string | null) => {
    if (idRef.current === id && !waitingRef.current && !unplacedRef.current) return;
    stop();
    waitingRef.current = unplacedRef.current = null;
    idRef.current = id;
    setProblem(null);
    refresh();
  };

  /** Store a trip and what the reader already had of it. */
  const start = (trip: Trip) => {
    const outcome = addTrip(store(), trip);
    if (outcome === "saved") adoptSavedDays(store(), trip.id);
    idRef.current = outcome === "saved" ? trip.id : null;
    waitingRef.current = outcome === "saved" ? null : trip;
    unplacedRef.current = null;
    setProblem(outcome === "saved" ? null : outcome === "full" ? "full" : "unsaved");
    return outcome === "saved";
  };

  /** The first day is here, and says which place the trip is to. */
  const settle = (entry: SavedEntry) => {
    const unplaced = unplacedRef.current;
    if (unplaced?.days.some((day) => day.dateIso === entry.dateIso)) {
      // Planned around a position, or somewhere without a name, it stays one day.
      if (!entry.place || entry.inputs?.mode === "near_me") unplacedRef.current = null;
      else start({ ...unplaced, place: entry.place, placeRef: entry.inputs?.placeRef ?? null, placeLabel: entry.inputs?.placeLabel ?? null });
      if (waitingRef.current) refresh();
    }
  };

  return {
    ...view, building, running, problem, refresh,
    run, stop,
    /** Start a trip, or take up the same one again. */
    begin(asks: Trip) {
      stop();
      const trip = resumedTrip(store(), asks) ?? asks;
      start(trip);
      refresh();
      return readTrip(store(), trip.id) ?? trip;
    },
    /** There is room now: the trip that waited, with the day already on screen, or the reader's own day to show instead of it. */
    makeRoom(id: string, onScreen: SavedEntry | null): SavedEntry | null {
      const waiting = waitingRef.current;
      if (!removeTrip(store(), id)) { setProblem("unsaved"); return null; }
      let stands: SavedEntry | null = null;
      if (waiting && start(waiting)) {
        const slot = onScreen && current()?.days.find((day) => day.dateIso === onScreen.dateIso);
        if (onScreen && slot) {
          stands = slot.entryId ? stored(slot.entryId) : putTripDay(store(), waiting.id, onScreen);
          setProblem(stands ? null : "unsaved");
        }
        run();
      }
      refresh();
      return stands && onScreen && fresh(stands) !== fresh(onScreen) ? stands : null;
    },
    /** The trip the day now on screen belongs to, if any. */
    follow(entry: SavedEntry | null) {
      const trips = readTrips(store());
      show((tripOfEntry(trips.filter((trip) => trip.id === idRef.current), entry?.id) ?? tripOfEntry(trips, entry?.id))?.id ?? null);
    },
    leave: () => show(null),
    /** Is this date one of the trip's? */
    has: (dateIso: string | null | undefined) => Boolean(asked()?.days.some((day) => day.dateIso === dateIso)),
    entryOf(dateIso: string) {
      const trip = current();
      return trip ? tripEntries(trip, readSavedDays(store()))[trip.days.findIndex((day) => day.dateIso === dateIso)] ?? null : null;
    },
    isFresh: (entry: SavedEntry) => freshRef.current.has(fresh(entry)),
    /** What a request for this day says of the trip; nothing once the reader asks for something else. */
    requestFor(dateIso: string, ask: { selected: string[]; preferencePriority: string[]; walkKey: string }) {
      const trip = asked();
      return trip?.days.some((day) => day.dateIso === dateIso) && sameAsk(trip.ask, ask) ? tripDaysField(trip, dateIso) : null;
    },
    /** The day on screen, whenever it becomes another. */
    put(entry: SavedEntry, plan: any = null) {
      settle(entry);
      const trip = current();
      if (!trip?.days.some((day) => day.dateIso === entry.dateIso)) return;
      if (plan) putTripPlan(store(), trip.id, plan);
      freshRef.current.add(fresh(entry));
      setProblem(putTripDay(store(), trip.id, entry) ? null : "unsaved");
      refresh();
    },
    /** The reader's own saved day that this new one would replace: theirs is the trip's day. */
    ownDay(entry: SavedEntry, plan: any = null): SavedEntry | null {
      settle(entry);
      const trip = current();
      const slot = trip?.days.find((day) => day.dateIso === entry.dateIso);
      if (!trip || !slot || slot.entryId === entry.id) return null;
      if (!slot.entryId) adoptSavedDays(store(), trip.id);
      const adopted = slot.entryId ? null : stored(current()?.days.find((day) => day.dateIso === entry.dateIso)?.entryId);
      const own = adopted ?? (stored(entry.id) && putTripDay(store(), trip.id, entry));
      if (own && plan) putTripPlan(store(), trip.id, plan);
      return own;
    },
    /** The day on screen could not be built. A trip without a place, or a single day, is no trip. */
    missed(dateIso: string, resolved: boolean, at: { place?: string; placeRef?: string | null; selectionLabel?: string } = {}) {
      const unplaced = unplacedRef.current;
      if (resolved && at.place && unplaced?.days.some((day) => day.dateIso === dateIso)) {
        // The place is known now, only this day of it is not.
        start({ ...unplaced, place: at.place, placeRef: at.placeRef ?? null, placeLabel: at.selectionLabel ?? null });
        refresh();
        if (current()?.days.some((day) => day.dateIso === dateIso && day.entryId)) run();
      }
      const trip = current();
      const day = trip?.days.find((candidate) => candidate.dateIso === dateIso);
      if (!trip || !day || day.entryId) return;
      if (!resolved) {
        // It takes no room among the trips until its place is found.
        if (trip.days.every((other) => !other.entryId)) { removeTrip(store(), trip.id); show(null); unplacedRef.current = trip; }
        return;
      }
      markTripDay(store(), trip.id, dateIso, { miss: "no_day" });
      refresh();
      run();
    },
    retry() {
      if (!idRef.current) return;
      setProblem(retryTrip(store(), idRef.current) ? null : "unsaved");
      refresh();
      run();
    },
    remove(id: string) {
      const own = id === idRef.current;
      if (own) stop();
      if (!removeTrip(store(), id)) { setProblem("unsaved"); return false; }
      if (own) show(null); else refresh();
      return true;
    },
    /** The other days that would take over this day's choices. */
    offerFor(entry: SavedEntry | null) {
      const trip = view.trip;
      if (!trip || !entry?.inputs || waitingRef.current || !trip.days.some((day) => day.entryId === entry.id) || sameAsk(trip.ask, entry.inputs)) return null;
      const offer = daysToChange(trip, view.entries.filter(Boolean) as SavedEntry[], entry);
      return offer.change.length ? offer : null;
    },
    applyToOthers(entry: SavedEntry, dates: string[]) {
      if (!idRef.current) return;
      stop();
      setProblem(askAgain(store(), idRef.current, entry.inputs, dates) ? null : "unsaved");
      refresh();
      run();
    },
    /**
     * Build another day with this place in it. The day it leaves is the
     * planner's to change, and only once the place really has a day.
     */
    async place(pin: { id: string; label: string }, dateIso: string, stillAsked: () => boolean): Promise<{ kind: "placed"; before: SavedEntry; left: any[] } | { kind: "refused"; reason: string | null } | null> {
      const trip = current();
      const before = trip && tripEntries(trip, readSavedDays(store()))[trip.days.findIndex((day) => day.dateIso === dateIso)];
      if (!trip || !before) return null;
      moveRef.current?.abort();
      const controller = new AbortController();
      moveRef.current = controller;
      const answer = await composeTripDay({ trip, dateIso, savedDays: readSavedDays(store()), lang: now.current.lang, decision: anywhereDecision(), foodNeeds: readFoodNeeds(),
        signal: controller.signal, pin, from: before }).catch(() => null);
      if (moveRef.current === controller) moveRef.current = null;
      if (controller.signal.aborted || !stillAsked()) return null;
      if (answer?.kind !== "built") return { kind: "refused", reason: null };
      if (!stopsOf(answer.entry).some((stop) => String(stop?.id ?? "") === pin.id)) {
        return { kind: "refused", reason: answer.entry.commitments?.refusals.find((refusal) => refusal.id === pin.id)?.reason ?? null };
      }
      freshRef.current.add(fresh(answer.entry));
      if (!putTripDay(store(), trip.id, answer.entry)) { setProblem("unsaved"); return { kind: "refused", reason: null }; }
      refresh();
      if (answer.live && answer.entry.safeResponse?.live_events?.pending === true) {
        // It ends with the page, or by its own lifetime.
        followTripLive({ storage: store(), tripId: trip.id, entry: answer.entry, capability: answer.live, signal: controller.signal,
          onChange: (change) => { if (idRef.current === trip.id) refresh(); if (change.live) now.current.onLive(change.live); } });
      }
      const kept = new Set(stopsOf(answer.entry).map((stop) => stop?.id));
      return { kind: "placed", before, left: stopsOf(before).filter((stop) => !kept.has(stop?.id)) };
    },
    /** Put back a day as it was before a move. */
    putBack(entry: SavedEntry) {
      if (!idRef.current) return;
      setProblem(putTripDay(store(), idRef.current, entry) ? null : "unsaved");
      refresh();
    },
    isPast: (dateIso: string) => (offsetOfDate(dateIso) ?? -1) < 0,
  };
}

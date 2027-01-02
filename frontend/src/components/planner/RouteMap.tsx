/**
 * The planner's map. It follows the same authority hierarchy as the copy:
 *
 *   - a composed day gets numbered primary-route markers. A solid line appears
 *     only for explicitly validated pedestrian geometry; unknown or heuristic
 *     geometry leaves the numbered stops without a fabricated connector;
 *   - optional detour ideas are muted dots, drawn only while the detour list is
 *     open, so a mark on the map is never left without its explanation;
 *   - without a route (candidates only) there is no connecting line and no
 *     sequence number at all — nothing may read as an order never claimed.
 *
 * The renderer is MapLibre GL over OpenFreeMap vector tiles, drawn in Linje's
 * own day and night palettes (route-map-style.mjs). Each mounted map owns
 * exactly one MapLibre instance and releases it with the element, so a new day
 * always draws into a live container. A theme switch recolours the drawn map in
 * place: the route, markers and view stay.
 *
 * If the browser cannot draw it (no WebGL2, a lost graphics context) or the
 * tile provider is unreachable, the day is untouched: no map is drawn, or the
 * route draws over plain paper, and one line says so. Nothing retries on its
 * own.
 *
 * The view never puts a stop under the map's own controls (route-map-fit.mjs):
 * the zoom buttons, the attribution and the expand button are measured, and
 * every marker's disc is kept clear of them at the position it is drawn at.
 *
 * A tap on a stop's visible number opens that stop. Screen-space placement
 * keeps badge footprints apart and clear of controls at the current zoom.
 * Displaced badges retain a dot at their authoritative geographic coordinate.
 * Stops, their order, route geometry and the Maps handoff remain unchanged.
 */
import { stopTitleText } from "../../../../shared/readable-name.mjs";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import "maplibre-gl/dist/maplibre-gl.css";
import { pinGroupLabel, routeDisplayPath, screenPinPresentation } from "../../lib/route-map-presentation.mjs";
import { controlAwareView, type FitMark, type MapBox } from "../../lib/route-map-fit.mjs";
import { BASEMAP_PROVIDER, basemapPaint, basemapStyle, type BasemapTheme } from "../../lib/route-map-style.mjs";
import { pinPhotoSrc } from "../../lib/place-media.mjs";
import type { RouteContextSuggestion } from "../../lib/route-context-view.mjs";
import type { DistrictArea } from "./types";
import type { Translate } from "./copy";
import type { PositionSession } from "./useFollowPosition";
import { CloseIcon, CollapseIcon, ExpandIcon, IconSwap, LocationIcon, RouteIcon } from "../shared/icons";
import { busyButton, buttonClass, pressable } from "../shared/ui";

// Footprints the fit keeps clear of the controls, in px. A route marker's
// visible disc is 30px (tailwind.css: the 44px `.route-map-marker`, its
// `::before` inset 7px); a dot is a circle of radius 5 plus its stroke.
const MARKER_RADIUS = 15;
// A stop with a photo opens into a 52px pin while it is the open stop
// (tailwind.css: `.route-map-marker--photo`, its `::before` inset -4px), so the
// fit leaves it that room wherever it sits.
const PHOTO_MARKER_RADIUS = 26;
const DOT_RADIUS = 7;
// Towns to choose between lie much closer on the map than a day's stops do on
// theirs, and the list beside it is what is tapped: smaller pins, so a whole
// island's towns stand on their own places instead of in one heap.
const TOWN_PINS = { radius: 12, gap: 0, mergeDistance: 6, maxShift: 12 };
// Every footprint stays this far inside the map edge (so a marker's whole 44px
// icon and target stay on the map) and this far from any control.
const EDGE_GAP = 7;
const CONTROL_GAP = 4;
// MapLibre's world is 512px at zoom 0 (Leaflet's was 256), so zoom 14 here is
// the scale Leaflet called 15: the same closest view of a day.
const TILE_SIZE = 512;
const FIT_MAX_ZOOM = 14;

const ROUTE_SOURCE = "parranda-route";
const CONTEXT_SOURCE = "parranda-context";
const CANDIDATE_SOURCE = "parranda-candidates";

type MapLibre = typeof import("maplibre-gl");
type Tip = { name: string; x: number; y: number; direction: "left" | "right" } | null;

let maplibreModule: Promise<MapLibre> | null = null;
let mapWorkerUrl = "";
let failedDownloads = 0;
/** Browsers may remember a module that failed to download, by its address,
 *  until the page is reloaded. After a failure the same file is therefore asked
 *  for under a new query, or "Try again" would answer from that memory. */
async function importAgain<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    const address = /https?:\/\/[^\s?'"]+\.m?js/.exec(String((error as Error)?.message))?.[0];
    if (!failedDownloads || !address || new URL(address).origin !== window.location.origin) throw error;
    return import(/* @vite-ignore */ `${address}?retry=${failedDownloads}`);
  }
}
/** MapLibre and its worker, loaded once and only when a map is drawn. */
// The entire 44px square is the touch target. One look with MapLibre's zoom
// bar (tailwind.css `map-control`): a raised surface on the control shadow
// with a faint inset hairline that keeps its edge on night tiles, no outer
// frame and no frosted glass. Under the pointer the same ink fill
// as the zoom bar's buttons lies over the surface (a layer, so the button
// stays opaque over the tiles), a step stronger under the finger.
const mapButton = "inline-flex h-11 min-w-11 items-center justify-center rounded-parranda-btn map-control text-parranda-ink " +
  "relative before:pointer-events-none before:absolute before:inset-0 before:rounded-[inherit] before:bg-parranda-fill before:opacity-0 before:transition-opacity before:duration-150 before:content-[''] " +
  "hover:before:opacity-100 active:before:bg-parranda-fill-strong active:before:opacity-100 [&>svg]:relative aria-disabled:opacity-60 " + pressable;

// A new route's pins land on the map in the route's order (tailwind.css
// `.route-map-pin-land`): each a beat after the one before, the beats
// shortening, so five stops have all landed within about half a second.
const LANDING_WINDOW_MS = 600;
// The drop's length in tailwind.css (`parranda-pin-drop`, the longer of the two).
const LANDING_MS = 360;
function landingDelay(order: number): number {
  return Math.round(240 * (1 - 0.82 ** order));
}
function land(disc: Element | null | undefined, delay: number): void {
  if (!(disc instanceof HTMLElement)) return;
  disc.style.setProperty("--p-pin-delay", `${delay}ms`);
  disc.classList.add("route-map-pin-land");
  // Once landed the class goes, so a map shown again (display: none and
  // back) does not drop its pins a second time. A landing cut short (the map
  // hidden mid-drop) ends it too, or the pins would drop when shown again;
  // so does one that never started (hidden in the frame it was told to land),
  // which sends no event at all: hence the timer, a little after the landing
  // would have ended.
  let timer = 0;
  const done = (event?: Event) => {
    if (event?.type === "animationend" && disc.getAnimations().some((animation) => animation.playState !== "finished")) return;
    window.clearTimeout(timer);
    disc.classList.remove("route-map-pin-land");
    disc.removeEventListener("animationend", done);
    disc.removeEventListener("animationcancel", done);
  };
  disc.addEventListener("animationend", done);
  disc.addEventListener("animationcancel", done);
  timer = window.setTimeout(done, delay + LANDING_MS + 120);
}

function loadMapLibre(): Promise<MapLibre> {
  maplibreModule ??= Promise.all([
    importAgain(() => import("maplibre-gl")),
    importAgain(() => import("maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url")),
  ]).then(([mod, worker]) => {
    mod.setWorkerUrl(worker.default);
    mapWorkerUrl = worker.default;
    return mod;
  });
  // A dropped download is not remembered: the next attempt asks again.
  maplibreModule.catch(() => { maplibreModule = null; failedDownloads += 1; });
  return maplibreModule;
}

/** Fetch the map's code while the day is still being built, so it can draw at once. */
export function preloadMap(): void {
  if ((navigator as any).connection?.saveData) return;
  loadMapLibre().then(() => mapWorkerUrl ? fetch(mapWorkerUrl) : null).catch(() => {});
}

/** A still map takes no pan or zoom gesture; its markers still take a tap. */
function applyStill(map: any, still: boolean): void {
  for (const handler of [map.dragPan, map.touchZoomRotate, map.doubleClickZoom, map.boxZoom, map.keyboard]) {
    if (still) handler?.disable?.();
    else handler?.enable?.();
  }
  if (!still) map.touchZoomRotate?.disableRotation?.();
}

function currentTheme(): BasemapTheme {
  const root = document.documentElement;
  const set = root.getAttribute("data-theme");
  if (set === "day" || set === "night") return set;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "night" : "day";
}

/** A Linje role colour as CSS rgb(), read from the theme tokens. */
function roleColour(token: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
  return value ? `rgb(${value.split(/\s+/).join(", ")})` : fallback;
}

// Web Mercator in MapLibre's world pixels, for the control-aware fit.
function project(mark: { lat: number; lng: number }, zoom: number) {
  const world = TILE_SIZE * 2 ** zoom;
  const sin = Math.min(Math.max(Math.sin((mark.lat * Math.PI) / 180), -0.9999), 0.9999);
  return {
    x: ((mark.lng + 180) / 360) * world,
    y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * world,
  };
}
function unproject(point: { x: number; y: number }, zoom: number) {
  const world = TILE_SIZE * 2 ** zoom;
  const lng = (point.x / world) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * point.y) / world;
  const lat = (180 / Math.PI) * Math.atan(Math.sinh(n));
  return { lat, lng };
}

/** The controls laid over the map — MapLibre's own and Parranda's — relative to the map container. */
function controlBoxes(frame: HTMLElement, container: HTMLElement): MapBox[] {
  const origin = container.getBoundingClientRect();
  return Array.from(frame.querySelectorAll<HTMLElement>(".maplibregl-ctrl, [data-map-control]"), (control) => {
    const box = control.getBoundingClientRect();
    return {
      left: box.left - origin.left,
      top: box.top - origin.top,
      right: box.right - origin.left,
      bottom: box.bottom - origin.top,
    };
  });
}

/**
 * Show every mark at the closest zoom where no marker sits under a control. If
 * no such view exists (the map is too small to read), fall back to a plain fit.
 */
function fitToControls(map: any, frame: HTMLElement | null, container: HTMLElement | null, marks: FitMark[], fitted?: { current: number }) {
  if (!map || !frame || !container || !marks.length) return;
  const width = container.clientWidth;
  const height = container.clientHeight;
  const view = controlAwareView({
    marks,
    width,
    height,
    keepouts: controlBoxes(frame, container),
    edge: EDGE_GAP,
    gap: CONTROL_GAP,
    maxZoom: FIT_MAX_ZOOM,
    project,
    unproject,
  });
  if (view) {
    // Known before the move, so the layout during jumpTo already sees it.
    if (fitted) fitted.current = view.zoom;
    map.jumpTo({ center: [view.center.lng, view.center.lat], zoom: view.zoom });
    return;
  }
  if (fitted) fitted.current = -Infinity;
  const lngs = marks.map((mark) => mark.lng);
  const lats = marks.map((mark) => mark.lat);
  map.fitBounds(
    [[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]],
    { padding: 36, maxZoom: FIT_MAX_ZOOM, animate: false },
  );
  if (fitted) fitted.current = map.getZoom();
}

const emptyCollection = { type: "FeatureCollection", features: [] as any[] };
const pointCollection = (points: Array<{ lat: number; lng: number; name?: string | null }>) => ({
  type: "FeatureCollection",
  features: points.map((point) => ({
    type: "Feature",
    properties: { name: String(point.name || "").trim() },
    geometry: { type: "Point", coordinates: [point.lng, point.lat] },
  })),
});

/** Attribution URLs arrive as data, including when a stored day is restored. */
function walkingAttribution(value: any): { label: string; url: string; fixMapUrl: string | null } | null {
  const https = (input: unknown): string | null => {
    if (typeof input !== "string" || input.length > 2048) return null;
    try {
      const url = new URL(input);
      return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
    } catch { return null; }
  };
  const url = https(value?.url);
  if (!url || typeof value?.label !== "string" || !value.label.trim() || value.label.length > 120) return null;
  return { label: value.label.trim(), url, fixMapUrl: https(value.fixMapUrl) };
}

export default function RouteMap({
  hasPrimaryRoute,
  routeStops,
  primaryRoute,
  areas,
  routeContextSuggestions,
  showContext,
  selectedStopIndex,
  onSelectStop,
  mapExpanded,
  onToggleExpanded,
  heightClass,
  regionLabel,
  still = false,
  positionSession,
  positionEnabled = false,
  positionCentreRequest = 0,
  onLocate,
  onStopLocation,
  choices = false,
  t,
}: {
  hasPrimaryRoute: boolean;
  routeStops: any[];
  primaryRoute: any;
  areas: DistrictArea[] | undefined;
  routeContextSuggestions: RouteContextSuggestion[];
  /** Draw the optional detour ideas (the detour list is open). */
  showContext: boolean;
  /** Legacy overview classification; explicit geometry metadata owns drawing. */
  sketch: boolean;
  /** The open list stop, in route order, if one is selected. */
  selectedStopIndex?: number | null;
  onSelectStop?: (index: number) => void;
  mapExpanded?: boolean;
  /** Offer the expand control only where the map can grow in place. */
  onToggleExpanded?: () => void;
  heightClass: string;
  /**
   * The canvas region's accessible name. "Map of the day" unless the map sits
   * in a landmark that already carries that name (the wide-screen column):
   * two landmarks with one name read as a duplicate.
   */
  regionLabel?: string;
  /**
   * A short overview in the page's scroll path (a phone, collapsed): the map
   * does not pan or zoom, so a thumb scrolling the page past it scrolls the
   * page. Its stops still open on a tap; Expand gives the full map.
   */
  still?: boolean;
  positionSession?: PositionSession;
  positionEnabled?: boolean;
  positionCentreRequest?: number;
  onLocate?: () => void;
  onStopLocation?: () => void;
  /** The numbered places are towns to choose between: nothing is walked from
   *  one to the next, so no word of a walking path or of stops is said. */
  choices?: boolean;
  t: Translate;
}) {
  const walkingPath = useMemo(() => routeDisplayPath(primaryRoute?.map_path_points, {
    geometrySource: primaryRoute?.geometry_source,
    geometryMode: primaryRoute?.geometry_mode,
  }), [primaryRoute?.map_path_points, primaryRoute?.geometry_source, primaryRoute?.geometry_mode]);
  const hasWalkingPath = hasPrimaryRoute && walkingPath.length > 1;
  const geometryAttribution = hasWalkingPath ? walkingAttribution(primaryRoute?.geometry_attribution) : null;
  const mapTitle = regionLabel || t("Karta över dagen", "Map of the day");
  const mapLocale = {
    "Map.Title": mapTitle,
    "NavigationControl.ZoomIn": t("Zooma in", "Zoom in"),
    "NavigationControl.ZoomOut": t("Zooma ut", "Zoom out"),
  };
  const mapLocaleRef = useRef(mapLocale);
  mapLocaleRef.current = mapLocale;
  const stillRef = useRef(still);
  stillRef.current = still;
  const frameRef = useRef<HTMLDivElement | null>(null);
  const expandControlRef = useRef<HTMLButtonElement | null>(null);
  const mapRef = useRef<HTMLDivElement | null>(null);
  const instanceRef = useRef<{ ml: MapLibre; map: any; ready: Promise<void>; markers: any[] } | null>(null);
  // One map instance moves between layouts; its name follows where it sits.
  useEffect(() => {
    instanceRef.current?.map?.getCanvas?.()?.setAttribute("aria-label", mapTitle);
  }, [mapTitle]);
  // What the view has to show, kept for the re-fit after expand/shrink.
  const marksRef = useRef<FitMark[]>([]);
  const [mapDrawn, setMapDrawn] = useState(false);
  const [overviewZoomed, setOverviewZoomed] = useState(false);
  // Where the walking route's credit joins the map's own attribution, once the map exists.
  const [creditHost, setCreditHost] = useState<HTMLElement | null>(null);
  // The map's own marks (location, route, expand) stand just above the
  // attribution, whatever its height (one line, or two with the walking credit).
  const [attribHeight, setAttribHeight] = useState(24);
  const [mapFailed, setMapFailed] = useState<false | "unsupported" | "download">(false);
  const [mapAttempt, setMapAttempt] = useState(0);
  const retryMap = () => {
    setMapFailed(false);
    setMapDrawn(false);
    setMapAttempt((attempt) => attempt + 1);
  };
  const [tilesFailed, setTilesFailed] = useState(false);
  const [layoutCrowded, setLayoutCrowded] = useState(false);
  const position = positionEnabled && positionSession?.state.status === "tracking" ? positionSession.state.position : null;
  const centredRequestRef = useRef(0);
  const [tip, setTip] = useState<Tip>(null);
  const [groupPicker, setGroupPicker] = useState<{ key: string; members: number[] } | null>(null);
  const groupPickerRef = useRef<HTMLDivElement | null>(null);
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    const track = (event: MouseEvent) => { lastPointerRef.current = { x: event.clientX, y: event.clientY }; };
    document.addEventListener("mousemove", track, { capture: true, passive: true });
    return () => document.removeEventListener("mousemove", track, true);
  }, []);
  // A tooltip opened by hover or focus can be dismissed without moving the
  // pointer or focus (WCAG 1.4.13).
  useEffect(() => {
    if (!tip && !groupPicker) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        tipAnchorRef.current = null;
        setTip(null);
        setGroupPicker(null);
        if (groupPicker) groupPinsRef.current.get(groupPicker.key)?.element.focus({ preventScroll: true });
      }
    };
    document.addEventListener("keydown", dismiss);
    return () => document.removeEventListener("keydown", dismiss);
  }, [tip, groupPicker]);
  useEffect(() => {
    if (!groupPicker) return;
    groupPickerRef.current?.querySelector<HTMLButtonElement>("[data-group-stop]")?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && groupPickerRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest(".route-map-group")) return;
      setGroupPicker(null);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [groupPicker]);
  const selectedStopRef = useRef<number | null>(selectedStopIndex ?? null);
  selectedStopRef.current = selectedStopIndex ?? null;
  const onSelectStopRef = useRef(onSelectStop);
  onSelectStopRef.current = onSelectStop;
  const selectionViewportTopRef = useRef<{ index: number; top: number } | null>(null);
  const selectStop = (index: number) => {
    if (!onSelectStopRef.current) return;
    if (selectedStopRef.current !== index && frameRef.current) {
      selectionViewportTopRef.current = { index, top: frameRef.current.getBoundingClientRect().top };
    }
    onSelectStopRef.current(index);
  };
  const selectStopRef = useRef(selectStop);
  selectStopRef.current = selectStop;
  const badgesRef = useRef<Array<{ lat: number; lng: number; name: string; routeIndex: number; element: HTMLElement; photo?: boolean; grouped?: boolean; move: (x: number, y: number, direction: "left" | "right") => void; showOrigin: (visible: boolean) => void; setGrouped: (grouped: boolean) => void; focus: () => void }>>([]);
  // Group pins by member key ("0,1,4"), the last shift of every pin (so a pin
  // stays put while the map moves), and the stop to focus once a group pin
  // opened from the keyboard has separated.
  const groupPinsRef = useRef<Map<string, { marker: any; element: HTMLElement }>>(new Map());
  const pinShiftsRef = useRef<Map<string, { dx: number; dy: number }>>(new Map());
  const focusAfterSplitRef = useRef<number | null>(null);
  // The places whose pins were on the map at the last draw, and the landing
  // under way: until when a new group pin lands with its members, and each
  // landing stop's delay.
  const drawnPinsRef = useRef<Set<string>>(new Set());
  const landingRef = useRef<{ until: number; delays: Map<number, number> }>({ until: 0, delays: new Map() });
  // The zoom of the map's own fit: group pins appear only below it.
  const fittedZoomRef = useRef<number>(-Infinity);
  const pinLayout = choices ? TOWN_PINS : undefined;
  const layoutRef = useRef<() => void>(() => {});
  const refitRef = useRef<() => void>(() => {});
  layoutRef.current = () => {
    const instance = instanceRef.current;
    if (!badgesRef.current.length) { setLayoutCrowded(false); return; }
    if (!instance || !frameRef.current || !mapRef.current) return;
    const { map } = instance;
    const width = mapRef.current.clientWidth;
    const height = mapRef.current.clientHeight;
    const points = badgesRef.current.map((b) => map.project([b.lng, b.lat]));
    // Every pin covers its own stop at every zoom; stops that cannot be shown
    // apart share one group pin (route-map-presentation).
    // Plain JS on purpose: tests/route-map-origin-fallback.test.js runs it.
    const pins = screenPinPresentation(points, {
      width, height, keepouts: controlBoxes(frameRef.current, mapRef.current), previous: pinShiftsRef.current, ...pinLayout,
    });
    setLayoutCrowded(pins === null);
    const groups = new Map();
    if (!pins) badgesRef.current.forEach((badge) => badge.setGrouped(false));
    if (pins) {
      pinShiftsRef.current = new Map(pins.map((pin) => [pin.members.join(","), { dx: pin.shift_x_px, dy: pin.shift_y_px }]));
      for (const pin of pins) {
        if (pin.members.length > 1) { groups.set(pin.members.join(","), pin); continue; }
        const i = pin.members[0];
        badgesRef.current[i].setGrouped(false);
        badgesRef.current[i].move(pin.shift_x_px, pin.shift_y_px, pin.x < width / 2 ? "right" : "left");
      }
      for (const pin of pins) if (pin.members.length > 1) pin.members.forEach((i) => badgesRef.current[i].setGrouped(true));
    }
    syncGroupPins(map, groups);
    // Keep the selected station visible even when it shares a grouped pin.
    badgesRef.current.forEach((badge) => {
      if (!badge.grouped && badge.routeIndex === selectedStopRef.current) badge.element.setAttribute("data-route-selected", "true");
      else badge.element.removeAttribute("data-route-selected");
    });
    for (const [key, pin] of groupPinsRef.current) {
      const selected = key.split(",").some((member) => badgesRef.current[Number(member)]?.routeIndex === selectedStopRef.current);
      if (selected) pin.element.setAttribute("data-route-selected", "true");
      else pin.element.removeAttribute("data-route-selected");
    }
    // Origin dots are optional coordinate hints, never relocated coordinates.
    // Suppress a hint when it would paint over any station (including its own)
    // or a group pin; a stop inside a group pin shows none.
    const pinOf = badgesRef.current.map((_, i) => (pins || []).find((pin) => pin.members.includes(i)));
    const stations = (pins || []).map((pin) => (pin.members.length > 1
      ? { x: pin.x, y: pin.y }
      : { x: points[pin.members[0]].x + pin.shift_x_px, y: points[pin.members[0]].y + pin.shift_y_px }));
    badgesRef.current.forEach((badge, i) => {
      const pin = pinOf[i];
      const moved = pin && pin.members.length === 1 && (Math.abs(pin.shift_x_px) > 0.5 || Math.abs(pin.shift_y_px) > 0.5);
      badge.showOrigin(Boolean(moved && stations.every((station) => Math.hypot(points[i].x - station.x, points[i].y - station.y) >= 26)));
    });
    // A group pin opened from the keyboard hands focus to its first stop once
    // the zoom has separated it.
    // The pin that replaced it may itself be a smaller group.
    const waiting = focusAfterSplitRef.current;
    const next = waiting !== null ? pinOf[waiting] : null;
    if (next && !next.offscreen) {
      focusAfterSplitRef.current = null;
      if (next.members.length === 1) badgesRef.current[next.members[0]].focus();
      else groupPinsRef.current.get(next.members.join(","))?.element.focus();
    }
  };

  // Group pins: created for a set of stops when they first share a pin, moved
  // with the map, removed once they separate.
  const syncGroupPins = (map: any, groups: Map<string, { members: number[]; x: number; y: number }>): void => {
    const ml = instanceRef.current?.ml;
    if (!ml) return;
    for (const [key, pin] of groupPinsRef.current) {
      if (groups.has(key)) continue;
      const hadFocus = pin.element.contains(document.activeElement);
      pin.marker.remove();
      groupPinsRef.current.delete(key);
      // Never leave keyboard focus on a removed element.
      if (hadFocus && focusAfterSplitRef.current === null) focusAfterSplitRef.current = Number(key.split(",")[0]);
    }
    for (const [key, group] of groups) {
      const badges = group.members.map((i) => badgesRef.current[i]);
      const lng = badges.reduce((sum, b) => sum + b.lng, 0) / badges.length;
      const lat = badges.reduce((sum, b) => sum + b.lat, 0) / badges.length;
      const at = map.project([lng, lat]);
      const offset: [number, number] = [group.x - at.x, group.y - at.y];
      const canSeparate = () => badges.some((badge) => badge.lat !== badges[0].lat || badge.lng !== badges[0].lng)
        && map.getZoom() < (typeof map.getMaxZoom === "function" ? map.getMaxZoom() : Infinity) - 0.01;
      const label = pinGroupLabel(group.members);
      const names = group.members.map((i) => `${i + 1}. ${badgesRef.current[i].name}`).join(", ");
      const action = canSeparate() ? t("Zooma in för att skilja dem åt.", "Zoom in to separate them.")
        : choices ? t("Visa orterna i gruppen.", "Show the towns in this group.")
        : t("Visa stoppen i gruppen.", "Inspect the stops in this group.");
      const accessibleName = choices ? t(`Orter ${label}: ${names}. ${action}`, `Towns ${label}: ${names}. ${action}`)
        : t(`Stopp ${label}: ${names}. ${action}`, `Stops ${label}: ${names}. ${action}`);
      let pin = groupPinsRef.current.get(key);
      if (!pin) {
        const element = document.createElement("div");
        element.className = "route-map-marker-shell route-map-group";
        element.tabIndex = 0;
        element.setAttribute("role", "button");
        element.setAttribute("aria-label", accessibleName);
        element.title = names;
        const disc = document.createElement("span");
        disc.className = "route-map-marker route-map-marker--group";
        disc.textContent = label;
        element.append(disc);
        // Drawn with a new route, a group pin lands with its first member,
        // on a map that is showing (a pin drawn on a hidden map would only
        // drop later, when the map is shown again).
        const landing = landingRef.current;
        if (performance.now() < landing.until && map.getContainer().getClientRects().length > 0) {
          const delays = group.members.flatMap((i) => (landing.delays.has(i) ? [landing.delays.get(i)!] : []));
          if (delays.length) land(disc, Math.min(...delays));
        }
        const open = () => {
          const inspect = () => {
            tipAnchorRef.current = null;
            setTip(null);
            setGroupPicker({ key, members: [...group.members] });
          };
          // Identical coordinates and a clamped max zoom cannot yield separate
          // pins. Offer the real members instead of an endless zoom promise.
          if (!canSeparate()) { inspect(); return; }
          const bounds = new ml.LngLatBounds();
          group.members.forEach((i) => bounds.extend([badgesRef.current[i].lng, badgesRef.current[i].lat]));
          const still = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
          // At least the map's own fitted zoom, where every number has its own pin.
          const camera = map.cameraForBounds(bounds, { padding: 48, maxZoom: Math.max(map.getZoom() + 1, 16) });
          const zoom = Math.max(camera?.zoom ?? map.getZoom() + 2, fittedZoomRef.current);
          if (zoom <= map.getZoom() + 0.01) { inspect(); return; }
          setGroupPicker(null);
          if (element.contains(document.activeElement)) focusAfterSplitRef.current = group.members[0];
          map.easeTo({ center: bounds.getCenter(), zoom, duration: still ? 0 : 450 });
        };
        // A pin is a control, not the map's drag/double-tap gesture surface.
        // Otherwise a quick reopen can zoom the map and dismiss its new picker.
        for (const type of ["mousedown", "dblclick", "touchstart", "touchend"]) {
          element.addEventListener(type, (event) => event.stopPropagation(), { passive: true });
        }
        // The whole 44px pin takes the tap (route-map-group in tailwind.css).
        element.addEventListener("click", (event) => { event.stopPropagation(); open(); });
        element.addEventListener("keydown", (event) => {
          if (event.key === "Enter" || event.key === " ") { event.preventDefault(); event.stopPropagation(); open(); }
        });
        const marker = new ml.Marker({ element, anchor: "center", offset }).setLngLat([lng, lat]).addTo(map);
        element.style.zIndex = String(1200 + group.members[0]);
        groupPinsRef.current.set(key, { marker, element });
        continue;
      }
      pin.element.setAttribute("aria-label", accessibleName);
      pin.marker.setLngLat([lng, lat]);
      pin.marker.setOffset(offset);
    }
  };
  // Explicit selection survives pointer leave as layout/scroll moves a marker.
  // Hover remains transient; keyboard focus keeps its own blur boundary.
  const tipAnchorRef = useRef<{ index: number; interaction: "hover" | "focus" | "click" } | null>(null);

  // Theme: recolour the basemap and the route in place.
  const applyTheme = (map: any) => {
    const theme = currentTheme();
    for (const [layer, property, colour] of basemapPaint(theme)) {
      if (map.getLayer(layer)) map.setPaintProperty(layer, property, colour);
    }
    const ember = roleColour("--p-color-ember", "#e8431d");
    const paper = roleColour("--p-color-paper", "#eeece7");
    const ink = roleColour("--p-color-ink", "#161411");
    if (map.getLayer("route-line")) map.setPaintProperty("route-line", "line-color", ember);
    if (map.getLayer("context-dots")) {
      map.setPaintProperty("context-dots", "circle-stroke-color", ember);
      map.setPaintProperty("context-dots", "circle-color", paper);
    }
    if (map.getLayer("candidate-dots")) {
      map.setPaintProperty("candidate-dots", "circle-stroke-color", ink);
      map.setPaintProperty("candidate-dots", "circle-color", paper);
    }
  };

  useEffect(() => {
    let cancelled = false;
    async function draw() {
      const drawableAreas = (areas ?? []).filter(
        (a) => a?.center && Number.isFinite(a.center!.lat) && Number.isFinite(a.center!.lng),
      );
      const drawableRouteStops = routeStops.filter(
        (stop: any) => stop && Number.isFinite(stop.lat) && Number.isFinite(stop.lng),
      );
      const clearDrawn = () => {
        instanceRef.current?.markers.forEach((marker) => marker.remove());
        if (instanceRef.current) instanceRef.current.markers = [];
        groupPinsRef.current.forEach((pin) => pin.marker.remove());
        groupPinsRef.current = new Map();
        pinShiftsRef.current = new Map();
        focusAfterSplitRef.current = null;
        badgesRef.current = [];
        tipAnchorRef.current = null;
        setTip(null);
        setGroupPicker(null);
      };
      if (!mapRef.current || (hasPrimaryRoute ? !drawableRouteStops.length : !drawableAreas.length)) {
        clearDrawn();
        drawnPinsRef.current = new Set();
        marksRef.current = [];
        const map = instanceRef.current?.map;
        for (const source of [ROUTE_SOURCE, CONTEXT_SOURCE, CANDIDATE_SOURCE]) map?.getSource(source)?.setData(emptyCollection);
        setLayoutCrowded(false);
        setMapDrawn(true); // nothing to draw — clear the placeholder
        return;
      }
      let ml: MapLibre;
      try {
        ml = await loadMapLibre();
      } catch {
        if (!cancelled) { setMapFailed("download"); setMapDrawn(true); }
        return;
      }
      if (cancelled || !mapRef.current) return;

      if (!instanceRef.current) {
        let map: any;
        const style = basemapStyle(currentTheme());
        // The list names the towns; the basemap's own names would lie half
        // hidden under the numbers and name others that are not offered.
        if (choices) style.layers = style.layers.filter((layer: { id: string }) => layer.id !== "place-town");
        try {
          map = new ml.Map({
            container: mapRef.current,
            style,
            center: [10, 30],
            zoom: 1,
            attributionControl: false,
            scrollZoom: false,
            dragRotate: false,
            pitchWithRotate: false,
            touchPitch: false,
            maxPitch: 0,
            renderWorldCopies: false,
            fadeDuration: 0,
            locale: mapLocaleRef.current,
          });
        } catch {
          // No WebGL2, or the GPU refused: the day stays, the map does not.
          setMapFailed("unsupported");
          setMapDrawn(true);
          return;
        }
        map.touchZoomRotate?.disableRotation?.();
        applyStill(map, stillRef.current);
        map.addControl(new ml.NavigationControl({ showCompass: false }), "top-left");
        // The attribution is set from the start (not when the tiles answer), so
        // its size is known to the first fit and it stays even when they fail.
        map.addControl(new ml.AttributionControl({ compact: false, customAttribution: BASEMAP_PROVIDER.attribution }), "bottom-right");
        const attribControl = mapRef.current.querySelector<HTMLElement>(".maplibregl-ctrl-attrib");
        const attribObserver = attribControl && typeof ResizeObserver === "function"
          ? new ResizeObserver(() => setAttribHeight(attribControl.offsetHeight)) : null;
        attribObserver?.observe(attribControl!);
        map.once("remove", () => attribObserver?.disconnect());
        // Linje 2: the walking route's operator credit and "Fix the map" (the
        // FOSSGIS usage policy asks for both) sit in the same attribution line,
        // on the map, instead of a line of their own under it. A host beside
        // the inner text, which MapLibre rewrites whenever sources change.
        const attrib = mapRef.current.querySelector<HTMLElement>(".maplibregl-ctrl-attrib");
        if (attrib) {
          const host = document.createElement("span");
          host.dataset.walkingCredit = "";
          attrib.appendChild(host);
          // Now, not on React's next pass: the line under the frame leaves
          // with it, and the map's first fit must already see its final
          // height, or a late resize refits the map under a reader who has
          // started tapping (route-map-tap-targets at 1280px).
          flushSync(() => setCreditHost(host));
          map.once("remove", () => setCreditHost(null));
        }
        // A control that changes size (the attribution's font arriving, say)
        // asks for a new fit, so no stop is left under it.
        const controlObserver = typeof ResizeObserver === "function" ? new ResizeObserver(() => refitRef.current()) : null;
        mapRef.current.querySelectorAll(".maplibregl-ctrl").forEach((control) => controlObserver?.observe(control));
        map.once("remove", () => controlObserver?.disconnect());
        // Tile or glyph failures are the provider's: the route still draws
        // over paper, and one line says the background is missing. Logged
        // nowhere else, retried by nobody.
        map.on("error", (event: any) => {
          if (event?.sourceId === "openmaptiles" || /tile|glyph|font|pbf|openfreemap/i.test(String(event?.error?.message || ""))) {
            setTilesFailed(true);
          }
        });
        map.getCanvas?.()?.addEventListener?.("webglcontextlost", () => setMapFailed("unsupported"));
        const ready = new Promise<void>((resolve) => {
          if (map.isStyleLoaded?.()) resolve();
          else map.once("style.load", () => resolve());
        }).then(() => {
          // Drawn in its own colour from the first frame: without one the map
          // starts black and fades, which on a slow line is a black route.
          map.addSource(ROUTE_SOURCE, { type: "geojson", data: emptyCollection });
          map.addSource(CONTEXT_SOURCE, { type: "geojson", data: emptyCollection });
          map.addSource(CANDIDATE_SOURCE, { type: "geojson", data: emptyCollection });
          map.addLayer({ id: "route-line", type: "line", source: ROUTE_SOURCE, layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": roleColour("--p-color-ember", "#e8431d"), "line-width": 5, "line-opacity": 0.95 } });
          map.addLayer({ id: "context-dots", type: "circle", source: CONTEXT_SOURCE, paint: { "circle-radius": 5, "circle-stroke-width": 1.5, "circle-opacity": 0.6, "circle-stroke-opacity": 0.75 } });
          map.addLayer({ id: "candidate-dots", type: "circle", source: CANDIDATE_SOURCE, paint: { "circle-radius": 5, "circle-stroke-width": 2 } });
          applyTheme(map);
        });
        for (const layer of ["context-dots", "candidate-dots"]) {
          map.on("mousemove", layer, (event: any) => {
            const feature = event.features?.[0];
            const name = String(feature?.properties?.name || "");
            if (!name) return;
            const point = map.project(feature.geometry.coordinates);
            tipAnchorRef.current = null;
            setTip({ name, x: point.x, y: point.y, direction: point.x < map.getContainer().clientWidth / 2 ? "right" : "left" });
          });
          map.on("mouseleave", layer, () => { if (!tipAnchorRef.current) setTip(null); });
        }
        // Numbers stay on the map while it moves (a drag, its inertia, a zoom):
        // laid out again once per frame, and once more when it settles.
        let layoutFrame = 0;
        const layoutSoon = () => {
          if (!layoutFrame) layoutFrame = requestAnimationFrame(() => { layoutFrame = 0; layoutRef.current(); });
        };
        map.on("move", layoutSoon);
        map.on("movestart", () => setGroupPicker(null));
        map.on("moveend", () => {
          layoutRef.current();
          setOverviewZoomed(stillRef.current && Number.isFinite(fittedZoomRef.current) &&
            map.getZoom() > fittedZoomRef.current + 0.01);
        });
        map.on("zoomend", () => layoutRef.current());
        map.on("resize", () => layoutRef.current());
        map.once("remove", () => { if (layoutFrame) cancelAnimationFrame(layoutFrame); });
        map.on("move", () => {
          const anchor = tipAnchorRef.current;
          const badge = anchor ? badgesRef.current[anchor.index] : null;
          if (!badge) return;
          const point = map.project([badge.lng, badge.lat]);
          setTip((current) => (current ? { ...current, x: point.x, y: point.y } : current));
        });
        instanceRef.current = { ml, map, ready, markers: [] };
      }
      const { map, ready } = instanceRef.current;
      await ready;
      if (cancelled) return;
      clearDrawn();
      setLayoutCrowded(false);

      // Everything the view must show. The route line's own points only have
      // to stay on the map; stops and dots must also stay clear of the controls.
      const marks: FitMark[] = [];
      let routeLine: any = emptyCollection;
      let contextDots: any = emptyCollection;
      let candidateDots: any = emptyCollection;
      if (hasPrimaryRoute) {
        // No coordinate interpolation or point-count inference: only the
        // explicit server-validated pedestrian path is drawable as a line.
        const routePath = walkingPath;
        if (routePath.length > 1) {
          routeLine = { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: routePath.map(({ lat, lng }) => [lng, lat]) } };
          routePath.forEach(({ lat, lng }) => marks.push({ lat, lng, avoidControls: false }));
        }

        routeStops.forEach((stop: any, index: number) => {
          if (!Number.isFinite(stop?.lat) || !Number.isFinite(stop?.lng)) return;
          const eventClass = stop.is_live_event === true ? " route-map-marker--event" : "";
          // Every pin starts on its own stop; the layout may nudge it by less
          // than its radius or share it with neighbours, never move it away.
          const shiftX = 0;
          const shiftY = 0;
          const photo = pinPhotoSrc(stop);
          marks.push({ lat: stop.lat, lng: stop.lng, radius: photo ? PHOTO_MARKER_RADIUS : pinLayout?.radius ?? MARKER_RADIUS });
          const markerName = stopTitleText(stop, t("sv", "en"));
          const badgeIndex = badgesRef.current.length;
          const open = (interaction: "hover" | "focus" | "click", event?: MouseEvent) => {
            if (!markerName) return;
            if (interaction === "hover" && tipAnchorRef.current?.interaction === "click") {
              // Layout can move this OR another marker under a stationary
              // pointer. Only actual pointer movement starts a new inspection.
              const previous = lastPointerRef.current;
              if (tipAnchorRef.current.index === badgeIndex || (event && previous
                && event.clientX === previous.x && event.clientY === previous.y)) return;
            }
            if (interaction === "click" && event) lastPointerRef.current = { x: event.clientX, y: event.clientY };
            if (interaction === "click") selectStopRef.current(index);
            const badge = badgesRef.current[badgeIndex];
            const point = map.project([stop.lng, stop.lat]);
            tipAnchorRef.current = { index: badgeIndex, interaction };
            // A stop inside a group pin was never given a side of its own: take the one with room.
            const x = point.x + (badge as any).x;
            setTip({ name: markerName, x, y: point.y + (badge as any).y, direction: x < map.getContainer().clientWidth / 2 ? "right" : "left" });
          };
          const close = (boundary: "leave" | "blur") => {
            const anchor = tipAnchorRef.current;
            if (anchor?.index !== badgeIndex || (boundary === "leave" && anchor.interaction !== "hover")) return;
            tipAnchorRef.current = null;
            setTip(null);
          };
          // Two 44px elements where the disc is drawn: the touch target beneath
          // every disc, and the disc with its number above all targets. Only
          // the disc's visible pin takes a tap on the disc's side.
          const target = document.createElement("div");
          target.className = "route-map-target";
          target.addEventListener("mouseenter", (event) => open("hover", event));
          target.addEventListener("mouseleave", () => close("leave"));
          target.addEventListener("click", (event) => open("click", event));
          const shell = document.createElement("div");
          shell.className = "route-map-marker-shell";
          shell.style.zIndex = String(1200 + index);
          shell.tabIndex = 0;
          shell.setAttribute("role", "button");
          if (markerName) shell.setAttribute("aria-label", `${index + 1}. ${markerName}`);
          const disc = document.createElement("span");
          disc.className = `route-map-marker${eventClass}`;
          disc.textContent = String(index + 1);
          // A stop with a photo is a numbered station like the others until
          // it is the open stop. Then its station opens into a larger pin
          // holding the same image as its row in the list, with the number on
          // a tab, so the line stays easy to follow and the one photo shown is
          // large enough to read (tailwind.css: `.route-map-marker--photo`).
          if (photo) {
            const image = document.createElement("img");
            image.className = "route-map-marker-photo";
            image.alt = "";
            image.decoding = "async";
            image.draggable = false;
            const number = document.createElement("span");
            number.className = "route-map-marker-number";
            number.textContent = String(index + 1);
            image.addEventListener("load", () => disc.setAttribute("data-photo", "shown"), { once: true });
            // A photo that cannot load leaves the plain station, never an empty ring.
            image.addEventListener("error", () => {
              disc.classList.remove("route-map-marker--photo");
              disc.removeAttribute("data-photo");
              disc.replaceChildren(String(index + 1));
            }, { once: true });
            disc.classList.add("route-map-marker--photo");
            disc.replaceChildren(image, number);
            image.src = photo;
            // Already in the cache (the row tile, or the pins drawn before):
            // shown at once, so redrawing the pins never fades them in again.
            if (image.complete && image.naturalWidth > 0) disc.setAttribute("data-photo", "shown");
          }
          const origin = document.createElement("span");
          origin.className = "route-map-marker-origin";
          origin.hidden = true;
          origin.style.setProperty("--route-marker-x", `${shiftX}px`);
          origin.style.setProperty("--route-marker-y", `${shiftY}px`);
          shell.append(disc, origin);
          disc.addEventListener("mouseenter", (event) => open("hover", event));
          disc.addEventListener("mouseleave", () => close("leave"));
          disc.addEventListener("click", (event) => open("click", event));
          shell.addEventListener("focus", () => open("focus"));
          shell.addEventListener("blur", () => close("blur"));
          shell.addEventListener("keydown", (event) => {
            if (event.key === "Enter" || event.key === " ") { event.preventDefault(); event.stopPropagation(); open("click"); }
          });
          const targetMarker = new ml.Marker({ element: target, anchor: "center", offset: [shiftX, shiftY] }).setLngLat([stop.lng, stop.lat]).addTo(map);
          const discMarker = new ml.Marker({ element: shell, anchor: "center", offset: [shiftX, shiftY] }).setLngLat([stop.lng, stop.lat]).addTo(map);
          // MapLibre sets its own stacking; targets stay beneath every disc.
          target.style.zIndex = "1";
          shell.style.zIndex = String(1200 + index);
          instanceRef.current!.markers.push(targetMarker, discMarker);
          let last = "";
          const badge: any = {
            lat: stop.lat,
            lng: stop.lng,
            name: markerName,
            routeIndex: index,
            element: shell,
            photo: Boolean(photo),
            x: shiftX,
            y: shiftY,
            direction: "right",
            showOrigin: (visible: boolean) => { origin.hidden = !visible; },
            // In a group pin: the stop's own pin steps aside, out of sight,
            // out of the tab order and out of the accessibility tree.
            setGrouped: (grouped: boolean) => {
              if (badge.grouped === grouped) return;
              badge.grouped = grouped;
              for (const element of [target, shell]) element.style.visibility = grouped ? "hidden" : "";
              shell.tabIndex = grouped ? -1 : 0;
              if (grouped) shell.setAttribute("aria-hidden", "true"); else shell.removeAttribute("aria-hidden");
              if (grouped && tipAnchorRef.current?.index === badgeIndex) close("blur");
            },
            focus: () => shell.focus(),
            move: (x: number, y: number, direction: "left" | "right") => {
              const key = `${x}:${y}:${direction}`;
              if (key === last) return;
              last = key;
              badge.x = x; badge.y = y; badge.direction = direction;
              const shifted = Math.abs(x) > 0.5 || Math.abs(y) > 0.5;
              origin.hidden = !shifted;
              origin.style.setProperty("--route-marker-x", `${x}px`);
              origin.style.setProperty("--route-marker-y", `${y}px`);
              targetMarker.setOffset([x, y]);
              discMarker.setOffset([x, y]);
              if (tipAnchorRef.current?.index === badgeIndex) {
                const point = map.project([stop.lng, stop.lat]);
                setTip((current) => (current ? { ...current, x: point.x + x, y: point.y + y, direction } : current));
              }
            },
          };
          badgesRef.current.push(badge);
        });
        // The pins of places new to the map land: a whole new day in its
        // order, a replaced or added stop alone. Pins already standing hold
        // still, so a redraw of the same day (its walking path arriving, a
        // removed stop renumbering the rest) never replays the entrance.
        const pinKey = (badge: { lat: number; lng: number }) => `${badge.lat},${badge.lng}`;
        const delays = new Map<number, number>();
        badgesRef.current.forEach((badge, i) => {
          if (!drawnPinsRef.current.has(pinKey(badge))) delays.set(i, landingDelay(delays.size));
        });
        delays.forEach((delay, i) => land(badgesRef.current[i].element.querySelector(".route-map-marker"), delay));
        drawnPinsRef.current = new Set(badgesRef.current.map(pinKey));
        landingRef.current = { until: performance.now() + LANDING_WINDOW_MS, delays };

        if (showContext) {
          const shown = routeContextSuggestions.filter((stop) => Number.isFinite(stop.lat) && Number.isFinite(stop.lng));
          shown.forEach((stop) => marks.push({ lat: stop.lat!, lng: stop.lng!, radius: DOT_RADIUS }));
          contextDots = pointCollection(shown.map((stop) => ({ lat: stop.lat!, lng: stop.lng!, name: stop.name })));
        }
      } else {
        // No route exists: these are CANDIDATES, not an itinerary. No connecting
        // line, no sequence numbers — plain dots only, so nothing on the map can
        // be mistaken for a walking order Parranda never claimed.
        drawnPinsRef.current = new Set();
        const dots: Array<{ lat: number; lng: number; name?: string | null }> = [];
        drawableAreas.forEach((area) => {
          marks.push({ lat: area.center!.lat, lng: area.center!.lng, avoidControls: false });
          (area.stops ?? []).forEach((stop) => {
            if (!Number.isFinite(stop?.lat) || !Number.isFinite(stop?.lng)) return;
            marks.push({ lat: stop.lat, lng: stop.lng, radius: DOT_RADIUS });
            dots.push({ lat: stop.lat, lng: stop.lng, name: stop.name });
          });
        });
        candidateDots = pointCollection(dots);
      }
      map.getSource(ROUTE_SOURCE)?.setData(routeLine);
      map.getSource(CONTEXT_SOURCE)?.setData(contextDots);
      map.getSource(CANDIDATE_SOURCE)?.setData(candidateDots);
      // Unknown geometry has no line; every drawn route is real walking geometry.
      map.setPaintProperty("route-line", "line-dasharray", null);
      marksRef.current = marks;
      map.resize();
      // A new view starts from no remembered nudges, so the same view always
      // draws the same pins (collapse after expand returns the collapsed fit).
      pinShiftsRef.current = new Map();
      fitToControls(map, frameRef.current, mapRef.current, marks, fittedZoomRef);
      layoutRef.current();
      setMapDrawn(true);
    }
    draw().catch(() => {
      if (!cancelled) { setMapFailed("unsupported"); setMapDrawn(true); }
    });
    return () => {
      cancelled = true;
    };
  }, [areas, primaryRoute, hasPrimaryRoute, routeStops, routeContextSuggestions, showContext, walkingPath, mapAttempt]);
  useEffect(() => {
    if (mapFailed !== "download") return;
    window.addEventListener("online", retryMap);
    return () => window.removeEventListener("online", retryMap);
  }, [mapFailed]);

  // Updating a disclosure should not rebuild or refit the map.
  useEffect(() => { layoutRef.current(); }, [selectedStopIndex, overviewZoomed]);
  // Opening a list panel above a mobile map must not move the map away from
  // the finger. Keep its viewport position while the selected panel changes.
  useLayoutEffect(() => {
    const previous = selectionViewportTopRef.current;
    selectionViewportTopRef.current = null;
    if (!previous || previous.index !== selectedStopIndex || !frameRef.current) return;
    const delta = frameRef.current.getBoundingClientRect().top - previous.top;
    if (Math.abs(delta) > 0.5) window.scrollBy({ top: delta, behavior: "instant" });
  }, [selectedStopIndex]);

  // Follow the page's theme without redrawing the day.
  useEffect(() => {
    const root = document.documentElement;
    const observer = typeof MutationObserver === "function"
      ? new MutationObserver(() => { const map = instanceRef.current?.map; if (map?.getLayer?.("route-line")) applyTheme(map); })
      : null;
    observer?.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer?.disconnect();
  }, []);

  // Observe the actual container size. A fixed timer can fire before a delayed
  // CSS transition has finished; treating it as the final fit then leaves the
  // collapsed map with the expanded map's coordinates. ResizeObserver follows
  // every rendered size, and transitionend also requests the final fit.
  useEffect(() => {
    const frame = frameRef.current;
    const container = mapRef.current;
    let animationFrame = 0;
    const refit = () => {
      animationFrame = 0;
      const map = instanceRef.current?.map;
      if (!map) return;
      map.resize();
      pinShiftsRef.current = new Map();
      fitToControls(map, frameRef.current, mapRef.current, marksRef.current, fittedZoomRef);
      layoutRef.current();
    };
    const schedule = () => {
      if (!animationFrame) animationFrame = requestAnimationFrame(refit);
    };
    refitRef.current = schedule;
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(schedule) : null;
    if (container) observer?.observe(container);
    const onTransitionEnd = (event: TransitionEvent) => {
      if (event.target === frame && event.propertyName === "height") schedule();
    };
    frame?.addEventListener("transitionend", onTransitionEnd);
    window.addEventListener("resize", schedule);
    schedule(); // also covers an instant expansion without a transition
    return () => {
      observer?.disconnect();
      frame?.removeEventListener("transitionend", onTransitionEnd);
      window.removeEventListener("resize", schedule);
      if (animationFrame) cancelAnimationFrame(animationFrame);
    };
  }, [mapExpanded]);

  useEffect(() => {
    const map = instanceRef.current?.map;
    if (map) applyStill(map, still);
  }, [still]);

  // The instance belongs to this element: release it with the element.
  useEffect(
    () => () => {
      instanceRef.current?.markers.forEach((marker) => marker.remove());
      instanceRef.current?.map.remove();
      instanceRef.current = null;
    },
    [],
  );

  // Current position is a separate display marker: it never enters the route
  // source, its fit bounds, the stop list or the Maps handoff.
  useEffect(() => {
    const instance = instanceRef.current;
    if (!position || !mapDrawn || mapFailed || !instance) return;
    const { ml, map } = instance;
    const accuracy = document.createElement("div");
    accuracy.className = "route-map-position-accuracy";
    accuracy.setAttribute("aria-hidden", "true");
    const dot = document.createElement("div");
    dot.className = "route-map-current-position";
    dot.setAttribute("data-current-position", "");
    dot.setAttribute("role", "img");
    dot.setAttribute("aria-label", t("Din nuvarande position", "Your current position"));
    const at: [number, number] = [position.lng, position.lat];
    const ring = new ml.Marker({ element: accuracy, anchor: "center" }).setLngLat(at).addTo(map);
    const marker = new ml.Marker({ element: dot, anchor: "center" }).setLngLat(at).addTo(map);
    const sizeAccuracy = () => {
      const centre = new ml.LngLat(position.lng, position.lat);
      const pixel = map.project(at);
      const metresPerPixel = centre.distanceTo(map.unproject([pixel.x + 100, pixel.y])) / 100;
      const diameter = 2 * position.accuracy / metresPerPixel;
      accuracy.style.display = Number.isFinite(diameter) && diameter >= 0 ? "" : "none";
      accuracy.style.width = accuracy.style.height = `${diameter}px`;
    };
    map.on("zoom", sizeAccuracy);
    sizeAccuracy();
    if (positionCentreRequest > centredRequestRef.current) {
      centredRequestRef.current = positionCentreRequest;
      map.jumpTo({ center: at });
    }
    layoutRef.current();
    return () => { map.off("zoom", sizeAccuracy); marker.remove(); ring.remove(); };
  }, [position, mapDrawn, mapFailed, positionCentreRequest]);

  const locationCloseRef = useRef<HTMLButtonElement | null>(null);
  const locationControlRef = useRef<HTMLDivElement | null>(null);
  const locateButtonRef = useRef<HTMLButtonElement | null>(null);
  const locationState = positionSession?.state;
  // This React overlay is a sibling of the map container, so neither the
  // container nor MapLibre's control observer sees it appear or change size.
  // Re-evaluate keepouts only: a status change must not refit the camera.
  useLayoutEffect(() => {
    if (mapFailed) return;
    let animationFrame = 0;
    const schedule = () => {
      if (!animationFrame) animationFrame = requestAnimationFrame(() => {
        animationFrame = 0;
        layoutRef.current();
      });
    };
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(schedule) : null;
    if (locationControlRef.current) observer?.observe(locationControlRef.current);
    schedule();
    return () => {
      observer?.disconnect();
      if (animationFrame) cancelAnimationFrame(animationFrame);
    };
  }, [positionEnabled, locationState?.status, mapFailed]);
  // Where you are is the map's own business: one small chip in the map's
  // corner (the dot says the rest), never a loose line between the map and
  // the day. A failure offers what fixes it; the cross turns location off.
  const locationText = locationState && (locationState.status === "tracking"
    ? t("Din position", "Your location")
    : locationState.status === "paused"
      ? t("Positionen är pausad", "Location paused")
      : locationState.status === "denied"
        ? t("Platsdelning är blockerad i webbläsaren.", "Location is blocked in your browser.")
        : locationState.status === "unavailable"
          ? t("Hittade inte din position.", "Couldn't find your location.")
          : t("Hämtar din position …", "Finding your location …"));
  const locationChip = (inFrame: boolean) => positionEnabled && locationState && (
    // Top right, clear of the zoom buttons (top left) and the controls
    // (bottom right); a map control for the pins' layout, so stations are
    // set clear of it. Above the pins (their shells stack from 1200): a
    // short-lived status the reader can close, never hidden under a station.
    <div ref={inFrame ? locationControlRef : undefined} data-location-status="" data-map-control={inFrame ? "" : undefined} style={inFrame ? { zIndex: 1300 } : undefined} className={(inFrame
      ? "absolute right-2.5 top-2.5 max-w-[calc(100%_-_1.25rem)] rounded-parranda-btn map-control pl-3 "
      : "mt-1 ") + "flex min-h-11 items-center gap-1 text-13 text-parranda-ink-soft"}>
      <span role="status" className="min-w-0 py-2 leading-snug">{locationText}</span>
      {/* The reading's accuracy changes with every fix: shown, not announced. */}
      {position && locationState.status === "tracking" && <span aria-live="off" className="type-data shrink-0 text-parranda-ink-meta">± {Math.max(1, Math.ceil(position.accuracy))} m</span>}
      {locationState.status === "unavailable" && onLocate && (
        <button type="button" onClick={() => { onLocate(); locationCloseRef.current?.focus({ preventScroll: true }); }}
          className="inline-flex min-h-11 shrink-0 items-center px-2 font-bold text-parranda-ink underline underline-offset-2">
          {t("Försök igen", "Try again")}
        </button>
      )}
      <button type="button" ref={locationCloseRef}
        onClick={() => { onStopLocation?.(); locateButtonRef.current?.focus({ preventScroll: true }); }}
        aria-label={t("Stäng av position", "Stop location")} title={t("Stäng av position", "Stop location")}
        className={`inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-parranda-btn text-parranda-ink-meta hover:text-parranda-ink ${pressable}`}>
        <CloseIcon className="h-4 w-4" />
      </button>
    </div>
  );
  const locationStatus = locationChip(false);
  const walkingCreditLinks = geometryAttribution && <>
    <a href={geometryAttribution.url} target="_blank" rel="noopener noreferrer"
      className="underline underline-offset-2 hover:text-parranda-ink focus-visible:outline-2 focus-visible:outline-parranda-ember">{geometryAttribution.label}</a>
    {geometryAttribution.fixMapUrl && <>{" · "}<a href={geometryAttribution.fixMapUrl} target="_blank" rel="noopener noreferrer"
      className="underline underline-offset-2 hover:text-parranda-ink focus-visible:outline-2 focus-visible:outline-parranda-ember">{t("Rätta kartan", "Fix the map")}</a></>}
  </>;
  // A failed map can leave a detached attribution host behind. Render the
  // same credit below the error, never into that no-longer-visible host.
  const walkingLegend = hasPrimaryRoute && !choices && (
    <p className="mt-1 break-words text-13 leading-relaxed text-parranda-ink-meta">
      {hasWalkingPath
        ? t("Gångväg", "Walking route")
        : t("Stoppöversikt · gångväg saknas", "Stop overview · walking path unavailable")}
      {walkingCreditLinks && <>{" · "}{walkingCreditLinks}</>}
    </p>
  );
  if (mapFailed) {
    const failed = (
      <><p role="status" className="rounded-parranda bg-parranda-fill px-4 py-3 text-15 leading-relaxed text-parranda-ink-muted">
        {choices
          ? mapFailed === "download" ? t("Kartan kunde inte laddas. Orterna finns i listan.", "The map couldn't be loaded. The towns are in the list.")
            : t("Kartan kan inte visas i den här webbläsaren. Orterna finns i listan.", "The map can't be shown in this browser. The towns are in the list.")
          : mapFailed === "download"
          ? hasPrimaryRoute
            ? t("Kartan kunde inte laddas. Stoppen och Maps-rutten fungerar som vanligt.", "The map couldn't be loaded. The stops and the Maps route work as usual.")
            : t("Kartan kunde inte laddas. Platser i närheten finns kvar i listan.", "The map couldn't be loaded. Nearby places are still listed.")
          : hasPrimaryRoute
          ? t("Kartan kan inte visas i den här webbläsaren. Stoppen och Maps-rutten fungerar som vanligt.", "The map can't be shown in this browser. The stops and the Maps route work as usual.")
          : t("Kartan kan inte visas i den här webbläsaren. Platser i närheten finns kvar i listan.", "The map can't be shown in this browser. Nearby places are still listed.")}
      </p>{mapFailed === "download" && (
        <button type="button" onClick={retryMap} className={buttonClass("quiet", "-ml-2 min-h-11 px-2 text-15 underline underline-offset-2")}>
          {t("Försök igen", "Try again")}
        </button>
      )}{locationStatus}{walkingLegend}</>
    );
    // In the wide-screen pane the notice keeps a margin from the window's edges.
    return heightClass === "h-full" ? <div className="p-4">{failed}</div> : failed;
  }

  const groupTitle = choices ? t("Orter i gruppen", "Towns in this group") : t("Stopp i gruppen", "Stops in this group");
  // A name shown for the open stop beside its photo pin (see PHOTO_MARKER_RADIUS).
  const tipBadge = tip && tipAnchorRef.current ? badgesRef.current[tipAnchorRef.current.index] : null;
  const tipBesidePhoto = Boolean(tipBadge?.photo && tipBadge.routeIndex === selectedStopIndex);

  return (
    <div className={heightClass === "h-full" ? "flex h-full min-h-0 flex-col [&>.route-map-frame~*]:px-4 [&>.route-map-frame~*:last-child]:pb-2" : undefined}>
    <div ref={frameRef} data-route-map="" data-still={still || undefined} data-choices={choices || undefined} className={`route-map-frame relative w-full overflow-hidden rounded-parranda border-line border-parranda-line-faint motion-safe:transition-[height] motion-safe:duration-300 motion-safe:ease-in-out ${heightClass === "h-full" ? "min-h-0 flex-1" : heightClass}`}>
      {/* Screen layout keeps each numbered touch footprint independently visible. */}
      <div ref={mapRef} className="h-full w-full" />
      {groupPicker && (
        <div
          ref={groupPickerRef}
          role="dialog"
          aria-label={groupTitle}
          className="route-map-group-picker absolute left-2 top-2 z-(--p-z-map-overlay) max-h-[calc(100%_-_1rem)] w-64 max-w-[calc(100%_-_1rem)] overflow-y-auto rounded-parranda border-line border-parranda-line bg-parranda-paper p-2 text-parranda-ink shadow-control"
        >
          <div className="flex items-center justify-between gap-2 pl-2">
            <strong className="text-sm">{groupTitle}</strong>
            <button type="button" className="min-h-11 min-w-11 rounded-parranda"
              aria-label={t("Stäng", "Close")}
              onClick={() => {
                setGroupPicker(null);
                groupPinsRef.current.get(groupPicker.key)?.element.focus({ preventScroll: true });
              }}>×</button>
          </div>
          {groupPicker.members.map((index) => {
            const badge = badgesRef.current[index];
            if (!badge) return null;
            return <button key={index} type="button" data-group-stop=""
              className="mb-1 min-h-11 w-full rounded-parranda border-line border-parranda-line-faint px-3 py-2 text-left text-sm hover:border-parranda-ember focus-visible:outline-2 focus-visible:outline-parranda-ember"
              onClick={() => {
                const map = instanceRef.current?.map;
                if (!map) return;
                const point = map.project([badge.lng, badge.lat]);
                tipAnchorRef.current = { index, interaction: "click" };
                selectStopRef.current(badge.routeIndex);
                setGroupPicker(null);
                setTip({ name: badge.name, x: point.x, y: point.y, direction: point.x < mapRef.current!.clientWidth / 2 ? "right" : "left" });
              }}>{index + 1}. {badge.name}</button>;
          })}
        </div>
      )}
      {tip && (
        <div
          role="tooltip"
          // The open stop's photo pin is wider than a station: its name sits clear of it.
          className={`route-map-tooltip route-map-tooltip--${tip.direction}${tipBesidePhoto ? " route-map-tooltip--wide" : ""}`}
          style={{ left: `${tip.x}px`, top: `${tip.y}px` }}
        >
          {tip.name}
        </div>
      )}
      {!mapDrawn && (
        <div className="absolute inset-0 flex items-center justify-center bg-parranda-fill text-13 text-parranda-ink-meta">
          {t("Ritar kartan …", "Drawing the map …")}
        </div>
      )}
      {locationChip(true)}
      {/* Pins without a line read as a map that failed. When only the stops
          are drawn, one quiet caption in the free corner says so (audit
          15 Dec, P2.8: it was said only inside the closed "About this day
          and map"). It sits in the controls' row, opposite them, and is a
          keepout like them, so no station is set under it: it stands from the
          map's creation (with the credit host), before the first fit. Taps
          pass through. */}
      {creditHost && hasPrimaryRoute && !hasWalkingPath && !choices && (
        <div data-map-control="" data-map-path-note=""
          className="pointer-events-none absolute left-2.5 z-(--p-z-map-control) flex min-h-11 max-w-[calc(100%_-_8.5rem)] items-center"
          style={{ bottom: `${attribHeight + 8}px` }}>
          <p className="rounded-parranda-btn bg-parranda-paper/90 px-2.5 py-1 text-13 font-semibold leading-snug text-parranda-ink-soft">
            {t("Ingen gångväg ritad", "No walking path drawn")}
          </p>
        </div>
      )}
      {/* The fit accounts for the whole control group, including the visible expand label. */}
      <div data-map-control="" className="absolute right-2.5 z-(--p-z-map-control) flex gap-2" style={{ bottom: `${attribHeight + 8}px` }}>
        {positionSession?.supported && onLocate && <button type="button" ref={locateButtonRef} {...busyButton(!mapDrawn, onLocate)}
          aria-label={positionEnabled ? t("Centrera på min position", "Center on my location") : t("Visa min position", "Show my location")}
          title={positionEnabled ? t("Centrera på min position", "Center on my location") : t("Visa min position", "Show my location")}
          className={`${mapButton} w-11`}>
          <LocationIcon className="h-[18px] w-[18px]" />
        </button>}
        {(!still || positionEnabled || overviewZoomed) && <button type="button" {...busyButton(!mapDrawn, () => {
          if (still && overviewZoomed) {
            setOverviewZoomed(false);
            if (!positionEnabled) expandControlRef.current?.focus({ preventScroll: true });
          }
          refitRef.current();
        })}
          aria-label={t("Återställ kartvyn", "Reset map view")}
          title={t("Återställ kartvyn", "Reset map view")}
          className={`${mapButton} w-11`}>
          <RouteIcon className="h-[18px] w-[18px]" />
        </button>}
        {onToggleExpanded && <button
          ref={expandControlRef}
          type="button"
          onClick={onToggleExpanded}
          aria-expanded={mapExpanded}
          aria-label={mapExpanded ? t("Förminska kartan", "Shrink map") : t("Förstora kartan", "Expand map")}
          title={mapExpanded ? t("Förminska kartan", "Shrink map") : t("Förstora kartan", "Expand map")}
          className={`${mapButton} w-11`}
        >
          <IconSwap state={mapExpanded ? "collapse" : "expand"}>{mapExpanded ? <CollapseIcon className="h-[18px] w-[18px]" /> : <ExpandIcon className="h-[18px] w-[18px]" />}</IconSwap>
        </button>}
      </div>
    </div>
    {creditHost && geometryAttribution && createPortal(<span data-walking-credit="">
      {t("Gångväg", "Walking route")}{": "}{walkingCreditLinks}
    </span>, creditHost)}
    {/* Without a drawn map (no WebGL, or before it exists) the credit and
        whether a walking path was found stay as a line under the frame. On
        a drawn map the credit is in the attribution, and a missing path is
        said on the map itself (the caption above). */}
    {!creditHost && walkingLegend}
    {tilesFailed && (
      <p role="status" className="mt-1 text-13 text-parranda-ink-meta">
        {hasWalkingPath
          ? t("Kartbakgrunden kunde inte hämtas — rutten och stoppen visas ändå.", "The map background couldn't be loaded — the route and stops are still shown.")
          : choices
          ? t("Kartbakgrunden kunde inte hämtas — orterna visas ändå.", "The map background couldn't be loaded — the towns are still shown.")
          : hasPrimaryRoute
          ? t("Kartbakgrunden kunde inte hämtas — stoppen visas ändå.", "The map background couldn't be loaded — the stops are still shown.")
          : t("Kartbakgrunden kunde inte hämtas. Platser i närheten visas ändå.", "The map background couldn't be loaded. Nearby places are still shown.")}
      </p>
    )}
    {layoutCrowded && !still && <p role="status" className="mt-1 text-13 text-parranda-ink-meta">{t("Kartan är trång — förstora eller zooma för att skilja alla stoppnummer åt.", "The map is crowded — expand or zoom to separate all stop numbers.")}</p>}
    </div>
  );
}

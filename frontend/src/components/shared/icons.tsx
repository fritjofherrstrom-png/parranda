/**
 * Parranda's small inline icon set.
 *
 * Unicode glyphs (▸ ▾ ↗ ☆ ⌕ ◉ ✦) render at different sizes and weights on every
 * platform — on some they collapse to a few pixels, on others they fall back to
 * an emoji. These strokes inherit `currentColor` and size from the control they
 * sit in, so every surface draws the same mark.
 *
 * Every icon is decorative: it is hidden from assistive technology, and the
 * control it decorates carries its own text or aria-label.
 */
import { useRef, type ReactNode } from "react";

interface IconProps {
  className?: string;
}

/**
 * An icon that changes meaning with `state` (saved, copied, expanded). When
 * the state changes, the new mark arrives through a short blur (`.icon-swap`
 * in tailwind.css), so the eye reads one mark turning into the next rather
 * than two marks trading places. The first render does not animate: only a
 * change does. Decorative like every icon here: the control it sits in
 * carries the text or aria-label.
 */
export function IconSwap({ state, children }: { state: string; children: ReactNode }) {
  const first = useRef(state);
  const changed = useRef(false);
  if (state !== first.current) changed.current = true;
  return (
    <span key={state} aria-hidden="true" className={`inline-flex shrink-0${changed.current ? " icon-swap" : ""}`}>
      {children}
    </span>
  );
}

function Icon({ className, children, fill = "none" }: IconProps & { children: ReactNode; fill?: string }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 24 24"
      fill={fill}
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`parranda-icon inline-block shrink-0 ${className ?? "h-4 w-4"}`}
    >
      {children}
    </svg>
  );
}

export function SearchIcon({ className }: IconProps) {
  return (
    <Icon className={className}>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4.5 4.5" />
    </Icon>
  );
}

/** The day's anchor: a position, not a pin on a specific map provider. */
export function LocationIcon({ className }: IconProps) {
  return (
    <Icon className={className}>
      <circle cx="12" cy="12" r="7.5" />
      <circle cx="12" cy="12" r="2.5" fill="currentColor" stroke="none" />
    </Icon>
  );
}

/** A sight on a place: "start from where you are" (the board's mark). */
export function CrosshairIcon({ className }: IconProps) {
  return (
    <Icon className={className}>
      <circle cx="12" cy="12" r="6" />
      <circle cx="12" cy="12" r="2" fill="currentColor" stroke="none" />
      <path d="M12 2.5v3.5M12 18v3.5M2.5 12h3.5M18 12h3.5" />
    </Icon>
  );
}

export function ChevronRightIcon({ className }: IconProps) {
  return (
    <Icon className={className}>
      <path d="m9 5 7 7-7 7" />
    </Icon>
  );
}

export function ChevronDownIcon({ className }: IconProps) {
  return (
    <Icon className={className}>
      <path d="m5 9 7 7 7-7" />
    </Icon>
  );
}

/** A new alternative, not a reversal or removal. */
export function ShuffleIcon({ className }: IconProps) {
  return (
    <Icon className={className}>
      <path d="M3 6h3c4 0 5 12 9 12h6m-4-4 4 4-4 4" />
      <path d="M3 18h3c1.6 0 2.8-2 4-4m4-4c1.4-2.5 2.3-4 4-4h3m-4-4 4 4-4 4" />
    </Icon>
  );
}

/** Deliberately remove a visit, with no replacement. */
export function TrashIcon({ className }: IconProps) {
  return (
    <Icon className={className}>
      <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5m4-5v5" />
    </Icon>
  );
}

/** Leaves Parranda (Maps, a source page). */
export function ExternalIcon({ className }: IconProps) {
  return (
    <Icon className={className}>
      <path d="M8 16 16 8" />
      <path d="M9.5 8H16v6.5" />
    </Icon>
  );
}

export function StarIcon({ className, filled = false }: IconProps & { filled?: boolean }) {
  return (
    <Icon className={className} fill={filled ? "currentColor" : "none"}>
      <path d="m12 3.8 2.5 5.1 5.6.8-4.05 3.95.96 5.6L12 16.6l-5.01 2.65.96-5.6L3.9 9.7l5.6-.8Z" />
    </Icon>
  );
}

/** Share a link — deliberately not the same arrow as "leaves Parranda". */
export function ShareIcon({ className }: IconProps) {
  return (
    <Icon className={className}>
      <path d="M12 15V3.5" />
      <path d="m7.5 8 4.5-4.5L16.5 8" />
      <path d="M5.5 12.5v5.5a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2v-5.5" />
    </Icon>
  );
}

export function CheckIcon({ className }: IconProps) {
  return (
    <Icon className={className}>
      <path d="m5 12.5 4.5 4.5L19 7.5" />
    </Icon>
  );
}

export function ExpandIcon({ className }: IconProps) {
  return (
    <Icon className={className}>
      <path d="M14.5 4H20v5.5" />
      <path d="M9.5 20H4v-5.5" />
      <path d="m20 4-6 6" />
      <path d="m4 20 6-6" />
    </Icon>
  );
}

/** Fit the whole route in view: a winding path between two stations. */
export function RouteIcon({ className }: IconProps) {
  return (
    <Icon className={className}>
      <circle cx="6" cy="18" r="2.2" />
      <circle cx="18" cy="6" r="2.2" />
      <path d="M8 18h6.5a3.5 3.5 0 0 0 0-7h-5a3.5 3.5 0 0 1 0-7H16" />
    </Icon>
  );
}

export function CollapseIcon({ className }: IconProps) {
  return (
    <Icon className={className}>
      <path d="M20 9.5h-5.5V4" />
      <path d="M4 14.5h5.5V20" />
      <path d="m14.5 9.5 6-6" />
      <path d="m9.5 14.5-6 6" />
    </Icon>
  );
}

export function CloseIcon({ className }: IconProps) {
  return (
    <Icon className={className}>
      <path d="M6 6 18 18" />
      <path d="M18 6 6 18" />
    </Icon>
  );
}

export function PlusIcon({ className }: IconProps) {
  return (
    <Icon className={className}>
      <path d="M12 5v14" />
      <path d="M5 12h14" />
    </Icon>
  );
}

/** "Undo" — put the previous day back. */
export function UndoIcon({ className }: IconProps) {
  return (
    <Icon className={className}>
      <path d="M9 14 4 9l5-5" />
      <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
    </Icon>
  );
}

export function MinusIcon({ className }: IconProps) {
  return (
    <Icon className={className}>
      <path d="M5 12h14" />
    </Icon>
  );
}

/** "Keep this one" — a commitment the day has to honour. */
export function KeepIcon({ className }: IconProps) {
  return (
    <Icon className={className}>
      <path d="M7 3.5h10a1 1 0 0 1 1 1v16l-6-4-6 4v-16a1 1 0 0 1 1-1Z" />
    </Icon>
  );
}

/** Hide a place everywhere (the owner's correction): an eye, struck through. */
export function HideIcon({ className }: IconProps) {
  return (
    <Icon className={className}>
      <path d="M10.6 5.1A10 10 0 0 1 12 5c6 0 9.5 7 9.5 7a17 17 0 0 1-2.9 3.9M6.6 6.6C3.9 8.4 2.5 12 2.5 12s3.5 7 9.5 7a9.5 9.5 0 0 0 5.4-1.6" />
      <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2M3.5 3.5l17 17" />
    </Icon>
  );
}

/** What kind of place (the owner's type correction): a tag. */
export function TagIcon({ className }: IconProps) {
  return (
    <Icon className={className}>
      <path d="M3.5 12.6V4.5a1 1 0 0 1 1-1h8.1a1 1 0 0 1 .7.3l7.4 7.4a1 1 0 0 1 0 1.4l-8.1 8.1a1 1 0 0 1-1.4 0l-7.4-7.4a1 1 0 0 1-.3-.7Z" />
      <circle cx="8.5" cy="8.5" r="1.25" />
    </Icon>
  );
}

/** Blitz — one move, right now. */
export function BoltIcon({ className }: IconProps) {
  return (
    <Icon className={className}>
      <path d="M13 2.5 4.5 13.5H11l-1 8 8.5-11H12l1-8Z" />
    </Icon>
  );
}

/** A preference the day only partly covers. */
export function HalfCircleIcon({ className }: IconProps) {
  return (
    <Icon className={className}>
      <circle cx="12" cy="12" r="7.5" />
      <path d="M12 4.5a7.5 7.5 0 0 1 0 15Z" fill="currentColor" stroke="none" />
    </Icon>
  );
}

/** A walker — the walk between two stops. */
export function WalkIcon({ className }: IconProps) {
  return (
    <Icon className={className}>
      <circle cx="13" cy="4.5" r="1.8" />
      <path d="m9 21 3-6.5 3 3V21" />
      <path d="M7.5 12 10 8.5l4 1 2.5 3" />
    </Icon>
  );
}

/** The day theme. */
export function SunIcon({ className }: IconProps) {
  return (
    <Icon className={className}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2.5v2M12 19.5v2M4.6 4.6 6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4" />
    </Icon>
  );
}

/** Selected-day weather, in the same stroke as the rest of the icon set. */
export function CloudIcon({ className }: IconProps) {
  return <Icon className={className}><path d="M7 18h11a4 4 0 0 0 .5-8 6 6 0 0 0-11.7-1A4.5 4.5 0 0 0 7 18Z" /></Icon>;
}

export function CloudSunIcon({ className }: IconProps) {
  return <Icon className={className}><path d="M8 3v2M2 9h2M3.8 4.8l1.4 1.4M13.6 4.8l-1.4 1.4M5 11a4 4 0 1 1 7-4" /><path d="M9 20h10a3.5 3.5 0 0 0 .2-7 5 5 0 0 0-9.7-1A4 4 0 0 0 9 20Z" /></Icon>;
}

export function RainIcon({ className }: IconProps) {
  return <Icon className={className}><path d="M6 14a4 4 0 0 1-.2-8 5.5 5.5 0 0 1 10.7 1A3.5 3.5 0 0 1 18 14M8 17l-1 3M13 17l-1 3M18 17l-1 3" /></Icon>;
}

export function SnowIcon({ className }: IconProps) {
  return <Icon className={className}><path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9M9 5l3 3 3-3M9 19l3-3 3 3M4.5 10.5l4-1-1-4M19.5 13.5l-4 1 1 4M7.5 18.5l1-4-4-1M16.5 5.5l-1 4 4 1" /></Icon>;
}

export function ThunderstormIcon({ className }: IconProps) {
  return <Icon className={className}><path d="M5 14a4 4 0 0 1 .8-8 5.5 5.5 0 0 1 10.7 1A3.5 3.5 0 0 1 19 14M13 12l-4 6h4l-2 4 6-7h-4l1-3" /></Icon>;
}

export function FogIcon({ className }: IconProps) {
  return <Icon className={className}><path d="M5 11a4 4 0 0 1 .8-8 5.5 5.5 0 0 1 10.7 1A3.5 3.5 0 0 1 19 11M3 15h18M5 19h14" /></Icon>;
}

/** The night theme. */
export function MoonIcon({ className }: IconProps) {
  return (
    <Icon className={className}>
      <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />
    </Icon>
  );
}

/* Category symbols — one small mark per family of place, drawn in the same
   stroke as the rest of the set. They accompany the category text, never
   replace it. */

/** Food: a plate with knife and fork. */
export function FoodIcon({ className }: IconProps) {
  return (
    <Icon className={className}>
      <path d="M7 3v7a2 2 0 0 0 2 2v9M11 3v7a2 2 0 0 1-2 2M9 3v6" />
      <path d="M17 21V3c-2 1.5-3 4-3 7v3h3" />
    </Icon>
  );
}

/** Drink: a glass. */
export function DrinkIcon({ className }: IconProps) {
  return (
    <Icon className={className}>
      <path d="M6 3h12l-1.5 8a4.5 4.5 0 0 1-9 0L6 3ZM12 15.5V21M8.5 21h7M6.5 7h11" />
    </Icon>
  );
}

/** Culture: a columned building. */
export function CultureIcon({ className }: IconProps) {
  return (
    <Icon className={className}>
      <path d="m3.5 9 8.5-5 8.5 5M5 9v9M9.5 9v9M14.5 9v9M19 9v9M3.5 21h17M4 18h16" />
    </Icon>
  );
}

/** Nature: a leaf. */
export function NatureIcon({ className }: IconProps) {
  return (
    <Icon className={className}>
      <path d="M5 19.5C5 10.5 10.5 4.5 19.5 4.5c0 9-6 15-14.5 15Z" />
      <path d="M5 19.5 13 11.5" />
    </Icon>
  );
}

/** Sight: an eye — something to look at. */
export function SightIcon({ className }: IconProps) {
  return (
    <Icon className={className}>
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
      <circle cx="12" cy="12" r="2.8" />
    </Icon>
  );
}

/** Shop: a bag. */
export function ShopIcon({ className }: IconProps) {
  return (
    <Icon className={className}>
      <path d="M5 8h14l-1 12.5H6L5 8ZM9 8V6.5a3 3 0 0 1 6 0V8" />
    </Icon>
  );
}

/** Opening hours: a clock. */
export function ClockIcon({ className }: IconProps) {
  return (
    <Icon className={className}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </Icon>
  );
}

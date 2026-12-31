export function dayIdea(route: unknown, lang?: string): { headline: string; journey: string | null } | null;
export function longWalk(route: unknown, lang?: string): { minutes: number; from: string; to: string } | null;
export function walkOverview(route: unknown, lang?: string, nearby?: boolean): {
  total: number; rows: { destination: string; minutes: number }[]; first: string | null;
} | null;

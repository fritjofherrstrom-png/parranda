export interface ReadableNames { sv?: string; en?: string }
export function needsReadableName(name: unknown): boolean;
export function normalizeReadableNames(value: unknown, name: unknown): ReadableNames | null;
export function osmReadableNames(tags: any): ReadableNames | null;
export function stopTitle(stop: any, lang?: string): { title: string; local: string | null };
export function stopTitleText(stop: any, lang?: string): string;

import { isPlaceSearchQueryEligible } from '../../../shared/place-search-query.mjs';

// A one-shot handoff between pages. Tokens are reverified by the server;
// storage is never authority for location, confidence or administrative bounds.
const KEY = 'parranda:place-choice';
export function storePlaceChoice({ place, selection, label } = {}) {
  if (!place || !selection) return;
  try { window.sessionStorage.setItem(KEY, JSON.stringify({ place, selection, label, at: Date.now() })); } catch (_) {}
}
export function consumePlaceChoice(place) {
  try {
    const raw = window.sessionStorage.getItem(KEY);
    window.sessionStorage.removeItem(KEY);
    const entry = raw ? JSON.parse(raw) : null;
    if (!entry || typeof entry.selection !== 'string' || entry.selection.length > 8192 || typeof entry.place !== 'string' || !Number.isFinite(entry.at) || Date.now() - entry.at > 24 * 60 * 60 * 1000) return {};
    if (entry.place.trim().toLowerCase() === String(place).trim().toLowerCase()) return { placeSelection: entry.selection, selectionLabel: typeof entry.label === 'string' ? entry.label : undefined };
    return { placeContextSelection: entry.selection };
  } catch (_) { return {}; }
}
/** A region and its city can share a name and country; settlements stay unmarked. */
export function placeKindLabel(kind, t) {
  return kind === 'country' ? t('Land', 'Country') : kind === 'island' ? t('Ö', 'Island')
    : kind === 'region' ? t('Region', 'Region') : kind === 'district' ? t('Stadsdel', 'District') : '';
}
/** A suggestion the page can offer: a name to show and a receipt to send back. */
export function isPlaceSuggestion(row) {
  const text = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
  return text(row?.title, Infinity) && typeof row?.context === 'string' && text(row?.query, 200) && text(row?.selection_id, 8192);
}
/**
 * Up to three near matches for a place that was looked up and not found. One
 * call, no retry; anything but a finished answer is an empty list, because the
 * page has already said what matters.
 */
export async function fetchNearMatches(query, { lang, signal, fetcher = fetch }) {
  if (!isPlaceSearchQueryEligible(query)) return [];
  try {
    const response = await fetcher(`/api/place-suggestions?lang=${lang}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal, body: JSON.stringify({ query }),
    });
    const data = response.ok ? await response.json() : null;
    const rows = data?.status === 'ready' && Array.isArray(data.choices) ? data.choices : [];
    return rows.filter(isPlaceSuggestion).slice(0, 3).map(row => ({ ...row, label: row.query }));
  } catch { return []; }
}

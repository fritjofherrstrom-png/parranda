export type SourceMentionKind = 'encyclopedia' | 'travel_guide' | 'local_authority' | 'local_editorial' | 'editorial' | 'event_calendar';
export interface SourceMention {
  producer_id: string;
  publisher_id: string;
  publisher: string;
  kind: SourceMentionKind;
  title: string;
  url: string;
  lang: string | null;
  license: string | null;
  attribution: string | null;
  published_on: string | null;
  updated_on: string | null;
  checked_on: string;
  independence: 'independent' | 'not_independent' | 'unknown';
  sponsorship: 'sponsored' | 'not_sponsored' | 'unknown';
  binding: { label: string; lat: number; lng: number; via: 'qid' | 'name' | 'source_identity' };
}
export const MAX_SOURCE_MENTIONS: number;
export const SOURCE_MENTION_KINDS: readonly SourceMentionKind[];
export const SOURCE_MENTION_BINDINGS: readonly SourceMention['binding']['via'][];
export function isPublicMentionUrl(value: unknown): boolean;
export function readSourceMentions(value: unknown, place: { label?: string; name?: string; lat: number; lng: number }): SourceMention[];

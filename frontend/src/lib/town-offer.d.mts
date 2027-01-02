/** "Strand, surf, nattliv" or "Goa Gajah, Ubud Palace"; empty when nothing is known. */
export function townOffer(town: { draws?: string[]; sights?: string[] } | undefined, t: (sv: string, en: string) => string): string;

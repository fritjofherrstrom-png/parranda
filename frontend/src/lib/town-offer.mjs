// What there is at a town, as one line under its name: first what the map has
// much of there, then the places with a name of their own.
const DRAWS = {
  ski: ['skidåkning', 'skiing'],
  beach: ['strand', 'beach'],
  surf: ['surf', 'surfing'],
  night: ['nattliv', 'nightlife'],
  dive: ['dykning', 'diving'],
  spring: ['varma källor', 'hot springs'],
  wine: ['vingårdar', 'wineries'],
};

/** "Strand, surf, nattliv" or "Goa Gajah, Ubud Palace"; empty when nothing is known. */
export function townOffer({ draws, sights } = {}, t) {
  const told = [
    ...(Array.isArray(draws) ? draws : []).flatMap((draw) => (Object.hasOwn(DRAWS, draw) ? [t(...DRAWS[draw])] : [])),
    ...(Array.isArray(sights) ? sights : []).filter((sight) => typeof sight === 'string' && sight),
  ].join(', ');
  return told && told[0].toUpperCase() + told.slice(1);
}

'use strict';

const { planningWindows } = require('../place-candidates/opening-hours');
const minute = clock => { const [hour, min] = clock.split(':').map(Number); return hour * 60 + min; };

// An ordering preference over already admitted, selected-day source facts.
// It proves neither arrival feasibility nor open-now status. A split window
// only yields an edge when ALL of its openings are on the same side.
function createSourceWindowOrderPolicy(stops) {
  const spans = new Map();
  for (const stop of stops) {
    // Partial evidence supplies no ordering edge (planningWindows).
    const windows = planningWindows(stop.selectedDayHours ?? stop.selected_day_hours);
    if (!windows) continue;
    spans.set(stop, { first: Math.min(...windows.map(w => minute(w.opens))),
      last: Math.max(...windows.map(w => minute(w.closes))) });
  }
  const edges = [];
  for (const [before, a] of spans) for (const [after, b] of spans) {
    if (before !== after && a.last <= b.first) edges.push([before, after]);
  }
  if (!edges.length) return null;
  return {
    score(candidate) {
      const positions = new Map(candidate.map((stop, index) => [stop, index]));
      return -edges.filter(([before, after]) => positions.get(before) > positions.get(after)).length;
    },
  };
}

module.exports = { createSourceWindowOrderPolicy };

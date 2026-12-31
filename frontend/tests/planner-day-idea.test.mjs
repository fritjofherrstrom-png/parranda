import test from 'node:test';
import assert from 'node:assert/strict';
import { mountPlanner } from './helpers/planner-harness.mjs';

const DATE = '2026-11-16';
const routes = h => h.fetchMock.calls.filter(call => call.url.includes('route-recommendations'));
const stops = [
  { id: 'art', label: 'Fixture Art Collection', type: 'museum', place_details: { kind: 'art_museum' }, lat: 48, lng: 8, covered_preferences: ['culture'] },
  { id: 'garden', label: 'Fixture Botanical Garden', type: 'garden', place_details: { kind: 'botanical_garden' }, lat: 48.001, lng: 8, covered_preferences: ['green'] },
  { id: 'cafe', label: 'Fixture Bakery', type: 'cafe', place_details: { kind: 'bakery' }, lat: 48.002, lng: 8, covered_preferences: ['fika'] },
];
function answer(mainStops = stops) {
  return { days: [{ date: DATE, experimental_agnostic_route_applied: true, primary_route: {
    id: '__agnostic_compose__', main_stops: mainStops, estimated_km: 1.2, map_path_points: [], legs: [],
  }, alternatives: [] }], agnostic_route_output_experiment: {
    promotion: { promote: true }, source_status: { anchor: { lat: 48, lng: 8 } },
  }, live_events: { coverage: 'covered', selected_date: DATE, pending: false, tonight: [], this_week: [],
    acquisition: { source_health: { status: 'healthy', result: 'empty' } } } };
}

for (const lang of ['sv', 'en']) test(`${lang} the day has a readable idea from the actual published places, not its requested picks`, async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-16T10:00:00Z') });
  const h = await mountPlanner({ url: `http://localhost/anywhere?place=Fixture%20Town&lang=${lang}`, props: { lang } });
  t.after(() => h.unmount());
  const request = routes(h)[0];
  await h.fetchMock.respond(request, answer());
  const idea = h.container.querySelector('[data-day-idea]');
  assert.ok(Boolean(idea), 'a completed day explains its character without opening every stop');
  assert.match(idea.textContent, lang === 'sv' ? /Konst, grönt och fika/ : /Art, green spaces and a café break/);
  assert.match(idea.textContent, /Fixture Art Collection/);
  assert.match(idea.textContent, /Fixture Bakery/);
  assert.doesNotMatch(idea.textContent, /hidden gem|gömda pärlor|open now|öppet nu|bästa|best/i);
  assert.deepEqual([...h.container.querySelectorAll('button[aria-controls]')]
    .filter(button => stops.some(stop => button.textContent.includes(stop.label)))
    .map(button => stops.find(stop => button.textContent.includes(stop.label)).id), ['art', 'garden', 'cafe'],
    'the introduction does not reorder or replace the published stops');
  await h.clock.advance(500);
  assert.equal(routes(h).length, 1, 'explaining the existing day must not acquire or recompose');
});

for (const lang of ['sv', 'en']) test(`${lang} highlights a long walk between published stops without changing the route`, async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-16T10:00:00Z') });
  const h = await mountPlanner({ url: `http://localhost/anywhere?place=Fixture%20Town&prefs=culture&lang=${lang}`, props: { lang } });
  t.after(() => h.unmount());
  await h.clock.advance(500);
  const result = answer();
  result.days[0].primary_route.legs = [
    { from_label: 'Private start', to_label: stops[0].label, estimated_walk_minutes: 65 },
    { from_label: stops[0].label, to_label: stops[1].label, estimated_walk_minutes: 30 },
    { from_label: stops[1].label, to_label: stops[2].label, estimated_walk_minutes: 45 },
  ];
  await h.fetchMock.respond(routes(h)[0], result);
  const intro = h.container.querySelector('[data-day-walk]');
  assert.ok(intro);
  assert.match(intro.textContent, lang === 'sv' ? /45 min till fots från Fixture Botanical Garden till Fixture Bakery/ : /45 min on foot from Fixture Botanical Garden to Fixture Bakery/);
  assert.doesNotMatch(h.container.querySelector('[data-day-facts]').textContent, /Lagom tempo|Balanced pace/);
  assert.equal(routes(h).length, 1);
});

test('the walk names the cinema and ignores short, unknown and unrelated legs', async () => {
  const { longWalk } = await import('../src/lib/day-idea.mjs');
  const film = { label: 'Film title', chosen_event: { venue: 'Cinema' } };
  const walk = minutes => longWalk({ main_stops: [film, stops[0]], legs: [
    { from_label: 'Unrelated', to_label: stops[0].label, estimated_walk_minutes: 80 },
    { from_label: film.label, to_label: stops[0].label, estimated_walk_minutes: minutes },
  ] });
  assert.equal(walk(29), null);
  assert.equal(walk(null), null);
  assert.deepEqual(walk(30), { minutes: 30, from: 'Cinema', to: stops[0].label });
});

function withWalk(loop) {
  const body = answer();
  const route = body.days[0].primary_route;
  const points = stops.map((s, i) => ({ role: i ? 'stop' : 'first-stop', label: s.label }));
  if (loop) {
    points.unshift({ role: 'start', label: 'Private point' });
    points.push({ role: 'end', label: 'Private point' });
  }
  route.map_route_points = points;
  route.legs = points.slice(1).map((p, i) => ({
    from_label: points[i].label, to_label: p.label, estimated_walk_minutes: (loop ? [17, 16, 23, 2] : [16, 23])[i],
  }));
  return body;
}

for (const lang of ['sv', 'en']) test(lang + ' shows the complete walk when a full visit schedule is unknown', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-16T10:00:00Z') });
  const h = await mountPlanner({ url: 'http://localhost/anywhere?place=Town&lang=' + lang, props: { lang } });
  t.after(() => h.unmount());
  await h.fetchMock.respond(routes(h)[0], withWalk(true));
  const panel = h.container.querySelector('[data-day-facts] [data-walk-overview]');
  assert.ok(panel);
  assert.match(panel.querySelector('summary').textContent, lang === 'sv' ? /58 min till fots/ : /58 min on foot/);
  assert.doesNotMatch(panel.textContent, /Private point/);
  await h.act(() => panel.querySelector('summary').click());
  assert.equal(panel.open, true);
  assert.deepEqual([...panel.querySelectorAll('dd')].map(e => e.textContent), ['17 min','16 min','23 min','2 min']);
  assert.match(panel.textContent, /Fixture Botanical Garden/);
  assert.equal(routes(h).length, 1);
});

test('only sum a complete, ordered series of published walks', async () => {
  const { walkOverview } = await import('../src/lib/day-idea.mjs');
  const standard = () => withWalk(false).days[0].primary_route;
  assert.equal(walkOverview(standard()).total, 39);
  assert.equal(walkOverview(standard()).first, stops[0].label);
  assert.equal(walkOverview(withWalk(true).days[0].primary_route).first, null);
  assert.equal(walkOverview(withWalk(true).days[0].primary_route, 'sv', true).rows.at(-1).destination, 'Från sista stoppet');
  assert.equal(walkOverview(standard(), 'sv', true), null, 'nearby day must include approach and return');
  const eventRoute = withWalk(true).days[0].primary_route;
  const event = { id: 'performance', label: 'Concert title', chosen_event: { venue: 'Concert hall' }, is_live_event: true };
  eventRoute.main_stops = [...stops, event];
  eventRoute.map_route_points[eventRoute.map_route_points.length - 1] = { role: 'evening_event', label: event.label };
  eventRoute.legs[eventRoute.legs.length - 1].to_label = event.label;
  assert.equal(walkOverview(eventRoute, 'en', true).total, 58);
  assert.equal(walkOverview(eventRoute, 'en', true).rows.at(-1).destination, 'Concert hall');
  eventRoute.main_stops = [...stops, { ...event, is_live_event: false }];
  assert.equal(walkOverview(eventRoute, 'en', true), null);
  for (const change of [
    r => r.legs.pop(), r => r.legs.reverse(), r => r.legs[0].estimated_walk_minutes = null,
    r => r.legs[1].estimated_walk_minutes = -1, r => r.map_route_points[1].label = 'Changed',
    r => r.main_stops = [...stops].reverse(), r => r.map_route_points.splice(1,1),
    r => r.legs[1].estimated_walk_minutes = 2.5, r => r.legs[0].to_label = 'Unknown',
  ]) {
    const route = standard();
    change(route);
    assert.equal(walkOverview(route), null);
  }
});

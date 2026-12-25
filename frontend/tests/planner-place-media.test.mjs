import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import catalog from '../../server/cities/barcelona/catalog.js';
import { mountPlanner } from './helpers/planner-harness.mjs';
import {
  dayHasPhotos, dayHasPlaceMedia, dayMediaCredits, mediaSrc, mediaSrcSet, normalizeStopAbout, normalizeStopMedia,
  normalizeStopSubtitle, photoCredit, excerptCredit, pinPhotoSrc,
} from '../src/lib/place-media.mjs';

// Stops exactly as server/place-media/hydrate.js produces them from real
// Wikidata/Commons/Wikipedia answers (see the fixture's _source).
const HYDRATED = JSON.parse(readFileSync(new URL('./fixtures/place-media/hydrated-stops.json', import.meta.url), 'utf8'));
const ILLUSTRATIONS = JSON.parse(readFileSync(new URL('./fixtures/place-media/illustration-stops.json', import.meta.url), 'utf8')).stops;
const clone = value => JSON.parse(JSON.stringify(value));
const DATE = '2026-11-17';
const ID = HYDRATED.medelhavsmuseet_sv.media.media_id;
const note = catalog.provenanceById['museu-picasso'].visit_content;
const routes = h => h.fetchMock.calls.filter(call => call.url.includes('route-recommendations'));
const GARDEN = { id: 'garden', label: 'Fixture Garden', type: 'garden', lat: 59.3305, lng: 18.0685, covered_preferences: ['green'] };
const CAFE = { id: 'cafe', label: 'Fixture Café', type: 'cafe', lat: 59.331, lng: 18.069, covered_preferences: ['food'] };
const museum = lang => ({ ...clone(HYDRATED[`medelhavsmuseet_${lang}`]), covered_preferences: ['culture'] });

function answer(stops) {
  const [first] = stops;
  return { days: [{ date: DATE, experimental_agnostic_route_applied: true, primary_route: {
    id: '__agnostic_compose__', estimated_km: 1.2, map_path_points: [], legs: [], main_stops: stops,
  }, alternatives: [] }], agnostic_route_output_experiment: { promotion: { promote: true },
    source_status: { anchor: { lat: first.lat, lng: first.lng } } },
    live_events: { selected_date: DATE, coverage: 'covered', pending: false, tonight: [], this_week: [],
      acquisition: { source_health: { status: 'healthy', result: 'empty' } } } };
}

async function mounted(t, lang, stops) {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(DATE + 'T10:00:00Z') });
  const h = await mountPlanner({ url: `http://localhost/anywhere?place=Fixture%20Town&lang=${lang}`, props: { lang } });
  t.after(() => h.unmount());
  await h.fetchMock.respond(routes(h)[0], answer(stops));
  return h;
}
const rows = h => [...h.container.querySelectorAll('ol button[aria-controls]')];
const row = (h, name) => rows(h).find(b => b.textContent.includes(name));
async function open(h, name) {
  const target = row(h, name);
  assert.ok(target, `row ${name} exists`);
  await h.act(() => target.dispatchEvent(new h.window.MouseEvent('click', { bubbles: true })));
  return h.container.querySelector('#' + target.getAttribute('aria-controls'));
}
const click = (h, el) => h.act(() => el.dispatchEvent(new h.window.MouseEvent('click', { bubbles: true })));

/** Every URL any element would load as an image, style or media. */
function imageRequests(root) {
  const urls = [];
  for (const el of root.querySelectorAll('img, source, video, audio, picture, image, input[type=image], link')) {
    for (const attr of ['src', 'href', 'poster', 'xlink:href']) if (el.getAttribute(attr)) urls.push(el.getAttribute(attr));
    for (const part of (el.getAttribute('srcset') || '').split(',')) if (part.trim()) urls.push(part.trim().split(/\s+/)[0]);
  }
  for (const el of root.querySelectorAll('[style]')) for (const m of el.getAttribute('style').matchAll(/url\(\s*['"]?([^'")]+)/g)) urls.push(m[1]);
  return urls;
}

for (const lang of ['sv', 'en']) {
  test(`${lang}: a stop with a photo shows it small at the row's end, with one line on what the place is; the open stop shows figure, kicker, excerpt and credits before its facts`, async t => {
    const h = await mounted(t, lang, [museum(lang), GARDEN]);
    // Rows: one straight column of words, the photo at the end; a stop without one has no slot.
    const museumRow = row(h, 'Medelhavsmuseet');
    const gardenRow = row(h, 'Fixture Garden');
    const tile = museumRow.querySelector('[data-stop-photo="tile"] img');
    assert.ok(tile, 'the photo stop shows its photo');
    assert.equal(tile.getAttribute('src'), `/media/c/${ID}/250`, 'a small photo asks for a small file');
    assert.equal(tile.getAttribute('alt'), '', 'the row photo is decorative');
    assert.match(tile.parentElement.className, /(?:^| )h-18 w-18 /, 'a small fixed square in the list: no layout shift, and the day stays a list');
    assert.match(tile.parentElement.className, /bg-parranda-fill/, 'placeholder until the image arrives');
    assert.match(tile.className, /motion-safe:transition/, 'the fade is off under reduced motion');
    const teaser = museumRow.querySelector('[data-stop-teaser]');
    const said = teaser.textContent.replace(/…$/, '');
    assert.ok([museum(lang).about.text, museum(lang).subtitle.text].some(text => text.toLowerCase().includes(said.toLowerCase())), 'the source\'s own words, in the reader\'s language');
    assert.doesNotMatch(teaser.textContent, /^Medelhavsmuseet/, 'the row has just said the name');
    assert.equal(teaser.getAttribute('lang'), lang);
    assert.match(teaser.className, /line-clamp-2/);
    assert.equal(gardenRow.querySelector('[data-stop-photo], [data-stop-teaser], img'), null, 'nothing stands in for a missing photo');
    for (const r of [museumRow, gardenRow]) {
      assert.match(r.firstElementChild.className, /rounded-full/, 'the station still leads the row');
    }
    assert.equal(museumRow.lastElementChild, tile.parentElement, 'the photo ends the row, level with the name');
    for (const r of [museumRow, gardenRow]) assert.equal(r.querySelectorAll('svg.transition-\\[rotate\\,color\\]').length, 1, 'every row says it opens, in the same way');

    const panel = await open(h, 'Medelhavsmuseet');
    const figure = panel.querySelector('figure[data-stop-photo="figure"]');
    assert.ok(figure);
    assert.equal(row(h, 'Medelhavsmuseet').querySelector('[data-stop-photo], [data-stop-teaser]'), null, 'the photo and the line move into the panel');
    assert.equal(panel.firstElementChild, figure, 'the photo opens the panel');
    const img = figure.querySelector('img');
    assert.equal(img.getAttribute('alt'), lang === 'sv' ? 'Bild av Medelhavsmuseet' : 'Image of Medelhavsmuseet');
    assert.equal(img.getAttribute('src'), `/media/c/${ID}/500`);
    assert.equal(img.getAttribute('srcset'), `/media/c/${ID}/500 500w, /media/c/${ID}/960 960w`);
    assert.match(img.parentElement.className, /aspect-\[3\/2\]/, 'a fixed 3:2 box');
    const credit = figure.querySelector('figcaption');
    assert.equal(credit.querySelector('[data-photo-credit]').textContent,
      `${lang === 'sv' ? 'Bild' : 'Image'}: Holger Ellgaard · CC BY-SA 3.0 · Wikimedia Commons`);
    const links = [...credit.querySelectorAll('a')];
    assert.deepEqual(links.map(a => a.getAttribute('href')), [
      'https://commons.wikimedia.org/wiki/File:Medelhavsmuseet_2007.jpg',
      'https://creativecommons.org/licenses/by-sa/3.0/',
      'https://commons.wikimedia.org/wiki/File:Medelhavsmuseet_2007.jpg',
    ]);
    for (const a of links) assert.equal(a.getAttribute('rel'), 'noopener noreferrer');
    assert.match(credit.querySelector('[data-photo-credit]').className, /truncate/, 'one line with an ellipsis');
    const expand = credit.querySelector('button[aria-expanded="false"]');
    await click(h, expand);
    assert.match(credit.textContent, lang === 'sv' ? / · beskuren$/ : / · cropped$/, 'a tap expands and says the photo is cropped');

    const about = panel.querySelector('[data-stop-about]');
    assert.equal(about.previousElementSibling, figure, 'kicker and excerpt follow the photo');
    const kicker = about.firstElementChild;
    assert.equal(kicker.textContent, lang === 'sv' ? 'museum i Stockholm' : 'museum in Stockholm, Sweden');
    assert.equal(kicker.getAttribute('lang'), lang);
    const quote = about.querySelector('blockquote[data-stop-excerpt]');
    assert.equal(quote.getAttribute('lang'), lang);
    assert.equal(quote.textContent, museum(lang).about.text, 'the excerpt is verbatim');
    assert.match(quote.className, /border-l-2 border-parranda-line-firm/, 'a quiet rule: ember is the route');
    assert.match(quote.querySelector('p').className, /line-clamp-4/);
    const excerptCredit = quote.parentElement.querySelector(':scope > p');
    assert.match(excerptCredit.textContent, lang === 'sv'
      ? /^Utdrag ur Wikipedia \(svenska\) · CC BY-SA 4\.0/ : /^Excerpt from Wikipedia \(English\) · CC BY-SA 4\.0/);
    assert.deepEqual([...excerptCredit.querySelectorAll('a')].map(a => a.getAttribute('href')),
      [museum(lang).about.article_url, 'https://creativecommons.org/licenses/by-sa/4.0/']);
    const more = [...excerptCredit.querySelectorAll('button')].find(b => b.textContent === (lang === 'sv' ? 'Mer' : 'More'));
    assert.ok(more, 'a long excerpt offers "Mer"');
    await click(h, more);
    assert.doesNotMatch(quote.querySelector('p').className, /line-clamp-4/);
    // The existing facts come after the sourced words.
    const facts = [...panel.children].find(el => /Öppettider saknas|Opening hours unavailable/.test(el.textContent));
    assert.ok(facts && (about.compareDocumentPosition(facts) & h.window.Node.DOCUMENT_POSITION_FOLLOWING));

    // About this day and map: every photo and excerpt with full credit, plus Wikidata.
    const credits = h.container.querySelector('[data-day-credits]');
    assert.ok(credits);
    assert.equal(credits.closest('details')?.querySelector('summary')?.textContent,
      lang === 'sv' ? 'Om dagen och kartan' : 'About this day and map');
    assert.match(credits.textContent, lang === 'sv' ? /Bilder och texter/ : /Images and text/);
    assert.match(credits.textContent, lang === 'sv'
      ? /Medelhavsmuseet.*Bild: Holger Ellgaard · CC BY-SA 3\.0 · Wikimedia Commons · beskuren/
      : /Medelhavsmuseet.*Image: Holger Ellgaard · CC BY-SA 3\.0 · Wikimedia Commons · cropped/);
    assert.match(credits.textContent, lang === 'sv'
      ? /Utdrag ur Wikipedia \(svenska\): Medelhavsmuseet · CC BY-SA 4\.0/
      : /Excerpt from Wikipedia \(English\): Medelhavsmuseet · CC BY-SA 4\.0/);
    assert.match(credits.textContent, lang === 'sv' ? /Platsdata från Wikidata \(CC0\)/ : /Place data from Wikidata \(CC0\)/);
    assert.doesNotMatch(credits.textContent, /Fixture Garden/, 'stops without media are not credited');

    for (const url of imageRequests(h.container)) assert.match(url, /^\/media\/c\/[0-9a-f]{40}\/(250|500|960)$/, `same-origin image: ${url}`);
    assert.equal(routes(h).length, 1, 'reading media never recomposes');
  });
}

test('a day without photos renders no tile, no figure and no credits', async t => {
  const plain = museum('en');
  for (const key of ['wikidata_id', 'media', 'subtitle', 'about']) delete plain[key];
  const h = await mounted(t, 'en', [plain, GARDEN]);
  assert.equal(h.container.querySelector('[data-stop-photo]'), null);
  assert.equal(h.container.querySelector('[data-day-credits]'), null);
  const panel = await open(h, 'Medelhavsmuseet');
  assert.equal(panel.querySelector('figure, [data-stop-about]'), null);
  assert.equal(h.container.querySelectorAll('img').length, 0);
  assert.doesNotMatch(h.text(), /Wikimedia|Wikipedia|Wikidata/);
});

test('a day with an excerpt but no photo keeps rows as they were and still credits the excerpt', async t => {
  const textOnly = museum('en');
  delete textOnly.media;
  const h = await mounted(t, 'en', [textOnly, GARDEN]);
  assert.equal(h.container.querySelector('[data-stop-photo]'), null, 'tiles only on a day with ≥1 photo');
  const panel = await open(h, 'Medelhavsmuseet');
  assert.equal(panel.querySelector('figure'), null);
  assert.ok(panel.querySelector('blockquote[data-stop-excerpt]'));
  const credits = h.container.querySelector('[data-day-credits]');
  assert.match(credits.textContent, /Excerpt from Wikipedia \(English\): Medelhavsmuseet/);
  assert.doesNotMatch(credits.textContent, /Wikimedia Commons/);
});

test('sv: an English excerpt waits behind "Visa beskrivningen på engelska" and is never translated', async t => {
  // Röhsska as the server sends it to a Swedish reader whose record only has an English excerpt.
  const stop = { ...clone(HYDRATED.rohsska_sv), about: clone(HYDRATED.rohsska_en.about), covered_preferences: ['culture'] };
  const h = await mounted(t, 'sv', [stop, CAFE]);
  const panel = await open(h, 'Röhsska museet');
  assert.equal(panel.querySelector('blockquote'), null, 'the other-language excerpt is not shown up front');
  assert.doesNotMatch(panel.textContent, /design, fashion and applied arts/);
  const reveal = [...panel.querySelectorAll('button')].find(b => b.textContent === 'Visa beskrivningen på engelska');
  assert.ok(reveal);
  assert.equal(reveal.getAttribute('aria-expanded'), 'false');
  await click(h, reveal);
  const quote = panel.querySelector('blockquote[data-stop-excerpt]');
  assert.equal(quote.getAttribute('lang'), 'en');
  assert.equal(quote.textContent, HYDRATED.rohsska_en.about.text);
  assert.match(quote.parentElement.textContent, /Utdrag ur Wikipedia \(engelska\) · CC BY-SA 4\.0/);
  // The photo file name is percent-encoded and stays a Commons file page.
  assert.equal(panel.querySelector('figcaption a').getAttribute('href'), 'https://commons.wikimedia.org/wiki/File:R%C3%B6hsska_museet.jpg');
});

test('a curated visit note wins over the Wikipedia excerpt', async t => {
  const stop = { ...museum('en'), visit_content: note };
  const h = await mounted(t, 'en', [stop, GARDEN]);
  const panel = await open(h, 'Medelhavsmuseet');
  assert.ok(panel.querySelector('figure'), 'the photo still shows');
  assert.match(panel.querySelector('[data-stop-about]').textContent, /museum in Stockholm, Sweden/, 'the kicker still shows');
  assert.equal(panel.querySelector('blockquote'), null);
  assert.doesNotMatch(panel.textContent, /ancient objects from the Mediterranean/);
  assert.match(panel.querySelector('details').textContent, /Picasso’s early work/, 'the curated note is the text');
  assert.doesNotMatch(h.container.querySelector('[data-day-credits]').textContent, /Wikipedia/);
});

test('forged media on a stop renders nothing: no tile, no credit, no foreign link', async t => {
  const forged = museum('en');
  forged.media = { ...forged.media, file_page_url: 'javascript:alert(1)' };
  forged.about = { ...forged.about, article_url: 'https://evil.example/w/index.php?oldid=1' };
  forged.subtitle = { ...forged.subtitle, subject_qid: 'Q1' };
  const h = await mounted(t, 'en', [forged, GARDEN]);
  assert.equal(h.container.querySelector('[data-stop-photo], [data-day-credits]'), null);
  const panel = await open(h, 'Medelhavsmuseet');
  assert.equal(panel.querySelector('figure, blockquote, [data-stop-about]'), null);
  assert.equal(h.container.querySelectorAll('img').length, 0);
  for (const a of h.container.querySelectorAll('a[href]')) assert.doesNotMatch(a.getAttribute('href'), /^javascript:|evil\.example/i);
});

test('a shared day shows the same photos and credits', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(DATE + 'T10:00:00Z') });
  const REF = 'c'.repeat(48);
  const h = await mountPlanner({ url: `http://localhost/anywhere?snapshot=${REF}&lang=en` });
  t.after(() => h.unmount());
  const intake = { mode: 'place', status: 'resolved', resolved: { label: 'Testville', lat: 59.33, lng: 18.07, place_ref: 'r123', confidence: 'high' } };
  const result = { days: [{ date: DATE, experimental_agnostic_route_applied: true, primary_route: {
    id: '__agnostic_compose__', main_stops: [museum('en'), GARDEN], estimated_km: 1, legs: [], confidence: 'low' } }],
  agnostic_route_output_experiment: { synthesized_via: 'agnostic_compose_engine', route_mutation: true, eligibility: { eligible: true },
    intake, promotion: { promote: true },
    pinned_candidates: { requested_count: 0, honored_count: 0, unhonored_count: 0, unhonored: [] } } };
  await h.fetchMock.respond(h.fetchMock.calls[0], {
    version: 1, ref: REF, created_at: DATE + 'T09:00:00Z', expires_at: '2026-11-18T10:00:00Z', language: 'en',
    intent: { dateIso: DATE, place: 'Testville', placeLabel: 'Testville', placeRef: 'r123', mode: 'typed',
      selected: ['culture', 'green'], walkKey: 'balanced', excludedCandidateIds: [], pinnedCandidateIds: [], liveEventChoices: [] },
    result,
  });
  assert.equal(row(h, 'Medelhavsmuseet').querySelector('[data-stop-photo="tile"] img')?.getAttribute('src'), `/media/c/${ID}/250`);
  assert.equal(row(h, 'Fixture Garden').querySelector('[data-stop-photo]'), null);
  assert.match(h.container.querySelector('[data-day-credits]')?.textContent || '', /Image: Holger Ellgaard · CC BY-SA 3\.0 · Wikimedia Commons/);
  for (const url of imageRequests(h.container)) assert.match(url, /^\/media\/c\//);
});

// The media wire kind stays unchanged; valid illustrated place depictions must
// not be asserted to be photographs in visible copy or accessible names.
for (const lang of ['sv', 'en']) {
  for (const illustration of ILLUSTRATIONS) {
    test(`${lang}: ${illustration.wikidata_id} illustration has neutral image wording and unchanged credit`, async t => {
      const stop = clone(illustration);
      const h = await mounted(t, lang, [stop, GARDEN]);
      const panel = await open(h, stop.label);
      const figure = panel.querySelector('figure[data-stop-photo="figure"]');
      assert.ok(figure, 'the accepted place illustration remains available');
      const image = figure.querySelector('img');
      assert.equal(image.getAttribute('src'), `/media/c/${stop.media.media_id}/500`);
      assert.equal(image.getAttribute('alt'), `${lang === 'sv' ? 'Bild av' : 'Image of'} ${stop.label}`);
      const credit = figure.querySelector('figcaption');
      const label = lang === 'sv' ? 'Bild' : 'Image';
      assert.ok(credit.textContent.startsWith(label + ':'));
      assert.equal(credit.querySelector('button').getAttribute('aria-label'),
        lang === 'sv' ? 'Visa hela bildkrediten' : 'Show the full image credit');
      const links = [...credit.querySelectorAll('a')].map(a => a.getAttribute('href'));
      assert.deepEqual(links, stop.media.author
        ? [stop.media.file_page_url, stop.media.file_page_url] : [stop.media.file_page_url]);
      assert.match(credit.textContent, lang === 'sv' ? /Allmän egendom/ : /Public domain/);
      if (stop.media.author) assert.ok(credit.textContent.includes(stop.media.author));
      const credits = h.container.querySelector('[data-day-credits]');
      assert.match(credits.textContent, lang === 'sv' ? /Bilder och texter/ : /Images and text/);
      assert.doesNotMatch(credit.textContent + credits.textContent, /Foto|Photo|Photographer|Fotograf/);
      assert.equal(routes(h).length, 1, 'reading and crediting the image never recomposes');
      assert.deepEqual(normalizeStopMedia(stop), stop.media, 'no licence, identity or wire-schema relaxation');
    });
  }
}

// ---------- normalizers ----------

test('normalizers accept exactly what the server hydrates', () => {
  for (const key of ['medelhavsmuseet_sv', 'medelhavsmuseet_en', 'rohsska_sv', 'rohsska_en']) {
    const stop = HYDRATED[key];
    assert.deepEqual(normalizeStopMedia(stop), stop.media, key);
    assert.deepEqual(normalizeStopSubtitle(stop), stop.subtitle, key);
    assert.deepEqual(normalizeStopAbout(stop), stop.about, key);
  }
  assert.equal(dayHasPhotos([GARDEN, HYDRATED.medelhavsmuseet_sv]), true);
  assert.equal(dayHasPhotos([GARDEN, CAFE]), false);
  assert.equal(dayHasPhotos(null), false);
  assert.equal(dayHasPlaceMedia([GARDEN]), false);
  assert.deepEqual(dayMediaCredits([GARDEN, HYDRATED.medelhavsmuseet_sv]).map(r => r.name), ['Medelhavsmuseet']);
});

test('normalizers refuse forged or odd objects whole', () => {
  const base = HYDRATED.medelhavsmuseet_en;
  const withMedia = patch => ({ ...base, media: { ...base.media, ...patch } });
  const withAbout = patch => ({ ...base, about: { ...base.about, ...patch } });
  const media = [
    withMedia({ file_page_url: 'javascript:alert(1)' }),
    withMedia({ file_page_url: 'https://evil.example/wiki/File:X.jpg' }),
    withMedia({ file_page_url: 'https://commons.wikimedia.org/wiki/File:X.jpg?x=1' }),
    withMedia({ media_id: 'abc' }),
    withMedia({ media_id: '../../etc/passwd' }),
    withMedia({ media_id: ID.toUpperCase() }),
    withMedia({ subject_qid: 'Q42' }),
    withMedia({ license: 'GFDL' }),
    withMedia({ license: 'CC-BY-SA-4.0' }),
    withMedia({ license_url: 'https://creativecommons.org/licenses/by/3.0/' }),
    withMedia({ license_url: 'javascript:alert(1)' }),
    withMedia({ author: null }),
    withMedia({ author: 'https://example.com/me' }),
    withMedia({ author: 'Bad\u0007author' }),
    withMedia({ width: 640 }),
    withMedia({ width: '1780' }),
    withMedia({ modified: undefined }),
    withMedia({ kind: 'video' }),
    withMedia({ version: 2 }),
    withMedia({ via: 'p154' }),
    // Review 2026-11-25: placeholders, a bare footnote link and the Wikipedia page image are no photo.
    withMedia({ author: 'Unknown author' }),
    withMedia({ author: 'Okänd Okänd' }),
    withMedia({ author: '[1]' }),
    withMedia({ author: 'A' }),
    withMedia({ via: 'page_image' }),
    withMedia({ checked_on: '2026-02-30' }),
    { ...base, media: [base.media] },
    { ...base, wikidata_id: 'not-a-qid' },
    { ...base, wikidata_id: undefined },
    { ...base, is_live_event: true },
  ];
  for (const stop of media) assert.equal(normalizeStopMedia(stop), null, JSON.stringify(stop.media).slice(0, 120));
  const about = [
    withAbout({ article_url: 'javascript:alert(1)' }),
    withAbout({ article_url: 'https://sv.wikipedia.org/w/index.php?oldid=1' }),
    withAbout({ article_url: 'https://en.wikipedia.org/wiki/Medelhavsmuseet' }),
    withAbout({ text: 'Short.' }),
    withAbout({ text: 'Read all about it at https://example.com before you go there today.' }),
    withAbout({ text: base.about.text.replace(/\.$/, '') }),
    withAbout({ license: 'CC-BY-SA-3.0' }),
    withAbout({ lang: 'fr' }),
    withAbout({ article_title: 'A [[link]]' }),
    withAbout({ subject_qid: 'Q42' }),
    // A svwiki hatnote and a maintenance marker are never the place's text.
    withAbout({ text: 'För slottet i Helsingborg, se Rosendals slott, Helsingborg.' }),
    withAbout({ text: 'Ej att förväxla med Näs slott, borgruinen på Visingsö i Jönköpings kommun.' }),
    withAbout({ text: 'Parken är en cirka 6 000 kvadratmeter[källa behövs] stor del av Kungsparken.' }),
    { ...base, visit_content: note },
  ];
  for (const stop of about) assert.equal(normalizeStopAbout(stop), null, JSON.stringify(stop.about).slice(0, 120));
  assert.equal(normalizeStopSubtitle({ ...base, subtitle: { ...base.subtitle, source: 'wikipedia' } }), null);
  assert.equal(normalizeStopSubtitle({ ...base, subtitle: { ...base.subtitle, text: 'see www.example.com' } }), null);
  assert.equal(normalizeStopSubtitle({ ...base, subtitle: { ...base.subtitle, text: 'x'.repeat(81) } }), null);
});

test('image URLs are same-origin and only at served widths', () => {
  const media = normalizeStopMedia(HYDRATED.medelhavsmuseet_en);
  assert.equal(mediaSrc(media, 250), `/media/c/${ID}/250`);
  assert.equal(mediaSrc(media, 300), null);
  assert.equal(mediaSrc({ media_id: 'https://upload.wikimedia.org/x' }, 250), null);
  assert.equal(mediaSrc(null, 250), null);
  assert.equal(mediaSrcSet(media), `/media/c/${ID}/500 500w, /media/c/${ID}/960 960w`);
});

test('a map pin shows the row tile\'s own image, and nothing for a stop without a vetted photo', () => {
  assert.equal(pinPhotoSrc(HYDRATED.medelhavsmuseet_sv), `/media/c/${ID}/250`);
  assert.equal(pinPhotoSrc(HYDRATED.rohsska_en), `/media/c/${HYDRATED.rohsska_en.media.media_id}/250`);
  assert.equal(pinPhotoSrc(GARDEN), null);
  assert.equal(pinPhotoSrc(null), null);
  // A live event never carries media, even with a well-formed object on it.
  assert.equal(pinPhotoSrc({ ...museum('sv'), is_live_event: true }), null);
  // A photo for another place, or a foreign URL in place of an id, is refused whole.
  const other = museum('sv');
  other.media.subject_qid = 'Q42';
  assert.equal(pinPhotoSrc(other), null);
  const foreign = museum('sv');
  foreign.media.media_id = 'https://upload.wikimedia.org/x.jpg';
  assert.equal(pinPhotoSrc(foreign), null);
});

test('credit strings: public domain needs no author and has no licence link; ports keep their own URL', () => {
  const base = HYDRATED.medelhavsmuseet_sv;
  const pd = normalizeStopMedia({ ...base, media: { ...base.media, author: null, license: 'PD', license_url: null } });
  assert.ok(pd);
  assert.deepEqual(photoCredit(pd, 'sv'), { lead: 'Bild', author: null, authorHref: pd.file_page_url, license: 'Allmän egendom',
    licenseHref: null, source: 'Wikimedia Commons', sourceHref: pd.file_page_url, modified: 'beskuren' });
  assert.equal(photoCredit(pd, 'en').license, 'Public domain');
  const ported = normalizeStopMedia({ ...base, media: { ...base.media, license_url: 'https://creativecommons.org/licenses/by-sa/3.0/de/' } });
  assert.equal(photoCredit(ported, 'en').licenseHref, 'https://creativecommons.org/licenses/by-sa/3.0/de/');
  const about = normalizeStopAbout(HYDRATED.medelhavsmuseet_en);
  assert.deepEqual(excerptCredit(about, 'sv'), { lead: 'Utdrag ur', source: 'Wikipedia (engelska)', sourceHref: about.article_url,
    license: 'CC BY-SA 4.0', licenseHref: 'https://creativecommons.org/licenses/by-sa/4.0/' });
});

test('an image that fails keeps its box: the row photo turns to the glyph, the open stop keeps a 3:2 frame without a credit, and both retry once', async t => {
  const h = await mounted(t, 'en', [museum('en'), GARDEN]);
  const museumRow = row(h, 'Medelhavsmuseet');
  const tileImg = museumRow.querySelector('[data-stop-photo="tile"] img');
  assert.ok(tileImg);
  await h.act(() => tileImg.dispatchEvent(new h.window.Event('error')));
  assert.ok(museumRow.querySelector('[data-stop-photo="tile-fallback"]'), 'a failed photo is a quiet glyph in the same box');
  assert.equal(museumRow.querySelector('img'), null);

  const panel = await open(h, 'Medelhavsmuseet');
  const figureImg = panel.querySelector('figure[data-stop-photo="figure"] img');
  assert.ok(figureImg, 'the figure is there before the error');
  const boxClass = figureImg.parentElement.className;
  const firstAfter = panel.querySelector('[data-stop-photo="figure"]').nextElementSibling;
  await h.act(() => figureImg.dispatchEvent(new h.window.Event('error')));
  const fallback = panel.querySelector('[data-stop-photo="figure-fallback"]');
  assert.ok(fallback, 'the frame stays after the error');
  assert.match(fallback.firstElementChild.className, /aspect-\[3\/2\]/, 'same 3:2 box, so the panel does not jump');
  assert.match(boxClass, /aspect-\[3\/2\]/);
  assert.equal(fallback.getAttribute('aria-hidden'), 'true');
  assert.equal(fallback.querySelector('img'), null);
  assert.equal(panel.querySelector('[data-photo-credit]'), null, 'no credit for a photo that is not shown');
  assert.equal(fallback.nextElementSibling, firstAfter, 'the content under it keeps its place');

});

test('a failed row photo is asked for once more after the upstream throttle window, then stays a glyph', async t => {
  const h = await mounted(t, 'en', [museum('en'), GARDEN]);
  const museumRow = () => row(h, 'Medelhavsmuseet');
  const fail = () => h.act(() => museumRow().querySelector('[data-stop-photo="tile"] img').dispatchEvent(new h.window.Event('error')));
  await fail();
  assert.ok(museumRow().querySelector('[data-stop-photo="tile-fallback"]'));
  await h.clock.advance(11_000);
  assert.ok(museumRow().querySelector('[data-stop-photo="tile-fallback"]'), 'not before the window has passed');
  await h.clock.advance(1_000);
  const retried = museumRow().querySelector('[data-stop-photo="tile"] img');
  assert.ok(retried, 'one more try');
  assert.equal(retried.getAttribute("src"), `/media/c/${ID}/250`, 'the same same-origin URL');
  await fail();
  await h.clock.advance(60_000);
  assert.ok(museumRow().querySelector('[data-stop-photo="tile-fallback"]'), 'only once: then the glyph stays');
});

test('another language is never shown in the row, and how widely a sight is known waits in the open stop', async t => {
  const h = await mounted(t, 'sv', [{ ...museum('en'), subtitle: undefined, significance: { languages: 31, source: 'wikipedia' } }, GARDEN]);
  assert.equal(row(h, 'Medelhavsmuseet').querySelector('[data-stop-teaser]'), null);
  assert.doesNotMatch(row(h, 'Medelhavsmuseet').textContent, /31 språk/);
  const panel = await open(h, 'Medelhavsmuseet');
  assert.match(panel.textContent, /Beskrivs på 31 språk i Wikipedia/);
});

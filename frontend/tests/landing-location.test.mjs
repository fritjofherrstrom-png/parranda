import test from 'node:test';
import assert from 'node:assert/strict';
import { mountPlanner } from './helpers/planner-harness.mjs';

async function landing(lang = 'en') {
  const h = await mountPlanner({ entry: 'components/LandingHero.tsx', url: `http://localhost/?lang=${lang}` });
  const asked = [];
  Object.defineProperty(h.window.navigator, 'geolocation', { configurable: true,
    value: { getCurrentPosition: (ok, fail) => asked.push({ ok, fail }) } });
  const button = () => [...h.document.querySelectorAll('button')].find(node => /my location|Getting location|där du är|Hämtar position/.test(node.textContent));
  return { h, asked, button, tap: () => h.act(() => button().click()) };
}

for (const code of [2, 3]) test(`a position that could not be found (code ${code}) is not called blocked`, async () => {
  const { h, asked, tap } = await landing();
  try {
    await tap();
    await h.act(() => asked[0].fail({ code }));
    assert.match(h.text(), /Couldn't find your location\. Try again, or type a city or place\./);
    assert.doesNotMatch(h.text(), /blocked/);
    await tap();
    assert.equal(asked.length, 2, 'the same button asks again');
  } finally { await h.unmount(); }
});

test('a refused permission still says blocked, in both languages', async () => {
  for (const [lang, text] of [['en', /Location was blocked/], ['sv', /Positionen blockerades/]]) {
    const { h, asked, tap } = await landing(lang);
    try {
      await tap();
      await h.act(() => asked[0].fail({ code: 1 }));
      assert.match(h.text(), text);
    } finally { await h.unmount(); }
  }
});

test('coming back to a page kept by the browser gives the location button back', async () => {
  const { h, asked, button, tap } = await landing();
  try {
    await tap();
    assert.match(button().textContent, /Getting location/);
    const event = new h.window.Event('pageshow');
    Object.defineProperty(event, 'persisted', { value: true });
    await h.act(() => h.window.dispatchEvent(event));
    assert.match(button().textContent, /Start from my location/);
    await tap();
    assert.equal(asked.length, 2);
  } finally { await h.unmount(); }
});

test('a silent location prompt releases the landing, a late answer cannot navigate',async t=>{
  const {h,asked,tap,button}=await landing();
  t.after(()=>h.unmount());
  await tap();
  await h.clock.advance(12001);
  assert.match(button().textContent,/Start from my location/);
  assert.match(h.text(),/Couldn't find your location/);
  await h.act(()=>asked[0].ok({coords:{latitude:55.6053,longitude:13.0004}}));
  assert.equal(h.window.location.pathname,"/");
  assert.equal(h.window.sessionStorage.getItem("parranda:anchor:coords"),null);
  await tap();
  assert.equal(asked.length,2);
});

test('typing instead cancels a late location answer',async t=>{
  const {h,asked,tap,button}=await landing();
  t.after(()=>h.unmount());
  await tap();
  const field=h.container.querySelector("input");
  await h.act(()=>{
    Object.getOwnPropertyDescriptor(h.window.HTMLInputElement.prototype,"value").set.call(field,"Malmö");
    field.dispatchEvent(new h.window.Event("input",{bubbles:true}));
  });
  await h.act(()=>asked[0].ok({coords:{latitude:55.6053,longitude:13.0004}}));
  assert.equal(h.window.location.pathname,"/");
  assert.equal(h.window.sessionStorage.getItem("parranda:anchor:coords"),null);
  assert.match(button().textContent,/Start from my location/);
});

for (const lang of ["en","sv"]) test(lang+" starts a single in-page location day and acknowledges the fix while the server is working",async t=>{
  const {h,asked,tap}=await landing(lang);
  t.after(()=>h.unmount());
  await tap();
  await h.act(()=>asked[0].ok({coords:{latitude:55.6053,longitude:13.0004}}));
  await h.clock.advance(500);
  assert.equal(h.window.location.pathname,"/anywhere");
  assert.doesNotMatch(h.window.location.href,/55\.6053|13\.0004/);
  const plans=()=>h.fetchMock.calls.filter(c=>c.url.startsWith('/api/route-recommendations'));
  assert.equal(plans().length,1);
  assert.equal(plans()[0].body.lat,55.6053);
  assert.equal(h.window.sessionStorage.getItem("parranda:anchor:coords"),null);
  const frame={planner_lifecycle:{version:1,state:"warm_pending",token:"d".repeat(48),retry_after_ms:1000,remaining_ms:80000,max_polls:30,stage:"finding_places"}};
  await h.fetchMock.respond(plans()[0],frame,202);
  await h.clock.advance(4500);
  assert.match(h.container.querySelector("[data-arrival]").textContent,lang==="en"?/Location received/:/Positionen är klar/);
  assert.ok(h.container.querySelector("[data-search-elapsed]"));
  assert.equal(plans().length,1);
  await h.act(()=>{
    h.window.history.replaceState(null,"","/?lang="+lang);
    h.window.dispatchEvent(new h.window.PopStateEvent("popstate"));
  });
  assert.equal(asked.length,1);
  assert.equal(h.fetchMock.calls.filter(c=>c.url==="/api/planner-status" && c.method==="DELETE").length,1);
  assert.ok(h.container.querySelector("form"));
});

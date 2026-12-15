'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { createOwnerAuth, hashOwnerKey, isSameOrigin } = require('../server/owner/owner-auth');
const { createOwnerRoutes } = require('../server/owner/owner-routes');
const { createOwnerCorrectionStore } = require('../server/planner/owner-corrections');
const { createPlaceReportStore, MAX_PER_DAY } = require('../server/owner/place-reports');
const silent = { warn() {}, error() {} };
function temp(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-security-review-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}
const oldResolve = JSON.stringify({ v: 1, event: 'resolve', ids: ['r_abcdef'], resolution: 'dismissed', at: '2026-11-25T12:00:00Z' }) + '\n';
const input = { target: { id: 'late-place' }, kind: 'other' };

test('reports and resolutions beyond 200000 lines survive reopening', t => {
  const directory = temp(t);
  fs.writeFileSync(path.join(directory, 'reports.jsonl'), oldResolve.repeat(200000));
  const store = createPlaceReportStore({ directory, logger: silent });
  assert.equal(store.submit(input).stored, true);
  const reopened = () => createPlaceReportStore({ directory, logger: silent });
  assert.equal(store.queue()[0]?.count, 1);
  assert.equal(reopened().queue()[0]?.count, 1);
  assert.equal(store.resolveGroup({ targetId: 'late-place', kind: 'other', resolution: 'dismissed' }), 1);
  assert.deepEqual(store.queue(), []);
  assert.deepEqual(reopened().queue(), []);
});

test('daily cap counts reports after 200000 lines including resolved ones', t => {
  const directory = temp(t);
  let clock = Date.parse('2026-11-26T12:00:00Z');
  const file = path.join(directory, 'reports.jsonl');
  const reports = Array.from({ length: MAX_PER_DAY }, (_, index) => ({
    v: 1, event: 'report', id: `r_${String(index).padStart(6, '0')}`, at: new Date(clock).toISOString(), ...input,
  }));
  fs.writeFileSync(file, oldResolve.repeat(200000) + reports.map(JSON.stringify).join('\n') + '\n');
  const store = createPlaceReportStore({ directory, now: () => clock, logger: silent });
  assert.deepEqual(store.submit(input), { stored: false, reason: 'daily_cap' });
  assert.equal(store.resolveGroup({ targetId: 'late-place', kind: 'other', resolution: 'dismissed' }), MAX_PER_DAY);
  assert.deepEqual(store.submit(input), { stored: false, reason: 'daily_cap' });
  clock += 24 * 60 * 60 * 1000;
  assert.equal(store.submit(input).stored, true);
});

const request = (origin, headers = {}, secure = true) => ({ secure, headers: { host: 'parranda.example', origin, ...headers } });
const cloudflare = { mode: 'cloudflare', trustedHops: 0 };
const xff = { mode: 'xff', trustedHops: 1 };
for (const [name, req, policy, expected] of [
  ['direct HTTPS', request('https://parranda.example'), {}, true],
  ['direct HTTP', request('http://parranda.example', {}, false), {}, true],
  ['wrong scheme', request('http://parranda.example'), {}, false],
  ['wrong port', request('https://parranda.example:444'), {}, false],
  ['normalized default port', request('https://parranda.example:443'), {}, true],
  ['forged forwarded host', request('https://evil.example', { 'x-forwarded-host': 'evil.example' }), {}, false],
  ['untrusted forwarded protocol', request('https://parranda.example', { 'x-forwarded-proto': 'https' }, false), {}, false],
  ['Cloudflare HTTPS over HTTP', request('https://parranda.example', { 'x-forwarded-proto': 'https' }, false), cloudflare, true],
  ['trusted xff HTTPS over HTTP', request('https://parranda.example', { 'x-forwarded-proto': 'https' }, false), xff, true],
  ['zero hop xff does not trust protocol', request('https://parranda.example', { 'x-forwarded-proto': 'https' }, false), { mode: 'xff', trustedHops: 0 }, false],
  ['proxy wrong scheme', request('http://parranda.example', { 'x-forwarded-proto': 'https' }, false), cloudflare, false],
  ['proxy host still cannot be forged', request('https://evil.example', { 'x-forwarded-host': 'evil.example', 'x-forwarded-proto': 'https' }, false), cloudflare, false],
  ['ambiguous protocol', request('https://parranda.example', { 'x-forwarded-proto': 'https, http' }, false), cloudflare, false],
  ['invalid protocol', request('https://parranda.example', { 'x-forwarded-proto': 'javascript' }, false), cloudflare, false],
  ['null origin', request('null'), {}, false],
  ['missing origin', request(undefined), {}, false],
  ['userinfo is not an origin', request('https://user@parranda.example'), {}, false],
  ['path is not an origin', request('https://parranda.example/other'), {}, false],
]) {
  test(`origin boundary: ${name}`, () => assert.equal(isSameOrigin(req, policy), expected));
}

for (const [name, env, expected] of [
  ['direct', {}, 403],
  ['Cloudflare', { PARRANDA_PUBLIC_CLIENT_IDENTITY: 'cloudflare' }, 200],
  ['xff', { PARRANDA_PUBLIC_CLIENT_IDENTITY: 'xff', PARRANDA_TRUST_PROXY_HOPS: '1' }, 200],
]) {
  test(`HTTP owner router: ${name} proxy policy protects login and all owner writes`, async t => {
    const directory = temp(t);
    const corrections = createOwnerCorrectionStore({ directory, logger: silent });
    const reports = createPlaceReportStore({ directory, logger: silent });
    const auth = createOwnerAuth({ keyHash: hashOwnerKey('review-key', { N: 1024 }), directory, logger: silent });
    const app = express();
    app.use(express.json());
    app.use(createOwnerRoutes({ auth, corrections, reports, env, logger: silent }));
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    async function post(url, origin, body, cookie) {
      return new Promise((resolve, reject) => {
        const req = require('node:http').request(base + url, { method: 'POST', headers: {
          host: 'parranda.example', origin, 'content-type': 'application/json', 'x-forwarded-proto': 'https',
          'x-forwarded-host': 'evil.example', ...(cookie ? { cookie } : {}),
        } }, reply => {
          reply.resume();
          reply.on('end', () => resolve({ status: reply.statusCode, headers: {
            get: name => String(reply.headers[name] || ''),
          } }));
        });
        req.on('error', reject);
        req.end(JSON.stringify(body));
      });
    }
    const origin = 'https://parranda.example';
    const login = await post('/api/owner/session', origin, { key: 'review-key' });
    assert.equal(login.status, expected);
    assert.equal((await post('/api/owner/session', 'https://evil.example', { key: 'review-key' })).status, 403);
    if (expected !== 200) return;
    assert.match(login.headers.get('set-cookie'), /; Secure/);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const paths = [
      ['/api/owner/session/end', {}],
      ['/api/owner/corrections', { action: 'hide', target: { id: 'test-place' }, reason: 'review' }],
      ['/api/owner/corrections/c_abcdef/revoke', {}],
      ['/api/owner/reports/resolve', { target_id: 'test-place', kind: 'other', resolution: 'dismissed' }],
    ];
    for (const [url, body] of paths) {
      assert.equal((await post(url, 'http://parranda.example', body, cookie)).status, 403);
      assert.equal((await post(url, 'https://evil.example', body, cookie)).status, 403);
    }
    assert.equal((await post('/api/owner/corrections', origin, paths[1][1], cookie)).status, 201);
    assert.equal(corrections.current().hidden.has('test-place'), true);
  });
}

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const zlib = require('node:zlib');
const { buildApp } = require('../server/app');

async function serve(t) {
  const server = buildApp({ openDataLoader: async () => [], eventSupply: null, reviewedPlaceSource: null }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  return `http://127.0.0.1:${server.address().port}`;
}

// GHSA-27r3-jxmh-p828: the frame decodes and is answered, then the stray bytes
// raise an unhandled zlib error that ends the process.
test('stray bytes after a compressed body are refused before anything is unpacked', async t => {
  const base = await serve(t);
  const chunk = bytes => Buffer.concat([Buffer.from(`${bytes.length.toString(16)}\r\n`), bytes, Buffer.from('\r\n')]);
  const socket = net.connect(Number(new URL(base).port), '127.0.0.1');
  let answer = '';
  socket.on('data', data => { answer += data; });
  socket.on('error', () => {});
  socket.write('POST /api/planner-status HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Encoding: gzip\r\nTransfer-Encoding: chunked\r\n\r\n');
  socket.write(chunk(Buffer.concat([zlib.gzipSync('{}'), Buffer.alloc(8, 0)])));
  await new Promise(resolve => setTimeout(resolve, 60));
  if (socket.writable) socket.write(chunk(Buffer.alloc(8, 1)));
  await new Promise(resolve => setTimeout(resolve, 200));
  socket.destroy();
  assert.match(answer, /^HTTP\/1\.1 415 /);
  assert.equal((await fetch(`${base}/api/health`)).status, 200);
});

test('a malformed request gets a short answer without server internals', async t => {
  const base = await serve(t);
  const post = body => fetch(`${base}/api/route-recommendations`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  const malformed = await post('{bad');
  assert.equal(malformed.status, 400);
  assert.deepEqual(await malformed.json(), { error: 'bad_request' });
  const large = await post(JSON.stringify({ a: 'a'.repeat(200000) }));
  assert.equal(large.status, 413);
  assert.deepEqual(await large.json(), { error: 'bad_request' });
  const badPath = await fetch(`${base}/%E0%A4%A`);
  assert.ok(badPath.status >= 400 && badPath.status < 500);
  assert.doesNotMatch(await badPath.text(), /node_modules|at .*\.js:\d+/);
});

test('hashed bundles are cached for good; the service worker is always checked', async t => {
  const base = await serve(t);
  const bundle = fs.readdirSync(path.join(__dirname, '../frontend/dist/_astro')).find(name => name.endsWith('.js'));
  assert.equal((await fetch(`${base}/_astro/${bundle}`)).headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.match((await fetch(`${base}/sw.js`)).headers.get('cache-control'), /max-age=0|no-cache/);
});

test('pages and assets carry the basic browser protections and no server name', async t => {
  const base = await serve(t);
  for (const url of ['/', '/api/health', '/manifest.webmanifest']) {
    const { headers } = await fetch(base + url);
    assert.equal(headers.get('x-content-type-options'), 'nosniff', url);
    assert.equal(headers.get('referrer-policy'), 'strict-origin-when-cross-origin', url);
    assert.equal(headers.get('x-frame-options'), 'SAMEORIGIN', url);
    assert.equal(headers.get('x-powered-by'), null, url);
  }
});

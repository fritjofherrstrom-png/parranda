'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const path = require('node:path');
const zlib = require('node:zlib');
const { once } = require('node:events');
const { spawn } = require('node:child_process');

// The app runs in its own process: the failure under test ends the process,
// so only a separate one shows that the server is still there afterwards.
const serverSource = `
  const { buildApp } = require(${JSON.stringify(path.join(__dirname, '../server/app'))});
  const server = buildApp({ openDataLoader: async () => [], eventSupply: null, reviewedPlaceSource: null });
  const listener = server.listen(0, '127.0.0.1', () => console.log('PORT ' + listener.address().port));
`;

async function serve(t) {
  const child = spawn(process.execPath, ['-e', serverSource], { stdio: ['ignore', 'pipe', 'pipe'] });
  const state = { child, port: null, log: '' };
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill('SIGKILL');
    await once(child, 'exit');
  });
  child.stderr.on('data', data => { state.log += data; });
  state.port = await new Promise((resolve, reject) => {
    let output = '';
    child.once('exit', () => reject(new Error(`the server never started: ${state.log}`)));
    child.stdout.on('data', data => {
      output += data;
      const match = /PORT (\d+)\n/.exec(output);
      if (match) resolve(Number(match[1]));
    });
  });
  return state;
}

const chunk = bytes => Buffer.concat([Buffer.from(`${bytes.length.toString(16)}\r\n`), bytes, Buffer.from('\r\n')]);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

// A raw socket, because the timing matters: the later bytes must arrive after
// the first part has been read.
async function sendCompressed(port, encoding, parts, { finish = true } = {}) {
  const socket = net.connect(port, '127.0.0.1');
  let answer = '';
  socket.on('data', data => { answer += data; });
  socket.on('error', () => {});
  socket.write(`POST /api/planner-status HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Encoding: ${encoding}\r\nTransfer-Encoding: chunked\r\n\r\n`);
  for (const part of parts) {
    if (socket.writable) socket.write(chunk(part));
    await pause(60);
  }
  if (finish && socket.writable) socket.write('0\r\n\r\n');
  const deadline = Date.now() + 5000;
  while (!answer.includes('\r\n\r\n') && Date.now() < deadline) await pause(20);
  await pause(150);
  socket.destroy();
  return Number(/^HTTP\/1\.1 (\d{3}) /.exec(answer)?.[1] ?? 0);
}

async function assertStillServing({ child, port, log }, what) {
  assert.equal(child.exitCode, null, `${what} ended the server: ${log}`);
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/health`)).status, 200, what);
}

test('a malformed compressed JSON body gets a 4xx and the server keeps running', async t => {
  const server = await serve(t);
  const whole = zlib.gzipSync('{"token":"a"}');
  for (const [what, encoding, parts] of [
    ['bytes that are not gzip', 'gzip', [Buffer.from('not gzip at all')]],
    ['a cut-off gzip frame', 'gzip', [whole.subarray(0, whole.length - 10)]],
    ['a whole gzip frame around broken JSON', 'gzip', [zlib.gzipSync('{bad')]],
    ['bytes that are not deflate', 'deflate', [Buffer.from('not deflate')]],
    ['bytes that are not brotli', 'br', [Buffer.from('not brotli at all')]],
    ['bytes that are not zstd', 'zstd', [Buffer.from('not zstd at all')]],
  ]) {
    const status = await sendCompressed(server.port, encoding, parts);
    assert.ok(status >= 400 && status < 500, `${what} answered ${status}`);
    await assertStillServing(server, what);
  }
});

// GHSA-27r3-jxmh-p828: the frame decodes and is answered, then the stray bytes
// raise a zlib error that nothing listens for. The 4xx here is the route's own
// answer to a body without a token; what matters is that the server survives.
test('stray bytes after a finished compressed body do not end the server', async t => {
  const server = await serve(t);
  const parts = [Buffer.concat([zlib.gzipSync('{}'), Buffer.alloc(8, 0)]), Buffer.alloc(8, 1)];
  for (const finish of [false, true]) {
    const status = await sendCompressed(server.port, 'gzip', parts, { finish });
    assert.ok(status >= 400 && status < 500, `stray bytes answered ${status}`);
    await assertStillServing(server, 'stray bytes');
  }
});

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const vm = require("node:vm");
const test = require("node:test");

const filename = path.join(__dirname, "..", "server.js");
const source = fs.readFileSync(filename, "utf8");

// Execute the production entrypoint, replacing only app construction and OS data.
// Real HTTP server properties and sockets exercise the app.listen return value.
function startEntrypoint(t, env = {}) {
  const logs = [];
  const listenCalls = [];
  const callbackTimeouts = [];
  const server = http.createServer((request, response) => {
    request.resume();
    request.on("end", () => response.end("ok"));
  });
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  const untouched = {
    requestTimeout: server.requestTimeout,
    timeout: server.timeout,
    keepAliveTimeoutBuffer: server.keepAliveTimeoutBuffer,
    maxRequestsPerSocket: server.maxRequestsPerSocket,
  };
  let buildCalls = 0;
  vm.runInNewContext(source, {
    process: { env },
    console: { log: (message) => logs.push(message) },
    require(id) {
      if (id === "node:os") return {
        networkInterfaces: () => ({
          lo0: [{ family: "IPv4", internal: true, address: "127.0.0.1" }],
          en0: [{ family: "IPv4", internal: false, address: "192.0.2.10" }],
        }),
      };
      if (id === "./server/pulse-sources/coordinate-timezone") return { timezoneOfCoordinates: () => null };
      assert.equal(id, "./server/app", "no unexpected startup dependency");
      return { buildApp() {
        buildCalls += 1;
        return { listen(port, host, callback) {
          listenCalls.push({ port, host });
          // Never bind to a production port/interface, even for default-host tests.
          return server.listen(0, "127.0.0.1", () => {
            callbackTimeouts.push(server.keepAliveTimeout);
            callback();
          });
        } };
      } };
    },
  }, { filename });
  return { server, logs, listenCalls, callbackTimeouts, untouched, buildCalls };
}

test("entrypoint configures tunnel-safe keepalive before listening callback without changing request timeouts", async (t) => {
  const result = startEntrypoint(t);
  await once(result.server, "listening");
  assert.equal(result.buildCalls, 1);
  assert.deepEqual(result.listenCalls, [{ port: 8000, host: "0.0.0.0" }]);
  assert.equal(result.server.keepAliveTimeout, 120000);
  assert.equal(result.server.headersTimeout, 125000);
  assert.ok(result.server.headersTimeout > result.server.keepAliveTimeout);
  for (const [key, value] of Object.entries(result.untouched)) {
    assert.equal(result.server[key], value, `${key} remains unchanged`);
  }
  assert.deepEqual(result.callbackTimeouts, [120000]);
  assert.deepEqual(result.logs, [
    "Parranda listening on http://localhost:8000",
    "Open on a phone on the same Wi-Fi:",
    "  http://192.0.2.10:8000",
  ]);
});

test("entrypoint preserves explicit host/port and bound-host startup logging", async (t) => {
  const result = startEntrypoint(t, { PORT: "8123", HOST: "127.0.0.1" });
  await once(result.server, "listening");
  assert.deepEqual(result.listenCalls, [{ port: 8123, host: "127.0.0.1" }]);
  assert.deepEqual(result.logs, [
    "Parranda listening on http://localhost:8123",
    "Bound to host 127.0.0.1",
  ]);
});

test("production wiring keeps the same real connection reusable after 6.5 seconds idle", { timeout: 15000 }, async (t) => {
  const { server } = startEntrypoint(t, { HOST: "127.0.0.1" });
  await once(server, "listening");
  let connections = 0;
  server.on("connection", () => { connections += 1; });
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1, timeout: 20000, agentKeepAliveTimeoutBuffer: 0 });
  t.after(() => agent.destroy());
  function post() {
    return new Promise((resolve, reject) => {
      const request = http.request({
        host: "127.0.0.1", port: server.address().port,
        path: "/api/planner-status", method: "POST", agent,
      }, (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => { body += chunk; });
        response.on("end", () => resolve({
          socket: request.socket, reused: request.reusedSocket,
          status: response.statusCode, body,
        }));
        response.on("error", reject);
      });
      request.on("error", reject);
      request.end("{}");
    });
  }
  const first = await post();
  assert.equal(first.status, 200);
  assert.equal(first.body, "ok");
  await delay(6500);
  const second = await post();
  assert.equal(second.status, 200);
  assert.equal(second.body, "ok");
  assert.equal(second.reused, true, "second POST must reuse the idle connection");
  assert.equal(second.socket, first.socket);
  assert.equal(connections, 1);
});

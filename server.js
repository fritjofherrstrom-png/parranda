// Name lookups and file reads share four threads by default. Calendars read
// behind an answer fill them, and a visitor's place lookup then waits seconds
// for its turn. Has to be set before anything uses the pool.
process.env.UV_THREADPOOL_SIZE ||= "32";

const os = require("node:os");

const { buildApp } = require("./server/app");
const { coordinateTimezone } = require("./server/pulse-sources/coordinate-timezone");

const port = Number(process.env.PORT || 8000);
const host = process.env.HOST || "0.0.0.0";
const app = buildApp({ timezoneOfCoordinates: coordinateTimezone });

function getLocalNetworkUrls(portNumber) {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((networkInterface) =>
      networkInterface &&
      networkInterface.family === "IPv4" &&
      !networkInterface.internal,
    )
    .map((networkInterface) => `http://${networkInterface.address}:${portNumber}`);
}

const server = app.listen(port, host, () => {
  console.log(`Parranda listening on http://localhost:${port}`);

  if (host === "0.0.0.0" || host === "::") {
    const networkUrls = getLocalNetworkUrls(port);

    if (networkUrls.length) {
      console.log("Open on a phone on the same Wi-Fi:");
      networkUrls.forEach((url) => console.log(`  ${url}`));
    } else {
      console.log("No LAN address found. Make sure Wi-Fi is on if you want mobile preview.");
    }
  } else {
    console.log(`Bound to host ${host}`);
  }
});

// Outlast cloudflared's 90s idle pool; allow headers a little longer than keep-alive.
server.keepAliveTimeout = 120000;
server.headersTimeout = 125000;

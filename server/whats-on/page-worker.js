"use strict";

// Runs the page reader on its own thread; see page-reader.js.
const { parentPort } = require("node:worker_threads");
const reader = { ...require("./page-events"), ...require("./own-page") };

parentPort.on("message", ({ id, task, input }) => {
  try {
    parentPort.postMessage({ id, result: reader[task](input) });
  } catch (error) {
    parentPort.postMessage({ id, error: String(error?.message || error) });
  }
});

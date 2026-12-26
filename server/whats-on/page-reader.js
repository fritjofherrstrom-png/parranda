"use strict";

/**
 * The page reader on a thread of its own.
 *
 * Reading one large calendar takes up to a second or two of pure computing. On
 * the server's own thread every visitor would wait for it. A page that takes
 * far too long is given up together with its thread; the next page gets a new
 * one. The thread is let go when there has been nothing to read for a while.
 */

const { Worker } = require("node:worker_threads");

const TASK_MS = 20_000;
const IDLE_MS = 30_000;
const MEMORY_MB = 256;

function createPageReader({ file = require.resolve("./page-worker"), taskMs = TASK_MS, idleMs = IDLE_MS } = {}) {
  const queue = [];
  let worker = null;
  let current = null;
  let timer = null;
  let nextId = 0;

  function letGo() {
    clearTimeout(timer);
    const old = worker;
    worker = null;
    old?.removeAllListeners();
    old?.on("error", () => {}); // a thread on its way out has nothing more to say
    old?.terminate();
  }

  function end(error, result) {
    clearTimeout(timer);
    const task = current;
    current = null;
    if (error) task?.reject(error);
    else task?.resolve(result);
    next();
  }

  function fail(reason) {
    letGo();
    end(new Error(reason));
  }

  function start() {
    worker = new Worker(file, { resourceLimits: { maxOldGenerationSizeMb: MEMORY_MB } });
    worker.unref(); // never keeps the process alive
    worker.on("message", ({ id, result, error }) => { if (id === current?.id) end(error ? new Error(error) : null, result); });
    worker.on("error", () => fail("page_reader_failed"));
    worker.on("exit", () => fail("page_reader_stopped"));
  }

  function next() {
    if (current) return;
    current = queue.shift() || null;
    if (!current) {
      timer = setTimeout(letGo, idleMs);
      timer.unref();
      return;
    }
    clearTimeout(timer);
    if (!worker) start();
    timer = setTimeout(() => fail("page_reader_timeout"), taskMs);
    worker.postMessage({ id: current.id, task: current.task, input: current.input });
  }

  const run = (task) => (input) => new Promise((resolve, reject) => {
    queue.push({ id: nextId += 1, task, input, resolve, reject });
    next();
  });
  return { readPage: run("readPageEvents"), datedUrl: run("datedUrl"), readOwnPage: run("readOwnPage") };
}

module.exports = { createPageReader };

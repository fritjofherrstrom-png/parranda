'use strict';
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createPublishedDayStore } = require('../../server/planner/published-day-store');

/** A private cache root, or null (test skipped) where the store cannot run: it needs Linux /proc/self/fd. */
async function dayStorage(t) {
  const directory = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'day-storage-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const probe = await createPublishedDayStore({ directory, namespace: 'probe' }).put({ intent: {}, result: {} });
  await fs.rm(path.join(directory, 'probe'), { recursive: true, force: true });
  if (probe.reason !== 'storage_unavailable') return directory;
  t.skip('the store needs Linux /proc/self/fd');
  return null;
}
module.exports = { dayStorage };

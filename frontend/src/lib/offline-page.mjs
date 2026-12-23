/**
 * Registers /sw.js and tells it which bundles this page really used, so page
 * and bundles are kept together (sw.js, keepPage). It waits for the page's own
 * loading to finish. Where workers are missing or refused, nothing changes.
 */
export async function keepPageOnDevice({ view = globalThis.window } = {}) {
  const workers = view?.navigator?.serviceWorker;
  if (!workers) return false;
  try {
    if (view.document.readyState !== 'complete') {
      await new Promise((resolve) => view.addEventListener('load', resolve, { once: true }));
    }
    await workers.register('/sw.js', { scope: '/' });
    const { active } = await workers.ready;
    active.postMessage({
      type: 'parranda:keep-page',
      url: view.location.href,
      assets: view.performance.getEntriesByType('resource').map((entry) => entry.name),
    });
    return true;
  } catch {
    return false;
  }
}

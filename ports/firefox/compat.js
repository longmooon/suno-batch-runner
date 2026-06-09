// Cross-browser shim. Firefox's promise-based WebExtension API lives on `browser.*`,
// while the shared code (copied from the repo root) calls `chrome.*`. Aliasing
// chrome -> browser makes those calls promise-based in Firefox too. Loaded FIRST in
// every context (content script, background, popup, options) via the manifest.
(function () {
  try {
    var g = (typeof self !== "undefined") ? self : (typeof window !== "undefined") ? window : globalThis;
    if (typeof browser !== "undefined") g.chrome = browser;
  } catch (e) {}
})();

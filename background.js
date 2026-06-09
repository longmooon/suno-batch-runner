// Background service worker: downloads each file via Chrome's downloads API and
// reports completion back to the content script so the walker can run STRICTLY
// one download at a time (concurrent downloads make Suno's CDN stall at 0 B/s).

const pending = {}; // downloadId -> { token, tabId }

// When the content script clicks Suno's own "Download File" button (a trusted CDP
// gesture), the browser starts a normal download we didn't initiate. We watch the
// next such download and report its completion back, so the walker stays serial.
let watcher = null; // { token, tabId, id, retries }
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === "sbrPing") { sendResponse({ ok: true }); return true; } // keeps the worker alive during a long pass
  if (!(msg && msg.type === "sbrWatchNext")) return;
  watcher = { token: msg.token, tabId: sender && sender.tab && sender.tab.id, id: null, retries: 0 };
  sendResponse({ ok: true });
  return true;
});
chrome.downloads.onCreated.addListener((item) => {
  if (watcher && watcher.id == null) {
    const fn = (item && item.filename) || "";
    if (!fn || /\.wav$/i.test(fn) || /audio\/wav|audio\/x-wav/i.test((item && item.mime) || "")) watcher.id = item.id;
  }
});

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (!(msg && msg.type === "sbrDownload" && msg.url)) return;
  let filename = (msg.filename || "").replace(/[\\/:*?"<>|]+/g, "_").trim();
  if (filename && !/\.wav$/i.test(filename)) filename += ".wav";
  const tabId = sender && sender.tab && sender.tab.id;
  const done = (ok) => { if (tabId != null) chrome.tabs.sendMessage(tabId, { type: "sbrDownloadDone", token: msg.token, ok }).catch(() => {}); };
  try {
    chrome.downloads.download(
      { url: msg.url, filename: filename || undefined, conflictAction: "uniquify", saveAs: false },
      (id) => {
        if (chrome.runtime.lastError || id == null) { console.log("[SBR bg]", chrome.runtime.lastError); done(false); return; }
        pending[id] = { token: msg.token, tabId };
      }
    );
  } catch (e) { console.log("[SBR bg]", e && e.message); done(false); }
});

chrome.downloads.onChanged.addListener((delta) => {
  // Watched native download (Suno's own "Download File" → browser download).
  if (watcher && watcher.id === delta.id) {
    const st = delta.state && delta.state.current;
    if (st === "interrupted") {
      watcher.retries = (watcher.retries || 0) + 1;
      if (watcher.retries <= 6) { try { chrome.downloads.resume(delta.id); } catch (e) {} return; }
    }
    if (st === "complete" || st === "interrupted") {
      if (watcher.tabId != null) {
        chrome.tabs.sendMessage(watcher.tabId, { type: "sbrDownloadDone", token: watcher.token, ok: st === "complete" }).catch(() => {});
      }
      watcher = null;
    }
    return;
  }

  const p = pending[delta.id];
  if (!p) return;
  const state = delta.state && delta.state.current;
  if (state === "interrupted") {
    // "Paused for internet connection" etc. — auto-resume a few times (keeps the filename).
    p.retries = (p.retries || 0) + 1;
    if (p.retries <= 6) { try { chrome.downloads.resume(delta.id); } catch (e) {} return; }
  }
  if (state === "complete" || state === "interrupted") {
    if (p.tabId != null) {
      chrome.tabs.sendMessage(p.tabId, { type: "sbrDownloadDone", token: p.token, ok: state === "complete" }).catch(() => {});
    }
    delete pending[delta.id];
  }
});

// ====================================================================
//  TRUSTED INPUT via chrome.debugger (CDP)
//  Suno's song "•••" menu only responds to *trusted* user input — synthetic
//  events dispatched from the content script are ignored. CDP's
//  Input.dispatchMouseEvent / dispatchKeyEvent produce trusted events, so the
//  content script asks us to click/hover/press at viewport coordinates.
//  We attach lazily (shows Chrome's "started debugging" banner) and detach
//  when the pass ends.
// ====================================================================
const CDP_VERSION = "1.3";
const attached = new Set();

// Every CDP call is time-boxed: if the debugger is detached mid-command (e.g. the
// user opens DevTools, which force-detaches us), the callback may never fire — the
// timeout turns that into a clean rejection instead of an infinite hang.
function cmd(tabId, method, params) {
  return new Promise((resolve, reject) => {
    let done = false;
    const to = setTimeout(() => { if (!done) { done = true; reject(new Error(method + " timed out")); } }, 8000);
    chrome.debugger.sendCommand({ tabId }, method, params || {}, (res) => {
      if (done) return;
      done = true; clearTimeout(to);
      if (chrome.runtime.lastError) reject(chrome.runtime.lastError);
      else resolve(res);
    });
  });
}
function ensureAttached(tabId) {
  if (attached.has(tabId)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let done = false;
    const to = setTimeout(() => { if (!done) { done = true; reject(new Error("attach timed out")); } }, 8000);
    chrome.debugger.attach({ tabId }, CDP_VERSION, () => {
      if (done) return;
      done = true; clearTimeout(to);
      const err = chrome.runtime.lastError;
      if (err) {
        // If the worker restarted, our Set was lost but OUR debugger may still be
        // attached → "already attached". Treat that as success (we can still send
        // commands); only a different client (DevTools) would actually block us.
        if (/already attached/i.test(err.message || "")) { attached.add(tabId); resolve(); }
        else reject(err);
      } else { attached.add(tabId); resolve(); }
    });
  });
}
function detach(tabId) {
  return new Promise((resolve) => {
    if (!attached.has(tabId)) return resolve();
    chrome.debugger.detach({ tabId }, () => { attached.delete(tabId); resolve(); });
  });
}
async function cdpClick(tabId, x, y, button) {
  const b = button === "right" ? "right" : "left";
  const buttons = b === "right" ? 2 : 1;
  await cmd(tabId, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none", buttons: 0 });
  await cmd(tabId, "Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: b, buttons, clickCount: 1 });
  await cmd(tabId, "Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: b, buttons: 0, clickCount: 1 });
}
async function cdpMove(tabId, x, y) {
  await cmd(tabId, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none", buttons: 0 });
}
const VK = { Escape: 27, Enter: 13, ArrowRight: 39, ArrowDown: 40, ArrowUp: 38, ArrowLeft: 37, Home: 36, End: 35, Tab: 9 };
async function cdpKey(tabId, key) {
  let vk = VK[key] || 0, code = key, text;
  if (key.length === 1) { code = "Key" + key.toUpperCase(); vk = key.toUpperCase().charCodeAt(0); text = key; } // letters → typeahead
  const base = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
  await cmd(tabId, "Input.dispatchKeyEvent", { type: "keyDown", ...base, ...(text ? { text } : {}) });
  await cmd(tabId, "Input.dispatchKeyEvent", { type: "keyUp", ...base });
}

// Clean our bookkeeping if the user closes DevTools/tab or detaches manually.
chrome.debugger.onDetach.addListener((source) => { if (source && source.tabId != null) attached.delete(source.tabId); });

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!(msg && (msg.type === "cdpInput" || msg.type === "cdpKey" || msg.type === "cdpDetach"))) return;
  const tabId = sender && sender.tab && sender.tab.id;
  (async () => {
    try {
      if (tabId == null) { sendResponse({ ok: false, error: "no tab" }); return; }
      if (msg.type === "cdpDetach") { await detach(tabId); sendResponse({ ok: true }); return; }
      await ensureAttached(tabId);
      if (msg.type === "cdpInput") {
        if (msg.action === "move") await cdpMove(tabId, msg.x, msg.y);
        else await cdpClick(tabId, msg.x, msg.y, msg.button);
      } else if (msg.type === "cdpKey") {
        await cdpKey(tabId, msg.key);
      }
      sendResponse({ ok: true });
    } catch (e) {
      const m = String((e && e.message) || e);
      // Most common cause: DevTools is open on the tab (only one debugger client allowed).
      const hint = /already attached|Another debugger/i.test(m) ? " — close DevTools (F12) on the Suno tab, then retry." : "";
      sendResponse({ ok: false, error: m + hint });
    }
  })();
  return true; // async sendResponse
});

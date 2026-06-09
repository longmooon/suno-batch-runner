// Firefox background (event page). Same logic as the Chrome build, but uses the
// PROMISE form of downloads.download — Firefox's API doesn't take the callback
// argument the Chrome build uses. (compat.js has aliased chrome -> browser.)

const pending = {}; // downloadId -> { token, tabId }

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (!(msg && msg.type === "sbrDownload" && msg.url)) return;
  const clean = (s) => (s || "").replace(/[\\/:*?"<>|]+/g, "_").trim();
  let filename = clean(msg.filename);
  if (filename && !/\.wav$/i.test(filename)) filename += ".wav";
  const sub = (msg.subfolder || "").split(/[\\/]+/).map(clean).filter(Boolean).join("/");
  if (sub && filename) filename = sub + "/" + filename;
  const tabId = sender && sender.tab && sender.tab.id;
  const done = (ok) => { if (tabId != null) chrome.tabs.sendMessage(tabId, { type: "sbrDownloadDone", token: msg.token, ok }); };
  chrome.downloads.download({ url: msg.url, filename: filename || undefined, conflictAction: "uniquify", saveAs: false })
    .then((id) => { if (id == null) { done(false); return; } pending[id] = { token: msg.token, tabId }; })
    .catch((e) => { console.log("[SBR bg]", e && e.message); done(false); });
});

chrome.downloads.onChanged.addListener((delta) => {
  const p = pending[delta.id];
  if (!p) return;
  if (delta.state && (delta.state.current === "complete" || delta.state.current === "interrupted")) {
    if (p.tabId != null) {
      chrome.tabs.sendMessage(p.tabId, { type: "sbrDownloadDone", token: p.token, ok: delta.state.current === "complete" });
    }
    delete pending[delta.id];
  }
});

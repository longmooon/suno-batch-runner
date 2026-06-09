// Popup logic: load JSON, send commands to the content script, show progress.

const $ = (id) => document.getElementById(id);
let queue = [];

function setLoaded(text) { $("loaded").textContent = text; }

async function sunoTab() {
  const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
  return t;
}

async function send(cmd, extra = {}) {
  const t = await sunoTab();
  if (!t || !/^https:\/\/suno\.com\//.test(t.url || "")) {
    setStatus("Open suno.com/create in this tab first.");
    return null;
  }
  try {
    return await chrome.tabs.sendMessage(t.id, { cmd, ...extra });
  } catch (e) {
    setStatus("Couldn't reach the page. Reload suno.com/create, then retry.\n" + e.message);
    return null;
  }
}

function setStatus(text) { $("status").textContent = text; }
function setBar(done, total) {
  $("bar").style.width = total ? Math.round((done / total) * 100) + "%" : "0%";
}
function setRunning(running) {
  $("start").disabled = running;
  $("pause").disabled = !running;
  $("stop").disabled = !running;
}

// ---- File loading ----
$("file").addEventListener("change", async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    const text = await f.text();
    const data = JSON.parse(text);
    if (!Array.isArray(data)) throw new Error("JSON must be an array of prompt objects.");
    queue = data;
    await chrome.storage.local.set({ queue });
    setLoaded(`Loaded ${queue.length} prompts from ${f.name}`);
    setStatus("Ready. Press Start.");
  } catch (err) {
    setLoaded("");
    setStatus("Invalid JSON: " + err.message);
  }
});

function opts() {
  return {
    delaySec: Math.max(3, parseInt($("delay").value, 10) || 25),
    autoDownload: $("dlAfter").checked,
    downloadWav: true,
    downloadVideo: false,
  };
}

// ---- Controls ----
$("start").addEventListener("click", async () => {
  if (!queue.length) { setStatus("Load a queue JSON first."); return; }
  const r = await send("start", { queue, opts: opts() });
  if (r) { setRunning(true); setStatus("Running…"); }
});
$("pause").addEventListener("click", async () => {
  const r = await send("togglePause");
  if (r) { $("pause").textContent = r.paused ? "Resume" : "Pause"; }
});
$("stop").addEventListener("click", async () => {
  await send("stop");
  setRunning(false);
  $("pause").textContent = "Pause";
  setStatus("Stopped.");
});
$("dlnow").addEventListener("click", async () => {
  const r = await send("downloadAll", { opts: opts() });
  if (r) setStatus("Download pass started… watch the page.");
});
const forget = document.getElementById("forget");
if (forget) forget.addEventListener("click", async (e) => {
  e.preventDefault();
  try { await chrome.storage.local.remove("sbrSaved"); setStatus("Forgot the downloaded list — the next pass will re-download everything."); }
  catch (err) { setStatus("Couldn't clear: " + err.message); }
});

// ---- Progress from content script ----
chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === "progress") {
    setBar(msg.done, msg.total);
    setStatus(msg.text || `${msg.done}/${msg.total}`);
    if (msg.state === "done" || msg.state === "stopped") {
      setRunning(false);
      $("pause").textContent = "Pause";
    }
  }
});

// ---- Restore on open ----
(async () => {
  const { queue: saved } = await chrome.storage.local.get("queue");
  if (saved && saved.length) { queue = saved; setLoaded(`${queue.length} prompts in memory`); }
  const r = await send("status");
  if (r && r.running) { setRunning(true); setStatus("Running…"); setBar(r.index, r.total); }
})();

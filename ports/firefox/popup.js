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
    updateResumeUI();
  } catch (err) {
    setLoaded("");
    setStatus("Invalid JSON: " + err.message);
  }
});

let savedProgress = null; // { sig, index, total } from a previous run

function queueSig(q) {
  const n = (q && q.length) || 0;
  const first = (q && q[0] && (q[0].title || q[0].style || "")) || "";
  const last = (q && q[n - 1] && (q[n - 1].title || q[n - 1].style || "")) || "";
  return n + "|" + String(first).slice(0, 24) + "|" + String(last).slice(0, 24);
}

function resumeChecked() {
  const c = document.getElementById("resumeChk");
  return !!(c && c.checked);
}

function opts() {
  const o = {
    delaySec: Math.max(3, parseInt($("delay").value, 10) || 25),
    autoDownload: $("dlAfter").checked,
    downloadWav: true,
    downloadVideo: false,
    filenamePrefix: $("prefix").checked,
    subfolder: $("subfolder").value.trim(),
  };
  if (resumeChecked() && savedProgress) o.resumeFrom = savedProgress.index;
  return o;
}

// Show a "resume from #N" checkbox when saved progress matches the loaded queue.
function updateResumeUI() {
  const box = $("resume");
  const ok = savedProgress && queue.length &&
             savedProgress.sig === queueSig(queue) &&
             savedProgress.index > 0 && savedProgress.index < (savedProgress.total || queue.length);
  if (!ok) { box.style.display = "none"; box.innerHTML = ""; return; }
  box.style.display = "block";
  box.innerHTML = `<label class="row"><input type="checkbox" id="resumeChk" checked /> ` +
                  `Resume — skip the first ${savedProgress.index} already submitted</label>`;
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
$("openOptions").addEventListener("click", (e) => {
  e.preventDefault();
  if (chrome.runtime.openOptionsPage) chrome.runtime.openOptionsPage();
  else window.open(chrome.runtime.getURL("options.html"));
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
  const { queue: saved, sbrProgress } = await chrome.storage.local.get(["queue", "sbrProgress"]);
  if (saved && saved.length) { queue = saved; setLoaded(`${queue.length} prompts in memory`); }
  if (sbrProgress) savedProgress = sbrProgress;
  updateResumeUI();
  const r = await send("status");
  if (r && r.running) { setRunning(true); setStatus("Running…"); setBar(r.index, r.total); }
})();

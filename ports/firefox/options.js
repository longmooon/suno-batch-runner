// Options page: writes an optional `sbrConfig` override object (+ `sbrDebug`) to
// chrome.storage.local. content.js deep-merges it over CONFIG at run time. Any
// field left blank is omitted, so the stock defaults are preserved.

// Field ids are dotted paths into CONFIG. Group them by how to parse the value.
const LIST_FIELDS = [
  "labels.styles", "labels.exclude", "labels.lyrics",
  "instrumentalText", "createButtonText", "notCreateText",
  "download.moreButtonAria", "download.moreButtonText", "download.downloadItemText",
  "download.wavItemText", "download.mp3ItemText", "download.downloadFileButtonText",
];
const STRING_FIELDS = [
  "override.stylesSelector", "override.excludeSelector",
  "override.lyricsSelector", "override.createSelector",
];
const NUMBER_FIELDS = [
  "timing.afterFieldFill", "timing.afterCreateClick", "timing.menuOpen", "timing.submenuOpen",
  "timing.prepWait", "timing.afterDownloadClick", "timing.downloadTimeout", "timing.betweenDownloads",
  "download.maxRows", "retry.submitAttempts", "retry.downloadAttempts",
];
const BOOL_FIELDS = ["retry.skipOnError"]; // sbrDebug handled separately

const $ = (id) => document.getElementById(id);
const splitList = (s) => s.split(",").map((x) => x.trim()).filter(Boolean);

function setPath(obj, path, value) {
  const parts = path.split(".");
  let o = obj;
  for (let i = 0; i < parts.length - 1; i++) { o[parts[i] ] = o[parts[i]] || {}; o = o[parts[i]]; }
  o[parts[parts.length - 1]] = value;
}
function getPath(obj, path) {
  return path.split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

function buildConfig() {
  const cfg = {};
  for (const id of LIST_FIELDS) {
    const v = splitList($(id).value);
    if (v.length) setPath(cfg, id, v);
  }
  for (const id of STRING_FIELDS) {
    const v = $(id).value.trim();
    if (v) setPath(cfg, id, v);
  }
  for (const id of NUMBER_FIELDS) {
    const raw = $(id).value.trim();
    if (raw !== "") { const n = parseInt(raw, 10); if (!Number.isNaN(n)) setPath(cfg, id, n); }
  }
  for (const id of BOOL_FIELDS) {
    if ($(id).checked) setPath(cfg, id, true);
  }
  return cfg;
}

function fillForm(cfg, debug) {
  cfg = cfg || {};
  for (const id of LIST_FIELDS) { const v = getPath(cfg, id); $(id).value = Array.isArray(v) ? v.join(", ") : ""; }
  for (const id of STRING_FIELDS) { const v = getPath(cfg, id); $(id).value = v || ""; }
  for (const id of NUMBER_FIELDS) { const v = getPath(cfg, id); $(id).value = (v === 0 || v) ? v : ""; }
  for (const id of BOOL_FIELDS) { $(id).checked = !!getPath(cfg, id); }
  $("sbrDebug").checked = !!debug;
}

async function load() {
  const { sbrConfig, sbrDebug } = await chrome.storage.local.get(["sbrConfig", "sbrDebug"]);
  fillForm(sbrConfig, sbrDebug);
}

async function save() {
  const cfg = buildConfig();
  await chrome.storage.local.set({ sbrConfig: cfg, sbrDebug: $("sbrDebug").checked });
  const s = $("saved"); s.style.opacity = "1"; setTimeout(() => (s.style.opacity = "0"), 2500);
}

async function reset() {
  await chrome.storage.local.remove(["sbrConfig", "sbrDebug"]);
  fillForm({}, false);
  const s = $("saved"); s.textContent = "Reset to defaults ✓ — reload the Suno tab."; s.style.opacity = "1";
  setTimeout(() => (s.style.opacity = "0"), 2500);
}

$("save").addEventListener("click", save);
$("reset").addEventListener("click", reset);
load();

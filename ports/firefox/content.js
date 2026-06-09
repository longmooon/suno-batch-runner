/* =====================================================================
   Suno Batch Runner — content script
   Runs on suno.com. Fills the create form from a JSON queue, clicks
   Create, then (optionally) downloads WAV + MP4.

   ⚠️ ALL THE FRAGILE BITS ARE IN CONFIG BELOW. When Suno changes its UI
   and something stops working, you only edit CONFIG — not the logic.
   See README "Fixing selectors" for how to find the right text/values.
   ===================================================================== */

const CONFIG = {
  // Text labels used to LOCATE fields (case-insensitive, partial match).
  // The script finds the label, then grabs the nearest input/textarea.
  labels: {
    styles: ["Styles", "Style of Music", "Style"],
    exclude: ["Exclude styles", "Exclude Styles"],
    lyrics: ["Lyrics"],
  },

  // Visible text on the toggle/button. Partial, case-insensitive.
  instrumentalText: ["Instrumental"],
  createButtonText: ["Create"],          // exact-ish; "Create Custom Model" is filtered out
  notCreateText: ["custom model", "cover", "persona"], // never click these

  // ---- Download walker ---- (WAV-only; verified against the Suno v5.5 menu)
  download: {
    // The "•••" / more button on each finished song row.
    moreButtonAria: ["More", "Options", "More Actions"],
    moreButtonText: ["⋯", "...", "•••"],
    // HOVER this item to open the format submenu (it does not click open).
    downloadItemText: ["Download"],
    // Format item inside the submenu.
    wavItemText: ["WAV Audio", "WAV"],
    mp3ItemText: ["MP3 Audio", "MP3"], // fallback only if WAV is unavailable
    // WAV opens a confirm modal with this button.
    downloadFileButtonText: ["Download File"],
    // While the modal shows this, the file isn't ready — wait for it to disappear.
    preparingText: ["Preparing your download"],
    // Close button on the modal (Escape is the fallback).
    closeButtonAria: ["Close"],
    // Safety cap on how many tracks to process in one pass.
    maxRows: 500,
  },

  // OPTIONAL hard overrides. If you fill any of these with a CSS selector,
  // it WINS over the text-based search above. Leave "" to use auto-find.
  override: {
    stylesSelector: "",
    excludeSelector: "",
    lyricsSelector: "",
    createSelector: "",
  },

  // Timing (ms)
  timing: {
    afterFieldFill: 350,
    afterCreateClick: 1800,
    menuOpen: 600,
    submenuOpen: 700,
    prepWait: 20000,
    afterDownloadClick: 2500,
    downloadTimeout: 180000,
    betweenDownloads: 1200,
  },

  // Retry / error handling. Defaults reproduce the original behavior exactly:
  // one attempt each, and a submit error stops the run.
  retry: {
    submitAttempts: 1,    // total tries per prompt (1 = no retry)
    downloadAttempts: 1,  // total tries per WAV    (1 = no retry)
    skipOnError: false,   // false = stop the run on a submit error (original behavior)
  },
};

// ---- Live config overrides from the Options page (chrome.storage) -----------
// CONFIG above holds the defaults. If the user saved overrides on the Options
// screen, they are deep-merged on top here. With nothing saved, behavior is
// byte-for-byte identical to the defaults.
function deepMerge(base, extra) {
  if (!extra || typeof extra !== "object") return;
  for (const k of Object.keys(extra)) {
    const v = extra[k];
    if (v === undefined || v === null || v === "") continue;
    if (Array.isArray(v)) { if (v.length) base[k] = v.slice(); }
    else if (typeof v === "object") { if (!base[k] || typeof base[k] !== "object") base[k] = {}; deepMerge(base[k], v); }
    else base[k] = v;
  }
}
async function applyStoredConfig() {
  try {
    const { sbrConfig, sbrDebug } = await chrome.storage.local.get(["sbrConfig", "sbrDebug"]);
    if (sbrConfig) { deepMerge(CONFIG, sbrConfig); }
    if (typeof sbrDebug === "boolean") DEBUG = sbrDebug;
    dbg("config ready; debug =", DEBUG);
  } catch (e) {}
}

// ===================== state & messaging =====================
const STATE = { running: false, paused: false, stop: false, index: 0, queue: [], opts: null, lastWav: null, dlCount: 0 };

// A cheap signature so saved progress only resumes the *same* queue.
function queueSig(q) {
  const n = (q && q.length) || 0;
  const first = (q && q[0] && (q[0].title || q[0].style || "")) || "";
  const last = (q && q[n - 1] && (q[n - 1].title || q[n - 1].style || "")) || "";
  return n + "|" + String(first).slice(0, 24) + "|" + String(last).slice(0, 24);
}
async function saveProgress() {
  try { await chrome.storage.local.set({ sbrProgress: { sig: queueSig(STATE.queue), index: STATE.index, total: STATE.queue.length, ts: Date.now() } }); } catch (e) {}
}
async function clearProgress() { try { await chrome.storage.local.remove("sbrProgress"); } catch (e) {} }

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    switch (msg.cmd) {
      case "status":
        sendResponse({ running: STATE.running, index: STATE.index, total: STATE.queue.length });
        break;
      case "start":
        if (STATE.running) { sendResponse({ ok: false }); break; }
        STATE.queue = msg.queue || []; STATE.opts = msg.opts || {};
        // Resume support: start from a saved index if the popup asked to resume.
        STATE.index = Math.min(Math.max(0, (msg.opts && msg.opts.resumeFrom) | 0), STATE.queue.length);
        STATE.dlCount = 0; STATE.stop = false; STATE.paused = false;
        sendResponse({ ok: true });
        runSubmissions();      // fire and forget
        break;
      case "togglePause":
        STATE.paused = !STATE.paused;
        sendResponse({ paused: STATE.paused });
        break;
      case "stop":
        STATE.stop = true; STATE.paused = false;
        sendResponse({ ok: true });
        break;
      case "downloadAll":
        sendResponse({ ok: true });
        downloadAll(msg.opts || STATE.opts || {});
        break;
      default:
        sendResponse({ ok: false });
    }
  })();
  return true; // async
});

function report(text, state) {
  chrome.runtime.sendMessage({
    type: "progress", done: STATE.index, total: STATE.queue.length, text, state,
  }).catch(() => {});
}

// Inject a page-context sniffer so we can read the WAV download URL from Suno's own requests.
(function injectSniffer() {
  try {
    const s = document.createElement("script");
    s.src = chrome.runtime.getURL("inject.js");
    s.onload = () => s.remove();
    (document.head || document.documentElement).appendChild(s);
  } catch (e) {}
})();
window.addEventListener("message", (e) => {
  if (e.source === window && e.data && e.data.__sbr && e.data.url) STATE.lastWav = e.data.url;
});

// Wait for the background worker to confirm a download finished (keeps downloads serial).
const dlWaiters = {};
chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === "sbrDownloadDone" && msg.token && dlWaiters[msg.token]) {
    dlWaiters[msg.token](msg.ok);
    delete dlWaiters[msg.token];
  }
});
function awaitDownload(token, timeout) {
  return new Promise((resolve) => {
    dlWaiters[token] = resolve;
    setTimeout(() => { if (dlWaiters[token]) { delete dlWaiters[token]; resolve(false); } }, timeout);
  });
}

// ===================== helpers =====================
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const norm = (s) => (s || "").trim().toLowerCase();
const visible = (el) => !!(el && el.offsetParent !== null && el.getClientRects().length);

async function waitWhilePaused() {
  while (STATE.paused && !STATE.stop) await sleep(300);
}

// Set value on a React-controlled field (plain .value won't register).
function setFieldValue(el, value) {
  if (!el) return false;
  if (el.isContentEditable) {
    el.focus();
    el.textContent = value;
    el.dispatchEvent(new InputEvent("input", { bubbles: true }));
    return true;
  }
  const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
  el.focus();
  setter.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return true;
}

// Find all elements whose trimmed text contains one of the given strings.
function elsByText(texts, root = document) {
  const wants = texts.map(norm);
  const out = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
  let n;
  while ((n = walker.nextNode())) {
    const t = norm(n.textContent);
    if (!t) continue;
    if (wants.some((w) => t === w || t.includes(w))) out.push(n);
  }
  return out;
}

// Locate an input/textarea/contenteditable near a label.
function fieldByLabel(labelTexts, overrideSel) {
  if (overrideSel) { const el = document.querySelector(overrideSel); if (el) return el; }
  // 1) try placeholder match
  const wants = labelTexts.map(norm);
  const fields = [...document.querySelectorAll("textarea, input[type='text'], [contenteditable='true']")].filter(visible);
  for (const f of fields) {
    const ph = norm(f.getAttribute("placeholder"));
    if (ph && wants.some((w) => ph.includes(w))) return f;
  }
  // 2) find label element, then nearest field within its container
  const labels = elsByText(labelTexts).filter(visible)
    .sort((a, b) => a.textContent.length - b.textContent.length); // prefer the tightest label
  for (const lab of labels) {
    let box = lab;
    for (let up = 0; up < 5 && box; up++) {
      const f = box.querySelector && box.querySelector("textarea, input[type='text'], [contenteditable='true']");
      if (f && visible(f)) return f;
      box = box.parentElement;
    }
  }
  return null;
}

let DEBUG = false; // off by default for a clean console; Options page can re-enable.
function dbg(...a) { if (DEBUG) console.log("[SBR]", ...a); }

// Radix/React menus open on POINTER events, not a bare click. Fire the full sequence.
function clickEl(el) {
  if (!el) return false;
  el.scrollIntoView({ block: "center" });
  const r = el.getBoundingClientRect();
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  const m = { bubbles: true, cancelable: true, view: window, clientX: cx, clientY: cy, button: 0 };
  const p = { ...m, pointerId: 1, isPrimary: true, pointerType: "mouse" };
  try { el.dispatchEvent(new PointerEvent("pointerover", p)); el.dispatchEvent(new PointerEvent("pointerenter", p)); } catch (e) {}
  el.dispatchEvent(new MouseEvent("mouseover", m));
  try { el.dispatchEvent(new PointerEvent("pointerdown", p)); } catch (e) {}
  el.dispatchEvent(new MouseEvent("mousedown", m));
  try { el.dispatchEvent(new PointerEvent("pointerup", p)); } catch (e) {}
  el.dispatchEvent(new MouseEvent("mouseup", m));
  el.dispatchEvent(new MouseEvent("click", m));
  return true;
}

// ===================== form actions =====================
function ensureInstrumental(on) {
  const candidates = elsByText(CONFIG.instrumentalText).filter(visible);
  for (const lab of candidates) {
    let box = lab;
    for (let up = 0; up < 4 && box; up++) {
      const sw = box.querySelector && box.querySelector("[role='switch'], button[aria-pressed], input[type='checkbox']");
      if (sw && visible(sw)) {
        const state = sw.getAttribute("aria-checked") || sw.getAttribute("aria-pressed");
        const checked = state === "true" || (sw.type === "checkbox" && sw.checked);
        if (checked !== on) clickEl(sw);
        return true;
      }
      box = box.parentElement;
    }
  }
  return false;
}

function findCreateButton() {
  if (CONFIG.override.createSelector) {
    const el = document.querySelector(CONFIG.override.createSelector);
    if (el) return el;
  }
  const buttons = [...document.querySelectorAll("button, [role='button']")].filter(visible);
  const wants = CONFIG.createButtonText.map(norm);
  const bad = CONFIG.notCreateText.map(norm);
  // prefer an exact "create"
  const exact = buttons.find((b) => wants.includes(norm(b.textContent)) && !bad.some((x) => norm(b.textContent).includes(x)));
  if (exact) return exact;
  return buttons.find((b) => {
    const t = norm(b.textContent);
    return wants.some((w) => t.includes(w)) && !bad.some((x) => t.includes(x));
  }) || null;
}

async function submitOne(p) {
  const styles = fieldByLabel(CONFIG.labels.styles, CONFIG.override.stylesSelector);
  if (!styles) throw new Error("Styles field not found — fix CONFIG.labels.styles or override.stylesSelector.");
  setFieldValue(styles, p.style || "");

  if (p.excludeStyles) {
    const ex = fieldByLabel(CONFIG.labels.exclude, CONFIG.override.excludeSelector);
    if (ex) setFieldValue(ex, p.excludeStyles);
  }
  if (p.lyrics) {
    const ly = fieldByLabel(CONFIG.labels.lyrics, CONFIG.override.lyricsSelector);
    if (ly) setFieldValue(ly, p.lyrics);
  }
  if (p.instrumental !== false) ensureInstrumental(true);

  await sleep(CONFIG.timing.afterFieldFill);

  const btn = findCreateButton();
  if (!btn) throw new Error("Create button not found — fix CONFIG.createButtonText.");
  clickEl(btn);
  await sleep(CONFIG.timing.afterCreateClick);
}

// ===================== main loop =====================
async function runSubmissions() {
  STATE.running = true;
  await applyStoredConfig();          // merge any Options-page overrides over the defaults
  report("Starting…");
  const attempts = Math.max(1, (CONFIG.retry && CONFIG.retry.submitAttempts) | 0 || 1);
  const skipOnError = !!(CONFIG.retry && CONFIG.retry.skipOnError);
  try {
    for (; STATE.index < STATE.queue.length; ) {
      if (STATE.stop) break;
      await waitWhilePaused();
      if (STATE.stop) break;

      const p = STATE.queue[STATE.index];
      let lastErr = null, ok = false;
      for (let a = 1; a <= attempts && !STATE.stop; a++) {
        try { await submitOne(p); ok = true; break; }
        catch (e) {
          lastErr = e;
          if (a < attempts) { report(`Retry ${a}/${attempts - 1} for #${STATE.index + 1}: ${e.message}`); await sleep(1500); }
        }
      }
      if (!ok && !STATE.stop) {
        if (skipOnError) {
          report(`SKIPPED #${STATE.index + 1} after ${attempts} tr${attempts === 1 ? "y" : "ies"}: ${lastErr && lastErr.message}`);
        } else {
          STATE.running = false;
          report("ERROR: " + (lastErr && lastErr.message), "stopped");
          return; // original behavior: a submit error stops the whole run
        }
      } else if (ok) {
        report(`Submitted ${STATE.index + 1}/${STATE.queue.length}: ${p.title || p.style?.slice(0, 40)}`);
      }
      STATE.index++;
      await saveProgress();
      if (STATE.index < STATE.queue.length && !STATE.stop) {
        await sleep((STATE.opts.delaySec || 25) * 1000);
      }
    }
  } finally {
    const stopped = STATE.stop;
    STATE.running = false;
    if (!stopped) await clearProgress(); else await saveProgress();
    report(stopped ? "Stopped." : "All submitted.", stopped ? "stopped" : "done");
    if (!stopped && STATE.opts.autoDownload) {
      await sleep(3000);
      await downloadAll(STATE.opts);
    }
  }
}

// ===================== download walker =====================
function findMenuButtons() {
  const all = [...document.querySelectorAll("button, [role='button'], [aria-haspopup]")].filter(visible);
  const ariaWants = CONFIG.download.moreButtonAria.map(norm);
  const textWants = CONFIG.download.moreButtonText.map(norm);
  return all.filter((b) => {
    const aria = norm(b.getAttribute("aria-label"));
    const t = norm(b.textContent);
    return (aria && ariaWants.some((w) => aria.includes(w))) ||
           (t && textWants.some((w) => t.includes(w)));
  });
}

function hoverEl(el) {
  if (!el) return;
  const o = { bubbles: true, cancelable: true, view: window };
  try { el.dispatchEvent(new PointerEvent("pointerover", o)); el.dispatchEvent(new PointerEvent("pointerenter", o)); } catch (e) {}
  el.dispatchEvent(new MouseEvent("mouseover", o));
  el.dispatchEvent(new MouseEvent("mouseenter", o));
  el.dispatchEvent(new MouseEvent("mousemove", o));
}

async function waitFor(fn, timeout = 4000, step = 150) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) { const v = fn(); if (v) return v; await sleep(step); }
  return null;
}

// Find the tightest clickable element (menu item / button) whose text matches.
function findClickable(texts) {
  const wants = texts.map(norm);
  const nodes = [...document.querySelectorAll(
    "[role='menuitem'],[role='menuitemradio'],[role='menuitemcheckbox'],button,a,[role='dialog'] *,[data-radix-popper-content-wrapper] *"
  )].filter(visible);
  let best = null, len = 1e9;
  for (const n of nodes) {
    const t = norm(n.textContent);
    if (!t) continue;
    if (wants.some((w) => t === w || t.includes(w)) && t.length < len) { best = n; len = t.length; }
  }
  if (!best) return null;
  return best.closest("[role='menuitem'],button,a") || best;
}

function closeOverlays() {
  const cb = [...document.querySelectorAll("[aria-label]")].filter(visible)
    .find((e) => CONFIG.download.closeButtonAria.map(norm).some((w) => norm(e.getAttribute("aria-label")).includes(w)));
  if (cb) clickEl(cb);
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
}

// The Download submenu opens on HOVER, not click (Suno v5.5).
async function openDownloadSubmenu() {
  const dl = findClickable(CONFIG.download.downloadItemText);
  dbg("Download item found?", !!dl);
  if (!dl) return false;
  hoverEl(dl);
  await sleep(CONFIG.timing.submenuOpen);
  if (!findClickable(CONFIG.download.wavItemText)) {
    dbg("WAV not visible after hover — clicking Download item as fallback");
    clickEl(dl); await sleep(CONFIG.timing.submenuOpen);
  }
  dbg("WAV item visible?", !!findClickable(CONFIG.download.wavItemText));
  return true;
}

// Read the displayed "<name>.wav" from the modal so the saved file keeps its name.
function wavFilenameFromModal() {
  const dlg = document.querySelector("[role='dialog']");
  if (!dlg) return null;
  // Pick the TIGHTEST element whose text ends in ".wav" (handles split/nested nodes,
  // and skips the "Download WAV Audio" heading and the "Preparing…" line).
  let best = null;
  for (const n of dlg.querySelectorAll("*")) {
    const t = (n.textContent || "").trim();
    if (/^.+\.wav$/i.test(t) && t.length <= 90 && !/^download\b/i.test(t) && !/preparing/i.test(t)) {
      if (best === null || t.length < best.length) best = t;
    }
  }
  return best;
}

// One track: open ••• -> hover Download -> WAV Audio, then capture the WAV URL (network
// sniffer or modal anchor) and download via the background worker. We do NOT click
// "Download File" — a synthetic click lacks the user gesture Chrome needs to save.
async function downloadWavFor(moreBtn) {
  STATE.lastWav = null;
  const title = rowTitle(moreBtn); // capture the song name BEFORE the menu/overlay covers the row
  dbg("row title:", title);
  clickEl(moreBtn);
  await sleep(CONFIG.timing.menuOpen);
  if (!(await openDownloadSubmenu())) { dbg("submenu open FAILED"); closeOverlays(); return false; }
  const item = findClickable(CONFIG.download.wavItemText) || findClickable(CONFIG.download.mp3ItemText);
  dbg("format item found?", !!item, item ? item.textContent.trim().slice(0, 20) : "");
  if (!item) { closeOverlays(); return false; }
  clickEl(item); // opens the modal and kicks off Suno's prep request

  // Wait for the real file URL: from the network sniffer, or an <a href> in the modal.
  const got = await waitFor(() => {
    if (STATE.lastWav) return { url: STATE.lastWav };
    const dlg = document.querySelector("[role='dialog']");
    const a = dlg && dlg.querySelector("a[href*='wav'], a[download][href]");
    if (a && a.href && /\.wav/i.test(a.href)) return { url: a.href };
    return null;
  }, CONFIG.timing.prepWait);

  let ok = false;
  if (got) {
    // Let the modal render "<name>.wav" (it appears a moment after the URL is ready);
    // fall back to the song's row title so we never save the URL hash.
    // Modal name is authoritative & per-track; the row title is the fallback.
    let filename = (await waitFor(() => wavFilenameFromModal(), 6000)) || title || undefined;
    // Optional sequential prefix (001_, 002_, …) for stable ordering on disk.
    if (STATE.opts && STATE.opts.filenamePrefix) {
      STATE.dlCount = (STATE.dlCount | 0) + 1;
      filename = String(STATE.dlCount).padStart(3, "0") + "_" + (filename || "track.wav");
    }
    // Optional auto-foldering: background composes "<subfolder>/<filename>".
    const subfolder = (STATE.opts && STATE.opts.subfolder) ? String(STATE.opts.subfolder) : "";
    const token = Date.now() + "_" + Math.random().toString(36).slice(2);
    dbg("downloading via API:", got.url.slice(0, 80), "as", (subfolder ? subfolder + "/" : "") + (filename || "(url name)"));
    chrome.runtime.sendMessage({ type: "sbrDownload", url: got.url, filename, subfolder, token });
    const finished = await awaitDownload(token, CONFIG.timing.downloadTimeout); // WAIT before next track
    dbg("download finished?", finished);
    ok = true;
  } else {
    dbg("no WAV url captured — fallback to button click");
    const btn = findClickable(CONFIG.download.downloadFileButtonText);
    if (btn) { clickEl(btn); await sleep(CONFIG.timing.afterDownloadClick); ok = true; }
  }
  closeOverlays();
  return ok;
}

// Climb from a ••• button to the row container that holds the song link.
function rowContainer(btn) {
  let el = btn;
  for (let i = 0; i < 8 && el; i++) {
    if (el.querySelector && el.querySelector("a[href*='/song/']")) return el;
    el = el.parentElement;
  }
  return btn.closest("[role='row'], li, article") || btn.parentElement || btn;
}

// Stable per-track key: prefer the song id from its link; fall back to title+duration text.
function rowKey(btn) {
  const c = rowContainer(btn);
  const a = c && c.querySelector("a[href*='/song/']");
  if (a) { const m = (a.getAttribute("href") || "").match(/\/song\/([^/?#]+)/); if (m) return "id:" + m[1]; }
  return "txt:" + norm((c || btn).textContent).slice(0, 90);
}

// The song's display title from its row (fallback for the saved filename).
function rowTitle(btn) {
  const c = rowContainer(btn);
  if (!c) return null;
  const bad = /^(\[?instrumental\]?|v\d+(\.\d+)?|\d{1,2}:\d{2}|remix|edit|publish|share|download|more|like|dislike|pin|create)$/i;
  const clean = (s) => (s || "").replace(/\bv\d+(\.\d+)?\b/ig, "").replace(/\[instrumental\]/ig, "").replace(/\b\d{1,2}:\d{2}\b/g, "").trim();
  // 1) song-link text
  for (const l of c.querySelectorAll("a[href*='/song/']")) {
    const x = clean(l.textContent);
    if (x && !bad.test(x)) return x;
  }
  // 2) any element exposing a title attribute
  const tEl = c.querySelector("[title]");
  if (tEl) { const x = clean(tEl.getAttribute("title")); if (x && !bad.test(x)) return x; }
  // 3) first reasonable leaf text node in the row
  for (const n of c.querySelectorAll("span,div,p,h1,h2,h3,a")) {
    if (n.children.length) continue;
    const x = clean(n.textContent);
    if (x && x.length <= 80 && !bad.test(x)) return x;
  }
  return null;
}

// Find the scrollable ancestor of the list (virtualized lists recycle rows).
function getScroller(el) {
  let n = el;
  while (n && n !== document.body) {
    const s = getComputedStyle(n);
    if (/(auto|scroll)/.test(s.overflowY) && n.scrollHeight > n.clientHeight + 40) return n;
    n = n.parentElement;
  }
  return document.scrollingElement || document.documentElement;
}

async function downloadAll() {
  await applyStoredConfig();          // honor Options overrides when run standalone ("Download all now")
  if (!STATE.opts) STATE.opts = {};
  report("Download pass — scanning workspace…");
  const processed = new Set();        // every row key we've attempted
  const missed = [];                  // rows we saw but couldn't grab a WAV from
  let saved = 0, idle = 0, scroller = null;
  // Raised from 4 → 8: virtualized lists sometimes need several quiet scrolls
  // before the next chunk renders. We also require the list to be at its bottom.
  const MAX_IDLE = 8;
  const dlAttempts = Math.max(1, (CONFIG.retry && CONFIG.retry.downloadAttempts) | 0 || 1);

  function atBottom(s) { return s && (s.scrollTop + s.clientHeight >= s.scrollHeight - 6); }

  for (let iter = 0; iter < 2000 && !STATE.stop && processed.size < CONFIG.download.maxRows; iter++) {
    const btns = findMenuButtons();
    if (btns.length && !scroller) { scroller = getScroller(btns[0]); dbg("scroller:", scroller && scroller.className); }

    // process ONE not-yet-seen row, then re-query (the list re-renders as we act)
    let acted = false;
    for (const b of btns) {
      if (STATE.stop) break;
      const key = rowKey(b);
      if (processed.has(key)) continue;
      processed.add(key);
      b.scrollIntoView({ block: "center" });
      await sleep(250);
      let got = false;
      for (let a = 1; a <= dlAttempts && !STATE.stop; a++) {
        if (await downloadWavFor(b)) { got = true; break; }
        if (a < dlAttempts) { dbg(`download retry ${a}/${dlAttempts - 1} for`, key); await sleep(800); }
      }
      if (got) saved++;
      else { missed.push(key); dbg("MISSED (no WAV item / no URL):", key); } // skip-and-log, keep going
      acted = true;
      report(`Downloading WAV… ${saved} saved, ${missed.length} missed (${processed.size} seen)`);
      await sleep(CONFIG.timing.betweenDownloads);
      break;
    }

    if (!acted) {
      // nothing new in view — scroll to render the next chunk.
      if (scroller) {
        const before = scroller.scrollTop;
        // Pull the last on-screen row fully into view first (nudges virtualization),
        // then page down. This reaches the true bottom far more reliably.
        const rows = findMenuButtons();
        if (rows.length) rows[rows.length - 1].scrollIntoView({ block: "end" });
        scroller.scrollBy(0, Math.round(scroller.clientHeight * 0.85));
        await sleep(1000);
        const moved = scroller.scrollTop > before + 2;
        // Only count it as "idle" once we're genuinely parked at the bottom.
        idle = (!moved && atBottom(scroller)) ? idle + 1 : 0;
      } else { idle++; await sleep(500); }
      if (idle >= MAX_IDLE) break;
    } else { idle = 0; }
  }

  // Final tally so coverage gaps are visible (and a retry pass is possible).
  const tally = `Download pass done. WAV saved: ${saved}, missed: ${missed.length} (rows seen: ${processed.size}).`;
  if (missed.length) dbg("MISSED rows:", missed);
  report(tally + (missed.length ? "  ⚠️ See console for missed rows; re-run to retry them." : ""), "done");
}

console.log("[Suno Batch Runner] content script loaded.");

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
    wavPrepWait: 90000,     // how long to wait for "Preparing your download…" to finish. Raised 45s→90s:
                            // the tail clips of a batch often prep slowly, and 45s timed them out as "prep-fails".
    throttleCooldown: 1200000, // when Suno rate-limits WAV prep, wait this long then auto-resume (20 min; Suno's window can be ~hourly)
    afterDownloadClick: 2500,
    downloadTimeout: 180000,
    betweenDownloads: 1200,
  },
};

// ===================== state & messaging =====================
const STATE = { running: false, paused: false, stop: false, index: 0, queue: [], opts: null, lastWav: null };

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    switch (msg.cmd) {
      case "status":
        sendResponse({ running: STATE.running, index: STATE.index, total: STATE.queue.length });
        break;
      case "start":
        if (STATE.running) { sendResponse({ ok: false }); break; }
        STATE.queue = msg.queue || []; STATE.opts = msg.opts || {};
        STATE.index = 0; STATE.stop = false; STATE.paused = false;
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

// True only while this content script's extension context is still valid. After the
// extension is reloaded, the old injected script is orphaned and chrome.* calls throw
// "Extension context invalidated" — guard every chrome.* send with this.
function extAlive() { try { return !!(chrome.runtime && chrome.runtime.id); } catch (e) { return false; } }

function report(text, state) {
  if (!extAlive()) return;
  try {
    chrome.runtime.sendMessage({
      type: "progress", done: STATE.index, total: STATE.queue.length, text, state,
    }).catch(() => {});
  } catch (e) {}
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

const DEBUG = false;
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

// ---- TRUSTED input via CDP (background/chrome.debugger) ----------------------
// Suno's song "•••" menu only opens for *trusted* user input; synthetic events
// are ignored. The background worker dispatches real Input events at viewport
// coordinates. These helpers compute an element's centre and ask it to act.
let CDP_ERR = null;
let MISS_CDP = 0, MISS_PAGE = 0; // miss tally: CDP/input failures vs page/prep failures
// Sub-breakdown of page/prep failures so the popup can show WHY (DevTools must stay
// closed during a run, so console logs are useless — surface the reason in status):
//   MISS_MODAL = ••• / Download / WAV menu never opened the modal (UI/selector problem)
//   MISS_PREP  = modal opened but "Preparing your download…" never finished (real prep stall / throttle)
//   MISS_DL    = modal opened, prep done, "Download File" clicked, but the file never landed
//                (download didn't register/complete) — NOT a rate limit; cooling down won't help.
let MISS_MODAL = 0, MISS_PREP = 0, MISS_DL = 0;
let NEW_COUNT = 0, SKIPPED = 0;  // this-pass: newly downloaded vs skipped (already saved)
let THROTTLED = false;           // set when Suno rate-limits WAV prep → downloadAll cools down + resumes

// Sleep that wakes early if the user presses Stop.
async function sleepInterruptible(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end && !STATE.stop) await sleep(1000);
}

// Remember which clips were already downloaded (by stable song-id/thumbnail key) so
// re-runs SKIP them and advance to new rows — instead of re-downloading the first
// few every time (which created (1)/(2)/(3) duplicates and never reached the rest).
let SAVED_KEYS = new Set();
async function loadSaved() {
  try { const { sbrSaved } = await chrome.storage.local.get("sbrSaved"); SAVED_KEYS = new Set(Array.isArray(sbrSaved) ? sbrSaved : []); } catch (e) {}
}
async function markSaved(key) {
  SAVED_KEYS.add(key);
  try { await chrome.storage.local.set({ sbrSaved: [...SAVED_KEYS].slice(-3000) }); } catch (e) {}
}

// Keep the background worker alive during a long pass (a suspended worker can drop
// the debugger attachment, making later rows miss). Pings every 15s.
let KA_TIMER = null;
function startKeepalive() {
  stopKeepalive();
  KA_TIMER = setInterval(() => { try { chrome.runtime.sendMessage({ type: "sbrPing" }).catch(() => {}); } catch (e) {} }, 15000);
}
function stopKeepalive() { if (KA_TIMER) { clearInterval(KA_TIMER); KA_TIMER = null; } }
async function cdpSend(payload) {
  if (!extAlive()) return false;
  try {
    // Time-box the round-trip so a dropped response (e.g. debugger detached because
    // DevTools was opened mid-run) can never freeze the walker.
    const r = await Promise.race([
      chrome.runtime.sendMessage(payload),
      new Promise((_, rej) => setTimeout(() => rej(new Error("input timed out (did DevTools open?)")), 12000)),
    ]);
    if (!r || !r.ok) { CDP_ERR = (r && r.error) || "input failed"; dbg("CDP error:", CDP_ERR); return false; }
    return true;
  } catch (e) { CDP_ERR = String((e && e.message) || e); dbg("CDP send threw:", CDP_ERR); return false; }
}
function centerOf(el) {
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), w: r.width, h: r.height };
}
async function trustedClick(el, button) {
  if (!el) return false;
  el.scrollIntoView({ block: "center" });
  await sleep(160);
  const c = centerOf(el);
  if (c.w <= 0 || c.h <= 0) return false;
  return cdpSend({ type: "cdpInput", action: "click", x: c.x, y: c.y, button: button || "left" });
}
async function trustedHover(el) {
  if (!el) return false;
  el.scrollIntoView({ block: "center" });
  await sleep(120);
  const c = centerOf(el);
  return cdpSend({ type: "cdpInput", action: "move", x: c.x, y: c.y });
}
async function trustedEsc() { return cdpSend({ type: "cdpKey", key: "Escape" }); }
async function trustedKey(key) { return cdpSend({ type: "cdpKey", key }); }
async function cdpDetach() { try { await chrome.runtime.sendMessage({ type: "cdpDetach" }); } catch (e) {} }

// No-scroll move/click for items already visible in an open menu. Scrolling a menu
// item into view can shift layout and collapse a hover-submenu; for menu picks we
// read the element's CURRENT rect and act there. A zero-size rect (detached/hidden)
// returns false so we never click a stale spot behind a closed submenu.
async function moveTo(el) {
  if (!el) return false;
  const c = centerOf(el);
  if (c.w <= 0 || c.h <= 0) return false;
  return cdpSend({ type: "cdpInput", action: "move", x: c.x, y: c.y });
}
async function clickAt(el) {
  if (!el) return false;
  const c = centerOf(el);
  if (c.w <= 0 || c.h <= 0) return false;
  return cdpSend({ type: "cdpInput", action: "click", x: c.x, y: c.y });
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
  report("Starting…");
  try {
    for (; STATE.index < STATE.queue.length; ) {
      if (STATE.stop) break;
      await waitWhilePaused();
      if (STATE.stop) break;

      const p = STATE.queue[STATE.index];
      try {
        await submitOne(p);
        report(`Submitted ${STATE.index + 1}/${STATE.queue.length}: ${p.title || p.style?.slice(0, 40)}`);
      } catch (e) {
        STATE.running = false;
        report("ERROR: " + e.message, "stopped");
        return;
      }
      STATE.index++;
      if (STATE.index < STATE.queue.length && !STATE.stop) {
        await sleep((STATE.opts.delaySec || 25) * 1000);
      }
    }
  } finally {
    const stopped = STATE.stop;
    STATE.running = false;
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
// Tries known menu/dialog containers first; if nothing matches (Suno changed the
// markup), falls back to scanning every visible leaf element for the text.
function findClickable(texts) {
  const wants = texts.map(norm);
  const pick = (nodes) => {
    let best = null, len = 1e9;
    for (const n of nodes) {
      const t = norm(n.textContent);
      if (!t) continue;
      if (wants.some((w) => t === w || t.includes(w)) && t.length < len) { best = n; len = t.length; }
    }
    return best;
  };
  let best = pick([...document.querySelectorAll(
    "[role='menuitem'],[role='menuitemradio'],[role='menuitemcheckbox'],[role='option'],button,a,[role='dialog'] *,[data-radix-popper-content-wrapper] *"
  )].filter(visible));
  // Fallback: any visible leaf element whose text matches (container-agnostic).
  if (!best) best = pick([...document.querySelectorAll("body *")].filter((n) => !n.children.length && visible(n)));
  if (!best) return null;
  return best.closest("[role='menuitem'],[role='option'],button,a") || best;
}

function closeOverlays() {
  const cb = [...document.querySelectorAll("[aria-label]")].filter(visible)
    .find((e) => CONFIG.download.closeButtonAria.map(norm).some((w) => norm(e.getAttribute("aria-label")).includes(w)));
  if (cb) clickEl(cb);
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
}

// Force any open dialog to actually close (a lingering modal blocks the next ••• click
// AND makes the name reader pick up the previous track's title). Verifies it's gone.
async function ensureNoDialog() {
  for (let i = 0; i < 8; i++) {
    const dlg = document.querySelector("[role='dialog']");
    if (!dlg) return true;
    const x = dlg.querySelector("[aria-label*='close' i]");
    if (x) clickEl(x); else closeOverlays();
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await sleep(350);
  }
  return !document.querySelector("[role='dialog']");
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
// Scans the dialog if present, otherwise the whole document (Suno's modal markup
// may not use role="dialog"). Picks the tightest VISIBLE "<name>.wav" leaf.
function wavFilenameFromModal() {
  const scope = document.querySelector("[role='dialog']") || document.body;
  let best = null;
  for (const n of scope.querySelectorAll("*")) {
    if (n.children.length) continue; // leaf nodes only
    const t = (n.textContent || "").trim();
    if (/^.+\.wav$/i.test(t) && t.length <= 90 && !/^download\b/i.test(t) && !/preparing/i.test(t) && visible(n)) {
      if (best === null || t.length < best.length) best = t;
    }
  }
  return best;
}

// One track: open ••• -> hover Download -> WAV Audio, then capture the WAV URL (network
// sniffer or modal anchor) and download via the background worker. We do NOT click
// "Download File" — a synthetic click lacks the user gesture Chrome needs to save.
// Close any open dialog/menu with TRUSTED Escape presses (synthetic Escape won't
// dismiss a trusted Radix popover, and a lingering one blocks the next ••• click).
async function ensureNoDialogTrusted() {
  for (let i = 0; i < 6; i++) {
    if (!document.querySelector("[role='dialog'], [data-radix-popper-content-wrapper], [role='menu']")) return true;
    await trustedEsc();
    await sleep(300);
  }
  return !document.querySelector("[role='dialog']");
}

async function downloadWavFor(moreBtn, knownTitle) {
  await ensureNoDialogTrusted(); // clear any leftover modal/menu first
  STATE.lastWav = null;
  const title = knownTitle || titleOfBtn(moreBtn); // per-row song name
  dbg("row title:", title);

  const who = title || "track";
  // 1) open the ••• menu with a TRUSTED click (synthetic clicks are ignored by Suno).
  report(`Menu: ${who}`);
  if (!(await trustedClick(moreBtn))) { dbg("trusted ••• click failed:", CDP_ERR); return false; }
  await sleep(CONFIG.timing.menuOpen);

  // 2-3) Navigate the menu by KEYBOARD (trusted keys). Radix menus are fully
  //   keyboard-driven, which sidesteps every hover/coordinate/submenu-collapse
  //   problem: focus the list, typeahead "d" → Download, ArrowRight → open its
  //   submenu, typeahead "w" → WAV Audio, Enter → open the modal. Mouse hover is
  //   kept only as a fallback if the keyboard path doesn't produce the modal.
  report(`Download menu: ${who}`);
  const modalSign = () =>
    findClickable(CONFIG.download.downloadFileButtonText) ||
    wavFilenameFromModal() ||
    elsByText(["preparing your download", "preparing", "download wav audio"]).filter(visible)[0] || null;

  // Suno (2026-06) rebuilt the song ••• menu as a plain-<div> menu with NO ARIA roles
  // and NO keyboard support — focus stays on the ••• trigger, so the old keyboard nav
  // (Home → d → → → w → Enter) does nothing. The new menu is driven by React MOUSE
  // events: the "Download" item opens its submenu on `mouseover` (not click), and the
  // format items fire on a plain `click`. React uses document-level event delegation,
  // so SYNTHETIC DOM events dispatched from the content script DO trigger those handlers
  // — no trusted CDP needed for the menu walk. (Only ••• open + the final Download File
  // click still use CDP.) Verified live 2026-06-08.
  const fireSeq = (el, types) => {
    const r = el.getBoundingClientRect();
    const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
    for (const t of types) {
      const E = t.startsWith("pointer") ? PointerEvent : MouseEvent;
      try { el.dispatchEvent(new E(t, { bubbles: true, cancelable: true, clientX: cx, clientY: cy, view: window, pointerId: 1, button: 0 })); } catch (e) {}
    }
  };
  async function pickViaSynthetic() {
    const dl = findClickable(CONFIG.download.downloadItemText);
    if (!dl) return null;
    fireSeq(dl, ["pointerover", "mouseover", "mouseenter"]); // submenu opens on hover
    const wav = await waitFor(
      () => findClickable(CONFIG.download.wavItemText) || findClickable(CONFIG.download.mp3ItemText),
      CONFIG.timing.submenuOpen + 1500
    );
    if (!wav) return null;
    report(`Clicking WAV: ${who}`);
    fireSeq(dl, ["mouseover"]); // keep submenu alive, then click the format
    fireSeq(wav, ["pointerover", "mouseover", "pointerdown", "mousedown", "pointerup", "mouseup", "click"]);
    return waitFor(modalSign, 6000);
  }
  async function pickViaHover() { // CDP-mouse fallback only
    const dl = findClickable(CONFIG.download.downloadItemText);
    if (!dl) return null;
    for (let t = 0; t < 2 && !STATE.stop; t++) {
      if (t === 0) await moveTo(dl); else await clickAt(dl);
      await sleep(CONFIG.timing.submenuOpen);
      const it = findClickable(CONFIG.download.wavItemText) || findClickable(CONFIG.download.mp3ItemText);
      if (it) {
        report(`Clicking WAV: ${who}`);
        await moveTo(it); await sleep(180); await clickAt(it);
        const s = await waitFor(modalSign, 6000);
        if (s) return s;
      }
    }
    return null;
  }

  let sign = await pickViaSynthetic();
  if (!sign && !STATE.stop) { // reopen the menu and retry the synthetic walk once
    await ensureNoDialogTrusted();
    await trustedClick(moreBtn); await sleep(CONFIG.timing.menuOpen);
    sign = await pickViaSynthetic();
  }
  if (!sign && !STATE.stop) { // last resort: CDP mouse hover (old path)
    await ensureNoDialogTrusted();
    await trustedClick(moreBtn); await sleep(CONFIG.timing.menuOpen);
    sign = await pickViaHover();
  }
  if (!sign) { MISS_MODAL++; report(`Miss: WAV menu didn't open the modal — ${who}  [modal-miss:${MISS_MODAL}, prep-miss:${MISS_PREP}]`); await trustedEsc(); return false; }

  // 4) WAV modal: prep finishes when the "Preparing your download…" line disappears
  //    (the filename text can be split across spans, so don't gate on it). Then click
  //    "Download File" with a TRUSTED gesture — that's the step that actually saves.
  report(`Preparing WAV: ${who}`);
  const fileBtn = await waitFor(() => {
    const b = findClickable(CONFIG.download.downloadFileButtonText);
    if (!b) return null;
    const preparing = elsByText(["preparing your download"]).filter(visible)[0];
    return preparing ? null : b; // ready once "Preparing your download…" is gone
  }, CONFIG.timing.wavPrepWait);
  if (!fileBtn) { MISS_PREP++; report(`Miss: Download File never ready — ${who}  [modal-miss:${MISS_MODAL}, prep-miss:${MISS_PREP}]`); dbg("Download File not ready within wavPrepWait"); await trustedEsc(); return false; }
  const fname = wavFilenameFromModal() || title || "track.wav";

  // Ask the worker to watch the next browser download so we stay strictly serial.
  const token = Date.now() + "_" + Math.random().toString(36).slice(2);
  if (extAlive()) { try { await chrome.runtime.sendMessage({ type: "sbrWatchNext", token }); } catch (e) {} }
  report(`Saving: ${fname}`);
  // Click "Download File" (this is the PROVEN path from v1.4.2) and confirm via the
  // button switching to "Downloading…". Retry the mouse click a few times — a single
  // CDP click sometimes doesn't register. Keyboard focus+Enter is a last resort only.
  const confirmStart = () =>
    (elsByText(["downloading"]).filter(visible)[0] ? true
      : !findClickable(CONFIG.download.downloadFileButtonText) ? true : null);
  let started = false, btn = fileBtn;
  for (let t = 0; t < 5 && !started && !STATE.stop; t++) {
    if (btn) { await moveTo(btn); await sleep(140); await clickAt(btn); }
    started = await waitFor(confirmStart, 2500);
    if (!started) btn = findClickable(CONFIG.download.downloadFileButtonText) || btn;
    dbg(`Download File click attempt ${t}: started?`, started);
  }
  if (!started && !STATE.stop) { // last resort: keyboard focus + Enter
    const kb = (btn && btn.closest && btn.closest("button,[role='button'],a")) || btn;
    if (kb) { try { kb.focus && kb.focus(); } catch (e) {} await sleep(120); await trustedKey("Enter"); started = await waitFor(confirmStart, 2500); }
  }
  if (!started) report(`Saving (click didn't confirm): ${fname}`);
  // If the click confirmed, wait the full download timeout; if not, don't freeze —
  // give it a short window then move on so the pass keeps going.
  const finished = await awaitDownload(token, started ? CONFIG.timing.downloadTimeout : 10000);
  dbg("download finished?", finished, fname, "clickConfirmed?", started);
  if (!finished) { MISS_DL++; report(`Miss: download didn't land — ${who} (click ${started ? "confirmed" : "unconfirmed"})  [modal-miss:${MISS_MODAL}, prep-miss:${MISS_PREP}, dl-miss:${MISS_DL}]`); }

  await trustedEsc(); await sleep(300);
  await ensureNoDialogTrusted();
  return !!finished;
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
  // 4) last resort: first meaningful line of the row's visible text
  const lines = (c.innerText || "").split("\n").map((s) => s.trim()).filter(Boolean);
  for (const ln of lines) {
    const x = clean(ln);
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

function atBottom(sc) {
  return !sc || sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 8;
}
async function scrollToTop(sc) {
  if (sc) { try { sc.scrollTo({ top: 0 }); } catch (e) { sc.scrollTop = 0; } await sleep(700); }
}

// One full top->bottom sweep. Attempts every row whose key isn't in `processed`,
// records wins in `succeeded`. Returns the resolved scroller.
// Each song row has a visible "Remix" button (text) and a thumbnail <img>. Anchor on
// those — this workspace view doesn't expose /song/ links where I looked.
function rowFromRemix(rb) {
  let el = rb;
  for (let i = 0; i < 9 && el; i++) {
    if (el.querySelector && el.querySelector("img")) return el;
    el = el.parentElement;
  }
  return rb.closest("[role='row'], li, article") || rb.parentElement || rb;
}

// All song rows currently rendered (deduped), found via their "Remix" buttons.
function rowEls() {
  const out = []; const seen = new Set();
  for (const b of document.querySelectorAll("button,[role='button']")) {
    if (!visible(b) || norm(b.textContent) !== "remix") continue;
    const row = rowFromRemix(b);
    if (row && !seen.has(row)) { seen.add(row); out.push(row); }
  }
  return out;
}

// Stable per-clip key that survives virtualized re-rendering: the thumbnail image URL
// (differs for every clip). Fall back to a /song/ id, then row text.
function rowKeyOf(row) {
  const img = row.querySelector("img[src]");
  if (img && img.src) return "img:" + img.src;
  const a = row.querySelector("a[href*='/song/']");
  if (a) { const m = (a.getAttribute("href") || "").match(/\/song\/([^/?#]+)/); if (m) return "id:" + m[1]; }
  return "txt:" + norm(row.textContent).slice(0, 120);
}

// Song title from a row element.
function titleFromRow(row) {
  const bad = /^(\[?instrumental\]?|v\d+(\.\d+)?|\d{1,2}:\d{2}|remix|edit|publish|share|download|more|like|dislike|pin|create)$/i;
  const clean = (s) => (s || "").replace(/\bv\d+(\.\d+)?\b/ig, "").replace(/\[instrumental\]/ig, "").replace(/\b\d{1,2}:\d{2}\b/g, "").trim();
  for (const n of row.querySelectorAll("a,span,div,h1,h2,h3,p")) {
    if (n.children.length) continue;
    const x = clean(n.textContent);
    if (x && x.length <= 80 && !bad.test(x)) return x;
  }
  const lines = (row.innerText || "").split("\n").map((s) => s.trim()).filter(Boolean);
  for (const ln of lines) { const x = clean(ln); if (x && x.length <= 80 && !bad.test(x)) return x; }
  return null;
}

// The ••• button inside a row: icon-only, no text/aria — fall back to the LAST icon-only
// button in the row (trailing edge: Remix 👍 👎 ⇪ ⋯; "Remix" has text so it's excluded).
function moreButtonInRow(rowEl) {
  const ariaWants = CONFIG.download.moreButtonAria.map(norm);
  const textWants = CONFIG.download.moreButtonText.map(norm);
  const btns = [...rowEl.querySelectorAll("button,[role='button']")].filter(visible);
  let m = btns.find((b) => {
    const aria = norm(b.getAttribute("aria-label")); const t = norm(b.textContent);
    return (aria && ariaWants.some((w) => aria.includes(w))) || (t && textWants.some((w) => t.includes(w)));
  });
  if (m) return m;
  m = btns.find((b) => ["menu", "true"].includes(b.getAttribute("aria-haspopup")) && !norm(b.textContent));
  if (m) return m;
  const iconOnly = btns.filter((b) => !norm(b.textContent));
  return iconOnly[iconOnly.length - 1] || null;
}

// ---- Live row finder (verified against Suno's DOM, 2026-06) ----------------
// Song rows expose a ••• button with aria-label "More options", plus a /song/
// link and a thumbnail <img>. We key by song-id (or thumbnail src) so every
// clip is distinct — the old text-key collided to "" and saw only one row.
function isSongMoreBtn(b) {
  const a = norm(b.getAttribute("aria-label"));
  if (!a || a.includes("profile")) return false; // skip the account/profile menu button
  return a === "more options" || CONFIG.download.moreButtonAria.map(norm).some((w) => a.includes(w));
}
function moreButtonsLive() {
  return [...document.querySelectorAll("button,[role='button'],[aria-haspopup]")].filter((b) => visible(b) && isSongMoreBtn(b));
}
function rowOfBtn(btn) {
  let el = btn;
  for (let i = 0; i < 14 && el; i++) { if (el.querySelector && el.querySelector("img[src]")) return el; el = el.parentElement; }
  return btn.closest("[role='row'], li, article") || btn.parentElement || btn;
}
function keyOfBtn(btn) {
  const row = rowOfBtn(btn);
  const a = row && row.querySelector("a[href*='/song/']");
  if (a) { const m = (a.getAttribute("href") || "").match(/\/song\/([^/?#]+)/); if (m) return "id:" + m[1]; }
  const img = row && row.querySelector("img[src]");
  if (img && img.src) return "img:" + img.src;
  return "txt:" + norm((row || btn).textContent).slice(0, 90);
}
function titleOfBtn(btn) { return titleFromRow(rowOfBtn(btn)) || rowTitle(btn); }

async function sweep(scroller, processed, succeeded, label) {
  let idle = 0, consecMiss = 0;
  // Compose the current consecutive-miss STREAK by cause, so the circuit breaker
  // decides from RECENT misses, not run-wide totals. Only a PREP streak is a real
  // rate-limit (→ cooldown); cdp/modal/dl streaks are faults that should STOP with a
  // specific message, not waste 20-min cooldowns.
  let streakCdp = 0, streakModal = 0, streakPrep = 0, streakDl = 0;
  const resetStreak = () => { streakCdp = streakModal = streakPrep = streakDl = 0; };
  for (let guard = 0; guard < 3000 && !STATE.stop && !THROTTLED && processed.size < CONFIG.download.maxRows; guard++) {
    // Primary: real song ••• buttons (aria "More options"). Fallbacks kept for
    // older layouts. Key by song-id/thumbnail so all rows are seen, not just one.
    let btns = moreButtonsLive();
    if (!btns.length) btns = findMenuButtons();
    if (!btns.length) btns = rowEls().map((r) => moreButtonInRow(r)).filter(Boolean);
    if (!scroller && btns.length) scroller = getScroller(btns[0]);

    let acted = false;
    for (const b of btns) {
      if (STATE.stop) break;
      const key = keyOfBtn(b);
      if (processed.has(key)) continue;
      // Already downloaded in a previous run → skip, advance to new rows.
      if (SAVED_KEYS.has(key)) { processed.add(key); succeeded.add(key); SKIPPED++; consecMiss = 0; resetStreak(); continue; }
      processed.add(key);
      b.scrollIntoView({ block: "center" });
      await sleep(250);
      CDP_ERR = null; // reset so we can attribute a miss to CDP vs page after this row
      const mB = MISS_MODAL, pB = MISS_PREP, dB = MISS_DL; // snapshot to attribute THIS row's page-miss
      const ok = await downloadWavFor(b, titleOfBtn(b));
      if (ok) { succeeded.add(key); NEW_COUNT++; consecMiss = 0; resetStreak(); await markSaved(key); }
      else {
        consecMiss++;
        if (CDP_ERR) { MISS_CDP++; streakCdp++; }
        else { MISS_PAGE++;
          if (MISS_MODAL > mB) streakModal++;        // menu never opened the modal
          else if (MISS_PREP > pB) streakPrep++;     // prep stalled (real throttle)
          else streakDl++;                           // clicked but file didn't land
        }
        dbg("MISS:", titleOfBtn(b), CDP_ERR ? "(" + CDP_ERR + ")" : "");
      }
      acted = true;
      report(`${label}: ${NEW_COUNT} new, ${SKIPPED} had, ${processed.size} seen`);
      // Circuit breaker: 5 misses in a row. Act on what the streak is MADE of —
      // only a prep streak is a real rate limit (cool down + resume). Everything
      // else is a fault that should stop with a specific, actionable message.
      if (consecMiss >= 5) {
        const maxStreak = Math.max(streakCdp, streakModal, streakPrep, streakDl);
        if (streakPrep === maxStreak) {
          THROTTLED = true; // Suno's WAV-prep limit — downloadAll will wait + auto-continue
        } else if (streakModal === maxStreak) {
          report(`Stopped: the ••• → Download → WAV menu isn't opening for these clips [modal-miss:${MISS_MODAL}]. Not a rate limit — the menu/selectors need a look. Saved clips are skipped on re-run.`, "stopped");
          STATE.stop = true;
        } else if (streakDl === maxStreak) {
          report(`Stopped: clips reach "Download File" but the file isn't saving [dl-miss:${MISS_DL}]. Check Chrome → Downloads → "Ask where to save each file" is OFF and the save folder exists.`, "stopped");
          STATE.stop = true;
        } else {
          report(`Stopped: repeated input failures — reload the Suno tab (DevTools closed), then re-run. [input-fails:${MISS_CDP}]`, "stopped");
          STATE.stop = true;
        }
      }
      // Only abort the WHOLE pass when DevTools is genuinely holding the debugger
      // (can't attach). A one-off "timed out" is transient — skip that row, keep going.
      if (!ok && CDP_ERR && /another debugger|already attached|cannot attach|devtools/i.test(CDP_ERR)) {
        report("Can't send real clicks (close DevTools, then retry): " + CDP_ERR, "stopped");
        STATE.stop = true;
      }
      await sleep(CONFIG.timing.betweenDownloads);
      break; // re-query after each action (the list re-renders)
    }

    if (!acted) {
      // Render more rows. Scrolling the LAST rendered row into view forces a
      // virtualized list to load the next chunk regardless of which element actually
      // scrolls; also page the detected scroller as a backup. We decide we're done
      // only when several scroll attempts reveal no new (unprocessed) rows.
      const rendered = moreButtonsLive();
      if (rendered.length) { try { rendered[rendered.length - 1].scrollIntoView({ block: "end" }); } catch (e) {} }
      if (scroller) { try { scroller.scrollBy(0, Math.round((scroller.clientHeight || 600) * 0.9)); } catch (e) {} }
      await sleep(1000);
      const sawNew = moreButtonsLive().some((b) => !processed.has(keyOfBtn(b)));
      idle = sawNew ? 0 : idle + 1;
      dbg(`scroll: sawNew=${sawNew} idle=${idle} seen=${processed.size}`);
      if (idle >= 6) break; // nothing new after several scroll attempts → end of list
    } else { idle = 0; }
  }
  return scroller;
}

async function downloadAll() {
  CDP_ERR = null; MISS_CDP = 0; MISS_PAGE = 0; MISS_MODAL = 0; MISS_PREP = 0; MISS_DL = 0; NEW_COUNT = 0; SKIPPED = 0; STATE.stop = false; // fresh start
  await loadSaved(); // skip clips already downloaded in earlier runs
  startKeepalive(); // keep the worker (and debugger attachment) alive through the pass
  report("Download pass — scanning workspace…");
  // Warm up CDP (attaches the debugger now) with a harmless pointer move, so the
  // FIRST row isn't lost to the attach race — without it, row 1 reliably missed.
  await cdpSend({ type: "cdpInput", action: "move",
    x: Math.round((window.innerWidth || 1000) / 2), y: Math.round((window.innerHeight || 700) / 2) });
  await sleep(500);
  const succeeded = new Set();
  let scroller = getScroller((moreButtonsLive()[0] || findMenuButtons()[0] || rowEls()[0]) || document.body);
  // Many passes allowed: when Suno rate-limits WAV prep we cool down and resume,
  // skipping already-saved clips, until a couple of passes make no new progress.
  const MAX_PASSES = 30;
  let lastSeen = 0, stale = 0, throttleWaits = 0;

  try {
    for (let pass = 1; pass <= MAX_PASSES && !STATE.stop; pass++) {
      await scrollToTop(scroller);
      THROTTLED = false;
      const before = NEW_COUNT;
      const prepBefore = MISS_PREP, dlBefore = MISS_DL, modalBefore = MISS_MODAL; // attribute THIS pass's misses by cause
      const processed = new Set(succeeded);
      scroller = await sweep(scroller, processed, succeeded, `Pass ${pass}`);
      const missed = processed.size - succeeded.size;
      const gained = NEW_COUNT - before;
      const passPrep = MISS_PREP - prepBefore, passDl = MISS_DL - dlBefore, passModal = MISS_MODAL - modalBefore;
      lastSeen = processed.size;
      dbg(`pass ${pass}: new ${NEW_COUNT} (+${gained}), seen ${processed.size}, missed ${missed}, throttled ${THROTTLED}, prep ${passPrep}, dl ${passDl}, modal ${passModal}`);
      if (STATE.stop) break;
      if (missed === 0) break;            // everything seen is saved → done
      // Tail-throttle: cool down + resume ONLY for genuine WAV-prep stalls (Suno
      // throttling prep), even though the consecutive-miss breaker never fired — it
      // CAN'T when just the last 1–4 clips of a batch stall. This is the 18/20 fix.
      // IMPORTANT: do NOT cool down for download-didn't-land (dl) or menu-didn't-open
      // (modal) misses — those aren't rate limits and a 20-min wait does nothing.
      if (!THROTTLED && missed > 0 && passPrep > 0) THROTTLED = true;
      stale = gained > 0 ? 0 : stale + 1;
      if (stale >= 5) break;              // several passes with no new downloads → stop (re-run later).
                                          // Raised 3→5 so big batches (e.g. 28 clips) get more
                                          // rate-window cycles before giving up.
      if (THROTTLED) {
        throttleWaits++;
        const mins = Math.round(CONFIG.timing.throttleCooldown / 60000);
        report(`${NEW_COUNT} saved so far (+${SKIPPED} already had). WAV prep throttled [prep-miss:${MISS_PREP}, dl-miss:${MISS_DL}, modal-miss:${MISS_MODAL}] — cooling down ${mins} min, then auto-continuing. Press Stop to cancel.`, "running");
        // Detach during the wait so Chrome's debugger banner isn't shown idle.
        await cdpDetach();
        await sleepInterruptible(CONFIG.timing.throttleCooldown);
        if (STATE.stop) break;
        await cdpSend({ type: "cdpInput", action: "move", x: Math.round((window.innerWidth || 1000) / 2), y: Math.round((window.innerHeight || 700) / 2) }); // re-warm
      } else {
        await sleep(1500);
      }
    }
  } finally {
    stopKeepalive();
    await cdpDetach(); // releases the debugger + removes Chrome's banner
  }

  if (STATE.stop) return; // user Stop / input-fail abort already reported the reason
  const missed = lastSeen - succeeded.size;
  if (missed > 0) {
    report(`Saved ${NEW_COUNT} new (+${SKIPPED} already had). ${missed} not captured after ${throttleWaits} cooldown(s). [input:${MISS_CDP}, modal:${MISS_MODAL}, prep:${MISS_PREP}, dl:${MISS_DL}] — modal=menu/UI changed; prep=Suno prep limit slow to reset (re-run later); dl=clicked but file didn't save (check Chrome's download save location / "ask where to save" OFF).`, "done");
  } else {
    report(`Done — all ${lastSeen} captured. ${NEW_COUNT} new this run, ${SKIPPED} already had.`, "done");
  }
}

console.log("[Suno Batch Runner] content script loaded.");

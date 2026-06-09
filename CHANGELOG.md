# Changelog

All notable changes to this project are documented here. This project adheres to
[Semantic Versioning](https://semver.org/) and the
[Keep a Changelog](https://keepachangelog.com/) format.

## [1.7.0] — 2026-06-08

The download path was **rebuilt again.** Suno replaced the song ••• menu with a plain-`<div>`
menu that has **no ARIA roles and no keyboard support** — focus stays on the ••• trigger, so the
keyboard navigation from 1.4.5 did nothing and **every clip `modal-miss`ed**. The downloader was
fully broken until this release.

### Added / Changed
- **Synthetic-event menu walk.** The new menu is driven by React mouse events through document-level
  event delegation, so scripted events trigger its handlers. The content script now opens the Download
  submenu with a synthetic **`mouseover`** and clicks **"WAV Audio"** with a synthetic **`click`** — no
  `chrome.debugger` needed for the menu walk. CDP is now used **only** to open the ••• menu and to click
  the final **"Download File"** button. New `fireSeq()` helper + `pickViaSynthetic()` in `content.js`;
  verified end-to-end on 2026-06-08.
- The previous CDP-mouse hover path is retained as a **last-resort fallback**.

## [1.6.0] — 2026-06-06 → 2026-06-08

Resilience and diagnosability hardening on top of the 1.4.5 CDP build (no UI break — these are
robustness features that emerged from running large batches).

### Added
- **Skip-saved + "Forget downloaded".** Each saved clip's key persists (`sbrSaved`); re-runs skip
  already-saved clips so a big workspace can be grabbed in chunks. A popup link clears the memory.
- **Rate-limit circuit breaker with auto-cooldown + resume.** Suno throttles WAV prep (~8 per rolling
  window, server-side). The pass now **cools down (~20 min) and auto-resumes** across many passes until
  the batch is complete or genuinely makes no progress.
- **Worker keepalive** so long passes don't lose the MV3 service worker / debugger attachment.
- **Per-cause failure classification** surfaced in the popup — `input-fail` / `modal-miss` / `prep-miss`
  / `dl-miss` — decided from the **recent miss streak** so long batches aren't mislabeled. Only genuine
  prep throttling triggers a cooldown; menu or save faults stop with a specific, actionable message.

### Changed
- `wavPrepWait` raised to ~90s (a batch's tail clips often prep slowly and were timing out), and the
  no-progress give-up threshold made more patient so big batches survive more rate-window cycles.

## [1.4.5] — 2026-06-05

The download path was **rebuilt** after Suno changed the workspace song ••• menu into a
`data-context-menu-trigger` that **only responds to trusted (real) user input** — synthetic
clicks (the old mechanism) stopped opening it entirely. This is not fixable by editing `CONFIG`
labels; it required a new input mechanism.

### Added
- **Trusted input via `chrome.debugger` (CDP).** New `debugger` permission. The background worker
  dispatches real `Input.dispatchMouseEvent` / `dispatchKeyEvent`. A yellow "started debugging this
  browser" banner shows during a pass.
- **Keyboard-driven menu navigation.** After a trusted click opens the ••• menu, the extension
  types to navigate: `Home` → `d` (Download) → `→` (submenu) → `w` (WAV Audio) → `Enter`. Mouse
  clicks on menu items proved unreliable; keyboard is deterministic.
- **Two-step WAV modal handling.** Waits for "Preparing your download…" to clear, then clicks
  "Download File" (trusted) so Chrome saves the file natively with Suno's correct name. Serial
  completion handshake preserved via `downloads.onCreated`/`onChanged`.
- **Row keying by song-id / thumbnail URL**, fixing the "only 1 row seen" coverage bug.
- **First-row CDP warm-up** so the first track isn't lost to the debugger-attach race.
- Per-stage popup status (`Menu → Download menu → Clicking WAV → Preparing WAV → Saving`), and
  time-boxed CDP commands so an accidental DevTools-open can't freeze the pass.

### Changed
- `DEBUG` defaults to off in the live build's intent (kept on for this debugging-heavy build).

### Requirements
- **DevTools must be CLOSED during a download pass** (only one debugger client per tab).
- The auto-downloader is now **Chrome/Chromium-only** (Firefox has no `chrome.debugger`).

### Notes
- Intermediate versions 1.3.0–1.4.4 were iterations toward this; 1.4.5 is the first confirmed to
  download a full batch end-to-end. The options/resume/prefix polish from 1.2.0 (below) is NOT in
  this build — it predates the CDP rewrite and was not re-integrated.

## [1.2.0] — 2026-06-04

### Added
- **Options page** (`options.html` / `options.js`): edit every selector, timing, `maxRows`, retry count, and the debug toggle with no code. Blank fields keep built-in defaults.
- **Resume**: if a run is stopped or the tab reloads, the popup offers to resume and skip already-submitted prompts (progress is persisted per queue).
- **Retry & skip-on-error**: configurable submit/download attempt counts and an option to skip a failed prompt instead of stopping the whole run. Defaults (1 / 1 / off) reproduce prior behavior.
- **Organize downloads**: optional sequential filename prefix (`001_`, `002_`, …) and optional save-into-subfolder (e.g. `Batch 03`).
- Download pass now reports a final **"saved vs missed"** tally and logs missed rows so coverage gaps are visible; re-running retries them.

### Changed
- **Download coverage hardened**: more reliable scroll-to-bottom of the virtualized list (pull the last row into view, require the list to be parked at the bottom, raised the no-progress threshold), and skip-and-log rows with no WAV item instead of silently stopping.
- `DEBUG` now defaults to **off** for a clean console (re-enable on the Options page).
- `background.js` accepts an optional sanitized `subfolder` path segment.

### Notes
- Builds on the 1.1.x "serial-download" work: strictly one-at-a-time downloads via a `chrome.downloads.onChanged` completion handshake (concurrent downloads stalled on Suno's CDN), and modal-authoritative `"<name>.wav"` filenames with the row title as fallback.

## [1.1.0] — 2026-06-03

### Added
- Page-context network **sniffer** (`inject.js`) to read the real `.wav` URL from Suno's own requests.
- **Serial download completion handshake** between `background.js` and `content.js` to prevent concurrent-download CDN stalls.
- `chrome.downloads` API saving (bypasses the missing-user-gesture block that made button clicks fail).
- `downloads` permission; modal/row-title based filenames.

### Fixed
- Virtualized-list walker now scrolls and de-dupes by song id so more rows are seen.
- Files no longer saved with hash names.

## [1.0.0] — initial

- Batch-submit prompts from a JSON queue: React-aware field fill, pointer-event clicks for Radix menus, hover-to-open Download submenu, delay between submissions, popup control panel.

[1.7.0]: #170--2026-06-08
[1.6.0]: #160--2026-06-06--2026-06-08
[1.4.5]: #145--2026-06-05
[1.2.0]: #120--2026-06-04
[1.1.0]: #110--2026-06-03
[1.0.0]: #100--initial

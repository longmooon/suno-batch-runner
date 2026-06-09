# Firefox build

> [!IMPORTANT]
> **The auto-downloader does NOT work on Firefox as of v1.4.5.** Today's Suno song ••• menu only
> responds to *trusted* input, which the Chrome build sends via `chrome.debugger` (CDP). Firefox
> WebExtensions have no `chrome.debugger` equivalent, so the download walker can't open that menu.
> The **submitter** half (filling the Create form + clicking Create) can still work here, but
> "Download all now" will not. These notes/files predate the CDP rewrite and are kept for the
> submitter and as a starting point only.

A Firefox (Gecko) build skeleton of Suno Batch Runner. The **shared** files
(`content.js`, `inject.js`, `popup.js`, the HTML, icons) are copied
from the repo root; only a few Firefox-specific files live here.

## Load it

1. Run the assembler (regenerates the copied files):
   ```bash
   ./build.sh
   ```
   (It's already been run once, so the folder is ready to load as-is.)
2. In Firefox go to `about:debugging` → **This Firefox** → **Load Temporary Add-on…**
3. Select this folder's `manifest.json`.
4. Set up downloads + a separate profile exactly as in the main [README](../../README.md).

Temporary add-ons unload when Firefox restarts; reload from `about:debugging` to continue. To package for distribution, use [`web-ext`](https://extensionworkshop.com/documentation/develop/web-ext-command-reference/) (`web-ext build`) and submit to AMO.

## What differs from the Chrome build

| Concern | Chrome | Firefox (here) |
| :--- | :--- | :--- |
| API namespace | `chrome.*` (promise-based in MV3) | `browser.*` is promise-based; **`compat.js`** aliases `chrome → browser` so the shared code is unchanged |
| Background | `service_worker` | `background.scripts` (event page) — Firefox MV3 doesn't use service workers |
| `downloads.download` | callback form | **promise form** (Firefox ignores the callback arg) — see this folder's `background.js` |
| Add-on identity | n/a | `browser_specific_settings.gecko.id` + `strict_min_version` |
| `web_accessible_resources` | MV3 array form | identical (supported in Firefox 121+) |

## Firefox-specific files (not overwritten by `build.sh`)

- `manifest.json` — Gecko manifest (event-page background, gecko settings).
- `compat.js` — aliases `chrome` to the promise-based `browser` in every context. Loaded first.
- `background.js` — promise-form download + completion handshake.
- `build.sh` — copies the shared files from the repo root and injects `compat.js` into the HTML.

> Heads-up: this build is provided as a correct, reviewed port but hasn't been smoke-tested against a live Suno session as thoroughly as the Chrome build. If a selector misbehaves, it's the same `CONFIG` / Options story as Chrome.

# Suno Batch Runner (DIY)

A small Chrome/Chromium extension that **batch-submits prompts to [suno.com](https://suno.com)** from a JSON file and **auto-downloads the finished WAVs with correct names** — hands-free. You load a queue, it fills the Create form and clicks **Create** on a delay, then walks your workspace and saves each track as a properly named `.wav`. It **skips clips already saved**, runs downloads **strictly serially**, and **auto-cools-down and resumes** through Suno's WAV-prep rate limit.

You own the code and can fix it yourself when Suno changes its UI — which it does, often. See [Read this first](#️-read-this-first--what-youre-getting-into) and [When Suno changes its UI](#️-when-suno-changes-its-ui).

> [!WARNING]
> **Not affiliated with Suno.** This drives your *logged-in* session, which is a **gray area in Suno's Terms** and could trip anti-bot measures. Run it in a **separate Chrome profile** (not the one with your email/banking), and don't run it faster than a human would. WAV export requires a **paid Suno plan (Pro/Premier)**. You accept the risk.

<!-- Add a demo GIF at docs/img/demo.gif, then restore the image line below. Shot list: docs/SCREENSHOTS.md -->
> 📹 _Demo GIF (load a queue → **Start** → watch named WAVs download) goes here — see [`docs/SCREENSHOTS.md`](docs/SCREENSHOTS.md) for the shot list. Contributions welcome._

---

## ⚠️ Read this first — what you're getting into

This is a **personal tool that automates a moving target.** Please calibrate your expectations before relying on it:

- **It works today, and it will break again.** Suno ships UI changes frequently. The download path has already been **broken and re-fixed twice** (see [The battle log](#the-battle-log--what-broke-and-how-we-fixed-it)). The current build (**v1.7.0**, verified working 2026-06-08) drives Suno's latest menu; a future redesign can break it without notice.
- **You should be comfortable reading and editing a bit of JS.** When it breaks, the fix is usually small — but it's *yours* to make. The code is heavily commented for exactly this.
- **Chrome/Chromium only.** The downloader needs `chrome.debugger`; there's no Firefox/Safari equivalent. The *submitter* half could port.
- **DevTools must be closed during a download pass** (only one debugger client per tab).
- **It tells you what broke.** The popup status line classifies every failure — `modal-miss` (menu didn't open), `prep-miss` (Suno's prep stalled), `dl-miss` (clicked but the file didn't save), `input-fail` (trusted-input problem). That tells you *which* thing to look at, not just "it failed." See [Failure readouts](#failure-readouts).

**Please share what you see.** Suno's exact markup, menu labels, and rate-limit behavior seem to **vary by account and drift over time**, so your experience may differ from ours. If you try this, [**open an issue**](../../issues) with what worked, what broke, and a screenshot of the menu/DevTools — that's the fastest way for all of us to keep selectors and sequences current. PRs with updated selectors/sequences are especially welcome.

---

## The battle log — what broke, and how we fixed it

Everything below is a *real* problem we hit building this, with the fix that's in the current code. If you're evaluating whether to use or fork this, this list is the honest picture of how fragile (and how fixable) it is.

| # | Problem we hit | What we tried / the fix in the code |
| :- | :--- | :--- |
| 1 | **Synthetic clicks don't open the song ••• menu.** Suno's ••• is a `data-context-menu-trigger` that ignores scripted `click`/`contextmenu` events. | Open it with **trusted input via `chrome.debugger` (CDP)** — `Input.dispatchMouseEvent`. This is the one step that genuinely needs the debugger. |
| 2 | **Programmatic "Download File" won't save** — Chrome blocks downloads without a user gesture, so a scripted click did nothing. | Click "Download File" with a **trusted CDP click** too; Chrome then saves natively with Suno's correct filename. |
| 3 | **WAV is a two-step modal:** "WAV Audio" → *"Preparing your download…"* → **"Download File"**. Gating on the filename text failed (it's split across spans). | Wait for the **"Preparing…" line to disappear**, then click "Download File". |
| 4 | **Parallel downloads stall** on Suno's CDN. | **Strictly serial** — the worker watches `downloads.onCreated`/`onChanged` and waits for each to finish before the next. |
| 5 | **Only one row was ever "seen"** — the workspace list is virtualized and recycles DOM nodes. | Key each clip by its **song-id / thumbnail URL** and scroll-walk the whole list. |
| 6 | **Suno rate-limits WAV prep** (~8 per rolling window, server-side — not a bug). | **Auto-cooldown (~20 min) + resume**, skipping already-saved clips, until the batch finishes or genuinely runs dry. |
| 7 | **Re-runs re-downloaded everything.** | **Skip-saved**: each saved clip's key is persisted (`sbrSaved`); re-runs skip them. A **"Forget downloaded"** link in the popup resets it. |
| 8 | **DevTools open froze the pass** (only one debugger client per tab). | The pass refuses to fight DevTools and tells you to close it; **watch the popup status, not the console**. A keepalive keeps the worker/debugger attached through long passes. |
| 9 | **Long batches were misclassified** — transient input glitches looked like a rate limit (or vice-versa), so it cooled down (or quit) for the wrong reason. | Classify the **recent miss streak by cause** and act on it: cool down only for real prep throttling; stop with a specific message for `modal`/`dl`/`input` failures. |
| 10 | **Suno rebuilt the ••• menu as a plain-`<div>` menu** with no ARIA roles and **no keyboard support** — focus stays on the trigger, so the keyboard navigation we relied on (`Home → d → → → w → Enter`) did nothing. **This broke the downloader entirely.** | The new menu is driven by **React mouse events via event delegation**: the Download item opens its submenu on `mouseover`, and the format items fire on `click`. So the content script now dispatches **synthetic `mouseover` + `click`** to walk the menu — no CDP needed for that part. (Steps 1 & 2 still use CDP.) This is the **v1.7.0** fix. |

The pattern worth internalizing: **labels and menu *mechanics* both drift.** A renamed button is a one-line `CONFIG` edit; a reworked menu (like #10) is a logic change in `downloadWavFor()`. Both are documented inline.

### Failure readouts

When a pass can't finish, the popup ends with a tagged tally so you know *which* layer to look at:

| Tag | Meaning | Likely action |
| :-- | :--- | :--- |
| `prep-miss` | Modal opened but "Preparing…" never finished | Suno's WAV-prep limit is slow to reset — re-run later (saved clips are skipped) |
| `modal-miss` | ••• → Download → WAV never opened the modal | Suno likely changed the menu — check `CONFIG` labels / the menu walk |
| `dl-miss` | Reached "Download File" but the file didn't save | Check Chrome → Downloads → "Ask where to save" is **OFF**, folder exists |
| `input-fail` | Trusted CDP input failed | Reload the Suno tab with **DevTools closed**, then re-run |

---

## How it works (current, v1.7.0)

```
popup.js ──cmd──▶ content.js ──synthetic mouseover/click (menu walk)──▶ Suno's React menu
                      │
                      ├──"open ••• / click Download File"──▶ background.js ──chrome.debugger──▶ trusted input
                      ▲                                            │
                      └──────────── "download complete" ◀── downloads.onChanged (serial handshake)
```

- **Trusted input only where it's required** (`chrome.debugger`/CDP): opening the ••• menu and clicking the final "Download File" button.
- **Synthetic DOM events for the menu walk**: a `mouseover` opens the Download submenu, a `click` picks "WAV Audio". React's document-level event delegation means scripted events trigger its handlers — no debugger needed there.
- **Two-step WAV modal, serial saves, song-id row keying, skip-saved, and auto-cooldown-resume** as described in [the battle log](#the-battle-log--what-broke-and-how-we-fixed-it).

A diagram lives in [`docs/architecture.svg`](docs/architecture.svg) (note: it depicts the original sniffer design, not the current path above).

---

## Two things you MUST know before a download pass

1. **It uses the `debugger` permission.** Chrome shows a yellow **"Suno Batch Runner started debugging this browser"** banner during a pass. That's expected — leave it.
2. **Close DevTools during a download pass.** One debugger client per tab; an open DevTools detaches the extension's debugger and freezes the pass. **Watch the popup's status line**, which narrates each step.

---

## Install (load unpacked)

1. Open `chrome://extensions`.
2. Toggle **Developer mode** (top-right) **ON**.
3. Click **Load unpacked** and select this folder.
4. Pin the extension. You'll see **Suno Batch Runner**.

To update after editing a file: return to `chrome://extensions`, click **↻ reload** on the card, then reload your Suno tab.

<!-- Add a screenshot at docs/img/install.png and restore an image line here if desired. -->


## One-time Suno + Chrome setup

1. Be on **Pro/Premier** (WAV needs a paid plan) and open `suno.com/create`.
2. Switch to **Custom / Advanced** mode (model e.g. **v5.5**).
3. Chrome → **Settings → Downloads** → pick your folder and turn **OFF** "Ask where to save each file" so saving is hands-free.

## Use

1. Keep the active tab on `suno.com/create`, in the plain **list** view.
2. **Close DevTools.**
3. Click the extension → **Load a queue JSON** (an array of prompt objects — see [format](#queue-json-format)).
4. To submit: set the delay, press **Start**. To download finished tracks: press **Download all now** (re-runs skip already-saved clips, so you can grab a big workspace in chunks; **"Forget downloaded"** resets that memory).
5. Watch the popup status: `Menu → Download menu → Clicking WAV → Preparing WAV → Saving: ….wav`, and the `Pass N: new/had/seen` count.

Files are named by Suno (e.g. `Brass Rain.wav`); two clips sharing a name become `… (1).wav` automatically. Each track waits through Suno's WAV prep (up to ~90s) then downloads, serially — a full batch takes a while, and it may **cool down for ~20 min and resume** if Suno rate-limits prep. The status keeps updating; it isn't frozen.

---

## ⚠️ When Suno changes its UI

Suno ships UI changes often. Two layers can break:

**1. Text labels (easy — edit `CONFIG`).** Everything brittle by *text* lives in the **`CONFIG`** block at the top of [`content.js`](content.js). If a menu item is renamed, add the new wording there. Right-click the element → **Inspect** to read its visible text / `aria-label`, then update the matching list.

| What | `CONFIG` key |
| :--- | :--- |
| Styles / Exclude / Lyrics fields | `labels.*` / `override.*Selector` |
| Instrumental toggle | `instrumentalText` |
| Create button | `createButtonText` (+ `notCreateText`) |
| Song ••• menu | `download.moreButtonAria` / `download.moreButtonText` |
| Download / WAV items | `download.downloadItemText` / `download.wavItemText` |
| Modal "Download File" button | `download.downloadFileButtonText` / `preparingText` |
| Timings (incl. WAV-prep wait, cooldown) | `timing.*`, `download.maxRows` |

**2. The menu *mechanism* (harder — edit the logic).** If Suno changes *how* the menu works (not just labels), the walk in `downloadWavFor()` in [`content.js`](content.js) is what to adjust. History so far: the menu went from synthetic-click-friendly → trusted-input-only + keyboard-navigable → a plain-`<div>` menu driven by **synthetic `mouseover`/`click`** (the current path). If keyboard or mouse events stop landing, that function — and the `fireSeq()` helper inside it — is where to look. The popup's `modal-miss` tag is your signal this layer (not labels) is the problem.

---

## Queue JSON format

```json
[
  {
    "title": "Cosmic Echoes Loop",
    "style": "Space rock, pipe organ ostinato, guitar volume swells, steady-state texture",
    "excludeStyles": "vocals, singing, lyrics, choir, drop, build-up",
    "lyrics": "[Instrumental]",
    "instrumental": true,
    "model": "v5.5"
  }
]
```

Only `style` is required. A minimal generic example ships in [`examples/queue_example.json`](examples/queue_example.json). (This repo does **not** ship a prompt library — bring your own.)

## Files

| File | Role |
| :--- | :--- |
| `manifest.json` | MV3. Permissions: `storage`, `tabs`, `downloads`, **`debugger`**. |
| `popup.html` / `popup.js` | Control panel: load queue, delay, Start/Pause/Stop, Download all, Forget downloaded. |
| `content.js` | The automation + the editable **`CONFIG`** block + the synthetic-event/CDP download walker. |
| `background.js` | Trusted input via `chrome.debugger`, the serial-download completion handshake, and the worker keepalive. |
| `inject.js` | Legacy page-context WAV-URL sniffer (kept; the current path uses Suno's own download button). |
| `ports/` | Porting notes. The Firefox/Safari downloader can't work without an equivalent of `chrome.debugger`. |

## Cross-browser

The download path needs **`chrome.debugger`** for its two trusted-input steps — opening the song ••• menu (Suno ignores synthetic clicks there) and clicking the modal's **"Download File"** (browsers block scripted downloads without a user gesture). **Neither Firefox nor Safari provides `chrome.debugger`** ([Safari API gaps](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Chrome_incompatibilities)), so the **auto-downloader is Chrome/Chromium-only**.

| Browser | Submitter (fills form, clicks Create) | Auto-downloader (WAV) | Extra work |
| :--- | :--- | :--- | :--- |
| **Chrome / Chromium / Edge / Brave / Arc** | ✅ | ✅ | none — load unpacked |
| **Firefox** | ✅ (port) | ❌ no `chrome.debugger` | namespace/background tweaks |
| **Safari** | ✅ (port) | ❌ no `chrome.debugger` | **Xcode app-wrapper + Apple signing** *plus* the same tweaks |

So **the repo does not run on Safari as-is** — and even after porting, only the *submitter* half works; the WAV downloader can't, because the trusted-input mechanism has no Safari equivalent. Safari also can't "load unpacked": it must be wrapped in an Xcode project (`xcrun safari-web-extension-converter`) and signed (Apple Developer account for sharing). Details in [`ports/safari/`](ports/safari/) and [`ports/firefox/`](ports/firefox/).

## Contributing & feedback

Issues and PRs welcome — **especially** reports of what Suno's UI looks like for *your* account when something breaks (screenshots of the menu and the popup's failure tag help a lot), and updated selectors/sequences. Suno is a moving target; the more eyes on its UI drift, the faster everyone's copy stays working. See [`CONTRIBUTING.md`](CONTRIBUTING.md).

## License

[MIT](LICENSE). See [`CHANGELOG.md`](CHANGELOG.md) for version history.

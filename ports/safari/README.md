# Safari port — notes

> [!IMPORTANT]
> **The auto-downloader cannot work on Safari.** It depends on `chrome.debugger`
> (CDP) for trusted input — opening the song ••• menu and clicking "Download File" —
> and **Safari Web Extensions do not provide `chrome.debugger`** (neither does
> Firefox). There is no Safari equivalent for sending trusted input from an
> extension, so this half can't be ported, only replaced by hand-clicking. **Only the
> *submitter* half (fills the Create form, clicks Create — all synthetic) can run on
> Safari.** Everything below is about porting that submitter half.

Beyond the missing API, the friction is **packaging and distribution**, which Apple
gates behind Xcode and (for sharing with others) a paid Apple Developer account. Treat
a Safari port as "only if there's demand," and downloader-less.

## What you need

- A **Mac** with **Xcode** installed (free from the App Store).
- For distribution to other people: a **paid Apple Developer Program** membership
  ($99/yr) and notarization / App Store review. For *personal* use you can run an
  unsigned build locally with developer mode enabled.

## Convert

Apple ships a converter that wraps a web extension into a Safari app extension:

```bash
# Point it at the CHROME build at the repo root (manifest + JS live there).
xcrun safari-web-extension-converter "/path/to/suno-batch-runner" \
  --project-location "/path/to/output" \
  --app-name "Suno Batch Runner" \
  --bundle-identifier "com.yourname.sunobatchrunner"
```

This generates an Xcode project containing a macOS app that hosts the extension.

## Build & enable

1. Open the generated project in Xcode and **Run** (▶). The host app launches.
2. Safari → **Settings → Advanced** → enable **Show Develop menu**.
3. **Develop → Allow Unsigned Extensions** (resets each Safari launch).
4. Safari → **Settings → Extensions** → enable **Suno Batch Runner**, grant it access to `suno.com`.

## Expected code adjustments

- **Namespace:** Safari supports both `browser.*` (promises) and `chrome.*`. The
  Chrome build's `chrome.*` calls generally work; if any promise behaves oddly,
  reuse the Firefox `compat.js` trick (alias `chrome → browser`).
- **Background:** Safari MV3 uses a non-persistent background; the event-page style
  (like the Firefox `background.scripts`) is the safer shape. Keep the
  `downloads.onChanged` completion handshake.
- **Downloads:** `browser.downloads` is supported on recent Safari, but verify WAVs
  actually land — Safari's download handling and the "ask where to save" setting
  differ from Chrome. If `downloads` is unavailable on your Safari version, the
  submit half still works; pair it with manual saving.
- **Permissions prompts:** Safari is stricter about host access; you may need to
  re-grant `suno.com` access after each launch while testing unsigned.

## Reality check

For one person on a Mac, the converter + "Allow Unsigned Extensions" path works and
costs nothing. Shipping it to *others* means an Apple Developer account, signing, and
App Store (or notarized) distribution — which is why this stays docs-only here.

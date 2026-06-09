# Screenshots & demo GIF — shot list

The README references the images below. They aren't included because they have to be
captured from a live, logged-in Suno session. Drop your files into `docs/img/` using
**exactly these filenames** and the README will render them with no further edits.

> Tip: capture in a **separate Chrome profile** and crop out any account/email/avatar
> details before committing. Keep images reasonably small (PNGs < ~400 KB).

| File | What to capture | Where it appears |
| :--- | :--- | :--- |
| `docs/img/demo.gif` | A short (10–20 s) loop: load a queue → click **Start** → a submission fills the form and clicks Create → a WAV lands in the download bar. | Top of README |
| `docs/img/install.png` | `chrome://extensions` with Developer mode ON and the **Load unpacked** dialog or the loaded card. | Install section |
| `docs/img/popup.png` | The extension popup with a queue loaded and the **Organize downloads** section expanded. | Use section |
| `docs/img/options.png` | The Options page (right-click extension → Options) showing the selector/timing fields. | Options section |

## Making the GIF

Any screen recorder works. Two easy routes:

- **macOS:** `Cmd-Shift-5` to record a region → save `.mov` → convert:
  ```bash
  # needs ffmpeg + gifski (brew install ffmpeg gifski)
  ffmpeg -i demo.mov -vf "fps=12,scale=900:-1:flags=lanczos" -f yuv4mpegpipe - \
    | gifski -o docs/img/demo.gif -
  ```
- **Cross-platform:** record with OBS / ScreenToGif (Windows) / Peek (Linux) and export directly to GIF.

Aim for ≤ ~6 MB so it loads quickly on GitHub.

# Contributing

Thanks for helping keep Suno Batch Runner working. The single most valuable contribution is **updated selectors** when Suno changes its UI — that's what breaks for everyone, all at once.

## Reporting a broken selector

Open an issue with:

1. **What stopped working** (e.g. "Create button no longer clicks", "no WAVs download").
2. **The new visible text / `aria-label` / `placeholder`** of the affected element. Right-click it → **Inspect** and copy the relevant attribute.
3. Your browser + version, and the Suno model/mode you were using.

If you already found the fix, even better — see below.

## Fixing it yourself (usually no real coding)

Everything brittle lives in the **`CONFIG`** block at the top of [`content.js`](content.js), or can be set on the **Options page** (no code). You generally don't touch the logic.

- Add the new wording to the matching `CONFIG` list (e.g. `createButtonText: ["Create", "Generate"]`).
- Or paste a CSS selector into the matching `override.*Selector` field — overrides win.
- Reload the extension card (`chrome://extensions` → ↻) and reload the Suno tab.

See the **"When Suno changes its UI"** section of the [README](README.md) for the full walkthrough and field map.

## Pull requests

- Keep changes **additive and backward-compatible**. Defaults should reproduce existing behavior; new behavior should be opt-in.
- Don't move logic into `CONFIG` or selectors into logic — the split is deliberate.
- Run a quick syntax check on any JS you touch: `node --check content.js` (and the other files).
- Update [`CHANGELOG.md`](CHANGELOG.md) and bump the `version` in `manifest.json` for user-facing changes.
- Test in a **separate Chrome profile** against a live `suno.com/create` before submitting.

## Scope / non-goals

- This is a **personal automation helper**, not a service. It intentionally has no accounts, telemetry, or remote calls.
- It does not bypass Suno's plan limits or paywalls; WAV export still requires a paid plan.
- Please don't add anything that increases request rate or looks like a denial-of-service against Suno.

## Code of conduct

Be kind and constructive. Assume good faith.

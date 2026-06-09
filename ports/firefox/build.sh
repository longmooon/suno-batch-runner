#!/usr/bin/env bash
# Assembles the Firefox build from the shared files in the repo root.
# Firefox-specific files (manifest.json, background.js, compat.js) are committed
# here and NOT overwritten. Run this again whenever you edit the shared files.
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$HERE/../.."

cp "$ROOT/content.js" "$ROOT/inject.js" "$ROOT/popup.js" "$ROOT/options.js" "$HERE/"
rm -rf "$HERE/icons" && cp -R "$ROOT/icons" "$HERE/icons"

# Load compat.js (chrome -> browser alias) before each page script.
sed 's#<script src="popup.js"></script>#<script src="compat.js"></script>\n  <script src="popup.js"></script>#' \
  "$ROOT/popup.html" > "$HERE/popup.html"
sed 's#<script src="options.js"></script>#<script src="compat.js"></script>\n  <script src="options.js"></script>#' \
  "$ROOT/options.html" > "$HERE/options.html"

echo "Firefox build assembled in: $HERE"
echo "Load it via about:debugging -> This Firefox -> Load Temporary Add-on -> pick manifest.json"

#!/usr/bin/env bash
# Build the store upload package (runtime files only).
# Usage: scripts/build-zip.sh [output.zip] [chrome|edge|firefox]
# Produces a zip with manifest.json at the archive root and no dev/tooling files.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

TARGET="${2:-chrome}"
OUT="${1:-image-download-batch.zip}"
# make OUT absolute
case "$OUT" in /*) : ;; *) OUT="$ROOT/$OUT" ;; esac

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

# --- runtime root files (fail if a required one is missing) ---
ROOT_FILES=(
  bg-entry.js background.js contextMenu.js filenameTokens.js downloadNaming.js
  downloadQueue.js imageProcess.js filterTools.js theme.js
  popup.html popup.css popup-features.css popup.js popup-bridge.js
  popup-queue.js popup-preview.js popup-tools.js popup-settings.js
  codecs.js offscreen.html offscreen.js zipWriter.js imageMetadata.js
  saveFolder.js saveFolder.html saveFolder-page.js siteAccess.js siteScripts.js
  popup-trust.js popup-access.js popup-discover.js popup-filters.js
  popup-export.js popup-ai.js popup-dialogs.js
  pageCrawler.js colorTools.js pdfWriter.js aiTools.js liveWatch.js pagePicker.js
  autoScroll.js inject.js imageScraper.js captureSelection.js sanitize.js
  welcome.html welcome.js
  icon16.png icon48.png icon128.png
)
for f in "${ROOT_FILES[@]}"; do
  [ -e "$f" ] || { echo "ERROR: required runtime file missing: $f" >&2; exit 1; }
  cp "$f" "$STAGE/"
done

node "$ROOT/scripts/make-manifest.cjs" "$TARGET" > "$STAGE/manifest.json"

# --- optional root assets (copy if present) ---
for f in onboarding_1.jpg onboarding_2.jpg onboarding_3.jpg onboarding_4.jpg; do
  [ -e "$f" ] && cp "$f" "$STAGE/" || true
done

# --- runtime directories ---
for d in _locales fonts external images codecs; do
  [ -d "$d" ] && cp -R "$d" "$STAGE/" || true
done

find "$STAGE" -name ".DS_Store" -delete 2>/dev/null || true

# validate manifest is parseable + read version
VERSION="$(node -e "process.stdout.write(JSON.parse(require('fs').readFileSync('$STAGE/manifest.json','utf8')).version)")"

rm -f "$OUT"
( cd "$STAGE" && zip -rqX "$OUT" . -x "*.DS_Store" )

echo "Built: $OUT ($TARGET)"
echo "Version: $VERSION"
echo "Files: $(unzip -l "$OUT" | tail -1 | awk '{print $2}')"

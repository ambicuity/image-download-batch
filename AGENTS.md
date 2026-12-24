# AGENTS.md — Image Download - Batch

## What this repo is

- **Chrome Extension (Manifest V3)** — the repo root IS the unpacked extension. Load it directly in `chrome://extensions`.
- **No build system** — there are no `package.json` scripts and no webpack config. All JavaScript is original, unminified source — readable and editable directly.
- **Node test suite, no bundler** — the tests under `docs/superpowers/tests/` run the *shipped* source through `node:vm` with Chrome/DOM doubles. `.github/workflows/publish.yml` runs them on every release tag.
- **All source is in the root** (not a `dist/` folder). `popup.js`, `background.js`, `inject.js`, etc. are plain ES2015+ JavaScript files.

## Entrypoints & architecture

- `manifest.json` — defines the service worker (`bg-entry.js`), popup (`popup.html`), content script (`inject.js`), and keyboard shortcut `Ctrl+Shift+Y` / `Cmd+Shift+Y`.
- `bg-entry.js` — service worker bootstrap; opens welcome.html on install, then loads the worker's files via `importScripts`. Firefox has no `importScripts`: `scripts/make-manifest.cjs` reads the list from this file for the Firefox manifest.
- `background.js` — service worker core; orchestrates downloads, messaging, storage, display mode (popup/sidePanel), and download filename shaping.
- `popup.html` + `popup.js` + `popup.css` + `popup-bridge.js` — popup UI and side-panel logic (preferences include `displayMode: sidePanel`).
- **Content scripts**
  - `inject.js` — injected when the popup scans a page, and registered by `siteScripts.js` for websites the user approved; highlights selected images, forwards page-to-extension messages.
  - `imageScraper.js` — injected on demand by the popup and context menu to collect images from the DOM (img, srcset, CSS backgrounds, SVGs, shadow DOM, lazy-loaded, meta tags, etc.).
  - `captureSelection.js` — area-screenshot helper injected on demand for side-panel mode.
- `filenameTokens.js` — resolves filename templates for custom download names.
- `downloadNaming.js` — shared download-naming helpers (`shapeDownloadFilename`, `resolveFinalName`, `inferImageExtension`, `resolveSubfolder`); used by both the worker and the context menu so every route names files identically.
- `contextMenu.js` — "Download all images on this page" right-click menu action.
- `downloadQueue.js` — batch download queue in the worker (limit, pause, retry, history). State is in `chrome.storage.session`; image bytes are in IndexedDB, or in memory for incognito.
- `imageProcess.js` — resize/convert and near-duplicate fingerprints; shared by the worker and the popup, so no DOM.
- `filterTools.js` — pure helpers: filter query, URL list, CSV, settings validation.
- `siteAccess.js`, `siteScripts.js`, `popup-access.js` — per-site access. The manifest has only `optional_host_permissions`; `activeTab` covers the page the popup is opened on. Call `SiteAccess.require(urls)` from the click, before anything is awaited: Firefox refuses later requests.
- `codecs.js` + `offscreen.html`/`offscreen.js` + `codecs/` — AVIF/JPEG XL encoding and HEIC/TIFF/JPEG XL decoding. Runs in the offscreen page in Chrome and in the calling page in Firefox. Files in `codecs/` are vendored and unmodified.
- `imageMetadata.js` — reads, removes and carries over EXIF, XMP, IPTC and Content Credentials.
- `zipWriter.js`, `pdfWriter.js` — streaming writers; `saveFolder.js` writes into a chosen folder.
- `pageCrawler.js`, `liveWatch.js`, `pagePicker.js` — injected on demand for gallery links, live updates and picking.
- `colorTools.js`, `aiTools.js` — pure helpers for the colour filter and the browser's built-in model.
- `popup-discover.js`, `popup-filters.js`, `popup-trust.js`, `popup-export.js`, `popup-ai.js`, `popup-dialogs.js` — popup features. Tools register themselves with `PopupTools.register()`.
- `autoScroll.js` — injected on demand to load infinite feeds.
- `popup-tools.js`, `popup-queue.js`, `popup-preview.js`, `popup-settings.js`, `popup-features.css`, `theme.js` — popup features; they use the `ImageBatch` object that `popup.js` exposes.
- `sanitize.js` — filename sanitizer for filesystem-safe names.
- `welcome.html` + `welcome.js` — onboarding page shown on first install.
- `733.js` — vendored JSZip library. No longer used or packaged; `zipWriter.js` replaced it.

## How to verify changes

Run the automated suite first — it needs no browser and no build step:

```sh
node --test docs/superpowers/tests/bug-regressions.test.cjs
node --test docs/superpowers/tests/bug-regressions-3.test.cjs
node --test docs/superpowers/tests/features.test.cjs
node --test docs/superpowers/tests/core.test.cjs
for t in dedupeUrls filenameTokens flattenDedupeImages upgradeToLargest; do
  node "docs/superpowers/tests/$t.test.cjs"
done
```

The `bug-regressions*.test.cjs` files are `node --test` suites; the four helper suites are plain scripts that exit non-zero on failure. CI runs exactly these commands.

The end-to-end suite runs the unpacked extension in a real Chromium against a local site. It needs Playwright, installed outside the repo; see the header of `docs/superpowers/tests/e2e/harness.cjs`. CI does not run it.

```sh
NODE_PATH=/some/dir/node_modules node --test docs/superpowers/tests/e2e/*.test.cjs
```

Most suites run on a copy of the extension with all websites approved, because a script cannot answer Chrome's permission question; `access.test.cjs` uses the real manifest. Set `SAMPLES` to a folder with `a.heic`, `c2pa.jpg` and `c2pa.png` for the tests that need real files, and `FIREFOX_PATH` (plus `puppeteer-core`) for `firefox.test.cjs`.

Then check the extension in Chrome:

1. Open Chrome → `chrome://extensions` → enable **Developer mode**.
2. Click **Load unpacked** and select this directory.
3. Test the popup via the toolbar icon or the keyboard shortcut.

A new root-level runtime script must be added to `ROOT_FILES` in `scripts/build-zip.sh`, otherwise the published package is missing it.

## Localization

- `manifest.json` uses `__MSG_appName__` / `__MSG_appDesc__`.
- HTML elements use `messagesKey` attributes for runtime localization.
- Translations live in `_locales/<lang>/messages.json` (54 languages).

## Quirks & gotchas

- `733.js.LICENSE.txt` is the JSZip license file and must be kept alongside `733.js`.
- `.gitignore` excludes `*.zip`, `*.pem`, and packaging artifacts. If you build a release package, keep those files out of git.

## External dependencies

- jQuery 3.7.1 and jQuery UI are vendored in `external/` and loaded by `popup.html`.
- `codecs/` holds WebAssembly image codecs; versions and licences are in `codecs/README.md`.
- `sanitize.js` is a self-contained original filename sanitizer.
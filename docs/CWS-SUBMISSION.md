# Chrome Web Store — Submission Readiness

Reference for publishing **Image Download - Batch** (Manifest V3, v1.1.0) to the
Chrome Web Store. Copy the text below into the dashboard's **Privacy practices**
tab; it matches the permissions in `manifest.json`.

## Single purpose
> Discover, preview, filter, and batch-download images from any web page.

Everything in the extension serves that one purpose.

## Permission justifications (paste into the dashboard)

| Permission | Justification |
|---|---|
| `activeTab` | Reading the images of the page on which the user opens the extension. Also area capture: `captureVisibleTab` screenshots the current tab so the user can crop a region into an image. |
| `downloads` | Saving discovered images to the user's computer, individually or as a ZIP. |
| `scripting` | Injecting the image scraper into the active tab to find images (`<img>`, `srcset`, `<picture>`, CSS backgrounds, SVG, shadow DOM, lazy-loaded, `og:image`, video posters, etc.), and the area-capture overlay. |
| `storage` | Persisting the user's download options and UI preferences locally. |
| `sidePanel` | Optional side-panel display mode for persistent access while browsing. |
| `contextMenus` | The right-click "Download all images on this page" action. |
| `offscreen` | Image conversion with WebAssembly codecs (AVIF, JPEG XL, HEIC), which a service worker cannot load. |
| `optional_host_permissions: http://*/*, https://*/*` | Not granted at installation. The user is asked when a feature has to read image files from the websites that host them (convert, resize, ZIP, compare, colours, origin check) or linked pages. The sites are not known in advance. All processing is local — no data leaves the browser. |

**Remote code:** No. All JavaScript and WebAssembly ships in the package (jQuery and the codecs in `codecs/` are vendored). The CSP allows `'wasm-unsafe-eval'` for those codecs only.

**Data usage:** Collects none of the listed data types. Certify all three
statements (no selling, no unrelated use, no creditworthiness use).
Privacy policy: `PRIVACY-POLICY.md` (publish it at a public URL for the dashboard field).

## Privacy
- 100% local. No external servers, no analytics, no tracking, no account.
- State this in the dashboard privacy tab; the single-purpose + data-use answers
  should all be "does not collect user data".

## Known items a reviewer might flag (and the response)

1. **Broad optional host permissions** — nothing is granted at installation; each
   request follows a click and names the sites, or asks for all sites when more
   than eight are needed.
2. **WebAssembly** — unmodified builds of libavif, libjxl and libheif; sources and
   versions are listed in `codecs/README.md`.
3. **`.LICENSE.txt` files** — kept next to bundled JS for third-party license
   compliance; do not delete.

## Pre-submission checklist
- [x] `update_url` removed from manifest (CWS rejects it in uploaded packages)
- [x] `version` = 1.1.0
- [x] Unused `declarativeNetRequest` permission removed
- [x] `activeTab` declared (required for area capture)
- [x] 16 / 48 / 128 px icons declared
- [x] No inline scripts / inline event handlers (CSP-clean)
- [ ] Store listing assets: screenshots (1280×800 or 640×400), small promo tile
      (440×280), detailed description
- [ ] Privacy practices tab completed (no data collection)
- [ ] ZIP the extension root **excluding** `docs/`, `.git`, `*.zip`, `*.pem`,
      and other non-runtime files before upload

## Packaging note
`.gitignore` already excludes `*.zip` / `*.pem`. When building the upload ZIP,
exclude `docs/` (specs + Node tests) and any dev-only files — they are not needed
at runtime and only inflate the package.

# Image Download - Batch

> Discover, filter, and batch download every image on any web page.

## Features

- **Smart Image Discovery** — Finds images from `<img>` tags, CSS backgrounds, `srcset`, SVGs, shadow DOM, and lazy-loaded content
- **Advanced Filters** — Filter by size, file type, or URL pattern. Sort and select exactly what you need
- **Batch Download** — Download images individually or as a ZIP archive with custom file naming
- **Image Conversion** — Write JPEG, PNG, WebP, AVIF and JPEG XL; read HEIC and TIFF too
- **Side Panel Mode** — Use as a popup or dock it in Chrome's side panel for persistent access
- **Auto-Scroll & Multi-Tab** — Load infinite feeds, scan several selected tabs, or paste a list of image URLs
- **Near-Duplicate Detection** — Keep only the largest copy of each picture
- **Download Queue** — Pause, resume, cancel and retry; batches continue after the popup closes
- **Resize, Quality & Presets** — Limit the longest side, set the quality, and save option sets by name
- **CSV / JSON Export** — List images with alt text, dimensions, size and source page
- **More Ways to Find Images** — Live updates, clicking images on the page, following gallery links and next pages, a colour filter, and rules for single websites
- **One-File Exports** — PDF, comic archive (CBZ) and contact sheet
- **Your Folder** — Save straight into a folder you choose (Chrome and Edge)
- **On-Device AI** — Find images by description, write file names and alt text, group by subject, read text. Uses the browser's built-in model, where available; nothing is uploaded
- **Origin & Licence** — Shows creator, copyright, licence and Content Credentials, warns before a conversion removes them, and can remove private details such as location. Credentials are detected, not verified
- **Asks for Access** — No website access at installation; the browser asks when a feature needs it
- **Themes** — Dark, light, or match the system
- **Private** — Images are processed in your browser. No tracking, no analytics. Only the optional Google image search sends an image address anywhere, and it asks first

## Installation

1. Clone or download this repository
2. Open `chrome://extensions` in Chrome
3. Enable **Developer mode** (top right)
4. Click **Load unpacked** and select this directory
5. Click the extension icon or press `Ctrl+Shift+Y` (Mac: `⌘⇧Y`)

### Other browsers

```sh
scripts/build-zip.sh edge.zip edge
scripts/build-zip.sh firefox.zip firefox
```

Firefox 140 or later: open `about:debugging`, choose **This Firefox → Load
Temporary Add-on** and select the ZIP. Saving into a chosen folder is not
available there.

## Keyboard Shortcut

| Platform | Shortcut |
|----------|----------|
| Windows/Linux | `Ctrl + Shift + Y` |
| macOS | `⌘ + Shift + Y` |

## Privacy

This extension processes everything locally in your browser. It does not:
- Send any data to external servers, except an image address when you choose Google image search
- Include analytics or tracking
- Require an account or login

## Author

**Ritesh Rana**
- Email: contact@riteshrana.engineer
- Support: [Buy Me a Coffee](https://buymeacoffee.com/ritesh.rana)

## License

MIT License. See [LICENSE](LICENSE) for details. © Ritesh Rana

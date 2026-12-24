# Privacy Policy — Image Download - Batch

_Last updated: 2026-12-24_

**Image Download - Batch** ("the extension") is designed to work entirely on
your own device. Your privacy is simple because the extension collects nothing.

## What we collect

**Nothing.** The extension does not collect, transmit, store on any server, sell,
or share any personal or usage data. There are no analytics, no trackers, no
accounts, and no external network calls made by the extension to any server we
control.

## How the extension works

- The extension has no access to any website when you install it. Opening it
  gives it access to the current page only. When a feature needs another website,
  for example to convert images it hosts, your browser asks you first. You can
  withdraw this under **Preferences → Remove website access**.
- To find images, the extension reads the content of the web page you are
  currently viewing (image URLs from tags, CSS, `srcset`, etc.). This happens
  **locally in your browser** and only when you use the extension.
- When you choose to download images, they are saved directly to your computer
  using Chrome's download mechanism.
- Your preferences (such as download options and the "prefer full resolution"
  toggle) are stored **locally** using Chrome's `storage` API and never leave
  your device.

- If you turn on **Skip already downloaded**, the extension keeps a list of
  one-way hashes of the images you saved, on your device only. It does not
  contain the addresses themselves, nothing is added from incognito windows, and
  you can delete it with **Preferences → Clear download history**.
- Converting, resizing, comparing, sorting by colour, checking the origin of
  images, and checking file sizes, download
  the images from the website that hosts them, as your browser already does when
  it shows the page.

- **Follow gallery links** and **Follow next pages** open the linked pages of the
  same website in the background, as your browser would if you clicked them, with
  your sign-in for that website. This happens only when you choose the tool.
- **On-device AI** tools use the language model built into your browser. Images
  and answers stay on your computer. The browser downloads the model itself, once,
  and the extension asks you before that.
- If you choose a folder to save in, the extension stores a reference to that
  folder on your device. It writes new files there and does not read other files.
- Rules you set for a website are stored locally with your preferences.

The image URLs and page content the extension reads are used only to display and
download images for you. They are never sent to us, and they are sent to a third
party in one case only, when you ask for it:

- **Reverse Image Search by Google** opens Google Images and sends it the web
  address of the image you chose. The extension asks for your agreement the
  first time. Google's own privacy policy applies to that search.

## Permissions

The extension requests only the permissions needed to find and download images
(active tab, downloads, scripting, storage, side panel, context menu, and an
offscreen page in which image formats are converted). The active-tab permission
lets it read the page on which you open it, and screenshot the visible tab when
you choose area capture. Access to other websites is optional and requested when
it is needed.
All processing is local.

## Third-party services

The extension does not integrate any third-party analytics, advertising, or data
services. The only third party it can contact is Google, for the image search
described above.

## Changes

If this policy changes, the updated version will be posted at this same location
with a new "last updated" date.

## Contact

Questions? Contact the developer, Ritesh Rana, at
**contact@riteshrana.engineer**.

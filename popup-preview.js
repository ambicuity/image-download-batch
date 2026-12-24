/*
 * popup-preview.js — large preview with arrow-key navigation, "copy image",
 * and the one-time consent for the Google image search.
 */
(function () {
  'use strict';

  const SEARCH_CONSENT_KEY = 'imgdl_searchConsent';
  const byId = id => document.getElementById(id);
  const dialog = byId('previewDialog');
  let images = [];
  let position = 0;

  const current = () => images[position];

  function render() {
    const image = current();
    const isSelected = ImageBatch.state.selectedUrls.has(image.url);
    byId('previewImage').src = image.url;
    byId('previewImage').alt = image.alt || '';
    byId('previewTitle').textContent = ImageBatch.describeImage(image);
    byId('previewInfo').textContent = [
      (position + 1) + ' of ' + images.length,
      image.w && image.h ? image.w + ' × ' + image.h : '',
      ImageBatch.getExtension(image.url),
      image.bytes == null ? '' : FilterTools.formatBytes(image.bytes)
    ].filter(Boolean).join(' · ');
    byId('previewSelect').textContent = isSelected ? 'Deselect' : 'Select';
    byId('previewSelect').setAttribute('aria-pressed', String(isSelected));
    document.dispatchEvent(new CustomEvent('imagebatch:previewed', { detail: image }));
  }

  function move(step) {
    position = (position + step + images.length) % images.length;
    render();
  }

  function open(url) {
    images = ImageBatch.getVisible();
    position = Math.max(0, images.findIndex(image => image.url === url));
    if (!images.length) return;
    render();
    dialog.showModal();
  }

  /** Clipboards accept PNG only, so other formats are converted. */
  async function copyImage() {
    try {
      await SiteAccess.require([current().url]);
      const png = ImageBatch.fetchBlob(current().url).then(blob => {
        if (!blob) throw new Error('The image could not be loaded.');
        return blob.type === 'image/png' ? blob : rasterize(blob);
      });
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
      ImageBatch.showMessage('Image copied.');
    } catch (error) {
      ImageBatch.showMessage('Could not copy the image: ' + error.message);
    }
  }

  /** Draw the loaded preview, which also works for SVG. */
  async function rasterize(blob) {
    if (blob.type !== 'image/svg+xml') return ImageProcess.transformImageBlob(blob, { format: 'png' });
    const url = URL.createObjectURL(blob);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      const canvas = new OffscreenCanvas(image.naturalWidth || 512, image.naturalHeight || 512);
      canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
      return await canvas.convertToBlob({ type: 'image/png' });
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  globalThis.ImagePreview = { rasterize };
  ImageBatch.previewedUrl = () => (dialog.open && current() ? current().url : '');

  document.addEventListener('imagebatch:preview', event => open(event.detail));
  byId('previewPrevious').addEventListener('click', () => move(-1));
  byId('previewNext').addEventListener('click', () => move(1));
  byId('previewClose').addEventListener('click', () => dialog.close());
  byId('previewCopy').addEventListener('click', copyImage);
  byId('previewDownload').addEventListener('click', () => ImageBatch.downloadImage(current()));
  byId('previewSelect').addEventListener('click', () => {
    ImageBatch.setSelected(current(), !ImageBatch.state.selectedUrls.has(current().url), false);
    render();
  });
  dialog.addEventListener('keydown', event => {
    if (event.key === 'ArrowLeft') move(-1);
    else if (event.key === 'ArrowRight') move(1);
    // The page-wide C / E / Ctrl+A shortcuts act on the grid behind the dialog.
    event.stopPropagation();
  });

  // --- Google search consent ------------------------------------------------

  let hasConsent = false;
  let pendingSearch = null;
  chrome.storage.local.get(SEARCH_CONSENT_KEY, found => { hasConsent = !!(found && found[SEARCH_CONSENT_KEY]); });

  document.addEventListener('imagebatch:search', event => {
    if (hasConsent) return;
    event.preventDefault();
    pendingSearch = event.detail;
    byId('searchConsent').showModal();
  });
  byId('searchConsentCancel').addEventListener('click', () => byId('searchConsent').close());
  byId('searchConsentAccept').addEventListener('click', () => {
    hasConsent = true;
    chrome.storage.local.set({ [SEARCH_CONSENT_KEY]: true });
    byId('searchConsent').close();
    if (pendingSearch) pendingSearch();
    pendingSearch = null;
  });
})();

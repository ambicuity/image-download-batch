/*
 * popup-trust.js — where an image comes from: creator, copyright, licence and
 * Content Credentials (C2PA). Credentials are detected, not verified: that
 * would need the signers' certificates.
 */
(function () {
  'use strict';

  const HEAD_BYTES = 131072;
  const { say, plural, setBusy, NETWORK_CONCURRENCY } = PopupTools;
  const byId = id => document.getElementById(id);
  const known = new Map();

  /** The start of a file holds the information in every format but WebP and HEIC/AVIF. */
  async function readStart(url) {
    if (url.startsWith('data:')) return new Uint8Array(await (await ImageBatch.fetchBlob(url)).arrayBuffer());
    const response = await fetch(url, { headers: { range: 'bytes=0-' + (HEAD_BYTES - 1) }, signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const start = new Uint8Array(await response.arrayBuffer());
    const needsAll = response.status === 206 && ['webp', 'bmff'].includes(ImageMetadata.formatOf(start));
    return needsAll ? new Uint8Array(await (await fetch(url)).arrayBuffer()) : start;
  }

  /** @returns {Promise<object>} what ImageMetadata.read() found; each image is read once */
  function inspect(url) {
    if (!known.has(url)) {
      known.set(url, readStart(url).then(ImageMetadata.read).catch(error => { known.delete(url); throw error; }));
    }
    return known.get(url);
  }

  const webAddress = text => { try { const url = new URL(text); return /^https?:$/.test(url.protocol) ? url.href : ''; } catch (error) { return ''; } };

  /** Values for the CSV and JSON lists; the page's own statement fills the gaps. */
  function columns(image) {
    const file = image.trust || {};
    const page = image.pageLicense || {};
    return {
      creator: file.creator || page.creator || '', copyright: file.copyright || page.copyright || '',
      license: file.license || page.license || '',
      contentCredentials: image.trust ? (image.trust.credentials ? 'present' : 'none') : ''
    };
  }

  function remember(image, trust) {
    image.trust = trust;
    image.credentials = trust.credentials;
  }

  async function checkAll() {
    const images = ImageBatch.getVisible();
    await SiteAccess.require(images.map(image => image.url));
    let read = 0;
    const results = await ImageBatch.mapWithConcurrency(images, NETWORK_CONCURRENCY, async image => {
      setBusy('Checking origin… ' + (++read) + ' of ' + images.length);
      remember(image, await inspect(image.url));
      return true;
    });
    setBusy('');
    ImageBatch.renderImages();
    const signed = images.filter(image => image.credentials).length;
    const owned = images.filter(image => { const c = columns(image); return c.creator || c.copyright || c.license; }).length;
    const unread = results.filter(result => !result).length;
    say(plural(signed, 'image') + ' with Content Credentials, ' + owned + ' with creator or licence details.' +
      (unread ? ' ' + plural(unread, 'image') + ' could not be read.' : ''));
  }

  // --- preview ------------------------------------------------------------------------

  function row(label, value) {
    const term = document.createElement('dt');
    const detail = document.createElement('dd');
    term.textContent = label;
    const address = webAddress(value);
    if (address) {
      detail.append(Object.assign(document.createElement('a'), { href: address, textContent: address, target: '_blank', rel: 'noopener noreferrer' }));
    } else detail.textContent = value;
    return [term, detail];
  }

  function describe(credentials) {
    return [
      'Present' + (credentials.generator ? ', written by ' + credentials.generator : ''),
      credentials.isAiMade ? 'says AI was used to make it' : '', 'signature not checked'
    ].filter(Boolean).join('; ') + '.';
  }

  function showDetails(image) {
    const values = columns(image);
    const trust = image.trust || {};
    byId('previewDetails').replaceChildren(...[
      ['Creator', values.creator], ['Copyright', values.copyright], ['Licence', values.license],
      ['Camera', trust.camera], ['Location', trust.hasLocation ? 'This file contains the place it was taken.' : ''],
      ['Content Credentials', trust.credentials ? describe(trust.credentials) : ''],
      ['Caption', image.aiCaption], ['Text in image', image.aiText]
    ].filter(([, value]) => value).flatMap(([label, value]) => row(label, value)));
  }

  document.addEventListener('imagebatch:previewed', async ({ detail: image }) => {
    showDetails(image);
    if (image.trust || (await SiteAccess.missing([image.url])).length) return;
    try {
      remember(image, await inspect(image.url));
    } catch (error) {
      return; // The preview itself already shows that the image cannot be loaded.
    }
    if (ImageBatch.previewedUrl() === image.url) showDetails(image);
  });

  PopupTools.register({ trust: checkAll });
  globalThis.ImageTrust = { inspect, columns, showDetails };
})();

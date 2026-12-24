/*
 * imageProcess.js — resizing, re-encoding and near-duplicate detection.
 * Shared by the popup (ZIP, copy, duplicates) and the service worker (queue),
 * so it relies on OffscreenCanvas and never on the DOM.
 */
(function () {
  'use strict';

  const DEFAULT_QUALITY = 92;
  const HASH_WIDTH = 9;
  const HASH_HEIGHT = 8;
  const NEAR_DUPLICATE_BITS = 6;
  const MAX_COLOR_DISTANCE = 24;
  const MAX_ASPECT_DIFFERENCE = 0.05;
  const ENCODABLE = ['image/jpeg', 'image/png', 'image/webp', 'image/avif'];
  const BASE64_CHUNK = 0x8000;
  const WEBP_HEADER_BYTES = 64;

  /** Fit inside maxSize x maxSize, keeping the aspect ratio. Never enlarges. */
  function computeTargetSize(width, height, maxSize) {
    const longest = Math.max(width, height);
    if (!(maxSize > 0) || longest <= maxSize) return { width, height };
    const scale = maxSize / longest;
    return {
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale))
    };
  }

  function normalizeQuality(quality) {
    const value = Number(quality);
    if (!Number.isFinite(value) || value <= 0) return DEFAULT_QUALITY / 100;
    return Math.min(100, Math.max(1, value)) / 100;
  }

  /** Re-drawing keeps one frame only, so animated files must be left alone. */
  async function isAnimatable(blob) {
    if (blob.type === 'image/gif') return true;
    if (blob.type !== 'image/webp') return false;
    const header = new Uint8Array(await blob.slice(0, WEBP_HEADER_BYTES).arrayBuffer());
    return String.fromCharCode(...header).includes('ANIM');
  }

  /** Decode with the browser, or with a bundled codec for formats it cannot read. */
  async function openImage(blob) {
    try {
      return await createImageBitmap(blob);
    } catch (error) {
      const head = new Uint8Array(await blob.slice(0, WEBP_HEADER_BYTES).arrayBuffer());
      if (!globalThis.Codecs || !Codecs.canDecode(Codecs.sniff(head))) throw error;
      return createImageBitmap(await Codecs.decode(blob));
    }
  }

  async function encodeCanvas(canvas, mime, quality) {
    const format = mime.slice('image/'.length);
    if (globalThis.Codecs && Codecs.canEncode(format)) {
      const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      return Codecs.encode(pixels, format, Math.round(normalizeQuality(quality) * 100));
    }
    const output = await canvas.convertToBlob({ type: mime, quality: normalizeQuality(quality) });
    if (output.type !== mime) throw new Error('This browser cannot create ' + mime + ' files.');
    return output;
  }

  function drawToCanvas(bitmap, size, mime) {
    const canvas = new OffscreenCanvas(size.width, size.height);
    const context = canvas.getContext('2d');
    if (mime === 'image/jpeg') {
      // JPEG has no alpha channel: transparent pixels would turn black.
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, size.width, size.height);
    }
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, size.width, size.height);
    return canvas;
  }

  /**
   * Convert and/or shrink an image. Returns the same blob when there is
   * nothing to do; throws when the browser cannot decode the image.
   * @param {Blob} blob
   * @param {{format?: string, quality?: number, maxSize?: number}} options
   *   format is 'jpeg' | 'png' | 'webp' | 'avif' | 'jxl', or '' to keep the source format
   */
  async function transformImageBlob(blob, options) {
    const { format = '', quality = DEFAULT_QUALITY, maxSize = 0 } = options || {};
    if (!format && (!maxSize || blob.type === 'image/svg+xml' || await isAnimatable(blob))) return blob;
    const bitmap = await openImage(blob);
    try {
      const size = computeTargetSize(bitmap.width, bitmap.height, maxSize);
      if (!format && size.width === bitmap.width && size.height === bitmap.height) return blob;
      const kept = ENCODABLE.includes(blob.type) ? blob.type : 'image/png';
      const mime = format ? 'image/' + format : kept;
      const canvas = drawToCanvas(bitmap, size, mime);
      return await encodeCanvas(canvas, mime, quality);
    } finally {
      bitmap.close();
    }
  }

  /**
   * Everything a download may do to an image: convert, shrink, and remove or
   * keep the information stored in the file.
   * @param {Blob} blob
   * @param {{format?: string, quality?: number, maxSize?: number, metadata?: 'keep'|'remove'}} options
   * @returns {Promise<{blob: Blob, note: string}>}
   */
  async function processImage(blob, options) {
    const { metadata = 'keep' } = options || {};
    const output = await transformImageBlob(blob, options);
    if (metadata !== 'remove' && output === blob) return { blob, note: '' };
    const bytes = new Uint8Array(await output.arrayBuffer());
    if (metadata === 'remove') {
      const stripped = ImageMetadata.strip(bytes);
      if (stripped) return { blob: new Blob([stripped], { type: output.type }), note: '' };
      // A freshly encoded file has nothing to remove.
      return { blob: output, note: output === blob ? 'Metadata cannot be removed from this format.' : '' };
    }
    const source = new Uint8Array(await blob.arrayBuffer());
    if (!['jpeg', 'png', 'webp'].includes(ImageMetadata.formatOf(bytes))) return { blob: output, note: '' };
    const bitmap = await createImageBitmap(output);
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return { blob: new Blob([ImageMetadata.carryOver(source, bytes, size)], { type: output.type }), note: '' };
  }

  /** Service workers have no URL.createObjectURL, so downloads need a data: URL. */
  async function blobToDataUrl(blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const chunks = [];
    for (let i = 0; i < bytes.length; i += BASE64_CHUNK) {
      chunks.push(String.fromCharCode(...bytes.subarray(i, i + BASE64_CHUNK)));
    }
    return 'data:' + (blob.type || 'application/octet-stream') + ';base64,' + btoa(chunks.join(''));
  }

  /**
   * Difference hash plus mean colour of a 9x8 RGBA thumbnail. The colour keeps
   * flat images (which all share one hash) from being treated as duplicates.
   */
  function fingerprintFromPixels(data) {
    const luma = [];
    const sum = [0, 0, 0];
    for (let i = 0; i < HASH_WIDTH * HASH_HEIGHT; i++) {
      const [r, g, b] = [data[i * 4], data[i * 4 + 1], data[i * 4 + 2]];
      sum[0] += r; sum[1] += g; sum[2] += b;
      luma.push(0.299 * r + 0.587 * g + 0.114 * b);
    }
    const bits = [];
    for (let y = 0; y < HASH_HEIGHT; y++) {
      for (let x = 0; x < HASH_WIDTH - 1; x++) {
        // A 1-level margin stops compression noise flipping bits in flat areas.
        bits.push(luma[y * HASH_WIDTH + x] > luma[y * HASH_WIDTH + x + 1] + 1 ? 1 : 0);
      }
    }
    return { bits, color: sum.map(value => value / (HASH_WIDTH * HASH_HEIGHT)) };
  }

  async function fingerprintBlob(blob) {
    const bitmap = await openImage(blob);
    try {
      const canvas = new OffscreenCanvas(HASH_WIDTH, HASH_HEIGHT);
      const context = canvas.getContext('2d', { willReadFrequently: true });
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, HASH_WIDTH, HASH_HEIGHT);
      context.imageSmoothingQuality = 'high';
      context.drawImage(bitmap, 0, 0, HASH_WIDTH, HASH_HEIGHT);
      const { data } = context.getImageData(0, 0, HASH_WIDTH, HASH_HEIGHT);
      return { ...fingerprintFromPixels(data), width: bitmap.width, height: bitmap.height };
    } finally {
      bitmap.close();
    }
  }

  function isNearDuplicate(a, b) {
    const aspectA = a.width / a.height;
    const aspectB = b.width / b.height;
    if (Math.abs(aspectA - aspectB) / Math.max(aspectA, aspectB) > MAX_ASPECT_DIFFERENCE) return false;
    if (Math.hypot(...a.color.map((value, i) => value - b.color[i])) > MAX_COLOR_DISTANCE) return false;
    return a.bits.filter((bit, i) => bit !== b.bits[i]).length <= NEAR_DUPLICATE_BITS;
  }

  /**
   * Smaller copies of an image that is also present at a larger size.
   * @param {Array<{url: string, width: number, height: number, bits: number[], color: number[]}>} items
   * @returns {string[]} URLs that can be dropped; the largest copy is kept
   */
  function findRedundantCopies(items) {
    const largestFirst = [...items].sort((a, b) => b.width * b.height - a.width * a.height);
    const kept = [];
    const redundant = [];
    largestFirst.forEach(item => {
      if (kept.some(other => isNearDuplicate(other, item))) redundant.push(item.url);
      else kept.push(item);
    });
    return redundant;
  }

  const api = {
    DEFAULT_QUALITY, computeTargetSize, normalizeQuality, openImage, transformImageBlob, processImage, blobToDataUrl,
    fingerprintFromPixels, fingerprintBlob, findRedundantCopies
  };
  globalThis.ImageProcess = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();

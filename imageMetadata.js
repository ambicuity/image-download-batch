/*
 * imageMetadata.js — reads, removes and carries over the information stored
 * inside image files: EXIF, XMP, IPTC and Content Credentials (C2PA).
 * Works on bytes only, so it runs in the worker and in Node. Every offset
 * comes from an untrusted file and is checked before use.
 */
(function () {
  'use strict';

  const XMP_JPEG = 'http://ns.adobe.com/xap/1.0/\0';
  const XMP_PNG = 'XML:com.adobe.xmp';
  const C2PA_BOX = 'd8fec3d61b0e483c92975828877ec481';
  const EXIF_TAGS = { 0x010f: 'make', 0x0110: 'model', 0x0112: 'orientation', 0x013b: 'creator', 0x8298: 'copyright', 0x8825: 'gps' };
  const PNG_PRIVATE = ['tEXt', 'zTXt', 'iTXt', 'eXIf', 'tIME', 'caBX'];
  const WEBP_PRIVATE = ['EXIF', 'XMP ', 'C2PA'];
  const MAX_TEXT = 500;
  // Search patterns get slow on huge or hostile blocks; the fields used here come early.
  const MAX_XMP = 65536;

  const ascii = (bytes, from, to) => {
    let text = '';
    for (let i = from; i < Math.min(to, bytes.length); i++) text += String.fromCharCode(bytes[i]);
    return text;
  };
  const utf8 = bytes => new TextDecoder().decode(bytes);
  const encode = text => new TextEncoder().encode(text);
  const latin1 = text => Uint8Array.from(text, c => c.charCodeAt(0));
  const viewOf = bytes => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const clean = text => String(text || '').replace(/\0+$/, '').trim().slice(0, MAX_TEXT);

  function concat(parts) {
    const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    parts.reduce((at, part) => { out.set(part, at); return at + part.length; }, 0);
    return out;
  }

  function formatOf(bytes) {
    if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'jpeg';
    if (ascii(bytes, 0, 8) === '\x89PNG\r\n\x1a\n') return 'png';
    if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return 'webp';
    if (ascii(bytes, 4, 8) === 'ftyp') return 'bmff';
    return '';
  }

  // --- containers -------------------------------------------------------------

  /** Segments up to the end of the picture; what follows it (extra images, video) is left out. */
  function jpegParts(bytes) {
    const view = viewOf(bytes);
    const parts = [];
    let at = 2;
    while (at + 4 <= bytes.length) {
      if (bytes[at] !== 0xff) throw new Error('This JPEG file is damaged.');
      const marker = bytes[at + 1];
      if (marker === 0xff) { at++; continue; }
      if (marker === 0xd9) break;
      let end = Math.min(bytes.length, at + 2 + view.getUint16(at + 2));
      if (marker === 0xda) {
        while (end + 1 < bytes.length && !(bytes[end] === 0xff && bytes[end + 1] !== 0 && bytes[end + 1] !== 0xff &&
          !(bytes[end + 1] >= 0xd0 && bytes[end + 1] <= 0xd7))) end++;
        if (end + 1 >= bytes.length) end = bytes.length;
      }
      parts.push({ marker, start: at, body: at + 4, end });
      at = end;
    }
    return parts;
  }

  function pngParts(bytes) {
    const view = viewOf(bytes);
    const parts = [];
    for (let at = 8; at + 12 <= bytes.length;) {
      const end = at + 12 + view.getUint32(at);
      if (end > bytes.length) break;
      const type = ascii(bytes, at + 4, at + 8);
      parts.push({ type, start: at, body: at + 8, bodyEnd: end - 4, end });
      if (type === 'IEND') break;
      at = end;
    }
    return parts;
  }

  function webpParts(bytes) {
    const view = viewOf(bytes);
    const parts = [];
    for (let at = 12; at + 8 <= bytes.length;) {
      const size = view.getUint32(at + 4, true);
      const bodyEnd = at + 8 + size;
      if (bodyEnd > bytes.length) break;
      const end = Math.min(bytes.length, bodyEnd + (size & 1));
      parts.push({ type: ascii(bytes, at, at + 4), start: at, body: at + 8, bodyEnd, end });
      at = end;
    }
    return parts;
  }

  // --- raw blocks ----------------------------------------------------------------

  const pngText = body => {
    // iTXt: keyword, 0, compressed?, method, language, 0, translated keyword, 0, text
    let at = body.indexOf(0) + 3;
    at = body.indexOf(0, at) + 1;
    return utf8(body.subarray(body.indexOf(0, at) + 1));
  };

  function jpegBlocks(bytes) {
    const blocks = { c2pa: [] };
    jpegParts(bytes).forEach(({ marker, body, end }) => {
      if (marker === 0xe1 && ascii(bytes, body, body + 6) === 'Exif\0\0') blocks.exif = blocks.exif || bytes.subarray(body + 6, end);
      else if (marker === 0xe1 && ascii(bytes, body, body + XMP_JPEG.length) === XMP_JPEG) blocks.xmp = utf8(bytes.subarray(body + XMP_JPEG.length, end));
      else if (marker === 0xed) blocks.iptc = bytes.subarray(body, end);
      // Continuation segments repeat the 8-byte box header.
      else if (marker === 0xeb && ascii(bytes, body, body + 2) === 'JP') blocks.c2pa.push(bytes.subarray(body + (viewOf(bytes).getUint32(body + 4) > 1 ? 16 : 8), end));
    });
    return blocks;
  }

  function chunkBlocks(bytes, parts, names) {
    const blocks = { c2pa: [] };
    parts.forEach(({ type, body, bodyEnd }) => {
      const data = bytes.subarray(body, bodyEnd);
      if (type === names.exif) blocks.exif = ascii(data, 0, 6) === 'Exif\0\0' ? data.subarray(6) : data;
      else if (type === names.c2pa) blocks.c2pa.push(data);
      else if (type === 'XMP ') blocks.xmp = utf8(data);
      else if (type === 'iTXt' && ascii(data, 0, XMP_PNG.length) === XMP_PNG && data[XMP_PNG.length + 1] === 0) blocks.xmp = pngText(data);
    });
    return blocks;
  }

  function bmffBlocks(bytes) {
    const blocks = { c2pa: [] };
    const view = viewOf(bytes);
    for (let at = 0; at + 24 <= bytes.length;) {
      const size = view.getUint32(at) || bytes.length - at;
      if (ascii(bytes, at + 4, at + 8) === 'uuid') {
        const id = [...bytes.subarray(at + 8, at + 24)].map(b => b.toString(16).padStart(2, '0')).join('');
        if (id === C2PA_BOX) blocks.c2pa.push(bytes.subarray(at + 24, at + size));
      }
      if (size < 8) break;
      at += size;
    }
    // Following the item tables would need a full parser; the marker is distinctive.
    for (let i = 0; i + 10 < bytes.length; i++) {
      if (bytes[i] === 0x45 && ascii(bytes, i, i + 6) === 'Exif\0\0' && ['II*\0', 'MM\0*'].includes(ascii(bytes, i + 6, i + 10))) {
        blocks.exif = bytes.subarray(i + 6);
        break;
      }
    }
    return blocks;
  }

  function blocksOf(bytes) {
    const format = formatOf(bytes);
    if (format === 'jpeg') return jpegBlocks(bytes);
    if (format === 'png') return chunkBlocks(bytes, pngParts(bytes), { exif: 'eXIf', c2pa: 'caBX' });
    if (format === 'webp') return chunkBlocks(bytes, webpParts(bytes), { exif: 'EXIF', c2pa: 'C2PA' });
    if (format === 'bmff') return bmffBlocks(bytes);
    return { c2pa: [] };
  }

  // --- reading ---------------------------------------------------------------------

  /** Entries of the first EXIF directory as [tag, type, count, valueOffset]. */
  function exifEntries(tiff) {
    const isLittle = ascii(tiff, 0, 2) === 'II';
    if (!isLittle && ascii(tiff, 0, 2) !== 'MM') return { entries: [], isLittle };
    const view = viewOf(tiff);
    if (tiff.length < 14) return { entries: [], isLittle };
    const start = view.getUint32(4, isLittle);
    if (start + 2 > tiff.length) return { entries: [], isLittle };
    const count = view.getUint16(start, isLittle);
    const entries = [];
    for (let i = 0; i < count && start + 2 + (i + 1) * 12 <= tiff.length; i++) {
      const at = start + 2 + i * 12;
      entries.push({ tag: view.getUint16(at, isLittle), size: view.getUint32(at + 4, isLittle), at: at + 8 });
    }
    return { entries, isLittle, next: start + 2 + count * 12 };
  }

  function readExif(tiff) {
    const { entries, isLittle } = exifEntries(tiff);
    const view = viewOf(tiff);
    return Object.fromEntries(entries.filter(({ tag }) => EXIF_TAGS[tag]).map(({ tag, size, at }) => {
      const name = EXIF_TAGS[tag];
      if (name === 'orientation') return [name, view.getUint16(at, isLittle)];
      if (name === 'gps') return [name, true];
      const from = size > 4 ? view.getUint32(at, isLittle) : at;
      return [name, clean(utf8(tiff.subarray(from, Math.min(tiff.length, from + Math.min(size, MAX_TEXT)))))];
    }));
  }

  const unescapeXml = text => text.replace(/<[^>]*>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');

  function readXmp(whole) {
    const xmp = whole.slice(0, MAX_XMP);
    const element = name => (xmp.match(new RegExp('<' + name + '[^>]{0,500}>([\\s\\S]{0,4000}?)</' + name + '>')) || [])[1];
    const attribute = name => (xmp.match(new RegExp('\\s' + name + '\\s*=\\s*["\']([^"\']{0,2000})["\']')) || [])[1];
    const value = name => clean(unescapeXml(element(name) || attribute(name) || ''));
    const resource = (xmp.match(/<cc:license[^>]{0,500}rdf:resource\s*=\s*["']([^"']{0,2000})["']/) || [])[1];
    return {
      creator: value('dc:creator'), copyright: value('dc:rights'),
      license: clean(unescapeXml(resource || '')) || value('xmpRights:WebStatement') || value('plus:LicensorURL')
    };
  }

  function readIptc(bytes) {
    const text = {};
    for (let i = 0; i + 5 <= bytes.length;) {
      if (bytes[i] !== 0x1c || bytes[i + 1] !== 2) { i++; continue; }
      const size = (bytes[i + 3] << 8) | bytes[i + 4];
      const value = clean(utf8(bytes.subarray(i + 5, Math.min(bytes.length, i + 5 + size))));
      if (bytes[i + 2] === 80) text.creator = value;
      if (bytes[i + 2] === 116) text.copyright = value;
      i += 5 + size;
    }
    return text;
  }

  /** The CBOR text that follows a key, enough to name the software that signed. */
  function cborText(bytes, key) {
    const needle = latin1(key);
    for (let i = 0; i + needle.length + 2 < bytes.length; i++) {
      if (bytes[i] !== needle[0] || !needle.every((byte, k) => bytes[i + k] === byte)) continue;
      const at = i + needle.length;
      const head = bytes[at];
      const [from, size] = head === 0x78 ? [at + 2, bytes[at + 1]] : [at + 1, head - 0x60];
      if ((head >= 0x60 && head <= 0x77) || head === 0x78) return clean(utf8(bytes.subarray(from, from + size)));
    }
    return '';
  }

  function readCredentials(parts) {
    const bytes = concat(parts);
    const text = ascii(bytes, 0, bytes.length);
    if (!text.includes('c2pa')) return null;
    const info = text.indexOf('claim_generator_info');
    return {
      generator: cborText(bytes, 'claim_generator') || (info < 0 ? '' : cborText(bytes.subarray(info), 'name')),
      // "compositeWithTrainedAlgorithmicMedia" contains it in another case.
      isAiMade: /trainedAlgorithmicMedia/i.test(text)
    };
  }

  const REMOTE_MANIFEST = /\sdcterms:provenance\s*=\s*["'][^"']+["']/;

  /** Credentials can also be kept on a server, with only their address in the file. */
  const remoteCredentials = xmp => (xmp && REMOTE_MANIFEST.test(xmp) ? { generator: '', isAiMade: false } : null);

  /**
   * @param {Uint8Array} bytes
   * @returns {{creator: string, copyright: string, license: string, camera: string, orientation: number,
   *   hasLocation: boolean, credentials: ?{generator: string, isAiMade: boolean}}}
   */
  function read(bytes) {
    const blocks = blocksOf(bytes);
    const exif = blocks.exif ? readExif(blocks.exif) : {};
    const xmp = blocks.xmp ? readXmp(blocks.xmp) : {};
    const iptc = blocks.iptc ? readIptc(blocks.iptc) : {};
    const make = exif.make || '';
    const model = exif.model || '';
    return {
      creator: xmp.creator || iptc.creator || exif.creator || '',
      copyright: xmp.copyright || iptc.copyright || exif.copyright || '',
      license: xmp.license || '',
      camera: model.startsWith(make) ? model : (make + ' ' + model).trim(),
      orientation: exif.orientation || 1,
      hasLocation: !!exif.gps,
      credentials: (blocks.c2pa.length && readCredentials(blocks.c2pa)) || remoteCredentials(blocks.xmp)
    };
  }

  // --- writing -------------------------------------------------------------------------

  /** EXIF holding only the rotation, which viewers need to show the picture upright. */
  const orientationExif = orientation => new Uint8Array(
    [0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0]);

  function jpegSegment(marker, body) {
    const size = body.length + 2;
    return concat([new Uint8Array([0xff, marker, size >> 8, size & 255]), body]);
  }

  function pngChunk(type, body) {
    const named = concat([latin1(type), body]);
    const head = new Uint8Array(4);
    const tail = new Uint8Array(4);
    viewOf(head).setUint32(0, body.length);
    viewOf(tail).setUint32(0, globalThis.ZipWriter.crc32(named));
    return concat([head, named, tail]);
  }

  function webpChunk(type, body) {
    const head = new Uint8Array(8);
    head.set(latin1(type));
    viewOf(head).setUint32(4, body.length, true);
    return concat([head, body, new Uint8Array(body.length & 1)]);
  }

  function webpFile(chunks) {
    const body = concat([latin1('WEBP'), ...chunks]);
    const head = new Uint8Array(8);
    head.set(latin1('RIFF'));
    viewOf(head).setUint32(4, body.length, true);
    return concat([head, body]);
  }

  const isIcc = (bytes, body) => ascii(bytes, body, body + 11) === 'ICC_PROFILE';

  function rebuildJpeg(bytes, { exif, xmp }) {
    const kept = jpegParts(bytes).filter(({ marker, body }) => !(marker === 0xfe ||
      (marker >= 0xe1 && marker <= 0xef && marker !== 0xee && !(marker === 0xe2 && isIcc(bytes, body)))));
    const added = [
      exif && jpegSegment(0xe1, concat([latin1('Exif\0\0'), exif])),
      xmp && jpegSegment(0xe1, concat([latin1(XMP_JPEG), encode(xmp)]))
    ].filter(Boolean);
    const hasJfif = kept[0] && kept[0].marker === 0xe0;
    const pieces = kept.map(({ start, end }) => bytes.subarray(start, end));
    return concat([bytes.subarray(0, 2), ...pieces.slice(0, hasJfif ? 1 : 0), ...added, ...pieces.slice(hasJfif ? 1 : 0),
      new Uint8Array([0xff, 0xd9])]);
  }

  function rebuildPng(bytes, { exif, xmp }) {
    const pieces = pngParts(bytes).filter(({ type }) => !PNG_PRIVATE.includes(type))
      .map(({ start, end }) => bytes.subarray(start, end));
    const added = [
      exif && pngChunk('eXIf', exif),
      xmp && pngChunk('iTXt', concat([latin1(XMP_PNG + '\0\0\0\0\0'), encode(xmp)]))
    ].filter(Boolean);
    return concat([bytes.subarray(0, 8), pieces[0], ...added, ...pieces.slice(1)]);
  }

  function rebuildWebp(bytes, { exif, xmp }, size) {
    const parts = webpParts(bytes).filter(({ type }) => !WEBP_PRIVATE.includes(type));
    const header = parts.find(({ type }) => type === 'VP8X');
    const pieces = parts.filter(part => part !== header).map(({ start, end }) => bytes.subarray(start, end));
    if (!header && !exif && !xmp) return webpFile(pieces);
    const extended = header ? bytes.slice(header.body, header.bodyEnd) : new Uint8Array(10);
    if (!header) {
      if (!size) throw new Error('The size of the WebP image is unknown.');
      const lossless = parts.find(({ type }) => type === 'VP8L');
      extended[0] = lossless && bytes[lossless.body + 4] & 0x10 ? 0x10 : 0;
      [size.width - 1, size.height - 1].forEach((value, i) => {
        extended.set([value & 255, (value >> 8) & 255, (value >> 16) & 255], 4 + i * 3);
      });
    }
    extended[0] = (extended[0] & ~0x0c) | (exif ? 8 : 0) | (xmp ? 4 : 0);
    return webpFile([webpChunk('VP8X', extended), ...pieces, ...(exif ? [webpChunk('EXIF', exif)] : []), ...(xmp ? [webpChunk('XMP ', encode(xmp))] : [])]);
  }

  const REBUILD = { jpeg: rebuildJpeg, png: rebuildPng, webp: rebuildWebp };

  /**
   * Remove everything that is not needed to show the picture. The picture
   * itself is not re-compressed.
   * @returns {?Uint8Array} null when this format cannot be cleaned
   */
  function strip(bytes, size) {
    const rebuild = REBUILD[formatOf(bytes)];
    if (!rebuild) return null;
    const { orientation } = read(bytes);
    const isTurned = orientation > 1 && orientation <= 8;
    return rebuild(bytes, { exif: isTurned ? orientationExif(orientation) : null }, size);
  }

  /** EXIF for a re-drawn picture: already upright, and without the old thumbnail. */
  function exifForCopy(tiff) {
    const copy = tiff.slice();
    const { entries, isLittle, next } = exifEntries(copy);
    const turn = entries.find(({ tag }) => tag === 0x0112);
    if (turn) viewOf(copy).setUint16(turn.at, 1, isLittle);
    if (next && next + 4 <= copy.length) viewOf(copy).setUint32(next, 0, isLittle);
    return copy;
  }

  /**
   * Put the EXIF and XMP of a source image into a converted copy.
   * @returns {Uint8Array} the converted bytes, unchanged when nothing can be carried over
   */
  function carryOver(source, converted, size) {
    const rebuild = REBUILD[formatOf(converted)];
    const blocks = blocksOf(source);
    const fits = block => block && block.length < 0xff00;
    const exif = fits(blocks.exif) ? exifForCopy(blocks.exif) : null;
    const xmp = fits(blocks.xmp && encode(blocks.xmp))
      // The credentials describe the original file, so a copy must not point to them.
      ? blocks.xmp.replace(REMOTE_MANIFEST, '').replace(/(tiff:Orientation(?:>|\s*=\s*["']))\d/g, '$11') : null;
    return rebuild && (exif || xmp) ? rebuild(converted, { exif, xmp }, size) : converted;
  }

  const api = { formatOf, read, strip, carryOver };
  globalThis.ImageMetadata = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();

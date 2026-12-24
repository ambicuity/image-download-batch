/*
 * zipWriter.js — writes a ZIP as a stream, one image at a time, so an archive
 * never has to fit in memory. Images are already compressed and are stored
 * as they are. Archives over 4 GB or 65,535 files use ZIP64.
 */
(function () {
  'use strict';

  const LIMIT_32 = 0xffffffff;
  const LIMIT_16 = 0xffff;
  const UTF8_NAMES = 0x0800;
  const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c;
  });

  function crc32(bytes, previous = 0) {
    let crc = previous ^ -1;
    for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
    return (crc ^ -1) >>> 0;
  }

  /** Little-endian record from [byteLength, value] pairs. */
  function record(...fields) {
    const view = new DataView(new ArrayBuffer(fields.reduce((sum, [size]) => sum + size, 0)));
    let at = 0;
    fields.forEach(([size, value]) => {
      if (size === 2) view.setUint16(at, value, true);
      else if (size === 4) view.setUint32(at, value, true);
      else view.setBigUint64(at, BigInt(value), true);
      at += size;
    });
    return new Uint8Array(view.buffer);
  }

  function dosDateTime(date) {
    return [
      (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
      ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
    ];
  }

  async function* blobChunks(blob) {
    const reader = blob.stream().getReader();
    for (let part = await reader.read(); !part.done; part = await reader.read()) yield part.value;
  }

  function centralRecord(file, limit) {
    const isFar = file.offset >= limit;
    const extra = isFar ? record([2, 1], [2, 8], [8, file.offset]) : new Uint8Array();
    return [record([4, 0x02014b50], [2, isFar ? 45 : 20], [2, isFar ? 45 : 20], ...file.shared,
      [2, file.name.length], [2, extra.length], [2, 0], [2, 0], [2, 0], [4, 0], [4, isFar ? LIMIT_32 : file.offset]),
    file.name, extra];
  }

  function endRecords(count, size, offset, limit) {
    const isLarge = count >= LIMIT_16 || size >= limit || offset >= limit;
    const end = record([4, 0x06054b50], [2, 0], [2, 0], [2, isLarge ? LIMIT_16 : count], [2, isLarge ? LIMIT_16 : count],
      [4, isLarge ? LIMIT_32 : size], [4, isLarge ? LIMIT_32 : offset], [2, 0]);
    if (!isLarge) return [end];
    return [
      record([4, 0x06064b50], [8, 44], [2, 45], [2, 45], [4, 0], [4, 0], [8, count], [8, count], [8, size], [8, offset]),
      record([4, 0x07064b50], [4, 0], [8, offset + size], [4, 1]), end
    ];
  }

  /**
   * @param {AsyncIterable<{name: string, blob: Blob}>} entries
   * @param {{now?: Date, limit?: number}} [options] — limit: offset from which ZIP64 is used
   * @yields {Uint8Array}
   */
  async function* zipChunks(entries, { now = new Date(), limit = LIMIT_32 } = {}) {
    const files = [];
    const names = new Set();
    let offset = 0;
    for await (const { name: wanted, blob } of entries) {
      const name = new TextEncoder().encode(uniqueName(wanted, names));
      let crc = 0;
      for await (const chunk of blobChunks(blob)) crc = crc32(chunk, crc);
      const [time, day] = dosDateTime(now);
      const shared = [[2, UTF8_NAMES], [2, 0], [2, time], [2, day], [4, crc], [4, blob.size], [4, blob.size]];
      const header = record([4, 0x04034b50], [2, 20], ...shared, [2, name.length], [2, 0]);
      yield header;
      yield name;
      yield* blobChunks(blob);
      files.push({ name, shared, offset });
      offset += header.length + name.length + blob.size;
    }
    let size = 0;
    for (const file of files) {
      for (const part of centralRecord(file, limit)) { size += part.length; yield part; }
    }
    yield* endRecords(files.length, size, offset, limit);
  }

  function uniqueName(name, used) {
    const dot = name.lastIndexOf('.');
    const [base, extension] = dot > name.lastIndexOf('/') + 1 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
    let candidate = name;
    // Windows and macOS treat names that differ only by case as the same file.
    for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = base + ' (' + n + ')' + extension;
    used.add(candidate.toLowerCase());
    return candidate;
  }

  function toStream(chunks) {
    return new ReadableStream({
      async pull(controller) {
        const { done, value } = await chunks.next();
        if (done) controller.close(); else controller.enqueue(value);
      },
      cancel: () => chunks.return()
    });
  }

  const api = { crc32, zipChunks, zipStream: (entries, options) => toStream(zipChunks(entries, options)) };
  globalThis.ZipWriter = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();

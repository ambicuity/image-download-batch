/* pdfWriter.js — a PDF with one JPEG per page, sized to the picture. */
(function () {
  'use strict';

  const POINTS_PER_PIXEL = 0.75;
  // PDF viewers accept pages up to 200 inches.
  const MAX_POINTS = 14400;
  const bytesOf = text => Uint8Array.from(text, c => c.charCodeAt(0));

  function pageSize(width, height) {
    const scale = Math.min(POINTS_PER_PIXEL, MAX_POINTS / Math.max(width, height));
    return [width * scale, height * scale].map(value => Number(value.toFixed(2)));
  }

  /**
   * @param {AsyncIterable<{jpeg: Uint8Array, width: number, height: number, components: number}>} images
   * @yields {Uint8Array}
   */
  async function* pdfChunks(images) {
    const offsets = [];
    const pages = [];
    let position = 0;
    const emit = part => { position += part.length; return part; };
    const object = (id, body) => { offsets[id] = position; return emit(bytesOf(id + ' 0 obj\n' + body + '\nendobj\n')); };

    yield emit(bytesOf('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n'));
    for await (const { jpeg, width, height, components } of images) {
      const page = 3 + pages.length * 3;
      const [w, h] = pageSize(width, height);
      const drawing = 'q ' + w + ' 0 0 ' + h + ' 0 0 cm /I Do Q';
      pages.push(page);
      yield object(page, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + w + ' ' + h + '] /Contents ' + (page + 1) +
        ' 0 R /Resources << /XObject << /I ' + (page + 2) + ' 0 R >> >> >>');
      yield object(page + 1, '<< /Length ' + drawing.length + ' >>\nstream\n' + drawing + '\nendstream');
      offsets[page + 2] = position;
      yield emit(bytesOf((page + 2) + ' 0 obj\n<< /Type /XObject /Subtype /Image /Width ' + width + ' /Height ' + height +
        ' /ColorSpace /' + (components === 1 ? 'DeviceGray' : 'DeviceRGB') + ' /BitsPerComponent 8 /Filter /DCTDecode /Length ' + jpeg.length + ' >>\nstream\n'));
      yield emit(jpeg);
      yield emit(bytesOf('\nendstream\nendobj\n'));
    }
    if (!pages.length) throw new Error('No images could be read. The PDF was not created.');
    yield object(1, '<< /Type /Catalog /Pages 2 0 R >>');
    yield object(2, '<< /Type /Pages /Count ' + pages.length + ' /Kids [' + pages.map(id => id + ' 0 R').join(' ') + '] >>');
    const start = position;
    const rows = offsets.slice(1).map(offset => String(offset).padStart(10, '0') + ' 00000 n \n');
    yield bytesOf('xref\n0 ' + offsets.length + '\n0000000000 65535 f \n' + rows.join('') +
      'trailer\n<< /Size ' + offsets.length + ' /Root 1 0 R >>\nstartxref\n' + start + '\n%%EOF\n');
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

  const api = { pdfChunks, pdfStream: images => toStream(pdfChunks(images)) };
  globalThis.PdfWriter = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();

/* popup-export.js — several images in one file: PDF, comic archive (CBZ) and contact sheet. */
(function () {
  'use strict';

  const SHEET = { columns: 4, cell: 360, label: 28, gap: 16, rows: 40 };
  const JPEG_QUALITY = 92;
  const { say, plural, setBusy } = PopupTools;

  async function chosenImages() {
    const urls = ImageBatch.getUrls();
    if (!urls.length) throw new Error('There are no images to export.');
    await SiteAccess.require(urls);
    if (!await DownloadChecks.prepareFolder(ImageBatch.captureOptions())) throw new Error('Choose a folder first, then export again.');
    return urls;
  }

  const fileBase = () => sanitizeFilename((ImageBatch.state.tabTitle || 'images').slice(0, 80)) || 'images';

  /** Read images in order; ones that cannot be read are counted and left out. */
  async function* readImages(urls, label, missed) {
    for (const [i, url] of urls.entries()) {
      setBusy(label + ' ' + (i + 1) + ' of ' + urls.length);
      try {
        const blob = await ImageBatch.fetchBlob(url);
        if (!blob) throw new Error('not reachable');
        yield { url, blob: blob.type === 'image/svg+xml' ? await ImagePreview.rasterize(blob) : blob };
      } catch (error) {
        missed.push(url);
      }
    }
  }

  const done = (name, count, missed) => say(name + ' saved with ' + plural(count - missed.length, 'image') + '.' +
    (missed.length ? ' ' + plural(missed.length, 'image') + ' could not be read.' : ''));

  async function savePdf() {
    const urls = await chosenImages();
    const missed = [];
    async function* pages() {
      for await (const { url, blob } of readImages(urls, 'Adding page', missed)) {
        let page = null;
        try {
          // Drawing again also turns the picture upright and removes CMYK.
          const { blob: jpeg } = await ImageProcess.processImage(blob, { format: 'jpeg', quality: JPEG_QUALITY, metadata: 'remove' });
          const bitmap = await createImageBitmap(jpeg);
          page = { jpeg: new Uint8Array(await jpeg.arrayBuffer()), width: bitmap.width, height: bitmap.height, components: 3 };
          bitmap.close();
        } catch (error) { missed.push(url); }
        if (page) yield page;
      }
    }
    await ImageBatch.saveStream(PdfWriter.pdfStream(pages()), fileBase() + '.pdf', 'application/pdf');
    done('PDF', urls.length, missed);
  }

  /** Comic readers sort by name, so pages are numbered in the order shown. */
  async function saveCbz() {
    const urls = await chosenImages();
    const digits = String(urls.length).length;
    await ImageBatch.saveArchive(urls, fileBase() + '.cbz', async (url, i) => {
      setBusy('Adding page ' + (i + 1) + ' of ' + urls.length);
      const blob = await ImageBatch.fetchBlob(url);
      if (!blob) return null;
      const isReadable = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'].includes(blob.type);
      const page = isReadable ? blob
        : blob.type === 'image/svg+xml' ? await ImagePreview.rasterize(blob) : await ImageProcess.transformImageBlob(blob, { format: 'png' });
      return { filename: String(i + 1).padStart(digits, '0') + '.' + page.type.slice(6).replace('jpeg', 'jpg'), blob: page };
    });
    say('Comic archive saved.');
  }

  function drawCell(context, bitmap, name, x, y) {
    const scale = Math.min(SHEET.cell / bitmap.width, SHEET.cell / bitmap.height, 1);
    const [w, h] = [bitmap.width * scale, bitmap.height * scale];
    context.drawImage(bitmap, x + (SHEET.cell - w) / 2, y + (SHEET.cell - h) / 2, w, h);
    context.fillText(name, x + SHEET.cell / 2, y + SHEET.cell + SHEET.label - 8, SHEET.cell);
  }

  async function saveContactSheet() {
    const urls = await chosenImages();
    const perSheet = SHEET.columns * SHEET.rows;
    const missed = [];
    for (let from = 0; from < urls.length; from += perSheet) {
      const part = urls.slice(from, from + perSheet);
      const columns = Math.min(SHEET.columns, part.length);
      const canvas = new OffscreenCanvas(SHEET.gap + columns * (SHEET.cell + SHEET.gap),
        SHEET.gap + Math.ceil(part.length / columns) * (SHEET.cell + SHEET.label + SHEET.gap));
      const context = canvas.getContext('2d');
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.fillStyle = '#222222';
      context.font = '16px sans-serif';
      context.textAlign = 'center';
      let cell = 0;
      for await (const { url, blob } of readImages(part, 'Drawing image', missed)) {
        const image = ImageBatch.state.allImages.find(entry => entry.url === url);
        try {
          const bitmap = await ImageProcess.openImage(blob);
          drawCell(context, bitmap, image ? ImageBatch.describeImage(image) : '',
            SHEET.gap + (cell % columns) * (SHEET.cell + SHEET.gap), SHEET.gap + Math.floor(cell / columns) * (SHEET.cell + SHEET.label + SHEET.gap));
          bitmap.close();
          cell++;
        } catch (error) { missed.push(url); }
      }
      if (!cell) continue;
      const sheet = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
      const number = urls.length > perSheet ? ' ' + (from / perSheet + 1) : '';
      await ImageBatch.saveStream(sheet.stream(), fileBase() + ' contact sheet' + number + '.jpg', 'image/jpeg');
    }
    if (missed.length === urls.length) throw new Error('No images could be read. The contact sheet was not created.');
    done('Contact sheet', urls.length, missed);
  }

  const finishing = work => async () => { try { await work(); } finally { setBusy(''); } };
  PopupTools.register({ pdf: finishing(savePdf), cbz: finishing(saveCbz), sheet: finishing(saveContactSheet) });
})();

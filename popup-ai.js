/*
 * popup-ai.js — on-device AI through the browser's built-in model (Prompt API).
 * Images are not sent anywhere. The browser downloads the model once.
 */
(function () {
  'use strict';

  const MAX_IMAGE_SIDE = 768;
  const SESSION_OPTIONS = {
    expectedInputs: [{ type: 'text', languages: ['en'] }, { type: 'image' }],
    expectedOutputs: [{ type: 'text', languages: ['en'] }]
  };
  const { say, plural, setBusy, rememberPage } = PopupTools;
  const byId = id => document.getElementById(id);

  async function createSession(signal) {
    const isMissing = typeof LanguageModel === 'undefined';
    const availability = isMissing ? 'unavailable' : await LanguageModel.availability(SESSION_OPTIONS);
    if (availability === 'unavailable') {
      throw new Error('On-device AI is not available here. It needs a recent desktop Chrome, enough disk space and a capable computer.');
    }
    if (availability !== 'available' && !await confirmDownload()) return null;
    return LanguageModel.create({
      ...SESSION_OPTIONS, signal,
      monitor(model) {
        model.addEventListener('downloadprogress', event => setBusy('The browser is downloading its AI model… ' + Math.round(event.loaded * 100) + '%'));
      }
    });
  }

  function confirmDownload() {
    const dialog = byId('aiDownloadDialog');
    dialog.returnValue = '';
    dialog.showModal();
    return new Promise(resolve => dialog.addEventListener('close', () => resolve(dialog.returnValue === 'download'), { once: true }));
  }

  /** Each image gets a fresh copy of the session, so answers do not influence each other. */
  async function ask(session, task, image, detail, signal) {
    const source = await ImageBatch.fetchBlob(image.url);
    if (!source) throw new Error('The image could not be read.');
    const drawable = source.type === 'image/svg+xml' ? await ImagePreview.rasterize(source) : source;
    const picture = await ImageProcess.transformImageBlob(drawable, { format: 'jpeg', maxSize: MAX_IMAGE_SIDE });
    const copy = await session.clone({ signal });
    try {
      const raw = await copy.prompt([{ role: 'user', content: [
        { type: 'text', value: AiTools.TASKS[task].prompt(detail) }, { type: 'image', value: picture }
      ] }], { responseConstraint: AiTools.TASKS[task].schema, signal });
      return AiTools.parseAnswer(task, raw);
    } finally {
      copy.destroy();
    }
  }

  /**
   * Ask about every selected (else visible) image, one by one.
   * @returns {Promise<?{done: number, failed: number, isStopped: boolean}>} null when nothing was started
   */
  async function askAll(task, images, detail, apply) {
    if (!images.length) throw new Error('There are no images to look at.');
    const page = rememberPage();
    const stop = new AbortController();
    const session = await createSession(stop.signal);
    if (!session) { setBusy(''); return null; }
    const result = { done: 0, failed: 0, isStopped: false };
    try {
      for (const [i, image] of images.entries()) {
        setBusy('Looking at image ' + (i + 1) + ' of ' + images.length + '…', () => stop.abort());
        try {
          apply(image, await ask(session, task, image, detail, stop.signal));
          result.done++;
        } catch (error) {
          if (stop.signal.aborted) { result.isStopped = true; break; }
          result.failed++;
        }
      }
    } finally {
      session.destroy();
      setBusy('');
    }
    page.ensureSame();
    ImageBatch.renderImages();
    if (!result.done && !result.isStopped) throw new Error('The model could not read any of the images.');
    return result;
  }

  async function chosen() {
    const urls = new Set(ImageBatch.getUrls());
    const images = ImageBatch.state.allImages.filter(image => urls.has(image.url));
    await SiteAccess.require(images.map(image => image.url));
    return images;
  }

  const ending = ({ failed, isStopped }) => (failed ? ' ' + plural(failed, 'image') + ' could not be read.' : '') + (isStopped ? ' Stopped early.' : '');

  // --- tools ------------------------------------------------------------------------

  async function describeImages() {
    const result = await askAll('describe', await chosen(), '', (image, answer) => {
      image.aiName = answer.name;
      image.aiCaption = answer.caption;
      // The page's own description was written by a person; keep it.
      if (!image.alt) image.alt = answer.alt;
    });
    if (result) say(plural(result.done, 'image') + ' described. Use {ainame} or {alt} in file names, or export the list.' + ending(result));
  }

  async function groupImages() {
    const result = await askAll('group', await chosen(), '', (image, answer) => { image.group = answer.group; });
    if (!result) return;
    ImageBatch.state.filters.sort = 'group';
    ImageBatch.renderImages();
    ImageBatch.showClearFilters();
    say(plural(result.done, 'image') + ' grouped by subject. Use {group} in file names.' + ending(result));
  }

  async function readText() {
    const images = await chosen();
    const result = await askAll('text', images, '', (image, answer) => { image.aiText = answer.text; });
    if (!result) return;
    const texts = images.filter(image => image.aiText).map(image => ImageBatch.describeImage(image) + '\n' + image.aiText);
    byId('aiTextOutput').value = texts.join('\n\n') || 'No text was found.';
    byId('aiTextDialog').showModal();
    if (result.failed || result.isStopped) say(ending(result).trim());
  }

  async function findImages() {
    const wanted = byId('aiFindInput').value.trim();
    if (!wanted) { byId('aiFindInput').focus(); return; }
    byId('aiFindDialog').close();
    const images = ImageBatch.getVisible();
    await SiteAccess.require(images.map(image => image.url));
    const matches = new Set();
    const result = await askAll('match', images, wanted, (image, answer) => { if (answer.matches) matches.add(image.url); });
    if (!result) return;
    ImageBatch.setFilter('ai', image => matches.has(image.url));
    say(plural(matches.size, 'image') + ' found for "' + wanted + '".' + ending(result));
  }

  const guarded = work => () => work().catch(error => { setBusy(''); say(error.message || 'That did not work.'); });
  byId('aiFindStart').addEventListener('click', guarded(findImages));
  byId('aiFindCancel').addEventListener('click', () => byId('aiFindDialog').close());
  byId('aiTextClose').addEventListener('click', () => byId('aiTextDialog').close());
  byId('aiTextCopy').addEventListener('click', guarded(async () => {
    await navigator.clipboard.writeText(byId('aiTextOutput').value);
    say('Text copied.');
  }));
  document.addEventListener('imagebatch:scanned', () => ImageBatch.setFilter('ai', null));

  PopupTools.register({
    'ai-find': async () => byId('aiFindDialog').showModal(),
    'ai-describe': describeImages, 'ai-group': groupImages, 'ai-text': readText
  });
})();

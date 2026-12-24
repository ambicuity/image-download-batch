/*
 * codecs.js — formats the browser cannot handle itself: AVIF and JPEG XL
 * output, HEIC, TIFF and JPEG XL input.
 *
 * A service worker cannot load these WebAssembly modules, and encoding would
 * freeze the popup, so both hand the work to offscreen.html. Browsers without
 * the offscreen API (Firefox) run the codecs in the calling page.
 */
(function () {
  'use strict';

  const CHANNEL = 'imgdl_codecs';
  const HOST_PAGE = 'offscreen.html';
  const ACCEPT_TIMEOUT_MS = 5000;
  const WORK_TIMEOUT_MS = 180000;
  const HEIC_BRANDS = ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1'];
  const isHost = typeof location !== 'undefined' && location.pathname === '/' + HOST_PAGE;
  const modules = new Map();
  let creatingHost = null;

  const extensionUrl = path => chrome.runtime.getURL('codecs/' + path);

  /** Identify formats by content: servers often send a wrong type. */
  function sniff(bytes) {
    const text = (from, to) => String.fromCharCode(...bytes.subarray(from, to));
    if (text(4, 8) === 'ftyp') {
      const brands = text(8, 40);
      if (brands.includes('avif') || brands.includes('avis')) return 'avif';
      return HEIC_BRANDS.some(brand => brands.includes(brand)) ? 'heic' : '';
    }
    if ((bytes[0] === 0xff && bytes[1] === 0x0a) || text(4, 8) === 'JXL ') return 'jxl';
    if (['II*\0', 'MM\0*'].includes(text(0, 4))) return 'tiff';
    return '';
  }

  // --- running a codec in this page ---------------------------------------------

  function once(name, load) {
    if (!modules.has(name)) {
      modules.set(name, load().catch(error => { modules.delete(name); throw error; }));
    }
    return modules.get(name);
  }

  const loadModule = name => once(name, async () => {
    const { default: factory } = await import(extensionUrl(name + '.js'));
    return factory({ noInitialRun: true, locateFile: file => extensionUrl(file) });
  });

  const loadScript = file => once(file, () => new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = extensionUrl(file);
    script.onload = resolve;
    script.onerror = () => reject(new Error('Could not load ' + file + '.'));
    document.head.append(script);
  }));

  const ENCODERS = {
    avif: async ({ data, width, height }, quality) => (await loadModule('avif_enc')).encode(
      new Uint8Array(data.buffer), width, height, {
        quality, qualityAlpha: -1, denoiseLevel: 0, tileColsLog2: 0, tileRowsLog2: 0, speed: 8, subsample: 1,
        chromaDeltaQ: false, sharpness: 0, tune: 0, enableSharpYUV: false, bitDepth: 8, lossless: false
      }),
    jxl: async ({ data, width, height }, quality) => (await loadModule('jxl_enc')).encode(data, width, height, {
      effort: 4, quality, progressive: false, epf: -1, lossyPalette: false, decodingSpeedTier: 0,
      photonNoiseIso: 0, lossyModular: false, lossless: false
    })
  };

  async function decodeHeic(bytes) {
    await loadScript('libheif.js');
    const heif = await once('libheif', async () => {
      const wasmBinary = await (await fetch(extensionUrl('libheif.wasm'))).arrayBuffer();
      return globalThis.libheif({ wasmBinary });
    });
    const [image] = new heif.HeifDecoder().decode(bytes);
    if (!image) throw new Error('This HEIC file has no readable image.');
    const [width, height] = [image.get_width(), image.get_height()];
    return new Promise((resolve, reject) => {
      image.display(new ImageData(width, height), result => {
        if (result) resolve(result); else reject(new Error('The HEIC image could not be decoded.'));
      });
    });
  }

  async function decodeTiff(bytes) {
    await loadScript('pako_inflate.min.js');
    await loadScript('UTIF.js');
    const buffer = bytes.slice().buffer;
    const pages = globalThis.UTIF.decode(buffer);
    if (!pages.length) throw new Error('This TIFF file has no readable image.');
    globalThis.UTIF.decodeImage(buffer, pages[0]);
    const rgba = new Uint8ClampedArray(globalThis.UTIF.toRGBA8(pages[0]));
    return new ImageData(rgba, pages[0].width, pages[0].height);
  }

  async function decodeJxl(bytes) {
    const image = (await loadModule('jxl_dec')).decode(bytes.slice().buffer);
    if (!image) throw new Error('The JPEG XL image could not be decoded.');
    return image;
  }

  const DECODERS = { heic: decodeHeic, tiff: decodeTiff, jxl: decodeJxl };

  const OPERATIONS = {
    async encode({ image, format, quality }) {
      const output = await ENCODERS[format](image, quality);
      if (!output) throw new Error('The image could not be encoded as ' + format.toUpperCase() + '.');
      return new Blob([output], { type: 'image/' + format });
    },
    async decode({ blob }) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const format = sniff(bytes);
      if (!DECODERS[format]) throw new Error('This image format cannot be read.');
      return DECODERS[format](bytes);
    }
  };

  // --- handing the work to offscreen.html -----------------------------------------

  async function ensureHost() {
    const found = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
    if (found.length) return;
    creatingHost = creatingHost || chrome.offscreen.createDocument({
      url: HOST_PAGE, reasons: ['WORKERS'], justification: 'Convert images with WebAssembly codecs.'
    }).finally(() => { creatingHost = null; });
    // The popup and the worker can both ask at once; one of them loses the race.
    await creatingHost.catch(error => { if (!/single offscreen/i.test(error.message)) throw error; });
  }

  function askHost(operation, payload) {
    return new Promise((resolve, reject) => {
      const channel = new BroadcastChannel(CHANNEL);
      const id = crypto.randomUUID();
      const stop = (settle, value) => { clearTimeout(timer); channel.close(); settle(value); };
      let timer = setTimeout(() => stop(reject, Object.assign(new Error('The converter did not start.'), { isLost: true })), ACCEPT_TIMEOUT_MS);
      channel.onmessage = ({ data }) => {
        if (data.replyTo !== id) return;
        if (data.accepted) {
          clearTimeout(timer);
          timer = setTimeout(() => stop(reject, new Error('The conversion took too long.')), WORK_TIMEOUT_MS);
        } else if (data.error) stop(reject, new Error(data.error));
        else stop(resolve, data.result);
      };
      channel.postMessage({ id, operation, payload });
    });
  }

  async function run(operation, payload) {
    if (isHost || !chrome.offscreen) return OPERATIONS[operation](payload);
    await ensureHost();
    try {
      return await askHost(operation, payload);
    } catch (error) {
      if (!error.isLost) throw error;
      // The page closes itself when idle and may have done so just now.
      await ensureHost();
      return askHost(operation, payload);
    }
  }

  globalThis.Codecs = {
    CHANNEL, OPERATIONS, sniff,
    canEncode: format => Object.hasOwn(ENCODERS, format),
    canDecode: format => Object.hasOwn(DECODERS, format),
    encode: (image, format, quality) => run('encode', { image, format, quality }),
    decode: blob => run('decode', { blob })
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = globalThis.Codecs;
})();

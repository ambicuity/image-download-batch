/* colorTools.js — names the main colours of an image from a tiny copy of it. */
(function () {
  'use strict';

  const SAMPLE_SIZE = 24;
  // A colour counts once it covers this share of the picture.
  const MIN_SHARE = 0.18;
  const HUES = [[15, 'red'], [45, 'orange'], [70, 'yellow'], [165, 'green'], [195, 'teal'], [255, 'blue'], [290, 'purple'], [340, 'pink'], [361, 'red']];

  function nameOf(r, g, b) {
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const chroma = max - min;
    const lightness = (max + min) / 510;
    if (lightness < 0.12) return 'black';
    if (lightness > 0.93) return 'white';
    const saturation = chroma / (255 * (1 - Math.abs(2 * lightness - 1)));
    if (saturation < 0.15 || chroma < 18) return lightness > 0.85 ? 'white' : 'grey';
    let hue;
    if (max === r) hue = ((g - b) / chroma + 6) % 6;
    else if (max === g) hue = (b - r) / chroma + 2;
    else hue = (r - g) / chroma + 4;
    const name = HUES.find(([limit]) => hue * 60 < limit)[1];
    // Brown is dark orange.
    return (name === 'orange' || name === 'red') && lightness < 0.35 && hue * 60 >= 10 && hue * 60 < 45 ? 'brown' : name;
  }

  /** @returns {string[]} colour names, most common first; transparent pixels do not count */
  function mainColors(rgba) {
    const counts = new Map();
    let total = 0;
    for (let i = 0; i < rgba.length; i += 4) {
      if (rgba[i + 3] < 128) continue;
      total++;
      const name = nameOf(rgba[i], rgba[i + 1], rgba[i + 2]);
      counts.set(name, (counts.get(name) || 0) + 1);
    }
    return [...counts].filter(([, count]) => count / total >= MIN_SHARE).sort((a, b) => b[1] - a[1]).map(([name]) => name);
  }

  async function colorsOfBlob(blob) {
    const bitmap = await ImageProcess.openImage(blob);
    try {
      const context = new OffscreenCanvas(SAMPLE_SIZE, SAMPLE_SIZE).getContext('2d', { willReadFrequently: true });
      context.drawImage(bitmap, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
      return mainColors(context.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data);
    } finally {
      bitmap.close();
    }
  }

  const api = { nameOf, mainColors, colorsOfBlob };
  globalThis.ColorTools = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();

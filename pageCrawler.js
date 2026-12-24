/*
 * pageCrawler.js — finds the pages a gallery links to and its next pages, and
 * reads images out of a downloaded page. Runs inside the page (links) and in
 * the popup on inert documents, whose scripts never run.
 */
(function () {
  'use strict';

  const IMAGE_FILE = /\.(?:jpe?g|png|gif|webp|avif|svg|bmp|tiff?|jfif|heic|heif|jxl)$/i;
  const NEXT_TEXT = /^(?:next(?: page)?|older(?: posts)?|more|weiter|suivant|siguiente|próxima|avanti|volgende|次へ|下一页|다음)?\s*[›»→>]*$/i;
  // Opening an address can change something, so leave out anything that looks like an action.
  const ACTION = new RegExp('(?:log|sign)[-_]?(?:out|off|in|up)|delete|remove|destroy|subscribe|follow|cart|checkout|purchase|buy|order|' +
    'vote|report|download\\.php|activate|confirm|accept|approve|transfer|reset|revoke|action=|token=', 'i');
  const decoded = text => { try { return decodeURIComponent(text); } catch (error) { return text; } };
  const LAZY_ATTRIBUTES = ['data-src', 'data-original', 'data-lazy', 'data-full', 'data-large', 'data-zoom-image'];
  const META_IMAGES = 'meta[property="og:image"], meta[name="twitter:image"]';
  const MAX_LINKS = 500;

  function resolve(address, base) {
    try {
      const url = new URL(address, base);
      url.hash = '';
      return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
    } catch (error) {
      return null;
    }
  }

  const baseOf = (doc, address) => {
    const base = doc.querySelector('base[href]');
    return (base && resolve(base.getAttribute('href'), address) || { href: address }).href;
  };

  /**
   * @param {Document} doc
   * @param {string} address — where the document came from
   * @returns {{gallery: string[], next: string}} pages on the same site
   */
  function findLinks(doc, address) {
    const base = baseOf(doc, address);
    const here = resolve(address, address);
    const isPage = url => url && url.origin === here.origin && url.href !== here.href && !ACTION.test(decoded(url.pathname + url.search));
    const anchors = [...doc.querySelectorAll('a[href]')].map(anchor => ({ anchor, url: resolve(anchor.getAttribute('href'), base) }))
      .filter(({ url }) => isPage(url));
    const gallery = anchors.filter(({ anchor, url }) => anchor.querySelector('img, picture') && !IMAGE_FILE.test(url.pathname))
      .map(({ url }) => url.href);
    const marked = [...doc.querySelectorAll('link[rel~="next"][href], a[rel~="next"][href]')]
      .map(element => resolve(element.getAttribute('href'), base)).find(isPage);
    const named = anchors.find(({ anchor }) => {
      const label = (anchor.getAttribute('aria-label') || anchor.textContent || '').trim();
      return label && NEXT_TEXT.test(label);
    });
    return { gallery: [...new Set(gallery)].slice(0, MAX_LINKS), next: marked ? marked.href : named ? named.url.href : '' };
  }

  const srcsetUrls = value => (value || '').split(/,\s+/).map(part => part.trim().split(/\s+/)[0]).filter(Boolean);

  /** @returns {{title: string, images: Array<{url: string, alt: string}>}} */
  function findImages(doc, address) {
    const base = baseOf(doc, address);
    const found = new Map();
    const add = (value, alt) => {
      const url = value && resolve(value, base);
      if (url && !found.has(url.href)) found.set(url.href, (alt || '').trim());
    };
    doc.querySelectorAll(META_IMAGES).forEach(meta => add(meta.getAttribute('content')));
    doc.querySelectorAll('img').forEach(image => {
      const alt = image.getAttribute('alt');
      LAZY_ATTRIBUTES.forEach(name => add(image.getAttribute(name), alt));
      add(image.getAttribute('src'), alt);
      srcsetUrls(image.getAttribute('srcset') || image.getAttribute('data-srcset')).forEach(url => add(url, alt));
    });
    doc.querySelectorAll('picture source').forEach(source => srcsetUrls(source.getAttribute('srcset')).forEach(url => add(url)));
    doc.querySelectorAll('a[href]').forEach(anchor => {
      const url = resolve(anchor.getAttribute('href'), base);
      if (url && IMAGE_FILE.test(url.pathname)) add(url.href);
    });
    return { title: doc.title || '', images: [...found].map(([url, alt]) => ({ url, alt })) };
  }

  /** Logos and icons repeat on every page; a gallery's pictures do not. */
  function dropRepeated(pages) {
    const seen = new Map();
    pages.forEach(page => page.images.forEach(({ url }) => seen.set(url, (seen.get(url) || 0) + 1)));
    return pages.map(page => ({ ...page, images: page.images.filter(({ url }) => pages.length < 3 || seen.get(url) < 3) }));
  }

  globalThis.PageCrawler = { findLinks, findImages, dropRepeated };
})();

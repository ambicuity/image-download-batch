/*
 * autoScroll.js — injected on demand. Scrolls the page (or its main scrolling
 * panel) to load lazy and infinite-feed images, noting every image on the way
 * because some feeds remove items again once they leave the screen.
 *
 * Call globalThis.__idbAutoScroll.start(limits); it resolves with
 * {images, steps, reason} and .stop() ends it early.
 */
(function () {
  'use strict';
  if (globalThis.__idbAutoScroll) return;

  const DEFAULTS = { maxSteps: 80, maxImages: 1000, stepDelayMs: 350, idleRounds: 4 };
  const STEP_FRACTION = 0.85;
  const EDGE_TOLERANCE_PX = 4;
  let stopRequested = false;
  let isRunning = false;

  function findScroller() {
    const page = document.scrollingElement || document.documentElement;
    if (page.scrollHeight > window.innerHeight + EDGE_TOLERANCE_PX) return page;
    const panels = [...document.querySelectorAll('main, div, section, ul')].filter(element =>
      element.scrollHeight > element.clientHeight + EDGE_TOLERANCE_PX && element.clientHeight > window.innerHeight / 3 &&
      /auto|scroll/.test(getComputedStyle(element).overflowY));
    return panels.sort((a, b) => b.clientHeight * b.clientWidth - a.clientHeight * a.clientWidth)[0] || page;
  }

  function visibleImages() {
    return [...document.images].map(image => image.currentSrc || image.src).filter(url => /^https?:/.test(url));
  }

  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

  async function scrollThrough(limits) {
    const scroller = findScroller();
    const startTop = scroller.scrollTop;
    const images = new Set(visibleImages());
    let steps = 0;
    let idle = 0;
    let reason = 'end';
    while (idle < limits.idleRounds) {
      if (stopRequested) { reason = 'stopped'; break; }
      if (steps >= limits.maxSteps || images.size >= limits.maxImages) { reason = 'limit'; break; }
      const before = { height: scroller.scrollHeight, count: images.size };
      scroller.scrollBy({ top: scroller.clientHeight * STEP_FRACTION, behavior: 'instant' });
      steps++;
      await wait(limits.stepDelayMs);
      visibleImages().forEach(url => images.add(url));
      const atEnd = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - EDGE_TOLERANCE_PX;
      const grew = scroller.scrollHeight > before.height || images.size > before.count;
      idle = atEnd && !grew ? idle + 1 : 0;
    }
    scroller.scrollTo({ top: startTop, behavior: 'instant' });
    return { images: [...images], steps, reason };
  }

  globalThis.__idbAutoScroll = {
    async start(limits) {
      if (isRunning) throw new Error('This page is already being scrolled.');
      isRunning = true;
      stopRequested = false;
      try {
        return await scrollThrough({ ...DEFAULTS, ...limits });
      } finally {
        isRunning = false;
      }
    },
    stop() { stopRequested = true; }
  };
})();

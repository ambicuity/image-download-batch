/*
 * theme.js — applies the saved theme before first paint. localStorage mirrors
 * the preference because chrome.storage is async and would cause a flash.
 */
(function () {
  'use strict';
  const MIRROR_KEY = 'imgdl_theme';
  const systemLight = window.matchMedia('(prefers-color-scheme: light)');
  let choice = localStorage.getItem(MIRROR_KEY) || 'dark';

  function paint() {
    const isLight = choice === 'light' || (choice === 'system' && systemLight.matches);
    document.documentElement.dataset.theme = isLight ? 'light' : 'dark';
  }

  globalThis.setTheme = function (value) {
    choice = ['dark', 'light', 'system'].includes(value) ? value : 'dark';
    localStorage.setItem(MIRROR_KEY, choice);
    paint();
  };
  systemLight.addEventListener('change', paint);
  paint();
})();

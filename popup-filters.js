/*
 * popup-filters.js — the colour filter, the rules for single websites, and
 * keyboard access to all filter menus.
 */
(function () {
  'use strict';

  const RULES_KEY = 'imgdl_siteRules';
  const { say, setBusy, rememberPage, NETWORK_CONCURRENCY } = PopupTools;
  const byId = id => document.getElementById(id);

  // --- colours -------------------------------------------------------------------

  const swatches = [...document.querySelectorAll('[data-color]')];

  function markSwatch(color) {
    swatches.forEach(swatch => swatch.setAttribute('aria-pressed', String(swatch.dataset.color === color)));
  }

  async function loadColors() {
    const unknown = ImageBatch.state.allImages.filter(image => image.colors === undefined);
    if (!unknown.length) return;
    let read = 0;
    await ImageBatch.mapWithConcurrency(unknown, NETWORK_CONCURRENCY, async image => {
      setBusy('Reading colours… ' + (++read) + ' of ' + unknown.length);
      image.colors = [];
      image.colors = await ColorTools.colorsOfBlob(await ImageBatch.fetchBlob(image.url));
    });
    setBusy('');
  }

  async function filterByColor(color) {
    const page = rememberPage();
    await SiteAccess.require(ImageBatch.state.allImages.map(image => image.url));
    await loadColors();
    page.ensureSame();
    ImageBatch.setFilter('color', image => (image.colors || []).includes(color));
    markSwatch(color);
    if (!ImageBatch.getVisible().length) say('No image is mainly ' + color + '.');
  }

  swatches.forEach(swatch => swatch.addEventListener('click', async () => {
    if (swatch.getAttribute('aria-pressed') === 'true') { ImageBatch.setFilter('color', null); markSwatch(''); return; }
    try {
      await filterByColor(swatch.dataset.color);
    } catch (error) {
      setBusy('');
      say(error.message);
    }
  }));
  document.addEventListener('imagebatch:filterscleared', () => markSwatch(''));
  // New images have no colours yet; a stale filter would hide all of them.
  document.addEventListener('imagebatch:scanned', () => { ImageBatch.setFilter('color', null); markSwatch(''); });

  // --- rules for this website ---------------------------------------------------------

  const dialog = byId('siteRuleDialog');
  const FIELDS = { include: 'ruleInclude', exclude: 'ruleExclude', find: 'ruleFind', replace: 'ruleReplace' };
  const currentHost = () => { try { return new URL(ImageBatch.state.tabUrl).hostname; } catch (error) { return ''; } };

  async function readRules() {
    const { [RULES_KEY]: rules } = await chrome.storage.local.get(RULES_KEY);
    return rules || {};
  }

  async function openRule() {
    const host = currentHost();
    if (!host) throw new Error('Rules can only be set for websites.');
    const rule = (await readRules())[host] || {};
    byId('ruleHost').textContent = host;
    Object.entries(FIELDS).forEach(([key, id]) => { byId(id).value = rule[key] || ''; });
    byId('ruleError').textContent = '';
    byId('ruleDelete').hidden = !Object.keys(rule).length;
    dialog.showModal();
  }

  function problemWith(rule) {
    try {
      [rule.include, rule.exclude].filter(Boolean).forEach(selector => document.createDocumentFragment().querySelector(selector));
    } catch (error) {
      return 'That is not a valid CSS selector.';
    }
    try { new RegExp(rule.find); } catch (error) { return 'That is not a valid pattern: ' + error.message; }
    return '';
  }

  async function storeRule(rule) {
    const { [currentHost()]: old, ...others } = await readRules();
    await chrome.storage.local.set({ [RULES_KEY]: rule ? { ...others, [currentHost()]: rule } : others });
    dialog.close();
    ImageBatch.rescan();
  }

  byId('ruleSave').addEventListener('click', () => {
    const rule = Object.fromEntries(Object.entries(FIELDS).map(([key, id]) => [key, byId(id).value.trim()]));
    const problem = problemWith(rule);
    byId('ruleError').textContent = problem;
    if (!problem) storeRule(rule.include || rule.exclude || rule.find ? rule : null).catch(error => say(error.message));
  });
  byId('ruleDelete').addEventListener('click', () => storeRule(null).catch(error => say(error.message)));
  byId('ruleCancel').addEventListener('click', () => dialog.close());

  PopupTools.register({ rules: openRule });

  // --- keyboard ----------------------------------------------------------------------------

  document.querySelectorAll('.filters > div').forEach(host => {
    const menu = host.querySelector('.selectMenu');
    const trigger = host.querySelector('.menu-trigger');
    const options = [...menu.children].filter(option => !option.querySelector('input, button') && !option.matches('.menu-hint, .menu-heading'));
    const isChoice = option => ['sizeconf', 'typeconf', 'layoutconf', 'sortconf'].some(name => option.hasAttribute(name));
    const showChosen = option => option.setAttribute('aria-pressed', String(option.classList.contains('selected')));
    options.forEach(option => {
      option.tabIndex = 0;
      option.setAttribute('role', 'button');
      if (!isChoice(option)) return;
      showChosen(option);
      new MutationObserver(() => showChosen(option)).observe(option, { attributes: true, attributeFilter: ['class'] });
    });
    host.addEventListener('keydown', event => {
      const position = options.indexOf(event.target);
      if (position >= 0 && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault();
        event.target.click();
        if (trigger && !menu.classList.contains('--active')) trigger.focus();
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        if (!menu.classList.contains('--active') || (position < 0 && event.target !== trigger)) return;
        event.preventDefault();
        const step = event.key === 'ArrowDown' ? 1 : -1;
        const next = position < 0 ? (step > 0 ? 0 : options.length - 1) : (position + step + options.length) % options.length;
        if (options[next]) options[next].focus();
      } else if (event.key === 'Escape' && menu.classList.contains('--active')) {
        event.preventDefault();
        menu.classList.remove('--active');
        ImageBatch.setExpanded(host, false);
        if (trigger) trigger.focus();
      }
    });
  });
})();

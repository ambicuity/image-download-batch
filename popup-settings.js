/*
 * popup-settings.js — theme, quality label, live file-name preview, named
 * download presets, download history and settings import/export.
 */
(function () {
  'use strict';

  const PRESETS_KEY = 'imgdl_presets';
  const THEME_KEY = 'imgdl_theme';
  const HISTORY_HINT = 'Download history cleared.';
  const OPTION_FIELDS = ['saveFileAs', 'saveFileName', 'saveFolderName', 'convertFrom', 'convertTo',
    'downloadAsZip', 'quality', 'maxSize', 'skipDownloaded', 'metadata'];
  const SETTINGS_SCHEMA = {
    imgdl_displayMode: 'string', imgdl_biggerview: 'boolean', imgdl_twocols: 'boolean',
    imgdl_donotbother: 'boolean', imgdl_allframes: 'boolean', imgdl_preferFullRes: 'boolean',
    imgdl_savefoldername: 'string', imgdl_savefileas: 'string', imgdl_savefilename: 'string',
    imgdl_convertfrom: 'string', imgdl_convertto: 'string', imgdl_downloadAsZip: 'boolean',
    imgdl_downloadOptionsEnabled: 'boolean', imgdl_sizetype: 'string', imgdl_minwidth: 'number',
    imgdl_minheight: 'number', imgdl_quality: 'number', imgdl_maxsize: 'number',
    imgdl_skipdownloaded: 'boolean', imgdl_metadata: 'string', imgdl_siteRules: 'object', imgdl_theme: 'string', imgdl_presets: 'object'
  };
  const byId = id => document.getElementById(id);
  let presets = {};

  // --- live preview --------------------------------------------------------------

  function updatePreview() {
    const options = ImageBatch.captureOptions();
    byId('qualityValue').textContent = options.quality + '%';
    byId('qualityRow').hidden = options.convertTo === 'png' || !(options.convertFrom || options.maxSize);
    const image = ImageBatch.getVisible()[0];
    if (!image) { byId('filenamePreview').textContent = ''; return; }
    const isConverted = options.convertFrom === 'ALL' || options.convertFrom === ImageBatch.getExtension(image.url);
    const converted = isConverted ? 'data:image/' + options.convertTo + ';base64,' : image.url;
    byId('filenamePreview').textContent = 'Example: ' + shapeDownloadFilename({
      originalName: resolveDownloadName(image.url, converted), url: image.url, index: 1, options,
      meta: ImageBatch.imageMeta(image.url)
    });
  }

  // --- presets ----------------------------------------------------------------------

  function renderPresets(selected) {
    const names = Object.keys(presets).sort((a, b) => a.localeCompare(b));
    byId('presetSelect').replaceChildren(new Option('Choose a preset…', ''), ...names.map(name => new Option(name, name)));
    byId('presetSelect').value = selected || '';
    byId('presetDelete').disabled = !selected;
  }

  function storePresets(next, selected) {
    presets = next;
    chrome.storage.local.set({ [PRESETS_KEY]: presets });
    renderPresets(selected);
  }

  function savePreset() {
    const name = byId('presetName').value.trim();
    if (!name) { byId('presetName').focus(); ImageBatch.showMessage('Type a name for the preset.'); return; }
    const options = ImageBatch.captureOptions();
    storePresets({ ...presets, [name]: pickOptions(options) }, name);
    byId('presetName').value = '';
    ImageBatch.showMessage('Preset "' + name + '" saved.');
  }

  const pickOptions = options => Object.fromEntries(OPTION_FIELDS
    .filter(field => options && options[field] !== undefined).map(field => [field, options[field]]));

  // --- settings file --------------------------------------------------------------------

  function exportSettings() {
    chrome.storage.local.get(Object.keys(SETTINGS_SCHEMA), settings => {
      const url = URL.createObjectURL(new Blob([JSON.stringify(settings, null, 2)], { type: 'application/json' }));
      const link = Object.assign(document.createElement('a'), { href: url, download: 'image-download-settings.json' });
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  }

  async function importSettings(event) {
    const [file] = event.target.files;
    event.target.value = '';
    if (!file) return;
    try {
      const settings = FilterTools.pickValidSettings(JSON.parse(await file.text()), SETTINGS_SCHEMA);
      if (!Object.keys(settings).length) throw new Error('it contains no settings');
      const imported = FilterTools.cleanImportedRules(settings.imgdl_siteRules || {});
      if (settings.imgdl_siteRules) settings.imgdl_siteRules = imported.rules;
      await chrome.storage.local.set(settings);
      if (settings[THEME_KEY]) setTheme(settings[THEME_KEY]);
      if (settings.imgdl_displayMode) {
        await chrome.runtime.sendMessage({ msg: 'changeDisplayMode', displayMode: settings.imgdl_displayMode });
      }
      if (imported.hasDropped) {
        ImageBatch.showMessage('Imported. Address replacements in website rules were left out for safety; add them again under Tools.');
        await new Promise(resolve => setTimeout(resolve, 3500));
      }
      location.reload();
    } catch (error) {
      ImageBatch.showMessage('That file could not be imported: ' + error.message + '.');
    }
  }

  // --- wiring -----------------------------------------------------------------------------

  byId('downloadMenu').addEventListener('input', updatePreview);
  byId('downloadButton').addEventListener('click', updatePreview);
  byId('presetSave').addEventListener('click', savePreset);
  byId('presetSelect').addEventListener('change', event => {
    const name = event.target.value;
    byId('presetDelete').disabled = !name;
    if (Object.hasOwn(presets, name)) ImageBatch.applyOptions(pickOptions(presets[name]));
    updatePreview();
  });
  byId('presetDelete').addEventListener('click', () => {
    const name = byId('presetSelect').value;
    storePresets(Object.fromEntries(Object.entries(presets).filter(([key]) => key !== name)));
  });
  byId('themeSelect').addEventListener('change', event => {
    setTheme(event.target.value);
    chrome.storage.local.set({ [THEME_KEY]: event.target.value });
  });
  byId('historyClear').addEventListener('click', () => {
    chrome.runtime.sendMessage({ msg: 'historyClear' }, response => {
      const failed = chrome.runtime.lastError || !response || !response.success;
      ImageBatch.showMessage(failed ? 'Could not clear the download history.' : HISTORY_HINT);
    });
  });
  byId('settingsExport').addEventListener('click', exportSettings);
  byId('settingsImport').addEventListener('click', () => byId('settingsFile').click());
  byId('settingsFile').addEventListener('change', importSettings);

  chrome.storage.local.get([PRESETS_KEY, THEME_KEY], found => {
    presets = (found && found[PRESETS_KEY]) || {};
    byId('themeSelect').value = (found && found[THEME_KEY]) || 'dark';
    setTheme(byId('themeSelect').value);
    renderPresets();
  });
})();

#!/usr/bin/env node
// Print the manifest for one browser: make-manifest.cjs <chrome|edge|firefox>
// manifest.json is the Chrome version; the others are derived from it.
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
// Identifies the add-on to Firefox. It must never change once published.
const FIREFOX_ID = '{8f0a3b52-6a1d-4c5e-9d0b-2f4f2f7b6c1e}';
const FIREFOX_MIN_VERSION = '140.0';
const CHROME_ONLY = ['sidePanel', 'offscreen'];

function forFirefox(manifest) {
  const entry = fs.readFileSync(path.join(ROOT, 'bg-entry.js'), 'utf8');
  const scripts = [...entry.matchAll(/importScripts\('([^']+)'\)/g)].map(match => match[1]);
  const { minimum_chrome_version: _unused, ...shared } = manifest;
  return {
    ...shared,
    background: { scripts: ['bg-entry.js', ...scripts] },
    permissions: manifest.permissions.filter(name => !CHROME_ONLY.includes(name)),
    sidebar_action: {
      default_panel: 'popup.html?view=sidePanel', default_title: manifest.name,
      default_icon: manifest.icons, open_at_install: false
    },
    browser_specific_settings: {
      gecko: { id: FIREFOX_ID, strict_min_version: FIREFOX_MIN_VERSION, data_collection_permissions: { required: ['none'] } }
    }
  };
}

const TARGETS = { chrome: manifest => manifest, edge: manifest => manifest, firefox: forFirefox };

function makeManifest(target) {
  if (!Object.hasOwn(TARGETS, target)) throw new Error('Unknown browser: ' + target + '. Use chrome, edge or firefox.');
  return TARGETS[target](JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8')));
}

if (require.main === module) {
  try {
    process.stdout.write(JSON.stringify(makeManifest(process.argv[2] || 'chrome'), null, 2) + '\n');
  } catch (error) {
    process.stderr.write(error.message + '\n');
    process.exit(1);
  }
}
module.exports = { makeManifest };

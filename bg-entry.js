chrome.runtime.onInstalled.addListener(function (details) {
  if (details.reason === chrome.runtime.OnInstalledReason.INSTALL) {
    chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') });
  }
});

// Firefox runs the background as a page and lists these files in its manifest
// instead (scripts/make-manifest.cjs reads the list from here).
if (typeof importScripts === 'function') {
  importScripts('filenameTokens.js');
  importScripts('sanitize.js');
  importScripts('downloadNaming.js');
  importScripts('codecs.js');
  importScripts('zipWriter.js');
  importScripts('imageMetadata.js');
  importScripts('imageProcess.js');
  importScripts('saveFolder.js');
  importScripts('downloadQueue.js');
  importScripts('siteScripts.js');
  importScripts('contextMenu.js');
  importScripts('background.js');
}

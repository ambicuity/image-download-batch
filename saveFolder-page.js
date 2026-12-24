/* saveFolder-page.js — a popup closes when a system dialog opens, so the folder is picked in a tab. */
(function () {
  'use strict';

  const status = document.getElementById('folderStatus');
  document.getElementById('folderPick').addEventListener('click', async () => {
    try {
      const handle = await showDirectoryPicker({ id: 'images', mode: 'readwrite', startIn: 'pictures' });
      await SaveFolder.remember(handle);
      await chrome.storage.local.set({ imgdl_saveto: 'folder' });
      status.textContent = 'Images will be saved in "' + handle.name + '". You can close this tab.';
    } catch (error) {
      if (error.name !== 'AbortError') status.textContent = 'That folder cannot be used: ' + error.message;
    }
  });
  SaveFolder.chosen().then(handle => {
    if (handle) status.textContent = 'Current folder: "' + handle.name + '".';
  }).catch(error => { status.textContent = 'The saved folder could not be read: ' + error.message; });
})();

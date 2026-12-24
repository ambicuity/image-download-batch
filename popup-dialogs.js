/*
 * popup-dialogs.js — keyboard handling for the two older dialogs, which are
 * not <dialog> elements: focus moves in, stays in, and returns; Escape cancels.
 */
(function () {
  'use strict';

  const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex="0"]';
  const DIALOGS = { prefsDiv: 'saveprefscancel', manyfiles: 'manyfilescancel' };

  Object.entries(DIALOGS).forEach(([id, cancelId]) => {
    const dialog = document.getElementById(id);
    const isOpen = () => getComputedStyle(dialog).display !== 'none';
    const controls = () => [...dialog.querySelectorAll(FOCUSABLE)].filter(control => control.checkVisibility());
    let wasOpen = isOpen();
    let returnTo = null;

    new MutationObserver(() => {
      if (isOpen() === wasOpen) return;
      wasOpen = !wasOpen;
      if (wasOpen) {
        returnTo = document.activeElement;
        const [first] = controls();
        if (first) first.focus();
      } else if (returnTo && returnTo.isConnected) returnTo.focus();
    }).observe(dialog, { attributes: true, attributeFilter: ['style'] });

    dialog.addEventListener('keydown', event => {
      // The shortcuts of the image grid must not act behind the dialog.
      event.stopPropagation();
      if (event.key === 'Escape') { event.preventDefault(); document.getElementById(cancelId).click(); }
      if (event.key !== 'Tab') return;
      const all = controls();
      const edge = event.shiftKey ? all[0] : all[all.length - 1];
      if (document.activeElement !== edge) return;
      event.preventDefault();
      (event.shiftKey ? all[all.length - 1] : all[0]).focus();
    });
  });
})();
